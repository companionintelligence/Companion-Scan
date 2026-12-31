/**
 * How much of the box one agent key can hold at once. The 3D files get_3d_model names are written one at a time
 * (server/agent_mcp/model_export.ts `MODEL_BUILDS_AT_ONCE`), so a burst is answered 503 instead of reading 256 MiB of
 * stored GLB per request. query_scene_graph loads its graph in a slot of its own (server/main.ts `agentGraphReaders`),
 * so a key that loops it never takes the two the editor's scene-graph routes share.
 */
import { assert, assertEquals } from './assert.ts'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs/promises'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

import { handleAgentModelRequest } from '../../../server/agent_mcp/model_export.ts'
import type { PlaceSource } from '../../../server/agent_mcp/mcp_server.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import type { ScanManifest, WorldProject } from '../../../src/world/types.ts'
import { scanGlb } from './agent_mcp_glb_fixture.ts'
import { type RunningServer, startServer, worldTokens } from './server_core_harness.ts'

/**
 * Whether this machine makes a FIFO, which the scene-graph test holds a load on. Linux and macOS have mkfifo; Windows has
 * not. The mkfifo of Git for Windows makes a file that only its own programs read as one.
 */
async function canMakeAFifo(): Promise<boolean> {
  if (process.platform === 'win32') return false
  const root = await makeTempDir({ prefix: 'fifo-probe-' })
  try {
    execFileSync('mkfifo', [`${root}/probe`], { stdio: 'ignore' })
    return true
  } catch {
    return false
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
}
const CAN_MAKE_A_FIFO = await canMakeAFifo()

const SCAN = {
  scanId: 'scan-home', sessionId: 'session-home', filename: 'scan-home.glb', name: 'Home walk', capturedAt: '2026-11-10T18:00:00.000Z',
  localToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], calibrationMethod: 'two-point-ground', calibrationStatus: 'verified',
} as unknown as ScanManifest
const HOME = { worldId: 'world-home', name: 'Home', shareSlug: 'home', scans: [SCAN], things: [], thingObservations: [], members: [], jobs: [], editPatches: [] } as unknown as WorldProject

/** A Place source whose stored GLB is read only once the test lets it, so a request holds its build for as long as the test says. */
function heldSource(bytes: Uint8Array) {
  const waiting: Array<() => void> = []
  const source: PlaceSource = {
    places: async () => [HOME],
    keyExpiresAt: () => null,
    scans: async () => [],
    areas: async () => [],
    palette: async () => null,
    photo: async () => null,
    modelLinks: async () => [],
    scanModels: async () => [{ scan: SCAN, bytes: bytes.length, read: () => new Promise((resolve) => waiting.push(() => resolve(bytes))) }],
    redact: async (value) => value,
  }
  return {
    source,
    /** How many reads are waiting. */
    get reads() { return waiting.length },
    release() { for (const go of waiting.splice(0)) go() },
  }
}

test('a 3D file asked for while another is being written is answered busy, for the whole Place and for one scan alike', async () => {
  const held = heldSource(await scanGlb())
  const options = { source: held.source, photos: false, version: '1' }
  const first = handleAgentModelRequest(options, 'home', null)
  // The first request is reading its stored GLB: it holds the build.
  for (let i = 0; i < 50 && held.reads === 0; i++) await new Promise((resolve) => setTimeout(resolve, 10))
  assertEquals(held.reads, 1, 'the first request reads its GLB')
  try {
    for (const filename of [null, SCAN.filename]) {
      const busy = await Promise.race([
        handleAgentModelRequest(options, 'home', filename),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000)),
      ])
      assert(busy !== null, `${filename ?? 'place.glb'}: answered at once, not queued behind the first build`)
      assertEquals(busy.status, 503, filename ?? 'place.glb')
      assertEquals(busy.headers.get('Retry-After'), '5')
      assertEquals(busy.headers.get('Cache-Control'), 'private, no-store')
      assertEquals(await busy.json(), { error: 'Export busy. Try again shortly.' })
    }
    assertEquals(held.reads, 1, 'a refused request read nothing')
  } finally {
    held.release()
  }
  assertEquals((await first).status, 200, 'the first build finishes')
  // Its slot is given back: the next request is written.
  const next = handleAgentModelRequest(options, 'home', null)
  for (let i = 0; i < 50 && held.reads === 0; i++) await new Promise((resolve) => setTimeout(resolve, 10))
  held.release()
  const after = await next
  assertEquals(after.status, 200)
  assertEquals(after.headers.get('Content-Type'), 'model/gltf-binary')
})

