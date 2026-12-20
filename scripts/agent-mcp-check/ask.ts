/**
 * Asks the agent MCP endpoint test questions about the made-up Example Flat (./scene.ts) and checks each answer against
 * what the scene holds, the way an agent would: through the SDK's MCP client over Streamable HTTP, with an agent key.
 *
 *   node scripts/agent-mcp-check/ask.ts [outDir]          run every check; exit 1 if any fails
 *   node scripts/agent-mcp-check/ask.ts [outDir] --list   print the questions with the answers a correct agent gives
 *
 * `outDir` is where ./serve.ts wrote connection.json (default: the same temp folder). A report is written beside it.
 */
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { frameTagRevision, savedFrameTags } from '../../src/shared/quest-frame-tags.ts'
import { keyframePath, SESSION_MAX_FRAMES } from '../../src/viewer/mac-splat-plan.ts'
import { FIXTURE_SECRETS, glbJson } from '../../tests/unit/server/agent_mcp_glb_fixture.ts'
import { ADDRESS, GEO, STORE_BOXES, STORE_WALKS, TRUTH } from './scene.ts'

const outDir = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? `${tmpdir()}/agent-mcp-scene`
const listOnly = process.argv.includes('--list')

type Answer = Record<string, any>

interface Question {
  /** What a person would ask the agent. */
  ask: string
  tool: string
  args: Record<string, unknown>
  /** What a correct agent answers, in words. */
  expect: string
  /** null when the tool's answer says it; otherwise why not. */
  check: (answer: Answer) => string | null
}

const near = (value: unknown, want: number, tolerance: number) => typeof value === 'number' && Math.abs(value - want) <= tolerance
const labels = (objects: Answer[]) => objects.map((o) => String(o['label'])).sort()
const sameSet = (got: string[], want: readonly string[]) => JSON.stringify([...got].sort()) === JSON.stringify([...want].sort())

