import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  attachLabels,
  readBundle,
  registration,
  type Visit,
} from '../../../src/viewer/proposal/compare-model.ts'
import { readProposal, MAX_ROOM_BYTES } from '../../../src/viewer/proposal/model.ts'

// The fixture has one locked plane and one movable plane, both with two triangles.
const bytes = Uint8Array.from(readFileSync(new URL('../../fixtures/room-proposal.glb', import.meta.url)))
const proposal = readProposal(bytes.buffer)
const reference = new Blob([bytes])
const moved = (delta: number) =>
  proposal.copy([
    [0, 0, 0],
    [delta, 0, 0],
  ])
const first = moved(0.25)
const second = moved(-0.5)
const digest = async (blob: Blob) =>
  createHash('sha256')
    .update(new Uint8Array(await blob.arrayBuffer()))
    .digest('hex')
const [base, a, b] = await Promise.all([reference, first, second].map(digest))
const json = (value: unknown) => new Blob([JSON.stringify(value)])
const report = {
  schema: 'companion.visit-alignment.v1',
  accepted: true,
  reason: 'review-required',
  measured: false,
  movingSHA256: a,
  referenceSHA256: base,
  matches: 60,
  inliers: 30,
  heldOutMatches: 15,
  heldOutInliers: 6,
  regions: 4,
  medianErrorFraction: 0.006,
  p90ErrorFraction: 0.011,
  regionDriftFraction: 0.023,
  scale: 2,
  movingToReference: [
    [0, 0, 2, 1],
    [0, 2, 0, -1],
    [-2, 0, 0, 3],
    [0, 0, 0, 1],
  ],
}
const alignment = json(report)
const fixed = { id: 'surface-1', label: 'Sink', editable: false, views: 3, triangles: 3 }
const portable = { id: 'component-1', label: 'Chair', editable: true, views: 2, triangles: 3 }
const labels = {
  schema: 'companion.room-segments.v1',
  measured: false,
  modelSha256: a,
  segments: [],
}

test('binds a shuffled bundle by content and keeps the supplied transform direction', async () => {
  const [pair] = await readBundle([reference, alignment, first])
  assert.equal(pair.moving.digest, a)
  assert.equal(pair.reference.digest, base)
  assert.equal(pair.reference.labels.size, 0)
  assert.equal(pair.moving.labels.size, 0)
  assert.deepEqual(pair.transform, report.movingToReference.flat())
  assert.deepEqual(pair.reference.proposal.parts[0], pair.moving.proposal.parts[0])
  assert.deepEqual(pair.moving.proposal.parts[1].position, [0.25, -0.5, -0.5])
  assert.deepEqual(pair.reference.proposal.parts[1].position, [0, -0.5, -0.5])
  assert.deepEqual(
    [pair.matches, pair.inliers, pair.regions, pair.checks, pair.held, pair.residual],
    [60, 30, 4, 15, 6, 0.006],
  )
})

test('three visits can share a single reference without sharing a label map', async () => {
  const pairs = await readBundle([alignment, second, reference, json({ ...report, movingSHA256: b }), first])
  assert.equal(pairs.length, 2)
  assert.equal(pairs[0].reference, pairs[1].reference)
  assert.notEqual(pairs[0].moving.labels, pairs[1].moving.labels)
  assert.deepEqual(new Set(pairs.map((p) => p.moving.digest)), new Set([a, b]))
})

test('rejects a plausible similarity that puts the visits too far apart', async () => {
  const movingToReference = report.movingToReference.map((row) => row.slice())
  movingToReference[0][3] = 5000
  const far = { ...report, movingToReference }
  assert.equal(registration(far).transform[3], 5000)
  await assert.rejects(readBundle([reference, first, json(far)]))
  await assert.rejects(readBundle([reference, first, json({ ...report, accepted: false })]))
})

test('rejects a stale digest, identical visits, an orphan, duplicate pair or incompatible references', async () => {
  for (const files of [
    [reference, second, alignment],
    [reference, first, first, alignment],
    [reference, first, json({ ...report, movingSHA256: base })],
    [reference, first, second, alignment],
    [reference, first, second, alignment, alignment],
    [reference, first, second, alignment, json({ ...report, movingSHA256: b, referenceSHA256: a })],
    [reference, first, alignment, json({ ...labels, modelSha256: b })],
    [reference, first, alignment, json(labels), json(labels)],
  ])
    await assert.rejects(readBundle(files))
})

test('bounds the input and rejects malformed bundles even with valid neighboring reports', async () => {
  for (const files of [
    [reference, first],
    [reference, first, alignment, new Blob()],
    [reference, first, alignment, new Blob(['{'])],
    [reference, first, alignment, reference.slice(0, -4)],
    [reference, first, alignment, json(null)],
    [reference, first, alignment, json({ ...labels, filler: ' '.repeat(256 * 1024) })],
    [reference, first, alignment, new Blob([new Uint8Array(MAX_ROOM_BYTES + 1)])],
  ])
    await assert.rejects(readBundle(files))
})

