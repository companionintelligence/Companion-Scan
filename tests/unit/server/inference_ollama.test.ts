/**
 * The Ollama engine's requests and replies, against a stand-in for Ollama (the engine's `fetch` seam): which route and
 * body each kind of model is asked with, the token cap and its environment override, the describe request, what a
 * reply that reasoned and never answered gives, and the /infer form's `mode` and `label` fields.
 *
 * Why the Qwen3 route exists: on the test PC (Ollama 0.40.19, qwen3-vl:4b built from a thinking model) `think: false`
 * is ignored, the model reasons for 2,700 to 3,900 tokens before its JSON, and every reply under the old 640-token cap
 * was empty. The same request with the empty reasoning block prefilled answers at once (server/inference.ts).
 *
 *   node --test inference_ollama.test.ts
 */
import { assert, assertEquals, assertFalse } from './assert.ts'
import {
  DEFAULT_NUM_PREDICT,
  InferenceEngine,
  inferRequestFrom,
  isQwen3Model,
  MAX_INFER_LABEL_CHARS,
  numPredictFrom,
  QWEN3_NO_THINK_PREFILL,
} from '../../../server/inference.ts'
import { DESCRIBE_PROMPT, SPATIAL_DETECTION_PROMPT } from '../../../server/prompt.ts'
import { test } from 'node:test'

interface Seen {
  url: string
  body: Record<string, any>
}

const DETECT_REPLY = JSON.stringify([
  { label: 'sofa', bbox: [0.1, 0.3, 0.6, 0.7], confidence: 0.93, description: 'grey sofa', attributes: { name: 'grey sofa', colors: ['grey'], mass: '45 kg' } },
  { label: 'lamp', bbox: [0.7, 0.1, 0.78, 0.5], confidence: 0.81, description: 'floor lamp' },
])

/** A stand-in Ollama: /api/tags lists `models`, and every generate or chat call answers `answer(url, body)`. */
function stubOllama(
  models: Array<{ name: string; family?: string }>,
  answer: (url: string, body: Record<string, any>) => Record<string, unknown>,
): { fetch: typeof fetch; seen: Seen[] } {
  const seen: Seen[] = []
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/api/tags')) {
      return Response.json({ models: models.map((m) => ({ name: m.name, details: m.family ? { family: m.family } : {} })) })
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, any>
    seen.push({ url, body })
    return Response.json(answer(url, body))
  }) as typeof fetch
  return { fetch: fetchImpl, seen }
}

async function ollamaEngine(model: string, stub: { fetch: typeof fetch }, extraEnv: Record<string, string> = {}): Promise<InferenceEngine> {
  const env: Record<string, string> = { INFERENCE_MODE: 'ollama', OLLAMA_HOST: 'http://ollama.test:11434', OLLAMA_MODEL: model, ...extraEnv }
  const engine = new InferenceEngine({ env: (name) => env[name], fetch: stub.fetch })
  await engine.load()
  return engine
}

const IMAGE = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8])

test('a Qwen3 model is asked through /api/chat with its reasoning closed, and its attributes come back', async () => {
  const stub = stubOllama([{ name: 'qwen3-vl:4b', family: 'qwen3vl' }], () => ({
    message: { role: 'assistant', content: DETECT_REPLY }, eval_count: 120, done_reason: 'stop',
  }))
  const engine = await ollamaEngine('qwen3-vl:4b', stub)
  const detections = await engine.infer(IMAGE)
  assertEquals(stub.seen.length, 1)
  const { url, body } = stub.seen[0]!
  assertEquals(url, 'http://ollama.test:11434/api/chat')
  assertEquals(body.model, 'qwen3-vl:4b')
  assertEquals(body.think, false)
  assertEquals(body.stream, false)
  assertEquals(body.options.num_predict, DEFAULT_NUM_PREDICT)
  assertEquals(body.messages.length, 2)
  assertEquals(body.messages[0].role, 'user')
  assertEquals(body.messages[0].content, SPATIAL_DETECTION_PROMPT)
  assertEquals(body.messages[0].images, [Buffer.from(IMAGE).toString('base64')])
  assertEquals(body.messages[1], { role: 'assistant', content: QWEN3_NO_THINK_PREFILL })
  assertEquals(detections.map((d) => d.label), ['sofa', 'lamp'])
  assertEquals(detections[0]!.attributes, { name: 'grey sofa', colors: ['grey'], mass: '45 kg' })
  assertFalse('attributes' in detections[1]!)
})

test('any other model is asked through /api/generate with think: false, as before', async () => {
  const stub = stubOllama([{ name: 'gemma4:e4b', family: 'gemma4' }], () => ({ response: DETECT_REPLY, eval_count: 99, done_reason: 'stop' }))
  const engine = await ollamaEngine('gemma4:e4b', stub)
  const detections = await engine.infer(IMAGE)
  const { url, body } = stub.seen[0]!
  assertEquals(url, 'http://ollama.test:11434/api/generate')
  assertEquals(body.prompt, SPATIAL_DETECTION_PROMPT)
  assertEquals(body.think, false)
  assertFalse('messages' in body)
  assertEquals(detections.length, 2)
})

test('a model whose family is Qwen3 is asked the Qwen3 way whatever its tag is called', async () => {
  const stub = stubOllama([{ name: 'room-vision:latest', family: 'qwen3vl' }], () => ({ message: { content: DETECT_REPLY } }))
  const engine = await ollamaEngine('room-vision:latest', stub)
  await engine.infer(IMAGE)
  assertEquals(stub.seen[0]!.url, 'http://ollama.test:11434/api/chat')
})

