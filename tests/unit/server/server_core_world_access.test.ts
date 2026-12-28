/**
 * Who may do what on a world route (wave 14 ticket 0001): F-02, F-03, F-04 and F-05, over HTTP against the real
 * server (server_core_harness.ts), on an install that is open by design and on one with sign-in on.
 *
 *   F-02  GET /worlds/:slug/share gives the links at or below the caller's role. Only an owner gets the owner link.
 *   F-03  A request for a world that has no file answers 404 and writes nothing. `default` and a known Place's
 *         `project-<id>` are still built on first read; POST /worlds makes the rest.
 *   F-04  With strict world auth off, the jobs that send data off the box or delete it need an editor token or a
 *         Companion session. The others keep the open default.
 *   F-05  A Companion session sent as Bearer is never answered 403 "invalid world token" on a world route. A session
 *         in ?token= is not read as one (A-03): a URL carries a member token or nothing. With sign-in off, the Portal
 *         token an app sends as Bearer counts as no token: it gets what no token gets, and nothing more.
 *
 * Strict world auth covers the /worlds/<slug> routes and the Place and scan writes that change a world from outside them
 * (place_write_roles.test.ts holds those route by route). The README ("Strict world authorisation") says what the Place,
 * scan and process-scan routes still allow, and the last tests here hold those sentences.
 */
import { assert, assertEquals, assertFalse, assertMatch } from './assert.ts'
import {
  companionSession,
  defaultWorldTokens,
  filesUnder,
  type RequestOptions,
  type RunningServer,
  SIGN_IN_ON,
  startServer,
  TEST_EMAIL,
  TEST_SESSION_SECRET,
  waitForJob,
  writeWorldLike,
} from './server_core_harness.ts'
import { serveFetch } from './http_server.ts'
import { writeScan } from './georef_server_support.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

type ShareReply = { role: string | null; links: Record<string, string>; openInstall?: boolean }

