import assert from 'node:assert/strict'
import test from 'node:test'
import { buildScenePlan, scenePlanSource } from '../../../server/floor_plan.ts'
import { sanitiseUploadMetadata } from '../../../server/world/patch_validate.ts'

function phone(source: 'arkit' | 'arcore') {
  const p = { x: 3, y: -1.5, z: 1 }
  const plane = {
    semanticLabel: 'floor', epoch: 4, source,
    pose: { position: { x: 3, y: -1.5, z: 0 }, rotation: { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 } },
    polygon: [[-2, -1], [2, -1], [2, 1], [-2, 1]],
  }
  return {
    sessionId: 'kitchen', frameEpochs: { currentEpoch: 4 },
    sceneGraph: {
      source, planes: [plane], floorY: -1.5, epoch: 4,
      syncAnchor: { label: 'Sync point', position: p, epoch: 4, forward: { x: 0, y: 0, z: -1 } },
    },
    detections: [{ origin: 'user', label: 'Sync point', worldPos: p }],
  }
}

for (const engine of ['arkit', 'arcore'] as const) {
  test(engine + ' upload and plan preserve a confirmed mark on a rotated floor without an outline', () => {
    const input = phone(engine)
    input.sceneGraph.floorY = -1.45
    const raw = JSON.stringify(input)
    assert.equal(sanitiseUploadMetadata(raw).metadata, raw)
    const plan = buildScenePlan(scenePlanSource(input)!)
    assert.equal(plan.measuredEpoch, 4)
    assert.deepEqual(plan.syncAnchor?.position, { x: 3, y: -1.45, z: 1 })
    assert.equal(plan.objects?.filter(o => o.label === 'Sync point').length, 1)
  })
  test(engine + ' stale direction is omitted from uploads and regenerated plans without losing the scan or tag', () => {
    for (const change of ['height', 'outside', 'planes', 'frame', 'tag', 'direction', 'malformed', 'nearer plane']) {
      const input = phone(engine)
      const g = input.sceneGraph
      if (change === 'height') g.floorY += 0.10
      if (change === 'outside') g.syncAnchor.position.x += 1.04
      if (change === 'planes') g.planes[0]!.epoch++
      if (change === 'frame') input.frameEpochs.currentEpoch++
      if (change === 'tag') input.detections[0]!.origin = 'vision'
      if (change === 'direction') g.syncAnchor.forward.y = 1
      if (change === 'nearer plane') {
        // A higher plane hides the original one from the phone's downward ray.
        const above = structuredClone(g.planes[0]!)
        g.syncAnchor.position.y += 0.05
        above.pose.position.y += 0.13
        g.planes.push(above)
      }
      if (change === 'malformed') g.planes[0]!.polygon.push([0])
      const stored = sanitiseUploadMetadata(JSON.stringify(input))
      assert.equal(stored.rejected, null)
      const saved = JSON.parse(stored.metadata)
      assert.equal(saved.syncPointStatus, 'rejected', change)
      assert.equal(saved.sceneGraph.syncAnchor, undefined, change)
      assert.deepEqual(saved.detections, input.detections)
      assert.deepEqual(saved.sceneGraph.planes, g.planes)
      assert.equal(scenePlanSource(input)!.syncAnchor, undefined, change)
    }
  })
}

test('mixed floor epochs have no common measured segment and an upload cannot invent a receipt', () => {
  const input = phone('arkit')
  const floor = input.sceneGraph.planes[0]!
  input.sceneGraph.planes.push({ ...floor, epoch: floor.epoch + 1 })
  assert.equal(scenePlanSource(input)?.measuredEpoch, undefined)
  for (const syncPointStatus of ['saved', 'rejected']) {
    const upload = sanitiseUploadMetadata(JSON.stringify({ syncPointStatus }))
    assert.equal(JSON.parse(upload.metadata).syncPointStatus, undefined)
    assert.equal(upload.syncPointStatus, undefined)
  }
})

for (const source of ['arkit', 'arcore'] as const) {
  test(source + ' plans isolate a supported current mark after tracking restarts, preserving the uploaded evidence', () => {
    const input = phone(source)
    const floor = input.sceneGraph.planes[0]!
    const old = { ...floor, epoch: 1 }
    const saved = {
      ...input,
      frameEpochs: { currentEpoch: 4, floorEpoch: 1, mixedEpochs: true },
      sceneGraph: {
        ...input.sceneGraph, ceilingY: 8,
        planes: [old, { ...old, semanticLabel: 'wall' }, { ...old, semanticLabel: 'ceiling' }, floor],
      },
      detections: [...input.detections, { ...input.detections[0]!, label: 'Unlocated chair', origin: 'vision' }],
    }
    const before = structuredClone(saved)
    const scene = scenePlanSource(saved)!
    const plan = buildScenePlan(scene)
    assert.equal(plan.measuredEpoch, 4)
    assert.equal(plan.syncAnchor?.epoch, 4)
    assert.equal(plan.rooms.length, 1)
    assert.equal(plan.areaM2, 8)
    assert.equal(plan.ceilingZ, null)
    assert.deepEqual(plan.objects?.map(o => o.label), ['Sync point'])
    assert.equal(scene.planes.length, 1)
    assert.deepEqual(saved, before)
    for (const change of ['unsupported', 'tag', 'current', 'future', 'unknown']) {
      const broken = structuredClone(saved)
      if (change === 'unsupported') broken.sceneGraph.planes.pop()
      if (change === 'tag') broken.detections.shift()
      if (change === 'current') broken.frameEpochs.currentEpoch++
      if (change === 'future') broken.sceneGraph.planes[0]!.epoch = 5
      if (change === 'unknown') Reflect.deleteProperty(broken.sceneGraph.planes[0]!, 'epoch')
      const plan = scenePlanSource(broken)
      assert.equal(plan?.syncAnchor, undefined, change)
      assert.equal(plan?.measuredEpoch, undefined, change)
    }
  })
}
