/**
 * "Session not found" on the real server is said only of a session that is gone (server/session_id.ts, openSessionsDir).
 *
 * The Scan app takes that answer as final: it deletes the camera frames it holds for the session and drops its record. So a
 * server that cannot read a session answers 503, which the app takes as a failure for now and keeps them: a folder or a
 * record that cannot be read or written, a damaged record, a sessions folder that is not there or was made again while the
 * server runs, and a session not made by this run in a sessions folder that the server had to make (as one started from
 * another folder does), could not look into at start, or did not have then. A withdrawal of a session's frames and its
 * scans (?withScans=1) is not answered as done for the scans alone while the server cannot tell of the frames, nor while
 * what names a scan made from them cannot be read. A scan's deletion is not answered as done from a scans folder that
 * cannot tell, nor delete-all from a scans or sessions folder that cannot.
 *
 * Each server is the real one on a free port, with every folder in a temp directory (server_core_harness.ts).
 */
import { assert, assertEquals, assertStringIncludes } from './assert.ts'
import { cannotRemoveFromReadOnlyFolder } from './read_only_folders.ts'
import { type Reply, type RunningServer, startServer } from './server_core_harness.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import * as fs from 'node:fs/promises'
import { test, type TestContext } from 'node:test'
import { glbOfLength } from './glb_header_bytes.ts'

/** Root reads and writes anywhere, so a test that makes its failure with permissions is skipped there, not passed. */
const SKIP_AS_ROOT = { skip: !(await cannotRemoveFromReadOnlyFolder()) }

/** A session id of the shape the server mints, that no server here has made. */
const NEVER_MADE = 'sess-0b7c1f2e-0000-4000-8000-000000000000'

/** Every route that says "Session not found", as a client calls it. */
const ROUTES: ReadonlyArray<{ name: string; call: (server: RunningServer, id: string) => Promise<Reply> }> = [
  { name: 'POST /sessions/:id/keyframes', call: (server, id) => postKeyframe(server, id, 1) },
  { name: 'POST /sessions/:id/finalize', call: (server, id) => server.post(`/sessions/${id}/finalize`, {}) },
  { name: 'GET /sessions/:id', call: (server, id) => server.get(`/sessions/${id}`) },
  { name: 'GET /sessions/:id/station-coverage', call: (server, id) => server.get(`/sessions/${id}/station-coverage`) },
  { name: 'POST /sessions/:id/station-capture', call: (server, id) => server.post(`/sessions/${id}/station-capture`, {}) },
  { name: 'GET /sessions/:id/known-distances', call: (server, id) => server.get(`/sessions/${id}/known-distances`) },
  { name: 'POST /sessions/:id/known-distances', call: (server, id) => server.post(`/sessions/${id}/known-distances`, { knownDistances: [] }) },
]

/** The two deletions, which answer "Session not found" for a session that is not there: a withdrawal reads it as done. */
const DELETIONS: typeof ROUTES = [
  { name: 'DELETE /sessions/:id', call: (server, id) => server.request('DELETE', `/sessions/${id}`) },
  { name: 'DELETE /sessions/:id?withScans=1', call: (server, id) => server.request('DELETE', `/sessions/${id}?withScans=1`) },
]

function postKeyframe(server: RunningServer, id: string, index: number): Promise<Reply> {
  const form = new FormData()
  form.append('image', new Blob([new Uint8Array(500)], { type: 'image/jpeg' }), `kf-${index}.jpg`)
  form.append('meta', JSON.stringify({ index }))
  return server.request('POST', `/sessions/${id}/keyframes`, { body: form })
}

/** A session with one frame, opened through the server. */
async function openSession(server: RunningServer): Promise<string> {
  const opened = await server.post('/sessions', {})
  assertEquals(opened.status, 201, opened.text)
  const { sessionId } = opened.json<{ sessionId: string }>()
  assertEquals((await postKeyframe(server, sessionId, 0)).status, 200)
  return sessionId
}

