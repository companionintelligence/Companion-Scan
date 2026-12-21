/**
 * Who may delete or change a walk or a scan another Companion Account made (server/main.ts madeByAnotherAccount), on the
 * real server.
 *
 *   - Sign-in on: a walk that records its owner (`owner` in `session.json`, server/scan_owner.ts) is that account's alone
 *     for DELETE /sessions/:id (with ?withScans=1 too), POST /sessions/:id/station-capture and
 *     POST /sessions/:id/known-distances, as POST /sessions/:id/keyframes and finalize already hold it. A scan's owner,
 *     from its sidecar or its walk's record, alone deletes it through DELETE /scans/:filename. The server's owner (the
 *     first allowlisted account) is no exception. A record that names no owner is every allowlisted account's.
 *   - ?withScans=1 by the walk's owner leaves a scan another account made that names the walk.
 *   - DELETE /scans?confirm=delete-all, which clears every account's scans, is the server's owner's alone.
 *   - Sign-in off: nothing changes, also for a record that names an owner from a time sign-in was on.
 *
 * Run: node --test tests/unit/server/walk_owner_deletes.test.ts
 */
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { assert, assertEquals } from './assert.ts'
import { companionSession, type Reply, type RunningServer, SIGN_IN_ON, startServer, TEST_EMAIL } from './server_core_harness.ts'

/** The second allowlisted account: an editor, not the server's owner. */
const OTHER = 'other@example.com'
const SIGN_IN_TWO_ACCOUNTS = { ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: `${TEST_EMAIL},${OTHER}` }

const ownerA = { sub: `sub-${TEST_EMAIL}`, email: TEST_EMAIL }
const ownerB = { sub: `sub-${OTHER}`, email: OTHER }

const exists = (path: string) => fs.lstat(path).then(() => true, () => false)

function postKeyframe(server: RunningServer, id: string, index: number, bearer?: string): Promise<Reply> {
  const form = new FormData()
  form.append('image', new Blob([new Uint8Array(500)], { type: 'image/jpeg' }), `kf-${index}.jpg`)
  form.append('meta', JSON.stringify({ index }))
  return server.request('POST', `/sessions/${id}/keyframes`, { body: form, ...(bearer ? { bearer } : {}) })
}

/** A walk with one frame, opened through the server by `bearer` (or with no session). Its id. */
async function openWalk(server: RunningServer, bearer?: string): Promise<string> {
  const opts = bearer ? { bearer } : {}
  const opened = await server.post('/sessions', {}, opts)
  assertEquals(opened.status, 201, opened.text)
  const { sessionId } = opened.json<{ sessionId: string }>()
  const frame = await postKeyframe(server, sessionId, 0, bearer)
  assertEquals(frame.status, 200, frame.text)
  return sessionId
}

async function writeScan(server: RunningServer, name: string, sidecar: Record<string, unknown>): Promise<void> {
  await fs.writeFile(`${server.scansDir}/${name}.glb`, 'a model')
  await fs.writeFile(`${server.scansDir}/${name}.json`, JSON.stringify(sidecar))
}

const record = async (server: RunningServer, id: string) =>
  JSON.parse(await fs.readFile(`${server.sessionsDir}/${id}/session.json`, 'utf8')) as Record<string, unknown>

const MEASURED = { knownDistances: [{ from: 'station-0', to: 'station-1', metres: 2.5 }] }

