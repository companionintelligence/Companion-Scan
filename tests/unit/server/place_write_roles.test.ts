/**
 * The six Place and scan writes outside /worlds/<slug> ask for an editor of the world they change, as the world's own routes
 * do (server/main.ts worldEditorDenial and scanWorldsDenial), over HTTP against the real server (server_core_harness.ts):
 *
 *     PUT    /projects/:id                       the Place's world, `project-<id>`
 *     PATCH  /projects/:id/scans/:scanId         the Place's world and the world each scan it moves is filed in now
 *     PUT    /projects/:id/georeference          the Place's world
 *     DELETE /projects/:id/georeference          the Place's world
 *     DELETE /scans/:filename                    the scan's world: its Place's, else `default`
 *     DELETE /projects/:id                       the Place's world
 *
 * Before, each answered 200 to a viewer's share link and, with WORLD_STRICT_AUTH=1, to a request with no credential at all.
 * A withdrawal that takes the scans made from a session's frames (`DELETE /sessions/:id?withScans=1`) asks what
 * `DELETE /scans/:filename` asks of each of them, so it is no way around it: it deletes the frames, then keeps and lists in
 * a 422 each scan the caller may not delete. Nor is a merge (`POST /projects/:id/merge`), which moves a Place's scans and
 * removes it: it asks for an editor of both Places. Nor is the bulk delete (`DELETE /scans?confirm=delete-all`): it asks
 * for an editor of the world of every stored scan.
 *
 *  - Sign-in off, no strict switch: a viewer, commenter or scanner token of the world is a 403 and changes nothing; an editor
 *    token is let in. A request with no token is still the open install's editor (server/world/world_access.ts).
 *  - A token of another world is no member's: an editor of one Place cannot rename another, delete its scans or take them.
 *  - WORLD_STRICT_AUTH=1: a request with no token is a 401 as well.
 *  - Sign-in on: the session guard answers 401 to a request with no session. A signed-in account is let in with or without
 *    a link's token.
 */
import { assert, assertEquals, assertFalse } from './assert.ts'
import {
  companionSession,
  defaultWorldTokens,
  filesUnder,
  type Reply,
  type RequestOptions,
  type RunningServer,
  SIGN_IN_ON,
  startServer,
  worldTokens,
} from './server_core_harness.ts'
import { scanIdFor } from '../../../server/scan_id.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

const GEOREFERENCE = {
  origin: { lat: 51.5007, lng: -0.1246, altitudeM: null, accuracyM: 3.5 },
  heightDatum: 'unknown',
  bearingDeg: 30,
  bearingAccuracyDeg: 1,
  convention: 2,
  datum: 'WGS84',
  source: 'map-click',
  registeredAt: '2026-12-21T10:00:00.000Z',
  confirmedAt: '2026-12-21T10:00:00.000Z',
  anchorRef: null,
}

interface PlaceFixture {
  projectId: string
  /** The Place as POST /projects answered it, which a rename sends back whole. */
  record: Record<string, unknown>
  slug: string
  /** The Place's first area, which a scan is moved under. */
  areaId: string
  /** The member tokens of the Place's world, by role. */
  tokens: Record<string, string>
}

/** Makes a Place as the apps do and puts `scans` in it as an upload leaves them. Reading its world builds it. */
async function makePlace(server: RunningServer, name: string, scans: string[], who: RequestOptions = {}): Promise<PlaceFixture> {
  // Place ids are `proj-<ms>`: two made in the same millisecond would be one.
  await new Promise((resolve) => setTimeout(resolve, 5))
  const made = await server.post('/projects', { name }, who)
  assertEquals(made.status, 201, `create ${name}\n${server.log()}`)
  const place = made.json<{ projectId: string; areas: Array<{ areaId: string }> } & Record<string, unknown>>()
  for (const filename of scans) await putScan(server, filename, place.projectId)
  const slug = `project-${place.projectId}`
  assertEquals((await server.get(`/worlds/${slug}`)).status, 200, `the world of ${name} is built on first read\n${server.log()}`)
  return { projectId: place.projectId, record: place, slug, areaId: place.areas[0]!.areaId, tokens: await worldTokens(server, slug) }
}

