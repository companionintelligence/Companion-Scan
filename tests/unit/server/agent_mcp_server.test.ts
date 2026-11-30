/**
 * The agent MCP server end to end (server/agent_mcp/mcp_server.ts): the SDK's own client, over the real Streamable
 * HTTP transport, talking to `handleAgentMcpRequest` through a fetch that hands it each Request. No port is opened.
 */
import { assert, assertEquals } from './assert.ts'
import { after, test } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

import { redactForAssist } from '../../../server/assist/assist_redaction.ts'
import { BASES, CONFIDENCES, METHODS } from '../../../server/agent_mcp/answer_contract.ts'
import {
  agentCanRead,
  agentKeyFor,
  type AgentMcpOptions,
  agentMcpTokens,
  agentMcpUnauthorized,
  handleAgentMcpRequest,
  type PlaceSource,
} from '../../../server/agent_mcp/mcp_server.ts'
import type { ScanInput } from '../../../server/agent_mcp/place_facts.ts'
import type { ScanManifest, WorldProject } from '../../../src/world/types.ts'

function scan(scanId: string, name: string): ScanManifest {
  return {
    scanId, name, filename: `${scanId}.glb`, projectId: null, sessionId: `sess-${scanId}`, glbUrl: `/scans/${scanId}.glb`,
    geoPose: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }, accuracyM: null, geoDistanceM: null,
    capturedAt: '2026-11-30T01:55:26.000Z', pointCount: null, detectionCount: null, layerIndex: [], status: 'ready',
    localToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  } as ScanManifest
}

function world(slug: string, name: string, scans: ScanManifest[]): WorldProject {
  return {
    worldId: `world-${slug}`, name, shareSlug: slug, scans, things: [], thingObservations: [], members: [], jobs: [], editPatches: [],
    createdAt: '2026-11-29T00:00:00.000Z', updatedAt: '2026-11-30T00:00:00.000Z',
  } as unknown as WorldProject
}

const d = (label: string, x: number, z: number, facts?: Record<string, unknown>) => ({
  label, confidence: 0.8, worldPos: { x, y: 0.4, z }, placement: 'depth',
  ...(facts ? { facts, factSources: Object.fromEntries(Object.keys(facts).map((k) => [k, 'vision'])) } : {}),
})

const HOME = world('home', 'Home', [scan('scan-home', 'quest-scan-2026-11-30')])
const OFFICE = world('office', 'Office', [scan('scan-office', 'office walk')])

const INPUTS: Record<string, ScanInput[]> = {
  home: [{
    scan: HOME.scans[0]!,
    meta: {
      device: { model: 'Oculus Quest 3' },
      detections: [
        d('chair', 0, 0, { colors: ['red'], materials: ['fabric'] }), d('chair', 2, 0), d('chair', 4, 0),
        d('sofa', 0, 3, { lengthMm: 2400, colors: ['red'], materials: ['fabric', 'wood'] }),
        d('table', 2, 2, { colors: ['brown'], materials: ['wood'] }),
        d('lamp', 4, 3, { colors: ['black'], materials: ['metal'] }),
      ],
    },
    floorPlan: { areaM2: 120, roomCount: 5, units: 'm' },
    frameCount: 10,
  }],
  office: [{ scan: OFFICE.scans[0]!, meta: { detections: [d('monitor', 0, 0)] } }],
}

function fakeSource(worlds: WorldProject[]): PlaceSource {
  return {
    places: async () => worlds,
    keyExpiresAt: (w) => (w.shareSlug === 'home' ? '2026-12-29T00:00:00.000Z' : null),
    scans: async (w) => INPUTS[w.shareSlug] ?? [],
    palette: async () => ({
      swatches: [{ name: 'off-white', hex: '#e8e2d4', share: 0.6 }, { name: 'brown', hex: '#785032', share: 0.4 }],
      upper: [{ name: 'off-white', hex: '#e8e2d4', share: 0.9 }],
      lower: [{ name: 'brown', hex: '#785032', share: 0.8 }],
      frames: 16,
      scanId: 'scan-home',
    }),
    photo: async (_w, _scan, frame) => (frame !== undefined && frame >= 10
      ? null
      : { mimeType: 'image/jpeg', base64: Buffer.from('jpeg').toString('base64'), caption: `Frame ${frame ?? 5} (of 0 to 9).`, scanId: 'scan-home', frame: frame ?? 5, frames: 10 }),
    modelLinks: async (w) => [{ label: `${w.name} (whole Place)`, path: `/worlds/${w.shareSlug}/export.glb`, format: 'world-glb', bytes: 1000 }],
    // The real redaction, with this test's stored address and key, so the tests see what an agent would.
    redact: async (value) => redactForAssist(value, ['viewer-0000aaaa-1111-2222-3333-444455556666'], ['12 Example Lane']),
  }
}

