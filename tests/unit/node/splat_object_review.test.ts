import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import * as spark from '@sparkjsdev/spark'
import { buildDetectBoxes, parseDetectObjects } from '../../../src/viewer/splat-detect-layer.ts'
import { boxSupport, detectionEvidence } from '../../../src/viewer/splat-object-review.ts'
import { isolateSplatBox } from '../../../src/viewer/splat-viewer.ts'

const sample = {
  label: 'stool', position: { x: 1, y: -0.5, z: 2 }, scale: { x: 2, y: 1, z: 0.5 },
  rotation: { x: 0, y: 1, z: 0, w: 1 },
}

test('the overlay keeps peak evidence and reports detector hits even for repeated views', () => {
  const { labels } = buildDetectBoxes(parseDetectObjects([
    { ...sample, frames: [{ frame_idx: 4, score: 0.12 }, { frame_idx: 4, score: 0.73 }] },
    { ...sample, scale: { ...sample.scale, y: 0 } },
    { ...sample, rotation: { x: 0, y: 0, z: 0, w: 0 } },
    { ...sample, scale: { ...sample.scale, y: -1 } },
  ]))
  assert.equal(detectionEvidence(labels[0]!), '2 detector hits · Peak score 0.73')
  assert.equal(detectionEvidence(labels[1]!), 'No detection scores available.')
  assert.deepEqual(labels.map(m => m.canCrop), [true, false, false, false])
})

test('a crop follows the oriented box through its scan transform and affects one Spark mesh only', async () => {
  const mesh = new spark.SplatMesh()
  await mesh.initialized
  try {
    const parent = new THREE.Group()
    parent.rotation.x = 0.6
    parent.scale.setScalar(2)
    parent.position.set(4, 1, -9)
    const { group, labels } = buildDetectBoxes(parseDetectObjects([sample]))
    const box = labels[0]!.object
    const prior = new spark.SplatEdit()
    mesh.add(prior)
    parent.add(group, mesh)
    const restore = isolateSplatBox({ mesh, id: 'one', label: 'first' }, box, spark)
    assert.ok(restore)
    const crop = mesh.getObjectByName('splat-object-preview')
    assert.ok(crop instanceof spark.SplatEdit)
    assert.equal(crop.parent, mesh)
    const region = crop.children[0]
    assert.ok(region instanceof spark.SplatEditSdf)
    assert.equal(region.type, spark.SplatEditSdfType.BOX)
    assert.equal(region.invert, true)
    assert.equal(region.opacity, 0)
    assert.ok(Math.abs(region.quaternion.length() - 1) < 1e-10)
    for (const corner of [new THREE.Vector3(1, 1, 1), new THREE.Vector3(-1, -1, -1)]) {
      const surface = box.localToWorld(corner.clone().multiplyScalar(0.5))
      assert.ok(surface.distanceTo(region.localToWorld(corner)) < 1e-6)
    }
    restore()
    restore()
    assert.deepEqual(mesh.children, [prior])
    assert.equal(mesh.edits, null)
  } finally {
    mesh.dispose()
  }
})

test('an oriented box with no visible centers warns, while an incomplete sample only says unknown', async () => {
  const mesh = new spark.SplatMesh()
  await mesh.initialized
  try {
    const loaded = { mesh, id: 'one', label: 'first' }
    const box = buildDetectBoxes([sample]).labels[0]!.object
    const add = (x: number, z: number, opacity = 1) => mesh.pushSplat(
      new THREE.Vector3(x, -0.5, z), new THREE.Vector3(1, 1, 1), new THREE.Quaternion(), opacity, new THREE.Color(),
    )
    assert.equal(boxSupport(loaded, box), 'unknown')
    add(1, 2, 0)
    add(1.75, 2) // Outside after rotating about Y.
    assert.equal(boxSupport(loaded, box), 'empty')
    for (let i = 0; i < 8190; i++) add(5, 5)
    add(1, 2.75) // Inside but beyond the sample.
    assert.equal(boxSupport(loaded, box), 'unknown')
    mesh.packedSplats!.setSplat(0, new THREE.Vector3(1, -0.5, 2.75), new THREE.Vector3(1, 1, 1),
      new THREE.Quaternion(), 1, new THREE.Color())
    assert.equal(boxSupport(loaded, box), 'present')
  } finally {
    mesh.dispose()
  }
})
