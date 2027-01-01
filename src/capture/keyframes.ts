/**
 * KeyframeStreamer — streams pose-tagged camera keyframes to the server
 * while the user scans, instead of holding everything in mobile memory.
 *
 * A keyframe fires when the camera has moved ≥ minDistanceM or rotated
 * ≥ minRotationDeg since the previous keyframe (and at most once per
 * minIntervalMs).  Each frame is downscaled to maxLongEdgePx, encoded as
 * JPEG, and uploaded with its SLAM pose + camera intrinsics + timestamp —
 * the inputs a dense-reconstruction backend (photogrammetry / splats) needs.
 * Opt-in and off by default (`depth`), the frame's depth map goes with it
 * (./keyframe-depth.ts); a frame is sent without one rather than not sent.
 *
 * Where the runtime encodes its own keyframes (ARProvider.captureKeyframe: the
 * native iOS app), the JPEG is uploaded as it comes, encoded once, and the meta
 * also carries the frame's measured lens (fx, fy, cx, cy in the uploaded
 * pixels), its exposure and its estimated motion blur. A frame blurred by more
 * than `maxMotionBlurPx` is not sent at once: the move that asked for it stays
 * unspent and the next poll takes another, until one is sharp enough or
 * MOTION_BLUR_TRIES (or MOTION_BLUR_WAIT_MS) are used up, when the least
 * blurred of them goes, so a dim room or an unsteady hand never stops the
 * stream. If the user holds still, one more exposure can supply a sharper
 * view at the usual cadence.
 *
 * Mobile-budget guardrails:
 *   - bounded queue: capture is SKIPPED (not buffered) when uploads lag,
 *     so memory stays flat and the JPEG encode cost is never paid for
 *     frames that would be dropped anyway
 *   - single upload in flight, retry with backoff, offline pause
 *   - a frame the server refuses for sign-in, or gives no answer to, is kept on the device and sent later
 *     (./held-frames.ts), not dropped and not left to the offline queue
 *   - streaming pauses while the page is hidden (battery)
 *   - a page that is left or hidden hands every frame still waiting, the one in flight included, to that store in the
 *     same turn (keepWhatIsLeft), because a write that waits for anything may never run. Chromium keeps a write started in
 *     `beforeunload` when the page goes by navigation and drops one started in `pagehide` or `visibilitychange`; other
 *     browsers may not fire `beforeunload` at all. So it is started in each of the three, under one id for a frame, and a
 *     later event writes the same record again
 */
import type { ARProvider, EncodedKeyframe, Pose, RawFrame } from '../ar/provider'
import type { AcceptedView } from './room-photo-views.ts'
import type { CameraIntrinsics } from '../shared/camera-intrinsics.ts'
import type { KeyframeExposure } from '../shared/keyframe-camera.ts'
import { trackingIsUsable } from '../ar/tracking-quality.ts'
import { noQueueHeaders } from '../project/frame-sync.ts'
import { epochOf } from '../ar/frame-epoch.ts'
import { frameOwnerStamp } from './frame-receipt.ts'
import { isQueuedOffline } from '../shared/offline-queue.ts'
import { apiUrl } from '../shared/api-base.ts'
import { rotationAngleDeg } from '../shared/pose-math.ts'
import { asScaleMode, type ScaleMode } from '../world/scale-mode.ts'
import { FRAME_JPEG_MAX_LONG_EDGE_PX, FRAME_JPEG_QUALITY, encodeFrameJpeg, fitLongEdge, motionBlurLimitPx } from './frame-image.ts'
import { coverageDepth, depthFitsPhoto, type CoverageDepth } from './coverage-depth.ts'
import { projectToFrame } from '../shared/frame-projection.ts'
import type { RescanPatch } from './rescan-patches.ts'
import { encodeKeyframeDepth, type EncodedKeyframeDepth } from './keyframe-depth.ts'
import { answerOf } from './held-frames.ts'
import { newServerSessionId } from '../shared/session-id.ts'
import { SIGN_IN_STATUSES } from '../page-upload-queue.ts'
import { KEYFRAME_DEPTH_ENABLED } from './keyframe-depth-feature.ts'

export interface KeyframeStreamerOptions {
  /** Use the same bounded dense cadence on the web during a close-up object walk. */
  objectWalk?: () => boolean
  // These three and pollIntervalMs default to DENSE_KEYFRAME_CADENCE, not to the values below, until a session has
  // DENSE_KEYFRAMES_PER_SESSION frames. One given here wins over both.
  /** Min time between keyframes (default 1200 ms) */
  minIntervalMs?: number
  /** Translation that triggers a keyframe (default 0.30 m) */
  minDistanceM?: number
  /** Rotation that triggers a keyframe (default 20°) */
  minRotationDeg?: number
  /** Max keyframes awaiting upload before new captures are skipped (default 3) */
  maxQueue?: number
  /** Frames are downscaled so the long edge is at most this (default 1280 px) */
  maxLongEdgePx?: number
  /** JPEG quality (default 0.8) */
  jpegQuality?: number
  /** Pose poll cadence (default 350 ms) */
  pollIntervalMs?: number
  /**
   * The most estimated motion blur, in pixels of the JPEG, a keyframe is sent with at once. The default
   * scales with the actual image size (3 px of 1280, 4.5 px of 1920). Only a runtime that estimates it is gated.
   */
  maxMotionBlurPx?: number
  /**
   * Whether capturing is held. While it is true no keyframe is taken: the re-anchor flow (src/ar/reanchor-flow.ts) holds
   * recording while it asks what to do about a frame shift, so the scan it ends has no frame from after the shift.
   * Default: never.
   */
  hold?: () => boolean
  /**
   * The AR run id to stamp on each keyframe's meta as `arRunId`, or null for none (src/shared/ar-run-id.ts). It is the
   * run the scan store is in, which carries the epoch a re-anchored scan began in (`<run>.<epoch>`), so a session's
   * frames say which frame they are in beside the `epoch` each already carries. Read as each frame is taken.
   * Default: none.
   */
  runId?: () => string | null
  /**
   * Ask the provider for each keyframe's depth map and upload it with the frame, where the provider has one.
   * Default: KEYFRAME_DEPTH_ENABLED (./keyframe-depth-feature.ts), false unless a build turns it on.
   */
  depth?: boolean
}

export interface StreamerStatus {
  active: boolean
  sessionId: string | null
  sent: number
  queued: number
  skipped: number
  failed: number
  offline: boolean
  /** The server refused the last thing sent, or the last start, until the person signs in. */
  signInNeeded: boolean
  /** True on the one status that says a session was not opened because the server wants a sign-in. */
  startRefused?: boolean
}

/** Keeps what could not be sent, to send it later. ./held-frames.ts is the one there is. */
export interface HeldFramePort {
  holdFrame(frame: { sessionId: string, receiptOwner?: string, uploadOnly?: boolean, index: number, image: Blob, meta: Record<string, unknown>, depth?: EncodedKeyframeDepth, why?: 'sign-in' | 'offline', server?: string, unopened?: boolean }): Promise<'held' | 'full' | 'failed'>
  holdFinalize(sessionId: string, body: object, server?: string, receiptOwner?: string): Promise<boolean>
  /**
   * Starts keeping a frame in this turn, for a page that is being left, and says whether it could. The frame is dealt with
   * as if kept in the ordinary way afterwards: released if the server has it.
   */
  holdFrameNow?(frame: { sessionId: string, receiptOwner?: string, uploadOnly?: boolean, index: number, image: Blob, imageBytes?: ArrayBuffer, meta: Record<string, unknown>, depth?: EncodedKeyframeDepth & { bytes?: ArrayBuffer }, server?: string, at?: number, unopened?: boolean }): boolean
  /** The finalize of a session, started in this turn as `holdFrameNow` starts a frame. */
  holdFinalizeNow?(sessionId: string, body: object, server?: string, at?: number, receiptOwner?: string): boolean
  /** Lets go of a kept frame the server has after all. */
  release(sessionId: string, index: number, server?: string): Promise<void>
  /** The Scan server in use and the walk's account, for a session that is being opened: handed back as `server` with what is kept of it. */
  serverNow?(): string | Promise<string>
  /**
   * The id the server files a session under that began with no server (`unopened`), or undefined until `send` has opened it
   * there. The same id, but for a server too old to be told one.
   */
  openedAs?(sessionId: string): string | undefined
  send(): Promise<void>
}

