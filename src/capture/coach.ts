/**
 * The camera's coach line (the design's section 5, A09 and A11): one sentence that says what to do now, picked by one
 * function in one order, so the signals never fight over it. It took over from the old HUD's `motionHintText`, which
 * picked one motion line the same way: a dark room is told about light, never to move slowly.
 *
 * `coachLine` is pure: it ranks what the walk says right now. `Coach` adds time: the first 5 s show only start lines, a
 * line stays 4 s unless the next one blocks, the server has to have been behind for 10 s, and Tracking slipped is said
 * once after a recovery: a loss that ended or a frame shift. Nothing here decides anything about the scan. The verdict is today's, passed in.
 *
 * The Sending pill's state is here too (`SendingWatch`), because the coach's line 7 and the pill say the same thing.
 */
import { OBJECT_ARC_HINT, viewHint, type PhotoGuide } from './room-photo-views.ts'
import { SWEEP_HINT, type MissingSweep } from './room-sweep.ts'
import type { DriftRisk, LightingLevel } from './quality-monitor.ts'
import type { GapDirection } from './footprint-tiles.ts'
import type { StreamerStatus } from './keyframes.ts'
import type { ScanQualitySummary } from '../world/types.ts'

/** A line stays this long before another that doesn't block may take its place. */
export const COACH_HOLD_MS = 4_000
const REVISIT_WINDOW_MS = 8_000
const REVISIT_INTERVAL_MS = 20_000
/** The walk's first seconds, by the Recording timer, show only start lines: nothing is judged yet. */
export const COACH_START_MS = 5_000
/** How long "Now walk slowly along the walls." stays after the first pose. */
export const COACH_WALLS_MS = 5_000
/** A walk this long is told to finish soon. */
export const COACH_LONG_WALK_MS = 8 * 60_000
/** Auto has to have held at its cap of unread photos this long before the server is said to be behind. */
export const COACH_CATCHING_UP_MS = 10_000
/** A second recovery this soon after Tracking slipped was said is the same slip, and isn't said again. */
export const COACH_SLIPPED_MERGE_MS = 8_000
/**
 * Mirrors and glass is said for one hold and then not again for this long. The sign for it is only how much light and
 * dark one photo has in it: on two walks of an office (2026-12-15) it fired on 115 of 155 photos and the line was up
 * for 46% of the second walk over the floor's progress.
 */
export const COACH_MIRRORS_EVERY_MS = 60_000
/**
 * The same for Your server is catching up: a server that reads photos slower than the walk takes them is behind for the
 * rest of the walk and the line asks for nothing but to keep walking. Said without a pause it hides the lines under it
 * (the gaps, the floor's progress, Looks complete).
 */
export const COACH_CATCHING_UP_EVERY_MS = 60_000
/** A frame failed and none has been sent since, for this long: photos for 3D aren't reaching the server. */
export const SENDING_STALL_MS = 10_000

export type CoachVerdict = ScanQualitySummary['status']
export type CoachKind = 'start' | 'guide' | 'gap' | 'block' | 'ready'
export type CoachIcon = 'moon' | 'locate-off' | 'circle-check' | 'spinner'

/** The design's words, in section 5's order. Each line is one state of the coach. */
export const COACH_COPY = {
  tooDark: 'Too dark to scan. Turn on a light.',
  lostPlace: 'Tracking lost. Hold still a moment.',
  loading: 'Getting the camera ready. The first time can take a minute.',
  sideToSide: 'Move the camera slowly from side to side.',
  slowDown: 'Slow down a little.',
  catchingUp: 'Your server is catching up. Keep walking.',
  longWalk: 'Long walk. Finish soon so it stays accurate.',
  mapGap: 'Walk to the outlined tiles on the map.',
  mirrors: 'Mirrors and glass can fool the scan. Pass them slowly.',
  bitDark: "It's a bit dark. More light helps.",
  slipped: 'Tracking slipped, so parts may be out of place.',
  walls: 'Now walk slowly along the walls.',
  keepGoing: 'Keep going. The floor is filling in.',
  nearly: 'Nearly there.',
  complete: "Looks complete. Finish when you're ready.",
} as const

export const HEADSET_COACH = {
  loading: 'Checking live tracking on your headset.',
  sideToSide: 'Look slowly from side to side.',
  lostPlace: 'Headset tracking lost. Hold still for a moment.',
  walls: 'Look along the walls. Move only where it’s clear.',
  preview: 'Preview only. Camera images unavailable.',
} as const

