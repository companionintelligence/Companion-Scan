import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { InferenceBusyError, InvalidDetectionReply, type RawDetection, type InferRequest } from '../../../server/inference.ts'
import { RecognitionPool, burstEngine, burstImage, recognitionSlots } from '../../../server/recognition_pool.ts'
import { noFileLinks } from '../../support/links.ts'
import { letOthersRead, makePrivate } from './private_files.ts'
import { startServer } from './server_core_harness.ts'
import { readFile } from 'node:fs/promises'

const env = (options: Record<string, string>) => (name: string) => options[name]
const configured = env({ SCAN_INFERENCE_CONCURRENCY: '3', SCAN_BURST_HUB_URL: 'https://worker.invalid/api/inference/pool' })
const image = new Uint8Array([1])
function worker() {
  const done = Promise.withResolvers<void>()
  const requests: Array<{ frame: number; mode?: string; profile?: string }> = []
  return {
    mode: 'ollama' as const, compact: false, inFlight: 0, done, requests,
    async infer(frame: Uint8Array, req: InferRequest = {}): Promise<RawDetection[]> {
      requests.push({ frame: frame[0], ...req })
      this.inFlight++
      try { await done.promise; return [] } finally { this.inFlight-- }
    },
  }
}

test('local and compact processing stay serial for each scanner, a configured Hub can advertise up to eight slots', () => {
  for (const value of ['-1', '4x', '3.2', '0', '9', '', undefined]) assert.equal(recognitionSlots(value), 1)
  const primary = worker()
  const options = env({ SCAN_INFERENCE_CONCURRENCY: '4' })
  assert.deepEqual(new RecognitionPool(primary, env({})).capabilities(), { inferenceConcurrency: 1 })
  assert.deepEqual(new RecognitionPool(primary, options).capabilities(), { inferenceConcurrency: 4 })
  assert.equal(new RecognitionPool({ ...primary, compact: true }, options).capabilities().inferenceConcurrency, 1)
  assert.equal(new RecognitionPool({ ...primary, mode: 'onnx' }, options).capabilities().inferenceConcurrency, 1)
})

test('only an opted-in large recognition copy changes size, preserving image coordinates', async () => {
  const { default: sharp } = await import('sharp')
  const input = await sharp({ create: { width: 1000, height: 2000, channels: 3, background: 'green' } }).png().toBuffer()
  for (const cap of [0, 32, 3000, 1024.5, NaN, 2048]) assert.equal(await burstImage(input, cap), input)
  const photo = await burstImage(input, 960)
  const copy = await sharp(photo).metadata()
  assert.deepEqual([copy.width, copy.height], [480, 960])
  assert.equal((await sharp(input).metadata()).height, 2000)
})

test('the optional Quest size limit only tightens the extra Hub copy for saved frames', async () => {
  const { default: sharp } = await import('sharp')
  const input = await sharp({ create: { width: 960, height: 720, channels: 3, background: 'blue' } }).jpeg().toBuffer()
  for (const [global, quest, expected] of [
    ['960', '768', 768], ['', '768', 768], ['640', '768', 640], ['960', '', 960],
    ['960', '639', 960], ['960', '768.5', 960], ['960', 'bad', 960], ['', '2049', 960],
  ] as const) {
    const primary = worker()
    const received: Uint8Array[] = []
    const pool = new RecognitionPool(primary, env({
      SCAN_INFERENCE_CONCURRENCY: '6', SCAN_BURST_HUB_URL: 'https://worker.invalid/api/inference/pool',
      SCAN_BURST_MAX_EDGE: global, SCAN_QUEST_BURST_MAX_EDGE: quest,
    }), async () => ({
      inFlight: 0, async infer(bytes) { received.push(bytes); return [] },
    }))
    await pool.warm()
    const first = pool.inferBackground(input)
    await pool.inferBackground(input)
    await pool.infer(input, {})
    primary.done.resolve()
    await first
    assert.equal(primary.requests.length, 1)
    assert.equal(received.length, 2)
    const saved = await sharp(received[0]).metadata()
    assert.deepEqual([saved.width, saved.height], [expected, expected * 3 / 4])
    if (global === '640') assert.equal((await sharp(received[1]).metadata()).width, 640)
    else assert.equal(received[1], input)
  }
})