/** An access token as the Portal makes one for `client`, with a made-up signature: a server with sign-in off can't check it. */
function portalToken(client = 'companion-unity-scan'): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${part({ alg: 'ML-DSA-65' })}.${part({ aud: [client, 'urn:ci:device:made-up'], azp: client, sub: 'made-up-user' })}.made-up`
}

async function worldFiles(server: RunningServer): Promise<string[]> {
  return (await filesUnder(server.worldsDir)).filter((name) => name.endsWith('.json'))
}

/**
 * The id of a scan in the default world, for a job that works on one: such a request naming no scan of the world is
 * refused before its credential matters to the test. Written beside the others. The world's next read takes it in, read
 * with `opts`: with sign-in on the world's record needs a token or a session.
 */
async function defaultWorldScanId(server: RunningServer, opts: RequestOptions = {}): Promise<string> {
  await writeScan(server.scansDir, '1700000000009_pushed', { name: 'Pushed', pointCount: 10 }, Date.now())
  const rows = (await server.get('/worlds/default', opts)).json<{ scans: Array<{ scanId: string; filename: string }> }>().scans
  const scan = rows.find((row) => row.filename === '1700000000009_pushed.glb')
  assert(scan, `the scan is a row of the default world: ${JSON.stringify(rows)}`)
  return scan.scanId
}

/**
 * Makes a Place with one scan, then does to it, with `opts` as the only credential, everything the README says the
 * routes outside /worlds/<slug> allow. The world's own jobs route has to refuse the same caller. `placeWrites` is what the
 * rename and the two deletions answer: they ask for an editor of the world as the world's routes do (`refused` is the 401
 * strict world auth gives a caller with no token). Nothing changes when they refuse.
 */
async function changePlaceWithNoWorldToken(
  server: RunningServer,
  opts: { bearer?: string },
  worldRoutes: 'refused' | 'open' = 'refused',
  placeWrites: 'refused' | 'open' = 'open',
): Promise<void> {
  const why = (what: string) => `${what}\n${server.log()}`
  const made = await server.post('/projects', { name: 'A Place' }, opts)
  assertEquals(made.status, 201, why('create the Place'))
  const place = made.json<{ projectId: string }>()
  const slug = `project-${place.projectId}`
  const filename = 'scan-in-a-place.glb'
  await fs.writeFile(`${server.scansDir}/${filename}`, 'glb')
  await fs.writeFile(`${server.scansDir}/scan-in-a-place.json`, JSON.stringify({ projectId: place.projectId }))

  assertEquals((await server.get(`/worlds/${slug}`, opts)).status, 200, why('the Place\'s world is built on first read'))
  // With no credential the world's own routes ask for a token. A signed-in account holds a role, so they take it (SSO-01).
  assertEquals((await server.get(`/worlds/${slug}/share`, opts)).status, worldRoutes === 'open' ? 200 : 401, why('share links'))
  assertEquals((await server.post(`/worlds/${slug}/jobs`, { type: 'export-world' }, opts)).status, worldRoutes === 'open' ? 202 : 401, why('the world\'s jobs route'))
  const jobCount = async () => (await server.get(`/worlds/${slug}/jobs`, opts)).json<unknown[]>().length
  const jobsBefore = await jobCount()

  const queued = await server.post('/process-scan', { filename, action: 'floor-plan' }, opts)
  assertEquals(queued.status, 200, why('POST /process-scan'))
  assertEquals(await jobCount(), jobsBefore + 1, why('the job is in the Place\'s world'))
  await waitForJob(server, slug, queued.json<{ jobId: string }>().jobId, opts)

  const renamed = await server.request('PUT', `/projects/${place.projectId}`, { ...opts, json: { ...place, name: 'Renamed' } })
  if (placeWrites === 'refused') {
    assertEquals(renamed.status, 401, why('PUT /projects/:id'))
    assertEquals((await server.request('DELETE', `/projects/${place.projectId}`, opts)).status, 401, why('DELETE /projects/:id'))
    assertEquals((await server.request('DELETE', `/scans/${filename}`, opts)).status, 401, why('DELETE /scans/:filename'))
    assertEquals((await server.get(`/projects/${place.projectId}`, opts)).json<{ name: string }>().name, 'A Place', 'the Place kept its name')
    assert((await filesUnder(server.scansDir)).includes(filename), 'the scan is still stored')
    assert((await worldFiles(server)).includes(`${slug}.json`), 'the world file is still there')
    return
  }
  assertEquals(renamed.status, 200, why('PUT /projects/:id'))
  assertEquals(renamed.json<{ name: string }>().name, 'Renamed')

  assertEquals((await server.request('DELETE', `/projects/${place.projectId}`, opts)).status, 409, why('a Place with a scan is kept'))
  assertEquals((await server.request('DELETE', `/scans/${filename}`, opts)).status, 200, why('DELETE /scans/:filename'))
  const after = (await server.get(`/worlds/${slug}`, opts)).json<{ scans: Array<{ filename: string }> }>()
  assertFalse(after.scans.some((scan) => scan.filename === filename), 'the scan left its world')

  const deleted = await server.request('DELETE', `/projects/${place.projectId}`, opts)
  assertEquals(deleted.status, 200, why('DELETE /projects/:id'))
  assertEquals(deleted.json<{ worldsRemoved: number }>().worldsRemoved, 1)
  assertFalse((await worldFiles(server)).includes(`${slug}.json`), 'the world file is gone')
}

/** An open install that can still verify a session: the secret and the allowlist are set, sign-in is not switched on. */
const OPEN_WITH_SESSIONS = { SESSION_SECRET: TEST_SESSION_SECRET, PORTAL_OIDC_ALLOWED_EMAILS: TEST_EMAIL }

test('world access, an install open by design', async (t) => {
  const server = await startServer(OPEN_WITH_SESSIONS)
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    const tokens = await defaultWorldTokens(server)
    const session = await companionSession()

    await t.test('F-03: a world that has no file is a 404 on every route, and none is written', async () => {
      const before = await worldFiles(server)
      for (const path of ['', '/patches', '/comments', '/jobs', '/share', '/frames/scan-x', '/inventory', '/export.glb']) {
        const reply = await server.get(`/worlds/never-made${path}`)
        assertEquals(reply.status, 404, why(`GET /worlds/never-made${path}`))
      }
      assertEquals((await server.post('/worlds/never-made/jobs', { type: 'export-world' })).status, 404, why('POST jobs'))
      assertEquals((await server.post('/worlds/never-made/comments', { body: 'hello' })).status, 404, why('POST comments'))
      assertEquals(
        (await server.post('/worlds/never-made/patches', { scope: 'world', targetId: 'note', notes: 'x' })).status,
        404,
        why('POST patches'),
      )
      assertEquals((await server.post('/worlds/never-made/patches/revert', {})).status, 404, why('POST revert'))
      // A token or a session does not make one either.
      assertEquals((await server.get('/worlds/never-made', { token: tokens.owner })).status, 404)
      assertEquals((await server.get('/worlds/never-made', { bearer: session })).status, 404)
      assertEquals(await worldFiles(server), before, 'no world file was written')
    })

    await t.test('F-03: POST /worlds still makes a world, and a known Place\'s world is built on first read', async () => {
      const made = await server.post('/worlds', { shareSlug: 'made-by-post', name: 'Made by post' })
      assertEquals(made.status, 201, why('POST /worlds'))
      assertEquals((await server.get('/worlds/made-by-post')).status, 200, why('the world POST made'))

      const place = await server.post('/projects', { name: 'A Place' })
      assertEquals(place.status, 201, why('POST /projects'))
      const projectId = place.json<{ projectId: string }>().projectId
      const read = await server.get(`/worlds/project-${projectId}`)
      assertEquals(read.status, 200, why('a known Place\'s world'))
      assertEquals(read.json<{ projectId: string }>().projectId, projectId, 'built with its projectId, like GET /projects/:id/world')
      assertEquals((await server.get('/worlds/project-proj-not-a-place')).status, 404, why('a Place the registry does not hold'))
    })

    await t.test('F-02: each role gets the links at or below it; only the owner gets the owner link', async () => {
      const share = async (opts: { token?: string; bearer?: string }) => {
        const reply = await server.get('/worlds/default/share', opts)
        return { status: reply.status, body: reply.status === 200 ? reply.json<ShareReply>() : null, text: reply.text }
      }
      const owner = await share({ token: tokens.owner })
      assertEquals(owner.status, 200, owner.text)
      assertEquals(Object.keys(owner.body!.links).sort(), ['commenter', 'editor', 'owner', 'scanner', 'viewer'])
      assertMatch(owner.body!.links.owner, new RegExp(`token=${tokens.owner}$`))

      const editor = await share({ token: tokens.editor })
      assertEquals(editor.status, 200, editor.text)
      assertEquals(editor.body!.role, 'editor')
      assertEquals(Object.keys(editor.body!.links).sort(), ['commenter', 'editor', 'scanner', 'viewer'])
      assertFalse(editor.text.includes(tokens.owner), 'the owner token appears nowhere in an editor\'s reply')

      // An open install lets a request with no token act as an editor, as it always has, never as the owner.
      const anonymous = await share({})
      assertEquals(anonymous.status, 200, anonymous.text)
      assertEquals(anonymous.body!.role, 'editor')
      assertFalse(anonymous.text.includes(tokens.owner), 'no owner token for a caller with no token')
      // So the Share sheet can say a link is not what keeps the Place from being changed here.
      assertEquals(anonymous.body!.openInstall, true, 'an open install says so')
      assertEquals(owner.body!.openInstall, true, 'to the owner too')
      assertEquals(Object.keys(anonymous.body!.links).sort(), ['commenter', 'editor', 'scanner', 'viewer'])

      assertEquals((await share({ token: tokens.viewer })).status, 403, 'below editor, the route refuses as before')
    })

    await t.test('F-04: off-box and deleting jobs need an editor token or a session; the rest keep the default', async () => {
      for (const body of [
        { type: 'memory-push', scanId: 'scan-not-there' },
        { type: 'thing-interactive-asset', scanId: 'scan-not-there', payload: { keyframe: 'kf-00000.jpg' } },
        { type: 'keyframe-purge', payload: { dryRun: false } },
      ]) {
        const refused = await server.post('/worlds/default/jobs', body)
        assertEquals(refused.status, 401, why(`${body.type} with no token`))
        assertMatch(refused.json<{ error: string }>().error, /editor token .* or a Companion sign-in/)
        assertEquals((await server.post('/worlds/default/jobs', body, { token: tokens.viewer })).status, 403, `${body.type}, viewer token`)
      }
      const withEditor = await server.post('/worlds/default/jobs', { type: 'memory-push', scanId: await defaultWorldScanId(server) }, { token: tokens.editor })
      assertEquals(withEditor.status, 202, why('memory-push with an editor token'))
      const withSession = await server.post('/worlds/default/jobs', { type: 'keyframe-purge', payload: { dryRun: false } }, { bearer: session })
      assertEquals(withSession.status, 202, why('a real purge with a Companion session'))
      // A dry run deletes nothing, and the jobs that stay on the box keep the open default.
      assertEquals((await server.post('/worlds/default/jobs', { type: 'keyframe-purge', payload: { dryRun: true } })).status, 202)
      assertEquals((await server.post('/worlds/default/jobs', { type: 'export-world' })).status, 202)
    })

    await t.test('F-05: a session as Bearer is not a bad world token; in ?token= it is no session (A-03)', async () => {
      for (const path of ['/worlds/default', '/worlds/default/patches', '/worlds/default/comments', '/worlds/default/jobs']) {
        assertEquals((await server.get(path, { bearer: session })).status, 200, why(`${path}, session as Bearer`))
        assertEquals((await server.get(path, { token: session })).status, 403, why(`${path}, session as ?token=`))
      }
      // Nor does a session in the URL count for the jobs a session may start (F-04).
      const purge = { type: 'keyframe-purge', payload: { dryRun: false } }
      assertEquals((await server.post('/worlds/default/jobs', purge, { token: session })).status, 403, why('a purge, session as ?token='))
      assertEquals((await server.get('/worlds/default/share', { bearer: session })).status, 200, 'share, session as Bearer')
      const patch = await server.post('/worlds/default/patches', { scope: 'world', targetId: 'note', notes: 'from a shell' }, { bearer: session })
      assertEquals(patch.status, 200, why('an open install takes a patch with a session, as with no token'))
      // A member token next to the session still names the member.
      const both = await server.post('/worlds/default/comments', { body: 'both' }, { token: tokens.commenter, bearer: session })
      assertEquals(both.status, 201, why('commenter token beside a session'))
      assertEquals(both.json<{ actorRole: string }>().actorRole, 'commenter')
      // Something that is neither is refused as before.
      assertEquals((await server.get('/worlds/default', { bearer: 'not-a-token' })).status, 403)
      // A session of an account that is not on the allowlist is not a session here.
      assertEquals((await server.get('/worlds/default', { bearer: await companionSession('someone@example.com') })).status, 403)
      assertEquals((await server.get('/projects/proj-default/world', { bearer: session })).status !== 403, true)
    })

    await t.test('F-05: an app\'s Portal token as Bearer gets what no token gets, and nothing more', async () => {
      const app = portalToken()
      const place = (await server.post('/projects', { name: 'Behind a Hub' })).json<{ projectId: string }>()
      const reads = ['/worlds/default', '/worlds/default/patches', '/worlds/default/comments', '/worlds/default/jobs', '/worlds/default/share', `/projects/${place.projectId}/world`]
      for (const path of reads) {
        const [without, withToken] = [await server.get(path), await server.get(path, { bearer: app })]
        assertEquals([withToken.status, withToken.text], [200, without.text], why(path))
        assertEquals((await server.get(path, { token: app })).status, 403, why(`${path}, in ?token=`))
        assertEquals((await server.get(path, { bearer: app, token: 'a-stale-link' })).status, 403, why(`${path}, beside a stale link`))
      }
      const note = { scope: 'world', targetId: 'note', notes: 'from an app' }
      assertEquals((await server.post('/worlds/default/patches', note, { bearer: app })).status, 200, why('a patch, as with no token'))
      // It never stands for a member or an account. A link beside it still names its member.
      const purge = { type: 'keyframe-purge', payload: { dryRun: false } }
      assertEquals((await server.post('/worlds/default/jobs', purge, { bearer: app })).status, 401, why('a job that needs an editor token'))
      assertEquals((await server.post('/worlds/default/patches', note, { bearer: app, token: tokens.viewer })).status, 403, why('a viewer\'s link'))
      const comment = await server.post('/worlds/default/comments', { body: 'both' }, { bearer: app, token: tokens.commenter })
      assertEquals([comment.status, comment.json<{ actorRole: string }>().actorRole], [201, 'commenter'], why('a commenter\'s link'))
      // Any other token is still refused, one of another Portal client's too.
      assertEquals((await server.get('/worlds/default', { bearer: portalToken('another-client') })).status, 403)
    })
  } finally {
    await server.stop()
  }
})

test('world access, sign-in off with WORLD_STRICT_AUTH=1: an app\'s Portal token opens nothing', async () => {
  const server = await startServer({ WORLD_STRICT_AUTH: '1' })
  try {
    const app = portalToken()
    assertEquals((await server.get('/worlds/default', { bearer: app })).status, 403, server.log())
    assertEquals((await server.post('/worlds/default/patches', { scope: 'world', targetId: 'note', notes: 'x' }, { bearer: app })).status, 403)
  } finally {
    await server.stop()
  }
})

test('world access, sign-in on (strict world auth)', async (t) => {
  const server = await startServer(SIGN_IN_ON)
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    const tokens = await defaultWorldTokens(server)
    const session = await companionSession()

    await t.test('F-05: a signed-in shell reads a world with its session, and its account may write (SSO-01)', async () => {
      for (const path of ['/worlds/default', '/worlds/default/patches', '/worlds/default/comments', '/worlds/default/jobs']) {
        assertEquals((await server.get(path, { bearer: session })).status, 200, why(`${path}, session as Bearer`))
      }
      const note = { scope: 'world', targetId: 'note', notes: 'x' }
      // The account is an editor of every world here, so a session alone saves: it did not, and the editor opened from
      // the scanner or an app, which carries no world token, could look and not save.
      assertEquals((await server.post('/worlds/default/patches', note, { bearer: session })).status, 200, why('session alone, a write'))
      assertEquals((await server.post('/worlds/default/patches', note, { token: tokens.editor, bearer: session })).status, 200, why('editor token beside the session'))
      // The frames and the inventory name keyframes, so they are scan data (server/inventory.ts): a viewer or better, which
      // an account is. No scan of that name is in the world.
      assertEquals((await server.get('/worlds/default/frames/scan-x', { bearer: session })).status, FRAMES_OF_A_SCAN_NOT_THERE, why('frames, a session'))
      assertEquals((await server.get('/worlds/default/frames/scan-x')).status, 401, why('frames, no credential'))
      assertEquals((await server.get('/worlds/default/inventory', { bearer: session })).status, 200, why('the inventory, a session'))
      assertEquals((await server.get('/worlds/default/inventory')).status, 401, why('the inventory, no credential'))
      const inventory = await server.get('/worlds/default/inventory', { token: tokens.viewer })
      assertEquals(inventory.status, 200, why('the inventory, viewer token'))
      assertEquals(inventory.json<{ schemaVersion: number; rows: unknown[] }>().rows, [])
      const csv = await server.get('/worlds/default/inventory?format=csv', { token: tokens.viewer })
      assertEquals([csv.status, csv.headers.get('content-type'), csv.headers.get('cache-control')], [200, 'text/csv; charset=utf-8', 'private, no-store'])
      assertEquals(csv.text.split('\r\n')[0]!.slice(0, 15), 'label,category,', 'one header line and no rows')
      assertEquals((await server.get('/worlds/default', { bearer: 'not-a-token' })).status, 403)
    })

    // README.md ("Strict world authorisation") states each of these rows.
    await t.test('a world\'s record needs a token or a session; its comments need a commenter token and an undo an editor\'s', async () => {
      for (const path of ['/worlds/default', '/worlds/default/patches', '/worlds/default/comments', '/worlds/default/jobs']) {
        const anonymous = await server.get(path)
        assertEquals([anonymous.status, anonymous.json<{ code?: string }>().code], [401, 'needs-session'], why(`${path}, no credential`))
        for (const [role, token] of Object.entries(tokens)) assertFalse(anonymous.text.includes(token), `no ${role} token in the refusal`)
        assertEquals((await server.get(path, { token: tokens.viewer })).status, 200, why(`${path}, viewer token`))
      }
      const record = await server.get('/worlds/default', { token: tokens.viewer })
      for (const [role, token] of Object.entries(tokens)) {
        if (role !== 'viewer') assertFalse(record.text.includes(token), `no ${role} token in a viewer's record`)
      }

      assertEquals((await server.get('/worlds')).status, 401, why('the world list is behind the session guard'))
      assertEquals((await server.post('/worlds/default/comments', { body: 'x' })).status, 401, why('comment, no credential'))
      assertEquals((await server.post('/worlds/default/comments', { body: 'x' }, { bearer: session })).status, 201, why('comment, an account'))
      assertEquals((await server.post('/worlds/default/comments', { body: 'x' }, { token: tokens.viewer })).status, 403, why('comment, viewer token'))
      assertEquals((await server.post('/worlds/default/comments', { body: 'x' }, { token: tokens.commenter })).status, 201, why('comment, commenter token'))
      assertEquals((await server.post('/worlds/default/patches/revert', {}, { bearer: session })).status, UNDO_OF_NOTHING, why('undo, an account: past the gate, with nothing to undo'))
      assertEquals((await server.post('/worlds/default/patches/revert', {})).status, 401, why('undo, no credential'))
      assertEquals((await server.post('/worlds/default/patches/revert', {}, { token: tokens.commenter })).status, 403, why('undo, commenter token'))
      assertEquals((await server.get('/worlds/default/share', { token: tokens.commenter })).status, 403, why('share, commenter token'))
    })

    await t.test('F-02: no token, no links; an editor never gets the owner link', async () => {
      assertEquals((await server.get('/worlds/default/share')).status, 401)
      const editor = await server.get('/worlds/default/share', { token: tokens.editor })
      assertEquals(editor.status, 200, editor.text)
      assert(!('owner' in editor.json<ShareReply>().links))
      assertEquals(editor.json<ShareReply>().openInstall, false, 'sign-in on: a request with no token is refused, so the install is not open')
      assert('owner' in (await server.get('/worlds/default/share', { token: tokens.owner })).json<ShareReply>().links)
    })

    await t.test('F-03: no world is made by a read, signed in or not', async () => {
      const before = await worldFiles(server)
      // With no credential the gate answers first, as it does for a world that exists (world_reads_sign_in.test.ts).
      assertEquals((await server.get('/worlds/never-made')).status, 401)
      assertEquals((await server.get('/worlds/never-made', { bearer: session })).status, 404)
      assertEquals(await worldFiles(server), before)
    })

    await t.test('F-04: strict mode already asks every job for an editor, which a token or an account is', async () => {
      assertEquals((await server.post('/worlds/default/jobs', { type: 'export-world' })).status, 401)
      const push = { type: 'memory-push', scanId: await defaultWorldScanId(server, { token: tokens.viewer }) }
      assertEquals((await server.post('/worlds/default/jobs', push)).status, 401, 'no credential')
      assertEquals((await server.post('/worlds/default/jobs', push, { token: tokens.viewer })).status, 403, 'a viewer')
      assertEquals((await server.post('/worlds/default/jobs', push, { bearer: session })).status, MEMORY_PUSH_QUEUED, 'an account is an editor, which a job that sends data off the box asks for')
      assertEquals((await server.post('/worlds/default/jobs', { type: 'export-world' }, { token: tokens.editor })).status, 202)
      assertEquals((await server.post('/worlds/default/jobs', { type: 'export-world' }, { bearer: session })).status, 202)
    })

    // README.md ("Strict world authorisation"): if one of these routes starts to ask for a world token, change both.
    await t.test('the Place, scan and process-scan routes ask for the session and no world token', async () => {
      assertEquals((await server.request('DELETE', '/projects/proj-none')).status, 401, why('no session'))
      await changePlaceWithNoWorldToken(server, { bearer: session }, 'open')
    })

    // README.md ("Strict world authorisation"): the photos a Place's frames and inventory name (wave 25, ticket 0009).
    await t.test('a keyframe opens with a session, or with a token of a Place it is a photo of, and with no other', async () => {
      const { photos, other } = await placesWithPhotos(server)
      const kf = `/sessions/${PHOTO_SESSION}/keyframes/kf-00000.jpg`
      assertEquals((await server.get(kf)).status, 401, why('no credential'))
      const bySession = await server.get(kf, { bearer: session })
      assertEquals([bySession.status, bySession.headers.get('content-type')], [200, 'image/jpeg'], why('a session, as before'))
      // A session in the URL counts for nothing (A-03, server/portal_auth.ts scanSessionFor): an <img> carries a URL token.
      assertEquals((await server.get(kf, { token: session })).status, 401, why('a session as ?token='))
      for (const role of ['viewer', 'commenter', 'editor', 'owner']) {
        assertEquals((await server.get(kf, { token: photos[role]! })).status, 200, why(`the Place's ${role} token`))
      }
      assertEquals((await server.get(kf, { bearer: photos['viewer']! })).status, 200, why('the viewer token as Bearer'))
      assertEquals((await server.get(kf, { token: other['viewer']! })).status, 403, why("another Place's token"))
      assertEquals((await server.get(kf, { token: tokens.owner! })).status, 403, why("the default world's owner token: it lists no scan of this session"))
      // A token no Place knows is no credential: the gate's 401, as for the 4D service's token (server_core_requests).
      assertEquals((await server.get(kf, { token: 'not-a-token' })).status, 401, why('a made-up token'))
      // A Place's token opens only its own sessions' photos.
      assertEquals((await server.get(`/sessions/${OTHER_SESSION}/keyframes/kf-00000.jpg`, { token: photos['viewer']! })).status, 403, why('a session of another Place'))
      // Only a keyframe's own name skips the guard: anything else under keyframes/ (a depth map, a stray file) still needs a session.
      assertEquals((await server.get(`/sessions/${PHOTO_SESSION}/keyframes/notes.txt`, { token: photos['viewer']! })).status, 401, why('not a keyframe'))
      assertEquals((await server.get(`/sessions/${PHOTO_SESSION}/keyframes/kf-00000.sensor-depth.png`, { token: photos['viewer']! })).status, 401, why('a depth map'))
      // The rest of the session stays behind the guard: the exemption is the keyframe route's alone.
      assertEquals((await server.get(`/sessions/${PHOTO_SESSION}/pose-track.json`, { token: photos['viewer']! })).status, 401, why('pose track'))
    })
  } finally {
    await server.stop()
  }
})

