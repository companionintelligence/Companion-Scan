/**
 * The schematic map (src/viewer/schematic-map.ts): plan axes, the frames of one and several scans, what is drawn from
 * the room planes, the server's plan and the estimated floor, refusals, footprints, hidden objects, clicks and the
 * escaped SVG. Also the editor's rules for the room planes (src/viewer/editor.ts, and the Add object tool's in
 * src/viewer/add-object-tool.ts), the map's wheel and pointer gestures (src/viewer/map-panel.ts) and the Floor plan
 * section's text for a plan drawn from planes (src/viewer/floor-plan-layer.ts).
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
  buildSchematicMap,
  convexHull,
  objectAt,
  panView,
  planPointAtPixel,
  planPointOf,
  readFloorPlanFile,
  scaleBarMeters,
  scanForPoint,
  scanMapData,
  scanPointAt,
  scanPointOf,
  schematicMapSvg,
  segmentOfOutline,
  viewToFit,
  zoomView,
  type SchematicView,
} from '../../../src/viewer/schematic-map.ts'
import { SceneEditor } from '../../../src/viewer/editor.ts'
import { floorPlanPanelView, floorPlanReadyText, floorPlanTool } from '../../../src/viewer/floor-plan-layer.ts'
import { createUserObjectMarker, setObjectHidden } from '../../../src/viewer/object-edits.ts'
import { AddObjectTool } from '../../../src/viewer/add-object-tool.ts'
import { MapGestures, wheelZoomFactor } from '../../../src/viewer/map-panel.ts'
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

function detection(label: string, position: [number, number, number], extra: Record<string, unknown> = {}, size?: [number, number, number]): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...(size ?? [0.5, 0.5, 0.5])), new THREE.MeshBasicMaterial())
  mesh.name = `${label}_001`
  mesh.position.set(...position)
  mesh.userData = { label, objectType: 'detection', objectId: `scan-a:${label}_001:lod`, ...extra }
  return mesh
}

/** A 4 x 3 m room: floor, one wall along the far side, a door, a table top, and three objects. */
function roomScan(): { root: THREE.Group; sofa: THREE.Mesh; lamp: THREE.Mesh } {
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

  const detections = new THREE.Group()
  detections.name = 'detections'
  const sofa = detection('sofa', [2, 0.4, -1.5], {
    origin: 'scene',
    obb: { center: { x: 2, y: 0.4, z: -1.5 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, size: { x: 2, y: 0.8, z: 0.9 }, basis: 'scene-volume' },
    facts: { lengthMm: 2000, widthMm: 900, heightMm: 800, colors: ['grey'] },
    factSources: { lengthMm: 'measured', widthMm: 'measured', heightMm: 'measured', colors: 'vision' },
  }, [2, 0.8, 0.9])
  const lamp = detection('lamp', [3.5, 0.2, -0.5], { placeholder: true, dimensionsEstimated: true })
  const hidden = detection('chair', [1, 0.3, -1])
  hidden.userData['hidden'] = true
  // A Unity-style node with no mesh: an empty node with extras and an obb turned 45 degrees.
  const crate = new THREE.Group()
  crate.position.set(0.5, 0.25, -0.5)
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 4)
  crate.userData = {
    label: 'crate', objectType: 'detection', objectId: 'scan-a:crate_001:lod',
    obb: { center: { x: 0.5, y: 0.25, z: -0.5 }, rotation: { x: q.x, y: q.y, z: q.z, w: q.w }, size: { x: Math.SQRT2 * 0.2, y: 0.5, z: Math.SQRT2 * 0.2 }, basis: 'bbox-at-distance' },
  }
  detections.add(sofa, lamp, hidden, crate)
  root.add(detections)
  return { root, sofa, lamp }
}

// ─── Axes ───────────────────────────────────────────────────────────────────

test('plan axes are (x, -z) of the scan frame, and back at a given height', () => {
  assert.deepEqual(planPointOf({ x: 1.5, y: 0.7, z: -2 }), { u: 1.5, v: 2 })
  assert.deepEqual(scanPointOf({ u: 1.5, v: 2 }, 0.1), { x: 1.5, y: 0.1, z: -2 })
})

// ─── One scan ───────────────────────────────────────────────────────────────