test('the first photo stays on the primary, distinct overlapping photos can finish first, with a process-wide limit', async () => {
  const primary = worker(), extra = worker()
  let probes = 0
  const pool = new RecognitionPool(primary, configured, async () => { probes++; return extra })
  await Promise.all([pool.warm(), pool.warm()])
  assert.equal(probes, 1)
  assert.deepEqual(pool.capabilities(), { inferenceConcurrency: 3 })
  const a = pool.infer(image, {})
  const b = pool.infer(new Uint8Array([2]), { profile: 'restaurant' })
  const c = pool.infer(new Uint8Array([3]), {})
  await assert.rejects(pool.infer(image, {}), InferenceBusyError)
  assert.deepEqual(extra.requests, [{ frame: 2, profile: 'restaurant' }, { frame: 3 }])
  extra.done.resolve()
  await Promise.all([b, c])
  assert.equal(primary.inFlight, 1)
  const describe = pool.infer(image, { mode: 'describe' })
  assert.deepEqual(primary.requests, [{ frame: 1 }, { frame: 1, mode: 'describe' }])
  primary.done.resolve()
  await Promise.all([a, describe])
  await pool.infer(image, {})
  assert.equal(primary.requests.length, 3)
})

test('failed probe or fast failure falls back to the primary and opens a cooldown', async () => {
  const primary = worker()
  let probes = 0
  const broken = new RecognitionPool(primary, configured, async () => { probes++; throw new Error('offline') })
  await broken.warm()
  await broken.warm()
  assert.equal(probes, 1)
  assert.equal(broken.capabilities().inferenceConcurrency, 1)
  const pool = new RecognitionPool(primary, configured, async () => ({
    inFlight: 0, async infer() { throw new Error('disconnected') },
  }))
  await pool.warm()
  const first = pool.infer(image, {})
  const next = pool.infer(new Uint8Array([2]), {})
  primary.done.resolve()
  await Promise.all([first, next])
  assert.deepEqual(primary.requests, [{ frame: 1 }, { frame: 2 }])
  assert.equal(pool.capabilities().inferenceConcurrency, 1)
})

/** A private key file for the extra Hub, in a folder that goes with the test. */
async function keyFile(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'scan-pool-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'key')
  await writeFile(file, 'fixture-token\n', { mode: 0o600 })
  makePrivate(file)
  return file
}

test('extra Hub accepts only its own private credentials, exact model and HTTPS pool route', async (t) => {
  const file = await keyFile(t)
  const url = 'https://node.invalid/api/inference/pool'
  const settings = { SCAN_BURST_KEY_FILE: file, SCAN_BURST_HUB_URL: url, SCAN_BURST_MODEL: 'gemma4:e4b', OLLAMA_API_KEY: 'primary-only' }
  let calls = 0
  const fake: typeof fetch = async (input, init) => {
    calls++
    assert.equal(input, url + '/api/tags')
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture-token')
    assert.equal(init?.redirect, 'manual')
    return Response.json({ models: [{ name: 'gemma4:e4b' }] })
  }
  for (const bad of ['http://node.invalid/api/inference/pool', url + '?key=x', url + '/api', 'https://me@node.invalid/api/inference/pool']) {
    await assert.rejects(burstEngine(env({ ...settings, SCAN_BURST_HUB_URL: bad }), fake))
  }
  letOthersRead(file)
  const warnings = t.mock.method(console, 'warn', () => {})
  await assert.rejects(burstEngine(env(settings), fake), /^Error: Expected a private key file$/)
  assert.match(String(warnings.mock.calls[0]?.arguments), /SCAN_BURST_KEY_FILE refused/, 'the log names the setting')
  warnings.mock.restore()
  makePrivate(file)
  assert.equal(calls, 0)
  await assert.rejects(burstEngine(env({ ...settings, SCAN_BURST_MODEL: 'missing:1' }), fake))
  const engine = await burstEngine(env(settings), fake)
  assert.match(engine.modelId, /gemma4:e4b/)
  assert.equal(calls, 2)
  const custom = await burstEngine(env({ ...settings, OLLAMA_NUM_PREDICT: '4096' }), fake)
  assert.equal(custom.numPredict, 4096)
})