type ToolAnswer = { isError?: boolean; content: Array<{ text?: string }> }

/** An agent's query_scene_graph on `place` with `key`, through the SDK client over the real transport. */
async function querySceneGraph(server: RunningServer, key: string, place: string): Promise<ToolAnswer> {
  const client = new Client({ name: 'busy-test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/api/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${key}` } },
  }))
  try {
    await client.listTools()
    return await client.callTool({ name: 'query_scene_graph', arguments: { place } }) as ToolAnswer
  } finally {
    await client.close()
  }
}

/** `promise`, or null once `ms` pass first. */
async function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([promise, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms) })])
  } finally {
    clearTimeout(timer)
  }
}

test("an agent looping query_scene_graph is answered busy and never takes the editor's scene-graph slots", { skip: !CAN_MAKE_A_FIFO && 'needs mkfifo' }, async () => {
  const place = (projectId: string, name: string) => ({ projectId, name, createdAt: 1, updatedAt: 1, floors: [] })
  const glb = await scanGlb()
  const server = await startServer({ AGENT_MCP: '1' }, async ({ scansDir, projectsFile }) => {
    await fs.writeFile(projectsFile, JSON.stringify([place('p1', 'Agent Home'), place('p2', 'Editor Office')]))
    for (const [base, projectId] of [['1800000000000_home-walk', 'p1'], ['1800000000100_office-walk', 'p2']] as const) {
      await fs.writeFile(`${scansDir}/${base}.glb`, glb)
      await fs.writeFile(`${scansDir}/${base}.json`, JSON.stringify({ projectId, scanName: base, capturedAt: '2026-11-10T18:00:00.000Z', detections: [] }))
    }
  })
  const why = (what: string) => `${what}\n${server.log()}`
  // The home scan's optimize manifest, made a FIFO: a graph load opens it once it holds a slot. It waits there until
  // the test opens the other end. Nothing else the agent's reads or the office's graph do opens it.
  const fifo = `${server.scansDir}/1800000000000_home-walk.manifest.json`
  const release = async () => {
    const end = await fs.open(fifo, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK).catch(() => null)
    await end?.close()
  }
  try {
    for (const slug of ['project-p1', 'project-p2']) assertEquals((await server.get(`/worlds/${slug}`)).status, 200, why(`build ${slug}`))
    const key = (await worldTokens(server, 'project-p1'))['viewer']!
    const editor = { bearer: (await worldTokens(server, 'project-p2'))['editor']! }
    assert(!(await querySceneGraph(server, key, 'project-p1')).isError, why('the agent reads the graph while nothing else does'))
    execFileSync('mkfifo', [fifo])

    const first = querySceneGraph(server, key, 'project-p1')
    const second = querySceneGraph(server, key, 'project-p1')
    // One of the two holds the agent's slot and waits on the FIFO. Before the fix both held one of the editor's two.
    const refused = await within(Promise.race([first, second]), 5000)
    const office = await server.get('/worlds/project-p2/scene-graph', editor)
    assertEquals(office.status, 200, why(`the editor's graph still answers while the agent's slot is full: ${office.text}`))
    assert(refused !== null, why('a second agent read at once is answered, not held'))
    assertEquals(refused.isError, true)
    assertEquals(refused.content[0]?.text, 'Could not verify the current scene. Retry after the scans finish loading.')

    await release()
    const answers = await Promise.all([first, second])
    assertEquals(answers.filter((answer) => answer.isError).length, 1, why('only the one that found the slot taken was refused'))
    await fs.rm(fifo)
    assert(!(await querySceneGraph(server, key, 'project-p1')).isError, why('the slot is given back'))
  } finally {
    await release()
    await server.stop()
  }
})
