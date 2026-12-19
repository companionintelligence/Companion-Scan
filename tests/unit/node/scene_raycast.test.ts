/**
 * The scene tier of the resolver (src/spatial/scene-raycast.ts): a detection's 2D box cast against a room built by hand,
 * with numbers worked out on paper. The room is the one a headset's Space Setup gives: a floor, walls, and furniture as
 * volumes; meshes where a test needs triangles.
 *
 * The camera stands at (0, 1.6, 0) looking down -Z, with a 60° vertical field of view and a 4:3 image, so a point
 * (x, y, z) in front of it is at u = 0.5 + (x / -z) / (2·tan 30°·4/3), v = 0.5 - ((y - 1.6) / -z) / (2·tan 30°).
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/scene_raycast.test.ts
 */
import test from 'node:test'
import { PerspectiveCamera } from 'three'
import { resolveDetections } from '../../../src/spatial/resolver.ts'
import type { ARProvider } from '../../../src/ar/provider.ts'
import assert from 'node:assert/strict'
import {
  ADOPT_MIN_RAYS,
  WALL_OBJECT_DEPTH_M,
  castSceneRay,
  placeDetectionOnScene,
  sceneCaptureCamera,
  sceneTagMatchesLabel,
  type SceneCaptureCamera,
} from '../../../src/spatial/scene-raycast.ts'
import type { SceneMeshGeometry } from '../../../src/ar/provider.ts'
import type { Quat, SceneGraphSummary, SceneMesh, ScenePlane, SceneVolume, Vec3 } from '../../../src/world/types.ts'
import { planeOutline, polygonArea } from '../../../src/ar/scene-geometry.ts'

const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps
const nearVec = (a: Vec3, b: Vec3, eps = 1e-6) => near(a.x, b.x, eps) && near(a.y, b.y, eps) && near(a.z, b.z, eps)
const IDENTITY: Quat = { x: 0, y: 0, z: 0, w: 1 }
const S = Math.SQRT1_2
/** Local +Y (a plane's normal) turned to +Z: a wall facing into the room from z < 0. */
const FACING_PLUS_Z: Quat = { x: S, y: 0, z: 0, w: S }
const TAN30 = Math.tan(Math.PI / 6)

const CAMERA: SceneCaptureCamera = { position: { x: 0, y: 1.6, z: 0 }, quaternion: IDENTITY, fovYDeg: 60, aspect: 4 / 3 }

function plane(id: string, tag: string | null, position: Vec3, rotation: Quat, polygon: Array<[number, number]>, orientation: 'horizontal' | 'vertical'): ScenePlane {
  const pose = { position, rotation }
  return {
    id,
    semanticLabel: tag,
    rawSemanticLabel: tag,
    orientation,
    pose,
    polygon,
    outline: planeOutline(pose, polygon),
    areaM2: polygonArea(polygon),
    source: 'webxr',
  }
}

/** Floor 6 m wide (x -3..3) and 6 m deep (z -5..1); a wall at z = -4 facing the camera, 6 m wide and 2.5 m high. */
const FLOOR = plane('floor-1', 'floor', { x: 0, y: 0, z: -2 }, IDENTITY, [[-3, -3], [3, -3], [3, 3], [-3, 3]], 'horizontal')
const WALL_Z = -4
const FAR_WALL = plane('wall-1', 'wall', { x: 0, y: 1.25, z: WALL_Z }, FACING_PLUS_Z, [[-3, -1.25], [3, -1.25], [3, 1.25], [-3, 1.25]], 'vertical')

function volume(id: string, tag: string, center: Vec3, size: Vec3, rotation: Quat = IDENTITY): SceneVolume {
  return { id, semanticLabel: tag, rawSemanticLabel: tag, center, rotation, size, source: 'webxr' }
}

function room(extra: Partial<SceneGraphSummary> = {}): SceneGraphSummary {
  return {
    version: 1,
    source: 'webxr',
    floorY: 0,
    ceilingY: null,
    planes: [FLOOR, FAR_WALL],
    meshes: [],
    volumes: [],
    ...extra,
  }
}

/** The 12 triangles of an axis-aligned box, as a mesh in the scan frame. */
function boxGeometry(center: Vec3, size: Vec3): SceneMeshGeometry {
  const hx = size.x / 2
  const hy = size.y / 2
  const hz = size.z / 2
  const positions: number[] = []
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) positions.push(center.x + sx * hx, center.y + sy * hy, center.z + sz * hz)
  // Corner index = (sx > 0) * 4 + (sy > 0) * 2 + (sz > 0).
  const quads = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]]
  const indices: number[] = []
  for (const [a, b, c, d] of quads) indices.push(a!, b!, c!, a!, c!, d!)
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) }
}

