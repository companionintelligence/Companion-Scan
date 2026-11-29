/**
 * Openings and room names on the floor plan (src/shared/floor_plan_openings.ts, server/floor_plan_openings.ts, and the
 * step server/floor_plan.ts runs after the worker).
 *
 * The room is the floor-plan fixtures' 4 x 3 x 2.5 m one: AR x in [0, 4], z in [0, 3], floor at y = 0. A door is on the
 * z = 0 wall and a window on the x = 4 wall, each seen from three places. Their outlines are the corners projected into
 * each camera, so the geometry that derives them is checked against truth it did not compute. Beside them is noise that
 * must be rejected: a misread seen once, a framed thing standing in the middle of the room, a "door" up by the ceiling,
 * a low score, a box far too wide, two frames from one spot, and a frame with no pose. A thing standing out from a wall
 * is also walked past, and seen from close together, and a window is seen through an open passage: none of them may
 * become an opening in the wall behind or in the passage.
 *
 * Pure geometry first, then the file reading, then the driver with a stand-in worker, then the real worker on a cloud
 * in a tilted LingBot frame, which is what shows the openings and the walls share a frame. The last needs numpy and is
 * skipped without it.
 */
import { assert, assertEquals, assertFalse, assertStringIncludes } from './assert.ts'

import { buildRedrawArgs, runFloorPlan } from '../../../server/floor_plan.ts'
import {
  ESTIMATES_NOTE,
  openingPlanOf,
  planTextWithEstimates,
  posedInOneFrame,
  readPlanEstimates,
} from '../../../server/floor_plan_openings.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import { deriveIntrinsics, poseToMatrix, readKeyframes } from '../../../server/splat/splat_train_dataset.ts'
import {
  deriveOpenings,
  type OpeningFrame,
  type OpeningKind,
  openingKindOfLabel,
  type OpeningPlan,
  type OpeningSighting,
  type PlacedObject,
  ROOM_NAMES,
  suggestRoomName,
  wallFaces,
} from '../../../src/shared/floor_plan_openings.ts'
import type { FloorPlanEstimatedOpening } from '../../../src/world/types.ts'
import { jpegHeader } from './colmap_model_fixtures.ts'
import { type CapturedCamera, floorPlanPython, lookQuat, ROOM, writeCapturedRoom } from './floor_plan_fixtures.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

const PYTHON = await floorPlanPython()
const W = 480
const H = 640
const FOV = 75

type Vec3 = [number, number, number]

/** The four corners of a rectangle on a wall, in the AR frame. */
const DOOR: Vec3[] = [[0.6, 0, 0], [1.5, 0, 0], [1.5, 2.05, 0], [0.6, 2.05, 0]]
const WINDOW: Vec3[] = [[4, 0.9, 0.9], [4, 0.9, 2.1], [4, 2.0, 2.1], [4, 2.0, 0.9]]
/** A framed thing standing in the middle of the room, which a detector may call a window. */
const MID_ROOM: Vec3[] = [[1.8, 1.0, 1.5], [2.4, 1.0, 1.5], [2.4, 1.6, 1.5], [1.8, 1.6, 1.5]]

const camera = (position: Vec3, lookAt: Vec3): CapturedCamera => ({ position, lookAt, fovYDeg: FOV })

/** Keyframes by index: 0-2 face the door, 3-5 the window, 6-7 the middle-of-the-room thing, 8-10 the far wall. */
const CAMERAS: CapturedCamera[] = [
  camera([1.0, 1.4, 2.3], [1.05, 1.0, 0]),
  camera([2.1, 1.4, 2.4], [1.05, 1.0, 0]),
  camera([0.8, 1.5, 2.6], [1.1, 1.0, 0]),
  camera([1.2, 1.4, 1.5], [4, 1.4, 1.5]),
  camera([1.5, 1.5, 0.9], [4, 1.4, 1.5]),
  camera([1.0, 1.4, 2.2], [4, 1.4, 1.5]),
  camera([0.8, 1.4, 2.7], [2.1, 1.3, 1.5]),
  camera([3.2, 1.4, 2.7], [2.1, 1.3, 1.5]),
  camera([2.0, 1.4, 0.6], [2.0, 1.4, 3]),
  camera([2.0, 1.4, 0.6], [2.0, 1.4, 3]),
  camera([3.0, 1.4, 0.5], [2.0, 1.4, 3]),
]

const fileOf = (index: number) => `kf-${String(index).padStart(5, '0')}.jpg`

/** A camera as the server builds it from a keyframe record: the repo's own pose and lens functions. */
function frameOf(c: CapturedCamera, index: number): OpeningFrame {
  const [x, y, z, w] = lookQuat(c.position, c.lookAt)
  const cameraToWorld = poseToMatrix({
    position: { x: c.position[0], y: c.position[1], z: c.position[2] },
    rotation: { x, y, z, w },
  })
  return { file: fileOf(index), camera: { cameraToWorld, ...deriveIntrinsics({ fovYDeg: FOV }, W, H) }, width: W, height: H }
}

const FRAMES = CAMERAS.map(frameOf)

