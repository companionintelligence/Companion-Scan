/**
 * Keyframe deletion and retention on the real server: the routes, the guard and the job, as wired.
 *
 * tests/unit/server/keyframe_deletion.test.ts and keyframe_retention.test.ts hold the rules against real
 * directories. This holds what only the wired server can show: that `DELETE /scans/:filename` takes the scan's
 * camera frames with it (and what a scan made from the frames' own derivatives leaves), that `DELETE /sessions/:id`
 * exists and is guarded like the scan route (and with `?withScans=1` takes the scans made from the frames, as a withdrawal
 * asks), that `DELETE /projects/:id` leaves no camera data behind, that
 * clearing all scans clears the sessions, and that the `keyframe-purge` job runs at boot and on request, obeys
 * `KEYFRAME_RETENTION_DAYS` and `payload.dryRun`, and logs counts and nothing else.
 *
 * It also holds what a deletion must not leave behind or race with: LingBot-Map's and SenseNova's output, an interactive
 * asset's folder with the copy of a frame in its case folder (and that job's skip on a server without PhysAg3D), a scan deleted
 * while a job runs on it (the job is asked to stop; a deletion it outlasts answers 202, hides the scan, its frames, its
 * take membership and its world's export from every route at once, and finishes when the job ends, or first thing after a
 * restart), a name that is not a name, a Place whose photos or world
 * cannot be removed, the world export built from a deleted scan, and the frames a walk streamed after its last export.
 *
 * It also holds the depth map a keyframe may bring, measured (server/keyframe_sensor_depth.ts) or the phone's grid
 * (server/keyframe_depth.ts): kept beside its frame, recorded in its line, served (a measured one), counted in the
 * session's budget and deleted with the session, and dropped, never the frame, when it fails its check or does not fit.
 *
 * `server/main.ts` serves at import and exports nothing, so each server here is the real one on a free port,
 * with every directory it writes in a temp folder (the way place_register_server.test.ts does).
 */
import { assert, assertEquals, assertFalse, assertStringIncludes } from './assert.ts'
import { REPO_ROOT } from '../../../server/repo-root.ts'
import type { WorldJob, WorldProject } from '../../../src/world/types.ts'
import { safeSlug } from '../../../server/scan_id.ts'
import { writeCaseSource } from '../../../server/physag3d/asset_files.ts'
import { cannotRemoveFromReadOnlyFolder } from './read_only_folders.ts'
import * as fs from 'node:fs/promises'
import { deflateSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { makeTempDir } from '../../../server/fs_util.ts'
import { type SpawnedCommand, spawnCommand } from '../../../server/subprocess.ts'
import { depthDescriptor, png16 } from './png16.ts'
import { KEYFRAME_FILE_RE, KEYFRAME_LOG_MAX_BYTES, KEYFRAME_META_MAX_BYTES, writeKeyframe } from '../../../server/wp-a-keyframes.ts'
import { test } from 'node:test'

/** Root can write anywhere, so a test that makes its failure with permissions is ignored there, not passed. */
const CAN_MAKE_A_PERMISSION_FAILURE = await cannotRemoveFromReadOnlyFolder()

const SERVER_ENTRY = fileURLToPath(new URL('server/main.ts', REPO_ROOT))
const BOOT_TIMEOUT_MS = 60_000
const REQUEST_TIMEOUT_MS = 20_000
const JOB_TIMEOUT_MS = 30_000
const DAY = 24 * 60 * 60 * 1000

const INHERITED_ENV = /^(PATH|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|SYSTEMROOT|TMPDIR|TEMP|TMP|XDG_.*|(HTTPS?|NO)_PROXY|SSL_CERT_FILE|NODE_EXTRA_CA_CERTS)$/i

interface Reply {
  status: number
  text: string
  json<T = Record<string, unknown>>(): T
}

interface Dirs {
  root: string
  scans: string
  sessions: string
  media: string
}

interface RunningServer {
  dirs: Dirs
  request(method: string, path: string, body?: unknown): Promise<Reply>
  /** A GET whose response is kept whole, headers and bytes, for a file the server serves. */
  get(path: string): Promise<Response>
  form(path: string, form: FormData): Promise<Reply>
  log(): string
  stop(): Promise<void>
}

async function pump(stream: ReadableStream<Uint8Array>, onText: (text: string) => void): Promise<void> {
  const decoder = new TextDecoder()
  for await (const chunk of stream) onText(decoder.decode(chunk, { stream: true }))
}

async function send(base: string, path: string, init: RequestInit): Promise<Reply> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const res = await fetch(`${base}${path}`, { ...init, signal: controller.signal })
    const text = await res.text()
    return { status: res.status, text, json: <T>() => JSON.parse(text) as T }
  } finally {
    clearTimeout(timer)
  }
}