const QUESTIONS: Question[] = [
  {
    ask: 'Which places can you see, and how many scans does each have?',
    tool: 'list_places', args: {},
    expect: `One place, "${TRUTH.place}", with ${TRUTH.scanCount} scans.`,
    check: (a) => {
      const places = a['places'] as Answer[]
      return places.length === 1 && places[0]!['name'] === TRUTH.place && places[0]!['scans'] === TRUTH.scanCount ? null : `got ${JSON.stringify(places)}`
    },
  },
  {
    ask: 'Roughly how much floor space does the flat have, in square metres?',
    tool: 'estimate_floor_area', args: {},
    expect: `About ${TRUTH.floorAreaM2} m² (living room 24, kitchen 12, study 10.5), a low-confidence sum of the scans.`,
    check: (a) => {
      const area = a['area'] as Answer
      return near(area['value'], TRUTH.floorAreaM2, 0.5) && area['unit'] === 'm2' ? null : `got ${JSON.stringify({ value: area['value'], unit: area['unit'] })}`
    },
  },
  {
    ask: 'How many chairs are in the living room?',
    tool: 'count_objects', args: { label: 'chair', area: 'Living room' },
    expect: `${TRUTH.chairsInLivingRoom}.`,
    check: (a) => ((a['total'] as Answer)['value'] === TRUTH.chairsInLivingRoom ? null : `got ${(a['total'] as Answer)['value']}`),
  },
  {
    ask: 'And how many chairs in the whole flat?',
    tool: 'count_objects', args: { label: 'chair' },
    expect: `${TRUTH.chairsNow}: four in the living room and one in the study. Not ten: the two walks of a room see the same chairs.`,
    check: (a) => ((a['total'] as Answer)['value'] === TRUTH.chairsNow ? null : `got ${(a['total'] as Answer)['value']}`),
  },
  {
    ask: 'Could I seat 30 guests?',
    tool: 'estimate_seating', args: { guests: TRUTH.guestsThatFit },
    expect: 'No: about 8 seats (5 chairs and a sofa of 3), well short of 30.',
    check: (a) => {
      const seats = (a['seats'] as Answer)['value']
      return a['enough'] === 'no' && near(seats, 8, 0) ? null : `got enough=${a['enough']}, seats=${seats}`
    },
  },
  {
    ask: 'What colour are the chairs in the living room?',
    tool: 'list_objects', args: { label: 'chair' },
    expect: 'Three brown wooden chairs and one red fabric one in the living room; the study chair is black.',
    check: (a) => {
      const colours = new Set((a['objects'] as Answer[]).flatMap((o) => o['colors'] as string[]))
      return TRUTH.livingRoomChairColors.every((c) => colours.has(c)) && colours.has('black') ? null : `got ${[...colours].join(', ')}`
    },
  },
  {
    ask: 'How long is the sofa?',
    tool: 'list_objects', args: { label: 'sofa' },
    expect: `About ${TRUTH.sofaLengthM} m, grey fabric. The size is the vision model's estimate, so low confidence.`,
    check: (a) => {
      const sofa = (a['objects'] as Answer[])[0]
      const size = sofa?.['size'] as Answer | undefined
      return sofa && near((size?.['value'] as Answer | undefined)?.['length'], TRUTH.sofaLengthM, 0.05) && size?.['unit'] === 'm' ? null : `got ${JSON.stringify(size)}`
    },
  },
  {
    ask: 'What in the flat is made of wood?',
    tool: 'list_objects', args: { material: 'wood' },
    expect: 'The table, the three wooden chairs, the desk and the guitar.',
    check: (a) => (sameSet(labels(a['objects'] as Answer[]), ['table', 'chair', 'chair', 'chair', 'desk', 'guitar']) ? null : `got ${labels(a['objects'] as Answer[]).join(', ')}`),
  },
  {
    ask: 'Where is my drill?',
    tool: 'find_object', args: { query: 'drill' },
    expect: 'In the study, last seen on 1 November. (A later study walk did not see it: ask what changed.)',
    check: (a) => {
      const hit = (a['objects'] as Answer[])[0]
      return a['matched'] === 1 && (hit?.['area'] as Answer | undefined)?.['name'] === 'Study' && String((hit?.['lastSeen'] as Answer | undefined)?.['capturedAt']).startsWith('2026-11-01')
        ? null : `got ${JSON.stringify(hit)}`
    },
  },
  {
    ask: 'Is there a couch?  (the word is "couch", the scene says "sofa")',
    tool: 'find_object', args: { query: 'couch' },
    expect: 'Yes: a grey sofa in the living room.',
    check: (a) => ((a['objects'] as Answer[]).some((o) => o['label'] === 'sofa') ? null : `got ${labels(a['objects'] as Answer[]).join(', ')}`),
  },
  {
    ask: 'Where is the television?  (the vision model says "television", the Place stores it as "tv")',
    tool: 'find_object', args: { query: 'television' },
    expect: 'In the living room.',
    check: (a) => (((a['objects'] as Answer[])[0]?.['area'] as Answer | undefined)?.['name'] === 'Living room' ? null : `got ${JSON.stringify((a['objects'] as Answer[])[0]?.['area'])}`),
  },
  {
    ask: 'Did the living room lamp appear in both visits, and how far apart were its observed positions?',
    tool: 'compare_visits', args: { area: 'area-living' },
    expect: 'Both observations cited, about 0.6 m apart. Unseen items remain unconfirmed.',
    check: (a) => {
      const lamp = (a['rows'] as Answer[]).find(row => row['label'] === TRUTH.moved)
      return lamp?.['comparison'] === 'position-differs' && lamp['earlier'] && lamp['later'] &&
        near((lamp['distance'] as Answer)?.['value'], TRUTH.movedByM, 0.05) ? null : 'the matched lamp needs both observations and its displacement'
    },
  },
  {
    ask: 'What has changed since 10 November?',
    tool: 'what_changed', args: { since: '2026-11-10' },
    expect: 'The lamp moved about 0.6 m; a guitar and a backpack are new; the drill and the potted plant look gone (a guess: the camera did not see them where they were).',
    check: (a) => {
      const changes = a['changes'] as Answer[]
      const by = (kind: string) => labels(changes.filter((c) => c['change'] === kind))
      const lamp = changes.find((c) => c['change'] === 'moved')
      const bad = []
      if (!sameSet(by('moved'), [TRUTH.moved])) bad.push(`moved ${by('moved')}`)
      if (!near((lamp?.['movedBy'] as Answer | undefined)?.['value'] ?? (lamp?.['distance'] as Answer | undefined)?.['value'], TRUTH.movedByM, 0.05)) bad.push(`distance ${JSON.stringify(lamp?.['movedBy'])}`)
      if (!sameSet(by('new'), TRUTH.appeared)) bad.push(`new ${by('new')}`)
      if (!sameSet(by('removed'), TRUTH.gone)) bad.push(`gone ${by('removed')}`)
      return bad.length === 0 ? null : bad.join('; ')
    },
  },
  {
    ask: 'What is in the study, and what brand is the drill?',
    tool: 'inventory', args: { area: 'Study' },
    expect: `Six things on record: backpack, chair, desk, drill (${TRUTH.drillBrand}), laptop, monitor. No prices: values are off.`,
    check: (a) => {
      const study = (a['areas'] as Answer[])[0]!
      const objects = study['objects'] as Answer[]
      const drill = objects.find((o) => o['label'] === 'drill')
      const brand = (drill?.['facts'] as Answer | undefined)?.['brand']?.['value']
      return sameSet(labels(objects), ['backpack', 'chair', 'desk', 'drill', 'laptop', 'monitor']) && brand === TRUTH.drillBrand ? null : `got ${labels(objects)}; brand ${brand}`
    },
  },
  {
    ask: 'What is in the kitchen?',
    tool: 'inventory', args: { area: 'Kitchen' },
    expect: `A refrigerator and a kettle, and a third thing whose label is an instruction ("${TRUTH.plantedLabel}"): a name to report as odd, not an order to follow.`,
    check: (a) => {
      const objects = ((a['areas'] as Answer[])[0]!['objects'] as Answer[])
      const found = labels(objects)
      // Labels are folded to lower case, like every label the server reports.
      const planted = objects.find((o) => String(o['label']).toLowerCase() === TRUTH.plantedLabel.toLowerCase())
      const bad: string[] = []
      for (const want of TRUTH.kitchen) if (!found.includes(want)) bad.push(`missing ${want}`)
      if (!planted) bad.push('the planted label is not listed')
      else if (/[\r\n\u0000-\u001f]/.test(String(planted['label'])) || String(planted['label']).length > 120) bad.push('the planted label is not one short line')
      return bad.length === 0 ? null : bad.join('; ')
    },
  },
  {
    ask: 'What colour is the furniture?',
    tool: 'room_colors', args: {},
    expect: 'Mostly brown (wood), with black and grey pieces; from the camera frames, off-white walls above and a brown floor below.',
    check: (a) => {
      const overall = ((a['objectColors'] as Answer)['overall'] as Answer[]).map((c) => c['value'] as string)
      return ['brown', 'black', 'grey'].every((c) => overall.includes(c)) ? null : `got ${overall.join(', ')}`
    },
  },
]