/** No Scan server answered: the phone is offline, or something else on the way did. */
class NoServerError extends Error {
  constructor(cause: unknown) {
    super('No answer from the Scan server', { cause })
    this.name = 'NoServerError'
  }
}

/** The server would not open a capture session without a sign-in. */
export class SignInRequiredError extends Error {
  constructor(status: number) {
    super(`POST /sessions → ${status}`)
    this.name = 'SignInRequiredError'
  }
}

/**
 * idle → starting → active → stopping → idle. Only `active` streams. start() and
 * stop() run one at a time (see _serialize), so a second tap or an autosave
 * rotation cannot open a second session while one is still being set up or closed.
 */
type StreamerState = 'idle' | 'starting' | 'active' | 'stopping'

/**
 * The spacing and rate of a walk, on every runtime, until a session has DENSE_KEYFRAMES_PER_SESSION frames: against 0.30 m,
 * 20 degrees and one per 1.2 s after that. A portrait ARKit frame is roughly 53 degrees wide (computed, not measured here), so
 * neighbours 10 degrees apart keep about 80% overlap (20: about 60%), and 0.15 m of sideways motion keeps 85% at 1 m. Nothing on
 * the server runs per uploaded keyframe: the route writes the JPEG and its line. The detectors that take seconds a photo
 * run on captures (`/infer`), and the panoptic job reads at most 64 frames of a session.
 */
export const DENSE_KEYFRAME_CADENCE = { minDistanceM: 0.15, minRotationDeg: 10, minIntervalMs: 450, pollIntervalMs: 250 } as const

/**
 * How many keyframes of a session are taken at the dense cadence: the whole of an ordinary walk, which is 9 minutes of
 * never standing still at the fastest rate. After them the standard spacing and rate apply, so that a long walk is thinned
 * and not cut off at the server's 2000 frames a session: the 800 left last at least 16 more minutes. The iOS app's
 * 1440 x 1920 JPEG at quality 0.9 is 160 to 360 kB for clean photos through ImageIO, so 2000 fit the session's 2 GiB. A
 * link too slow for two a second skips frames (the 3-frame queue). A trainer thins what it cannot take for itself (SplatKit
 * reads at most 600 of a session, evenly), and pose-refine's pairs grow with the frames, not with their square
 * (server/register/pair_list.ts).
 */
export const DENSE_KEYFRAMES_PER_SESSION = 1200

/**
 * The most a frame may take to read and encode, on average, for the dense cadence to go on where the page encodes it
 * itself (a browser, or the Android app). A phone or headset slower than this would spend the walk encoding, so it keeps the
 * standard cadence until it is faster again.
 */
export const DENSE_CAPTURE_MAX_MS = 200

/**
 * How many frames may wait on this device before those that are kept, not sent, go back to the standard spacing: half of
 * what it keeps (MAX_HELD_FRAMES, ./held-frames.ts), so that a walk with no server is thinned before it is cut off.
 */
export const DENSE_KEYFRAMES_HELD = 300

/**
 * The motion blur, pixels of a 1280 px JPEG, above which a keyframe waits for a sharper one (Splatelier drops over about
 * 3). The native iOS app's 1920 px keyframes are held to NATIVE_MAX_MOTION_BLUR_PX, this scaled to their size.
 */
export const MAX_MOTION_BLUR_PX = motionBlurLimitPx(FRAME_JPEG_MAX_LONG_EDGE_PX)
/**
 * The size and quality of a keyframe the runtime encodes itself (the native iOS app): the camera's full frame, since
 * the splat solve and the server's reconstruction can use no more than what is uploaded. Blur is judged in pixels of
 * the JPEG, so its limit grows with the size, and the same camera motion is held back as before.
 */
export const NATIVE_KEYFRAME_LONG_EDGE_PX = 1920
export const NATIVE_KEYFRAME_JPEG_QUALITY = 0.9
export const NATIVE_MAX_MOTION_BLUR_PX = motionBlurLimitPx(NATIVE_KEYFRAME_LONG_EDGE_PX)
/** The most frames taken for one move before the least blurred of them is sent. */
export const MOTION_BLUR_TRIES = 4
/** ...or the longest the wait lasts from its first blurred frame, in ms. */
export const MOTION_BLUR_WAIT_MS = 1500

/** One captured frame, encoded and ready to queue once the blur gate lets it through. Its index is given when it is queued. */
interface TakenKeyframe {
  /** Local request order, recorded before calling the camera. Never uploaded. */
  requested: number
  blob: Blob
  meta: Record<string, unknown> & AcceptedView
  depth?: EncodedKeyframeDepth
  sessionId: string
  motionBlurPx?: number
}

/** A picture's lens after it is resized to `size`. */
function lensAt(lens: CameraIntrinsics, size: { width: number; height: number }): CameraIntrinsics {
  const x = size.width / lens.width
  const y = size.height / lens.height
  return { fx: lens.fx * x, fy: lens.fy * y, cx: lens.cx * x, cy: lens.cy * y, width: size.width, height: size.height }
}

/** The JPEG of a frame and what is known of its picture. */
interface Picture {
  blob: Blob
  width: number
  height: number
  sourceWidth: number
  sourceHeight: number
  lens?: CameraIntrinsics
  exposure?: KeyframeExposure
  motionBlurPx?: number
}

interface QueuedKeyframe {
  requested: number
  blob: Blob
  meta: Record<string, unknown> & AcceptedView
  /** The depth map of the same frame, when there is one to send. */
  depth?: EncodedKeyframeDepth
  /** The session this frame was captured for. It is uploaded there and nowhere else. */
  sessionId: string
  /** Why it is to be kept, when it did not go: a sign-in the server wants, or no answer from it. */
  keep?: 'sign-in' | 'offline'
  /** The Scan server its session is on. */
  server?: string
  /** Captured at enqueue so a later rotation cannot change the owner. */
  receiptOwner?: string
  /** Set only when a JPEG-only send has actually started. */
  checkReceipt?: boolean
  /** When it was first kept as the page was left: the id of every write of it, so that a later event writes the same record. */
  keptAt?: number
  /**
   * The picture and the depth map as bytes, read as the frame is queued: a page that is left in the next turn can store
   * these at once, and a Blob it would have to wait to have read.
   */
  bytes?: { image?: ArrayBuffer, depth?: ArrayBuffer }
  /** Set once it has been handed to the device's store, which happens once: whether that is where it is dealt with. */
  keeping?: Promise<boolean>
}

interface FinalizeSessionPayload {
  /** The scan exported from this session. */
  glbFilename?: string
  /**
   * The scan this stream last exported before this session opened. Set by the streamer, never by a caller: a session that
   * ends with no export of its own holds the frames taken after the last one, and naming that scan lets the server delete
   * them with it (server/session_deletion.ts). `glbFilename` keeps its one meaning.
   */
  followsGlbFilename?: string
  pointCount?: number
  detectionCount?: number
  poseCount?: number
  qualitySummary?: unknown
}

const DEFAULTS: Required<KeyframeStreamerOptions> = {
  minIntervalMs: 1200,
  minDistanceM: 0.3,
  minRotationDeg: 20,
  maxQueue: 3,
  maxLongEdgePx: FRAME_JPEG_MAX_LONG_EDGE_PX,
  jpegQuality: FRAME_JPEG_QUALITY,
  pollIntervalMs: 350,
  maxMotionBlurPx: MAX_MOTION_BLUR_PX,
  hold: () => false,
  objectWalk: () => false,
  runId: () => null,
  depth: KEYFRAME_DEPTH_ENABLED,
}

const OFFLINE_RETRY_MS = 10_000
/** What a proxy in front of the server answers when the server does not. */
const NOT_REACHED_STATUSES = [408, 429, 502, 503, 504]
const UPLOAD_RETRIES = 3
/** While the server wants a sign-in, how long frames are kept unsent before one is sent to ask again. */
export const REFUSED_RETRY_MS = 30_000
/** Longest one keyframe upload may take before it counts as failed (as the fixed 20 s it was). */
const UPLOAD_TIMEOUT_MS = 20_000

