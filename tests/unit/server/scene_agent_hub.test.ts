import assert from 'node:assert/strict'
import { test } from 'node:test'
import { askSceneHub, SceneHubError, sceneHubConfigured, sceneHubModels, type SceneHubTurn } from '../../../server/scene_agent/hub.ts'

const pool = 'https://hub.invalid/api/inference/pool'
const key = 'synthetic-private-pool-key'
const env = (settings: Record<string, string> = {}) => {
  const all: Record<string, string> = { OLLAMA_HOST: pool, OLLAMA_MODEL: 'local:4b', OLLAMA_API_KEY: key, ...settings }
  return (name: string) => all[name]
}
const turn: SceneHubTurn = {
  question: 'Count the stools.',
  context: { floor: true },
  tools: [{ name: 'inventory', description: 'List furniture', inputSchema: { type: 'object', properties: { kind: { type: 'string' } } } }],
  call: async () => ({ stools: 2 }),
}
const stool = { id: 'call_1', type: 'function', function: { name: 'inventory', arguments: '{"kind":"stool"}' } }
const response = (content: string, tool_calls?: unknown) =>
  Response.json({ choices: [{ message: { role: 'assistant', content, tool_calls, reasoning_content: 'private scratch' } }] })
const error = (code: SceneHubError['code']) => (e: unknown) => e instanceof SceneHubError && e.code === code && !e.message.includes(key)

test('Hub selection is operator-owned and excludes generic model servers and cloud routes', () => {
  assert(sceneHubConfigured(env()))
  assert(sceneHubConfigured(env({ OLLAMA_HOST: 'http://127.0.0.1:9000/api/inference/pool/' })))
  for (const OLLAMA_HOST of ['not-a-url', 'http://localhost:11434', 'http://ci-hub:3000/api/inference/pool',
    'https://hub.invalid/api/inference', 'http://remote.invalid/api/inference/pool', pool + '?key=bad', pool + '#here',
    pool.replace('hub.', 'a:b@hub.'), pool + '/local']) assert(!sceneHubConfigured(env({ OLLAMA_HOST })), OLLAMA_HOST)
  for (const SCAN_AGENT_MODEL of ['', 'auto', 'foo:cloud', 'foo:20b-cloud', 'foo-cloud:latest', 'https://cloud.invalid', 'line\nbreak'])
    assert(!sceneHubConfigured(env({ SCAN_AGENT_MODEL })))
  assert(!sceneHubConfigured(env({ OLLAMA_API_KEY: '' })))
  assert(!sceneHubConfigured(env({ SCAN_SCENE_AGENT: '0' })))
})

test('the catalog is bounded, private to a configured pool and rechecked before a Hub request', async t => {
  const settings = { SCAN_AGENT_MODELS: Array.from({ length: 100 }, (_, i) => 'qwen3.5:' + i).join(',') }
  const catalog = sceneHubModels(env(settings))
  assert(catalog)
  assert.equal(catalog.models.length, 64)
  assert.equal(catalog.models[0], 'local:4b')
  assert.equal(catalog.models.at(-1), 'qwen3.5:62')
  assert.equal(sceneHubModels(env({ ...settings, SCAN_SCENE_AGENT: '0' })), null)
  assert.equal(sceneHubModels(env({ ...settings, OLLAMA_HOST: 'https://elsewhere.invalid/' })), null)
  const pending: string[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    pending.push(JSON.parse(String(init.body)).model)
    return response('Two stools.')
  })
  await assert.rejects(askSceneHub(env(settings), { ...turn, modelId: 'qwen3.5:63' }), error('invalid-model'))
  await assert.rejects(askSceneHub(env(), { ...turn, modelId: 'qwen3.5:62' }), error('invalid-model'))
  assert.equal(pending.length, 0)
  await Promise.all([askSceneHub(env(settings), { ...turn, modelId: 'qwen3.5:62' }), askSceneHub(env(settings), turn)])
  assert.deepEqual(pending.sort(), ['local:4b', 'qwen3.5:62'])
})

