/**
 * "Match to neighbour" on the server (server/register/neighbour_match.ts, G22): the place-register comparison for the
 * two scans the editor names, answered at once and stored nowhere.
 *
 * The matcher's own behaviour is scan_match.test.ts, and the job around it place_register.test.ts. This file is about
 * what the route's module adds and what it must keep:
 *
 *  - the maths: a scan misplaced by a known move is put back to within 5 cm and 1 degree, from the placement the
 *    editor shows, and the answer is the job's own comparison of the same pair, not a second one; under the size
 *    search the sentence says the size change too;
 *  - the read: a match reads at most NEIGHBOUR_MATCH_MAX_POINTS points of each scan, evenly through it, and still puts
 *    the known move back from a quarter of the points; place-register's own read is every point, as before;
 *  - the refusal: a pair whose walls do not line up is refused with the matcher's own reason and thresholds, and the
 *    sentence names the number measured and the number needed ("too little overlap: 48% ... needs 60%");
 *  - what it will not do: move a scan, write anything, compare scans filed under two areas, or fail on a scan with no
 *    points to read.
 *
 * The route around it (access, body, busy) runs on the real server in neighbour_match_route.test.ts.
 *
 * Run: node --test tests/unit/server/neighbour_match.test.ts
 */
import { assert, assertEquals } from './assert.ts'

import type { EditPatch, ScanManifest, WorldProject } from '../../../src/world/types.ts'
import { matricesAgree, multiplyMat4, type RegistrationProposal } from '../../../src/world/register-proposal.ts'
import { describeNeighbourFit, describeNeighbourMove, filedApart, type NeighbourMatchAnswer } from '../../../src/world/neighbour-match.ts'
import {
  answerNeighbourMatch,
  createNeighbourMatchGate,
  NEIGHBOUR_MATCH_MAX_POINTS,
  neighbourFit,
  neighbourRefusalMessage,
  parseNeighbourMatchRequest,
} from '../../../server/register/neighbour_match.ts'
import { areaRelation, comparePlacedClouds, patchedScanIds, readPlacedCloud } from '../../../server/register/place_register.ts'
import {
  MAX_ACCEPT_RMS_M,
  MAX_CORRECTION_TRANSLATION_M,
  MAX_CORRECTION_YAW_DEG,
  MAX_INLIER_RESIDUAL_M,
  MIN_OCCUPIED_CELLS,
  MIN_OVERLAP_FRACTION,
  MIN_QUERY_INLIER_SHARE,
  MIN_REFERENCE_COVERAGE,
} from '../../../server/register/scan_match.ts'
import { pointCloudGlb } from '../../fixtures/place-register/point-cloud-glb.ts'
import { corners, makeRoom, misplacementMatrix, type Misplacement } from '../../fixtures/place-register/synthetic-room.ts'
import { test } from 'node:test'

const ROOM = { width: 6, depth: 4, centre: { x: 3, z: 2 } } as const
/** Furniture no half turn maps onto itself, so the room is not symmetric (as in place_register.test.ts). */
const FURNITURE = [{ x: 1.9, z: 2.2, w: 0.8, d: 0.6, h: 0.9 }, { x: 4.5, z: 3.0, w: 1.2, d: 0.5, h: 0.5 }, { x: 5.0, z: 1.0, w: 0.7, d: 0.4, h: 1.2 }]
const room = (seed: number) => makeRoom({ ...ROOM, noiseM: 0.02, seed, boxes: FURNITURE })
/** Another room standing where the first one is: 4 by 6 m about the same middle, so the footprints overlap and the walls do not. */
const otherRoom = () => makeRoom({ width: 4, depth: 6, centre: { x: 3, z: 2 }, noiseM: 0.02, seed: 7 })
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
/**
 * A calibration error the matcher's bound covers: a 3 degree turn about the Place's origin and a shift of 30 cm along x
 * and -20 cm along z. The room's middle, 3.6 m from the origin, moves 53.8 cm, and the editor says "Moves it 54 cm".
 */
