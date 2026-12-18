import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { FloorPlanFile } from '../../../src/world/types.ts'
import { reviewInput } from '../../../src/viewer/walk-model.ts'
import { keyframePath } from '../../../src/viewer/mac-splat-plan.ts'
import { planMaps } from '../../../src/viewer/paired-map.ts'
import {
  pairRevision,
  reviewPair,
  sourceLinks,
  surveyWalk,
  transformUV,
  type UV,
} from '../../../src/viewer/paired-plans.ts'

type Plan = FloorPlanFile & { measuredEpoch?: number }
const rect: UV[] = [
  [0, 0],
  [5, 0],
  [5, 3],
  [0, 3],
]
function plan(turn = false): Plan {
  const polygon = turn ? rect.map(([x, y]): UV => [y + 2, 5 - x]) : rect
  const walls = polygon.map(([x1, y1], i) => {
    const [x2, y2] = polygon[(i + 1) % polygon.length]!
    return { x1, y1, x2, y2, lengthM: Math.hypot(x1 - x2, y1 - y2) }
  })
  return {
    schemaVersion: 1,
    disclaimer: 'fixture',
    source: turn ? 'arkit' : 'meta-openxr',
    tool: 'scene-planes',
    units: 'm',
    frame: 'scan',
    upAxis: 'y',
    floorZ: turn ? 1 : 0,
    ceilingHeightM: 2.7,
    ceilingZ: turn ? 3.7 : 2.7,
    areaM2: 15,
    perimeterM: 16,
    rooms: [{ polygon, areaM2: 15, method: 'scene-plane' }],
    walls,
    wallCount: walls.length,
    measuredEpoch: turn ? 4 : 2,
    syncAnchor: {
      epoch: turn ? 4 : 2,
      label: 'Sync point',
      position: turn ? { x: 3, y: 1, z: -4.5 } : { x: 0.5, y: 0, z: -1 },
      forward: turn ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 },
    },
  }
}

function survey(p: Plan, turn = false) {
  const sessionId = turn ? 'sess-b' : 'sess-a',
    scanId = turn ? 'walk-b' : 'walk-a'
  const epoch = turn ? 4 : 2
  const record = {
    sessionId,
    registeredScanId: scanId,
    glbFilename: sessionId + '.glb',
    keyframeIndices: [0, 1, 2, 3, 4, 5],
    frameTags: [0, 1].map((index) => ({
      index,
      detections: [{ label: 'chair', confidence: 0.75, bbox: [0, 0.2, 0.2, 0.4] }],
    })),
  }
  const walk = reviewInput(
    scanId,
    sessionId,
    record,
    [0, 1, 2, 3, 4, 5].map((i) => ({
      scanId,
      rgbUrl: keyframePath(sessionId, i),
      epoch: i === 1 ? 7 : i === 5 ? undefined : epoch,
      posed: true,
      poseSource: i === 3 ? 'estimated' : 'device',
      pose: {
        position: turn ? { x: 3, y: 2.5, z: i - 5 } : { x: i, y: 1.5, z: i === 4 ? 1 : -1 },
        rotation: { x: 0, y: 0, z: 0, w: 1 },
      },
    })),
  )
  return surveyWalk({
    scan: { scanId, sessionId, name: '<script>' },
    walk,
    plan: p,
    modelEpoch: epoch,
    jobId: 'build',
  })
}
const layers = { overlay: false, marks: true, cameras: true, walls: true, objects: true }

test('maps compare metres and camera positions within each measured segment, including the perimeter', () => {
  const a = survey(plan()),
    b = survey(plan(true), true)
  assert.deepEqual(
    a.positions.map((p) => p.frame.index),
    [0, 2, 4],
  )
  assert.deepEqual(
    a.outside.map((p) => p.frame.index),
    [4],
  )
  assert.equal(b.outside.length, 0)
  for (const [ref, second] of [
    [a, b],
    [b, a],
  ]) {
    const result = reviewPair(ref, second)
    assert.ok(result.ready && result.fit && result.walls?.independent)
    assert.equal(result.walls.shared.length, 4)
    assert.equal(result.floorShift, 1)
    const mapped = transformUV(second.positions[0]!.uv, result.fit)
    assert.ok(Math.hypot(...mapped.map((n, i) => n - ref.positions[0]!.uv[i]!)) < 1e-6)
    const [left, right] = planMaps([ref, second], result, layers)
    assert.match(left!, /Photo 1/)
    assert.doesNotMatch(left!, /Photo 2|<script>/)
    assert.equal(
      left!.match(/<pattern[^>]*width="([^"]+)"/)?.[1],
      right!.match(/<pattern[^>]*width="([^"]+)"/)?.[1],
    )
    assert.equal(planMaps([ref, second], result, { ...layers, overlay: true }).length, 1)
    assert.doesNotMatch(planMaps([ref, second], result, { ...layers, cameras: false })[0]!, /data-photo/)
  }
})