/** A stored scan filed under `projectId` (or under no Place) and made from the capture session `sessionId` when given. */
async function putScan(server: RunningServer, filename: string, projectId: string | null, sessionId?: string): Promise<void> {
  await fs.writeFile(`${server.scansDir}/${filename}`, 'glb')
  const meta = { ...(projectId ? { projectId } : {}), ...(sessionId ? { sessionId } : {}) }
  await fs.writeFile(`${server.scansDir}/${filename.replace(/\.glb$/, '.json')}`, JSON.stringify(meta))
}

/** What a write can change: the Places registry, the scan files and every sidecar. World files are left out: a read writes them. */
async function stored(server: RunningServer): Promise<string> {
  const files = (await filesUnder(server.scansDir)).filter((name) => !name.startsWith('sessions/'))
  const sidecars = await Promise.all(files.filter((name) => name.endsWith('.json')).map((name) => fs.readFile(`${server.scansDir}/${name}`, 'utf8')))
  return JSON.stringify({ registry: await fs.readFile(server.projectsFile, 'utf8').catch(() => null), files, sidecars })
}

interface Write {
  route: string
  send: (who: RequestOptions) => Promise<Reply>
  /** What the write answers when it is let in. */
  ok: number
}

/** The six writes on one Place holding `scan`, in an order where each leaves the next one something to do. */
function sixWrites(server: RunningServer, place: PlaceFixture, scan: string): Write[] {
  const id = place.projectId
  return [
    { route: 'PUT /projects/:id', ok: 200, send: (who) => server.request('PUT', `/projects/${id}`, { ...who, json: { ...place.record, name: 'Renamed' } }) },
    {
      route: 'PATCH /projects/:id/scans/:scanId',
      ok: 200,
      send: (who) => server.request('PATCH', `/projects/${id}/scans/${scanIdFor(scan)}`, { ...who, json: { areaId: place.areaId } }),
    },
    {
      route: 'PUT /projects/:id/georeference',
      ok: 200,
      send: (who) => server.request('PUT', `/projects/${id}/georeference`, { ...who, json: { georeference: GEOREFERENCE, expectedVersion: 0 } }),
    },
    { route: 'DELETE /projects/:id/georeference', ok: 200, send: (who) => server.request('DELETE', `/projects/${id}/georeference?expectedVersion=1`, who) },
    { route: 'DELETE /scans/:filename', ok: 200, send: (who) => server.request('DELETE', `/scans/${scan}`, who) },
    { route: 'DELETE /projects/:id', ok: 200, send: (who) => server.request('DELETE', `/projects/${id}`, who) },
  ]
}

/**
 * Each write in turn: every refused credential first, each answered `status` with nothing stored changed, then `allowed`,
 * which the write lets in.
 */
async function eachWrite(
  server: RunningServer,
  writes: Write[],
  refused: Array<[label: string, who: RequestOptions, status: number]>,
  allowed: RequestOptions,
): Promise<void> {
  for (const write of writes) {
    for (const [label, who, status] of refused) {
      const before = await stored(server)
      const reply = await write.send(who)
      assertEquals(reply.status, status, `${write.route}, ${label}: ${reply.text}\n${server.log()}`)
      assertEquals(await stored(server), before, `${write.route}, ${label}: the refused write changed nothing`)
    }
    const reply = await write.send(allowed)
    assertEquals(reply.status, write.ok, `${write.route}, let in: ${reply.text}\n${server.log()}`)
  }
}

test('sign-in off: a viewer, commenter or scanner token of the Place is refused each of the six writes and an editor token is let in', async () => {
  const server = await startServer()
  try {
    const place = await makePlace(server, 'Kitchen', ['kitchen-1.glb'])
    const { viewer, commenter, scanner, editor } = place.tokens
    await eachWrite(server, sixWrites(server, place, 'kitchen-1.glb'), [
      ['a viewer token', { token: viewer }, 403],
      ['a commenter token', { token: commenter }, 403],
      ['a scanner token as Bearer', { bearer: scanner }, 403],
      ['a token of no world', { token: 'not-a-token-of-any-world' }, 403],
    ], { token: editor })
    assertFalse((await fs.readFile(server.projectsFile, 'utf8')).includes(place.projectId), 'the editor deleted the Place')
  } finally {
    await server.stop()
  }
})

