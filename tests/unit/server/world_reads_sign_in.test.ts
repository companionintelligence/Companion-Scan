/**
 * With sign-in on, a Place's record and what is read beside it need a credential: a token of that world (a share link) or
 * a Companion session. Six routes used to offer these reads to a caller with neither, so a person with no account and no
 * link read a Place's location, its scans' notes and its comments: `GET /worlds/:slug`, its `/patches`, `/comments` and
 * `/jobs`, plus a scan's `/geo-pose` and `/details`. Such a caller now gets the session guard's 401 (`NEEDS_SESSION`).
 * `SCAN_REQUIRE_AUTH=1`, the same session gate with sign-in off, closes them too: they stayed open to anyone there. A link
 * still reads. With sign-in off and neither flag, or `WORLD_STRICT_AUTH=1` alone, they read as before.
 *
 * Wherever the gate is on, a caller with no credential gets that one 401 on every route of a world. One with a token that
 * is no member's gets one 403. Both get it whether a world of that name exists or not, so neither can tell which Places
 * exist (main.ts `worldRouteGate`). They used to get a 404 for a Place that does not exist.
 *
 * The first test holds the rule in `worldRoleDenial` (server/world/world_access.ts); the rest hold it over HTTP against the
 * real server (server_core_harness.ts), with a scan whose notes and a comment say something no stranger should read.
 */
import { assert, assertEquals, assertFalse } from './assert.ts'
import {
  companionSession,
  type RequestOptions,
  type RunningServer,
  SIGN_IN_ON,
  startServer,
  TEST_EMAIL,
  TEST_SESSION_SECRET,
} from './server_core_harness.ts'
import { NEEDS_SESSION } from '../../../server/portal_auth.ts'
import { type WorldCaller, worldRoleDenial } from '../../../server/world/world_access.ts'
import type { WorldMember } from '../../../src/world/types.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

const NOTE = 'Spare key under the blue pot'
const COMMENT = 'Alarm code is in the hall drawer'

test('worldRoleDenial: with sign-in on an open read refuses a caller with no credential and nobody else', () => {
  const nobody: WorldCaller = { member: null, session: false, invalid: false }
  const account: WorldCaller = { member: null, session: true, invalid: false, account: 'editor', accountId: 'account-x' }
  const member = (role: WorldMember['role']): WorldCaller => ({
    member: { memberId: `member-${role}`, role, token: `token-${role}`, createdAt: '2026-12-21T00:00:00.000Z' },
    session: false,
    invalid: false,
  })
  const open = { allowAnonymous: true } as const

  // Sign-in on (strict is always on with it): no credential is the session guard's 401, the same body.
  assertEquals(worldRoleDenial(nobody, 'viewer', { ...open, strict: true, signIn: true }), { status: 401, body: { ...NEEDS_SESSION } })
  // A signed-in account and a share link read as before.
  assertEquals(worldRoleDenial(account, 'viewer', { ...open, strict: true, signIn: true }), null, 'a signed-in account')
  for (const role of ['viewer', 'commenter', 'editor', 'owner'] as const) {
    assertEquals(worldRoleDenial(member(role), 'viewer', { ...open, strict: true, signIn: true }), null, `a ${role} link`)
  }
  // What was refused before still is, as it was.
  assertEquals(worldRoleDenial(member('scanner'), 'viewer', { ...open, strict: true, signIn: true })?.status, 403, 'a scanner link')
  assertEquals(
    worldRoleDenial({ ...nobody, invalid: true }, 'viewer', { ...open, strict: true, signIn: true }),
    { status: 403, body: { error: 'Invalid or expired world token' } },
    'a token that is no member of this world',
  )
  assertEquals(
    worldRoleDenial(nobody, 'viewer', { strict: true, signIn: true }),
    { status: 401, body: { error: 'A viewer token is required' } },
    'a route with no open read keeps its own 401',
  )

  // Sign-in off: the open read stays open, with WORLD_STRICT_AUTH=1 or without.
  assertEquals(worldRoleDenial(nobody, 'viewer', { ...open, strict: true, signIn: false }), null, 'strict, sign-in off')
  assertEquals(worldRoleDenial(nobody, 'viewer', { ...open, strict: false, signIn: false }), null, 'open install')
  assertEquals(worldRoleDenial(nobody, 'viewer', { ...open, strict: true }), null, 'sign-in not said is sign-in off')
})