const ERROR: Misplacement = { yawDeg: 3, dx: 0.3, dz: -0.2 }
/** One it does not: a 25 degree turn and a shift of 2.5 m and 1.5 m, which moves the room's middle 3.1 m, past the 1 m and 10 degree bound. */
const FAR: Misplacement = { yawDeg: 25, dx: 2.5, dz: 1.5 }

/** How far `placement` carries the room's middle across the floor, metres. */
function middleMoved(placement: readonly number[]): number {
  const { x, z } = ROOM.centre
  return Math.hypot(placement[0]! * x + placement[8]! * z + placement[12]! - x, placement[2]! * x + placement[10]! * z + placement[14]! - z)
}

function scan(scanId: string, overrides: Partial<ScanManifest> = {}): ScanManifest {
  return {
    scanId,
    projectId: 'proj-1',
    sessionId: null,
    filename: `${scanId}.glb`,
    name: `Scan ${scanId}`,
    glbUrl: `/scans/${scanId}.glb`,
    geoPose: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null },
    localToWorld: [...IDENTITY],
    accuracyM: null,
    geoDistanceM: null,
    calibrationMethod: 'two-point-ground',
    calibrationStatus: 'provisional',
    capturedAt: '2026-11-10T09:00:00.000Z',
    pointCount: 1000,
    detectionCount: 0,
    layerIndex: [],
    status: 'ready',
    ...overrides,
  }
}

type Place = Pick<WorldProject, 'scans' | 'editPatches'>

/** The reference `a` where it belongs, and `b` (the scan to move) placed by `stored`, with each one's points in its own frame. */
async function pair(moving: Float32Array, stored: number[], over: { a?: Partial<ScanManifest>; b?: Partial<ScanManifest> } = {}) {
  const place: Place = { scans: [scan('a', over.a), scan('b', { localToWorld: stored, ...over.b })], editPatches: [] as EditPatch[] }
  const glbs = new Map<string, Uint8Array | null>([['a.glb', await pointCloudGlb(room(1))], ['b.glb', await pointCloudGlb(moving)]])
  const reads: string[] = []
  const host = { readScanGlbBytes: async (filename: string) => { reads.push(filename); return glbs.get(filename) ?? null } }
  return { place, glbs, host, reads }
}

/** How far the room's corners end up from where they belong under `placement`, metres, and the turn left over, degrees. */
function drift(placement: readonly number[]): { positionM: number; yawDeg: number } {
  let worst = 0
  for (const [x, y, z] of corners(ROOM)) {
    const px = placement[0]! * x + placement[4]! * y + placement[8]! * z + placement[12]!
    const pz = placement[2]! * x + placement[6]! * y + placement[10]! * z + placement[14]!
    worst = Math.max(worst, Math.hypot(px - x, pz - z))
  }
  return { positionM: worst, yawDeg: (Math.atan2(-placement[2]!, placement[0]!) * 180) / Math.PI }
}

/** The farthest a corner of the room moves across the floor from placement `from` to placement `to`, metres. */
function farthestMoved(from: readonly number[], to: readonly number[]): number {
  let worst = 0
  for (const [x, y, z] of corners(ROOM)) {
    const at = (m: readonly number[]) => [m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, m[2]! * x + m[6]! * y + m[10]! * z + m[14]!]
    const [ax, az] = at(from)
    const [bx, bz] = at(to)
    worst = Math.max(worst, Math.hypot(bx! - ax!, bz! - az!))
  }
  return worst
}

function body(reply: { status: number; body: unknown }): NeighbourMatchAnswer {
  assertEquals(reply.status, 200, JSON.stringify(reply.body))
  return reply.body as NeighbourMatchAnswer
}

// ─── The maths ───────────────────────────────────────────────────────────────

