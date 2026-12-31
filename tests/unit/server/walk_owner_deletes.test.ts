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
 *   - A job on one scan (POST /worlds/:slug/jobs with a `scanId` it works on) is the scan's owner's to start, as deleting
 *     it is, whatever role the Place gives the account or a link: a link with no session names no account. A whole-world
 *     job is not asked. So is POST /scans/:filename/optimize. POST /takes/:takeId/sync is the walk's owner's, for the
 *     walk it writes the report to.
 *   - So is DELETE /projects/:id. A Place records no account that made it: the server's owner owns every Place, as
 *     GET /projects tells the apps (Project.access). The others edit them. Another account is refused before anything
 *     is counted, also for a Place it made itself and with the Place's owner link beside its session. The Place keeps
 *     its world and its notes.
 *   - So is POST /projects/:id/merge, which removes the source Place with its world and its notes. Another account is
 *     refused before anything moves, whichever of the two Places it made. Both Places keep their worlds and notes.
 *   - A scan names only its own account's walk: POST /upload-scan refuses `sessionId` of another account's walk. So
 *     does POST /upload-summary.
 *     Finalize takes the walk without a `glbFilename` or `followsGlbFilename` of another account's scan. Deleting a
 *     scan whose link was stored before these checks leaves the other account's walk (session_deletion.ts
 *     sessionIdsLinkedToScan). No Place, job or photo method reads a frame of the walk through it either (main.ts
 *     readScanMeta, keyframeDenial).
 *   - Sign-in off, with WORLD_STRICT_AUTH=1 or without: nothing changes, also for a record that names an owner from a time
 *     sign-in was on.
 *
 * Run: node --test tests/unit/server/walk_owner_deletes.test.ts
 */
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { assert, assertEquals, assertFalse } from './assert.ts'
import { companionSession, defaultWorldTokens, type Reply, type RequestOptions, type RunningServer, SIGN_IN_ON, startServer, TEST_EMAIL, waitForJob, worldTokens } from './server_core_harness.ts'
import { MAX_CHECKED_METADATA_CHARS } from '../../../server/world/patch_validate.ts'
import { glbOfLength } from './glb_header_bytes.ts'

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

/** POST /upload-scan of a small model with `metadata` as its sidecar, as `bearer` (or with no session). */
function uploadScan(server: RunningServer, metadata: Record<string, unknown> | string, bearer?: string): Promise<Reply> {
  const form = new FormData()
  form.append('file', new Blob([glbOfLength(600)], { type: 'model/gltf-binary' }), 'room.glb')
  form.append('metadata', typeof metadata === 'string' ? metadata : JSON.stringify(metadata))
  return server.request('POST', '/upload-scan', { body: form, ...(bearer ? { bearer } : {}) })
}

/** POST /upload-summary of a short summary naming walk `sessionId`, as `bearer` (or with no session). */
function uploadSummary(server: RunningServer, sessionId: string, bearer?: string): Promise<Reply> {
  const form = new FormData()
  form.append('file', new Blob(['# A walk'], { type: 'text/markdown' }), 'summary.md')
  form.append('sessionId', sessionId)
  return server.request('POST', '/upload-summary', { body: form, ...(bearer ? { bearer } : {}) })
}

const summariesOf = (server: RunningServer, id: string) => fs.readdir(`${server.summariesDir}/${id}`).catch(() => [])

/** A scan of the default world that records `owner` (or none): big enough to be listed there. Its row's scanId. */
async function listedScan(server: RunningServer, name: string, owner: typeof ownerA | null, bearer: string): Promise<string> {
  await fs.writeFile(`${server.scansDir}/${name}.glb`, new Uint8Array(600))
  await fs.writeFile(`${server.scansDir}/${name}.json`, JSON.stringify(owner ? { name, owner } : { name }))
  const read = await server.get('/worlds/default', { bearer })
  const row = read.json<{ scans: Array<{ scanId: string; filename: string }> }>().scans.find((scan) => scan.filename === `${name}.glb`)
  assert(row, `${name} is a scan of the default world: ${read.status} ${read.text}`)
  return row.scanId
}

/** A walk opened by `bearer` (or with no session) as member `clientId` of take `takeId`. Its id. */
async function openTakeWalk(server: RunningServer, takeId: string, clientId: string, bearer?: string): Promise<string> {
  const opened = await server.post('/sessions', { takeId, clientId }, bearer ? { bearer } : {})
  assertEquals(opened.status, 201, opened.text)
  return opened.json<{ sessionId: string }>().sessionId
}

const syncOffsetOf = async (server: RunningServer, id: string) => (await record(server, id))['syncOffset']