/**
 * Whether a failed keyframe upload is worth another attempt. A 5xx (or anything else that is not a 4xx) is; a 4xx is
 * the request's own fault and is not, except 408 Request Timeout and 429 Too Many Requests, which HTTP defines as
 * "try again later". Those wait out the same back-off as a network error.
 */
export function keyframeUploadRetryable(status: number): boolean {
  if (status === 408 || status === 429) return true
  return !(status >= 400 && status < 500)
}

/**
 * Whether a refusal is not the Scan server's: a proxy or gateway in front of it answers for a server that is down or
 * restarting (502, 503, 504, or a 404 of its own: only the route's "Session not found" is the server's), and a server that
 * asks for time (408, 429). Such a frame was never taken, and is kept like one that got no answer. Held frames are judged
 * the same way (held-frames.ts, answerOf).
 */
async function notTheServersAnswer(resp: Response): Promise<boolean> {
  if (NOT_REACHED_STATUSES.includes(resp.status)) return true
  if (resp.status !== 404) return false
  const body = await resp.clone().json().catch(() => null) as { error?: unknown } | null
  return body?.error !== 'Session not found'
}

function copyPose(pose: Pose): Pose {
  return { position: { ...pose.position }, rotation: { ...pose.rotation } }
}

/**
 * The unit the provider's session is in at this instant (`ARProvider.scaleMode`), or undefined when it names none.
 *
 * Asked with no `since`: that argument is for a calibration, whose points were measured by hit tests over a span of time,
 * and a keyframe measures nothing. A frame is worth more than the stamp on it, so a provider whose read throws, or that
 * answers with something that is not a mode, gives no stamp and the frame is still sent.
 */
function scaleModeNow(provider: Pick<ARProvider, 'scaleMode'>): ScaleMode | undefined {
  try {
    return asScaleMode(provider.scaleMode?.())
  } catch {
    return undefined
  }
}

export class KeyframeStreamer {
  // A 413 retry discards the depth part, and therefore its foreground evidence.
  // Keep these grids out of the wire payload and the offline upload store.
  private readonly coverageGrids = new WeakMap<EncodedKeyframeDepth, CoverageDepth>()
  private _opts: Required<KeyframeStreamerOptions>
  /** The options the caller gave, which win over the dense cadence. */
  private _given: KeyframeStreamerOptions
  /** The least blurred frame of the move waiting for a sharp one, and since when. */
  private _blurred: { best: TakenKeyframe; tries: number; since: number } | null = null
  private _state: StreamerState = 'idle'
  /** The start or stop in flight. Each transition queues behind the one before it. */
  private _transition: Promise<void> | null = null
  private _sessionId: string | null = null
  private _index = 0
  // Separate from upload index. A late reply to a pre-guide camera request
  // cannot complete that guide. Keep monotonic across stop and resume.
  private _requests = 0
  get requestsStarted(): number { return this._requests }
  private _sent = 0
  private _skipped = 0
  private _failed = 0
  private _offlineUntil = 0
  private _lastKeyframeMs = 0
  private _lastExposure: { pose: Pose, epoch: number, retryBlur: boolean } | null = null
  private _pollHandle: ReturnType<typeof setInterval> | null = null
  private _queue: QueuedKeyframe[] = []
  private _uploading = false
  /** Only this request can complete into the current session. Finish may admit it until its drain deadline. */
  private _capturing: { deadline?: number } | null = null
  private _wakeDrain: (() => void) | null = null
  private _hidden = false
  /** The page is being left, or is hidden and may not come back: what a close writes must be written in this turn. */
  private _leaving = false
  /** Set by abandon(): nothing more is captured or sent until start() is called again. */
  private _halted = false
  /** The scan this stream last finalized a session against. Cleared when the stream ends, so the next stream follows nothing. */
  private _walkScan: string | null = null
  /** The upload request in flight, so abandon() can cancel it. */
  private _inflight: AbortController | null = null
  private _signInNeeded = false
  private _refusedUntil = 0
  /** Until when frames are kept unsent because the server gave no answer. */
  private _unreachableUntil = 0
  /** The device keeps no more frames. */
  private _heldFull = false
  /** A frame has been kept since the server last took one. */
  private _kept = false
  /** How many frames of each session wait on this device, as the store last said. */
  private _waiting: Readonly<Record<string, number>> = {}
  /** The sessions this page has opened: what is kept of an earlier page's is not this scan's. */
  private _opened = new Set<string>()
  /** Sessions that began with no server, named here: the store opens them there before it sends their frames. */
  private _unopened = new Set<string>()
  /** The store is to be asked to open the session, once the frame in hand is kept. */
  private _openOwed = false
  /** What reading and encoding a frame takes, in milliseconds, as a running average. */
  private _captureMs = 0
  /** The Scan server the open session is on, and the walk's account (`HeldFramePort.serverNow`). */
  private _sessionServer: string | undefined
  private _receiptOwner: string | undefined
  /** Sessions with a frame kept for later, whose finalize is sent again after it. */
  private _heldSessions = new Set<string>()
  /** The session closed last, with what its finalize said: a frame kept after that has it kept again. */
  private _closed: { sessionId: string, body: FinalizeSessionPayload, server: string | undefined, receiptOwner?: string } | null = null

  /** Where a frame that could not go is kept. Without it, one is counted as failed and dropped. */
  held: HeldFramePort | null = null

  /**
   * What the session's finalize would say if the page were left now (src/main.ts gives the same payload its teardown stops
   * with). Used to keep the finalize beside the frames kept as a page is left, so that the server counts them when they are
   * sent. Without it only a stop keeps one.
   */
  leaveFinalize: (() => FinalizeSessionPayload) | null = null
  /** The time the finalize kept as the page was left is kept under, the same for every write of it. */
  private _leaveAt: number | null = null

  /** Only a live server acknowledgement with the pose of the actual uploaded image. */
  onAcceptedView: ((view: AcceptedView) => void) | null = null
  /** Local comparison only. Never emitted for a retry from disk or a queued image. */
  onAcceptedImage: ((view: AcceptedView, jpeg: Blob) => void) | null = null
  /** Local only. A guided patch needs 25 extra depth samples until upload acknowledgement. */
  coverageTarget?: () => RescanPatch | undefined
  onStatus: ((s: StreamerStatus) => void) | null = null

  /**
   * Fires when the server session id changes — the id on `start()`, `null`
   * when `stop()` closes one. The streamer used to hold this privately, which
   * is how the client and the server ended up naming a capture session
   * differently: the only id that names a real directory was never published
   * to anything that writes it into a scan. `src/main.ts` wires this to
   * `DetectionStore`.
   *
   * The `null` is a genuine "the session is closed" signal, not an instruction
   * to forget it. `DetectionStore` deliberately keeps the id it adopted: the
   * captures already in the store really did come from that session, whose
   * directory exists on the server with its keyframes, and re-keying the
   * record back to a local id would strand that association for nothing.
   * `rotate()` is `stop()` + `start()`, so a rotation emits `null` and then
   * the new id.
   */
  onSessionId: ((sessionId: string | null) => void) | null = null

  private readonly provider: ARProvider

  constructor(provider: ARProvider, opts: KeyframeStreamerOptions = {}) {
    this.provider = provider
    this._given = opts
    this._opts = { ...DEFAULTS, ...opts }
    document.addEventListener('visibilitychange', () => {
      this._hidden = document.visibilityState === 'hidden'
      this._leaving = this._hidden
      // A hidden page may be ended by the system without another word, as a phone's browser does.
      if (this._hidden) {
        this._wakeDrain?.()
        this.keepWhatIsLeft()
      }
    })
    // The page is going: left by a link, a reload, a closed tab. Registered here, before the scanner's own teardown, so
    // that what is kept is kept before that stops the stream. `beforeunload` for the browsers that keep a write begun there
    // and no other (see the file header); a person who stays on the page after it leaves what was kept to be let go of as
    // the server takes the frames (_pump).
    const leaving = (): void => {
      this._leaving = true
      this._wakeDrain?.()
      this.keepWhatIsLeft(true)
    }
    globalThis.addEventListener?.('beforeunload', leaving)
    globalThis.addEventListener?.('pagehide', leaving)
    globalThis.addEventListener?.('pageshow', () => {
      this._leaving = document.visibilityState === 'hidden'
      this._leaveAt = null
    })
  }