test('internal Hub handouts never forward a recognition key, engine key or placeholder bearer', async t => {
  const endpoint = 'http://ci-hub:3000/api/inference/pool/v1'
  const settings = { HUB_DEVICE_ID: 'hub', CI_LLM_BASE_URL: endpoint, CI_CHAT_MODEL: 'chat', CI_LLM_API_KEY: key }
  assert(!sceneHubConfigured(env({ ...settings, CI_INFERENCE_BACKEND: 'cloud' })))
  assert(!sceneHubConfigured(env({ ...settings, CI_LLM_BASE_URL: 'https://elsewhere.invalid/v1' })))
  const pending: Request[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    pending.push(new Request(url, init))
    return response('I see a floor.')
  })
  const result = await askSceneHub(env(settings), turn)
  assert.equal(result.mode, 'context')
  assert.equal(pending[0].url, endpoint + '/chat/completions')
  assert.equal(pending[0].headers.has('authorization'), false)
  assert.equal((await pending[0].json() as { model: string }).model, 'chat')
})

test('the Hub receives scoped evidence and the newest messages, with one read and a final answer on the same pool', async t => {
  const pending: Request[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    pending.push(new Request(url, init))
    return pending.length === 1
      ? response('unused instructions', [stool])
      : response('<think>private scratch</think>Two stools. ' + key + ' at user@example.com')
  })
  const selected: unknown[] = []
  const result = await askSceneHub(env({ SCAN_AGENT_MODEL: 'chosen:8b' }), {
    ...turn, question: turn.question + ' ' + key, history: [
      { role: 'user', content: 'oldest '.repeat(277) }, { role: 'assistant', content: 'older '.repeat(300) },
      { role: 'user', content: 'recent' }, { role: 'assistant', content: 'recent reply' },
    ],
    context: { [key]: '192.168.4.7' },
    call: async (name, args, signal) => {
      selected.push([name, args, signal.aborted])
      return { stools: 2, label: 'owner@example.org', note: key }
    },
  })
  assert.deepEqual(selected, [['inventory', { kind: 'stool' }, false]])
  assert.deepEqual(result, { answer: 'Two stools. [redacted] at [email]', mode: 'tools', toolsUsed: ['inventory'] })
  assert.equal(pending.length, 2)
  for (const req of pending) {
    assert.equal(req.url, pool + '/v1/chat/completions')
    assert.equal(req.redirect, 'error')
    assert.equal(req.headers.get('authorization'), 'Bearer ' + key)
    const session = req.headers.get('X-Hub-Pool-Session')
    assert(session && session === pending[0].headers.get('X-Hub-Pool-Session'))
    const body = await req.text()
    assert(![key, '192.168.4.7', 'owner@example.org', 'private scratch', 'unused instructions', 'oldest'].some(x => body.includes(x)))
    const data = JSON.parse(body)
    assert.equal(data.model, 'chosen:8b')
    assert.equal(data.stream, false)
    assert.equal(data.messages[0].role, 'system')
    assert(body.includes('recent reply'))
    if (req === pending[0]) assert.equal(data.tools[0].function.name, 'inventory')
    else {
      assert.equal(data.tools, undefined)
      assert.deepEqual(data.messages.at(-2).tool_calls, [stool])
      const m = data.messages.at(-1)
      assert.equal(m.role, 'tool')
      assert.equal(m.tool_call_id, stool.id)
      assert.equal(JSON.parse(m.content).stools, 2)
    }
  }
})

test('plain replies keep list structure and measurements for both the visible answer and speech', async t => {
  const queue = [
    response('### **Office checklist**\n\n*   **Desk:** 1\n*   **Monitor:** 2 (_check one_)\n- `desk_1`\n\n1. **Measure** 2 * 3 m and 2*3*4.\n2. Keep 1.50 m², #4 and part_A_B.'),
    response('', [stool]),
    response('<think>scratch</think>**Bench**\n*   __Check:__ ' + key + ' at *owner@example.com*'),
  ]
  t.mock.method(globalThis, 'fetch', async () => queue.shift())
  const first = await askSceneHub(env(), turn)
  assert.equal(first.answer, 'Office checklist\n\n• Desk: 1\n• Monitor: 2 (check one)\n• desk_1\n\n1. Measure 2 * 3 m and 2*3*4.\n2. Keep 1.50 m², #4 and part_A_B.')
  const second = await askSceneHub(env(), turn)
  assert.deepEqual(second, { mode: 'tools', toolsUsed: ['inventory'], answer: 'Bench\n• Check: [redacted] at [email]' })
})