test('checks both fitted and held-out support even when a report says accepted', () => {
  const edge = {
    ...report,
    matches: 120,
    inliers: 18,
    regions: 3,
    heldOutMatches: 30,
    heldOutInliers: 4,
    medianErrorFraction: 0.009,
    p90ErrorFraction: 0.014,
    regionDriftFraction: 0.04,
  }
  assert.equal(registration(edge).held, 4)
  for (const changes of [
    { schema: 'other' },
    { accepted: false },
    { accepted: 'true' },
    { reason: 'declined' },
    { measured: true },
    { matches: 121, heldOutMatches: 31 },
    { inliers: 17 },
    { inliers: 121 },
    { inliers: 18.5 },
    { regions: 2 },
    { regions: 10 },
    { heldOutMatches: 29 },
    { heldOutMatches: 31 },
    { heldOutMatches: 3 },
    { heldOutInliers: 3 },
    { heldOutInliers: 7 },
    { matches: 24, inliers: 24, heldOutMatches: 6, heldOutInliers: 4 },
    { matches: 24, inliers: 24, heldOutMatches: 6, heldOutInliers: 7 },
    { medianErrorFraction: -1 },
    { medianErrorFraction: 0.00901 },
    { p90ErrorFraction: 0.008 },
    { p90ErrorFraction: 0.01401 },
    { regionDriftFraction: 0.04001 },
    { regionDriftFraction: NaN },
  ])
    assert.throws(() => registration({ ...edge, ...changes }), JSON.stringify(changes))
})

test('reserves every fourth match with a bounded total and adequate held-out inliers', () => {
  const limit = { ...report, matches: 700, inliers: 105, heldOutMatches: 175, heldOutInliers: 18 }
  assert.equal(registration({ ...limit, regions: 36 }).checks, 175)
  assert.throws(() => registration({ ...limit, regions: 37 }))
  assert.equal(registration({ ...limit, matches: 697 }).checks, 175)
  assert.throws(() => registration({ ...limit, heldOutInliers: 17 }))
  assert.throws(() => registration({ ...limit, matches: 701, inliers: 106, heldOutMatches: 176 }))
  assert.throws(() => registration({ ...limit, matches: 697, heldOutMatches: 174 }))
})

test('requires a finite, right-handed similarity with consistent scale and affine last row', () => {
  const [x, y, z, w] = report.movingToReference
  for (const changes of [
    { scale: 1 },
    { scale: -2 },
    { scale: Infinity },
    { scale: '2' },
    ...[
      [x, y, z],
      [x, y, z, [1, 0, 0, 1]],
      [x, y, z, [0, 0, 0, 0]],
      [x, y, [2, 0, 0, 3], w],
      [x, y, y, w],
      [x, [0, 1.6, 1.2, 0], z, w],
      [x, y, [0, 0, 0, 3], w],
      [x, y, [-2, 0, 0, Infinity], w],
      [x, y, [-2, 0, 0], w],
    ].map((movingToReference) => ({ movingToReference })),
  ])
    assert.throws(() => registration({ ...report, ...changes }), JSON.stringify(changes))
})

test('label errors leave both the original mapping and edit permissions intact', () => {
  // One extra triangle per part for the segmentation writer's three-face minimum.
  const parts = proposal.parts.map((p) => ({
    ...p,
    vertices: new Float32Array([...p.vertices, ...p.vertices.slice(0, 9)]),
    uv: new Float32Array([...p.uv, ...p.uv.slice(0, 6)]),
  }))
  const visit: Visit = { proposal: { ...proposal, parts }, labels: new Map(), digest: base }
  attachLabels(visit, [portable, fixed])
  assert.deepEqual(visit.labels.get(0), fixed)
  assert.deepEqual(visit.labels.get(1), portable)
  const original = visit.labels
  for (const rows of [
    null,
    {},
    [fixed, fixed],
    [fixed, portable, fixed],
    [{ ...fixed, id: 'surface-2' }],
    [{ ...fixed, editable: true }],
    [{ ...portable, editable: false }],
    [fixed, { ...portable, label: 'Arbitrary text' }],
    [fixed, { ...portable, triangles: 4 }],
    [{ ...portable, views: 0 }],
    [{ ...portable, views: 1.5 }],
    [{ ...portable, views: 1 }],
    [{ ...portable, views: 17 }],
    [{ ...portable, label: 'Sink' }],
  ]) {
    assert.throws(() => attachLabels(visit, rows))
    assert.equal(visit.labels, original)
    assert.deepEqual(
      visit.proposal.parts.map((p) => p.editable),
      [false, true],
    )
  }
})

test('rejects coerced digests, incompatible sidecars and parts under three triangles', async () => {
  for (const changes of [{ movingSHA256: [a] }, { referenceSHA256: [base] }]) {
    await assert.rejects(
      readBundle([first, reference, json({ ...report, ...changes })]),
      JSON.stringify(changes),
    )
  }
  for (const changes of [
    { modelSha256: [a] },
    { measured: true },
    { schema: 'other' },
    { segments: [{ ...portable, triangles: 2 }] },
  ])
    await assert.rejects(
      readBundle([first, reference, alignment, json({ ...labels, ...changes })]),
      JSON.stringify(changes),
    )
})
