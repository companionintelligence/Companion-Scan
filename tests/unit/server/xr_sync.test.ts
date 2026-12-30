import assert from 'node:assert/strict'
import test from 'node:test'
import { buildScenePlan, scenePlanSource } from '../../../server/floor_plan.ts'
import { sanitiseUploadMetadata } from '../../../server/world/patch_validate.ts'
import { xrSyncStatus } from '../../../server/world/xr_sync.ts'

function sample() {
  const pose = {
    position: { x: 3, y: -1.5, z: 1 },
    rotation: { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 },
  }
  const plane = {
    semanticLabel: 'floor',
    rawSemanticLabel: 'FLOOR',
    orientation: 'horizontal',
    epoch: 4,
    source: 'meta-openxr',
    pose,
    polygon: [
      [-2, -1],
      [2, -1],
      [2, 1],
      [-2, 1],
    ],
    outline: [
      [2, -1.5, 3],
      [2, -1.5, -1],
      [4, -1.5, -1],
      [4, -1.5, 3],
    ],
  }
  return {
    generator: 'companion-unity-scan',
    sceneGraph: {
      source: plane.source,
      planes: [plane],
      floorY: -1.5,
      epoch: 4,
      syncAnchor: {
        label: 'Sync point',
        position: { ...pose.position },
        epoch: 4,
        forward: { x: 0, y: 0, z: -1 },
      },
      syncTarget: { x: 3, y: -1.5, z: 0.4 },
    },
  }
}

test('Aura mark at 60 cm survives upload, rotates with the measured floor and reaches the plan', () => {
  const sidecar = sample()
  const raw = JSON.stringify(sidecar)
  const result = sanitiseUploadMetadata(raw)
  assert.equal(result.syncPointStatus, 'saved')
  assert.equal(result.metadata, raw)
  const plan = buildScenePlan(scenePlanSource(JSON.parse(result.metadata))!)
  assert.deepEqual(plan.syncAnchor, sidecar.sceneGraph.syncAnchor)
  assert.equal(plan.measuredEpoch, 4)
  assert.equal(plan.objects?.filter((o) => o.label === 'Sync point').length, 1)
})

test('Native Quest marks and unmarked Unity scenes keep their existing contract', () => {
  const {
    sceneGraph: { syncTarget, syncAnchor, ...room },
  } = sample()
  const native = { sceneGraph: { ...room, syncAnchor } }
  assert.equal(xrSyncStatus(native), undefined)
  assert.deepEqual(scenePlanSource(native)?.syncAnchor, syncAnchor)
  const unmarked = { generator: sample().generator, sceneGraph: room }
  assert.equal(sanitiseUploadMetadata(JSON.stringify(unmarked)).syncPointStatus, undefined)
})

test('A position on the shared measured edge survives export rounding', () => {
  const s = sample()
  s.sceneGraph.syncTarget.x = s.sceneGraph.syncAnchor.position.x = 4
  assert.equal(xrSyncStatus(s), 'saved')
})

