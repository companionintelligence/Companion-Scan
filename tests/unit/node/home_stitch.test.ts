import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { createHomeStitch, type HomeStep } from '../../../src/capture/home-stitch.ts'
import { homeDoorCandidates } from '../../../src/capture/home-door.ts'
import { refine, transform } from '../../../src/capture/home-graph.ts'
import type { ScenePlane } from '../../../src/world/types.ts'

const pose = (x: number, y: number, z: number) => ({
  position: { x, y, z },
  rotation: { x: 0, y: 1, z: 0, w: 0 },
})
function plane(id: string, semanticLabel: string, outline: ScenePlane['outline']): ScenePlane {
  return {
    id,
    semanticLabel,
    outline,
    orientation: semanticLabel === 'floor' ? 'horizontal' : 'vertical',
    pose: pose(0, 0, 0),
    polygon: [],
    areaM2: 1,
    source: 'arkit',
    rawSemanticLabel: null,
    epoch: 1,
  }
}
const vertical = (id: string, label: string, left: number, right: number, z = 0, base = 0) =>
  plane(id, label, [
    [left, base, z],
    [right, base, z],
    [right, base + 2, z],
    [left, base + 2, z],
  ])
const floor = plane('floor', 'floor', [
  [-4, 0, -4],
  [4, 0, -4],
  [4, 0, 4],
  [-4, 0, 4],
])
const door = vertical('door', 'door', -0.5, 0.5)
const tick = (room: number, z: number, i: number, extra: Partial<HomeStep> = {}): HomeStep => ({
  pose: pose(0, 1.5, z),
  epoch: 1,
  room,
  planes: [floor, door],
  timestampMs: i * 750,
  ...extra,
})

test('two-sided crossing joins visits, backtracking reuses the first room ID without claiming a photo loop', () => {
  const home = createHomeStitch()
  home.push(tick(1, 0.7, 0))
  home.push(tick(1, 0.1, 1))
  const crossing = home.push(tick(2, -0.7, 2, { doorId: door.id }))
  assert.deepEqual(crossing.doors, [{ from: 1, to: 2, widthM: 1, x: 0, z: 0 }])
  const saved = home.snapshot(1)
  assert.deepEqual(saved?.doors, crossing.doors)
  assert.equal(home.snapshot(2), undefined)
  crossing.rooms[0].visits.push(100)
  home.push(tick(2, -1, 3))
  home.push(tick(2, -0.6, 4))
  const back = home.push(tick(3, 0.7, 5, { doorId: door.id }))
  assert.equal(back.loops, 0)
  assert.equal(back.pending, 0)
  assert.equal(back.doors.length, 1)
  assert.deepEqual(back.rooms, [
    { id: 1, visits: [1, 3] },
    { id: 2, visits: [2] },
  ])
  home.push(tick(4, -0.6, 6))
  assert.equal(home.report().pending, 1)
  assert.equal(home.report().doors.length, 1)
  home.reset()
  assert.equal(home.report().rooms.length, 0)
  assert.deepEqual(saved?.rooms.map(r => r.visits), [[1], [2]])
  assert.equal(home.snapshot(1), undefined)
})

test('two measured wall ends, including rotated walls, support a tracked transition without a named door', () => {
  const planes = [floor, vertical('left', 'wall', -3, -0.45), vertical('right', 'wall', 0.45, 3)]
  for (const p of planes.slice(1)) p.outline = p.outline.map(([x, y, z]) => [z, y, x])
  const doors = homeDoorCandidates(planes, 1)
  assert.equal(doors.length, 1)
  assert.ok(Math.abs(doors[0].widthM - 0.9) < 0.001)
  const home = createHomeStitch()
  home.push(tick(1, 0, 0, { planes, pose: pose(0.5, 1.5, 0) }))
  const report = home.push(tick(2, 0, 1, { planes, pose: pose(-0.5, 1.5, 0), doorId: doors[0].id }))
  assert.equal(report.doors.length, 1)
  assert.equal(homeDoorCandidates([planes[1], vertical('other', 'wall', 0.45, 3)], 1).length, 0)
})

test('a crossing label, or floor on the near side alone, cannot override missing or contradictory measurements', () => {
  const near = plane('near', 'floor', [
    [-3, 0, 0],
    [3, 0, 0],
    [3, 0, 3],
    [-3, 0, 3],
  ])
  for (const extra of [
    { planes: [near, door] },
    { planes: [door] },
    { planes: [floor, { ...door, confidence: 'low' as const }] },
    { planes: [floor, { ...door, semanticLabel: 'window' }] },
    { planes: [floor, vertical('door', 'door', -0.5, 0.5, 0, 0.2)] },
    { planes: [floor, door, vertical('barrier', 'wall', -2, 2, -0.25)] },
    { planes: [floor, door, door] },
    { planes: [floor, vertical('door', 'door', -0.5, 0.5, 0.2)] },
    { points: [{ x: 0.15, y: 0.27, z: -0.15 }] },
    { pose: pose(0.69, 1.5, -0.5) },
    { pose: pose(0, 1.5, 0.55) },
    { timestampMs: 2300 },
  ]) {
    const home = createHomeStitch()
    home.push(tick(1, 0.6, 0))
    const report = home.push(tick(2, -0.6, 1, { doorId: door.id, ...extra }))
    assert.equal(report.doors.length, 0)
    assert.equal(report.pending, 1)
    assert.equal(report.rooms.length, 2)
  }
})