test('sign-in off: a request with no token is still the open install\'s editor on each of the six writes', async () => {
  const server = await startServer()
  try {
    const place = await makePlace(server, 'Hall', ['hall-1.glb'])
    await eachWrite(server, sixWrites(server, place, 'hall-1.glb'), [['a viewer token', { token: place.tokens.viewer }, 403]], {})
  } finally {
    await server.stop()
  }
})

test('sign-in off: a token of one Place opens nothing of another and a scan is moved only by an editor of both worlds', async () => {
  const server = await startServer()
  try {
    const a = await makePlace(server, 'Place A', ['a-1.glb'])
    const b = await makePlace(server, 'Place B', [])
    await putScan(server, 'unfiled.glb', null)
    const defaults = await defaultWorldTokens(server)
    const why = (what: string, reply: Reply) => `${what}: ${reply.text}\n${server.log()}`
    const before = await stored(server)

    const rename = await server.request('PUT', `/projects/${a.projectId}`, { token: b.tokens.editor, json: { ...a.record, name: 'Taken' } })
    assertEquals(rename.status, 403, why('B\'s editor renames A', rename))
    const take = await server.request('PATCH', `/projects/${b.projectId}/scans/${scanIdFor('a-1.glb')}`, { token: b.tokens.editor, json: {} })
    assertEquals(take.status, 403, why('B\'s editor takes A\'s scan into B', take))
    const give = await server.request('PATCH', `/projects/${b.projectId}/scans/${scanIdFor('a-1.glb')}`, { token: a.tokens.editor, json: {} })
    assertEquals(give.status, 403, why('A\'s editor files A\'s scan into B', give))
    const dropA = await server.request('DELETE', '/scans/a-1.glb', { token: b.tokens.editor })
    assertEquals(dropA.status, 403, why('B\'s editor deletes A\'s scan', dropA))
    // A scan filed under no Place is the default world's.
    const dropUnfiled = await server.request('DELETE', '/scans/unfiled.glb', { token: a.tokens.editor })
    assertEquals(dropUnfiled.status, 403, why('A\'s editor deletes a scan of the default world', dropUnfiled))
    const viewUnfiled = await server.request('DELETE', '/scans/unfiled.glb', { token: defaults.viewer })
    assertEquals(viewUnfiled.status, 403, why('the default world\'s viewer deletes its scan', viewUnfiled))
    const removeB = await server.request('DELETE', `/projects/${b.projectId}`, { token: a.tokens.editor })
    assertEquals(removeB.status, 403, why('A\'s editor deletes B', removeB))
    assertEquals(await stored(server), before, 'none of the refused writes changed anything')

    // The same moves by a caller that is an editor of both worlds: the open install's, with no token.
    const moved = await server.request('PATCH', `/projects/${b.projectId}/scans/${scanIdFor('a-1.glb')}`, { json: {} })
    assertEquals(moved.status, 200, why('no token moves A\'s scan into B', moved))
    assertEquals(JSON.parse(await fs.readFile(`${server.scansDir}/a-1.json`, 'utf8')).projectId, b.projectId, 'the scan is filed under B')
    const dropped = await server.request('DELETE', '/scans/unfiled.glb', { token: defaults.editor })
    assertEquals(dropped.status, 200, why('the default world\'s editor deletes its scan', dropped))
  } finally {
    await server.stop()
  }
})

test('WORLD_STRICT_AUTH=1, sign-in off: a request with no token is a 401 on each of the six writes and an editor token is let in', async () => {
  const server = await startServer({ WORLD_STRICT_AUTH: '1' })
  try {
    const place = await makePlace(server, 'Office', ['office-1.glb'])
    await eachWrite(server, sixWrites(server, place, 'office-1.glb'), [
      ['no token', {}, 401],
      ['a viewer token', { token: place.tokens.viewer }, 403],
    ], { token: place.tokens.editor })
  } finally {
    await server.stop()
  }
})

