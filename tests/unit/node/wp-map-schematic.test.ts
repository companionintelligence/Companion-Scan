/**
 * A scan's plan (src/viewer/schematic-map.ts): its axes and what is drawn from the room planes, the server's floor plan
 * and the estimated floor and what is refused. Also the editor's rules for the room planes (src/viewer/editor.ts, and the
 * Add a thing tool's in src/viewer/add-object-tool.ts) and the Floor plan section's text for a plan drawn from planes
 * (src/viewer/floor-plan-layer.ts).
 *
 * The scan graphs are built by hand in the shape the scanner's export and the Unity app write (src/world/types.ts,
 * "Scene structure"; the build brief's wire conventions): `xr_plane` nodes with an `outline` in the scan frame, and
 * detection nodes with `facts` and an `obb`.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-map-schematic.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import {
  convexHull,
  planPointOf,
  readFloorPlanFile,
  scanMapData,
  scanPlan,
  segmentOfOutline,
} from '../../../src/viewer/schematic-map.ts'
import { SceneEditor } from '../../../src/viewer/editor.ts'
import { STRUCTURE_COLOUR } from '../../../src/viewer/kind-colours.ts'
import { floorPlanPanelView, floorPlanReadyText, floorPlanTool } from '../../../src/viewer/floor-plan-layer.ts'
import { createUserObjectMarker, setObjectHidden } from '../../../src/viewer/object-edits.ts'
import { AddObjectTool } from '../../../src/viewer/add-object-tool.ts'
import { sceneMeshesGroup, scenePlanesGroup } from '../../../src/export/scene-gltf.ts'
import type { ScanProvenance } from '../../../src/shared/provenance.ts'
import type { FloorPlanManifest, SceneMesh, ScenePlane } from '../../../src/world/types.ts'

const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`)

function plane(label: string | null, outline: number[][], extra: Record<string, unknown> = {}): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
  mesh.name = `plane-${label ?? 'unlabelled'}`
  mesh.userData = {
    type: 'xr_plane',
    planeId: `plane-${label ?? 'none'}-${outline.length}`,
    semanticLabel: label,
    rawSemanticLabel: label,
    orientation: outline.every((p) => p[1] === outline[0]![1]) ? 'horizontal' : 'vertical',
    outline,
    source: 'webxr',
    ...extra,
  }
  return mesh
}

/** A 4 x 3 m room: floor, one wall along the far side, a door and a table top. */
function roomScan(): THREE.Group {
  const root = new THREE.Group()
  root.userData = { scanId: 'scan-a', scope: 'scan-root', floorY: 0 }
  const planes = new THREE.Group()
  planes.name = 'scene-planes'
  planes.add(
    plane('floor', [[0, 0, 0], [4, 0, 0], [4, 0, -3], [0, 0, -3]]),
    plane('wall', [[0, 0, -3], [4, 0, -3], [4, 2.5, -3], [0, 2.5, -3]]),
    plane('door', [[1, 0, 0], [1.9, 0, 0], [1.9, 2, 0], [1, 2, 0]]),
    plane('table', [[3, 0.75, -2], [3.8, 0.75, -2], [3.8, 0.75, -2.8], [3, 0.75, -2.8]]),
  )
  // A wall with no outline, only its polygon in plane-local x, z: the node's pose puts it along x = 0 (normal +X).
  const side = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
  side.userData = { type: 'xr_plane', planeId: 'plane-side', semanticLabel: 'wall', orientation: 'vertical', polygon: [[-1.25, -1.5], [1.25, -1.5], [1.25, 1.5], [-1.25, 1.5]] }
  side.position.set(0, 1.25, -1.5)
  side.rotation.set(0, 0, -Math.PI / 2)
  planes.add(side)
  root.add(planes)

  return root
}

// ─── Axes ───────────────────────────────────────────────────────────────────

test('plan axes are (x, -z) of the scan frame', () => {
  assert.deepEqual(planPointOf({ x: 1.5, y: 0.7, z: -2 }), { u: 1.5, v: 2 })
})