test('epochs, gaps and a new walk discard room IDs and prevent jumps through retained planes', () => {
  for (const extra of [{ epoch: 2 }, { timestampMs: 9000 }, { timestampMs: 0 }]) {
    const home = createHomeStitch()
    home.push(tick(1, 0.6, 0))
    assert.equal(home.push(tick(2, -0.6, 1, { doorId: door.id, ...extra })).doors.length, 0)
    assert.equal(home.report().rooms.length, 1)
    assert.equal(homeDoorCandidates([door], 2).length, 0)
  }
})

test('joint fit distributes loop error over seams, locks first segment and refuses inconsistent links', () => {
  const visits = new Map([1, 2, 3].map((i) => [i, { x: 0, z: 0 }]))
  const link = (from: number, to: number, dx: number) => ({
    from,
    to,
    pairs: [-1, 1].map((x) => ({ a: { x, z: 0 }, b: { x: x + dx, z: 0 } })),
  })
  const edges = [link(1, 2, 0), link(2, 3, 0)]
  const result = refine(visits, [...edges, link(1, 3, 0.09)])!
  assert.equal(result.get(1)!.x, 0)
  assert.ok(result.get(2)!.x < -0.02 && result.get(2)!.x > -0.04)
  assert.ok(result.get(3)!.x < -0.05)
  assert.ok(transform({ x: 1.09, z: 0 }, result.get(3)!).x < 1.05)
  assert.equal(refine(visits, [...edges, link(1, 3, 1.5)]), null)
})

const wall = {
  ...vertical('back', 'wall', -3, 3, 2.7),
  pose: { position: { x: 0, y: 1.5, z: 2.7 }, rotation: { x: Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 } },
  polygon: [
    [-3, -1.5],
    [3, -1.5],
    [3, 1.5],
    [-3, 1.5],
  ] as [number, number][],
}
const width = 192,
  height = 144
async function fixture(seed: number) {
  const raw = Buffer.alloc(width * height)
  for (let i = 0; i < raw.length; i++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    raw[i] = seed >>> 24
  }
  const bytes = await sharp(raw, { raw: { width, height, channels: 1 } })
    .jpeg({ quality: 90 })
    .toBuffer()
  return new Blob([Uint8Array.from(bytes)], { type: 'image/jpeg' })
}

// Use a real JPEG codec for both sides of the browser API, no fixtures from a walk.
test('two different JPEG views close a loop through either doorway. Duplicate photos and unsupported evidence stay unconfirmed', async (t) => {
  const globals = globalThis as unknown as Record<string, unknown>
  const oldBitmap = globals.createImageBitmap,
    oldCanvas = globals.OffscreenCanvas
  t.after(() => {
    globals.createImageBitmap = oldBitmap
    globals.OffscreenCanvas = oldCanvas
  })
  globals.createImageBitmap = async (blob: Blob) => ({
    width,
    height,
    close() {},
    data: await sharp(Buffer.from(await blob.arrayBuffer()))
      .ensureAlpha()
      .raw()
      .toBuffer(),
  })
  globals.OffscreenCanvas = class {
    image: unknown
    getContext() {
      return this
    }
    drawImage(image: unknown) {
      this.image = image
    }
    getImageData() {
      return this.image
    }
  }
  const files = await Promise.all([fixture(221), fixture(305), fixture(998)])
  for (const mode of [
    'same',
    'new-door',
    'other',
    'changed-run',
    'duplicate',
    'no-wall',
    'changed-epoch',
    'stale',
    'reset',
    'uncalibrated',
  ]) {
    const home = createHomeStitch()
    const extraDoor = vertical('door-b', 'door', 0.7, 1.7)
    const planes = mode === 'no-wall' ? [floor, door] : [floor, door, wall, extraDoor]
    let i = 0
    const observe = async (room: number, x: number, n: number) => {
      const p = pose(x, 1.5, 0.7)
      home.push(tick(room, 0.7, i++, { planes, pose: p }))
      const read = home.photo(
        {
          pose: p,
          epoch: mode === 'changed-epoch' ? 2 : 1,
          scaleMode: 'native-metric',
          arRunId: mode === 'changed-run' && room === 3 ? 'other' : 'run',
          capturedAt: mode === 'stale' ? 1 : Date.now(),
          intrinsics: {
            width,
            height,
            fx: mode === 'uncalibrated' ? undefined : 146,
            fy: 146,
            cx: 96,
            cy: 72,
            fovYDeg: 52,
          },
        },
        files[mode === 'duplicate' ? 0 : n],
      )
      if (mode === 'reset' && room === 3) home.reset()
      await read
    }
    await observe(1, -0.18, 0)
    await observe(1, 0.18, 1)
    home.push(tick(2, -0.65, i++, { planes, doorId: door.id }))
    const alternate = mode === 'new-door'
    const abscissa = alternate ? 1.2 : 0
    home.push(tick(2, -0.65, i++, { planes, pose: pose(abscissa, 1.5, -0.65) }))
    home.push(
      tick(3, 0.65, i++, {
        planes,
        pose: pose(abscissa, 1.5, 0.65),
        doorId: alternate ? extraDoor.id : door.id,
      }),
    )
    if (alternate) assert.equal(home.report().rooms.length, 3)
    await observe(3, -0.14, 0)
    assert.equal(home.report().loops, 0)
    await observe(3, 0.22, mode === 'other' ? 2 : 1)
    const report = home.report()
    if (mode === 'same' || alternate) {
      assert.equal(report.rooms.length, 2)
      assert.deepEqual(report.rooms[0].visits, [1, 3])
      assert.equal(report.loops, 1)
      assert.ok(Math.abs(transform({ x: 0.04, z: 2.7 }, report.corrections[2]).x) < 0.01)
      assert.equal(report.trails[2].id, 1)
      assert.doesNotMatch(JSON.stringify(report), /patch|feature|camera|run|jpeg/i)
    } else assert.equal(report.loops, 0, mode)
  }
})
