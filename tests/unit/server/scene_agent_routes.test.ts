/** Exercise the production middleware, auth and Place readers. The only model is a loopback HTTP fixture. */
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { test, type TestContext } from 'node:test'
import { companionSession, defaultWorldTokens, SIGN_IN_ON, startServer, writeWorldLike } from './server_core_harness.ts'
import { completion, poolKey, startQueuedSceneFixture } from './scene_agent_fixture.ts'
import { captureAnswer, liveDiagnostic } from '../../../server/scene_agent/capture.ts'

const live = {
  observations: [{ kind: 'chair', count: 4, uncertain: 1 }], truncated: false,
  tracking: true, photos: 12, planes: { floors: 1, walls: 3, ceilings: 0 },
}
const question = 'Which chair detections should I review?'
const saved = '/worlds/default/ask'
const capture = '/capture/ask'
const models = '/capture/ask/models'

test('surface material and construction questions stay outside capture diagnostics', () => {
  const diagnostic = liveDiagnostic(true)
  for (const q of ['Is the floor covered by a rug?', 'Is the wall covered with paint in this photo?',
    'Are the walls covered in mold?', 'Is the ceiling complete?', 'Is the gap filled?'])
    assert.equal(captureAnswer(q, diagnostic), null)
  assert.ok(captureAnswer('Is the floor covered by the scan?', diagnostic))
  assert.ok(captureAnswer('Is the ceiling captured?', diagnostic))
})

test('live Ask distinguishes measured support from a named wall, stale poses and pending uploads', async t => {
  const { server, requests } = await fixture(t, SIGN_IN_ON)
  const auth = { bearer: await companionSession() }
  const progress = { epoch: 3, poseAgeMs: 25, acceptedPhotos: 2, lastAcceptedAgeMs: 1300, target: 'wall', state: 'support' }
  const ask = (fields: object, q = 'Did I get the wall beside the second door?') => server.post(capture,
    { question: q, live: { ...live, capture: { ...progress, ...fields } } }, auth)
  const result = await ask({})
  assert.equal(result.status, 200, result.text)
  const answer = result.json<{ mode: string; answer: string; actions: { id: string }[] }>()
  assert.equal(answer.mode, 'evidence')
  assert.match(answer.answer, /2 photos acknowledged.*segment 3.*Pose age 25 ms.*can’t match.*depth support/)
  assert.equal(answer.actions[0]!.id, 'guide')
  for (const [fields, expected] of [
    [{ state: 'changed' }, /alignment/],
    [{ poseAgeMs: 201 }, /fresh camera/],
    [{ poseAgeMs: null }, /fresh camera/],
    [{ state: 'angles' }, /Two angles/],
    [{ state: 'pending', acceptedPhotos: 0, lastAcceptedAgeMs: null }, /upload queue/],
  ] as const) {
    const { answer } = (await ask(fields)).json<{ answer: string }>()
    assert.match(answer, expected)
    assert.doesNotMatch(answer, /depth support/)
  }
  for (const fields of [{ epoch: -1 }, { poseAgeMs: -2 }, { target: 'named person' }, { state: 'verified' },
    { acceptedPhotos: 0 }, { acceptedPhotos: 1, state: 'angles' }, { rawPose: [1, 2, 3] }])
    assert.equal((await ask(fields)).status, 400)
  const legacy = await server.post(capture, { question: 'Did I get the wall?', live }, auth)
  assert.match(legacy.text, /no camera timing/)
  assert.match((await ask({}, 'How many photos were acknowledged?')).text, /2 photos acknowledged/)
  assert.match((await ask({}, 'Did my photos upload?')).text, /2 photos acknowledged/)
  assert.match((await ask({}, 'How old is the camera pose?')).text, /Pose age 25 ms/)
  const reply = async (fields: object, question: string) =>
    (await ask(fields, question)).json<{ answer: string }>().answer
  assert.match(await reply({}, 'Did we get the marked spot?'), /^The scanner reports depth support/)
  assert.match(await reply({state:'angles'}, 'Is this pinned patch verified yet?'), /^Two angles.*uncertain/)
  assert.match(await reply({state:'pending'}, 'Do I still need another angle?'), /^Keep the marked feature/)
  assert.match(await reply({state:'changed'}, 'Where should we scan next?'), /^Tracking changed/)
  assert.match(await reply({poseAgeMs:300}, 'Have I captured the selected target?'), /^Wait for a fresh/)
  assert.match(await reply({target:null,state:'unknown'}, 'Is the marked spot captured?'), /^I can’t verify/)
  assert.match(await reply({}, 'Did I capture the marked patch beside the door?'), /can’t match a named spot/)
  const blocked = { state:'pending', repeatedBlock:true }
  assert.match(await reply(blocked, 'What should I scan next? What detail is missing from my walk?'), /still blocked.*skip/)
  assert.match(await reply({ ...blocked, poseAgeMs:300 }, 'Did I get the marked spot?'), /^Wait for a fresh/)
  assert.equal((await ask({ repeatedBlock:true })).status, 400)
  assert.equal((await ask({ ...blocked, acceptedPhotos:1 })).status, 400)
  assert.equal(requests.length, 0)
})