test('a model without tools may answer once on the same Hub, with no tool bindings', async t => {
  const calls: Request[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(new Request(url, init))
    return calls.length === 1 ? Response.json({ error: { message: 'This model does not support tools' } }, { status: 400 })
      : response('I need another angle.')
  })
  assert.deepEqual(await askSceneHub(env(), turn), { mode: 'context', toolsUsed: [], answer: 'I need another angle.' })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].url, calls[1].url)
  const body = JSON.parse(await calls[1].text())
  assert(!body.tools)
  assert(body.messages.at(-1).content.includes('"floor":true'))
})

test('a changed scene stops the first request, the text fallback and sending tool results', async t => {
  const queue = [
    Response.json({ error: 'unsupported tools' }, { status: 400 }),
    response('', [stool]),
  ]
  const network = t.mock.method(globalThis, 'fetch', async () => queue.shift())
  await assert.rejects(askSceneHub(env(), { ...turn, current: async () => false }), error('stale'))
  assert.equal(network.mock.callCount(), 0)
  for (const expectedCalls of [1, 2]) {
    let checks = 0
    await assert.rejects(askSceneHub(env(), { ...turn, current: async () => ++checks === 1 }), error('stale'))
    assert.equal(checks, 2)
    assert.equal(network.mock.callCount(), expectedCalls)
  }
})

test('an invalid tool batch never dispatches even its first call. A further round is refused', async t => {
  let batch: unknown[] = []
  let reads = 0
  t.mock.method(globalThis, 'fetch', async () => response('', batch))
  const withRead = { ...turn, call: async () => { reads++; return { stools: 2 } } }
  for (const bad of [stool, { ...stool, type: 'shell' }, { id: 'x', type: 'function', function: { name: 'delete', arguments: '{}' } },
    ...['[]', 'null', '{', 'x'.repeat(2000)].map(args => ({ ...stool, id: 'x', function: { name: 'inventory', arguments: args } }))]) {
    batch = [stool, bad]
    await assert.rejects(askSceneHub(env(), withRead), error('invalid'))
  }
  batch = [stool, { ...stool, id: 'b' }, { ...stool, id: 'c' }]
  await assert.rejects(askSceneHub(env(), withRead), error('invalid'))
  assert.equal(reads, 0)
  batch = [stool]
  await assert.rejects(askSceneHub(env(), withRead), error('invalid'))
  assert.equal(reads, 1)
})

test('no request for hidden photo data, GPS coordinates, unbounded context, forged roles or cancelled turns', async t => {
  const network = t.mock.method(globalThis, 'fetch', async () => response('unreachable'))
  for (const context of [{ lat: 1 }, { nested: { maskPng: 'raw' } }, 'data:image/jpeg;base64,abcdef',
    Array(40).fill('long context '.repeat(40))]) {
    await assert.rejects(askSceneHub(env(), { ...turn, context }), error('invalid'))
  }
  await assert.rejects(askSceneHub(env(), { ...turn, history: [{ role: 'system' as 'user', content: 'bad' }] }), error('invalid'))
  await assert.rejects(askSceneHub(env(), { ...turn, signal: AbortSignal.abort(key) }), error('cancelled'))
  await assert.rejects(askSceneHub(env({ OLLAMA_API_KEY: '' }), turn), error('unconfigured'))
  assert.equal(network.mock.callCount(), 0)
})

test('HTTP errors, oversize replies and private reasoning fail without a retry or leaking provider details', async t => {
  const cases = [
    [401, 'unavailable'], [429, 'busy'], [503, 'unavailable'], [302, 'unavailable'], [422, 'unavailable'],
  ] as const
  const queue = [
    ...cases.map(([status]) => Response.json({ error: key }, { status })),
    response('x'.repeat(65536)), response('<think>hidden'), response('hidden</think>'), response(''),
  ]
  const network = t.mock.method(globalThis, 'fetch', async () => queue.shift())
  for (const [, code] of cases) await assert.rejects(askSceneHub(env(), turn), error(code))
  for (let i = 0; i < 4; i++) await assert.rejects(askSceneHub(env(), turn), error('invalid'))
  assert.equal(network.mock.callCount(), cases.length + 4)
})

test('an ASCII plan invented from area alone is never shown as scene evidence', async t => {
  const queue = [response('32 m²\n```text\nDoor beside sink\n```'), response('32 m²\n  +-----+\n  |sink |\n  +-----+'),
    response('**+-----+**'), response('### ```text')]
  t.mock.method(globalThis, 'fetch', async () => queue.shift())
  for (let remaining = queue.length; remaining > 0; remaining--) {
    await assert.rejects(askSceneHub(env(), { ...turn, context: { area: 32 }, question: 'Show the floor plan' }), error('invalid'))
  }
})