test('sign-in on: another account cannot delete, finish or measure a walk but its owner can', async () => {
  const server = await startServer(SIGN_IN_TWO_ACCOUNTS)
  const why = (reply: Reply) => `${reply.status} ${reply.text}\n${server.log()}`
  try {
    const a = await companionSession()
    const b = await companionSession(OTHER)
    // A's walk, refused to B. And B's walk, refused to A, the server's owner: no account reaches past a walk's owner.
    const walks = [
      { owner: a, other: b, id: await openWalk(server, a) },
      { owner: b, other: a, id: await openWalk(server, b) },
    ]
    for (const { owner, other, id } of walks) {
      const dir = `${server.sessionsDir}/${id}`
      for (const [what, reply, words] of [
        ['DELETE /sessions/:id', await server.request('DELETE', `/sessions/${id}`, { bearer: other }), 'Only the owner of this walk can delete it.'],
        ['DELETE /sessions/:id?withScans=1', await server.request('DELETE', `/sessions/${id}?withScans=1`, { bearer: other }), 'Only the owner of this walk can delete it.'],
        ['POST station-capture', await server.post(`/sessions/${id}/station-capture`, {}, { bearer: other }), 'Only the owner of this walk can finalize it.'],
        ['POST known-distances', await server.post(`/sessions/${id}/known-distances`, MEASURED, { bearer: other }), 'Only the owner of this walk can record its measurements.'],
      ] as const) {
        assertEquals([reply.status, reply.json<{ error: string }>().error], [403, words], `${what}: ${why(reply)}`)
        assert(!reply.text.includes('@'), `${what}: the refusal does not say whose it is`)
      }
      assert(await exists(`${dir}/kf-00000.jpg`), 'the frames are kept')
      assertEquals((await record(server, id))['knownDistances'], undefined, 'no reading was recorded')

      const measured = await server.post(`/sessions/${id}/known-distances`, MEASURED, { bearer: owner })
      assertEquals(measured.status, 200, why(measured))
      // Past the owner's check to the route's own: one spot cannot be reconstructed.
      const finished = await server.post(`/sessions/${id}/station-capture`, {}, { bearer: owner })
      assertEquals(finished.status, 422, why(finished))
      const deleted = await server.request('DELETE', `/sessions/${id}`, { bearer: owner })
      assertEquals(deleted.status, 200, why(deleted))
      assertEquals(await exists(dir), false, 'the owner deleted the frames')
    }
  } finally {
    await server.stop()
  }
})

test('sign-in on: a walk that records no owner is every allowlisted account\'s', async () => {
  const server = await startServer(SIGN_IN_TWO_ACCOUNTS)
  const why = (reply: Reply) => `${reply.status} ${reply.text}\n${server.log()}`
  try {
    const a = await companionSession()
    const b = await companionSession(OTHER)
    // A walk from before owners were recorded.
    const id = await openWalk(server, a)
    const stored = await record(server, id)
    delete stored['owner']
    await fs.writeFile(`${server.sessionsDir}/${id}/session.json`, JSON.stringify(stored))
    assertEquals((await server.post(`/sessions/${id}/known-distances`, MEASURED, { bearer: b })).status, 200)
    const deleted = await server.request('DELETE', `/sessions/${id}`, { bearer: b })
    assertEquals(deleted.status, 200, why(deleted))
  } finally {
    await server.stop()
  }
})

test('sign-in on: a scan is deleted by the account that made it alone, as its sidecar or its walk names it', async () => {
  const server = await startServer(SIGN_IN_TWO_ACCOUNTS)
  const why = (reply: Reply) => `${reply.status} ${reply.text}\n${server.log()}`
  try {
    const a = await companionSession()
    const b = await companionSession(OTHER)
    // A's upload names its owner in its sidecar; a walk's model only in its walk's record.
    await writeScan(server, 'uploaded-a', { name: 'Upload', owner: ownerA })
    await writeScan(server, 'uploaded-b', { name: 'Upload', owner: ownerB })
    const walk = await openWalk(server, a)
    await writeScan(server, 'walk-a', { name: 'Walk' })
    const stored = await record(server, walk)
    await fs.writeFile(`${server.sessionsDir}/${walk}/session.json`, JSON.stringify({ ...stored, glbFilename: 'walk-a.glb' }))
    await writeScan(server, 'unowned', { name: 'From before owners' })

    for (const [scan, other] of [['uploaded-a', b], ['walk-a', b], ['uploaded-b', a]] as const) {
      const refused = await server.request('DELETE', `/scans/${scan}.glb`, { bearer: other })
      assertEquals([refused.status, refused.json<{ error: string }>().error], [403, 'Only the owner of this scan can delete it.'], `${scan}: ${why(refused)}`)
      assert(await exists(`${server.scansDir}/${scan}.glb`), `${scan} is kept`)
    }
    assert(await exists(`${server.sessionsDir}/${walk}/kf-00000.jpg`), 'and so are the frames of the walk it was made from')

    for (const [scan, owner] of [['uploaded-a', a], ['walk-a', a], ['uploaded-b', b], ['unowned', b]] as const) {
      const deleted = await server.request('DELETE', `/scans/${scan}.glb`, { bearer: owner })
      assertEquals(deleted.status, 200, `${scan}: ${why(deleted)}`)
      assertEquals(await exists(`${server.scansDir}/${scan}.glb`), false, `${scan} is deleted`)
    }
    assertEquals(await exists(`${server.sessionsDir}/${walk}`), false, 'the walk went with its model')
  } finally {
    await server.stop()
  }
})