test('extra Hub key is not read through a link, however private the file it leads to', { skip: noFileLinks }, async (t) => {
  const file = await keyFile(t)
  await symlink(file, file + '-link')
  const settings = { SCAN_BURST_KEY_FILE: file + '-link', SCAN_BURST_HUB_URL: 'https://node.invalid/api/inference/pool', SCAN_BURST_MODEL: 'gemma4:e4b' }
  await assert.rejects(burstEngine(env(settings), () => assert.fail('the Hub was asked')), /ELOOP|Expected a private key file/)
})

test('/infer preview is opt-in and works while the detailed model is offline', async (t) => {
  // The bundled model sees both strong and marginal boxes in this panorama.
  const bytes = await readFile(new URL('../../fixtures/simulation/glasshouse_interior_4k.jpg', import.meta.url))
  const form = new FormData()
  form.append('image', new Blob([new Uint8Array(bytes)]), 'frame.jpg')
  form.append('mode', 'preview')
  const ordinary = await startServer()
  t.after(() => ordinary.stop())
  assert.equal((await ordinary.request('POST', '/infer', { body: form })).status, 400)
  const enabled = await startServer({ INFERENCE_MODE: 'ollama', OLLAMA_HOST: 'http://127.0.0.1:1', SCAN_PREVIEW: 'nanodet' })
  t.after(() => enabled.stop())
  for (let i = 0; i < 50; i++) {
    const report = (await enabled.get('/capabilities?versions=0')).json<{ inferencePreview?: string }>()
    if (report.inferencePreview === 'nanodet') break
    await new Promise((r) => setTimeout(r, 100))
  }
  const reply = await enabled.request('POST', '/infer', { body: form })
  assert.equal(reply.status, 200, reply.text)
  assert.equal(reply.headers.get('x-scan-engine'), 'nanodet')
  assert.ok(Array.isArray(reply.json()))
  assert.ok(reply.json<RawDetection[]>().every((item) => item.confidence >= 0.45))
  form.set('tracking', 'two-pass')
  const extra = await enabled.request('POST', '/infer', { body: form })
  assert.equal(extra.status, 200, extra.text)
  const boxes = extra.json<RawDetection[]>()
  assert.ok(boxes.some(item => item.confidence > 0.38 && item.confidence < 0.45))
  assert.deepEqual(boxes.filter(item => item.confidence >= 0.45), reply.json())
  form.set('tracking', 'unknown')
  const legacy = await enabled.request('POST', '/infer', { body: form })
  assert.deepEqual(legacy.json(), reply.json())
})

test('background images overlap on both Hubs and yield the last slot to the phone', async () => {
  const primary = worker(), extra = worker()
  const pool = new RecognitionPool(primary, configured, async () => extra)
  await pool.warm()
  const a = pool.inferBackground(image)
  const b = pool.inferBackground(new Uint8Array([2]))
  await assert.rejects(pool.inferBackground(image), InferenceBusyError)
  const phone = pool.infer(new Uint8Array([3]), { mode: 'describe' })
  assert.deepEqual(primary.requests, [{ frame: 1, questFrame: true }, { frame: 3, mode: 'describe' }])
  assert.deepEqual(extra.requests, [{ frame: 2, questFrame: true }])
  primary.done.resolve()
  extra.done.resolve()
  await Promise.all([a, b, phone])
})

