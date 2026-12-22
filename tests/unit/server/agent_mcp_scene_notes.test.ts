/**
 * query_scene_graph and the text people type on objects in the Place editor (server/agent_mcp/scene_read.ts). Its answer
 * goes to the agent's model, which may be hosted, and docs/operations/AGENT_MCP.md promises that notes never go with
 * it: an overlay passes as its kind only, and a state value only when it is true, false, a number or one of a few fixed
 * words (on, off, open, closed, yes, no, locked, unlocked). The test drives the real scene edits and the SDK's own
 * client over the real transport, so the answer checked is the one an agent gets.
 * The 3D model file get_3d_model names is written from a Place export that does carry the overlay text and the state
 * (server/agent_mcp/model_export.ts), so it is checked too.
 */
import { assert, assertEquals } from './assert.ts'
import { after, test } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

import { redactForAssist } from '../../../server/assist/assist_redaction.ts'
import { handleAgentMcpRequest, type PlaceSource } from '../../../server/agent_mcp/mcp_server.ts'
import { agentModel } from '../../../server/agent_mcp/model_export.ts'
import { sceneGraphForAgent, STATE_WORDS } from '../../../server/agent_mcp/scene_read.ts'
import { buildSceneGraph, editSceneGraph, type SceneTag } from '../../../server/scene_graph/graph.ts'
import { collectSceneTags } from '../../../server/scene_graph/integration.ts'
import { composeWorldDocument, readScanGlb } from '../../../server/world_export.ts'
import { glbJson, scanGlb } from './agent_mcp_glb_fixture.ts'
import { identityMatrix } from '../../../src/world/geo.ts'
import type { SceneGraph } from '../../../src/world/scene-graph.ts'
import type { ScanManifest, WorldProject } from '../../../src/world/types.ts'

/** What people typed on the monitor. None of it may reach the agent's model. */
const NOTE = 'Spare key is under the blue pot by the back door'
const LABEL = 'Grandma Ruth room, nurse visits Tuesdays'
const DASHBOARD = 'Router admin password hunter2'
const PROSE_STATE = 'Leaking since Monday, landlord not told yet'
const STATE_EVIDENCE = 'Saw it on the night camera'
const RELATION_EVIDENCE = 'Wedged on the desk since the move'
const TYPED = [NOTE, LABEL, DASHBOARD, PROSE_STATE, STATE_EVIDENCE, RELATION_EVIDENCE]

/**
 * States on the desk: each word of the closed list as a person might type it, the editor's own example ("Power", "Off")
 * first, and the agent's reading of each. Then text that starts with one of the words, which stays withheld.
 */
const WORD_STATES: Array<readonly [string, string, string | null]> = [
  ['Power', 'Off', 'off'],
  ['Lamp', 'ON', 'on'],
  ['Door', 'Closed', 'closed'],
  ['Window', 'open', 'open'],
  ['Drawer', 'Locked', 'locked'],
  ['Safe', 'UNLOCKED', 'unlocked'],
  ['Plugged in', 'Yes', 'yes'],
  ['Occupied', 'no', 'no'],
  ['Shutter', 'Open 24 hours', null],
  ['Gate', 'not locked', null],
  ['Fan', 'Off!', null],
  ['Heater', 'on low', null],
]

const SCAN = {
  scanId: 'scan-home',
  name: 'Living room walk',
  filename: 'scan-home.glb',
  capturedAt: '2026-12-01T12:00:00.000Z',
  placementSource: 'place-frame',
  calibrationFrameId: 'frame-1',
  localToWorld: identityMatrix(),
  scaleKind: 'metric',
} as unknown as ScanManifest

const HOME = {
  worldId: 'world-home',
  projectId: 'project-home',
  name: 'Home',
  shareSlug: 'home',
  scans: [SCAN],
  things: [],
  thingObservations: [],
  members: [],
  jobs: [],
  editPatches: [],
} as unknown as WorldProject

const TAGS: SceneTag[] = [
  { scanId: 'scan-home', objectId: 'display', label: 'monitor', scanPosition: { x: 1, y: 2, z: 0 } },
  { scanId: 'scan-home', objectId: 'table', label: 'desk', scanPosition: { x: 1, y: 1, z: 0 } },
]

