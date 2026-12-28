/**
 * "Solve on this Mac": which of a scan's camera frames to give the desktop app's solver, from what the server's frames
 * route says of them (GET /worlds/:slug/frames/:scanId). Pure, so it is tested without a page.
 *
 * The server is one the person typed in, so nothing in its answer is trusted: a frame is taken only when its picture is
 * a keyframe of this scan's own session (the editor builds the URL it fetches, and does not fetch the one it was given),
 * and every number is checked and bounded. The rules are the solver's, which checks them again against the pictures
 * (mobile/ios/SplatKit/Sources/SplatSolve/Core/SessionFolder.swift): one tracking epoch, a believable lens, and at
 * most MAC_SOLVE_MAX_FRAMES covering distinct views.
 */
import { majorityEpoch, recordEpoch } from '../shared/keyframe-epoch.ts'
import { sampleEvenly } from '../shared/sample-even.ts'
import { SESSION_ID_RE } from '../shared/session-id.ts'

/** The solver's caps: SolveSettings.maxFrames on a Mac with 8 GB or more, CaptureSummary.minimumFrames. */
export const MAC_SOLVE_MAX_FRAMES = 600
export const MAC_SOLVE_MIN_FRAMES = 12
/** The most frames a session holds (the server's MAX_KEYFRAMES_PER_SESSION). */
export const SESSION_MAX_FRAMES = 2000

/** The name the server writes a keyframe under (KEYFRAME_FILE_RE, server/wp-a-keyframes.ts). */
const KEYFRAME_FILE = /^kf-(\d{5})\.jpg$/
/** What both web AR providers report as the vertical field of view until they measure it. */
const PLACEHOLDER_FOV_Y_DEG = 60

export interface MacSolveIntrinsics {
  width?: number
  height?: number
  fovYDeg?: number
  fx?: number
  fy?: number
  cx?: number
  cy?: number
}

/** One frame as the desktop app takes it. The app names the file itself, from the index. */
export interface MacSolveFrame {
  index: number
  epoch: number
  pose: {
    position: { x: number; y: number; z: number }
    rotation: { x: number; y: number; z: number; w: number }
  }
  intrinsics: MacSolveIntrinsics
}

export interface MacSolvePlan {
  frames: MacSolveFrame[]
  /** What the person should know about these frames, in sentences. */
  warnings: string[]
}

/** Why a scan's frames cannot be solved, in a sentence for the person. */
export class MacSolveRefusal extends Error {
  override name = 'MacSolveRefusal'
}

/** The keyframe file names of a session's frames, in the order of `frames`. */
export function keyframeFileName(index: number): string {
  return `kf-${String(index).padStart(5, '0')}.jpg`
}

/** The path of one keyframe of `sessionId`, built by the editor. */
export function keyframePath(sessionId: string, index: number): string {
  if (!SESSION_ID_RE.test(sessionId)) throw new MacSolveRefusal('This scan names no capture session.')
  return `/sessions/${encodeURIComponent(sessionId)}/keyframes/${keyframeFileName(index)}`
}

type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)

const finite = (value: unknown, limit: number): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= limit ? value : undefined

const positive = (value: unknown, limit: number): number | undefined => {
  const n = finite(value, limit)
  return n !== undefined && n > 0 ? n : undefined
}

function pose(value: unknown): MacSolveFrame['pose'] | null {
  if (!isObject(value) || !isObject(value['position']) || !isObject(value['rotation'])) return null
  const p = value['position'], r = value['rotation']
  const [x, y, z] = [finite(p['x'], 1e5), finite(p['y'], 1e5), finite(p['z'], 1e5)]
  const [qx, qy, qz, qw] = [finite(r['x'], 2), finite(r['y'], 2), finite(r['z'], 2), finite(r['w'], 2)]
  if (x === undefined || y === undefined || z === undefined) return null
  if (qx === undefined || qy === undefined || qz === undefined || qw === undefined) return null
  const norm = Math.hypot(qx, qy, qz, qw)
  if (Math.abs(norm - 1) > 0.001) return null
  return { position: { x, y, z }, rotation: { x: qx, y: qy, z: qz, w: qw } }
}