// ─── One scan ───────────────────────────────────────────────────────────────

test('the room planes become floors, walls, doors and raised surfaces; a wall with only a polygon goes through its pose', () => {
  const data = scanMapData(roomScan())
  const kinds = data.planes.map((p) => p.kind).sort()
  assert.deepEqual(kinds, ['door', 'floor', 'raised', 'wall', 'wall'])
  assert.equal(data.floorY, 0)
  const plan = scanPlan(data)
  assert.equal(plan.floors.length, 1)
  assert.deepEqual(plan.openings.map(({ kind }) => kind), ['door'])
  assert.equal(plan.walls.length, 2)
  const far = plan.walls.find(([a, b]) => Math.abs(a.v - 3) < 1e-6 && Math.abs(b.v - 3) < 1e-6)!
  assert.ok(far, 'the far wall lies at v = 3 (z = -3)')
  close(Math.min(far[0].u, far[1].u), 0)
  close(Math.max(far[0].u, far[1].u), 4)
  const side = plan.walls.find(([a, b]) => Math.abs(a.u) < 1e-6 && Math.abs(b.u) < 1e-6)!
  assert.ok(side, 'the polygon-only wall lies at u = 0')
  close(Math.min(side[0].v, side[1].v), 0)
  close(Math.max(side[0].v, side[1].v), 3)
  assert.equal(plan.refused, false)
})

test('an untagged horizontal plane on the floor is floor; above it, a raised surface', () => {
  const root = new THREE.Group()
  root.userData = { floorY: -1.4 }
  root.add(
    plane(null, [[0, -1.38, 0], [2, -1.38, 0], [2, -1.38, -2]]),
    plane(null, [[0, -0.6, 0], [1, -0.6, 0], [1, -0.6, -1]]),
  )
  const data = scanMapData(root)
  assert.deepEqual(data.planes.map((p) => p.kind), ['floor', 'raised'])
})

// ─── The server's plan and the fallbacks ────────────────────────────────────

const WORKER_PLAN = {
  schemaVersion: 1, tool: 'floor-plan-worker', units: 'm', frame: 'scan', upAxis: 'y', floorZ: 0,
  walls: [{ x1: 0, y1: 0, x2: 4, y2: 0, lengthM: 4 }, { x1: 4, y1: 0, x2: 4, y2: 3, lengthM: 3 }, { x1: 'x', y1: 0, x2: 1, y2: 1 }],
  rooms: [{ polygon: [[0, 0], [4, 0], [4, 3], [0, 3]], areaM2: 12, method: 'rectilinear' }],
  openings: [{ x1: 1, y1: 0, x2: 1.9, y2: 0, kind: 'door' }, { x1: 4, y1: 1, x2: 4, y2: 2, semanticLabel: 'window' }],
}

test('a plan file is read defensively: worker-schema walls and rooms, openings by kind, anything else left out', () => {
  const plan = readFloorPlanFile(WORKER_PLAN)!
  assert.equal(plan.walls.length, 2, 'the wall with a non-number corner is left out')
  assert.equal(plan.rooms.length, 1)
  assert.deepEqual(plan.openings.map((o) => o.kind), ['door', 'window'])
  assert.equal(plan.frame, 'scan')
  const tall = readFloorPlanFile({ ceilingZ: 2.5, walls: [{ x1: 'x' }, { x1: 0, y1: 0, x2: 1, y2: 0, bottomZ: 0, topZ: 2.4 }, { x1: 0, y1: 0, x2: 0, y2: 1 }] })!
  assert.deepEqual([tall.wallHeights, tall.ceilingY], [[[0, 2.4], null], 2.5], 'heights stay with their walls')
  assert.equal(readFloorPlanFile({ error: 'Artifact not found' }), null)
  assert.equal(readFloorPlanFile(null), null)
})