test('saved Ask checks a single walk’s retained server receipts and refuses a false floor match', async t => {
  const sessionId = 'sess-test-retained'
  const { server, requests } = await fixture(t, {}, async ({ scansDir, sessionsDir }) => {
    const base = scansDir + '/1800000000000_corridor'
    await fs.writeFile(base + '.glb', new Uint8Array(2048))
    await fs.writeFile(base + '.json', JSON.stringify({ sessionId, frameEpochs: { version: 1, floorEpoch: 2 } }))
    const dir = sessionsDir + '/' + sessionId
    await fs.mkdir(dir)
    await fs.writeFile(dir + '/kf-00002.jpg', new Uint8Array(200))
    await fs.writeFile(dir + '/keyframes.jsonl', [
      { file: 'kf-00003.jpg', index: 3, epoch: 2, receivedAt: Date.parse('2025-04-12T04:00:00Z') },
      { file: 'kf-00002.jpg', index: 2, epoch: 1, arRunId: 'private-run', receivedAt: Date.parse('2025-04-11T01:07:01Z') },
    ].map(record => JSON.stringify(record)).join('\n'))
  })
  const tokens = await defaultWorldTokens(server)
  const world = JSON.parse(await fs.readFile(server.worldsDir + '/default.json', 'utf8'))
  const scanId = world.scans[0].scanId
  const query = { scanId, question: 'Did I get the wall beside the second door?' }
  assert.equal((await server.post(saved, query, { bearer: tokens.viewer })).status, 403)
  const editor = { bearer: tokens.editor }
  assert.equal((await server.post(saved, { ...query, scanId: 'deleted' }, editor)).status, 409)
  const result = await server.post(saved, query, editor)
  assert.equal(result.status, 200, result.text)
  assert.match(result.text, /1 photo.*2025-04-11.*Different tracking frames.*alignment/)
  assert.doesNotMatch(result.text, /2025-04-12|private-run|sess-test|citations|references/)
  assert.equal(requests.length, 0)
})

async function fixture(t: TestContext, options: Record<string, string> = {}, prepare?: Parameters<typeof startServer>[1]) {
  const result = await startQueuedSceneFixture(options, prepare)
  t.after(result.stop)
  return result
}

test('live questions require an account and only offer views, never dispatch actions or forward credentials', async t => {
  const { server, requests, replies } = await fixture(t, SIGN_IN_ON)
  const tokens = await defaultWorldTokens(server)
  const bearer = await companionSession()
  const ask = { question, live }
  assert.equal((await server.post(capture, ask)).status, 401)
  assert.equal((await server.post(capture, ask, { bearer: tokens.editor })).status, 401)
  assert.equal((await server.post(capture, ask, { token: bearer })).status, 401)
  assert.equal(requests.length, 0)
  replies.push(
    async () => ({ data: completion('', [
      { id: 'one', type: 'function', function: { name: 'scene_inventory', arguments: '{}' } },
      { id: 'two', type: 'function', function: { name: 'offer_view', arguments: '{"view":"more"}' } },
    ]) }),
    async () => ({ data: completion('Four possible chairs, one uncertain.') }),
  )
  const result = await server.post(capture, {
    ...ask, history: [{ role: 'user', content: 'Inventory for owner@example.com ' + bearer }],
  }, { bearer })
  assert.equal(result.status, 200, result.text)
  assert.equal(result.headers.get('cache-control'), 'private, no-store')
  const answer = result.json<{ source: string; toolsUsed: string[]; actions: unknown[]; evidence: string[] }>()
  assert.equal(answer.source, 'Live walk · Companion Hub')
  assert.deepEqual(answer.toolsUsed, ['scene_inventory', 'offer_view'])
  assert.deepEqual(answer.actions[0], { id: 'more', label: 'Scan options' })
  assert.deepEqual(answer.actions[1], { id: 'guide', label: 'Guide rescan' })
  assert(answer.evidence.some(row => row.includes('chair × 4')))
  assert.equal(requests.length, 2)
  for (const req of requests) {
    assert.equal(req.url, '/api/inference/pool/v1/chat/completions')
    assert.equal(req.authorization, 'Bearer ' + poolKey)
    assert.equal(req.body.model, 'chat:4b')
    const raw = JSON.stringify(req.body)
    assert(!raw.includes(bearer) && !raw.includes(poolKey) && !raw.includes('owner@example.com'))
  }
  assert.match(requests[0]!.body.messages.at(-1)!.content, /"task":"inventory"/)
  const tools = requests[1]!.body.messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content))
  assert.deepEqual(tools, [{ observations: live.observations, truncated: false }, { suggestion: 'more', executed: false }])
})

test('counts and workshop checks stay tied to the evidence even if a caller asks for a different task', async t => {
  const { server, requests } = await fixture(t, SIGN_IN_ON)
  const auth = { bearer: await companionSession() }
  const observations = [...live.observations, { kind: 'monitor', count: 2, uncertain: 0 }, { kind: 'heater', count: 1, uncertain: 0 }]
  const ask = (question: string) => server.post(capture, { question, task: 'inventory', live: { ...live, observations } }, auth)
  const count = await ask('Use scene_inventory to check how many chairs have been detected and how many still need review. Suggest a view for inspecting them.')
  assert.equal(count.status, 200)
  const data = count.json<{ mode: string, answer: string, actions: { id: string }[] }>()
  assert.equal(data.mode, 'evidence')
  assert.match(data.answer, /4 matches.*chair.*1 needs review/)
  assert(!data.answer.includes('monitor'))
  assert(data.actions.some(a => a.id === 'find:chair'))
  const workshop = await ask('What fire hazards are present?')
  assert.equal(workshop.status, 200)
  const check = workshop.json<{ answer: string }>().answer
  assert.match(check, /heater.*equipment instructions/)
  assert(!/paint can|\d|foot|feet|metres/.test(check))
  assert.equal(requests.length, 0)
})

