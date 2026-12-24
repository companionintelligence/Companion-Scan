/**
 * POST /scans/:filename/splat-layer on the real server (server/main.ts deviceSplatOwnerGate, and the `/scans/*` guards
 * in front of it): only the scan's owner sends it a splat.
 *
 *   - Sign-in off: an owner token of the scan's own world, its Place's or `default`. No token is a 401 that names the
 *     owner token as missing, and a token of a lower role, one that is no member's, or the owner's of any other world, a
 *     403, as the owner's routes of a Place's visual maps answer. Anyone may make a world (POST /worlds) and holds its
 *     owner token, so a world the request names counts for nothing.
 *   - Sign-in on: the allowlisted Companion session the guard lets in; none is a 401 before the route is reached, which
 *     names the session as missing, an owner's link or not. A scan that records the account that made it takes that
 *     account's alone, another's being a 403 `not-owner`.
 *
 * Each mode's 401 is put through the apps' own words for it (src/viewer/device-splat-send.ts sendRefusalText), which must
 * ask only for what can work: with sign-in off, where nothing hands out the owner's link, that is sign-in.
 *
 * And what an upload leaves: the layer listed by GET /scans/:filename/layers and served no-store, replaced by the next.
 * The PLY conversion itself is tests/unit/server/device_splat.test.ts.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/server/server_core_device_splat.test.ts
 */
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { assert, assertEquals, assertGreater } from './assert.ts'
import { checkLayerContract } from '../../../server/layers/layer_contract.ts'
import type { ScanLayerRecord } from '../../../src/shared/scan-layers.ts'
import { arkitGaussians, pointsScanDocument, splatKitPly, writeGlb } from './layers_fixture.ts'
import { companionSession, defaultWorldTokens, type Reply, type RunningServer, SIGN_IN_ON, startServer, TEST_EMAIL, worldTokens } from './server_core_harness.ts'
import { sendRefusalText } from '../../../src/viewer/device-splat-send.ts'

const SCAN = '1700000000001_room.glb'
const LAYER = '1700000000001_room.splat.glb'
const PLACED = '1700000000002_placed.glb'
const OWNED = '1700000000003_owned.glb'

async function seed(dirs: { scansDir: string }): Promise<void> {
  await fs.writeFile(`${dirs.scansDir}/${SCAN}`, await writeGlb(pointsScanDocument(8)))
  await fs.writeFile(`${dirs.scansDir}/1700000000001_room.json`, JSON.stringify({ name: 'Room', pointCount: 8 }))
}

function send(
  server: RunningServer,
  query: string,
  ply: Uint8Array<ArrayBuffer>,
  opts: { token?: string; bearer?: string; contentType?: string; scan?: string } = {},
): Promise<Reply> {
  return server.request('POST', `/scans/${opts.scan ?? SCAN}/splat-layer?${query}`, {
    body: ply,
    headers: { 'Content-Type': opts.contentType ?? 'application/octet-stream' },
    ...(opts.token ? { token: opts.token } : {}),
    ...(opts.bearer ? { bearer: opts.bearer } : {}),
  })
}

