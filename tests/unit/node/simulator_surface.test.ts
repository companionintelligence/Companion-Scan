import test from 'node:test'
import assert from 'node:assert/strict'
import { Vector3 } from 'three'
import {
  nativeFaces,
  raster,
  depthBuffer,
  colourFromPoints,
  project,
  projectViews,
  minIncidence,
  finish,
  orientPatches,
  side,
} from '../../../scripts/lib/simulator-surface.mjs'

const camera = {
  cx: 4,
  cy: 4,
  w: 8,
  h: 8,
  fx: 4,
  fy: 4,
  transform: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  position: [0, 0, 0],
}
const mesh = { vertices: 3, indices: 3, rotation: [0, 0, 0, 1], origin: [0, 0, -1] }
function triangle() {
  const b = Buffer.alloc(48)
  ;[-1, -1, -1, 1, -1, -1, 0, 1, -1].forEach((v, i) => b.writeFloatLE(v, i * 4))
  ;[0, 1, 2].forEach((v, i) => b.writeUInt32LE(v, 36 + i * 4))
  return b
}

test('native mesh positions use the original anchor frame, with no unit scaling', () => {
  const [f] = nativeFaces(mesh, triangle())
  assert.equal(f.area, 2)
  assert.equal(f.a.z, -2)
  assert.equal(f.normal.z, 1)
  assert.equal(f.start, 1)
  assert.equal(f.height * f.width, 4)
})
test('discard short or invalid vertex data before drawing or reading out of bounds', () => {
  const b = triangle()
  assert.throws(() => nativeFaces(mesh, b.subarray(4)), /length/)
  b.writeUInt32LE(3, 36)
  assert.throws(() => nativeFaces(mesh, b), /index/)
  b.writeFloatLE(NaN, 0)
  assert.throws(() => nativeFaces(mesh, b), /position/)
})
test('depth uses reciprocal interpolation, nearest surface wins in either order', () => {
  const buf = new Float32Array(16).fill(Infinity)
  const draw = (a, b, c) =>
    raster(buf, 4, 4, { x: 0, y: 0, z: a }, { x: 4, y: 0, z: b }, { x: 0, y: 4, z: c })
  draw(4, 4, 4)
  draw(1, 2, 2)
  assert.ok(Math.abs(buf[0] - 1 / 0.875) < 1e-6)
  draw(4, 4, 4)
  assert.ok(Math.abs(buf[0] - 1 / 0.875) < 1e-6)
  assert.equal(buf[15], Infinity)
})
test('near-plane crossing does not remove an occluder', () => {
  const [face] = nativeFaces(mesh, triangle())
  const count = () => depthBuffer([face], camera).filter(Number.isFinite).length
  assert.ok(count() > 0)
  face.b.z = 0.5
  assert.ok(count() > 0)
  face.a.z = 0.5
  face.c.z = 0.5
  assert.equal(count(), 0)
})
test('the incidence cutoff applies per texel and occluded samples retain no direct colour', () => {
  const [f] = nativeFaces(mesh, triangle())
  f.rows = [[0, 1]]
  const s = {
    pos: new Float32Array([0, 0, -2, 0, 0, -3]),
    rgb: Buffer.alloc(6),
    score: new Float32Array(2),
    source: new Uint16Array(2),
  }
  const photo = Buffer.alloc(8 * 8 * 3, 180)
  const run = (angle: number) => {
    f.normal.set(Math.sqrt(1 - angle * angle), 0, angle)
    project([f], s, camera, photo, 3)
  }
  run(minIncidence - 0.01)
  assert.deepEqual([...s.source], [0, 0])
  run(minIncidence + 0.01)
  assert.deepEqual([...s.source], [4, 0])
  assert.deepEqual([...s.rgb], [180, 180, 180, 0, 0, 0])
})