// ── A signed-in account holds a role on every world here (SSO-01) ────────────────────────────────────────────────────────

const SECOND_EMAIL = 'second@example.com'

test('GET /projects tells each account whether it owns each Place and its role, and a write never stores that', async () => {
  // The phone's place switcher lists Places under Your places and Shared with you by it (the design's decision 29).
  const server = await startServer({ ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: `${TEST_EMAIL},${SECOND_EMAIL}` })
  const why = (what: string) => `${what}\n${server.log()}`
  type Listed = { projectId: string, updatedAt: number, access?: { owned: boolean, role: string } }
  try {
    const first = await companionSession(TEST_EMAIL)
    const second = await companionSession(SECOND_EMAIL)
    const made = await server.post('/projects', { name: 'Workshop', placeType: 'building', placeKind: 'workshop' }, { cookie: cookieOf(first) })
    assertEquals(made.status, 201, why('a new Place'))
    const listed = async (session: string) => {
      const reply = await server.get('/projects', { cookie: cookieOf(session) })
      assertEquals(reply.status, 200, why('the list'))
      return reply.json<Listed[]>()
    }
    const owners = await listed(first)
    assert(owners.length >= 1, 'the list holds the new Place')
    for (const place of owners) assertEquals(place.access, { owned: true, role: 'owner' }, why(`the owner account on ${place.projectId}`))
    for (const place of await listed(second)) assertEquals(place.access, { owned: false, role: 'editor' }, why(`another account on ${place.projectId}`))

    // A Place written back with what the list said is stored without it.
    const place = owners.find((item) => item.projectId === made.json<Listed>().projectId)!
    const put = await server.request('PUT', `/projects/${place.projectId}`, { json: { ...place, name: 'Workshop 2' }, cookie: cookieOf(second) })
    assertEquals(put.status, 200, why('a whole-record write'))
    assertFalse('access' in put.json<Listed>(), 'the stored Place holds no access')
    const stored = JSON.parse(await fs.readFile(server.projectsFile, 'utf8')) as Listed[]
    assertFalse(stored.some((item) => 'access' in item), 'nor does the registry on disk')
  } finally {
    await server.stop()
  }
})