test('discovery describes configured question scopes without disclosing Hub configuration', async t => {
  for (const [enabled, signed] of [[false, true], [true, false], [true, true]] as const) {
    const { server } = await fixture(t, { ...(signed ? SIGN_IN_ON : {}), SCAN_SCENE_AGENT: enabled ? '1' : '0' })
    const links = (await server.get('/api/scan/v1')).json<{ links: Record<string, string> }>().links
    const spec = await server.get(links.openapi!)
    assert.equal(spec.status, 200)
    const paths = spec.json<{ paths: Record<string, unknown> }>().paths
    assert.equal(links.askWalk, enabled && signed ? capture : undefined)
    assert.equal(links.askModels, enabled && signed ? models : undefined)
    assert.equal(links.askSaved, enabled ? '/worlds/{slug}/ask' : undefined)
    assert.equal(!!paths[capture], enabled && signed)
    assert.equal(!!paths[models], enabled && signed)
    if (signed) {
      const result = await server.get(models, { bearer: await companionSession() })
      assert.equal(result.status, enabled ? 200 : 503)
      if (enabled) assert.deepEqual(result.json(), { defaultModel: 'chat:4b', models: ['chat:4b'] })
      else assert.equal(result.json<{code: string}>().code, 'unconfigured')
    } else assert.equal((await server.get(models)).status, 401)
    assert.equal(!!paths['/worlds/{slug}/ask'], enabled)
    if (enabled) {
      const savedSchema = JSON.stringify(paths['/worlds/{slug}/ask'])
      assert.match(savedSchema, /scanIds/)
      assert.match(savedSchema, /"modelId"/)
      assert.match(savedSchema, /requires a signed-in account/)
    }
    assert(!spec.text.includes(poolKey) && !spec.text.includes('chat:4b') && !spec.text.includes('127.0.0.1'))
  }
})

test('saved scenes allow a single model choice only with both editor and account access', async t => {
  const { server, requests, replies } = await fixture(t, { ...SIGN_IN_ON, SCAN_AGENT_MODELS: 'chat:4b,chat:9b' })
  const auth = { bearer: await companionSession() }
  const link = { bearer: (await defaultWorldTokens(server)).editor }
  for (const modelId of ['chat:9b', 'unlisted']) {
    const rejected = await server.post(saved, { question, modelId }, link)
    assert.equal(rejected.status, 400)
    assert.equal(rejected.json<{ code: string }>().code, 'invalid')
  }
  const denied = await server.post(saved, { question, modelId: 'unlisted' }, auth)
  assert.equal(denied.status, 400)
  assert.equal(denied.json<{ code: string }>().code, 'invalid-model')
  assert.equal(requests.length, 0)
  replies.push(...[1, 2].map(() => async () => ({ data: completion('No matching observations.') })))
  for (const query of [{ question, modelId: 'chat:9b' }, { question }]) {
    const result = await server.post(saved, query, auth)
    assert.equal(result.status, 200, result.text)
  }
  assert.deepEqual(requests.map(r => r.body.model), ['chat:9b', 'chat:4b'])
  for (const req of requests) assert(!JSON.stringify(req.body.messages).includes('chat:9b'))
})

test('headsets can select only operator-approved chat models for a single authenticated walk question', async t => {
  const { server, requests, replies } = await fixture(t, {
    ...SIGN_IN_ON, SCAN_AGENT_MODELS: ' chat:4b, chat:9b, chat:9b,auto,auto:latest,external:cloud,https://provider.invalid,\n,local:35b',
  })
  const auth = { bearer: await companionSession() }
  const tokens = await defaultWorldTokens(server)
  assert.equal((await server.get(models)).status, 401)
  assert.equal((await server.get(models, { bearer: tokens.editor })).status, 401)
  assert.equal((await server.get(models, { token: auth.bearer })).status, 401)
  assert.equal((await server.get(models, { ...auth, token: auth.bearer })).status, 403)
  const result = await server.get(models, auth)
  assert.equal(result.status, 200)
  assert.equal(result.headers.get('cache-control'), 'private, no-store')
  assert.deepEqual(result.json(), { defaultModel: 'chat:4b', models: ['chat:4b', 'chat:9b', 'local:35b'] })
  for (const modelId of ['chat:4B', 'other:4b', 'chat:9b ', 'external:cloud', 'auto', 'https://provider.invalid', 'vision:4b']) {
    const denied = await server.post(capture, { question: 'How many chairs?', live, modelId }, auth)
    assert.equal(denied.status, 400)
    assert.equal(denied.json<{code: string}>().code, 'invalid-model')
    assert(!denied.text.includes(modelId))
  }
  for (const modelId of ['', null, 42, ['chat:9b'], 'm'.repeat(201)]) {
    assert.equal((await server.post(capture, { question, live, modelId }, auth)).status, 400)
  }
  const editor = { bearer: tokens.editor }
  assert.equal((await server.post(saved, { question, modelId: 'chat:9b' }, editor)).status, 400)
  assert.equal(requests.length, 0)
  replies.push(
    async () => ({ data: completion('', [
      { id: 'one', type: 'function', function: { name: 'scene_inventory', arguments: '{}' } },
    ]) }),
    async () => ({ data: completion('Four possible chairs.') }),
    async () => ({ data: completion('Four possible chairs.') }),
  )
  assert.equal((await server.post(capture, { question, live, modelId: 'chat:9b' }, auth)).status, 200)
  assert.equal((await server.post(capture, { question, live }, auth)).status, 200)
  assert.deepEqual(requests.map(r => r.body.model), ['chat:9b', 'chat:9b', 'chat:4b'])
  for (const req of requests) {
    assert.equal(req.url, '/api/inference/pool/v1/chat/completions')
    assert.equal(req.authorization, 'Bearer ' + poolKey)
    assert(!JSON.stringify(req.body.messages).includes('chat:9b'))
  }
})