/** The monitor and the desk confirmed in the editor, then everything a person can type on the monitor. */
function reviewedScene(): SceneGraph {
  let state = HOME.sceneGraph
  let graph = buildSceneGraph(HOME, TAGS, state)
  const edit = (patch: Record<string, unknown>) => {
    state = editSceneGraph(graph, state, { ...patch, expectedRevision: graph.revision, expectedVersion: graph.version },
      '2026-12-02T09:00:00.000Z')
    graph = buildSceneGraph(HOME, TAGS, state)
  }
  const id = (label: string) => graph.nodes.find((n) => n.label === label)!.id
  edit({ op: 'confirm', id: id('monitor') })
  edit({ op: 'confirm', id: id('desk') })
  const monitor = id('monitor')
  edit({ op: 'relate', id: monitor, to: id('desk'), relation: 'on', evidence: RELATION_EVIDENCE })
  edit({ op: 'state', id: monitor, key: 'status', value: PROSE_STATE, evidence: STATE_EVIDENCE })
  edit({ op: 'state', id: monitor, key: 'power', value: 'standby' })
  edit({ op: 'state', id: monitor, key: 'muted', value: 'TRUE' })
  edit({ op: 'state', id: monitor, key: 'brightness', value: '72.5' })
  edit({ op: 'state', id: monitor, key: 'offset', value: '-3' })
  edit({ op: 'state', id: monitor, key: 'version', value: '1.2.3' })
  // Numbers that would change on the way: the agent would read 42 and 12345678901234567000.
  edit({ op: 'state', id: monitor, key: 'code', value: '0042' })
  edit({ op: 'state', id: monitor, key: 'serial', value: '12345678901234567890' })
  edit({ op: 'annotate', id: monitor, kind: 'note', title: NOTE, offset: { x: 0, y: 0.4, z: 0 } })
  edit({ op: 'annotate', id: monitor, kind: 'label', title: LABEL, offset: { x: 0.45, y: 0, z: 0 } })
  edit({ op: 'annotate', id: monitor, kind: 'dashboard', title: DASHBOARD, offset: { x: 0, y: -0.4, z: 0 } })
  for (const [key, value] of WORD_STATES) edit({ op: 'state', id: id('desk'), key, value })
  return graph
}

function source(): PlaceSource {
  return {
    places: async () => [HOME],
    keyExpiresAt: () => null,
    scans: async () => [{ scan: SCAN, meta: { detections: [] } }],
    areas: async () => [],
    palette: async () => null,
    photo: async () => null,
    modelLinks: async () => [],
    scanModels: async () => [],
    redact: async (value) => redactForAssist(value, [], []),
  }
}

const open: Client[] = []
after(async () => {
  for (const client of open) await client.close().catch(() => {})
})

async function connect(graph: SceneGraph): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL('https://scan.example.ts.net:5173/api/mcp'), {
    fetch: (url, init) =>
      handleAgentMcpRequest(new Request(url, init), {
        source: source(),
        sceneGraph: async () => graph,
        photos: false,
        version: '9.9.9',
      }),
  })
  const client = new Client({ name: 'scene-notes-test', version: '1.0.0' })
  await client.connect(transport)
  open.push(client)
  // The client checks each answer against the tool's output schema once it has listed the tools.
  await client.listTools()
  return client
}

type Node = {
  label: string
  reviewRequired: boolean
  state: Array<{ key: string; value: unknown; observedAt: string }>
  overlays: Array<Record<string, unknown>>
}

test('the scene fixture holds every typed text the agent must not see', () => {
  const graph = reviewedScene()
  const stored = JSON.stringify(graph)
  for (const text of TYPED) assert(stored.includes(text), `the fixture lost ${text}`)
  assertEquals(graph.annotations.filter((a) => !a.stale).map((a) => a.kind), ['note', 'label', 'dashboard'])
})

test('query_scene_graph never sends the text of a note, label or dashboard, or a state value written as words', async () => {
  const client = await connect(reviewedScene())
  const result = await client.callTool({ name: 'query_scene_graph', arguments: { place: 'home' } })
  assert(!result.isError, JSON.stringify(result.content).slice(0, 300))
  // The structured answer and its text copy are both what the model reads.
  const sent = JSON.stringify(result)
  for (const text of TYPED) assert(!sent.includes(text), `"${text}" reached the agent`)
  for (const word of ['Spare key', 'hunter2', 'Grandma', 'landlord', 'standby', '1.2.3', '24 hours', 'not locked', 'Off!', 'on low']) {
    assert(!sent.includes(word), `"${word}" reached the agent`)
  }
})

test('query_scene_graph still gives object names, review flags, overlay kinds, state keys, numbers, booleans and relations', async () => {
  const graph = reviewedScene()
  const client = await connect(graph)
  const output = (await client.callTool({ name: 'query_scene_graph', arguments: { place: 'home' } }))
    .structuredContent as { matched: number; nodes: Node[]; relations: Array<Record<string, unknown>>; notes: string[] }
  assertEquals(output.matched, 2)
  const monitor = output.nodes.find((n) => n.label === 'monitor')!
  assert(monitor, 'the monitor is listed by name')
  assertEquals(monitor.reviewRequired, false)
  assert(output.nodes.some((n) => n.label === 'desk'), 'the desk is listed by name')
  assertEquals(monitor.overlays, [{ kind: 'note' }, { kind: 'label' }, { kind: 'dashboard' }])
  assertEquals(Object.fromEntries(monitor.state.map(({ key, value }) => [key, value])), {
    status: null,
    power: null,
    muted: true,
    brightness: 72.5,
    offset: -3,
    version: null,
    code: null,
    serial: null,
  })
  assert(monitor.state.every((s) => s.observedAt === '2026-12-02T09:00:00.000Z'), 'each state keeps its date')
  const desk = output.nodes.find((n) => n.label === 'desk')!
  assertEquals(desk.state.map(({ key, value }) => [key, value]), WORD_STATES.map(([key, , value]) => [key, value]))
  assertEquals(output.relations.length, 1)
  assertEquals(output.relations[0]!['relation'], 'on')
  assertEquals(output.relations[0]!['category'], 'spatial')
  assert(output.notes.some((note) => /overlay shows only its kind/i.test(note)), 'the model is told why text is missing')
})

