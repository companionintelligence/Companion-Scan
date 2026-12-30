import assert from 'node:assert/strict'
import { test } from 'node:test'
import { matchScans } from '../../../server/register/scan_match.ts'
import type { ScanManifest } from '../../../src/world/types.ts'
import { applyStartingValues, comparePlacedClouds, placeRegisterResultText } from '../../../server/register/place_register.ts'
import { corners, makeRoom, misplace, recoveryError, rng } from '../../fixtures/place-register/synthetic-room.ts'

const size = { width: 6.2, depth: 3.5 }
const error = { yawDeg: 2, dx: .06, dz: -.04 }

// Three low clusters fill most of the footprint when all heights collapse
// onto the same map. The doorway and tall cabinet above them are still visible.
function furnished(seed: number) {
  const room = makeRoom({
    ...size, noiseM: .004, density: 300, seed,
    gaps: [{ wall: 'north', from: .3, to: 1.3 }],
    boxes: [{ x: .7, z: -.9, w: .65, d: .43, h: 2.1 }],
  })
  const points = [...room]
  const random = rng(9)
  for (const [x, z, w, d] of [[-1.5, -1.1, 2.6, 1.12], [1.7, -.4, 1.9, 1.7], [-.4, .96, 2.8, 1.2]] as const) {
    for (let i = 0; i < Math.round(w * d * 550); i++) {
      points.push(x + (random() - .5) * w, .4 + .7 * random(), z + (random() - .5) * d)
    }
  }
  return Float32Array.from(points)
}

function compare(positions: Float32Array, enabled = true) {
  return applyStartingValues(matchScans(
    { positions: furnished(5) }, { positions: misplace(positions, error) },
    { corroborateHeightBands: enabled },
  ))
}

test('separate upper bands corroborate the placement of a densely furnished metric room', () => {
  const moving = furnished(7)
  assert.equal(compare(moving, false).status, 'refused')
  const answer = compare(moving)
  assert.equal(answer.status, 'proposed')
  assert.ok(answer.transform)
  assert.equal(answer.details.heightBands?.originalReason, 'observability')
  assert.ok(answer.details.heightBands.disagreementM < .05)
  assert.equal(answer.details.heightBands.scores.length, 2)
  assert.equal(answer.details.startingValues?.passed, true)
  const actual = recoveryError(answer.transform, error, corners(size))
  assert.ok(actual.positionM < .05 && Math.abs(actual.yawDeg) < 1)
})

test('a missing or inconsistent upper band cannot rescue weak whole-room evidence', () => {
  for (const shift of [0, .16]) {
    const moving = furnished(7)
    for (let i = 0; i < moving.length; i += 3) {
      if (moving[i + 1]! >= 1.58) {
        if (!shift) moving[i + 1] = 2.6
        else moving[i] += shift
      }
    }
    const answer = compare(moving)
    assert.equal(answer.status, 'refused')
    assert.equal(answer.transform, null)
    assert.equal(answer.details.heightBands, undefined)
  }
})

test('Place registration limits retries to measured units and describes the partial evidence', async () => {
  const scan = (scanId: string, metric: boolean): ScanManifest => ({
    scanId, projectId: 'project', sessionId: null, filename: scanId + '.glb', name: scanId,
    glbUrl: '/scans/' + scanId + '.glb',
    geoPose: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null },
    localToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    accuracyM: null, geoDistanceM: null, calibrationMethod: 'two-point-ground',
    calibrationStatus: 'provisional', capturedAt: '2026-11-10T09:00:00.000Z',
    pointCount: 1000, detectionCount: 0, layerIndex: [], status: 'ready',
    ...(metric ? { scaleMode: 'webxr-metric' } : {}),
  })
  for (const metric of [false, true]) {
    const moving = { scan: scan('moving', metric), positions: misplace(furnished(7), error) }
    const result = await comparePlacedClouds(moving, [{ scan: scan('first', metric), load: async () => furnished(5) }])
    assert.ok(result)
    assert.equal(result.proposal.status, metric ? 'proposed' : 'refused')
    assert.equal(Boolean(result.comparisons[0]?.heightBands), metric)
    if (metric) assert.match(placeRegisterResultText(result), /weaker of two upper sections/)
  }
})