/** The box a camera sees around AR points, cut to the picture. Inclusive pixels, as the panoptic worker reports. */
function boxOf(index: number, corners: Vec3[], frames = FRAMES): [number, number, number, number] {
  const { camera: c } = frames[index]!
  const m = c.cameraToWorld
  const pixels = corners.map((p) => {
    const d = [p[0] - m[0]![3]!, p[1] - m[1]![3]!, p[2] - m[2]![3]!]
    const [x, y, z] = [0, 1, 2].map((col) => m[0]![col]! * d[0]! + m[1]![col]! * d[1]! + m[2]![col]! * d[2]!)
    assert(z! < 0, `kf ${index}: a corner is behind the camera`)
    return [c.cx + (c.flX * x!) / -z!, c.cy - (c.flY * y!) / -z!]
  })
  const xs = pixels.map((p) => p[0]!)
  const ys = pixels.map((p) => p[1]!)
  const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v))
  return [
    clamp(Math.floor(Math.min(...xs)), W - 1),
    clamp(Math.floor(Math.min(...ys)), H - 1),
    clamp(Math.ceil(Math.max(...xs)) - 1, W - 1),
    clamp(Math.ceil(Math.max(...ys)) - 1, H - 1),
  ]
}

const sighting = (index: number, kind: OpeningKind, corners: Vec3[], score = 0.9): OpeningSighting => ({
  file: fileOf(index),
  kind,
  score,
  bboxPx: boxOf(index, corners),
})

const TRUE_SIGHTINGS: OpeningSighting[] = [
  ...[0, 1, 2].map((i) => sighting(i, 'door', DOOR)),
  ...[3, 4, 5].map((i) => sighting(i, 'window', WINDOW)),
]

const NOISE: OpeningSighting[] = [
  // A misread seen on one keyframe only.
  sighting(10, 'door', [[2.6, 0, 3], [3.5, 0, 3], [3.5, 2, 3], [2.6, 2, 3]]),
  // The standing thing: from two places it lands on two different stretches of the far wall.
  sighting(6, 'window', MID_ROOM),
  sighting(7, 'window', MID_ROOM),
  // A "door" up by the ceiling.
  sighting(8, 'door', [[1.6, 1.8, 3], [2.4, 1.8, 3], [2.4, 2.45, 3], [1.6, 2.45, 3]]),
  // Under the score floor.
  sighting(10, 'window', [[0.5, 1, 3], [1.2, 1, 3], [1.2, 1.8, 3], [0.5, 1.8, 3]], 0.4),
  // Wider than a door can be: most of the far wall.
  sighting(8, 'door', [[0.4, 0, 3], [3.6, 0, 3], [3.6, 2.1, 3], [0.4, 2.1, 3]]),
  // A keyframe nothing posed.
  { file: 'kf-00099.jpg', kind: 'door', score: 0.9, bboxPx: [10, 10, 200, 400] },
]

const PLAN: OpeningPlan = {
  walls: [
    { x1: 0, y1: 0, x2: 4, y2: 0 }, // AR z = 0
    { x1: 0, y1: -3, x2: 4, y2: -3 }, // AR z = 3
    { x1: 0, y1: -3, x2: 0, y2: 0 }, // AR x = 0
    { x1: 4, y1: 0, x2: 4, y2: -3 }, // AR x = 4
  ],
  rooms: [{ polygon: [[0, -3], [4, -3], [4, 0], [0, 0]] }],
  floorZ: 0,
  ceilingZ: ROOM.height,
}

const near = (actual: number, expected: number, tolerance: number, what: string) =>
  assert(Math.abs(actual - expected) <= tolerance, `${what}: ${actual}, expected ${expected} within ${tolerance}`)

/** The door and window where they are, in plan coordinates (x, -z). */
function assertDoorAndWindow(openings: FloorPlanEstimatedOpening[], plan: OpeningPlan, tolerance: number) {
  assertEquals(openings.map((o) => o.kind).sort(), ['door', 'window'], JSON.stringify(openings))
  const door = openings.find((o) => o.kind === 'door')!
  const window_ = openings.find((o) => o.kind === 'window')!
  const ends = (o: FloorPlanEstimatedOpening, axis: 'x' | 'y') => [o[`${axis}1`], o[`${axis}2`]].sort((a, b) => a - b)
  near(ends(door, 'x')[0]!, 0.6, tolerance, 'door from x')
  near(ends(door, 'x')[1]!, 1.5, tolerance, 'door to x')
  near(door.y1, 0, tolerance, 'door on the z = 0 wall')
  near(door.width, 0.9, tolerance, 'door width')
  near(ends(window_, 'y')[0]!, -2.1, tolerance, 'window to plan y (AR z 2.1)')
  near(ends(window_, 'y')[1]!, -0.9, tolerance, 'window from plan y (AR z 0.9)')
  near(window_.x1, 4, tolerance, 'window on the x = 4 wall')
  near(window_.width, 1.2, tolerance, 'window width')
  for (const o of openings) {
    // `wall` and `offset` say the same place as the ends do.
    const wall = plan.walls[o.wall]!
    const length = Math.hypot(wall.x2 - wall.x1, wall.y2 - wall.y1)
    near(wall.x1 + ((wall.x2 - wall.x1) / length) * o.offset, o.x1, 0.02, `${o.kind} offset x`)
    near(wall.y1 + ((wall.y2 - wall.y1) / length) * o.offset, o.y1, 0.02, `${o.kind} offset y`)
    assertEquals(o.estimate, true)
    assert(o.confidence >= 0.2 && o.confidence <= 0.95, `${o.kind} confidence ${o.confidence}`)
    assertFalse('widthTruncated' in o, 'whole outlines were seen')
  }
  assertEquals(door.supportingFrames, [fileOf(0), fileOf(1), fileOf(2)])
  assertEquals(window_.supportingFrames, [fileOf(3), fileOf(4), fileOf(5)])
}