/** Line 7, with the server's name: Photos for 3D aren't reaching beta-red. Check the connection. `signIn`: it wants one first. */
export function notReachingText(server: string, signIn = false): string {
  return `Photos for 3D aren't reaching ${server || 'your server'}. ${signIn ? 'Sign in after the walk.' : 'Check the connection.'}`
}

/** Line 9: The floor to your left isn't covered yet. (also right, ahead, behind) */
export function gapText(direction: GapDirection): string {
  if (direction === 'ahead') return "The floor ahead isn't covered yet."
  if (direction === 'behind') return "The floor behind you isn't covered yet."
  return `The floor to your ${direction} isn't covered yet.`
}

export interface CoachLine {
  /** Stable for a state, so a caller can tell a change from a repeat. */
  id: string
  text: string
  kind: CoachKind
  icon: CoachIcon | null
}

export interface CoachInput {
  /** Guidance can be chosen before a session starts. Only the provider can confirm a tracking-only preview. */
  headset?: boolean
  trackingOnly?: boolean
  cameraTimedOut?: boolean
  /** From the Scan a room tap until the AR session has started. */
  loading: boolean
  /** The Recording timer, in ms. */
  walkMs: number
  /** Ms since the first pose, or null before it. */
  sinceFirstPoseMs: number | null
  lighting: LightingLevel
  /** Tracking was lost after it started and has stayed lost for `TRACKING_LOST_HOLD_MS` (./quality-monitor.ts). */
  lostSustained: boolean
  driftRisk: DriftRisk
  /** The last frame looked reflective. */
  reflective: boolean
  /** Auto has held at its cap of unread photos for `COACH_CATCHING_UP_MS` and it is this line's turn to be said. */
  catchingUp: boolean
  /** The Sending pill reads Not sending. `sign-in`: because the server wants one first. */
  notReaching: boolean | 'sign-in'
  /** The server's name, for line 7 (beta-red). */
  serverName: string
  /** `gapDirection` of the live tiles: two outlined tiles or more one way, or null. */
  gap: GapDirection | null
  /** Whether a direction can be named: false on 8th Wall, whose pose is too rough (the map's `directionTrusted`). */
  directionTrusted: boolean
  /** The runtime says its own tracking is good right now. */
  trackingUsable: boolean
  /** Tracking came back from a loss, or the frame shifted under the walk, and that hasn't been said yet. */
  slipped: boolean
  /** Today's verdict, as the old chip showed it (`displayedStatus`). */
  verdict: CoachVerdict
  /** Directions still to try on a tracked room walk. A sweep never establishes measured floor coverage. */
  sweep?: MissingSweep | null
  /** Accepted camera angles are separate from pose-only sweeps and measured planes. */
  photos?: PhotoGuide | null
  /** Live framing only. Never a quality verdict or a completion requirement. */
  revisit?: string
  /** Private retained photos. Framing advice only, independent of the verdict. */
  roomPass?: string
  /**
   * An Object walk. Its own line takes the place of the room's walls and floor lines, which ask for walls and a floor it
   * doesn't scan, whenever the photo guide says nothing: photos for 3D off, paused or not reaching the server (#968).
   */
  object?: boolean
}

const line = (id: string, text: string, kind: CoachKind, icon: CoachIcon | null = null): CoachLine => ({ id, text, kind, icon })

/** What an object walk says for the walls and floor lines. It is the photo guide's first line, which says more once photos are sent. */
const OBJECT_LINE = line('sweep-photo-arc', OBJECT_ARC_HINT, 'guide')

/** The start lines: before the camera is ready, before the first pose and the first seconds after it. */
function startLine(input: CoachInput): CoachLine {
  const words = input.headset ? HEADSET_COACH : COACH_COPY
  if (input.loading) return line('loading', words.loading, 'start', 'spinner')
  if (input.sinceFirstPoseMs === null) return line('side-to-side', words.sideToSide, 'start')
  return input.object ? OBJECT_LINE : line('walls', words.walls, 'start')
}

/**
 * Today's verdict in words, one for one: Sparse is Keep going, Review is Nearly there and Ready is Looks complete. An
 * Object walk has no floor to fill in, so its Sparse asks it to keep moving around the object instead.
 */
