/**
 * Splat clean-up: takes stray blobs out of a trained splat before splat-finish writes the small files from it, so they
 * reach neither the phone nor the editor. The trained `<base>.splat.ply` is only read; the compressed PLY and the SOG are
 * made from a cleaned copy in a temporary folder.
 *
 * Five rules, in this order, each recording what it removed:
 *   nonFinite  splat-transform -N: NaN and most infinite values
 *   faint      splat-transform -V: raw opacity -3.5 or less (about 3% opaque)
 *   oversized  splat-transform -V: longer than 1.5 m along an axis. Only where the splat's unit is the metre
 *   unseen     fewer than 3 training cameras had the blob's centre in their picture. Written here: the tool has no such
 *              filter. In metres a camera counts only from 0.1 m
 *   floaters   splat-transform -G: adds nothing to any solid 5 cm voxel. Needs a GPU, and the metre. As set here it
 *              takes semi-transparent haze, not solid strays (FLOATER_PARAMS says why)
 *
 * The opacity, size and three-camera thresholds are those of Auki Network's splatter-server (filter_splats.py and
 * local_main.py at 866d1243, rewritten here; its notice follows, and is in NOTICE.md). The size test here is per axis,
 * where theirs takes the root mean square, and there is no smallest size: a wall is made of flat discs. Theirs also
 * counts a camera only within 5 m. On a rendered room that took out the view through the window (2 to 4 dB on those
 * pixels), so there is no far limit here.
 *
 * SplatKit bakes a background sphere into the end of its PLY, metres beyond any camera. No rule touches those rows.
 */

/*
 * MIT License
 *
 * Copyright (c) 2026 Auki Network Limited
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { majorityEpoch, recordEpoch } from '../../src/shared/keyframe-epoch.ts'
import type { ScaleKind } from '../../src/world/scale-mode.ts'
import { splatPoseFrame, type SplatTrainFacts } from '../../src/world/splat-frame.ts'
import type { SplatCleanReport, SplatCleanRule, SplatCleanRuleName } from '../../src/world/types.ts'
import { keyframesScaleKind } from '../floor_plan.ts'
import { readBytes } from '../fs_util.ts'
import { type PlyHeader, parsePlyHeader, readPlyCentres } from './splat_ply_stats.ts'
import { deriveIntrinsics, type KeyframeRecord, poseToMatrix, readKeyframes, recordHasPose } from './splat_train_dataset.ts'

/** Raw (logit) opacity a blob must exceed: sigmoid(-3.5) is about 0.03. */
export const MIN_RAW_OPACITY = -3.5
/** Longest a blob may be along any axis, metres. */
export const MAX_SIZE_METRES = 1.5
/** Cameras that must have had a blob in their picture. */
export const MIN_VIEWS = 3
/** Nearest a camera counts from, metres. There is no farthest: see the module comment. */
export const NEAR_METRES = 0.1
/**
 * The floater filter's voxel edge (m), solid opacity and least contribution. At 0.5 and 0.1 it took half the solid strays
 * of a made-up splat, and also took up to 0.9 dB off the view through the window of trained ones, and 0.6 dB off a lamp.
 * As set it cost the trained ones 0.03 dB at most.
 */
export const FLOATER_PARAMS = '0.05,0.3,0.03'
/**
 * No rule but `nonFinite` takes more than this share of what is left. Stray blobs are a few in a hundred at most; a rule
 * that wants more is looking at the wrong cameras, the wrong unit or a scene it does not fit, so it is left unapplied.
 */
export const MAX_REMOVED_SHARE = 0.25

/** A training camera in the frame of the PLY: where it is, its axes, and its lens as shares of the picture. */
export interface CleanCamera {
  centre: [number, number, number]
  /** Unit vectors of the camera's right, up and backward axes. It looks along -back. */
  right: [number, number, number]
  up: [number, number, number]
  back: [number, number, number]
  fx: number
  fy: number
  cx: number
  cy: number
}

/** What the rules need to know beyond the splat itself. */
export interface SplatCleanInputs {
  cameras: CleanCamera[] | { skipped: string }
  /** The splat's unit is the metre. */
  metres: boolean
  /** Rows at the end of the PLY that no rule touches, or null when the run did not record how many there are. */
  backgroundCount: number | null
}

/** A splat-train manifest, as far as the clean-up reads it. */
export interface CleanTrainFacts extends SplatTrainFacts {
  status?: string
  backgroundCount?: unknown
}