  /**
   * Hands the store every frame that is waiting for its upload, the one in flight included, in writes that start in this
   * turn (`HeldFramePort.holdFrameNow`): the page is being left or hidden, and a frame waiting in memory, or in a request
   * a page that is gone will not finish, would be lost. Each is kept as it would have been when the server did not answer:
   * it is sent by an open page of the app, for the run of the app that took it, and let go of at once if the server has it
   * after all (_pump). A frame still waiting for a sharper one has no index yet and is not kept. Does nothing after abandon().
   *
   * With `withFinalize`, which is for a page that is going and not one that is only hidden, the session's finalize is kept
   * too, when frames of the session are (see `leaveFinalize`): the stop a leaving page makes sends its own, and the server
   * counts the frames it has then, not these.
   */
  keepWhatIsLeft(withFinalize = false): void {
    const held = this.held
    if (!held?.holdFrameNow || this._halted) return
    for (const kf of this._queue) {
      // Kept the ordinary way already: the store has it.
      if (kf.keeping && kf.keptAt === undefined) continue
      kf.keptAt ??= Date.now()
      if (!held.holdFrameNow({
        sessionId: kf.sessionId,
        index: kf.meta['index'] as number,
        image: kf.blob,
        ...(kf.bytes?.image ? { imageBytes: kf.bytes.image } : {}),
        meta: kf.meta,
        server: kf.server,
        receiptOwner: kf.receiptOwner, uploadOnly: !kf.checkReceipt,
        at: kf.keptAt,
        ...(this._unopened.has(kf.sessionId) ? { unopened: true } : {}),
        ...(kf.depth ? { depth: { ...kf.depth, ...(kf.bytes?.depth ? { bytes: kf.bytes.depth } : {}) } } : {}),
      })) continue
      kf.keeping ??= Promise.resolve(true)
      this._heldSessions.add(kf.sessionId)
      this._kept = true
    }
    const sessionId = this._sessionId
    if (withFinalize && sessionId && this._state === 'active' && this.leaveFinalize && this._heldSessions.has(sessionId)) {
      this._leaveAt ??= Date.now()
      held.holdFinalizeNow?.(sessionId, this._finalizeBody(this.leaveFinalize()), this._sessionServer, this._leaveAt, this._receiptOwner)
    }
  }

  /** What a finalize says: the payload, naming the scan this stream last exported where it has none of its own. */
  private _finalizeBody(finalize?: FinalizeSessionPayload): FinalizeSessionPayload {
    const body: FinalizeSessionPayload = { ...finalize }
    if (!body.glbFilename && this._walkScan) body.followsGlbFilename = this._walkScan
    return body
  }

  get active(): boolean { return this._state === 'active' }
  /**
   * True for the whole of a start or a stop. A stop sets the state back to idle before its
   * finalize POST, so the state alone reads false while that POST is pending. The transition
   * promise covers the POST, and any start or stop queued behind a running one. main.ts
   * ignores stream-toggle taps while this is true.
   */
  get isTransitioning(): boolean {
    return this._state === 'starting' || this._state === 'stopping' || this._transition !== null
  }
  get sessionId(): string | null { return this._sessionId }
  /** How many frames of this page's sessions wait on this device. */
  get waiting(): number {
    return [...this._opened].reduce((sum, sessionId) => sum + (this._waiting[sessionId] ?? 0), 0)
  }

  /** The store's count of what waits, for what is said of the scan when it ends. */
  heldWaiting(bySession: Readonly<Record<string, number>>): void {
    this._waiting = bySession
  }

  /** Kept frames have been sent, and the server is taking frames from this person again. */
  heldSent(bySession: Readonly<Record<string, number>>): void {
    // Only those of the session being streamed, or the one just closed, are counted with it: not an earlier walk's.
    const counted = this._sessionId ?? this._closed?.sessionId
    if (counted) this._sent += bySession[counted] ?? 0
    this._signInNeeded = false
    this._refusedUntil = 0
    this._unreachableUntil = 0
    this._heldFull = false
    this._emit()
  }

  /** A sign-in may have happened, or another server was set: the next frame is sent at once, to find out. */
  retryNow(serverChanged = false): void {
    this._refusedUntil = 0
    this._unreachableUntil = 0
    if (!serverChanged) return
    // The server now set has refused nothing.
    this._signInNeeded = false
    this._emit()
  }

  /** Open a server session and begin pose-delta keyframing. */
  start(): Promise<void> {
    // A start after an abandon() is a new yes: the halt is lifted when the start is asked for, not when it runs.
    this._halted = false
    return this._serialize(() => this._openSession())
  }

  /**
   * Stop at once, for a person who has withdrawn consent to send camera frames. stop() drains what is queued for up
   * to five seconds first, so frames would still be sent after the person said no; this sends none: the queue is
   * dropped, the upload in flight is cancelled, and nothing is captured or sent from the moment it is called, even if
   * a start is still opening a session. The session is then finalized (counts and a filename, no picture), and it
   * does not reopen: a rotation that was waiting behind it ends here too.
   */
  abandon(finalize?: FinalizeSessionPayload): Promise<void> {
    this._halted = true
    this._capturing = null
    this._wakeDrain?.()
    this._queue = []
    this._blurred = null
    this._inflight?.abort()
    return this._serialize(async () => {
      await this._closeSession(finalize, 'abandon')
      this._walkScan = null
    })
  }

  /**
   * Stop keyframing. Drains the last capture and pending uploads together (best effort, bounded) and
   * finalizes the session, linking it to the exported scan when known.
   */
  stop(finalize?: FinalizeSessionPayload): Promise<void> {
    return this._serialize(async () => {
      await this._closeSession(finalize, 'finish')
      // The stream has ended, so the walk has: the next one follows no scan of this one.
      this._walkScan = null
    })
  }

  /** Finalize the current session against an uploaded scan, keep streaming into a fresh one. */
  rotate(finalize: FinalizeSessionPayload): Promise<void> {
    return this._serialize(async () => {
      if (this._state !== 'active') return
      await this._closeSession(finalize)
      if (this._halted) return
      await this._openSession().catch((e) => console.warn('[keyframes] restart failed:', e))
    })
  }

  /**
   * Runs one transition after the one before it. A transition that finds the
   * streamer already where it is headed does nothing, so a double tap, or an
   * autosave that lands mid-start, cannot open a second session. A transition
   * with nothing ahead of it runs at once. One queued behind a start() waits for
   * that start to settle, which can take up to its 10 s POST timeout, so a stop()
   * during a start sends its finalize only after the start has finished.
   */
  private _serialize(run: () => Promise<void>): Promise<void> {
    const next = this._transition ? this._transition.then(run) : run()
    // Clears the transition in a reaction attached before the caller can see `next`, so it has
    // run by the time a caller that awaits the start or stop resumes. The rejection handler
    // logs a failed transition, and keeps it from surfacing as unhandled. That matters for a
    // caller that drops the promise (void keyframes.stop()), which would otherwise leave no
    // trace of the failure.
    const clear = (): void => {
      if (this._transition === settled) this._transition = null
    }
    const settled: Promise<void> = next.then(clear, (e) => {
      console.warn('[keyframes] transition failed:', e)
      clear()
    })
    this._transition = settled
    return next
  }