// ── Pure geometry ───────────────────────────────────────────────────────────

test('labels: the ADE20K and scanner names for a door or a window, and nothing like them', () => {
  for (const label of ['door', 'Door ', 'screen door, screen', 'doorway']) assertEquals(openingKindOfLabel(label), 'door', label)
  for (const label of ['window', 'window ', 'windowpane, window']) assertEquals(openingKindOfLabel(label), 'window', label)
  for (const label of ['screen', 'cabinet', 'windowsill', 'cabinet door', '']) assertEquals(openingKindOfLabel(label), null, label)
})

test('a door and a window seen from several poses are found; the noise beside them is not', () => {
  const result = deriveOpenings(PLAN, FRAMES, [...TRUE_SIGHTINGS, ...NOISE])
  assertDoorAndWindow(result.openings, PLAN, 0.15)
  assertEquals(result.used, 6)
  assertEquals(result.rejected['low-score'], 1)
  assertEquals(result.rejected['no-pose'], 1)
  assertEquals(result.rejected['height'], 1)
  assertEquals(result.rejected['size'], 1)
  // The misread seen once, and the standing thing's two landings.
  assertEquals(result.rejected['single-view'], 3)
  assertEquals(Object.values(result.rejected).reduce((a, b) => a + b, 0) + result.used, 6 + NOISE.length)
})

test('the same input gives the same openings, whatever order it comes in', () => {
  const forward = deriveOpenings(PLAN, FRAMES, [...TRUE_SIGHTINGS, ...NOISE])
  const backward = deriveOpenings(PLAN, [...FRAMES].reverse(), [...TRUE_SIGHTINGS, ...NOISE].reverse())
  assertEquals(backward.openings, forward.openings)
})

test('one view, or several from one spot, is not enough', () => {
  const once = deriveOpenings(PLAN, FRAMES, [TRUE_SIGHTINGS[0]!])
  assertEquals(once.openings, [])
  assertEquals(once.rejected, { 'single-view': 1 })
  // Two outlines on one keyframe are one view.
  assertEquals(deriveOpenings(PLAN, FRAMES, [TRUE_SIGHTINGS[0]!, TRUE_SIGHTINGS[0]!]).rejected, { 'single-view': 2 })
  // Keyframes 8 and 9 stand in the same place.
  const far: Vec3[] = [[1.6, 0, 3], [2.5, 0, 3], [2.5, 2, 3], [1.6, 2, 3]]
  const still = deriveOpenings(PLAN, FRAMES, [sighting(8, 'door', far), sighting(9, 'door', far)])
  assertEquals(still.openings, [])
  assertEquals(still.rejected, { 'no-baseline': 2 })
})

/** A window outline on every one of these cameras, of whatever stands at `corners`, and what it comes to. */
function seenFrom(cameras: CapturedCamera[], corners: Vec3[], plan: OpeningPlan = PLAN) {
  const frames = cameras.map(frameOf)
  const sightings = frames.map((f, i) => ({ file: f.file, kind: 'window' as const, score: 0.9, bboxPx: boxOf(i, corners, frames) }))
  return deriveOpenings(plan, frames, sightings)
}

/** Level cameras side by side at these x, facing the z = 0 wall from `z`. */
const abreast = (xs: number[], z = 2.8): CapturedCamera[] => xs.map((x) => camera([x, 1.4, z], [x, 1.3, 0]))

/** A rectangle facing the z = 0 wall, `z` out from it. */
const standing = (z: number): Vec3[] => [[1.7, 0.9, z], [2.3, 0.9, z], [2.3, 1.5, z], [1.7, 1.5, z]]

test('a thing standing out from a wall is not an opening in it, however close together the views are', () => {
  // Close enough that the two places it lands on the wall still overlap.
  for (const apart of [0.26, 0.4]) {
    const result = seenFrom(abreast([2 - apart / 2, 2 + apart / 2]), standing(1.5))
    assertEquals(result.openings, [], `apart ${apart}`)
    assertEquals(result.rejected, { 'off-plane': 2 }, `apart ${apart}`)
  }
  // Walking past it, a frame every 0.12.
  const walk = seenFrom(abreast(Array.from({ length: 17 }, (_, i) => 1 + i * 0.12)), standing(1.5))
  assertEquals(walk.openings, [])
  assertEquals(walk.rejected, { 'off-plane': 17 })
  // Nearer the wall, from farther apart.
  const near_ = seenFrom(abreast([1.5, 2.5]), standing(0.6))
  assertEquals(near_.openings, [])
  assertEquals(near_.rejected, { 'off-plane': 2 })
  // The same views of the same rectangle flat on the wall are an opening.
  const flat = seenFrom(abreast([1.5, 2.5]), standing(0))
  assertEquals(flat.openings.length, 1, JSON.stringify(flat))
  near(flat.openings[0]!.width, 0.6, 0.02, 'width')
})