export interface CleanSplatOptions extends SplatCleanInputs {
  /** The trained splat. Only read. */
  inputPath: string
  /** A folder of the caller's for the copies and the result; the caller removes it. */
  workDir: string
  /** The adapter the floater filter runs on. Unset or 'cpu' leaves the filter out. */
  gpu?: string
  /** Runs splat-transform with these arguments (the CLI's path is the caller's to add). */
  runTool: (args: string[]) => Promise<{ code: number; stderr: string }>
  signal?: AbortSignal
}

export interface CleanSplatResult {
  report: SplatCleanReport
  /** The cleaned copy, when a rule removed anything. Otherwise the small files are made from the trained splat. */
  path?: string
}

// ─── Cameras and unit ─────────────────────────────────────────────────────

/** A camera from a row-major camera-to-world matrix with OpenGL axes, and a lens in the pixels of a w x h picture. */
export function cameraFromMatrix(
  matrix: number[][],
  lens: { flX: number; flY: number; cx: number; cy: number; w: number; h: number },
): CleanCamera | null {
  const column = (i: number): [number, number, number] => [matrix?.[0]?.[i] ?? NaN, matrix?.[1]?.[i] ?? NaN, matrix?.[2]?.[i] ?? NaN]
  const camera: CleanCamera = {
    right: column(0),
    up: column(1),
    back: column(2),
    centre: column(3),
    fx: lens.flX / lens.w,
    fy: lens.flY / lens.h,
    cx: lens.cx / lens.w,
    cy: lens.cy / lens.h,
  }
  return Object.values(camera).flat().every(Number.isFinite) ? camera : null
}

/** The same camera in a frame turned 180° about Z, as SplatKit writes its PLY. */
export function turnedAboutZ(camera: CleanCamera): CleanCamera {
  const turn = ([x, y, z]: [number, number, number]): [number, number, number] => [-x, -y, z]
  return { ...camera, centre: turn(camera.centre), right: turn(camera.right), up: turn(camera.up), back: turn(camera.back) }
}

/** Brush's cameras: the transforms.json its dataset was built from, which is the frame its PLY is written in. */
async function datasetCameras(sessionDir: string, frameCount: unknown): Promise<SplatCleanInputs['cameras']> {
  let frames: Array<Record<string, unknown>>
  try {
    const text = await fs.readFile(join(sessionDir, 'brush-dataset', 'transforms.json'), 'utf8')
    frames = (JSON.parse(text) as { frames: Array<Record<string, unknown>> }).frames
    if (!Array.isArray(frames)) throw new Error('no frames')
  } catch {
    return { skipped: 'the training dataset (brush-dataset/transforms.json) is not there to read the cameras from' }
  }
  if (frames.length !== frameCount) {
    return { skipped: `the dataset on disk has ${frames.length} frames and this splat was trained on ${String(frameCount)}` }
  }
  const cameras = frames.map((f) =>
    cameraFromMatrix(f['transform_matrix'] as number[][], {
      flX: Number(f['fl_x']), flY: Number(f['fl_y']), cx: Number(f['cx']), cy: Number(f['cy']), w: Number(f['w']), h: Number(f['h']),
    })
  ).filter((c) => c !== null)
  return cameras.length > 0 ? cameras : { skipped: 'the training dataset holds no readable camera' }
}

/** SplatKit's cameras: the recorded poses of the tracking epoch with the most frames, turned as its PLY is. */
function splatKitCameras(records: KeyframeRecord[]): SplatCleanInputs['cameras'] {
  const posed = records.filter(recordHasPose)
  const epoch = majorityEpoch(posed.map(recordEpoch))
  const cameras = posed.filter((r) => recordEpoch(r) === epoch).flatMap((r) => {
    const w = r.intrinsics?.width, h = r.intrinsics?.height
    if (!w || !h) return []
    const camera = cameraFromMatrix(poseToMatrix(r.pose ?? {}), { ...deriveIntrinsics(r.intrinsics ?? {}, w, h), w, h })
    return camera ? [turnedAboutZ(camera)] : []
  })
  return cameras.length > 0 ? cameras : { skipped: 'no recorded frame has both a pose and a picture size' }
}

type InputOptions = { train: CleanTrainFacts | null; sessionDir: string | null; scaleKind?: ScaleKind }