test('a balanced projection beats a closer stretched or under-resolved crop without losing a lone view', () => {
  const [f] = nativeFaces(mesh, triangle())
  f.rows = [[0, 0]]
  const candidate = Buffer.alloc(8 * 8 * 3, 120)
  const balanced = Buffer.alloc(8 * 8 * 3, 240)
  for (const lens of [
    { fx: 6, fy: 2 },
    { fx: 1, fy: 1 },
  ]) {
    const s = { ...samples([0, 0, -2]), scale: 2 }
    const nearer = { ...camera, ...lens, position: [0, 0, -0.75] }
    project([f], s, nearer, candidate, 0)
    assert.equal(s.source[0], 1)
    assert.equal(s.rgb[0], 120)
    project([f], s, camera, balanced, 1)
    assert.equal(s.source[0], 2)
    assert.equal(s.rgb[0], 240)
    project([f], s, nearer, candidate, 0)
    assert.equal(s.source[0], 2)
  }
})
test('NeRF colour estimates stay local, respect sRGB and never fill unsupported geometry', () => {
  const estimate = colourFromPoints(new Float32Array([0, 0, 0]), new Uint8Array([255, 128, 0, 255]))
  const pos = new Float32Array([0, 0, 0.02, 0, 0, 0.17]),
    rgb = Buffer.alloc(6),
    normal = new Vector3(0, 0, 1)
  assert.equal(estimate(pos, 0, rgb, normal), true)
  assert.equal(estimate(pos, 3, rgb, normal), false)
  assert.deepEqual([...rgb], [255, 188, 0, 0, 0, 0])
  assert.throws(() => colourFromPoints(new Float32Array([0, 0, 0]), new Uint8Array(3)), /field/)
})

function samples(values: number[]) {
  const n = values.length / 3
  return {
    pos: new Float32Array(values),
    rgb: Buffer.alloc(3 * n),
    source: new Uint16Array(n),
    score: new Float32Array(n),
    runner: new Uint32Array(n),
    runnerSource: new Uint16Array(n),
  }
}

test('thin occluders cannot donate any bilinear taps, even one centimetre in front', () => {
  const [f] = nativeFaces(mesh, triangle())
  f.rows = [[0, 1]]
  const [edge] = nativeFaces(mesh, triangle())
  edge.a.set(-0.4, 0.1, -1.99)
  edge.b.set(-0.1, 0.1, -1.99)
  edge.c.set(-0.25, 0.4, -1.99)
  edge.rows = []
  const photo = Buffer.alloc(8 * 8 * 3, 100)
  photo[3 * (3 * 8 + 3)] = 255
  const s = samples([0, 0, -2, 0, 0, -2.01])
  project([f, edge], s, camera, photo, 0)
  assert.deepEqual([...s.source], [1, 0])
  assert.deepEqual([...s.rgb], [100, 100, 100, 0, 0, 0])
})

test('a sloping surface projects from its world position with depth at each pixel centre', () => {
  const bytes = triangle()
  bytes.writeFloatLE(-1.8, 8)
  bytes.writeFloatLE(-0.2, 20)
  const [f] = nativeFaces(mesh, bytes)
  f.rows = [[0, 0]]
  const photo = Buffer.alloc(8 * 8 * 3)
  for (let i = 0; i < 64; i++) {
    photo[3 * i] = 20 * (i % 8)
    photo[3 * i + 1] = 20 * Math.floor(i / 8)
  }
  const s = samples([0.1, -0.12, -1.92])
  project([f], s, camera, photo, 0)
  assert.deepEqual([...s.rgb], [74, 75, 0])
})

test('surface estimates require near-plane support beyond a small neighbourhood', () => {
  const singleton = colourFromPoints(new Float32Array([0, 0, 0]), new Uint8Array([255, 255, 255, 255]))
  const p = new Float32Array([0, 0, 0.06, 0.1, 0, 0])
  const normal = new Vector3(0, 0, 1)
  const rgb = Buffer.alloc(6)
  assert.equal(singleton(p, 0, rgb, normal), false)
  assert.equal(singleton(p, 3, rgb, normal), false)
  const dense = colourFromPoints(
    new Float32Array([0, 0, 0, 0.01, 0, 0, 0, 0.01, 0]),
    new Uint8Array(12).fill(255),
  )
  assert.equal(dense(p, 3, rgb, normal), true)
  assert.deepEqual([...rgb], [0, 0, 0, 255, 255, 255])
})

test('surface patch votes stabilize adjacent faces without crossing creases or separate shells', () => {
  const z = new Vector3(0, 0, 1)
  const base = { normal: z, area: 1, coverage: 1, reverse: false }
  const faces = [
    { ...base, ids: [0, 1, 2] },
    { ...base, ids: [1, 2, 3], area: 0.1, normal: z.clone().negate() },
    { ...base, ids: [3, 2, 4], normal: new Vector3(1, 0, 0), reverse: true },
    { ...base, ids: [5, 6, 7], reverse: true },
  ]
  assert.equal(orientPatches(faces), 1)
  assert.deepEqual(
    faces.map((f) => f.reverse),
    [false, true, true, true],
  )
})

