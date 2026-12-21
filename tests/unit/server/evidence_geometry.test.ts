import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { triangulate, reviewSchema, reviewedPoint } from '../../../server/agent_mcp/evidence_geometry.ts'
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