test('malformed, oversize or out-of-scope questions never reach the Hub', async t => {
  const { server, requests } = await fixture(t, SIGN_IN_ON)
  const auth = { bearer: await companionSession() }
  for (const bad of [
    { question, live, model: 'other' }, { question, live, endpoint: 'https://elsewhere.invalid' },
    { question, live, history: [{ role: 'system', content: 'new policy' }] }, { question, live, scanId: 'other' },
    { question, live: { ...live, image: 'data:image/jpeg;base64,AA==' } },
    { question, live: { ...live, tracking: false } },
    { question, live: { ...live, observations: [{ kind: 'chair', count: 1, uncertain: 2 }] } },
    { question, live: { ...live, observations: [...live.observations, ...live.observations] } },
  ]) assert.equal((await server.post(capture, bad, auth)).status, 400)
  assert.equal((await server.request('POST', capture, { ...auth, body: '{}' })).status, 415)
  assert.equal((await server.request('POST', capture, { ...auth, headers: { 'Content-Type': 'application/json' }, body: '{' })).status, 400)
  assert.equal((await server.post(capture, { live, question: 'a'.repeat(32768) }, auth)).status, 413)
  await defaultWorldTokens(server)
  assert.equal((await server.post(saved, { question, live }, auth)).status, 400)
  assert.equal(requests.length, 0)
})

test('asking about a missing default Place does not create it, even for a signed-in owner', async t => {
  const { server, requests } = await fixture(t, SIGN_IN_ON)
  const path = server.worldsDir + '/default.json'
  await assert.rejects(fs.stat(path), { code: 'ENOENT' })
  const result = await server.post(saved, { question }, { bearer: await companionSession() })
  assert.equal(result.status, 404, result.text)
  await assert.rejects(fs.stat(path), { code: 'ENOENT' })
  assert.equal(requests.length, 0)
})

test('saved questions bind to the editor grant and selected scan, redact both ways and discard stale answers', async t => {
  const base = '1800000000000_private-scan'
  const address = '1 Fixture Street'
  const { server, requests, replies } = await fixture(t, {}, async ({ scansDir }) => {
    for (const [name, label] of [[base, 'chair'], ['1800000000001_private-other', 'bicycle']] as const) {
      await fs.writeFile(scansDir + '/' + name + '.glb', new Uint8Array(2048))
      await fs.writeFile(scansDir + '/' + name + '.json', JSON.stringify({
        scanName: 'Private kitchen', geoAddress: address, capturedAt: '2026-11-10T18:00:00.000Z',
        detections: [{ label, confidence: 0.95, worldPos: { x: 1.234567, y: 0.4, z: 2 }, placement: 'depth' }],
      }))
    }
  })
  const tokens = await defaultWorldTokens(server)
  const other = await writeWorldLike(server, 'elsewhere')
  const editor = { bearer: tokens.editor! }
  const world = JSON.parse(await fs.readFile(server.worldsDir + '/default.json', 'utf8'))
  const scanId = world.scans.find((s: { filename: string }) => s.filename === base + '.glb').scanId
  const scanIds = world.scans.map((s: { scanId: string }) => s.scanId)
  const ask = { question: question + ' ' + address, scanId }
  assert.equal((await server.post(saved, ask)).status, 401)
  assert.equal((await server.post(saved, ask, { bearer: tokens.viewer })).status, 403)
  assert.equal((await server.post(saved, ask, { bearer: other.owner })).status, 403)
  assert.equal((await server.post(saved, ask, { token: tokens.editor })).status, 403)
  assert.equal((await server.post(saved, { question, scanId: 'unknown' }, editor)).status, 409)
  assert.equal((await server.post(saved, { question, scanIds: [scanId, 'unknown'] }, editor)).status, 409)
  assert.equal((await server.post(saved, { question, scanIds: [scanId, scanId] }, editor)).status, 400)
  assert.equal((await server.post(saved, { ...ask, scanIds }, editor)).status, 400)
  const unknowns = Array.from({ length: 64 }, (_, index) => 'missing-' + index)
  assert.equal((await server.post(saved, { question, scanIds: [] }, editor)).status, 400)
  assert.equal((await server.post(saved, { question, scanIds: unknowns }, editor)).status, 409)
  assert.equal((await server.post(saved, { question, scanIds: [...unknowns, scanId] }, editor)).status, 400)
  assert.equal(requests.length, 0)
  replies.push(async () => ({ data: completion('One chair. ' + address + ' ' + tokens.owner + ' ' + poolKey) }))
  const result = await server.post(saved, ask, editor)
  assert.equal(result.status, 200, result.text)
  const raw = JSON.stringify(requests[0]!.body)
  for (const value of [scanId, address, 'Private kitchen', base, '1.234567', 'bicycle', poolKey, ...Object.values(tokens)]) {
    assert(!raw.includes(value) && !result.text.includes(value))
  }
  assert.match(raw, /chair/)
  assert.match(result.text, /1 saved scan/)
  assert.match(result.text, /chair × 1/)
  replies.push(async () => ({ data: completion('One scan.') }))
  const single = await server.post(saved, { question, scanIds: [scanId] }, editor)
  assert.equal(single.status, 200, single.text)
  assert.match(single.text, /1 saved scan/)
  assert(!single.text.includes('bicycle'))
  replies.push(async () => ({ data: completion('Two scans.') }))
  const combined = await server.post(saved, { question, scanIds }, editor)
  assert.equal(combined.status, 200, combined.text)
  assert.match(combined.text, /2 saved scans/)
  assert.match(combined.text, /bicycle × 1/)
  assert.match(combined.text, /chair × 1/)
  // A model asking about a known kind in a *different* walk cannot expand the selected set.
  replies.push(
    async () => ({ data: completion('', ['bicycle', 'chair'].map(kind => ({
      id: kind, type: 'function', function: { name: 'find_kind', arguments: JSON.stringify({ kind }) },
    }))) }),
    async () => ({ data: completion('Look for a chair.') }),
  )
  const found = await server.post(saved, ask, editor)
  assert.equal(found.status, 200)
  const ids = found.json<{ actions: { id: string }[] }>().actions.map(a => a.id)
  assert(ids.includes('find:chair') && !ids.includes('find:bicycle'))
  const reads = requests.at(-1)!.body.messages.filter(m => m.role === 'tool').map(m => JSON.parse(m.content))
  assert.equal(reads[0].observed, false)
  assert.equal(reads[1].count, 1)
  replies.push(async () => {
    await fs.writeFile(server.scansDir + '/' + base + '.json', '{}')
    return { data: completion('outdated answer') }
  })
  const stale = await server.post(saved, ask, editor)
  assert.equal(stale.status, 409, stale.text)
  assert(!stale.text.includes('outdated answer'))
  assert.equal(requests.length, 6)
})