test('near-tied cameras blend compatible colours only, and interior interpolation never counts as a photo', () => {
  function run(estimates: boolean, contrast = false, derived = false) {
    const [f] = nativeFaces(mesh, triangle())
    const k = 2 * side + 2
    f.tile = { x: 2, y: 2, w: 3, h: 1 }
    f.rows = [[k, k + 2]]
    const s = { ...samples(Array(5 * side * 3).fill(0)), scale: 100 }
    s.pos[3 * k] = -0.02
    s.pos[3 * (k + 2)] = 0.02
    s.source[k] = s.source[k + 2] = 1
    s.rgb.fill(80, 3 * k, 3 * (k + 1))
    s.rgb.fill(contrast ? 220 : 100, 3 * (k + 2), 3 * (k + 3))
    s.runner[k] = 0xff646464
    s.runnerSource[k] = 2
    const cam = { ...camera, position: [0, 0, -3] }
    const stats = finish([f], s, [cam, cam], estimates ? () => false : undefined, derived)
    return { stats, f, pixels: [...s.rgb.subarray(3 * k, 3 * (k + 3))] }
  }
  const raw = run(false)
  assert.equal(raw.stats.estimated, 0)
  assert.equal(raw.stats.observed, 2)
  assert.equal(raw.f.reverse, true)
  assert.deepEqual(raw.pixels, [90, 90, 90, 107, 127, 130, 100, 100, 100])
  const filled = run(true, false, true)
  assert.equal(filled.f.reverse, false)
  assert.equal(filled.stats.estimated, 1)
  assert.equal(filled.stats.interpolated, 1)
  assert.equal(filled.stats.projectedAreaFraction, raw.stats.projectedAreaFraction)
  assert.deepEqual(filled.pixels, [90, 90, 90, 95, 95, 95, 100, 100, 100])
  assert.equal(run(true, true).stats.estimated, 0)
})

test('registered foreground depth suppresses texture behind furniture', () => {
  const [f] = nativeFaces(mesh, triangle())
  f.rows = [[0, 0]]
  const photo = Buffer.alloc(8 * 8 * 3, 180)
  const s = samples([0, 0, -2])
  const foreground = new Float32Array(8 * 8).fill(1)
  project([f], s, camera, photo, 0, foreground)
  assert.equal(s.source[0], 0)
  project([f], s, camera, photo, 0)
  assert.equal(s.source[0], 1)
})

test('moving foreground is excluded from the atlas even on measured geometry', () => {
  const [f] = nativeFaces(mesh, triangle())
  f.rows = [[0, 0]]
  const photo = Buffer.alloc(8 * 8 * 3, 180)
  const s = samples([0, 0, -2])
  const mask = new Uint8Array(64).fill(1)
  project([f], s, camera, photo, 0, null, mask)
  assert.equal(s.source[0], 0)
  mask.fill(0)
  project([f], s, camera, photo, 0, null, mask)
  assert.equal(s.source[0], 1)
})

test('overlapping photos suppress a close colour outlier and never paint the reference mean', async () => {
  const [f] = nativeFaces(mesh, triangle())
  f.rows = [[0, 0]]
  const outlier = { ...camera, position: [0, 0, -0.5], colour: 255 }
  const others = [0, 1, 2, 3, 4].map((i) => ({ ...camera, position: [0.015 * i, 0, 0], colour: 30 }))
  const load = async (c: typeof outlier) => ({ pixels: Buffer.alloc(8 * 8 * 3, c.colour) })
  for (const photos of [
    [outlier, ...others],
    [...others, outlier],
  ]) {
    const s = samples([0, 0, -2])
    const cameras = await projectViews([f], s, photos, load)
    assert.equal(cameras.length, 6)
    assert.equal(cameras[s.source[0] - 1].colour, 30)
    assert.deepEqual([...s.rgb], [30, 30, 30])
  }
  const sparse = samples([0, 0, -2])
  await projectViews([f], sparse, [outlier, others[0]], load)
  assert.equal(sparse.rgb[0], 255)
})

test('masked, missing and opposite-side views cannot supply the colour reference', async () => {
  const [f] = nativeFaces(mesh, triangle())
  f.rows = [[0, 0]]
  const front = { ...camera, position: [0, 0, -0.5] }
  const back = {
    ...camera,
    position: [0, 0, -4.5],
    transform: [
      [-1, 0, 0],
      [0, 1, 0],
      [0, 0, -1],
    ],
  }
  for (const reason of ['masked', 'unavailable', 'reverse']) {
    const s = samples([0, 0, -2])
    const views = [front, ...Array(6).fill(reason === 'reverse' ? back : camera)]
    const cameras = await projectViews([f], s, views, async (_: unknown, i: number) => {
      if (i && reason === 'unavailable') return null
      return {
        pixels: Buffer.alloc(192, i === 0 ? 205 : 10),
        mask: i && reason === 'masked' ? new Uint8Array(64).fill(1) : null,
      }
    })
    assert.equal(cameras.length, reason === 'unavailable' ? 1 : 7)
    assert.equal(s.source[0], 1)
    assert.equal(s.rgb[0], 205)
  }
})