test('known move: a scan misplaced by a 3 degree turn and a 30 cm, -20 cm shift, its middle 54 cm off, is put back to within 5 cm and 1 degree, and nothing is moved or written', async () => {
  const { place, host } = await pair(room(2), misplacementMatrix(ERROR))
  const before = structuredClone(place)
  assert(Math.abs(middleMoved(misplacementMatrix(ERROR)) - 0.538) < 0.001, 'the error moves the room\'s middle 53.8 cm')
  const answer = body(await answerNeighbourMatch(place, { scanId: 'b', referenceScanId: 'a' }, host))

  assertEquals(answer.status, 'proposed', answer.message)
  assertEquals(answer.reason, null)
  assertEquals(answer.from, misplacementMatrix(ERROR), 'with no placement sent, the match starts where the Place has the scan')
  const left = drift(answer.matrix!)
  assert(left.positionM < 0.05 && Math.abs(left.yawDeg) < 1, `${(left.positionM * 100).toFixed(1)} cm and ${left.yawDeg.toFixed(2)} degrees left over`)
  // The move reported is the one the error needs undone: a 3 degree turn back, and the middle 54 cm back.
  assert(Math.abs(Math.abs(answer.move!.yawDeg) - ERROR.yawDeg) < 1, `${answer.move!.yawDeg} degrees`)
  assert(Math.abs(answer.move!.translationM - middleMoved(misplacementMatrix(ERROR))) < 0.02, `${answer.move!.translationM} m`)
  assertEquals(answer.move!.sizeRatio, 1, 'the two sessions ran in the same units, so the size is not searched')
  // How far the scan's farthest wall moves, which a turn makes more than the middle's move: about as far as the room's
  // corners move from `from` to the proposed placement (the matcher leaves out the outermost hundredth of the cells).
  const corner = farthestMoved(answer.from, answer.matrix!)
  assert(answer.move!.maxShiftM! > answer.move!.translationM, `${answer.move!.maxShiftM} m, more than the middle's ${answer.move!.translationM} m`)
  assert(Math.abs(answer.move!.maxShiftM! - corner) < 0.05, `${answer.move!.maxShiftM} m against the corners' ${corner} m`)

  // The fit: the inliers, of how many, and the RMS gap, inside the matcher's own limits.
  const fit = answer.fit!
  assert(fit.inliers > 0 && fit.inliers <= fit.cells, JSON.stringify(fit))
  assertEquals(fit.inliers, Math.round(fit.overlapFraction * fit.cells), 'the count and the share are about the same scan')
  assert(fit.overlapFraction >= MIN_OVERLAP_FRACTION)
  assert(fit.rmsM !== null && fit.rmsM <= MAX_ACCEPT_RMS_M, `${fit.rmsM} m`)
  assertEquals(answer.message, `Lines up with "Scan a". ${describeNeighbourMove(answer.move!)} ${describeNeighbourFit(fit)}`)

  assertEquals(place, before, 'a match is a suggestion: no scan moved and no patch was written')
})

test('known move: the answer is the place-register job\'s comparison of the same two scans, applied to where the scan starts', async () => {
  const { place, host } = await pair(room(2), misplacementMatrix(ERROR))
  const answer = body(await answerNeighbourMatch(place, { scanId: 'b', referenceScanId: 'a' }, host))
  const [reference, moving] = place.scans as [ScanManifest, ScanManifest]
  const job = await comparePlacedClouds((await readPlacedCloud(host, moving))!, [{
    scan: reference,
    load: async () => (await readPlacedCloud(host, reference))!.positions,
  }], { patchedScanIds: patchedScanIds(place.editPatches) })
  assertEquals(job!.proposal.status, 'proposed')
  assert(matricesAgree(answer.matrix, multiplyMat4(job!.proposal.transform!, moving.localToWorld)), 'the same correction, on the same placement')
  assertEquals(answer.fit, neighbourFit(job!.proposal))
})