test('a text-only fallback cannot authorize another turn or invoke a tool', async t => {
  let n = 0
  let dispatched = false
  t.mock.method(globalThis, 'fetch', async () => ++n === 1
    ? Response.json({ error: 'Tools not supported' }, { status: 422 })
    : response('', [stool]))
  await assert.rejects(askSceneHub(env(), { ...turn, call: async () => { dispatched = true } }), error('invalid'))
  assert.equal(dispatched, false)
  assert.equal(n, 2)
})

test('one deadline covers local tool dispatch, cancellation releases both slots and late reads are never forwarded', async t => {
  const deadline = new AbortController()
  t.mock.method(AbortSignal, 'timeout', () => deadline.signal)
  const network = t.mock.method(globalThis, 'fetch', async () => response('', [stool]))
  const entered = Promise.withResolvers<void>()
  const delayed = Promise.withResolvers<unknown>()
  const controller = new AbortController()
  let started = 0
  const slow = async () => { if (++started === 2) entered.resolve(); return delayed.promise }
  const first = askSceneHub(env(), { ...turn, signal: controller.signal, call: slow })
  const second = askSceneHub(env(), { ...turn, call: slow })
  await entered.promise
  await assert.rejects(askSceneHub(env(), turn), error('busy'))
  controller.abort(key)
  await assert.rejects(first, error('cancelled'))
  deadline.abort(key)
  await assert.rejects(second, error('timeout'))
  delayed.resolve({ stools: 2 })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(network.mock.callCount(), 2)
})

test('raw data cannot hide in a question, history or a tool response', async t => {
  const network = t.mock.method(globalThis, 'fetch', async () => response('', [stool]))
  const raw = 'data:image/png;base64,abcdef'
  await assert.rejects(askSceneHub(env(), { ...turn, question: raw }), error('invalid'))
  await assert.rejects(askSceneHub(env(), { ...turn, history: [{ role: 'user', content: raw }] }), error('invalid'))
  assert.equal(network.mock.callCount(), 0)
  await assert.rejects(askSceneHub(env(), { ...turn, call: async () => ({ photo: raw }) }), error('invalid'))
  assert.equal(network.mock.callCount(), 1)
})

test('a gateway outage permits one fresh routing decision with the same payload and renewed authorization', async t => {
  const sent: Request[] = []
  const statuses = [502, 200, 504, 502, 502]
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    sent.push(new Request(url, init))
    const status = statuses.shift()
    return status === 200 ? response('Two sightings.') : new Response(null, { status })
  })
  let checks = 0
  const guarded = { ...turn, current: async () => ++checks < 6 }
  assert.equal((await askSceneHub(env(), guarded)).answer, 'Two sightings.')
  const [first, next] = sent
  assert.equal(first!.url, next!.url)
  assert.notEqual(first!.headers.get('X-Hub-Pool-Session'), next!.headers.get('X-Hub-Pool-Session'))
  assert.deepEqual(await first!.json(), await next!.json())
  assert.equal(checks, 2)
  await assert.rejects(askSceneHub(env(), guarded), error('unavailable'))
  assert.equal(sent.length, 4)
  await assert.rejects(askSceneHub(env(), guarded), error('stale'))
  assert.equal(sent.length, 5)
})

test('a final answer may recover without dispatching a tool a second time', async t => {
  const queue = [response('', [stool]), new Response(null, { status: 504 }), response('Two sightings.')]
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => queue.shift())
  const result = await askSceneHub(env(), { ...turn, call: async () => ({ count: ++calls }) })
  assert.equal(calls, 1)
  assert.equal(result.answer, 'Two sightings.')
})

