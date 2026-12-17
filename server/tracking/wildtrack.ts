/**
 * WildTrack3D bridge for one room job. Everything crossing the Python boundary
 * lives in the job's private temporary directory. Only pixel boxes, timestamps,
 * intrinsics and JPEGs are staged. Labels, scan identities, poses stay in Scan.
 */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeFile } from 'node:fs/promises'
import { Vector3, Quaternion, Matrix4 } from 'three'
import { frameDetections, savedFrameTags } from '../../src/shared/quest-frame-tags.ts'
import { recordEpoch } from '../../src/shared/keyframe-epoch.ts'
import { asScaleMode, scaleKindOfMode } from '../../src/world/scale-mode.ts'
import { readObjectBox, readSidecarDetections } from '../world/sidecar_detections.ts'
import { runWithDeadline } from '../run_with_deadline.ts'
import { REPO_ROOT } from '../repo-root.ts'
import { boundedFile } from '../../scripts/lib/room-geometry.mjs'

type Box = [number, number, number, number]
type Camera = {
  file: string
  digest: string
  w: number
  h: number
  fx: number
  fy: number
  cx: number
  cy: number
  position: number[]
  rotation: number[]
}
type FrameRow = {
  file?: string
  index?: number
  capturedAt?: number
  timestamp?: number | null
  epoch?: unknown
  arRunId?: unknown
  eye?: unknown
  cameraId?: unknown
  poseSource?: unknown
  scaleMode?: unknown
  frameTags?: unknown
}
export interface TrackingOptions {
  sessionDir?: string
  workspace: string
  metadata: Record<string, unknown>
  rows: FrameRow[]
  cameras: Camera[]
  signal?: AbortSignal
}
type Frame = {
  cam: Camera
  index: number
  timeMs: number
  epoch: number
  tags: ReturnType<typeof frameDetections>
}
type Candidate = {
  frame: number
  timeMs: number
  bbox: Box
  label: string
  objectId?: string
  frames: number
  epoch: number
  source: 'frame-tag' | 'projected-box'
}
type Clip = { frames: Frame[]; prompts: Candidate[] }
type Observation = {
  frame: number
  timeMs: number
  center: number[]
  size: number[]
  rotation: number[]
  score: number
}
type Track = {
  id: string
  label: string
  objectId?: string
  epoch: number
  motion: 'moving' | 'stationary' | 'uncertain'
  observations: Observation[]
}
type Status = 'off' | 'unavailable' | 'no-prompts' | 'failed' | 'completed'
type State = { workspace: string; segments: number; candidates: Candidate[]; clips: Clip[]; metric: boolean }
export type TrackingSummary = {
  version: 1
  source: 'WildTrack3D'
  status: Status
  note: string
  prompts: number
  segments: number
  candidates: Candidate[]
  tracks: Track[]
  maskedFrames: number
}

const MAX_FRAMES = 300,
  MAX_CANDIDATES = 100,
  MAX_CLIPS = 12,
  CLIP_LENGTH = 16,
  MAX_PROMPTS = 6
const MAX_FRAME_PIXELS = 4_194_304,
  MAX_STAGED_BYTES = 256 * 1024 * 1024
const sizeOk = (cam: Camera, box: Box) => (box[2] - box[0]) * cam.w >= 24 && (box[3] - box[1]) * cam.h >= 24
const imageName = (i: number) => 'wt-' + String(i).padStart(4, '0') + '.jpg'

// Time alone cannot detect a cut between sparse views. Compare consecutive
// poses (never the first and last) so a continuous walk can turn a corner.
// At 2 Hz this allows up to 1.7 m/s and 50 degrees/s of camera rotation.
function cameraCut(a: Camera, b: Camera): boolean {
  const step = new Vector3().fromArray(a.position).distanceTo(new Vector3().fromArray(b.position))
  const turn = new Quaternion().fromArray(a.rotation).angleTo(new Quaternion().fromArray(b.rotation))
  return step > 0.85 || turn > (25 * Math.PI) / 180
}