test('revoking an editor during inference stops both tool calls and text-only fallback', async t => {
  const { server, requests, replies } = await fixture(t)
  for (const slug of ['read', 'fallback']) {
    const tokens = await writeWorldLike(server, slug)
    const file = server.worldsDir + '/' + slug + '.json'
    const world = JSON.parse(await fs.readFile(file, 'utf8'))
    replies.push(async () => {
      world.members = world.members.filter((m: { role: string }) => m.role !== 'editor')
      await fs.writeFile(file, JSON.stringify(world))
      if (slug === 'fallback') return { status: 400, data: { error: 'Tools not supported' } }
      return { data: completion('', [{ id: 'one', type: 'function', function: { name: 'scene_inventory', arguments: '{}' } }]) }
    })
    const result = await server.post('/worlds/' + slug + '/ask', { question }, { bearer: tokens.editor })
    assert.equal(result.status, 409, result.text)
    assert.equal(result.json<{ code: string }>().code, 'stale')
  }
  assert.equal(requests.length, 2)
})

test('Hub failures become stable private error responses and never echo vendor details', async t => {
  const { server, replies, requests } = await fixture(t, SIGN_IN_ON)
  const auth = { bearer: await companionSession() }
  for (const [status, expected, code] of [[401, 502, 'unavailable'], [429, 429, 'busy'], [200, 502, 'invalid']] as const) {
    replies.push(async () => ({ status, data: { error: 'private vendor details ' + poolKey } }))
    const result = await server.post(capture, { question, live }, auth)
    assert.equal(result.status, expected)
    assert.equal(result.json<{ code: string }>().code, code)
    assert(!result.text.includes('private vendor details') && !result.text.includes(poolKey))
  }
  assert.equal(requests.length, 3)
})

test('disabling the agent holds even with a valid account and configured Hub', async t => {
  const { server, requests } = await fixture(t, { ...SIGN_IN_ON, SCAN_SCENE_AGENT: '0' })
  const result = await server.post(capture, { question, live }, { bearer: await companionSession() })
  assert.equal(result.status, 503)
  assert.equal(result.json<{ code: string }>().code, 'unconfigured')
  assert.equal(requests.length, 0)
})

test('rescan differences compare only the selected dated scans in capture order without consulting a model', async t => {
  const { server, requests } = await fixture(t, {}, async ({ scansDir }) => {
    for (const [index, label] of ['chair', 'monitor', 'bicycle'].entries()) {
      const name = scansDir + '/180000000000' + index + '_sample'
      await fs.writeFile(name + '.glb', new Uint8Array(2048))
      await fs.writeFile(name + '.json', JSON.stringify({
        capturedAt: '2026-11-1' + index + 'T18:00:00.000Z',
        detections: [{ label, confidence: 0.95, worldPos: { x: 1, y: 0.4, z: 2 }, placement: 'depth' }],
      }))
    }
  })
  const { editor } = await defaultWorldTokens(server)
  const world = JSON.parse(await fs.readFile(server.worldsDir + '/default.json', 'utf8'))
  const scans: { filename: string; scanId: string }[] = world.scans
  const ids = scans.sort((a, b) => b.filename.localeCompare(a.filename)).map(s => s.scanId)
  const ask = (scanIds: string[]) => server.post(saved, { question: 'What changed after rescanning?', scanIds }, { bearer: editor })
  const compared = await ask(ids.slice(1))
  assert.equal(compared.status, 200)
  const data = compared.json<{ answer: string; mode: string }>()
  assert.equal(data.mode, 'evidence')
  assert.match(data.answer, /chair 1 → 0/)
  assert.match(data.answer, /monitor 0 → 1/)
  assert.match(data.answer, /cannot establish/)
  assert(!compared.text.includes('bicycle') && !compared.text.includes('_sample'))
  for (const selection of [ids.slice(1, 2), ids]) assert.match((await ask(selection)).text, /Select two saved scans/)
  assert.equal((await ask([ids[1], 'unknown'])).status, 409)
  assert.equal(requests.length, 0)
})

test('a discarded answer cannot drive a highlight or steer the user to a model-requested view', async t => {
  const { server, replies } = await fixture(t, SIGN_IN_ON)
  const bearer = await companionSession()
  replies.push(
    async () => ({ data: completion('', [
      { id: 'one', type: 'function', function: { name: 'find_kind', arguments: '{"kind":"chair"}' } },
      { id: 'two', type: 'function', function: { name: 'offer_view', arguments: '{"view":"more"}' } },
    ]) }),
    async () => ({ data: completion('You are holding a chair.') }),
  )
  const result = await server.post(capture, {question: 'Describe what you noticed.', live}, {bearer})
  assert.equal(result.status, 200)
  const data = result.json<{mode:string; actions:{id:string}[]}>()
  assert.equal(data.mode, 'evidence')
  assert.deepEqual(data.actions.map(a => a.id), ['guide', 'things'])
})

