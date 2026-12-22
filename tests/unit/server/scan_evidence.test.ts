/** Synthetic only. Exercise the export, both SDKs, local stdio and private session boundary. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, writeFile, rm, chmod, unlink, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, type TestContext } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import sharp from 'sharp'
import { createChatBridge, CHATGPT_CALLBACK, CHATGPT_CLIENT } from '../../../server/agent_mcp/chatgpt_bridge.ts'
import { loadEvidence, projectScan, evidenceScope } from '../../../server/agent_mcp/scan_evidence.ts'

const metadata = {
  scaleKind: 'metric',
  owner: 'private owner',
  geoAddress: 'private street',
  detections: ['stove', 'sink', 'sink', 'chair'].map((label, i) => ({
    label,
    objectId: 'internal-' + i,
    confidence: 0.88,
    description: 'private text',
  })),
}
const floor = {
  units: 'm',
  frame: 'scan',
  areaM2: 12,
  ceilingHeightM: 2.4,
  floorZ: -1,
  rooms: [
    {
      polygon: [
        [0, 0],
        [3, 0],
        [3, 4],
        [0, 4],
      ],
    },
  ],
  walls: [{ x1: 0, y1: 0, x2: 3, y2: 0, planeId: 'internal-wall' }],
  openings: [],
  objects: [
    { label: 'private anchor', u: 5, v: 5 },
    ...metadata.detections.map(({ label, objectId }, i) => ({ label, objectId, u: 1 + i * 3, v: 1 + i * 4, z: i })),
  ],
}
const ids = ['internal-0', 'internal-1', 'internal-2']
const root = (name: string) => fileURLToPath(new URL('../../../scripts/' + name, import.meta.url))
async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'evidence-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const out = join(home, 'review.json'),
    input = join(home, 'select.json')
  const expires = new Date(Date.now() + 600_000).toISOString()
  await writeFile(join(home, 'test.json'), JSON.stringify(metadata))
  await writeFile(join(home, 'test.floor-plan.json'), JSON.stringify(floor))
  await sharp({ create: { width: 30, height: 20, channels: 3, background: 'orange' } })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toFile(join(home, 'approved.jpg'))
  await writeFile(
    input,
    JSON.stringify({
      expires,
      scans: [{ scan: 'A', base: 'test', objectIds: ids, photos: [{ frame: 10, file: 'approved.jpg' }] }],
    }),
  )
  execFileSync(process.execPath, [root('scan-evidence.ts'), input, out])
  return { out, input, expires, evidence: await loadEvidence(out) }
}
test('only explicit unique, grounded IDs are admitted from a metric scan', () => {
  const walk = projectScan('A', metadata, floor, ids, [])
  assert.equal(walk.objects.length, 3)
  assert.equal(walk.objects[0]?.aboveFloorM, 1)
  assert.doesNotMatch(JSON.stringify(walk), /private|internal|chair/)
  for (const bad of [['no-tag'], ['internal-0', 'internal-0']])
    assert.throws(() => projectScan('A', metadata, floor, bad, []))
  assert.throws(() => projectScan('A', { ...metadata, scaleKind: 'relative' }, floor, ids, []))
  assert.throws(() => projectScan('A', metadata, { ...floor, frame: 'project' }, ids, []))
  assert.throws(() => projectScan('A', metadata, { ...floor, units: 'cm' }, ids, []))
  assert.throws(() => projectScan('A', metadata, { ...floor, objects: [...floor.objects, ...floor.objects] }, ids, []))
})
test('omitted scene tags and openings are valid and coverage gaps survive projection', () => {
  const partial = {
    ...floor,
    objects: undefined,
    openings: undefined,
    possibleMultipleLevels: true,
    missingCoverage: ['ceiling'],
    ceilingHeightM: null,
  }
  const walk = projectScan('A', { scaleKind: 'metric' }, partial, [], [])
  assert.deepEqual(walk.openings, [])
  assert.deepEqual(walk.objects, [])
  assert.deepEqual(walk.missingCoverage, ['ceiling'])
  assert.equal(walk.possibleMultipleLevels, true)
  assert.equal(walk.ceilingHeightM, null)
  assert.throws(() => projectScan('A', metadata, partial, ids, []))
})
test('local stdio returns reviewed JPEG pixels, plan and locations, without exposing the original sidecars', async (t) => {
  const { out } = await fixture(t)
  const client = new Client({ name: 'local-check', version: '1' })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [root('scan-evidence-stdio.ts')],
      env: { SCAN_BRIDGE_EVIDENCE_FILE: out },
    }),
  )
  t.after(() => client.close())
  const list = await client.listTools()
  assert.deepEqual(
    list.tools.map((s) => s.name),
    ['inventory', 'object_locations', 'measure', 'floor_plan', 'photo'],
  )
  assert.ok(
    list.tools.every(
      (s) => s.annotations?.readOnlyHint && !s.annotations?.openWorldHint && !s._meta?.['securitySchemes'],
    ),
  )
  const run = async (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args })
  assert.deepEqual((await run('inventory', {})).structuredContent, {
    partial: true,
    scans: [{ scan: 'A', types: ['sink', 'stove'], frames: [10] }],
  })
  const photo = await run('photo', { scan: 'A', frame: 10 })
  assert.ok(Array.isArray(photo.content))
  const attachment = photo.content.find((item) => item.type === 'image')
  assert.equal(attachment.mimeType, 'image/jpeg')
  const info = await sharp(Buffer.from(attachment.data, 'base64')).metadata()
  assert.deepEqual([info.width, info.height, info.exif], [20, 30, undefined])
  const positions = (await run('object_locations', { scan: 'A' })).structuredContent as {
    objects: Array<{ insideMappedFloor: boolean }>
  }
  assert.deepEqual(
    positions.objects.map((o) => o.insideMappedFloor),
    [true, false, false],
  )
  assert.doesNotMatch(JSON.stringify(positions), /internal|private|chair|approved.jpg/)
  const plan = (await run('floor_plan', { scan: 'A', segments: true })).structuredContent as Record<string, unknown>
  assert.deepEqual(plan?.['walls'], [[0, 0, 3, 0]])
  assert.deepEqual(plan?.['outlines'], [floor.rooms[0]!.polygon])
  assert.equal(plan?.['wallFragments'], 1)
  const measurement = (await run('measure', { scan: 'A', from: 'stove', to: 'T2' })).structuredContent as Record<
    string,
    unknown
  >
  assert.equal(measurement?.['planarDistanceM'], 5)
  assert.equal(measurement?.['spatialDistanceM'], 5.099)
  assert.match(String(measurement?.['coverageWarning']), /outside/)
  for (const args of [
    { from: 'sink', to: 'stove' },
    { from: 'stove' },
    { from: 'T2', to: 'T2' },
    { from: 'stove', to: 'missing' },
  ]) {
    assert.equal((await run('measure', { scan: 'A', ...args })).isError, true)
  }
  for (const args of [
    { scan: 'B' },
    { scan: 'A', frame: 11 },
    { scan: 'A', file: '../private.jpg' },
    { scan: 'A', url: 'https://example.org/' },
  ]) {
    const result = await run('photo', args)
    assert.equal(result.isError, true)
    assert.doesNotMatch(JSON.stringify(result), /image\/jpeg/)
  }
  await unlink(out)
  assert.equal((await run('inventory', {})).isError, true)
})
test('exports are optional-photo, time limited, private and immutable', async (t) => {
  const { out, expires, evidence } = await fixture(t)
  const noPhoto = { expires, scans: [projectScan('A', metadata, floor, ids, [])] }
  const original = await readFile(out)
  const unsanitized = JSON.parse(original.toString('utf8'))
  unsanitized.scans[0].photos[0].jpeg = (await readFile(join(out, '..', 'approved.jpg'))).toString('base64')
  await writeFile(out, JSON.stringify(unsanitized))
  await assert.rejects(loadEvidence(out), /JPEGs processed/)
  await writeFile(out, JSON.stringify(noPhoto))
  assert.equal(await evidence.available(), false)
  assert.equal(
    (await loadEvidence(out)).tools.some(([name]) => name === 'photo'),
    false,
  )
  await writeFile(out, original)
  assert.equal(await evidence.available(), false)
  for (const bad of [
    { ...noPhoto, expires: new Date(0).toISOString() },
    { ...noPhoto, expires: new Date(Date.now() + 90000000).toISOString() },
    { ...noPhoto, address: 'private' },
    { ...noPhoto, scans: [...noPhoto.scans, ...noPhoto.scans] },
  ]) {
    await writeFile(out, JSON.stringify(bad))
    await assert.rejects(loadEvidence(out))
  }
  if (process.platform !== 'win32') {
    await writeFile(out, original)
    await symlink(out, out + '.link')
    await assert.rejects(loadEvidence(out + '.link'))
    await chmod(out, 0o644)
    await assert.rejects(loadEvidence(out))
  }
})
test('evidence uses separate OAuth consent, isolates facts sessions, and expires with its package', async (t) => {
  const { out, evidence } = await fixture(t)
  const origin = 'https://evidence.example',
    resource = origin + '/mcp'
  let snapshot: unknown
  const sessions = {
    load: () => snapshot,
    save: (state: unknown) => {
      snapshot = state
    },
  }
  const bridge = createChatBridge({ origin, evidence, sessions })
  const post = (path: string, body: Record<string, string>, headers = {}) =>
    bridge.handle(new Request(origin + path, { method: 'POST', headers, body: new URLSearchParams(body) }))
  const client_id = CHATGPT_CLIENT,
    redirect_uri = CHATGPT_CALLBACK
  const start = (scope: string) =>
    bridge.handle(
      new Request(
        origin +
          '/authorize?' +
          new URLSearchParams({
            scope,
            client_id,
            redirect_uri,
            resource,
            state: 'test',
            response_type: 'code',
            code_challenge_method: 'S256',
            code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
          }),
      ),
    )
  assert.equal((await start('scan.inventory')).status, 400)
  const r = await start(evidenceScope)
  assert.equal(r.status, 200)
  assert.match(await r.text(), /1 saved walk, plus 1 selected photo\./)
  const cookie = r.headers.get('set-cookie')!.split(';')[0]!
  assert.equal(bridge.approve(bridge.pending()[0]!), true)
  const d = await post('/decision', { ticket: cookie.split('=')[1]!, choice: 'allow' }, { cookie, origin })
  const code = new URL(d.headers.get('location')!).searchParams.get('code')!
  const pair = await (
    await post('/token', {
      client_id,
      resource,
      redirect_uri,
      grant_type: 'authorization_code',
      code,
      code_verifier: 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk',
    })
  ).json()
  assert.equal(pair.scope, evidenceScope)
  assert.ok(pair.expires_in <= 600)
  const version = '2026-07-28'
  const request = (name?: string) => {
    const method = name ? 'tools/call' : 'tools/list'
    return new Request(resource, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: 'Bearer ' + pair.access_token,
        'mcp-protocol-version': version,
        'mcp-method': method,
        ...(name ? { 'mcp-name': name } : {}),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method,
        params: {
          _meta: {
            'io.modelcontextprotocol/protocolVersion': version,
            'io.modelcontextprotocol/clientCapabilities': {},
            'io.modelcontextprotocol/clientInfo': { name: 'check', version: '1' },
          },
          ...(name ? { name, arguments: { scan: 'A' } } : {}),
        },
      }),
    })
  }
  const list = await (await bridge.handle(request())).json()
  assert.equal(list.result.tools.length, 5)
  for (const tool of list.result.tools) assert.deepEqual(tool._meta.securitySchemes[0].scopes, [evidenceScope])
  const photo = await (await bridge.handle(request('photo'))).json()
  assert.equal(photo.result.content[1].type, 'image')
  const inventory = {
    origin,
    upstream: 'https://scan.example/api/mcp',
    viewer: 'viewer-facts-ff161235-65a9-4417-9198-a519389a1484',
    place: 'one',
    sessions,
  }
  assert.throws(() => createChatBridge({ ...inventory, evidence }))
  const saved = snapshot
  assert.equal((await createChatBridge(inventory).handle(request())).status, 401)
  snapshot = saved
  const expired = createChatBridge({ origin, evidence, sessions })
  const clock = t.mock.method(Date, 'now', () => Date.parse(evidence.expires) + 1)
  try {
    assert.equal(await evidence.available(), false)
    assert.equal((await expired.handle(request('photo'))).status, 401)
    const refresh = new Request(origin + '/token', {
      method: 'POST',
      body: new URLSearchParams({ client_id, grant_type: 'refresh_token', refresh_token: pair.refresh_token }),
    })
    assert.equal((await expired.handle(refresh)).status, 403)
  } finally {
    clock.mock.restore()
  }
  snapshot = saved
  const next = JSON.parse(await readFile(out, 'utf8'))
  next.scans[0].photos = []
  await writeFile(out, JSON.stringify(next))
  assert.equal(
    (await createChatBridge({ origin, sessions, evidence: await loadEvidence(out) }).handle(request())).status,
    401,
  )
  assert.equal((await bridge.handle(request())).status, 401)
  assert.equal((await start(evidenceScope)).status, 403)
})