test('a scan with no planes takes the walls, the rooms and the openings of its floor plan', () => {
  const plan = scanPlan(scanMapData(new THREE.Group()), readFloorPlanFile(WORKER_PLAN))
  assert.equal(plan.walls.length, 2)
  assert.deepEqual(plan.floors, [[{ u: 0, v: 0 }, { u: 4, v: 0 }, { u: 4, v: 3 }, { u: 0, v: 3 }]])
  assert.deepEqual(plan.openings.map(({ kind }) => kind), ['door', 'window'])
})

test('a scan with wall planes does not draw its floor plan\'s walls a second time', () => {
  const data = scanMapData(roomScan())
  assert.deepEqual(scanPlan(data, readFloorPlanFile({ ...WORKER_PLAN, tool: 'scene-planes' })).walls, scanPlan(data).walls)
})

test('a floor plan in the point cloud\'s own frame is refused', () => {
  const plan = scanPlan(scanMapData(new THREE.Group()), readFloorPlanFile({ ...WORKER_PLAN, frame: 'cloud', units: 'cloud' }))
  assert.deepEqual(plan, { floors: [], walls: [], openings: [], refused: true })
})

test('with no planes and no floor plan the floor is the estimated one, the area the scan covers', () => {
  const root = new THREE.Group()
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(5, 4), new THREE.MeshBasicMaterial())
  floor.rotation.x = -Math.PI / 2
  floor.position.set(1, -1.2, -2)
  floor.userData = { objectType: 'estimated_floor', tag: 'floor', y: -1.2, widthM: 5, depthM: 4 }
  root.add(floor)
  const data = scanMapData(root)
  close(data.floorY!, -1.2)
  const plan = scanPlan(data)
  assert.equal(plan.floors.length, 1)
  const us = plan.floors[0]!.map((p) => p.u)
  close(Math.min(...us), -1.5)
  close(Math.max(...us), 3.5)
})


// ─── The view and the SVG ───────────────────────────────────────────────────

test('geometry helpers: a hull, and a vertical outline as one segment', () => {
  const hull = convexHull([{ u: 0, v: 0 }, { u: 1, v: 0 }, { u: 0.5, v: 0.2 }, { u: 1, v: 1 }, { u: 0, v: 1 }])
  assert.equal(hull.length, 4)
  const segment = segmentOfOutline([{ u: 0, v: 0 }, { u: 2, v: 2 }, { u: 2, v: 2 }, { u: 0, v: 0 }])!
  close(Math.hypot(segment[1].u - segment[0].u, segment[1].v - segment[0].v), Math.hypot(2, 2))
  assert.equal(segmentOfOutline([{ u: 1, v: 1 }, { u: 1, v: 1 }]), null)
})

// ─── The editor and the room planes ─────────────────────────────────────────

test('a pick passes through a room plane to the object behind it, and a plane alone selects nothing', () => {
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100)
  camera.position.set(0, 0, 5)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld(true)
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
  wall.position.z = 2
  wall.userData = { type: 'xr_plane', semanticLabel: 'wall' }
  const object = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())
  object.userData = { label: 'sofa' }
  const scene = new THREE.Scene()
  scene.add(wall, object)
  scene.updateMatrixWorld(true)
  const editor = new SceneEditor()
  editor.setScene(scene)
  assert.equal(editor.pick(0, 0, camera), object)

  const onlyWall = new THREE.Scene()
  onlyWall.add(wall.clone())
  onlyWall.updateMatrixWorld(true)
  editor.setScene(onlyWall)
  assert.equal(editor.pick(0, 0, camera), null)
})

test('Semantic mode colours a room plane by its tag, through a hoisted mesh too', () => {
  const planeNode = new THREE.Group()
  planeNode.userData = { type: 'xr_plane', semanticLabel: 'wall' }
  const hoisted = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial())
  planeNode.add(hoisted)
  const scene = new THREE.Scene()
  scene.add(planeNode)
  const editor = new SceneEditor()
  editor.setScene(scene)
  editor.setMode('semantic')
  assert.equal((hoisted.material as THREE.MeshStandardMaterial).color.getHex(), STRUCTURE_COLOUR)
})

// ─── The Add object tool and the room planes ────────────────────────────────

const PROVENANCE = { sessionId: null, capturedAt: '2026-11-28T10:00:00.000Z' } as unknown as ScanProvenance

