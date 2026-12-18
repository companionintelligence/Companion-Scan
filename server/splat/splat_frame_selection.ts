/**
 * The opt-in sharpness filter of the splat training dataset (`SPLAT_TRAIN_MIN_SHARPNESS`).
 *
 * Photo and video ingest drop blurred frames as they write a session, so their sessions are left
 * whole here (`ingestedSession`). Live-captured keyframes reach
 * the dataset builder unfiltered, from every scanner client, so this filter runs here: one place,
 * with no client change. The measure is ingest's own, `frameSharpness`
 * (scripts/ingest-quality.mjs, variance of the Laplacian), so one threshold means one thing.
 *
 * A separate safety check, nativeMotionSettings, handles a measured high-motion
 * fallback photo when there is a stable, sharper duplicate and no override.
 * SPLAT_TRAIN_RELATIVE_SHARPNESS optionally compares near-identical views.
 * It is off unless an absolute or relative threshold above zero is set. When on, a blurred frame leaves the dataset only
 * when both of these still hold without it:
 *
 *   1. Coverage. Frames are grouped by where the camera stood and which way it looked (`viewBin`).
 *      A group with no frame measured at or over the threshold keeps its sharpest blurred one, so
 *      no view, and therefore no direction, loses all of its measured frames.
 *   2. Number. The dataset keeps at least `minFrames` of the measured frames, and at least half of
 *      them (`keptFrameFloor`), or all of them when there are `minFrames` or fewer. Plain walls
 *      score low even in a sharp frame, so a threshold alone could empty a dataset.
 *
 * A frame that cannot be measured is used, as ingest uses it, but may be one the trainer cannot
 * load either, so it counts toward neither of the two.
 *
 * Nothing is deleted from the session: the filter only chooses what the trainer is given.
 */

import * as fs from 'node:fs/promises'
import { frameDetail, frameSharpness } from '../../scripts/ingest-quality.mjs'
import type { SplatBlurFilterRecord } from '../../src/world/types.ts'
import { intFromEnv, numFromEnv } from '../run_with_deadline.ts'

/** The default of `SPLAT_TRAIN_MIN_FRAMES`. */
export const DEFAULT_SPLAT_MIN_FRAMES = 30

/** The filter never leaves less than this share of the frames it measured. */
export const MIN_KEPT_FRACTION = 0.5

/** The `session.json` sources the ingest scripts write; their frames were filtered as they were ingested. */
export const INGEST_FILTERED_SOURCES: readonly string[] = ['video-ingest', 'photo-ingest']

// The view grouping. A cell is a metre across the floor and two metres high, so that a second storey
// is not mistaken for the first. In a solved (scale-free) frame these are not metres: smaller cells
// only keep more frames, and one cell for the whole room still keeps every direction.
const CELL_M = 1
const CELL_HEIGHT_M = 2
const SECTOR_DEG = 45
/** Above this elevation, either way, the view is "looking up" or "looking down" rather than level. */
const LEVEL_DEG = 30
/** Above this elevation a compass heading means nothing, so all such views share one group. */
const VERTICAL_DEG = 75

export interface BlurFilterSettings {
  minSharpness: number
  relativeSharpness?: number
  motionOnly?: boolean
  minFrames: number
}

/**
 * The settings in force, `option ?? environment`. Null means the filter is off, which is the case
 * when neither gives a threshold above zero.
 */
export function blurFilterSettings(opts: { minSharpness?: number; minFrames?: number } = {}): BlurFilterSettings | null {
  const minSharpness = opts.minSharpness ?? numFromEnv('SPLAT_TRAIN_MIN_SHARPNESS', 0)
  // Preserve an explicit zero override, even on a server using the relative filter.
  if (opts.minSharpness !== undefined && !(opts.minSharpness > 0)) return null
  const ratio = numFromEnv('SPLAT_TRAIN_RELATIVE_SHARPNESS', 0)
  const relativeSharpness = ratio > 0 && ratio <= 0.5 ? ratio : undefined
  if (!(minSharpness > 0) && !relativeSharpness) return null
  const minFrames = opts.minFrames ?? intFromEnv('SPLAT_TRAIN_MIN_FRAMES', DEFAULT_SPLAT_MIN_FRAMES)
  return { minSharpness, minFrames, ...(relativeSharpness ? { relativeSharpness } : {}) }
}