// Break ties in favour of high-resolution seeds near the optical axis.
// Stereo cameras can have a principal point far from the image centre.
function seedQuality(cam: Camera, [l, t, r, b]: Box): number {
  const offset = Math.hypot((l + r) / 2 - cam.cx / cam.w, (t + b) / 2 - cam.cy / cam.h)
  return Math.min(0.1, (r - l) * (b - t)) / (1 + 8 * offset)
}

function segments(options: TrackingOptions): Frame[][] {
  const { rows, cameras, metadata } = options
  const known = new Map(cameras.slice(0, MAX_FRAMES).map((c) => [c.file, c]))
  const tags = new Map(savedFrameTags(metadata.frameTags, 100000).map((f) => [f.index, f.detections]))
  const out: Frame[][] = []
  const clock = rows.some((r) => Number.isFinite(r.capturedAt)) ? 'capturedAt' : 'timestamp'
  let lens = '',
    time = 0,
    start = Infinity,
    ref: Camera | undefined
  const seen = new Set<number>()
  for (const row of rows) {
    const i = row.index,
      cam = row.file && known.get(row.file)
    if (
      !cam ||
      i === undefined ||
      !Number.isSafeInteger(i) ||
      i < 0 ||
      i >= 100000 ||
      seen.has(i) ||
      row.file !== 'kf-' + String(i).padStart(5, '0') + '.jpg' ||
      cam.w * cam.h > MAX_FRAME_PIXELS
    )
      continue
    const t = row[clock]
    if (typeof t !== 'number' || !Number.isFinite(t) || t < 0 || t > Number.MAX_SAFE_INTEGER) continue
    seen.add(i)
    const epoch = recordEpoch(row)
    // WildTrack3D.track accepts one pinhole camera. A stereo eye swap, a
    // tracking restart or a discontinuity is a fresh track, never a jump.
    const prior = out.at(-1)?.at(-1)?.cam
    const key = JSON.stringify([epoch, row.arRunId, row.eye, row.cameraId, cam.w, cam.h])
    // Phones can update intrinsics as focus changes. The worker rectifies
    // minor differences onto the clip's first pinhole projection.
    if (
      key !== lens ||
      t <= time ||
      t - time > 2000 ||
      !ref ||
      (prior && cameraCut(prior, cam)) ||
      Math.abs(cam.fx / ref.fx - 1) > 0.02 ||
      Math.abs(cam.fy / ref.fy - 1) > 0.02 ||
      Math.abs(cam.cx - ref.cx) > cam.w * 0.01 ||
      Math.abs(cam.cy - ref.cy) > cam.h * 0.01
    ) {
      out.push([])
      ref = cam
    }
    const matches = frameDetections(row.frameTags)
    out
      .at(-1)!
      .push({ cam, index: i, timeMs: t, epoch, tags: matches.length ? matches : (tags.get(i) ?? []) })
    start = Math.min(start, t)
    lens = key
    time = t
  }
  for (const seq of out) for (const f of seq) f.timeMs -= start
  return out
}

function project(cam: Camera, corners: Vector3[]): Box | null {
  const origin = new Vector3().fromArray(cam.position)
  const inv = new Quaternion().fromArray(cam.rotation).invert()
  const rect: Box = [1, 1, 0, 0]
  for (const p of corners) {
    const v = p.clone().sub(origin).applyQuaternion(inv)
    if (v.z >= -0.05) return null
    const x = (cam.cx - (cam.fx * v.x) / v.z) / cam.w,
      y = (cam.cy + (cam.fy * v.y) / v.z) / cam.h
    if (!(x >= 0 && y >= 0 && x <= 1 && y <= 1)) return null
    rect[0] = Math.min(rect[0], x)
    rect[1] = Math.min(rect[1], y)
    rect[2] = Math.max(rect[2], x)
    rect[3] = Math.max(rect[3], y)
  }
  return sizeOk(cam, rect) ? rect : null
}

