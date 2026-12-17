/**
 * The street profile (E12, slice 1): an opt-in outdoor vocabulary for the detector, the outdoor synonyms, and proof that
 * the indoor default has not changed. No network: every request goes to a fake fetch.
 *
 *   node --test tests/unit/server/street_profile.test.ts
 */
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { assert, assertEquals, assertStringIncludes } from './assert.ts'
import { detectRequestBody, detectWithGroundingDino, GROUNDING_DINO_PROMPT, groundingDinoPrompt } from '../../../server/grounding_dino.ts'
import type { GroundingDinoConfig } from '../../../server/grounding_dino.ts'
import { InferenceEngine, inferRequestFrom, ollamaDetectionPrompt } from '../../../server/inference.ts'
import {
  CORE_LABELS, detectionLabels, normalizeDetections, SPATIAL_DETECTION_PROMPT, spatialDetectionPrompt, STREET_LABELS,
} from '../../../server/prompt.ts'
import { normalizeThingLabel } from '../../../server/thing_match.ts'
import * as mirror from '../../../src/inference/prompt.ts'

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex')

// What origin/main sent before this slice, taken from the unmodified checkout (c0f17fb8) and pinned here: the detector's
// prompt, and the Ollama spatial prompt by its length and SHA-256.
const INDOOR_GROUNDING_PROMPT =
  'sofa, chair, table, desk, tv, monitor, lamp, plant, bed, shelf, cabinet, door, window, rug, sink, counter, picture, pillow, tree, bush'
const INDOOR_SPATIAL_PROMPT_LENGTH = 1443
const INDOOR_SPATIAL_PROMPT_SHA256 = 'bd28250a882cdbeb62e20425d7f3c7e052d32c2ea51ab492fe20168a91d11684'

const CONFIG: GroundingDinoConfig = { url: 'https://gpu.example.ts.net:8010', token: null }
const BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0x00])
const IMAGE = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8])

/** The service's reply for a frame with nothing in it. */
const EMPTY_REPLY = { frame_width: 1000, frame_height: 500, detections: [], model: 'IDEA-Research/grounding-dino-base', inference_ms: 1 }

/** A fake fetch that records each POST body and answers with an empty reply. */
function recordingFetch() {
  const bodies: string[] = []
  const impl = (async (_input: string | URL | Request, init?: RequestInit) => {
    bodies.push(String(init?.body ?? ''))
    return Response.json(EMPTY_REPLY)
  }) as typeof fetch
  return { impl, bodies }
}

/** One detection in the shape both copies of normalizeDetections take. */
const oneBox = (label: string) => [{ label, bbox: [0.1, 0.1, 0.5, 0.5], confidence: 0.9, description: 'x' }]

test('indoor is unchanged: the detector prompt and the Ollama spatial prompt are the ones origin/main sends', () => {
  assertEquals(GROUNDING_DINO_PROMPT, INDOOR_GROUNDING_PROMPT)
  assertEquals(groundingDinoPrompt(), INDOOR_GROUNDING_PROMPT)
  assertEquals(groundingDinoPrompt('indoor'), INDOOR_GROUNDING_PROMPT)
  assertEquals(SPATIAL_DETECTION_PROMPT.length, INDOOR_SPATIAL_PROMPT_LENGTH)
  assertEquals(sha256(SPATIAL_DETECTION_PROMPT), INDOOR_SPATIAL_PROMPT_SHA256)
  assertEquals(spatialDetectionPrompt(), SPATIAL_DETECTION_PROMPT)
  assertEquals(spatialDetectionPrompt('indoor'), SPATIAL_DETECTION_PROMPT)
})

test('the street list: 40 phrases or fewer, 1000 characters or fewer, no duplicates, plain phrases', () => {
  assert(STREET_LABELS.length <= 40, `${STREET_LABELS.length} phrases; the service takes 40`)
  assert(groundingDinoPrompt('street').length <= 1000, 'the joined prompt is longer than the service takes (1000 characters)')
  assertEquals(new Set(STREET_LABELS).size, STREET_LABELS.length)
  // The service splits a prompt on , . ; and newlines, so a phrase must carry none of them.
  for (const phrase of STREET_LABELS) assert(/^[a-z]+( [a-z]+)*$/.test(phrase), `"${phrase}" is not a plain lowercase phrase`)
})

test('the street list names the outdoor objects, and no surfaces (those belong to the panoptic path)', () => {
  for (const label of ['car', 'bicycle', 'traffic light', 'trash can', 'bench']) assert(STREET_LABELS.includes(label), label)
  for (const surface of ['road', 'sidewalk', 'grass', 'sky', 'facade']) assert(!STREET_LABELS.includes(surface), surface)
})

test('the street profile reaches the detector and the spatial prompt, and the two prompts differ only in their nouns', () => {
  assertEquals([...detectionLabels()], [...CORE_LABELS])
  assertEquals([...detectionLabels('street')], [...STREET_LABELS])
  assertEquals(JSON.parse(detectRequestBody(BYTES, 'street')).prompt, STREET_LABELS.join(', '))
  assertEquals(detectRequestBody(BYTES), detectRequestBody(BYTES, 'indoor'))
  const street = spatialDetectionPrompt('street')
  assertStringIncludes(street, 'Prefer one of: car, bicycle, bus')
  assertEquals(street.replace(STREET_LABELS.join(', '), CORE_LABELS.join(', ')), SPATIAL_DETECTION_PROMPT)
})