test('DELETE /sessions/:id?withScans=1 deletes the frames, then keeps and lists in a 422 each scan DELETE /scans/:filename would refuse', async () => {
  for (const strict of [true, false]) {
    const server = await startServer(strict ? { WORLD_STRICT_AUTH: '1' } : {})
    const mode = strict ? 'strict' : 'open'
    try {
      const place = await makePlace(server, 'Porch', [])
      const other = await makePlace(server, 'Shed', [])
      let captures = 0
      // A capture session with its frames plus a scan made from them, filed under the Place.
      const capture = async (): Promise<{ sessionId: string; filename: string }> => {
        const opened = await server.post('/sessions', {})
        assertEquals(opened.status, 201, `${opened.text}\n${server.log()}`)
        const sessionId = opened.json<{ sessionId: string }>().sessionId
        const filename = `porch-${++captures}.glb`
        await putScan(server, filename, place.projectId, sessionId)
        assert(await framesHeld(sessionId), 'the session holds its frames')
        return { sessionId, filename }
      }
      const framesHeld = async (sessionId: string) => (await filesUnder(server.sessionsDir)).some((name) => name.startsWith(`${sessionId}/`))
      const scanHeld = async (filename: string) => (await filesUnder(server.scansDir)).includes(filename)
      const withdraw = (sessionId: string, who: RequestOptions) => server.request('DELETE', `/sessions/${sessionId}?withScans=1`, who)

      // The phone and the headset send no world token. Where sign-in is off, a Hub shell's Companion session is a Bearer the
      // server cannot check.
      const refused: Array<[label: string, who: RequestOptions, status: number]> = [
        ...(strict ? [['no token', {}, 401] as [string, RequestOptions, number]] : []),
        ['an editor token of another Place', { token: other.tokens.editor }, 403],
        ['a token the server cannot check, as Bearer', { bearer: 'a-portal-session' }, 403],
        ['a viewer token', { token: place.tokens.viewer }, 403],
        ['a scanner token as Bearer', { bearer: place.tokens.scanner }, 403],
      ]
      for (const [label, who, status] of refused) {
        const { sessionId, filename } = await capture()
        const reply = await withdraw(sessionId, who)
        const why = `${mode}, ${label}: ${reply.text}\n${server.log()}`
        assertEquals(reply.status, 422, why)
        const body = reply.json<{ frames: string; scans: unknown; kept: Array<{ filename: string; status: number }>; error: string }>()
        assertEquals(body.frames, 'deleted', why)
        assertEquals(body.scans, [], why)
        assertEquals(body.kept.map((scan) => [scan.filename, scan.status]), [[filename, status]], why)
        assert(body.error.startsWith('The camera frames are deleted, but 1 scan made from them is kept'), why)
        assertFalse(await framesHeld(sessionId), `${mode}, ${label}: the frames are deleted`)
        assert(await scanHeld(filename), `${mode}, ${label}: the scan is kept`)
        // Asked again, the frames are gone and the scan is still refused: the app is told so, not that it may try again.
        const again = await withdraw(sessionId, who)
        assertEquals(again.status, 422, `${mode}, ${label}, asked again: ${again.text}\n${server.log()}`)
        assertEquals(again.json<{ frames: string }>().frames, 'gone')
      }

      const allowed: Array<[label: string, who: RequestOptions]> = strict
        ? [['the Place\'s editor', { token: place.tokens.editor }]]
        : [['no token', {}]]
      for (const [label, who] of allowed) {
        const { sessionId, filename } = await capture()
        const reply = await withdraw(sessionId, who)
        assertEquals(reply.status, 200, `${mode}, ${label}: ${reply.text}\n${server.log()}`)
        assertEquals(reply.json<{ scans: unknown }>().scans, [{ filename, status: 200 }])
        assertFalse(await framesHeld(sessionId), `${mode}, ${label}: the frames are deleted`)
        assertFalse(await scanHeld(filename), `${mode}, ${label}: the scan is deleted`)
      }
    } finally {
      await server.stop()
    }
  }
})

