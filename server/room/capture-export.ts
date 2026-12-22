/**
 * Offline capture bundle, following https://docs.spaitial.ai/api/capture-worlds .
 * No external account, network requests or world creation. The caller authorizes
 * the session and resolves its directory. File names inside it remain untrusted.
 */
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { zipSync, strToU8 } from 'fflate'
// keyframes.jsonl is read up to the bound its writer keeps, which is this reader's limit.
import { KEYFRAME_LOG_MAX_BYTES } from '../wp-a-keyframes.ts'

type Vector = { x: number, y: number, z: number }
interface Pose { position: Vector, rotation: Vector & { w: number } }

const MiB = 1024 ** 2
const MAX_INPUT = 128 * MiB
const MAX_OUTPUT = 128 * MiB
const MAX_FRAMES = 11000
const MAX_PASSES = 64

export class CaptureExportError extends Error {
  readonly status: 413 | 422
  constructor(message: string, status: 413 | 422 = 422) {
    super(message)
    this.status = status
  }
}

function invalid(reason: string): never {
  throw new CaptureExportError(reason)
}
function tooLarge(): never {
  throw new CaptureExportError('Capture is too large for this local ZIP export.', 413)
}

async function readBounded(path: string, limit: number): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch(() => invalid('A capture file is missing or inaccessible.'))
  try {
    const st = await file.stat()
    if (!st.isFile() || st.size <= 0) invalid('Invalid capture file.')
    if (st.size > limit) tooLarge()
    const bytes = Buffer.alloc(st.size)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
      if (!bytesRead) invalid('Capture changed during export.')
      offset += bytesRead
    }
    return bytes
  } finally {
    await file.close()
  }
}

interface Lens {
  width: number; height: number
  fx: number; fy: number; cx: number; cy: number
  source?: string
  distortion?: number[]
}
interface Frame {
  index: number
  file: string
  epoch: number
  capturedAt: number
  timestamp?: number
  pose: Pose
  scaleMode?: string
  arRunId?: string
  eye?: string
  intrinsics: Lens
}

function parseFrame(line: string): Frame {
  let f: Frame
  try {
    f = JSON.parse(line)
  } catch {
    invalid('Invalid capture metadata.')
  }
  if (!f || !Number.isSafeInteger(f.index) || f.index < 0 || f.index >= 100000 ||
      f.file !== 'kf-' + String(f.index).padStart(5, '0') + '.jpg') invalid('Invalid capture frame name.')
  if (!Number.isSafeInteger(f.epoch) || f.epoch < 0 ||
      !Number.isSafeInteger(f.capturedAt) || f.capturedAt < 1 || f.capturedAt > 253402300799999 ||
      (f.timestamp !== undefined && !Number.isFinite(f.timestamp)))
    invalid('Missing or invalid capture epoch or timestamp.')
  for (const id of [f.arRunId, f.scaleMode, f.eye]) {
    if (id !== undefined && (typeof id !== 'string' || id.length > 128)) invalid('Invalid camera identifier.')
  }
  const k = f.intrinsics
  if (!k || !Number.isInteger(k.width) || !Number.isInteger(k.height) ||
      Math.min(k.width, k.height) < 360 || Math.max(k.width, k.height) > 8192 ||
      ![k.fx, k.fy, k.cx, k.cy].every(Number.isFinite) ||
      !(k.fx > 0 && k.fy > 0 && k.cx > 0 && k.cx < k.width && k.cy > 0 && k.cy < k.height))
    invalid('Capture needs per-frame pinhole intrinsics and JPEGs at least 360 px on the short edge.')
  return f
}