test('background work yields while the only available Hub is busy, even during cooldown', async () => {
  for (const settings of [env({}), configured]) {
    const primary = worker()
    const pool = new RecognitionPool(primary, settings, async () => { throw new Error('offline') })
    await pool.warm()
    const phone = pool.infer(image, {})
    await assert.rejects(pool.inferBackground(image), InferenceBusyError)
    assert.equal(primary.requests.length, 1)
    primary.done.resolve()
    await phone
    await pool.inferBackground(image)
    assert.equal(primary.requests.length, 2)
  }
})

test('only explicit larger pools allow four or six background images, preserving two live slots', async () => {
  for (const slots of [4, 5, 6, 7, 8]) {
    const primary = worker()
    const pool = new RecognitionPool(primary, env({ SCAN_INFERENCE_CONCURRENCY: String(slots) }))
    assert.equal(pool.capabilities().inferenceConcurrency, slots)
    assert.equal(pool.backgroundAvailable, slots - 2)
    const saved = Array.from({ length: slots - 2 }, () => pool.inferBackground(image))
    assert.equal(pool.backgroundAvailable, 0)
    await assert.rejects(pool.inferBackground(image), InferenceBusyError)
    const phone = [pool.infer(image, {}), pool.infer(image, {})]
    assert.equal(primary.inFlight, slots)
    await assert.rejects(pool.infer(image, {}), InferenceBusyError)
    primary.done.resolve()
    await Promise.all([...saved, ...phone])
  }
})

test('active live requests consume their reserved slots once, including when they start first', async () => {
  for (const slots of [2, 3, 4, 6, 8]) {
    const primary = worker(), burst = worker()
    const pool = new RecognitionPool(primary, env({
      SCAN_INFERENCE_CONCURRENCY: String(slots), SCAN_BURST_MODEL: 'fixture',
    }), async () => burst)
    await pool.warm()
    const reserved = slots >= 4 ? 2 : 1
    const phones = Array.from({ length: reserved }, () => pool.infer(image, {}))
    assert.equal(pool.backgroundAvailable, slots - reserved)
    const saved = Array.from({ length: slots - reserved }, () => pool.inferBackground(image))
    assert.equal(pool.backgroundAvailable, 0)
    await assert.rejects(pool.inferBackground(image), InferenceBusyError)
    await assert.rejects(pool.infer(image, {}), InferenceBusyError)
    primary.done.resolve()
    await phones[0]
    assert.equal(pool.backgroundAvailable, 0, 'Keep the released interactive slot available to the next phone')
    const another = pool.infer(image, {})
    burst.done.resolve()
    await Promise.all([...phones, ...saved, another])
    assert.equal(pool.backgroundAvailable, slots - reserved)
  }
})

test('excess foreground demand still reduces available capacity and errors release background reservations', async () => {
  const primary = worker()
  const pool = new RecognitionPool(primary, env({ SCAN_INFERENCE_CONCURRENCY: '4' }))
  const sessions = Array.from({ length: 3 }, () => pool.infer(image, {}))
  assert.equal(pool.backgroundAvailable, 1)
  const last = pool.inferBackground(image)
  assert.equal(pool.backgroundAvailable, 0)
  primary.done.reject(new Error('model unavailable'))
  const results = await Promise.allSettled([...sessions, last])
  assert.ok(results.every(result => result.status === 'rejected'))
  assert.equal(pool.backgroundAvailable, 2)
})

test('one invalid Quest reply stays retryable without cooling down the whole pool or retransmitting the photo', async () => {
  const primary = worker()
  const pool = new RecognitionPool(primary, configured, async () => ({
    inFlight: 0, async infer() { throw new InvalidDetectionReply('incomplete') },
  }))
  await pool.warm()
  const first = pool.inferBackground(image)
  await assert.rejects(pool.inferBackground(new Uint8Array([2])), InvalidDetectionReply)
  assert.equal(primary.requests.length, 1)
  assert.equal(pool.capabilities().inferenceConcurrency, 3)
  primary.done.resolve()
  await first
})