/** An older server reports no `posed`, and a record without a pose as this: at the origin, unturned. */
function isDefaultPose(p: MacSolveFrame['pose']): boolean {
  return p.position.x === 0 && p.position.y === 0 && p.position.z === 0
    && p.rotation.x === 0 && p.rotation.y === 0 && p.rotation.z === 0 && p.rotation.w === 1
}

function intrinsics(value: unknown): MacSolveIntrinsics {
  if (!isObject(value)) return {}
  const out: MacSolveIntrinsics = {}
  const width = positive(value['width'], 65_536), height = positive(value['height'], 65_536)
  // The server reports 1 x 1 for a record without a size: leave it to the picture's own.
  if (width !== undefined && height !== undefined && width > 1 && height > 1) {
    out.width = width
    out.height = height
  }
  const fov = positive(value['fovYDeg'], 179)
  if (fov !== undefined) out.fovYDeg = fov
  for (const key of ['fx', 'fy', 'cx', 'cy'] as const) {
    const n = positive(value[key], 1e6)
    if (n !== undefined) out[key] = n
  }
  return out
}

interface ReadFrame extends MacSolveFrame {
  posed: boolean
  /** Whether the server says which epoch the frame is in. */
  epochKnown: boolean
}

/** One frame of the server's answer, or null when it is not a keyframe of `sessionId` that reads. */
export function readFrame(value: unknown, sessionId: string): ReadFrame | null {
  if (!isObject(value) || typeof value['rgbUrl'] !== 'string') return null
  const prefix = `/sessions/${encodeURIComponent(sessionId)}/keyframes/`
  const url = value['rgbUrl']
  if (!url.startsWith(prefix)) return null
  const file = KEYFRAME_FILE.exec(url.slice(prefix.length))
  if (!file) return null
  const read = pose(value['pose'])
  const posed = read !== null && (typeof value['posed'] === 'boolean' ? value['posed'] : !isDefaultPose(read))
  return {
    index: Number(file[1]),
    epoch: recordEpoch(value),
    epochKnown: typeof value['epoch'] === 'number',
    pose: read ?? { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    posed,
    intrinsics: intrinsics(value['intrinsics']),
  }
}

// Only thin an oversubscribed capture. Keep the first and last, and compare
// against the last distinct pose so that a slow walk or turn still accumulates.
function sampleViews(frames: ReadFrame[], limit: number): ReadFrame[] {
  if (frames.length <= limit) return frames
  const distinct = [frames[0]!]
  for (const frame of frames.slice(1, -1)) {
    const { position: p, rotation: q } = frame.pose
    const { position: a, rotation: b } = distinct.at(-1)!.pose
    const dot = Math.abs(q.x*b.x + q.y*b.y + q.z*b.z + q.w*b.w) /
      (Math.hypot(q.x, q.y, q.z, q.w) * Math.hypot(b.x, b.y, b.z, b.w))
    if (Math.hypot(a.x-p.x, a.y-p.y, a.z-p.z) >= 0.025 || dot < Math.cos(Math.PI / 180)) distinct.push(frame)
  }
  distinct.push(frames.at(-1)!)
  if (distinct.length >= limit) return sampleEvenly(distinct, limit)
  // Spare slots still help the trainer. Fill them across the pauses, in capture order.
  const kept = new Set(distinct)
  return [...distinct, ...sampleEvenly(frames.filter(f => !kept.has(f)), limit - distinct.length)]
    .sort((a, b) => a.index - b.index)
}

const plural = (n: number, what: string) => `${n.toLocaleString('en-US')} ${what}${n === 1 ? '' : 's'}`

/**
 * The frames to solve from the frames route's answer for the session `sessionId`. Throws {@link MacSolveRefusal} with
 * the reason when there are not enough to solve.
 */
export function planMacSolve(
  payload: unknown,
  sessionId: string,
  { maxFrames = MAC_SOLVE_MAX_FRAMES }: { maxFrames?: number } = {},
): MacSolvePlan {
  if (!SESSION_ID_RE.test(sessionId)) throw new MacSolveRefusal('This scan names no capture session.')
  const list = isObject(payload) && Array.isArray(payload['frames']) ? payload['frames'].slice(0, SESSION_MAX_FRAMES) : []
  if (list.length === 0) throw new MacSolveRefusal('The server has no camera frames for this scan.')
  const byIndex = new Map<number, ReadFrame>()
  let unreadable = 0
  for (const entry of list) {
    const frame = readFrame(entry, sessionId)
    if (!frame) unreadable += 1
    else byIndex.set(frame.index, frame)
  }
  const read = [...byIndex.values()].sort((a, b) => a.index - b.index)
  if (read.length === 0) throw new MacSolveRefusal('The server\'s frames for this scan could not be read.')

  const posed = read.filter((frame) => frame.posed)
  if (posed.length === 0) {
    throw new MacSolveRefusal('These frames do not say where the camera was when they were taken. A video or photo '
      + 'upload is posed on the server instead.')
  }
  const epoch = majorityEpoch(posed.map((frame) => frame.epoch))
  const inEpoch = posed.filter((frame) => frame.epoch === epoch)

  const hasLens = (f: ReadFrame) => f.intrinsics.fx !== undefined || f.intrinsics.fy !== undefined || f.intrinsics.fovYDeg !== undefined
  const fromFov = (f: ReadFrame) => f.intrinsics.fx === undefined && f.intrinsics.fy === undefined
  const isPlaceholder = (f: ReadFrame) => fromFov(f) && f.intrinsics.fovYDeg === PLACEHOLDER_FOV_Y_DEG
  let lensed = inEpoch.filter(hasLens)
  if (lensed.length === 0) {
    throw new MacSolveRefusal('These frames give no focal length or field of view, so the camera cannot be modelled. '
      + 'Capture again with a current version of Companion Scan.')
  }
  if (lensed.every(isPlaceholder)) {
    throw new MacSolveRefusal('Every frame reports the placeholder field of view of 60 degrees, so the camera\'s lens '
      + 'was never measured. Capture again.')
  }
  lensed = lensed.filter((f) => !isPlaceholder(f))
  if (lensed.length < MAC_SOLVE_MIN_FRAMES) {
    throw new MacSolveRefusal(`Only ${plural(lensed.length, 'usable frame')}, and at least ${MAC_SOLVE_MIN_FRAMES} are `
      + 'needed. Capture more of the scene.')
  }
  const budget = Math.min(MAC_SOLVE_MAX_FRAMES, Math.floor(maxFrames))
  if (!(budget >= MAC_SOLVE_MIN_FRAMES)) throw new MacSolveRefusal('The frame budget is too small to solve.')
  const frames = sampleViews(lensed, budget)

  const warnings: string[] = []
  const fov = frames.filter(fromFov).length
  if (fov > 0) {
    warnings.push(`${plural(fov, 'frame')} had no measured focal length. It is estimated from the field of view, which `
      + 'can blur the splat.')
  }
  const otherEpoch = posed.length - inEpoch.length
  if (otherEpoch > 0) {
    warnings.push(`${plural(otherEpoch, 'frame')} from another stretch of tracking are left out: their positions do not `
      + 'line up with the rest.')
  }
  if (read.some((frame) => !frame.epochKnown)) {
    warnings.push('This server does not say which stretch of tracking each frame is in. If tracking was lost during '
      + 'the capture, update the Scan server and solve again.')
  }
  const unposed = read.length - posed.length
  if (unposed > 0) warnings.push(`${plural(unposed, 'frame')} without a camera position are left out.`)
  if (unreadable > 0) warnings.push(`${plural(unreadable, 'frame')} could not be read and are left out.`)
  if (frames.length < lensed.length) {
    warnings.push(`${frames.length.toLocaleString('en-US')} of ${lensed.length.toLocaleString('en-US')} frames are used, `
      + 'prioritizing different viewpoints across the capture.')
  }
  return {
    frames: frames.map(({ index, epoch: e, pose: p, intrinsics: k }) => ({ index, epoch: e, pose: p, intrinsics: k })),
    warnings,
  }
}