test('the placement the editor shows is where the match starts: a scan dragged near its place is matched, the same scan left far off is not', async () => {
  const { place, host } = await pair(room(2), misplacementMatrix(FAR))
  const farOff = body(await answerNeighbourMatch(place, { scanId: 'b', referenceScanId: 'a' }, host))
  assertEquals(farOff.status, 'refused', 'from 3.1 m and 25 degrees away the walls do not meet inside the bound')
  assertEquals(farOff.matrix, null)

  // The person drags it to about the right place and asks again, without saving the drag.
  const dragged = misplacementMatrix(ERROR)
  const seeded = body(await answerNeighbourMatch(place, { scanId: 'b', referenceScanId: 'a', placement: dragged }, host))
  assertEquals(seeded.status, 'proposed', seeded.message)
  assertEquals(seeded.from, dragged, 'the answer says where it started from')
  const left = drift(seeded.matrix!)
  assert(left.positionM < 0.05 && Math.abs(left.yawDeg) < 1, `${(left.positionM * 100).toFixed(1)} cm and ${left.yawDeg.toFixed(2)} degrees left over`)
  assertEquals(place.scans[1]!.localToWorld, misplacementMatrix(FAR), 'the stored placement is still the one the Place had')
})

// ─── Refusing a poor fit ─────────────────────────────────────────────────────

test('a poor fit is refused as too little overlap, with the share measured and the share needed, and no placement', async () => {
  const { place, host } = await pair(otherRoom(), [...IDENTITY])
  const answer = body(await answerNeighbourMatch(place, { scanId: 'b', referenceScanId: 'a' }, host))
  assertEquals(answer.status, 'refused')
  assertEquals(answer.reason, 'low-overlap')
  assertEquals(answer.matrix, null, 'a refusal carries nothing that could be applied by accident')
  const fit = answer.fit!
  assert(fit.overlapFraction < MIN_OVERLAP_FRACTION, `${fit.overlapFraction}`)
  assertEquals(
    answer.message,
    `Too little overlap: ${Math.floor(fit.overlapFraction * 100)}% of the smaller scan lines up with "Scan a", and a match needs ${MIN_OVERLAP_FRACTION * 100}%.`,
  )
})

test('the refusal threshold is the job\'s: for each pair, the match refuses exactly when place-register refuses, for the same reason', async () => {
  const cases: Array<[string, Float32Array, number[]]> = [
    ['a known move', room(2), misplacementMatrix(ERROR)],
    ['another room', otherRoom(), [...IDENTITY]],
    ['too far off', room(2), misplacementMatrix(FAR)],
  ]
  for (const [label, cloud, stored] of cases) {
    const { place, host } = await pair(cloud, stored)
    const answer = body(await answerNeighbourMatch(place, { scanId: 'b', referenceScanId: 'a' }, host))
    const [reference, moving] = place.scans as [ScanManifest, ScanManifest]
    const job = await comparePlacedClouds((await readPlacedCloud(host, moving))!, [{
      scan: reference,
      load: async () => (await readPlacedCloud(host, reference))!.positions,
    }], { patchedScanIds: patchedScanIds(place.editPatches) })
    assertEquals(answer.status, job!.proposal.status, label)
    assertEquals(answer.reason, job!.proposal.reason, label)
  }
})

/** A refusal as the matcher returns one, with the measurements a sentence reads. */
function refused(reason: RegistrationProposal['reason'], over: Partial<RegistrationProposal> = {}, details: Partial<RegistrationProposal['details']> = {}): RegistrationProposal {
  return {
    status: 'refused',
    transform: null,
    overlapFraction: 0.7,
    inlierResidualM: 0.03,
    score: 0.2,
    boundedCorrection: null,
    reason,
    ...over,
    details: {
      movingCells: 500,
      referenceCells: 800,
      movingMatchedFraction: 0.7,
      referenceMatchedFraction: 0.5,
      distinctiveness: 1,
      fit: 1,
      peakRatio: 0.2,
      nearBestReachM: 0.3,
      verticalChecked: true,
      searchedTranslationM: 2.2,
      searchedYawDeg: 20,
      evidence: { fieldScore: 0.9, observability: 0.3, queryInlierShare: 0.7, referenceCoverage: 0.3, inlierRmsM: 0.03 },
      ...details,
    },
  }
}