function promptBoxes(metadata: Record<string, unknown>) {
  const records = Array.isArray(metadata.detections) ? metadata.detections.slice(0, 1000) : []
  const detections = readSidecarDetections(records)
  const result = detections.map((d) => ({ label: d.label, objectId: d.objectId, box: d.obb }))
  const graph = metadata.sceneGraph as { volumes?: unknown } | null
  const adopted = new Set(detections.map((d) => d.sceneObjectId).filter(Boolean))
  if (Array.isArray(graph?.volumes)) {
    for (const v of graph.volumes.slice(0, 1000)) {
      if (!v || typeof v.id !== 'string' || adopted.has(v.id)) continue
      result.push({
        label: typeof v.semanticLabel === 'string' ? v.semanticLabel : 'object',
        objectId: v.id.slice(0, 128),
        box: readObjectBox({ center: v.center, rotation: v.rotation, size: v.size, basis: 'scene-volume' }),
      })
    }
  }
  return result.filter((item) => item.box).slice(0, MAX_CANDIDATES)
}

// A candidate is an image-space proposal, never proof of a visible object.
// Preserve one best contiguous run per spatial box. A frame tag has no
// persistent identity and is only the seed of its own independent track.
export function planTracking(options: TrackingOptions): State {
  const seqs = segments(options)
  const proposals: Array<{ candidate: Candidate; frames: Frame[] }> = []
  for (const { box, label, objectId } of promptBoxes(options.metadata)) {
    if (!box) continue
    const { center: c, rotation: q, size: s } = box
    const rot = new Quaternion(q.x, q.y, q.z, q.w).normalize()
    const corners = Array.from({ length: 8 }, (_, i) =>
      new Vector3((i & 1 ? 0.5 : -0.5) * s.x, (i & 2 ? 0.5 : -0.5) * s.y, (i & 4 ? 0.5 : -0.5) * s.z)
        .applyQuaternion(rot)
        .add(new Vector3(c.x, c.y, c.z)),
    )
    let best: Frame[] = [],
      bbox: Box | undefined
    for (const seq of seqs) {
      let first: Box | null = null,
        start = 0
      for (const [i, f] of seq.entries()) {
        const projected = project(f.cam, corners)
        if (!projected) {
          first = null
          continue
        }
        if (!first) {
          first = projected
          start = i
        }
        const count = i - start + 1
        if (
          count > best.length ||
          (count === best.length &&
            bbox &&
            seedQuality(seq[start].cam, first) > seedQuality(best[0].cam, bbox))
        ) {
          best = seq.slice(start, i + 1)
          bbox = first
        }
      }
    }
    if (bbox) {
      const { index: frame, timeMs, epoch } = best[0]
      proposals.push({
        candidate: {
          frame,
          timeMs,
          epoch,
          bbox,
          label: label.slice(0, 128),
          objectId,
          frames: best.length,
          source: 'projected-box',
        },
        frames: best,
      })
    }
  }
  for (const seq of seqs) {
    for (let i = 0; i < seq.length; i += CLIP_LENGTH) {
      const f = seq
        .slice(i, i + CLIP_LENGTH)
        .find((r) => r.tags.some((t) => t.confidence >= 0.5 && sizeOk(r.cam, t.bbox)))
      if (!f) continue
      const frames = seq.slice(seq.indexOf(f), seq.indexOf(f) + CLIP_LENGTH)
      for (const tag of f.tags) {
        if (tag.confidence < 0.5 || !sizeOk(f.cam, tag.bbox)) continue
        proposals.push({
          candidate: {
            frame: f.index,
            timeMs: f.timeMs,
            epoch: f.epoch,
            bbox: tag.bbox,
            label: tag.label,
            frames: frames.length,
            source: 'frame-tag',
          },
          frames,
        })
      }
    }
  }
  proposals.sort(
    (a, b) =>
      b.frames.length - a.frames.length ||
      seedQuality(b.frames[0].cam, b.candidate.bbox) - seedQuality(a.frames[0].cam, a.candidate.bbox) ||
      a.candidate.frame - b.candidate.frame,
  )
  const candidates = proposals.slice(0, MAX_CANDIDATES).map((p) => p.candidate)
  const limit = (name: string, max: number, min = 1) => {
    const n = Number(process.env[name])
    return Number.isSafeInteger(n) && n >= min && n <= max ? n : max
  }
  const maxClips = limit('WILDTRACK3D_MAX_CLIPS', MAX_CLIPS)
  const maxFrames = limit('WILDTRACK3D_MAX_FRAMES', CLIP_LENGTH, 2)
  const maxObjects = limit('WILDTRACK3D_MAX_OBJECTS', MAX_PROMPTS)
  const clips: Clip[] = []
  for (const { candidate, frames } of proposals.slice(0, MAX_CANDIDATES)) {
    if (frames.length < 2) continue
    const group = clips.find((c) => c.frames[0] === frames[0] && c.prompts.length < maxObjects)
    if (group) {
      group.prompts.push(candidate)
      continue
    }
    if (clips.length < maxClips) clips.push({ frames: frames.slice(0, maxFrames), prompts: [candidate] })
  }
  const kind = options.metadata.scaleKind
  const graph = options.metadata.sceneGraph as { source?: unknown } | undefined
  const metric =
    (kind === 'metric' ||
      kind === 'estimated-metric' ||
      (kind == null &&
        (graph?.source === 'meta-openxr' || options.rows.some((r) => asScaleMode(r.scaleMode))))) &&
    options.rows.every((r) => {
      const mode = asScaleMode(r.scaleMode)
      return (
        (r.poseSource == null || r.poseSource === 'device') &&
        (!mode || scaleKindOfMode(mode) !== 'arbitrary')
      )
    })
  return { workspace: options.workspace, segments: seqs.length, candidates, clips, metric }
}