/** A scan whose sidecar names the session `id`, as one uploaded from its walk: what ?withScans=1 takes. Its path. */
async function scanFrom(server: RunningServer, id: string): Promise<string> {
  await fs.writeFile(`${server.scansDir}/walk.glb`, 'a model')
  await fs.writeFile(`${server.scansDir}/walk.json`, JSON.stringify({ sessionId: id }))
  return `${server.scansDir}/walk.glb`
}

/** 503 with an error of the server's own, which the app counts as a failure for now: never "Session not found". */
function assertKept(reply: Reply, context: string): void {
  assertEquals(reply.status, 503, `${context}: ${reply.text}`)
  const { error } = reply.json<{ error?: unknown }>()
  assert(typeof error === 'string' && error.length > 0 && error !== 'Session not found', `${context}: ${reply.text}`)
}

function assertGone(reply: Reply, context: string): void {
  assertEquals(reply.status, 404, `${context}: ${reply.text}`)
  assertEquals(reply.json(), { error: 'Session not found' }, context)
}

/** One subtest a route, so each shows by name. */
async function onEach(t: TestContext, routes: typeof ROUTES, check: (route: (typeof ROUTES)[number]) => Promise<void>): Promise<void> {
  for (const route of routes) await t.test(route.name, () => check(route))
}

test('a sessions folder that cannot be read: 503 on every route, and the session is there afterwards', SKIP_AS_ROOT, async (t) => {
  const server = await startServer()
  try {
    const id = await openSession(server)
    await fs.chmod(server.sessionsDir, 0o000)
    try {
      await onEach(t, ROUTES, async (route) => assertKept(await route.call(server, id), route.name))
    } finally {
      await fs.chmod(server.sessionsDir, 0o755)
    }
    assertStringIncludes(server.log(), `[session] ${id} is answered 503, not as gone: EACCES`)
    assertEquals((await server.get(`/sessions/${id}`)).json<{ keyframeIndices: number[] }>().keyframeIndices, [0])
  } finally {
    await server.stop()
  }
})

/** The routes that read session.json. */
const RECORD_ROUTES = ROUTES.filter(({ name }) => /finalize|station-capture|POST \/sessions\/:id\/known|GET \/sessions\/:id$/.test(name))

for (const { what, spoil, mend } of [
  {
    what: 'a damaged session.json',
    spoil: (path: string) => fs.writeFile(path, '{"sessionId": "sess-'),
    mend: async () => {},
  },
  {
    what: 'a session folder without its session.json',
    spoil: (path: string) => fs.rename(path, `${path}.away`),
    mend: (path: string) => fs.rename(`${path}.away`, path),
  },
]) {
  test(`${what}: 503 on every route that reads it, and nothing is written over it`, async (t) => {
    const server = await startServer()
    try {
      const id = await openSession(server)
      const record = `${server.sessionsDir}/${id}/session.json`
      await spoil(record)
      const spoiled = await fs.readFile(record, 'utf8').catch(() => null)
      await onEach(t, RECORD_ROUTES, async (route) => assertKept(await route.call(server, id), route.name))
      assertEquals(await fs.readFile(record, 'utf8').catch(() => null), spoiled)
      await mend(record)
    } finally {
      await server.stop()
    }
  })
}

test('a session.json that cannot be read: 503 on every route that reads it', SKIP_AS_ROOT, async (t) => {
  const server = await startServer()
  try {
    const id = await openSession(server)
    const record = `${server.sessionsDir}/${id}/session.json`
    await fs.chmod(record, 0o000)
    try {
      await onEach(t, RECORD_ROUTES, async (route) => assertKept(await route.call(server, id), route.name))
    } finally {
      await fs.chmod(record, 0o644)
    }
    assertEquals((await server.post(`/sessions/${id}/finalize`, {})).status, 200)
  } finally {
    await server.stop()
  }
})