/** The fewest frames the filter may leave of `measured` ones. */
export function keptFrameFloor(measured: number, minFrames: number): number {
  return Math.min(measured, Math.max(minFrames, Math.ceil(measured * MIN_KEPT_FRACTION)))
}

/**
 * The view group of a row-major 4×4 camera-to-world matrix in the OpenGL convention, world +Y up:
 * the cell the camera stood in, and the direction it looked (its -Z axis) as an elevation band and a
 * 45-degree heading sector centred on the axes.
 */
export function viewBin(transform: number[][]): string {
  const [px, py, pz] = [transform[0][3], transform[1][3], transform[2][3]]
  const cell = `${Math.floor(px / CELL_M)},${Math.floor(py / CELL_HEIGHT_M)},${Math.floor(pz / CELL_M)}`

  const [fx, fy, fz] = [-transform[0][2], -transform[1][2], -transform[2][2]]
  const length = Math.hypot(fx, fy, fz) || 1
  const elevation = (Math.asin(Math.max(-1, Math.min(1, fy / length))) * 180) / Math.PI
  if (elevation > VERTICAL_DEG) return `${cell}/zenith`
  if (elevation < -VERTICAL_DEG) return `${cell}/nadir`

  const band = elevation > LEVEL_DEG ? 'up' : elevation < -LEVEL_DEG ? 'down' : 'level'
  const heading = (Math.atan2(fx, -fz) * 180) / Math.PI
  const sector = Math.floor(((heading + 360 + SECTOR_DEG / 2) % 360) / SECTOR_DEG)
  return `${cell}/${band}/${sector}`
}

export interface FrameInput {
  file: string
  transform: number[][]
  motion?: { px: number; w: number; h: number; fx: number; fy: number; cx: number; cy: number }
}

/** Same limit as the native capture gate (src/capture/keyframes.ts), in
 * uploaded pixels. Capture keeps its best try after a long move. Only consider
 * replacing that fallback when another capture of the same view was stable. */
function highMotion(m: NonNullable<FrameInput['motion']>) {
  return m.px > Math.max(m.w, m.h) * 3 / 1280
}

function stableAlternative(a: FrameInput, b: FrameInput) {
  const x = a.motion, y = b.motion
  if (!x || !y || !highMotion(x) || highMotion(y) || x.w !== y.w || x.h !== y.h) return false
  // A change of zoom, principal point or roll can show different content
  // despite a common forward axis. Allow small per-frame autofocus changes.
  if (Math.abs(x.fx - y.fx) > .02 * x.fx || Math.abs(x.fy - y.fy) > .02 * x.fy ||
      Math.abs(x.cx - y.cx) > .01 * x.w || Math.abs(x.cy - y.cy) > .01 * x.h) return false
  let right = 0
  for (let j = 0; j < 3; j++) right += a.transform[j][0] * b.transform[j][0]
  return right >= Math.cos(8 * Math.PI / 180) && nearby(a, b)
}

/** Never override an explicit setting (including zero), re-measure an
 * undersized walk, or decode an entire session without a possible replacement. */
export function nativeMotionSettings(
  frames: readonly FrameInput[],
  opts: { minSharpness?: number; minFrames?: number },
): BlurFilterSettings | null {
  if (opts.minSharpness !== undefined || process.env.SPLAT_TRAIN_MIN_SHARPNESS !== undefined ||
      process.env.SPLAT_TRAIN_RELATIVE_SHARPNESS !== undefined) return null
  const minFrames = opts.minFrames ?? intFromEnv('SPLAT_TRAIN_MIN_FRAMES', DEFAULT_SPLAT_MIN_FRAMES)
  if (frames.length <= minFrames) return null
  const stable = new Map<string, FrameInput[]>()
  for (const frame of frames) {
    if (!frame.motion || highMotion(frame.motion)) continue
    const key = viewBin(frame.transform)
    const list = stable.get(key) ?? []
    list.push(frame)
    stable.set(key, list)
  }
  if (!frames.some(f => f.motion && highMotion(f.motion) &&
    stable.get(viewBin(f.transform))?.some(b => stableAlternative(f, b)))) return null
  return { minSharpness: 0, relativeSharpness: .25, minFrames, motionOnly: true }
}