async function connect(options: Partial<AgentMcpOptions> & { worlds?: WorldProject[] } = {}): Promise<Client> {
  const opts: AgentMcpOptions = {
    source: options.source ?? fakeSource(options.worlds ?? [HOME, OFFICE]),
    photos: options.photos ?? false,
    version: '9.9.9',
  }
  const transport = new StreamableHTTPClientTransport(new URL('https://scan.example.ts.net:5173/api/mcp'), {
    fetch: (url, init) => handleAgentMcpRequest(new Request(url, init), opts),
  })
  const client = new Client({ name: 'test-agent', version: '1.0.0' })
  await client.connect(transport)
  open.push(client)
  // The client checks each answer against its tool's published output schema only once it has listed the tools.
  await client.listTools()
  return client
}

/** Every client a test opened, closed at the end even when a test failed before its own close: an open client keeps the run alive. */
const open: Client[] = []
after(async () => {
  for (const client of open) await client.close().catch(() => {})
})

type Structured = Record<string, unknown>
const structured = (result: unknown) => (result as { structuredContent: Structured }).structuredContent

test('initialize names the server, and every tool is read-only and closed-world', async () => {
  const client = await connect()
  assertEquals(client.getServerVersion()?.name, 'companion-scan')
  assertEquals(client.getServerVersion()?.version, '9.9.9')
  assert((client.getInstructions() ?? '').includes('list_places'))
  const { tools } = await client.listTools()
  assertEquals(tools.map((t) => t.name).sort(), [
    'describe_place', 'estimate_floor_area', 'estimate_seating', 'get_3d_model', 'list_objects', 'list_places', 'room_colors',
  ])
  for (const tool of tools) {
    assertEquals([tool.annotations?.readOnlyHint, tool.annotations?.destructiveHint, tool.annotations?.openWorldHint], [true, false, false], tool.name)
  }
  await client.close()
})

test('every tool declares the shape of its answer, and allows no field it does not name', async () => {
  const client = await connect({ photos: true })
  const { tools } = await client.listTools()
  for (const tool of tools) {
    const schema = tool.outputSchema as { type?: string; additionalProperties?: unknown } | undefined
    assertEquals([schema?.type, schema?.additionalProperties], ['object', false], tool.name)
  }
  await client.close()
})

test('get_scan_photo is offered only when photos are switched on, and answers with an image', async () => {
  const client = await connect({ photos: true })
  const { tools } = await client.listTools()
  assert(tools.some((t) => t.name === 'get_scan_photo'))
  const result = await client.callTool({ name: 'get_scan_photo', arguments: { place: 'home' } }) as { content: Array<{ type: string; mimeType?: string }>; structuredContent: Structured }
  assertEquals(result.content.map((c) => [c.type, c.mimeType ?? null]), [['image', 'image/jpeg'], ['text', null]])
  assertEquals([result.structuredContent['scan'], result.structuredContent['frame'], result.structuredContent['frames']], ['scan-home', 5, 10])
  await client.close()
})

test("get_scan_photo takes a frame number describe_place's frame count allows, and refuses one past it", async () => {
  const client = await connect({ photos: true, worlds: [HOME] })
  const place = structured(await client.callTool({ name: 'describe_place', arguments: {} }))
  const scan = (place['scans'] as Structured[])[0]!
  assertEquals(scan['frames'], 10)
  const last = structured(await client.callTool({ name: 'get_scan_photo', arguments: { scan: scan['scan'], frame: (scan['frames'] as number) - 1 } }))
  assertEquals(last['frame'], 9)
  const past = await client.callTool({ name: 'get_scan_photo', arguments: { scan: scan['scan'], frame: 10 } }) as { isError?: boolean; content: Array<{ text: string }> }
  assertEquals(past.isError, true)
  assert(past.content[0]!.text.includes('describe_place says how many frames'))
  await client.close()
})

test('list_places lists what the connection may read, and when its key for each expires', async () => {
  const client = await connect()
  const places = structured(await client.callTool({ name: 'list_places', arguments: {} }))['places'] as Array<Record<string, unknown>>
  assertEquals(places.map((p) => [p['place'], p['name'], p['scans'], p['keyExpiresAt']]), [
    ['home', 'Home', 1, '2026-12-29T00:00:00.000Z'],
    ['office', 'Office', 1, null],
  ])
  await client.close()
})

