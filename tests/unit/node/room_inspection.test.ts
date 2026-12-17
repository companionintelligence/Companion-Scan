import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inspectRoom, inspectionCsv } from '../../../src/viewer/room-inspection.ts'
import type { FloorPlanManifest } from '../../../src/world/manifests.ts'

const summary = {
  schemaVersion: 1,
  createdAt: '2026-12-16T00:00:00Z',
  tool: 'scene-planes',
  status: 'ok',
  frame: 'scan',
  units: 'm',
  wallCount: 4,
  roomCount: 1,
  areaM2: 12,
  ceilingHeightM: 2.7,
} as const satisfies FloorPlanManifest
const polygon = [
  [0, 0],
  [4, 0],
  [4, 3],
  [0, 3],
]
const room = {
  ...summary,
  upAxis: 'y',
  floorZ: 0,
  ceilingZ: 2.7,
  rooms: [{ polygon, method: 'wall-loop' }],
  walls: polygon.map(([x1, y1], i) => ({ x1, y1, x2: polygon[(i + 1) % 4][0], y2: polygon[(i + 1) % 4][1] })),
  openings: [{ kind: 'door', x1: 1, y1: 0, x2: 1.92, y2: 0, label: '=private' }],
}

test('segments retain local coordinates, openings and estimated basis with no scene metadata', () => {
  const p = inspectRoom(room, summary)!
  assert.equal(p.area, 12)
  assert.equal(p.height, 2.7)
  assert.equal(p.edges.length, 5)
  assert.match(p.basis, /Estimated/)
  assert.match(inspectionCsv(p), /Door 1,door,1.0000,0.0000,1.9200,0.0000,0.9200,m,/)
  assert.doesNotMatch(inspectionCsv(p), /private|2026/)
})

test('incomplete or changed geometry never gets a confirmed area', () => {
  for (const partial of [
    { walls: room.walls.slice(1) },
    { rooms: [] },
    { areaM2: 42 },
    { missingCoverage: ['walls'] },
    { missingCoverage: ['floor'] },
  ]) {
    const p = inspectRoom({ ...room, ...partial }, summary)!
    assert.equal(p.area, null)
    assert.equal(p.areas.length, 0)
    assert.match(p.next, /corners/)
  }
  assert.equal(inspectRoom(room, { ...summary, missingCoverage: ['ceiling'] })!.height, null)
  assert.equal(inspectRoom({ ...room, units: 'cloud' }, summary), null)
  assert.equal(inspectRoom(null, summary), null)
  assert.equal(inspectRoom(room, { ...summary, status: 'skipped' }), null)
})

test('uncalibrated scale and invalid segments never become metres', () => {
  const p = inspectRoom(
    { ...room, units: 'session', openings: [{ kind: 'door', x1: 0, y1: 0, x2: NaN, y2: 0 }] },
    { ...summary, units: 'session' },
  )!
  assert.equal(p.unit, 'units')
  assert.equal(p.edges.length, 4)
  assert.match(p.next, /scale/)
  assert.doesNotMatch(inspectionCsv(p), /,m,|NaN/)
})