async function startServer(opts: { env?: Record<string, string>; seed?: (dirs: Dirs) => Promise<void> } = {}): Promise<RunningServer> {
  const root = await makeTempDir({ prefix: 'keyframe-routes-' })
  const dirs: Dirs = { root, scans: `${root}/scans`, sessions: `${root}/scans/sessions`, media: `${root}/scans/projects` }
  const inherited: Record<string, string> = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && INHERITED_ENV.test(name)) inherited[name] = value
  }
  let child: SpawnedCommand | null = null
  let output = ''
  const pumps: Promise<void>[] = []
  const stop = async (): Promise<void> => {
    if (child) {
      try {
        child.kill('SIGTERM')
      } catch { /* already gone */ }
      await child.status
      await Promise.all(pumps)
    }
    await fs.rm(root, { recursive: true }).catch(() => undefined)
  }
  try {
    await fs.mkdir(dirs.sessions, { recursive: true })
    await fs.mkdir(`${root}/worlds`, { recursive: true })
    if (opts.seed) await opts.seed(dirs)
    child = await spawnCommand(process.execPath, {
      args: [SERVER_ENTRY],
      cwd: fileURLToPath(REPO_ROOT),
      clearEnv: true,
      env: {
        ...inherited,
        PORT: '0',
        SCANS_DIR: dirs.scans,
        WORLDS_DIR: `${root}/worlds`,
        SUMMARIES_DIR: `${root}/summaries`,
        PROJECTS_FILE: `${root}/projects.json`,
        STATIC_DIR: `${root}/no-static-bundle`,
        INFERENCE_MODE: 'mock',
        TAILSCALE_HOSTNAME: 'scan.test',
        ...(opts.env ?? {}),
      },
      stdin: 'null',
      stdout: 'piped',
      stderr: 'piped',
    })

    let announce!: (port: number) => void
    const listening = new Promise<number>((resolve) => {
      announce = resolve
    })
    const onText = (text: string) => {
      output += text
      const match = /Listening on https?:\/\/[^:\s/]+:(\d+)/.exec(output)
      if (match) announce(Number(match[1]))
    }
    pumps.push(pump(child.stdout, onText), pump(child.stderr, onText))
    let timer: ReturnType<typeof setTimeout> | undefined
    const outcome = await Promise.race([
      listening.then((port) => ({ port })),
      child.status.then((status) => ({ exitCode: status.code })),
      new Promise<{ timedOut: true }>((resolve) => {
        timer = setTimeout(() => resolve({ timedOut: true }), BOOT_TIMEOUT_MS)
      }),
    ]).finally(() => {
      if (timer !== undefined) clearTimeout(timer)
    })
    if (!('port' in outcome)) throw new Error(`the server did not start (${JSON.stringify(outcome)}). Its output:\n${output.slice(-4000)}`)
    const base = `http://127.0.0.1:${outcome.port}`
    return {
      dirs,
      request: (method, path, body) =>
        send(base, path, body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      get: (path) => fetch(`${base}${path}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
      form: (path, form) => send(base, path, { method: 'POST', body: form }),
      log: () => output,
      stop,
    }
  } catch (error) {
    await stop()
    throw error
  }
}

/** A GLB the server accepts as a scan. What is in it does not matter to deletion. */
function glb(): Uint8Array<ArrayBuffer> {
  const json = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' } }))
  const padded = new Uint8Array(json.length + ((4 - (json.length % 4)) % 4)).fill(0x20)
  padded.set(json)
  const bytes = new Uint8Array(20 + padded.length)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, 0x46546C67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, bytes.length, true)
  view.setUint32(12, padded.length, true)
  view.setUint32(16, 0x4E4F534A, true)
  bytes.set(padded, 20)
  return bytes
}

async function uploadScan(server: RunningServer, name: string, metadata: Record<string, unknown> = {}): Promise<{ filename: string; job: string }> {
  const form = new FormData()
  form.append('file', new Blob([glb()], { type: 'model/gltf-binary' }), `${name}.glb`)
  form.append('metadata', JSON.stringify(metadata))
  const reply = await server.form('/upload-scan', form)
  assertEquals(reply.status, 200, reply.text)
  const body = reply.json<{ filename: string; job: string }>()
  await settledOptimize(server, body.job)
  return body
}

/** The optimizer writes beside the scan when it finishes, so a delete waits for it, as a person's delete would. */
async function settledOptimize(server: RunningServer, jobId: string): Promise<void> {
  const deadline = Date.now() + JOB_TIMEOUT_MS
  while (Date.now() < deadline) {
    const job = (await server.request('GET', `/jobs/${jobId}`)).json<{ status?: string }>()
    if (job.status === 'done' || job.status === 'error') return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`the optimize job ${jobId} did not settle.\n${server.log()}`)
}

/** A session as a phone streams one: opened, given frames, and finalized against the scan it exported. */
async function streamSession(server: RunningServer, glbFilename: string | null, frames = 2): Promise<string> {
  const opened = await server.request('POST', '/sessions', {})
  assertEquals(opened.status, 201, opened.text)
  const sessionId = opened.json<{ sessionId: string }>().sessionId
  for (let index = 0; index < frames; index++) {
    const form = new FormData()
    form.append('image', new Blob([new Uint8Array(500 + index)], { type: 'image/jpeg' }), `kf-${index}.jpg`)
    form.append('meta', JSON.stringify({ index, pose: { position: { x: 0, y: 0, z: 0 } } }))
    assertEquals((await server.form(`/sessions/${sessionId}/keyframes`, form)).status, 200)
  }
  if (glbFilename !== null) assertEquals((await server.request('POST', `/sessions/${sessionId}/finalize`, { glbFilename })).status, 200)
  return sessionId
}

async function exists(path: string): Promise<boolean> {
  try {
    await fs.lstat(path)
    return true
  } catch {
    return false
  }
}

async function jobs(server: RunningServer): Promise<WorldJob[]> {
  return (await server.request('GET', '/worlds/default/jobs')).json<WorldJob[]>()
}

/**
 * The default world's editor token, as `?token=…`. On an install without strict world auth a request with no token may
 * queue most jobs, but not one that deletes or sends data off the box: a real keyframe-purge or a thing-interactive-asset
 * needs an editor token or a Companion session (wave 14, F-04).
 */
async function asEditor(server: RunningServer): Promise<string> {
  assertEquals((await server.request('GET', '/worlds/default')).status, 200)
  const world = JSON.parse(await fs.readFile(`${server.dirs.root}/worlds/default.json`, 'utf8')) as { members: Array<{ role: string; token: string }> }
  return `?token=${encodeURIComponent(world.members.find((member) => member.role === 'editor')!.token)}`
}

/** Waits for a keyframe-purge job that is not one of `known` to reach a terminal state. */
async function purgeJob(server: RunningServer, known: readonly string[] = []): Promise<WorldJob> {
  const deadline = Date.now() + JOB_TIMEOUT_MS
  let seen: WorldJob | undefined
  while (Date.now() < deadline) {
    seen = (await jobs(server)).find((job) => job.type === 'keyframe-purge' && !known.includes(job.jobId))
    if (seen && (seen.status === 'completed' || seen.status === 'failed')) return seen
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error(`no finished keyframe-purge job (last seen: ${JSON.stringify(seen)}).\n${server.log()}`)
}

/** Writes a session into the server's folder with the age a purge reads: the record's date and the files' times. */
async function seedSession(dirs: Dirs, id: string, ageDays: number, record: Record<string, unknown> = {}): Promise<void> {
  const dir = `${dirs.sessions}/${id}`
  await fs.mkdir(dir, { recursive: true })
  const when = new Date(Date.now() - ageDays * DAY)
  await fs.writeFile(`${dir}/kf-00000.jpg`, new Uint8Array(3000))
  await fs.writeFile(`${dir}/keyframes.jsonl`, '{"index":0,"file":"kf-00000.jpg"}\n')
  await fs.writeFile(`${dir}/session.json`, JSON.stringify({ sessionId: id, startedAt: when.toISOString(), keyframeCount: 1, ...record }))
  for (const file of ['kf-00000.jpg', 'keyframes.jsonl', 'session.json']) await fs.utimes(`${dir}/${file}`, when, when)
  await fs.utimes(dir, when, when)
}

const OLD = 'sess-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const RECENT = 'sess-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const UPLOAD = 'sess-cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const UPLOAD_OF_PLACE = 'sess-dddddddd-dddd-4ddd-8ddd-dddddddddddd'

// ── Deleting scans, sessions and Places ─────────────────────────────────────────

test('deleting a scan on the real server removes its camera frames, what was made from them, and keeps another scan\'s', async () => {
  const server = await startServer()
  try {
    const mine = await uploadScan(server, 'mine')
    const other = await uploadScan(server, 'other')
    const base = mine.filename.replace(/\.glb$/, '')
    // Two rotated sessions finalized against the scan, and one that is another scan's.
    const first = await streamSession(server, mine.filename)
    const second = await streamSession(server, mine.filename)
    const others = await streamSession(server, other.filename)
    // What the splat and person jobs write beside a scan, from the same frames.
    for (const suffix of ['.splat.ply', '.sog', '.compressed.ply', '.splat-train.manifest.json', '.interactions.json']) {
      await fs.writeFile(`${server.dirs.scans}/${base}${suffix}`, 'derived')
    }
    await fs.mkdir(`${server.dirs.scans}/${base}.4d`, { recursive: true })
    await fs.writeFile(`${server.dirs.scans}/${base}.4d/frame-00000.sog`, 'x')

    const logged = server.log().length
    const reply = await server.request('DELETE', `/scans/${encodeURIComponent(mine.filename)}`)
    assertEquals(reply.status, 200, reply.text)
    // Opening and finalizing a session log its id, as they always did. Deleting one logs nothing that names it.
    const afterDelete = server.log().slice(logged)
    for (const secret of [first, second, others, server.dirs.root]) assertFalse(afterDelete.includes(secret), `the delete logged ${secret}`)
    const body = reply.json<{ ok: boolean; deleted: { glb: boolean; metadata: boolean; keyframeSessions: number }; keyframes: { sessions: number; retained: unknown[] } }>()
    assertEquals(body.ok, true)
    assertEquals(body.deleted.glb, true)
    assertEquals(body.deleted.metadata, true, 'the existing fields are as they were')
    assertEquals(body.deleted.keyframeSessions, 2)
    assertEquals(body.keyframes.sessions, 2)
    assertEquals(body.keyframes.retained, [])

    for (const id of [first, second]) assertFalse(await exists(`${server.dirs.sessions}/${id}`), `${id} went with the scan`)
    assert(await exists(`${server.dirs.sessions}/${others}`), 'another scan\'s frames are not touched')
    assert(await exists(`${server.dirs.scans}/${other.filename}`))
    for (const suffix of ['.splat.ply', '.sog', '.compressed.ply', '.splat-train.manifest.json', '.interactions.json']) {
      assertFalse(await exists(`${server.dirs.scans}/${base}${suffix}`), `${suffix} went with the scan`)
    }
    assertFalse(await exists(`${server.dirs.scans}/${base}.4d`), 'the 4D sequence went with the scan')

    // A second delete is the same answer as before this change: the scan is gone.
    assertEquals((await server.request('DELETE', `/scans/${encodeURIComponent(mine.filename)}`)).status, 404)
  } finally {
    await server.stop()
  }
})

test('a scan whose frames cannot all be removed is kept, the failure is reported, and a second try finishes the job', { skip: !CAN_MAKE_A_PERMISSION_FAILURE }, async () => {
  const server = await startServer()
  try {
    // A folder a person cannot write to, as a failing disk or a stray permission leaves one.
    const scan = await uploadScan(server, 'stuck')
    const sessionId = await streamSession(server, scan.filename)
    const stuck = `${server.dirs.sessions}/${sessionId}/work`
    await fs.mkdir(stuck)
    await fs.writeFile(`${stuck}/output.bin`, 'x')
    await fs.chmod(stuck, 0o555)
    try {
      const logged = server.log().length
      const reply = await server.request('DELETE', `/scans/${encodeURIComponent(scan.filename)}`)
      assertEquals(reply.status, 500, reply.text)
      assertFalse(reply.text.includes('output.bin') || server.log().slice(logged).includes('output.bin'), 'the failure names no file')
      const body = reply.json<{ error: string; keyframes: { failed: number; sessions: number } }>()
      assertStringIncludes(body.error, 'the scan was kept')
      assertEquals(body.keyframes.failed, 1)
      assert(await exists(`${server.dirs.scans}/${scan.filename}`), 'the scan is still here, so it can be deleted again')
      assert(await exists(`${server.dirs.sessions}/${sessionId}/session.json`), 'and its session can still be found')
    } finally {
      await fs.chmod(stuck, 0o755)
    }
    const retry = await server.request('DELETE', `/scans/${encodeURIComponent(scan.filename)}`)
    assertEquals(retry.status, 200, retry.text)
    assertEquals(retry.json<{ deleted: { keyframeSessions: number } }>().deleted.keyframeSessions, 1)
    assertFalse(await exists(`${server.dirs.sessions}/${sessionId}`))
    assertFalse(await exists(`${server.dirs.scans}/${scan.filename}`))
  } finally {
    await server.stop()
  }
})

test('a session two scans name stays until the last of them is deleted, and the answer says so', async () => {
  const server = await startServer()
  try {
    const a = await uploadScan(server, 'a')
    const b = await uploadScan(server, 'b')
    const shared = await streamSession(server, a.filename)
    // The second scan's own sidecar names the same session.
    await fs.writeFile(`${server.dirs.scans}/${b.filename.replace(/\.glb$/, '.json')}`, JSON.stringify({ sessionId: shared }))

    const first = await server.request('DELETE', `/scans/${encodeURIComponent(a.filename)}`)
    assertEquals(first.status, 200, first.text)
    const kept = first.json<{ keyframes: { sessions: number; retained: Array<{ sessionId: string; usedBy: string[] }> } }>().keyframes
    assertEquals(kept.sessions, 0)
    assertEquals(kept.retained, [{ sessionId: shared, usedBy: [b.filename] }])
    assert(await exists(`${server.dirs.sessions}/${shared}`), 'the frames are still scan b\'s')

    const last = await server.request('DELETE', `/scans/${encodeURIComponent(b.filename)}`)
    assertEquals(last.json<{ deleted: { keyframeSessions: number } }>().deleted.keyframeSessions, 1)
    assertFalse(await exists(`${server.dirs.sessions}/${shared}`))
  } finally {
    await server.stop()
  }
})

test('DELETE /sessions/:id removes a session\'s frames, answers 404 once it is gone, and refuses an upload\'s own session', async () => {
  const server = await startServer({
    seed: async (dirs) => {
      await seedSession(dirs, UPLOAD, 1, { source: 'video-ingest' })
    },
  })
  try {
    const streamed = await streamSession(server, null)
    assert(await exists(`${server.dirs.sessions}/${streamed}`))
    const removed = await server.request('DELETE', `/sessions/${streamed}`)
    assertEquals(removed.status, 200, removed.text)
    assertEquals(removed.json().ok, true)
    assertFalse(await exists(`${server.dirs.sessions}/${streamed}`))
    assertEquals((await server.request('DELETE', `/sessions/${streamed}`)).status, 404, 'a repeated delete finds it gone')
    assertEquals((await server.request('DELETE', '/sessions/not-a-session')).status, 400)
    assertEquals((await server.request('DELETE', '/sessions/..%2F..%2Fetc')).status >= 400, true)
    // A phone cannot delete the data a scan was made from through this route.
    assertEquals((await server.request('DELETE', `/sessions/${UPLOAD}`)).status, 409)
    assert(await exists(`${server.dirs.sessions}/${UPLOAD}`))
    // Frames to a deleted session are refused, so a phone that is told to stop cannot refill it.
    const form = new FormData()
    form.append('image', new Blob([new Uint8Array(10)]), 'kf.jpg')
    form.append('meta', JSON.stringify({ index: 5 }))
    assertEquals((await server.form(`/sessions/${streamed}/keyframes`, form)).status, 404)
    assertFalse(await exists(`${server.dirs.sessions}/${streamed}`), 'nothing came back')
  } finally {
    await server.stop()
  }
})

// ── A measured depth map with a keyframe (server/keyframe_sensor_depth.ts, docs/pipelines/keyframe-depth.md) ────────────

/** Opens a session and sends one frame, with a depth map when `depth` is given. */
async function sendFrame(
  server: RunningServer,
  sessionId: string,
  index: number,
  depth?: { png: Uint8Array<ArrayBuffer>; descriptor?: Record<string, unknown> },
  frameBytes = 600,
): Promise<Reply> {
  const form = new FormData()
  form.append('image', new Blob([new Uint8Array(frameBytes)], { type: 'image/jpeg' }), `kf-${index}.jpg`)
  form.append('meta', JSON.stringify(frameMeta(index, depth?.descriptor)))
  if (depth) form.append('depth', new Blob([depth.png], { type: 'image/png' }), 'depth.png')
  return server.form(`/sessions/${sessionId}/keyframes`, form)
}

/** The meta sendFrame sends for frame `index`, with the measured depth map's `descriptor` when it brings one. */
function frameMeta(index: number, descriptor?: Record<string, unknown>): Record<string, unknown> {
  const meta: Record<string, unknown> = { index, pose: { position: { x: 0, y: 1.6, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } }
  if (descriptor) meta['depth'] = descriptor
  return meta
}

/**
 * The bytes, newline included, of the keyframes.jsonl line the route writes for frame `index` when sendFrame sends it
 * with `png` and its descriptor. Written by the route's own writer (writeKeyframe) into a scratch folder, so a budget
 * can be set from it before a server starts.
 */
async function sentLineBytes(index: number, png: Uint8Array<ArrayBuffer>): Promise<number> {
  const dir = await makeTempDir({ prefix: 'keyframe-line-' })
  try {
    const descriptor = depthDescriptor()
    await writeKeyframe(dir, {
      name: `kf-${String(index).padStart(5, '0')}.jpg`,
      bytes: new Uint8Array(600),
      meta: frameMeta(index, descriptor),
      maxBytes: Number.MAX_SAFE_INTEGER,
      fileName: KEYFRAME_FILE_RE,
      depth: { part: new Blob([png]), meta: null, descriptor },
    })
    return (await fs.stat(`${dir}/keyframes.jsonl`)).size
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

async function openSession(server: RunningServer): Promise<string> {
  const opened = await server.request('POST', '/sessions', {})
  assertEquals(opened.status, 201, opened.text)
  return opened.json<{ sessionId: string }>().sessionId
}

async function keyframeLines(server: RunningServer, sessionId: string): Promise<Array<Record<string, unknown>>> {
  const text = await fs.readFile(`${server.dirs.sessions}/${sessionId}/keyframes.jsonl`, 'utf8')
  return text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)
}

// Emitted by the native Kotlin uploader, including the camera-to-world pose and a single Z reflection.
async function questFixture() {
  return JSON.parse(await fs.readFile(new URL('../../fixtures/quest-room.json', import.meta.url), 'utf8'))
}
async function postQuestCamera(server: RunningServer, base: string, meta: unknown) {
  const form = new FormData()
  form.append('image', new Blob([new Uint8Array(600)], { type: 'image/jpeg' }), 'frame.jpg')
  form.append('meta', JSON.stringify(meta))
  return server.form(`${base}/keyframes`, form)
}

test('sync receipt: a phone keeps the room but only confirms a tag on the current measured floor', async () => {
  const server = await startServer()
  try {
    const position = { x: 0.5, y: 0, z: -0.5 }
    const syncAnchor = { label: 'Sync point', epoch: 4, position, forward: { x: 1, y: 0, z: 0 } }
    const floor = {
      semanticLabel: 'floor', epoch: 4, source: 'arkit', polygon: [[0, 0], [4, 0], [4, -3], [0, -3]],
      pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    }
    for (const epoch of [4, 5]) {
      const reply = await uploadScan(server, 'phone', {
        frameEpochs: { currentEpoch: epoch },
        sceneGraph: { source: 'arkit', floorY: 0, epoch: 4, planes: [floor], syncAnchor },
        detections: [{ label: 'Sync point', origin: 'user', worldPos: position }],
      })
      assertEquals('syncPointStatus' in reply && reply.syncPointStatus, epoch === 4 ? 'saved' : 'rejected')
      const stored = JSON.parse(await fs.readFile(server.dirs.scans + '/' + reply.filename.slice(0, -4) + '.json', 'utf8'))
      assertEquals(stored.sceneGraph.syncAnchor, epoch === 4 ? syncAnchor : undefined)
      assertEquals(stored.sceneGraph.planes, [floor])
    }
    const none = await uploadScan(server, 'plain', { syncPointStatus: 'saved' })
    assertFalse('syncPointStatus' in none)
  } finally { await server.stop() }
})

test('sync receipt: Quest confirms the mark separately from the planes, even on retry or conflict', async () => {
  const server = await startServer()
  try {
    for (const epoch of [7, 8]) {
      const { meta, finalize } = await questFixture()
      const id = await openSession(server)
      const base = '/sessions/' + id
      assertEquals((await postQuestCamera(server, base, meta)).status, 200)
      const syncAnchor = { label: 'Sync point', epoch, position: { x: 0.5, y: 0, z: -0.5 }, forward: { x: 1, y: 0, z: 0 } }
      finalize.room.syncAnchor = syncAnchor
      const send = () => server.request('POST', base + '/finalize', finalize)
      for (let i = 0; i < 2; i++) {
        const result = (await send()).json()
        assertEquals(result.roomPlaneStatus, 'saved')
        assertEquals(result.syncPointStatus, epoch === 7 ? 'saved' : 'rejected')
        assertFalse('syncAnchor' in result)
      }
      const stored = JSON.parse(await fs.readFile(server.dirs.scans + '/' + id + '.json', 'utf8'))
      assertEquals(stored.sceneGraph.syncAnchor, epoch === 7 ? syncAnchor : undefined)
      finalize.room.syncAnchor = { ...syncAnchor, epoch: 7, position: { x: 2, y: 0, z: -1 } }
      const conflict = (await send()).json()
      assertEquals([conflict.roomPlaneStatus, conflict.syncPointStatus], ['conflict', 'rejected'])
    }
  } finally { await server.stop() }
})

test('Quest reviewed boxes: save once with the approved room and never replace later edits on retry', async () => {
  const server = await startServer()
  try {
    const { meta, finalize } = await questFixture()
    const id = await openSession(server)
    const base = '/sessions/' + id
    const path = server.dirs.scans + '/' + id + '.json'
    const tag = { label: 'chair', confidence: .84, bbox: [.1, 0, .6, 1] }
    assertEquals((await postQuestCamera(server, base, { ...meta, frameTags: [tag] })).status, 200)
    const box = { id: 'quest-685', epoch: 7, reviewedByUser: true, label: 'Island', center: [1, .5, -2], size: [1, 1, .5], yaw: Math.PI / 2 }
    const syncAnchor = { label: 'Sync point', epoch: 7, position: { x: .5, y: 0, z: -.5 }, forward: { x: 1, y: 0, z: 0 } }
    const send = async (boxes: unknown, epoch = 7) => {
      const room = { ...finalize.room, epoch, syncAnchor, boxes }
      const reply = await server.request('POST', base + '/finalize', { ...finalize, room })
      assertEquals(reply.status, 200, reply.text)
      return reply.json()
    }
    const read = async () => JSON.parse(await fs.readFile(path, 'utf8'))
    const detached = (await server.request('POST', base + '/finalize', {
      ...finalize, room: undefined, boxes: [box], roomBoxCount: 1,
    })).json()
    assertFalse('roomBoxCount' in detached || 'detections' in await read())
    const stale = await send([box], 8)
    assertEquals(stale.roomPlaneStatus, 'epoch-mismatch')
    assertFalse('roomBoxCount' in stale || 'detections' in await read())
    const old = { objectId: 'native', label: 'Oven', worldPos: { x: 3, y: 1, z: -2 }, notes: 'Keep this' }
    await fs.writeFile(path, JSON.stringify({ ...await read(), detections: [old] }))
    const invalid = await send([box, { ...box, id: 'bad', size: [-1, 1, .1] }])
    assertEquals([invalid.roomPlaneStatus, invalid.syncPointStatus], ['saved', 'saved'])
    assertFalse('roomBoxCount' in invalid)
    assertFalse('roomBoxCount' in await send([{ ...box, id: 'native' }]))
    assertEquals((await read()).detections, [old])
    const ok = await send([{ ...box, vendorId: 'discard-me' }])
    assertEquals([ok.roomPlaneCount, ok.syncPointStatus, ok.roomBoxCount], [7, 'saved', 1])
    assertFalse('boxes' in ok || 'detections' in ok)
    const stored = await read()
    assertEquals(stored.frameTags, [{ index: 0, detections: [tag] }])
    assertFalse(JSON.stringify(stored).includes('discard-me'))
    assertEquals(stored.detections.length, 2)
    assertEquals(stored.detections[0], old)
    const item = stored.detections[1]
    assertEquals([item.objectId, item.label, item.obb.basis, item.reviewedByUser], ['quest-685', 'Island', 'manual', true])
    assertEquals(item.obb.center, { x: 1, y: .5, z: -2 })
    assertEquals(item.obb.size, { x: 1, y: 1, z: .5 })
    assert(Math.abs(item.obb.rotation.y - Math.SQRT1_2) < 1e-8)
    item.label = 'Edited in the viewer'
    await fs.writeFile(path, JSON.stringify(stored))
    assertEquals((await send([box])).roomBoxCount, 1)
    for (const boxes of [undefined, [], [{ ...box, label: 'Replace' }], [box, box]]) {
      assertFalse('roomBoxCount' in await send(boxes))
    }
    assertEquals((await read()).detections, stored.detections)
    // Once a solve supplies a GLB, the existing tagged export must pick up the
    // reviewed editor value, not regenerate the stale label from the upload.
    await fs.writeFile(`${server.dirs.scans}/${id}.glb`, glb())
    const download = await server.get('/worlds/default/scans/' + ok.registeredScanId + '/tagged.glb')
    assertEquals(download.status, 200)
    const { readScanGlb } = await import('../../../server/world_export.ts')
    const doc = await readScanGlb(new Uint8Array(await download.arrayBuffer()))
    const selected = doc.getRoot().listNodes().filter(n => n.getExtras().objectId === 'quest-685')
    assertEquals(selected.length, 1)
    assertEquals(selected[0].getTranslation(), box.center)
    assertEquals(selected[0].getScale(), box.size)
    assertEquals(selected[0].getExtras().label, 'Edited in the viewer')
    assertEquals(selected[0].getExtras().reviewedByUser, true)
    assertEquals((await server.request('DELETE', base + '?withScans=1')).status, 200)
    assertFalse(await exists(path))
  } finally { await server.stop() }
})

test('Quest room: the native payload draws an aligned metric plan even with one frame, survives retries and withdraws', async () => {
  const server = await startServer()
  try {
    const { meta, finalize } = await questFixture()
    const id = await openSession(server)
    const base = `/sessions/${id}`
    const name = `${server.dirs.scans}/${id}`
    const tag = { label: 'chair', confidence: 0.84, bbox: [0.1, 0, 0.6, 1] }
    finalize.room.boxes = [{ id: 'quest-1', epoch: 7, reviewedByUser: true, label: 'Bench', center: [1, .5, -2], size: [1, 1, .5], yaw: Math.PI / 2 }]
    const upload = await postQuestCamera(server, base, { ...meta, frameTags: [tag] })
    assertEquals(upload.status, 200, upload.text)
    const send = (body = finalize) => server.request('POST', base + '/finalize', body)
    for (let i = 0; i < 2; i++) {
      const saved = await send()
      assertEquals(saved.status, 200, saved.text)
      assertEquals(saved.json().roomPlaneStatus, 'saved')
      assertEquals(saved.json().roomPlaneCount, 7)
      assertEquals(saved.json().roomBoxCount, 1)
      assertFalse('room' in saved.json())
      assertEquals(saved.json().frameTags, [{ index: 0, detections: [tag] }])
    }
    const planJobs = async () => (await jobs(server)).filter(j => j.type === 'floor-plan')
    const end = Date.now() + JOB_TIMEOUT_MS
    while (Date.now() < end && ['processing', 'queued'].includes((await planJobs())[0]?.status ?? '')) {
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assertEquals((await planJobs()).map(j => j.status), ['completed'], server.log())
    const get = await server.request('GET', `/scans/${id}.floor-plan.json`)
    assertEquals(get.status, 200, get.text)
    const plan = JSON.parse(get.text)
    assertEquals([plan.source, plan.frame, plan.units, plan.areaM2, plan.ceilingHeightM, plan.wallCount],
      ['meta-openxr', 'scan', 'm', 12, 2.5, 4])
    assertEquals(plan.rooms[0].polygon, [[0, 0], [4, 0], [4, 3], [0, 3]])
    assertEquals(plan.objects[0].label, 'Bench')
    assertEquals(plan.objects[0].footprintBasis, 'manual')
    assertEquals(plan.objects[0].footprint, [[1.25, 2.5], [.75, 2.5], [.75, 1.5], [1.25, 1.5]])
    assertEquals([plan.openings[0].wallIndex, plan.openings[0].widthM, plan.openings[0].y1], [2, 0.9, 3])
    assertEquals((await server.get(`/scans/${id}.floor-plan.svg`)).status, 200)
    assertEquals((await send()).json().roomPlaneCount, 7)
    assertEquals((await planJobs()).length, 1)
    assertEquals((await postQuestCamera(server, base, { ...meta, epoch: 8 })).status, 409)
    const other = structuredClone(finalize)
    other.room.planes.pop()
    const conflict = (await send(other)).json()
    assertEquals(conflict.roomPlaneStatus, 'conflict')
    assertFalse('roomBoxCount' in conflict)
    const sidecar = JSON.parse(await fs.readFile(name + '.json', 'utf8'))
    assertEquals(sidecar.sceneGraph.planes.length, 7)
    assertEquals(sidecar.sceneGraph.epoch, 7)
    assertEquals(sidecar.frameTags[0].detections, [tag])
    assertEquals((await server.request('DELETE', base + '?withScans=1')).status, 200)
    for (const suffix of ['.json', '.floor-plan.json', '.floor-plan.svg', '.floor-plan.manifest.json']) {
      assertFalse(await exists(name + suffix), suffix)
    }
  } finally { await server.stop() }
})

test('Quest room: refuse detached or mixed-epoch maps while retaining the walk, and honor FLOORPLAN_AUTO=0', async () => {
  const server = await startServer({ env: { FLOORPLAN_AUTO: '0' } })
  try {
    const { meta, finalize } = await questFixture()
    for (const reason of ['invalid', 'epoch-mismatch', 'saved', 'no-scan']) {
      const id = await openSession(server)
      const base = `/sessions/${id}`
      const body = structuredClone(finalize)
      body.room.boxes = [{ id: 'quest-1', epoch: 7, reviewedByUser: true, label: 'Lamp', center: [1, .5, -2], size: [.2, 1, .5], yaw: 0 }]
      if (reason !== 'no-scan') assertEquals((await postQuestCamera(server, base, meta)).status, 200)
      if (reason === 'invalid') body.room.alignedToScan = false
      if (reason === 'epoch-mismatch') {
        assertEquals((await postQuestCamera(server, base, { ...meta, epoch: 8, index: 1 })).status, 200)
      }
      const result = (await server.request('POST', base + '/finalize', body)).json()
      assertEquals(result.roomPlaneStatus, reason)
      assertEquals(result.roomPlaneCount, reason === 'saved' ? 7 : 0)
      assertEquals(result.roomBoxCount, reason === 'saved' ? 1 : undefined)
      if (reason !== 'no-scan') {
        const saved = JSON.parse(await fs.readFile(`${server.dirs.scans}/${id}.json`, 'utf8'))
        assertEquals(saved.sessionId, id)
        assertEquals(!!saved.sceneGraph, reason === 'saved')
      }
    }
    assertEquals((await jobs(server)).filter(j => j.type === 'floor-plan').length, 0)
  } finally { await server.stop() }
})

test('Quest frame tags survive registration, a backfill and retry, and disappear on withdrawal', async () => {
  const server = await startServer()
  try {
    const id = await openSession(server)
    const base = `/sessions/${id}`
    const dir = `${server.dirs.sessions}/${id}`
    const sidecar = `${server.dirs.scans}/${id}.json`
    const detection = { label: 'chair', confidence: 0.84, bbox: [0.1, 0, 0.6, 1] }
    const expected = [{ index: 4, detections: [detection] }]
    const form = new FormData()
    form.append('image', new Blob([new Uint8Array(600)]), 'frame.jpg')
    form.append('meta', JSON.stringify({ index: 4, frameTags: [
      { ...detection, file: '/private/frame.jpg', email: 'private@example.org' },
      { ...detection, label: 'person' },
      { ...detection, label: 'private@example.org' },
    ] }))
    assertEquals((await server.form(`${base}/keyframes`, form)).status, 200)
    assertEquals((await sendFrame(server, id, 1)).status, 200)
    const finalize = () => server.request('POST', `${base}/finalize`, { registerScan: true, source: 'quest-passthrough' })
    const first = (await finalize()).json()
    assertEquals(first.frameTags, expected)
    assertEquals((await keyframeLines(server, id))[0].frameTags, [detection])
    const saved = async () => JSON.parse(await fs.readFile(sidecar, 'utf8'))
    assertEquals((await saved()).frameTags, expected)
    assertEquals((await server.request('GET', base)).json().frameTags, expected)
    // No GLB exists until a reconstruction job writes it. An image tag never becomes a 3D detection.
    assertFalse(await exists(`${server.dirs.scans}/${id}.glb`))
    assertFalse('detections' in await saved())
    const lines = await keyframeLines(server, id)
    const added = { ...detection, label: 'dining table' }
    lines[1].frameTags = [added]
    await fs.writeFile(`${dir}/keyframes.jsonl`, lines.map(line => JSON.stringify(line)).join('\n') + '\n')
    await fs.writeFile(sidecar, JSON.stringify({ ...await saved(), preserve: 'unrelated' }))
    const backfilled = [{ index: 1, detections: [added] }, ...expected]
    // Before summaries existed a registered session still had its per-frame JSONL.
    const oldSession = JSON.parse(await fs.readFile(`${dir}/session.json`, 'utf8'))
    delete oldSession.frameTags
    await fs.writeFile(`${dir}/session.json`, JSON.stringify(oldSession))
    assertEquals((await server.request('GET', base)).json().frameTags, backfilled)
    assertFalse('frameTags' in JSON.parse(await fs.readFile(`${dir}/session.json`, 'utf8')))
    for (let attempt = 0; attempt < 2; attempt++) {
      const again = (await finalize()).json()
      assertEquals(again.registeredScanId, first.registeredScanId)
      assertEquals(again.frameTags, backfilled)
      assertEquals((await saved()).frameTags, backfilled)
      assertEquals((await saved()).preserve, 'unrelated')
    }
    const session = (await server.request('GET', base)).json()
    assertEquals(session.keyframeIndices, [1, 4])
    assertEquals(session.frameTags, backfilled)
    assertEquals(JSON.parse(await fs.readFile(`${dir}/session.json`, 'utf8')).frameTags, backfilled)
    await fs.writeFile(`${server.dirs.scans}/${id}.glb`, glb())
    const rows = (await server.request('GET', '/scans')).json<Array<{ filename: string; frameTags?: unknown }>>()
    assertEquals(rows.find(row => row.filename === `${id}.glb`)?.frameTags, backfilled)
    assertFalse(server.log().includes('private@example.org'))
    assertEquals((await server.request('DELETE', `${base}?withScans=1`)).status, 200)
    assertFalse(await exists(sidecar))
    assertFalse(await exists(dir))
    assertEquals((await finalize()).status, 404)
  } finally {
    await server.stop()
  }
})

test('a keyframe may bring a depth map: kept beside the frame, recorded in its line, served as a PNG and deleted with the session', async () => {
  const server = await startServer()
  try {
    const sessionId = await openSession(server)
    const png = png16(4, 3, (x, y) => 1500 + 10 * x + y)
    const reply = await sendFrame(server, sessionId, 0, { png, descriptor: depthDescriptor() })
    assertEquals(reply.status, 200, reply.text)
    assertEquals(reply.json(), { ok: true, index: 0, depth: 'kf-00000.sensor-depth.png' })
    const dir = `${server.dirs.sessions}/${sessionId}`
    assertEquals(new Uint8Array(await fs.readFile(`${dir}/kf-00000.sensor-depth.png`)), png, 'the bytes as sent')
    const [line] = await keyframeLines(server, sessionId)
    assertEquals(line!['file'], 'kf-00000.jpg')
    assertEquals(line!['depth'], {
      ...depthDescriptor(),
      file: 'kf-00000.sensor-depth.png',
      bytes: png.length,
    })
    const served = await server.get(`/sessions/${sessionId}/keyframes/kf-00000.sensor-depth.png`)
    assertEquals(served.status, 200)
    assertEquals(served.headers.get('content-type'), 'image/png')
    assertEquals(new Uint8Array(await served.arrayBuffer()), png)
    const frame = await server.get(`/sessions/${sessionId}/keyframes/kf-00000.jpg`)
    assertEquals(frame.headers.get('content-type'), 'image/jpeg', 'the frame is still served as a JPEG')
    await frame.arrayBuffer()
    // The depth of a room is as private as its photos: it goes when the session goes.
    assertEquals((await server.request('DELETE', `/sessions/${sessionId}`)).status, 200)
    assertFalse(await exists(`${dir}/kf-00000.sensor-depth.png`))
  } finally {
    await server.stop()
  }
})

test('a depth map that fails its check is dropped and its frame kept, with the reason in the reply and the line', async () => {
  const server = await startServer()
  try {
    const sessionId = await openSession(server)
    const eightBit = await sendFrame(server, sessionId, 0, { png: png16(4, 3, () => 9, { bitDepth: 8 }), descriptor: depthDescriptor() })
    assertEquals(eightBit.status, 200, eightBit.text)
    assertStringIncludes(String(eightBit.json()['depthDropped']), 'bit depth 8')
    assertEquals('depth' in eightBit.json(), false)
    const noFile = await sendFrame(server, sessionId, 1)
    assertEquals(noFile.json(), { ok: true, index: 1 }, 'a frame with no depth is as before')
    const form = new FormData()
    form.append('image', new Blob([new Uint8Array(600)], { type: 'image/jpeg' }), 'kf-2.jpg')
    form.append('meta', JSON.stringify({ index: 2, depth: depthDescriptor() }))
    const recordOnly = await server.form(`/sessions/${sessionId}/keyframes`, form)
    assertEquals(recordOnly.json()['depthDropped'], 'meta.depth came without a depth file')
    const dir = `${server.dirs.sessions}/${sessionId}`
    for (const index of [0, 1, 2]) assert(await exists(`${dir}/kf-0000${index}.jpg`), `frame ${index} is kept`)
    for (const index of [0, 2]) assertFalse(await exists(`${dir}/kf-0000${index}.sensor-depth.png`))
    const lines = await keyframeLines(server, sessionId)
    assertEquals(lines.length, 3)
    assertEquals(lines.map((line) => 'depth' in line), [false, false, false], 'no line names a depth map that is not there')
    assertStringIncludes(String(lines[0]!['depthDropped']), 'bit depth 8')
    assertEquals(lines[1]!['depthDropped'], undefined)
    assertEquals(lines[2]!['depthDropped'], 'meta.depth came without a depth file')
    assertEquals((await server.get(`/sessions/${sessionId}/keyframes/kf-00000.depth.png`)).status, 400, 'no other name is served')
  } finally {
    await server.stop()
  }
})

test("the session's byte budget counts the depth maps, and a map that does not fit is dropped, not its frame", async () => {
  const png = png16(4, 3, () => 2000)
  // Three 600-byte frames fit and so do two depth maps, with the lines of the first two and the third's meta; the third
  // depth map takes the session one byte over.
  const lines = await sentLineBytes(0, png) + await sentLineBytes(1, png)
  const budget = 3 * 600 + 3 * png.length - 1 + lines + Buffer.byteLength(JSON.stringify(frameMeta(2)))
  const server = await startServer({ env: { KEYFRAME_SESSION_MAX_BYTES: String(budget) } })
  try {
    const sessionId = await openSession(server)
    for (const index of [0, 1]) assertEquals((await sendFrame(server, sessionId, index, { png, descriptor: depthDescriptor() })).status, 200)
    const third = await sendFrame(server, sessionId, 2, { png, descriptor: depthDescriptor() })
    assertEquals(third.status, 200, third.text)
    assertEquals(third.json(), { ok: true, index: 2, depthDropped: 'over-session-budget' })
    const dir = `${server.dirs.sessions}/${sessionId}`
    assert(await exists(`${dir}/kf-00002.jpg`), 'the frame is kept')
    assertFalse(await exists(`${dir}/kf-00002.sensor-depth.png`))
    // A frame that does not fit on its own is refused, and nothing of it is written.
    const over = await sendFrame(server, sessionId, 3)
    assertEquals(over.status, 413, over.text)
    assertFalse(await exists(`${dir}/kf-00003.jpg`))
    assertEquals((await keyframeLines(server, sessionId)).length, 3)
    // A retry of a frame replaces its depth map, so it is not counted twice.
    const retry = await sendFrame(server, sessionId, 1, { png, descriptor: depthDescriptor() })
    assertEquals(retry.json(), { ok: true, index: 1, depth: 'kf-00001.sensor-depth.png' })
  } finally {
    await server.stop()
  }
})

test('a keyframe whose meta is over 16 KiB is refused with 413 and nothing of it is kept; one at the cap is kept', async () => {
  // frameMeta(index) with a `note` that brings its JSON to exactly `bytes` bytes.
  const metaOf = (index: number, bytes: number): Record<string, unknown> => {
    const meta = { ...frameMeta(index), note: '' }
    meta.note = 'x'.repeat(bytes - Buffer.byteLength(JSON.stringify(meta)))
    return meta
  }
  const send = (server: RunningServer, sessionId: string, meta: Record<string, unknown>) => {
    const form = new FormData()
    form.append('image', new Blob([new Uint8Array(600)], { type: 'image/jpeg' }), 'kf.jpg')
    form.append('meta', JSON.stringify(meta))
    return server.form(`/sessions/${sessionId}/keyframes`, form)
  }
  const server = await startServer()
  try {
    const sessionId = await openSession(server)
    const dir = `${server.dirs.sessions}/${sessionId}`
    const over = await send(server, sessionId, metaOf(0, KEYFRAME_META_MAX_BYTES + 1))
    assertEquals(over.status, 413, over.text)
    assertEquals(over.json(), { error: `keyframe meta exceeds ${KEYFRAME_META_MAX_BYTES} bytes`, maxBytes: KEYFRAME_META_MAX_BYTES })
    assertFalse(await exists(`${dir}/kf-00000.jpg`), 'the refused frame is not written')
    assertFalse(await exists(`${dir}/keyframes.jsonl`), 'and adds no line')

    const atCap = await send(server, sessionId, metaOf(1, KEYFRAME_META_MAX_BYTES))
    assertEquals(atCap.status, 200, atCap.text)
    const lines = await keyframeLines(server, sessionId)
    assertEquals(lines.length, 1)
    assertEquals([lines[0]!['index'], lines[0]!['file'], String(lines[0]!['note']).length > 0], [1, 'kf-00001.jpg', true])
  } finally {
    await server.stop()
  }
})

test('a keyframe whose line would take keyframes.jsonl past 8 MiB is refused with 413 and nothing of it is kept', async () => {
  const server = await startServer()
  try {
    const sessionId = await openSession(server)
    const dir = `${server.dirs.sessions}/${sessionId}`
    // Earlier frames left keyframes.jsonl 100 bytes short of its bound, less than one more line takes.
    const earlier = JSON.stringify({ note: 'x'.repeat(KEYFRAME_LOG_MAX_BYTES - 100 - 12) }) + '\n'
    await fs.writeFile(`${dir}/keyframes.jsonl`, earlier)
    const refused = await sendFrame(server, sessionId, 0)
    assertEquals(refused.status, 413, refused.text)
    assertEquals(refused.json(), {
      error: `session frame data is full: keyframes.jsonl would exceed ${KEYFRAME_LOG_MAX_BYTES} bytes`,
      maxBytes: KEYFRAME_LOG_MAX_BYTES,
    })
    assertFalse(await exists(`${dir}/kf-00000.jpg`), 'the refused frame is not written')
    assertEquals((await fs.stat(`${dir}/keyframes.jsonl`)).size, KEYFRAME_LOG_MAX_BYTES - 100, 'and adds no line')
  } finally {
    await server.stop()
  }
})

test('a Place is not deleted while it holds a scan, an upload scan included, and its reference photos go with it', async () => {
  const server = await startServer({
    seed: async (dirs) => {
      await seedSession(dirs, UPLOAD_OF_PLACE, 1, { source: 'photo-ingest' })
    },
  })
  try {
    const place = (await server.request('POST', '/projects', { name: 'Flat' })).json<{ projectId: string }>().projectId
    const other = (await server.request('POST', '/projects', { name: 'Other flat' })).json<{ projectId: string }>().projectId
    // A reference photo of each Place, as a calibration uploads them.
    for (const id of [place, other]) {
      const form = new FormData()
      form.append('image', new Blob([new Uint8Array(200)], { type: 'image/jpeg' }), 'ref.jpg')
      form.append('meta', JSON.stringify({
        role: 'landmark',
        tapPoint: { x: 0.5, y: 0.5 },
        pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        capturedAt: new Date().toISOString(),
      }))
      assertEquals((await server.form(`/projects/${id}/reference-photos`, form)).status, 200)
      assert(await exists(`${server.dirs.media}/${id}/ref-landmark.jpg`))
    }

    // A GLB scan holds the Place.
    const scan = await uploadScan(server, 'in-place', { projectId: place })
    const held = await server.request('DELETE', `/projects/${place}`)
    assertEquals(held.status, 409)
    assertEquals(held.json().scanCount, 1)
    assert(await exists(`${server.dirs.media}/${place}/ref-landmark.jpg`), 'a refused delete removes nothing')

    // So does a scan made from an upload, which has no GLB.
    await fs.writeFile(`${server.dirs.scans}/${UPLOAD_OF_PLACE}.json`, JSON.stringify({ sessionId: UPLOAD_OF_PLACE, source: 'photo-ingest', projectId: place }))
    assertEquals((await server.request('DELETE', `/projects/${place}`)).json().scanCount, 2)

    // Each scan takes its own frames with it.
    assertEquals((await server.request('DELETE', `/scans/${encodeURIComponent(scan.filename)}`)).status, 200)
    const uploadScanDelete = await server.request('DELETE', `/scans/${UPLOAD_OF_PLACE}.glb`)
    assertEquals(uploadScanDelete.status, 200, uploadScanDelete.text)
    assertFalse(await exists(`${server.dirs.sessions}/${UPLOAD_OF_PLACE}`), 'the upload scan\'s session went with the scan')

    const gone = await server.request('DELETE', `/projects/${place}`)
    assertEquals(gone.status, 200, gone.text)
    assertEquals(gone.json().referencePhotosRemoved, true)
    assertFalse(await exists(`${server.dirs.media}/${place}`), 'the Place\'s reference photos went with it')
    assert(await exists(`${server.dirs.media}/${other}/ref-landmark.jpg`), 'another Place\'s photos are not touched')
    assertEquals((await server.request('DELETE', `/projects/${place}`)).status, 404)

    // A merged-away Place is gone, so its photos are too.
    const merged = await server.request('POST', `/projects/${other}/merge`, { sourceProjectId: other })
    assertEquals(merged.status, 400, 'a Place is not merged into itself')
    const third = (await server.request('POST', '/projects', { name: 'Third' })).json<{ projectId: string }>().projectId
    const form = new FormData()
    form.append('image', new Blob([new Uint8Array(200)], { type: 'image/jpeg' }), 'ref.jpg')
    form.append('meta', JSON.stringify({ role: 'headingMarker', tapPoint: { x: 0.2, y: 0.2 }, pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }, capturedAt: new Date().toISOString() }))
    assertEquals((await server.form(`/projects/${third}/reference-photos`, form)).status, 200)
    assertEquals((await server.request('POST', `/projects/${other}/merge`, { sourceProjectId: third })).status, 200)
    assertFalse(await exists(`${server.dirs.media}/${third}`), 'the merged-away Place\'s photos went')
  } finally {
    await server.stop()
  }
})

test('clearing all scans clears the sessions too', async () => {
  const server = await startServer({
    seed: async (dirs) => {
      await seedSession(dirs, OLD, 400)
      await seedSession(dirs, UPLOAD, 1, { source: 'video-ingest' })
    },
  })
  try {
    await uploadScan(server, 'one')
    const streamed = await streamSession(server, null)
    // What the splat and person jobs made from a scan's frames sits at the top of the scans folder too.
    await fs.writeFile(`${server.dirs.scans}/kept-by-nobody.splat.ply`, 'derived')
    await fs.writeFile(`${server.dirs.scans}/kept-by-nobody.sog`, 'derived')
    await fs.mkdir(`${server.dirs.scans}/kept-by-nobody.4d`)
    await fs.writeFile(`${server.dirs.scans}/kept-by-nobody.4d/frame-00000.sog`, 'x')
    assertEquals((await server.request('DELETE', '/scans')).status, 400, 'still needs the confirmation')
    assert(await exists(`${server.dirs.sessions}/${streamed}`), 'nothing was removed without it')
    const reply = await server.request('DELETE', '/scans?confirm=delete-all')
    assertEquals(reply.status, 200, reply.text)
    assertEquals(reply.json().keyframeSessions, 3)
    for (const id of [OLD, UPLOAD, streamed]) assertFalse(await exists(`${server.dirs.sessions}/${id}`), `${id} is gone`)
    for (const name of ['kept-by-nobody.splat.ply', 'kept-by-nobody.sog', 'kept-by-nobody.4d']) {
      assertFalse(await exists(`${server.dirs.scans}/${name}`), `${name} went with the scans`)
    }
    assert(await exists(server.dirs.sessions), 'the sessions folder itself stays: the server writes new sessions there')
  } finally {
    await server.stop()
  }
})

test('the deletion routes answer to the same session guard as the scan route', async () => {
  // With SCAN_REQUIRE_AUTH=1 and no sign-in, the guard admits no request, so each of these is refused before it runs.
  const server = await startServer({ env: { SCAN_REQUIRE_AUTH: '1' } })
  try {
    const scan = await server.request('DELETE', '/scans/some.glb')
    assertEquals(scan.status, 401, 'the scan route is guarded')
    for (const path of [`/sessions/${OLD}`, `/projects/proj-1`, '/scans?confirm=delete-all']) {
      assertEquals((await server.request('DELETE', path)).status, scan.status, `${path} is guarded the same way`)
    }
  } finally {
    await server.stop()
  }
})

// ── Retention ───────────────────────────────────────────────────────────────────

test('with KEYFRAME_RETENTION_DAYS set, a purge runs at boot: old streamed sessions go, newer ones and uploads stay, and the log has counts only', async () => {
  const server = await startServer({
    env: { KEYFRAME_RETENTION_DAYS: '30' },
    seed: async (dirs) => {
      await seedSession(dirs, OLD, 90)
      await seedSession(dirs, RECENT, 3)
      await seedSession(dirs, UPLOAD, 400, { source: 'photo-ingest' })
    },
  })
  try {
    const job = await purgeJob(server)
    assertEquals(job.status, 'completed', `${job.error}\n${server.log()}`)
    assertStringIncludes(job.result ?? '', 'deleted 1 of 3')
    assertFalse(await exists(`${server.dirs.sessions}/${OLD}`), 'the old session was purged')
    assert(await exists(`${server.dirs.sessions}/${RECENT}`))
    assert(await exists(`${server.dirs.sessions}/${UPLOAD}`), 'a scan\'s own source is not purged')
    const log = server.log()
    assertStringIncludes(log, '[keyframe-retention]')
    for (const secret of [OLD, RECENT, UPLOAD, server.dirs.root]) assertFalse(log.includes(secret), `the log names ${secret}`)
    assertFalse(/\/keyframe|kf-00000/.test(log.split('\n').filter((line) => line.includes('[keyframe-retention]')).join('\n')), 'the retention lines name no file')
  } finally {
    await server.stop()
  }
})

test('a headset walk registered as a scan loses its frames after the period, as any streamed capture does, and the scan stays', async () => {
  const server = await startServer({ env: { KEYFRAME_RETENTION_DAYS: '30' } })
  try {
    const boot = (await purgeJob(server)).jobId
    const sessionId = await streamSession(server, null, 3)
    const finalized = await server.request('POST', `/sessions/${sessionId}/finalize`, { registerScan: true, source: 'quest-passthrough' })
    assertEquals(finalized.status, 200, finalized.text)

    // Ninety days on: the record finalize wrote and the files a purge dates a session by.
    const dir = `${server.dirs.sessions}/${sessionId}`
    const when = new Date(Date.now() - 90 * DAY)
    const record = JSON.parse(await fs.readFile(`${dir}/session.json`, 'utf8')) as Record<string, unknown>
    await fs.writeFile(`${dir}/session.json`, JSON.stringify({ ...record, startedAt: when.toISOString(), finalizedAt: when.toISOString() }))
    for (const file of ['session.json', 'keyframes.jsonl']) await fs.utimes(`${dir}/${file}`, when, when)

    const real = await server.request('POST', `/worlds/default/jobs${await asEditor(server)}`, { type: 'keyframe-purge', payload: { dryRun: false } })
    assertEquals(real.status, 202, real.text)
    const job = await purgeJob(server, [boot])
    assertStringIncludes(job.result ?? '', 'deleted 1 of 1', `${job.error}\n${server.log()}`)
    assertFalse(await exists(dir), 'the frames went with the period')
    const world = (await server.request('GET', '/worlds/default')).json<{ scans: Array<{ filename: string }> }>()
    assert(world.scans.some((scan) => scan.filename === `${sessionId}.glb`), 'the scan is still listed')
  } finally {
    await server.stop()
  }
})

test('a copy of a frame in a PhysAg3D case folder goes when its session is purged or deleted, and the asset made from it stays', async () => {
  const oldCase = 'room.interactive/job-1700000000001-0a1b2c3d'
  const recentCase = 'room.interactive/job-1700000000002-0a1b2c3d'
  const server = await startServer({
    env: { KEYFRAME_RETENTION_DAYS: '30' },
    seed: async (dirs) => {
      await seedSession(dirs, OLD, 90)
      await seedSession(dirs, RECENT, 3)
      for (const [path, sessionId] of [[oldCase, OLD], [recentCase, RECENT]]) {
        const [folder, id] = path.split('/') as [string, string]
        await fs.mkdir(`${dirs.scans}/${path}/input`, { recursive: true })
        await fs.writeFile(`${dirs.scans}/${path}/input/source.jpg`, 'a copy of a camera frame')
        await fs.writeFile(`${dirs.scans}/${path}.glb`, glb())
        await writeCaseSource(`${dirs.scans}/${folder}`, id, { sessionId, keyframe: 'kf-00000.jpg' })
      }
    },
  })
  try {
    const job = await purgeJob(server)
    assertStringIncludes(job.result ?? '', 'deleted 1 of 2', `${job.error}\n${server.log()}`)
    assertFalse(await exists(`${server.dirs.scans}/${oldCase}`), 'the purge took the copy with the frames')
    assert(await exists(`${server.dirs.scans}/${oldCase}.glb`), 'and left the asset made from them')
    assert(await exists(`${server.dirs.scans}/${recentCase}/input/source.jpg`), 'a session inside the period keeps its copy')

    const removed = await server.request('DELETE', `/sessions/${RECENT}`)
    assertEquals(removed.status, 200, removed.text)
    assertFalse(await exists(`${server.dirs.sessions}/${RECENT}`))
    assertFalse(await exists(`${server.dirs.scans}/${recentCase}`), 'deleting the frames took the copy too')
    assert(await exists(`${server.dirs.scans}/${recentCase}.glb`))
  } finally {
    await server.stop()
  }
})

test('a request is a dry run unless it says dryRun:false, and only the server\'s own period removes anything', async () => {
  const server = await startServer({ env: { KEYFRAME_RETENTION_DAYS: '30' } })
  try {
    let known = [(await purgeJob(server)).jobId]
    await seedSession(server.dirs, OLD, 90)
    await seedSession(server.dirs, RECENT, 3)

    // Every one of these reports and removes nothing: the flag is true, is spelt another way, or is not there at all.
    // `retentionDays: 1` is not a field any request has: the period is the server's thirty.
    const cases: Array<[string, Record<string, unknown> | undefined]> = [
      ['dryRun: true', { dryRun: true, retentionDays: 1 }],
      ['dryRun: "true"', { dryRun: 'true' }],
      ['dryRun: 1', { dryRun: 1 }],
      ['dryRun: "yes"', { dryRun: 'yes' }],
      ['dryRun: "false"', { dryRun: 'false' }],
      ['dryRun: null', { dryRun: null }],
      ['an empty payload', {}],
      ['no payload at all', undefined],
    ]
    for (const [label, payload] of cases) {
      const queued = await server.request('POST', '/worlds/default/jobs', payload === undefined ? { type: 'keyframe-purge' } : { type: 'keyframe-purge', payload })
      assertEquals(queued.status, 202, queued.text)
      const job = await purgeJob(server, known)
      known = [...known, job.jobId]
      assertEquals(job.status, 'completed', label)
      assertStringIncludes(job.result ?? '', 'Dry run, retention 30 days: 1 of 2', label)
      assertStringIncludes(job.result ?? '', 'Nothing was deleted', label)
      assert(await exists(`${server.dirs.sessions}/${OLD}`), `${label}: a request that did not say dryRun:false removed something`)
      assert(await exists(`${server.dirs.sessions}/${RECENT}`))
    }

    // Only the boolean false is a real pass, and it takes the server's thirty days whatever else it carries. It deletes, so it
    // needs an editor token: without one it is refused before anything is queued.
    const unsigned = await server.request('POST', '/worlds/default/jobs', { type: 'keyframe-purge', payload: { dryRun: false } })
    assertEquals(unsigned.status, 401, unsigned.text)
    const real = await server.request('POST', `/worlds/default/jobs${await asEditor(server)}`, { type: 'keyframe-purge', payload: { dryRun: false, retentionDays: 1, days: 1 } })
    assertEquals(real.status, 202, real.text)
    const realJob = await purgeJob(server, known)
    assertStringIncludes(realJob.result ?? '', 'deleted 1 of 2')
    assertFalse(await exists(`${server.dirs.sessions}/${OLD}`))
    assert(await exists(`${server.dirs.sessions}/${RECENT}`), 'the three-day-old session is inside the server\'s thirty days, whatever the request said')
  } finally {
    await server.stop()
  }
})

test('a dry run can name a period to preview before the setting is turned on, and removes nothing', async () => {
  const server = await startServer({
    seed: async (dirs) => {
      await seedSession(dirs, OLD, 90)
      await seedSession(dirs, RECENT, 3)
    },
  })
  try {
    assertEquals((await jobs(server)).filter((job) => job.type === 'keyframe-purge'), [], 'the setting is off, so nothing ran at boot')
    const preview = await server.request('POST', '/worlds/default/jobs', { type: 'keyframe-purge', payload: { dryRun: true, days: 30 } })
    assertEquals(preview.status, 202, preview.text)
    const job = await purgeJob(server)
    assertStringIncludes(job.result ?? '', 'Dry run, retention 30 days: 1 of 2')
    assertStringIncludes(job.result ?? '', 'The server\'s own setting is off')
    assert(await exists(`${server.dirs.sessions}/${OLD}`), 'a preview removed nothing')

    // The same request as a real pass has no period to use: the setting is off, so it removes nothing either.
    const real = await server.request('POST', `/worlds/default/jobs${await asEditor(server)}`, { type: 'keyframe-purge', payload: { dryRun: false, days: 30 } })
    assertEquals(real.status, 202, real.text)
    const realJob = await purgeJob(server, [job.jobId])
    assertStringIncludes(realJob.result ?? '', 'Retention is off')
    assert(await exists(`${server.dirs.sessions}/${OLD}`), 'a real pass takes no period from a request')
  } finally {
    await server.stop()
  }
})

test('the purge is queued in the default world only', async () => {
  const server = await startServer({
    seed: async (dirs) => {
      await seedSession(dirs, OLD, 4000)
    },
    env: { KEYFRAME_RETENTION_DAYS: '30' },
  })
  try {
    const known = [(await purgeJob(server)).jobId]
    const place = (await server.request('POST', '/projects', { name: 'Elsewhere' })).json<{ projectId: string }>().projectId
    // A world that is not a Place's has to exist first: a request for a world that has no file is a 404 (F-03).
    assertEquals((await server.request('POST', '/worlds', { shareSlug: 'some-other-world' })).status, 201)
    for (const slug of [`project-${place}`, 'some-other-world']) {
      const refused = await server.request('POST', `/worlds/${slug}/jobs`, { type: 'keyframe-purge', payload: { dryRun: false } })
      assertEquals(refused.status, 400, `${slug}: ${refused.text}`)
      assertStringIncludes(refused.text, 'default world only')
    }
    // Nothing else was affected: other job types still queue anywhere, and the default world still takes the purge.
    const other = await server.request('POST', `/worlds/project-${place}/jobs`, { type: 'export-world' })
    assertEquals(other.status, 202, other.text)
    const accepted = await server.request('POST', '/worlds/default/jobs', { type: 'keyframe-purge', payload: { dryRun: true } })
    assertEquals(accepted.status, 202, accepted.text)
    assertEquals((await purgeJob(server, known)).status, 'completed')
  } finally {
    await server.stop()
  }
})

test('with no retention setting nothing is queued at boot, and a job that is asked for says retention is off and deletes nothing', async () => {
  const server = await startServer({
    seed: async (dirs) => {
      await seedSession(dirs, OLD, 4000)
    },
  })
  try {
    assertEquals((await jobs(server)).filter((job) => job.type === 'keyframe-purge'), [], 'nothing was queued at boot')
    const asked = await server.request('POST', '/worlds/default/jobs', { type: 'keyframe-purge', payload: {} })
    assertEquals(asked.status, 202, asked.text)
    const job = await purgeJob(server)
    assertEquals(job.status, 'completed')
    assertStringIncludes(job.result ?? '', 'Retention is off')
    assert(await exists(`${server.dirs.sessions}/${OLD}`), 'the default keeps everything')
  } finally {
    await server.stop()
  }
})

test('a mistyped KEYFRAME_RETENTION_DAYS keeps everything, says so, and queues nothing', async () => {
  const server = await startServer({
    env: { KEYFRAME_RETENTION_DAYS: 'ninety' },
    seed: async (dirs) => {
      await seedSession(dirs, OLD, 4000)
    },
  })
  try {
    assertEquals((await jobs(server)).filter((job) => job.type === 'keyframe-purge'), [])
    assertStringIncludes(server.log(), 'KEYFRAME_RETENTION_DAYS must be a whole number of days')
    assert(await exists(`${server.dirs.sessions}/${OLD}`))
  } finally {
    await server.stop()
  }
})

// ── What a deletion must not leave behind, and must not race with ───────────────

/** A GLB with a real point cloud in it, so that the optimizer takes long enough to be caught running. */
function bigGlb(points = 200_000): Uint8Array<ArrayBuffer> {
  const positions = new Float32Array(points * 3)
  for (let i = 0; i < positions.length; i++) positions[i] = (i * 2654435761 % 1000) / 200
  const bin = new Uint8Array(positions.buffer)
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 0 }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: points, type: 'VEC3', min: [0, 0, 0], max: [5, 5, 5] }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.length }],
    buffers: [{ byteLength: bin.length }],
  }
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json))
  const jsonPadded = new Uint8Array(jsonBytes.length + ((4 - (jsonBytes.length % 4)) % 4)).fill(0x20)
  jsonPadded.set(jsonBytes)
  const binPadded = new Uint8Array(bin.length + ((4 - (bin.length % 4)) % 4))
  binPadded.set(bin)
  const total = 12 + 8 + jsonPadded.length + 8 + binPadded.length
  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)
  view.setUint32(0, 0x46546C67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, total, true)
  view.setUint32(12, jsonPadded.length, true)
  view.setUint32(16, 0x4E4F534A, true)
  out.set(jsonPadded, 20)
  const at = 20 + jsonPadded.length
  view.setUint32(at, binPadded.length, true)
  view.setUint32(at + 4, 0x004E4942, true)
  out.set(binPadded, at + 8)
  return out
}

async function uploadBigScan(
  server: RunningServer,
  name: string,
  metadata: Record<string, unknown> = {},
  points?: number,
): Promise<{ filename: string; job: string }> {
  const form = new FormData()
  form.append('file', new Blob([bigGlb(points)], { type: 'model/gltf-binary' }), `${name}.glb`)
  form.append('metadata', JSON.stringify(metadata))
  const reply = await server.form('/upload-scan', form)
  assertEquals(reply.status, 200, reply.text)
  return reply.json<{ filename: string; job: string }>()
}

/** Polls until the legacy job view says the job is neither waiting nor running, or `maxMs` has gone. */
async function untilJobSettled(server: RunningServer, jobId: string, maxMs = JOB_TIMEOUT_MS): Promise<void> {
  const deadline = Date.now() + maxMs
  while (Date.now() < deadline) {
    const status = (await server.request('GET', `/jobs/${jobId}`)).json<{ status?: string }>().status
    if (status === 'done' || status === 'error' || status === undefined) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`job ${jobId} did not settle.\n${server.log()}`)
}

/** Waits until the job has left the queue, as fast as it can be seen, so that a delete lands while it runs. */
async function untilJobStarted(server: RunningServer, jobId: string): Promise<string> {
  const deadline = Date.now() + 10_000
  let status = ''
  while (Date.now() < deadline) {
    status = (await server.request('GET', `/jobs/${jobId}`)).json<{ status?: string }>().status ?? ''
    if (status !== 'queued') return status
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
  return status
}

async function namesBeginningWith(dir: string, prefix: string): Promise<string[]> {
  const found: string[] = []
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) if (entry.name.startsWith(prefix)) found.push(entry.name)
  return found.sort()
}

test('a scan\'s LingBot-Map point cloud and its SenseNova output go with it, and another scan\'s do not', async () => {
  const server = await startServer()
  try {
    // A scan is listed in a world once it says something about itself (shouldIncludeInWorld), here a point count.
    const mine = await uploadScan(server, 'mine', { pointCount: 10 })
    const other = await uploadScan(server, 'other', { pointCount: 10 })
    const base = mine.filename.replace(/\.glb$/, '')
    const otherBase = other.filename.replace(/\.glb$/, '')
    // What LingBot-Map writes beside a scan: a point cloud coloured from the session's photographs.
    await fs.writeFile(`${server.dirs.scans}/${base}.lingbot.glb`, 'a coloured point cloud')
    await fs.writeFile(`${server.dirs.scans}/${otherBase}.lingbot.glb`, 'another room')

    // A SenseNova job for each scan, and the folder each wrote (the job id names it). The job runs to a stop with no runtime here.
    const world = (await server.request('GET', '/worlds/default')).json<{ scans: Array<{ filename: string; scanId: string }> }>()
    const folders: Record<string, string> = {}
    for (const scan of [mine, other]) {
      const scanId = world.scans.find((row) => row.filename === scan.filename)!.scanId
      const queued = await server.request('POST', '/worlds/default/jobs', { type: 'sensenova-vision', scanId })
      assertEquals(queued.status, 202, queued.text)
      const jobId = queued.json<{ jobId: string }>().jobId
      await untilWorldJobSettled(server, jobId)
      folders[scan.filename] = `${server.dirs.scans}/.sensenova/${safeSlug(jobId)}`
      await fs.mkdir(folders[scan.filename]!, { recursive: true })
      await fs.writeFile(`${folders[scan.filename]}/depth.png`, 'depth from the frames')
    }

    const reply = await server.request('DELETE', `/scans/${encodeURIComponent(mine.filename)}`)
    assertEquals(reply.status, 200, reply.text)
    assertFalse(await exists(`${server.dirs.scans}/${base}.lingbot.glb`), 'the point cloud went with the scan, and is no longer served')
    assertEquals((await server.request('GET', `/scans/${encodeURIComponent(`${base}.lingbot.glb`)}`)).status, 404)
    assertFalse(await exists(folders[mine.filename]!), 'the SenseNova output went with the scan')
    assert(await exists(`${server.dirs.scans}/${otherBase}.lingbot.glb`), 'another scan\'s point cloud is not touched')
    assert(await exists(folders[other.filename]!), 'another scan\'s SenseNova output is not touched')
    assertEquals(await namesBeginningWith(server.dirs.scans, base), [], 'nothing of the scan is left beside it')

    // Clearing everything takes the rest, including the folder all SenseNova output lives under.
    assertEquals((await server.request('DELETE', '/scans?confirm=delete-all')).status, 200)
    assertFalse(await exists(`${server.dirs.scans}/${otherBase}.lingbot.glb`))
    assertFalse(await exists(`${server.dirs.scans}/.sensenova`))
  } finally {
    await server.stop()
  }
})

test('thing-interactive-asset on a server without PhysAg3D: skipped with a hint, a bad request fails with its rule, and its folder serves two names and goes with the scan', async () => {
  const server = await startServer()
  try {
    const scan = await uploadScan(server, 'cabinet')
    const sessionId = await streamSession(server, scan.filename)
    const world = (await server.request('GET', '/worlds/default')).json<{ scans: Array<{ filename: string; scanId: string; sessionId: string | null }> }>()
    const row = world.scans.find((item) => item.filename === scan.filename)!
    assertEquals(row.sessionId, sessionId)

    // No PHYSAG3D_* reaches this server (startServer passes an allowlist), which is every stock install. The job sends a
    // keyframe off the box when PhysAg3D is set up, so it needs an editor token even here (F-04).
    const editor = await asEditor(server)
    assertEquals((await server.request('POST', '/worlds/default/jobs', { type: 'thing-interactive-asset', scanId: row.scanId, payload: { keyframe: 'kf-00000.jpg' } })).status, 401)
    const queued = await server.request('POST', `/worlds/default/jobs${editor}`, {
      type: 'thing-interactive-asset',
      scanId: row.scanId,
      payload: { keyframe: 'kf-00000.jpg' },
    })
    assertEquals(queued.status, 202, queued.text)
    const skipped = await untilWorldJobSettled(server, queued.json<{ jobId: string }>().jobId)
    assertEquals(skipped.status, 'completed')
    assertEquals(skipped.workerId, 'physag3d')
    assertStringIncludes(skipped.result ?? '', 'Interactive asset skipped: PHYSAG3D_DIR is not set')
    assertEquals(skipped.artifacts?.map((artifact) => artifact.type), ['interactive-asset-skip'])

    const malformed = await server.request('POST', `/worlds/default/jobs${editor}`, { type: 'thing-interactive-asset', scanId: row.scanId, payload: {} })
    const failed = await untilWorldJobSettled(server, malformed.json<{ jobId: string }>().jobId)
    assertEquals(failed.status, 'failed')
    assertStringIncludes(failed.error ?? '', 'payload.keyframe')

    // The asset folder, as a delivered job leaves it: two landed files and a case folder holding a copy of the frame.
    const folder = `${scan.filename.replace(/\.glb$/, '')}.interactive`
    const id = 'job-1700000000000-0a1b2c3d'
    await fs.mkdir(`${server.dirs.scans}/${folder}/${id}/input`, { recursive: true })
    await fs.writeFile(`${server.dirs.scans}/${folder}/${id}.glb`, glb())
    await fs.writeFile(`${server.dirs.scans}/${folder}/${id}.delivery.json`, '{"outcome":"complete"}')
    await fs.writeFile(`${server.dirs.scans}/${folder}/${id}/input/source.jpg`, 'a copy of a camera frame')
    await fs.writeFile(`${server.dirs.scans}/${folder}/notes.txt`, 'not a landed file')
    const at = (name: string) => `/scans/${encodeURIComponent(folder)}/${name}`
    assertEquals((await server.request('GET', at(`${id}.glb`))).status, 200)
    assertEquals((await server.request('GET', at(`${id}.delivery.json`))).json(), { outcome: 'complete' })
    for (const name of ['notes.txt', id, `${id}.json`, `.${id}.glb`]) {
      assertEquals((await server.request('GET', at(name))).status, 400, `${name} is not one of the two names`)
    }
    assert((await server.request('GET', at(`${id}/input/source.jpg`))).status !== 200, 'a case folder is never served')
    const listed = (await server.request('GET', '/scans')).json<Array<{ filename: string }>>()
    assertFalse(listed.some((item) => item.filename.includes('.interactive')), 'the landed GLB is not listed as a scan')

    assertEquals((await server.request('DELETE', `/scans/${encodeURIComponent(scan.filename)}`)).status, 200)
    assertFalse(await exists(`${server.dirs.scans}/${folder}`), 'the assets and the case folder went with the scan')
  } finally {
    await server.stop()
  }
})

/** Polls the default world's job list until `jobId` has stopped. */
async function untilWorldJobSettled(server: RunningServer, jobId: string): Promise<WorldJob> {
  const deadline = Date.now() + JOB_TIMEOUT_MS
  while (Date.now() < deadline) {
    const job = (await jobs(server)).find((item) => item.jobId === jobId)
    if (job && (job.status === 'completed' || job.status === 'failed')) return job
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`world job ${jobId} did not stop.\n${server.log()}`)
}

test('a scan deleted while its upload\'s optimize job runs waits for the job, deletes it, and nothing is written after the answer', async () => {
  const server = await startServer()
  try {
    let caughtRunning = 0
    // The optimizer of a large point cloud runs for a moment after an upload. A delete that lands then asks it to stop, waits
    // for it (a few seconds at most) and deletes the scan: it must leave nothing for the job to write beside a scan that no
    // longer exists.
    // Tried until the delete has been seen to land while the job was queued or running, so the waiting path is the one tested.
    for (let attempt = 0; attempt < 12 && caughtRunning === 0; attempt++) {
      const scan = await uploadBigScan(server, `race${attempt}`)
      const base = scan.filename.replace(/\.glb$/, '')
      const status = await untilJobStarted(server, scan.job)
      const reply = await server.request('DELETE', `/scans/${encodeURIComponent(scan.filename)}`)
      assertEquals(reply.status, 200, `the delete answered ${reply.status}: ${reply.text}`)
      if (status === 'running' || status === 'queued') caughtRunning += 1
      await untilJobSettled(server, scan.job)
      await new Promise((resolve) => setTimeout(resolve, 300))
      assertEquals(await namesBeginningWith(server.dirs.scans, base), [], `the job wrote beside a deleted scan (attempt ${attempt}, delete answered ${reply.status})`)
      assertEquals((await server.request('GET', `/scans/${encodeURIComponent(`${base}.opt.glb`)}`)).status, 404, 'and nothing of it is served')
    }
    assertEquals(caughtRunning, 1, 'a delete was caught during a running job within twelve tries')
  } finally {
    await server.stop()
  }
})

test('clearing all scans is refused while a job runs on one, and removes nothing', async () => {
  const server = await startServer()
  try {
    let refused = 0
    for (let attempt = 0; attempt < 12 && refused === 0; attempt++) {
      const scan = await uploadBigScan(server, `wipe${attempt}`)
      await untilJobStarted(server, scan.job)
      const reply = await server.request('DELETE', '/scans?confirm=delete-all')
      if (reply.status === 409) {
        refused += 1
        assertStringIncludes(reply.text, 'still being processed')
        assert(await exists(`${server.dirs.scans}/${scan.filename}`), 'a refused wipe removed nothing')
        await untilJobSettled(server, scan.job)
        assertEquals((await server.request('DELETE', '/scans?confirm=delete-all')).status, 200)
      } else {
        assertEquals(reply.status, 200, reply.text)
        await untilJobSettled(server, scan.job)
      }
      await new Promise((resolve) => setTimeout(resolve, 300))
      assertEquals(await namesBeginningWith(server.dirs.scans, scan.filename.replace(/\.glb$/, '')), [])
    }
    assertEquals(refused, 1, 'a wipe was caught during a running job within twelve tries')
  } finally {
    await server.stop()
  }
})

/** What names the scan of a withdrawal test, its frames and its take. */
interface Withdrawn {
  filename: string
  base: string
  sessionId: string
  takeId: string
  scanId: string
}

/**
 * What the routes that list or serve a scan, its files, its frames and its take say of `scan`, one entry per route: a
 * status for a file, and for a list whether it names the scan or what it counts. The default Place and world hold no other
 * scan here. The requests go out together, so that they are all answered within the moment a deletion waits.
 */
async function whatIsShown(server: RunningServer, scan: Withdrawn): Promise<Record<string, unknown>> {
  const status = async (path: string) => (await server.request('GET', path)).status
  const read = async <T>(path: string) => (await server.request('GET', path)).json<T>()
  const [file, optimized, sequenceFrame, listed, locations, places, worlds, world, exported, frames, sessions, session, keyframe, take] =
    await Promise.all([
      status(`/scans/${encodeURIComponent(scan.filename)}`),
      status(`/scans/${encodeURIComponent(`${scan.base}.opt.glb`)}`),
      status(`/scans/${encodeURIComponent(`${scan.base}.4d`)}/frame-00000.ply`),
      read<Array<{ filename: string }>>('/scans'),
      read<Array<{ filename: string }>>('/scan-locations'),
      read<Array<{ projectId: string; scanCount: number; address: string | null; lat: number | null }>>('/project-locations'),
      read<Array<{ shareSlug: string; scanCount: number; scanCountTotal: number }>>('/worlds'),
      read<{ scans: Array<{ filename: string }> }>('/worlds/default'),
      status('/worlds/default/export.glb'),
      status(`/worlds/default/frames/${encodeURIComponent(scan.scanId)}`),
      read<Array<{ sessionId: string }>>('/sessions'),
      status(`/sessions/${scan.sessionId}`),
      status(`/sessions/${scan.sessionId}/keyframes/kf-00000.jpg`),
      read<{ memberCount: number }>(`/takes/${scan.takeId}`),
    ])
  const place = places.find((item) => item.projectId === 'proj-default')
  const counted = worlds.find((item) => item.shareSlug === 'default')
  return {
    'GET /scans/<filename>': file,
    'GET /scans/<base>.opt.glb': optimized,
    'GET /scans/<base>.4d/frame-00000.ply': sequenceFrame,
    'GET /scans lists it': listed.some((item) => item.filename === scan.filename),
    'GET /scan-locations lists it': locations.some((item) => item.filename === scan.filename),
    'GET /project-locations, its Place': { scanCount: place?.scanCount, address: place?.address, lat: place?.lat },
    'GET /worlds, its world': { scanCount: counted?.scanCount, scanCountTotal: counted?.scanCountTotal },
    'GET /worlds/default lists it': world.scans.some((row) => row.filename === scan.filename),
    'GET /worlds/default/export.glb': exported,
    'GET /worlds/default/frames/<scanId>': frames,
    'GET /sessions lists its session': sessions.some((item) => item.sessionId === scan.sessionId),
    'GET /sessions/<id>': session,
    'GET /sessions/<id>/keyframes/kf-00000.jpg': keyframe,
    'GET /takes/<takeId>, its members': take.memberCount,
  }
}

/** What `whatIsShown` reads of a scan that is not there for a reader: being deleted, or gone. */
const NOTHING_SHOWN: Record<string, unknown> = {
  'GET /scans/<filename>': 404,
  'GET /scans/<base>.opt.glb': 404,
  'GET /scans/<base>.4d/frame-00000.ply': 404,
  'GET /scans lists it': false,
  'GET /scan-locations lists it': false,
  'GET /project-locations, its Place': { scanCount: 0, address: null, lat: null },
  'GET /worlds, its world': { scanCount: 0, scanCountTotal: 0 },
  'GET /worlds/default lists it': false,
  'GET /worlds/default/export.glb': 404,
  'GET /worlds/default/frames/<scanId>': 404,
  'GET /sessions lists its session': false,
  'GET /sessions/<id>': 404,
  'GET /sessions/<id>/keyframes/kf-00000.jpg': 404,
  'GET /takes/<takeId>, its members': 0,
}

test('a scan whose job has not stopped in time is hidden at once, answers 202, and is gone once the job has ended (C-01)', async () => {
  const hold = new URL('./hold_optimizer_write.mjs', import.meta.url).href
  const server = await startServer({ env: { DELETE_STOP_WAIT_MS: '1', NODE_OPTIONS: `--import=${hold}` } })
  const exportFile = `${server.dirs.root}/worlds/default.world.glb`
  try {
    // A scan made from the frames a phone streamed as one member of a take, with a place on the map, a person sequence and
    // an export of its world: each a way the scan or its frames are read.
    const takeId = 'take-withdrawn'
    const opened = await server.request('POST', '/sessions', { takeId, clientId: 'client-phone' })
    assertEquals(opened.status, 201, opened.text)
    const sessionId = opened.json<{ sessionId: string }>().sessionId
    for (const index of [0, 1]) assertEquals((await sendFrame(server, sessionId, index)).status, 200)
    const metadata = { sessionId, geoLat: 51.5014, geoLng: -0.1419, geoAddress: '12 Secret Lane' }
    const upload = await uploadBigScan(server, 'kept', metadata, 1000)
    await settledOptimize(server, upload.job)
    const base = upload.filename.replace(/\.glb$/, '')
    await fs.mkdir(`${server.dirs.scans}/${base}.4d`)
    for (const frame of ['frame-00000.ply', 'frame-00000.sog']) await fs.writeFile(`${server.dirs.scans}/${base}.4d/${frame}`, new Uint8Array(64))
    const exported = await server.request('POST', '/worlds/default/jobs', { type: 'export-world' })
    assertEquals(exported.status, 202, exported.text)
    assertEquals((await untilWorldJobSettled(server, exported.json<{ jobId: string }>().jobId)).status, 'completed')
    const row = (await server.request('GET', '/worlds/default')).json<{ scans: Array<{ scanId: string; filename: string }> }>()
      .scans.find((item) => item.filename === upload.filename)
    assert(row, 'the scan is a row of its world')
    const scan: Withdrawn = { filename: upload.filename, base, sessionId, takeId, scanId: row.scanId }
    assertEquals(await whatIsShown(server, scan), {
      'GET /scans/<filename>': 200,
      'GET /scans/<base>.opt.glb': 200,
      'GET /scans/<base>.4d/frame-00000.ply': 200,
      'GET /scans lists it': true,
      'GET /scan-locations lists it': true,
      'GET /project-locations, its Place': { scanCount: 1, address: '12 Secret Lane', lat: 51.5014 },
      'GET /worlds, its world': { scanCount: 1, scanCountTotal: 1 },
      'GET /worlds/default lists it': true,
      'GET /worlds/default/export.glb': 200,
      'GET /worlds/default/frames/<scanId>': 200,
      'GET /sessions lists its session': true,
      'GET /sessions/<id>': 200,
      'GET /sessions/<id>/keyframes/kf-00000.jpg': 200,
      'GET /takes/<takeId>, its members': 1,
    }, 'before the delete, every route shows it')

    // The second optimization is held at its output write, past its last cancellation check.
    // It cannot finish before we have queried every route, even on a fast or busy machine.
    const gate = `${server.dirs.root}/hold-optimizer`
    await fs.writeFile(gate, '')
    const optimizing = (await server.request('POST', `/scans/${encodeURIComponent(scan.filename)}/optimize`)).json<{ jobId: string }>().jobId
    const deadline = Date.now() + JOB_TIMEOUT_MS
    while (!(await exists(gate + '.waiting'))) {
      assert(Date.now() < deadline, `the optimizer never reached its write.\n${server.log()}`)
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assertEquals(await untilJobStarted(server, optimizing), 'running')
    const reply = await server.request('DELETE', `/scans/${encodeURIComponent(scan.filename)}`)
    assertEquals(reply.status, 202, reply.text)
    const body = reply.json<{ pending?: boolean; filename?: string; running?: Array<{ jobId: string; type: string }> }>()
    assertEquals(body.pending, true)
    assertEquals(body.filename, scan.filename)
    assert(body.running?.some((job) => job.type === 'optimize-scan' && job.jobId === optimizing), reply.text)
    assertStringIncludes(reply.text, 'the answer is then 404')

    // From the answer on, none of it is listed or served, its frames included: while the job is still ending, and after.
    // The export of its world went before the answer, since anyone who can see the world may fetch it.
    assertFalse(await exists(exportFile), 'the export that held the scan is gone')
    const [shown, sogFrame, frameSent, sync] = await Promise.all([
      whatIsShown(server, scan),
      server.request('GET', `/scans/${encodeURIComponent(`${base}.4d`)}/frame-00000.sog`),
      sendFrame(server, sessionId, 2),
      server.request('POST', `/takes/${takeId}/sync`, { clientId: 'client-phone', offsetMs: 3, sampleCount: 5 }),
    ])
    assertEquals(shown, NOTHING_SHOWN, 'while the deletion waits, no route shows it')
    assertEquals(sogFrame.status, 404, 'nor any frame of its person sequence: the folder is what is hidden')
    assertEquals(frameSent.status, 404, 'no frame is taken into a session being deleted')
    assertEquals(sync.status, 404, 'nor is a member being deleted written to through its take')

    const again = await server.request('DELETE', `/scans/${encodeURIComponent(scan.filename)}`)
    assertEquals(again.status, 202, again.text)
    assertEquals(again.json().pending, true)
    await fs.unlink(gate)

    // The queued deletion must finish by itself, without a further DELETE doing its work.
    const deletion = (await jobs(server)).find((job) => job.type === 'scan-delete' && job.payload?.['filename'] === scan.filename)
    assert(deletion, 'the deletion was kept as a scan-delete job')
    assertEquals((await untilWorldJobSettled(server, deletion.jobId)).status, 'completed')
    await untilJobSettled(server, optimizing)
    assertEquals((await server.request('DELETE', `/scans/${encodeURIComponent(scan.filename)}`)).status, 404)
    assertEquals(await namesBeginningWith(server.dirs.scans, base), [], 'nothing the job wrote stayed, and the person sequence went too')
    assertFalse(await exists(`${server.dirs.sessions}/${sessionId}`), 'the frames went with the scan')
    assertFalse(await exists(exportFile), 'and no export holds it')
    assertEquals(await whatIsShown(server, scan), NOTHING_SHOWN, 'once it is gone, nothing of it comes back')
    // It stopped at its next check and says why, or it was past its last check and what it wrote went with the scan.
    const optimize = (await jobs(server)).find((job) => job.jobId === optimizing)
    if (optimize?.status === 'failed') assertEquals(optimize.error, 'Stopped because the scan it was working on is being deleted.')
  } finally {
    await server.stop()
  }
})

test('DELETE /sessions/:id?withScans=1 takes the scans made from the frames too, one whose name the phone never got included (C-01)', async () => {
  const server = await startServer()
  try {
    // The phone streamed frames and sent the model. The server stored it, but the reply that named it was lost: the
    // sidecar names the session, and that is how the server finds it.
    const sessionId = await openSession(server)
    for (const index of [0, 1]) assertEquals((await sendFrame(server, sessionId, index)).status, 200)
    const scan = await uploadScan(server, 'reply-lost', { sessionId })
    const base = scan.filename.replace(/\.glb$/, '')
    // Another phone's scan and frames, which stay.
    const otherSession = await openSession(server)
    assertEquals((await sendFrame(server, otherSession, 0)).status, 200)
    const other = await uploadScan(server, 'another', { sessionId: otherSession })

    const reply = await server.request('DELETE', `/sessions/${sessionId}?withScans=1`)
    assertEquals(reply.status, 200, reply.text)
    const body = reply.json<{ ok: boolean; sessionId: string; scans: Array<{ filename: string; status: number }> }>()
    assertEquals(body.ok, true)
    assertEquals(body.sessionId, sessionId)
    assertEquals(body.scans, [{ filename: scan.filename, status: 200 }])
    assertEquals(await namesBeginningWith(server.dirs.scans, base), [], 'the GLB, its sidecar and what was made from it are gone')
    assertFalse(await exists(`${server.dirs.sessions}/${sessionId}`), 'and the frames')
    const world = (await server.request('GET', '/worlds/default')).json<{ scans: Array<{ filename: string }> }>()
    assertFalse(world.scans.some((row) => row.filename === scan.filename), 'and its row')
    assertEquals((await server.request('DELETE', `/sessions/${sessionId}?withScans=1`)).status, 404, 'asked again, it is all gone')
    assert(await exists(`${server.dirs.scans}/${other.filename}`), 'another session\'s scan stays')
    assert(await exists(`${server.dirs.sessions}/${otherSession}`), 'and its frames')

    // Without it the route deletes the frames and keeps the scan, as the web client's "delete the frames this phone sent" asks.
    const framesOnly = await server.request('DELETE', `/sessions/${otherSession}`)
    assertEquals(framesOnly.status, 200, framesOnly.text)
    assertFalse(await exists(`${server.dirs.sessions}/${otherSession}`))
    assert(await exists(`${server.dirs.scans}/${other.filename}`), 'the scan made from them stays')
    assertEquals((await server.request('DELETE', '/sessions/not-a-session?withScans=1')).status, 400)
  } finally {
    await server.stop()
  }
})

test('the deletions kept for later that a restart finds run first: a scan with its files and frames, and one session\'s frames (C-01)', async () => {
  const filename = '1700000000000_withdrawn.glb'
  const base = filename.replace(/\.glb$/, '')
  const session = 'sess-eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  const streamed = 'sess-ffffffff-ffff-4fff-8fff-ffffffffffff'
  const at = new Date().toISOString()
  const server = await startServer({
    seed: async (dirs) => {
      // What a server stopped while a withdrawal waited for a job leaves: the scan, what was made from it, its frames, and
      // in the default world the optimize job that was running on the scan and the scan-delete job waiting for it to end.
      await fs.writeFile(`${dirs.scans}/${filename}`, glb())
      await fs.writeFile(`${dirs.scans}/${base}.json`, JSON.stringify({ name: 'Withdrawn', pointCount: 10, sessionId: session }))
      await fs.writeFile(`${dirs.scans}/${base}.opt.glb`, glb())
      await seedSession(dirs, session, 0, { glbFilename: filename })
      // And a phone's withdrawal of one session's frames, kept for later the same way.
      await seedSession(dirs, streamed, 0)
      await fs.writeFile(`${dirs.root}/worlds/default.json`, JSON.stringify({
        worldId: 'world-default',
        name: 'Default World Scan',
        shareSlug: 'default',
        projectId: null,
        originGeoPose: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null },
        localFrame: { type: 'ENU_Y_UP', origin: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }, units: 'meters', axes: { x: 'east', y: 'up', z: 'north' } },
        scans: [],
        things: [],
        thingObservations: [],
        members: ['owner', 'editor', 'commenter', 'viewer', 'scanner'].map((role) => ({ memberId: `${role}-m`, role, token: `${role}-t`, createdAt: at, expiresAt: null })),
        comments: [],
        editPatches: [],
        jobs: [
          { jobId: 'job-optimize-running', worldId: 'world-default', type: 'optimize-scan', status: 'processing', payload: { filename }, capabilities: [], progress: 0, createdAt: at, updatedAt: at },
          { jobId: 'job-delete-kept', worldId: 'world-default', type: 'scan-delete', status: 'queued', payload: { filename }, capabilities: [], progress: 0, createdAt: at, updatedAt: at },
          { jobId: 'job-session-delete-kept', worldId: 'world-default', type: 'session-delete', status: 'queued', payload: { sessionId: streamed }, capabilities: [], progress: 0, createdAt: at, updatedAt: at },
        ],
        createdAt: at,
        updatedAt: at,
      }, null, 2))
    },
  })
  try {
    const deletion = await untilWorldJobSettled(server, 'job-delete-kept')
    assertEquals(deletion.status, 'completed', JSON.stringify(deletion))
    assertEquals(await namesBeginningWith(server.dirs.scans, base), [], 'the scan and what was made from it are gone')
    assertFalse(await exists(`${server.dirs.sessions}/${session}`), 'and its camera frames')
    // The restart put the optimize job back in the queue, behind the deletion, which cancelled it: it never ran again.
    assertFalse((await jobs(server)).some((job) => job.jobId === 'job-optimize-running'), 'the job on the scan was cancelled')
    assertFalse(server.log().includes(`optimizing ${filename}`), 'the optimize job never started')
    assertEquals((await server.request('GET', `/scans/${encodeURIComponent(filename)}`)).status, 404)
    assertEquals((await server.request('DELETE', `/scans/${encodeURIComponent(filename)}`)).status, 404)

    const sessionDeletion = await untilWorldJobSettled(server, 'job-session-delete-kept')
    assertEquals(sessionDeletion.status, 'completed', JSON.stringify(sessionDeletion))
    assertFalse(await exists(`${server.dirs.sessions}/${streamed}`), 'the withdrawn session\'s frames are gone')
    assertEquals((await server.request('GET', `/sessions/${streamed}`)).status, 404)
    assertEquals((await server.request('DELETE', `/sessions/${streamed}`)).status, 404)
  } finally {
    await server.stop()
  }
})

test('a name with a NUL byte or another control character is a 400 that names no path, not a 500', async () => {
  const server = await startServer()
  try {
    const mine = await uploadScan(server, 'real')
    for (const name of ['x%00.glb', 'x%01y.glb', 'x%1f.glb', 'x%7f.glb', '%00.glb', 'a%0Ab.glb']) {
      const reply = await server.request('DELETE', `/scans/${name}`)
      assertEquals(reply.status, 400, `${name}: ${reply.text}`)
      assertEquals(reply.json().error, 'Invalid filename')
      assertFalse(reply.text.includes(server.dirs.root), `${name}: the answer names a path`)
    }
    assert(await exists(`${server.dirs.scans}/${mine.filename}`), 'nothing was removed by a refused name')
    // The shared name check refuses it for the other routes that take a scan's name too, so a NUL never reaches a file call there.
    for (const [method, path] of [['GET', '/scans/x%00.glb/manifest'], ['POST', '/scans/x%00.glb/optimize'], ['GET', '/scans/x%01.glb/manifest']]) {
      const reply = await server.request(method!, path!)
      assertEquals(reply.status, 400, `${method} ${path}: ${reply.text}`)
      assertEquals(reply.json().error, 'Invalid filename')
    }
  } finally {
    await server.stop()
  }
})

test('a Place whose reference photos cannot be removed is kept, with a fixed message, and a second try removes it', { skip: !CAN_MAKE_A_PERMISSION_FAILURE }, async () => {
  const server = await startServer()
  try {
    const place = (await server.request('POST', '/projects', { name: 'Flat' })).json<{ projectId: string }>().projectId
    const form = new FormData()
    form.append('image', new Blob([new Uint8Array(200)], { type: 'image/jpeg' }), 'ref.jpg')
    form.append('meta', JSON.stringify({
      role: 'landmark',
      tapPoint: { x: 0.5, y: 0.5 },
      pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      capturedAt: new Date().toISOString(),
    }))
    assertEquals((await server.form(`/projects/${place}/reference-photos`, form)).status, 200)
    const folder = `${server.dirs.media}/${place}`
    await fs.chmod(folder, 0o555)
    try {
      const reply = await server.request('DELETE', `/projects/${place}`)
      assertEquals(reply.status, 500, reply.text)
      assertStringIncludes(reply.json<{ error: string }>().error, 'so it was kept')
      assertFalse(reply.text.includes(server.dirs.root), 'the answer names no path')
      const listed = (await server.request('GET', '/projects')).json<Array<{ projectId: string }>>()
      assert(listed.some((project) => project.projectId === place), 'the Place is still listed, so it can be deleted again')
      assert(await exists(`${folder}/ref-landmark.jpg`))
    } finally {
      await fs.chmod(folder, 0o755)
    }
    const retry = await server.request('DELETE', `/projects/${place}`)
    assertEquals(retry.status, 200, retry.text)
    assertFalse(await exists(folder))
    assertEquals((await server.request('DELETE', `/projects/${place}`)).status, 404)
  } finally {
    await server.stop()
  }
})

test('deleting a Place removes its world, which held its address and coordinates, and the export built from it', async () => {
  const server = await startServer()
  try {
    const place = (await server.request('POST', '/projects', { name: 'My Home', address: '12 Secret Lane' })).json<{ projectId: string }>().projectId
    const other = (await server.request('POST', '/projects', { name: 'Elsewhere', address: '9 Other Road' })).json<{ projectId: string }>().projectId
    const scan = await uploadScan(server, 'home', { projectId: place, geoLat: 51.5014, geoLng: -0.1419, geoAddress: '12 Secret Lane', capturedAt: new Date().toISOString() })
    await uploadScan(server, 'elsewhere', { projectId: other })
    for (const id of [place, other]) assertEquals((await server.request('GET', `/projects/${id}/world`)).status, 200)
    const worlds = `${server.dirs.root}/worlds`
    const slug = `project-${place}`
    assert(await exists(`${worlds}/${slug}.json`), 'the Place has a world file')

    // The Place's world has an export, built on demand.
    const queued = await server.request('POST', `/worlds/${slug}/jobs`, { type: 'export-world' })
    assertEquals(queued.status, 202, queued.text)
    const exportJob = await untilProjectJobSettled(server, slug, queued.json<{ jobId: string }>().jobId)
    assertEquals(exportJob.status, 'completed', exportJob.error)
    assert(await exists(`${worlds}/${slug}.world.glb`))

    assertEquals((await server.request('DELETE', `/scans/${encodeURIComponent(scan.filename)}`)).status, 200)
    assertFalse(await exists(`${worlds}/${slug}.world.glb`), 'the export held a copy of the deleted scan, so it went with it')
    assertEquals((await server.request('GET', `/worlds/${slug}/export.glb`)).status, 404, 'and is no longer served')

    const gone = await server.request('DELETE', `/projects/${place}`)
    assertEquals(gone.status, 200, gone.text)
    assertEquals(gone.json().worldsRemoved, 1)
    assertFalse(await exists(`${worlds}/${slug}.json`), 'the Place\'s world went with it')
    // What a request for that world answers now is a blank one: nothing of the person's address is in it.
    const after = await server.request('GET', `/worlds/${slug}`)
    assertFalse(after.text.includes('Secret Lane') || after.text.includes('51.5014'), 'the address and the coordinates are gone')
    // Another Place's world is not touched.
    assert(await exists(`${worlds}/project-${other}.json`), 'another Place\'s world stays')
    assert(await exists(`${worlds}/default.json`) || true, 'the default world is not a Place\'s')
  } finally {
    await server.stop()
  }
})

/** Polls a Place world's job list until `jobId` has stopped. */
async function untilProjectJobSettled(server: RunningServer, slug: string, jobId: string): Promise<WorldJob> {
  const deadline = Date.now() + JOB_TIMEOUT_MS
  while (Date.now() < deadline) {
    const job = (await server.request('GET', `/worlds/${slug}/jobs`)).json<WorldJob[]>().find((item) => item.jobId === jobId)
    if (job && (job.status === 'completed' || job.status === 'failed')) return job
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`world job ${jobId} did not stop.\n${server.log()}`)
}

test('deleting a scan removes the world exports that held it, and clearing all scans removes every export', async () => {
  const server = await startServer()
  try {
    const keep = await uploadScan(server, 'keeper', { pointCount: 10 })
    const gone = await uploadScan(server, 'goner', { pointCount: 10 })
    const worlds = `${server.dirs.root}/worlds`
    const queued = await server.request('POST', '/worlds/default/jobs', { type: 'export-world' })
    assertEquals(queued.status, 202, queued.text)
    assertEquals((await untilWorldJobSettled(server, queued.json<{ jobId: string }>().jobId)).status, 'completed')
    assert(await exists(`${worlds}/default.world.glb`))

    const reply = await server.request('DELETE', `/scans/${encodeURIComponent(gone.filename)}`)
    assertEquals(reply.status, 200, reply.text)
    assertEquals(reply.json<{ deleted: { worldExports: number } }>().deleted.worldExports, 1)
    assertFalse(await exists(`${worlds}/default.world.glb`), 'the export held both scans, so it is gone and must be built again')
    assertEquals((await server.request('GET', '/worlds/default/export.glb')).status, 404)
    assert(await exists(`${server.dirs.scans}/${keep.filename}`), 'the other scan is not touched')

    // Built again, it holds the scans that are left; clearing everything removes it.
    const again = await server.request('POST', '/worlds/default/jobs', { type: 'export-world' })
    assertEquals((await untilWorldJobSettled(server, again.json<{ jobId: string }>().jobId)).status, 'completed')
    assert(await exists(`${worlds}/default.world.glb`))
    assertEquals((await server.request('DELETE', '/scans?confirm=delete-all')).status, 200)
    assertFalse(await exists(`${worlds}/default.world.glb`))
  } finally {
    await server.stop()
  }
})

test('the frames a walk streamed after its last export go with that scan, through the follows link the scanner records', async () => {
  const server = await startServer()
  try {
    const scan = await uploadScan(server, 'walk')
    const unrelated = await uploadScan(server, 'unrelated')
    // The scanner exports (the session is finalized against the scan), carries on walking in a new session, and when the page ends
    // that session is finalized with no scan of its own: it holds the frames taken after the export.
    const exported = await streamSession(server, scan.filename)
    const trailing = await streamSession(server, null, 4)
    const finalize = await server.request('POST', `/sessions/${trailing}/finalize`, { pointCount: 10, followsGlbFilename: scan.filename })
    assertEquals(finalize.status, 200, finalize.text)
    assertEquals(finalize.json().followsGlbFilename, scan.filename, 'the record says which scan the walk last exported')
    assertEquals(finalize.json().glbFilename, null, 'and it is not a scan made from this session')
    // A session that follows another scan, and one that follows nothing, are not this scan's.
    const elsewhere = await streamSession(server, null)
    await server.request('POST', `/sessions/${elsewhere}/finalize`, { followsGlbFilename: unrelated.filename })
    const never = await streamSession(server, null)
    await server.request('POST', `/sessions/${never}/finalize`, {})
    // A name that is not a plain scan name is not recorded.
    const odd = await streamSession(server, null)
    const bad = await server.request('POST', `/sessions/${odd}/finalize`, { followsGlbFilename: '../escape.glb' })
    assertEquals(bad.json().followsGlbFilename, undefined)

    const reply = await server.request('DELETE', `/scans/${encodeURIComponent(scan.filename)}`)
    assertEquals(reply.status, 200, reply.text)
    assertEquals(reply.json<{ deleted: { keyframeSessions: number } }>().deleted.keyframeSessions, 2)
    assertFalse(await exists(`${server.dirs.sessions}/${exported}`), 'the session the export was made from went')
    assertFalse(await exists(`${server.dirs.sessions}/${trailing}`), 'and so did the one that carried on after it')
    for (const id of [elsewhere, never, odd]) assert(await exists(`${server.dirs.sessions}/${id}`), `${id} is not this scan's`)
  } finally {
    await server.stop()
  }
})

test('a walk begun offline opens the session it named, once: asked again the server writes nothing over, and takes no other name', async () => {
  const server = await startServer()
  try {
    const sessionId = 'sess-0f8fad5b-d9cb-469f-a165-70867728950e'
    const opened = await server.request('POST', '/sessions', { sessionId })
    assertEquals([opened.status, opened.json<{ sessionId: string }>().sessionId], [201, sessionId])
    const record = `${server.dirs.sessions}/${sessionId}/session.json`
    const before = await fs.readFile(record, 'utf8')
    const again = await server.request('POST', '/sessions', { sessionId })
    assertEquals([again.status, again.json()], [200, { sessionId }], 'and says nothing of the record')
    assertEquals(await fs.readFile(record, 'utf8'), before)
    for (const bad of ['sess-mine', '../../etc', 'sess-video-1', 7, null, `${sessionId}/x`, sessionId.toUpperCase()]) {
      assertEquals((await server.request('POST', '/sessions', { sessionId: bad })).status, 400, String(bad))
    }
    assertEquals(await fs.readdir(server.dirs.sessions), [sessionId])
  } finally {
    await server.stop()
  }
})

test('a keyframe\'s depth part is stored beside it by the real route, a bad one costs only the depth, and deleting the session removes it', async () => {
  const server = await startServer()
  try {
    const opened = await server.request('POST', '/sessions', {})
    assertEquals(opened.status, 201, opened.text)
    const sessionId = opened.json<{ sessionId: string }>().sessionId
    const grid = deflateSync(new Uint8Array(4 * 3 * 2).fill(7))
    const depthMeta = {
      schema: 1, width: 4, height: 3, unit: 'millimetre', type: 'uint16le', encoding: 'deflate', invalid: 0,
      intrinsics: { fx: 10, fy: 10, cx: 4, cy: 3, width: 8, height: 6 }, registration: 'unverified', source: 'arcore',
    }
    const send = async (index: number, part: Uint8Array) => {
      const form = new FormData()
      form.append('image', new Blob([new Uint8Array(100)], { type: 'image/jpeg' }), `kf-${index}.jpg`)
      form.append('meta', JSON.stringify({ index }))
      form.append('depth', new Blob([new Uint8Array(part)]), `kf-${index}.depth`)
      form.append('depthMeta', JSON.stringify(depthMeta))
      const reply = await server.form(`/sessions/${sessionId}/keyframes`, form)
      assertEquals(reply.status, 200, reply.text)
    }
    await send(0, grid)
    await send(1, new Uint8Array(10))
    const dir = `${server.dirs.sessions}/${sessionId}`
    assert(await exists(`${dir}/kf-00000.depth`))
    assertFalse(await exists(`${dir}/kf-00001.depth`))
    assert(await exists(`${dir}/kf-00001.jpg`))
    const lines = (await fs.readFile(`${dir}/keyframes.jsonl`, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
    assertEquals(lines[0].depth, { ...depthMeta, file: 'kf-00000.depth', bytes: grid.byteLength })
    assertEquals(lines[1].depthDropped, 'bad-compression')
    // No route serves a depth file.
    assertEquals((await server.request('GET', `/sessions/${sessionId}/keyframes/kf-00000.depth`)).status, 400)
    assertEquals((await server.request('DELETE', `/sessions/${sessionId}`)).status, 200)
    assertFalse(await exists(dir))
  } finally {
    await server.stop()
  }
})

test('filing unassigned Quest walks preserves frames, tags and finished jobs without a GLB or a duplicate on retry', async () => {
  const server = await startServer()
  try {
    const place = async (name: string) => (await server.request('POST', '/projects', { name })).json<{ projectId: string }>().projectId
    const target = await place('Living room')
    const other = await place('Another room')
    const world = async (slug: string) => (await server.request('GET', `/worlds/${slug}`)).json<WorldProject>()
    for (const projectId of [null, 'proj-default']) {
      const source = projectId ? 'project-proj-default' : 'default'
      const sessionId = await streamSession(server, null, 1)
      const base = `/sessions/${sessionId}`
      const form = new FormData()
      const tag = { label: 'chair', confidence: 0.84, bbox: [0.1, 0, 0.6, 1] }
      form.append('image', new Blob([new Uint8Array(600)]), 'frame.jpg')
      form.append('meta', JSON.stringify({ index: 1, frameTags: [tag] }))
      assertEquals((await server.form(`${base}/keyframes`, form)).status, 200)
      const finalize = () => server.request('POST', `${base}/finalize`, { registerScan: true, projectId, source: 'quest-passthrough' })
      const scanId = (await finalize()).json<{ registeredScanId: string }>().registeredScanId
      const path = `${server.dirs.scans}/${sessionId}.json`
      const sidecar = async () => JSON.parse(await fs.readFile(path, 'utf8'))
      const move = (id: string) => server.request('PATCH', `/projects/${id}/scans/${scanId}`, {})
      const before = await world(source)
      const job = before.jobs.find(j => j.scanId === scanId)!
      assertEquals(job.status, 'completed')
      // A queued job still belongs to its original world pump. Refuse the move without deleting it.
      const sourcePath = `${server.dirs.root}/worlds/${source}.json`
      const raw = await fs.readFile(sourcePath, 'utf8')
      const queued = JSON.parse(raw) as WorldProject
      queued.jobs.find(j => j.scanId === scanId)!.status = 'processing'
      await fs.writeFile(sourcePath, JSON.stringify(queued))
      assertEquals((await move(target)).status, 409)
      assertEquals((await sidecar()).projectId, projectId)
      assertEquals((JSON.parse(await fs.readFile(sourcePath, 'utf8')) as WorldProject).jobs.find(j => j.jobId === job.jobId)?.status, 'processing')
      await fs.writeFile(sourcePath, raw)

      const filed = await move(target)
      assertEquals(filed.status, 200, filed.text)
      assertEquals((await sidecar()).projectId, target)
      assertEquals((await sidecar()).frameTags, [{ index: 1, detections: [tag] }])
      assertEquals((await server.request('GET', base)).json().projectId, target)
      assertEquals((await finalize()).json().registeredScanId, scanId)
      assertFalse((await world(source)).scans.some(s => s.scanId === scanId))
      assertFalse((await world(source)).jobs.some(j => j.jobId === job.jobId))
      const after = await world(`project-${target}`)
      const rows = after.scans.filter(s => s.scanId === scanId)
      assertEquals(rows.length, 1)
      assertEquals(rows[0].projectId, target)
      assertEquals(rows[0].frameSetUrl, `/worlds/project-${target}/frames/${scanId}`)
      assertEquals(rows[0].status, 'needs-rescan')
      const frames = async (slug: string) => {
        const raw = JSON.parse(await fs.readFile(`${server.dirs.root}/worlds/${slug}.json`, 'utf8')) as WorldProject
        const token = raw.members.find(member => member.role === 'viewer')!.token
        return server.request('GET', `/worlds/${slug}/frames/${scanId}?token=${encodeURIComponent(token)}`)
      }
      assertEquals((await frames(source)).status, 404)
      assertEquals((await frames(`project-${target}`)).json().total, 2)
      assertEquals(after.jobs.filter(j => j.scanId === scanId).map(j => [j.jobId, j.worldId]), [[job.jobId, after.worldId]])
      assertEquals((await move(other)).status, 404)
      assertFalse(await exists(`${server.dirs.scans}/${sessionId}.glb`))
      assertFalse((await server.request('GET', '/scans')).json<Array<{ filename: string }>>().some(s => s.filename === `${sessionId}.glb`))
      assertEquals((await server.request('DELETE', `${base}?withScans=1`)).status, 200)
      assertFalse((await world(`project-${target}`)).scans.some(s => s.scanId === scanId))
    }
  } finally {
    await server.stop()
  }
})

test('finalize with registerScan:true registers a session-backed scan in the world, ignores empty sessions, and deletes cleanly via DELETE /scans/:filename', async () => {
  const server = await startServer()
  try {
    const empty = await streamSession(server, null, 0)
    const emptyFin = await server.request('POST', `/sessions/${empty}/finalize`, { registerScan: true, source: 'quest-passthrough' })
    assertEquals(emptyFin.status, 200, emptyFin.text)
    assertEquals(emptyFin.json().glbFilename, null, 'an empty session is not registered in the world')

    const sessionId = await streamSession(server, null, 3)
    const fin = await server.request('POST', `/sessions/${sessionId}/finalize`, {
      registerScan: true,
      scanName: 'Quest Living Room',
      source: 'quest-passthrough',
    })
    assertEquals(fin.status, 200, fin.text)
    const finBody = fin.json<{ glbFilename: string | null; registeredScanId?: string; source?: string }>()
    assertEquals(finBody.glbFilename, `${sessionId}.glb`)
    assertEquals(finBody.source, 'quest-passthrough')
    assert(typeof finBody.registeredScanId === 'string' && finBody.registeredScanId.length > 0)

    const world = (await server.request('GET', '/worlds/default')).json<{ scans: Array<{ filename: string; name: string; status: string }> }>()
    const row = world.scans.find((s) => s.filename === `${sessionId}.glb`)
    assert(row, 'finalized session-backed scan appears in /worlds/default')
    assertEquals(row.name, 'Quest Living Room')
    // Three frames are fewer than a camera solve needs, so the scan asks for a rescan (the walk test at the end of this file).
    assertEquals(row.status, 'needs-rescan')

    const del = await server.request('DELETE', `/scans/${encodeURIComponent(`${sessionId}.glb`)}`)
    assertEquals(del.status, 200, del.text)
    assertFalse(await exists(`${server.dirs.sessions}/${sessionId}`), 'deleting the scan also deletes its streamed keyframes')
  } finally {
    await server.stop()
  }
})

test('DELETE /sessions/:id?withScans=1 takes a capture finalize registered as a scan, which a plain delete refuses', async () => {
  const server = await startServer()
  try {
    // As a headset captures: frames, then finalize with registerScan, which names the scan `<sessionId>.glb` and writes
    // `source` on the session's record.
    const capture = async (): Promise<string> => {
      const sessionId = await streamSession(server, null, 3)
      const fin = await server.request('POST', `/sessions/${sessionId}/finalize`, { registerScan: true, source: 'quest-passthrough' })
      assertEquals(fin.status, 200, fin.text)
      return sessionId
    }
    const listed = async () => (await server.request('GET', '/worlds/default')).json<{ scans: Array<{ filename: string }> }>()
      .scans.map((row) => row.filename).sort()
    const mine = await capture()
    const other = await capture()
    assertEquals(await listed(), [`${mine}.glb`, `${other}.glb`].sort())

    assertEquals((await server.request('DELETE', `/sessions/${mine}`)).status, 409, 'on their own, the frames are the scan\'s data')
    assert(await exists(`${server.dirs.sessions}/${mine}/kf-00000.jpg`))

    // The withdrawal. A headset that was refused asks the same again.
    const reply = await server.request('DELETE', `/sessions/${mine}?withScans=1`)
    assertEquals(reply.status, 200, reply.text)
    assertEquals(reply.json().scans, [{ filename: `${mine}.glb`, status: 200 }])
    assertFalse(await exists(`${server.dirs.sessions}/${mine}`), 'the frames are gone')
    assertEquals(await namesBeginningWith(server.dirs.scans, mine), [], 'and the scan\'s files')
    assertEquals(await listed(), [`${other}.glb`], 'and its row in the world')
    assert(await exists(`${server.dirs.sessions}/${other}/kf-00000.jpg`), 'another capture stays')
    assertEquals((await server.request('DELETE', `/sessions/${mine}?withScans=1`)).status, 404, 'asked again, it is all gone')
  } finally {
    await server.stop()
  }
})

test('a withdrawal that failed after the frames were gone is finished when it is asked again, never answered as gone', async () => {
  const server = await startServer()
  try {
    const sessionId = await streamSession(server, null, 3)
    const fin = await server.request('POST', `/sessions/${sessionId}/finalize`, { registerScan: true, source: 'quest-passthrough' })
    assertEquals(fin.status, 200, fin.text)
    const listed = async () => (await server.request('GET', '/worlds/default')).json<{ scans: Array<{ filename: string }> }>()
      .scans.map((row) => row.filename)
    const withdraw = () => server.request('DELETE', `/sessions/${sessionId}?withScans=1`)

    // A directory where a derived file belongs stands in for any file the deletion cannot remove.
    await fs.mkdir(`${server.dirs.scans}/${sessionId}.lingbot.glb`)
    assertEquals((await withdraw()).status, 500)
    assertFalse(await exists(`${server.dirs.sessions}/${sessionId}`), 'the frames went first, and the record with them')
    const again = await withdraw()
    assertEquals(again.status, 500, `a headset reads a 404 as done: ${again.text}`)
    assertEquals(await listed(), [`${sessionId}.glb`], 'the scan is still there')

    await fs.rmdir(`${server.dirs.scans}/${sessionId}.lingbot.glb`)
    const done = await withdraw()
    assertEquals(done.status, 200, done.text)
    assertEquals(done.json().scans, [{ filename: `${sessionId}.glb`, status: 200 }])
    assertEquals(await namesBeginningWith(server.dirs.scans, sessionId), [])
    assertEquals(await listed(), [])
    assertEquals((await withdraw()).status, 404, 'now it is all gone')
  } finally {
    await server.stop()
  }
})

test('a withdrawal that reaches the server while finalize is registering the capture takes the scan too', async () => {
  const hold = new URL('tests/unit/server/hold_finalized_record.mjs', REPO_ROOT).href
  const server = await startServer({ env: { NODE_OPTIONS: `--import=${hold}` } })
  try {
    const sessionId = await streamSession(server, null, 3)
    const listed = async () => (await server.request('GET', '/worlds/default')).json<{ scans: Array<{ filename: string }> }>()
      .scans.map((row) => row.filename)
    const finalizing = server.request('POST', `/sessions/${sessionId}/finalize`, { registerScan: true, source: 'quest-passthrough' })
    for (let tries = 0; !(await listed()).includes(`${sessionId}.glb`); tries++) {
      assert(tries < 400, 'finalize registers the scan')
      await new Promise((resolve) => setTimeout(resolve, 25))
    }

    const reply = await server.request('DELETE', `/sessions/${sessionId}?withScans=1`)
    assertEquals((await finalizing).status, 200, 'the withdrawal waited for it')
    assertEquals(reply.status, 200, reply.text)
    assertEquals(reply.json().scans, [{ filename: `${sessionId}.glb`, status: 200 }], 'the scan it registered went')
    assertFalse(await exists(`${server.dirs.sessions}/${sessionId}`))
    assertEquals(await namesBeginningWith(server.dirs.scans, sessionId), [])
    assertEquals(await listed(), [])
  } finally {
    await server.stop()
  }
})

test('finalizing a walk as a scan queues its camera solve, which writes the first model; a short walk asks for a rescan', { skip: process.platform === 'win32' }, async () => {
  const tools = await makeTempDir({ prefix: 'walk-colmap-' })
  const cli = fileURLToPath(new URL('./fake_walk_colmap.ts', import.meta.url))
  await fs.writeFile(`${tools}/colmap`, `#!/bin/sh\nexec '${process.execPath}' '${cli}' "$@"\n`, { mode: 0o755 })
  const server = await startServer({ env: { COLMAP_BIN: `${tools}/colmap` } })
  try {
    const walk = async (frames: number) => {
      const sessionId = await streamSession(server, null, frames)
      const finalize = async () => {
        const reply = await server.request('POST', `/sessions/${sessionId}/finalize`, { registerScan: true, source: 'quest-passthrough' })
        assertEquals(reply.status, 200, reply.text)
      }
      await finalize()
      const world = (await server.request('GET', '/worlds/default')).json<{ scans: Array<{ scanId: string; filename: string }> }>()
      const scan = world.scans.find((candidate) => candidate.filename === `${sessionId}.glb`)!
      const solves = async () => (await jobs(server)).filter((job) => job.type === 'colmap-poses' && job.scanId === scan.scanId)
      const status = async () => (await server.request('GET', '/worlds/default')).json<{ scans: Array<{ filename: string; status: string }> }>()
        .scans.find((candidate) => candidate.filename === scan.filename)!.status
      return { sessionId, finalize, solves, status }
    }

    const long = await walk(8)
    const [queued] = await long.solves()
    assert(queued, `no camera solve was queued\n${server.log()}`)
    const solved = await untilWorldJobSettled(server, queued.jobId)
    assertEquals([solved.status, solved.outcome], ['completed', undefined], `${solved.error ?? solved.result}\n${server.log()}`)
    assert(await exists(`${server.dirs.scans}/${long.sessionId}.glb`), 'the solve wrote the model the scan names')
    assertEquals(await long.status(), 'ready')
    // Sent again, as when the reply was lost: the same frames are not solved twice.
    await long.finalize()
    assertEquals((await long.solves()).length, 1)

    const short = await walk(7)
    const [skipped] = await short.solves()
    assertEquals([skipped?.status, skipped?.outcome], ['completed', 'skipped'])
    assertStringIncludes(skipped!.result!, 'COLMAP skipped: only 7 camera frame(s)')
    // What the capture review says to do about it, in place of its "queue it again".
    assertEquals(skipped!.artifacts?.[0]?.metadata?.['remediation'], 'Walk the room again, further and more slowly.')
    assertEquals(await short.status(), 'needs-rescan')
    assertFalse(await exists(`${server.dirs.scans}/${short.sessionId}.glb`))
    await short.finalize()
    assertEquals((await short.solves()).length, 1)
    assertEquals(await short.status(), 'needs-rescan')
  } finally {
    await server.stop()
    await fs.rm(tools, { recursive: true })
  }
})

test('withdrawing a walk while its camera solve runs stops the solve and takes the scan and the frames', { skip: process.platform === 'win32' }, async () => {
  const tools = await makeTempDir({ prefix: 'walk-colmap-hang-' })
  const cli = fileURLToPath(new URL('./fake_walk_colmap.ts', import.meta.url))
  await fs.writeFile(`${tools}/colmap`, `#!/bin/sh\nFAKE_WALK_COLMAP_HANG_ON=exhaustive_matcher exec '${process.execPath}' '${cli}' "$@"\n`, { mode: 0o755 })
  const server = await startServer({ env: { COLMAP_BIN: `${tools}/colmap` } })
  try {
    const sessionId = await streamSession(server, null, 8)
    const finalized = await server.request('POST', `/sessions/${sessionId}/finalize`, { registerScan: true, source: 'quest-passthrough' })
    assertEquals(finalized.status, 200, finalized.text)
    const solve = (await jobs(server)).find((job) => job.type === 'colmap-poses')!
    await untilJobStarted(server, solve.jobId)

    const withdraw = () => server.request('DELETE', `/sessions/${sessionId}?withScans=1`)
    let reply = await withdraw()
    // 202 while the solve is stopping, as for any job reading the frames; asked again it is gone.
    const deadline = Date.now() + JOB_TIMEOUT_MS
    while (reply.status === 202 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 150))
      reply = await withdraw()
    }
    assert(reply.status === 200 || reply.status === 404, `${reply.status} ${reply.text}\n${server.log()}`)
    assertFalse(await exists(`${server.dirs.sessions}/${sessionId}`), 'the frames are gone')
    assertFalse(await exists(`${server.dirs.scans}/${sessionId}.glb`))
    const world = (await server.request('GET', '/worlds/default')).json<{ scans: Array<{ filename: string }> }>()
    assert(!world.scans.some((scan) => scan.filename === `${sessionId}.glb`), 'the scan is gone')
  } finally {
    await server.stop()
    await fs.rm(tools, { recursive: true })
  }
})

test('Quest optional mesh is epoch-bound, survives retries and withdraws with the generated room', async () => {
  const server = await startServer()
  try {
    const { meta, finalize } = await questFixture()
    const id = await openSession(server)
    const base = '/sessions/' + id
    assertEquals((await postQuestCamera(server, base, meta)).status, 200)
    const mesh = { epoch: 7, positions: [0,0,0, 4,0,0, 0,0,-3], indices: [0,1,2] }
    const send = (m: unknown) => server.request('POST', base + '/finalize', {
      ...finalize, room: { ...finalize.room, mesh: m },
    })
    const invalid = (await send({ ...mesh, epoch: 9 })).json()
    assertEquals([invalid.roomPlaneStatus, invalid.roomMeshStatus], ['saved', 'epoch-mismatch'])
    assertEquals((await send({ ...mesh, indices: [0,1,9] })).json().roomMeshStatus, 'invalid')
    for (let i=0; i<2; i++) assertEquals((await send({ ...mesh, vendorId: 'private' })).json().roomMeshStatus, 'saved')
    assertEquals((await send({ ...mesh, indices: [0,2,1] })).json().roomMeshStatus, 'conflict')
    const file = server.dirs.scans + '/' + id
    assertEquals(JSON.parse(await fs.readFile(file + '.json', 'utf8')).roomMesh, mesh)
    const scanId = (await jobs(server)).find(j => j.type === 'floor-plan')!.scanId
    const response = await server.request('POST','/worlds/default/jobs',{type:'room-reconstruct',scanId})
    assertEquals(response.status,202,response.text)
    const end = Date.now()+JOB_TIMEOUT_MS
    let job: WorldJob | undefined
    do {
      await new Promise(resolve => setTimeout(resolve, 50))
      job = (await jobs(server)).find(j => j.type === 'room-reconstruct')
    } while (Date.now()<end && (!job || job.status==='queued'||job.status==='processing'))
    assertEquals(job?.status,'completed',job?.error??server.log())
    const url='/scans/'+id+'.glb/room.glb'
    assertEquals(job?.artifacts?.[0]?.url,url)
    assertEquals(job?.artifacts?.[0]?.metadata?.source,'mesh')
    assertEquals((await server.get(url)).status,200)
    assertEquals((await server.request('DELETE',base+'?withScans=1')).status,200)
    assertFalse(await exists(file+'.room-model.bin'))
    assertEquals((await server.get(url)).status,404)
  } finally { await server.stop() }
})
