/**
 * Who may make a world and how long the tokens of one it made last, over HTTP against the real server
 * (server_core_harness.ts):
 *
 *   - POST /worlds never makes a world under a name the server keeps for its own: `default` and a Place's own world,
 *     `project-<id>`. Those are still built on their first read.
 *   - POST /worlds with a `projectId` asks for an editor of that Place's own world, as worldAccess answers for it. With
 *     sign-in off and strict world auth on, that is an editor token of the Place's world or better.
 *   - With sign-in on, a token made by an account answers to it (`WorldMember.createdBy`). Once the account is off the
 *     allowlist the token opens nothing. The server's own tokens, the owner account's and a link handed to a person with no
 *     account keep working.
 */
import { assert, assertEquals, assertFalse } from './assert.ts'
import {
  companionSession,
  defaultWorldTokens,
  type RunningServer,
  SIGN_IN_ON,
  startServer,
  TEST_EMAIL,
  worldTokens,
} from './server_core_harness.ts'
import { pointsScanDocument, writeGlb } from './layers_fixture.ts'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

type Member = {
  memberId: string; role: string; token: string; expiresAt?: string | null; revokedAt?: string | null; createdBy?: { sub: string; email: string } | null
}
type WorldFile = { projectId: string | null; members: Member[] }

const LEFT_EMAIL = 'leaves@example.com'

async function worldFile(server: RunningServer, slug: string): Promise<WorldFile> {
  return JSON.parse(await fs.readFile(`${server.worldsDir}/${slug}.json`, 'utf8')) as WorldFile
}

async function worldExists(server: RunningServer, slug: string): Promise<boolean> {
  return await fs.stat(`${server.worldsDir}/${slug}.json`).then(() => true, () => false)
}

/** A scan filed under `projectId`, which that Place's world lists, as does any world made for the Place. */
async function fileScan(server: RunningServer, projectId: string, name: string): Promise<string> {
  const filename = `${name}.glb`
  await fs.writeFile(`${server.scansDir}/${filename}`, await writeGlb(pointsScanDocument(8)))
  await fs.writeFile(`${server.scansDir}/${name}.json`, JSON.stringify({ projectId, name: 'Home', pointCount: 8 }))
  return filename
}

test('POST /worlds refuses the names the server keeps for its own worlds; the server still builds them on first read', async () => {
  const server = await startServer({})
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    const projectId = (await server.post('/projects', { name: 'A Place' })).json<{ projectId: string }>().projectId
    const placeSlug = `project-${projectId}`
    for (const body of [
      { shareSlug: placeSlug, projectId },
      { shareSlug: placeSlug },
      { shareSlug: `Project-${projectId.toUpperCase()}` },
      { name: `project ${projectId}` },
      { shareSlug: 'project-proj-9999999999999' },
      { shareSlug: 'default' },
      { shareSlug: '!!!' },
    ]) {
      const reply = await server.post('/worlds', body)
      assertEquals(reply.status, 400, why(`POST /worlds ${JSON.stringify(body)}`))
    }
    assertFalse(await worldExists(server, placeSlug), 'nothing was written under the Place\'s name')
    assertFalse(await worldExists(server, 'project-proj-9999999999999'), 'nor under a Place yet to be made')
    assertFalse(await worldExists(server, 'default'), 'nor under default')

    const place = await server.get(`/worlds/${placeSlug}`)
    assertEquals(place.status, 200, why('the Place\'s own world is built on its first read'))
    assertEquals(place.json<{ projectId: string }>().projectId, projectId)
    assertEquals((await server.get('/worlds/default')).status, 200, why('and so is default'))
    for (const slug of [placeSlug, 'default']) {
      assert((await worldFile(server, slug)).members.every((member) => !member.createdBy), `${slug}'s tokens answer to nobody`)
    }

    assertEquals((await server.post('/worlds', { shareSlug: 'projects-of-mine' })).status, 201, why('a name that only starts like one'))
    // On an install open by design a request with no token is an editor of every world, the Place's too.
    assertEquals((await server.post('/worlds', { shareSlug: 'for-the-place', projectId })).status, 201, why('an open install'))
  } finally {
    await server.stop()
  }
})