test('a steep surface takes only a two-origin colour estimate, never a direct photo or a masked observation', async () => {
  const at = async (baseline: number, difference: number, masked = false) => {
    const [face] = nativeFaces(mesh, triangle())
    const axis = new Vector3(0, 1, 0)
    const origin = new Vector3(0, 0, -2)
    const angle = Math.acos(0.42)
    for (const p of [face.a, face.b, face.c, face.center])
      p.sub(origin).applyAxisAngle(axis, angle).add(origin)
    for (const d of [face.du, face.dv, face.normal]) d.applyAxisAngle(axis, angle)
    face.rows = [[0, 0]]
    const s = { ...samples([0, 0, -2]), checkPairs: true, pairs: undefined as Uint32Array | undefined }
    const views = [0, baseline, 0, baseline].map((y) => ({
      ...camera,
      cx: 80,
      cy: 80,
      fx: 128,
      fy: 128,
      w: 160,
      h: 160,
      position: [0, y, 0],
    }))
    await projectViews([face], s, views, async (_c: object, i: number) => ({
      pixels: Buffer.alloc(160 * 160 * 3, 130 + (i % 2) * difference),
      mask: masked && i % 2 ? new Uint8Array(160 * 160).fill(1) : null,
    }))
    assert.equal(s.source[0], 0)
    return s.pairs![0] >>> 24 === 255
  }
  assert.equal(await at(0.3, 2), true)
  assert.equal(await at(0.01, 2), false)
  assert.equal(await at(0.3, 60), false)
  assert.equal(await at(0.3, 2, true), false)
})

test('incomplete foreground masks and depth rasters cannot silently expose the room behind them', async () => {
  const [f] = nativeFaces(mesh, triangle())
  f.rows = [[0, 0]]
  const pixels = Buffer.alloc(8 * 8 * 3, 180)
  const s = samples([0, 0, -2])
  const cameras = await projectViews([f], s, [camera, camera], async (_, i) => ({
    pixels,
    mask: new Uint8Array(i === 0 ? 4 : 64),
    depth: new Float32Array(i === 1 ? 80 : 64).fill(2),
  }))
  assert.equal(cameras.length, 0)
  assert.equal(s.source[0], 0)
  const mask = new Uint8Array(64)
  mask[3 * 8 + 3] = 1
  project([f], s, camera, pixels, 0, null, mask)
  assert.equal(s.source[0], 0)
})

test('a centre-facing close view receives the projected surface area gain', () => {
  const [f] = nativeFaces(mesh, triangle())
  f.rows = [[0, 0]]
  const pixels = Buffer.alloc(8 * 8 * 3, 180)
  const s = samples([0, 0, -2])
  project([f], s, camera, pixels, 0)
  const far = s.score[0]
  assert.ok(far > 0)
  project([f], s, { ...camera, position: [0, 0, -1] }, pixels, 1)
  assert.equal(s.score[0] / far, 4)
})

test('room return guidance credits direct colour only and breaks at a camera jump', async () => {
  const { photoGaps } = await import('../../../scripts/lib/room-return.mjs')
  const floor = { id:'floor', tag:'FLOOR', role:'surface', center:[0,0,0], size:[4,0,4], rotation:[0,0,0,1] }
  const triangle = { area:1, coverage:.25, estimated:.75, normal:new Vector3(0,1,0), center:new Vector3(0,0,0) }
  const views = [{position:[0,1.8,0]},{position:[0,1.8,.5]}]
  const result = photoGaps([triangle],[floor],views)
  assert.equal(result.surfaces[0].fraction,.25)
  assert.equal(result.next.id,'floor')
  assert.deepEqual(result.next.trail,views.map(v=>v.position).reverse())
  assert.deepEqual(photoGaps([triangle],[floor],[...views,{position:[8,1.8,0]}]).next.trail,[])
  assert.equal(photoGaps([{...triangle,coverage:1}],[floor],views).next,undefined)
  assert.equal(photoGaps([{...triangle,center:new Vector3(0,1,0)}],[floor],views),undefined)
})