function meshOf(id: string, tag: string | null, center: Vec3, size: Vec3): SceneMesh {
  return {
    id,
    semanticLabel: tag,
    rawSemanticLabel: tag,
    pose: { position: center, rotation: IDENTITY },
    boundsLocal: { min: { x: -size.x / 2, y: -size.y / 2, z: -size.z / 2 }, max: { x: size.x / 2, y: size.y / 2, z: size.z / 2 } },
    vertexCount: 8,
    triangleCount: 12,
    source: 'webxr',
  }
}

// ─── Labels ────────────────────────────────────────────────────────────────

test('a label matches a scene tag by the folded name or by its group, and by its last word', () => {
  assert.equal(sceneTagMatchesLabel('sofa', 'sofa'), true)
  assert.equal(sceneTagMatchesLabel('sofa', 'couch'), true, 'couch is folded onto sofa')
  assert.equal(sceneTagMatchesLabel('tv', 'monitor'), true)
  assert.equal(sceneTagMatchesLabel('tv', 'screen'), true, 'a Meta screen is a tv')
  assert.equal(sceneTagMatchesLabel('cabinet', 'shelf'), true, 'storage is folded onto cabinet, and shelves are storage')
  assert.equal(sceneTagMatchesLabel('cabinet', 'storage'), true)
  assert.equal(sceneTagMatchesLabel('table', 'desk'), true)
  assert.equal(sceneTagMatchesLabel('desk', 'table'), true)
  assert.equal(sceneTagMatchesLabel('table', 'coffee table'), true, 'the last word counts')
  assert.equal(sceneTagMatchesLabel('picture', 'wall art'), true)
  assert.equal(sceneTagMatchesLabel('bed', 'Bed'), true, 'case does not matter')
  assert.equal(sceneTagMatchesLabel('bed', 'sofa'), false)
  assert.equal(sceneTagMatchesLabel('table', 'chair'), false)
  assert.equal(sceneTagMatchesLabel(null, 'table'), false)
  assert.equal(sceneTagMatchesLabel('table', ''), false)
})

test('a capture camera is refused when its pose or lens is not usable', () => {
  assert.ok(sceneCaptureCamera({ position: { x: 0, y: 1, z: 0 }, rotation: IDENTITY }, 60, 0.75))
  assert.equal(sceneCaptureCamera({ position: { x: Number.NaN, y: 1, z: 0 }, rotation: IDENTITY }, 60, 0.75), null)
  assert.equal(sceneCaptureCamera({ position: { x: 0, y: 1, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 0 } }, 60, 0.75), null)
  assert.equal(sceneCaptureCamera({ position: { x: 0, y: 1, z: 0 }, rotation: IDENTITY }, 0, 0.75), null)
  assert.equal(sceneCaptureCamera({ position: { x: 0, y: 1, z: 0 }, rotation: IDENTITY }, 60, Number.NaN), null)
  assert.equal(placeDetectionOnScene(room(), { ...CAMERA, fovYDeg: 200 }, [0.4, 0.4, 0.6, 0.6], 'tv'), null)
})

// ─── Planes ────────────────────────────────────────────────────────────────

test('a box in the middle of the image, on the far wall: it sits against the wall where the centre ray meets it, thin, facing the room', () => {
  const placed = placeDetectionOnScene(room(), CAMERA, [0.4, 0.4, 0.6, 0.6], 'picture')
  assert.ok(placed)
  assert.equal(placed.placement, 'scene-plane')
  assert.equal(placed.hitTag, 'wall')
  assert.equal(placed.sceneObjectId, undefined, 'a plane is not an object to adopt')
  // The centre ray is -Z: it meets the wall at (0, 1.6, -4). The box is 0.2 of the image at 4 m.
  const w = 2 * 4 * TAN30 * (4 / 3) * 0.2
  const h = 2 * 4 * TAN30 * 0.2
  assert.ok(placed.obb)
  assert.equal(placed.obb.basis, 'bbox-at-distance')
  assert.ok(near(placed.obb.size.x, w) && near(placed.obb.size.y, h), JSON.stringify(placed.obb.size))
  assert.ok(near(placed.obb.size.z, WALL_OBJECT_DEPTH_M), 'a wall object is thin')
  assert.ok(nearVec(placed.worldPos, { x: 0, y: 1.6, z: WALL_Z + WALL_OBJECT_DEPTH_M / 2 }), JSON.stringify(placed.worldPos))
  assert.ok(nearVec(placed.worldPos, placed.obb.center))
  // Its +Z faces the room (the wall's normal), so the rotation is none for this wall.
  assert.ok(near(Math.abs(placed.obb.rotation.w), 1), JSON.stringify(placed.obb.rotation))
  assert.ok(near(placed.distanceM, 4 - WALL_OBJECT_DEPTH_M / 2))
})

