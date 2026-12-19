import * as fs from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { KeyframeRecord, BuildDatasetResult, NerfstudioTransforms } from '../splat/splat_train_dataset.ts'
import type { ColmapMatchingRecord } from '../colmap/colmap_poses.ts'
import { parseImagesBin } from '../colmap/colmap_model.ts'
import { parsePlyHeader, SPLAT_PLY_PROPERTIES } from '../splat/splat_ply_stats.ts'
import { dispatch } from './pool.ts'
import { validName, type Source } from './transfer.ts'

/** Remote engines work on anonymous scratch sessions. All session ownership,
 * mapping into the scan's frame, quality checks and artifact publication remain
 * in the ordinary Scan drivers. */
export async function remoteSolve(work: string, frameNames: string[], records: KeyframeRecord[],
  maxImageSize: number, signal?: AbortSignal) {
  if (!process.env.SCAN_COMPUTE_DIR) return null
  let scratch: string | undefined
  try {
    scratch = await fs.mkdtemp(join(work, 'dispatch-'))
    const sources: Source[] = frameNames.map((name) => ({ name, path: join(work, 'images', name) }))
    const allowed = new Set(frameNames)
    const lens = records.flatMap(({ file, intrinsics }) => {
      if (!file || !allowed.has(file) || !intrinsics) return []
      const fields = ['width', 'height', 'sourceWidth', 'sourceHeight', 'fovYDeg', 'aspect', 'fx', 'fy', 'cx', 'cy']
      return [JSON.stringify({ file, intrinsics: Object.fromEntries(Object.entries(intrinsics)
        .filter(([key, value]) => fields.includes(key) && Number.isFinite(value))) })]
    })
    if (lens.length) {
      const path = join(scratch, 'keyframes.jsonl')
      await fs.writeFile(path, lens.join('\n') + '\n', { mode: 0o600 })
      sources.push({ name: 'keyframes.jsonl', path })
    }
    const out = join(scratch, 'result')
    await fs.mkdir(out, { mode: 0o700 })
    const reply = await dispatch('colmap', { maxImageSize }, sources, out, signal)
    if (!reply) return null
    const images = parseImagesBin(await fs.readFile(join(out, 'images.bin')))
    if (images.length < 2 || images.some((i) => !allowed.delete(i.name) || !i.qvec.every(Number.isFinite) ||
        Math.abs(Math.hypot(...i.qvec) - 1) > 1e-4 || !i.tvec.every(Number.isFinite))) return null
    const m = reply.packet.options.matching as ColmapMatchingRecord
    if (!Number.isSafeInteger(m.pairCount) || m.pairCount < 1 ||
        (m.kind !== 'exhaustive' && (m.kind !== 'sequence' || !Number.isSafeInteger(m.sequenceWindow)))) return null
    const dir = join(work, 'remote-model')
    signal?.throwIfAborted()
    await fs.rm(dir, { force: true, recursive: true })
    await fs.rename(out, dir)
    reply.accepted()
    return { dir, matching: { kind: m.kind, pairCount: m.pairCount, sequenceWindow: m.sequenceWindow } }
  } catch {
    signal?.throwIfAborted()
    console.warn('[compute] using local COLMAP')
    return null
  } finally {
    if (scratch) await fs.rm(scratch, { force: true, recursive: true })
  }
}

class ChangedDataset extends Error {}

async function revision(sources: Source[]) {
  const files: string[] = []
  for (const { path } of sources) {
    const f = await fs.lstat(path, { bigint: true })
    if (!f.isFile()) throw new ChangedDataset('Training input replaced')
    files.push([f.dev, f.ino, f.size, f.mtimeNs, f.ctimeNs].join(':'))
  }
  return files.join(',')
}

export async function validBrushExport(path: string) {
  const handle = await fs.open(path, 'r')
  try {
    const head = Buffer.alloc(65536)
    const { bytesRead } = await handle.read(head, 0, head.length, 0)
    const h = parsePlyHeader(head.subarray(0, bytesRead))
    return !!h && h.format === 'binary_little_endian' && h.vertexCount > 0 && h.stride > 0 &&
      h.elements.length === 1 && SPLAT_PLY_PROPERTIES.every((p) => h.propertyNames.includes(p)) &&
      h.dataOffset + h.vertexCount * h.stride === (await handle.stat()).size
  } finally { await handle.close() }
}

interface TrainParams {
  trainIters: number; shDegree: number; maxResolution: number; maxSplats: number; evalEvery: number; evalHoldout?: boolean
}
export async function remoteTrain(sessionDir: string, dataset: BuildDatasetResult, exportDir: string,
  params: TrainParams, signal?: AbortSignal) {
  if (!process.env.SCAN_COMPUTE_DIR) return null
  let scratch: string | undefined
  try {
    const { trainIters, shDegree, maxResolution, maxSplats, evalEvery } = params
    const { frames, camera_model, ply_file_path }: NerfstudioTransforms =
      JSON.parse(await fs.readFile(dataset.transformsPath, 'utf8'))
    if (camera_model !== 'PERSPECTIVE') return null
    const session = await fs.realpath(sessionDir)
    const datasetRoot = await fs.realpath(dataset.datasetDir)
    const sources: Source[] = []
    for (const { file_path: name } of frames) {
      if (!validName(name, 'brush', 'inputs') || !name.startsWith('images/')) return null
      const path = await fs.realpath(join(datasetRoot, name))
      if (path !== join(session, basename(name)) && path !== join(datasetRoot, name)) return null
      sources.push({ name, path })
    }
    if (dataset.seedPlyPath) sources.push({ name: 'sparse_pc.ply', path: dataset.seedPlyPath })
    scratch = await fs.mkdtemp(join(datasetRoot, 'dispatch-'))
    const path = join(scratch, 'transforms.json')
    await fs.writeFile(path, JSON.stringify({ frames, camera_model, ply_file_path }), { mode: 0o600 })
    sources.push({ name: 'transforms.json', path })
    const out = join(scratch, 'result')
    await fs.mkdir(out, { mode: 0o700 })
    const before = await revision(sources)
    const reply = await dispatch('brush', { trainIters, shDegree, maxResolution, maxSplats, evalEvery,
      ...(params.evalHoldout ? { evalHoldout: true } : {}) }, sources, out, signal)
    if (!reply || reply.packet.files[0].name !== 'splat_' + trainIters + '.ply') return null
    const name = reply.packet.files[0].name
    if (await revision(sources).catch(() => null) !== before) throw new ChangedDataset('Frames changed during remote training')
    if (!await validBrushExport(join(out, name))) return null
    signal?.throwIfAborted()
    await fs.rename(join(out, name), join(exportDir, name))
    reply.accepted()
    return { code: 0, stderr: '', evaluation: reply.packet.options.evaluation }
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof ChangedDataset) throw error
    console.warn('[compute] using local Brush')
    return null
  } finally {
    if (scratch) await fs.rm(scratch, { force: true, recursive: true })
  }
}