async function stage(state: State, options: TrackingOptions) {
  if (!options.sessionDir || !state.metric || !state.clips.length) return
  const staged = new Map<Frame, number>()
  let bytes = 0
  for (const clip of state.clips)
    for (const f of clip.frames) {
      if (staged.has(f)) continue
      options.signal?.throwIfAborted()
      const data = await boundedFile(join(options.sessionDir, f.cam.file), 20 * 1024 ** 2)
      if (createHash('sha256').update(data).digest('hex') !== f.cam.digest) throw Error('Changed camera file')
      bytes += data.byteLength
      if (bytes > MAX_STAGED_BYTES) throw Error('Tracking input exceeds limit')
      await writeFile(join(state.workspace, imageName(staged.size)), data, { mode: 0o600, flag: 'wx' })
      staged.set(f, staged.size)
    }
  const input = {
    version: 1,
    frames: Array.from(staged.keys(), ({ cam: c, timeMs }) => ({
      sha256: c.digest,
      timeMs,
      K: [c.fx, c.fy, c.cx, c.cy, c.w, c.h],
    })),
    clips: state.clips.map((c) => ({
      frames: c.frames.map((f) => staged.get(f)),
      boxes: c.prompts.map((p) => p.bbox),
    })),
  }
  await writeFile(join(state.workspace, 'wildtrack-input.json'), JSON.stringify(input), {
    mode: 0o600,
    flag: 'wx',
  })
}

export async function prepareTracking(options: TrackingOptions) {
  const state = planTracking(options)
  await stage(state, options)
  return state
}

type Result = { summary: TrackingSummary; masks: Map<string, Uint8Array> }
function result(state: State, status: Status, note: string): Result {
  return {
    summary: {
      version: 1,
      source: 'WildTrack3D',
      status,
      note,
      prompts: state.clips.reduce((s, c) => s + c.prompts.length, 0),
      segments: state.segments,
      candidates: state.candidates,
      tracks: [],
      maskedFrames: 0,
    },
    masks: new Map(),
  }
}

const vector = (v: unknown, n: number): v is number[] =>
  Array.isArray(v) && v.length === n && v.every(Number.isFinite)
