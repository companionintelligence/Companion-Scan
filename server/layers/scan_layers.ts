/**
 * `<base>.layers.json`: the index of a scan's layer files (src/shared/scan-layers.ts has the contract).
 *
 * Written by what makes a layer (the depth-reconstruct and splat-finish jobs, and a splat sent from a device,
 * ./device_splat_route.ts), each replacing its own record by id, so a re-run updates its layer and leaves the other
 * alone. Read by GET /scans/<base>.glb/layers and by the bundle, which both list only the records whose file is still on
 * disk: a record outliving its file says nothing true. The splat layer's writers take turns ({@link changeLayerFile}).
 */
import * as fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { replaceFile } from '../fs_util.ts'
import {
  isScanLayerRecord,
  layersIndexName,
  type ScanLayerRecord,
  type ScanLayersFile,
} from '../../src/shared/scan-layers.ts'

/** The index as stored, or an empty one when there is none or it cannot be read. */
export async function readScanLayers(scansDir: string, scanFile: string): Promise<ScanLayersFile> {
  const empty: ScanLayersFile = { scan: scanFile, layers: [] }
  let raw: string
  try {
    raw = await fs.readFile(`${scansDir}/${layersIndexName(scanFile)}`, 'utf8')
  } catch {
    return empty
  }
  try {
    const parsed = JSON.parse(raw) as { layers?: unknown }
    const layers = Array.isArray(parsed.layers) ? parsed.layers.filter(isScanLayerRecord) : []
    return { scan: scanFile, layers }
  } catch {
    console.warn(`[layers] ${layersIndexName(scanFile)} is not JSON; reading it as no layers`)
    return empty
  }
}

/**
 * Whether the scan's GLB is on disk. A layer is written only beside it: a scan registered from its session (a headset's
 * walk, a video or photo capture) has none until a reconstruction writes one, and a layer file alone would be listed as
 * a scan of its own, while the scan it was made for answered 404 for its layers.
 */
export function scanGlbOnDisk(scansDir: string, scanFile: string): Promise<boolean> {
  return fs.stat(`${scansDir}/${scanFile}`).then((info) => info.isFile(), () => false)
}

/** The stored records whose layer file is on disk. */
export async function presentScanLayers(scansDir: string, scanFile: string): Promise<ScanLayersFile> {
  const index = await readScanLayers(scansDir, scanFile)
  const present: ScanLayerRecord[] = []
  for (const record of index.layers) {
    // A record names a file beside the scan, never a path: anything else is not served.
    if (record.file.includes('/') || record.file.includes('\\') || record.file.startsWith('.')) continue
    try {
      if ((await fs.stat(`${scansDir}/${record.file}`)).isFile()) present.push(record)
    } catch { /* the file is gone: so is the layer */ }
  }
  return { scan: scanFile, layers: present }
}

/**
 * The write of each index in progress, by its path. An index has writers that run at the same time (a depth-reconstruct
 * job beside a splat sent from a device, say), and each reads the whole index, changes its own record and writes the
 * whole file back, so two that overlapped would each write the file without the other's record. The server is one
 * process, so one queue per index here is enough.
 */
const indexWrites = new Map<string, Promise<unknown>>()

/**
 * The change of each layer file in progress, by its path. A scan's splat layer has three writers that may overlap: a
 * splat sent from a device (./device_splat_route.ts), a splat-finish run (server/splat/splat_finish.ts), and a
 * splat-align that moves the layer (./splat_layer.ts placeSplatLayer). Each reads what is there, decides, then writes
 * the file and its record, so one that read before another wrote would write over what it never saw: a splat-align
 * that read the splat-finish layer, then wrote it moved after a device's splat had replaced it, would bring the old
 * splat back. Each of them changes the file only through {@link changeLayerFile}, so each reads what the one before it
 * wrote.
 */
const layerFileChanges = new Map<string, Promise<unknown>>()

/** Runs `step` once every step queued before it under `key` has ended, whether that one succeeded or not. */
async function inTurn<T>(queue: Map<string, Promise<unknown>>, key: string, step: () => Promise<T>): Promise<T> {
  // A step that failed has said so to its own caller; the next one goes ahead.
  const run = (queue.get(key) ?? Promise.resolve()).catch(() => {}).then(step)
  queue.set(key, run)
  try {
    return await run
  } finally {
    if (queue.get(key) === run) queue.delete(key)
  }
}

/**
 * Puts `record` in the index in place of the one with its id, or adds it. Written whole, then renamed into place, after
 * any write of the same index still in progress.
 */
export async function upsertScanLayer(scansDir: string, scanFile: string, record: ScanLayerRecord): Promise<ScanLayersFile> {
  return inTurn(indexWrites, `${scansDir}/${layersIndexName(scanFile)}`, () => upsertNow(scansDir, scanFile, record))
}

/**
 * Runs `change`, a read of the layer file at `path` and what is written from it, after every change of that file asked
 * for before it has ended. `change` must not ask for another change of the same file: it would wait for itself.
 */
export async function changeLayerFile<T>(path: string, change: () => Promise<T>): Promise<T> {
  return inTurn(layerFileChanges, path, change)
}

async function upsertNow(scansDir: string, scanFile: string, record: ScanLayerRecord): Promise<ScanLayersFile> {
  const index = await readScanLayers(scansDir, scanFile)
  const layers = index.layers.filter((layer) => layer.id !== record.id)
  layers.push(record)
  // A stable order, so two runs in either order write the same file.
  layers.sort((a, b) => a.id.localeCompare(b.id))
  const next: ScanLayersFile = { scan: scanFile, layers }
  // Through a temporary file, which goes again when the rename fails.
  await writeFileAtomically(`${scansDir}/${layersIndexName(scanFile)}`, new TextEncoder().encode(JSON.stringify(next, null, 2)))
  return next
}

/** Writes bytes beside the scan under their final name only once they are all on disk. */
export async function writeFileAtomically(path: string, bytes: Uint8Array): Promise<void> {
  const tmp = `${path}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(tmp, bytes)
    await replaceFile(tmp, path)
  } catch (err) {
    await fs.rm(tmp, { force: true })
    throw err
  }
}