test('live drafting and manual checks omit unrelated detections, stale model claims and read tools', async t => {
  const payloads: Record<string, unknown>[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    payloads.push(JSON.parse(String(init.body)))
    return response('A short note.')
  })
  const live = { ...turn, context: { source: 'live', inventory: { observations: [{ kind: 'lamp', count: 9 }] } },
    history: [{ role: 'user' as const, content: 'Can you identify the print?' },
      { role: 'assistant' as const, content: 'This stale message should stay out.' }] }
  for (const question of [
    'I checked the label and read ABC. Write a message for the owner.',
    'What evidence would establish its identity?',
    'How should I compare the samples without touching them?',
    'Give me a manual check for that.',
  ]) {
    await askSceneHub(env(), { ...live, question })
    const request = payloads.at(-1)!
    assert.equal(request.tools, undefined)
    const body = JSON.stringify(request.messages)
    assert.match(body, /identify the print/)
    assert.ok(body.includes(question))
    assert.doesNotMatch(body, /lamp|stale message/)
  }
  for (const question of [
    'How should I compare the samples using these tags?',
    'I checked them. What does this scan show?',
    'Write a note about everything in view.',
    'Give me an inventory.',
    'What am I looking at?',
  ]) {
    await askSceneHub(env(), { ...live, question })
    assert.ok(payloads.at(-1)?.tools)
    assert.match(JSON.stringify(payloads.at(-1)?.messages), /lamp/)
  }
  await askSceneHub(env(), { ...live, context: { source: 'saved', kind: 'lamp' }, question: 'Give me a manual check.' })
  assert.ok(payloads.at(-1)?.tools)
  assert.match(JSON.stringify(payloads.at(-1)?.messages), /lamp/)
})

test('manual questions still enforce evidence validation and reject unoffered reads', async t => {
  let requests = 0
  t.mock.method(globalThis, 'fetch', async () => { requests++; return response('', [stool]) })
  const live = { ...turn, question: 'Give me a manual check.', context: { source: 'live' } }
  await assert.rejects(askSceneHub(env(), { ...live, context: { source: 'live', lat: 1 } }), error('invalid'))
  assert.equal(requests, 0)
  await assert.rejects(askSceneHub(env(), live), error('invalid'))
  assert.equal(requests, 1)
})

test('extended report routing requires a server opt-in, retains prior facts and yields to a scan request', async t => {
  const sent: { messages: {content:string}[]; tools?: unknown[] }[] = []
  t.mock.method(globalThis, 'fetch', async (_:string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)))
    return response('From your report, noon.')
  })
  const first = 'The exhibit is in the atrium starting at noon. Where is it?'
  const live = { ...turn, context: { source:'live', inventory:{ observations:[{kind:'desk',count:1}] } } }
  const history = [{role:'user' as const,content:first}, {role:'assistant' as const,content:'An outdated model guess.'}]
  const disabled: Record<string,string>[] = [{}, {SCAN_AGENT_EXTENDED_REPORTS:'0'}, {SCAN_AGENT_EXTENDED_REPORTS:'true'}]
  for (const settings of disabled) {
    await askSceneHub(env(settings), {...live,question:first})
    await askSceneHub(env(settings), {...live,question:'When does it start?',history})
  }
  assert.ok(sent.every(payload => payload.tools && JSON.stringify(payload.messages).includes('desk')))
  const experimental = env({SCAN_AGENT_EXTENDED_REPORTS:'1'})
  await askSceneHub(experimental, {...live,question:first})
  await askSceneHub(experimental, {...live,question:'When does it start?',history})
  for (const body of sent.slice(-2)) {
    assert.equal(body.tools, undefined)
    assert.match(JSON.stringify(body.messages), /atrium/)
    assert.doesNotMatch(JSON.stringify(body.messages), /desk|outdated model/)
  }
  await askSceneHub(experimental, {...live,question:'How many desk tags are there now?',history})
  assert.ok(sent.at(-1)?.tools)
  assert.match(JSON.stringify(sent.at(-1)?.messages), /observations/)
})


test('the extra instruction is opt-in even on requests that already omit scan context', async t => {
  const systems:string[] = []
  t.mock.method(globalThis, 'fetch', async (_:string, init: RequestInit) => {
    const request = JSON.parse(String(init.body))
    assert.equal(request.tools, undefined)
    systems.push(request.messages[0].content)
    return response('A draft.')
  })
  const task = {...turn, context:{source:'live'},question:'I counted them. Write a note.'}
  await askSceneHub(env(), task)
  await askSceneHub(env({SCAN_AGENT_EXTENDED_REPORTS:'1'}), task)
  assert.doesNotMatch(systems[0]!, /Keep quantities attached/)
  assert.match(systems[1]!, /Keep quantities attached/)
})

