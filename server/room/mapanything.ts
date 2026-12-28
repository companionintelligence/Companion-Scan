/** Optional second opinion. Never replace the measured room or publish predicted depth as sensor data. */
import { constants } from 'node:fs'
import { mkdtemp, open, rename, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { REPO_ROOT } from '../repo-root.ts'
import { runWithDeadline } from '../run_with_deadline.ts'

const MODEL = 'facebook/map-anything-apache'
const REV = '00f9c245bbcb60522d1ed7f9e9d88462c6e3f38a'
const HASH = 'fa06c0fdccefc5048e072c85935d5789b1e36b307f3859033c17f9dcb9fd5201'
const ARTIFACT = '.mapanything-v1.bin'
const worker = fileURLToPath(new URL('scripts/mapanything_worker.py', REPO_ROOT))
const MiB = 1024 ** 2
const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex')

async function read(path: string, max: number) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const st = await handle.stat()
    if (!st.isFile() || st.size <= 0 || st.size > max) throw Error('Invalid reconstruction input')
    const b = Buffer.alloc(st.size)
    const { bytesRead } = await handle.read(b)
    if (bytesRead !== b.length) throw Error('Incomplete reconstruction input')
    return b
  } finally {
    await handle.close()
  }
}

type Row = {
  index: number
  file: string
  epoch: number
  arRunId: string
  scaleMode: string
  poseUnavailable?: boolean
  pose: {
    position: { x: number; y: number; z: number }
    rotation: { x: number; y: number; z: number; w: number }
  }
  intrinsics: { perFrame: boolean; width: number; height: number; fx: number; fy: number; cx: number; cy: number }
}

/** Mirror webxr_stereo.camera and the worker's pixel budget before choosing a run. */
function calibrated(lens: Row['intrinsics']) {
  if (lens?.perFrame !== true) return false
  const { width: w, height: h, fx, fy, cx, cy } = lens
  return Number.isSafeInteger(w) && Number.isSafeInteger(h) && Math.min(w, h) >= 192 &&
    Math.max(w, h) <= 4096 && w*h <= 8_000_000 && [fx, fy, cx, cy].every(Number.isFinite) &&
    fx > 0.2*w && fx < 5*w && fy > 0.2*h && fy < 5*h && Math.abs(fx/fy - 1) <= 0.02 &&
    cx > 0 && cx < w && cy > 0 && cy < h
}

function separation(a: Row, b: Row) {
  const p = a.pose.position, q = b.pose.position
  return Math.hypot(p.x-q.x, p.y-q.y, p.z-q.z)
}

/** Prefer more distinct views, then larger camera spread, then the latest run.
 * Preserve the overlap gate between neighbors and never bridge a tracking reset. */
export function mapSequence(rows: Row[]): Row[] {
  let best: Row[] = [],
    run: Row[] = []
  let bestSpread = 0
  const indices = new Set<number>()
  for (const row of rows) {
    if (
      !Number.isSafeInteger(row.index) ||
      row.index < 0 ||
      indices.has(row.index) ||
      row.file !== 'kf-' + String(row.index).padStart(5, '0') + '.jpg'
    )
      return []
    indices.add(row.index)
    const p = row.pose?.position,
      q = row.pose?.rotation
    if (
      typeof row.arRunId !== 'string' || !row.arRunId.trim() || row.arRunId.length > 256 ||
      !Number.isSafeInteger(row.epoch) ||
      row.epoch < 0 ||
      !['native-metric', 'webxr-metric'].includes(row.scaleMode) ||
      row.poseUnavailable ||
      !calibrated(row.intrinsics) ||
      !q ||
      !p ||
      ![p.x, p.y, p.z, q.x, q.y, q.z, q.w].every(Number.isFinite) ||
      Math.abs(Math.hypot(q.x, q.y, q.z, q.w) - 1) > 0.001
    ) {
      run = []
      continue
    }
    const last = run.at(-1)
    if (last) {
      const b = last.pose.rotation
      const distance = separation(last, row)
      const dot = Math.abs(b.x * q.x + b.y * q.y + b.z * q.z + b.w * q.w)
      if (
        last.index >= row.index ||
        row.arRunId !== last.arRunId ||
        row.epoch !== last.epoch ||
        row.scaleMode !== last.scaleMode ||
        distance > 0.75 ||
        dot < Math.cos(Math.PI / 9)
      )
        run = []
      else if (distance < 0.025) continue
    }
    // A-B-A is only two baselines' endpoints. Keep the suffix after the
    // earlier visit so the next new viewpoint can still complete a sequence.
    const repeat = run.findIndex(view => separation(view, row) < 0.025)
    if (repeat >= 0) run.splice(0, repeat + 1)
    run.push(row)
    while (run.length > 12 || run.reduce((n, v) => n + v.intrinsics.width*v.intrinsics.height, 0) > 48_000_000) run.shift()
    if (run.length < Math.max(3, best.length)) continue
    let spread = 0
    for (let i = 0; i < run.length; i++) {
      for (let j = 0; j < i; j++) spread += separation(run[i]!, run[j]!) ** 2
    }
    if (run.length > best.length || spread >= bestSpread - 1e-9) {
      bestSpread = spread
      best = run.slice()
    }
  }
  return best.length >= 3 ? best : []
}