test('a session.json that cannot be written: known-distances answers 503', SKIP_AS_ROOT, async () => {
  const server = await startServer()
  try {
    const id = await openSession(server)
    const record = `${server.sessionsDir}/${id}/session.json`
    await fs.chmod(record, 0o444)
    try {
      assertKept(await server.post(`/sessions/${id}/known-distances`, { knownDistances: [] }), 'known-distances')
    } finally {
      await fs.chmod(record, 0o644)
    }
  } finally {
    await server.stop()
  }
})

test('a session folder that is a link to nothing, as to a disk that is away: 503, not gone', async (t) => {
  const server = await startServer()
  try {
    await fs.symlink(`${server.root}/a-disk-that-is-away`, `${server.sessionsDir}/${NEVER_MADE}`, 'junction')
    await onEach(t, ROUTES, async (route) => assertKept(await route.call(server, NEVER_MADE), route.name))
  } finally {
    await server.stop()
  }
})

test('a sessions folder that is not there while the server runs: 503 on every route, the deletions too', async (t) => {
  const server = await startServer()
  try {
    const id = await openSession(server)
    await fs.rename(server.sessionsDir, `${server.sessionsDir}.away`)
    try {
      await onEach(t, [...ROUTES, ...DELETIONS], async (route) => assertKept(await route.call(server, id), route.name))
      assertStringIncludes(server.log(), 'the sessions folder: ENOENT')
    } finally {
      await fs.rename(`${server.sessionsDir}.away`, server.sessionsDir)
    }
    assertEquals((await server.get(`/sessions/${id}`)).status, 200)
  } finally {
    await server.stop()
  }
})

test('?withScans=1 while the sessions folder is not there: 503 though the scan went, and the frames go when asked again', async () => {
  const server = await startServer()
  try {
    const id = await openSession(server)
    const scan = await scanFrom(server, id)
    await fs.rename(server.sessionsDir, `${server.sessionsDir}.away`)
    try {
      assertKept(await server.request('DELETE', `/sessions/${id}?withScans=1`), 'frames that cannot be reached')
      assertEquals(await fs.stat(scan).then(() => 'there', () => 'gone'), 'gone', 'the scan, which could be reached')
    } finally {
      await fs.rename(`${server.sessionsDir}.away`, server.sessionsDir)
    }
    const again = await server.request('DELETE', `/sessions/${id}?withScans=1`)
    assertEquals(again.status, 200, again.text)
    assertEquals((await fs.readdir(server.sessionsDir)).includes(id), false, 'the frames')
  } finally {
    await server.stop()
  }
})

test('?withScans=1 for frames that are already deleted, with a scan from them still there: 200, as before', async () => {
  const server = await startServer()
  try {
    const id = await openSession(server)
    assertEquals((await server.request('DELETE', `/sessions/${id}`)).status, 200)
    await scanFrom(server, id)
    const reply = await server.request('DELETE', `/sessions/${id}?withScans=1`)
    assertEquals(reply.status, 200, reply.text)
    assertEquals(reply.json<{ scans: unknown }>().scans, [{ filename: 'walk.glb', status: 200 }])
  } finally {
    await server.stop()
  }
})

test('a sessions folder made again while the server runs, as beneath a disk taken away: 503, also after a new session', async (t) => {
  const server = await startServer()
  try {
    const id = await openSession(server)
    await fs.rename(server.sessionsDir, `${server.sessionsDir}.away`)
    // Opening a session makes the folder again, and it is not the one that holds the first.
    const later = await openSession(server)
    await onEach(t, [...ROUTES, ...DELETIONS], async (route) => assertKept(await route.call(server, id), route.name))
    assertKept(await server.get(`/sessions/${NEVER_MADE}`), 'a session this run did not make')
    // The new one is in the new folder: once deleted there, it is gone.
    assertEquals((await server.request('DELETE', `/sessions/${later}`)).status, 200)
    assertGone(await server.get(`/sessions/${later}`), 'made and deleted in the new folder')
    assertStringIncludes(server.log(), 'not the one it was made in')
    assertStringIncludes(server.log(), 'not the one the server started with')
  } finally {
    await server.stop()
  }
})