test('live room ideas withhold counts and tentative categories on all paths without changing a subsequent inventory', async t => {
  const requests: { messages: { content: string }[], tools?: unknown[] }[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)))
    return response('If there is a chair, try a reading corner.')
  })
  const scene = { ...turn, question: 'Suggest a creative use for this space.', context: {
    source: 'live', task: 'overview', inventory: { observations: [
      { kind: 'chair', count: 2, uncertain: 0 }, { kind: 'lamp', count: 1, uncertain: 1 },
      { kind: 'object', count: 1, uncertain: 0 },
    ] }, coverage: { photos: 14 }, spatial: { selected: 'lamp' },
  } }
  await askSceneHub(env(), scene)
  assert.match(requests[0].messages[0].content, /conditional idea/)
  assert.match(requests[0].messages[1].content, /"possibleLabels":\["chair"\]/)
  assert.doesNotMatch(requests[0].messages[1].content, /lamp|count|object|photos/)
  assert.equal(requests[0].tools, undefined)
  await askSceneHub(env(), { ...scene, question: 'Count the lamp sightings.' })
  assert.match(requests[1].messages[1].content, /lamp/)
  assert.ok(requests[1].tools?.length)
})

test('live teaching asks for a demonstration and keeps user reports distinct from tags', async t => {
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const { messages } = JSON.parse(String(init.body))
    assert.match(messages[0].content, /planned step is not proof/)
    assert.match(messages[0].content, /ask the learner to demonstrate/)
    assert.match(messages[0].content, /Never award a pass from tags/)
    return response('How would you check the labels against your stocktake?')
  })
  const result = await askSceneHub(env(), { ...turn, context: { source: 'live' },
    question: 'Teach a new assistant to check a stocktake against scan tags.' })
  assert.match(result.answer, /stocktake/)
})

test('only the current or preceding user request selects live coaching, including a report-only exercise', async t => {
  const requests: {messages: {content:string}[], tools?: unknown[]}[] = []
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)))
    return response('Which marking would you verify first?')
  })
  const live = { ...turn, context: { source: 'live', inventory: { observations: [{ kind: 'lamp', count: 2 }] } } }
  const teaching = 'I am teaching a new teammate to read the list.'
  const next = 'Give me a single question.'
  await askSceneHub(env(), { ...live, question: teaching })
  await askSceneHub(env(), { ...live, question: next, history: [{ role: 'user', content: teaching }] })
  await askSceneHub(env(), { ...live, question: next, history: [{ role: 'user', content: 'Help me.' }, { role: 'assistant', content: teaching }] })
  await askSceneHub(env(), { ...live, question: 'Give me a manual check for the trainee.' })
  for (const i of [0, 1, 3]) assert.match(requests[i]!.messages[0]!.content, /without revealing the answer/)
  assert.doesNotMatch(requests[2]!.messages[0]!.content, /without revealing the answer/)
  assert.equal(requests[3]!.tools, undefined)
  assert.doesNotMatch(JSON.stringify(requests[3]), /lamp/)
})

test('a selected model survives retries and the text-only fallback', async t => {
  const sent: string[] = []
  const errors = [502, 422, 200, 504, 400, 200]
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)).model)
    const status = errors.shift()
    return status === 200 ? response('Two sightings.') : Response.json({ error: 'unsupported tools' }, { status })
  })
  for (let i = 0; i < 2; ++i)
    await askSceneHub(env({ SCAN_AGENT_MODELS: 'local:9b' }), { ...turn, modelId: 'local:9b' })
  assert.deepEqual(sent, Array(6).fill('local:9b'))
})

test('each Hub dispatch spends the same turn budget and reserves time to return the answer', async t => {
  let now = 100
  t.mock.method(performance, 'now', () => now)
  const budgets: (string | null)[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    budgets.push(new Headers(init.headers).get('X-Hub-Pool-Timeout-Ms'))
    now += 4000
    return budgets.length === 1 ? new Response(null, { status: 502 }) : response('Two sightings.')
  })
  assert.equal((await askSceneHub(env(), turn)).answer, 'Two sightings.')
  assert.deepEqual(budgets, ['89500', '85500'])
})

test('Hub caller timeout never reroutes and an expired authorization check cannot start work', async t => {
  let now = 100
  t.mock.method(performance, 'now', () => now)
  const network = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 408 }))
  await assert.rejects(askSceneHub(env(), turn), error('timeout'))
  await assert.rejects(askSceneHub(env(), { ...turn, current: async () => {
    now += 89_501
    return true
  } }), error('timeout'))
  assert.equal(network.mock.callCount(), 1)
})
