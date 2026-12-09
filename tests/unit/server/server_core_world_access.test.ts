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
 *         in ?token= is not read as one (A-03): a URL carries a member token or nothing.
 *
 * Strict world auth covers the /worlds/<slug> routes only. The README ("Strict world authorisation") says what the
 * Place, scan and process-scan routes still allow, and the last tests here hold those sentences.
 */
import { assert, assertEquals, assertFalse, assertMatch } from './assert.ts'
import {
  companionSession,
  defaultWorldTokens,
  filesUnder,
  type RunningServer,
  SIGN_IN_ON,
  startServer,
  TEST_EMAIL,
  TEST_SESSION_SECRET,
  waitForJob,
  worldTokens,
  writeWorldLike,
} from './server_core_harness.ts'
import { serveFetch } from './http_server.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

type ShareReply = { role: string | null; links: Record<string, string> }

async function worldFiles(server: RunningServer): Promise<string[]> {
  return (await filesUnder(server.worldsDir)).filter((name) => name.endsWith('.json'))
}

/**
 * Makes a Place with one scan, then does to it, with `opts` as the only credential, everything the README says the
 * routes outside /worlds/<slug> allow. The world's own jobs route has to refuse the same caller.
 */
async function changePlaceWithNoWorldToken(server: RunningServer, opts: { bearer?: string }): Promise<void> {
  const why = (what: string) => `${what}\n${server.log()}`
  const made = await server.post('/projects', { name: 'A Place' }, opts)
  assertEquals(made.status, 201, why('create the Place'))
  const place = made.json<{ projectId: string }>()
  const slug = `project-${place.projectId}`
  const filename = 'scan-in-a-place.glb'
  await fs.writeFile(`${server.scansDir}/${filename}`, 'glb')
  await fs.writeFile(`${server.scansDir}/scan-in-a-place.json`, JSON.stringify({ projectId: place.projectId }))

  assertEquals((await server.get(`/worlds/${slug}`, opts)).status, 200, why('the Place\'s world is built on first read'))
  assertEquals((await server.get(`/worlds/${slug}/share`, opts)).status, 401, why('share links'))
  assertEquals((await server.post(`/worlds/${slug}/jobs`, { type: 'export-world' }, opts)).status, 401, why('the world\'s jobs route'))
  const jobCount = async () => (await server.get(`/worlds/${slug}/jobs`, opts)).json<unknown[]>().length
  const jobsBefore = await jobCount()

  const queued = await server.post('/process-scan', { filename, action: 'floor-plan' }, opts)
  assertEquals(queued.status, 200, why('POST /process-scan'))
  assertEquals(await jobCount(), jobsBefore + 1, why('the job is in the Place\'s world'))
  await waitForJob(server, slug, queued.json<{ jobId: string }>().jobId)

  const renamed = await server.request('PUT', `/projects/${place.projectId}`, { ...opts, json: { ...place, name: 'Renamed' } })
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
      const withEditor = await server.post('/worlds/default/jobs', { type: 'memory-push', scanId: 'scan-not-there' }, { token: tokens.editor })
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

    await t.test('F-05: a signed-in shell reads a world with its session, and still needs the world token to write', async () => {
      for (const path of ['/worlds/default', '/worlds/default/patches', '/worlds/default/comments', '/worlds/default/jobs']) {
        assertEquals((await server.get(path, { bearer: session })).status, 200, why(`${path}, session as Bearer`))
      }
      const note = { scope: 'world', targetId: 'note', notes: 'x' }
      assertEquals((await server.post('/worlds/default/patches', note, { bearer: session })).status, 401, why('session alone, a write'))
      assertEquals((await server.post('/worlds/default/patches', note, { token: tokens.editor, bearer: session })).status, 200, why('editor token beside the session'))
      assertEquals((await server.get('/worlds/default/frames/scan-x', { bearer: session })).status, 401, why('frames need a viewer token'))
      // The inventory names keyframes, so it is scan data like the frames (server/inventory.ts).
      assertEquals((await server.get('/worlds/default/inventory', { bearer: session })).status, 401, why('the inventory needs a viewer token'))
      const inventory = await server.get('/worlds/default/inventory', { token: tokens.viewer })
      assertEquals(inventory.status, 200, why('the inventory, viewer token'))
      assertEquals(inventory.json<{ schemaVersion: number; rows: unknown[] }>().rows, [])
      const csv = await server.get('/worlds/default/inventory?format=csv', { token: tokens.viewer })
      assertEquals([csv.status, csv.headers.get('content-type'), csv.headers.get('cache-control')], [200, 'text/csv; charset=utf-8', 'private, no-store'])
      assertEquals(csv.text.split('\r\n')[0]!.slice(0, 15), 'label,category,', 'one header line and no rows')
      assertEquals((await server.get('/worlds/default', { bearer: 'not-a-token' })).status, 403)
    })

    // README.md ("Strict world authorisation") states each of these rows.
    await t.test('a world\'s record reads with no session and no token; its comments need a commenter token and an undo an editor\'s', async () => {
      for (const path of ['/worlds/default', '/worlds/default/patches', '/worlds/default/comments', '/worlds/default/jobs']) {
        assertEquals((await server.get(path)).status, 200, why(`${path}, no credential`))
      }
      const record = await server.get('/worlds/default')
      for (const [role, token] of Object.entries(tokens)) assertFalse(record.text.includes(token), `no ${role} token in the anonymous record`)

      assertEquals((await server.get('/worlds')).status, 401, why('the world list is behind the session guard'))
      assertEquals((await server.post('/worlds/default/comments', { body: 'x' })).status, 401, why('comment, no credential'))
      assertEquals((await server.post('/worlds/default/comments', { body: 'x' }, { bearer: session })).status, 401, why('comment, session only'))
      assertEquals((await server.post('/worlds/default/comments', { body: 'x' }, { token: tokens.viewer })).status, 403, why('comment, viewer token'))
      assertEquals((await server.post('/worlds/default/comments', { body: 'x' }, { token: tokens.commenter })).status, 201, why('comment, commenter token'))
      assertEquals((await server.post('/worlds/default/patches/revert', {}, { bearer: session })).status, 401, why('undo, session only'))
      assertEquals((await server.post('/worlds/default/patches/revert', {}, { token: tokens.commenter })).status, 403, why('undo, commenter token'))
      assertEquals((await server.get('/worlds/default/share', { token: tokens.commenter })).status, 403, why('share, commenter token'))
    })

    await t.test('F-02: no token, no links; an editor never gets the owner link', async () => {
      assertEquals((await server.get('/worlds/default/share')).status, 401)
      const editor = await server.get('/worlds/default/share', { token: tokens.editor })
      assertEquals(editor.status, 200, editor.text)
      assert(!('owner' in editor.json<ShareReply>().links))
      assert('owner' in (await server.get('/worlds/default/share', { token: tokens.owner })).json<ShareReply>().links)
    })

    await t.test('F-03: no world is made by a read, signed in or not', async () => {
      const before = await worldFiles(server)
      assertEquals((await server.get('/worlds/never-made')).status, 404)
      assertEquals((await server.get('/worlds/never-made', { bearer: session })).status, 404)
      assertEquals(await worldFiles(server), before)
    })

    await t.test('F-04: strict mode already asks every job for an editor token', async () => {
      assertEquals((await server.post('/worlds/default/jobs', { type: 'export-world' })).status, 401)
      assertEquals((await server.post('/worlds/default/jobs', { type: 'memory-push', scanId: 'x' }, { bearer: session })).status, 401)
      assertEquals((await server.post('/worlds/default/jobs', { type: 'export-world' }, { token: tokens.editor })).status, 202)
    })

    // README.md ("Strict world authorisation"): if one of these routes starts to ask for a world token, change both.
    await t.test('the Place, scan and process-scan routes ask for the session and no world token', async () => {
      assertEquals((await server.request('DELETE', '/projects/proj-none')).status, 401, why('no session'))
      await changePlaceWithNoWorldToken(server, { bearer: session })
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

// README.md ("Strict world authorisation"): with sign-in off there is no session guard, whatever this flag says.
test('world access, WORLD_STRICT_AUTH=1 alone: strict on the world routes, the Place and scan routes stay open', async () => {
  const server = await startServer({ WORLD_STRICT_AUTH: '1' })
  try {
    await changePlaceWithNoWorldToken(server, {})
    // Its photos are as open as its GLBs: no guard, so no keyframe check.
    await placesWithPhotos(server)
    assertEquals((await server.get(`/sessions/${PHOTO_SESSION}/keyframes/kf-00000.jpg`)).status, 200, server.log())
    assertEquals((await server.post('/worlds', { shareSlug: 'made-by-anyone' })).status, 201, server.log())
  } finally {
    await server.stop()
  }
})

// README.md ("Strict world authorisation"): where a sign-in with no redirect of its own ends (server/main.ts, ownerDestination).
test('a direct /authenticate/oidc sign-in ends in the editor with the default world\'s owner link', async () => {
  const portal = await serveFetch((req) => {
    const url = new URL(req.url)
    if (url.pathname === '/api/auth/oauth2/token') return Response.json({ access_token: 'stub-access', token_type: 'Bearer' })
    if (url.pathname === '/api/auth/oauth2/userinfo') {
      return Response.json({ sub: 'portal-user-1', email: TEST_EMAIL, email_verified: true, name: 'Test' })
    }
    return new Response('not found', { status: 404 })
  })
  try {
    const server = await startServer({ ...SIGN_IN_ON, OIDC_ISSUER_URL: portal.url })
    try {
      const start = await server.get('/authenticate/oidc')
      assertEquals(start.status, 302, server.log())
      const state = new URL(start.headers.get('location')!).searchParams.get('state')!
      const cookie = start.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ')
      const back = await server.get(`/authenticate/oidc/callback?code=code-1&state=${state}`, { cookie })
      assertEquals(back.status, 302, `${back.text}\n${server.log()}`)
      const { owner } = await worldTokens(server, 'default')
      assertEquals(back.headers.get('location'), `/editor?world=default&token=${encodeURIComponent(owner)}`)
    } finally {
      await server.stop()
    }
  } finally {
    await portal.close()
  }
})
