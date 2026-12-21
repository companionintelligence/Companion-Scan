/**
 * The agent MCP endpoint against the real server (server_core_harness.ts), for what server/main.ts decides: which scans
 * the default world takes when it is built (F2 of the 2026-11-30 end-to-end test), and whether the model files
 * get_3d_model points at download with the agent's key once sign-in is on (F5), holding only what an answer may carry.
 * The agent's side is the SDK's own client over the real Streamable HTTP transport.
 */
import { assert, assertEquals } from './assert.ts'
import { test } from 'node:test'
import { rejects } from 'node:assert/strict'
import { Document, NodeIO } from '@gltf-transform/core'
import * as fs from 'node:fs/promises'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

import { FIXTURE_SECRETS, glbJson, scanGlb } from './agent_mcp_glb_fixture.ts'
import { companionSession, defaultWorldTokens, type RunningServer, SIGN_IN_ON, startServer, worldTokens } from './server_core_harness.ts'

type Structured = Record<string, unknown>

/** One tool's answer to an agent holding `key`, through the SDK client. A refusal throws. */
async function callTool(server: RunningServer, key: string, name: string, args: Record<string, unknown> = {}): Promise<Structured> {
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/api/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${key}` } },
  })
  const client = new Client({ name: 'test-agent', version: '1.0.0' })
  await client.connect(transport)
  try {
    await client.listTools()
    const result = await client.callTool({ name, arguments: args }) as { isError?: boolean; content: Array<{ text?: string }>; structuredContent?: Structured }
    if (result.isError) throw new Error(`${name} refused: ${result.content[0]?.text}`)
    return result.structuredContent!
  } finally {
    await client.close()
  }
}

/** A stored scan as an upload leaves it: its GLB and its sidecar. */
async function storedScan(scansDir: string, base: string, sidecar: Record<string, unknown>, glb: Uint8Array = new Uint8Array(2048)): Promise<void> {
  await fs.writeFile(`${scansDir}/${base}.glb`, glb)
  await fs.writeFile(`${scansDir}/${base}.json`, JSON.stringify(sidecar))
}

const place = (projectId: string, name: string) => ({ projectId, name, createdAt: 1, updatedAt: 1, floors: [] })

const sofa = { label: 'sofa', confidence: 0.9, worldPos: { x: 1, y: 0.4, z: 2 }, placement: 'depth' }

async function worldFile(server: RunningServer, slug: string): Promise<Structured & { scans: Array<Structured & { filename: string }> }> {
  return JSON.parse(await fs.readFile(`${server.worldsDir}/${slug}.json`, 'utf8'))
}

test('the default world takes no scan filed under a Place, and an agent never reads one an older build listed there (F2)', async () => {
  const server = await startServer({ AGENT_MCP: '1' }, async ({ scansDir, projectsFile }) => {
    await fs.writeFile(projectsFile, JSON.stringify([place('p1', 'Test Home')]))
    // Every scan with a sidecar is filed under the Place: the default world is first built while that is so (on the test
    // install, by the first upload's optimize job).
    await storedScan(scansDir, '1800000000000_home-walk', { projectId: 'p1', scanName: 'Home walk', capturedAt: '2026-11-10T18:00:00.000Z', detections: [sofa] })
    // From before Places: too small to pass as a scan, and filed under none, which the default world may still offer.
    await fs.writeFile(`${scansDir}/1700000000000_old.glb`, new Uint8Array(100))
  })
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    const tokens = await defaultWorldTokens(server)
    assertEquals((await worldFile(server, 'default')).scans.map((s) => s.filename), ['1700000000000_old.glb'], why('only the scan filed under no Place'))
    const own = await callTool(server, tokens['viewer']!, 'describe_place')
    assertEquals((own['scans'] as Structured[]).map((s) => s['name']), ['old'], why('describe_place'))

    // A default world an older build saved with the Place's scan in it: its file is left as it is (no migration), and
    // the agent's reads still keep to the scans filed under no Place.
    const home = await worldFile(server, 'project-p1').catch(async () => {
      assertEquals((await server.get('/worlds/project-p1')).status, 200, why('the Place\'s world is built on first read'))
      return await worldFile(server, 'project-p1')
    })
    const borrowed = home.scans.find((s) => s.filename === '1800000000000_home-walk.glb')
    assert(borrowed !== undefined, why('the Place\'s world holds its scan'))
    const saved = await worldFile(server, 'default')
    saved.scans.push(borrowed)
    await fs.writeFile(`${server.worldsDir}/default.json`, JSON.stringify(saved, null, 2))
    // A read refreshes the world: a world with no Place keeps every scan its file lists that still passes for a scan (the
    // tiny one from before Places does not, and goes, as it always has).
    assertEquals((await server.get('/worlds/default')).status, 200)
    assert((await worldFile(server, 'default')).scans.some((s) => s.filename === '1800000000000_home-walk.glb'), why('the saved row stays'))
    const read = await callTool(server, tokens['viewer']!, 'describe_place')
    assert(!JSON.stringify(read['scans']).includes('home-walk'), why(`the agent does not read it: ${JSON.stringify(read['scans'])}`))
    assertEquals(((read['objectCount'] as Structured)['value']), 0, why('nor count its objects'))
    const models = await callTool(server, tokens['viewer']!, 'get_3d_model')
    assert(!JSON.stringify(models['files']).includes('home-walk'), why('nor offer its GLB'))
    assertEquals((await server.get('/worlds/default/scans/1800000000000_home-walk.glb', { bearer: tokens['viewer'] })).status, 404, why('nor serve it on the world\'s scan route'))
  } finally {
    await server.stop()
  }
})

test('with sign-in on, every file get_3d_model lists downloads with the agent\'s key, only for its own Place, and holds nothing an answer may not (F5)', async () => {
  const server = await startServer({ ...SIGN_IN_ON, AGENT_MCP: '1' }, async ({ scansDir, worldsDir, projectsFile }) => {
    await fs.writeFile(projectsFile, JSON.stringify([place('p1', 'Test Home'), place('p2', 'Test Office')]))
    const glb = await scanGlb()
    await storedScan(scansDir, '1800000000000_home-walk', {
      projectId: 'p1', scanName: 'Home walk', capturedAt: '2026-11-10T18:00:00.000Z', detections: [sofa],
      calibrationMethod: 'two-point-ground', calibrationStatus: 'verified', geoAddress: '1 Fixture Street',
    }, glb)
    await storedScan(scansDir, '1800000000100_office-walk', { projectId: 'p2', scanName: 'Office walk', capturedAt: '2026-11-11T10:00:00.000Z', detections: [sofa] }, glb)
    const room = new Document()
    room.getRoot().setExtras({ roomReconstruction: { version: 1, epoch: 0, scale: 'metric', tracking: {
      version: 1, source: 'WildTrack3D', status: 'completed', tracks: [{
        id: 'wt-0-0-0', label: 'Sofa', epoch: 0, motion: 'uncertain', observations: [
          { frame: 2, timeMs: 50, center: [1, 0.4, 2], size: [2, 1, 1], rotation: [0, 0, 0, 1], score: 0.8 },
        ],
      }],
    } } })
    await fs.writeFile(scansDir + '/1800000000000_home-walk.room-model.bin', await new NodeIO().writeBinary(room))
    // What the export-world job leaves. An agent's whole-Place file is not this one.
    await fs.writeFile(`${worldsDir}/project-p1.world.glb`, glb)
  })
  const why = (what: string) => `${what}\n${server.log()}`
  try {
    // A Place's world is built on its first read, which with sign-in on needs a session. Its view-only link is an agent key.
    const session = { bearer: await companionSession() }
    assertEquals((await server.get('/worlds/project-p1', session)).status, 200, why('build the home\'s world'))
    assertEquals((await server.get('/worlds/project-p2', session)).status, 200, why('build the office\'s world'))
    const key = (await worldTokens(server, 'project-p1'))['viewer']!
    const otherKey = (await worldTokens(server, 'project-p2'))['viewer']!

    const homeScan = (await worldFile(server, 'project-p1')).scans[0]!.scanId
    const tracks = await callTool(server, key, 'get_object_tracks', { scan: homeScan })
    assertEquals(tracks['matched'], 1)
    assertEquals(tracks['basis'], 'estimated')
    assert(!JSON.stringify(tracks).includes('home-walk.room-model.bin'))
    await rejects(callTool(server, otherKey, 'get_object_tracks', { scan: homeScan }), /refused/)
    const scene = await callTool(server, key, 'query_scene_graph')
    const nodes = scene['nodes'] as Array<{ label: string }>
    assertEquals(scene['place'], 'project-p1')
    assert(nodes.some(node => node.label === 'sofa'), 'the agent graph includes the capture sidecar')
    assert(!nodes.some(node => node.label === 'person'), 'people are excluded from the graph')
    assert(!/earthPosition|sessionId|imageSha256|bboxPx|Fixture Street/.test(JSON.stringify(scene)))

    const files = (await callTool(server, key, 'get_3d_model'))['files'] as Array<{ path: string; format: string }>
    assertEquals(files.map((f) => f.format), ['world-glb', 'scan-glb'], why('the whole Place and the scan'))
    for (const file of files) {
      assert(file.path.startsWith('/') && !file.path.includes('://'), `a path, not a URL: ${file.path}`)
      const reply = await server.get(file.path, { bearer: key })
      assertEquals(reply.status, 200, why(`${file.format} ${file.path} with the agent's key: ${reply.text.slice(0, 200)}`))
      assertEquals(reply.headers.get('content-type'), 'model/gltf-binary')
      const json = glbJson(reply.body)
      const text = JSON.stringify(json)
      for (const secret of [...FIXTURE_SECRETS, '"geo', '"description', '"estimatedValue', '"currency', '"facts', '"thumbnail']) {
        assert(!text.includes(secret), why(`${secret} is in ${file.path}`))
      }
      // The GLB contains the chair and lamp. The separate capture sidecar also contributes a sofa tag.
      assertEquals((json.nodes ?? []).flatMap((node) => node.extras?.['label'] ? [node.extras['label']] : []), ['chair', 'lamp', 'sofa'], why(file.path))
      const sofaTag = json.nodes?.find(n=>n.extras?.label==='sofa')
      assert(sofaTag && sofaTag.mesh === undefined, 'Sidecar placeholders must not become measured geometry.')
      assert(!/observations3D|sessionId|imageSha256|bboxPx/.test(text), 'No source evidence in agent files')
    }

    const scanPath = files.find((f) => f.format === 'scan-glb')!.path
    assertEquals((await server.get(scanPath)).status, 401, why('no key: sign-in is on, so a scan is no open read'))
    assertEquals((await server.get(scanPath, { bearer: 'not-a-key' })).status, 401, why('a key that opens nothing'))
    assertEquals((await server.get(scanPath, { bearer: otherKey })).status, 404, why('the office\'s key does not open the home'))
    const office = scanPath.replace(/[^/]+$/, '1800000000100_office-walk.glb')
    assertEquals((await server.get(office, { bearer: key })).status, 404, why('the office\'s scan is not one of the home\'s'))
    assertEquals((await server.get('/scans/1800000000000_home-walk.glb', { bearer: key })).status, 401, why('/scans itself still needs a Companion session'))
  } finally {
    await server.stop()
  }
})