test('the detector: no profile sends the indoor prompt; the street profile sends the street prompt', async () => {
  const indoor = recordingFetch()
  await detectWithGroundingDino(BYTES, CONFIG, indoor.impl)
  assertEquals(JSON.parse(indoor.bodies[0]!).prompt, INDOOR_GROUNDING_PROMPT)
  const street = recordingFetch()
  await detectWithGroundingDino(BYTES, CONFIG, street.impl, 'street')
  assertEquals(JSON.parse(street.bodies[0]!).prompt, STREET_LABELS.join(', '))
})

test('the Ollama engine: no profile asks for the indoor spatial prompt; the street profile asks for the street one', async () => {
  const env: Record<string, string> = { INFERENCE_MODE: 'ollama', OLLAMA_HOST: 'http://ollama.test:11434', OLLAMA_MODEL: 'llava:7b' }
  const asked: Array<Record<string, any>> = []
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/api/tags')) return Response.json({ models: [{ name: 'llava:7b', details: {} }] })
    asked.push(JSON.parse(String(init?.body ?? '{}')))
    return Response.json({ response: '[]', eval_count: 2, done_reason: 'stop' })
  }) as typeof fetch
  const engine = new InferenceEngine({ env: (name) => env[name], fetch: fetchImpl })
  await engine.load()
  await engine.infer(IMAGE)
  await engine.infer(IMAGE, { profile: 'street' })
  assertEquals(asked.length, 2)
  assertEquals(asked[0]!.prompt, SPATIAL_DETECTION_PROMPT)
  assertEquals(asked[1]!.prompt, spatialDetectionPrompt('street'))
})

test('/infer leaves the profile unset by default', () => {
  const asked = inferRequestFrom('detect', undefined)
  assert(asked.ok)
  assertEquals('profile' in asked.request, false)
})

const OUTDOOR_SYNONYMS: Array<[string, string]> = [
  ['automobile', 'car'],
  ['traffic signal', 'traffic light'],
  ['garbage can', 'trash can'],
  ['waste bin', 'trash can'],
  ['garden bench', 'bench'],
  ['park bench', 'bench'],
]

test('outdoor synonyms fold onto their canonical name on the detector path, the Thing canon and the client copy', () => {
  for (const [from, to] of OUTDOOR_SYNONYMS) {
    assertEquals(normalizeDetections(oneBox(from))[0]?.label, to, `detector: ${from}`)
    assertEquals(mirror.normalizeDetections(oneBox(from))[0]?.label, to, `client copy: ${from}`)
    assertEquals(normalizeThingLabel(from), to, `Thing canon: ${from}`)
  }
})

test('an outdoor label with no known synonym comes back unchanged', () => {
  for (const label of ['street sweeper', 'mailbox', 'fire hydrant']) {
    assertEquals(normalizeDetections(oneBox(label))[0]?.label, label)
    assertEquals(normalizeThingLabel(label), label)
  }
})

test('the indoor folds still hold', () => {
  const folds: Array<[string, string]> = [
    ['couch', 'sofa'], ['loveseat', 'sofa'], ['television', 'tv'], ['armchair', 'chair'], ['office chair', 'chair'],
  ]
  for (const [from, to] of folds) assertEquals(normalizeDetections(oneBox(from))[0]?.label, to, from)
  assertEquals(normalizeThingLabel('settee'), 'sofa')
  assertEquals(normalizeThingLabel('television'), 'tv')
  assertEquals(normalizeDetections(oneBox('tv'))[0]?.label, 'tv')
})

test('the client copy (src/inference/prompt.ts) holds the same street list, nouns and spatial prompt as the server copy', () => {
  assertEquals([...mirror.STREET_LABELS], [...STREET_LABELS])
  assertEquals([...mirror.detectionLabels('street')], [...detectionLabels('street')])
  assertEquals(mirror.spatialDetectionPrompt('street'), spatialDetectionPrompt('street'))
  assertEquals(mirror.SPATIAL_DETECTION_PROMPT, SPATIAL_DETECTION_PROMPT)
})


test('six built-in vocabulary choices reach both detectors without changing compact output rules', () => {
  for (const profile of ['home', 'office', 'warehouse', 'restaurant', 'farm', 'street'] as const) {
    const parsed = inferRequestFrom('detect', null, profile)
    assert(parsed.ok)
    assertEquals(parsed.request.profile, profile)
    const labels = detectionLabels(profile)
    assert(labels.length > 0 && labels.length <= 40)
    assertEquals(new Set(labels).size, labels.length)
    assert(labels.every(word => /^[a-z]+( [a-z]+)*$/.test(word)))
    const joined = labels.join(', ')
    assert(joined.length <= 1000)
    assertEquals(groundingDinoPrompt(profile), joined)
    assertStringIncludes(ollamaDetectionPrompt(false, profile), joined)
    assertEquals(mirror.spatialDetectionPrompt(profile), spatialDetectionPrompt(profile))
    const compact = ollamaDetectionPrompt(true, profile)
    assert(compact.startsWith(ollamaDetectionPrompt(true)))
    if (profile !== 'home') assertStringIncludes(compact, joined)
  }
  assertEquals(ollamaDetectionPrompt(true, 'home'), ollamaDetectionPrompt(true))
  assertEquals(ollamaDetectionPrompt(true, 'indoor'), ollamaDetectionPrompt(true))
})

test('form data cannot set a provider, a prompt, or an inherited key', () => {
  for (const value of ['__proto__', 'constructor', 'toString', 'model-id', 'https://example.invalid', {}, ['farm']]) {
    assertEquals(inferRequestFrom('detect', null, value).ok, false)
  }
  assertEquals(inferRequestFrom('describe', 'item', 'street'), inferRequestFrom('describe', 'item'))
  assertEquals(inferRequestFrom(null, null, ''), inferRequestFrom(null, null))
})