test('each refusal says which check failed, the number measured and the number needed, read from the matcher\'s own constants', () => {
  // Just under the overlap gate is not rounded up to it.
  assertEquals(
    neighbourRefusalMessage(refused('low-overlap', { overlapFraction: 0.5999 }), 'Kitchen'),
    'Too little overlap: 59% of the smaller scan lines up with "Kitchen", and a match needs 60%.',
  )
  assertEquals(MIN_OVERLAP_FRACTION, 0.6, 'the sentence above is about this threshold')
  // Past the gate, a starting value the pair missed: the narrower scan's share, or the coverage of the other.
  const inliers = refused('low-overlap', {}, { startingValues: { passed: false, failed: ['query-inliers', 'reference-coverage'] } })
  assertEquals(neighbourRefusalMessage(inliers, 'Kitchen'),
    `Too little overlap: 70% of the narrower scan's wall cells line up with the other, and a match needs ${MIN_QUERY_INLIER_SHARE * 100}%.`)
  const coverage = refused('low-overlap', {}, { startingValues: { passed: false, failed: ['reference-coverage'] } })
  assertEquals(neighbourRefusalMessage(coverage, 'Kitchen'),
    `Too little overlap: 30% of the wider scan's walls where the two meet are lined up, and a match needs ${MIN_REFERENCE_COVERAGE * 100}%.`)
  // Footprints that cannot touch: nothing was searched, so there is no share to quote.
  const apart = refused('low-overlap', { overlapFraction: 0 }, { searchedTranslationM: 0 })
  assertEquals(neighbourRefusalMessage(apart, 'Kitchen'),
    `Too little overlap: this scan and "Kitchen" are too far apart to share a wall within the ${MAX_CORRECTION_TRANSLATION_M} m and ` +
      `${MAX_CORRECTION_YAW_DEG}° a match may move a scan. Drag it nearer the place it belongs, then match again.`)
  // A loose fit names the limit it went over: the starting value's 4.5 cm, or the matcher's own 8 cm.
  assertEquals(neighbourRefusalMessage(refused('loose-fit', { inlierResidualM: 0.0451 }), 'Kitchen'),
    `The walls do not line up closely enough: they are 4.6 cm apart (RMS), and a match needs ${(MAX_ACCEPT_RMS_M * 100).toFixed(1)} cm or less.`)
  assertEquals(neighbourRefusalMessage(refused('loose-fit', { inlierResidualM: 0.09 }), 'Kitchen'),
    `The walls do not line up closely enough: they are 9.0 cm apart (RMS), and a match needs ${(MAX_INLIER_RESIDUAL_M * 100).toFixed(1)} cm or less.`)
  assertEquals(neighbourRefusalMessage(refused('too-few-points', {}, { movingCells: 42 }), 'Kitchen'),
    `One of the scans has too few wall points to compare: 42 wall cells, and a match needs ${MIN_OCCUPIED_CELLS}.`)
  assert(neighbourRefusalMessage(refused('correction-too-large'), 'Kitchen').startsWith('It would take a bigger move than a match makes (1 m, 10°'))
  // The rest keep place-register's sentence.
  assertEquals(neighbourRefusalMessage(refused('ambiguous'), 'Kitchen'), 'The walls do not settle one position.')
})