test('a wall the camera sees at an angle: the box lies flat against it and turns with it', () => {
  // A wall along x = -2 facing +X (into the room), and the camera turned 90° to the left to face it.
  const turnLeft: Quat = { x: 0, y: S, z: 0, w: S }
  const sideWall = plane('wall-2', 'wall', { x: -2, y: 1.25, z: -2 }, { x: 0, y: 0, z: -S, w: S }, [[-1.25, -3], [1.25, -3], [1.25, 3], [-1.25, 3]], 'vertical')
  const placed = placeDetectionOnScene(room({ planes: [sideWall] }), { ...CAMERA, position: { x: 0, y: 1.6, z: -2 }, quaternion: turnLeft }, [0.4, 0.4, 0.6, 0.6], 'tv')
  assert.ok(placed && placed.obb)
  assert.ok(nearVec(placed.obb.center, { x: -2 + WALL_OBJECT_DEPTH_M / 2, y: 1.6, z: -2 }), JSON.stringify(placed.obb.center))
  // The box's +Z is the wall's normal, +X.
  const q = placed.obb.rotation
  const zx = 2 * (q.x * q.z + q.w * q.y)
  assert.ok(near(zx, 1, 1e-9), `box +Z is (${zx}, …): ${JSON.stringify(q)}`)
})

test('the image\'s aspect spreads the rays: a box on the right of the image lands to the right on the wall', () => {
  const placed = placeDetectionOnScene(room(), CAMERA, [0.8, 0.45, 0.9, 0.55], 'picture')
  assert.ok(placed)
  // The centre ray goes through u = 0.85: x / 4 = (2·0.85 - 1)·tan 30°·4/3.
  const x = 4 * (2 * 0.85 - 1) * TAN30 * (4 / 3)
  assert.ok(near(placed.worldPos.x, x, 1e-6), `${placed.worldPos.x} against ${x}`)
  assert.ok(near(placed.obb!.size.x, 2 * 4 * TAN30 * (4 / 3) * 0.1), 'off-axis perspective uses depth along the optical axis')
  const squeezed = placeDetectionOnScene(room(), { ...CAMERA, aspect: 0.75 }, [0.8, 0.45, 0.9, 0.55], 'picture')
  assert.ok(squeezed && squeezed.worldPos.x < x, 'a narrower image puts the same fraction nearer the middle')
})

test('a box low in the image, whose bottom row of rays lands on the floor: it stands on the floor there, sized at that distance', () => {
  const placed = placeDetectionOnScene(room(), CAMERA, [0.4, 0.7, 0.6, 0.95], 'chair')
  assert.ok(placed)
  assert.equal(placed.placement, 'scene-plane')
  // The bottom middle ray goes through v = 0.7 + 0.8·0.25 = 0.9: direction (0, -0.8·tan 30°, -1), normalised.
  const dy = -(2 * 0.9 - 1) * TAN30
  const len = Math.hypot(dy, 1)
  const t = 1.6 / (-dy / len)
  const baseZ = -t / len
  // The optical depth sets apparent size. The room wall limits the back of the box.
  const w = 2 * -baseZ * TAN30 * (4 / 3) * 0.2
  const h = 2 * -baseZ * TAN30 * 0.25
  const depth = baseZ - WALL_Z
  assert.ok(placed.obb)
  assert.ok(near(placed.obb.size.x, w) && near(placed.obb.size.y, h) && near(placed.obb.size.z, depth), JSON.stringify(placed.obb.size))
  assert.ok(near(placed.obb.center.y, h / 2), 'its bottom is on the floor')
  assert.ok(near(placed.obb.center.z, baseZ - depth / 2), 'its front is where the bottom ray met the floor')
  assert.ok(near(placed.obb.center.x, 0))
})

