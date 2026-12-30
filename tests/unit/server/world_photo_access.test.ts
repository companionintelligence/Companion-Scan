/**
 * Who a Place's photos and values open to, over HTTP against the real server (server_core_harness.ts), with sign-in on:
 *
 *  - A legacy agent key (a viewer member made for an agent, which expires and has no scope) opens no world route and no
 *    camera frame, whatever the agent switches say: it works on the agent surfaces alone, as a scoped key does. The
 *    view-only link it was made beside keeps everything.
 *  - A scan filed into a Place stays listed in the default world's file (the default world keeps every scan it lists), but
 *    its photos open to the Place it is filed under, not to the default world's link: the rule the Place's scan files
 *    already keep (`GET /worlds/:slug/scans/...`).
 */
import { assert, assertEquals, assertMatch } from './assert.ts'
import { companionSession, defaultWorldTokens, type RunningServer, SIGN_IN_ON, startServer, worldTokens } from './server_core_harness.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

const SESSION = 'sess-photo-walk'
const FILE = 'photo-walk.glb'
const KEYFRAME = `/sessions/${SESSION}/keyframes/kf-00000.jpg`

type Row = { facts: Record<string, unknown> | null; factSources: Record<string, unknown> | null; photos: unknown[] }

/** One walk with a keyframe and a valued drill, taken into the default world. Its scan id. */
async function walkInDefaultWorld(server: RunningServer, session: string): Promise<string> {
  await fs.mkdir(`${server.sessionsDir}/${SESSION}`, { recursive: true })
  await fs.writeFile(`${server.sessionsDir}/${SESSION}/kf-00000.jpg`, new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))
  await fs.writeFile(`${server.scansDir}/${FILE}`, 'glb')
  await fs.writeFile(`${server.scansDir}/photo-walk.json`, JSON.stringify({
    sessionId: SESSION,
    detections: [{
      label: 'drill', objectId: 'drill_001', worldPos: { x: 0, y: 0.5, z: -1 }, confidence: 0.9,
      facts: { brand: 'DeWalt', estimatedValue: 120, currency: 'USD' },
      factSources: { brand: 'vision', estimatedValue: 'vision', currency: 'vision' },
    }],
  }))
  const world = (await server.get('/worlds/default', { bearer: session })).json<{ scans: Array<{ scanId: string; filename: string; sessionId?: string }> }>()
  const scan = world.scans.find((row) => row.filename === FILE)
  assert(scan, `the default world takes the walk in\n${server.log()}`)
  assertEquals(scan.sessionId, SESSION)
  return scan.scanId
}

async function agentKey(server: RunningServer, session: string): Promise<string> {
  const made = await server.post('/worlds/default/members', { days: 7, label: 'An agent' }, { bearer: session })
  assertEquals(made.status, 201, made.text)
  return made.json<{ token: string }>().token
}

async function inventory(server: RunningServer, token: string): Promise<Row[]> {
  const reply = await server.get('/worlds/default/inventory', { token })
  assertEquals(reply.status, 200, reply.text)
  return reply.json<{ rows: Row[] }>().rows
}

// A legacy agent key (a viewer member made for an agent, which expires and has no scope) works only on the agent surfaces,
// the agent MCP server and the scan assist reads (tests/unit/server/agent_mcp_key_routes.test.ts, assist_route.test.ts).
// Like a scoped key, it opens no world route and no photo, so it cannot read past what the agent MCP server's switches
// keep from it. The switches are on here, so the refusal is not theirs.
test('a legacy agent key opens no world route and no photo, whatever the agent switches say; the view-only link keeps them', async () => {
  const server = await startServer({ ...SIGN_IN_ON, AGENT_MCP_PHOTOS: '1', AGENT_MCP_VALUES: '1' })
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    const session = await companionSession()
    const scanId = await walkInDefaultWorld(server, session)
    const link = (await defaultWorldTokens(server))['viewer']!
    const key = await agentKey(server, session)
    const read = [
      '/worlds/default', '/worlds/default/patches', `/worlds/default/frames/${scanId}`, '/worlds/default/inventory',
      '/worlds/default/summary.md', `/worlds/default/scans/${FILE}`,
    ]
    // The two downloads past the access check have nothing to give here (no export was built, the GLB is not a model).
    const downloads = ['/worlds/default/export.glb', `/worlds/default/scans/${scanId}/tagged.glb`]

    assertEquals((await server.get(KEYFRAME, { token: link })).status, 200, why('the photo, view-only link'))
    for (const path of read) assertEquals((await server.get(path, { token: link })).status, 200, why(`${path}, view-only link`))
    for (const path of downloads) {
      const status = (await server.get(path, { token: link })).status
      assert(status !== 401 && status !== 403, why(`${path}, view-only link: ${status}`))
    }
    assertEquals((await inventory(server, link)).map((row) => row.facts?.['estimatedValue']), [120], 'the link sees the value')

    for (const as of [{ token: key }, { bearer: key }]) {
      assertEquals((await server.get(KEYFRAME, as)).status, 401, why(`the photo, agent key ${Object.keys(as)[0]}`))
      for (const path of [...read, ...downloads]) {
        const reply = await server.get(path, as)
        assertEquals(reply.status, 403, why(`${path}, agent key ${Object.keys(as)[0]}`))
        assertMatch(reply.text, /Invalid or expired world token/)
      }
    }
    // A signed-in account beside the key is a person, not an agent.
    assertEquals((await server.get(`/worlds/default/frames/${scanId}?token=${encodeURIComponent(key)}`, { bearer: session })).status, 200, why('key and account'))
  } finally {
    await server.stop()
  }
})