test('describe sends the describe prompt with the label, and answers one detection covering the image', async () => {
  const described = { label: 'couch', confidence: 0.77, name: 'grey sofa', description: 'Grey three-seat sofa', colors: ['grey'], mass: '45 kg', brand: null }
  const stub = stubOllama([{ name: 'qwen3-vl:4b', family: 'qwen3vl' }], () => ({ message: { content: JSON.stringify(described) } }))
  const engine = await ollamaEngine('qwen3-vl:4b', stub)
  const out = await engine.infer(IMAGE, { mode: 'describe', label: 'Living room sofa' })
  const prompt = stub.seen[0]!.body.messages[0].content as string
  assert(prompt.startsWith(DESCRIBE_PROMPT), 'the describe prompt')
  assert(prompt.endsWith('It has been called "Living room sofa": use that unless the image clearly shows something else.'))
  assertEquals(out, [{
    label: 'sofa', bbox: [0, 0, 1, 1], confidence: 0.77, description: 'Grey three-seat sofa',
    attributes: { name: 'grey sofa', mass: '45 kg', colors: ['grey'] },
  }])
})

test('a describe reply with no JSON object answers no detection, not an error', async () => {
  const stub = stubOllama([{ name: 'qwen3-vl:4b' }], () => ({ message: { content: 'I cannot tell what this is.' } }))
  const engine = await ollamaEngine('qwen3-vl:4b', stub)
  assertEquals(await engine.infer(IMAGE, { mode: 'describe' }), [])
})

test('a reply that spent the whole cap reasoning gives no detections, and the cap comes from OLLAMA_NUM_PREDICT', async () => {
  const stub = stubOllama([{ name: 'gemma4:e4b' }], () => ({ response: '', thinking: 'Let me look at the image...', eval_count: 4096, done_reason: 'length' }))
  const engine = await ollamaEngine('gemma4:e4b', stub, { OLLAMA_NUM_PREDICT: '4096' })
  assertEquals(engine.numPredict, 4096)
  assertEquals(await engine.infer(IMAGE), [])
  assertEquals(stub.seen[0]!.body.options.num_predict, 4096)
})

test('a reply cut at the cap keeps every object that was complete', async () => {
  const cut = DETECT_REPLY.slice(0, DETECT_REPLY.indexOf('"floor lamp"'))
  const stub = stubOllama([{ name: 'qwen3-vl:4b' }], () => ({ message: { content: cut }, done_reason: 'length' }))
  const engine = await ollamaEngine('qwen3-vl:4b', stub)
  assertEquals((await engine.infer(IMAGE)).map((d) => d.label), ['sofa'])
})

test('OLLAMA_NUM_PREDICT: unset is the default, a bad value is ignored, a huge one is clamped', () => {
  assertEquals(numPredictFrom(undefined), DEFAULT_NUM_PREDICT)
  assertEquals(numPredictFrom('  '), DEFAULT_NUM_PREDICT)
  assertEquals(numPredictFrom('3000'), 3000)
  assertEquals(numPredictFrom('abc'), DEFAULT_NUM_PREDICT)
  assertEquals(numPredictFrom('0'), DEFAULT_NUM_PREDICT)
  assertEquals(numPredictFrom('-5'), DEFAULT_NUM_PREDICT)
  assertEquals(numPredictFrom('12.5'), DEFAULT_NUM_PREDICT)
  assertEquals(numPredictFrom('999999'), 16384)
  assert(DEFAULT_NUM_PREDICT >= 2048, 'room for 8 objects with attributes')
})

test('isQwen3Model: Qwen3 tags and families, and nothing else', () => {
  for (const name of ['qwen3-vl:4b', 'qwen3-vl:2b', 'Qwen3.5:4b', 'qwen3.8:27b', 'library/qwen3-vl:8b']) assert(isQwen3Model(name), name)
  for (const name of ['gemma4:e4b', 'moondream:latest', 'minicpm-v4.6', 'llava:7b', 'qwen2.5vl:7b']) assertFalse(isQwen3Model(name), name)
  assert(isQwen3Model('custom:latest', 'qwen35'))
  assertFalse(isQwen3Model('custom:latest', 'gemma4'))
  assertFalse(isQwen3Model('custom:latest', null))
})

test('inferRequestFrom: the /infer form\'s mode and label', () => {
  assertEquals(inferRequestFrom(null, null), { ok: true, request: { mode: 'detect' } })
  assertEquals(inferRequestFrom('', undefined), { ok: true, request: { mode: 'detect' } })
  assertEquals(inferRequestFrom(' Describe ', 'sofa'), { ok: true, request: { mode: 'describe', label: 'sofa' } })
  assertEquals(inferRequestFrom('describe', '   '), { ok: true, request: { mode: 'describe' } })
  assertEquals(inferRequestFrom('segment', null), { ok: false, error: 'mode must be detect or describe' })
  assertEquals(inferRequestFrom(new File(['x'], 'mode.txt'), null).ok, false)
  assertEquals(inferRequestFrom('describe', new File(['x'], 'label.txt')), { ok: false, error: 'label must be text' })
  assertEquals(inferRequestFrom('describe', 'x'.repeat(MAX_INFER_LABEL_CHARS + 1)).ok, false)
})