export function verdictLine(verdict: CoachVerdict, object = false): CoachLine {
  if (verdict === 'ready') return line('complete', COACH_COPY.complete, 'ready', 'circle-check')
  if (verdict === 'needs-review') return line('nearly', COACH_COPY.nearly, 'guide')
  if (object) return OBJECT_LINE
  return line('keep-going', COACH_COPY.keepGoing, 'guide')
}

/** A blocking line, or null. These take the line at once, whatever the pace. */
export function blockingLine(input: CoachInput): CoachLine | null {
  if (input.loading) return null
  if (!input.trackingOnly && !input.cameraTimedOut && input.lighting === 'too-dark') return line('too-dark', COACH_COPY.tooDark, 'block', 'moon')
  if (input.lostSustained && input.sinceFirstPoseMs !== null) return line('lost-place', input.headset || input.trackingOnly || input.cameraTimedOut ? HEADSET_COACH.lostPlace : COACH_COPY.lostPlace, 'block', 'locate-off')
  return null
}

/**
 * The line for this moment, in section 5's order, highest first. The first 5 s (`COACH_START_MS`) show only start lines.
 * A gap is named only in Review (ticket 0007): in Sparse the floor is still filling and the coach says so, and at Ready
 * it isn't named.
 */
export function coachLine(input: CoachInput): CoachLine {
  // No camera images means no photo quality or completion verdict, even if pose tracking is excellent.
  if (input.cameraTimedOut) return blockingLine(input) ?? line('camera-timeout', 'Choose Finish to review what you have.', 'guide')
  if (input.trackingOnly) return blockingLine(input) ?? line('headset-preview', HEADSET_COACH.preview, 'guide')
  if (input.loading) return startLine(input)
  if (input.walkMs < COACH_START_MS) return startLine(input)
  const blocking = blockingLine(input)
  if (blocking) return blocking
  if (input.sinceFirstPoseMs === null) return startLine(input)
  if (input.driftRisk === 'high') return line('slow-down', COACH_COPY.slowDown, 'guide')
  if (input.catchingUp) return line('catching-up', COACH_COPY.catchingUp, 'guide')
  if (input.notReaching) return line('not-reaching', notReachingText(input.serverName, input.notReaching === 'sign-in'), 'guide')
  if (input.walkMs >= COACH_LONG_WALK_MS) return line('long-walk', COACH_COPY.longWalk, 'guide')
  if (input.revisit && !input.slipped && !input.object && !input.photos?.object && input.trackingUsable &&
      input.directionTrusted && !input.sweep && input.sinceFirstPoseMs >= COACH_WALLS_MS &&
      !['down','up','steady'].includes(input.photos?.next ?? '')) {
    return line('revisit', input.revisit, 'guide')
  }
  // A pending slip may have waited through the startup lines and their hold.
  // Defer repeatable sweep prompts so they cannot hide it indefinitely.
  if (!input.slipped && input.photos?.next && input.trackingUsable && (input.photos.object || input.sinceFirstPoseMs >= COACH_WALLS_MS)) {
    return line('sweep-photo-' + input.photos.next, viewHint(input.photos, !!input.headset)!, 'guide')
  }
  if (input.roomPass && !input.object && !input.slipped && input.trackingUsable && input.sinceFirstPoseMs >= COACH_WALLS_MS)
    return line('sweep-room-pass', input.roomPass, 'guide')
  if (!input.slipped && input.sweep && input.trackingUsable && input.sinceFirstPoseMs >= COACH_WALLS_MS) {
    const direction = input.sweep === 'ceiling' ? 'ceiling' : 'floor'
    return line(`sweep-${direction}`, SWEEP_HINT[direction], 'guide')
  }
  if (!input.object && input.verdict === 'needs-review' && input.trackingUsable && input.gap) {
    return input.directionTrusted
      ? line(`gap-${input.gap}`, gapText(input.gap), 'gap')
      : line('map-gap', COACH_COPY.mapGap, 'gap')
  }
  if (input.reflective) return line('mirrors', COACH_COPY.mirrors, 'guide')
  if (input.lighting === 'dim') return line('bit-dark', COACH_COPY.bitDark, 'guide')
  if (input.slipped) return line('slipped', COACH_COPY.slipped, 'guide')
  if (input.sinceFirstPoseMs < COACH_WALLS_MS) return startLine(input)
  return verdictLine((input.sweep || input.photos?.next) && input.verdict === 'ready' ? 'needs-review' : input.verdict, input.object)
}