// Invert the right-handed world_from_camera, then flip camera Y and Z for OpenCV.
function cameraFromWorld(pose: Pose): number[][] {
  const p = pose?.position, q = pose?.rotation
  if (!p || !q || ![p.x, p.y, p.z, q.x, q.y, q.z, q.w].every(Number.isFinite) ||
      Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)) > 1e6) invalid('Invalid capture pose.')
  const { x, y, z, w } = q
  const n = x*x + y*y + z*z + w*w
  if (n < .25 || n > 2.25) invalid('Invalid camera rotation.')
  const s = 2 / n
  const rows = [
    [1 - s*(y*y + z*z), s*(x*y + w*z), s*(x*z - w*y)],
    [-s*(x*y - w*z), s*(x*x + z*z) - 1, -s*(y*z + w*x)],
    [-s*(x*z + w*y), -s*(y*z - w*x), s*(x*x + y*y) - 1],
  ]
  for (const row of rows) row.push(-(row[0]*p.x + row[1]*p.y + row[2]*p.z))
  return [...rows, [0, 0, 0, 1]]
}

function samePass(a: Frame, b: Frame): boolean {
  const k = a.intrinsics, j = b.intrinsics
  // The simulator writes two full walks, one per eye, each with an off-axis principal point.
  return a.epoch === b.epoch && a.arRunId === b.arRunId && a.scaleMode === b.scaleMode &&
    a.eye === b.eye && k.source === j.source && k.width === j.width && k.height === j.height &&
    Math.abs(k.cx - j.cx) <= .05 * k.width && Math.abs(k.cy - j.cy) <= .05 * k.height &&
    Math.abs(j.fx / k.fx - 1) <= .08 && Math.abs(j.fy / k.fy - 1) <= .08
}

function separatePasses(text: string): Frame[][] {
  const seen = new Map<number, Frame>()
  let lines = 0
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    if (++lines > MAX_FRAMES * 2 || line.length > 128 * 1024) tooLarge()
    const f = parseFrame(line)
    if (seen.has(f.index)) invalid('Duplicate capture index.')
    if (seen.size === MAX_FRAMES) tooLarge()
    seen.set(f.index, f)
  }
  if (!seen.size) invalid('No captured frames.')
  const passes: Frame[][] = []
  for (const f of [...seen.values()].sort((a, b) => a.index - b.index)) {
    const existing = passes.find(group => samePass(group[0], f))
    if (existing) existing.push(f)
    else {
      if (passes.length >= MAX_PASSES) tooLarge()
      passes.push([f])
    }
  }
  for (const group of passes) {
    group.sort((a, b) => a.capturedAt - b.capturedAt)
    for (let i = 1; i < group.length; i++) {
      if (group[i].capturedAt === group[i-1].capturedAt) invalid('Duplicate timestamp within a camera pass.')
    }
  }
  return passes
}

const json = (value: unknown) => strToU8(JSON.stringify(value))
type Archive = Record<string, Uint8Array>

function preparePass(group: Frame[]) {
  const first = group[0]
  const { width, height } = first.intrinsics
  const downscale = Math.min(1, 1920 / Math.max(width, height))
  const w = Math.round(width * downscale), h = Math.round(height * downscale)
  if (Math.min(w, h) < 360) invalid('Capture aspect ratio is outside the supported range.')
  const scaleX = w / width, scaleY = h / height
  const camera = {
    frame_count: group.length, width_px: w, height_px: h,
    fx_px: group.map(f => f.intrinsics.fx * scaleX),
    fy_px: group.map(f => f.intrinsics.fy * scaleY),
    cx_px: group.map(f => f.intrinsics.cx * scaleX),
    cy_px: group.map(f => f.intrinsics.cy * scaleY),
  }
  if ([...camera.fx_px, ...camera.fy_px].some(x => x < 100 || x > 10000))
    invalid('Capture focal length is outside the supported range.')
  const entries: Archive = { 'cameras/per_frame_intrinsics.json': json(camera) }
  const simulated = first.intrinsics.source === 'synthetic'
  const metric = first.scaleMode === 'native-metric' || first.scaleMode === 'webxr-metric'
  // The original Meta simulator importer predates scaleMode. Its synthetic camera coordinates are in metres.
  const includeTrajectory = metric || (simulated && first.scaleMode === undefined)
  if (includeTrajectory) entries['cameras/camera_trajectory.json'] = json(group.map(f => cameraFromWorld(f.pose)))
  const summary = {
    epoch: first.epoch, frameCount: group.length,
    source: simulated ? 'synthetic' : 'camera',
    units: includeTrajectory ? 'metres' : 'unconfirmed',
    scale: metric ? first.scaleMode : includeTrajectory ? 'simulator' : 'unverified',
    trajectory: includeTrajectory ? 'OpenCV camera_from_world' : 'omitted because metric scale is unconfirmed',
    hasDistortionMetadata: group.some(f => Array.isArray(f.intrinsics.distortion) && f.intrinsics.distortion.length > 0),
  }
  entries['capture-diagnostics.json'] = json({
    ...summary,
    jpeg: 'Re-encoded with capture time in UTC. Original EXIF removed.',
    frames: group.map(f => ({ index: f.index, capturedAt: f.capturedAt, timestamp: f.timestamp })),
  })
  return { width, height, w, h, entries, summary }
}