test('views too alike to tell a thing on the wall from one in front of it report nothing', () => {
  const result = seenFrom(abreast([1.8, 2.2]), standing(0))
  assertEquals(result.openings, [])
  assertEquals(result.rejected, { 'no-baseline': 2 })
})

test('outlines a few pixels off still give the door and the window', () => {
  const jitter = [[4, -5, -3, 5], [-5, 3, 5, -4], [3, 5, -5, -2]]
  const off = TRUE_SIGHTINGS.map((s, i) => ({
    ...s,
    bboxPx: s.bboxPx.map((v, side) => v + jitter[i % 3]![side]!) as [number, number, number, number],
  }))
  assertEquals(deriveOpenings(PLAN, FRAMES, off).openings.map((o) => o.kind).sort(), ['door', 'window'])
})

/** The z = 0 wall with a passage from x = 1 to 3.5, and a solid wall 2 beyond it. */
const PASSAGE: OpeningPlan = {
  walls: [{ x1: 0, y1: 0, x2: 1, y2: 0 }, { x1: 3.5, y1: 0, x2: 4, y2: 0 }, { x1: 0, y1: 2, x2: 4, y2: 2 }],
  rooms: [],
  floorZ: 0,
  ceilingZ: ROOM.height,
}

test('a window seen through an open passage is not put in the passage', () => {
  const faces = wallFaces(PASSAGE)
  assertEquals(faces.find((f) => f.wall === 0)?.solid, [[0, 1], [3.5, 4]], JSON.stringify(faces))
  const beyond: Vec3[] = [[1.6, 0.9, -2], [2.4, 0.9, -2], [2.4, 1.9, -2], [1.6, 1.9, -2]]
  for (const apart of [0.3, 0.5]) {
    const result = seenFrom(abreast([2 - apart / 2, 2 + apart / 2], 2), beyond, PASSAGE)
    assertEquals(result.openings, [], `apart ${apart}: ${JSON.stringify(result)}`)
  }
})

test('the gap of a passage hides nothing: a view through it that does not name the opening counts against it', () => {
  // A window on the far wall, seen from between the two walls, looking away from the passage.
  const onFar: Vec3[] = [[1.6, 0.9, -2], [2.4, 0.9, -2], [2.4, 1.9, -2], [1.6, 1.9, -2]]
  const cameras = [1.5, 2.5].map((x) => camera([x, 1.4, -0.2], [x, 1.4, -2]))
  const frames = cameras.map(frameOf)
  const sightings = frames.map((f, i) => ({ file: f.file, kind: 'window' as const, score: 0.9, bboxPx: boxOf(i, onFar, frames) }))
  const alone = deriveOpenings(PASSAGE, frames, sightings).openings[0]!
  // Behind the passage, looking through it at the same window.
  const through = { ...frameOf(camera([2, 1.4, 2], [2, 1.4, -2]), 90), file: 'kf-00090.jpg' }
  const doubted = deriveOpenings(PASSAGE, [...frames, through], sightings).openings[0]!
  assert(doubted.confidence < alone.confidence, `${doubted.confidence} < ${alone.confidence}`)
})

test('a camera looking down or up reads the width of a door, not the spread of its converging sides', () => {
  const door: Vec3[] = [[1.55, 0, 0], [2.45, 0, 0], [2.45, 2.05, 0], [1.55, 2.05, 0]]
  // Level; aimed down at the foot of the door; from low down aimed up; each with one view well to the side.
  const poses: Array<[height: number, lookHeight: number, distance: number]> = [[1.4, 1.4, 2.8], [1.7, 0.4, 2.9], [0.6, 1.4, 2.9]]
  for (const [height, lookHeight, distance] of poses) {
    const frames = [1.2, 2.0, 2.8].map((x) => frameOf(camera([x, height, distance], [2 + (x - 2) * 0.3, lookHeight, 0]), x * 10))
    const sightings = frames.map((f, i) => ({ file: f.file, kind: 'door' as const, score: 0.9, bboxPx: boxOf(i, door, frames) }))
    assert(sightings.every((s) => s.bboxPx[0] > 2 && s.bboxPx[1] > 2 && s.bboxPx[2] < W - 3 && s.bboxPx[3] < H - 3), 'whole')
    const [found] = deriveOpenings(PLAN, frames, sightings).openings
    assert(found, `looking ${height} to ${lookHeight}`)
    near(found.width, 0.9, 0.03, `width looking ${height} to ${lookHeight}`)
    near(Math.min(found.x1, found.x2), 1.55, 0.02, 'left end')
    near(Math.max(found.x1, found.x2), 2.45, 0.02, 'right end')
  }
})

