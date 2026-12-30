/** node --test tests/unit/server/nanodet.test.ts */
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { decodeNanoDet, loadPreviewDetector, previewDetections } from '../../../server/nanodet.ts'
import { frameDetections, NANODET_OBJECT_LABELS } from '../../../src/shared/quest-frame-tags.ts'

// Same sparse layer fixtures as Quest's NanoDetTest.kt. Zero distance logits put each edge 3.5 strides away.
function fixture() {
  const layers = new Map<number, Float32Array>()
  for (const side of [52, 26, 13]) {
    for (const channels of [80, 32]) {
      const length = side * side * channels
      layers.set(length, new Float32Array(length))
    }
  }
  function score(x: number, y: number, category: number, value: number, side = 52) {
    layers.get(side * side * 80)![(y * side + x) * 80 + category] = value
  }
  return { layers, score }
}

test('preview removes letterboxing in capture coordinates and ignores detections inside the padding', () => {
  const { layers, score } = fixture()
  score(25, 25, 56, 0.9)
  score(20, 0, 39, 0.8)
  const landscape = decodeNanoDet(1280, 640, layers)
  assert.equal(landscape.length, 1)
  assert.equal(landscape[0].label, 'chair')
  assert.deepEqual(landscape[0].bbox, [175.5 / 416, 71.5 / 208, 231.5 / 416, 127.5 / 208])
  const portrait = decodeNanoDet(640, 1280, layers)
  assert.deepEqual(portrait[0].bbox, [71.5 / 208, 175.5 / 416, 127.5 / 208, 231.5 / 416])
})

test('preview keeps only the best overlapping box per class and retains separate objects', () => {
  const { layers, score } = fixture()
  score(20, 20, 56, 0.6)
  score(21, 20, 56, 0.95)
  score(21, 21, 39, 0.8)
  score(43, 43, 56, 0.7)
  const tags = decodeNanoDet(416, 416, layers)
  assert.deepEqual(tags.map(t => t.label), ['chair', 'bottle', 'chair'])
  assert.deepEqual(tags.map(t => t.confidence), [0.95, 0.8, 0.7].map(Math.fround))
})

test('preview excludes people even with a runner-up and rejects bad scores, boxes and missing layers', () => {
  const { layers, score } = fixture()
  assert.equal(NANODET_OBJECT_LABELS.length, 79)
  assert.ok(!NANODET_OBJECT_LABELS.includes('person'))
  score(5, 5, 0, 0.98)
  score(5, 5, 56, 0.8)
  score(20, 20, 56, 0.38)
  score(30, 30, 39, NaN)
  score(40, 40, 39, 1.1)
  score(9, 9, 39, 0.9, 13)
  layers.get(13 * 13 * 32)![(9 * 13 + 9) * 32] = NaN
  assert.deepEqual(decodeNanoDet(416, 416, layers), [])
  layers.delete(13 * 13 * 32)
  assert.throws(() => decodeNanoDet(416, 416, layers), /output layout/)
})

test('preview combines scales, clips edges and keeps only the eight strongest objects', () => {
  const { layers, score } = fixture()
  score(0, 0, 56, 1, 13)
  score(25, 25, 39, 0.99, 26)
  for (let i = 0; i < 8; i++) score(3 + i * 6, 24, 41, 0.9 - i * 0.05)
  const tags = decodeNanoDet(416, 416, layers)
  assert.equal(tags.length, 8)
  assert.deepEqual(tags[0].bbox.slice(0, 2), [0, 0])
  assert.deepEqual(tags[1].bbox.slice(2), [1, 1])
  assert.equal(tags[7].confidence, Math.fround(0.65))
})

test('a mismatched model fails closed and concurrent loads recover after it is restored', async () => {
  const saved = process.env.SCAN_NANODET_PATH
  try {
    process.env.SCAN_NANODET_PATH = fileURLToPath(import.meta.url)
    const attempts = await Promise.allSettled([loadPreviewDetector(), loadPreviewDetector()])
    for (const attempt of attempts) {
      assert.equal(attempt.status, 'rejected')
      assert.match(attempt.reason.message, /bundled NanoDet/)
    }
    delete process.env.SCAN_NANODET_PATH
    await Promise.all([loadPreviewDetector(), loadPreviewDetector()])
    await assert.rejects(previewDetections(new Uint8Array([1, 2, 3])))
  } finally {
    if (saved === undefined) delete process.env.SCAN_NANODET_PATH
    else process.env.SCAN_NANODET_PATH = saved
  }
})

// NanoDet reads OpenCV's blue, green, red planes. A drawn banana is known by little but its yellow,
// so the packaged model finds it only when red and blue reach it the right way round.
test('preview gives the model red and blue in the order it was trained on', async () => {
  const { default: sharp } = await import('sharp')
  const bananas = (fill: string) => sharp(Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="416" height="416"><rect width="416" height="416" fill="#e6e6e6"/>'
    + [211.6, 250, 288.4].map(y => `<path d="M88 ${y - 60}Q208 ${y + 90} 328 ${y - 72}Q220 ${y + 30} 88 ${y - 60}Z"`
      + ` fill="${fill}" stroke="#555" stroke-width="2"/>`).join('')
    + '</svg>',
  )).png().toBuffer()
  const labels = async (fill: string) => (await previewDetections(await bananas(fill))).map(tag => tag.label)
  assert.ok((await labels('#f4d312')).includes('banana'), 'the yellow drawing reads as a banana')
  assert.ok(!(await labels('#12d3f4')).includes('banana'), 'with red and blue exchanged it does not')
})

test('CPU preview smoke benchmark uses only checked-in simulation photos and logs aggregate counts and timing', async t => {
  const dir = new URL('../../fixtures/simulation/', import.meta.url)
  const names = (await readdir(dir)).filter(name => name.endsWith('.jpg')).sort()
  assert.ok(names.length > 0)
  const photos = await Promise.all(names.map(name => readFile(new URL(name, dir))))
  await previewDetections(photos[0]) // Warm the session before timing.
  const times: number[] = []
  let count = 0
  for (const photo of photos) {
    const start = performance.now()
    const result = await previewDetections(photo)
    times.push(performance.now() - start)
    assert.ok(result.length <= 8)
    assert.equal(frameDetections(result).length, result.length)
    count += result.length
  }
  assert.ok(count > 0, 'Expected at least one detection across the public fixtures')
  times.sort((a, b) => a - b)
  const ms = (p: number) => times[Math.ceil(p * times.length) - 1].toFixed(1)
  t.diagnostic(`frames=${times.length} detections=${count} median_ms=${ms(0.5)} p95_ms=${ms(0.95)}`)
})
