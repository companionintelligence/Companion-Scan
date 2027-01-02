import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { connectWalkTags, uprightTagBox, type WalkTag } from '../../../src/ar/walk-tags.ts'
import { floorHit, floorMark, rememberFloorMark, roomWithMark } from '../../../src/ar/floor-mark.ts'
import { XrWalkTags, makeRoomMask } from '../../../src/ar/xr-walk-tags.ts'
import { outlinePath } from '../../../src/ui/tag-outline.ts'
import { ArMarkLayout } from '../../../src/ui/ar-marks.ts'
import type { SceneGraphSummary, ObjectBox, Vec3 } from '../../../src/world/types.ts'
import type { SceneCapability } from '../../../src/ar/provider.ts'
import type { StoredDetection } from '../../../src/scene/store.ts'
import { castSceneRay, placeDetectionOnScene } from '../../../src/spatial/scene-raycast.ts'
import { planeOutline } from '../../../src/ar/scene-geometry.ts'

const identity = { x: 0, y: 0, z: 0, w: 1 }
const polygon: [number, number][] = [
  [-4, -4],
  [4, -4],
  [4, 4],
  [-4, 4],
]
const pose = { position: { x: 0, y: 0, z: -2 }, rotation: identity }
const floor = {
  id: 'floor-1',
  source: 'webxr' as const,
  pose,
  orientation: 'horizontal' as const,
  rawSemanticLabel: 'floor',
  semanticLabel: 'floor',
  polygon,
  outline: planeOutline(pose, polygon),
  areaM2: 64,
  epoch: 4,
}
const room: SceneGraphSummary = {
  source: 'webxr',
  version: 1,
  planes: [floor],
  meshes: [],
  volumes: [],
  floorY: 0,
  ceilingY: null,
}
const wallPose = {
  position: { x: 0, y: 1.5, z: -1 },
  rotation: { x: Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 },
}
const wallPolygon: [number, number][] = [
  [-1, -0.32],
  [1, -0.32],
  [1, 0.32],
  [-1, 0.32],
]
const wall = {
  ...floor,
  semanticLabel: 'wall',
  id: 'screen',
  orientation: 'vertical' as const,
  pose: wallPose,
  polygon: wallPolygon,
  outline: planeOutline(wallPose, wallPolygon),
}
const point = { x: 0, y: 1.4, z: -2 }
const eye = { x: 0, y: 1.6, z: 0 }
const box: ObjectBox = {
  basis: 'scene-volume',
  center: point,
  size: { x: 1, y: 0.8, z: 1 },
  rotation: identity,
}

test('a bottom row seeing floor four metres back does not drag a nearby screen behind its face', () => {
  const p = placeDetectionOnScene(
    { ...room, planes: [floor, wall] },
    { position: eye, quaternion: identity, fovYDeg: 60, aspect: 1 },
    [0.3, 0.3, 0.7, 1],
    'screen',
  )
  assert.ok(p?.obb)
  assert.ok(Math.abs(p.worldPos.z + 0.95) < 0.001)
})

test('room mask rasterizes measured geometry alone and rejects invalid indices', () => {
  const nullLookup = () => null
  const g = makeRoomMask(room, nullLookup)
  assert.equal(g?.getIndex()?.count, 6)
  const meshRoom = { ...room, planes: [], meshes: [{ id: 'mesh' }] } as unknown as SceneGraphSummary
  const tri = {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  }
  assert.equal(makeRoomMask(meshRoom, () => tri)?.getIndex()?.count, 3)
  assert.equal(
    makeRoomMask(meshRoom, () => ({ ...tri, indices: new Uint32Array([0, 1, 3]) })),
    null,
  )
  assert.equal(makeRoomMask({ ...room, planes: [] }, nullLookup), null)
})
test('gravity enclosure preserves elevation and measurement while correcting slight floor penetration', () => {
  const tilted = { ...box, rotation: { x: 0, y: 0, z: Math.sin(0.13), w: Math.cos(0.13) } }
  const result = uprightTagBox(tilted, 0)!
  assert.equal(result.rotation.x, 0)
  assert.equal(result.rotation.z, 0)
  assert.equal(result.center.y, 1.4)
  assert.ok(result.size.y > box.size.y)
  const low = { ...box, center: { ...point, y: 0.37 } }
  assert.equal(uprightTagBox(low, 0)?.center.y, 0.4)
  assert.equal(low.center.y, 0.37)
  const camera = new THREE.PerspectiveCamera(65, 1, 0.01, 100)
  const view = { left: 0, top: 0, width: 390, height: 844 }
  assert.equal(outlinePath(box, camera, view).split('M').length, 13)
  assert.equal(outlinePath({ ...box, center: { ...point, z: 0 } }, camera, view), '')
})