/** What the walk says each tick, before the coach adds time to it. */
export type CoachSignals = Omit<CoachInput, 'catchingUp' | 'slipped' | 'sinceFirstPoseMs'> & {
  /** Auto is holding at its cap of unread photos right now. */
  unreadAtCap: boolean
  /** A pose has arrived. */
  posed: boolean
  /**
   * The frame shifts this scan counts (src/ar/frame-epoch.ts), less any a re-anchor held: one more is a recovery the
   * phone made on its own, which can move what was scanned before it (the old HUD's "Tracking was interrupted").
   */
  frameShifts: number
}

/**
 * The coach over time: the pace of the line and the signals that need a memory. Feed it every scanner tick with
 * `update`; it returns the line to show, which changes at most every `COACH_HOLD_MS` unless the next one blocks.
 */
export class Coach {
  private shown: CoachLine | null = null
  private shownAt = 0
  private firstPoseAt: number | null = null
  private unreadSince: number | null = null
  private lostSeen = false
  private slippedOwed = false
  private slippedAt: number | null = null
  private mirrorsAt: number | null = null
  private catchingUpAt: number | null = null
  private revisitAt: number | null = null
  private shifts = 0

  update(signals: CoachSignals, now: number): CoachLine {
    if (signals.posed && this.firstPoseAt === null) this.firstPoseAt = now
    if (!signals.unreadAtCap) this.unreadSince = null
    else if (this.unreadSince === null) this.unreadSince = now
    const sinceFirstPoseMs = this.firstPoseAt === null ? null : now - this.firstPoseAt
    // A recovery: tracking back after line 2, or a frame shift. Each is said once, and one that follows the line closely
    // (a loss that ends in a shift a tick later) is the same slip.
    const recovered = (): void => {
      if (this.slippedAt === null || now - this.slippedAt >= COACH_SLIPPED_MERGE_MS) this.slippedOwed = true
    }
    if (signals.frameShifts > this.shifts) recovered()
    this.shifts = signals.frameShifts
    const lost = signals.lostSustained && sinceFirstPoseMs !== null
    if (lost) {
      this.lostSeen = true
    } else if (this.lostSeen && signals.trackingUsable) {
      this.lostSeen = false
      recovered()
    }
    // A line that is said for one hold and then not again for `everyMs`.
    const itsTurn = (saidAt: number | null, everyMs: number): boolean =>
      saidAt === null || now - saidAt < COACH_HOLD_MS || now - saidAt >= everyMs
    const input: CoachInput = {
      ...signals,
      // Leave room for the ordinary sweep and progress between live cues.
      revisit: this.revisitAt === null || now - this.revisitAt < REVISIT_WINDOW_MS || now - this.revisitAt >= REVISIT_INTERVAL_MS
        ? signals.revisit : undefined,
      reflective: signals.reflective && itsTurn(this.mirrorsAt, COACH_MIRRORS_EVERY_MS),
      sinceFirstPoseMs,
      catchingUp: this.unreadSince !== null && now - this.unreadSince >= COACH_CATCHING_UP_MS
        && itsTurn(this.catchingUpAt, COACH_CATCHING_UP_EVERY_MS),
      slipped: this.slippedOwed,
    }
    let next = coachLine(input)
    const current = this.shown
    // Once the angles are in, suggest a second vantage point even on runtimes
    // whose scale makes a sideways step impossible to quantify.
    const doneSweeping = input.sweep === null && (current?.id === 'sweep-floor' || current?.id === 'sweep-ceiling')
    const donePhotos = !input.photos?.object && input.photos?.next === null && current?.id.startsWith('sweep-photo-')
    if (input.trackingUsable && (doneSweeping || donePhotos)
      && ['keep-going', 'nearly', 'complete'].includes(next.id)) {
      next = line('sweep-corners', SWEEP_HINT.corners, 'guide')
    }
    if (current && current.id === next.id) {
      // The same state: its words may have changed (the server's name), its time on screen hasn't.
      this.shown = next
      return next
    }
    const blocks = next.kind === 'block'
    const held = current !== null && current.kind !== 'block' && current.id !== 'loading' && now - this.shownAt < COACH_HOLD_MS
    // Do not carry "Looks complete" into a new tracking epoch or past the first real photo.
    const newSweep = current?.kind === 'ready' && (signals.photos?.next || signals.sweep || signals.roomPass)
    // Directional cues expire as soon as the camera or tracking changes.
    if (held && current?.id !== 'revisit' && current?.id !== 'sweep-room-pass' && !blocks && !newSweep && !input.trackingOnly && !input.cameraTimedOut) return current
    if (next.id === 'slipped') {
      this.slippedOwed = false
      this.slippedAt = now
    }
    if (next.id === 'revisit' && (this.revisitAt === null || now - this.revisitAt >= REVISIT_INTERVAL_MS)) this.revisitAt = now
    if (next.id === 'mirrors') this.mirrorsAt = now
    if (next.id === 'catching-up') this.catchingUpAt = now
    this.shown = next
    this.shownAt = now
    return next
  }
}