test('the fit counts the inliers of the scan more fully lined up, which is the share the matcher calls the overlap', () => {
  const proposal = refused('low-overlap', { overlapFraction: 0.7, inlierResidualM: 0.021, score: 0.3 })
  assertEquals(neighbourFit(proposal), { inliers: 350, cells: 500, overlapFraction: 0.7, rmsM: 0.021, score: 0.3 })
  const other = refused('low-overlap', { overlapFraction: 0.75 }, { movingMatchedFraction: 0.4, referenceMatchedFraction: 0.75 })
  assertEquals(neighbourFit(other)!.inliers, 600, 'three quarters of the reference\'s 800')
  assertEquals(neighbourFit(other)!.cells, 800)
  assertEquals(neighbourFit(refused('too-few-points', {}, { searchedTranslationM: 0 })), null, 'nothing was searched, so there is no fit to show')
  assertEquals(describeNeighbourFit({ inliers: 412, cells: 520, overlapFraction: 412 / 520, rmsM: 0.0213, score: 0.8 }), '412 of 520 wall cells line up (79%), 2.1 cm apart (RMS).')
  assertEquals(describeNeighbourMove({ translationM: 0.234, yawDeg: -1.43, dyM: 0, sizeRatio: 1 }), 'Moves it 23 cm and turns it 1.4°.')
  assertEquals(describeNeighbourMove({ translationM: 0.1, yawDeg: 0.5, dyM: -0.03, sizeRatio: 1 }), 'Moves it 10 cm, down 3 cm, and turns it 0.5°.')
})

test('a size change is said from half a percent: "makes it 9% smaller" or larger, beside the height, and not below that', () => {
  assertEquals(describeNeighbourMove({ translationM: 0.38, yawDeg: -0.094, dyM: 0, sizeRatio: 0.914 }), 'Moves it 38 cm, turns it 0.1° and makes it 9% smaller.')
  assertEquals(describeNeighbourMove({ translationM: 0.38, yawDeg: 0.094, dyM: 0.02, sizeRatio: 1.1 }), 'Moves it 38 cm, up 2 cm, turns it 0.1° and makes it 10% larger.')
  assertEquals(describeNeighbourMove({ translationM: 0.2, yawDeg: 1, dyM: 0, sizeRatio: 0.995 }), 'Moves it 20 cm, turns it 1.0° and makes it 1% smaller.')
  assertEquals(describeNeighbourMove({ translationM: 0.2, yawDeg: 1, dyM: 0, sizeRatio: 0.996 }), 'Moves it 20 cm and turns it 1.0°.', 'under half a percent')
  assertEquals(describeNeighbourMove({ translationM: 0.2, yawDeg: 1, dyM: 0, sizeRatio: Number.NaN }), 'Moves it 20 cm and turns it 1.0°.', 'no size to read')
})

test('the size search: a scan made 1.10 times too big, from a session in other units, is made 9% smaller, and the sentence says so', async () => {
  const tooBig = room(2).map((v) => v * 1.1)
  const { place, host } = await pair(tooBig, [...IDENTITY], { a: { scaleMode: 'webxr-metric' }, b: { scaleMode: 'responsive-unconfigured' } })
  const answer = body(await answerNeighbourMatch(place, { scanId: 'b', referenceScanId: 'a' }, host))
  assertEquals(answer.status, 'proposed', answer.message)
  const size = Math.hypot(answer.matrix![0]!, answer.matrix![1]!, answer.matrix![2]!)
  assert(Math.abs(size - 1 / 1.1) < 0.01, `the placement scales it by ${size}`)
  assertEquals(answer.move!.sizeRatio, size, 'the move says the size the placement applies')
  assert(answer.message.includes(' and makes it 9% smaller.'), answer.message)
  assertEquals(answer.message, `Lines up with "Scan a". ${describeNeighbourMove(answer.move!)} ${describeNeighbourFit(answer.fit!)}`)
})

// ─── How much of each scan a match reads ─────────────────────────────────────