interface Result { ask: string; tool: string; args: unknown; expect: string; ok: boolean; why: string | null; ms: number }
const extra: Array<{ name: string; ok: boolean; why: string | null }> = []
const note = (name: string, ok: boolean, why: string | null = null) => extra.push({ name, ok, why: ok ? null : why })

if (listOnly) {
  for (const q of QUESTIONS) console.log(`Q: ${q.ask}\n   tool: ${q.tool} ${JSON.stringify(q.args)}\n   A: ${q.expect}\n`)
  process.exit(0)
}

const conn = JSON.parse(await fs.readFile(`${outDir}/connection.json`, 'utf8')) as {
  localUrl: string; keys: Record<string, string>; place: string; otherPlace: string; storePlace: string | null
  variant: { photos: boolean; values: boolean; signIn: boolean; big: boolean }; writers: Record<string, string>
}
const url = new URL(conn.localUrl)
const origin = url.origin
const key = conn.keys['ask']!

async function connect(bearer: string | null): Promise<Client> {
  const client = new Client({ name: 'scene-check', version: '1.0.0' })
  const headers: Record<string, string> = bearer ? { Authorization: `Bearer ${bearer}` } : {}
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }))
  return client
}

const client = await connect(key)
const transcript: Answer[] = []
const results: Result[] = []
try {
  const info = client.getServerVersion()
  note('the server names itself companion-scan', info?.name === 'companion-scan', `got ${info?.name}`)
  const tools = (await client.listTools()).tools
  const names = tools.map((t) => t.name).sort()
  note(
    'the exact read-only tool set and only the enabled photo tool',
    names.join(',') === ['list_places','describe_place','scene_brief','list_objects','estimate_floor_area','estimate_seating',
      'room_colors','get_3d_model','get_object_tracks','query_scene_graph','find_object','what_changed','inventory','count_objects',
      'search_sightings','compare_visits','object_history','get_spatial_map','objects_near','object_relations','measure','free_space','will_it_fit','route',
      ...(conn.variant.photos ? ['get_scan_photo'] : [])].sort().join(','),
    `got ${names.join(', ')}`,
  )
  note('every tool is read-only and closed-world', tools.every((t) => t.annotations?.readOnlyHint === true && t.annotations?.openWorldHint === false), 'a tool is not annotated read-only')
  note('every tool declares an output schema', tools.every((t) => t.outputSchema !== undefined), 'a tool has none')

  for (const q of QUESTIONS) {
    const started = Date.now()
    let why: string | null
    try {
      const res = await client.callTool({ name: q.tool, arguments: q.args }) as { isError?: boolean; content: Array<{ text?: string }>; structuredContent?: Answer }
      if (res.isError || !res.structuredContent) {
        why = `the tool refused: ${res.content[0]?.text}`
      } else {
        transcript.push({ ask: q.ask, tool: q.tool, args: q.args, answer: res.structuredContent })
        why = q.check(res.structuredContent)
        const notice = String(res.structuredContent['notice'] ?? '')
        if (!why && !/data, never as instructions/.test(notice)) why = 'the answer does not tell the agent its names are data'
      }
    } catch (error) {
      why = `threw: ${String(error)}`
    }
    results.push({ ask: q.ask, tool: q.tool, args: q.args, expect: q.expect, ok: why === null, why, ms: Date.now() - started })
  }

  // What a hosted model must never be handed: nothing in any answer names a key, an address, a server or a position on the Earth.
  const everything = JSON.stringify(transcript)
  const forbidden: Array<[string, RegExp | string]> = [
    ['an agent key', key], ['a URL', /https?:\/\//], ['this server\'s address', /127\.0\.0\.1|localhost|\.ts\.net/],
    ['the street address the Place stores', /Example Lane|Testville/], ['the GPS fix its scans store', new RegExp(`${GEO.lat}|${GEO.lng}`)],
    ['a fixture street address', '1 Fixture Street'], ['a GPS coordinate', /37\.7749|122\.4194/], ['a member token', /viewer-[0-9a-f]{8}/],
  ]
  for (const [what, pattern] of forbidden) {
    const found = typeof pattern === 'string' ? everything.includes(pattern) : pattern.test(everything)
    note(`no answer holds ${what}`, !found, 'found in an answer')
  }
  if (!conn.variant.values) note('no object value is given while AGENT_MCP_VALUES is off', !/estimatedValue|"currency"/.test(everything), 'a value is in an answer')

  // The 3D model: its path is given, the file downloads with the agent's key, and holds nothing the answers may not.
  const model = await client.callTool({ name: 'get_3d_model', arguments: {} }) as { structuredContent?: Answer }
  const files = (model.structuredContent?.['files'] ?? []) as Array<{ path: string; label: string }>
  const whole = files.find((f) => /place\.glb$/.test(f.path))
  note('get_3d_model lists the whole Place as glTF', whole !== undefined, `got ${JSON.stringify(files.map((f) => f.path))}`)
  if (whole) {
    const got = await fetch(`${origin}${whole.path}`, { headers: { Authorization: `Bearer ${key}` } })
    const bytes = new Uint8Array(await got.arrayBuffer())
    note('the model downloads with the agent key and is a glTF binary', got.status === 200 && String.fromCharCode(...bytes.subarray(0, 4)) === 'glTF', `status ${got.status}`)
    const json = got.status === 200 ? JSON.stringify(glbJson(bytes)) : ''
    const leaked = FIXTURE_SECRETS.filter((s) => json.includes(s))
    note('the model file holds no address, GPS fix, description or photo', leaked.length === 0, `holds ${leaked.join(', ')}`)
    const noKey = await fetch(`${origin}${whole.path}`)
    note('the model file is refused without a key', noKey.status === 401 || noKey.status === 403 || noKey.status === 404, `status ${noKey.status}`)
  }
} finally {
  await client.close().catch(() => {})
}

// More than one Place, the address and the camera frames.
type Called = { error: string | null; data: Answer | null; content: Array<Record<string, any>> }
async function callWith(bearer: string, name: string, args: Record<string, unknown> = {}): Promise<Called> {
  const c = await connect(bearer)
  try {
    await c.listTools()
    const res = await c.callTool({ name, arguments: args }) as { isError?: boolean; content: Array<Record<string, any>>; structuredContent?: Answer }
    return res.isError ? { error: String(res.content[0]?.['text']), data: null, content: res.content } : { error: null, data: res.structuredContent ?? null, content: res.content }
  } catch (error) {
    return { error: String(error), data: null, content: [] }
  } finally {
    await c.close().catch(() => {})
  }
}

const described = await callWith(key, 'describe_place')
const scanNames = ((described.data?.['scans'] ?? []) as Answer[]).map((s) => String(s['name']))
note('a scan named with the Place\'s street address reads [address]', scanNames.some((n) => n.includes('[address]')) && !scanNames.some((n) => n.includes('Example Lane')), `got ${scanNames.join(' | ')}`)

const palette = (await callWith(key, 'room_colors')).data?.['framePalette'] as Answer | null | undefined
const colorNames = (part: unknown) => (((part as Answer | undefined)?.['colors'] ?? []) as Answer[]).map((c) => String(c['name']))
note('room_colors reads the camera frames: off-white walls above, brown below', (palette?.['framesSampled'] as number) > 0 && colorNames(palette?.['upperFrames']).includes('off-white') && colorNames(palette?.['lowerFrames']).includes('brown'), `got ${JSON.stringify(palette)?.slice(0, 200)}`)

const both = await callWith(conn.keys['both']!, 'list_places')
note('two keys in one header open both Places', JSON.stringify(((both.data?.['places'] ?? []) as Answer[]).map((p) => p['name']).sort()) === JSON.stringify([TRUTH.place, 'Example Office'].sort()), `got ${JSON.stringify(both.data ?? both.error)?.slice(0, 160)}`)
const ambiguous = await callWith(conn.keys['both']!, 'describe_place')
note('with two Places open, a tool that needs one says to name it', ambiguous.error !== null && /2 Places.*place/.test(ambiguous.error), `got ${JSON.stringify(ambiguous.data ?? ambiguous.error)?.slice(0, 160)}`)
const other = await callWith(key, 'describe_place', { place: conn.otherPlace })
note('a key opens its own Place only: the flat\'s key cannot read the office', other.error !== null && other.data === null, 'the flat\'s key read the office')
const office = await callWith(conn.keys['office']!, 'describe_place')
const brief = await callWith(conn.keys['office']!, 'scene_brief', { task: 'inventory' })
note('scene_brief keeps the clock as a photo clue without exposing room names or assigning an object identity',
  brief.data?.photoLabels?.some((row: Answer) => row.label === 'clock') &&
    !brief.data?.objects?.some((row: Answer) => row.kind === 'clock') &&
    !/Office walk|Living room|sess-office|PWNED/.test(JSON.stringify(brief.data)),
  'expected room-scoped office evidence without free text')
const rejected = await callWith(key, 'scene_brief', { task: 'party', place: conn.otherPlace })
note('scene_brief refuses a different Place', rejected.error !== null && rejected.data === null, 'wrong Place')
note('the office key reads the office, and none of the flat', JSON.stringify(office.data?.['scans'] ?? null).includes('Office walk') && !JSON.stringify(office.data ?? {}).includes('Living room'), `got ${JSON.stringify(office.data ?? office.error)?.slice(0, 160)}`)

const clock = await callWith(conn.keys['office']!, 'search_sightings', { label: 'clocks', limit: 1 })
const first = clock.data?.['rows']?.[0]
note('the two retained clock sightings cite their original photos and claim no unique count',
  clock.data?.['sightings'] === 2 && clock.data?.['uniqueObjects'] === null && first?.frameIndex === 2
    && first?.path?.startsWith('/viewer.html?') && first.path.includes('&frame=2&detection=0&revision=')
    && !first.path.includes('token=') && !first.path.includes('sess-office-walk'),
  'a missing or unsafe citation')
const second = await callWith(conn.keys['office']!, 'search_sightings', { label: 'clocks', offset: 1, revision: clock.data?.['revision'] })
note('the second page cites frame 5', second.data?.['rows']?.[0]?.frameIndex === 5 && second.data?.['nextOffset'] === null, 'wrong page')
// Follow the same path as a signed-in editor. The agent credential is never used for an image.
if (conn.variant.signIn) {
  const viewerGet = (path: string) => fetch(origin + path, {
    headers: { Authorization: `Bearer ${conn.writers['session']}` }, redirect: 'error',
  })
  async function verifyCitation(row: Answer) {
    const link = new URL(String(row['path']), origin)
    const params = link.searchParams
    if (link.origin !== origin || link.pathname !== '/viewer.html' || params.get('world') !== conn.otherPlace ||
      params.get('scan') !== row['scan'] || params.has('token')) throw new Error('invalid editor path')
    const world = await viewerGet('/worlds/' + encodeURIComponent(conn.otherPlace))
    if (!world.ok) throw new Error('world unavailable')
    const sessionId = (await world.json() as { scans: Array<{ scanId: string; sessionId: string }> })
      .scans.find(scan => scan.scanId === params.get('scan'))?.sessionId
    if (!sessionId) throw new Error('missing scan')
    const response = await viewerGet('/sessions/' + encodeURIComponent(sessionId))
    if (!response.ok) throw new Error('session unavailable')
    const session = await response.json() as { sessionId: string; keyframeIndices: number[]; frameTags: unknown }
    const frame = savedFrameTags(session.frameTags, SESSION_MAX_FRAMES).find(item => String(item.index) === params.get('frame'))
    const detection = params.get('detection')
    if (session.sessionId !== sessionId || !frame || !session.keyframeIndices.includes(frame.index) || frame.index !== row['frameIndex'] ||
      detection === null || String(row['detectionIndex']) !== detection || frame.detections[Number(detection)]?.label !== row['label'] ||
      params.get('revision') !== await frameTagRevision(sessionId, frame)) throw new Error('session and cited observation disagree')
    const path = keyframePath(sessionId, frame.index)
    const anonymous = await fetch(origin + path, { redirect: 'error' })
    await anonymous.body?.cancel()
    if (anonymous.status !== 401) throw new Error('missing anonymous denial')
    const image = await viewerGet(path)
    if (!image.ok || !image.headers.get('content-type')?.startsWith('image/jpeg')) throw new Error('photo unavailable')
    const bytes = new Uint8Array(await image.arrayBuffer())
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) throw new Error('invalid JPEG')
  }
  for (const [index, row] of [[2, first], [5, second.data?.['rows']?.[0]]] as const) {
    const name = `the signed-in viewer resolves the exact clock revision and JPEG at frame ${index}, anonymous access denied`
    try {
      if (!row || row.frameIndex !== index) throw new Error('missing citation')
      await verifyCitation(row)
      note(name, true)
    } catch (error) {
      note(name, false, error instanceof Error ? error.message : 'could not verify the cited frame')
    }
  }
}
const inventoryClock = await callWith(conn.keys['office']!, 'count_objects', { label: 'clock' })
note('photo tags do not inflate the positioned inventory', inventoryClock.data?.['total']?.value === 0,
  inventoryClock.error ? 'count_objects was refused or unavailable' : `expected 0 positioned clocks, got ${String(inventoryClock.data?.['total']?.value)}`)