/**
 * A server whose SCANS_DIR does not exist when it starts, as one started from another folder with SCANS_DIR unset, and the
 * same server started again. The caller's `run` gets the start function, which stops the one before.
 */
async function onANewFolder(run: (start: () => Promise<RunningServer>, sessionsDir: string) => Promise<void>): Promise<void> {
  const dir = await makeTempDir({ prefix: 'session-gone-' })
  let server: RunningServer | null = null
  try {
    await run(async () => {
      await server?.stop()
      server = await startServer({ SCANS_DIR: `${dir}/scans` })
      return server
    }, `${dir}/scans/sessions`)
  } finally {
    await (server as RunningServer | null)?.stop()
    await fs.rm(dir, { recursive: true })
  }
}

test('a sessions folder the server had to make: 503 for a session it did not make, on every route', async (t) => {
  await onANewFolder(async (start) => {
    const server = await start()
    await onEach(t, [...ROUTES, ...DELETIONS], async (route) => assertKept(await route.call(server, NEVER_MADE), route.name))
    assertStringIncludes(server.log(), 'check SCANS_DIR and SESSIONS_DIR')
  })
})

test('a sessions folder the server had to make: still 503 after a restart, while no session is in it', async (t) => {
  await onANewFolder(async (start) => {
    await start()
    const restarted = await start()
    await onEach(t, [...ROUTES, ...DELETIONS], async (route) => assertKept(await route.call(restarted, NEVER_MADE), route.name))
  })
})

test('a sessions folder the server had to make, unreadable at its next start: still 503 once it can be read', SKIP_AS_ROOT, async (t) => {
  await onANewFolder(async (start, sessionsDir) => {
    await start()
    await fs.chmod(sessionsDir, 0o000)
    let restarted: RunningServer
    try {
      restarted = await start()
    } finally {
      await fs.chmod(sessionsDir, 0o755)
    }
    await onEach(t, [...ROUTES, ...DELETIONS], async (route) => assertKept(await route.call(restarted, NEVER_MADE), route.name))
  })
})

test('a server started without its sessions folder: gone is what it made and deleted, and older ones only after a restart', SKIP_AS_ROOT, async (t) => {
  // As a disk that is not mounted yet, under a folder the server may not write in: it arrives, with its data, after the start.
  const dir = await makeTempDir({ prefix: 'session-late-' })
  const older = 'sess-1c8d2a3f-0000-4000-8000-000000000000'
  let server: RunningServer | null = null
  try {
    await fs.mkdir(`${dir}/disk/scans/sessions/${older}`, { recursive: true })
    await fs.writeFile(`${dir}/disk/scans/sessions/${older}/session.json`, JSON.stringify({ sessionId: older, keyframeCount: 0 }))
    await fs.mkdir(`${dir}/volumes`)
    await fs.chmod(`${dir}/volumes`, 0o555)
    server = await startServer({ SCANS_DIR: `${dir}/volumes/disk/scans` })
    await fs.chmod(`${dir}/volumes`, 0o755)
    await fs.rename(`${dir}/disk`, `${dir}/volumes/disk`)

    const id = await openSession(server)
    assertEquals((await server.request('DELETE', `/sessions/${id}`)).status, 200)
    const running = server
    await onEach(t, [...ROUTES, ...DELETIONS], async (route) => assertGone(await route.call(running, id), route.name))

    // One from before the start: this run does not vouch for a folder it did not start with.
    assertEquals((await server.request('DELETE', `/sessions/${older}`)).status, 200)
    assertKept(await server.request('DELETE', `/sessions/${older}`), 'asked again of the same run')
    await server.stop()
    server = await startServer({ SCANS_DIR: `${dir}/volumes/disk/scans` })
    assertGone(await server.get(`/sessions/${older}`), 'after a restart')
  } finally {
    await server?.stop()
    await fs.chmod(`${dir}/volumes`, 0o755).catch(() => undefined)
    await fs.rm(dir, { recursive: true })
  }
})