test('a match reads at most NEIGHBOUR_MATCH_MAX_POINTS points of each scan, evenly; place-register\'s read is every point, as before', async () => {
  assertEquals(NEIGHBOUR_MATCH_MAX_POINTS, 2_000_000)
  const { place, host } = await pair(room(2), [...IDENTITY])
  const reference = place.scans[0]!
  const every = [...room(1)]
  // No cap, as place-register's job reads: every point, in order, exactly as the GLB holds them.
  assertEquals(Array.from((await readPlacedCloud(host, reference))!.positions), every)
  assertEquals(Array.from((await readPlacedCloud(host, reference, {}))!.positions), every)
  assertEquals(Array.from((await readPlacedCloud(host, reference, { maxPoints: NEIGHBOUR_MATCH_MAX_POINTS }))!.positions), every, 'a room under the cap is read whole')
  // A cap of 3,300 of the room's 12,988 points reads every fourth one: 3,247 points.
  const capped = Array.from((await readPlacedCloud(host, reference, { maxPoints: 3300 }))!.positions)
  assertEquals(capped.length / 3, 3247)
  assertEquals(capped, every.filter((_, i) => Math.floor(i / 3) % 4 === 0))
})

test('known move, read through the cap: from every fourth point of each scan it is still put back to within 5 cm and 1 degree', async () => {
  const { place, host } = await pair(room(2), misplacementMatrix(ERROR))
  const whole = body(await answerNeighbourMatch(place, { scanId: 'b', referenceScanId: 'a' }, host))
  const quarter = body(await answerNeighbourMatch(place, { scanId: 'b', referenceScanId: 'a' }, host, { maxPoints: 3300 }))
  assertEquals(quarter.status, 'proposed', quarter.message)
  assert(quarter.fit!.cells < whole.fit!.cells, `fewer points fill fewer wall cells: ${quarter.fit!.cells} of ${whole.fit!.cells}, so the cap was in force`)
  const left = drift(quarter.matrix!)
  assert(left.positionM < 0.05 && Math.abs(left.yawDeg) < 1, `${(left.positionM * 100).toFixed(1)} cm and ${left.yawDeg.toFixed(2)} degrees left over`)
})

// ─── What it will not do ─────────────────────────────────────────────────────

test('scans filed under two areas are not matched, and neither GLB is read', async () => {
  const { place, host, reads } = await pair(room(2), misplacementMatrix(ERROR), { a: { areaId: 'kitchen' }, b: { areaId: 'hall' } })
  const answer = body(await answerNeighbourMatch(place, { scanId: 'b', referenceScanId: 'a' }, host))
  assertEquals([answer.status, answer.reason, answer.matrix], ['refused', 'other-area', null])
  assert(answer.message.startsWith('"Scan a" is filed under another area of this Place'), answer.message)
  assertEquals(reads, [])
  // One filed under an area and one under none is not two rooms: nothing was said about the second.
  const unfiled = await pair(room(2), misplacementMatrix(ERROR), { a: { areaId: 'kitchen' } })
  assertEquals(body(await answerNeighbourMatch(unfiled.place, { scanId: 'b', referenceScanId: 'a' }, unfiled.host)).status, 'proposed')
})

test('a scan with no points to read is a refusal that names it, not an error', async () => {
  const noMoving = await pair(room(2), misplacementMatrix(ERROR))
  noMoving.glbs.set('b.glb', null)
  const first = body(await answerNeighbourMatch(noMoving.place, { scanId: 'b', referenceScanId: 'a' }, noMoving.host))
  assertEquals([first.status, first.reason, first.message], ['refused', 'no-geometry', '"Scan b" has no points to compare.'])

  const noReference = await pair(room(2), misplacementMatrix(ERROR))
  noReference.glbs.set('a.glb', new Uint8Array([1, 2, 3]))
  const second = body(await answerNeighbourMatch(noReference.place, { scanId: 'b', referenceScanId: 'a' }, noReference.host))
  assertEquals([second.status, second.reason, second.message], ['refused', 'no-geometry', '"Scan a" has no points to compare.'])
})