// A solved photo or video can reconstruct successfully without having capture-time
// pinhole intrinsics or a capture clock. Do not offer a ZIP we already know is invalid.
// Reading and re-encoding the private images still happens only on an authorized download.
export async function hasCaptureMetadata(sessionDir: string): Promise<boolean> {
  try {
    const metadata = await readBounded(join(sessionDir, 'keyframes.jsonl'), KEYFRAME_LOG_MAX_BYTES)
    for (const group of separatePasses(metadata.toString('utf8'))) preparePass(group)
    return true
  } catch {
    return false
  }
}

function boundedZip(entries: Archive): Uint8Array {
  const bytes = zipSync(entries, { level: 0 })
  if (bytes.length > MAX_OUTPUT) tooLarge()
  return bytes
}

/** A single pass is directly usable. For multi-camera or multi-epoch scans,
 * unpack the outer container first. Each nested ZIP has its own camera frame. */
export async function captureArchive(sessionDir: string): Promise<Uint8Array> {
  const metadata = await readBounded(join(sessionDir, 'keyframes.jsonl'), KEYFRAME_LOG_MAX_BYTES)
  const passes = separatePasses(metadata.toString('utf8'))
  const { default: sharp } = await import('sharp')
  const outer: Archive = {}
  const manifest = []
  let input = metadata.length, output = 0
  for (const [i, group] of passes.entries()) {
    const { width, height, w, h, entries, summary } = preparePass(group)
    for (const [j, f] of group.entries()) {
      const data = await readBounded(join(sessionDir, f.file), Math.min(16 * MiB, MAX_INPUT - input))
      input += data.length
      const iso = new Date(f.capturedAt).toISOString()
      let encoded: Buffer
      try {
        if (data[0] !== 0xff || data[1] !== 0xd8) invalid('Expected JPEG capture.')
        const image = sharp(data, { limitInputPixels: 24_000_000, failOn: 'warning' })
        const meta = await image.metadata()
        if (meta.format !== 'jpeg' || meta.width !== width || meta.height !== height ||
            (meta.orientation !== undefined && meta.orientation !== 1))
          invalid('JPEG dimensions or orientation disagree with the camera calibration.')
        encoded = await image.resize(w, h, { fit: 'fill' }).withExif({
          IFD2: {
            DateTimeOriginal: iso.slice(0, 19).replaceAll('-', ':').replace('T', ' '),
            SubSecTimeOriginal: iso.slice(20, 23),
            OffsetTimeOriginal: '+00:00',
          },
        }).jpeg({ quality: 96, chromaSubsampling: '4:4:4' }).toBuffer()
      } catch (err) {
        if (err instanceof CaptureExportError) throw err
        invalid('Capture has an unreadable JPEG.')
      }
      output += encoded.length
      if (output > MAX_OUTPUT) tooLarge()
      entries['images/Image_' + String(j + 1).padStart(6, '0') + '.jpg'] = encoded
    }
    const bundle = boundedZip(entries)
    if (passes.length === 1) return bundle
    const name = 'pass-' + String(i + 1).padStart(3, '0') + '.zip'
    outer[name] = bundle
    manifest.push({ name, ...summary })
  }
  outer['capture-passes.json'] = json({ passes: manifest })
  return boundedZip(outer)
}