/**
 * Reads what the rules need from a splat-train manifest and its session. `scaleKind` is the unit the scan's own
 * calibration gives, when it has one. It does not throw: the clean-up is optional and must not cost the finish.
 */
export async function splatCleanInputs(opts: InputOptions): Promise<SplatCleanInputs> {
  try {
    return await readInputs(opts)
  } catch (e) {
    const reason = `the run's records could not be read: ${e instanceof Error ? e.message : String(e)}`
    return { cameras: { skipped: reason }, metres: false, backgroundCount: null }
  }
}

async function readInputs(opts: InputOptions): Promise<SplatCleanInputs> {
  const train = opts.train
  if (!train || train.status !== 'ok') {
    return { cameras: { skipped: 'no finished splat-train manifest says how this splat was made' }, metres: false, backgroundCount: null }
  }
  const records = opts.sessionDir ? await readKeyframes(opts.sessionDir) : []
  // A length means metres only in the phone's own frame, and only where the runtime that posed it measured in metres.
  const unit = splatPoseFrame(train) === 'capture'
    ? opts.scaleKind ?? keyframesScaleKind(records) ?? (train.tool === 'splatkit' ? 'metric' : undefined)
    : undefined
  const metres = unit === 'metric' || unit === 'estimated-metric'

  let cameras: SplatCleanInputs['cameras']
  if (!opts.sessionDir) cameras = { skipped: 'the capture session is not there to read the cameras from' }
  else if (train.tool === 'brush') cameras = await datasetCameras(opts.sessionDir, (train as { frameCount?: unknown }).frameCount)
  else if (train.tool === 'splatkit') cameras = splatKitCameras(records)
  else cameras = { skipped: `whether ${train.tool ?? 'this trainer'} writes its splat in its dataset's frame has not been checked` }

  // Only SplatKit bakes a background into its PLY.
  const background = train.tool === 'splatkit' ? train.backgroundCount : 0
  return {
    cameras,
    metres,
    backgroundCount: typeof background === 'number' && Number.isInteger(background) && background >= 0 ? background : null,
  }
}

// ─── The three-camera rule ────────────────────────────────────────────────

/** How long the counting runs before it lets the server answer something else. */
const CENTRES_PER_TURN = 2000

/**
 * Which centres at least MIN_VIEWS cameras had in their picture: 1 to keep, 0 to drop. A camera's view is its frustum
 * only, with nothing hidden behind anything else, so a blob behind a wall that the walk faced is counted as seen.
 */
export async function viewMask(
  xyz: Float64Array,
  cameras: CleanCamera[],
  metres: boolean,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const near = metres ? NEAR_METRES : 0
  const count = xyz.length / 3
  const keep = new Uint8Array(count)
  for (let i = 0; i < count; i++) {
    if (i % CENTRES_PER_TURN === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      signal?.throwIfAborted()
    }
    const x = xyz[i * 3]!, y = xyz[i * 3 + 1]!, z = xyz[i * 3 + 2]!
    let views = 0
    for (const camera of cameras) {
      const dx = x - camera.centre[0], dy = y - camera.centre[1], dz = z - camera.centre[2]
      const depth = -(dx * camera.back[0] + dy * camera.back[1] + dz * camera.back[2])
      if (!(depth > near)) continue
      const u = camera.cx + camera.fx * (dx * camera.right[0] + dy * camera.right[1] + dz * camera.right[2]) / depth
      if (!(u >= 0 && u < 1)) continue
      const v = camera.cy - camera.fy * (dx * camera.up[0] + dy * camera.up[1] + dz * camera.up[2]) / depth
      if (!(v >= 0 && v < 1)) continue
      if (++views === MIN_VIEWS) {
        keep[i] = 1
        break
      }
    }
  }
  return keep
}

// ─── PLY rows ─────────────────────────────────────────────────────────────

/** A binary PLY of one vertex element, split into its header text and its rows. */
interface Rows {
  header: PlyHeader
  text: string
  body: Uint8Array
}

function plyRows(bytes: Uint8Array): Rows | null {
  const header = parsePlyHeader(bytes)
  if (!header || header.format !== 'binary_little_endian' || header.stride <= 0) return null
  if (bytes.byteLength !== header.dataOffset + header.vertexCount * header.stride) return null
  const text = new TextDecoder().decode(bytes.subarray(0, header.dataOffset))
  return { header, text, body: bytes.subarray(header.dataOffset) }
}