test('rays that meet nothing, or meet the room only past 5 m, place nothing: the resolver goes on to its own tiers', () => {
  assert.equal(placeDetectionOnScene(room(), CAMERA, [0.4, 0.05, 0.6, 0.15], 'lamp'), null, 'above the wall there is nothing')
  const deep = room({ planes: [plane('wall-far', 'wall', { x: 0, y: 1.25, z: -7 }, FACING_PLUS_Z, [[-3, -1.25], [3, -1.25], [3, 1.25], [-3, 1.25]], 'vertical')] })
  assert.equal(placeDetectionOnScene(deep, CAMERA, [0.4, 0.4, 0.6, 0.6], 'picture'), null, 'a wall 7 m away is past the depth window')
  assert.equal(placeDetectionOnScene(room({ planes: [] }), CAMERA, [0.4, 0.4, 0.6, 0.6], 'picture'), null, 'an empty scene')
  assert.equal(placeDetectionOnScene(room(), CAMERA, [0.5, 0.5, 0.5, 0.5], 'picture'), null, 'a box with no area')
  assert.equal(placeDetectionOnScene(room(), CAMERA, [Number.NaN, 0, 1, 1] as [number, number, number, number], 'picture'), null)
})

test('a polygon is a polygon, not its bounds: a ray past an L-shaped floor\'s notch misses it', () => {
  // An L: the square -1..1 with its x > 0, z < 0 quarter cut out, at floor height, under the camera.
  const notched = plane('floor-l', 'floor', { x: 0, y: 0, z: -2 }, IDENTITY, [[-1, -1], [0, -1], [0, 0], [1, 0], [1, 1], [-1, 1]], 'horizontal')
  const scene = room({ planes: [notched] })
  assert.ok(castSceneRay(scene, { x: -0.5, y: 1, z: -2.5 }, { x: 0, y: -1, z: 0 }), 'inside the L')
  assert.equal(castSceneRay(scene, { x: 0.5, y: 1, z: -2.5 }, { x: 0, y: -1, z: 0 }), null, 'in the notch')
  const hit = castSceneRay(scene, { x: 0.5, y: 1, z: -1.5 }, { x: 0, y: -2, z: 0 })
  assert.ok(hit && near(hit.distance, 1) && hit.targetId === 'floor-l' && hit.kind === 'plane' && hit.tag === 'floor')
  assert.ok(near(hit.normal.y, 1), 'the normal faces back up the ray')
})

// ─── Scene objects ─────────────────────────────────────────────────────────

/** A couch 2 m wide, 0.8 m high and 0.9 m deep, its centre 3 m ahead: in the image it spans u 0.245..0.755, v 0.70..1. */
const COUCH = volume('mesh-c-1', 'sofa', { x: 0, y: 0.4, z: -3 }, { x: 2, y: 0.8, z: 0.9 })
const COUCH_BOX: [number, number, number, number] = [0.26, 0.71, 0.74, 0.99]

test('nine rays on a volume whose tag is the label: the detection takes its measured box', () => {
  const placed = placeDetectionOnScene(room({ volumes: [COUCH] }), CAMERA, COUCH_BOX, 'couch')
  assert.ok(placed)
  assert.equal(placed.placement, 'scene-volume')
  assert.equal(placed.sceneObjectId, 'mesh-c-1')
  assert.deepEqual(placed.obb, { center: COUCH.center, rotation: IDENTITY, size: COUCH.size, basis: 'scene-volume' })
  assert.deepEqual(placed.worldPos, COUCH.center)
  assert.equal(placed.hitTag, 'sofa')
  assert.ok(near(placed.distanceM, Math.hypot(1.2, 3)))
})

test('the same rays with a label of another kind take no box: the detection is estimated where they land', () => {
  const placed = placeDetectionOnScene(room({ volumes: [COUCH] }), CAMERA, COUCH_BOX, 'bed')
  assert.ok(placed)
  assert.equal(placed.sceneObjectId, undefined)
  assert.equal(placed.obb?.basis, 'bbox-at-distance')
  assert.equal(placed.placement, 'scene-volume', 'what the rays landed on was the volume')
})