/** The routes that offered a world's open read. */
function openReadRoutes(slug: string, scanId: string): string[] {
  const scan = `/worlds/${slug}/scans/${encodeURIComponent(scanId)}`
  return [`/worlds/${slug}`, `/worlds/${slug}/patches`, `/worlds/${slug}/comments`, `/worlds/${slug}/jobs`, `${scan}/geo-pose`, `${scan}/details`]
}

type PlaceMember = { memberId: string; role: string; token: string }

const PROJECT_ID = 'p-holiday'
const SLUG = `project-${PROJECT_ID}`
const SCAN_FILE = '1800000000000_holiday-house.glb'

/** One Place on disk before the server starts, with one scan in it. */
async function seedPlace(dirs: { scansDir: string; projectsFile: string }): Promise<void> {
  await fs.writeFile(dirs.projectsFile, JSON.stringify([{ projectId: PROJECT_ID, name: 'Holiday house', createdAt: 1, updatedAt: 1, floors: [] }]))
  await fs.writeFile(`${dirs.scansDir}/${SCAN_FILE}`, new Uint8Array(600).fill(1))
  await fs.writeFile(
    `${dirs.scansDir}/${SCAN_FILE.replace(/\.glb$/, '.json')}`,
    JSON.stringify({ projectId: PROJECT_ID, scanName: 'Holiday house', capturedAt: '2026-12-01T18:00:00.000Z' }),
  )
}

/**
 * The seeded Place's world with the scan's notes set to {@link NOTE} and one comment, {@link COMMENT}. `opts` first reads
 * the world, which builds it (a session with sign-in on, nothing on an install without it). With `SCAN_REQUIRE_AUTH=1` and
 * sign-in off that read is refused (`opts` is `'refused'`) but builds the world all the same: what it lists is then read
 * from the world's file. The writes use the world's editor token, which every install takes.
 */
async function placeWithPrivateNotes(
  server: RunningServer,
  opts: RequestOptions | 'refused',
): Promise<{ slug: string; scanId: string; members: PlaceMember[] }> {
  const why = (what: string) => `${what}\n${server.log()}`
  const slug = SLUG
  const built = await server.get(`/worlds/${slug}`, opts === 'refused' ? {} : opts)
  assertEquals(built.status, opts === 'refused' ? 401 : 200, why('the Place\'s world is built on its first read'))
  const file = JSON.parse(await fs.readFile(`${server.worldsDir}/${slug}.json`, 'utf8')) as {
    members: PlaceMember[]
    scans: Array<{ scanId: string }>
  }
  const scanId = (opts === 'refused' ? file : built.json<{ scans: Array<{ scanId: string }> }>()).scans[0]?.scanId
  assert(scanId, why('the world lists the scan'))
  const { members } = file
  const editor = members.find((member) => member.role === 'editor')!.token
  const noted = await server.request('PUT', `/worlds/${slug}/scans/${encodeURIComponent(scanId)}/details`, {
    token: editor,
    json: { expectedRevision: 0, notes: NOTE },
  })
  assertEquals(noted.status, 200, why('the scan\'s notes'))
  assertEquals((await server.post(`/worlds/${slug}/comments`, { body: COMMENT, scanId }, { token: editor })).status, 201, why('a comment'))
  return { slug, scanId, members }
}

const tokenOf = (members: PlaceMember[], role: string): string => members.find((member) => member.role === role)!.token
const cookieOf = (session: string): string => `cs_session=${encodeURIComponent(session)}`