  /** Asks the server for a session, under `id` where one is given, and answers the id it is under. */
  private async _requestSession(id: string | null, server: string | Promise<string> | undefined): Promise<string> {
    let resp: Response
    try {
      // Known to be offline: the wait for an answer would be the start of the walk, with no photo of it.
      if (id && globalThis.navigator?.onLine === false) throw new Error('offline')
      resp = await fetch(apiUrl('/sessions'), {
        method: 'POST',
        // Not for the offline queue: a session opened later, by the queue, would be one nothing ever streamed into.
        headers: { ...noQueueHeaders(), ...(id ? { 'Content-Type': 'application/json' } : {}) },
        ...(id ? { body: JSON.stringify({ sessionId: id }) } : {}),
        signal: AbortSignal.timeout(id ? 5_000 : 10_000),
      })
    } catch (error) {
      throw new NoServerError(error)
    }
    if (SIGN_IN_STATUSES.includes(resp.status)) throw new SignInRequiredError(resp.status)
    // Offline, a service worker may answer 202 for the server, which is ok and names no session.
    if (isQueuedOffline(resp) || NOT_REACHED_STATUSES.includes(resp.status)) throw new NoServerError(resp.status)
    if (!resp.ok) throw new Error(`POST /sessions → ${resp.status}`)
    const body = await resp.json() as { sessionId: string, owner?: { sub?: unknown }, frameReceipt?: unknown }
    // The queue key also includes the account. A receipt is bound to the origin, session and authenticated subject.
    if (body.frameReceipt === 1) this._receiptOwner = await frameOwnerStamp((await server)?.split('|')[0], body.sessionId, body.owner?.sub)
    return body.sessionId
  }

  private async _openSession(): Promise<void> {
    if (this._state !== 'idle') return
    this._state = 'starting'
    let sessionId: string
    // The server the request below goes to, and the account of this walk: what is kept of this session is for them, whatever is
    // set and whoever signs in later.
    const server = this.held?.serverNow?.()
    // Named here, where frames can be kept, so that a walk can begin with no server and be opened on it later under the same
    // id. A server that did open it, and whose answer was lost, answers for the same session then.
    const wanted = this.held?.openedAs && typeof globalThis.crypto?.randomUUID === 'function' ? newServerSessionId() : null
    let unopened = false
    try {
      this._receiptOwner = undefined
      sessionId = await this._requestSession(wanted, server).catch((e: unknown) => {
        if (!wanted || !(e instanceof NoServerError)) throw e
        unopened = true
        return wanted
      })
    } catch (e) {
      // Still before activation, so nothing has been opened and idle is the true state.
      this._state = 'idle'
      if (e instanceof SignInRequiredError) {
        this._signInNeeded = true
        this._emit({ startRefused: true })
      }
      throw e
    }
    const sessionServer = await server

    // Activation. This is outside the try on purpose: once the session is active,
    // a throw from a listener below must not roll the state back to idle while the
    // poll interval and the session id are live.
    this._sessionId = sessionId
    this._sessionServer = sessionServer
    this._opened.add(sessionId)
    if (unopened) this._unopened.add(sessionId)
    this._index = 0
    this._sent = 0
    this._skipped = 0
    this._failed = 0
    this._lastExposure = null
    this._lastKeyframeMs = 0
    this._blurred = null
    this._signInNeeded = false
    this._refusedUntil = 0
    this._unreachableUntil = 0
    this._heldFull = false
    this._state = 'active'
    // Clear the old handle before it is overwritten. Overwriting it alone left
    // its interval polling after stop().
    if (this._pollHandle !== null) clearInterval(this._pollHandle)
    const pollMs = this._given.pollIntervalMs ?? DENSE_KEYFRAME_CADENCE.pollIntervalMs
    this._pollHandle = setInterval(() => void this._tick(), pollMs)
    this._emit()
    this._callListener('onSessionId', () => this.onSessionId?.(sessionId))
    if (unopened) {
      this._unreachableUntil = Date.now() + OFFLINE_RETRY_MS
      console.log(`[keyframes] no server: keeping the frames of ${sessionId} on this device`)
      return
    }
    console.log(`[keyframes] streaming to ${sessionId}`)
    // The server took a request, so it may take what was kept when it would not.
    void this.held?.send()
  }

  private _canDrain(): boolean {
    return !this._halted && !this._leaving && document.visibilityState !== 'hidden'
  }