test('fewer than five rays on the object take no box', () => {
  assert.equal(ADOPT_MIN_RAYS, 5)
  // A box twice as wide as the couch, centred on it: only the middle column of rays (3 of 9) lands on the couch.
  const wide = placeDetectionOnScene(room({ volumes: [volume('v-narrow', 'sofa', { x: 0, y: 0.4, z: -3 }, { x: 0.5, y: 0.8, z: 0.9 })] }), CAMERA, [0.0, 0.71, 1.0, 0.99], 'sofa')
  assert.ok(wide)
  assert.equal(wide.sceneObjectId, undefined, 'three rays are not enough')
})

test('a mesh with a volume of the same id: the rays land on its triangles and the detection takes the volume\'s box', () => {
  const table = { center: { x: 0.5, y: 0.375, z: -2.5 }, size: { x: 1.2, y: 0.75, z: 0.8 } }
  const scene = room({ meshes: [meshOf('mesh-t-1', 'table', table.center, table.size)], volumes: [volume('mesh-t-1', 'table', table.center, table.size)] })
  const lookup = (id: string) => (id === 'mesh-t-1' ? boxGeometry(table.center, table.size) : null)
  // The table top's middle, seen from the camera: (0.5, 0.75, -2.5) is at u = 0.5 + 0.2/1.5396 = 0.63, v = 0.5 + 0.34/1.1547 = 0.79.
  const placed = placeDetectionOnScene(scene, CAMERA, [0.55, 0.74, 0.71, 0.88], 'desk', lookup)
  assert.ok(placed)
  assert.equal(placed.placement, 'scene-volume')
  assert.equal(placed.sceneObjectId, 'mesh-t-1')
  assert.ok(nearVec(placed.worldPos, table.center))
  // The same scene without the lookup has no triangles: the volume's box stands in, and the answer is the same.
  const boxed = placeDetectionOnScene(scene, CAMERA, [0.55, 0.74, 0.71, 0.88], 'desk')
  assert.equal(boxed?.sceneObjectId, 'mesh-t-1')
})

test('a labelled mesh with no volume is adopted as a mesh, its box upright around its bounds', () => {
  const lamp = { center: { x: 0, y: 0.8, z: -3 }, size: { x: 0.4, y: 1.6, z: 0.4 } }
  const scene = room({ meshes: [meshOf('lamp-mesh', 'lamp', lamp.center, lamp.size)] })
  const lookup = (id: string) => (id === 'lamp-mesh' ? boxGeometry(lamp.center, lamp.size) : null)
  // The lamp spans u 0.5 ± 0.2/3/1.5396 (0.457..0.543) and v from 0.5 + 0/3 (top, y = 1.6) down past the image bottom.
  const placed = placeDetectionOnScene(scene, CAMERA, [0.47, 0.52, 0.53, 0.97], 'lamp', lookup)
  assert.ok(placed)
  assert.equal(placed.placement, 'scene-mesh')
  assert.equal(placed.sceneObjectId, 'lamp-mesh')
  assert.equal(placed.obb?.basis, 'scene-mesh')
  assert.ok(placed.obb && nearVec(placed.obb.center, lamp.center) && nearVec(placed.obb.size, lamp.size))
})

test('the room mesh and structure are never adopted, however many rays land on them', () => {
  // A room mesh around the camera: its far face is 4 m ahead.
  const big = { center: { x: 0, y: 1.25, z: -1.5 }, size: { x: 6, y: 2.5, z: 5 } }
  const lookup = (id: string) => (id === 'room' ? boxGeometry(big.center, big.size) : null)
  const scene = room({ planes: [], meshes: [meshOf('room', null, big.center, big.size)] })
  const placed = placeDetectionOnScene(scene, CAMERA, [0.4, 0.4, 0.6, 0.6], 'tv', lookup)
  assert.ok(placed, 'the rays land on the room mesh from inside')
  assert.equal(placed.sceneObjectId, undefined)
  assert.equal(placed.placement, 'scene-mesh')
  const wallVolume = room({ planes: [], volumes: [volume('w', 'wall', { x: 0, y: 1.25, z: -4 }, { x: 4, y: 2.5, z: 0.1 })] })
  assert.equal(placeDetectionOnScene(wallVolume, CAMERA, [0.4, 0.4, 0.6, 0.6], 'wall')?.sceneObjectId, undefined)
})