test('POST /projects/:id/merge asks for an editor of both Places, as a move and a Place\'s deletion do, before anything moves', async () => {
  for (const strict of [true, false]) {
    const server = await startServer(strict ? { WORLD_STRICT_AUTH: '1' } : {})
    try {
      const from = await makePlace(server, 'Attic', ['attic-1.glb'])
      const into = await makePlace(server, 'Loft', [])
      const merge = (who: RequestOptions) => server.request('POST', `/projects/${into.projectId}/merge`, { ...who, json: { sourceProjectId: from.projectId } })
      const refused: Array<[label: string, who: RequestOptions, status: number]> = [
        ...(strict ? [['no token', {}, 401] as [string, RequestOptions, number]] : []),
        ['an editor of the target alone', { token: into.tokens.editor }, 403],
        ['an editor of the source alone', { token: from.tokens.editor }, 403],
        ['a viewer of the source beside an editor of the target', { token: from.tokens.viewer, bearer: into.tokens.editor }, 403],
      ]
      for (const [label, who, status] of refused) {
        const before = await stored(server)
        const reply = await merge(who)
        assertEquals(reply.status, status, `${strict ? 'strict' : 'open'}, ${label}: ${reply.text}\n${server.log()}`)
        assertEquals(await stored(server), before, `${label}: nothing moved and both Places are kept`)
      }
      // An editor of each: the source's token in the query, the target's as Bearer.
      const reply = await merge({ token: from.tokens.editor, bearer: into.tokens.editor })
      assertEquals(reply.status, 200, `${strict ? 'strict' : 'open'}, an editor of both: ${reply.text}\n${server.log()}`)
      assertEquals(JSON.parse(await fs.readFile(`${server.scansDir}/attic-1.json`, 'utf8')).projectId, into.projectId, 'the scan is filed under the target')
      assertFalse((await fs.readFile(server.projectsFile, 'utf8')).includes(from.projectId), 'the source is gone')
    } finally {
      await server.stop()
    }
  }
})

test('DELETE /scans?confirm=delete-all asks what DELETE /scans/:filename asks of every stored scan, before it deletes anything', async () => {
  for (const strict of [true, false]) {
    const server = await startServer(strict ? { WORLD_STRICT_AUTH: '1' } : {})
    try {
      const place = await makePlace(server, 'Cellar', ['cellar-1.glb'])
      const other = await makePlace(server, 'Garage', ['garage-1.glb'])
      const clear = (who: RequestOptions) => server.request('DELETE', '/scans?confirm=delete-all', who)
      const refused: Array<[label: string, who: RequestOptions, status: number]> = [
        ...(strict ? [['no token', {}, 401] as [string, RequestOptions, number]] : []),
        ['a viewer token', { token: place.tokens.viewer }, 403],
        ['an editor of one of the two Places', { token: place.tokens.editor }, 403],
      ]
      for (const [label, who, status] of refused) {
        const before = await stored(server)
        const reply = await clear(who)
        assertEquals(reply.status, status, `${strict ? 'strict' : 'open'}, ${label}: ${reply.text}\n${server.log()}`)
        assertEquals(await stored(server), before, `${label}: every scan is kept`)
      }
      // An editor of each Place a scan is filed in: one token in the query, the other as Bearer.
      const reply = await clear({ token: place.tokens.editor, bearer: other.tokens.editor })
      assertEquals(reply.status, 200, `${strict ? 'strict' : 'open'}, an editor of both: ${reply.text}\n${server.log()}`)
      const left = await filesUnder(server.scansDir)
      assertFalse(left.includes('cellar-1.glb') || left.includes('garage-1.glb'), `both scans are gone: ${left.join(', ')}`)
    } finally {
      await server.stop()
    }
  }
})

