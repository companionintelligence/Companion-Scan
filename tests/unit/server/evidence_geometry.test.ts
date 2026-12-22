import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  triangulate,
  reviewSchema,
  reviewedPoint,
  referenceSurfaces,
  floorProjection,
} from '../../../server/agent_mcp/evidence_geometry.ts'
import { projectScan, applyReviews, loadEvidence } from '../../../server/agent_mcp/scan_evidence.ts'

function track(epoch = 1, x = 0) {
  return [-0.4, 0, 0.4, 0.2].map((eye, index) => ({
    epoch,
    index,
    holdout: index === 3,
    pose: { position: { x: eye, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    intrinsics: { fx: 1000, fy: 1000, cx: 500, cy: 500, width: 1000, height: 1000 },
    uv: [0.5 + (x - eye) / 2, 0.5],
  }))
}
const transform = {
  translation: [0.25, 0.2, 0.1],
  yaw: 0,
  heldOutViews: 3,
  matchCount: 120,
  medianErrorPx: 3,
  p90ErrorPx: 10,
  frameLongSidePx: 1000,
}
const group = { objectIds: ['a', 'b'], landmark: 'reviewed point', tracks: [track(2)] }
const input = { reference: 'B', referenceEpoch: 1, transforms: { '2': transform }, groups: [group] }
function makeWalk(scan: string, split: boolean) {
  const ids = ['a', 'b']
  const metadata = {
    scaleKind: 'metric',
    frameEpochs: { mixedEpochs: split },
    detections: ids.map((objectId) => ({ objectId, label: 'sink' })),
  }
  const plan = {
    units: 'm',
    frame: 'scan',
    measuredEpoch: 1,
    areaM2: 12,
    rooms: [
      {
        polygon: [
          [-1, 0],
          [3, 0],
          [3, 3],
          [-1, 3],
        ],
      },
    ],
    floorZ: -1,
    walls: [],
    objects: ids.map((objectId, i) => ({ objectId, label: 'sink', u: i, v: 3, z: 0 })),
  }
  return { metadata, ids, plan, walk: projectScan(scan, metadata, plan, ids, []) }
}
test('held-out camera rays validate a landmark without pulling it toward the holdout', () => {
  const observations = track()
  observations[3]!.uv[0]! += 0.005
  const fit = triangulate(observations)
  assert.ok(Math.abs(fit.point[0]) < 1e-6 && Math.abs(fit.point[2] + 2) < 1e-6)
  assert.ok(Math.abs(fit.heldOut - 0.005) < 1e-6)
  const spec = reviewSchema.parse({
    ...input,
    groups: [{ ...group, landmark: 'control midpoint', tracks: [track(2, -0.2), track(2, 0.2)] }],
  })
  const point = reviewedPoint(spec.groups[0]!, spec, false)
  assert.ok(Math.abs(point.u - 0.25) < 1e-6 && Math.abs(point.v - 1.9) < 1e-6 && Math.abs(point.up - 0.2) < 1e-6)
})
test('insufficient parallax, duplicate frames, mixed tracking and outliers reject the review', () => {
  const rows = track()
  assert.throws(() => triangulate(rows.slice(0, 3)))
  assert.throws(() => triangulate(rows.map((s) => ({ ...s, holdout: false }))))
  assert.throws(() => triangulate(rows.map((s) => ({ ...s, index: 0 }))))
  assert.throws(() => triangulate(rows.map((s) => ({ ...s, epoch: s.index }))))
  assert.throws(() => triangulate(rows.map((s) => ({ ...s, pose: rows[0]!.pose }))))
  rows[3]!.uv[0] = 0.88
  assert.throws(() => triangulate(rows), /Reprojection/)
  assert.throws(() => reviewSchema.parse({ ...input, transforms: { '2': { ...transform, p90ErrorPx: 51 } } }))
})
test('two tags collapse only through explicit same-class review in a registered frame', () => {
  const a = makeWalk('A', true),
    b = makeWalk('B', false)
  const [reviewed, original] = applyReviews([{ ...a, review: input }, b])
  assert.equal(reviewed?.objects.length, 1)
  assert.equal(reviewed?.objects[0]?.groupedTags, 2)
  assert.equal(reviewed?.reference, 'B')
  assert.equal(reviewed?.objects[0]?.aboveFloorM, 1.2)
  assert.equal(original?.objects.length, 2)
  assert.equal(a.walk.objects.length, 2)
  assert.doesNotMatch(JSON.stringify(reviewed), /intrinsics|translation|rotation|objectIds|pose/)
  for (const review of [
    { ...input, reference: 'C' },
    { ...input, referenceEpoch: 3 },
    { ...input, transforms: {} },
    { ...input, groups: [group, group] },
    { ...input, groups: [{ ...group, objectIds: ['a'] }] },
  ]) {
    assert.throws(() => applyReviews([{ ...a, review }, b]))
  }
  assert.throws(() => applyReviews([{ ...a, review: input }, makeWalk('B', true)]))
  a.walk.objects[0]!.label = 'chair'
  assert.throws(() => applyReviews([{ ...a, review: input }, b]), /Different object types/)
})
test('raw mixed-epoch captures never claim floor membership, height or tag distances', async (t) => {
  const a = makeWalk('A', true)
  const dir = await mkdtemp(join(tmpdir(), 'scan-tracking-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'evidence.json')
  await writeFile(file, JSON.stringify({ expires: new Date(Date.now() + 60000).toISOString(), scans: [a.walk] }), {
    mode: 0o600,
  })
  const { tools } = await loadEvidence(file)
  const call = (name: string, args: object) => tools.find((t) => t[0] === name)![2]({ scan: 'A', ...args })
  const result = await call('object_locations', {})
  const data = JSON.parse((result.content[0] as { text: string }).text)
  assert.equal(data.physicalCount, null)
  assert.equal(data.objects[0].insideMappedFloor, null)
  assert.equal(data.objects[0].aboveFloorM, undefined)
  assert.equal(data.objects[0].u, undefined)
  assert.match(data.trackingWarning, /Tracking changed/)
  const m = await call('measure', { from: 'T1', to: 'T2' })
  assert.ok('isError' in m && m.isError)
})

test('references never become chains or cycles and landmark definitions are unambiguous', () => {
  const a = { ...makeWalk('A', false), review: input },
    b = makeWalk('B', false),
    c = makeWalk('C', false)
  for (const reference of ['A', 'C'])
    assert.throws(() => applyReviews([a, { ...b, review: { ...input, reference } }, c]), /own frame/)
  const pair = [track(2), track(2)]
  for (const [landmark, tracks] of [
    ['control midpoint', [track(2)]],
    ['control midpoint', pair],
    ['handle top', pair],
    ['faucet base', pair],
  ]) {
    assert.throws(() => applyReviews([{ ...a, review: { ...input, groups: [{ ...group, landmark, tracks }] } }, b]))
  }
})

test('metric sidecars tolerate legacy null history but reject mismatched world coordinates', () => {
  const { metadata, plan, ids } = makeWalk('A', false)
  const source = {
    ...metadata,
    frameEpochs: null,
    detections: metadata.detections.map((d, i) => ({ ...d, worldPos: { x: i, y: 0, z: -3 } })),
  }
  assert.equal(projectScan('A', source, plan, ids, []).objects.length, 2)
  source.detections[0]!.worldPos.z = 3
  assert.throws(() => projectScan('A', source, plan, ids, []), /coordinates differ/)
})

const backWall = {
  kind: 'wall',
  epoch: 1,
  polygon: [
    [-1, -1, -2.2],
    [1, -1, -2.2],
    [1, 1, -2.2],
    [-1, 1, -2.2],
  ],
}
const top = {
  kind: 'counter',
  epoch: 1,
  polygon: [
    [-1, 0.02, -1.96],
    [1, 0.02, -1.96],
    [1, 0.02, 0],
    [-1, 0.02, 0],
  ],
}
const overhead = {
  kind: 'ceiling',
  epoch: 1,
  polygon: [
    [-1, 2, -3],
    [1, 2, -3],
    [1, 2, 0],
    [-1, 2, 0],
  ],
}
const fixedReview = {
  reference: 'B',
  referenceEpoch: 1,
  transforms: {},
  surfaces: [backWall, top, overhead],
  groups: [{ ...group, landmark: 'faucet base', tracks: [track()] }],
}

test('finite reference patches distinguish elevated features from floor coverage without extending the floor', () => {
  const locate = referenceSurfaces(reviewSchema.parse(fixedReview))
  assert.deepEqual(locate({ u: 0, up: 0, v: 2 }), {
    wallOffsetM: 0.2,
    onCameraSideOfWall: true,
    belowCeilingPatch: true,
    counterHeightDeltaM: -0.02,
    counterEdgeGapM: 0.04,
  })
  assert.equal(locate({ u: 5, up: 0, v: 2 }), undefined)
  assert.equal(locate({ u: 0, up: 0, v: 2.35 })?.onCameraSideOfWall, false)
  assert.equal(locate({ u: 0, up: 2.1, v: 2 }), undefined)
  assert.equal(locate({ u: 0, up: 0, v: 2.15 })?.counterEdgeGapM, undefined)
  const reverse = referenceSurfaces(
    reviewSchema.parse({ ...fixedReview, surfaces: [{ ...backWall, polygon: [...backWall.polygon].reverse() }] }),
  )
  assert.equal(reverse({ u: 0, up: 0, v: 2 })?.onCameraSideOfWall, true)
  const floor: [number, number][][] = [
    [
      [-1, 0],
      [1, 0],
      [1, 1.95],
      [-1, 1.95],
    ],
  ]
  assert.deepEqual(floorProjection(0, 2, floor), { inside: false, edgeOffsetM: -0.05 })
  assert.deepEqual(floorProjection(0, 1.9, floor), { inside: true, edgeOffsetM: 0.05 })
  assert.equal(floorProjection(0, 2, []), null)
})

test('reject cross-epoch, degenerate and misclassified planes and surfaces from a moving walk', () => {
  for (const bad of [
    { ...backWall, epoch: 3 },
    { ...backWall, kind: 'ceiling' },
    {
      ...backWall,
      polygon: [
        [0, 0, 0],
        [0, 1, 0],
        [0, 2, 0],
      ],
    },
  ]) {
    assert.throws(() => referenceSurfaces(reviewSchema.parse({ ...fixedReview, surfaces: [bad] })))
  }
  const b = makeWalk('B', false)
  assert.throws(
    () => applyReviews([{ ...makeWalk('A', true), review: { ...input, surfaces: [backWall] } }, b]),
    /Only the reference/,
  )
})

test('each walk reports an unknown physical count despite repeated tags and opposing floor flags', async (t) => {
  const b = makeWalk('B', false)
  const floor: [number, number][] = [
    [-1, 0],
    [1, 0],
    [1, 2.04],
    [-1, 2.04],
  ]
  b.walk.outlines = [floor]
  const reviews = applyReviews([
    {
      ...makeWalk('A', true),
      review: {
        ...input,
        groups: [{ ...group, landmark: 'faucet base' }],
        transforms: { '2': { ...transform, translation: [0, 0, -0.08] } },
      },
    },
    { ...b, review: fixedReview },
  ])
  assert.deepEqual(reviews[0]!.outlines, [floor])
  assert.doesNotMatch(JSON.stringify(reviews), /intrinsics|polygon|rotation|objectIds|pose/)
  const dir = await mkdtemp(join(tmpdir(), 'scan-counter-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'evidence.json')
  await writeFile(file, JSON.stringify({ expires: new Date(Date.now() + 60000).toISOString(), scans: reviews }), {
    mode: 0o600,
  })
  const { tools } = await loadEvidence(file)
  for (const scan of ['A', 'B']) {
    const read = async (tool: string, args: object = {}) => {
      const result = await tools.find((t) => t[0] === tool)![2]({ scan, ...args })
      return JSON.parse((result.content[0] as { text: string }).text)
    }
    const l = await read('object_locations', { label: 'sink' })
    assert.equal(l.physicalCount, null)
    assert.equal(l.physicalCountStatus, 'unknown')
    assert.equal(l.verifiedPhysicalCountAvailable, false)
    assert.equal(l.objects.length, 1)
    assert.equal(l.objects[0].insideMappedFloor, scan === 'B')
    assert.equal(l.objects[0].floorProjection, 'near observed edge')
    assert.equal(l.objects[0].nearbySurfaces.onCameraSideOfWall, true)
    assert.equal(l.objects[0].groupedTags, 2)
    assert.equal(l.verifiedCountStatus, 'unknown')
    assert.equal(l.numericCountSupported, false)
    assert.match(l.countNote, /sink count and physical total are both unknown/)
    assert.match(l.countNote, /including zero, is unsupported/)
    const other = await read('object_locations', { label: 'chair' })
    assert.doesNotMatch(other.countNote, /sink/)
    assert.equal(other.physicalCountStatus, 'unknown')
    const plan = await read('floor_plan')
    assert.equal(plan.floorSource, 'B')
    assert.equal(plan.coverageVerified, false)
  }
})

test('ignore collapsed floor outlines and include valid boundary hits in either winding', () => {
  const flat: [number, number][] = [[0, 0], [1, 0], [2, 0]]
  const square: [number, number][] = [[0, 1], [2, 1], [2, 3], [0, 3]]
  assert.equal(floorProjection(1, 0, [flat]), null)
  assert.deepEqual(floorProjection(1, 0, [flat, square]), { inside: false, edgeOffsetM: -1 })
  for (const border of [square, [...square].reverse()]) {
    assert.deepEqual(floorProjection(1, 1, [border]), { inside: true, edgeOffsetM: 0 })
  }
  for (const polygon of [overhead.polygon, [...overhead.polygon].reverse()]) {
    const check = referenceSurfaces(reviewSchema.parse({ ...fixedReview, surfaces: [{ ...overhead, polygon }] }))
    assert.equal(check({ u: 1, v: 0, up: 0 })?.belowCeilingPatch, true)
    assert.equal(check({ u: 1.001, v: 0, up: 0 }), undefined)
  }
})

test('reject plans with a different explicit vertical axis before interpreting measurements', () => {
  const { metadata, plan, ids } = makeWalk('A', false)
  assert.doesNotThrow(() => projectScan('A', metadata, { ...plan, upAxis: 'y' }, ids, []))
  assert.throws(() => projectScan('A', metadata, { ...plan, upAxis: 'z' }, ids, []))
})