test('a support can be a table top: a box whose bottom rays land on a volume\'s top stands on it', () => {
  const table = volume('table-1', 'table', { x: 0, y: 0.375, z: -2.5 }, { x: 1.2, y: 0.75, z: 0.8 })
  // A small box just above the table's middle, low in the image: its bottom rays land on the top face.
  const placed = placeDetectionOnScene(room({ volumes: [table] }), CAMERA, [0.47, 0.70, 0.53, 0.78], 'lamp')
  assert.ok(placed)
  assert.equal(placed.sceneObjectId, undefined, 'a lamp is not the table')
  assert.ok(placed.obb && near(placed.obb.center.y - placed.obb.size.y / 2, 0.75, 1e-6), `stands on the table top: ${JSON.stringify(placed.obb)}`)
})

test('a table top seen from above: a table runs from it down to the floor, and a lamp stands on it', () => {
  // The camera looks 60° down at a table top 0.45 m high (a plane tagged table, as Space Setup gives one without a volume).
  const down60: Quat = { x: -0.5, y: 0, z: 0, w: Math.cos(Math.PI / 6) }
  const top = plane('table-top', 'table', { x: 0, y: 0.45, z: -0.7 }, IDENTITY, [[-0.6, -0.4], [0.6, -0.4], [0.6, 0.4], [-0.6, 0.4]], 'horizontal')
  const scene = room({ planes: [top, FLOOR] })
  const camera = { ...CAMERA, quaternion: down60 }
  const table = placeDetectionOnScene(scene, camera, [0.4, 0.4, 0.6, 0.6], 'desk')
  assert.ok(table && table.obb)
  assert.ok(near(table.obb.center.y, 0.225) && near(table.obb.size.y, 0.45), `from the floor to the top: ${JSON.stringify(table.obb)}`)
  const lamp = placeDetectionOnScene(scene, camera, [0.4, 0.4, 0.6, 0.6], 'lamp')
  assert.ok(lamp && lamp.obb)
  assert.ok(near(lamp.obb.center.y - lamp.obb.size.y / 2, 0.45), `stands on the top: ${JSON.stringify(lamp.obb)}`)
})

test('a slope that is neither floor nor wall: the median hit along the centre ray, lifted out of the floor', () => {
  // A ramp at 45°, facing the camera and up, 3 m ahead. With floorY set above it, the box is lifted to stand on that floor.
  const half = Math.sin(Math.PI / 8)
  const ramp = plane('ramp', null, { x: 0, y: 1.6, z: -3 }, { x: half, y: 0, z: 0, w: Math.cos(Math.PI / 8) }, [[-2, -2], [2, -2], [2, 2], [-2, 2]], 'horizontal')
  const placed = placeDetectionOnScene(room({ planes: [ramp], floorY: 2 }), CAMERA, [0.45, 0.45, 0.55, 0.55], 'thing')
  assert.ok(placed)
  assert.equal(placed.placement, 'scene-plane')
  assert.ok(placed.obb)
  assert.ok(near(placed.obb.center.y - placed.obb.size.y / 2, 2), 'its bottom is lifted to the floor height the scene gives')
  const free = placeDetectionOnScene(room({ planes: [ramp], floorY: null }), CAMERA, [0.45, 0.45, 0.55, 0.55], 'thing')
  // The centre ray meets the ramp where it crosses the camera's height: 3 m ahead.
  assert.ok(free && near(free.worldPos.z, -3, 1e-6) && near(free.worldPos.y, 1.6, 1e-6), JSON.stringify(free?.worldPos))
})

test('targets are built once per snapshot and lookup, and a different lookup is honoured', () => {
  let asked = 0
  const table = { center: { x: 0.5, y: 0.375, z: -2.5 }, size: { x: 1.2, y: 0.75, z: 0.8 } }
  const scene = room({ meshes: [meshOf('m', 'table', table.center, table.size)] })
  const lookup = (id: string) => {
    asked++
    return id === 'm' ? boxGeometry(table.center, table.size) : null
  }
  for (let i = 0; i < 4; i++) placeDetectionOnScene(scene, CAMERA, [0.55, 0.74, 0.71, 0.88], 'table', lookup)
  assert.equal(asked, 1, 'one capture\'s boxes share the snapshot and read the mesh once')
  const noTriangles = placeDetectionOnScene(scene, CAMERA, [0.55, 0.74, 0.71, 0.88], 'table', () => null)
  assert.equal(noTriangles?.sceneObjectId, 'm', 'without its triangles (past the vertex budget) the labelled mesh is hit through its box')
  assert.equal(noTriangles?.placement, 'scene-mesh')
})

