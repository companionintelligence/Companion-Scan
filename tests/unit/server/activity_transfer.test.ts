import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { kitchen } from './room_replay_fixture.ts'
import { startServer, SIGN_IN_ON, TEST_EMAIL, companionSession, builtWorldTokens } from './server_core_harness.ts'
import type { WorldProject } from '../../../src/world/types.ts'
import { activitySelection } from '../../../server/scene_agent/activity_transfer.ts'

test('single sighting binds the recording account, version, position consent and synthetic provenance', async t => {
  const { inputs, area } = kitchen()
  const other = 'guest@example.com'
  const owner = { sub: 'sub-' + TEST_EMAIL, email: TEST_EMAIL }
  const record = { ...inputs[1]!.meta, owner, notes: 'secret', geoAddress: 'private address', photo: 'lamp.jpg' }
  const base = '/1800000000001_kitchen'
  const server = await startServer({ ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: TEST_EMAIL + ',' + other,
    CI_MEMORY_WEB_ORIGIN: 'https://memory.example' }, async ({ scansDir, projectsFile }) => {
    await writeFile(projectsFile, JSON.stringify([{ projectId: 'place', name: 'Fixture',
      createdAt: 1, updatedAt: 1, areas: [area], floors: [], spatialFrame: { method: 'two-point-ground', frameId: 'frame-1' } }]))
    await writeFile(scansDir + base + '.glb', new Uint8Array(2048))
    await writeFile(scansDir + base + '.json', JSON.stringify(record))
  })
  t.after(() => server.stop())
  const slug = 'project-place'
  const tokens = await builtWorldTokens(server, slug)
  const file = server.worldsDir + '/' + slug + '.json'
  const world = JSON.parse(await readFile(file, 'utf8')) as WorldProject
  assert.equal(world.scans.length, 1)
  const scan = world.scans[0]!
  scan.calibrationToleranceM = 0.06
  await writeFile(file, JSON.stringify(world))
  const route = '/worlds/' + slug + '/activity-transfer'
  const auth = { bearer: await companionSession() }
  const list = { action: 'list', scanId: scan.scanId }
  const response = await server.post(route, list, auth)
  assert.equal(response.status, 200, response.text)
  assert.equal(response.headers.get('cache-control'), 'private, no-store')
  assert.equal(response.headers.get('X-Companion-Memory-Origin'), 'https://memory.example')
  const choices = response.json<{choices: {label:string; reference:string; canLocate:boolean}[]}>().choices
  const book = choices.find(c => c.label.toLowerCase() === 'book')!
  assert.ok(book?.canLocate, response.text)
  const preview = { ...list, action: 'twin' }
  const before = await readFile(file, 'utf8')
  const twin = await server.post(route, preview, auth)
  assert.equal(twin.status, 200, twin.text)
  assert.doesNotMatch(twin.text, /private|secret|walk-|\.jpg|@|glb|frame-1|"lat"|1800000000|proposed|inferred|project-place/i)
  assert.equal(twin.headers.get('cache-control'), 'private, no-store')
  const { twinSource } = JSON.parse(twin.text)
  assert.match(twinSource.sourceId, /^[a-f0-9]{32}$/)
  assert.equal(twinSource.simulated, true)
  assert.deepEqual(twinSource.objects.book.positionM, [3,0.45,0])
  assert.deepEqual(twinSource.objects.table.positionM, [2,0.45,2])
  assert.equal(twinSource.objects.chair.accuracyM, 0.06)
  assert.equal((await server.post(route, preview, auth)).text, twin.text)
  assert.equal(await readFile(file, 'utf8'), before)
  assert.equal((await server.post(route, {...preview, positionM:[3,2,1]}, auth)).status, 400)
  assert.equal((await server.post(route + '?token=other', preview, auth)).status, 400)
  const choice = { ...list, action: 'confirm', confirmed: true, reference: book.reference, includePosition: false }
  for (const bearer of [await companionSession(other), tokens.owner, tokens.editor]) {
    for (const request of [choice, preview]) {
      if (bearer) assert.ok([401,403,409].includes((await server.post(route, request, {bearer})).status))
    }
  }
  assert.equal((await server.post(route + '?token=owner', choice, auth)).status, 400)
  for (const extra of [{confirmed:false}, {earth:true}, {label:'x'}, {photos:true}, {simulated:false}]) {
    assert.equal((await server.post(route, { ...choice, ...extra }, auth)).status, 400)
  }
  const get = async (includePosition = false, reference = choice.reference) => {
    const r = await server.post(route, { ...choice, includePosition, reference }, auth)
    assert.equal(r.status, 200, r.text)
    assert.doesNotMatch(r.text, /chair|table|private|secret|walk-|\.jpg|@|glb|frame-1|"lat"|1800000000/)
    const result = JSON.parse(r.text)
    assert.equal(result.schema, 'companion.activity.v1')
    assert.equal(result.visit.simulated, true)
    assert.equal(result.visit.objects.length, 1)
    assert.equal(result.visit.objects[0].earth, null)
    assert.equal(result.visit.objects[0].evidenceId, null)
    return result.visit
  }
  const first = await get()
  assert.equal(first.revision, 1)
  assert.equal(first.frameId, null)
  assert.equal(first.aligned, false)
  assert.equal(first.objects[0].positionM, null)
  assert.equal(first.objects[0].accuracyM, null)
  assert.match(first.objects[0].label, /book/i)
  assert.deepEqual(await get(), first)
  const placed = await get(true)
  assert.equal(placed.revision, 2)
  assert.equal(placed.visitId, first.visitId)
  assert.equal(placed.aligned, true)
  assert.deepEqual(placed.objects[0].positionM, [3,0.45,0])
  assert.equal(placed.objects[0].accuracyM, 0.06)
  assert.equal((await get()).revision, 3)
  const source = server.scansDir + base + '.json'
  for (const patch of [{owner:null}, {capturedAt:undefined}, {simulated:false}, {detections:[]}]) {
    await writeFile(source, JSON.stringify({ ...record, ...patch }))
    assert.equal((await server.post(route, choice, auth)).status, 409)
    const retry = await server.post(route, preview, auth)
    if ('simulated' in patch) {
      assert.equal(retry.status, 200)
      const current = JSON.parse(retry.text).twinSource
      assert.equal(current.simulated, false)
      assert.notEqual(current.sourceId, twinSource.sourceId)
    } else assert.equal(retry.status, 409)
  }
})

