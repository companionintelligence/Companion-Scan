/** On-demand Unsplat workspace. No scan copies, job or subprocess on the Scan host. */
import * as fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { Zip, ZipPassThrough } from 'fflate'
import { scanFileBase } from '../../src/shared/scan-layers.ts'
import { isNotFound } from '../fs_util.ts'
import { REPO_ROOT } from '../repo-root.ts'
import { safeSlug } from '../scan_id.ts'
import { scanIsBeingDeleted } from '../scan_job_guard.ts'
import { referenceLayout, referenceScene } from './capture.ts'
import { readTools, revision } from './install.mjs'

interface Entry { name: string; data: Uint8Array }

// fflate writes classic ZIP. Leave ample space below 4 GiB for the scripts, the box list and the directory.
const MAX_PLY_BYTES = 4 * 1024 ** 3 - 8 * 1024 ** 2

async function isFile(path: string) {
  try {
    return (await fs.lstat(path)).isFile()
  } catch (error) {
    if (isNotFound(error)) return false
    throw error
  }
}

async function tools(): Promise<Entry[]> {
  const directory = fileURLToPath(new URL('.runtime/unsplat/', REPO_ROOT))
  try {
    return await readTools(directory)
  } catch (error) {
    // A missing or locally changed install must never substitute arbitrary code for the upstream tools.
    if (!isNotFound(error)) console.warn('[unsplat] Tools failed verification. Sending the installer only.')
    return []
  }
}

/** Send at most one more chunk per pull, using the same handle we validated even across a rename. */
function workspace(entries: Entry[], file: fs.FileHandle, size: number, mtimeMs: number, filename: string) {
  const ply = new ZipPassThrough('capture.ply')
  let zip: Zip
  let sent = 0
  return new ReadableStream<Uint8Array>({
    start(controller) {
      zip = new Zip((error, data, final) => {
        if (error) throw error
        controller.enqueue(data)
        if (final) controller.close()
      })
      for (const entry of entries) {
        const part = new ZipPassThrough(entry.name)
        zip.add(part)
        part.push(entry.data, true)
      }
      zip.add(ply)
    },
    async pull() {
      try {
        const chunk = Buffer.allocUnsafe(Math.min(256 * 1024, size - sent))
        const { bytesRead } = await file.read(chunk, 0, chunk.length, sent)
        if (!bytesRead || scanIsBeingDeleted(filename)) throw new Error('Splat no longer available')
        sent += bytesRead
        if (sent === size) {
          const current = await file.stat()
          if (current.size !== size || current.mtimeMs !== mtimeMs) throw new Error('Splat changed during download')
        }
        ply.push(chunk.subarray(0, bytesRead), sent === size)
        if (sent === size) {
          zip.end()
          await file.close()
        }
      } catch (error) {
        await file.close()
        throw error
      }
    },
    async cancel() {
      await file.close()
    },
  })
}

/** Called after the /scans guards and the ordinary source-GLB filename checks. */
export async function unsplatDownload(scansDir: string, filename: string, head: boolean): Promise<Response> {
  const base = scansDir + '/' + scanFileBase(filename)
  const path = base + '.splat.ply'
  // A video ingest can have a scan sidecar before any GLB exists.
  if (!await isFile(base + '.glb') && !await isFile(base + '.json')) {
    return Response.json({ error: 'Scan not found' }, { status: 404 })
  }
  const missing = () => Response.json({ error: 'No trained PLY for this scan. Run splat-train first.' }, { status: 404 })
  if (!await isFile(path)) return missing()
  const file = await fs.open(path, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)).catch(error => {
    if (isNotFound(error)) return null
    throw error
  })
  if (!file) return missing()
  let streaming = false
  try {
    const { size, mtimeMs } = await file.stat()
    if (size > MAX_PLY_BYTES) return Response.json({ error: 'Splat exceeds the classic ZIP size limit.' }, { status: 413 })
    const prefix = Buffer.alloc(Math.min(size, 65536))
    const { bytesRead } = await file.read(prefix, 0, prefix.length, 0)
    const layout = referenceLayout(prefix.subarray(0, bytesRead), size)
    if (!layout) return Response.json({ error: 'Expected a complete binary float 3DGS PLY. Check splat-train.' }, { status: 422 })
    const headers = {
      'Content-Type': 'application/zip',
      'Content-Disposition': 'attachment; filename="' + safeSlug(scanFileBase(filename), 'scan') + '.unsplat.zip"',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    }
    if (head) return new Response(null, { headers })
    const [scene, upstream, ...scripts] = await Promise.all([
      referenceScene(base, mtimeMs), tools(),
      ...['README.md', 'install.mjs', 'prepare.py'].map(async name => ({
        name, data: await fs.readFile(new URL(name, import.meta.url)),
      })),
    ])
    const manifest = { version: 1, revision, toolsIncluded: upstream.length > 0, layout, ...scene }
    const entries = [...scripts, ...upstream, { name: 'capture.json', data: Buffer.from(JSON.stringify(manifest, null, 2)) }]
    const response = new Response(workspace(entries, file, size, mtimeMs, filename), { headers })
    streaming = true
    return response
  } finally {
    if (!streaming) await file.close()
  }
}