async function input(dir: string) {
  const data = await read(join(dir, 'keyframes.jsonl'), 8 * MiB)
  const rows = mapSequence(
    data
      .toString()
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line)),
  )
  if (rows.length < 3) throw Error('Need three calibrated overlapping views from one tracking epoch')
  return { hash: digest(data), rows }
}

type Candidate = {
  schemaVersion: number
  model: string
  revision: string
  sourceRevision: string
  checkpointSha256: string
  measured: boolean
  experimental: boolean
  mode: string
  arRunId: string
  epoch: number
  scaleMode: string
  cloudSha256: string
  pointCount: number
  frames: { index: number; file: string; imageSha256: string }[]
}

async function verify(dir: string, hash: string, manifest: Candidate, cloud: Buffer) {
  const source = await input(dir)
  const first = source.rows[0]!
  if (
    source.hash !== hash ||
    manifest.schemaVersion !== 1 ||
    manifest.sourceRevision !== 'b9e220cd778b8559e8a868a553bc6890e684ae94' ||
    manifest.model !== MODEL ||
    manifest.revision !== REV ||
    manifest.checkpointSha256 !== HASH ||
    manifest.mode !== 'posed' ||
    manifest.experimental !== true ||
    manifest.measured !== false ||
    manifest.arRunId !== first.arRunId ||
    manifest.epoch !== first.epoch ||
    manifest.scaleMode !== first.scaleMode ||
    !Number.isSafeInteger(manifest.pointCount) ||
    manifest.pointCount < 1 ||
    manifest.pointCount > 12 * 65536 ||
    manifest.frames.length !== source.rows.length ||
    digest(cloud) !== manifest.cloudSha256 ||
    cloud.length < 40 ||
    cloud.readUInt32LE() !== 0x46546c67 ||
    cloud.readUInt32LE(4) !== 2 ||
    cloud.readUInt32LE(8) !== cloud.length
  )
    throw Error('Inconsistent room estimate')
  const jsonLength = cloud.readUInt32LE(12)
  if (
    !jsonLength ||
    jsonLength > MiB ||
    cloud.readUInt32LE(16) !== 0x4e4f534a ||
    28 + jsonLength + manifest.pointCount * 16 !== cloud.length
  )
    throw Error('Invalid cloud header')
  const bin = 20 + jsonLength
  if (jsonLength % 4 || cloud.readUInt32LE(bin) !== manifest.pointCount * 16 ||
      cloud.readUInt32LE(bin + 4) !== 0x004e4942) throw Error('Invalid cloud binary chunk')
  // webxr_stereo.glb packs all xyz float triples first, then RGBA bytes.
  for (let i = 0; i < manifest.pointCount * 3; i++) {
    if (!Number.isFinite(cloud.readFloatLE(bin + 8 + i * 4))) throw Error('Invalid cloud position')
  }
  const model = JSON.parse(cloud.subarray(20, bin).toString())
  const info = model.nodes[0].extras
  if (
    info.experimental !== true ||
    info.measured !== false ||
    info.revision !== REV ||
    info.mode !== 'posed' ||
    info.arRunId !== first.arRunId ||
    info.epoch !== first.epoch ||
    info.scaleMode !== first.scaleMode ||
    model.accessors[0].count !== manifest.pointCount ||
    model.meshes[0].primitives[0].mode !== 0 ||
    model.buffers.length !== 1 ||
    model.buffers[0].byteLength !== manifest.pointCount * 16 ||
    model.buffers[0].uri ||
    model.images ||
    model.extensions ||
    JSON.stringify(info.indices) !== JSON.stringify(source.rows.map((r) => r.index))
  )
    throw Error('Invalid cloud provenance')
  for (const [i, row] of source.rows.entries()) {
    const frame = manifest.frames[i]!
    if (
      row.index !== frame.index ||
      row.file !== frame.file ||
      digest(await read(join(dir, row.file), 16 * MiB)) !== frame.imageSha256
    )
      throw Error('Source images changed')
  }
}