/** A room plane as the scanner's export writes it (scene-gltf.ts): its pose (+Y the normal), its polygon in its x, z. */
function exportedPlane(id: string, tag: string | null, at: [number, number, number], normal: [number, number, number], half: [number, number]): ScenePlane {
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...normal))
  const [hx, hz] = half
  return {
    id, semanticLabel: tag, rawSemanticLabel: tag, orientation: normal[1] === 0 ? 'vertical' : 'horizontal',
    pose: { position: { x: at[0], y: at[1], z: at[2] }, rotation: { x: q.x, y: q.y, z: q.z, w: q.w } },
    polygon: [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]], outline: [], areaM2: 4 * hx * hz, source: 'webxr',
  } as ScenePlane
}

/**
 * A Quest scan of a 4 x 2.6 x 4 m room about the origin, as exported: floor, ceiling, the two walls nearest a camera on
 * the +x, +z side, an untagged surface at table height, and the room mesh around it all, every one double-sided and
 * see-through; and a table, a detection box, in the middle.
 */
function questRoom(): { scene: THREE.Scene; table: THREE.Mesh; top: THREE.Object3D; floor: THREE.Object3D } {
  const scene = new THREE.Scene()
  const planes = scenePlanesGroup([
    exportedPlane('floor', 'floor', [0, 0, 0], [0, 1, 0], [2, 2]),
    exportedPlane('ceiling', 'ceiling', [0, 2.6, 0], [0, -1, 0], [2, 2]),
    exportedPlane('wall-z', 'wall', [0, 1.3, 2], [0, 0, -1], [2, 1.3]),
    exportedPlane('wall-x', 'wall', [2, 1.3, 0], [-1, 0, 0], [1.3, 2]),
    exportedPlane('shelf', null, [-1.5, 0.75, -1.5], [0, 1, 0], [0.4, 0.4]),
  ], PROVENANCE)!
  const box = new THREE.BoxGeometry(4.2, 2.8, 4.2).translate(0, 1.3, 0)
  const { group: meshes } = sceneMeshesGroup(
    [{ id: 'room', semanticLabel: null, rawSemanticLabel: null, source: 'webxr' } as unknown as SceneMesh],
    () => ({ positions: new Float32Array(box.getAttribute('position').array), indices: Uint32Array.from(box.index!.array) }),
    PROVENANCE,
  )
  const table = new THREE.Mesh(new THREE.BoxGeometry(1, 0.8, 0.6), new THREE.MeshBasicMaterial())
  table.position.set(0, 0.4, 0)
  table.userData = { label: 'table', objectType: 'detection', objectId: 'scan-a:table_001:lod' }
  scene.add(planes, meshes!, table)
  scene.updateMatrixWorld(true)
  return { scene, table, top: planes.getObjectByName('plane-unlabelled-5')!, floor: planes.getObjectByName('plane-floor-1')! }
}

function cameraAt(position: [number, number, number], target: [number, number, number]): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(60, 1.5, 0.01, 100)
  camera.position.set(...position)
  camera.lookAt(...target)
  camera.updateMatrixWorld(true)
  return camera
}

/** The tool's click at the pixel a point is drawn at. */
function clickAt(tool: AddObjectTool, camera: THREE.Camera, point: [number, number, number]) {
  const ndc = new THREE.Vector3(...point).project(camera)
  return tool.surfaceAt(ndc.x, ndc.y, camera)
}

test('Add object passes through the near wall, the ceiling and the room mesh to the table behind them', () => {
  const { scene, table } = questRoom()
  const tool = new AddObjectTool(() => scene)
  // Where fitCamera puts the camera for this room: outside it, above the ceiling, off to one side.
  const camera = cameraAt([3.6, 3.8, 4.7], [0, 0.4, 0])
  const hit = clickAt(tool, camera, [0, 0.4, 0])!
  assert.equal(hit.object, table, 'the table, not the wall or the outside of the room mesh in front of it')
  assert.ok(Math.abs(hit.point.x) <= 0.5 + 1e-6 && hit.point.y <= 0.8 + 1e-6 && Math.abs(hit.point.z) <= 0.3 + 1e-6, `${hit.point.toArray()} is on the table`)
})