test('device splat upload, sign-in off: an owner token of the scan\'s own world, and nothing less', async (t) => {
  const server = await startServer({}, seed)
  const why = (reply: Reply) => `${reply.status} ${reply.text}\n${server.log()}`
  try {
    const tokens = await defaultWorldTokens(server)
    const ply = splatKitPly(arkitGaussians(4))

    await t.test('no token, a lower role, a token that is no member\'s, or another world\'s owner, is refused, and no layer is made', async () => {
      // worldAccess's refusal, as the visual map routes give it, naming what is missing. Nothing here gives anyone the
      // owner's link (Share hands out none with sign-in off), so the apps say the send needs sign-in, not that link.
      const none = await send(server, 'trained=scan-session', ply)
      assertEquals([none.status, none.json<{ code: string }>().code], [401, 'needs-owner-token'], why(none))
      const words = sendRefusalText(none.status, none.json())
      assert(/needs sign-in, which is off on this server/.test(words) && !/owner's link/.test(words), words)
      for (const role of ['editor', 'viewer', 'commenter', 'scanner']) {
        const lower = await send(server, 'trained=scan-session', ply, { token: tokens[role]! })
        assertEquals(lower.status, 403, `${role}: ${why(lower)}`)
        assertEquals(sendRefusalText(lower.status, lower.json()), `This link isn't the scan owner's. ${words}`)
      }
      const stranger = await send(server, 'trained=scan-session', ply, { token: 'not-a-member-token' })
      assertEquals(stranger.status, 403, why(stranger))
      // A world anyone made lists the scans of no Place, this one among them, and its maker holds its owner token: that
      // makes them no owner of the scan, even when the request names their world.
      const made = await server.request('POST', '/worlds', { json: { shareSlug: 'anyones' } })
      assertEquals(made.status, 201, why(made))
      // The answer to whoever made it holds the new world's tokens, the owner's among them.
      const answered = made.json<{ members: Array<{ role: string; token: string }> }>().members
      const anyones = await worldTokens(server, 'anyones')
      assertEquals(answered.find((member) => member.role === 'owner')?.token, anyones['owner'])
      const listed = (await server.get('/worlds/anyones', { token: anyones['owner']! })).json<{ scans: Array<{ filename: string }> }>()
      assert(listed.scans.some((scan) => scan.filename === SCAN), JSON.stringify(listed.scans))
      const maker = await send(server, 'trained=scan-session&world=anyones', ply, { token: anyones['owner']! })
      assertEquals(maker.status, 403, why(maker))
      const layers = await server.get(`/scans/${SCAN}/layers`)
      assertEquals(layers.json<{ layers: unknown[] }>().layers, [])
    })

    await t.test('a form post, which a page on another site may send without asking first, is refused and makes no layer', async () => {
      // The PLY as a file in a real multipart form, sent with the owner's token: only its content type refuses it.
      const form = new FormData()
      form.append('splat', new Blob([ply]), 'splat.ply')
      const encoded = new Response(form)
      const contentType = encoded.headers.get('content-type') ?? ''
      assert(contentType.startsWith('multipart/form-data; boundary='), contentType)
      const posted = await send(server, 'trained=scan-session', new Uint8Array(await encoded.arrayBuffer()), { token: tokens['owner']!, contentType })
      assertEquals([posted.status, posted.json<{ code: string }>().code], [415, 'bad-content-type'], why(posted))
      assertEquals((await fs.readdir(server.scansDir)).filter((name) => name.includes('.splat.glb') || name.includes('.layers.json')), [])
      assertEquals((await server.get(`/scans/${SCAN}/layers`)).json<{ layers: unknown[] }>().layers, [])
    })

    let first: ScanLayerRecord
    await t.test('the owner\'s token makes the layer, listed and served afresh', async () => {
      const made = await send(server, 'trained=scan-session', ply, { bearer: tokens['owner']! })
      assertEquals(made.status, 201, why(made))
      first = made.json<{ layer: ScanLayerRecord }>().layer
      assertEquals([first.count, first.source.job, first.file], [4, 'device-upload', LAYER])
      assertEquals((await server.get(`/scans/${SCAN}/layers`)).json<{ layers: ScanLayerRecord[] }>().layers, [first])
      const file = await server.get(`/scans/${LAYER}`)
      assertEquals(file.status, 200, why(file))
      assertEquals(file.headers.get('cache-control'), 'private, no-store')
      assertEquals(checkLayerContract(file.body), [])
      // The layer is no scan of its own.
      const listed = (await server.get('/scans')).json<Array<{ filename: string }>>().map((entry) => entry.filename)
      assert(listed.includes(SCAN) && !listed.includes(LAYER), JSON.stringify(listed))
    })

    await t.test('a second upload replaces it, with a later createdAt', async () => {
      const again = await send(server, 'trained=own-session', splatKitPly(arkitGaussians(7)), { token: tokens['owner']! })
      assertEquals(again.status, 200, why(again))
      const { layer, replaced } = again.json<{ layer: ScanLayerRecord; replaced: boolean }>()
      assert(replaced)
      assertEquals([layer.id, layer.count, layer.source['placement']], ['gaussian-splat', 7, 'unaligned'])
      assertGreater(Date.parse(layer.createdAt), Date.parse(first.createdAt))
      assertEquals((await server.get(`/scans/${SCAN}/layers`)).json<{ layers: ScanLayerRecord[] }>().layers, [layer])
    })

    await t.test('a deleted scan takes its layer with it, and takes none after', async () => {
      const deleted = await server.request('DELETE', `/scans/${SCAN}`)
      assertEquals(deleted.status, 200, why(deleted))
      const after = await send(server, 'trained=scan-session', ply, { token: tokens['owner']! })
      assertEquals(after.status, 404, why(after))
      const left = await fs.readdir(server.scansDir)
      assert(!left.some((name) => name.startsWith('1700000000001_room')), JSON.stringify(left))
    })
  } finally {
    await server.stop()
  }
})

test('device splat upload, sign-in off: a scan filed under a Place takes the owner of its Place\'s world, and no other', async () => {
  const server = await startServer({}, seed)
  const why = (reply: Reply) => `${reply.status} ${reply.text}\n${server.log()}`
  try {
    const place = (await server.post('/projects', { name: 'A Place' })).json<{ projectId: string }>().projectId
    const slug = `project-${place}`
    await fs.writeFile(`${server.scansDir}/${PLACED}`, await writeGlb(pointsScanDocument(8)))
    await fs.writeFile(`${server.scansDir}/1700000000002_placed.json`, JSON.stringify({ projectId: place, name: 'Placed', pointCount: 8 }))
    const read = await server.get(`/worlds/${slug}`)
    assertEquals(read.status, 200, why(read))
    const ply = splatKitPly(arkitGaussians(3))
    // The default world's owner owns the scans filed under no Place, not this one.
    const defaults = await defaultWorldTokens(server)
    const fromDefault = await send(server, 'trained=scan-session', ply, { token: defaults['owner']!, scan: PLACED })
    assertEquals(fromDefault.status, 403, why(fromDefault))
    // Nor does a world anyone makes for the same Place, which lists the Place's scans.
    const made = await server.request('POST', '/worlds', { json: { shareSlug: 'same-place', projectId: place } })
    assertEquals(made.status, 201, why(made))
    const sameplace = await worldTokens(server, 'same-place')
    const fromMade = await send(server, 'trained=scan-session&world=same-place', ply, { token: sameplace['owner']!, scan: PLACED })
    assertEquals(fromMade.status, 403, why(fromMade))
    assertEquals(await fs.readdir(server.scansDir).then((names) => names.filter((name) => name.includes('.splat.glb'))), [])
    const owner = await send(server, 'trained=scan-session', ply, { token: (await worldTokens(server, slug))['owner']!, scan: PLACED })
    assertEquals(owner.status, 201, why(owner))
    assertEquals(owner.json<{ layer: ScanLayerRecord }>().layer.file, '1700000000002_placed.splat.glb')
  } finally {
    await server.stop()
  }
})

test('device splat upload, sign-in on: a scan that records its owner takes that account\'s splat alone', async () => {
  const OTHER = 'other@example.com'
  const WALK = 'walk-session-1.glb'
  const server = await startServer({ ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: `${TEST_EMAIL},${OTHER}` }, async (dirs) => {
    await seed(dirs)
    const owner = { sub: `sub-${TEST_EMAIL}`, email: TEST_EMAIL }
    // An upload records its owner in the sidecar (scan_owner.ts) ...
    await fs.writeFile(`${dirs.scansDir}/${OWNED}`, await writeGlb(pointsScanDocument(8)))
    await fs.writeFile(`${dirs.scansDir}/1700000000003_owned.json`, JSON.stringify({ name: 'Owned', owner }))
    // ... and a walk's model, made by a job, only in its capture session's record.
    await fs.writeFile(`${dirs.scansDir}/${WALK}`, await writeGlb(pointsScanDocument(8)))
    await fs.mkdir(`${dirs.sessionsDir}/walk-session-1`, { recursive: true })
    await fs.writeFile(`${dirs.sessionsDir}/walk-session-1/session.json`, JSON.stringify({ sessionId: 'walk-session-1', glbFilename: WALK, owner }))
  })
  const why = (reply: Reply) => `${reply.status} ${reply.text}\n${server.log()}`
  try {
    const ply = splatKitPly(arkitGaussians(3))
    const mine = await companionSession()
    const theirs = await companionSession(OTHER)
    for (const scan of [OWNED, WALK]) {
      for (const query of ['trained=scan-session', 'trained=scan-session&check=1']) {
        const refused = await send(server, query, ply, { bearer: theirs, scan })
        assertEquals([refused.status, refused.json<{ code: string }>().code], [403, 'not-owner'], why(refused))
        assert(!refused.text.includes(TEST_EMAIL), 'the refusal does not say whose it is')
        const words = sendRefusalText(refused.status, refused.json())
        assert(/account that made this scan/i.test(words) && !/link/.test(words), words)
      }
      const layer = `${server.scansDir}/${scan.replace(/\.glb$/, '.splat.glb')}`
      assertEquals(await fs.stat(layer).then(() => true, () => false), false, 'and nothing is made')
      const owner = await send(server, 'trained=scan-session', ply, { bearer: mine, scan })
      assertEquals(owner.status, 201, why(owner))
    }
    // A malformed owner is not a legacy record. Neither preflight nor upload may overwrite this layer.
    const path = `${server.scansDir}/1700000000003_owned.json`
    for (const owner of [null, {}, { email: TEST_EMAIL }]) {
      await fs.writeFile(path, JSON.stringify({ owner }))
      for (const query of ['trained=scan-session', 'trained=scan-session&check=1']) {
        const refused = await send(server, query, ply, { bearer: mine, scan: OWNED })
        assertEquals([refused.status, refused.json<{ code: string }>().code], [403, 'not-owner'], why(refused))
      }
    }
    await fs.writeFile(path, '{"owner":')
    const unreadable = await send(server, 'trained=scan-session', ply, { bearer: mine, scan: OWNED })
    assertEquals(unreadable.status, 503, why(unreadable))
    // A scan that records no owner is every allowlisted account's.
    const unowned = await send(server, 'trained=scan-session', ply, { bearer: theirs })
    assertEquals(unowned.status, 201, why(unowned))
  } finally {
    await server.stop()
  }
})

test('device splat upload, sign-in on: the allowlisted session the guard lets in', async () => {
  const server = await startServer(SIGN_IN_ON, seed)
  const why = (reply: Reply) => `${reply.status} ${reply.text}\n${server.log()}`
  try {
    const ply = splatKitPly(arkitGaussians(3))
    // The guard's refusal names the session as missing, and the words an app shows for it ask for that alone.
    const anonymous = await send(server, 'trained=scan-session', ply)
    assertEquals([anonymous.status, anonymous.json<{ code: string }>().code], [401, 'needs-session'], why(anonymous))
    const words = sendRefusalText(anonymous.status, anonymous.json())
    assert(/Sign in with your Companion Account/.test(words) && !/link/.test(words), words)
    // An owner's link cannot help here: its token is no session, and a URL token never counts for a POST.
    const linked = await send(server, 'trained=scan-session', ply, { token: (await defaultWorldTokens(server))['owner']! })
    assertEquals([linked.status, linked.json<{ code: string }>().code], [401, 'needs-session'], why(linked))
    const outsider = await send(server, 'trained=scan-session', ply, { bearer: await companionSession('someone-else@example.com') })
    assertEquals([outsider.status, outsider.json<{ code: string }>().code], [401, 'needs-session'], why(outsider))
    const owner = await send(server, 'trained=scan-session', ply, { bearer: await companionSession() })
    assertEquals(owner.status, 201, why(owner))
    assertEquals(owner.json<{ layer: ScanLayerRecord }>().layer.count, 3)
  } finally {
    await server.stop()
  }
})