test('keyframes that had the opening in view and did not name it lower its confidence', () => {
  const seen = TRUE_SIGHTINGS.slice(0, 3)
  const alone = deriveOpenings(PLAN, FRAMES.slice(0, 3), seen).openings[0]!
  // The same camera positions again, with no door named on them.
  const silent = [0, 1, 2].flatMap((i) => [0, 1, 2].map((n) => ({ ...FRAMES[i]!, file: `kf-9${i}${n}00.jpg` })))
  const doubted = deriveOpenings(PLAN, [...FRAMES.slice(0, 3), ...silent], seen).openings[0]!
  assert(doubted.confidence < alone.confidence, `${doubted.confidence} < ${alone.confidence}`)
})

test('a wall the fit broke at the doorway is still one wall, and the door in the gap is found on it', () => {
  const plan: OpeningPlan = {
    ...PLAN,
    walls: [{ x1: 1.55, y1: 0, x2: 4, y2: 0 }, { x1: 0, y1: 0.01, x2: 0.55, y2: 0.01 }, ...PLAN.walls.slice(1)],
  }
  const faces = wallFaces(plan)
  assertEquals(faces.length, 4, JSON.stringify(faces))
  const { openings } = deriveOpenings(plan, FRAMES, TRUE_SIGHTINGS)
  assertDoorAndWindow(openings, plan, 0.15)
  const door = openings.find((o) => o.kind === 'door')!
  assertEquals(door.wall, 0, 'the longest segment on the line')
  assert(door.offset < 0, `the door is before that segment's first end: ${door.offset}`)
})

test('an end that no picture holds is marked as truncated', () => {
  // Both cameras aim well right of the door, so its x = 0.6 side is out of both pictures.
  const frames = [camera([2.0, 1.4, 2.4], [2.2, 1.0, 0]), camera([2.8, 1.4, 2.4], [2.6, 1.0, 0])].map(frameOf)
  const cut = [0, 1].map((i) => ({ file: fileOf(i), kind: 'door' as const, score: 0.9, bboxPx: boxOf(i, DOOR, frames) }))
  assert(cut.every((s) => s.bboxPx[0] === 0), 'the outlines run off the left of the picture')
  const { openings } = deriveOpenings(PLAN, frames, cut)
  assertEquals(openings.length, 1, JSON.stringify(openings))
  assertEquals(openings[0]!.widthTruncated, true)
  assert(openings[0]!.width < 0.9, `only what was seen: ${openings[0]!.width}`)
  near(Math.max(openings[0]!.x1, openings[0]!.x2), 1.5, 0.15, 'the end that was seen')
})

test('one stretch of wall named both a door and a window is reported once', () => {
  const both = [...TRUE_SIGHTINGS.slice(0, 3), ...[0, 1].map((i) => sighting(i, 'window', DOOR, 0.6))]
  const result = deriveOpenings(PLAN, FRAMES, both)
  assertEquals(result.openings.map((o) => o.kind), ['door'])
  assertEquals(result.rejected['overlapped'], 2)
})

const object = (label: string, x: number, z: number, confidence: number | null = 0.9): PlacedObject => ({
  label,
  confidence,
  position: { x, y: 0.5, z },
})

test('a room name is suggested from the objects inside the outline, with a confidence', () => {
  const polygon = PLAN.rooms[0]!.polygon
  const bedroom = suggestRoomName(polygon, PLAN, [object('bed ', 1, 1), object('lamp', 2, 2), object('pillow', 1.1, 1.1)])!
  assertEquals(bedroom.name, 'bedroom')
  assertEquals(bedroom.objects, ['bed', 'pillow'])
  assertEquals(bedroom.estimate, true)
  assert(bedroom.confidence >= 0.2 && bedroom.confidence <= 0.9, `${bedroom.confidence}`)
  const bathroom = suggestRoomName(polygon, PLAN, [object('toilet, can, commode', 1, 1), object('sink', 2, 1)])!
  assertEquals(bathroom.name, 'bathroom')
  // One bed seen five times is one bed.
  const repeated = suggestRoomName(polygon, PLAN, [0, 0.1, 0.2, 0.3, 0.4].map((d) => object('bed', 1 + d, 1)))!
  assertEquals(repeated.confidence, suggestRoomName(polygon, PLAN, [object('bed', 1, 1)])!.confidence)
})

test('no room name from what does not say: weak objects, a tie, or objects outside the room', () => {
  const polygon = PLAN.rooms[0]!.polygon
  assertEquals(suggestRoomName(polygon, PLAN, [object('chair', 1, 1), object('chair', 3, 2), object('lamp', 2, 2)]), null)
  assertEquals(suggestRoomName(polygon, PLAN, [object('sink', 1, 1)]), null, 'a sink is a kitchen or a bathroom')
  assertEquals(suggestRoomName(polygon, PLAN, [object('bed', 7, 1), object('bed', 1, -2)]), null, 'outside')
  assertEquals(suggestRoomName(polygon, PLAN, [{ ...object('bed', 1, 1), position: { x: 1, y: 6, z: 1 } }]), null, 'a floor up')
  assertEquals(suggestRoomName(polygon, PLAN, []), null)
})

// ── Reading the session ─────────────────────────────────────────────────────

