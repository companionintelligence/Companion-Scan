/** Operator-only import of a reviewed, posed splat. Never called by an assistant.
 * Usage and coordinate conventions in docs/operations/SCAN_LIBRARY.md. */
import { createHash } from 'node:crypto'
import { lstat, readFile, unlink, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { isServerSessionId } from '../src/shared/session-id.ts'
import { scanIdFor } from '../server/scan_id.ts'
import { ownerFromRecord } from '../server/scan_owner.ts'
import { cameraBinding, cameraBundle, snapshot } from '../server/agent_mcp/splat_camera.ts'

process.umask(0o077)
const [file, ply, poses, axes] = process.argv.slice(2)
const root = process.env.SCANS_DIR
if (
  !root ||
  !file ||
  file !== basename(file) ||
  !file.endsWith('.glb') ||
  !ply ||
  !poses ||
  !axes ||
  process.argv.length !== 6
)
  throw Error('Set SCANS_DIR and supply scan.glb model.ply cameras.json y-up|splatkit-z180')
const scans = resolve(root),
  sessions = resolve(process.env.SESSIONS_DIR || join(scans, 'sessions'))
async function regular(p: string, max: number) {
  const s = await lstat(p)
  if (!s.isFile() || s.nlink !== 1 || s.size > max) throw Error('Expected a single regular file of supported size')
}
async function json(p: string, max = 8 * 1024 * 1024) {
  await regular(p, max)
  return JSON.parse(await readFile(p, 'utf8'))
}
for (const p of [scans, sessions]) if (!(await lstat(p)).isDirectory()) throw Error('Unexpected data directory')
await regular(join(scans, file), Number.MAX_SAFE_INTEGER)
const meta = await json(join(scans, file.slice(0, -4) + '.json'), 32 * 1024 * 1024)
const sessionId = meta.sessionId,
  scanId = scanIdFor(file)
if (!isServerSessionId(sessionId)) throw Error('A registered session is required')
const dir = join(sessions, sessionId)
if (!(await lstat(dir)).isDirectory()) throw Error('Invalid session directory')
const session = await json(join(dir, 'session.json')),
  owner = ownerFromRecord(meta)
if (
  !owner ||
  ownerFromRecord(session)?.sub !== owner.sub ||
  session.sessionId !== sessionId ||
  session.glbFilename !== file ||
  (session.registeredScanId != null && session.registeredScanId !== scanId) ||
  session.followsGlbFilename ||
  (session.projectId && session.projectId !== meta.projectId)
)
  throw Error('Scan and session must be linked in both directions with the same owner')
await regular(ply, 128 * 1024 * 1024)
const bytes = await readFile(ply)
const sha256 = createHash('sha256').update(bytes).digest('hex')
const { cameras } = await json(poses, 65536)
const bundle = cameraBundle.parse({
  schema: 1,
  binding: cameraBinding(owner.sub, file, sessionId),
  scanId,
  sessionId,
  cameras,
  axes,
  sha256,
  simulated: meta.simulated === true,
})
const manifest = JSON.stringify(bundle)
if (Buffer.byteLength(manifest) > 65536) throw Error('Camera bundle exceeds 64 KiB')
const preview = await snapshot({ bytes, bundle, view: { frame: bundle.cameras[0]!.frame, yaw: 0, pitch: 0, fov: 72 } })
if (!preview) throw Error('Cannot render the first camera in the supplied model')
const output = join(dir, 'mcp-splat.ply')
await writeFile(output, bytes, { mode: 0o600, flag: 'wx' })
try {
  await writeFile(join(dir, 'mcp-cameras.json'), manifest, { mode: 0o600, flag: 'wx' })
} catch (error) {
  await unlink(output)
  throw error
}
console.log('Registered', cameras.length, 'starting views for', preview.gaussians, 'Gaussians')