// A walk registered as a scan has no model until a job writes one, so only its record says which scan was made from it.
for (const { what, spoil, options } of [
  { what: 'a damaged session.json', spoil: (path: string) => fs.writeFile(path, '{"sessionId": "sess-'), options: {} },
  { what: 'a session.json that cannot be read', spoil: (path: string) => fs.chmod(path, 0o000), options: SKIP_AS_ROOT },
]) {
  test(`?withScans=1 with ${what}: 503, not done, and asked again the walk's scan goes too`, options, async () => {
    const server = await startServer()
    try {
      const id = await openSession(server)
      const finalized = await server.post(`/sessions/${id}/finalize`, { registerScan: true, source: 'quest-passthrough' })
      assertEquals(finalized.status, 200, finalized.text)
      const listed = async () => (await server.get('/worlds/default')).json<{ scans: Array<{ filename: string }> }>()
        .scans.map((scan) => scan.filename)
      await spoil(`${server.sessionsDir}/${id}/session.json`)

      assertKept(await server.request('DELETE', `/sessions/${id}?withScans=1`), what)
      assertEquals(await listed(), [`${id}.glb`], 'the scan, which the record alone named')
      assertStringIncludes(server.log(), `[session delete] ${id} is answered 503`)

      const again = await server.request('DELETE', `/sessions/${id}?withScans=1`)
      assertEquals(again.status, 200, again.text)
      assertEquals(again.json<{ scans: unknown }>().scans, [{ filename: `${id}.glb`, status: 200 }])
      assertEquals(await listed(), [])
    } finally {
      await server.stop()
    }
  })
}

// The four below hold what must still be answered as gone: they fail when the rule is too cautious.

test('a session this server made and deleted is gone, also in a folder it had to make, and after a restart', async (t) => {
  await onANewFolder(async (start) => {
    const server = await start()
    const id = await openSession(server)
    assertEquals((await server.request('DELETE', `/sessions/${id}`)).status, 200)
    await onEach(t, [...ROUTES, ...DELETIONS], async (route) => assertGone(await route.call(server, id), route.name))
    // The one it did not make is still not said to be gone by this run.
    assertKept(await server.get(`/sessions/${NEVER_MADE}`), 'a session it never made')
    const restarted = await start()
    assertGone(await restarted.get(`/sessions/${id}`), 'the deleted session, after a restart')
    assertGone(await restarted.get(`/sessions/${NEVER_MADE}`), 'the folder has held a session, and is believed from here')
  })
})

test('a session copied into a folder the server had made: the next start believes the folder', async () => {
  await onANewFolder(async (start, sessionsDir) => {
    await start()
    await fs.mkdir(`${sessionsDir}/sess-copied-in`)
    const restarted = await start()
    assertGone(await restarted.get(`/sessions/${NEVER_MADE}`), 'a folder that holds a session')
  })
})

test('a sessions folder that was already there, empty or not: a session it does not have is gone, as before', async (t) => {
  const server = await startServer()
  try {
    await onEach(t, [...ROUTES, ...DELETIONS], async (route) => assertGone(await route.call(server, NEVER_MADE), route.name))
    await openSession(server)
    await onEach(t, [...ROUTES, ...DELETIONS], async (route) => assertGone(await route.call(server, NEVER_MADE), route.name))
  } finally {
    await server.stop()
  }
})

test('an id that is no session id is answered as before, in a folder the server had to make', async () => {
  await onANewFolder(async (start) => {
    const server = await start()
    assertGone(await server.get('/sessions/session-1787174216556/station-coverage'), 'not a session id')
    assertEquals((await server.get('/sessions/session-1787174216556')).status, 400)
  })
})

