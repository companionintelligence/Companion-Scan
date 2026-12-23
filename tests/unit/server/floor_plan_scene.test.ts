/**
 * The floor plan drawn from the AR runtime's scene planes (server/floor_plan.ts `floorPlanFromScenePlanes`, the SVG in
 * server/floor_plan_svg.ts), and the job on the real server.
 *
 * The room below is what Space Setup reports for a 4 × 3 m room, 2.5 m high, in the contract's convention (a plane's
 * pose has its normal as local +Y; `outline` is in the scan frame): a floor, four walls, a ceiling, a door and a
 * window, a table volume a detection was adopted onto, a couch volume no detection stands for, a chair the vision model
 * found (with a box estimated from its 2D box) and a mug a person added. The plan is in metres, in the scan frame, with
 * plan (u, v) = (x, −z), the worker's axes.
 *
 * On the server: an upload whose sidecar has a floor or wall plane queues the floor-plan job (FLOORPLAN_AUTO=0 stops
 * that), the job takes the scene-plane way with no worker, and the three files are served as the worker's are.
 */
import { assert, assertEquals, assertFalse, assertStringIncludes } from './assert.ts'
import {
  boxFootprint,
  buildScenePlan,
  floorPlanFromScenePlanes,
  planPointOf,
  SCENE_PLAN_DISCLAIMER,
  scenePlanHasWall,
  scenePlanSource,
  sidecarHasRoomPlanes,
  summarizePlan,
} from '../../../server/floor_plan.ts'
import { escapeSvgText, gridStep, planBounds, renderFloorPlanSvg } from '../../../server/floor_plan_svg.ts'
import { scanIdFor } from '../../../server/scan_id.ts'
import type { FloorPlanFile, FloorPlanManifest, WorldJob } from '../../../src/world/types.ts'
import { type RunningServer, startServer } from './server_core_harness.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import { whichPath } from '../../../server/exec_probe.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

type V3 = [number, number, number]

/** The rotation that turns local +Y onto the horizontal normal (nx, 0, nz). */
function normalToQuat(nx: number, nz: number) {
  const s = Math.SQRT1_2
  return { x: nz * s, y: 0, z: -nx * s, w: s }
}

/**
 * A vertical plane from `a` to `b` along the floor (scan-frame x, z), from height `bottom` to `top`, facing `normal`.
 * `withOutline: false` leaves the outline out, so the plan is built from its plane-local polygon and pose.
 */
function verticalPlane(id: string, label: string, a: [number, number], b: [number, number], bottom: number, top: number, normal: [number, number], withOutline = true) {
  const centre: V3 = [(a[0] + b[0]) / 2, (bottom + top) / 2, (a[1] + b[1]) / 2]
  const rotation = normalToQuat(normal[0], normal[1])
  const outline: V3[] = [[a[0], bottom, a[1]], [b[0], bottom, b[1]], [b[0], top, b[1]], [a[0], top, a[1]]]
  // Plane-local x, z of each outline point: the inverse turn of (p - centre).
  const inv = { x: -rotation.x, y: -rotation.y, z: -rotation.z, w: rotation.w }
  const polygon = outline.map((p) => {
    const local = rotateBy(inv, { x: p[0] - centre[0], y: p[1] - centre[1], z: p[2] - centre[2] })
    return [local.x, local.z] as [number, number]
  })
  return {
    id, semanticLabel: label, rawSemanticLabel: label.toUpperCase(), orientation: 'vertical',
    pose: { position: { x: centre[0], y: centre[1], z: centre[2] }, rotation },
    polygon, ...(withOutline ? { outline } : {}), areaM2: 0, source: 'webxr',
  }
}

function rotateBy(q: { x: number; y: number; z: number; w: number }, v: { x: number; y: number; z: number }) {
  const cx = q.y * v.z - q.z * v.y
  const cy = q.z * v.x - q.x * v.z
  const cz = q.x * v.y - q.y * v.x
  return {
    x: v.x + 2 * (q.w * cx + q.y * cz - q.z * cy),
    y: v.y + 2 * (q.w * cy + q.z * cx - q.x * cz),
    z: v.z + 2 * (q.w * cz + q.x * cy - q.y * cx),
  }
}

function horizontalPlane(id: string, label: string, y: number, corners: Array<[number, number]>, facingDown = false) {
  return {
    id, semanticLabel: label, rawSemanticLabel: label, orientation: 'horizontal',
    pose: { position: { x: 0, y, z: 0 }, rotation: facingDown ? { x: 1, y: 0, z: 0, w: 0 } : { x: 0, y: 0, z: 0, w: 1 } },
    polygon: corners.map(([x, z]) => [x, facingDown ? -z : z]),
    outline: corners.map(([x, z]) => [x, y, z]),
    areaM2: 12, source: 'webxr',
  }
}

const ROOM_CORNERS: Array<[number, number]> = [[-2, -1.5], [2, -1.5], [2, 1.5], [-2, 1.5]]