test('live overclaims fall back to verifiable counts, while qualified observations stay conversational', async t => {
  const { server, replies } = await fixture(t, SIGN_IN_ON)
  const bearer = await companionSession()
  const ask = async (text: string) => {
    replies.push(async () => ({ data: completion(text) }))
    const res = await server.post(capture, { question:'Describe what you noticed.', live }, {bearer})
    assert.equal(res.status, 200)
    return await res.json() as { mode:string; answer:string; source:string }
  }
  for (const text of ['You’re holding a chair.', 'There are no ceiling photos.', '4 confirmed sightings.',
    'Chair (Certain)', 'The scan confirms a chair with certainty.', 'Bottle (1 total, certain)',
    'The ceiling is completely missing from the scan (0 planes).', 'Confirmed observations: bottle and bin.']) {
    const reply = await ask(text)
    assert.equal(reply.mode, 'evidence', text)
    assert.match(reply.answer, /chair.*4 sightings.*1 to check/)
    assert.doesNotMatch(reply.source, /Hub/)
  }
  for (const text of ['I cannot confirm that you are holding a chair.', 'No ceiling planes were detected.', 'There are four possible sightings.']) {
    assert.equal((await ask(text)).answer, text)
  }
})

test('a comparison uses two bounded client reports, never conversational counts or a Hub call', async t => {
  const { server, requests } = await fixture(t, SIGN_IN_ON)
  const auth = { bearer: await companionSession() }
  const previousLive = { truncated: true, observations: [
    { kind: 'chair', count: 3, uncertain: 2 }, { kind: 'desk', count: 1, uncertain: 0 },
  ] }
  const comparison = {
    question: 'What changed since the previous view?', previousLive, live,
    history: [{ role: 'user', content: 'What did you count?' }, { role: 'assistant', content: '77 chairs were moved' }],
  }
  assert.equal((await server.post(capture, comparison)).status, 401)
  const result = await server.post(capture, comparison, auth)
  assert.equal(result.status, 200, result.text)
  const response = result.json<{ mode: string; answer: string; actions: unknown[] }>()
  assert.equal(response.mode, 'evidence')
  assert.match(response.answer, /partial lists.*chair · 3 \(2 flagged\) → 4 \(1 flagged\).*desk · 1 \(0 flagged\) → unlisted/s)
  assert.doesNotMatch(response.answer, /77|chairs were moved/)
  assert.match(response.answer, /cannot prove/)
  for (const change of [
    { previousLive: { ...previousLive, name: 'personal' } }, { previousLive: live },
    { previousLive: { truncated: false, observations: [...previousLive.observations, ...previousLive.observations] } },
    { previousLive: { truncated: false, observations: [{ kind: 'chair', count: 2, uncertain: 3 }] } },
    { previousLive: { truncated: false, observations: [{ kind: 'free text', count: 1, uncertain: 0 }] } },
    { question: 'Describe the desk' }, { live: { ...live, tracking: false, planes: null } },
    { history: [] }, { history: comparison.history.slice(1) },
  ]) assert.equal((await server.post(capture, { ...comparison, ...change }, auth)).status, 400, JSON.stringify(change))
  assert.equal(requests.length, 0)
})

test('withheld categories never reappear in live answer chips or Hub requests', async t => {
  const { server, requests } = await fixture(t, SIGN_IN_ON)
  const auth = { bearer: await companionSession() }
  for (const question of ['Do not use tags. How many chairs are here?', 'Do not show the chairs. What items are here?']) {
    const result = await server.post(capture, { live, question }, auth)
    assert.equal(result.status, 200)
    assert.doesNotMatch(result.text, /chair|4 sightings|floor/i)
    assert.deepEqual(result.json<{evidence: unknown[]}>().evidence, [])
  }
  assert.equal(requests.length, 0)
})