test('sign-in on: a Place\'s record, notes and comments need its token or a session', async (t) => {
  const server = await startServer(SIGN_IN_ON, seedPlace)
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    const session = await companionSession()
    const { slug, scanId, members } = await placeWithPrivateNotes(server, { bearer: session })
    const routes = openReadRoutes(slug, scanId)

    await t.test('no credential: the session guard\'s 401 on every route with nothing of the Place in it', async () => {
      for (const path of routes) {
        const reply = await server.get(path)
        assertEquals(reply.status, 401, why(`${path}, no credential`))
        assertEquals(reply.json(), { ...NEEDS_SESSION }, `${path} answers as the session guard does`)
        assertFalse(reply.text.includes(NOTE) || reply.text.includes(COMMENT), `${path} gives nothing away`)
      }
      // The default world, which always answers, is no way round it.
      assertEquals((await server.get('/worlds/default')).status, 401, why('the default world'))
    })

    await t.test('something that is no session is no credential either', async () => {
      for (const path of routes) {
        assertEquals((await server.get(path, { cookie: 'cs_session=not-a-session' })).status, 401, why(`${path}, a cookie that is no session`))
        const stranger = cookieOf(await companionSession('stranger@example.com'))
        assertEquals((await server.get(path, { cookie: stranger })).status, 401, why(`${path}, an account off the allowlist`))
      }
    })

    await t.test('a signed-in account reads, by an app\'s Bearer or a browser\'s cookie', async () => {
      for (const opts of [{ bearer: session }, { cookie: cookieOf(session) }]) {
        for (const path of routes) assertEquals((await server.get(path, opts)).status, 200, why(`${path}, ${Object.keys(opts)[0]}`))
        assert((await server.get(`/worlds/${slug}`, opts)).text.includes(NOTE), 'the record holds the scan\'s notes')
        assert((await server.get(`/worlds/${slug}/comments`, opts)).text.includes(COMMENT), 'and the comments')
      }
    })

    await t.test('a share link reads with no session, as before', async () => {
      for (const role of ['viewer', 'commenter', 'editor', 'owner']) {
        for (const path of routes) {
          assertEquals((await server.get(path, { token: tokenOf(members, role) })).status, 200, why(`${path}, ${role} link`))
        }
      }
      assertEquals((await server.get(`/worlds/${slug}`, { bearer: tokenOf(members, 'viewer') })).status, 200, why('a link\'s token as Bearer'))
      assert((await server.get(`/worlds/${slug}`, { token: tokenOf(members, 'viewer') })).text.includes(NOTE), 'the view link reads the notes')
    })

    await t.test('a revoked link is refused and dropping it is no way back in', async () => {
      const viewer = members.find((member) => member.role === 'viewer')!
      const revoked = await server.post(`/worlds/${slug}/members/${viewer.memberId}/revoke`, {}, { token: tokenOf(members, 'owner') })
      assertEquals(revoked.status, 200, why('the owner revokes the view link'))
      for (const path of routes) {
        assertEquals((await server.get(path, { token: viewer.token })).status, 403, why(`${path}, the revoked link`))
        assertEquals((await server.get(path)).status, 401, why(`${path}, the same caller without it`))
      }
    })
  } finally {
    await server.stop()
  }
})

for (const [mode, env] of [
  ['an install open by design', {}],
  ['WORLD_STRICT_AUTH=1 with sign-in off', { WORLD_STRICT_AUTH: '1', SESSION_SECRET: TEST_SESSION_SECRET, PORTAL_OIDC_ALLOWED_EMAILS: TEST_EMAIL }],
] as const) {
  test(`sign-in off (${mode}): a Place's record reads with no credential, as before`, async () => {
    const server = await startServer({ ...env }, seedPlace)
    const why = (what: string) => `${what}\n${server.log()}`
    try {
      const { slug, scanId } = await placeWithPrivateNotes(server, {})
      for (const path of openReadRoutes(slug, scanId)) assertEquals((await server.get(path)).status, 200, why(`${path}, no credential`))
      assert((await server.get(`/worlds/${slug}`)).text.includes(NOTE), 'the record holds the notes')
      assert((await server.get(`/worlds/${slug}/comments`)).text.includes(COMMENT), 'and the comments')
    } finally {
      await server.stop()
    }
  })
}

/** A Place no registry lists and no world file holds. */
const NOWHERE = 'project-p-nowhere'
const MADE_UP = 'a-token-nobody-was-given'

/** One request of each kind a world answers: reads, writes, a scan's file, the scene agent and a path no route serves. */
function oneOfEachRoute(slug: string, scanId: string): Array<{ method: string; path: string; json?: unknown }> {
  return [
    { method: 'GET', path: `/worlds/${slug}` },
    { method: 'GET', path: `/worlds/${slug}/comments` },
    { method: 'GET', path: `/worlds/${slug}/share` },
    { method: 'POST', path: `/worlds/${slug}/patches`, json: {} },
    { method: 'POST', path: `/worlds/${slug}/jobs`, json: { type: 'semantic-pass' } },
    { method: 'GET', path: `/worlds/${slug}/scans/${encodeURIComponent(scanId)}/details` },
    { method: 'GET', path: `/worlds/${slug}/scans/${SCAN_FILE}` },
    { method: 'POST', path: `/worlds/${slug}/ask`, json: {} },
    { method: 'GET', path: `/worlds/${slug}/no-such-route` },
  ]
}