test('sign-in on: ?withScans=1 by the walk\'s owner leaves a scan another account made from it', async () => {
  const server = await startServer(SIGN_IN_TWO_ACCOUNTS)
  const why = (reply: Reply) => `${reply.status} ${reply.text}\n${server.log()}`
  try {
    const a = await companionSession()
    const id = await openWalk(server, a)
    await writeScan(server, 'mine', { sessionId: id, owner: ownerA })
    await writeScan(server, 'theirs', { sessionId: id, owner: ownerB })
    const deleted = await server.request('DELETE', `/sessions/${id}?withScans=1`, { bearer: a })
    assertEquals(deleted.status, 200, why(deleted))
    assertEquals(deleted.json<{ scans: unknown }>().scans, [{ filename: 'mine.glb', status: 200 }, { filename: 'theirs.glb', status: 403 }])
    assertEquals(await exists(`${server.sessionsDir}/${id}`), false, 'the frames are deleted')
    assertEquals(await exists(`${server.scansDir}/mine.glb`), false, 'the owner\'s scan is deleted')
    assert(await exists(`${server.scansDir}/theirs.glb`), 'the other account\'s scan stays')
    assert(await exists(`${server.scansDir}/theirs.json`), 'with its sidecar')
  } finally {
    await server.stop()
  }
})

test('sign-in on: delete-all is the server\'s owner\'s alone', async () => {
  const server = await startServer(SIGN_IN_TWO_ACCOUNTS)
  const why = (reply: Reply) => `${reply.status} ${reply.text}\n${server.log()}`
  try {
    const b = await companionSession(OTHER)
    await writeScan(server, 'uploaded-b', { owner: ownerB })
    const id = await openWalk(server, b)
    // Every account's, its own among them: B, an editor, is refused. Nothing is deleted.
    const refused = await server.request('DELETE', '/scans?confirm=delete-all', { bearer: b })
    assertEquals([refused.status, refused.json<{ error: string }>().error], [403, 'Only the owner of this server can delete every scan.'], why(refused))
    assert(await exists(`${server.scansDir}/uploaded-b.glb`), 'the scan is kept')
    assert(await exists(`${server.sessionsDir}/${id}`), 'the frames are kept')
    // No session is the guard's 401, as before.
    assertEquals((await server.request('DELETE', '/scans?confirm=delete-all')).status, 401)
    const cleared = await server.request('DELETE', '/scans?confirm=delete-all', { bearer: await companionSession() })
    assertEquals(cleared.status, 200, why(cleared))
    assertEquals(await exists(`${server.scansDir}/uploaded-b.glb`), false, 'the server\'s owner cleared it')
    assertEquals(await exists(`${server.sessionsDir}/${id}`), false)
  } finally {
    await server.stop()
  }
})

test('sign-in off: deletes and walk changes are as they were, also for a record that names an owner', async () => {
  const server = await startServer()
  const why = (reply: Reply) => `${reply.status} ${reply.text}\n${server.log()}`
  try {
    // Owners recorded while sign-in was on, before it was switched off.
    const id = await openWalk(server)
    await fs.writeFile(`${server.sessionsDir}/${id}/session.json`, JSON.stringify({ ...await record(server, id), owner: ownerA }))
    await writeScan(server, 'uploaded-a', { owner: ownerA })
    await writeScan(server, 'withdrawn-a', { sessionId: id, owner: ownerB })

    assertEquals((await server.post(`/sessions/${id}/known-distances`, MEASURED)).status, 200)
    assertEquals((await server.post(`/sessions/${id}/station-capture`, {})).status, 422)
    const scan = await server.request('DELETE', '/scans/uploaded-a.glb')
    assertEquals(scan.status, 200, why(scan))
    const walk = await server.request('DELETE', `/sessions/${id}?withScans=1`)
    assertEquals(walk.status, 200, why(walk))
    assertEquals(walk.json<{ scans: unknown }>().scans, [{ filename: 'withdrawn-a.glb', status: 200 }])
    await writeScan(server, 'left', { owner: ownerB })
    const cleared = await server.request('DELETE', '/scans?confirm=delete-all')
    assertEquals(cleared.status, 200, why(cleared))
    assertEquals(await exists(`${server.scansDir}/left.glb`), false)
  } finally {
    await server.stop()
  }
})