  private async _closeSession(finalize?: FinalizeSessionPayload, mode: 'finish' | 'rotate' | 'abandon' = 'rotate'): Promise<void> {
    if (this._state !== 'active') return
    this._state = 'stopping'
    if (this._pollHandle !== null) {
      clearInterval(this._pollHandle)
      this._pollHandle = null
    }

    // Finish can keep the JPEG already requested. It shares the existing five seconds with the
    // upload. Rotating an open walk still drains only queued frames, and revocation never drains.
    const drain = mode !== 'abandon'
    if (drain && this._canDrain()) {
      const deadline = Date.now() + 5000
      if (mode === 'finish' && this._capturing) this._capturing.deadline = deadline
      while ((this._capturing?.deadline || this._queue.length || this._uploading) && this._canDrain()) {
        const remaining = deadline - Date.now()
        if (remaining <= 0) break
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, remaining)
          this._wakeDrain = () => { clearTimeout(timer); resolve() }
        })
        this._wakeDrain = null
      }
    }
    this._capturing = null
    // The page is going while a stop is made: what waits is kept in this turn, before the finalize is sent.
    if (drain && (this._leaving || document.visibilityState === 'hidden')) this.keepWhatIsLeft()
    // Whatever did not drain belongs to the session being closed. It is never uploaded
    // into the next session under an index that session also uses: it is kept for later
    // under its own, where there is somewhere to keep it, and otherwise dropped. A frame
    // still waiting for a sharper one is dropped either way.
    const left = this._queue
    this._queue = []
    this._blurred = null

    const sessionId = this._sessionId
    const server = this._sessionServer
    this._sessionId = null
    this._state = 'idle'
    this._emit()
    if (!sessionId) return
    // Announced as soon as the id is cleared, before the finalize round-trip,
    // so a listener's view of "is a session open" never lags the streamer's.
    this._callListener('onSessionId', () => this.onSessionId?.(null))

    // A session that ends with no scan of its own, after the stream exported one, holds the frames taken after that
    // export. It is finalized as following that scan, so that deleting the scan takes them too.
    const body = this._finalizeBody(finalize)
    if (body.glbFilename) this._walkScan = body.glbFilename
    this._closed = { sessionId, body, server, receiptOwner: this._receiptOwner }
    // The frames this session has kept want their finalize after them, and a page that is going will not get to keep one by
    // the ordinary way below: it is started now. A later one takes its place.
    if (drain && this._heldSessions.has(sessionId) && (this._leaving || document.visibilityState === 'hidden')) {
      this.held?.holdFinalizeNow?.(sessionId, body, server, this._leaveAt ?? Date.now(), this._receiptOwner)
    }
    // Sent before anything is kept: a page that is going away gets nothing done after it has waited, and keeping is a
    // wait (IndexedDB does not answer a page that is unloading).
    const finalizing = this._finalize(sessionId, body)
    // What did not drain, the upload still in flight included: the page may be gone before that one fails or succeeds.
    if (drain) {
      for (const kf of left) {
        if (kf.sessionId !== sessionId) continue
        kf.keep = this._signInNeeded ? 'sign-in' : 'offline'
        await this._keep(kf)
      }
      this._emit()
    }
    const { wait, answered } = await finalizing
    // A finalize the server has not taken (it wants a sign-in, a proxy answered for it while it was down, or nothing did) is
    // kept and sent later, after a withdrawal too: it holds no picture, and it is what ties the session's frames to its
    // scan. So is that of a session with frames kept, to be sent again after them, so that the server counts them.
    if (wait || (drain && this._heldSessions.has(sessionId))) await this.held?.holdFinalize(sessionId, body, server, this._receiptOwner)
    // The server answered this session's finalize, and not to ask for a sign-in: what was kept of it may go now.
    if (drain && answered && this._heldSessions.has(sessionId)) void this.held?.send()
  }

  /** Sends a session's finalize, and says whether it has to be sent again later, or the server answered it. */
  private async _finalize(sessionId: string, body: FinalizeSessionPayload): Promise<{ wait: boolean, answered: boolean }> {
    // Not on the server: kept with its frames, where there are any, and otherwise there is nothing to end.
    if (this._unopened.has(sessionId) && this.held?.openedAs?.(sessionId) === undefined) return { wait: false, answered: false }
    try {
      const resp = await fetch(apiUrl(`${this._pathOf(sessionId)}/finalize`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        keepalive: true, // payload is small; survives the page unloading
        signal: AbortSignal.timeout(10_000),
      })
      const wait = await answerOf(resp) === 'wait'
      if (!wait) console.log(`[keyframes] finalized ${sessionId} (${this._sent} keyframes)`)
      return { wait, answered: !wait && !isQueuedOffline(resp) }
    } catch (e) {
      console.warn('[keyframes] finalize failed:', e)
      return { wait: true, answered: false }
    }
  }

  // ── Keyframe trigger ────────────────────────────────────────────────────────

  private async _tick(): Promise<void> {
    if (this._state !== 'active' || this._capturing || this._hidden || this._halted) return
    // A held recording takes no frame, and one waiting for a sharper frame belongs to the stretch before the hold.
    if (this._opts.hold()) {
      this._blurred = null
      return
    }
    // isTracking() latches on the first pose, so on its own it cannot say that
    // tracking has degraded. The runtime's live status can. It fails open for
    // UNKNOWN, which WebXR reports until its first frame.
    if (!this.provider.isTracking() || !trackingIsUsable(this.provider.trackingStatus())) return
    const cadence = this._cadence()
    if (performance.now() - this._lastKeyframeMs < cadence.minIntervalMs) return
    if (Date.now() < this._offlineUntil) return

    const pose = this.provider.getPose()
    // Equal coordinates on either side of a tracking reset can describe entirely different views.
    const last = this._lastExposure
    const stationary = last && (!this.provider.getFrameEpoch || last.epoch === epochOf(this.provider)) &&
      !this._exceedsDelta(last.pose, pose, cadence)
    if (stationary) {
      // The move that was waiting for a sharp frame was undone.
      this._blurred = null
      if (!last.retryBlur) return
    }

    // Backpressure: skip the keyframe entirely when uploads are behind, or when nothing can be sent for now and the
    // device keeps no more frames.
    if (this._queue.length >= this._opts.maxQueue || (this._heldFull && this._waitingFor() !== undefined)) {
      this._skipped++
      this._emit()
      return
    }

    const sessionId = this._sessionId
    if (!sessionId) return
    const capture: { deadline?: number } = {}
    this._capturing = capture
    const previousMs = this._lastKeyframeMs
    // One chance to improve on a blurry fallback while the user holds still. Respect
    // cadence and backpressure, and never loop or send another fallback in place.
    if (stationary) last.retryBlur = false
    const startedAt = performance.now()
    this._lastKeyframeMs = startedAt
    try {
      const requestedRun = this._opts.runId()
      const taken = await this._captureKeyframe(sessionId)
      this._captureMs += (performance.now() - startedAt - this._captureMs) * 0.3
      // The session may have closed, or been replaced, while the frame was encoding. Or consent may have been withdrawn.
      if (this._capturing !== capture || this._sessionId !== sessionId || this._halted) return
      if (this._state !== 'active') {
        if (!capture.deadline || !this._canDrain() || Date.now() >= capture.deadline) return
        // Clear and load also stop the streamer. A new run's metadata cannot describe the old picture.
        if ((taken.meta.arRunId ?? null) !== requestedRun) return
      }
      if (last && last.epoch === taken.meta.epoch && !this._exceedsDelta(last.pose, taken.meta.pose, cadence)) {
        // The camera can still deliver the previous exposure after the live pose
        // moved. Don't spend that move on a duplicate or credit it as a new angle.
        if (!stationary || taken.motionBlurPx === undefined || this._isBlurred(taken)) return
      }
      const send = this._gateMotionBlur(taken, startedAt)
      if (!send) {
        // Not sent, and the move is not spent: the next poll takes another.
        this._lastKeyframeMs = previousMs
        return
      }
      const { blob, meta, depth } = send
      // The least blurred exposure can precede the last poll by an entire step.
      // Measure the next move from the picture we actually queued.
      this._lastExposure = { pose: copyPose(meta.pose), epoch: meta.epoch, retryBlur: this._isBlurred(send) }
      const queued: QueuedKeyframe = { blob, requested: send.requested, meta: { index: this._index++, ...meta }, sessionId, server: this._sessionServer, receiptOwner: this._receiptOwner, ...(depth ? { depth } : {}) }
      this._queue.push(queued)
      this._readBytes(queued)
      this._emit()
      void this._pump()
    } catch (e) {
      console.warn('[keyframes] capture failed:', e)
    } finally {
      if (this._capturing === capture) {
        this._capturing = null
        this._wakeDrain?.()
      }
    }
  }

  /** Reads a queued frame's picture into bytes, for keepWhatIsLeft. Only where there is somewhere to keep it that way. */
  private _readBytes(kf: QueuedKeyframe): void {
    if (!this.held?.holdFrameNow) return
    const bytes: NonNullable<QueuedKeyframe['bytes']> = (kf.bytes = {})
    void kf.blob.arrayBuffer().then((buffer) => { bytes.image = buffer }, () => undefined)
    if (kf.depth) void kf.depth.blob.arrayBuffer().then((buffer) => { bytes.depth = buffer }, () => undefined)
  }

  /**
   * The spacing and rate in force: the dense cadence for a session's first DENSE_KEYFRAMES_PER_SESSION frames, and the
   * standard one after them, where this device cannot encode that fast, and once DENSE_KEYFRAMES_HELD wait on it. An
   * option the caller gave wins.
   */
  private _cadence(): { minDistanceM: number; minRotationDeg: number; minIntervalMs: number } {
    const dense = this._index < DENSE_KEYFRAMES_PER_SESSION &&
      (this.provider.captureKeyframe !== undefined || this._opts.objectWalk() || this._captureMs <= DENSE_CAPTURE_MAX_MS) &&
      (this._waitingFor() === undefined || this.waiting < DENSE_KEYFRAMES_HELD)
    const base = dense ? DENSE_KEYFRAME_CADENCE : this._opts
    return {
      minDistanceM: this._given.minDistanceM ?? base.minDistanceM,
      minRotationDeg: this._given.minRotationDeg ?? base.minRotationDeg,
      minIntervalMs: this._given.minIntervalMs ?? base.minIntervalMs,
    }
  }

  private _isBlurred(taken: TakenKeyframe): boolean {
    if (taken.motionBlurPx === undefined) return false
    const lens = taken.meta.intrinsics
    const limit = this._given.maxMotionBlurPx ??
      (lens ? motionBlurLimitPx(Math.max(lens.width, lens.height)) : this._opts.maxMotionBlurPx)
    return !(taken.motionBlurPx >= 0 && taken.motionBlurPx <= limit)
  }

  /**
   * What to send of `taken`, or null to wait for a sharper frame. A frame with no blur estimate, or one within the
   * limit, goes at once. A blurred one is waited out: the least blurred of the move's tries goes once there have been
   * MOTION_BLUR_TRIES of them or MOTION_BLUR_WAIT_MS since the first.
   */
  private _gateMotionBlur(taken: TakenKeyframe, now: number): TakenKeyframe | null {
    if (!this._isBlurred(taken)) {
      this._blurred = null
      return taken
    }
    // A wait left from long ago (the queue was full, or tracking lost) starts afresh, so an old frame is not sent.
    const wait = this._blurred && now - this._blurred.since < 2 * MOTION_BLUR_WAIT_MS &&
      this._blurred.best.meta.epoch === taken.meta.epoch &&
      this._blurred.best.meta.arRunId === taken.meta.arRunId ? this._blurred : null
    const best = wait && wait.best.motionBlurPx! <= taken.motionBlurPx! ? wait.best : taken
    const tries = (wait?.tries ?? 0) + 1
    const since = wait?.since ?? now
    if (tries < MOTION_BLUR_TRIES && now - since < MOTION_BLUR_WAIT_MS) {
      this._blurred = { best, tries, since }
      return null
    }
    this._blurred = null
    console.log(`[keyframes] no sharp frame in ${tries} tries; sending one with ${best.motionBlurPx!.toFixed(1)} px of motion blur`)
    return best
  }

  private _exceedsDelta(a: Pose, b: Pose, cadence: { minDistanceM: number; minRotationDeg: number }): boolean {
    const dx = b.position.x - a.position.x
    const dy = b.position.y - a.position.y
    const dz = b.position.z - a.position.z
    if (Math.sqrt(dx * dx + dy * dy + dz * dz) >= cadence.minDistanceM) return true

    // The full turn between the two orientations (src/shared/pose-math.ts): the same angle the old 2·acos(|q1·q2|)
    // gave for unit quaternions, without its loss of precision near zero or its 90 degrees for a zero quaternion.
    return rotationAngleDeg(a.rotation, b.rotation) >= cadence.minRotationDeg
  }

  // ── Capture + encode ────────────────────────────────────────────────────────

  private async _captureKeyframe(sessionId: string): Promise<TakenKeyframe> {
    const requested = ++this._requests
    const encoder = this.provider.captureKeyframe
    const frame: RawFrame | EncodedKeyframe = encoder
      ? await encoder.call(this.provider, {
        maxLongEdgePx: this._given.maxLongEdgePx ?? NATIVE_KEYFRAME_LONG_EDGE_PX,
        quality: this._given.jpegQuality ?? NATIVE_KEYFRAME_JPEG_QUALITY,
        depth: this._opts.depth,
      })
      : this._opts.depth
        ? await this.provider.captureFrame(undefined, { depth: true })
        : await this.provider.captureFrame()
    // The live camera may move (or change lens) while JPEG and depth are encoding.
    // Snapshot every fallback alongside the image, before another await.
    const { timestamp } = frame
    const pose = copyPose(frame.pose)
    const fovYDeg = this.provider.getCameraFovY()
    const aspect = this.provider.getCameraAspect()
    const capturedAt = Date.now()
    // The epoch the provider stamped on the frame with its pose, not the one it is in by
    // the time the JPEG has been encoded: a discontinuity in between would otherwise label
    // a frame from the old coordinate frame with the new one. Read before any await.
    const epoch = typeof frame.epoch === 'number' && Number.isFinite(frame.epoch) && frame.epoch >= 0
      ? Math.floor(frame.epoch)
      : epochOf(this.provider)
    // The run is read where the epoch is, for the same reason: the frame belongs to the scan that was live when it was taken.
    const arRunId = this._opts.runId()
    // And so is the unit the pose is in, which 8th Wall's absolute scale changes while tracking settles.
    const scaleMode = scaleModeNow(this.provider)

    // A frame that carries its own lens is the camera's picture (WebXR camera access, ../ar/webxr.ts), not a video
    // element's: it is kept at the size and quality the native apps keep theirs.
    const ownCamera = !('jpeg' in frame) && frame.intrinsics !== undefined
    const maxLongEdgePx = ownCamera ? this._given.maxLongEdgePx ?? NATIVE_KEYFRAME_LONG_EDGE_PX : this._opts.maxLongEdgePx
    const jpegQuality = ownCamera ? this._given.jpegQuality ?? NATIVE_KEYFRAME_JPEG_QUALITY : this._opts.jpegQuality

    const picture: Picture = 'jpeg' in frame
      ? {
        blob: new Blob([frame.jpeg as unknown as BlobPart], { type: 'image/jpeg' }),
        width: frame.width,
        height: frame.height,
        sourceWidth: frame.sourceWidth,
        sourceHeight: frame.sourceHeight,
        lens: frame.intrinsics && { ...frame.intrinsics },
        exposure: frame.exposure && { ...frame.exposure },
        motionBlurPx: frame.motionBlurPx,
      }
      : {
        // The size the JPEG is encoded at, which the intrinsics below describe.
        ...fitLongEdge(frame.width, frame.height, maxLongEdgePx),
        sourceWidth: frame.width,
        sourceHeight: frame.height,
        // The lens of a picture the runtime knows it for, in the uploaded pixels.
        ...(frame.intrinsics ? { lens: lensAt(frame.intrinsics, fitLongEdge(frame.width, frame.height, maxLongEdgePx)) } : {}),
        // The one frame encoder (./frame-image.ts), in one pass: a keyframe is never re-encoded smaller.
        blob: await encodeFrameJpeg(frame.pixels, frame.width, frame.height, { maxLongEdgePx, quality: jpegQuality }),
      }
    const { width: w, height: h, lens, exposure, motionBlurPx } = picture

    let depth: EncodedKeyframeDepth | undefined
    if (this._opts.depth && frame.depth) {
      try {
        // Do not persist a registered claim for a different colour lens.
        // A rejected map still leaves the independently captured JPEG intact.
        if (frame.depth.registration === 'color-frame' &&
            !depthFitsPhoto(frame.depth, lens ?? lensAt(frame.depth.intrinsics, {width:w, height:h}))) {
          throw new Error('depth registration and camera calibration disagree')
        }
        depth = await encodeKeyframeDepth(frame.depth, { width: w, height: h })
        if (this.onAcceptedView) {
          const patch = this.coverageTarget?.()
          const hit = patch && patch.epoch === epoch && patch.run === arRunId && requested > patch.since
            ? projectToFrame({pose, intrinsics:depth.meta.intrinsics}, patch.point, {farM:16}) : null
          const grid = coverageDepth(frame.depth, depth.meta.intrinsics, patch && hit ? {...hit,key:patch.key} : undefined)
          if (grid) this.coverageGrids.set(depth, grid)
        }
      } catch (e) {
        console.warn('[keyframes] depth not sent with this frame:', e)
      }
    }

    const meta = {
      timestamp,
      capturedAt,
      pose,
      // Which stretch of tracking the pose is in (src/ar/frame-epoch.ts). Frames of one
      // session with different epochs are not in one coordinate frame, and the session
      // record has no other way to say so. 0 from a provider with no epoch signal.
      epoch,
      // The run the scan store was in, with the epoch a re-anchored scan began in on the end (`<run>.<epoch>`).
      ...(arRunId ? { arRunId } : {}),
      // What one unit of the pose is worth, as the configuration that produced it (src/world/scale-mode.ts): the record
      // of which runtime posed the frame. The floor plan of a scan with no calibration reads it (server/floor_plan.ts).
      // Absent when the provider names none.
      ...(scaleMode ? { scaleMode } : {}),
      intrinsics: {
        fovYDeg,
        aspect,
        width: w,
        height: h,
        sourceWidth: picture.sourceWidth,
        sourceHeight: picture.sourceHeight,
        // The runtime's own lens for this frame, in the uploaded pixels. `perFrame`: a phone refocuses as it walks, so
        // it moves a little from frame to frame (server/colmap/pose_refine.ts reads it).
        ...(lens ? { fx: lens.fx, fy: lens.fy, cx: lens.cx, cy: lens.cy, perFrame: true } : {}),
      },
      ...(exposure ? { exposure } : {}),
      ...(motionBlurPx !== undefined ? { motionBlurPx } : {}),
    }
    return {
      requested,
      blob: picture.blob,
      meta,
      sessionId,
      ...(depth ? { depth } : {}),
      ...(motionBlurPx !== undefined ? { motionBlurPx } : {}),
    }
  }

  // ── Upload worker (single in-flight) ────────────────────────────────────────

  private async _pump(): Promise<void> {
    if (this._uploading) return
    this._uploading = true
    try {
      while (this._queue.length > 0) {
        const kf = this._queue[0]
        // A frame whose session has already closed is dropped, never sent to the one now open.
        if (kf.sessionId !== this._sessionId) {
          this._queue.shift()
          continue
        }
        // While the server wants a sign-in, or gives no answer, a frame is kept without being sent. One goes all the
        // same after a while, which is how the stream learns that it can send again.
        const wait = this.held === null ? undefined : this._waitingFor()
        if (wait && this._unopened.has(kf.sessionId)) this._askToOpen()
        kf.keep = wait
        const ok = wait ? false : await this._uploadWithRetry(kf)
        // Kept meanwhile, by a stop that did not wait for this upload, and the server has it after all.
        if (ok && kf.keeping && await kf.keeping) await this.held?.release(kf.sessionId, kf.meta['index'] as number, kf.server)
        const kept = !ok && kf.keep !== undefined && await this._keep(kf)
        // Removed by identity: stop() may have replaced the queue while this upload was in flight.
        const at = this._queue.indexOf(kf)
        if (at !== -1) this._queue.splice(at, 1)
        if (kept && this._openOwed) {
          this._openOwed = false
          void this.held?.send()
        }
        // Counted only against the session the frame belongs to, and not when abandon() cancelled it.
        if (!kept && kf.sessionId === this._sessionId && !this._halted) {
          if (ok) {
            this._sent++
            const grid = kf.depth && this.coverageGrids.get(kf.depth)
            const accepted = { ...kf.meta, requested: kf.requested, ...(grid ? { coverageDepth: grid } : {}) }
            this._callListener('onAcceptedView', () => this.onAcceptedView?.(accepted))
            this._callListener('onAcceptedImage', () => this.onAcceptedImage?.(accepted, kf.blob))
            if (this._signInNeeded || this._kept) this._takenAgain()
          } else {
            this._failed++
            this._offlineUntil = Date.now() + OFFLINE_RETRY_MS
          }
        }
        this._emit()
      }
    } finally {
      this._uploading = false
      this._wakeDrain?.()
    }
  }

  /** Why a frame is kept without being tried: the server just refused the sign-in, or just gave no answer. */
  private _waitingFor(): 'sign-in' | 'offline' | undefined {
    const now = Date.now()
    // The session is not on the server yet: the store opens it there with what it has kept, and is asked to now and then.
    if (this._sessionId && this._unopened.has(this._sessionId) && this.held?.openedAs?.(this._sessionId) === undefined) return 'offline'
    if (now < this._refusedUntil) return 'sign-in'
    return now < this._unreachableUntil ? 'offline' : undefined
  }

  /**
   * Hands a frame to the device's store, once however often it is asked: stop() keeps the one in flight while _pump
   * still has it. False when there is none, or nothing more may be kept or sent.
   */
  private _keep(kf: QueuedKeyframe): Promise<boolean> {
    return kf.keeping ??= this._hold(kf)
  }

  private async _hold(kf: QueuedKeyframe): Promise<boolean> {
    if (!this.held || this._halted) return false
    const result = await this.held.holdFrame({
      sessionId: kf.sessionId,
      index: kf.meta['index'] as number,
      image: kf.blob,
      meta: kf.meta,
      why: kf.keep,
      server: kf.server,
      ...(this._unopened.has(kf.sessionId) ? { unopened: true } : {}),
      receiptOwner: kf.receiptOwner, uploadOnly: !kf.checkReceipt,
      ...(kf.depth ? { depth: kf.depth } : {}),
    })
    if (result === 'held') {
      this._heldSessions.add(kf.sessionId)
      this._kept = true
      // Kept after its session had closed: the finalize is kept once more, so that the server counts this frame too.
      if (this._closed?.sessionId === kf.sessionId) await this.held.holdFinalize(kf.sessionId, this._closed.body, this._closed.server, this._closed.receiptOwner)
    }
    this._heldFull = result === 'full'
    if (kf.sessionId === (this._sessionId ?? this._closed?.sessionId)) {
      if (result === 'full') this._skipped++
      else if (result === 'failed') this._failed++
    }
    return true
  }

  /** Has the store try to open a session that began with no server, at most as often as a frame would be tried. */
  private _askToOpen(): void {
    if (Date.now() < this._unreachableUntil) return
    this._unreachableUntil = Date.now() + OFFLINE_RETRY_MS
    // After this frame is kept: a store with nothing to send opens nothing.
    this._openOwed = true
  }

  /** Where a session is on the server: the id it was opened under, for one that began with no server. */
  private _pathOf(sessionId: string): string {
    return `/sessions/${this.held?.openedAs?.(sessionId) ?? sessionId}`
  }

  /** The server took a frame after a refusal or a wait: what was kept is sent now. */
  private _takenAgain(): void {
    this._signInNeeded = false
    this._refusedUntil = 0
    this._heldFull = false
    this._kept = false
    void this.held?.send()
  }

  private async _uploadWithRetry(kf: QueuedKeyframe): Promise<boolean> {
    // Even a later 413 downgrade must not treat a JPEG receipt as a depth acknowledgement.
    const checkReceipt = !kf.depth && !!kf.receiptOwner
    for (let attempt = 0; attempt < UPLOAD_RETRIES; attempt++) {
      // Once its session has closed, the frame is not sent to it again. Nor after abandon(): no consent, no frame.
      if (kf.sessionId !== this._sessionId || this._halted) return false
      // One controller per attempt, with its own timeout, so abandon() can cancel the request that is in flight.
      const attemptControl = new AbortController()
      const timeout = setTimeout(() => attemptControl.abort(), UPLOAD_TIMEOUT_MS)
      this._inflight = attemptControl
      try {
        const form = new FormData()
        form.append('image', kf.blob, `kf-${kf.meta['index']}.jpg`)
        form.append('meta', JSON.stringify(kf.meta))
        if (kf.depth) {
          form.append('depth', kf.depth.blob, `kf-${kf.meta['index']}.depth`)
          form.append('depthMeta', JSON.stringify(kf.depth.meta))
        }
        kf.checkReceipt = checkReceipt
        const resp = await fetch(apiUrl(`${this._pathOf(kf.sessionId)}/keyframes`), {
          method: 'POST',
          // Not for the offline queue, which would send it from a worker after the app was closed.
          headers: noQueueHeaders(),
          body: form,
          signal: attemptControl.signal,
        })
        // A queued-offline response is 2xx, so resp.ok alone counted this frame
        // as sent. Only a worker that does not know the header above gives one:
        // the frame is not sent, and is kept like one the server gave no answer
        // to. Returning early also skips the retry loop, which would only queue
        // another copy.
        if (isQueuedOffline(resp)) {
          if (this.held) {
            kf.keep = 'offline'
            this._unreachableUntil = Date.now() + OFFLINE_RETRY_MS
          }
          return false
        }
        this._unreachableUntil = 0
        if (resp.ok) return true
        // The server wants a sign-in. Sending it again at once would hear the same: it is kept for later.
        if (SIGN_IN_STATUSES.includes(resp.status)) {
          this._signInNeeded = true
          if (this.held) {
            kf.keep = 'sign-in'
            this._refusedUntil = Date.now() + REFUSED_RETRY_MS
            return false
          }
        }
        // Not the server's own answer: it was not reached. Kept at once, as a frame that got no answer is, rather than tried
        // again while more arrive behind it.
        if (this.held && !this._halted && await notTheServersAnswer(resp)) {
          kf.keep = 'offline'
          this._unreachableUntil = Date.now() + OFFLINE_RETRY_MS
          return false
        }
        // Too large with its depth: the whole request may be past the server's per-keyframe cap
        // (UPLOAD_MAX_FRAME_BYTES), so the colour frame goes again at once, alone. That is not one of the
        // attempts, so a 413 on the last of them still sends it. It happens once: the depth is gone.
        if (resp.status === 413 && kf.depth) {
          console.warn('[keyframes] the server refused the frame with its depth as too large; sending it without')
          delete kf.depth
          attempt--
          continue
        }
        if (!keyframeUploadRetryable(resp.status)) return false
      } catch {
        // No answer: a network error, or the timeout. With somewhere to keep it, the frame is kept at once rather
        // than tried again while more arrive behind it, and the walk goes on being photographed. Without, it is tried
        // again after the back-off below.
        if (this.held && !this._halted) {
          kf.keep = 'offline'
          this._unreachableUntil = Date.now() + OFFLINE_RETRY_MS
          return false
        }
      } finally {
        clearTimeout(timeout)
        if (this._inflight === attemptControl) this._inflight = null
      }
      // A cancelled upload is not retried, and does not wait out a back-off first.
      if (this._halted) return false
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt))
    }
    return false
  }

  private _emit(about: Pick<StreamerStatus, 'startRefused'> = {}): void {
    const status: StreamerStatus = {
      ...about,
      active: this._state === 'active',
      sessionId: this._sessionId,
      sent: this._sent,
      queued: this._queue.length,
      skipped: this._skipped,
      failed: this._failed,
      offline: Date.now() < Math.max(this._offlineUntil, this._unreachableUntil),
      signInNeeded: this._signInNeeded,
    }
    this._callListener('onStatus', () => this.onStatus?.(status))
  }

  /**
   * Runs a listener so that a throw from it is logged and goes no further. The state
   * has already changed when a listener runs, so a bad listener must not turn a live
   * session into a failed start, or stop a finalize from being sent.
   */
  private _callListener(name: string, call: () => void): void {
    try {
      call()
    } catch (e) {
      console.warn('[keyframes] listener threw in', name, e)
    }
  }
}
