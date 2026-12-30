/**
 * The Ollama engine's requests and replies, against a stand-in for Ollama (the engine's `fetch` seam): how each kind
 * of model is kept from reasoning (the load-time probe and OLLAMA_NO_THINK), which route and body it is then asked
 * with, the token cap and its environment override, the describe request, what a reply that reasoned and never
 * answered gives, and the /infer form's `mode` and `label` fields.
 *
 * Why there are two routes: on the test PC (Ollama 0.40.19, qwen3-vl:4b built from a thinking model) `think: false`
 * is ignored, the model reasons for 2,700 to 3,900 tokens before its JSON, and every reply under the old 640-token cap
 * was empty. The same request with the empty reasoning block prefilled answers at once. qwen3.5:4b
 * (same Ollama) is the other way round: it honours `think: false` (about 4 s) and ignores the prefill (past the 55 s
 * timeout). So the engine asks a Qwen3-family model once at load, with `think: false`, and keeps the prefill only for
 * a build that reasons anyway (server/inference.ts).
 *
 *   node --test inference_ollama.test.ts
 */
import { assert, assertEquals, assertFalse, assertRejects } from './assert.ts'
import {
  boxOrderFor,
  DEFAULT_NUM_PREDICT,
  HEADSET_DESCRIBE_PROMPT,
  headsetDescribePrompt,
  honoursThinkFalse,
  InferenceEngine,
  InvalidDetectionReply,
  inferRequestFrom,
  isCloudModel,
  isQwen3Model,
  isQwen4Model,
  MAX_INFER_LABEL_CHARS,
  NO_PEOPLE_RULE,
  ModelServerError,
  NO_THINK_PROBE_PROMPT,
  noThinkSettingFrom,
  numPredictFrom,
  QWEN3_NO_THINK_PREFILL,
  sendsKeyInClear,
} from '../../../server/inference.ts'
import { DESCRIBE_PROMPT, describePrompt, parseDescription, SPATIAL_DETECTION_PROMPT } from '../../../server/prompt.ts'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'

interface Seen {
  url: string
  body: Record<string, any>
}

const DETECT_REPLY = JSON.stringify([
  { label: 'sofa', bbox: [0.1, 0.3, 0.6, 0.7], confidence: 0.93, description: 'grey sofa', attributes: { name: 'grey sofa', colors: ['grey'], mass: '45 kg' } },
  { label: 'lamp', bbox: [0.7, 0.1, 0.78, 0.5], confidence: 0.81, description: 'floor lamp' },
])

/** The probe's reply from a build that ignores `think: false`: it reasons into the probe's token cap. */
const PROBE_REASONS = { response: '', thinking: 'The user wants me to reply with OK. Let me think about', eval_count: 64, done_reason: 'length' }
/** The probe's reply from a build that honours it. */
const PROBE_ANSWERS = { response: 'OK', eval_count: 2, done_reason: 'stop' }

/**
 * A stand-in Ollama: /api/tags lists `models`; the engine's load-time probe (a text-only /api/generate call with
 * NO_THINK_PROBE_PROMPT) answers `probe`, or fails as told, and is kept in `probes`; every other generate or chat call
 * answers `answer(url, body)` and is kept in `seen`.
 */
function stubOllama(
  models: Array<{ name: string; family?: string; remote_model?: string; remote_host?: string }>,
  answer: (url: string, body: Record<string, any>) => Record<string, unknown>,
  probe: Record<string, unknown> | 'unreachable' | 'http-500' = PROBE_REASONS,
): { fetch: typeof fetch; seen: Seen[]; probes: Seen[] } {
  const seen: Seen[] = []
  const probes: Seen[] = []
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/api/tags')) {
      return Response.json({ models: models.map(({ family, ...m }) => ({ ...m, details: family ? { family } : {} })) })
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, any>
    if (url.endsWith('/api/generate') && body.prompt === NO_THINK_PROBE_PROMPT && !('images' in body)) {
      probes.push({ url, body })
      if (probe === 'unreachable') throw new TypeError('fetch failed')
      if (probe === 'http-500') return new Response('model failed to load', { status: 500 })
      return Response.json(probe)
    }
    seen.push({ url, body })
    return Response.json(answer(url, body))
  }) as typeof fetch
  return { fetch: fetchImpl, seen, probes }
}

async function ollamaEngine(model: string, stub: { fetch: typeof fetch }, extraEnv: Record<string, string> = {}): Promise<InferenceEngine> {
  const env: Record<string, string> = { INFERENCE_MODE: 'ollama', OLLAMA_HOST: 'http://ollama.test:11434', OLLAMA_MODEL: model, ...extraEnv }
  const engine = new InferenceEngine({ env: (name) => env[name], fetch: stub.fetch })
  await engine.load()
  return engine
}