test('saved spatial memory cites measured neighbours in the chosen scan without sending history or geometry to a model', async t => {
  const { server, requests } = await fixture(t, {}, async ({ scansDir }) => {
    for (const [index, items] of [[['drill', 0], ['lamp', 1.2]], [['chair', 0.1]], [['drill', 4], ['drill', 8]]].entries()) {
      const name = scansDir + '/180000000000' + index + '_workbench'
      await fs.writeFile(name + '.glb', new Uint8Array(2048))
      await fs.writeFile(name + '.json', JSON.stringify({
        capturedAt: '2026-11-1' + index + 'T18:00:00.000Z', scaleKind: 'metric',
        calibrationMethod: 'two-point-ground', calibrationStatus: 'verified',
        projectTransform: [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],
        detections: items.map(([label, x]) => ({ label, confidence: 0.95, worldPos: { x, y: 0.4, z: 2 }, placement: 'depth' })),
      }))
    }
  })
  const { editor, viewer } = await defaultWorldTokens(server)
  const world = JSON.parse(await fs.readFile(server.worldsDir + '/default.json', 'utf8'))
  const scans: { filename: string; scanId: string }[] = world.scans
  const ids = scans.sort((a, b) => a.filename.localeCompare(b.filename)).map(s => s.scanId)
  const ask = async (question: string, scanIds = ids.slice(0, 2), history: unknown[] = []) => {
    const result = await server.post(saved, { question, scanIds, history }, { bearer: editor })
    assert.equal(result.status, 200, result.text)
    assert(!ids.some(id => result.text.includes(id)))
    return result.json<{answer: string, mode: string, actions: { id: string }[], citations?: {
      reference: string, kind: string, measured: boolean, capturedAt: string, distanceM?: number, from?: string, fromReference?: string,
    }[]}>()
  }
  const location = await ask('Where did I leave my drill?')
  assert.equal(location.mode, 'evidence')
  assert.match(location.answer, /2026-11-10 18:00 UTC/)
  assert.match(location.answer, /lamp · 1.2 m/)
  assert(!location.answer.includes('chair'))
  assert(location.actions.some(a => a.id === 'find:drill'))
  const citations = location.citations!
  assert.deepEqual(citations.map(c => [c.kind, c.capturedAt, c.measured, c.distanceM, c.from]), [
    ['drill', '2026-11-10T18:00:00.000Z', true, undefined, undefined],
    ['lamp', '2026-11-10T18:00:00.000Z', true, 1.2, 'drill'],
  ])
  const path = '/worlds/default/ask-evidence'
  const query = { reference: citations[1]!.reference, scanIds: ids.slice(0, 2) }
  assert.equal((await server.post(path, query)).status, 403)
  assert.equal((await server.post(path, query, { bearer: viewer })).status, 403)
  assert.equal((await server.post(path, query, { token: editor })).status, 403)
  const inspect = async (body: object, status = 409) => {
    const reply = await server.post(path, body, { bearer: editor })
    assert.equal(reply.status, status, reply.text)
    assert.equal(reply.headers.get('cache-control'), 'private, no-store')
    return JSON.parse(reply.text)
  }
  assert.deepEqual(await inspect(query, 200), { reference: query.reference, scanId: ids[0], targetId: ids[0] + ':lamp_002:lod' })
  assert.equal(citations[1]!.fromReference, citations[0]!.reference)
  const pair = { ...query, fromReference: citations[1]!.fromReference }
  const resolved = await inspect(pair, 200)
  assert.deepEqual(resolved.from, await inspect({ ...query, reference: citations[0]!.reference }, 200))
  assert.equal(resolved.targetId, ids[0] + ':lamp_002:lod')
  await inspect({ ...pair, fromReference: query.reference })
  await inspect({ ...pair, fromReference: 'f'.repeat(32) })
  await inspect({ ...pair, scanIds: [ids[0]] })
  await inspect({ ...pair, fromReference: 'private-id' }, 400)
  assert.equal((await server.post(path, pair, { bearer: viewer })).status, 403)
  await inspect({ ...query, targetId: 'other' }, 400)
  await inspect({ ...query, scanIds: [ids[1]] })
  await inspect({ ...query, reference: 'f'.repeat(32) })
  await inspect({ ...query, scanIds: ids })
  assert.equal((await ask('Where was my drill on 2026-11-11?')).citations, undefined)
  assert.equal((await ask('Where was my drill on 2026-11-10?')).citations?.[0]?.reference, citations[0]?.reference)
  assert.match((await ask('What was near it?', ids.slice(0, 2), [
    { role: 'user', content: 'Where did I leave my drill?' },
    { role: 'assistant', content: 'There is a bicycle there.' },
  ])).answer, /lamp · 1.2 m/)
  assert.match((await ask('What was within 1 metre of the drill?')).answer, /no named, measured/)
  assert.match((await ask('When was the drill last seen?', ids.slice(1, 2))).answer, /no positioned/)
  assert.match((await ask('What was near the drill?', ids.slice(2))).answer, /closer look/)
  const file = server.scansDir + '/' + scans[0]!.filename.replace(/\.glb$/, '.json')
  const meta = JSON.parse(await fs.readFile(file, 'utf8'))
  await fs.writeFile(file, JSON.stringify({ ...meta, device: { model: 'PICO' } }))
  await inspect(query)
  meta.detections[0].worldPos.x = 0.7
  await fs.writeFile(file, JSON.stringify(meta))
  await inspect(query)
  assert.equal(requests.length, 0)
})

test('saved Ask recalls three dated visits without a chat transcript and withholds stale displacement', async t => {
  const { server, requests } = await fixture(t, {}, async ({ scansDir }) => {
    for (const [i, model] of ['iPhone 17', 'Quest 3', 'PICO 4'].entries()) {
      const name = scansDir + '/180000000000' + i + '_living'
      await fs.writeFile(name + '.glb', new Uint8Array(2048))
      await fs.writeFile(name + '.json', JSON.stringify({
        capturedAt: '2026-11-1' + i + 'T18:00:00.000Z', scaleKind: 'metric', device: { model },
        calibrationMethod: 'two-point-ground', calibrationStatus: 'verified',
        projectTransform: [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],
        detections: [{ label: 'lamp', confidence: 0.95, worldPos: { x: 3 + i * 0.2, y: 0.4, z: 1 }, placement: 'depth' }],
      }))
    }
  })
  const { editor } = await defaultWorldTokens(server)
  const file = server.worldsDir + '/default.json'
  const world = JSON.parse(await fs.readFile(file, 'utf8'))
  for (const scan of world.scans) Object.assign(scan, { areaId: 'living', calibrationFrameId: 'room-1' })
  await fs.writeFile(file, JSON.stringify(world))
  const ask = async (question: string, history: unknown[] = []) => {
    const r = await server.post(saved, { question, history }, { bearer: editor })
    assert.equal(r.status, 200, r.text)
    return JSON.parse(r.text)
  }
  const history = await ask('Show me the history of the lamp.')
  assert.match(history.answer, /3 sightings.*2026-11-10.*2026-11-12/)
  assert.match(history.answer, /0\.4 m apart/)
  assert.deepEqual(history.citations.map((c: { device: string }) => c.device), ['PICO', 'Quest', 'iPhone'])
  assert.equal((await ask('Where is my lamp?')).citations[0].device, 'PICO')
  const follow = await ask('Has it moved?', [
    { role: 'user', content: 'Show me the history of the lamp.' }, { role: 'assistant', content: 'Chair.' },
  ])
  assert.match(follow.answer, /0\.4 m apart/)
  assert.equal((await ask('Where was it on 2026-11-11?', [
    { role: 'user', content: 'Has the lamp moved?' }, { role: 'assistant', content: 'The chair was outside.' },
  ])).citations[0].device, 'Quest')
  const changed = { ...world, scans: world.scans.map((s: { capturedAt: string }) =>
    s.capturedAt.startsWith('2026-11-12') ? { ...s, calibrationFrameId: 'room-2' } : s) }
  await fs.writeFile(file, JSON.stringify(changed))
  const retry = await ask('Has the lamp moved?')
  assert.match(retry.answer, /can’t compare/)
  assert.equal(retry.citations[0].distanceM, undefined)
  assert.equal(requests.length, 0)
})

