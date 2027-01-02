import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BufferGeometry, Float32BufferAttribute, Group, Matrix4, Mesh } from 'three'
import { NodeIO } from '@gltf-transform/core'
import { cadgroundGlb, exclusion, planeDraft, roomGeometry, type RoomSource } from '../../../src/viewer/cadground-mesh.ts'
import type { ScanManifest } from '../../../src/world/types.ts'

function source(changes: Partial<ScanManifest> = {}): RoomSource {
  const root = new Group()
  root.position.x = 100 // a display offset must never enter the handoff
  const scan = {
    scanId: 'private-id', source: 'session-stream', calibrationMethod: 'two-point-ground',
    calibrationStatus: 'verified', calibrationFrameId: 'current', calibrationCheckedBy: 'constellation',
    calibrationFitPointsUsed: 3, calibrationFitRmsM: .01, scaleKind: 'metric', placementSource: 'place-frame',
    localToWorld: new Matrix4().makeTranslation(5, 0, 1).toArray(), ...changes,
  } as ScanManifest
  return { root, scan, frame: { frameId: 'current', method: 'two-point-ground' }, moved: false }
}

function surface(type = 'xr_mesh') {
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute([0,0,0, 2,0,0, 0,0,3, 77,77,77], 3))
  geometry.setAttribute('color', new Float32BufferAttribute([1,0,0, 0,1,0, 0,0,1, 1,1,1], 3))
  geometry.setIndex([0, 1, 2])
  const mesh = new Mesh(geometry)
  mesh.name = 'private-source'
  mesh.userData = { type, url: '/private-file', epoch: 0 }
  return mesh
}

test('bakes only referenced surface positions in the registered frame and drops unrelated data', async () => {
  const a = source(), b = source({ localToWorld: new Matrix4().makeTranslation(8, 0, -1).toArray() })
  const group = new Group(), child = surface()
  group.userData = child.userData
  child.userData = {}
  group.position.y = 2
  group.add(child)
  const tag = surface()
  tag.userData.label = 'private-tag'
  const overlay = new Group()
  overlay.userData.label = 'chair'
  overlay.add(surface())
  a.root.add(group, tag, overlay, surface('estimated_floor'), surface('splat'))
  b.root.add(surface('xr_plane'))
  const first = roomGeometry(a)
  assert.deepEqual(first.bounds.min.toArray(), [5, 2, 1])
  assert.deepEqual(first.bounds.max.toArray(), [7, 2, 4])
  const bytes = await cadgroundGlb([first, roomGeometry(b)])
  const doc = await new NodeIO().readBinary(bytes)
  const root = doc.getRoot()
  assert.doesNotMatch(new TextDecoder().decode(bytes), /private|chair|estimated_floor|splat/)
  assert.equal(root.listTextures().length, 0)
  assert.deepEqual(root.listMeshes()[0].listPrimitives()[0].listSemantics(), ['POSITION'])
  assert.deepEqual(Array.from(root.listAccessors()[0].getArray()!), [5,2,1, 7,2,1, 5,2,4, 8,0,-1, 10,0,-1, 8,0,2])
})

test('rejects non-metric, uncalibrated, conflicting or stale placements and never substitutes an identity pose', () => {
  for (const input of [
    source({ scaleKind: undefined }), source({ scaleKind: 'arbitrary' }), source({ scaleKind: 'estimated-metric' }),
    source({ scaleMode: 'absolute-ready' }), source({ calibrationStatus: 'uncalibrated' }),
    source({ calibrationMethod: 'ground-tap-compass' }), source({ calibrationFrameId: undefined }),
    source({ calibrationFrameId: 'old' }), { ...source(), frame: null }, source({ calibrationOutsidePlaceFrame: true }),
    source({ placementStale: true }), source({ placementSource: 'grid' }), { ...source(), moved: true },
    source({ source: 'person-capture' }), source({ localToWorld: [] }),
    source({ localToWorld: new Matrix4().makeScale(1.2, 1.2, 1.2).toArray() }),
    source({ localToWorld: new Matrix4().makeScale(-1, 1, 1).toArray() }),
  ]) {
    assert.ok(exclusion(input))
    assert.throws(() => roomGeometry(input))
  }
})

test('refuses unsupported, mixed-epoch and broken surfaces without partial downloads', async () => {
  const input = source()
  input.root.add(surface('point-cloud'))
  assert.throws(() => roomGeometry(input), /No room mesh/)
  const mesh = surface(), second = surface()
  second.userData.epoch = 1
  input.root.add(mesh, second)
  assert.throws(() => roomGeometry(input), /tracking reset/)
  input.root.remove(second)
  mesh.geometry.setIndex([0, 1, 50])
  assert.throws(() => roomGeometry(input), /Invalid surface/)
  mesh.geometry.setIndex([0, 1, 2])
  mesh.geometry.getAttribute('position').setX(0, Infinity)
  assert.throws(() => roomGeometry(input), /Invalid surface/)
  await assert.rejects(cadgroundGlb([]), /Select/)
})

test('single-visit drafts cannot mix provisional placements and use the original local pose for a mapped scan', async () => {
  const first = source({ calibrationStatus: 'provisional', placementSource: 'georeference',
    calibratedLocalToWorld: new Matrix4().identity().toArray() })
  const second = source({ calibrationCheckedBy: 'separation' })
  first.root.add(surface('xr_plane'), surface())
  second.root.add(surface())
  const one = roomGeometry(first), two = roomGeometry(second)
  assert.ok(one.standalone && two.standalone)
  assert.deepEqual(one.bounds.min.toArray(), [0,0,0])
  assert.match(planeDraft([one]), /o Plane_1\nv 0 0 0\nv 2 0 0\nv 0 0 3\nf 1 2 3/)
  assert.throws(() => planeDraft([two]), /no measured planes/)
  await assert.rejects(cadgroundGlb([one, two]), /alone/)
  assert.throws(() => planeDraft([one, two]), /alone/)
})