test('floor sync accepts coincident room mesh triangles only within the measured floor and epoch', () => {
  const mesh = { id: 'global', epoch: 4, semanticLabel: null } as SceneGraphSummary['meshes'][number]
  const both = { ...room, meshes: [mesh] }
  const tri = {
    positions: new Float32Array([-2, 0.01, 0, 2, 0.01, 0, 0, 0.01, -4]),
    indices: new Uint32Array([0, 1, 2]),
  }
  const hit = castSceneRay(both, eye, { x: 0, y: -1, z: -1 }, () => tri)!
  assert.equal(hit.kind, 'mesh')
  assert.equal(floorHit(both, hit)?.position.y, 0)
  assert.equal(floorHit(both, { ...hit, tag: 'table' }), null)
  assert.equal(floorHit(both, { ...hit, point: { ...hit.point, y: 0.05 } }), null)
  assert.equal(floorHit(both, { ...hit, point: { ...hit.point, x: 5 } }), null)
  assert.equal(floorHit({ ...both, meshes: [{ ...mesh, epoch: 5 }] }, hit), null)
})

test('sync direction needs a 60 cm baseline and one floor epoch. Removed marks are absent from export', () => {
  const origin = floorHit(room, castSceneRay(room, eye, { x: 0, y: -1, z: -1 }))!
  assert.equal(origin.epoch, 4)
  const heading = (x: number) => ({ ...origin, position: { ...origin.position, x } })
  assert.equal(floorMark(origin, heading(0.59)), null)
  assert.ok(floorMark(origin, heading(0.6)))
  assert.equal(floorMark(origin, { ...heading(2), epoch: 5 }), null)
  const mark = floorMark(origin, heading(2))!
  assert.deepEqual(mark.forward, { x: 1, y: 0, z: 0 })
  const scene = {} as SceneCapability
  const tag = { origin: 'user', label: 'Sync point', worldPos: mark.position } as StoredDetection
  rememberFloorMark(scene, mark)
  assert.equal(roomWithMark(scene, room, [tag]).syncAnchor, mark)
  assert.equal(roomWithMark(scene, room, []).syncAnchor, undefined)
  assert.equal(
    roomWithMark(scene, { ...room, planes: [{ ...floor, epoch: 5 }] }, [tag]).syncAnchor,
    undefined,
  )
})

test('a tab persists when selected, is hidden by a measured wall, and is released when removed', () => {
  const doc = { createElement: () => ({}) } as unknown as Document
  const tags: WalkTag[] = [{ key: 'spot', name: 'Cabinet', point, pinned: true, unsure: false }]
  connectWalkTags(doc, () => tags)
  const scene = new THREE.Scene()
  const tabs = new XrWalkTags(scene, doc)
  tabs.update(
    eye,
    0,
    () => room,
    () => null,
  )
  const v = (p: Vec3) => new THREE.Vector3().copy(p)
  const dir = v(tabs.state()[0]!.position).sub(v(eye)).normalize()
  const pick = () => tabs.hit(v(eye), dir, () => null)
  assert.equal(pick()?.tab.tag.key, 'spot')
  tabs.select(tags[0]!)
  tabs.update(
    eye,
    5000,
    () => ({ ...room, planes: [floor, wall] }),
    () => null,
  )
  assert.equal(tabs.state()[0]?.selected, true)
  assert.equal(pick(), null)
  tags.length = 0
  tabs.update(
    eye,
    5500,
    () => room,
    () => null,
  )
  assert.deepEqual(tabs.state(), [])
  tabs.dispose()
  assert.equal(scene.children.length, 0)
})