export function mapEnabled() {
  return process.env.SCAN_MAPANYTHING === '1'
}

/** Export checks both current calibration and image bytes. Only the GLB leaves this module. */
export async function readMapEstimate(dir: string) {
  const bin = await read(join(dir, ARTIFACT), 24 * MiB)
  const n = bin.readUInt32LE()
  if (!n || n > MiB || n + 4 >= bin.length) throw Error('Invalid estimate')
  const { hash, manifest } = JSON.parse(bin.subarray(4, 4 + n).toString())
  const cloud = bin.subarray(4 + n)
  await verify(dir, hash, manifest, cloud)
  return cloud
}

export type MapConfig = { python: string; weights: string; device: string }
export async function stageMapEstimate(dir: string, signal?: AbortSignal, options?: MapConfig) {
  const { python, weights, device } = options ?? {
    python: process.env.SCAN_MAPANYTHING_PYTHON ?? '',
    weights: process.env.SCAN_MAPANYTHING_WEIGHTS ?? '',
    device: process.env.SCAN_MAPANYTHING_DEVICE ?? 'cpu',
  }
  if (!isAbsolute(python) || !isAbsolute(weights) || !['cpu', 'mps', 'cuda'].includes(device))
    throw Error('MapAnything setup incomplete')
  signal?.throwIfAborted()
  const { hash, rows } = await input(dir)
  const scratch = await mkdtemp(join(dir, '.map-work-'))
  const out = join(scratch, 'prediction')
  try {
    const child = await runWithDeadline(
      python,
      {
        args: [
          '-B',
          worker,
          dir,
          out,
          '--weights',
          weights,
          '--device',
          device,
          '--mode',
          'posed',
          '--indices',
          rows.map((r) => r.index).join(','),
        ],
        stdout: 'piped',
        stderr: 'piped',
        processGroup: true,
        env: {
          HF_HUB_OFFLINE: '1',
          HF_HUB_DISABLE_TELEMETRY: '1',
          PYTHONNOUSERSITE: '1',
          PYTORCH_ENABLE_MPS_FALLBACK: '1',
        },
      },
      10 * 60_000,
      undefined,
      signal,
    )
    signal?.throwIfAborted()
    if (!child.success || child.timeoutReason) throw Error('MapAnything worker unavailable')
    const manifest: Candidate = JSON.parse((await read(join(out, 'predictions.json'), MiB)).toString())
    const cloud = await read(join(out, 'cloud.glb'), 21 * MiB)
    await verify(dir, hash, manifest, cloud)
    const header = Buffer.from(JSON.stringify({ hash, manifest }))
    if (header.length > MiB) throw Error('Oversized estimate')
    const length = Buffer.alloc(4)
    length.writeUInt32LE(header.length)
    // The job can still be cancelled. No artifact exists until measured reconstruction succeeds.
    return async () => {
      signal?.throwIfAborted()
      const staging = await mkdtemp(join(dir, '.map-publish-'))
      try {
        const packed = join(staging, 'candidate')
        await writeFile(packed, Buffer.concat([length, header, cloud]), { mode: 0o600, flag: 'wx' })
        await verify(dir, hash, manifest, cloud)
        signal?.throwIfAborted()
        await rename(packed, join(dir, ARTIFACT))
        return { points: manifest.pointCount, frames: rows.length, revision: REV, measured: false }
      } finally {
        await rm(staging, { recursive: true, force: true })
      }
    }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}