export interface MeasuredFrame extends FrameInput {
  /** Null when the frame could not be measured. Such a frame is always kept, and vouches for nothing. */
  sharpness: number | null
  signature?: Float32Array
}

export interface SharpFrameSelection {
  /** One entry per input frame, in input order. */
  keep: boolean[]
  dropped: SplatBlurFilterRecord['droppedFrames']
  keptBlurred: SplatBlurFilterRecord['keptBlurredFrames']
}

/** A coarse heading sector can span 45 degrees and one metre. Require much
 * closer agreement for a relative comparison. An actual replacement must be
 * retained, so a chain of successively sharper frames cannot erase a path. */
function nearby(a: FrameInput, b: FrameInput): boolean {
  let distance2 = 0, direction = 0
  for (let j = 0; j < 3; j++) {
    distance2 += (a.transform[j][3] - b.transform[j][3]) ** 2
    direction += a.transform[j][2] * b.transform[j][2]
  }
  return distance2 <= 0.12 ** 2 && direction >= Math.cos(8 * Math.PI / 180)
}

function equivalentView(a: MeasuredFrame, b: MeasuredFrame, motionOnly = false): boolean {
  if (a.signature?.length !== 64 || b.signature?.length !== 64) return false
  if (!(motionOnly ? stableAlternative(a, b) : nearby(a, b))) return false
  let difference = 0, sum = 0, sumSq = 0
  for (let j = 0; j < 64; j++) {
    const intensity = a.signature[j]
    difference += (intensity - b.signature[j]) ** 2
    sum += intensity
    sumSq += intensity * intensity
  }
  // Do not classify a blank wall by comparing two different sensor noise levels.
  const contrast2 = sumSq / 64 - (sum / 64) ** 2
  return contrast2 >= 8 ** 2 && difference / 64 <= Math.min(12 ** 2, contrast2 * 0.25)
}

/**
 * Choose which measured frames the dataset keeps. Pure: the same frames give the same choice, with
 * ties going to the earlier frame.
 */
export function selectSharpFrames(frames: readonly MeasuredFrame[], settings: BlurFilterSettings): SharpFrameSelection {
  const sharp = frames.map((f) => f.sharpness !== null && f.sharpness >= settings.minSharpness)
  const keep = frames.map((f, i) => f.sharpness === null || sharp[i])
  const bins = frames.map((f) => viewBin(f.transform))
  const ratio = settings.relativeSharpness
  if (ratio && ratio > 0 && ratio <= 0.5) {
    const candidates = frames.map((_, i) => i)
      .filter((i) => sharp[i])
      .sort((a, b) => frames[b].sharpness! - frames[a].sharpness! || a - b)
    const retained = new Map<string, MeasuredFrame[]>()
    for (const i of candidates) {
      const frame = frames[i], nearby = retained.get(bins[i]) ?? []
      if (nearby.some((f) => frame.sharpness! < ratio * f.sharpness! && equivalentView(frame, f, settings.motionOnly))) {
        keep[i] = sharp[i] = false
      } else {
        nearby.push(frame)
        retained.set(bins[i], nearby)
      }
    }
  }
  // Both guarantees rest on measured frames only.
  const covered = new Set(bins.filter((_, i) => sharp[i]))
  let kept = sharp.filter(Boolean).length

  // Sharpest first, so the first blurred frame met in an uncovered group is that group's best.
  const blurred = frames.map((_, i) => i)
    .filter((i) => !keep[i])
    .sort((a, b) => frames[b].sharpness! - frames[a].sharpness! || a - b)

  const heldBack = new Map<number, 'coverage' | 'min-frames'>()
  const holdBack = (i: number, reason: 'coverage' | 'min-frames') => {
    keep[i] = true
    kept++
    heldBack.set(i, reason)
  }
  for (const i of blurred) {
    if (covered.has(bins[i])) continue
    covered.add(bins[i])
    holdBack(i, 'coverage')
  }
  const floor = keptFrameFloor(frames.filter((f) => f.sharpness !== null).length, settings.minFrames)
  for (const i of blurred) {
    if (kept >= floor) break
    if (!keep[i]) holdBack(i, 'min-frames')
  }

  const dropped: SharpFrameSelection['dropped'] = []
  const keptBlurred: SharpFrameSelection['keptBlurred'] = []
  frames.forEach((f, i) => {
    const reason = heldBack.get(i)
    if (reason) keptBlurred.push({ file: f.file, reason, sharpness: round(f.sharpness!) })
    else if (!keep[i]) dropped.push({ file: f.file, reason: 'blurred', sharpness: round(f.sharpness!) })
  })
  return { keep, dropped, keptBlurred }
}