/** The plan JSON as the worker writes it, for this room. */
const WORKER_PLAN = {
  schemaVersion: 1,
  tool: 'floor-plan-worker',
  disclaimer: 'derived, not survey-grade; metres, from the capture\'s AR tracking',
  units: 'm',
  frame: 'scan',
  floorZ: 0,
  ceilingZ: ROOM.height,
  ceilingHeightM: ROOM.height,
  areaM2: 12,
  walls: PLAN.walls.map((w) => ({ ...w, lengthM: Math.hypot(w.x2 - w.x1, w.y2 - w.y1) })),
  rooms: [{ polygon: PLAN.rooms[0]!.polygon, areaM2: 12, method: 'rectilinear' }],
}

/** panoptic.segments.json as scripts/panoptic_worker.py writes it. A window is "stuff" to some label lists. */
function segmentsFile(sightings: OpeningSighting[], frames = CAMERAS.length): string {
  return JSON.stringify({
    model: 'test',
    thingSource: 'class-id',
    frames: Array.from({ length: frames }, (_, i) => ({
      file: fileOf(i),
      segments: sightings.filter((s) => s.file === fileOf(i)).map((s) => ({
        label: s.kind === 'window' ? 'windowpane, window' : 'door',
        isThing: s.kind === 'door',
        score: s.score,
        areaPx: (s.bboxPx[2] - s.bboxPx[0] + 1) * (s.bboxPx[3] - s.bboxPx[1] + 1),
        centroidPx: [(s.bboxPx[0] + s.bboxPx[2]) / 2, (s.bboxPx[1] + s.bboxPx[3]) / 2],
        bboxPx: s.bboxPx,
      })),
    })),
  })
}

/** A session with the capture's keyframes (images and poses) and, unless told not to, its segments. */
async function makeSession(opts: { segments?: string | null; cloud?: boolean } = {}) {
  const tmp = await makeTempDir({ prefix: 'floor-plan-openings-' })
  const session = `${tmp}/sess-openings-test`
  await fs.mkdir(session)
  await writeCapturedRoom(session, { cameras: CAMERAS, scaleMode: 'webxr-metric', write: { cloud: opts.cloud ?? false } })
  if (!opts.cloud) await fs.writeFile(`${session}/lingbot-map.point-cloud.ply`, 'ply\nend_header\n')
  for (let i = 0; i < CAMERAS.length; i++) await fs.writeFile(`${session}/${fileOf(i)}`, jpegHeader(W, H, i))
  if (opts.segments !== null) {
    await fs.writeFile(`${session}/panoptic.segments.json`, opts.segments ?? segmentsFile([...TRUE_SIGHTINGS, ...NOISE]))
  }
  return { tmp, session }
}

/** A scan sidecar as the exporter writes one: live detections with a position and no keyframe. */
const SIDECAR = JSON.stringify({
  detections: [
    { label: 'bed', confidence: 0.8, worldPos: { x: 2, y: 0.4, z: 2 } },
    { label: 'door', confidence: 0.9, worldPos: { x: 1, y: 1, z: 0 } },
  ],
})