test('WORLD_STRICT_AUTH=1, sign-in off: a world made for a Place needs an editor token of that Place\'s own world', async () => {
  const server = await startServer({ WORLD_STRICT_AUTH: '1' })
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    const projectId = (await server.post('/projects', { name: 'A Place' })).json<{ projectId: string }>().projectId
    const placeSlug = `project-${projectId}`
    assertEquals((await server.get(`/worlds/${placeSlug}`)).status, 200, why('the Place\'s world'))
    const place = await worldTokens(server, placeSlug)

    // A world for no Place is anyone's to make, as before (README, "Strict world authorisation").
    const mine = await server.post('/worlds', { shareSlug: 'mine' })
    assertEquals(mine.status, 201, why('a world for no Place'))
    const mineOwner = mine.json<WorldFile>().members.find((member) => member.role === 'owner')!.token

    const claim = (opts: { token?: string }) => server.request('POST', '/worlds', { ...opts, json: { shareSlug: 'claim', projectId } })
    assertEquals((await claim({})).status, 401, why('no token'))
    assertEquals((await claim({ token: mineOwner })).status, 403, why('the owner token of another world'))
    for (const role of ['scanner', 'viewer', 'commenter']) assertEquals((await claim({ token: place[role] })).status, 403, why(`the Place's ${role} token`))
    assertFalse(await worldExists(server, 'claim'), 'no refused request wrote a world')
    assertEquals((await server.post('/worlds', { shareSlug: 'claim', projectId: 'proj-not-a-place' }, { token: place['owner'] })).status, 404, why('a Place there is not'))
    assertFalse(await worldExists(server, 'claim'))

    const made = await claim({ token: place['editor'] })
    assertEquals(made.status, 201, why('the Place\'s editor token'))
    assertEquals((await worldFile(server, 'claim')).projectId, projectId)
    assertEquals((await server.post('/worlds', { shareSlug: 'claim-2', projectId }, { bearer: place['owner'] })).status, 201, why('its owner token, as Bearer'))
    assert((await worldFile(server, 'claim')).members.every((member) => !member.createdBy), 'with sign-in off no token answers to an account')
  } finally {
    await server.stop()
  }
})

test('requests for one new name at once make one world: the others get a 409 and none of its tokens', async () => {
  const server = await startServer({ WORLD_STRICT_AUTH: '1' })
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    const projectId = (await server.post('/projects', { name: 'A Place' })).json<{ projectId: string }>().projectId
    const placeSlug = `project-${projectId}`
    assertEquals((await server.get(`/worlds/${placeSlug}`)).status, 200, why('the Place\'s world'))
    const place = await worldTokens(server, placeSlug)

    // Six holders of the Place's editor token ask for the same name at once. One world is made and one of them owns it.
    const same = await Promise.all(Array.from({ length: 6 }, (_, i) =>
      server.post('/worlds', { shareSlug: 'race', projectId, name: `Try ${i}` }, { token: place['editor'] })))
    assertEquals(same.map((reply) => reply.status).sort(), [201, 409, 409, 409, 409, 409], why('the same name at once'))
    const won = same.find((reply) => reply.status === 201)!.json<WorldFile & { name: string }>()
    const file = await worldFile(server, 'race')
    assertEquals(file.members.find((m) => m.role === 'owner')!.token, won.members.find((m) => m.role === 'owner')!.token,
      'the owner token handed out is the one on disk')
    assertEquals((JSON.parse(await fs.readFile(`${server.worldsDir}/race.json`, 'utf8')) as { name: string }).name, won.name,
      'no later request renamed it')
    for (const reply of same.filter((r) => r.status === 409)) assertFalse(reply.text.includes(file.members[0]!.token), 'a 409 carries no token')

    // A caller with no token may make a world for no Place. Racing a holder of the Place's editor token for one name, it
    // must never come away holding the owner token of a world bound to the Place.
    const [bound, unbound] = await Promise.all([
      server.post('/worlds', { shareSlug: 'contested', projectId }, { token: place['editor'] }),
      server.post('/worlds', { shareSlug: 'contested' }),
    ])
    assertEquals([bound.status, unbound.status].sort(), [201, 409], why('one of the two'))
    const contested = await worldFile(server, 'contested')
    assertEquals(contested.projectId, bound.status === 201 ? projectId : null, 'the world is the one its maker asked for')
  } finally {
    await server.stop()
  }
})