/**
 * Measure a session's posed frames and choose which to train on. `keep` has one entry per frame.
 * A session whose frames came through video or photo ingest is left whole, and the record says why.
 */
export async function filterSessionFrames(
  sessionDir: string,
  frames: readonly FrameInput[],
  settings: BlurFilterSettings,
): Promise<{ keep: boolean[]; record: SplatBlurFilterRecord }> {
  const record: SplatBlurFilterRecord = {
    minSharpness: settings.minSharpness,
    ...(settings.motionOnly ? { motionOnly: true } : {}),
    ...(settings.relativeSharpness ? { relativeSharpness: settings.relativeSharpness } : {}),
    minFrames: 0, // set on each return path: it depends on how many frames could be measured
    offeredFrames: frames.length,
    droppedFrames: [],
    keptBlurredFrames: [],
    unmeasuredFrames: [],
  }
  const keepAll = () => frames.map(() => true)

  const ingested = await ingestedSession(sessionDir)
  if (ingested !== null) {
    record.skippedReason = `${ingested}: the sharpness filter here is for live-captured keyframes; ` +
      'ingest has its own (--min-sharpness, INGEST_MIN_SHARPNESS)'
    record.minFrames = keptFrameFloor(frames.length, settings.minFrames)
    return { keep: keepAll(), record }
  }

  const measured: MeasuredFrame[] = []
  let failure = ''
  // One at a time: a decode is already multi-threaded, and a session can hold 2000 frames.
  for (const { file, transform, motion } of frames) {
    let sharpness: number | null = null
    let signature: Float32Array | undefined
    try {
      const path = `${sessionDir}/${file}`
      if (settings.relativeSharpness) {
        const detail = await frameDetail(path)
        sharpness = detail.sharpness
        signature = detail.signature
      } else sharpness = await frameSharpness(path)
    } catch (err) {
      failure ||= err instanceof Error ? err.message : String(err)
      record.unmeasuredFrames.push(file)
    }
    measured.push({ file, transform, motion, sharpness, signature })
  }
  record.minFrames = keptFrameFloor(frames.length - record.unmeasuredFrames.length, settings.minFrames)
  // A host with no working image decoder would otherwise look like a session with no blur in it.
  if (frames.length > 0 && record.unmeasuredFrames.length === frames.length) {
    record.skippedReason = `no frame could be measured: ${failure}`
  }

  const selection = selectSharpFrames(measured, settings)
  record.droppedFrames = selection.dropped
  record.keptBlurredFrames = selection.keptBlurred
  return { keep: selection.keep, record }
}

/**
 * How to name a session whose frames came through ingest, or null for a live capture (and for a
 * missing or unreadable `session.json`).
 *
 * `source` alone does not say: finishing a station capture overwrites it with `station-dome`,
 * whether the photos were uploaded or streamed. The `droppedBlurry` count both ingest scripts write
 * survives that rewrite, and no live-capture route writes one.
 */
async function ingestedSession(sessionDir: string): Promise<string | null> {
  let session: { source?: unknown; droppedBlurry?: unknown }
  try {
    session = JSON.parse(await fs.readFile(`${sessionDir}/session.json`, 'utf8')) as typeof session
  } catch {
    return null
  }
  const source = typeof session?.source === 'string' ? session.source : null
  if (source !== null && INGEST_FILTERED_SOURCES.includes(source)) return `${source} session`
  if (typeof session?.droppedBlurry !== 'number') return null
  return `${source ?? 'unnamed'} session of ingested frames`
}

function round(sharpness: number): number {
  return Math.round(sharpness * 10) / 10
}