test('the room planes become floors, walls, doors and raised surfaces; a wall with only a polygon goes through its pose', () => {
  const data = scanMapData(roomScan().root)
  const kinds = data.planes.map((p) => p.kind).sort()
  assert.deepEqual(kinds, ['door', 'floor', 'raised', 'wall', 'wall'])
  assert.equal(data.floorY, 0)
  const map = buildSchematicMap([{ scanId: 'scan-a', name: 'Living room', data }])
  assert.equal(map.floors.length, 1)
  assert.equal(map.floors[0]!.source, 'planes')
  assert.equal(map.raised.length, 1)
  assert.equal(map.openings.length, 1)
  assert.equal(map.openings[0]!.kind, 'door')
  assert.equal(map.walls.length, 2)
  const far = map.walls.find((w) => Math.abs(w.a.v - 3) < 1e-6 && Math.abs(w.b.v - 3) < 1e-6)!
  assert.ok(far, 'the far wall lies at v = 3 (z = -3)')
  close(Math.min(far.a.u, far.b.u), 0)
  close(Math.max(far.a.u, far.b.u), 4)
  const side = map.walls.find((w) => Math.abs(w.a.u) < 1e-6 && Math.abs(w.b.u) < 1e-6)!
  assert.ok(side, 'the polygon-only wall lies at u = 0')
  close(Math.min(side.a.v, side.b.v), 0)
  close(Math.max(side.a.v, side.b.v), 3)
  assert.deepEqual(map.notes, [])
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

test('objects are placed in the scan frame, whatever the scan root\'s own placement', () => {
  const { root } = roomScan()
  root.position.set(50, 2, -7)
  root.rotation.y = 1.1
  const data = scanMapData(root)
  const sofa = data.objects.find((o) => o.label === 'sofa')!
  close(sofa.position.x, 2)
  close(sofa.position.y, 0.4)
  close(sofa.position.z, -1.5)
  assert.equal(sofa.origin, 'scene')
  assert.equal(sofa.factsLine, '2 × 0.9 × 0.8 m · grey')
})

test('a box sized from an obb draws its footprint, a measured one solid; a placeholder box draws a marker only', () => {
  const map = buildSchematicMap([{ scanId: 'scan-a', name: 'Room', data: scanMapData(roomScan().root) }])
  const sofa = map.objects.find((o) => o.label === 'sofa')!
  assert.equal(sofa.measured, true)
  const us = sofa.footprint!.map((p) => p.u)
  const vs = sofa.footprint!.map((p) => p.v)
  close(Math.min(...us), 1)
  close(Math.max(...us), 3)
  close(Math.min(...vs), 1.05)
  close(Math.max(...vs), 1.95)
  const lamp = map.objects.find((o) => o.label === 'lamp')!
  assert.equal(lamp.footprint, undefined)
  // The crate has no mesh: its footprint comes from the obb, turned 45 degrees, and it is an estimate.
  const crate = map.objects.find((o) => o.label === 'crate')!
  assert.equal(crate.measured, false)
  assert.equal(crate.footprint!.length, 4)
  const dist = crate.footprint!.map((p) => Math.hypot(p.u - 0.5, p.v - 0.5))
  for (const d of dist) close(d, 0.2, 1e-6)
  const svg = schematicMapSvg(map, { widthPx: 400, heightPx: 300, ...viewToFit(map.bounds, 400, 300) })
  assert.match(svg, /data-object-id="scan-a:crate_001:lod"[^>]*>(?:(?!<\/g>).)*stroke-dasharray/s, 'an estimated footprint is dashed')
})

test('a moved object\'s footprint follows the box the 3D view draws, not the obb it was exported with', () => {
  const { root, sofa } = roomScan()
  sofa.position.x += 1
  const moved = buildSchematicMap([{ scanId: 'scan-a', name: 'Room', data: scanMapData(root) }]).objects.find((o) => o.label === 'sofa')!
  close(Math.min(...moved.footprint!.map((p) => p.u)), 2)
})

test('hidden objects are left off the map, and so is an object hidden as a whole', () => {
  const { root, lamp } = roomScan()
  let labels = scanMapData(root).objects.map((o) => o.label).sort()
  assert.deepEqual(labels, ['crate', 'lamp', 'sofa'])
  setObjectHidden(lamp, true)
  labels = scanMapData(root).objects.map((o) => o.label).sort()
  assert.deepEqual(labels, ['crate', 'sofa'])
})

test('an object added by hand is on the map as a marker of its own shape', () => {
  const { root } = roomScan()
  root.add(createUserObjectMarker({ targetId: 'scan-a:user-1', scanId: 'scan-a', label: 'mug', position: { x: 3.4, y: 0.75, z: -2.4 }, patchId: 'p', createdAt: '' }))
  const map = buildSchematicMap([{ scanId: 'scan-a', name: 'Room', data: scanMapData(root) }])
  const mug = map.objects.find((o) => o.label === 'mug')!
  assert.equal(mug.origin, 'user')
  assert.deepEqual(mug.at, { u: 3.4, v: 2.4 })
  const svg = schematicMapSvg(map, { widthPx: 400, heightPx: 300, ...viewToFit(map.bounds, 400, 300) })
  assert.match(svg, /data-object-id="scan-a:user-1"[^>]*data-origin="user"/)
})

test('the bounds take in an object outside the walls', () => {
  const { root } = roomScan()
  root.add(detection('bike', [9, 0.5, 4]))
  const map = buildSchematicMap([{ scanId: 'scan-a', name: 'Room', data: scanMapData(root) }])
  assert.ok(map.bounds!.maxU >= 9 && map.bounds!.minV <= -4)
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
  assert.equal(readFloorPlanFile({ error: 'Artifact not found' }), null)
  assert.equal(readFloorPlanFile(null), null)
})

test('a scan with no planes takes the walls and room of its floor plan, in its own frame', () => {
  const root = new THREE.Group()
  root.add(detection('chair', [2, 0.4, -1]))
  const map = buildSchematicMap([{ scanId: 'scan-a', name: 'Kitchen', data: scanMapData(root), plan: readFloorPlanFile(WORKER_PLAN) }])
  assert.equal(map.walls.length, 2)
  assert.ok(map.walls.every((w) => w.source === 'plan'))
  assert.equal(map.floors[0]!.source, 'plan')
  assert.equal(map.openings.length, 2)
  assert.match(map.notes.join(' '), /walls from the floor-plan job/)
})

test('a scan with wall planes does not draw its plan\'s walls a second time', () => {
  const map = buildSchematicMap([{ scanId: 'scan-a', name: 'Room', data: scanMapData(roomScan().root), plan: readFloorPlanFile({ ...WORKER_PLAN, tool: 'scene-planes' }) }])
  assert.ok(map.walls.every((w) => w.source === 'planes'))
})

test('a plan in the point cloud\'s own frame is refused, with a note', () => {
  const root = new THREE.Group()
  const map = buildSchematicMap([{ scanId: 'scan-a', name: 'Kitchen', data: scanMapData(root), plan: readFloorPlanFile({ ...WORKER_PLAN, frame: 'cloud', units: 'cloud' }) }])
  assert.equal(map.walls.length, 0)
  assert.match(map.notes[0]!, /Kitchen: its floor plan is in the point cloud's own frame/)
})

test('with no planes and no plan, the estimated floor quad is the dashed fallback', () => {
  const root = new THREE.Group()
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(5, 4), new THREE.MeshBasicMaterial())
  floor.rotation.x = -Math.PI / 2
  floor.position.set(1, -1.2, -2)
  floor.userData = { objectType: 'estimated_floor', tag: 'floor', y: -1.2, widthM: 5, depthM: 4 }
  root.add(floor)
  const data = scanMapData(root)
  close(data.floorY!, -1.2)
  const map = buildSchematicMap([{ scanId: 'scan-a', name: 'Hall', data }])
  assert.equal(map.floors.length, 1)
  assert.equal(map.floors[0]!.source, 'estimated')
  const us = map.floors[0]!.points.map((p) => p.u)
  close(Math.min(...us), -1.5)
  close(Math.max(...us), 3.5)
  assert.match(map.notes[0]!, /dashed outline is the area the scan covers/)
  assert.match(schematicMapSvg(map, { widthPx: 300, heightPx: 300, ...viewToFit(map.bounds, 300, 300) }), /data-source="estimated"[^>]*stroke-dasharray/)
})

// ─── Several scans, and where a click lands ─────────────────────────────────

test('several scans are drawn through each root\'s placement, and a map point goes back to its scan\'s floor', () => {
  const a = scanMapData(roomScan().root)
  const placement = new THREE.Matrix4().compose(new THREE.Vector3(10, 0, -5), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2), new THREE.Vector3(1, 1, 1))
  const map = buildSchematicMap([
    { scanId: 'scan-a', name: 'A', data: a },
    { scanId: 'scan-b', name: 'B', data: a, toMap: placement.elements },
  ])
  const sofaA = map.objects.find((o) => o.scanId === 'scan-a' && o.label === 'sofa')!
  const sofaB = map.objects.find((o) => o.scanId === 'scan-b' && o.label === 'sofa')!
  const expected = new THREE.Vector3(2, 0.4, -1.5).applyMatrix4(placement)
  close(sofaB.at.u, expected.x)
  close(sofaB.at.v, -expected.z)
  assert.notDeepEqual(sofaA.at, sofaB.at)

  const scanB = map.scans.find((s) => s.scanId === 'scan-b')!
  const back = scanPointAt(scanB, sofaB.at)!
  close(back.x, 2)
  close(back.z, -1.5)
  close(back.y, 0, 1e-9)
})

test('a new object goes into the preferred scan, else the scan whose floor holds the point', () => {
  const a = scanMapData(roomScan().root)
  const map = buildSchematicMap([
    { scanId: 'scan-a', name: 'A', data: a },
    { scanId: 'scan-b', name: 'B', data: a, toMap: new THREE.Matrix4().makeTranslation(20, 0, 0).elements },
  ])
  assert.equal(scanForPoint(map, { u: 21, v: 1 }, null)?.scanId, 'scan-b')
  assert.equal(scanForPoint(map, { u: 1, v: 1 }, null)?.scanId, 'scan-a')
  assert.equal(scanForPoint(map, { u: 1, v: 1 }, 'scan-b')?.scanId, 'scan-b')
})

test('a click finds the marker under it, else the smallest footprint holding it, else nothing', () => {
  const map = buildSchematicMap([{ scanId: 'scan-a', name: 'Room', data: scanMapData(roomScan().root) }])
  assert.equal(objectAt(map, { u: 3.5, v: 0.52 }, 0.1)?.label, 'lamp')
  assert.equal(objectAt(map, { u: 1.2, v: 1.2 }, 0.1)?.label, 'sofa', 'inside the sofa footprint, away from its marker')
  assert.equal(objectAt(map, { u: 3.9, v: 2.9 }, 0.1), null)
})

// ─── The view and the SVG ───────────────────────────────────────────────────

test('the view fits the map, and pixel, zoom and pan round-trip', () => {
  const map = buildSchematicMap([{ scanId: 'scan-a', name: 'Room', data: scanMapData(roomScan().root) }])
  const view: SchematicView = { widthPx: 400, heightPx: 300, ...viewToFit(map.bounds, 400, 300) }
  const mid = planPointAtPixel(view, 200, 150)
  close(mid.u, view.centerU)
  close(mid.v, view.centerV)
  const corner = planPointAtPixel(view, 37, 52)
  const zoomed = zoomView(view, 2, 37, 52)
  const after = planPointAtPixel(zoomed, 37, 52)
  close(after.u, corner.u)
  close(after.v, corner.v)
  close(zoomed.metersPerPx, view.metersPerPx / 2)
  const panned = panView(view, 40, -20)
  const p = planPointAtPixel(panned, 240, 130)
  close(p.u, mid.u)
  close(p.v, mid.v)
  // An empty map still has a view.
  assert.ok(viewToFit(null, 400, 300).metersPerPx > 0)
})

test('the wheel zooms by how far it moved, so a trackpad\'s many small events do not jump to the limit; a sideways swipe does not zoom', () => {
  // A mouse wheel's notch (100 px) zooms about as much as the + and − buttons.
  const notch = wheelZoomFactor({ deltaY: -100, deltaMode: 0, ctrlKey: false })!
  assert.ok(notch > 1.15 && notch < 1.3, `${notch}`)
  close(wheelZoomFactor({ deltaY: 100, deltaMode: 0, ctrlKey: false })!, 1 / notch)
  // A trackpad scroll: 40 events of 3 px. Each zooms a little, and together far less than 40 notches would.
  const view: SchematicView = { widthPx: 400, heightPx: 300, centerU: 0, centerV: 0, metersPerPx: 0.01 }
  let scrolled = view
  for (let i = 0; i < 40; i++) scrolled = zoomView(scrolled, wheelZoomFactor({ deltaY: -3, deltaMode: 0, ctrlKey: false })!, 200, 150)
  assert.ok(scrolled.metersPerPx > 0.005 && scrolled.metersPerPx < 0.01, `${scrolled.metersPerPx}`)
  assert.ok(scrolled.metersPerPx > 0.0005, 'nowhere near the zoom limit')
  // A pinch on a trackpad (ctrlKey) zooms more per pixel; lines and pages count as their pixels.
  assert.ok(wheelZoomFactor({ deltaY: -10, deltaMode: 0, ctrlKey: true })! > wheelZoomFactor({ deltaY: -10, deltaMode: 0, ctrlKey: false })!)
  close(wheelZoomFactor({ deltaY: 3, deltaMode: 1, ctrlKey: false })!, wheelZoomFactor({ deltaY: 48, deltaMode: 0, ctrlKey: false })!)
  assert.ok(wheelZoomFactor({ deltaY: 5000, deltaMode: 2, ctrlKey: false })! >= 0.5, 'one event zooms at most twice either way')
  assert.equal(wheelZoomFactor({ deltaY: 0, deltaMode: 0, ctrlKey: false }), null, 'a sideways swipe (deltaX only) does not zoom out')
})

test('map pointers are tracked by id: one drags or clicks, two pinch about their midpoint, and a second finger never pans by the gap', () => {
  const view: SchematicView = { widthPx: 400, heightPx: 300, centerU: 0, centerV: 0, metersPerPx: 0.01 }
  // A click: down and up within the tolerance moves nothing.
  const click = new MapGestures()
  click.down(1, 100, 100, 6)
  assert.equal(click.move(1, 103, 101, view), null)
  assert.equal(click.up(1, 103, 101), true)
  // A drag pans with the pointer, from where it went down, and is not a click.
  const drag = new MapGestures()
  drag.down(1, 100, 100, 6)
  const dragged = drag.move(1, 140, 80, view)!
  close(dragged.centerU, view.centerU - 40 * view.metersPerPx)
  close(dragged.centerV, view.centerV - 20 * view.metersPerPx)
  assert.equal(drag.up(1, 140, 80), false)

  // Two fingers 100 px apart about (200, 150). The plan point under the midpoint stays under it as they spread.
  const pinch = new MapGestures()
  pinch.down(1, 150, 150, 12)
  pinch.down(2, 250, 150, 12)
  const anchor = planPointAtPixel(view, 200, 150)
  let current = view
  // The fingers' moves arrive one at a time, alternating: each spreads its own finger 25 px.
  current = pinch.move(1, 125, 150, current) ?? current
  current = pinch.move(2, 275, 150, current) ?? current
  close(current.metersPerPx, view.metersPerPx / 1.5, 1e-9)
  const after = planPointAtPixel(current, 200, 150)
  close(after.u, anchor.u, 1e-9)
  close(after.v, anchor.v, 1e-9)
  // Alternating moves that keep the gap and the midpoint leave the view where it is: no swing by the gap between them.
  const held = pinch.move(1, 125, 150, current)!
  close(held.centerU, current.centerU, 1e-9)
  close(held.centerV, current.centerV, 1e-9)
  // Both fingers move 30 px down together: the view pans with them, at the same zoom.
  let panned = pinch.move(1, 125, 180, current)!
  panned = pinch.move(2, 275, 180, panned)!
  close(panned.metersPerPx, current.metersPerPx, 1e-9)
  close(panned.centerV, current.centerV + 30 * current.metersPerPx, 1e-9)
  // One finger lifts: no click, and the other one drags on from where it is, without a jump.
  assert.equal(pinch.up(2, 275, 180), false)
  const onward = pinch.move(1, 135, 180, panned)!
  close(onward.centerU, panned.centerU - 10 * panned.metersPerPx, 1e-9)
  assert.equal(pinch.up(1, 135, 180), false, 'a press a second finger joined is not a click')
  // A cancelled pointer is forgotten.
  const cancelled = new MapGestures()
  cancelled.down(7, 10, 10, 6)
  cancelled.cancel(7)
  assert.equal(cancelled.up(7, 10, 10), false)
  assert.equal(cancelled.move(7, 50, 50, view), null)
})

test('the scale bar is a round length that fits', () => {
  assert.equal(scaleBarMeters(0.01, 96), 0.5)
  assert.equal(scaleBarMeters(0.02, 96), 1)
  assert.equal(scaleBarMeters(0.05, 96), 2)
  assert.equal(scaleBarMeters(0.2, 96), 10)
})

test('every label and id in the SVG is escaped', () => {
  const root = new THREE.Group()
  root.add(detection('<img src=x onerror=alert(1)>', [0, 0, -1], { objectId: 'id"><script>x</script>', facts: { colors: ['<b>red</b>'] } }))
  const map = buildSchematicMap([{ scanId: 'scan-"a"', name: '<i>room</i>', data: scanMapData(root) }])
  const svg = schematicMapSvg(map, { widthPx: 300, heightPx: 200, ...viewToFit(map.bounds, 300, 200) }, '<Map> & "plan"')
  assert.ok(!svg.includes('<img'), 'no raw tag from a label')
  assert.ok(!svg.includes('<script>'), 'no raw tag from an id')
  assert.ok(!svg.includes('<b>'), 'no raw tag from a fact')
  assert.ok(svg.includes('&lt;img src=x onerror=alert(1)&gt;'))
  assert.ok(svg.includes('data-object-id="id&quot;&gt;&lt;script&gt;x&lt;/script&gt;"'))
  assert.ok(svg.includes('&lt;Map&gt; &amp; &quot;plan&quot;'))
  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'))
})

test('the selected object is drawn with a ring', () => {
  const map = buildSchematicMap([{ scanId: 'scan-a', name: 'Room', data: scanMapData(roomScan().root) }])
  const view: SchematicView = { widthPx: 400, heightPx: 300, ...viewToFit(map.bounds, 400, 300), selectedId: 'scan-a:sofa_001:lod' }
  assert.match(schematicMapSvg(map, view), /class="map-object is-selected" data-object-id="scan-a:sofa_001:lod"/)
})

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
  assert.equal((hoisted.material as THREE.MeshStandardMaterial).color.getHex(), 0x78909c)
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

test('a labelled room anchor keeps its measured footprint when moved, without turning walls into objects', () => {
  const root = new THREE.Group()
  root.position.set(4, 1, 3)
  const couch = new THREE.Group()
  couch.position.set(6, 0, 2)
  couch.userData = { role: 'object', objectId: 'a1', label: 'Couch', boundary: 'extent', center: [2, 0, 2],
    corners: [[1, 0, 1], [3, 0, 1], [3, 0, 3], [1, 0, 3]] }
  const wall = couch.clone()
  wall.userData = { ...wall.userData, role: 'surface', label: 'Wall' }
  root.add(couch, wall)
  const result = scanMapData(root)
  assert.equal(result.objects.length, 1)
  const item = result.objects[0]
  assert.equal(item.id, 'a1')
  assert.equal(item.measured, true)
  assert.equal(item.origin, 'scene')
  assert.deepEqual(item.position, { x: 6, y: 0, z: 2 })
  assert.deepEqual(item.box?.[0], { x: 5, y: 0, z: 1 })
  setObjectHidden(couch, true)
  assert.equal(scanMapData(root).objects.length, 0)
})

test('a quantized anchor keeps its actual span instead of scaling the stored corners again', () => {
  const root = new THREE.Group()
  const cabinet = new THREE.LOD()
  cabinet.addLevel(new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 2)), 8)
  cabinet.scale.setScalar(2.5)
  cabinet.userData = { role: 'object', objectId: 's1', label: 'Storage', boundary: 'extent', center: [0, 0, 0],
    corners: [[-0.625, 0, -2.5], [0.625, 0, -2.5], [0.625, 0, 2.5], [-0.625, 0, 2.5]] }
  root.add(cabinet)
  const zs = scanMapData(root).objects[0].box!.map(point => point.z)
  assert.equal(Math.max(...zs) - Math.min(...zs), 5)
})

test('stacked anchors have distinct focusable captions at the same plan coordinate', () => {
  const root = new THREE.Group()
  root.add(detection('Storage', [0, 1, 0]), detection('Screen', [0, 0, 0]))
  const map = buildSchematicMap([{ scanId: 'room', name: 'Living room', data: scanMapData(root) }])
  const svg = schematicMapSvg(map, { widthPx: 640, heightPx: 480, centerU: 0, centerV: 0, metersPerPx: .02 })
  assert.match(svg, /tabindex="0" role="button" aria-label="Screen"/)
  const labels = [...svg.matchAll(/class="map-label" x="([^"]+)" y="([^"]+)"/g)]
  assert.equal(labels.length, 2)
  assert.notDeepEqual(labels[0].slice(1), labels[1].slice(1))
})