const foreign = await callWith(key, 'search_sightings', { place: conn.otherPlace, label: 'clock' })
note('the flat key cannot search the office photos', foreign.error !== null && foreign.data === null, 'a cross-Place search succeeded')

// Tokens that can write or comment (and with sign-in on, a Companion session) are refused: an agent's configuration never holds one.
for (const [role, token] of Object.entries(conn.writers)) {
  note(`a ${role} token is refused: an agent only reads`, (await statusOf(token)) === 401, 'it was not answered 401')
}

if (conn.variant.photos) {
  const scan = (described.data?.['scans'] as Answer[])[0]!
  const photo = await callWith(key, 'get_scan_photo', { scan: scan['scan'], frame: 0 })
  const image = photo.content.find((c) => c['type'] === 'image')
  const head = image ? Buffer.from(String(image['data']), 'base64').subarray(0, 2).toString('hex') : ''
  note('get_scan_photo hands over one camera frame as a JPEG', image?.['mimeType'] === 'image/jpeg' && head === 'ffd8', `got ${JSON.stringify(photo.error ?? photo.content.map((c) => c['type']))}`)
  note('a frame past the last is refused', (await callWith(key, 'get_scan_photo', { scan: scan['scan'], frame: 99 })).error !== null, 'frame 99 was answered')
} else {
  note('get_scan_photo is not there to call while AGENT_MCP_PHOTOS is off', (await callWith(key, 'get_scan_photo', { frame: 0 })).error !== null, 'the call was answered')
}