const glbsIn = async (server: RunningServer) => (await fs.readdir(server.scansDir)).filter((name) => name.endsWith('.glb')).sort()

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
    assertEquals(deleted.status, 422, why(deleted))
    const partial = deleted.json<{ frames: string; scans: unknown; kept: unknown }>()
    assertEquals(partial.frames, 'deleted')
    assertEquals(partial.scans, [{ filename: 'mine.glb', status: 200 }])
    assertEquals(partial.kept, [{ filename: 'theirs.glb', status: 403, reason: 'scan-owner', error: 'Only the owner of this scan can delete it.' }])
    const again = await server.request('DELETE', `/sessions/${id}?withScans=1`, { bearer: a })
    assertEquals(again.status, 422, why(again))
    assertEquals(again.json<{ frames: string }>().frames, 'gone')
    assertEquals(again.json<{ kept: unknown }>().kept, partial.kept)
    assertEquals(await exists(`${server.sessionsDir}/${id}`), false, 'the frames are deleted')
    assertEquals(await exists(`${server.scansDir}/mine.glb`), false, 'the owner\'s scan is deleted')
    assert(await exists(`${server.scansDir}/theirs.glb`), 'the other account\'s scan stays')
    assert(await exists(`${server.scansDir}/theirs.json`), 'with its sidecar')
  } finally {
    await server.stop()
  }
})