test('a scan that is not in the Place is a 404, and one with no placement a 409', async () => {
  const { place, host } = await pair(room(2), misplacementMatrix(ERROR))
  assertEquals((await answerNeighbourMatch(place, { scanId: 'nope', referenceScanId: 'a' }, host)).status, 404)
  assertEquals((await answerNeighbourMatch(place, { scanId: 'b', referenceScanId: 'nope' }, host)).status, 404)
  place.scans[1]!.localToWorld = [1, 2, 3]
  assertEquals((await answerNeighbourMatch(place, { scanId: 'b', referenceScanId: 'a' }, host)).status, 409)
})

// ─── The request, and one match at a time ────────────────────────────────────

test('the request: two different scan ids, and a placement only if a scan may have it', () => {
  const placement = misplacementMatrix(ERROR)
  assertEquals(parseNeighbourMatchRequest(JSON.stringify({ scanId: 'b', referenceScanId: 'a' })), { ok: true, request: { scanId: 'b', referenceScanId: 'a' } })
  assertEquals(parseNeighbourMatchRequest(JSON.stringify({ scanId: 'b', referenceScanId: 'a', placement })), { ok: true, request: { scanId: 'b', referenceScanId: 'a', placement } })
  assertEquals(parseNeighbourMatchRequest(JSON.stringify({ scanId: 'b', referenceScanId: 'a', placement: null })), { ok: true, request: { scanId: 'b', referenceScanId: 'a' } })
  const skewed = [...placement]
  skewed[4] = 0.3
  const refusals: Array<[string, string, RegExp]> = [
    ['not JSON', '{', /not JSON/],
    ['an array', '[1]', /JSON object/],
    ['no scan', JSON.stringify({ referenceScanId: 'a' }), /scanId is required/],
    ['a number for an id', JSON.stringify({ scanId: 7, referenceScanId: 'a' }), /scanId is required/],
    ['no neighbour', JSON.stringify({ scanId: 'b' }), /referenceScanId is required/],
    ['an empty neighbour', JSON.stringify({ scanId: 'b', referenceScanId: '  ' }), /referenceScanId is required/],
    ['one scan twice', JSON.stringify({ scanId: 'a', referenceScanId: 'a' }), /cannot be matched to itself/],
    ['a skewed placement', JSON.stringify({ scanId: 'b', referenceScanId: 'a', placement: skewed }), /placement is not one a scan may have/],
    ['fifteen numbers', JSON.stringify({ scanId: 'b', referenceScanId: 'a', placement: placement.slice(1) }), /placement is not one a scan may have/],
    ['an id too long to be one', JSON.stringify({ scanId: 'x'.repeat(201), referenceScanId: 'a' }), /scanId is required/],
  ]
  for (const [label, text, message] of refusals) {
    const parsed = parseNeighbourMatchRequest(text)
    assert(!parsed.ok, label)
    if (!parsed.ok) assert(message.test(parsed.message), `${label}: ${parsed.message}`)
  }
})

test('one match at a time: the gate lets one in, keeps the next out until it leaves', () => {
  const gate = createNeighbourMatchGate()
  assertEquals(gate.tryEnter(), true)
  assertEquals(gate.tryEnter(), false, 'a second request while the first runs')
  gate.leave()
  assertEquals(gate.tryEnter(), true, 'and in again once it is done')
  gate.leave()
})

test("the editor's area rule is place-register's: two scans are filed apart exactly when areaRelation says 'different'", () => {
  // src/viewer/neighbour-match.ts chooses a neighbour with filedApart; the server refuses a pair with areaRelation.
  const areas = [undefined, null, '', '  ', 'kitchen', ' kitchen ', 'hall']
  for (const a of areas) {
    for (const b of areas) {
      assertEquals(filedApart({ areaId: a }, { areaId: b }), areaRelation({ areaId: a }, { areaId: b }) === 'different', `${a} and ${b}`)
    }
  }
})