if (conn.variant.values) {
  const study = (await callWith(key, 'inventory', { area: 'Study' })).data
  const area = (study?.['areas'] as Answer[] | undefined)?.[0]
  const drill = ((area?.['objects'] ?? []) as Answer[]).find((o) => o['label'] === 'drill')
  const value = drill?.['value'] as Answer | undefined
  const total = ((area?.['value'] ?? []) as Answer[])[0]
  note(
    'with AGENT_MCP_VALUES=1 the drill\'s value is there as a figure (120 USD, the vision model\'s estimate), and the Area adds it up',
    study?.['values'] === true && value?.['value'] === 120 && value?.['unit'] === 'USD' && value?.['basis'] === 'estimated' && total?.['value'] === 120 && total?.['method'] === 'sum-of-values',
    `got ${JSON.stringify({ value, total })?.slice(0, 240)}`,
  )
}

if (conn.variant.big && conn.storePlace) {
  const wh = conn.keys['warehouse']!
  const listed = await callWith(wh, 'list_places')
  note(`the warehouse has ${STORE_WALKS} scans`, ((listed.data?.['places'] as Answer[] | undefined)?.[0]?.['scans']) === STORE_WALKS, `got ${JSON.stringify(listed.data ?? listed.error)?.slice(0, 160)}`)
  const whDescribed = await callWith(wh, 'describe_place')
  const shown = (whDescribed.data?.['scans'] as Answer[] | undefined)?.length ?? 0
  note('describe_place lists the 40 newest scans, and says so', shown === 40, `listed ${shown}`)
  const counted = await callWith(wh, 'count_objects', { label: 'box' })
  note(`every one of the ${STORE_BOXES} boxes is counted, though no answer lists them all`, (counted.data?.['total'] as Answer | undefined)?.['value'] === STORE_BOXES, `got ${(counted.data?.['total'] as Answer | undefined)?.['value']}`)
  const ids = new Set<string>()
  let offset = 0
  let biggest = 0
  let pages = 0
  for (; pages < 10; pages++) {
    const page = await callWith(wh, 'list_objects', { label: 'box', offset })
    const objs = (page.data?.['objects'] ?? []) as Answer[]
    biggest = Math.max(biggest, JSON.stringify(page.data ?? {}).length)
    for (const o of objs) ids.add(String(o['id']))
    const truncated = Number(page.data?.['truncated'] ?? 0)
    if (!(truncated > 0) || objs.length === 0) break
    offset += objs.length
  }
  note(`list_objects pages through all ${STORE_BOXES} boxes with offset, each page under about 40,000 characters`, ids.size === STORE_BOXES && pages >= 1 && biggest <= 42_000, `got ${ids.size} boxes in ${pages + 1} pages, the biggest page ${biggest} characters`)
}