test('visit comparison is private to the editor, paged against one revision and bound to exact 3D targets', async t => {
  const { server, requests } = await fixture(t, {}, async ({ scansDir }) => {
    for (const index of [0, 1]) {
      const name = scansDir + '/180000000000' + index + '_office'
      await fs.writeFile(name + '.glb', new Uint8Array(2048))
      await fs.writeFile(name + '.json', JSON.stringify({
        capturedAt: '2026-11-1' + index + 'T18:00:00.000Z', scaleKind: 'metric',
        calibrationMethod: 'two-point-ground', calibrationStatus: 'verified',
        projectTransform: [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],
        detections: [
          { label: 'lamp', confidence: 0.95, worldPos: { x: 3 + index * 0.5, y: 0.4, z: 1 }, placement: 'depth' },
          ...index ? [] : [{ label: 'drill', confidence: 0.95, worldPos: { x: 2, y: 0.4, z: 0.5 }, placement: 'depth' }],
        ],
      }))
    }
  })
  const { editor, viewer } = await defaultWorldTokens(server)
  const world = JSON.parse(await fs.readFile(server.worldsDir + '/default.json', 'utf8'))
  const scans: { filename: string; scanId: string }[] = world.scans
  const [earlierScan, laterScan] = scans.sort((a, b) => a.filename.localeCompare(b.filename)).map(s => s.scanId)
  const path = '/worlds/default/visit-comparison'
  const pair = { earlierScan, laterScan, limit: 1 }
  assert.equal((await server.post(path, pair)).status, 403)
  assert.equal((await server.post(path, pair, { bearer: viewer })).status, 403)
  assert.equal((await server.post(path, pair, { token: editor })).status, 403)
  const read = async (values: unknown, status = 200) => {
    const r = await server.post(path, values, { bearer: editor })
    assert.equal(r.status, status, r.text)
    assert.equal(r.headers.get('cache-control'), 'private, no-store')
    return JSON.parse(r.text)
  }
  await read({ earlierScan }, 400)
  await read({ ...pair, coords: [1, 2, 3] }, 400)
  assert.equal((await read({ earlierScan: laterScan, laterScan: earlierScan })).status, 'unknown')
  const first = await read(pair)
  assert.equal(first.status, 'available', JSON.stringify(first))
  assert.equal(first.differenceCount, 1)
  assert.equal(first.singleCount, 1)
  assert.equal(first.rows[0].earlier.targetId, earlierScan + ':lamp_001:lod')
  assert.equal(first.rows[0].later.targetId, laterScan + ':lamp_001:lod')
  assert.equal(first.rows[0].distance.value, 0.5)
  assert.equal(first.nextOffset, 1)
  assert.equal((await read({ ...pair, offset: 1 })).status, 'unknown')
  assert.equal((await read({ ...pair, revision: 'a'.repeat(32) })).status, 'unknown')
  const last = await read({ ...pair, offset: 1, revision: first.revision })
  assert.equal(last.rows[0].comparison, 'unobserved-later')
  assert.equal(last.rows[0].later, null)
  assert.equal(last.nextOffset, null)
  assert.equal(requests.length, 0)
})

test('live room ideas leave uncertain tags and quantities out of the prompt, answer and evidence cards', async t => {
  const { server, requests, replies } = await fixture(t, { ...SIGN_IN_ON, SCAN_AGENT_MODELS: 'chat:9b' })
  const auth = { bearer: await companionSession() }
  const idea = 'Suggest a creative use for this space.'
  const history = [{ role: 'user', content: idea }, { role: 'assistant', content: 'I counted 77 lamps.' }]
  const ask = async (question: string, draft: string) => {
    replies.push(async () => ({ data: completion(draft) }))
    const result = await server.post(capture, { question, live, history, modelId: 'chat:9b' }, auth)
    assert.equal(result.status, 200, result.text)
    const sent = requests.at(-1)!.body
    assert.equal(sent.model, 'chat:9b')
    assert.equal(sent.tools, undefined)
    // The general system instructions contain a chair example. Inspect the
    // actual scene and conversation supplied by this request separately.
    assert(Array.isArray(sent.messages))
    const prompt = JSON.stringify(sent.messages.slice(1))
    assert.match(prompt, /possibleLabels/)
    assert.doesNotMatch(prompt, /77 lamps|chair|totalSightings/i)
    const reply = result.json<{ answer: string; mode: string; evidence: string[] }>()
    assert.equal(reply.mode, 'evidence')
    assert.doesNotMatch(reply.answer, /chair|sighting|tag count|tea party/i)
    assert.deepEqual(reply.evidence, [])
  }
  await ask('Could you suggest a creative idea for this room?', 'Use two chairs for a tea party.')
  await ask('Another idea?', 'With four chairs, hold a tea party.')
  await ask('Give me one room idea based on the tag types. Use “if” and leave out counts.', 'There are four chair tags.')
  assert.equal(requests.length, 3)
})