test('Add object stands on a floor or a raised surface seen from above, never on one seen from below or on a ceiling', () => {
  const { scene, top, floor } = questRoom()
  const tool = new AddObjectTool(() => scene)
  const outside = cameraAt([3.6, 3.8, 4.7], [1.2, 0, -1.2])
  const onFloor = clickAt(tool, outside, [1.2, 0, -1.2])!
  assert.equal(onFloor.object, floor)
  close(onFloor.point.x, 1.2, 1e-4)
  close(onFloor.point.y, 0, 1e-4)
  close(onFloor.point.z, -1.2, 1e-4)
  // From above: through the room mesh and the ceiling (seen from above) to the floor.
  const above = cameraAt([0.5, 6, 0.6], [0.5, 0, 0.5])
  assert.equal(clickAt(tool, above, [0.5, 0, 0.5])?.object, floor)
  // An untagged surface at table height takes it from above.
  assert.equal(clickAt(tool, cameraAt([-1.5, 3, -0.5], [-1.5, 0.75, -1.5]), [-1.5, 0.75, -1.5])?.object, top)
  // From below the floor, and from inside the room looking up at the ceiling: nothing to stand on.
  assert.equal(clickAt(tool, cameraAt([0.5, -3, 0.6], [0.5, 0, 0.5]), [0.5, 0, 0.5]), null)
  assert.equal(clickAt(tool, cameraAt([0.5, 1.5, 0.6], [0.5, 2.6, 0.5]), [0.5, 2.6, 0.5]), null)
})

test('the inspector reports the vision model\'s label apart from the label shown now', () => {
  const node = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
  node.userData = { label: 'office chair', aiLabel: 'chair', labelSource: 'user', origin: 'vision', facts: { massG: 9000 }, factSources: { massG: 'vision' } }
  const scene = new THREE.Scene()
  scene.add(node)
  const editor = new SceneEditor()
  editor.setScene(scene)
  const data = editor.getInspectorData(node)
  assert.equal(data.label, 'office chair')
  assert.equal(data.aiLabel, 'chair')
  assert.equal(data.labelSource, 'user')
  assert.deepEqual(data.facts, { massG: 9000 })
})

// ─── The Floor plan section ─────────────────────────────────────────────────

function manifest(over: Partial<FloorPlanManifest> & Record<string, unknown> = {}): FloorPlanManifest {
  return {
    schemaVersion: 1, tool: 'floor-plan-worker', status: 'ok', createdAt: '2026-11-28T10:00:00.000Z', areaM2: 12,
    wallCount: 4, roomCount: 1, ceilingHeightM: 2.5, units: 'm', frame: 'scan',
    params: { python: 'python3', workerPath: 'floor_plan_worker.py', minWallM: 0.5 },
    ...over,
  } as FloorPlanManifest
}

test('a plan drawn from the room planes says so; a LingBot-Map plan keeps its wording', () => {
  const planes = floorPlanPanelView({ state: 'found', value: manifest({ tool: 'scene-planes' } as Record<string, unknown>) })
  assert.match(planes.status, /^Floor plan ready\. Drawn from the room planes the AR runtime reported/)
  assert.match(planes.status, /in metres\. Not surveyed\.$/)
  assert.doesNotMatch(planes.status, /LingBot/)
  assert.equal(planes.stats, '4 walls · 1 room · area 12.0 m² · ceiling 2.50 m')
  assert.equal(floorPlanTool(manifest({ tool: 'scene-planes' } as Record<string, unknown>)), 'scene-planes')
  assert.match(floorPlanReadyText('m'), /fitted to the capture's AR poses for scale and up, in metres/)
  assert.match(floorPlanReadyText('m', 'floor-plan-worker'), /LingBot-Map/)
  assert.match(floorPlanPanelView({ state: 'not-run' }).status, /^No floor plan for this scan yet/)
})