const IMAGE = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8])

test('a Qwen3 build that reasons despite think: false is asked through /api/chat with its reasoning closed', async () => {
  const stub = stubOllama([{ name: 'qwen3-vl:4b', family: 'qwen3vl' }], () => ({
    message: { role: 'assistant', content: DETECT_REPLY }, eval_count: 120, done_reason: 'stop',
  }))
  const engine = await ollamaEngine('qwen3-vl:4b', stub)
  assertEquals(engine.noThinkMethod, 'prefill')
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

test('the probe is one short text request with think: false, in the context the captures use', async () => {
  const stub = stubOllama([{ name: 'qwen3-vl:4b', family: 'qwen3vl' }], () => ({ message: { content: DETECT_REPLY } }))
  await ollamaEngine('qwen3-vl:4b', stub)
  assertEquals(stub.probes.length, 1)
  const { url, body } = stub.probes[0]!
  assertEquals(url, 'http://ollama.test:11434/api/generate')
  assertEquals(body.model, 'qwen3-vl:4b')
  assertEquals(body.think, false)
  assertEquals(body.stream, false)
  assertEquals(body.options.temperature, 0)
  assertEquals(body.options.num_predict, 64)
  assert(Number.isInteger(body.options.num_ctx) && body.options.num_ctx > 0, 'num_ctx is set, so the capture does not reload the model')
  assertFalse('images' in body)
})

test('a Qwen3 build that honours think: false (qwen3.5) is asked through /api/generate', async () => {
  const stub = stubOllama([{ name: 'qwen3.5:4b', family: 'qwen35' }], () => ({ response: DETECT_REPLY, eval_count: 99, done_reason: 'stop' }), PROBE_ANSWERS)
  const engine = await ollamaEngine('qwen3.5:4b', stub)
  assertEquals(stub.probes.length, 1)
  assertEquals(engine.noThinkMethod, 'think-false')
  const detections = await engine.infer(IMAGE)
  const { url, body } = stub.seen[0]!
  assertEquals(url, 'http://ollama.test:11434/api/generate')
  assertEquals(body.prompt, SPATIAL_DETECTION_PROMPT)
  assertEquals(body.images, [Buffer.from(IMAGE).toString('base64')])
  assertEquals(body.think, false)
  assertFalse('messages' in body)
  assertEquals(detections.map((d) => d.label), ['sofa', 'lamp'])
})

test('any other model is asked through /api/generate with think: false, as before, and is not probed', async () => {
  const stub = stubOllama([{ name: 'gemma4:e4b', family: 'gemma4' }], () => ({ response: DETECT_REPLY, eval_count: 99, done_reason: 'stop' }))
  const engine = await ollamaEngine('gemma4:e4b', stub)
  assertEquals(stub.probes.length, 0)
  assertEquals(engine.noThinkMethod, 'think-false')
  const detections = await engine.infer(IMAGE)
  const { url, body } = stub.seen[0]!
  assertEquals(url, 'http://ollama.test:11434/api/generate')
  assertEquals(body.prompt, SPATIAL_DETECTION_PROMPT)
  assertEquals(body.think, false)
  assertFalse('messages' in body)
  assertEquals(detections.length, 2)
})

test('Gemma\'s own boxes are read y first, by its tag or by the family Ollama reports; every other model\'s x first', async () => {
  const grid = JSON.stringify([{ label: 'door', box_2d: [239, 781, 675, 961], confidence: 0.98, description: 'wooden door' }])
  const boxFrom = async (name: string, family?: string): Promise<number[]> => {
    const stub = stubOllama([{ name, ...(family ? { family } : {}) }], () => ({ response: grid, eval_count: 9, done_reason: 'stop' }), PROBE_ANSWERS)
    const [door] = await (await ollamaEngine(name, stub)).infer(IMAGE)
    return door!.bbox
  }
  assertEquals(await boxFrom('gemma4:e2b', 'gemma4'), [0.781, 0.239, 0.961, 0.675])
  assertEquals(await boxFrom('gemma4:e4b'), [0.781, 0.239, 0.961, 0.675], 'a server that reports no family')
  assertEquals(await boxFrom('room-vision:latest', 'gemma4'), [0.781, 0.239, 0.961, 0.675], 'a build under another name')
  assertEquals(await boxFrom('qwen3.5:4b', 'qwen35'), [0.239, 0.781, 0.675, 0.961])
  for (const name of ['gemma3:4b', 'gemma4:31b', 'hf.co/someone/gemma-4-e4b-it-GGUF:Q4_K_M']) assertEquals(boxOrderFor(name), 'y-first', name)
  for (const name of ['qwen3-vl:4b', 'qwen2.5vl:7b', 'llava:7b', 'minicpm-v4.6', 'not-gemma:latest']) assertEquals(boxOrderFor(name), 'x-first', name)
})

test('a reply with nothing but a box copied from the prompt found nothing; one with no usable object still fails', async () => {
  const answer = async (item: Record<string, unknown>) => {
    const stub = stubOllama([{ name: 'gemma4:e2b', family: 'gemma4' }], () => ({ response: JSON.stringify([item]), eval_count: 9, done_reason: 'stop' }), PROBE_ANSWERS)
    return await (await ollamaEngine('gemma4:e2b', stub)).infer(IMAGE)
  }
  assertEquals(await answer({ label: 'picture', box_2d: [239, 221, 675, 781], confidence: 0.95 }), [])
  await assertRejects(() => answer({ label: 'picture', confidence: 0.95 }), InvalidDetectionReply)
})

test('a model whose family is Qwen3 is probed whatever its tag is called', async () => {
  const stub = stubOllama([{ name: 'room-vision:latest', family: 'qwen3vl' }], () => ({ message: { content: DETECT_REPLY } }))
  const engine = await ollamaEngine('room-vision:latest', stub)
  assertEquals(stub.probes.length, 1)
  await engine.infer(IMAGE)
  assertEquals(stub.seen[0]!.url, 'http://ollama.test:11434/api/chat')
})

const QWEN4 = 'qwen4:35b-a3b-q4_K_M'
/** A reply fenced in markdown, as a Qwen4 build wrote the JSON in a measurement. */
const FENCED_REPLY = `\`\`\`json\n${DETECT_REPLY}\n\`\`\``

test('a Qwen4 build that honours think: false (its off level) is probed once and asked through /api/generate', async () => {
  const stub = stubOllama([{ name: QWEN4, family: 'qwen4exp' }], () => ({ response: FENCED_REPLY, eval_count: 99, done_reason: 'stop' }), PROBE_ANSWERS)
  const engine = await ollamaEngine(QWEN4, stub)
  assertEquals(stub.probes.length, 1)
  assertEquals(stub.probes[0]!.body.think, false)
  assertEquals(stub.probes[0]!.body.model, QWEN4)
  assertEquals(engine.noThinkMethod, 'think-false')
  const detections = await engine.infer(IMAGE)
  const { url, body } = stub.seen[0]!
  assertEquals(url, 'http://ollama.test:11434/api/generate')
  assertEquals(body.model, QWEN4)
  assertEquals(body.think, false)
  assertEquals(body.stream, false)
  assertEquals(body.images, [Buffer.from(IMAGE).toString('base64')])
  assertFalse('messages' in body)
  assertEquals(detections.map((d) => d.label), ['sofa', 'lamp'])
})

test('a Qwen4 build that reasons despite think: false is asked with its reasoning closed, like a Qwen3 one', async () => {
  const stub = stubOllama([{ name: QWEN4, family: 'qwen4exp' }], () => ({ message: { content: DETECT_REPLY }, done_reason: 'stop' }), PROBE_REASONS)
  const engine = await ollamaEngine(QWEN4, stub)
  assertEquals(engine.noThinkMethod, 'prefill')
  assertEquals((await engine.infer(IMAGE)).length, 2)
  assertEquals(stub.seen[0]!.url, 'http://ollama.test:11434/api/chat')
  assertEquals(stub.seen[0]!.body.messages[1], { role: 'assistant', content: QWEN3_NO_THINK_PREFILL })
})

test('when the probe cannot be made, a Qwen4 build keeps think: false and not the Qwen3 prefill', async () => {
  for (const failure of ['unreachable', 'http-500'] as const) {
    const stub = stubOllama([{ name: QWEN4, family: 'qwen4exp' }], () => ({ response: DETECT_REPLY, done_reason: 'stop' }), failure)
    const engine = await ollamaEngine(QWEN4, stub)
    assertEquals(stub.probes.length, 1, failure)
    assertEquals(engine.noThinkMethod, 'think-false', failure)
    assertEquals((await engine.infer(IMAGE)).length, 2, failure)
    assertEquals(stub.seen[0]!.url, 'http://ollama.test:11434/api/generate', failure)
    assertEquals(stub.seen[0]!.body.think, false, failure)
  }
})

test('a model whose family is Qwen4 is probed whatever its tag is called, and OLLAMA_NO_THINK still decides without a probe', async () => {
  const named = stubOllama([{ name: 'room-vision:latest', family: 'qwen4exp' }], () => ({ response: DETECT_REPLY }), PROBE_ANSWERS)
  await ollamaEngine('room-vision:latest', named)
  assertEquals(named.probes.length, 1)

  const forced = stubOllama([{ name: QWEN4 }], () => ({ message: { content: DETECT_REPLY } }), PROBE_ANSWERS)
  const engine = await ollamaEngine(QWEN4, forced, { OLLAMA_NO_THINK: 'prefill' })
  assertEquals(forced.probes.length, 0)
  assertEquals(engine.noThinkMethod, 'prefill')
})

test('through a pool with a key, a Qwen4 build is asked with the key and think: false like any other', async () => {
  const stub = stubOllama([{ name: QWEN4, family: 'qwen4exp' }], () => ({ response: DETECT_REPLY, done_reason: 'stop' }), PROBE_ANSWERS)
  const keyed: Array<string | null> = []
  const fetchImpl = ((input: string | URL | Request, init?: RequestInit) => {
    keyed.push(new Headers(init?.headers).get('authorization'))
    return stub.fetch(input, init)
  }) as typeof fetch
  const env: Record<string, string> = { INFERENCE_MODE: 'ollama', OLLAMA_HOST: 'https://hub.example.com/api/inference/pool', OLLAMA_MODEL: QWEN4, OLLAMA_API_KEY: 'pool-key' }
  const engine = new InferenceEngine({ env: (name) => env[name], fetch: fetchImpl })
  await engine.load()
  assertEquals((await engine.infer(IMAGE)).length, 2)
  assertEquals(stub.probes.length, 1)
  assertEquals(stub.seen[0]!.body.think, false)
  assert(keyed.length >= 3 && keyed.every((auth) => auth === 'Bearer pool-key'), JSON.stringify(keyed))
})

test('OLLAMA_NO_THINK chooses the method and skips the probe', async () => {
  const forcedGenerate = stubOllama([{ name: 'qwen3-vl:4b', family: 'qwen3vl' }], () => ({ response: DETECT_REPLY }))
  const generate = await ollamaEngine('qwen3-vl:4b', forcedGenerate, { OLLAMA_NO_THINK: 'think-false' })
  assertEquals(forcedGenerate.probes.length, 0)
  assertEquals(generate.noThinkMethod, 'think-false')
  await generate.infer(IMAGE)
  assertEquals(forcedGenerate.seen[0]!.url, 'http://ollama.test:11434/api/generate')

  const forcedChat = stubOllama([{ name: 'qwen3.5:4b', family: 'qwen35' }], () => ({ message: { content: DETECT_REPLY } }), PROBE_ANSWERS)
  const chat = await ollamaEngine('qwen3.5:4b', forcedChat, { OLLAMA_NO_THINK: 'prefill' })
  assertEquals(forcedChat.probes.length, 0)
  assertEquals(chat.noThinkMethod, 'prefill')
  await chat.infer(IMAGE)
  assertEquals(forcedChat.seen[0]!.url, 'http://ollama.test:11434/api/chat')
})

test('an invalid OLLAMA_NO_THINK is ignored: the model is probed as with auto', async () => {
  const stub = stubOllama([{ name: 'qwen3.5:4b', family: 'qwen35' }], () => ({ response: DETECT_REPLY }), PROBE_ANSWERS)
  const engine = await ollamaEngine('qwen3.5:4b', stub, { OLLAMA_NO_THINK: 'off' })
  assertEquals(stub.probes.length, 1)
  assertEquals(engine.noThinkMethod, 'think-false')
})

test('when the probe fails, the engine still loads and a Qwen3 model keeps the prefill', async () => {
  for (const failure of ['unreachable', 'http-500'] as const) {
    const stub = stubOllama([{ name: 'qwen3.5:4b', family: 'qwen35' }], () => ({ message: { content: DETECT_REPLY } }), failure)
    const engine = await ollamaEngine('qwen3.5:4b', stub)
    assertEquals(stub.probes.length, 1, failure)
    assertEquals(engine.noThinkMethod, 'prefill', failure)
    assertEquals((await engine.infer(IMAGE)).length, 2, failure)
    assertEquals(stub.seen[0]!.url, 'http://ollama.test:11434/api/chat', failure)
  }
})

test('honoursThinkFalse: an answer the model stopped itself, with no reasoning anywhere', () => {
  assert(honoursThinkFalse({ response: 'OK', done_reason: 'stop' }))
  assert(honoursThinkFalse({ response: 'OK.', thinking: '' }))
  assert(honoursThinkFalse({ response: ' OK\n' }))
  // Reasoning in Ollama's thinking field, the answer never reached.
  assertFalse(honoursThinkFalse(PROBE_REASONS))
  // Reasoning in the field, even with an answer after it.
  assertFalse(honoursThinkFalse({ response: 'OK', thinking: 'Short thought.', done_reason: 'stop' }))
  // Reasoning inline, when the build's template does not split it out, with or without the opening tag.
  assertFalse(honoursThinkFalse({ response: '<think>\nThe user wants OK.\n</think>\n\nOK', done_reason: 'stop' }))
  assertFalse(honoursThinkFalse({ response: 'The user wants OK.\n</think>\n\nOK', done_reason: 'stop' }))
  // Untagged reasoning that ran into the cap: a one-word answer never does.
  assertFalse(honoursThinkFalse({ response: 'Okay, so the user is asking me to reply with', done_reason: 'length' }))
  // No answer at all.
  assertFalse(honoursThinkFalse({ response: '' }))
  assertFalse(honoursThinkFalse({ response: '   ' }))
  assertFalse(honoursThinkFalse({}))
  assertFalse(honoursThinkFalse({ response: 42 }))
})

test('noThinkSettingFrom: auto by default, the two methods by name, anything else ignored', () => {
  assertEquals(noThinkSettingFrom(undefined), 'auto')
  assertEquals(noThinkSettingFrom(''), 'auto')
  assertEquals(noThinkSettingFrom(' auto '), 'auto')
  assertEquals(noThinkSettingFrom('think-false'), 'think-false')
  assertEquals(noThinkSettingFrom(' Prefill '), 'prefill')
  assertEquals(noThinkSettingFrom('THINK-FALSE'), 'think-false')
  assertEquals(noThinkSettingFrom('off'), 'auto')
  assertEquals(noThinkSettingFrom('false'), 'auto')
  assertEquals(noThinkSettingFrom('think_false'), 'auto')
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

test('a reply that spent the cap reasoning fails recognition and the cap comes from OLLAMA_NUM_PREDICT', async () => {
  const stub = stubOllama([{ name: 'gemma4:e4b' }], () => ({ response: '', thinking: 'Let me look at the image...', eval_count: 4096, done_reason: 'length' }))
  const engine = await ollamaEngine('gemma4:e4b', stub, { OLLAMA_NUM_PREDICT: '4096' })
  assertEquals(engine.numPredict, 4096)
  await (await import('node:assert/strict')).rejects(engine.infer(IMAGE), /did not return valid objects/)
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

test('isQwen4Model: Qwen4 tags and families, and nothing else', () => {
  for (const name of [QWEN4, 'qwen4', 'Qwen4:latest', 'qwen4:35b-a3b-nvfp4', 'library/qwen4:35b-a3b', 'hf.co/Qwen/Qwen4-35B-A3B-GGUF:Q4_K_M']) assert(isQwen4Model(name), name)
  for (const name of ['qwen3.8:27b', 'qwen3-vl:4b', 'qwen3.5:4b', 'gemma4:e4b', 'moondream:latest', 'qwen2.5vl:7b', 'my-qwen4:latest']) assertFalse(isQwen4Model(name), name)
  assert(isQwen4Model('custom:latest', 'qwen4exp'))
  assertFalse(isQwen4Model('custom:latest', 'qwen35'))
  assertFalse(isQwen4Model('custom:latest', null))
  // The two families are told apart.
  assertFalse(isQwen3Model(QWEN4, 'qwen4exp'))
  assertFalse(isQwen4Model('qwen3.8:27b', 'qwen3_5'))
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

test('usesCloudModel: a model that runs elsewhere, by its tag, by /api/tags, or because OLLAMA_HOST is ollama.com', async () => {
  const uses = async (name: string, more: { remote_model?: string; remote_host?: string } = {}, env: Record<string, string> = {}) =>
    (await ollamaEngine(name, stubOllama([{ name, ...more }], () => ({})), env)).usesCloudModel
  assertFalse(await uses('qwen3-vl:4b'))
  assert(await uses('gpt-oss:cloud'))
  assert(await uses('house-model:latest', { remote_model: 'gemma4:31b' }))
  assert(await uses('gemma4:31b', { remote_host: 'https://ollama.com:443' }))
  assert(await uses('gemma4:31b', {}, { OLLAMA_HOST: 'https://ollama.com' }))
  assert(await uses('gemma4:31b', {}, { OLLAMA_HOST: 'https://api.ollama.com.' }))
  assertFalse(await uses('qwen3-vl:4b', {}, { OLLAMA_HOST: 'http://notollama.com:11434' }))
  const mock = new InferenceEngine({ env: (name) => name === 'INFERENCE_MODE' ? 'mock' : undefined })
  assertFalse(mock.usesCloudModel)
})

test('an OLLAMA_HOST that is no address: the engine is made, and loading it says which setting is wrong', async () => {
  const stub = stubOllama([{ name: 'qwen3-vl:4b' }], () => ({}))
  const env: Record<string, string> = { INFERENCE_MODE: 'ollama', OLLAMA_HOST: 'not a url' }
  const engine = new InferenceEngine({ env: (name) => env[name], fetch: stub.fetch })
  await assertRejects(() => engine.load(), Error, 'OLLAMA_HOST must be a URL or host:port, received "not a url"')
  await assertRejects(() => engine.infer(IMAGE), Error, 'OLLAMA_HOST must be a URL or host:port')
  assertEquals([...stub.seen, ...stub.probes], [])
  // In another mode the address is not used, so it holds nothing up.
  const mockEnv: Record<string, string> = { INFERENCE_MODE: 'mock', OLLAMA_HOST: 'not a url' }
  assertEquals(new InferenceEngine({ env: (name) => mockEnv[name] }).mode, 'mock')
})

test('a headset describe asks only for what its card shows and says nothing of a person, and the editor\'s is as before', async () => {
  const stub = stubOllama([{ name: 'qwen3-vl:4b', family: 'qwen3vl' }], () => ({ message: { content: '{"label":"mug"}' } }))
  const engine = await ollamaEngine('qwen3-vl:4b', stub)
  await engine.infer(IMAGE, { mode: 'describe', label: 'cup', localOnly: true })
  await engine.infer(IMAGE, { mode: 'describe', label: 'cup' })
  const [headset, editor] = stub.seen.map((call) => call.body.messages[0].content as string)
  assertEquals(headset, headsetDescribePrompt('cup'))
  assertEquals(editor, describePrompt('cup'))
  assert(headset!.startsWith(HEADSET_DESCRIBE_PROMPT))
  assert(headset!.endsWith(`It has been called "cup": use that unless the image clearly shows something else.\n${NO_PEOPLE_RULE}`))
  for (const key of ['confidence', 'category', 'model', 'condition', 'colors', 'dimensions', 'mass', 'estimatedValue']) {
    assertFalse(headset!.includes(`"${key}"`), key)
  }
  assertFalse(editor!.includes(NO_PEOPLE_RULE))
  // The same budget for both: a model that reasons all the same still has to reach its answer.
  assertEquals(stub.seen.map((call) => call.body.options.num_predict), [DEFAULT_NUM_PREDICT, DEFAULT_NUM_PREDICT])
})

test('the headset prompt\'s example is valid JSON holding what the headset\'s card reads', () => {
  const line = HEADSET_DESCRIBE_PROMPT.split('\n').find((l) => l.startsWith('EXAMPLE'))!
  const described = parseDescription(line.slice(line.indexOf('{')))!
  assertEquals([described.label, described.description], ['chair', 'Mesh back on five castors'])
  assertEquals(described.attributes, { name: 'black office chair', materials: ['mesh', 'plastic'] })
})

test('isCloudModel: a model Ollama runs in its cloud, by its tag', () => {
  for (const cloud of ['gpt-oss:cloud', 'qwen3-vl:235b-cloud', 'kimi-k2:1T-CLOUD', 'cloud']) assert(isCloudModel(cloud), cloud)
  for (const local of ['qwen3-vl:4b', 'cloudy:7b', 'llava:cloud-gazer', 'mock/color-blob-v1']) assertFalse(isCloudModel(local), local)
})

/** A stand-in that only lets callers with the key in, as a Companion Hub's pool does, and keeps every call's header. */
function keyedOllama(key: string, models: string[] = ['qwen3-vl:4b']) {
  const headers: Array<string | null> = []
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const sent = new Headers(init?.headers).get('authorization')
    headers.push(sent)
    if (sent !== `Bearer ${key}`) return new Response('Unauthorized', { status: 401 })
    if (String(input).endsWith('/api/tags')) return Response.json({ models: models.map((name) => ({ name })) })
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, any>
    if (body.prompt === NO_THINK_PROBE_PROMPT) return Response.json(PROBE_ANSWERS)
    return Response.json({ response: DETECT_REPLY, done_reason: 'stop' })
  }) as typeof fetch
  return { fetch: fetchImpl, headers }
}

const POOL = 'https://hub.example.ts.net/api/inference/pool'
const poolEngine = (fetchImpl: typeof fetch, key: string, model?: string) => {
  const env: Record<string, string | undefined> = { INFERENCE_MODE: 'ollama', OLLAMA_HOST: POOL, OLLAMA_API_KEY: key, OLLAMA_MODEL: model }
  return new InferenceEngine({ env: (name) => env[name], fetch: fetchImpl })
}

test('OLLAMA_API_KEY goes with every call, so a server that asks for one lets Scan in', async () => {
  const hub = keyedOllama('k-test')
  const engine = poolEngine(hub.fetch, ' k-test ')
  await engine.load()
  const found = await engine.infer(IMAGE, {})
  assertEquals(found.map((d) => d.label), ['sofa', 'lamp'])
  assertEquals(hub.headers, ['Bearer k-test', 'Bearer k-test', 'Bearer k-test'])
})

test('a refused call says which setting to fix, and never reads as unreachable or shows the key', async () => {
  for (const key of ['', 'wrong-key']) {
    const hub = keyedOllama('k-test')
    const err = await poolEngine(hub.fetch, key).load().then(() => null, (e: Error) => e)
    assert(err !== null)
    assert(/HTTP 401/.test(err.message) && /OLLAMA_API_KEY/.test(err.message), err.message)
    assertFalse(/unreachable/.test(err.message))
    assertFalse(key !== '' && err.message.includes(key))
    assertEquals(hub.headers, [key === '' ? null : `Bearer ${key}`])
  }
})

test('neither a key that cannot be sent nor one a server echoes reaches the log or an error', async () => {
  const front = createServer((req, res) => {
    if (req.url === '/api/tags') return void res.end(JSON.stringify({ models: [{ name: 'moondream:latest' }] }))
    res.writeHead(500).end(`bad request with ${req.headers.authorization}`)
  })
  const url = await new Promise<string>((done) => front.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${(front.address() as AddressInfo).port}`)))
  const engine = (key: string) => {
    const env: Record<string, string> = { INFERENCE_MODE: 'ollama', OLLAMA_HOST: url, OLLAMA_API_KEY: key, OLLAMA_MODEL: 'moondream' }
    return new InferenceEngine({ env: (name) => env[name] })
  }
  const logged: string[] = []
  const realError = console.error
  console.error = (...args: unknown[]) => { logged.push(args.map(String).join(' ')) }
  try {
    // fetch quotes a header it cannot send, and the engine logs why it could not connect.
    const broken = await engine('first-half\nsecond-half').load().then(() => null, (e: Error) => e)
    assert(broken !== null)
    assertFalse(/first-half|second-half/.test(`${broken.message}\n${logged.join('\n')}`), logged.join('\n'))

    const echoed = engine('k-echoed')
    await echoed.load()
    const failed = await echoed.infer(IMAGE).then(() => null, (e: Error) => e)
    assert(failed instanceof ModelServerError)
    assertEquals(failed.detail, 'bad request with Bearer <OLLAMA_API_KEY>')
  } finally {
    console.error = realError
    front.close()
  }
})

test('with a key, the model named is loaded or nothing is: a pool lists models that cannot see', async () => {
  const hub = keyedOllama('k-test', ['llama3.2:3b', 'qwen3.5:4b'])
  const err = await poolEngine(hub.fetch, 'k-test', 'qwen3-vl:4b').load().then(() => null, (e: Error) => e)
  assert(err !== null && /does not list the model "qwen3-vl:4b"/.test(err.message), String(err))
  // A pool that lists nothing is not this machine's Ollama: pulling a model here would not help.
  const empty = await poolEngine(keyedOllama('k-test', []).fetch, 'k-test', 'qwen3-vl:4b').load().then(() => null, (e: Error) => e)
  assert(empty !== null && /does not list the model/.test(empty.message) && !/ollama pull/.test(empty.message), String(empty))
  const named = poolEngine(keyedOllama('k-test', ['llama3.2:3b', 'qwen3.5:4b']).fetch, 'k-test', 'qwen3.5:4b')
  await named.load()
  assertEquals(named.modelId, 'Ollama/qwen3.5:4b')
})

test('with a key, a call that fails later carries the status, and what the server said stays apart', async () => {
  const hub = keyedOllama('k-test', ['moondream:latest'])
  let answer = () => new Response('upstream-detail is invalid', { status: 502 })
  const engine = poolEngine((async (input, init) =>
    String(input).endsWith('/api/generate') ? answer() : hub.fetch(input, init)) as typeof fetch, 'k-test', 'moondream')
  await engine.load()
  const failed = await engine.infer(IMAGE).then(() => null, (e: Error) => e)
  assert(failed instanceof ModelServerError)
  assertEquals([failed.status, failed.refused, failed.message], [502, false, 'Ollama API error: 502'])
  assertEquals(failed.detail, 'upstream-detail is invalid')
  answer = () => new Response('Unauthorized', { status: 401 })
  const revoked = await engine.infer(IMAGE).then(() => null, (e: Error) => e)
  assert(revoked instanceof ModelServerError && revoked.refused)
})

test('a key over plain HTTP to another machine is noticed', () => {
  assert(sendsKeyInClear('http://hub.lan:5002/api/inference/pool'))
  assertFalse(sendsKeyInClear('https://hub.example.ts.net/api/inference/pool'))
  assertFalse(sendsKeyInClear('http://127.0.0.1:11434'))
  assertFalse(sendsKeyInClear('not a url'))
})

test('with a key, a redirect is not followed, so no call goes on to another address', async () => {
  const reached: string[] = []
  const elsewhere = createServer((req, res) => {
    reached.push(String(req.url))
    res.end('{}')
  })
  const listening = (server: typeof elsewhere) =>
    new Promise<string>((done) => server.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)))
  const target = await listening(elsewhere)
  const front = createServer((req, res) => res.writeHead(307, { location: `${target}${req.url}` }).end())
  const env: Record<string, string> = { INFERENCE_MODE: 'ollama', OLLAMA_HOST: await listening(front), OLLAMA_API_KEY: 'k-test' }
  try {
    const err = await new InferenceEngine({ env: (name) => env[name] }).load().then(() => null, (e: Error) => e)
    assert(err !== null && /redirect \(HTTP 307\)/.test(err.message), String(err))
    assertEquals(reached, [])
  } finally {
    front.close()
    elsewhere.close()
  }
})

test('compact mode bounds work, preserves the frame aspect and frees a busy slot after failure', async () => {
  const { rejects } = await import('node:assert/strict')
  const { default: sharp } = await import('sharp')
  const bytes = await sharp({ create: { width: 1280, height: 720, channels: 3, background: 'blue' } }).jpeg().toBuffer()
  let response = 'not a detection result'
  const stub = stubOllama([{ name: 'qwen3-vl:4b' }], () => ({ message: { content: response } }))
  const engine = await ollamaEngine('qwen3-vl:4b', stub, { OLLAMA_DETECTION_PROFILE: 'compact' })
  const first = engine.infer(bytes)
  assertEquals(engine.inFlight, 1)
  await rejects(engine.infer(bytes), /busy/)
  await rejects(first, /did not return valid objects/)
  assertEquals(engine.inFlight, 0)
  const body = stub.seen[0]!.body
  assertEquals(body.options.num_predict, 256)
  const sent = await sharp(Buffer.from(body.messages[0].images[0], 'base64')).metadata()
  assertEquals([sent.width, sent.height], [640, 360])
  response = '[]'
  assertEquals(await engine.infer(bytes), [])
  response = DETECT_REPLY
  assertEquals((await engine.infer(bytes)).length, 2)
  await engine.infer(bytes, { questFrame: true })
  assert(stub.seen.at(-1)!.body.messages[0].content.includes('up to 3'))
  assertEquals(engine.inFlight, 0)
})

test('a Quest photo uses a short prompt and cannot checkpoint a reply that ended at the token cap', async () => {
  for (const end of [{ done_reason: 'length' }, { done: false }]) {
    const stub = stubOllama([{ name: 'gemma4:e4b' }], () => ({ response: DETECT_REPLY, ...end }))
    const engine = await ollamaEngine('gemma4:e4b', stub)
    await assertRejects(() => engine.infer(IMAGE, { questFrame: true }), InvalidDetectionReply)
    assert(stub.seen[0]!.body.prompt.includes('"box_2d"'))
    // The ordinary photo flow still keeps complete entries before a token cutoff.
    assertEquals((await engine.infer(IMAGE)).map(d => d.label), ['sofa', 'lamp'])
  }
})

test('a complete list of low confidence boxes is a valid empty result, malformed and truncated lists still fail', async () => {
  const answer = async (response: string) => {
    const stub = stubOllama([{ name: 'gemma4:e2b', family: 'gemma4' }], () => ({ response, eval_count: 9, done_reason: 'stop' }), PROBE_ANSWERS)
    return (await ollamaEngine('gemma4:e2b', stub)).infer(IMAGE)
  }
  const low = { label: 'chair', bbox: [.12,.13,.58,.88], confidence: .44 }
  assertEquals(await answer(JSON.stringify([low])), [])
  assertEquals((await answer(JSON.stringify([low,{...low, confidence:.45}]))).length,1)
  for (const body of ['', JSON.stringify([low]).slice(0,-1), JSON.stringify([low,{}]),
    JSON.stringify([{...low, bbox:[.1,.1,.1,.1]}])]) {
    await assertRejects(() => answer(body), InvalidDetectionReply)
  }
})