/** A PLY's header, reading only the start of the file. */
async function headerOf(path: string): Promise<PlyHeader | null> {
  const file = await fs.open(path, 'r')
  try {
    const head = new Uint8Array(65536)
    const { bytesRead } = await file.read(head, 0, head.byteLength, 0)
    return parsePlyHeader(head.subarray(0, bytesRead))
  } finally {
    await file.close()
  }
}

/** Writes a PLY with the header of `like` and the rows `parts` yield, which must number `count`. */
async function writePly(path: string, like: Rows, count: number, parts: Iterable<Uint8Array>): Promise<void> {
  const file = await fs.open(path, 'w')
  try {
    await file.writeFile(like.text.replace(/element vertex \d+/, `element vertex ${count}`))
    for (const part of parts) await file.writeFile(part)
  } finally {
    await file.close()
  }
}

/** The rows `keep` marks, a few megabytes at a time. */
function* keptRows(rows: Rows, keep: Uint8Array): Generator<Uint8Array> {
  const stride = rows.header.stride
  const block = new Uint8Array(stride * 16384)
  let at = 0
  for (let i = 0; i < keep.length; i++) {
    if (!keep[i]) continue
    block.set(rows.body.subarray(i * stride, (i + 1) * stride), at)
    at += stride
    if (at === block.byteLength) {
      yield block
      at = 0
    }
  }
  if (at > 0) yield block.subarray(0, at)
}

// ─── The run ──────────────────────────────────────────────────────────────

const filterValue = (spec: string): string[] => ['-V', spec]