/** What `server` answers `route` with `opts`: its status and body, to compare one Place's answer with another's. */
async function answerTo(server: RunningServer, route: { method: string; path: string; json?: unknown }, opts: RequestOptions) {
  const reply = await server.request(route.method, route.path, { ...opts, ...(route.json === undefined ? {} : { json: route.json }) })
  return { status: reply.status, body: reply.text }
}

/**
 * For every kind of route, a Place that exists and one that does not get the same answer: a caller with no credential the
 * session guard's 401, one with a made-up token or another Place's link one 403. The route paths differ only in the slug.
 */
async function sameAnswerForAPlaceThatIsNot(server: RunningServer, slug: string, scanId: string, link: string): Promise<void> {
  const why = (what: string) => `${what}\n${server.log()}`
  const here = oneOfEachRoute(slug, scanId)
  const nowhere = oneOfEachRoute(NOWHERE, scanId)
  for (const [i, route] of here.entries()) {
    const name = `${route.method} ${route.path}`
    const none = await answerTo(server, route, {})
    assertEquals(none, { status: 401, body: JSON.stringify(NEEDS_SESSION) }, why(`${name}, no credential`))
    assertEquals(await answerTo(server, nowhere[i]!, {}), none, why(`${name}: no credential, a Place that does not exist`))
    for (const [what, opts] of [['a made-up ?token=', { token: MADE_UP }], ['a made-up Bearer', { bearer: MADE_UP }]] as const) {
      const made = await answerTo(server, route, opts)
      assertEquals(made, { status: 403, body: JSON.stringify({ error: 'Invalid or expired world token' }) }, why(`${name}, ${what}`))
      assertEquals(await answerTo(server, nowhere[i]!, opts), made, why(`${name}: ${what}, a Place that does not exist`))
    }
    assertEquals(
      await answerTo(server, nowhere[i]!, { token: link }),
      { status: 403, body: JSON.stringify({ error: 'Invalid or expired world token' }) },
      why(`${name}: another Place's link on a Place that does not exist`),
    )
  }
}

test('sign-in on: a Place that does not exist is answered as one that does, unless the caller is signed in', async () => {
  const server = await startServer(SIGN_IN_ON, seedPlace)
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    const session = await companionSession()
    const { slug, scanId, members } = await placeWithPrivateNotes(server, { bearer: session })
    await sameAnswerForAPlaceThatIsNot(server, slug, scanId, tokenOf(members, 'viewer'))
    // A signed-in account may learn that a Place is gone, as it may list the Places there are.
    assertEquals((await server.get(`/worlds/${NOWHERE}`, { bearer: session })).status, 404, why('a session, a Place that does not exist'))
    assertEquals((await server.get(`/worlds/${slug}`, { bearer: session })).status, 200, why('a session, the Place'))
    // The Place's own link still opens its routes.
    assertEquals((await server.get(`/worlds/${slug}/share`, { token: tokenOf(members, 'editor') })).status, 200, why('the edit link shares'))
  } finally {
    await server.stop()
  }
})

test('SCAN_REQUIRE_AUTH=1 with sign-in off: a Place\'s record, notes and comments need its link', async () => {
  const server = await startServer({ SCAN_REQUIRE_AUTH: '1' }, seedPlace)
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    assertEquals((await server.get('/authenticate/status')).json<{ enabled: boolean }>().enabled, false, 'sign-in is off')
    const { slug, scanId, members } = await placeWithPrivateNotes(server, 'refused')
    for (const path of openReadRoutes(slug, scanId)) {
      const reply = await server.get(path)
      assertEquals(reply.status, 401, why(`${path}, no credential`))
      assertEquals(reply.json(), { ...NEEDS_SESSION }, `${path} answers as the session gate does`)
      assertFalse(reply.text.includes(NOTE) || reply.text.includes(COMMENT), `${path} gives nothing away`)
      for (const role of ['viewer', 'commenter', 'editor', 'owner']) {
        assertEquals((await server.get(path, { token: tokenOf(members, role) })).status, 200, why(`${path}, ${role} link`))
      }
    }
    assert((await server.get(`/worlds/${slug}`, { token: tokenOf(members, 'viewer') })).text.includes(NOTE), 'the view link reads the notes')
    assert((await server.get(`/worlds/${slug}/comments`, { bearer: tokenOf(members, 'viewer') })).text.includes(COMMENT), 'and the comments')
    assertEquals((await server.get('/worlds/default')).status, 401, why('the default world'))
    await sameAnswerForAPlaceThatIsNot(server, slug, scanId, tokenOf(members, 'viewer'))
  } finally {
    await server.stop()
  }
})