test('a WebXR tap cannot migrate onto a replacement camera between two tag redraws', () => {
  const doc = { createElement: () => ({}) } as unknown as Document
  const camera = { key: 'one', identity: 'A', name: 'camera', point, pinned: true, unsure: false }
  let current = camera
  connectWalkTags(doc, () => [current])
  const tabs = new XrWalkTags(new THREE.Scene(), doc)
  const update = (time: number) => tabs.update(eye, time, () => null, () => null)
  update(0)
  tabs.select(camera)
  assert.equal(tabs.selectedKey(), 'one')
  current = { ...camera, identity: 'B' }
  update(200)
  assert.equal(tabs.selectedKey(), undefined)
  assert.match(tabs.select(camera), /changed/)
  assert.equal(tabs.selectedKey(), undefined)
  tabs.select(current)
  assert.equal(tabs.selectedKey(), 'one')
  tabs.update(null, 240, () => null, () => null)
  update(260)
  assert.equal(tabs.selectedKey(), undefined)
  tabs.dispose()
})

test('a cached gold tag cannot stand in for a different target or a lost pose', () => {
  const doc = { createElement: () => ({}) } as unknown as Document
  connectWalkTags(doc, () => [{ key: 'chair', name: 'Chair', point, pinned: true, unsure: false, highlighted: true }])
  const tabs = new XrWalkTags(new THREE.Scene(), doc)
  tabs.update(eye, 0, () => null, () => null)
  assert.equal(tabs.highlightedCount(['chair']), 1)
  assert.equal(tabs.highlightedCount(['sofa']), 0)
  tabs.update(null, 50, () => null, () => null)
  assert.equal(tabs.highlightedCount(['chair']), 0)
  connectWalkTags(doc, () => [])
  tabs.update(eye, 60, () => null, () => null)
  assert.deepEqual(tabs.state(), [])
  tabs.dispose()
})

test('a visible tab through a meshed doorway is selectable even under a coarse wall plane', () => {
  const doc = { createElement: () => ({}) } as unknown as Document
  connectWalkTags(doc, () => [{ key: 'chair', name: 'Chair', point, pinned: true, unsure: false }])
  const scene = new THREE.Scene()
  const tabs = new XrWalkTags(scene, doc)
  const mesh = { id: 'room-mesh', semanticLabel: null } as SceneGraphSummary['meshes'][number]
  const mixed = { ...room, planes: [floor, wall], meshes: [mesh] }
  // The wall spans the whole doorway. Only the triangles tell us where the opening is.
  const geometry = (start: number) => () => ({
    positions: new Float32Array([start, 0, -1, 1, 0, -1, 1, 3, -1, start, 3, -1]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  })
  const origin = new THREE.Vector3().copy(eye)
  const doorway = geometry(0.2)
  tabs.update(eye, 0, () => mixed, doorway)
  const direction = new THREE.Vector3().copy(tabs.state()[0]!.position).sub(origin).normalize()
  assert.equal(tabs.hit(origin, direction, doorway)?.tab.tag.key, 'chair')
  const closed = geometry(-1)
  tabs.update(eye, 500, () => ({ ...mixed }), closed)
  assert.equal(tabs.hit(origin, direction, closed), null)
  tabs.update(eye, 1000, () => mixed, doorway)
  assert.equal(tabs.hit(origin, direction, doorway)?.tab.tag.key, 'chair')
  tabs.dispose()
})

test('manual phone names remain tappable while model suggestions rotate away', () => {
  const layout = new ArMarkLayout()
  const spot = {
    key: 'tap',
    x: 210,
    y: 360,
    distance: 1.4,
    name: 'cabinet',
    unsure: false,
    hollow: false,
    foundAt: 0,
    pinned: true,
  }
  const zone = { width: 411, height: 900, avoid: [] }
  for (const ms of [0, 3100, 6100, 11300])
    assert.equal(layout.layout([spot], zone, ms).dots[0]?.name?.text, 'cabinet')
})