test('with two Places and none named, a tool asks which', async () => {
  const client = await connect()
  const result = await client.callTool({ name: 'describe_place', arguments: {} }) as { isError?: boolean; content: Array<{ text: string }> }
  assertEquals(result.isError, true)
  // Names can begin with a street address, so a refusal names no Place: it points at list_places, whose answer is cut.
  assert(result.content[0]!.text.includes('There are 2 Places') && result.content[0]!.text.includes('list_places'))
  await client.close()
})

test('describe_place answers the square-footage, seating, colour and material questions at once', async () => {
  const client = await connect()
  const place = structured(await client.callTool({ name: 'describe_place', arguments: { place: 'Home' } }))
  assertEquals(place['place'], 'home')
  const area = (place['floorArea'] as Structured)['area'] as Structured
  assertEquals([area['value'], area['unit'], (area['converted'] as Structured)['value'], area['method'], area['basis']], [120, 'm2', 1292, 'floor-plan', 'measured'])
  const seats = (place['seating'] as Structured)['seats'] as Structured
  assertEquals([seats['value'], seats['unit'], seats['basis']], [3 + 4, 'seats', 'estimated'])
  assertEquals(((place['objectCount'] as Structured)['value']), 6)
  assertEquals((place['objectColors'] as Array<Structured>)[0]!['value'], 'red')
  assertEquals((place['materials'] as Array<Structured>).map((m) => m['value']), ['fabric', 'wood', 'metal'])
  assertEquals((place['scans'] as Array<Structured>)[0]!['device'], 'Oculus Quest 3')
  await client.close()
})

test('estimate_seating says whether 30 guests fit', async () => {
  const client = await connect({ worlds: [HOME] })
  const seating = structured(await client.callTool({ name: 'estimate_seating', arguments: { guests: 30 } }))
  assertEquals([(seating['seats'] as Structured)['value'], seating['guests'], seating['enough'], (seating['shortBy'] as Structured)['value']], [7, 30, false, 23])
  await client.close()
})

test('list_objects filters by material, for the flammable-things question', async () => {
  const client = await connect({ worlds: [HOME] })
  const answer = structured(await client.callTool({ name: 'list_objects', arguments: { material: 'fabric' } }))
  assertEquals((answer['objects'] as Array<Structured>).map((o) => o['label']).sort(), ['chair', 'sofa'])
  assertEquals(answer['matched'], 2)
  const sofa = (answer['objects'] as Array<Structured>).find((o) => o['label'] === 'sofa')!
  assertEquals(((sofa['size'] as Structured)['value'] as Structured)['length'], 2.4)
  // This scan is not placed in the Place, so its positions are in its own frame.
  assertEquals([(sofa['position'] as Structured)['frame'], (sofa['position'] as Structured)['unit']], ['scan', 'm'])
  await client.close()
})

test('room_colors gives the object colours and the frame palette', async () => {
  const client = await connect({ worlds: [HOME] })
  const colors = structured(await client.callTool({ name: 'room_colors', arguments: {} }))
  const palette = colors['framePalette'] as Structured
  assertEquals([palette['framesSampled'], (palette['colors'] as Array<Structured>)[0]!['name']], [16, 'off-white'])
  const share = (palette['colors'] as Array<Structured>)[0]!['share'] as Structured
  assertEquals([share['value'], share['unit'], share['basis'], share['method'], share['evidence']], [0.6, 'fraction', 'measured', 'frame-kmeans', ['scan-home']])
  const upper = palette['upperFrames'] as { mostly: string; colors: Structured[] }
  assertEquals([upper.mostly, upper.colors[0]!['name']], ['walls and ceiling', 'off-white'])
  await client.close()
})

test("get_3d_model gives server paths, never this server's address", async () => {
  const client = await connect({ worlds: [HOME] })
  const answer = structured(await client.callTool({ name: 'get_3d_model', arguments: {} }))
  const files = answer['files'] as Array<Structured>
  assertEquals([files[0]!['path'], files[0]!['url']], ['/worlds/home/export.glb', undefined])
  await client.close()
})

test('every answer is cut like a scan assist reply: a stored address, a key and a host name do not reach the agent', async () => {
  const leaky = world('home', '12 Example Lane-Home', [{ ...scan('scan-home', 'walk at scan-host.example.ts.net'), filename: 'scan-home.glb' }])
  INPUTS['home']![0]!.scan.name = 'walk at scan-host.example.ts.net'
  const base = fakeSource([leaky])
  const client = await connect({ source: base })
  const text = ((await client.callTool({ name: 'describe_place', arguments: {} })) as { content: Array<{ text: string }> }).content[0]!.text
  assert(text.includes('[address]-Home'), text.slice(0, 200))
  assert(!text.includes('12 Example Lane') && !text.includes('example.ts.net'), 'nothing stored as an address or a host name')
  INPUTS['home']![0]!.scan.name = 'quest-scan-2026-11-30'
  await client.close()
})