const changes: Record<string, (s: ReturnType<typeof sample>) => void> = {
  missing: (s) => Reflect.deleteProperty(s.sceneGraph, 'syncTarget'),
  separate: (s) => {
    const first = s.sceneGraph.planes[0]!
    const second = structuredClone(first)
    first.polygon = second.polygon = [
      [-0.2, -1],
      [0.2, -1],
      [0.2, 1],
      [-0.2, 1],
    ]
    Reflect.deleteProperty(first, 'outline')
    Reflect.deleteProperty(second, 'outline')
    second.pose.position.z = 0.4
    s.sceneGraph.planes.push(second)
  },
  short: (s) => {
    s.sceneGraph.syncTarget.z = 0.401
  },
  outside: (s) => {
    s.sceneGraph.syncTarget.z = -1.1
  },
  origin: (s) => {
    s.sceneGraph.syncAnchor.position.z = 3.01
  },
  rotated: (s) => {
    s.sceneGraph.syncAnchor.forward.z = 1
  },
  floating: (s) => {
    s.sceneGraph.syncTarget.y += 0.2
  },
  wrongEpoch: (s) => {
    s.sceneGraph.planes[0]!.epoch++
  },
  stale: (s) => {
    s.sceneGraph.syncAnchor.epoch--
  },
  mixed: (s) => Object.assign(s, { frameEpochs: { currentEpoch: 4, mixedEpochs: true } }),
  extent: (s) => Object.assign(s.sceneGraph.planes[0]!, { boundary: 'extent' }),
  estimate: (s) => Object.assign(s.sceneGraph.planes[0]!, { estimated: true }),
  inferred: (s) => Object.assign(s.sceneGraph.planes[0]!, { boundary: 'inferred' }),
  corrupt: (s) => {
    s.sceneGraph.planes[0]!.polygon[1] = [1]
  },
  conflict: (s) => {
    s.sceneGraph.planes[0]!.outline[1] = [0, 0, 0]
  },
  wall: (s) => {
    s.sceneGraph.planes[0]!.semanticLabel = 'wall'
  },
  malformed: (s) => Object.assign(s.sceneGraph, { syncTarget: { x: 3, y: -1.5 } }),
  collinear: (s) => {
    const floor = s.sceneGraph.planes[0]!
    // Both endpoints touch an edge, but there is no measured floor area.
    floor.polygon = [[-1, 0], [0, 0], [1, 0]]
    Reflect.deleteProperty(floor, 'outline')
  },
  invalidRotation: (s) => {
    const floor = s.sceneGraph.planes[0]!
    floor.pose.rotation.w *= 2
    floor.pose.rotation.y *= 2
    Reflect.deleteProperty(floor, 'outline')
  },
  shiftedHeight: (s) => {
    s.sceneGraph.planes[0]!.pose.position.y += 0.015
    Reflect.deleteProperty(s.sceneGraph.planes[0]!, 'outline')
  },
  wrongSource: (s) => {
    s.sceneGraph.source = 'webxr'
  },
  mixedSource: (s) => {
    s.sceneGraph.planes[0]!.source = 'arkit'
  },
  wrongObjectEpoch: (s) => {
    const other = structuredClone(s.sceneGraph.planes[0]!)
    other.semanticLabel = 'table'
    other.epoch--
    s.sceneGraph.planes.push(other)
  },
  incompatibleOutline: (s) => {
    // Both hits pass on the polygon, but the retained plan outline excludes them.
    s.sceneGraph.syncTarget.x = s.sceneGraph.syncAnchor.position.x = 4
    for (const v of s.sceneGraph.planes[0]!.outline) if (v[0] === 4) v[0] = 3.992
  },
}
for (const [name, mutate] of Object.entries(changes)) {
  test('Aura rejects ' + name + ' floor marks without dropping the walk', () => {
    const s = sample()
    mutate(s)
    assert.equal(scenePlanSource(s)?.syncAnchor, undefined)
    const result = sanitiseUploadMetadata(JSON.stringify({ ...s, syncPointStatus: 'saved' }))
    assert.equal(result.syncPointStatus, 'rejected')
    const saved = JSON.parse(result.metadata)
    assert.equal(saved.syncPointStatus, 'rejected')
    assert.equal(saved.sceneGraph.syncAnchor, undefined)
    assert.equal(saved.sceneGraph.syncTarget, undefined)
    assert.deepEqual(saved.sceneGraph.planes, s.sceneGraph.planes)
  })
}

test('Rotated and translated Unity export aligns a second visit by its floor mark', async () => {
  const { fitRooms, placePoint } = await import('../../../src/shared/room-sync.ts')
  // Geometry-only slice of ScanExport.Build, with a synthetic 4 m square room.
  const { default: data } = await import('./fixtures/xr_mark_room.json', { with: { type: 'json' } })
  const receipt = sanitiseUploadMetadata(JSON.stringify(data))
  assert.equal(receipt.syncPointStatus, 'saved')
  const base = buildScenePlan(scenePlanSource(JSON.parse(receipt.metadata))!)
  assert.equal(base.areaM2, 16)
  assert.equal(base.wallCount, 4)
  assert.deepEqual(base.syncAnchor, data.sceneGraph.syncAnchor)
  const moving = structuredClone(base)
  const point = (x: number, v: number): [number, number] => [2 - v, 1 + x]
  for (const room of moving.rooms) room.polygon = room.polygon.map(([x, v]) => point(x, v))
  for (const w of moving.walls) {
    const [x1, y1] = point(w.x1, w.y1),
      [x2, y2] = point(w.x2, w.y2)
    Object.assign(w, { x1, y1, x2, y2 })
  }
  moving.floorZ = -1.4
  moving.measuredEpoch = 11
  moving.syncAnchor = {
    epoch: 11,
    label: 'Sync point',
    position: { x: 1.75, y: -1.4, z: -1.5 },
    forward: { x: -1, y: 0, z: 0 },
  }
  const fit = fitRooms(base, moving)
  assert.equal(fit?.method, 'sync point')
  assert.ok(fit && fit.errorM < 0.001)
  const aligned = placePoint(fit, moving.syncAnchor.position)
  assert.ok(Math.hypot(aligned.x - 0.5, aligned.y, aligned.z + 0.25) < 0.001)
  moving.syncAnchor.position.x += 5
  assert.equal(fitRooms(base, moving), null)
})
