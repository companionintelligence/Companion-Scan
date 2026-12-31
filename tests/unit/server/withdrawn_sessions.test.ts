/**
 * A walk deleted together with its scans (DELETE /sessions/:id?withScans=1) stays deleted: a scan of it that reaches the
 * server afterwards is not stored (server/withdrawn_sessions.ts). A phone keeps a scan until the server holds it, so one can
 * come days after the walk was deleted, and after the server started again. A scan still being received while the walk is
 * deleted is in scan_upload_stream.test.ts. A walk that began offline names itself, so its photos could open it again.
 *
 *   node --test tests/unit/server/withdrawn_sessions.test.ts
 */
import { assertEquals, assertFalse } from './assert.ts'
import { glbOfLength } from './glb_header_bytes.ts'
import { companionSession, type Reply, type RunningServer, SIGN_IN_ON, startServer, TEST_EMAIL } from './server_core_harness.ts'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { WithdrawnSessions } from '../../../server/withdrawn_sessions.ts'

/** POST /upload-scan of a small model whose sidecar names walk `sessionId`, or none, as `bearer`. */
function uploadScan(server: RunningServer, sessionId: string | null, bearer?: string): Promise<Reply> {
  const form = new FormData()
  form.append('file', new Blob([glbOfLength(600)], { type: 'model/gltf-binary' }), 'room.glb')
  form.append('metadata', JSON.stringify({ scanName: 'Kitchen', sessionId }))
  return server.request('POST', '/upload-scan', {
    body: form,
    headers: { 'Idempotency-Key': `${sessionId ?? 'no-session'}:scan-1-abc` },
    ...(bearer ? { bearer } : {}),
  })
}

async function openWalk(server: RunningServer, bearer?: string): Promise<string> {
  const opened = await server.post('/sessions', {}, bearer ? { bearer } : {})
  assertEquals(opened.status, 201, opened.text)
  return opened.json<{ sessionId: string }>().sessionId
}

const scansIn = async (server: RunningServer) => (await fs.readdir(server.scansDir)).filter((name) => name.endsWith('.glb'))

test('a scan that waited on the phone while its walk was deleted with its scans is not stored, after a restart too', async (t) => {
  const appDir = await fs.mkdtemp(join(tmpdir(), 'scan-withdrawn-'))
  let server = await startServer({}, undefined, { appDir })
  t.after(async () => {
    await server.stop()
    await fs.rm(appDir, { recursive: true, force: true })
  })
  const deleted = await openWalk(server)
  const other = await openWalk(server)
  assertEquals((await server.request('DELETE', `/sessions/${deleted}?withScans=1`)).status, 200)
  const refused = await uploadScan(server, deleted)
  assertEquals([refused.status, await scansIn(server)], [410, []], refused.text)
  assertEquals(refused.json<{ withdrawn: boolean }>().withdrawn, true, 'what the phone lets go of its scan at (src/capture/scan-outbox.ts, verdictOf)')
  assertFalse(refused.text.includes(deleted), 'the answer names no walk')

  await server.stop()
  const kept = await fs.readFile(join(server.scansDir, '.withdrawn-sessions'), 'utf8')
  assertFalse(kept.includes(deleted), 'what the server keeps of it names no walk either')
  server = await startServer({}, undefined, { appDir })
  assertEquals([(await uploadScan(server, deleted)).status, await scansIn(server)], [410, []])
  // The scans of other walks, and one that names no walk, are stored as they were.
  for (const walk of [other, null]) assertEquals((await uploadScan(server, walk)).status, 200, server.log())
  assertEquals((await scansIn(server)).length, 2)
})

test('deleting a walk and keeping its scans refuses no scan of it', async () => {
  const server = await startServer()
  try {
    const walk = await openWalk(server)
    assertEquals((await server.request('DELETE', `/sessions/${walk}`)).status, 200)
    const stored = await uploadScan(server, walk)
    assertEquals([stored.status, (await scansIn(server)).length], [200, 1], stored.text)
  } finally {
    await server.stop()
  }
})

test('a walk deleted with its scans is not opened again by the photos of it that waited on the phone', async (t) => {
  const appDir = await fs.mkdtemp(join(tmpdir(), 'scan-withdrawn-'))
  let server = await startServer({}, undefined, { appDir })
  t.after(async () => {
    await server.stop()
    await fs.rm(appDir, { recursive: true, force: true })
  })
  const open = (sessionId: string) => server.post('/sessions', { sessionId })
  const [never, opened, other] = [1, 2, 3].map((n) => `sess-${String(n).repeat(8)}-1111-4111-8111-111111111111`) as [string, string, string]
  assertEquals((await open(opened)).status, 201)
  // One the server never heard of: every photo of it was still on the phone.
  assertEquals((await server.request('DELETE', `/sessions/${never}?withScans=1`)).status, 404)
  assertEquals((await server.request('DELETE', `/sessions/${opened}?withScans=1`)).status, 200)
  for (const restarted of [false, true]) {
    if (restarted) {
      await server.stop()
      server = await startServer({}, undefined, { appDir })
    }
    for (const walk of [never, opened]) {
      const reply = await open(walk)
      // In these words: they are what the phone lets go of the photos at (src/capture/held-frames.ts, answerOf).
      assertEquals([reply.status, reply.json()], [404, { error: 'Session not found' }])
    }
    assertEquals(await fs.readdir(server.sessionsDir), [])
  }
  assertEquals((await open(other)).status, 201, 'another walk begins as before')
})

test('sign-in on: an account can only have its own scans refused', async () => {
  const other = 'other@example.com'
  const server = await startServer({ ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: `${TEST_EMAIL},${other}` })
  try {
    const a = await companionSession()
    const b = await companionSession(other)
    const walk = await openWalk(server, a)
    assertEquals((await server.request('DELETE', `/sessions/${walk}?withScans=1`, { bearer: b })).status, 403)
    assertEquals((await uploadScan(server, walk, a)).status, 200, 'another account cannot delete the walk, so nothing of it is refused')

    // A walk nobody made here names no owner to refuse the other account by.
    const unknown = 'sess-11111111-1111-4111-8111-111111111111'
    assertEquals((await server.request('DELETE', `/sessions/${unknown}?withScans=1`, { bearer: b })).status, 404)
    assertEquals((await uploadScan(server, unknown, a)).status, 200)
    assertEquals((await uploadScan(server, unknown, b)).status, 410)
    // The same for its photos (POST /sessions, by a walk that began offline).
    assertEquals((await server.post('/sessions', { sessionId: unknown }, { bearer: b })).status, 404)
    assertEquals((await server.post('/sessions', { sessionId: unknown }, { bearer: a })).status, 201)
  } finally {
    await server.stop()
  }
})

test('a deleted walk that could not be written down is written when the person asks again', async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'scan-withdrawn-'))
  const walk = 'sess-11111111-1111-4111-8111-111111111111'
  try {
    // A folder of that name takes no write, as a full disk takes none.
    await fs.mkdir(`${dir}/.withdrawn-sessions`)
    const marks = new WithdrawnSessions()
    await marks.resume(dir)
    await marks.mark(null, walk).keep()
    await fs.rmdir(`${dir}/.withdrawn-sessions`)
    await marks.mark(null, walk).keep()
    await marks.mark(null, walk).keep()
    assertEquals((await fs.readFile(`${dir}/.withdrawn-sessions`, 'utf8')).split('\n').length, 2, 'written once')
    const restarted = new WithdrawnSessions()
    await restarted.resume(dir)
    assertEquals(restarted.has(null, walk), true)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