test('GET /projects adds no access with sign-in off', async () => {
  const server = await startServer({})
  try {
    const reply = await server.get('/projects')
    assertEquals(reply.status, 200)
    assertFalse(reply.text.includes('"access"'), 'no account, nothing said')
  } finally {
    await server.stop()
  }
})

/** The session cookie a browser sends, as server/portal_auth.ts sets it. */
const cookieOf = (session: string): string => `cs_session=${encodeURIComponent(session)}`

test('SSO-01: a signed-in account saves, comments, shares and queues jobs, by cookie or Bearer, and a session in the URL counts for nothing', async (t) => {
  const server = await startServer({ ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: `${TEST_EMAIL},${SECOND_EMAIL}` })
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    const tokens = await defaultWorldTokens(server)
    const first = await companionSession(TEST_EMAIL)
    const second = await companionSession(SECOND_EMAIL)
    const note = { scope: 'world', targetId: 'note', notes: 'x' }

    await t.test('a browser\'s cookie and an app\'s Bearer each hold the role, and no credential still holds none', async () => {
      for (const [how, opts] of [['cookie', { cookie: cookieOf(second) }], ['Bearer', { bearer: second }]] as const) {
        assertEquals((await server.post('/worlds/default/patches', note, opts)).status, 200, why(`a patch, ${how}`))
        assertEquals((await server.post('/worlds/default/comments', { body: 'seen' }, opts)).status, 201, why(`a comment, ${how}`))
        assertEquals((await server.get('/worlds/default/share', opts)).status, 200, why(`the share links, ${how}`))
        assertEquals((await server.post('/worlds/default/jobs', { type: 'export-world' }, opts)).status, 202, why(`a job, ${how}`))
      }
      assertEquals((await server.post('/worlds/default/patches', note)).status, 401, why('no credential'))
    })

    await t.test('a session in ?token= is read as no session: a URL is logged and passed on (A-03)', async () => {
      assertEquals((await server.post('/worlds/default/patches', note, { token: second })).status, 403, why('a session as ?token='))
      assertEquals((await server.get('/worlds/default/share', { token: second })).status, 403, why('the share links, a session as ?token='))
    })

    await t.test('a cookie that is no session, or one left from another key, is no credential and no bad token', async () => {
      assertEquals((await server.get('/worlds/default', { cookie: 'cs_session=not-a-session' })).status, 401, why('a read, as with no credential'))
      assertEquals((await server.post('/worlds/default/patches', note, { cookie: 'cs_session=not-a-session' })).status, 401, why('a write'))
      assertEquals((await server.post('/worlds/default/patches', note, { cookie: 'cs_session=%E0%A4%A' })).status, 401, why('a cookie that does not decode'))
      const stranger = await companionSession('stranger@example.com')
      assertEquals((await server.post('/worlds/default/patches', note, { cookie: cookieOf(stranger) })).status, 401, why('a session of an account off the allowlist'))
    })

    await t.test('a valid account beside a stale link is not refused, and a stale link alone still is', async () => {
      assertEquals((await server.get('/worlds/default/share', { cookie: cookieOf(second), token: 'a-link-since-revoked' })).status, 200, why('account and stale link'))
      assertEquals((await server.get('/worlds/default/share', { token: 'a-link-since-revoked' })).status, 403, why('stale link alone'))
    })

    await t.test('a caller holds the higher of its link\'s role and its account\'s', async () => {
      // A viewer link opened by someone signed in: the account is an editor.
      assertEquals((await server.post('/worlds/default/patches', note, { token: tokens.viewer })).status, 403, why('the viewer link alone'))
      assertEquals((await server.post('/worlds/default/patches', note, { token: tokens.viewer, cookie: cookieOf(second) })).status, 200, why('the viewer link and an editor account'))
      // An owner link opened by an editor account: the link is the higher.
      const links = (await server.get('/worlds/default/share', { token: tokens.owner, cookie: cookieOf(second) })).json<ShareReply>()
      assertEquals([links.role, 'owner' in links.links], ['owner', true], why('an owner link and an editor account'))
    })

    await t.test('what an account writes names it by a digest, and not by its email or its name', async () => {
      await server.post('/worlds/default/comments', { body: 'by the second account' }, { cookie: cookieOf(second) })
      // Whoever holds one of the world's links reads them.
      const comments = await server.get('/worlds/default/comments', { token: tokens.viewer })
      assertEquals(comments.status, 200, why('comments read with a view link'))
      assertMatch(comments.text, /"actorId":\s*"account-[0-9a-f]{12}"/)
      for (const secret of [SECOND_EMAIL, TEST_EMAIL, 'Test']) assertFalse(comments.text.includes(secret), `the comments hold no "${secret}"`)
      const patches = await server.get('/worlds/default/patches', { token: tokens.viewer })
      assertMatch(patches.text, /"actorId":\s*"account-[0-9a-f]{12}"/)
      assertFalse(patches.text.includes(SECOND_EMAIL), 'the patches hold no email')
    })

    await t.test('the first account on the allowlist is the owner, and the others are editors', async () => {
      const links = async (session: string) => (await server.get('/worlds/default/share', { cookie: cookieOf(session) })).json<ShareReply>()
      const owner = await links(first)
      assertEquals(owner.role, 'owner')
      assert('owner' in owner.links, 'the owner account is given the owner link')
      const editor = await links(second)
      assertEquals(editor.role, 'editor')
      assertEquals(Object.keys(editor.links).sort(), ['commenter', 'editor', 'scanner', 'viewer'], 'an editor account is given none above its role')

      // The record shows every member's token to an owner and only its own to anyone else (F-02).
      const ownerSees = (await server.get('/worlds/default', { cookie: cookieOf(first) })).text
      const editorSees = (await server.get('/worlds/default', { cookie: cookieOf(second) })).text
      for (const [role, token] of Object.entries(tokens)) {
        assert(ownerSees.includes(token), `the owner account sees the ${role} token`)
        assertFalse(editorSees.includes(token), `an editor account does not see the ${role} token`)
      }

      // Revoking is the owner's: an editor may make an agent key and may not take one back.
      const made = await server.post('/worlds/default/members', { days: 7, label: 'an agent' }, { cookie: cookieOf(second) })
      assertEquals(made.status, 201, why('an editor account makes an agent key'))
      const memberId = made.json<{ member: { memberId: string } }>().member.memberId
      assertEquals((await server.post(`/worlds/default/members/${memberId}/revoke`, {}, { cookie: cookieOf(second) })).status, 403, why('an editor account revokes: below an owner, as an editor token is'))
      assertEquals((await server.post(`/worlds/default/members/${memberId}/revoke`, {})).status, 401, why('no credential revokes'))
      assertEquals((await server.post(`/worlds/default/members/${memberId}/revoke`, {}, { cookie: cookieOf(first) })).status, 200, why('the owner account revokes'))
    })
  } finally {
    await server.stop()
  }
})