/** The sidecar of a scan made in scene mode on Quest: the room's planes and volumes, and its detections. */
function roomSidecar(extraDetections: unknown[] = []): Record<string, unknown> {
  return {
    sessionId: 'sess-scene-room',
    detectionCount: 3,
    sceneGraph: {
      version: 1,
      source: 'webxr',
      referenceSpace: 'local-floor',
      enabledFeatures: ['local-floor', 'plane-detection', 'mesh-detection'],
      floorY: 0,
      ceilingY: 2.5,
      planes: [
        horizontalPlane('plane-floor', 'floor', 0, ROOM_CORNERS),
        horizontalPlane('plane-ceiling', 'ceiling', 2.5, ROOM_CORNERS, true),
        verticalPlane('plane-wall-n', 'wall', [-2, -1.5], [2, -1.5], 0, 2.5, [0, 1]),
        verticalPlane('plane-wall-e', 'wall', [2, -1.5], [2, 1.5], 0, 2.5, [-1, 0]),
        verticalPlane('plane-wall-s', 'wall', [2, 1.5], [-2, 1.5], 0, 2.5, [0, -1], false),
        verticalPlane('plane-wall-w', 'wall', [-2, 1.5], [-2, -1.5], 0, 2.5, [1, 0]),
        verticalPlane('plane-door', 'door', [-0.45, -1.48], [0.45, -1.48], 0, 2.0, [0, 1]),
        verticalPlane('plane-window', 'window', [1.98, -0.5], [1.98, 0.5], 1.0, 2.2, [-1, 0]),
        horizontalPlane('plane-table-top', 'table', 0.75, [[0.2, 0.3], [1.8, 0.3], [1.8, 1.2], [0.2, 1.2]]),
      ],
      meshes: [],
      volumes: [
        { id: 'volume-table', semanticLabel: 'table', rawSemanticLabel: 'TABLE', center: { x: 1, y: 0.375, z: 0.75 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, size: { x: 1.6, y: 0.75, z: 0.9 }, source: 'webxr' },
        { id: 'volume-couch', semanticLabel: 'sofa', rawSemanticLabel: 'COUCH', center: { x: -1.2, y: 0.4, z: 0.9 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, size: { x: 1.8, y: 0.8, z: 0.8 }, source: 'webxr' },
      ],
    },
    detections: [
      {
        label: 'table', objectId: 'table_001', worldPos: { x: 1, y: 0.375, z: 0.75 }, confidence: 1, origin: 'scene', sceneObjectId: 'volume-table',
        facts: { name: 'oak table', lengthMm: 1600, widthMm: 900, heightMm: 750 }, factSources: { name: 'user', lengthMm: 'measured', widthMm: 'measured', heightMm: 'measured' },
        obb: { center: { x: 1, y: 0.375, z: 0.75 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, size: { x: 1.6, y: 0.75, z: 0.9 }, basis: 'scene-volume' },
      },
      {
        label: 'chair', objectId: 'chair_002', worldPos: { x: 1, y: 0.45, z: -0.5 }, confidence: 0.84, origin: 'vision',
        obb: { center: { x: 1, y: 0.45, z: -0.5 }, rotation: normalToQuat(1, 0), size: { x: 0.6, y: 0.9, z: 0.4 }, basis: 'bbox-at-distance' },
      },
      { label: 'mug', objectId: 'mug_003', worldPos: { x: 1.2, y: 0.8, z: 0.6 }, confidence: 1, origin: 'user' },
      ...extraDetections,
    ],
  }
}

const sameSegment = (wall: { x1: number; y1: number; x2: number; y2: number }, a: [number, number], b: [number, number]) => {
  const close = (p: [number, number], q: [number, number]) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-6
  return (close([wall.x1, wall.y1], a) && close([wall.x2, wall.y2], b)) || (close([wall.x1, wall.y1], b) && close([wall.x2, wall.y2], a))
}

// ── The plan ──────────────────────────────────────────────────────────────────

test('plan axes are (u, v) = (x, −z) of the scan frame, to the millimetre', () => {
  assertEquals(planPointOf({ x: 1.23456, z: -2 }), [1.235, 2])
  assertEquals(planPointOf({ x: -0.0001, z: 0.0001 }), [0, 0])
  assert(!Object.is(planPointOf({ x: -0.0001, z: 0.0001 })[0], -0), 'never −0')
})

test('the room: the floor\'s outline, the four walls, the ceiling height, in metres in the scan frame', () => {
  const plan = buildScenePlan(scenePlanSource(roomSidecar())!)
  assertEquals(plan.tool, 'scene-planes')
  assertEquals([plan.units, plan.frame, plan.upAxis], ['m', 'scan', 'y'])
  assertEquals(plan.disclaimer, SCENE_PLAN_DISCLAIMER)
  assertEquals(plan.rooms.length, 1, 'the table top is not a room')
  assertEquals(plan.rooms[0]!.polygon, [[-2, 1.5], [2, 1.5], [2, -1.5], [-2, -1.5]])
  assertEquals([plan.rooms[0]!.areaM2, plan.areaM2, plan.perimeterM], [12, 12, 14])
  assertEquals(plan.rooms[0]!.method, 'scene-plane')
  assertEquals([plan.floorZ, plan.ceilingZ, plan.ceilingHeightM], [0, 2.5, 2.5])
  assertEquals(plan.wallCount, 4)
  const expect: Array<[string, [number, number], [number, number], number]> = [
    ['plane-wall-n', [-2, 1.5], [2, 1.5], 4],
    ['plane-wall-e', [2, 1.5], [2, -1.5], 3],
    ['plane-wall-s', [2, -1.5], [-2, -1.5], 4],
    ['plane-wall-w', [-2, -1.5], [-2, 1.5], 3],
  ]
  for (const [id, a, b, length] of expect) {
    const wall = plan.walls.find((w) => w.planeId === id)
    assert(wall, `${id} is a wall`)
    assert(sameSegment(wall, a, b), `${id}: ${JSON.stringify(wall)}`)
    assertEquals([wall.lengthM, wall.bottomZ, wall.topZ], [length, 0, 2.5])
  }
})

test('a wall given only as its plane-local polygon and pose is the same wall', () => {
  const plan = buildScenePlan(scenePlanSource(roomSidecar())!)
  // plane-wall-s has no outline in the sidecar.
  const south = plan.walls.find((w) => w.planeId === 'plane-wall-s')!
  assert(sameSegment(south, [2, -1.5], [-2, -1.5]), JSON.stringify(south))
})

test('doors and windows: a segment along their wall, the height they span, and which wall they are in', () => {
  const plan = buildScenePlan(scenePlanSource(roomSidecar())!)
  const door = plan.openings!.find((o) => o.kind === 'door')!
  const window = plan.openings!.find((o) => o.kind === 'window')!
  assertEquals([door.widthM, door.bottomZ, door.topZ], [0.9, 0, 2])
  assertEquals(plan.walls[door.wallIndex!]!.planeId, 'plane-wall-n')
  assert(sameSegment(door, [-0.45, 1.48], [0.45, 1.48]))
  assertEquals([window.widthM, window.bottomZ, window.topZ], [1, 1, 2.2])
  assertEquals(plan.walls[window.wallIndex!]!.planeId, 'plane-wall-e')
})

test('objects: every detection at its plan point with its footprint, and the scene volume no detection stands for', () => {
  const plan = buildScenePlan(scenePlanSource(roomSidecar())!)
  const byLabel = new Map(plan.objects!.map((o) => [o.label, o]))
  assertEquals(plan.objects!.length, 4, 'table, chair, mug, and the couch volume; the adopted table volume once')
  const table = byLabel.get('table')!
  assertEquals([table.u, table.v, table.z], [1, -0.75, 0.375])
  assertEquals(table.name, 'oak table')
  assertEquals(table.footprintBasis, 'scene-volume')
  assertEquals(table.footprint, [[1.8, -1.2], [1.8, -0.3], [0.2, -0.3], [0.2, -1.2]])
  const chair = byLabel.get('chair')!
  assertEquals(chair.footprintBasis, 'bbox-at-distance', 'an estimated box is drawn, and says it is an estimate')
  assertEquals(chair.footprint!.length, 4)
  const mug = byLabel.get('mug')!
  assertEquals([mug.u, mug.v, mug.origin], [1.2, -0.6, 'user'])
  assertFalse('footprint' in mug, 'no box, no footprint')
  const couch = byLabel.get('sofa')!
  assertEquals([couch.origin, couch.sceneObjectId, couch.footprintBasis], ['scene', 'volume-couch', 'scene-volume'])
  assertFalse(plan.objects!.some((o) => o.sceneObjectId === 'volume-table' && o.label !== 'table'), 'the adopted volume is not drawn twice')
})

test('a box turned about the vertical has its footprint turned with it', () => {
  const quarterTurn = { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }
  const footprint = boxFootprint({ center: { x: 0, y: 0, z: 0 }, rotation: quarterTurn, size: { x: 2, y: 1, z: 1 } })
  const us = footprint.map(([u]) => u)
  const vs = footprint.map(([, v]) => v)
  assertEquals([Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)], [-0.5, 0.5, -1, 1])
})

test('an OpenXR volume with local Z vertical keeps its full floor footprint', () => {
  const rotation = { x: -Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 }
  const footprint = boxFootprint({ center: { x: 2, y: 3, z: -1 }, rotation, size: { x: 2, y: 1, z: 4 } })
  assertEquals(footprint, [[1, 0.5], [3, 0.5], [3, 1.5], [1, 1.5]])
})

test('tilted object footprints retain the six visible outline vertices', () => {
  const rotation = { x: 0.2, y: 0.3, z: 0.4, w: Math.sqrt(0.71) }
  const footprint = boxFootprint({ center: { x: 0, y: 0, z: 0 }, rotation, size: { x: 2, y: 1, z: 3 } })
  assertEquals(footprint.length, 6)
  for (const [u, v] of footprint) assert(footprint.some(([a, b]) => a === -u && b === -v))
})

test('no plan from a scene with no floor or wall plane, and a "wall" that lies flat is not a wall', () => {
  assertEquals(scenePlanSource({}), null)
  assertEquals(scenePlanSource({ sceneGraph: 'planes' }), null)
  assertEquals(scenePlanSource({ sceneGraph: { planes: [horizontalPlane('t', 'table', 0.7, ROOM_CORNERS)] } }), null)
  const flatWall = { ...horizontalPlane('w', 'wall', 0, ROOM_CORNERS) }
  const flat = scenePlanSource({ sceneGraph: { planes: [flatWall, horizontalPlane('f', 'floor', 0, ROOM_CORNERS)] } })!
  const plan = buildScenePlan(flat)
  assertEquals(plan.wallCount, 0)
  assertFalse(scenePlanHasWall(flat))
  assert(scenePlanHasWall(scenePlanSource(roomSidecar())!))
  assertEquals(plan.ceilingZ, null, 'no ceiling plane and no ceilingY: the ceiling is not known')
  assertEquals(plan.ceilingHeightM, null)
  assertFalse('source' in plan, 'a scene that names no runtime is not said to be from one')
})

function partialWallSidecar() {
  return { sessionId: 'sess-partial-wall', sceneGraph: { planes: [
    verticalPlane('patch', 'wall', [-2, -1.5], [2, -1.5], 0.8, 1.6, [0, 1]),
    horizontalPlane('top', 'ceiling', 2.5, ROOM_CORNERS, true),
  ] } }
}

test('the lower edge of a partial wall is not the floor, even with a tracked ceiling', () => {
  const scene = scenePlanSource(partialWallSidecar())!
  const plan = buildScenePlan(scene)
  assertEquals([plan.floorZ, plan.ceilingZ, plan.ceilingHeightM], [null, 2.5, null])
  assertEquals([plan.areaM2, plan.perimeterM], [null, null])
  assertEquals(plan.missingCoverage, ['floor', 'walls'])
  const svg = renderFloorPlanSvg(plan)
  assert(svg.includes('Height unavailable'))
  assert(svg.includes('Area unavailable'))
  assertFalse(svg.includes('>N</text>'))
  assertEquals(summarizePlan(JSON.stringify(plan)), {
    wallCount: 1, roomCount: 0, missingCoverage: ['floor', 'walls'], disclaimer: SCENE_PLAN_DISCLAIMER,
  })
})

test('a value farther out than a room leaves out its plane, volume or detection, and the plan is the room\'s as before', () => {
  const room = buildScenePlan(scenePlanSource(roomSidecar())!)
  // review C1: one detection 1e18 m away (finite, so it reads as a position) stretched the plan and hung its drawing.
  const sidecar = roomSidecar([
    { label: 'chair', worldPos: { x: -1e18, y: 0, z: 0 } },
    { label: 'lamp', worldPos: { x: 0.5, y: 1, z: 1500 } },
  ])
  const graph = sidecar['sceneGraph'] as Record<string, unknown> & { planes: unknown[]; volumes: unknown[] }
  graph['floorY'] = 1e18
  graph['ceilingY'] = -1e18
  graph.planes.push({ ...horizontalPlane('plane-far', 'floor', 0, ROOM_CORNERS), pose: { position: { x: 1500, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } })
  graph.volumes.push(
    { id: 'volume-far', semanticLabel: 'storage', center: { x: -1e18, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, size: { x: 1, y: 1, z: 1 } },
    { id: 'volume-long', semanticLabel: 'storage', center: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, size: { x: 1e9, y: 1, z: 1 } },
  )
  const plan = buildScenePlan(scenePlanSource(sidecar)!)
  assertEquals(plan, room, 'the far detections, plane, volumes and heights are not in it; the heights come from the planes')
  assertEquals(renderFloorPlanSvg(plan), renderFloorPlanSvg(room))
})

test('a far outline point is left out on its own, and so is a far or huge box: its detection is drawn as a dot', () => {
  const spiky = horizontalPlane('plane-floor', 'floor', 0, ROOM_CORNERS)
  spiky.outline.splice(2, 0, [1e18, 0, 0])
  const fromPolygon = { ...horizontalPlane('plane-floor-2', 'floor', 0, ROOM_CORNERS), outline: undefined }
  fromPolygon.polygon.splice(1, 0, [0, -1e18])
  const plan = buildScenePlan(scenePlanSource({
    sceneGraph: { planes: [spiky, fromPolygon] },
    detections: [
      { label: 'shelf', worldPos: { x: 1, y: 0, z: 1 }, obb: { center: { x: 1, y: 0, z: 1 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, size: { x: 1e18, y: 1, z: 1 }, basis: 'manual' } },
      { label: 'box', worldPos: { x: 1, y: 0, z: 1 }, obb: { center: { x: 5000, y: 0, z: 1 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, size: { x: 1, y: 1, z: 1 }, basis: 'manual' } },
    ],
  })!)
  assertEquals(plan.rooms.map((r) => r.polygon), [[[-2, 1.5], [2, 1.5], [2, -1.5], [-2, -1.5]], [[-2, 1.5], [2, 1.5], [2, -1.5], [-2, -1.5]]])
  assertEquals(plan.objects!.map((o) => [o.label, o.u, o.v, 'footprint' in o]), [['shelf', 1, -1, false], ['box', 1, -1, false]])
})

test('a sidecar gives the plan its first 1000 detections and 65,536 outline points, whatever it holds', () => {
  const detections = Array.from({ length: 1500 }, (_, i) => ({ label: `d${i}`, worldPos: { x: 0, y: 0, z: 0 } }))
  const big = (id: string) => ({ ...horizontalPlane(id, 'floor', 0, ROOM_CORNERS), outline: Array.from({ length: 4096 }, (_, i) => [ROOM_CORNERS[i % 4]![0], 0, ROOM_CORNERS[i % 4]![1]]) })
  const scene = scenePlanSource({ sceneGraph: { planes: Array.from({ length: 20 }, (_, i) => big(`floor-${i}`)) }, detections })!
  assertEquals(scene.detections.length, 1000)
  assertEquals([scene.detections[0]!.label, scene.detections[999]!.label], ['d0', 'd999'])
  assertEquals(scene.planes.map((p) => p.id), Array.from({ length: 16 }, (_, i) => `floor-${i}`), '16 planes of 4096 points, and no more')
})

test('sidecarHasRoomPlanes: the uploads that queue a scene-plane floor plan', () => {
  assert(sidecarHasRoomPlanes(JSON.stringify(roomSidecar())))
  assertFalse(sidecarHasRoomPlanes(JSON.stringify({ detections: [] })))
  assertFalse(sidecarHasRoomPlanes('{"sceneGraph": {"planes": ['))
  assertFalse(sidecarHasRoomPlanes(null))
  assertFalse(sidecarHasRoomPlanes('null'))
})

test('the plan file reads as a plan to the code that summarises one for the editor', () => {
  const plan = buildScenePlan(scenePlanSource(roomSidecar())!)
  assertEquals(summarizePlan(JSON.stringify(plan)), {
    areaM2: 12, wallCount: 4, roomCount: 1, ceilingHeightM: 2.5, disclaimer: SCENE_PLAN_DISCLAIMER,
  })
})

// ── The drawing ───────────────────────────────────────────────────────────────

test('the drawing has the room, the walls, the openings, the objects with their labels, and metres on its scale', () => {
  const plan = buildScenePlan(scenePlanSource(roomSidecar())!)
  const svg = renderFloorPlanSvg(plan)
  assert(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'))
  assert(svg.endsWith('</svg>'))
  assertEquals((svg.match(/stroke="#23262b" stroke-width="6"/g) ?? []).length, 4, 'four walls')
  assertEquals((svg.match(/class="door"/g) ?? []).length, 1)
  assertEquals((svg.match(/class="window"/g) ?? []).length, 1)
  assertEquals((svg.match(/class="object"/g) ?? []).length, 4)
  assertEquals((svg.match(/class="footprint"/g) ?? []).length, 3)
  assertEquals((svg.match(/stroke-dasharray/g) ?? []).length, 1, 'the estimated box, and only it, is dashed')
  assertStringIncludes(svg, '>oak table</text>')
  assertStringIncludes(svg, '>1 m</text>')
  assertStringIncludes(svg, '4.00 m</text>')
  assertFalse(svg.includes('>N</text>'), 'no north arrow: the plan\'s v axis is not north')
  assertEquals(renderFloorPlanSvg(plan), svg, 'the same plan draws the same text')
})

test('a label is text in the drawing, never markup, and a character XML forbids is taken out', () => {
  const hostile = '<script>alert(1)</script> & "quoted" \u0007bell'
  const plan = buildScenePlan(scenePlanSource(roomSidecar([{ label: hostile, worldPos: { x: 0, y: 0, z: 0 }, facts: { name: '</text><a href="x">' } }]))!)
  const svg = renderFloorPlanSvg(plan)
  assertFalse(svg.includes('<script'), 'no script element')
  assertFalse(svg.includes('<a '), 'no link element')
  assertFalse(svg.includes('\u0007'))
  assertStringIncludes(svg, '&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quoted&quot; bell')
  assertEquals(escapeSvgText('a\ud800b'), 'ab', 'a lone surrogate is taken out')
  // Every '<' in the drawing opens one of the elements it is made of.
  for (const tag of svg.match(/<\/?([a-z]+)/g) ?? []) assert(/^<\/?(svg|rect|line|polygon|circle|text)$/.test(tag), tag)
})

test('a plan with nothing to draw is a 1 m square, not an error', () => {
  const empty: FloorPlanFile = {
    schemaVersion: 1, tool: 'scene-planes', disclaimer: 'x', units: 'm', frame: 'scan', upAxis: 'y', floorZ: 0, ceilingZ: null,
    ceilingHeightM: null, areaM2: 0, perimeterM: 0, wallCount: 0, walls: [], rooms: [],
  }
  assert(renderFloorPlanSvg(empty).startsWith('<svg'))
})

const EMPTY_PLAN: FloorPlanFile = {
  schemaVersion: 1, tool: 'scene-planes', disclaimer: 'x', units: 'm', frame: 'scan', upAxis: 'y', floorZ: 0, ceilingZ: null,
  ceilingHeightM: null, areaM2: 0, perimeterM: 0, wallCount: 0, walls: [], rooms: [],
}
const gridLineCount = (svg: string) => (svg.match(/stroke="#e2e6e2"/g) ?? []).length

test('the grid step grows by tens with the plan, so a plan of any size has a grid of a hundred-odd lines a side', () => {
  assertEquals([gridStep(4), gridStep(120), gridStep(121), gridStep(1200), gridStep(1201), gridStep(1e18)], [1, 1, 10, 10, 100, 1e16])
  // review C1: the renderer on its own, with the far point the input check now refuses. At 1e18 adding the step no longer
  // moved the line, and the loop never ended; at 1e7 it drew a million lines.
  for (const [u, bar] of [[1e7, '100000 m'], [-1e18, '10000000000000000 m']] as const) {
    const svg = renderFloorPlanSvg({ ...EMPTY_PLAN, objects: [{ label: 'far', u, v: 0, z: 0 }, { label: 'here', u: 0, v: 0, z: 0 }] })
    assert(gridLineCount(svg) <= 2 * 123, `${u}: ${gridLineCount(svg)} grid lines`)
    assertStringIncludes(svg, `>${bar}</text>`)
  }
  const room = renderFloorPlanSvg(buildScenePlan(scenePlanSource(roomSidecar())!))
  assertEquals(gridLineCount(room), 12, 'the room keeps its grid of a line a metre: u from -3 to 3, v from -2 to 2')
})

test('the bounds of a plan of a few hundred thousand points are found, not a RangeError', () => {
  const polygon: Array<[number, number]> = Array.from({ length: 300_000 }, (_, i) => ROOM_CORNERS[i % 4]!)
  const plan: FloorPlanFile = { ...EMPTY_PLAN, rooms: [{ polygon, areaM2: 12, method: 'scene-plane' }] }
  assertEquals(planBounds(plan), { u0: -2.5, v0: -2, u1: 2.5, v1: 2 })
  assert(renderFloorPlanSvg(plan).startsWith('<svg'))
})

// ── The three files ───────────────────────────────────────────────────────────

test('floorPlanFromScenePlanes writes the plan, the drawing and a scene-planes manifest beside the scan', async () => {
  const dir = await makeTempDir({ prefix: 'floor-plan-scene-' })
  try {
    const result = await floorPlanFromScenePlanes({
      sidecar: roomSidecar(),
      outputJsonPath: `${dir}/room.floor-plan.json`,
      outputSvgPath: `${dir}/room.floor-plan.svg`,
      provenance: { sessionId: 'sess-scene-room', scanId: 'scan-room' },
    })
    assertEquals(result.status, 'ok')
    const manifest = JSON.parse(await fs.readFile(`${dir}/room.floor-plan.manifest.json`, 'utf8')) as FloorPlanManifest
    assertEquals(manifest.tool, 'scene-planes')
    assertEquals(manifest.status, 'ok')
    assertEquals([manifest.planPath, manifest.svgPath], ['room.floor-plan.json', 'room.floor-plan.svg'])
    assertEquals([manifest.units, manifest.frame, manifest.areaM2, manifest.wallCount, manifest.roomCount, manifest.ceilingHeightM], ['m', 'scan', 12, 4, 1, 2.5])
    assertEquals(manifest.scene, { source: 'webxr', planeCount: 9, floorPlanes: 1, wallPlanes: 4, openings: 2, objects: 4 })
    assertFalse('params' in manifest, 'no worker ran')
    assertEquals([manifest.scanId, manifest.sessionId], ['scan-room', 'sess-scene-room'])
    const plan = JSON.parse(await fs.readFile(`${dir}/room.floor-plan.json`, 'utf8')) as FloorPlanFile
    assertEquals(plan.walls.length, 4)
    assertEquals(plan.objects!.length, 4)
    assert((await fs.readFile(`${dir}/room.floor-plan.svg`, 'utf8')).startsWith('<svg'))
    assertEquals((await fs.readdir(dir)).sort(), ['room.floor-plan.json', 'room.floor-plan.manifest.json', 'room.floor-plan.svg'], 'no temp file left')
  } finally {
    await fs.rm(dir, { recursive: true })
  }
})

test('a sidecar with no floor or wall plane is a skip that says what to do, and writes no plan', async () => {
  const dir = await makeTempDir({ prefix: 'floor-plan-scene-' })
  try {
    const result = await floorPlanFromScenePlanes({ sidecar: { detections: [] }, outputJsonPath: `${dir}/x.floor-plan.json`, outputSvgPath: `${dir}/x.floor-plan.svg` })
    assertEquals(result.status, 'skipped')
    assertStringIncludes(result.manifest.skippedReason ?? '', 'no floor or wall plane')
    assertStringIncludes(result.manifest.remediation ?? '', 'Space Setup')
    assertEquals(await fs.readdir(dir), ['x.floor-plan.manifest.json'])
  } finally {
    await fs.rm(dir, { recursive: true })
  }
})

// ── The job on the server ─────────────────────────────────────────────────────

/** The smallest valid GLB: a header and an asset-only JSON chunk. */
function glb(): Uint8Array<ArrayBuffer> {
  const json = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' } }))
  const padded = new Uint8Array(json.length + ((4 - (json.length % 4)) % 4)).fill(0x20)
  padded.set(json)
  const bytes = new Uint8Array(20 + padded.length)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, 0x46546C67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, bytes.length, true)
  view.setUint32(12, padded.length, true)
  view.setUint32(16, 0x4E4F534A, true)
  bytes.set(padded, 20)
  return bytes
}

async function upload(server: RunningServer, name: string, sidecar: Record<string, unknown>): Promise<string> {
  const form = new FormData()
  form.append('file', new Blob([glb()], { type: 'model/gltf-binary' }), name)
  form.append('metadata', JSON.stringify(sidecar))
  const reply = await server.request('POST', '/upload-scan', { body: form })
  assertEquals(reply.status, 200, reply.text)
  return reply.json<{ filename: string }>().filename
}

async function jobsOf(server: RunningServer): Promise<WorldJob[]> {
  const reply = await server.get('/worlds/default/jobs')
  assertEquals(reply.status, 200, reply.text)
  return reply.json<WorldJob[]>()
}

/** Waits for every job to finish, and returns them. */
async function settledJobs(server: RunningServer): Promise<WorldJob[]> {
  const deadline = Date.now() + 40_000
  while (Date.now() < deadline) {
    const jobs = await jobsOf(server)
    if (jobs.length > 0 && jobs.every((job) => job.status === 'completed' || job.status === 'failed')) return jobs
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error(`the jobs did not settle\n${server.log()}`)
}

test('a mask-only interpreter without IfcOpenShell reports how to enable IFC export', async (t) => {
  const python = await whichPath('python3') ?? await whichPath('python')
  if (!python) return t.skip('Requires Python to run the IFC worker')
  const env = { SCAN_TAGS_PYTHON: python, FLOORPLAN_AUTO: '0', PYTHONPATH: '' }
  const server = await startServer(env, async ({ root }) => {
    // Shadow a real IfcOpenShell installation if present.
    env.PYTHONPATH = root
    await fs.writeFile(root + '/ifcopenshell.py', 'raise ModuleNotFoundError("no IfcOpenShell in the slim runtime", name="ifcopenshell")\n')
  })
  try {
    const filename = await upload(server, 'mask-only.glb', roomSidecar())
    const plan = buildScenePlan(scenePlanSource(roomSidecar())!)
    await fs.writeFile(server.scansDir + '/' + filename.slice(0, -4) + '.floor-plan.json', JSON.stringify(plan))
    const response = await server.get('/scans/' + filename + '/floor-plan.ifc')
    assertEquals(response.status, 503, response.text)
    assertStringIncludes(response.text, 'npm run setup:scan-tags')
    assertEquals(response.headers.get('cache-control'), 'private, no-store')
  } finally { await server.stop() }
})

test('a metric scan exports an IFC4 room with quantities and hosted openings, and refuses unitless geometry', {
  skip: !process.env.SCAN_TAGS_PYTHON && 'Set SCAN_TAGS_PYTHON to the setup:scan-tags interpreter',
}, async () => {
  const server = await startServer({ SCAN_TAGS_PYTHON: process.env.SCAN_TAGS_PYTHON!, FLOORPLAN_AUTO: '0' })
  try {
    const filename = await upload(server, 'test-room.glb', roomSidecar())
    const url = '/scans/' + filename + '/floor-plan.ifc'
    assertEquals((await server.get(url)).status, 404)
    const path = server.scansDir + '/' + filename.slice(0, -4) + '.floor-plan.json'
    const plan = buildScenePlan(scenePlanSource(roomSidecar())!)
    await fs.writeFile(path, JSON.stringify(plan))
    const model = await server.get(url)
    assertEquals(model.status, 200, model.text.slice(0, 160) + server.log())
    assertEquals(model.headers.get('cache-control'), 'private, no-store')
    assertStringIncludes(model.text, "FILE_SCHEMA(('IFC4'))")
    for (const [kind, n] of [['IFCWALL', 4], ['IFCDOOR', 1], ['IFCWINDOW', 1], ['IFCSPACE', 1],
      ['IFCRELFILLSELEMENT', 2], ['IFCRELVOIDSELEMENT', 2], ['IFCQUANTITYAREA', 9]] as const) {
      assertEquals(model.text.split('=' + kind + '(').length - 1, n, kind)
    }
    await fs.writeFile(path, JSON.stringify({ ...plan, units: 'session' }))
    assertEquals((await server.get(url)).status, 422)
  } finally { await server.stop() }
})

test('an upload with scene planes gets its floor plan drawn from them, served like any floor plan', async () => {
  const server = await startServer()
  try {
    const plain = await upload(server, 'plain.glb', { sessionId: 'sess-plain', detections: [] })
    const filename = await upload(server, 'scene-room.glb', roomSidecar())
    const base = filename.replace(/\.glb$/, '')
    // The floor-plan job is queued in the background after the answer: wait until it is there and done.
    let jobs: WorldJob[] = []
    const deadline = Date.now() + 40_000
    while (Date.now() < deadline) {
      jobs = await settledJobs(server)
      if (jobs.some((job) => job.type === 'floor-plan')) break
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    const plans = jobs.filter((job) => job.type === 'floor-plan')
    assertEquals(plans.length, 1, `one floor plan, for the scan with planes only\n${server.log()}`)
    const job = plans[0]!
    assertEquals(job.scanId, scanIdFor(filename))
    assertEquals(job.payload?.['source'], 'upload-scene-planes')
    assertEquals(job.status, 'completed', `${job.error ?? job.result}\n${server.log()}`)
    assertStringIncludes(job.result ?? '', 'scene planes')
    const artifact = job.artifacts?.find((a) => a.type === 'floor-plan')
    assert(artifact, JSON.stringify(job.artifacts))
    assertEquals(artifact.url, `/scans/${base}.floor-plan.json`)
    assertEquals((artifact.metadata as { tool: string; units: string }).tool, 'scene-planes')
    assertEquals((artifact.metadata as { units: string }).units, 'm')
    assertEquals(job.artifacts?.find((a) => a.type === 'floor-plan-inputs')?.metadata?.['input'], 'scene-planes')

    const manifest = await server.get(`/scans/${base}.floor-plan.manifest.json`)
    assertEquals(manifest.status, 200, manifest.text)
    assertEquals(manifest.json<FloorPlanManifest>().tool, 'scene-planes')
    const plan = await server.get(`/scans/${base}.floor-plan.json`)
    assertEquals(plan.json<FloorPlanFile>().objects?.length, 4)
    const svg = await server.get(`/scans/${base}.floor-plan.svg`)
    assertEquals(svg.headers.get('content-type'), 'image/svg+xml')
    assertStringIncludes(svg.headers.get('content-security-policy') ?? '', 'sandbox')
    assertStringIncludes(svg.text, '>oak table</text>')
    assertEquals((await server.get(`/scans/${plain.replace(/\.glb$/, '')}.floor-plan.manifest.json`)).status, 404, 'the scan with no planes has no plan')
  } finally {
    await server.stop()
  }
})

test('an upload whose sidecar puts a detection 1e18 m away gets the room\'s plan, and the server goes on answering', async () => {
  // review C1: this upload hung the server in its floor-plan job, which then ran out of memory, and boot recovery ran it again.
  const server = await startServer()
  try {
    const filename = await upload(server, 'far.glb', roomSidecar([{ label: 'chair', worldPos: { x: -1e18, y: 0, z: 0 } }]))
    const base = filename.replace(/\.glb$/, '')
    let job: WorldJob | undefined
    const deadline = Date.now() + 40_000
    while (!job && Date.now() < deadline) {
      job = (await settledJobs(server)).find((candidate) => candidate.type === 'floor-plan')
      if (!job) await new Promise((resolve) => setTimeout(resolve, 150))
    }
    assert(job, `no floor-plan job\n${server.log()}`)
    assertEquals(job.status, 'completed', `${job.error ?? job.result}\n${server.log()}`)
    assertEquals((await server.get(`/scans/${base}.floor-plan.json`)).json<FloorPlanFile>().objects?.length, 4, 'the room\'s four, not the far one')
    assertEquals(gridLineCount((await server.get(`/scans/${base}.floor-plan.svg`)).text), 12)
    assertEquals((await server.get('/worlds/default')).status, 200, 'the server still answers')
  } finally {
    await server.stop()
  }
})

test('FLOORPLAN_AUTO=0 queues nothing on upload, and the Generate button still draws the plan from the planes', async () => {
  const server = await startServer({ FLOORPLAN_AUTO: '0' })
  try {
    const filename = await upload(server, 'partial.glb', partialWallSidecar())
    const before = await settledJobs(server)
    assertEquals(before.filter((job) => job.type === 'floor-plan').length, 0, 'none queued by the upload')
    const queued = await server.post('/worlds/default/jobs', { type: 'floor-plan', scanId: scanIdFor(filename) })
    assertEquals(queued.status, 202, queued.text)
    const done = (await settledJobs(server)).find((job) => job.jobId === queued.json<WorldJob>().jobId)!
    assertEquals(done.status, 'completed', `${done.error ?? done.result}\n${server.log()}`)
    const metadata = done.artifacts?.find((a) => a.type === 'floor-plan')?.metadata
    assertEquals(metadata?.['tool'], 'scene-planes')
    assertEquals(metadata?.['missingCoverage'], ['floor', 'walls'])
    assertEquals(metadata?.['ceilingHeightM'], null)
    assertEquals(metadata?.['areaM2'], null)
  } finally {
    await server.stop()
  }
})

test('a Quest mesh cut stays in plan coordinates and declines a different tracking epoch', () => {
  const sidecar = roomSidecar()
  const graph = sidecar.sceneGraph as { source: string; epoch: number; planes: {epoch:number}[] }
  graph.epoch = 4
  graph.source = 'meta-openxr'
  for (const plane of graph.planes) plane.epoch = 4
  const mesh = { epoch: 4, positions: [-2,0,-1.5, 2,0,-1.5, 2,2.5,-1.5, -2,2.5,-1.5], indices: [0,1,2, 2,3,0] }
  const draw = () => buildScenePlan(scenePlanSource({ ...sidecar, roomMesh: mesh })!)
  const cut = draw().section!
  assertEquals([cut.height, cut.thickness, cut.source], [1.2, 0, 'mesh'])
  assert(cut.points.length > 125)
  assert(cut.points.every(([x,y]) => x >= -2 && x <= 2 && y === 1.5))
  mesh.epoch++
  assertEquals(draw().section, undefined)
})

test('an IFC still being made when its scan is deleted is not sent: the deletion answered first', {
  skip: process.platform === 'win32' && 'needs a shell script as the IFC interpreter',
}, async () => {
  const base = '1700000000002_ifc'
  let root = ''
  const env: Record<string, string> = { FLOORPLAN_AUTO: '0' }
  const server = await startServer(env, async (dirs) => {
    root = dirs.root
    // Stands in for the IFC worker: it says it has started, waits to be let go, then writes its file as the worker does.
    const worker = `${root}/slow-ifc.sh`
    await fs.writeFile(worker, `#!/bin/sh\ntouch '${root}/started'\nwhile [ ! -e '${root}/go' ]; do sleep 0.05; done\nprintf 'ISO-10303-21;' > "$3"\n`)
    await fs.chmod(worker, 0o755)
    env.SCAN_TAGS_PYTHON = worker
    await fs.writeFile(`${dirs.scansDir}/${base}.glb`, glb())
    await fs.writeFile(`${dirs.scansDir}/${base}.floor-plan.json`, JSON.stringify(buildScenePlan(scenePlanSource(roomSidecar())!)))
  })
  try {
    const pending = server.get(`/scans/${base}.glb/floor-plan.ifc`)
    pending.catch(() => {})
    for (let tries = 0; !(await fs.access(`${root}/started`).then(() => true, () => false)); tries++) {
      assert(tries < 400, `the IFC worker never started: ${server.log()}`)
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    const deleted = await server.request('DELETE', `/scans/${base}.glb`)
    assertEquals(deleted.status, 200, deleted.text)
    await fs.writeFile(`${root}/go`, '')
    const reply = await pending
    assertEquals([reply.status, reply.json()], [404, { error: 'Scan unavailable' }], 'the IFC made before the deletion stays unsent')
  } finally {
    await fs.writeFile(`${root}/go`, '').catch(() => {})
    await server.stop()
  }
})