test('the published output schema names no overlay title, and a state value is a string only from the closed list', async () => {
  const client = await connect(reviewedScene())
  const tool = (await client.listTools()).tools.find((t) => t.name === 'query_scene_graph')!
  type Schema = { properties: Record<string, { items: Schema } & Record<string, unknown>> }
  const node = (tool.outputSchema as unknown as Schema).properties['nodes']!.items
  assertEquals(Object.keys(node.properties['overlays']!.items.properties), ['kind'])
  const value = node.properties['state']!.items.properties['value']
  const strings: Array<Record<string, unknown>> = []
  const walk = (item: unknown): void => {
    if (Array.isArray(item)) item.forEach(walk)
    else if (item && typeof item === 'object') {
      const record = item as Record<string, unknown>
      if (record['type'] === 'string' || (Array.isArray(record['type']) && record['type'].includes('string'))) strings.push(record)
      Object.values(record).forEach(walk)
    }
  }
  walk(value)
  assertEquals(strings.length, 1, `one string form, the closed list: ${JSON.stringify(value)}`)
  assertEquals(strings[0]!['enum'], [...STATE_WORDS])
})

test('sceneGraphForAgent applies the same rule without the transport', () => {
  const answer = sceneGraphForAgent('home', reviewedScene(), { label: 'monitor' })
  const text = JSON.stringify(answer)
  for (const typed of TYPED) assert(!text.includes(typed), `"${typed}" is in the answer`)
  assertEquals(answer.nodes[0]!.overlays.map((o) => Object.keys(o)), [['kind'], ['kind'], ['kind']])
})

test('the 3D model file an agent fetches holds no overlay text and no state value either', async () => {
  const glb = await scanGlb()
  const stored = async () => new Map([[SCAN.scanId, await readScanGlb(glb)]])
  // No tag evidence, only the scan's own objects: the export then gives each object a scene tag, as the server's reads do.
  const evidence = { capture: [], candidates: [], summary: {}, warnings: [] }
  const tagged = { tags: new Map([[SCAN.scanId, evidence]]) }
  let world: WorldProject = { ...HOME }
  const tags = collectSceneTags((await composeWorldDocument(world, await stored(), { ...tagged, graphInputOnly: true })).doc, world)
  let graph = buildSceneGraph(world, tags)
  const edit = (patch: Record<string, unknown>) => {
    world = { ...world, sceneGraph: editSceneGraph(graph, world.sceneGraph, { ...patch, expectedRevision: graph.revision,
      expectedVersion: graph.version }, '2026-12-02T09:00:00.000Z') }
    graph = buildSceneGraph(world, tags)
  }
  const chair = () => graph.nodes.find((n) => n.label === 'chair')!.id
  edit({ op: 'confirm', id: chair() })
  edit({ op: 'state', id: chair(), key: 'status', value: PROSE_STATE, evidence: STATE_EVIDENCE })
  edit({ op: 'annotate', id: chair(), kind: 'note', title: NOTE, offset: { x: 0, y: 0.4, z: 0 } })
  edit({ op: 'annotate', id: chair(), kind: 'dashboard', title: DASHBOARD, offset: { x: 0, y: -0.4, z: 0 } })
  // The Place export the agent file is written from carries all of it, so the file below is cut from a source that has it.
  const full = (await composeWorldDocument(world, await stored(), tagged)).doc
  const source = JSON.stringify([full.getRoot().getDefaultScene()!.getExtras(), full.getRoot().listNodes().map((n) => n.getExtras())])
  for (const text of [NOTE, DASHBOARD, PROSE_STATE]) assert(source.includes(text), `the Place export lost ${text}`)

  const file = await agentModel(world, [{ scan: SCAN, placed: true, glb, tags: evidence }], {
    photos: false, values: false, redact: async (value) => redactForAssist(value, [], []),
  })
  const sent = JSON.stringify(glbJson(file.glb))
  for (const text of [...TYPED, 'sceneState', 'sceneGraph']) assert(!sent.includes(text), `"${text}" is in the agent's file`)
  assert(sent.includes('"label":"chair"'), 'the chair is still in the file by name')
})