function transform(f: Frame, row: Record<string, unknown>): Observation | null {
  const { center, dims, R, score } = row
  if (
    !vector(center, 3) ||
    !vector(dims, 3) ||
    !vector(R, 9) ||
    typeof score !== 'number' ||
    !(score >= 0.55 && score <= 1) ||
    !(center[2] > 0.05 && center[2] <= 50) ||
    !dims.every((d) => d > 0.005 && d < 50)
  )
    return null
  // OpenCV camera (right, down, forward) -> OpenXR (right, up, back).
  // The box's local x/y/z correspond to LENGTH, HEIGHT, WIDTH.
  const cv = new Quaternion(1, 0, 0, 0)
  const pose = new Quaternion().fromArray(f.cam.rotation).multiply(cv).normalize()
  const p = new Vector3(...center).applyQuaternion(pose).add(new Vector3().fromArray(f.cam.position))
  const matrix = new Matrix4().set(R[0], R[1], R[2], 0, R[3], R[4], R[5], 0, R[6], R[7], R[8], 0, 0, 0, 0, 1)
  const q = new Quaternion().setFromRotationMatrix(matrix).normalize()
  const rot = new Matrix4().makeRotationFromQuaternion(q)
  if (
    !(p.length() <= 500 && Math.abs(matrix.determinant() - 1) < 0.04) ||
    !matrix.elements.every((v, i) => Math.abs(v - rot.elements[i]) < 0.025)
  )
    return null
  return {
    frame: f.index,
    timeMs: f.timeMs,
    score,
    center: p.toArray(),
    rotation: pose.multiply(q).normalize().toArray(),
    size: [dims[2], dims[1], dims[0]],
  }
}
function distance(a: Observation, b: Observation) {
  return new Vector3().fromArray(a.center).distanceTo(new Vector3().fromArray(b.center))
}
function motion(rows: Observation[], cameras: Camera[]): Track['motion'] {
  // A single depth jump is not evidence of movement. Require persistent,
  // coherent displacement in scan coordinates and stable box dimensions.
  if (rows.length < 4) return 'uncertain'
  const a = rows[0],
    b = rows.at(-1)!,
    span = distance(a, b)
  const threshold = Math.max(0.3, 0.25 * Math.max(...a.size))
  if (rows.some((o) => o.score < 0.7 || o.size.some((s, i) => s / a.size[i] < 0.6 || s / a.size[i] > 1.67)))
    return 'uncertain'
  if (rows.every((o) => distance(a, o) < 0.12)) return 'stationary'
  let travelled = 0
  for (let i = 1; i < rows.length; i++) travelled += distance(rows[i - 1], rows[i])
  if (span < threshold || travelled > span * 1.6 || distance(rows[1], rows.at(-2)!) < threshold * 0.4)
    return 'uncertain'
  // A turning camera can induce large, coherent monocular depth errors
  // even at near-perfect presence scores. Require sideways displacement
  // in two views after compensating for camera translation. Compare the
  // current bearing with the bearing to the first centre from *this* pose.
  // A rapid turn or motion solely along the viewing ray stays uncertain.
  let supported = 0
  for (let i = 1; i < rows.length; i++) {
    const turn = new Quaternion()
      .fromArray(cameras[i - 1].rotation)
      .angleTo(new Quaternion().fromArray(cameras[i].rotation))
    if (turn > Math.PI / 12) return 'uncertain'
    const origin = new Vector3().fromArray(cameras[i].position)
    const fixed = new Vector3().fromArray(a.center).sub(origin)
    const observed = new Vector3().fromArray(rows[i].center).sub(origin)
    if (fixed.length() > 0.05 && fixed.angleTo(observed) > Math.PI / 30) supported++
  }
  return supported >= 2 ? 'moving' : 'uncertain'
}