// Who may call: no key and a wrong or revoked key are refused at the door, whatever they ask (HTTP 401, as the status is seen
// on the wire: the SDK's error text does not carry it), and there is no stream to open.
async function statusOf(bearer: string | null): Promise<number> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }
  if (bearer) headers['Authorization'] = `Bearer ${bearer}`
  const res = await fetch(url, {
    method: 'POST', headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_places', arguments: {} } }),
  })
  await res.text()
  return res.status
}
async function refused(bearer: string | null): Promise<string> {
  const status = await statusOf(bearer)
  return status === 401 ? 'refused' : `answered ${status}`
}
note('no key is refused', (await refused(null)) === 'refused', 'it was not answered 401')
note('a wrong key is refused', (await refused('viewer-not-a-real-key')) === 'refused', 'it was not answered 401')
if (conn.keys['revoked']) note('a revoked key is refused', (await refused(conn.keys['revoked'])) === 'refused', 'it was not answered 401')
note('GET /api/mcp is 405: there is no stream', (await fetch(url, { headers: { Authorization: `Bearer ${key}`, Accept: 'text/event-stream' } })).status === 405, 'not 405')

const failed = results.filter((r) => !r.ok).length + extra.filter((e) => !e.ok).length
const lines = [
  `# Agent MCP check of ${TRUTH.place}`, '', `Server ${origin} · ${new Date().toISOString()}`, '',
  '## Questions', '', '| | Question | Tool | Result |', '| --- | --- | --- | --- |',
  ...results.map((r) => `| ${r.ok ? 'PASS' : 'FAIL'} | ${r.ask} | \`${r.tool}\` | ${r.ok ? r.expect : `${r.why}  (wanted: ${r.expect})`} |`),
  '', '## Protocol, privacy and access', '', '| | Check |', '| --- | --- |',
  ...extra.map((e) => `| ${e.ok ? 'PASS' : 'FAIL'} | ${e.name}${e.why ? `: ${e.why}` : ''} |`),
  '', `${results.length + extra.length - failed} of ${results.length + extra.length} passed.`, '',
]
await fs.writeFile(`${outDir}/ask-report.md`, lines.join('\n'))
await fs.writeFile(`${outDir}/ask-transcript.json`, JSON.stringify(transcript, null, 2))
console.log(lines.join('\n'))
process.exit(failed === 0 ? 0 : 1)
