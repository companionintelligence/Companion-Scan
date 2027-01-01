import assert from 'node:assert/strict'
import { test } from 'node:test'
import { depthInputs, depthPlan, surfaceColors } from '../../../server/layers/open3d_surface.ts'

function pose(tilt: number) {
  const half = tilt * Math.PI / 360
  // The worker normalizes rotations. Selection must use the same convention.
  return { position: { x: 0, y: 0, z: 0 }, rotation: { x: .75 * Math.sin(half), y: 0, z: 0, w: .75 * Math.cos(half) } }
}

function view(index: number, tilt = 90) {
  const key = 'kf-' + String(index).padStart(5, '0')
  return {
    index, file: key + '.jpg', arRunId: 'walk', epoch: 2, scaleMode: 'native-metric', pose: pose(tilt),
    depth: { file: key + '.depth', registration: 'color-frame', unit: 'millimetre', type: 'uint16le' },
  }
}

test('primary samples always span the walk and supplemental frames are uniformly spaced and disjoint', () => {
  for (const count of [0, 1, 2, 47, 48, 49, 59, 64, 101, 633]) {
    const records = Array.from({ length: count }, (_, i) => view(i))
    const { rows, followup } = depthPlan(records)
    const expected = count < 2 ? [] : count <= 48 ? records :
      Array.from({ length: 48 }, (_, i) => records[Math.round(i * (count - 1) / 47)])
    assert.deepEqual(rows, expected)
    assert.deepEqual(depthInputs(records), expected)
    const unused = records.filter(row => !expected.includes(row))
    assert.deepEqual(followup, count < 2 ? [] : unused.length <= 12 ? unused :
      Array.from({ length: 12 }, (_, i) => unused[Math.round(i * (unused.length - 1) / 11)]))
    assert.equal(new Set([...rows, ...followup]).size, rows.length + followup.length)
  }
})

test('steep upward cameras anywhere in the walk qualify, downward and shallow views do not', () => {
  const records = Array.from({ length: 95 }, (_, i) => view(i, i % 2 ? -90 : 90))
  const upward = [1, 17, 83]
  for (const i of upward) records[i] = view(i, 60)
  records[3] = view(3, 55)
  records[5] = view(5, 0)
  const plan = depthPlan(records)
  assert.deepEqual(plan.followup.map(row => row.index), upward)
  assert.equal(plan.floor.length, 4)
  for (const row of plan.floor) {
    assert.ok(!plan.rows.includes(row) && !plan.followup.includes(row))
    assert.ok((row.pose?.rotation?.x ?? 0) < 0)
  }
})

test('the depth sensor, not the color camera, determines the optical axis', () => {
  const records = Array.from({ length: 95 }, (_, i) => {
    const row = view(i, 90)
    const sensorPose = i === 1 ? pose(90) : i === 3 ? undefined : pose(-90)
    return { ...row, pose: pose(i === 1 ? 0 : 90), depth: {
      file: row.file.replace('.jpg', '.sensor-depth.png'), kind: 'z', units: 'mm', pose: sensorPose,
      intrinsics: { fx: 80, fy: 80, cx: 32, cy: 32 },
    } }
  })
  assert.deepEqual(depthPlan(records).followup, [records[1]])
})

test('every depth row is validated before sampling, even when it would be skipped', () => {
  const records = Array.from({ length: 95 }, (_, i) => view(i))
  for (const override of [{ arRunId: 'reset' }, { epoch: 3 }, { poseUnavailable: true }, { scaleMode: 'unknown' },
    { pose: null }, { file: '../kf-00001.jpg' }, { ...records[2] }, { depth: { ...records[1].depth, unit: 'm' } }]) {
    assert.deepEqual(depthPlan([records[0], { ...records[1], ...override }, ...records.slice(2)]), { rows: [], followup: [], floor: [], sweep: [], parallax: [] })
  }
  for (const extra of [{ epoch: 3, arRunId: 'walk' }, { epoch: 2, arRunId: 'reset' }]) {
    const plan = depthPlan([...records, extra])
    assert.deepEqual(plan.rows, depthInputs(records))
    assert.deepEqual(plan.followup, [])
  }
})

test('only explicitly counted depth samples may omit a color reference', () => {
  const cloud = new Float32Array([1, 0, 0, 0, 1, 0])
  const ids = new Uint32Array([1, 2, 0])
  assert.deepEqual([...surfaceColors(cloud, ids, 1)], [0, 1, 0, .5, .5, .5, 1, 0, 0])
  assert.throws(() => surfaceColors(cloud, ids), /index/)
  assert.throws(() => surfaceColors(cloud, new Uint32Array([3]), 1), /index/)
  for (const count of [0, 2, -1, '1', null]) assert.throws(() => surfaceColors(cloud, ids, count), /count/)
})

