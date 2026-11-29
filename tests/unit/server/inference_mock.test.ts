/**
 * Unit tests for the mock engine's derived fields.
 *
 * Both of these exist because a constant reached a committed product screenshot:
 * the review panel showed "sofa 95% / tv 95% / table 95%", three identical
 * numbers that told the reader the confidence column was decorative.
 *
 *   node --test inference_mock.test.ts
 */
import { assert, assertAlmostEquals, assertEquals, assertRejects } from './assert.ts'
import { blobConfidence, DescribeUnsupportedError, describeMockBlob, InferenceEngine, mockAttributes } from '../../../server/inference.ts'
import { normalizeFacts } from '../../../src/shared/object-facts.ts'
import { REPO_ROOT } from '../../../server/repo-root.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

test('blobConfidence: a solidly filled box scores near the ceiling', () => {
  // 4x4 cells, all 16 matched → fill 1.0
  assertAlmostEquals(blobConfidence(16, 0, 0, 3, 3), 0.96, 1e-9)
})

test('blobConfidence: a ragged silhouette scores lower but not zero', () => {
  // 4x4 cells, half matched → fill 0.5
  assertAlmostEquals(blobConfidence(8, 0, 0, 3, 3), 0.78, 1e-9)
  // Nothing matched still floors at the base, never 0 %.
  assertAlmostEquals(blobConfidence(0, 0, 0, 3, 3), 0.61, 1e-9)
})

test('blobConfidence: two differently shaped blobs do not report the same number', () => {
  const solid = blobConfidence(16, 0, 0, 3, 3)
  const ragged = blobConfidence(9, 0, 0, 3, 3)
  assertEquals(solid === ragged, false)
})

test('blobConfidence: rounds to two places so Math.round(c * 100) is stable', () => {
  for (let count = 0; count <= 16; count++) {
    const c = blobConfidence(count, 0, 0, 3, 3)
    assertEquals(Number.isInteger(Math.round(c * 100)), true)
    assertEquals(c, Math.round(c * 100) / 100)
  }
})

test('blobConfidence: a degenerate box does not divide by zero', () => {
  assertEquals(Number.isFinite(blobConfidence(0, 2, 2, 2, 2)), true)
})

test('describeMockBlob: still a human phrase, not a sample count', () => {
  const phrase = describeMockBlob('sofa', [0.3, 0.4, 0.7, 0.75])
  assertEquals(phrase.includes('sample'), false)
  assertEquals(phrase.includes('mock'), false)
  assertEquals(phrase.endsWith('centre of frame'), true)
})

// ── Attributes (0.2.2) ───────────────────────────────────────────────────────

test('mockAttributes: the five the vision prompt asks for, from the palette entry and the label\'s fixed facts', () => {
  assertEquals(mockAttributes('sofa'), {
    name: 'orange sofa', colors: ['orange'], materials: ['fabric', 'wood'], dimensions: '200 x 90 x 85 cm', mass: '45 kg',
  })
  // And they read as Memory's facts: units Memory takes, nothing refused.
  const { facts, problems } = normalizeFacts(mockAttributes('tv'))
  assertEquals(problems, [])
  assertEquals([facts.lengthMm, facts.widthMm, facts.heightMm, facts.massG], [1200, 80, 700, 15000])
  assertEquals(facts.colors, ['teal'])
})

test('mockAttributes: a describe request gets the colour as hex, a category, a condition and a value too', () => {
  const full = mockAttributes('sofa', true)
  assertEquals(full.colorHex, '#ff6d00')
  assertEquals(full.category, 'furniture')
  assertEquals(full.condition, 'good')
  assertEquals(full.estimatedValue, '600 USD')
  assertEquals(normalizeFacts(full).problems, [])
})

test('mockAttributes: a label with no palette entry gets only its name', () => {
  assertEquals(mockAttributes('mug'), { name: 'mug' })
})

const ROOM_JPG = new URL('public/test-fixtures/room.jpg', REPO_ROOT)

async function mockEngine(): Promise<InferenceEngine> {
  const engine = new InferenceEngine({ env: (name) => (name === 'INFERENCE_MODE' ? 'mock' : undefined) })
  await engine.load()
  return engine
}

test('the mock engine gives every detection its attributes, the same on every run', async () => {
  const engine = await mockEngine()
  const image = new Uint8Array(await fs.readFile(ROOM_JPG))
  const first = await engine.infer(image)
  const second = await engine.infer(image, { mode: 'detect' })
  assertEquals(first.map((d) => d.label).sort(), ['sofa', 'table', 'tv'])
  for (const det of first) assertEquals(det.attributes, mockAttributes(det.label))
  assertEquals(second, first)
})

test('the mock engine describes the blob the label names, else the largest, as one detection covering the image', async () => {
  const engine = await mockEngine()
  const image = new Uint8Array(await fs.readFile(ROOM_JPG))
  const [tv] = await engine.infer(image, { mode: 'describe', label: 'My big TV' })
  assert(tv)
  assertEquals(tv.label, 'tv')
  assertEquals(tv.bbox, [0, 0, 1, 1])
  assertEquals(tv.attributes, mockAttributes('tv', true))
  const largest = await engine.infer(image, { mode: 'describe' })
  assertEquals(largest.length, 1)
  const detections = await engine.infer(image)
  assertEquals(largest[0]!.label, detections[0]!.label, 'no label: the largest blob, which detect lists first')
})

test('an engine that only finds boxes refuses to describe, with a reason /infer answers 501 with', async () => {
  const gdino = new InferenceEngine({
    env: (name) => ({ INFERENCE_MODE: 'grounding-dino', GDINO_URL: 'http://127.0.0.1:9' } as Record<string, string>)[name],
  })
  const error = await assertRejects(() => gdino.infer(new Uint8Array(16), { mode: 'describe', label: 'chair' }), DescribeUnsupportedError)
  assertEquals(error.engineMode, 'grounding-dino')
  assert(error.message.includes('INFERENCE_MODE=ollama'))
})