const MAX_MASK_PIXELS = 96 * 1024 * 1024
export async function readTracking(state: State): Promise<Result> {
  const data = await boundedFile(join(state.workspace, 'wildtrack-output.json'), 1024 * 1024)
  const raw = JSON.parse(data.toString('utf8'))
  if (raw.version !== 1 || !Array.isArray(raw.clips) || raw.clips.length !== state.clips.length)
    throw Error('Incomplete track output')
  const output = result(state, 'completed', 'WildTrack3D estimated motion from the saved camera images.')
  let pixels = 0
  for (const [i, clip] of state.clips.entries()) {
    const group = raw.clips[i]
    if (
      !Array.isArray(group) ||
      group.length !== clip.frames.length ||
      group.some((g) => !Array.isArray(g) || g.length !== clip.prompts.length)
    )
      throw Error('Unexpected observation count')
    for (const [j, prompt] of clip.prompts.entries()) {
      let chain: Array<{ step: number; observation: Observation }> = []
      const save = async () => {
        if (chain.length < 2) return
        const observations = chain.map((s) => s.observation)
        const track: Track = {
          id: 'wt-' + i + '-' + j + '-' + chain[0].step,
          label: prompt.label,
          objectId: chain[0].step === 0 ? prompt.objectId : undefined,
          epoch: prompt.epoch,
          observations,
          motion: motion(
            observations,
            chain.map(({ step }) => clip.frames[step].cam),
          ),
        }
        output.summary.tracks.push(track)
        if (track.motion !== 'moving') return
        for (const { step } of chain) {
          if (group[step][j]?.mask !== true) continue
          const cam = clip.frames[step].cam
          const n = cam.w * cam.h
          const key = cam.file
          let mask = output.masks.get(key)
          if (!mask && pixels + n > MAX_MASK_PIXELS) continue
          const packed = await boundedFile(
            join(state.workspace, 'wt-' + i + '-' + step + '-' + j + '.mask'),
            Math.ceil(n / 8),
          )
          if (packed.length !== Math.ceil(n / 8)) throw Error('Invalid mask')
          if (!mask) {
            mask = new Uint8Array(n)
            pixels += n
            output.masks.set(key, mask)
          }
          for (let k = 0; k < n; k++) mask[k] |= (packed[k >> 3] >> k % 8) & 1
        }
      }
      for (const [step, f] of clip.frames.entries()) {
        const row = group[step][j]
        const current = row && typeof row === 'object' ? transform(f, row) : null
        const prior = chain.at(-1)?.observation
        if (
          !current ||
          (prior && distance(current, prior) > Math.max(1.5, (4 * (current.timeMs - prior.timeMs)) / 1000))
        ) {
          await save()
          chain = []
          if (!current) continue
        }
        chain.push({ step, observation: current })
      }
      await save()
    }
  }
  output.summary.maskedFrames = output.masks.size
  if (!output.summary.tracks.length)
    output.summary.note = 'No objects stayed visible with sufficient confidence.'
  return output
}

export async function runTracking(options: TrackingOptions): Promise<Result> {
  options.signal?.throwIfAborted()
  const state = planTracking(options)
  if (!state.clips.length)
    return result(state, 'no-prompts', 'No object boxes had enough consecutive views to track.')
  if (!state.metric) return result(state, 'unavailable', '3D tracking needs room poses in metres.')
  if (!process.env.WILDTRACK3D_ROOT || !process.env.WILDTRACK3D_CHECKPOINT)
    return result(state, 'off', 'Tracking is off on this server. Candidates are unverified image boxes.')
  if (!options.sessionDir) return result(state, 'unavailable', 'Tracking needs access to the saved photos.')
  try {
    await stage(state, options)
    const run = await runWithDeadline(
      process.env.WILDTRACK3D_PYTHON || 'python3',
      {
        args: [fileURLToPath(new URL('scripts/wildtrack3d.py', REPO_ROOT)), state.workspace],
        stdin: 'null',
        stdout: 'null',
        stderr: 'piped',
        processGroup: false,
      },
      4 * 60_000,
      undefined,
      options.signal,
    )
    options.signal?.throwIfAborted()
    if (run.code === 2) return result(state, 'unavailable', 'The WildTrack3D model or GPU is unavailable.')
    if (!run.success || run.timeoutReason)
      return result(
        state,
        'failed',
        run.timeoutReason ? 'Tracking timed out.' : 'Could not complete tracking.',
      )
    return await readTracking(state)
  } catch {
    options.signal?.throwIfAborted()
    return result(state, 'failed', 'Could not verify the tracking inputs or output.')
  }
}