test('a scan filed into a Place opens its photos, frames and things to that Place, not to the default world that still lists it', async () => {
  const server = await startServer(SIGN_IN_ON)
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    const session = await companionSession()
    const scanId = await walkInDefaultWorld(server, session)
    const defaultLink = (await defaultWorldTokens(server))['viewer']!
    assertEquals((await server.get(KEYFRAME, { token: defaultLink })).status, 200, why('before filing, the default world\'s link'))

    const made = await server.post('/projects', { name: 'Workshop' }, { bearer: session })
    assertEquals(made.status, 201, why('a Place'))
    const projectId = made.json<{ projectId: string }>().projectId
    const filed = await server.request('PATCH', `/projects/${projectId}/scans/${scanId}`, { bearer: session, json: { acceptFrameMismatch: true } })
    assertEquals(filed.status, 200, why('file the walk into the Place'))

    // The default world's file still lists it after its own read: a world that is no Place's keeps every scan it lists.
    const stillListed = (await server.get('/worlds/default', { bearer: session })).json<{ scans: Array<{ filename: string }> }>()
    assert(stillListed.scans.some((scan) => scan.filename === FILE), why('the default world still lists the walk'))
    const refused = await server.get(KEYFRAME, { token: defaultLink })
    assertEquals(refused.status, 403, why('after filing, the default world\'s link'))

    // Nor does it give that link the scan's frames, its things or its room in the summary: their photos would not open.
    assertEquals((await server.get(`/worlds/default/frames/${scanId}`, { token: defaultLink })).status, 404, why('the default world\'s frames'))
    assertEquals(await inventory(server, defaultLink), [], 'the default world\'s inventory')
    assertEquals((await server.get(`/worlds/default/summary.md?scan=${scanId}`, { token: defaultLink })).status, 404, why('its summary'))
    // A session reads every row of the default world, as before.
    assertEquals((await server.get(`/worlds/default/frames/${scanId}`, { bearer: session })).status, 200, why('the frames, a session'))
    assertEquals((await server.get('/worlds/default/inventory', { bearer: session })).json<{ rows: Row[] }>().rows.length, 1, 'the inventory, a session')

    const slug = `project-${projectId}`
    const place = (await server.get(`/worlds/${slug}`, { bearer: session })).json<{ scans: Array<{ scanId: string }> }>()
    const placeLink = (await worldTokens(server, slug))['viewer']!
    assertEquals((await server.get(KEYFRAME, { token: placeLink })).status, 200, why('the Place\'s link'))
    assertEquals((await server.get(`/worlds/${slug}/frames/${place.scans[0]!.scanId}`, { token: placeLink })).status, 200, why('the Place\'s frames'))
    assertEquals((await server.get(`/worlds/${slug}/inventory`, { token: placeLink })).json<{ rows: Row[] }>().rows.length, 1, 'the Place\'s inventory')
    assertEquals((await server.get(KEYFRAME, { bearer: session })).status, 200, why('a session, as before'))
  } finally {
    await server.stop()
  }
})

// A sidecar that is there but cannot be read says nothing of where its scan is filed. Read as no Place's, it opened a
// scan filed into a Place to the default world's link again. It is filed nowhere instead, as the world export has it.
test('a filed scan whose sidecar cannot be read opens no photo to the default world\'s link', async () => {
  const server = await startServer(SIGN_IN_ON)
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    const session = await companionSession()
    const scanId = await walkInDefaultWorld(server, session)
    const defaultLink = (await defaultWorldTokens(server))['viewer']!
    const made = await server.post('/projects', { name: 'Workshop' }, { bearer: session })
    assertEquals(made.status, 201, why('a Place'))
    const projectId = made.json<{ projectId: string }>().projectId
    const filed = await server.request('PATCH', `/projects/${projectId}/scans/${scanId}`, { bearer: session, json: { acceptFrameMismatch: true } })
    assertEquals(filed.status, 200, why('file the walk into the Place'))
    assertEquals((await server.get(KEYFRAME, { token: defaultLink })).status, 403, why('after filing'))

    await fs.writeFile(`${server.scansDir}/photo-walk.json`, '{ "sessionId": "sess-photo-walk", "projectId": ')
    // The keyframe check reads the world's file as stored, which still lists the scan, and reads the sidecar as the owner
    // checks do: one that cannot be read is a 503, not a photo.
    assertEquals((await server.get(KEYFRAME, { token: defaultLink })).status, 503, why('the photo, the sidecar cut short'))
    // The world routes read the world through its refresh, which drops the scan, so they have nothing of it to give.
    assertEquals((await server.get(`/worlds/default/frames/${scanId}`, { token: defaultLink })).status, 404, why('its frames'))
    assertEquals((await server.get('/worlds/default/scans/photo-walk.glb', { token: defaultLink })).status, 404, why('its GLB'))
    assertEquals((await server.get(KEYFRAME, { bearer: session })).status, 200, why('a session, as before'))
  } finally {
    await server.stop()
  }
})