test('unknown origin stays unknown and unverified placements cannot accompany one sighting', () => {
  const { inputs, world, area } = kitchen()
  world.name = 'Home'
  const input = inputs[1]!
  delete input.meta['simulated']
  const list = {action:'list' as const, scanId:input.scan.scanId}
  const result = activitySelection(world, 'self', input, [area], list)
  assert.ok(result && 'choices' in result)
  assert.equal(result.simulated, null)
  assert.equal(activitySelection(world, 'self', input, [area], {...list, action:'twin'}), null)
  const confirm = {action:'confirm' as const, confirmed:true as const, scanId:list.scanId, includePosition:true,
    reference:result.choices[0]!.reference}
  assert.equal(activitySelection(world, 'self', input, [area], confirm), null)
  assert.equal(activitySelection(world, 'other', input, [area], {...confirm,includePosition:false}), null)
})

test('the anonymous protocol check returns only the fixed app marker when the editor supports it', async t => {
  const server = await startServer({...SIGN_IN_ON, STATIC_DIR:'./public', ALLOWED_ORIGIN_PREFIX:'https://scan.example.test'})
  t.after(() => server.stop())
  // No page, a page the server allows, and a page it does not know: each gets the same answer, with no credentials.
  for (const origin of [null, 'https://scan.example.test', 'https://memory.example.test']) {
    const marker = await server.get('/companion-activities.json', origin ? {headers: {Origin: origin}} : {})
    assert.equal(marker.status, 200, marker.text)
    assert.deepEqual(JSON.parse(marker.text), {app:'ci-web-xr-scan',version:1})
    assert.equal(marker.headers.get('access-control-allow-origin'), '*', String(origin))
    assert.equal(marker.headers.has('access-control-allow-credentials'), false, String(origin))
    assert.equal(marker.headers.has('access-control-expose-headers'), false, String(origin))
    assert.equal(marker.headers.has('set-cookie'), false)
  }
})