test('the overhead sweep uses distinct spare cameras and respects the 18 view limit', () => {
  for (const count of [48, 60, 62, 78, 144]) {
    const records = Array.from({ length: count }, (_, i) => view(i, 75))
    const { rows, followup, sweep } = depthPlan(records)
    assert.equal(sweep.length, Math.min(18, Math.max(0, count - 60)))
    assert.equal(new Set([...rows, ...followup, ...sweep]).size, Math.min(count, 78))
    assert.deepEqual(rows, depthInputs(records))
  }
})

test('oblique depth uses disjoint spare samples only after a steep sweep', () => {
  const records = Array.from({ length: 235 }, (_, i) => view(i, i % 2 ? 55 : 75))
  const { rows, followup, sweep, parallax } = depthPlan(records)
  assert.equal(parallax.length, 18)
  assert.ok(parallax.every(row => row.index !== undefined && row.index % 2 === 1))
  assert.equal(new Set([...rows, ...followup, ...sweep, ...parallax]).size, 96)
  assert.deepEqual(depthPlan(records.map((_, i) => view(i, 55))).parallax, [])
  assert.deepEqual(depthPlan(records.map((_, i) => view(i, i % 2 ? 40 : 80))).parallax, [])
})

// Every third row belongs to the 48-view walk. The other two rows provide
// a steep and an oblique return for each sector.
function rasterWalk(width: number, height: number, upward = 4) {
  return Array.from({ length: 142 }, (_, i) => {
    const row = view(i, i % 3 === 2 ? 55 : i % 3 === 1 || i < 3 * upward ? 75 : 0)
    return { ...row, depth: { ...row.depth, width, height, intrinsics: { width: 3840, height: 2160 } } }
  })
}

test('800×600 depth shortens the steep sweep uniformly while preserving the walk and overhead pass', () => {
  const records = rasterWalk(800, 600)
  const { rows, followup, sweep, parallax } = depthPlan(records)
  assert.deepEqual(rows, depthInputs(records))
  assert.deepEqual(followup.map(row => row.index), depthPlan(rasterWalk(480, 360)).followup.map(row => row.index))
  const spare = records.filter(row => row.index % 3 === 1 && !followup.includes(row))
  assert.deepEqual(sweep, Array.from({ length: 8 }, (_, i) => spare[Math.round(i * (spare.length - 1) / 7)]))
  assert.equal(parallax.length, 18)
  assert.equal(new Set([...rows, ...followup, ...sweep, ...parallax]).size, 86)
})

test('mixed sensors share the 21M upward budget, using the depth pose and raster at each angle', () => {
  const records = rasterWalk(800, 600).map(row => row.index % 3 !== 2 ? row : {
    ...row, pose: pose(-90), depth: {
      file: row.file.replace('.jpg', '.sensor-depth.png'), kind: 'z', units: 'mm', pose: pose(55),
      width: 1024, height: 1024, intrinsics: { fx: 800, fy: 800, cx: 512, cy: 512 },
    },
  })
  const { sweep, parallax } = depthPlan(records)
  assert.equal(sweep.length, 8)
  // 4 upward walk + 12 overhead + 8 sweep leave 9,480,000 pixels.
  assert.deepEqual(parallax, Array.from({ length: 9 }, (_, i) => records[2 + 3 * Math.round(i * 46 / 8)]))
  const mixed = rasterWalk(480, 360).map(row => row.index % 3 !== 2 ? row :
    { ...row, depth: { ...row.depth, width: 800, height: 600 } })
  assert.equal(depthPlan(mixed).sweep.length, 18)
  assert.equal(depthPlan(mixed).parallax.length, 18)
})

test('a saturated primary and overhead budget leaves those views intact and skips both optional returns', () => {
  const records = rasterWalk(800, 600, 5)
  const { rows, followup, sweep, parallax } = depthPlan(records)
  assert.deepEqual(rows, depthInputs(records))
  assert.equal(followup.length, 12)
  assert.deepEqual(sweep, [])
  assert.deepEqual(parallax, [])
})

test('a sweep with changing raster sizes keeps both ends of the arc within 4M pixels', () => {
  const records = rasterWalk(480, 360)
  const { followup } = depthPlan(records)
  const spare = records.filter(row => row.index % 3 === 1 && !followup.includes(row))
  for (const row of [spare[0], spare[spare.length - 1]]) {
    row.depth.width = row.depth.height = 1024
  }
  const { sweep } = depthPlan(records)
  // Two 1024² endpoints and eleven 480×360 interior views fit in 3,997,952 pixels.
  assert.deepEqual(sweep, Array.from({ length: 13 }, (_, i) => spare[Math.round(i * (spare.length - 1) / 12)]))
})