test('when the stored addresses cannot be read, nothing is answered', async () => {
  const client = await connect({ source: { ...fakeSource([HOME]), redact: async () => { throw new Error('registry unreadable') } } })
  const result = await client.callTool({ name: 'estimate_floor_area', arguments: {} }) as { isError?: boolean; content: Array<{ text: string }> }
  assertEquals(result.isError, true)
  assert(result.content[0]!.text.includes('Nothing was sent'))
  await client.close()
})

test('an unknown Place is refused with the list of known ones', async () => {
  const client = await connect()
  const result = await client.callTool({ name: 'estimate_floor_area', arguments: { place: 'garage' } }) as { isError?: boolean; content: Array<{ text: string }> }
  assertEquals(result.isError, true)
  assert(result.content[0]!.text.startsWith('No Place called "garage"'))
  await client.close()
})

test('keys: the Bearer header, possibly a comma list; a key in the URL only when the owner allows it', () => {
  assertEquals(agentMcpTokens('a', 'Bearer b, c'), ['b', 'c'], 'the query is ignored by default')
  assertEquals(agentMcpTokens('a,b', 'Bearer b, c', true), ['a', 'b', 'c'])
  assertEquals(agentMcpTokens(null, 'bearer   x'), ['x'])
  assertEquals(agentMcpTokens(undefined, 'Basic abc'), [])
  assertEquals(agentMcpTokens(' , ', undefined, true), [])
})

test("only a Place's active viewer token opens it to an agent", () => {
  const member = (role: string, token: string, extra: Record<string, unknown> = {}) => ({ memberId: `m-${token}`, role, token, createdAt: '2026-11-01T00:00:00.000Z', expiresAt: null, ...extra })
  const w = { ...HOME, members: [member('owner', 'owner-t'), member('editor', 'editor-t'), member('viewer', 'viewer-t'), member('scanner', 'scanner-t'), member('viewer', 'old-viewer', { revokedAt: '2026-11-02T00:00:00.000Z' })] } as unknown as WorldProject
  assertEquals(agentCanRead(w, ['viewer-t']), true)
  assertEquals(agentCanRead(w, ['other-place-token', 'viewer-t']), true, 'one of several keys is enough')
  for (const token of ['owner-t', 'editor-t', 'scanner-t', 'old-viewer', 'nothing']) assertEquals(agentCanRead(w, [token]), false, token)
})

test('an agent key opens its Place until it expires or is revoked', () => {
  const now = Date.parse('2026-12-01T00:00:00.000Z')
  const key = (token: string, expiresAt: string, extra: Record<string, unknown> = {}) =>
    ({ memberId: `m-${token}`, role: 'viewer', token, createdAt: '2026-11-01T00:00:00.000Z', expiresAt, label: 'Claude Desktop', ...extra })
  const w = {
    ...HOME,
    members: [key('fresh', '2026-12-31T00:00:00.000Z'), key('stale', '2026-11-30T00:00:00.000Z'), key('taken-back', '2026-12-31T00:00:00.000Z', { revokedAt: '2026-11-15T00:00:00.000Z' })],
  } as unknown as WorldProject
  assertEquals(agentKeyFor(w, ['fresh'], now)?.expiresAt, '2026-12-31T00:00:00.000Z')
  assertEquals(agentCanRead(w, ['stale'], now), false, 'expired')
  assertEquals(agentCanRead(w, ['taken-back'], now), false, 'revoked')
  assertEquals(agentKeyFor(w, ['stale', 'fresh'], now)?.memberId, 'm-fresh', 'the first key that still opens it')
})

/** Every figure in an answer: any object with a `basis`, which only figures have. */
function figuresIn(value: unknown, at = '$', out: Array<{ at: string; figure: Structured }> = []): Array<{ at: string; figure: Structured }> {
  if (Array.isArray(value)) value.forEach((item, i) => figuresIn(item, `${at}[${i}]`, out))
  else if (value && typeof value === 'object') {
    if ('basis' in value) out.push({ at, figure: value as Structured })
    for (const [key, item] of Object.entries(value)) figuresIn(item, `${at}.${key}`, out)
  }
  return out
}

