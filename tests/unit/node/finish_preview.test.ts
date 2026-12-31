import test from 'node:test'
import assert from 'node:assert/strict'
import type { ScenePlane } from '../../../src/world/types.ts'
import { asDocument, FakeDocument } from '../../support/fake-dom.ts'
import { drawFinishPreview, finishMap, localPreview, showFinishMap } from '../../../src/ui/fp/finish-preview.ts'
import { drawFootprint, type FootprintRoom } from '../../../src/ui/fp/footprint.ts'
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
  const room: FootprintRoom = { name: '', cols: 4, rows: 2, tiles: Array(8).fill('seen') }
  const turnable = finishMap(doc, room, { preset: 'hero' })
  const map = turnable.element
  showFinishMap(doc, into, turnable)
  const surface = { ...input, planes: [plane(2)] }
  assert.equal(drawFinishPreview(doc, into, turnable, surface), false)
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
  assert.equal(drawFinishPreview(doc, into, turnable, surface), true)
  assert.equal(map.hidden, true)
  assert.match(into.querySelector('canvas')!.getAttribute('aria-label')!, /Latest segment.*1 plane.*camera path/)
  const [turn, toggle] = into.querySelectorAll('button')
  const original = lines.slice()
  assert.ok(original.length)
  turn.click()
  assert.notDeepEqual(lines, original)
  toggle.click()
  assert.equal(map.hidden, false)
  assert.equal(toggle.textContent, '3D')
  assert.equal(turn.getAttribute('aria-label'), 'Turn map')
  const still = lines.slice()
  const flat = map.children[0]
  turn.click()
  assert.notEqual(map.children[0], flat, 'the map is drawn again, turned')
  assert.deepEqual(lines, still, 'and the 3D stays as it was left')
  toggle.click()
  assert.equal(map.hidden, true)
  assert.equal(turn.getAttribute('aria-label'), 'Turn preview')
  assert.equal(toggle.textContent, 'Map')
})

test('a turned plan fits its frame at every angle, with its dots, names and bar inside it and upright', () => {
  const doc = asDocument(new FakeDocument())
  const room: FootprintRoom = {
    name: '', cols: 12, rows: 4, tiles: Array(48).fill('seen'), path: [[1, 1], [11, 3]],
    things: [{ id: 'a', name: 'Lamp', x: 0.5, y: 0.5, size: 1 }, { id: 'b', name: 'Bed', x: 11.5, y: 3.5, size: 4 }],
  }
  const at = (svg: Element, name: string) => [...svg.querySelectorAll(name)].map((el) => (key: string) => Number(el.getAttribute(key)))
  for (let turn = 0; turn <= 360; turn += 15) {
    const { svg, info } = drawFootprint(doc, room, { preset: 'hero', turn, measure: (text) => text.length * 7 })
    const wide = Number(svg.getAttribute('width')), high = Number(svg.getAttribute('height'))
    assert.equal(high, 200)
    const around = turn * Math.PI / 180
    assert.ok(info.tile * (12 * Math.abs(Math.sin(around)) + 4 * Math.abs(Math.cos(around))) <= high, `${turn}: tall`)
    assert.ok(info.tile * (12 * Math.abs(Math.cos(around)) + 4 * Math.abs(Math.sin(around))) <= wide, `${turn}: wide`)
    const plates = at(svg, '.fp-plate')
    assert.equal(info.names.length, 2, `${turn}: both named`)
    for (const plate of plates) assert.ok(plate('x') >= 0 && plate('y') >= 0 && plate('x') + plate('width') <= wide && plate('y') + plate('height') <= high, `${turn}: a name is cut off`)
    assert.equal(svg.querySelectorAll('.fp-turned .fp-labels').length, 0)
  }
  // Half a turn swaps the two ends. A whole one is the plan as it was.
  const dots = (turn: number) => at(drawFootprint(doc, room, { preset: 'hero', scale: false, intTile: false, turn, measure: () => 20 }).svg, '.fp-dot').map((dot) => [dot('cx'), dot('cy')])
  const [a, b] = dots(0), [c, d] = dots(180)
  assert.ok(Math.hypot(a[0] - d[0], a[1] - d[1]) < 1 && Math.hypot(b[0] - c[0], b[1] - c[1]) < 1)
})