export async function cleanSplat(opts: CleanSplatOptions): Promise<CleanSplatResult> {
  const header = await headerOf(opts.inputPath).catch(() => null)
  // A file that is cut short, or holds more than its vertices, is one a rewrite would change.
  const whole = header && header.format === 'binary_little_endian' &&
    (await fs.stat(opts.inputPath).catch(() => null))?.size === header.dataOffset + header.vertexCount * header.stride
  if (!header || !whole) return { report: { status: 'skipped', error: 'the trained splat is not a binary PLY this can rewrite' } }
  const missing = ['opacity', 'scale_0', 'scale_1', 'scale_2'].filter((name) => !header.propertyNames.includes(name))
  if (missing.length > 0) return { report: { status: 'skipped', error: `the trained splat has no ${missing.join(', ')}` } }

  const total = header.vertexCount
  const background = opts.backgroundCount === null ? null : Math.min(opts.backgroundCount, total)
  const protectedRows = background ?? 0
  const stride = header.stride
  const report: SplatCleanReport = {
    status: 'ok',
    inputCount: total,
    metres: opts.metres,
    ...(protectedRows > 0 ? { backgroundCount: protectedRows } : {}),
    ...(Array.isArray(opts.cameras) ? { cameraCount: opts.cameras.length } : {}),
  }
  const rules: Partial<Record<SplatCleanRuleName, SplatCleanRule>> = {}
  report.rules = rules

  // The rows the rules may touch, and the background held back from them. The tool reads files, so the rows are
  // written out when there is a background.
  let current = opts.inputPath
  let count = total - protectedRows
  let tail: Uint8Array | null = null

  /** Takes the file a rule wrote, unless it removed more than a rule may. */
  const accept = async (name: SplatCleanRuleName, output: string, capped: boolean): Promise<void> => {
    const left = (await headerOf(output))?.vertexCount ?? null
    if (left === null) throw new Error(`the ${name} rule wrote no readable PLY`)
    const removed = count - left
    if (capped && removed > count * MAX_REMOVED_SHARE) {
      const share = Math.round((100 * removed) / count)
      rules[name] = { removed: 0, skipped: `it would have removed ${removed} of ${count} blobs (${share}%), more than strays make up` }
      await fs.rm(output, { force: true })
      return
    }
    rules[name] = { removed }
    if (current !== opts.inputPath) await fs.rm(current, { force: true })
    current = output
    count = left
  }

  const tool = async (name: SplatCleanRuleName, actions: string[], capped: boolean, global: string[] = []) => {
    opts.signal?.throwIfAborted()
    const output = join(opts.workDir, `${name}.ply`)
    const run = await opts.runTool([...global, '-w', current, ...actions, output])
    if (run.code !== 0) throw new Error(`splat-transform (${name}) exited ${run.code}: ${run.stderr.slice(-400)}`)
    await accept(name, output, capped)
  }

  // A rule that needs what is not known says why, rather than guessing.
  const unknownBackground = background === null
    ? 'this run did not record how many background blobs it has, and the rule could remove them'
    : null
  const noMetre = opts.metres ? null : 'the splat\'s unit is not known to be the metre'

  try {
    if (protectedRows > 0) {
      const rows = plyRows(await readBytes(opts.inputPath))
      if (!rows) throw new Error('the trained splat could not be read')
      tail = new Uint8Array(rows.body.subarray(count * stride)) // a copy, so the whole file is not held with it
      current = join(opts.workDir, 'body.ply')
      await writePly(current, rows, count, [rows.body.subarray(0, count * stride)])
    }
    await tool('nonFinite', ['-N'], false)
    await tool('faint', filterValue(`opacity_raw,gte,${MIN_RAW_OPACITY}`), true)

    const whyNotSize = unknownBackground ?? noMetre
    if (whyNotSize) rules.oversized = { removed: 0, skipped: whyNotSize }
    else await tool('oversized', [0, 1, 2].flatMap((i) => filterValue(`scale_${i},lte,${MAX_SIZE_METRES}`)), true)

    const whyNotViews = unknownBackground ?? (Array.isArray(opts.cameras) ? null : opts.cameras.skipped)
    if (whyNotViews) rules.unseen = { removed: 0, skipped: whyNotViews }
    else if (Array.isArray(opts.cameras)) {
      const bytes = await readBytes(current)
      const rows = plyRows(bytes)
      const centres = rows ? readPlyCentres(bytes) : null
      if (!rows || !centres) throw new Error('the three-camera rule could not read the splat')
      const keep = await viewMask(centres.xyz, opts.cameras, opts.metres, opts.signal)
      const output = join(opts.workDir, 'unseen.ply')
      await writePly(output, rows, keep.reduce((sum, k) => sum + k, 0), keptRows(rows, keep))
      await accept('unseen', output, true)
    }

    const gpu = opts.gpu && opts.gpu !== 'cpu' ? opts.gpu : null
    const whyNotFloaters = unknownBackground ?? noMetre
      ?? (gpu ? null : 'no GPU is named (SPLAT_FINISH_GPU is unset or cpu), and the filter needs one')
    if (whyNotFloaters) rules.floaters = { removed: 0, skipped: whyNotFloaters }
    else {
      // A GPU that will not run it costs this rule alone.
      try {
        await tool('floaters', ['-G', FLOATER_PARAMS], true, ['-g', gpu!])
      } catch (e) {
        opts.signal?.throwIfAborted()
        rules.floaters = { removed: 0, skipped: e instanceof Error ? e.message : String(e) }
      }
    }

    report.outputCount = count + protectedRows
    if (report.outputCount === total) return { report }
    if (count === 0) throw new Error('the rules would leave none of the splat')

    let path = current
    if (tail) {
      const cleaned = plyRows(await readBytes(current))
      if (!cleaned || cleaned.header.propertyNames.join() !== header.propertyNames.join() || cleaned.header.stride !== stride) {
        throw new Error('the cleaned splat no longer has the columns of the trained one, so its background cannot be put back')
      }
      path = join(opts.workDir, 'cleaned.ply')
      await writePly(path, cleaned, count + protectedRows, [cleaned.body, tail])
    }
    return { report, path }
  } catch (e) {
    return { report: { status: 'error', inputCount: total, error: e instanceof Error ? e.message : String(e) } }
  }
}

/** The sentence the finish job's result gains about the clean-up. */
export function cleanNote(report: SplatCleanReport | undefined): string {
  if (!report) return ''
  if (report.status !== 'ok') return ` Clean-up did not run: ${report.error}. The small files hold the whole splat.`
  const removed = (report.inputCount ?? 0) - (report.outputCount ?? 0)
  const left = Object.entries(report.rules ?? {}).filter(([, rule]) => rule.skipped).map(([name]) => name)
  const skipped = left.length > 0 ? ` Rules left out: ${left.join(', ')} (the finish manifest says why).` : ''
  return ` Clean-up removed ${removed.toLocaleString('en-US')} of ${(report.inputCount ?? 0).toLocaleString('en-US')} ` +
    `blobs from the small files; the trained .splat.ply keeps them all.${skipped}`
}