test('SSO-01: with sign-in off, a session left over holds no role, and nobody is made an owner', async () => {
  const server = await startServer(OPEN_WITH_SESSIONS)
  try {
    const left = await companionSession(TEST_EMAIL)
    const share = await server.get('/worlds/default/share', { cookie: cookieOf(left) })
    assertEquals(share.status, 200, share.text)
    assertFalse('owner' in share.json<ShareReply>().links, 'a request with no member token acts as an editor here, never as an owner')
    const made = await server.post('/worlds/default/members', { days: 7 }, { cookie: cookieOf(left) })
    assertEquals(made.status, 201, made.text)
    const memberId = made.json<{ member: { memberId: string } }>().member.memberId
    assertEquals((await server.post(`/worlds/default/members/${memberId}/revoke`, {}, { cookie: cookieOf(left) })).status, 401, 'the leftover session does not revoke')
  } finally {
    await server.stop()
  }
})

// What the routes answer once an account is past the gate: no such scan, nothing to undo, a job queued.
const FRAMES_OF_A_SCAN_NOT_THERE = 404
const UNDO_OF_NOTHING = 409
const MEMORY_PUSH_QUEUED = 202

const PHOTO_SESSION = 'sess-kf-photos'
const OTHER_SESSION = 'sess-kf-elsewhere'