test('sign-in on: unreadable ownership records stop deletion before any mutation', async () => {
  const server = await startServer(SIGN_IN_TWO_ACCOUNTS)
  const why = (reply: Reply) => `${reply.status} ${reply.text}\n${server.log()}`
  try {
    const id = await openWalk(server, await companionSession())
    const bearer = await companionSession(OTHER)
    const scan = `${server.scansDir}/retained`
    const session = `${server.sessionsDir}/${id}/session.json`
    await writeScan(server, 'retained', { sessionId: id })
    const expectUnavailable = async (path: string) => {
      const reply = await server.request('DELETE', path, { bearer })
      assertEquals(reply.status, 503, why(reply))
      assert(!reply.text.includes(server.scansDir), 'no filesystem path in the response')
      assert(await exists(`${scan}.glb`), 'the model remains')
      assert(await exists(`${server.sessionsDir}/${id}/kf-00000.jpg`), 'the frames remain')
    }
    // A directory at the expected file path gives a real read failure even for privileged test runners.
    await fs.rename(session, `${session}.saved`)
    await fs.mkdir(session)
    await expectUnavailable(`/sessions/${id}?withScans=1`)
    await expectUnavailable('/scans/retained.glb')
    // Without an explicit link, a walk could still name this scan in its glbFilename.
    await fs.writeFile(`${scan}.json`, '{}')
    await expectUnavailable('/scans/retained.glb')
    await fs.rmdir(session)
    await fs.rename(`${session}.saved`, session)
    await fs.rm(`${scan}.json`)
    await fs.mkdir(`${scan}.json`)
    await expectUnavailable('/scans/retained.glb')
    await fs.rmdir(`${scan}.json`)
    await fs.writeFile(`${scan}.json`, '{"owner":')
    await expectUnavailable('/scans/retained.glb')
    // A valid legacy record with no owner remains accessible.
    await fs.writeFile(`${scan}.json`, '{}')
    const deleted = await server.request('DELETE', '/scans/retained.glb', { bearer })
    assertEquals(deleted.status, 200, why(deleted))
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

test('sign-in on: a job on a scan is its owner\'s to start, whatever the Place lets the account or a link do', async () => {
  const server = await startServer(SIGN_IN_TWO_ACCOUNTS)
  const why = (reply: Reply) => `${reply.status} ${reply.text}\n${server.log()}`
  try {
    const a = await companionSession()
    const b = await companionSession(OTHER)
    const scanA = await listedScan(server, 'scan-a', ownerA, b)
    const scanB = await listedScan(server, 'scan-b', ownerB, b)
    const unowned = await listedScan(server, 'unowned', null, b)
    const { editor } = await defaultWorldTokens(server)
    const jobs = async () => (await server.get('/worlds/default/jobs', { bearer: a })).json<Array<{ type: string; scanId?: string }>>()
    const before = (await jobs()).length

    // B is an editor of every Place, and the Place's editor link is anyone's who holds it. Neither starts work on A's scan.
    // Nor does A, the server's owner, on B's: no account reaches past a scan's owner, as for deleting it.
    for (const [scanId, opts, who] of [
      [scanA, { bearer: b }, 'B'],
      [scanA, { token: editor }, 'the editor link'],
      [scanB, { bearer: a }, 'A, the server\'s owner'],
    ] as const) {
      for (const type of ['memory-push', 'semantic-pass', 'extract-layers']) {
        const refused = await server.post('/worlds/default/jobs', { type, scanId }, opts)
        assertEquals([refused.status, refused.json<{ error: string }>().error], [403, 'Only the owner of this scan can start a job on it.'], `${who}, ${type}: ${why(refused)}`)
        assert(!refused.text.includes('@'), 'the refusal does not say whose it is')
      }
    }
    assertEquals((await jobs()).length, before, 'no job was stored')
    const optimized = await server.post('/scans/scan-a.glb/optimize', {}, { bearer: b })
    assertEquals([optimized.status, optimized.json<{ error: string }>().error], [403, 'Only the owner of this scan can start a job on it.'], why(optimized))
    assertEquals((await server.post('/scans/scan-a.glb/optimize', {}, { bearer: a })).status, 202)

    // Each owner starts work on its own scan, and every account on a scan that records no owner. A whole-world job sent
    // with another account's scan selected is not work on that scan.
    for (const [scanId, bearer, type] of [
      [scanA, a, 'semantic-pass'],
      [scanB, b, 'extract-layers'],
      [unowned, b, 'semantic-pass'],
      [scanA, b, 'export-world'],
    ] as const) {
      const queued = await server.post('/worlds/default/jobs', { type, scanId }, { bearer })
      assertEquals(queued.status, 202, `${type} on ${scanId}: ${why(queued)}`)
    }
  } finally {
    await server.stop()
  }
})

test('sign-in on: a walk\'s clock offset in a take is reported by the walk\'s owner alone', async () => {
  const server = await startServer(SIGN_IN_TWO_ACCOUNTS)
  const why = (reply: Reply) => `${reply.status} ${reply.text}\n${server.log()}`
  try {
    const a = await companionSession()
    const b = await companionSession(OTHER)
    const take = 'take-owners'
    const walkA = await openTakeWalk(server, take, 'client-a', a)
    const walkB = await openTakeWalk(server, take, 'client-b', b)
    const sync = (clientId: string, offsetMs: number, sampleCount: number, bearer: string) =>
      server.post(`/takes/${take}/sync`, { clientId, offsetMs, sampleCount }, { bearer })

    const own = await sync('client-a', 10, 8, a)
    assertEquals(own.status, 200, why(own))
    // Each member of the take sees the others' phone ids, as GET /takes/:takeId lists them. That names no walk of B's.
    const roster = await server.get(`/takes/${take}`, { bearer: b })
    assertEquals(roster.json<{ sessions: Array<{ clientId: string }> }>().sessions.map((s) => s.clientId).sort(), ['client-a', 'client-b'])

    for (const [clientId, bearer, who] of [['client-a', b, 'B'], ['client-b', a, 'A, the server\'s owner']] as const) {
      const refused = await sync(clientId, 5000, 1, bearer)
      assertEquals([refused.status, refused.json<{ error: string }>().error], [403, 'Only the owner of this walk can report its clock offset.'], `${who}: ${why(refused)}`)
    }
    assertEquals(await syncOffsetOf(server, walkA), { offsetMs: 10, sampleCount: 8 }, 'A\'s walk keeps its own offset')
    assertEquals(await syncOffsetOf(server, walkB), undefined, 'and B\'s has none from A')

    const theirs = await sync('client-b', 12, 6, b)
    assertEquals([theirs.status, theirs.json<{ reportedCount: number }>().reportedCount], [200, 2], why(theirs))
    assertEquals(await syncOffsetOf(server, walkB), { offsetMs: 12, sampleCount: 6 })
  } finally {
    await server.stop()
  }
})

/** A Place `bearer`'s account makes, with its world built by a first read. Its id is the time it was made, so wait between two. */
async function placeMadeBy(server: RunningServer, name: string, bearer: string): Promise<string> {
  const made = await server.post('/projects', { name }, { bearer })
  assertEquals(made.status, 201, `${made.status} ${made.text}\n${server.log()}`)
  const projectId = made.json<{ projectId: string }>().projectId
  assertEquals((await server.get(`/worlds/project-${projectId}`, { bearer })).status, 200, 'the Place\'s world is built on first read')
  return projectId
}

test('sign-in on: only the server\'s owner deletes a Place, which keeps its notes when another account asks', async () => {
  const server = await startServer(SIGN_IN_TWO_ACCOUNTS)
  const why = (reply: Reply) => `${reply.status} ${reply.text}\n${server.log()}`
  const OWNER_ONLY = [403, 'Only the owner of this place can delete it.']
  const answer = (reply: Reply) => [reply.status, reply.json<{ error?: string }>().error]
  const registry = () => fs.readFile(server.projectsFile, 'utf8')
  try {
    const a = await companionSession()
    const b = await companionSession(OTHER)
    // Places record no maker, so a Place B made is the server's owner's too: GET /projects tells each account so.
    const kitchen = await placeMadeBy(server, 'Kitchen', a)
    const note = await server.post(`/worlds/project-${kitchen}/comments`, { body: 'Spare key is in the blue box' }, { bearer: a })
    assertEquals(note.status, 201, why(note))
    await new Promise((resolve) => setTimeout(resolve, 5))
    const shed = await placeMadeBy(server, 'Shed', b)
    const accessOf = async (bearer: string) => (await server.get('/projects', { bearer })).json<Array<{ projectId: string; access?: { owned: boolean } }>>()
      .filter((place) => place.projectId === kitchen || place.projectId === shed).map((place) => place.access?.owned)
    assertEquals(await accessOf(a), [true, true], 'the owner owns both')
    assertEquals(await accessOf(b), [false, false], 'B owns neither, Shed included')

    // B is refused for each, with the Place's owner link beside the session too. Nothing of either goes.
    const ownerLink = (await worldTokens(server, `project-${kitchen}`)).owner
    assert(ownerLink, 'the Place\'s world has an owner link')
    for (const [label, id, opts] of [['Kitchen', kitchen, { bearer: b }], ['Shed, which B made', shed, { bearer: b }], ['Kitchen with its owner link', kitchen, { bearer: b, token: ownerLink }]] as const) {
      const refused = await server.request('DELETE', `/projects/${id}`, opts)
      assertEquals(answer(refused), OWNER_ONLY, `${label}: ${why(refused)}`)
      assert((await registry()).includes(id), `${label}: the Place is kept`)
      assert(await exists(`${server.worldsDir}/project-${id}.json`), `${label}: its world is kept`)
    }
    const notes = await server.get(`/worlds/project-${kitchen}/comments`, { bearer: a })
    assertEquals(notes.json<Array<{ body: string }>>().map((one) => one.body), ['Spare key is in the blue box'], why(notes))

    // Asked before anything is counted: a Place that holds a scan is the same refusal for B, not the 409 that names the count.
    await fs.writeFile(`${server.scansDir}/kitchen-1.glb`, 'glb')
    await fs.writeFile(`${server.scansDir}/kitchen-1.json`, JSON.stringify({ projectId: kitchen }))
    assertEquals(answer(await server.request('DELETE', `/projects/${kitchen}`, { bearer: b })), OWNER_ONLY)
    const kept = await server.request('DELETE', `/projects/${kitchen}`, { bearer: a })
    assertEquals([kept.status, kept.json<{ scanCount?: number }>().scanCount], [409, 1], why(kept))
    // No session is the guard's 401, as before.
    assertEquals((await server.request('DELETE', `/projects/${shed}`)).status, 401)

    // The owner deletes both once Kitchen is empty, the Place another account made included.
    await fs.rm(`${server.scansDir}/kitchen-1.glb`)
    await fs.rm(`${server.scansDir}/kitchen-1.json`)
    for (const id of [kitchen, shed]) {
      const deleted = await server.request('DELETE', `/projects/${id}`, { bearer: a })
      assertEquals([deleted.status, deleted.json<{ worldsRemoved: number }>().worldsRemoved], [200, 1], why(deleted))
      assertFalse((await registry()).includes(id), 'the owner deleted it')
    }
  } finally {
    await server.stop()
  }
})

test('sign-in on: only the server\'s owner merges Places; another account\'s merge keeps both and their notes', async () => {
  const server = await startServer(SIGN_IN_TWO_ACCOUNTS)
  const why = (reply: Reply) => `${reply.status} ${reply.text}\n${server.log()}`
  const OWNER_ONLY = [403, 'Only the owner of these places can merge them.']
  const answer = (reply: Reply) => [reply.status, reply.json<{ error?: string }>().error]
  const registry = () => fs.readFile(server.projectsFile, 'utf8')
  const merge = (into: string, from: string, opts: RequestOptions) => server.request('POST', `/projects/${into}/merge`, { ...opts, json: { sourceProjectId: from } })
  const notesOf = async (id: string, bearer: string) => (await server.get(`/worlds/project-${id}/comments`, { bearer })).json<Array<{ body: string }>>().map((one) => one.body)
  try {
    const a = await companionSession()
    const b = await companionSession(OTHER)
    const garage = await placeMadeBy(server, 'Garage', a)
    const note = await server.post(`/worlds/project-${garage}/comments`, { body: 'Ladder is behind the door' }, { bearer: a })
    assertEquals(note.status, 201, why(note))
    await new Promise((resolve) => setTimeout(resolve, 5))
    const attic = await placeMadeBy(server, 'Attic', b)

    // B is refused whichever way round, with the source's owner link beside the session too. Nothing of either goes.
    const ownerLink = (await worldTokens(server, `project-${garage}`)).owner
    assert(ownerLink, 'the Place\'s world has an owner link')
    const asked: Array<[label: string, into: string, from: string, opts: RequestOptions]> = [
      ['Garage into Attic, which B made', attic, garage, { bearer: b }],
      ['Attic into Garage', garage, attic, { bearer: b }],
      ['Garage into Attic with Garage\'s owner link', attic, garage, { bearer: b, token: ownerLink }],
    ]
    for (const [label, into, from, opts] of asked) {
      const refused = await merge(into, from, opts)
      assertEquals(answer(refused), OWNER_ONLY, `${label}: ${why(refused)}`)
      for (const id of [garage, attic]) {
        assert((await registry()).includes(id), `${label}: both Places are kept`)
        assert(await exists(`${server.worldsDir}/project-${id}.json`), `${label}: and both worlds`)
      }
    }
    assertEquals(await notesOf(garage, a), ['Ladder is behind the door'], 'Garage keeps its note')
    assertEquals(await notesOf(attic, a), [], 'and Attic was given none')
    // No session is the guard's 401, as before.
    assertEquals((await merge(attic, garage, {})).status, 401)

    // The owner merges Garage into the Place B made: Garage goes, with its world (PRIVACY.md).
    const merged = await merge(attic, garage, { bearer: a })
    assertEquals(merged.status, 200, why(merged))
    assertFalse((await registry()).includes(garage), 'the owner merged Garage away')
    assert((await registry()).includes(attic), 'into Attic, which is kept')
  } finally {
    await server.stop()
  }
})

test('sign-in on: an upload cannot name another account\'s walk; deleting a scan that does leaves the walk', async () => {
  const server = await startServer(SIGN_IN_TWO_ACCOUNTS)
  const why = (reply: Reply) => `${reply.status} ${reply.text}\n${server.log()}`
  try {
    const a = await companionSession()
    const b = await companionSession(OTHER)
    const walk = await openWalk(server, a)
    const before = await glbsIn(server)
    const refused = await uploadScan(server, { sessionId: walk, name: 'Not mine' }, b)
    assertEquals([refused.status, refused.json<{ error: string }>().error], [403, 'Only the owner of this walk can add a scan to it.'], why(refused))
    assertEquals(await glbsIn(server), before, 'nothing is stored')
    const own = await uploadScan(server, { sessionId: walk, name: 'Mine' }, a)
    assertEquals(own.status, 200, why(own))
    // A summary would go when the walk is deleted, with whatever its writer put in it.
    const summary = await uploadSummary(server, walk, b)
    assertEquals([summary.status, summary.json<{ error: string }>().error], [403, 'Only the owner of this walk can add a summary to it.'], why(summary))
    assertEquals(await summariesOf(server, walk), [], 'no summary is stored')
    const ownSummary = await uploadSummary(server, walk, a)
    assertEquals([ownSummary.status, ownSummary.json<{ sessionId: string }>().sessionId], [200, walk], why(ownSummary))

    // A scan stored before uploads were checked, naming another walk of A's that no scan of A's names. B deletes it.
    // A's frames stay.
    const named = await openWalk(server, a)
    await writeScan(server, 'theirs', { sessionId: named, owner: ownerB })
    const deleted = await server.request('DELETE', '/scans/theirs.glb', { bearer: b })
    assertEquals(deleted.status, 200, why(deleted))
    assertEquals(deleted.json<{ keyframes: { sessions: number } }>().keyframes.sessions, 0, 'no walk went with it')
    assert(await exists(`${server.sessionsDir}/${named}/kf-00000.jpg`), 'A\'s frames stay')
    assertEquals((await server.get(`/sessions/${named}`, { bearer: a })).status, 200)
  } finally {
    await server.stop()
  }
})

test('sign-in on: the walk check reads as much metadata as the upload does, and longer metadata names no walk', async () => {
  const server = await startServer(SIGN_IN_TWO_ACCOUNTS)
  const why = (reply: Reply) => `${reply.status} ${reply.text}\n${server.log()}`
  try {
    const a = await companionSession()
    const b = await companionSession(OTHER)
    const walk = await openWalk(server, a)
    const padded = (chars: number) => {
      const head = `{"sessionId":"${walk}","pad":"`
      const text = head + 'x'.repeat(chars - head.length - 2) + '"}'
      assertEquals(text.length, chars)
      return text
    }
    // At the limit the metadata is read, as the upload reads it, and names A's walk: refused.
    const atLimit = await uploadScan(server, padded(MAX_CHECKED_METADATA_CHARS), b)
    assertEquals([atLimit.status, atLimit.json<{ error: string }>().error], [403, 'Only the owner of this walk can add a scan to it.'], why(atLimit))
    // One character more and the upload reads none of it (patch_validate.ts sanitiseUploadMetadata): the scan is stored with
    // a sidecar of the server's own that names no walk, so there is nothing for the check to refuse.
    const before = await glbsIn(server)
    const over = await uploadScan(server, padded(MAX_CHECKED_METADATA_CHARS + 1), b)
    assertEquals(over.status, 200, why(over))
    const [stored] = (await glbsIn(server)).filter((name) => !before.includes(name))
    assert(stored, 'the scan is stored')
    const sidecar = JSON.parse(await fs.readFile(`${server.scansDir}/${stored.replace(/\.glb$/, '.json')}`, 'utf8')) as Record<string, unknown>
    assertEquals([sidecar['sessionId'], sidecar['owner']], [undefined, ownerB], 'B\'s scan, of no walk')
    const deleted = await server.request('DELETE', `/scans/${stored}`, { bearer: b })
    assertEquals([deleted.status, deleted.json<{ keyframes: { sessions: number } }>().keyframes.sessions], [200, 0], why(deleted))
    assert(await exists(`${server.sessionsDir}/${walk}/kf-00000.jpg`), 'A\'s frames stay')
  } finally {
    await server.stop()
  }
})

test('sign-in on: a scan stored naming another account\'s walk opens none of its frames to a Place or a job', async () => {
  const server = await startServer(SIGN_IN_TWO_ACCOUNTS)
  const why = (reply: Reply) => `${reply.status} ${reply.text}\n${server.log()}`
  try {
    const a = await companionSession()
    const b = await companionSession(OTHER)
    const walk = await openWalk(server, a)
    const photo = `/sessions/${walk}/keyframes/kf-00000.jpg`
    // B's upload, stored before uploads were checked, naming A's walk. Big enough to be a scan of the default world.
    await fs.writeFile(`${server.scansDir}/theirs.glb`, new Uint8Array(600))
    await fs.writeFile(`${server.scansDir}/theirs.json`, JSON.stringify({ sessionId: walk, owner: ownerB }))

    type Row = { scanId: string; filename: string; sessionId: string | null; frameSetUrl?: string }
    const rowOf = async (filename: string): Promise<Row> => {
      const read = await server.get('/worlds/default', { bearer: b })
      assertEquals(read.status, 200, why(read))
      const row = read.json<{ scans: Row[] }>().scans.find((scan) => scan.filename === filename)
      assert(row, `${filename} is a scan of the default world: ${read.text}`)
      return row
    }
    const row = await rowOf('theirs.glb')
    assertEquals([row.sessionId, row.frameSetUrl], [null, undefined], 'the Place does not tie the scan to the walk')
    const tokens = await worldTokens(server, 'default')
    const frames = await server.get(`/worlds/default/frames/${row.scanId}`, { token: tokens['viewer'] })
    assertEquals([frames.status, frames.json<{ total: number }>().total], [200, 0], why(frames))

    // A world file written before the check and not read since still names the walk. The Place's link opens no photo of it.
    const file = `${server.worldsDir}/default.json`
    const stored = JSON.parse(await fs.readFile(file, 'utf8')) as { scans: Row[] }
    stored.scans = stored.scans.map((scan) => scan.filename === 'theirs.glb'
      ? { ...scan, sessionId: walk, frameSetUrl: `/worlds/default/frames/${scan.scanId}` }
      : scan)
    await fs.writeFile(file, JSON.stringify(stored))
    const refused = await server.get(photo, { token: tokens['viewer'] })
    assertEquals(refused.status, 403, why(refused))

    // A job on the scan finds no frames of its own, as for a scan made with none.
    const queued = await server.post('/worlds/default/jobs', { type: 'depth-reconstruct', scanId: row.scanId }, { bearer: b })
    assertEquals(queued.status, 202, why(queued))
    const job = await waitForJob(server, 'default', queued.json<{ jobId: string }>().jobId, { bearer: b })
    assertEquals(job.status, 'failed', JSON.stringify(job))
    assert(job.error?.includes('the server has none for this scan'), JSON.stringify(job))
    assertEquals((await rowOf('theirs.glb')).sessionId, null, 'nor once the world is read again')

    // A scan of the walk's own account opens them.
    await fs.writeFile(`${server.scansDir}/mine.glb`, new Uint8Array(600))
    await fs.writeFile(`${server.scansDir}/mine.json`, JSON.stringify({ sessionId: walk, owner: ownerA }))
    assertEquals((await rowOf('mine.glb')).sessionId, walk)
    const opened = await server.get(photo, { token: tokens['viewer'] })
    assertEquals(opened.status, 200, why(opened))
  } finally {
    await server.stop()
  }
})

test('sign-in on: finalize leaves out a name of another account\'s scan; a walk finalized against one stays when it goes', async () => {
  const server = await startServer(SIGN_IN_TWO_ACCOUNTS)
  const why = (reply: Reply) => `${reply.status} ${reply.text}\n${server.log()}`
  try {
    const a = await companionSession()
    const b = await companionSession(OTHER)
    await writeScan(server, 'scan-a', { name: 'A\'s upload', owner: ownerA })
    // Finalized all the same: the phone sends a finalize refused with 403 again after every sign-in.
    for (const field of ['glbFilename', 'followsGlbFilename']) {
      const walk = await openWalk(server, b)
      const finalized = await server.post(`/sessions/${walk}/finalize`, { [field]: 'scan-a.glb' }, { bearer: b })
      assertEquals(finalized.status, 200, `${field}: ${why(finalized)}`)
      const stored = await record(server, walk)
      assert(typeof stored['finalizedAt'] === 'string', `${field}: the walk is finalized`)
      assertEquals([stored['glbFilename'] ?? null, stored['followsGlbFilename'] ?? null], [null, null], `${field}: without A's scan`)
    }
    const walkB = await openWalk(server, b)

    // A walk finalized against A's scan before finalize was checked: A deletes the scan. B's frames stay.
    await fs.writeFile(`${server.sessionsDir}/${walkB}/session.json`, JSON.stringify({ ...await record(server, walkB), glbFilename: 'scan-a.glb' }))
    const deleted = await server.request('DELETE', '/scans/scan-a.glb', { bearer: a })
    assertEquals(deleted.status, 200, why(deleted))
    assert(await exists(`${server.sessionsDir}/${walkB}/kf-00000.jpg`), 'B\'s frames stay')
    // Asked again, the scan is gone: a 404, which a client withdrawing it takes as done. B's walk still stays.
    const again = await server.request('DELETE', '/scans/scan-a.glb', { bearer: a })
    assertEquals(again.status, 404, why(again))
    assert(await exists(`${server.sessionsDir}/${walkB}/kf-00000.jpg`), 'B\'s frames stay when it is asked again')

    // The scan's own account links its walk to it, as the phone does after its upload.
    await writeScan(server, 'scan-a2', { name: 'A\'s next upload', owner: ownerA })
    const walkA = await openWalk(server, a)
    const linked = await server.post(`/sessions/${walkA}/finalize`, { glbFilename: 'scan-a2.glb' }, { bearer: a })
    assertEquals(linked.status, 200, why(linked))
    assertEquals((await record(server, walkA))['glbFilename'], 'scan-a2.glb')
  } finally {
    await server.stop()
  }
})

test('sign-in on: a scan that records no account takes no walk another account made with it', async () => {
  const server = await startServer(SIGN_IN_TWO_ACCOUNTS)
  const why = (reply: Reply) => `${reply.status} ${reply.text}\n${server.log()}`
  try {
    const a = await companionSession()
    const b = await companionSession(OTHER)
    // A scan from before accounts were recorded, which A's walk follows (a link stored before finalize was checked).
    await writeScan(server, 'legacy', { name: 'From before owners' })
    const walk = await openWalk(server, a)
    await fs.writeFile(`${server.sessionsDir}/${walk}/session.json`, JSON.stringify({ ...await record(server, walk), followsGlbFilename: 'legacy.glb' }))
    // Any allowlisted account deletes the scan. A's walk is not B's to delete with it.
    const deleted = await server.request('DELETE', '/scans/legacy.glb', { bearer: b })
    assertEquals(deleted.status, 200, why(deleted))
    assertEquals(deleted.json<{ keyframes: { sessions: number } }>().keyframes.sessions, 0, 'no walk went with it')
    assert(await exists(`${server.sessionsDir}/${walk}/kf-00000.jpg`), 'A\'s frames stay')

    // A's model with no sidecar owner, made from A's walk, which a walk of B's follows: A deletes it, B's walk stays.
    const walkA = await openWalk(server, a)
    const walkB = await openWalk(server, b)
    await writeScan(server, 'model-a', { sessionId: walkA })
    await fs.writeFile(`${server.sessionsDir}/${walkB}/session.json`, JSON.stringify({ ...await record(server, walkB), followsGlbFilename: 'model-a.glb' }))
    const model = await server.request('DELETE', '/scans/model-a.glb', { bearer: a })
    assertEquals(model.status, 200, why(model))
    assertEquals(await exists(`${server.sessionsDir}/${walkA}`), false, 'A\'s walk went with its model')
    assert(await exists(`${server.sessionsDir}/${walkB}/kf-00000.jpg`), 'B\'s frames stay')
  } finally {
    await server.stop()
  }
})

test('sign-in on: a scan reads its own walk when another account\'s walk was finalized naming it too', async () => {
  const server = await startServer(SIGN_IN_TWO_ACCOUNTS)
  const why = (reply: Reply) => `${reply.status} ${reply.text}\n${server.log()}`
  try {
    const a = await companionSession()
    const b = await companionSession(OTHER)
    await fs.writeFile(`${server.scansDir}/mine.glb`, new Uint8Array(600))
    await fs.writeFile(`${server.scansDir}/mine.json`, JSON.stringify({ owner: ownerA }))
    // Which of the two the sessions folder lists first is up to the disk: the answer is A's walk either way.
    const walkB = await openWalk(server, b)
    const walkA = await openWalk(server, a)
    for (const id of [walkB, walkA]) {
      await fs.writeFile(`${server.sessionsDir}/${id}/session.json`, JSON.stringify({ ...await record(server, id), glbFilename: 'mine.glb' }))
    }
    const read = await server.get('/worlds/default', { bearer: a })
    assertEquals(read.status, 200, why(read))
    const row = read.json<{ scans: Array<{ filename: string; sessionId: string | null }> }>().scans.find((scan) => scan.filename === 'mine.glb')
    assertEquals(row?.sessionId, walkA, read.text)
  } finally {
    await server.stop()
  }
})

// WORLD_STRICT_AUTH=1 alone does not name an account. It still requires the appropriate editor role for scan deletion.
for (const [mode, env] of [['sign-in off', {}], ['WORLD_STRICT_AUTH=1 alone', { WORLD_STRICT_AUTH: '1' }]] as const) {
  test(`${mode}: deletes and walk changes are as they were, also for a record that names an owner`, async () => {
    const server = await startServer(env)
    const why = (reply: Reply) => `${reply.status} ${reply.text}\n${server.log()}`
    try {
      // Owners recorded while sign-in was on, before it was switched off.
      const id = await openWalk(server)
      await fs.writeFile(`${server.sessionsDir}/${id}/session.json`, JSON.stringify({ ...await record(server, id), owner: ownerA }))
      await writeScan(server, 'uploaded-a', { owner: ownerA })
      await writeScan(server, 'withdrawn-a', { sessionId: id, owner: ownerB })

      assertEquals((await server.post(`/sessions/${id}/known-distances`, MEASURED)).status, 200)
      assertEquals((await server.post(`/sessions/${id}/station-capture`, {})).status, 422)
      const editor = 'WORLD_STRICT_AUTH' in env ? { token: (await defaultWorldTokens(server)).editor } : {}
      if ('WORLD_STRICT_AUTH' in env) {
        assertEquals((await server.request('DELETE', '/scans/uploaded-a.glb')).status, 401)
        assertEquals((await server.request('DELETE', '/scans?confirm=delete-all')).status, 401)
      }
      const scan = await server.request('DELETE', '/scans/uploaded-a.glb', editor)
      assertEquals(scan.status, 200, why(scan))
      const walk = await server.request('DELETE', `/sessions/${id}?withScans=1`, editor)
      assertEquals(walk.status, 200, why(walk))
      assertEquals(walk.json<{ scans: unknown }>().scans, [{ filename: 'withdrawn-a.glb', status: 200 }])
      await writeScan(server, 'left', { owner: ownerB })
      const cleared = await server.request('DELETE', '/scans?confirm=delete-all', editor)
      assertEquals(cleared.status, 200, why(cleared))
      assertEquals(await exists(`${server.scansDir}/left.glb`), false)

      // After the delete-all, which a scan still being optimized would hold up: an upload names a walk that records an
      // owner. A finalize names a scan that does and keeps the name.
      const other = await openWalk(server)
      await fs.writeFile(`${server.sessionsDir}/${other}/session.json`, JSON.stringify({ ...await record(server, other), owner: ownerB }))
      const named = await uploadScan(server, { sessionId: other })
      assertEquals(named.status, 200, why(named))
      const summary = await uploadSummary(server, other)
      assertEquals([summary.status, summary.json<{ sessionId: string }>().sessionId], [200, other], why(summary))
      await writeScan(server, 'scan-b', { owner: ownerB })
      const mine = await openWalk(server)
      const finalized = await server.post(`/sessions/${mine}/finalize`, { glbFilename: 'scan-b.glb' })
      assertEquals(finalized.status, 200, why(finalized))
      assertEquals((await record(server, mine))['glbFilename'], 'scan-b.glb')
      // A job on a scan and a take's clock report, for records that name an owner, by a request that names no account.
      // Last, as a job it starts would hold up the delete-all above.
      await fs.writeFile(`${server.scansDir}/listed-a.glb`, new Uint8Array(600))
      await fs.writeFile(`${server.scansDir}/listed-a.json`, JSON.stringify({ owner: ownerA }))
      const row = (await server.get('/worlds/default', editor)).json<{ scans: Array<{ scanId: string; filename: string }> }>()
        .scans.find((scan) => scan.filename === 'listed-a.glb')
      assert(row, 'listed-a is a scan of the default world')
      const queued = await server.post('/worlds/default/jobs', { type: 'semantic-pass', scanId: row.scanId }, editor)
      assertEquals(queued.status, 202, why(queued))
      const timed = await openTakeWalk(server, 'take-open', 'client-open')
      await fs.writeFile(`${server.sessionsDir}/${timed}/session.json`, JSON.stringify({ ...await record(server, timed), owner: ownerA }))
      const reported = await server.post('/takes/take-open/sync', { clientId: 'client-open', offsetMs: 4, sampleCount: 3 })
      assertEquals(reported.status, 200, why(reported))
      assertEquals(await syncOffsetOf(server, timed), { offsetMs: 4, sampleCount: 3 })
    } finally {
      await server.stop()
    }
  })
}