test('geometry that is not a mesh is skipped: indices past the vertices, and vertices that are not numbers', () => {
  // One triangle at z = -3, in a mesh with no tag (so no box stands in for it) and in one tagged table.
  const bare = room({ planes: [], meshes: [meshOf('bad', null, { x: 0, y: 0.4, z: -3 }, { x: 1, y: 0.8, z: 1 })] })
  const tagged = room({ planes: [], meshes: [meshOf('bad', 'table', { x: 0, y: 0.4, z: -3 }, { x: 1, y: 0.8, z: 1 })] })
  const fine = () => ({ positions: new Float32Array([0, 0, -3, 1, 0, -3, 0, 1, -3]), indices: new Uint32Array([0, 1, 2]) })
  const badIndices = () => ({ positions: new Float32Array([0, 0, -3, 1, 0, -3, 0, 1, -3]), indices: new Uint32Array([0, 1, 7]) })
  const nan = () => ({ positions: new Float32Array([Number.NaN, 0, -3, 1, 0, -3, 0, 1, -3]), indices: new Uint32Array([0, 1, 2]) })
  const ray = [{ x: 0.2, y: 0.2, z: 0 }, { x: 0, y: 0, z: -1 }] as const
  assert.ok(near(castSceneRay(bare, ray[0], ray[1], fine)?.distance ?? 0, 3), 'the triangle itself is hit')
  assert.equal(castSceneRay(bare, ray[0], ray[1], badIndices), null)
  assert.equal(castSceneRay(bare, ray[0], ray[1], nan), null)
  // The tagged mesh with bad triangles is hit through its box (its front face, 2.5 m), never through the bad triangle.
  assert.ok(near(castSceneRay(tagged, ray[0], ray[1], badIndices)?.distance ?? 0, 2.5))
  assert.ok(near(castSceneRay(tagged, ray[0], ray[1], nan)?.distance ?? 0, 2.5))
  const throwing = () => { throw new Error('no geometry') }
  assert.doesNotThrow(() => castSceneRay(bare, { x: 0, y: 0.2, z: 0 }, { x: 0, y: 0, z: -1 }, throwing))
})

test('a pointer ray: the nearest surface from 0.1 to 10 m, its object when it has one', () => {
  const scene = room({ volumes: [COUCH] })
  const down = castSceneRay(scene, { x: 1.5, y: 1, z: -1 }, { x: 0, y: -1, z: 0 })
  assert.ok(down && down.targetId === 'floor-1' && near(down.distance, 1) && down.objectId === null)
  const atCouch = castSceneRay(scene, { x: 0, y: 1.2, z: 0 }, { x: 0, y: -0.2, z: -1 })
  assert.ok(atCouch && atCouch.targetId === 'mesh-c-1' && atCouch.objectId === 'mesh-c-1' && atCouch.kind === 'volume')
  assert.ok(near(atCouch.normal.z, 1), 'the couch front faces the ray')
  assert.equal(castSceneRay(scene, { x: 0, y: 1, z: 0 }, { x: 0, y: 1, z: 0 }), null, 'nothing above')
  assert.equal(castSceneRay(scene, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 0 }), null, 'no direction')
  assert.equal(castSceneRay(scene, { x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: -1 }, undefined, { far: 4 }), null, 'the far wall is past the range asked for')
})

test('a kitchen mesh vetoes a competing chair without swallowing the cabinet or a small item in front', async () => {
  const center = { x: 0, y: 1, z: -2.5 }
  const size = { x: 1.4, y: 2, z: 0.5 }
  const mesh = meshOf('cupboard', 'cabinet', center, size)
  const geometry = boxGeometry(center, size)
  const scene = room({ planes: [FAR_WALL], meshes: [mesh] })
  const captureCamera = new PerspectiveCamera(CAMERA.fovYDeg, CAMERA.aspect)
  captureCamera.position.copy(CAMERA.position)
  let lookups = 0
  let hitTests = 0
  const provider = {
    sceneGraph: { snapshot: () => scene, meshGeometry: () => { lookups++; return geometry } },
    hitTest: () => { hitTests++; return null },
  } as unknown as ARProvider
  const bbox: [number, number, number, number] = [.33, .38, .67, .9]
  const detections = await resolveDetections([
    { label: 'dining chair', confidence: .97, description: '', bbox },
    { label: 'cabinet', confidence: .9, description: '', bbox },
    { label: 'mug', confidence: .9, description: '', bbox: [.47, .51, .53, .57] },
  ], 1, { provider, captureCamera, cameraPose: { position: CAMERA.position, rotation: IDENTITY } })
  assert.deepEqual(detections.map(d => d.label), ['cabinet', 'mug'])
  assert.equal(detections[0]?.sceneObjectId, 'cupboard')
  assert.equal(detections[0]?.obb?.basis, 'scene-mesh')
  assert.equal(detections[1]?.obb?.basis, 'bbox-at-distance')
  assert.equal(lookups, 1, 'one geometry read and validation per mesh per capture')
  assert.equal(hitTests, 0, 'a rejected proposal must not reappear through a lower tier')
})