/**
 * Two Places with a scan each, of two capture sessions that each have one keyframe: `photos` lists PHOTO_SESSION's scan
 * and `other` OTHER_SESSION's. Their tokens.
 */
async function placesWithPhotos(server: RunningServer): Promise<{ photos: Record<string, string>; other: Record<string, string> }> {
  const place = async (slug: string, sessionId: string) => {
    const tokens = await writeWorldLike(server, slug)
    const file = `${server.worldsDir}/${slug}.json`
    const world = JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, unknown>
    world['scans'] = [{ scanId: `scan-${slug}`, filename: `${slug}.glb`, name: slug, sessionId, projectId: null }]
    await fs.writeFile(file, JSON.stringify(world, null, 2))
    await fs.mkdir(`${server.sessionsDir}/${sessionId}`, { recursive: true })
    await fs.writeFile(`${server.sessionsDir}/${sessionId}/kf-00000.jpg`, new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))
    return tokens
  }
  return { photos: await place('photos', PHOTO_SESSION), other: await place('elsewhere', OTHER_SESSION) }
}

// README.md ("Strict world authorisation"): with sign-in off there is no session guard, whatever this flag says. The Place and
// scan writes that change a world ask for its editor as the world routes do; the other Place, scan and session routes stay open.
test('world access, WORLD_STRICT_AUTH=1 alone: strict on the world routes and the Place and scan writes, the rest stays open', async () => {
  const server = await startServer({ WORLD_STRICT_AUTH: '1' })
  try {
    await changePlaceWithNoWorldToken(server, {}, 'refused', 'refused')
    const tokens = await defaultWorldTokens(server)
    const share = await server.get('/worlds/default/share', { token: tokens.editor })
    assertEquals(share.status, 200, server.log())
    assertEquals(share.json<ShareReply>().openInstall, false, 'strict: the world routes refuse a request with no token')
    // Its photos are as open as its GLBs: no guard, so no keyframe check.
    await placesWithPhotos(server)
    assertEquals((await server.get(`/sessions/${PHOTO_SESSION}/keyframes/kf-00000.jpg`)).status, 200, server.log())
    assertEquals((await server.post('/worlds', { shareSlug: 'made-by-anyone' })).status, 201, server.log())
  } finally {
    await server.stop()
  }
})