test('every figure in every answer follows the answer contract', async () => {
  const client = await connect({ photos: true, worlds: [HOME] })
  const calls: Array<[string, Record<string, unknown>]> = [
    ['describe_place', {}], ['list_objects', {}], ['estimate_floor_area', {}], ['estimate_seating', { guests: 30 }], ['room_colors', {}],
  ]
  let seen = 0
  for (const [name, args] of calls) {
    for (const { at, figure } of figuresIn(structured(await client.callTool({ name, arguments: args })))) {
      seen += 1
      const where = `${name} ${at}`
      assert(typeof figure['value'] === 'number' || (figure['value'] !== null && typeof figure['value'] === 'object'), `${where}: value`)
      assert(typeof figure['unit'] === 'string' && figure['unit'] !== '', `${where}: unit`)
      assert((BASES as readonly unknown[]).includes(figure['basis']), `${where}: basis ${String(figure['basis'])}`)
      assert(Object.hasOwn(METHODS, String(figure['method'])), `${where}: method ${String(figure['method'])}`)
      assert((CONFIDENCES as readonly unknown[]).includes(figure['confidence']), `${where}: confidence`)
      assert(Array.isArray(figure['evidence']) && (figure['evidence'] as unknown[]).every((id) => typeof id === 'string'), `${where}: evidence`)
    }
  }
  assert(seen > 30, `${seen} figures`)
  await client.close()
})

test('an object figure cites sightings list_objects returns, and an area cites scans describe_place returns', async () => {
  const client = await connect({ worlds: [HOME] })
  const objects = structured(await client.callTool({ name: 'list_objects', arguments: {} }))['objects'] as Structured[]
  const sightings = new Set(objects.flatMap((o) => o['observations'] as string[]))
  const place = structured(await client.callTool({ name: 'describe_place', arguments: {} }))
  const scans = new Set((place['scans'] as Structured[]).map((s) => s['scan'] as string))
  const seating = place['seating'] as Structured
  for (const id of (seating['seats'] as Structured)['evidence'] as string[]) assert(sightings.has(id), id)
  for (const id of ((place['objectCount'] as Structured)['evidence'] as string[])) assert(sightings.has(id), id)
  for (const id of (((place['floorArea'] as Structured)['area'] as Structured)['evidence'] as string[])) assert(scans.has(id), id)
  await client.close()
})

/**
 * Each input a tool takes: an id, with the tool and field whose answer gives its values, or free text and numbers the
 * agent writes itself. A tool given an input this table does not know fails the test, so a new id cannot be added without
 * a tool that returns it.
 */
const ID_INPUTS: Record<string, { from: string; values: (answer: Structured) => unknown[] }> = {
  place: { from: 'list_places', values: (a) => (a['places'] as Structured[]).map((p) => p['place']) },
  scan: { from: 'describe_place', values: (a) => (a['scans'] as Structured[]).map((s) => s['scan']) },
  frame: { from: 'describe_place', values: (a) => (a['scans'] as Structured[]).flatMap((s) => Array.from({ length: s['frames'] as number }, (_, i) => i)) },
}
const FREE_INPUTS = new Set(['label', 'category', 'material', 'color', 'limit', 'guests'])

test('every id a tool takes is one another tool returns', async () => {
  const client = await connect({ photos: true, worlds: [HOME] })
  const { tools } = await client.listTools()
  for (const tool of tools) {
    for (const input of Object.keys((tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {})) {
      if (FREE_INPUTS.has(input)) continue
      const source = ID_INPUTS[input]
      assert(source !== undefined, `${tool.name} takes "${input}", which no tool is known to return`)
      assert(tools.some((t) => t.name === source.from), `${source.from} returns "${input}"`)
      const values = source.values(structured(await client.callTool({ name: source.from, arguments: {} })))
      assert(values.length > 0, `${source.from} returned no ${input}`)
      // The first value returned is taken by the tool that asks for it.
      const result = await client.callTool({ name: tool.name, arguments: { [input]: values[0] } }) as { isError?: boolean; content: Array<{ text?: string }> }
      assert(result.isError !== true, `${tool.name} refused ${input} ${String(values[0])}: ${result.content[0]?.text}`)
    }
  }
  await client.close()
})

test('without a usable key the answer is a 401 with the challenge MCP clients expect', async () => {
  const response = agentMcpUnauthorized('Companion Scan needs a key.')
  assertEquals(response.status, 401)
  assertEquals(response.headers.get('www-authenticate'), 'Bearer realm="companion-scan"')
  const body = await response.json() as { error: { message: string } }
  assertEquals(body.error.message, 'Companion Scan needs a key.')
})