test('a giant mug against a measured wall is dropped but a genuine close phone hit still wins', async () => {
  const captureCamera = new PerspectiveCamera(CAMERA.fovYDeg, CAMERA.aspect)
  captureCamera.position.copy(CAMERA.position)
  const scene = room({ source: 'arkit' })
  const onCup = { position: { x: 0, y: 1.6, z: -.65 }, rotation: IDENTITY, distance: .65 }
  const run = (hit: typeof onCup | null) => resolveDetections(
    [{ label: 'mug', confidence: .95, description: '', bbox: [.36, .4, .64, .6] }],
    1, {
      captureCamera,
      provider: { sceneGraph: { snapshot: () => scene }, hitTest: () => hit } as unknown as ARProvider,
      cameraPose: { position: CAMERA.position, rotation: IDENTITY },
    })
  assert.deepEqual(await run(null), [])
  assert.deepEqual((await run(onCup))[0]?.worldPos, onCup.position)
})

test('the floor and ceiling bound an estimate, keeping its world point inside the room', () => {
  const placed = placeDetectionOnScene(room({ ceilingY: 2.35 }), CAMERA, [.18, .05, .82, .97], 'mural')
  assert.ok(placed?.obb)
  assert.ok(placed.obb.center.y + placed.obb.size.y / 2 <= 2.35 + 1e-6)
  assert.ok(placed.obb.center.y - placed.obb.size.y / 2 >= -1e-6)
  assert.deepEqual(placed.worldPos, placed.obb.center)
})

test('a standing object needs foreground mesh evidence when the same rays land on a bare room wall', () => {
  const box: [number, number, number, number] = [.43, .67, .57, .83]
  const camera = { ...CAMERA }
  const onMesh = (z: number, label: string, floor = FLOOR) => {
    const center = { x: 0, y: 1.25, z }
    const size = { x: 2, y: 2.5, z: .05 }
    const scene = room({ planes: [floor, FAR_WALL], meshes: [meshOf('mesh', null, center, size)] })
    return placeDetectionOnScene(scene, camera, box, label, () => boxGeometry(center, size))
  }
  assert.equal(onMesh(-4, 'dining chair')?.rejected, 'scene-conflict')
  assert.equal(onMesh(-4.04, 'dining chair')?.rejected, 'scene-conflict', 'a 1.5 cm mesh offset still corroborates a wall')
  assert.equal(onMesh(-4.25, 'dining chair')?.rejected, undefined, 'a distant mesh is not corroboration')
  assert.equal(onMesh(-4, 'picture')?.rejected, undefined, 'a picture may lie on the wall')
  const partial = plane('small-floor', 'floor', { x: 0, y: 0, z: 0 }, IDENTITY,
    [[-1, -1], [1, -1], [1, 1], [-1, 1]], 'horizontal')
  const separate = onMesh(-3.5, 'office chair', partial)
  assert.ok(separate?.obb)
  assert.equal(separate.rejected, undefined, 'the floor has not grown to this foreground surface')
  assert.ok(separate.obb.size.z > WALL_OBJECT_DEPTH_M, 'a free-standing chair is not a flat sign')
  assert.ok(near(separate.obb.center.z + separate.obb.size.z / 2, -3.475))
})

test('estimates use loose class limits but a measured object keeps its actual size', () => {
  const wide: [number, number, number, number] = [.38, .44, .62, .56]
  assert.equal(placeDetectionOnScene(room(), CAMERA, wide, 'chair')?.rejected, 'size')
  const giant = volume('chair', 'chair', { x: 0, y: 1, z: -3 }, { x: 1.6, y: 2, z: 1 })
  const adoption = placeDetectionOnScene(room({ volumes: [giant] }), CAMERA, wide, 'chair')
  assert.equal(adoption?.rejected, undefined)
  assert.deepEqual(adoption?.obb?.size, giant.size)
})