// README.md ("Strict world authorisation"): where a sign-in with no redirect of its own ends (server/portal_auth.ts, DIRECT_SIGN_IN_PATH).
// The editor is opened from that address with nothing in it, so everything it does here is done with the session cookie the
// callback set and no `?token=` or Bearer, as a browser that follows the redirect does.
test('a direct /authenticate/oidc sign-in ends in the editor with no token in the address, and the editor works from the cookie alone', async (t) => {
  const emailOfCode: Record<string, string> = { 'code-first': TEST_EMAIL, 'code-second': SECOND_EMAIL }
  const portal = await serveFetch(async (req) => {
    const url = new URL(req.url)
    if (url.pathname === '/api/auth/oauth2/token') {
      return Response.json({ access_token: `access-${new URLSearchParams(await req.text()).get('code')}`, token_type: 'Bearer' })
    }
    if (url.pathname === '/api/auth/oauth2/userinfo') {
      const code = (req.headers.get('authorization') ?? '').replace('Bearer access-', '')
      return Response.json({ sub: `portal-${code}`, email: emailOfCode[code], email_verified: true, name: 'Test' })
    }
    return new Response('not found', { status: 404 })
  })
  try {
    const server = await startServer({ ...SIGN_IN_ON, OIDC_ISSUER_URL: portal.url, PORTAL_OIDC_ALLOWED_EMAILS: `${TEST_EMAIL},${SECOND_EMAIL}` })
    const why = (what: string) => `${what}\n${server.log()}`
    /** Signs in by visiting /authenticate/oidc and nothing else; what the callback answers, and the cookie it sets. */
    const signIn = async (code: string) => {
      const start = await server.get('/authenticate/oidc')
      assertEquals(start.status, 302, why('initiate'))
      const state = new URL(start.headers.get('location')!).searchParams.get('state')!
      const handshake = start.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ')
      const back = await server.get(`/authenticate/oidc/callback?code=${code}&state=${state}`, { cookie: handshake })
      assertEquals(back.status, 302, why(back.text))
      const session = back.headers.getSetCookie().find((line) => line.startsWith('cs_session=') && !line.includes('Max-Age=0'))
      assert(session, why('the callback sets the session cookie'))
      return { location: back.headers.get('location')!, cookie: session.split(';')[0]! }
    }
    try {
      const tokens = await defaultWorldTokens(server)
      const first = await signIn('code-first')
      const second = await signIn('code-second')

      await t.test('the address it ends in holds no token, and none of the Place\'s links', async () => {
        for (const { location } of [first, second]) {
          assertEquals(location, '/editor?world=default')
          assertFalse(/token/i.test(location), 'no token in the address')
          for (const token of Object.values(tokens)) assertFalse(location.includes(token), 'no link of the Place in the address')
        }
      })

      await t.test('the owner account reads, saves a rename and reaches the owner-only areas from the cookie alone', async () => {
        const opts = { cookie: first.cookie }
        const record = await server.get('/worlds/default', opts)
        assertEquals(record.status, 200, why('read'))
        // The harness bearer and Portal cookie use the same email with different subjects.
        for (const token of Object.values(tokens)) assertFalse(record.text.includes(token), 'no links of another subject')
        const renamed = await server.post('/worlds/default/patches', { scope: 'object', targetId: 'scan-a:chair_1', label: 'Couch' }, opts)
        assertEquals(renamed.status, 200, why('save a rename'))
        assertEquals((await server.get('/worlds/default/patches', opts)).text.includes('Couch'), true, 'the rename is stored')
        const share = (await server.get('/worlds/default/share', opts)).json<ShareReply>()
        assertEquals(share.role, 'owner')
        assertEquals(Object.keys(share.links).length, 5)
        for (const link of Object.values(share.links)) {
          const token = new URL(link).searchParams.get('token')
          assert(token && record.text.includes(token), 'the owner sees each of their own links')
        }
        assert('owner' in share.links, 'the owner link is offered, by the share route, to the owner account')
        const made = await server.post('/worlds/default/members', { days: 7, label: 'an agent' }, opts)
        assertEquals(made.status, 201, why('make an agent key'))
        const memberId = made.json<{ member: { memberId: string } }>().member.memberId
        assertEquals((await server.post(`/worlds/default/members/${memberId}/revoke`, {}, opts)).status, 200, why('revoke it: the owner\'s'))
      })

      await t.test('another allowlisted account reads and saves from the cookie alone, and meets the limits of an editor', async () => {
        const opts = { cookie: second.cookie }
        const record = await server.get('/worlds/default', opts)
        assertEquals(record.status, 200, why('read'))
        for (const [role, token] of Object.entries(tokens)) assertFalse(record.text.includes(token), `an editor account does not see the ${role} token`)
        assertEquals((await server.post('/worlds/default/patches', { scope: 'object', targetId: 'scan-a:chair_1', label: 'Armchair' }, opts)).status, 200, why('save a rename'))
        const share = (await server.get('/worlds/default/share', opts)).json<ShareReply>()
        assertEquals(share.role, 'editor')
        assertFalse('owner' in share.links, 'no owner link for an editor account')
        const made = await server.post('/worlds/default/members', { days: 7, label: 'an agent' }, opts)
        assertEquals(made.status, 201, why('make an agent key'))
        const memberId = made.json<{ member: { memberId: string } }>().member.memberId
        assertEquals((await server.post(`/worlds/default/members/${memberId}/revoke`, {}, opts)).status, 403, why('revoke it: not an editor\'s'))
      })

      await t.test('with no cookie the same address gets nothing: a write is refused', async () => {
        assertEquals((await server.post('/worlds/default/patches', { scope: 'object', targetId: 'scan-a:chair_1', label: 'Nope' })).status, 401, why('no credential'))
      })
    } finally {
      await server.stop()
    }
  } finally {
    await portal.close()
  }
})