test('sign-in on: the tokens an account made stop working once it is off the allowlist; the owner\'s, the server\'s and a guest\'s links keep working', async (t) => {
  const appDir = await fs.mkdtemp(join(tmpdir(), 'scan-world-claims-'))
  const both = { ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: `${TEST_EMAIL},${LEFT_EMAIL}` }
  const ownerOnly = { ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: TEST_EMAIL }
  const owner = await companionSession()
  const leaving = await companionSession(LEFT_EMAIL)
  let server = await startServer(both, undefined, { appDir })
  t.after(async () => {
    await server.stop()
    await fs.rm(appDir, { recursive: true, force: true })
  })
  const why = (what: string) => `${what}\n${server.log()}`

  // The owner account makes a Place with a scan; its world is the server's.
  const made = await server.post('/projects', { name: 'Home' }, { bearer: owner })
  assertEquals(made.status, 201, why('POST /projects'))
  const projectId = made.json<{ projectId: string }>().projectId
  const placeSlug = `project-${projectId}`
  const scan = await fileScan(server, projectId, '1700000000002_home')
  assertEquals((await server.get(`/worlds/${placeSlug}`, { bearer: owner })).status, 200, why('the Place\'s world'))
  const place = await worldTokens(server, placeSlug)
  const defaults = await defaultWorldTokens(server)

  // Signed in, the second account is an editor of every world, so it may still make a world for the owner's Place.
  assertEquals((await server.post('/worlds', { shareSlug: placeSlug }, { bearer: leaving })).status, 400, why('the Place\'s own name, signed in'))
  const theirs = await server.post('/worlds', { shareSlug: 'their-world', projectId }, { bearer: leaving })
  assertEquals(theirs.status, 201, why('a world for the Place, by an allowlisted account'))
  assertFalse(theirs.text.includes(LEFT_EMAIL) || theirs.text.includes('createdBy'), 'the answer names no account')
  const their = Object.fromEntries(theirs.json<WorldFile>().members.map((member) => [member.role, member.token]))
  const key = await server.post(`/worlds/${placeSlug}/members`, { label: 'their agent' }, { bearer: leaving })
  assertEquals(key.status, 201, why('an agent key on the owner\'s Place'))
  const theirKey = key.json<{ token: string }>().token
  const viaToken = await server.post('/worlds/their-world/members', {}, { token: their['editor'] })
  assertEquals(viaToken.status, 201, why('an agent key made with their editor token alone'))
  const keyViaToken = viaToken.json<{ token: string }>().token
  const ours = await server.post('/worlds', { shareSlug: 'owner-world' }, { bearer: owner })
  assertEquals(ours.status, 201, why('the owner account\'s world'))
  const ourOwner = ours.json<WorldFile>().members.find((member) => member.role === 'owner')!.token
  // The owner account takes their world's commenter link back: the new one answers to the owner.
  const commenterId = (await worldFile(server, 'their-world')).members.find((member) => member.role === 'commenter')!.memberId
  const revoked = await server.post(`/worlds/their-world/members/${commenterId}/revoke`, {}, { bearer: owner })
  assertEquals(revoked.status, 200, why('revoke'))

  const file = await worldFile(server, 'their-world')
  const replacement = file.members.find((member) => member.role === 'commenter' && !member.revokedAt)!
  assertEquals(file.members.filter((member) => member.memberId !== replacement.memberId && member.expiresAt === null).map((member) => member.createdBy?.email),
    [LEFT_EMAIL, LEFT_EMAIL, LEFT_EMAIL, LEFT_EMAIL, LEFT_EMAIL], 'the world\'s links answer to the account that made it')
  assertEquals(replacement.createdBy?.email, TEST_EMAIL)
  assertEquals(file.members.find((member) => member.token === keyViaToken)?.createdBy?.email, LEFT_EMAIL, 'a key made with its token answers to it too')
  const placeFile = await worldFile(server, placeSlug)
  assertEquals(placeFile.members.find((member) => member.token === theirKey)?.createdBy?.email, LEFT_EMAIL)
  assert(placeFile.members.filter((member) => member.expiresAt === null).every((member) => member.createdBy?.email === TEST_EMAIL), 'the Place links answer to their issuer')
  const read = await server.get('/worlds/their-world', { token: their['owner'] })
  assertEquals(read.status, 200, why('their world, by its owner token'))
  assertFalse(read.text.includes(LEFT_EMAIL) || read.text.includes('createdBy'), 'a world read names no account')

  // Before: their owner token alone, with no session, opens the links and the owner's scan.
  assertEquals((await server.get('/worlds/their-world/share', { token: their['owner'] })).status, 200, why('share, before'))
  assertEquals((await server.get(`/worlds/their-world/scans/${scan}`, { token: their['viewer'] })).status, 200, why('the scan, before'))

  await server.stop()
  server = await startServer(ownerOnly, undefined, { appDir })
  assertEquals((await server.get('/worlds', { bearer: leaving })).status, 401, why('their session is refused'))
  for (const [what, path, token] of [
    ['their owner token, for the links', '/worlds/their-world/share', their['owner']],
    ['their editor token', '/worlds/their-world/share', their['editor']],
    ['their viewer token, for the owner\'s scan', `/worlds/their-world/scans/${scan}`, their['viewer']],
    ['their agent key on the owner\'s Place', `/worlds/${placeSlug}/scans/${scan}`, theirKey],
    ['a key made with their token', `/worlds/their-world/scans/${scan}`, keyViaToken],
  ] as const) {
    assertEquals((await server.get(path, { token })).status, 403, why(`after: ${what}`))
  }
  assertEquals((await worldFile(server, 'their-world')).members.filter((member) => member.revokedAt).map((member) => member.memberId), [commenterId],
    'nothing was revoked in the file: the refusal is made where a token is read')
  // The owner account's share panel offers fresh links under its own account and keeps its replacement.
  const panel = await server.get('/worlds/their-world/share', { bearer: owner })
  assertEquals(panel.status, 200, why('the owner account\'s share panel'))
  const offered = panel.json<{ links: Record<string, string> }>().links
  assertEquals(Object.keys(offered).sort(), ['commenter', 'editor', 'owner', 'scanner', 'viewer'])
  for (const token of Object.values(their)) assertFalse(panel.text.includes(token))
  assertEquals(new URL(offered['commenter']!).searchParams.get('token'), replacement.token)

  for (const [what, path, token] of [
    ['the owner account\'s own owner token', '/worlds/owner-world/share', ourOwner],
    ['the Place\'s owner link', `/worlds/${placeSlug}/share`, place['owner']!],
    ['the Place\'s view link, handed to a guest', `/worlds/${placeSlug}/scans/${scan}`, place['viewer']!],
    ['default\'s editor link', '/worlds/default/share', defaults['editor']!],
    ['the commenter link the owner account made', `/worlds/their-world/scans/${scan}`, replacement.token],
  ] as const) {
    assertEquals((await server.get(path, { token })).status, 200, why(`after: ${what}`))
  }

  // Back on the list, the account's tokens work again.
  await server.stop()
  server = await startServer(both, undefined, { appDir })
  assertEquals((await server.get('/worlds/their-world/share', { token: their['owner'] })).status, 200, why('back on the list'))
})