test('a stale mark, unsupported plan, missing direction, wrong area or tracking loss never enables an overlay', () => {
  const a = survey(plan()),
    p = plan(true)
  for (const patch of [
    { measuredEpoch: 7 },
    { measuredEpoch: null },
    { syncAnchor: undefined },
    { syncAnchor: { ...p.syncAnchor!, forward: { x: 0, y: 0, z: -1 } } },
    { syncAnchor: { ...p.syncAnchor!, position: { x: 30, y: 1, z: 0 } } },
    { tool: 'floor-plan-worker' },
    { units: 'cloud' },
    { rooms: [{ polygon: [['<script>', 2]] }] },
    { ceilingHeightM: 3 },
    { floorZ: 3 },
    { walls: [p.walls[0], p.walls[2]] },
    { walls: Array(100).fill(p.walls[0]) },
    {
      rooms: [
        {
          polygon: [
            [1, 1],
            [1, 1],
            [1, 1],
          ],
        },
      ],
    },
  ]) {
    const b = survey({ ...p, ...patch } as Plan, true)
    const result = reviewPair(a, b)
    assert.ok(result.issue)
    assert.equal(result.ready, false)
    assert.ok(!result.fit)
    assert.equal(planMaps([a, b], result, { ...layers, overlay: true }).length, 2)
  }
  assert.equal(survey({ ...p, syncAnchor: undefined }, true).positions.length, 3)
  assert.equal(survey({ ...p, measuredEpoch: undefined, syncAnchor: undefined }, true).positions.length, 0)
  // Legacy headset plans used the validated mark for a single tracking frame.
  assert.ok(reviewPair(survey({ ...plan(), measuredEpoch: undefined }), survey(p, true)).ready)
})

test('neither native phone may infer a tracking segment from the sync point on a mixed plan', () => {
  const a = survey(plan())
  for (const source of ['arkit', 'arcore'] as const) {
    const b = survey({ ...plan(true), source, measuredEpoch: undefined }, true)
    const result = reviewPair(a, b)
    assert.equal(b.anchor, undefined)
    assert.deepEqual(b.positions, [])
    assert.equal(result.ready, false)
    assert.equal(result.fit, undefined)
    assert.match(b.issue, /tracking segment/)
    assert.equal(planMaps([a, b], result, { ...layers, overlay: true }).length, 2)
  }
})

test('different model and floor segments allow the checked plan only. Two parallel walls do not corroborate the mark', () => {
  const p = plan(),
    a = survey(p),
    b = survey(plan(true), true)
  const mismatch = surveyWalk({ ...b.source, modelEpoch: 42 })
  assert.ok(reviewPair(a, mismatch).fit)
  assert.equal(reviewPair(a, mismatch).ready, false)
  const onlyParallel = survey({ ...p, walls: [p.walls[0]!, p.walls[2]!, p.walls[0]!] })
  assert.equal(reviewPair(onlyParallel, onlyParallel).ready, false)
})

test('partial floors fit in either order without treating patch edges as walls', () => {
  const a = survey(plan())
  const p = plan(true)
  const full = p.walls
  const b = survey(
    {
      ...p,
      areaM2: 4,
      walls: [
        { ...full[0]!, y2: 3 },
        { ...full[3]!, x1: 4 },
      ],
      rooms: [
        {
          polygon: [
            [2, 5],
            [2, 3],
            [4, 3],
            [4, 5],
          ],
          areaM2: 4,
          method: 'scene-plane',
        },
      ],
    },
    true,
  )
  for (const [ref, next] of [
    [a, b],
    [b, a],
  ]) {
    const result = reviewPair(ref, next)
    assert.ok(result.fit?.partial)
    assert.equal(result.walls?.shared.length, 2)
    assert.ok(result.ready)
  }
})

test('reopening requires the exact current sources. Tag references stay scoped to the acquired segment', async () => {
  const a = survey(plan()),
    b = survey(plan(true), true)
  const saved = await pairRevision(a, b)
  assert.equal(saved, await pairRevision(a, b))
  assert.notEqual(saved, await pairRevision(b, a))
  assert.notEqual(saved, await pairRevision(a, surveyWalk({ ...b.source, jobId: 'rebuild' })))
  assert.deepEqual(
    sourceLinks(a).photoTags.map((t) => t.frame),
    [0],
  )
  assert.equal(sourceLinks(a).photoTags[0]!.detections[0]!.label, 'chair')
  assert.equal(sourceLinks(a).scanId, 'walk-a')
  assert.doesNotMatch(JSON.stringify(sourceLinks(a)), /<script>|sess-a/)
})
