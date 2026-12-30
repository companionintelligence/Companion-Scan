import test from 'node:test'
import assert from 'node:assert/strict'
import type { ScenePlane } from '../../../src/world/types.ts'
import { asDocument, FakeDocument } from '../../support/fake-dom.ts'
import { drawFinishPreview, localPreview } from '../../../src/ui/fp/finish-preview.ts'
import { PointCloud } from '../../../src/scene/pointcloud.ts'
import { LidarCloud } from '../../../src/scene/lidar-cloud.ts'
import { PAGE_QUEUE_RETRY_MS, schedulePageQueue } from '../../../src/page-upload-queue.ts'

const plane = (epoch: number): ScenePlane => ({
  epoch, semanticLabel: 'floor', rawSemanticLabel: null, orientation: 'horizontal',
  outline: [[0, 0, 0], [1, 0, 0], [0, 0, 1]], areaM2: 0.5, polygon: [[0, 0], [1, 0], [0, 1]],
  id: 'floor', source: 'webxr', pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
})
const input = {
  epoch: 2, features: new Float32Array(), depth: new Float32Array(),
  poses: [1, 2, 2].map(epoch => ({ epoch, position: { x: epoch, y: 1, z: 0 } })),
}

test('a tracking path or old plane alone never becomes a 3D room', () => {
  assert.equal(localPreview(input), null)
  assert.equal(localPreview({ ...input, planes: [plane(1), { ...plane(2), areaM2: NaN }] }), null)
  const floor = plane(2)
  const preview = localPreview({ ...input, planes: [plane(1), floor] })!
  floor.outline[0][0] = 11
  assert.deepEqual(preview.planes, [{ kind: 'floor', outline: plane(2).outline }])
  assert.deepEqual(preview.trail, [[2, 1, 0], [2, 1, 0]])
})

test('the local preview samples one epoch without mutating the cloud or copying other epochs', () => {
  const cloud = new PointCloud()
  cloud.add([{ x: -22, y: 0, z: 0 }], 1)
  cloud.add(Array.from({ length: 9000 }, (_, x) => ({ x: x / 10, y: 1, z: 0 })), 2)
  const sample = cloud.previewPositions(2)
  assert.equal(sample.length, 3072 * 3)
  assert.equal(sample[0], 0)
  assert.equal(sample.at(-3), Math.fround(899.9))
  assert.equal(cloud.previewPositions(3).length, 0)
  sample[0] = -22
  assert.equal(cloud.previewPositions(2)[0], 0)
  assert.equal(localPreview({ ...input, features: sample })!.depth, false)
})

test('LiDAR is preferred over feature points when sufficiently sampled, and a reset keeps their epochs separate', () => {
  const cloud = new LidarCloud()
  const xyz = new Float32Array(Array.from({ length: 6000 }, (_, i) => [i * .04, 1, 2]).flat())
  cloud.add({ xyz, rgb: new Uint8Array(xyz.length), confidence: new Uint8Array(xyz.length / 3).fill(2) }, 2)
  const depth = cloud.previewPositions(2)
  assert.equal(depth.length, 3072 * 3)
  assert.equal(depth.at(-3), xyz.at(-3))
  assert.equal(cloud.previewPositions(1).length, 0)
  assert.equal(localPreview({ ...input, features: xyz.slice(0, 90), depth })!.depth, true)
  cloud.clear()
  assert.equal(cloud.previewPositions(2).length, 0)
  assert.equal(depth[1], 1)
})

test('a return from a suspended shell catches up once without rapid retries from tab switches', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const page = Object.assign(new EventTarget(), { visibilityState: 'hidden' as DocumentVisibilityState })
  let clock = 0, passes = 0
  schedulePageQueue(page, () => passes++, () => clock)
  assert.equal(passes, 1)
  clock += 3 * PAGE_QUEUE_RETRY_MS
  const wake = () => page.dispatchEvent(new Event('visibilitychange'))
  wake()
  assert.equal(passes, 1)
  page.visibilityState = 'visible'
  wake()
  wake()
  assert.equal(passes, 2)
  t.mock.timers.tick(PAGE_QUEUE_RETRY_MS - 1)
  assert.equal(passes, 2)
  t.mock.timers.tick(1)
  assert.equal(passes, 3)
})

test('the original coverage map remains usable without canvas and after switching the preview twice', () => {
  const fake = new FakeDocument()
  const doc = asDocument(fake)
  const into = doc.createElement('div')
  const map = doc.createElement('div')
  map.hidden = false
  into.append(map)
  const surface = { ...input, planes: [plane(2)] }
  drawFinishPreview(doc, into, map, surface)
  assert.equal(map.hidden, false)
  assert.equal(into.querySelector('canvas'), null)

  const make = fake.createElement.bind(fake)
  const lines: number[] = []
  const ctx = {
    clearRect() { lines.length = 0 },
    lineTo(x: number, y: number) { lines.push(x, y) },
    beginPath() {}, closePath() {}, fill() {}, stroke() {}, arc() {},
  }
  fake.createElement = tag => tag === 'canvas' ? Object.assign(make(tag), { getContext: () => ctx }) : make(tag)
  drawFinishPreview(doc, into, map, surface)
  assert.equal(map.hidden, true)
  assert.match(into.querySelector('canvas')!.getAttribute('aria-label')!, /Latest segment.*1 plane.*camera path/)
  const [turn, toggle] = into.querySelectorAll('button')
  const original = lines.slice()
  assert.ok(original.length)
  turn.click()
  assert.notDeepEqual(lines, original)
  toggle.click()
  assert.equal(map.hidden, false)
  assert.equal(turn.hidden, true)
  assert.equal(toggle.textContent, '3D')
  toggle.click()
  assert.equal(map.hidden, true)
  assert.equal(turn.hidden, false)
  assert.equal(toggle.textContent, 'Map')
})