test('DELETE /scans?confirm=delete-all with no stored scan still deletes camera frames, so no world\'s token gets past it', async () => {
  for (const strict of [true, false]) {
    const server = await startServer(strict ? { WORLD_STRICT_AUTH: '1' } : {})
    try {
      const place = await makePlace(server, 'Pantry', [])
      const opened = await server.post('/sessions', {})
      assertEquals(opened.status, 201, `${opened.text}\n${server.log()}`)
      const sessionId = opened.json<{ sessionId: string }>().sessionId
      const framesKept = async () => (await filesUnder(server.sessionsDir)).some((name) => name.startsWith(`${sessionId}/`))
      const clear = (who: RequestOptions) => server.request('DELETE', '/scans?confirm=delete-all', who)
      const refused: Array<[label: string, who: RequestOptions, status: number]> = [
        ...(strict ? [['no token', {}, 401] as [string, RequestOptions, number]] : []),
        ['an editor token of a Place', { token: place.tokens.editor }, 403],
      ]
      for (const [label, who, status] of refused) {
        const reply = await clear(who)
        assertEquals(reply.status, status, `${strict ? 'strict' : 'open'}, ${label}: ${reply.text}\n${server.log()}`)
        assert(await framesKept(), `${label}: the frames are kept`)
      }
      if (!strict) {
        const reply = await clear({})
        assertEquals(reply.status, 200, `open, no token: ${reply.text}\n${server.log()}`)
        assertFalse(await framesKept(), 'the open install\'s request with no token deletes the frames')
      }
    } finally {
      await server.stop()
    }
  }
})

test('DELETE /scans/:filename of a scan whose files are gone asks about the worlds that still list it, and about none once none does', async () => {
  const server = await startServer()
  try {
    const place = await makePlace(server, 'Larder', ['larder-1.glb', 'larder-2.glb'])
    const defaults = await defaultWorldTokens(server)
    // Its GLB and sidecar are gone, and the Place's world still lists it: the default world's editor may not take it out.
    const worldFile = `${server.worldsDir}/${place.slug}.json`
    const world = JSON.parse(await fs.readFile(worldFile, 'utf8')) as { scans: Array<Record<string, unknown>> }
    world.scans.push({ scanId: scanIdFor('larder-1.glb'), filename: 'larder-1.glb', projectId: place.projectId })
    await fs.writeFile(worldFile, JSON.stringify(world))
    await fs.rm(`${server.scansDir}/larder-1.glb`)
    await fs.rm(`${server.scansDir}/larder-1.json`)
    const byDefault = await server.request('DELETE', '/scans/larder-1.glb', { token: defaults.editor })
    assertEquals(byDefault.status, 403, `the default world's editor: ${byDefault.text}\n${server.log()}`)
    const byPlace = await server.request('DELETE', '/scans/larder-1.glb', { token: place.tokens.editor })
    assertEquals(byPlace.status, 200, `the Place's editor: ${byPlace.text}\n${server.log()}`)
    // Asked again by the editor that deleted it, a deletion is the 404 that tells the app it is gone, not a refusal.
    const first = await server.request('DELETE', '/scans/larder-2.glb', { token: place.tokens.editor })
    assertEquals(first.status, 200, `${first.text}\n${server.log()}`)
    const again = await server.request('DELETE', '/scans/larder-2.glb', { token: place.tokens.editor })
    assertEquals(again.status, 404, `asked again: ${again.text}\n${server.log()}`)
  } finally {
    await server.stop()
  }
})

test('sign-in on: a signed-in account makes each of the six writes, with a viewer\'s link beside it or none; a link alone is no session', async () => {
  const server = await startServer(SIGN_IN_ON)
  try {
    const session = await companionSession()
    const place = await makePlace(server, 'Studio', ['studio-1.glb'], { bearer: session })
    const writes = sixWrites(server, place, 'studio-1.glb')
    // The first three with the session beside a viewer's link: the account's role is the higher (SSO-01).
    await eachWrite(server, writes.slice(0, 3), [
      ['no credential', {}, 401],
      ['an editor token alone', { token: place.tokens.editor }, 401],
    ], { bearer: session, token: place.tokens.viewer })
    await eachWrite(server, writes.slice(3), [['an editor token alone', { token: place.tokens.editor }, 401]], { bearer: session })
    assert(!(await fs.readFile(server.projectsFile, 'utf8')).includes(place.projectId), 'the account deleted the Place')
  } finally {
    await server.stop()
  }
})