test('the segments, poses and images of a session give the openings, and the sidecar\'s objects a room name', async () => {
  const { tmp, session } = await makeSession()
  try {
    await fs.writeFile(`${tmp}/scan.json`, SIDECAR)
    const estimates = await readPlanEstimates(WORKER_PLAN, {
      sessionDir: session,
      records: await readKeyframes(session),
      scanMetaPath: `${tmp}/scan.json`,
    })
    assertDoorAndWindow(estimates.openings, PLAN, 0.15)
    assertEquals(estimates.openingsSkippedReason, undefined)
    assertEquals(estimates.openingsEvidence?.source, 'panoptic-segments')
    assertEquals(estimates.openingsEvidence?.used, 6)
    // The sighting on kf-00099 is on no segmented frame, so the file does not carry it.
    assertEquals(estimates.openingsEvidence?.sightings, 6 + NOISE.length - 1)
    assertEquals(estimates.roomNames[0]?.name, 'bedroom')

    const text = planTextWithEstimates(WORKER_PLAN, estimates)!
    const plan = JSON.parse(text)
    assertEquals(plan.openings.length, 2)
    assertEquals(plan.rooms[0].suggestedName.name, 'bedroom')
    assertEquals(plan.estimatesNote, ESTIMATES_NOTE)
    assertEquals(plan.walls, WORKER_PLAN.walls, 'what the worker measured is as it was')
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('with no pose-linked detections it says so and adds nothing', async () => {
  const { tmp, session } = await makeSession({ segments: null })
  try {
    // Live detections only: positions, but no keyframe and no outline, so no opening from them.
    await fs.writeFile(`${tmp}/scan.json`, JSON.stringify({ detections: [{ label: 'door', confidence: 0.9, worldPos: { x: 1, y: 1, z: 0 } }] }))
    const records = await readKeyframes(session)
    const estimates = await readPlanEstimates(WORKER_PLAN, { sessionDir: session, records, scanMetaPath: `${tmp}/scan.json` })
    assertEquals(estimates.openings, [])
    assertStringIncludes(estimates.openingsSkippedReason ?? '', 'no pose-linked detections')
    assertStringIncludes(estimates.openingsSkippedReason ?? '', 'panoptic-scan')
    assertEquals(estimates.roomNames, [null])
    assert(estimates.roomNameSkippedReason)
    assertEquals(planTextWithEstimates(WORKER_PLAN, estimates), null)

    // Segments with no door or window, and door segments on keyframes with no pose, say so too.
    await fs.writeFile(`${session}/panoptic.segments.json`, segmentsFile([]))
    const empty = await readPlanEstimates(WORKER_PLAN, { sessionDir: session, records })
    assertStringIncludes(empty.openingsSkippedReason ?? '', 'no pose-linked detections of a door or window')
    assertStringIncludes(empty.roomNameSkippedReason ?? '', 'no objects with a position')
    await fs.writeFile(`${session}/panoptic.segments.json`, segmentsFile(TRUE_SIGHTINGS))
    const unposed = await readPlanEstimates(WORKER_PLAN, {
      sessionDir: session,
      records: records.map((r) => ({ index: r.index, file: r.file })),
    })
    assertStringIncludes(unposed.openingsSkippedReason ?? '', 'no pose-linked detections: none of the 6')
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('keyframes from another tracking stretch are not in the plan\'s frame and are left out', async () => {
  const { tmp, session } = await makeSession()
  try {
    // The window's keyframes came after a tracking jump.
    const records = (await readKeyframes(session)).map((r) => ({ ...r, epoch: [3, 4, 5].includes(r.index!) ? 1 : 0 }))
    const { posed, left } = posedInOneFrame(records)
    assertEquals(posed.size, CAMERAS.length - 3)
    assertEquals([...left].sort(), [fileOf(3), fileOf(4), fileOf(5)])
    const estimates = await readPlanEstimates(WORKER_PLAN, { sessionDir: session, records })
    assertEquals(estimates.openings.map((o) => o.kind), ['door'])
    assertEquals(estimates.openingsEvidence?.rejected['other-tracking-frame'], 3)
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('positions from a panoptic lift in another frame are not read for a room name', async () => {
  const { tmp, session } = await makeSession({ segments: null })
  try {
    const records = await readKeyframes(session)
    const lifted = { detections: [{ label: 'bed ', confidence: 0.5, worldPos: { x: 2, y: 0.4, z: 2 } }] }
    const path = `${tmp}/scan.panoptic.detections.json`
    const read = () => readPlanEstimates(WORKER_PLAN, { sessionDir: session, records, panopticDetectionsPath: path })
    await fs.writeFile(path, JSON.stringify(lifted))
    assertEquals((await read()).roomNames[0]?.name, 'bedroom')
    await fs.writeFile(path, JSON.stringify({ ...lifted, metricFrame: { toScanFrame: [] } }))
    assertEquals((await read()).roomNames, [null])
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('a plan without walls, outlines and heights gets nothing', async () => {
  assertEquals(openingPlanOf({ walls: [], rooms: [] }), null)
  const estimates = await readPlanEstimates({ walls: [{}], rooms: [{}] }, { sessionDir: '/nonexistent', records: [] })
  assertEquals(estimates.openings, [])
  assert(estimates.openingsSkippedReason && estimates.roomNameSkippedReason)
})

// ── The driver ──────────────────────────────────────────────────────────────

const FIRST_SVG = '<svg xmlns="http://www.w3.org/2000/svg"></svg>'
const FIRST_DXF = '  0\nEOF\n'
const argOf = (args: string[], flag: string) => args[args.indexOf(flag) + 1]!

/** A stand-in worker: the plan above on the first run, and `redraw` for the second. */
function standIn(runs: string[][], redraw: 'draws' | 'refuses') {
  return async (_bin: string, args: string[]) => {
    runs.push(args)
    if (args.includes('--from-plan')) {
      if (redraw === 'refuses') return { code: 2, stderr: 'worker.py: error: unrecognized arguments: --from-plan x' }
      const plan = JSON.parse(await fs.readFile(argOf(args, '--from-plan'), 'utf8'))
      await fs.writeFile(argOf(args, '--out-svg'), `<svg><!-- ${plan.openings.length} openings --></svg>`)
      await fs.writeFile(argOf(args, '--out-dxf'), `redrawn ${plan.openings.length}\n`)
      return { code: 0, stderr: '' }
    }
    await fs.writeFile(argOf(args, '--out-json'), JSON.stringify(WORKER_PLAN))
    await fs.writeFile(argOf(args, '--out-svg'), FIRST_SVG)
    await fs.writeFile(argOf(args, '--out-dxf'), FIRST_DXF)
    return { code: 0, stderr: '' }
  }
}

async function runDriver(session: string, tmp: string, spawn: ReturnType<typeof standIn>) {
  return await runFloorPlan({
    sessionDir: session,
    outputJsonPath: `${tmp}/scan.floor-plan.json`,
    outputSvgPath: `${tmp}/scan.floor-plan.svg`,
    scanMetaPath: `${tmp}/scan.json`,
    python: process.execPath,
    _spawn: spawn,
  })
}

test('the driver puts the estimates in the plan, has the worker draw it again, and records them in the manifest', async () => {
  const { tmp, session } = await makeSession()
  try {
    await fs.writeFile(`${tmp}/scan.json`, SIDECAR)
    const runs: string[][] = []
    const result = await runDriver(session, tmp, standIn(runs, 'draws'))
    assertEquals(result.status, 'ok', JSON.stringify(result.manifest))
    assertEquals(runs.length, 2)
    assertEquals(runs[1], buildRedrawArgs(runs[0]![0]!, argOf(runs[1]!, '--from-plan'), argOf(runs[1]!, '--out-svg'), argOf(runs[1]!, '--out-dxf')))
    const plan = JSON.parse(await fs.readFile(`${tmp}/scan.floor-plan.json`, 'utf8'))
    assertEquals(plan.openings.length, 2)
    assertStringIncludes(await fs.readFile(`${tmp}/scan.floor-plan.svg`, 'utf8'), '2 openings')
    assertEquals(await fs.readFile(`${tmp}/scan.floor-plan.dxf`, 'utf8'), 'redrawn 2\n')
    assertEquals(result.manifest.openings, plan.openings)
    assertEquals(result.manifest.roomName?.name, 'bedroom')
    assertEquals(result.manifest.estimatesNote, ESTIMATES_NOTE)
    assertEquals(result.manifest.estimatesDrawingSkippedReason, undefined)
    assertEquals(result.manifest.openingsSkippedReason, undefined)
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('a worker that cannot draw a plan again keeps its first drawings, and the manifest says so', async () => {
  const { tmp, session } = await makeSession()
  try {
    const result = await runDriver(session, tmp, standIn([], 'refuses'))
    assertEquals(result.status, 'ok')
    assertEquals(await fs.readFile(`${tmp}/scan.floor-plan.svg`, 'utf8'), FIRST_SVG)
    assertEquals(await fs.readFile(`${tmp}/scan.floor-plan.dxf`, 'utf8'), FIRST_DXF)
    assertEquals(result.manifest.openings?.length, 2, 'the JSON and manifest still have them')
    assertStringIncludes(result.manifest.estimatesDrawingSkippedReason ?? '', 'unrecognized arguments')
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('with nothing to add, the worker runs once and its files are left byte for byte', async () => {
  const { tmp, session } = await makeSession({ segments: null })
  try {
    const runs: string[][] = []
    const result = await runDriver(session, tmp, standIn(runs, 'draws'))
    assertEquals(result.status, 'ok')
    assertEquals(runs.length, 1)
    assertEquals(await fs.readFile(`${tmp}/scan.floor-plan.json`, 'utf8'), JSON.stringify(WORKER_PLAN))
    assertEquals(await fs.readFile(`${tmp}/scan.floor-plan.svg`, 'utf8'), FIRST_SVG)
    assertEquals(result.manifest.openings, undefined)
    assertEquals(result.manifest.roomName, undefined)
    assertEquals(result.manifest.estimatesNote, undefined)
    assertStringIncludes(result.manifest.openingsSkippedReason ?? '', 'no pose-linked detections')
    assert(result.manifest.roomNameSkippedReason)
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

// ── The real worker ─────────────────────────────────────────────────────────

test('the real worker: openings land on the walls it fitted from a tilted cloud, and are drawn', { skip: !PYTHON?.numpy }, async () => {
  const { tmp, session } = await makeSession({ cloud: true })
  try {
    await fs.writeFile(`${tmp}/scan.json`, SIDECAR)
    const result = await runFloorPlan({
      sessionDir: session,
      outputJsonPath: `${tmp}/scan.floor-plan.json`,
      outputSvgPath: `${tmp}/scan.floor-plan.svg`,
      scanMetaPath: `${tmp}/scan.json`,
      uncalibrated: true,
      python: PYTHON!.path,
    })
    assertEquals(result.status, 'ok', result.log)
    assertEquals(result.manifest.units, 'm')
    assertEquals(result.manifest.estimatesDrawingSkippedReason, undefined)
    const plan = JSON.parse(await fs.readFile(`${tmp}/scan.floor-plan.json`, 'utf8'))
    assertDoorAndWindow(plan.openings, openingPlanOf(plan)!, 0.2)
    assertEquals(plan.rooms[0].suggestedName.name, 'bedroom')
    const svg = await fs.readFile(`${tmp}/scan.floor-plan.svg`, 'utf8')
    assertStringIncludes(svg, 'class="opening opening-door"')
    assertStringIncludes(svg, 'class="opening opening-window"')
    assertStringIncludes(svg, 'possibly bedroom (estimate')
    assertStringIncludes(svg, ESTIMATES_NOTE)
    const dxf = await fs.readFile(`${tmp}/scan.floor-plan.dxf`, 'utf8')
    assertStringIncludes(dxf, '\n  8\nOPENINGS\n')
    assertStringIncludes(dxf, ESTIMATES_NOTE)
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('the worker draws every room name that can be suggested', async () => {
  const worker = await fs.readFile(new URL('../../../scripts/floor_plan_worker.py', import.meta.url), 'utf8')
  const line = worker.split('\n').find((l) => l.startsWith('ROOM_NAMES = '))!
  for (const name of ROOM_NAMES) assertStringIncludes(line, `"${name}"`)
  assertStringIncludes(worker, `ESTIMATES_NOTE = "${ESTIMATES_NOTE}"`)
})