/**
 * A scan sent through the upload route, as it was stored, once the optimize job every upload starts has stopped: delete-all
 * refuses while a job runs.
 */
async function uploaded(server: RunningServer): Promise<string> {
  const form = new FormData()
  form.append('file', new Blob([glbOfLength(64)], { type: 'model/gltf-binary' }), 'walk.glb')
  const reply = await server.request('POST', '/upload-scan', { body: form })
  assertEquals(reply.status, 200, reply.text)
  const { filename, job } = reply.json<{ filename: string; job: string }>()
  const deadline = Date.now() + 30_000
  for (;;) {
    const { status } = (await server.get(`/jobs/${job}`)).json<{ status: string }>()
    if (status === 'done' || status === 'error') return filename
    assert(Date.now() < deadline, `the upload's job is still ${status}`)
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

/** Whether something is at `path`. */
const there = (path: string): Promise<boolean> => fs.lstat(path).then(() => true, () => false)

/** The scans a reply to ?withScans=1 lists. */
const listedIn = (reply: Reply): unknown => reply.json<{ scans: unknown }>().scans

/** The names the default Place lists. */
const inWorld = async (server: RunningServer): Promise<string[]> =>
  (await server.get('/worlds/default')).json<{ scans: Array<{ filename: string }> }>().scans.map((scan) => scan.filename)

// The sidecar is what says which session a scan was made from. One that cannot be read may name the session withdrawn.
test('?withScans=1 beside a scan with a sidecar that cannot be read: 503, not done, until it can be read', SKIP_AS_ROOT, async () => {
  const server = await startServer()
  try {
    const id = await openSession(server)
    const scan = await scanFrom(server, id)
    await fs.chmod(`${server.scansDir}/walk.json`, 0o000)

    assertKept(await server.request('DELETE', `/sessions/${id}?withScans=1`), 'the sidecar cannot be read')
    // Also once the frames and the record are gone.
    assertKept(await server.request('DELETE', `/sessions/${id}?withScans=1`), 'asked again')
    assertEquals(await there(scan), true)
    assertStringIncludes(server.log(), 'the sidecar of walk.glb')

    await fs.chmod(`${server.scansDir}/walk.json`, 0o644)
    const again = await server.request('DELETE', `/sessions/${id}?withScans=1`)
    assertEquals(again.status, 200, again.text)
    assertEquals(listedIn(again), [{ filename: 'walk.glb', status: 200 }])
    assertEquals(await there(scan), false)
  } finally {
    await server.stop()
  }
})

test('?withScans=1 retries with a missing record never invent a failed scan while a sidecar is unreadable', async () => {
  const server = await startServer()
  try {
    const id = await openSession(server)
    const scan = await scanFrom(server, id)
    const metadata = `${server.scansDir}/walk.json`
    // Unlike chmod, a directory makes the read fail even when the test runs as root.
    await fs.rename(metadata, `${metadata}.away`)
    await fs.mkdir(metadata)
    const withdraw = () => server.request('DELETE', `/sessions/${id}?withScans=1`)
    for (let attempt = 0; attempt < 3; attempt++) {
      const reply = await withdraw()
      assertKept(reply, `attempt ${attempt + 1}`)
      assertEquals(listedIn(reply), [])
      assertEquals(await there(scan), true)
    }
    await fs.rmdir(metadata)
    await fs.rename(`${metadata}.away`, metadata)
    const done = await withdraw()
    assertEquals(done.status, 200, done.text)
    assertEquals(listedIn(done), [{ filename: 'walk.glb', status: 200 }])
    assertEquals(await there(scan), false)
    assertGone(await withdraw(), 'already withdrawn')
  } finally {
    await server.stop()
  }
})

test('a damaged sidecar holds no withdrawal back, as it never mends by itself; it is logged', async () => {
  const server = await startServer()
  try {
    const id = await openSession(server)
    await fs.writeFile(`${server.scansDir}/other.glb`, 'a model')
    await fs.writeFile(`${server.scansDir}/other.json`, 'notes that are not JSON')

    const reply = await server.request('DELETE', `/sessions/${id}?withScans=1`)
    assertEquals(reply.status, 200, reply.text)
    assertEquals(listedIn(reply), [])
    assertStringIncludes(server.log(), 'the sidecar of other.glb is damaged')
    assertGone(await server.request('DELETE', `/sessions/${id}?withScans=1`), 'asked again')
    assertEquals(await there(`${server.scansDir}/other.glb`), true)
  } finally {
    await server.stop()
  }
})

test('a sidecar that cannot be read, of a scan stored before the session began, holds nothing back', SKIP_AS_ROOT, async () => {
  const server = await startServer()
  try {
    await fs.writeFile(`${server.scansDir}/old.glb`, 'a model')
    await fs.writeFile(`${server.scansDir}/old.json`, '{}')
    await fs.chmod(`${server.scansDir}/old.json`, 0o000)
    const earlier = new Date(Date.now() - 2 * 60 * 60 * 1000)
    await fs.utimes(`${server.scansDir}/old.glb`, earlier, earlier)

    const id = await openSession(server)
    const reply = await server.request('DELETE', `/sessions/${id}?withScans=1`)
    assertEquals(reply.status, 200, reply.text)
    assertEquals(listedIn(reply), [])
    assertEquals(await there(`${server.scansDir}/old.glb`), true)
  } finally {
    await server.stop()
  }
})

test('?withScans=1 with the scans folder taken away and the sessions folder set apart: 503, not done', async () => {
  const apart = await makeTempDir({ prefix: 'session-gone-apart-' })
  await fs.mkdir(`${apart}/sessions`)
  const server = await startServer({ SESSIONS_DIR: `${apart}/sessions` })
  try {
    const id = await openSession(server)
    const scan = await scanFrom(server, id)
    await fs.rename(server.scansDir, `${server.scansDir}.away`)
    try {
      assertKept(await server.request('DELETE', `/sessions/${id}?withScans=1`), 'the scans folder away')
      const retry = await server.request('DELETE', `/sessions/${id}?withScans=1`)
      assertKept(retry, 'asked again before the folder returns')
      assertEquals(listedIn(retry), [])
    } finally {
      await fs.rm(server.scansDir, { recursive: true, force: true })
      await fs.rename(`${server.scansDir}.away`, server.scansDir)
    }
    const back = await server.request('DELETE', `/sessions/${id}?withScans=1`)
    assertEquals(back.status, 200, back.text)
    assertEquals(listedIn(back), [{ filename: 'walk.glb', status: 200 }])
    assertEquals(await there(scan), false)
  } finally {
    await server.stop()
    await fs.rm(apart, { recursive: true })
  }
})

test('a scans folder the server had to make: neither a scan it does not hold nor delete-all is answered as done', async () => {
  await onANewFolder(async (start) => {
    const server = await start()
    assertKept(await server.request('DELETE', '/scans/walk.glb'), 'another folder may hold it')
    assertKept(await server.request('DELETE', '/scans?confirm=delete-all'), 'another folder may hold more')
    const restarted = await start()
    assertKept(await restarted.request('DELETE', '/scans/walk.glb'), 'after a restart, with no scan stored since')
    assertStringIncludes(restarted.log(), 'check SCANS_DIR, then restart')
  })
})

test('a scan stored and deleted in a folder the server had to make is gone, also after a restart', async () => {
  await onANewFolder(async (start) => {
    const server = await start()
    const filename = await uploaded(server)

    const first = await server.request('DELETE', `/scans/${filename}`)
    assertEquals(first.status, 200, first.text)
    const again = await server.request('DELETE', `/scans/${filename}`)
    assertEquals(again.status, 404, again.text)
    const restarted = await start()
    assertEquals((await restarted.request('DELETE', `/scans/${filename}`)).status, 404)
  })
})

test('a scans folder taken away while the server runs: 503, and the scan keeps its place in the worlds', async () => {
  const server = await startServer()
  try {
    const scan = await scanFrom(server, NEVER_MADE)
    assertEquals(await inWorld(server), ['walk.glb'])
    await fs.rename(server.scansDir, `${server.scansDir}.away`)
    try {
      assertKept(await server.request('DELETE', '/scans/walk.glb'), 'the folder away')
      assertKept(await server.request('DELETE', '/scans?confirm=delete-all'), 'delete-all, the folder away')
      // Opening a session makes a folder there again, and it is not the one that holds the scan.
      await openSession(server)
      assertKept(await server.request('DELETE', '/scans/walk.glb'), 'the folder made again')
      assertKept(await server.request('DELETE', '/scans?confirm=delete-all'), 'delete-all, the folder made again')
    } finally {
      await fs.rm(server.scansDir, { recursive: true, force: true })
      await fs.rename(`${server.scansDir}.away`, server.scansDir)
    }
    assertEquals(await there(scan), true)
    assertEquals(await inWorld(server), ['walk.glb'])
    assertEquals((await server.request('DELETE', '/scans/walk.glb')).status, 200)
    assertEquals((await server.request('DELETE', '/scans/walk.glb')).status, 404)
  } finally {
    await server.stop()
  }
})

// An install that only uploads: no session was ever stored, so its sessions folder is still the empty one the server made.
test('delete-all with a scans folder that was there and no session ever stored: done, also after a restart', async () => {
  const dir = await makeTempDir({ prefix: 'session-gone-uploads-' })
  await fs.mkdir(`${dir}/scans`)
  let server = await startServer({ SCANS_DIR: `${dir}/scans` })
  try {
    const first = await server.request('DELETE', '/scans?confirm=delete-all')
    assertEquals(first.status, 200, first.text)
    await server.stop()
    server = await startServer({ SCANS_DIR: `${dir}/scans` })
    const filename = await uploaded(server)
    const after = await server.request('DELETE', '/scans?confirm=delete-all')
    assertEquals(after.status, 200, after.text)
    assertEquals(await there(`${dir}/scans/${filename}`), false)
  } finally {
    await server.stop()
    await fs.rm(dir, { recursive: true })
  }
})

test('delete-all with a sessions folder set apart that was not there at start: 503, and nothing is deleted', async () => {
  const apart = await makeTempDir({ prefix: 'session-gone-apart-' })
  const server = await startServer({ SESSIONS_DIR: `${apart}/disk/sessions` })
  try {
    const scan = await scanFrom(server, NEVER_MADE)
    assertKept(await server.request('DELETE', '/scans?confirm=delete-all'), 'the frames may be on a disk that was away')
    assertEquals(await there(scan), true)
  } finally {
    await server.stop()
    await fs.rm(apart, { recursive: true })
  }
})

test('delete-all while a sessions folder set apart is not there: 503, and nothing is deleted', async () => {
  const apart = await makeTempDir({ prefix: 'session-gone-apart-' })
  await fs.mkdir(`${apart}/sessions`)
  const server = await startServer({ SESSIONS_DIR: `${apart}/sessions` })
  try {
    const id = await openSession(server)
    const scan = await scanFrom(server, id)
    await fs.rename(`${apart}/sessions`, `${apart}/sessions.away`)
    try {
      assertKept(await server.request('DELETE', '/scans?confirm=delete-all'), 'the frames cannot be reached')
      assertEquals(await there(scan), true)
    } finally {
      await fs.rename(`${apart}/sessions.away`, `${apart}/sessions`)
    }
    const cleared = await server.request('DELETE', '/scans?confirm=delete-all')
    assertEquals(cleared.status, 200, cleared.text)
    assertEquals(await fs.readdir(`${apart}/sessions`), [])
    assertEquals(await there(scan), false)
  } finally {
    await server.stop()
    await fs.rm(apart, { recursive: true })
  }
})