/** The Sending pill: none while photos for 3D aren't being sent, Offline, Not sending (a warning) or Sending. */
/** `off`: nothing is being sent, on a walk that could send. src/main.ts says that one: the watch knows only the stream. */
export type SendingState = 'none' | 'off' | 'offline' | 'not-sending' | 'sending'

/**
 * Follows `StreamerStatus` over time for the Sending pill: when a frame last went and when one last failed. A failure
 * with nothing sent since for `SENDING_STALL_MS` reads as Not sending, as does a server that wants a sign-in. Offline is
 * the phone's own network only: a server that gives no answer while the phone is online (`status.offline`, the
 * stream's back-off) reads as Not sending once it has lasted `SENDING_STALL_MS`, so the coach can say photos aren't
 * reaching it.
 */
export class SendingWatch {
  private failedSince: number | null = null
  /**
   * Since when the server has given no answer in this walk while the phone was online, until a frame is sent or another
   * server is set. The stream's flag (`status.offline`) drops each time its back-off ends and comes back with the next
   * try, so it alone would set the pill back to Sending between tries.
   */
  private unansweredSince: number | null = null
  /** A login in front of the server is why it gives no answer. */
  private loginAsked = false
  private status: StreamerStatus | null = null
  private readonly loginAsks: () => Promise<boolean>

  /** `loginAsks` (src/ui/server-setting.ts) is asked once each time the server stops answering. */
  constructor(loginAsks: () => Promise<boolean> = async () => false) {
    this.loginAsks = loginAsks
  }

  /**
   * `online` is the phone's network when the status came. While it is off the server is not being asked, so that time
   * is not counted against the server.
   */
  observe(status: StreamerStatus, now: number, online = true): void {
    const previous = this.status
    this.status = status
    const sameWalk = previous !== null && previous.sessionId === status.sessionId
    // A frame went (the server answered) or a walk began: the wait starts over. The stream's flag can still be up from
    // the back-off of an earlier failure (it lasts 10 s), so it does not start the wait again on this status.
    const answered = !sameWalk || status.sent > previous.sent
    if (answered) {
      this.failedSince = null
      this.unanswered(null)
    } else if (status.failed > previous.failed && this.failedSince === null) {
      this.failedSince = now
    }
    if (!online) this.unanswered(null)
    else if (status.offline && !answered && this.unansweredSince === null) this.unanswered(now)
  }

  private unanswered(since: number | null): void {
    this.unansweredSince = since
    this.loginAsked = false
    if (since !== null) void this.loginAsks().then((asks) => { if (this.unansweredSince === since) this.loginAsked = asks })
  }

  /** Another server was set: what the last one did not answer says nothing of this one. */
  serverChanged(): void {
    this.failedSince = null
    this.unanswered(null)
  }

  /** The server wants a sign-in, or a login in front of it does. */
  get signIn(): boolean {
    return this.loginAsked || this.status?.signInNeeded === true
  }

  state(now: number, online: boolean): SendingState {
    const status = this.status
    if (!status?.active) return 'none'
    if (!online) return 'offline'
    if (status.signInNeeded) return 'not-sending'
    if (this.unansweredSince !== null && now - this.unansweredSince >= SENDING_STALL_MS) return 'not-sending'
    if (this.failedSince !== null && now - this.failedSince >= SENDING_STALL_MS) return 'not-sending'
    return 'sending'
  }

  /**
   * Whether the server can't be reached now: the phone is offline, or the server has given no answer since a frame last
   * went. `sign-in`: it wants one first.
   */
  away(online: boolean): boolean | 'sign-in' {
    if (this.status?.active !== true) return false
    if (!online) return true
    return this.signIn ? 'sign-in' : this.unansweredSince !== null
  }
}
