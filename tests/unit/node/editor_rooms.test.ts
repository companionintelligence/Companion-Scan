/**
 * The rooms' names in the editor's view and where the view goes for them (docs/factory/30-editor-redesign/0002): where a
 * room's name stands, what the whole place frames and what a place left behind leaves on the view. viewer.ts runs its DOM
 * code when imported, so, as in move_mode.test.ts, its functions are taken from the source, types stripped, and run on
 * stand-ins. tests/mock-editor-rooms.spec.ts drives the same in Chromium.
 *
 * Run: node --no-warnings --test tests/unit/node/editor_rooms.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import * as THREE from 'three'
import { NO_ROOM_ID, scanLinedUp } from '../../../src/project/home-model.ts'
import type { Box } from '../../../src/viewer/room-view-model.ts'

const VIEWER = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

/** A top-level function of viewer.ts, types stripped, from its `function` line to the closing brace at column 0. */
function viewerFunction(name: string): string {
  const from = Math.max(VIEWER.indexOf(`\nfunction ${name}(`), VIEWER.indexOf(`\nasync function ${name}(`))
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3))
}

/** A room-sized box with its middle at `x` metres along the floor. */
const roomBox = (x: number, half = 2): Box => ({ min: [x - half, 0, -2], max: [x + half, 2.4, 2] })

/** scansBox as the stand-ins' scans give it: one box round the boxes of those it is asked about. */
function boxesOf(boxes: Record<string, Box>): (ids: readonly string[]) => Box | null {
  return (ids) => {
    const known = ids.map((id) => boxes[id]).filter((box): box is Box => box !== undefined)
    if (known.length === 0) return null
    const edge = (pick: (box: Box) => number[], of: (...values: number[]) => number) =>
      [0, 1, 2].map((axis) => of(...known.map((box) => pick(box)[axis]!))) as [number, number, number]
    return { min: edge((box) => box.min, Math.min), max: edge((box) => box.max, Math.max) }
  }
}

/** A scan as the world lists it, lined up or not. */
const scan = (scanId: string, linedUp: boolean) => ({ scanId, ...(linedUp ? { calibrationStatus: 'verified' } : {}) })

// ─── A room's name ───────────────────────────────────────────────────────────

/** plateAt from viewer.ts, in the editor or on the phone, over scans whose roots stand where `at` says. */
function plates(scans: ReturnType<typeof scan>[], boxes: Record<string, Box>, { phone = false, at = {} as Record<string, number> } = {}) {
  const loadedScans = new Map(scans.map(({ scanId }) => {
    const root = new THREE.Group()
    root.position.x = at[scanId] ?? 0
    return [scanId, { root, visible: true, offFloor: false }]
  }))
  const asked: string[][] = []
  const scansBox = (ids: readonly string[]) => {
    asked.push([...ids])
    return boxesOf(boxes)(ids)
  }
  const plateAt = new Function(
    'THREE', 'world', 'scanLinedUp', 'loadedScans', 'scansBox', 'HOME_VIEW_ON', 'scanRendered',
    `${viewerFunction('roomStandsOn')}${viewerFunction('plateAt')}return plateAt`,
  )(THREE, { scans, editPatches: [] }, scanLinedUp, loadedScans, scansBox, phone, (loaded: { visible: boolean }) => loaded.visible) as
    (scanIds: readonly string[]) => (() => THREE.Vector3 | null) | null
  return { plateAt, asked, root: (id: string) => loadedScans.get(id)!.root }
}

test('a room\'s name stands where the view goes for it: over its lined-up scan, not a newer walk that is not lined up yet', () => {
  // As deskRooms gives them: the room's lead first. A newer walk is the lead, and it lies 30 m off until it is lined up.
  const scans = [scan('walk-new', false), scan('walk-old', true)]
  const { plateAt, asked, root } = plates(scans, { 'walk-new': roomBox(30), 'walk-old': roomBox(0) })
  const at = plateAt(['walk-new', 'walk-old'])!
  assert.deepEqual(asked, [['walk-old']])
  assert.deepEqual(at()!.toArray(), [0, 1.2, 0])
  // It stays over that scan while the scan is moved.
  root('walk-old').position.x = 2
  root('walk-old').updateMatrixWorld()
  assert.deepEqual(at()!.toArray(), [2, 1.2, 0])
})

test('with nothing lined up a room\'s name stands over the scan it stands on', () => {
  const scans = [scan('walk-new', false), scan('walk-old', false)]
  const { plateAt, asked } = plates(scans, { 'walk-new': roomBox(30), 'walk-old': roomBox(0) })
  assert.deepEqual(plateAt(['walk-new', 'walk-old'])!()!.toArray(), [30, 1.2, 0])
  assert.deepEqual(asked, [['walk-new']])
})

test('a scan with surfaces and no dots is measured by its geometry, not by the photos and path under its root', () => {
  const body = viewerFunction('scansBox')
  assert.match(body, /all\.union\(scanGeometryBounds\(loaded\.root\)\)/)
  assert.doesNotMatch(body, /setFromObject/)
})

// ─── The whole place ─────────────────────────────────────────────────────────

/** placeBox from viewer.ts over the rooms the editor draws, the newest first in `rooms`. */
function placeBoxOf(rooms: Array<{ id: string, scans: ReturnType<typeof scan>[] }>, boxes: Record<string, Box>): Box | null {
  const reach = Number(/^const HOME_REACH_M = (\d+)$/m.exec(VIEWER)?.[1])
  assert.equal(reach, 40, 'rooms 40 m from the newest are framed')
  const scans = rooms.flatMap((room) => room.scans)
  return new Function(
    'world', 'scanLinedUp', 'scansBox', 'NO_ROOM_ID', 'HOME_REACH_M', 'deskRooms', 'homeRooms',
    `${viewerFunction('roomStandsOn')}${viewerFunction('placeBox')}return placeBox()`,
  )(
    { scans, editPatches: [] }, scanLinedUp, boxesOf(boxes), NO_ROOM_ID, reach,
    () => rooms.map((room) => ({ room: { id: room.id }, scanIds: room.scans.map((one) => one.scanId) })),
    () => rooms.map((room, n) => ({ id: room.id, scannedAt: rooms.length - n })),
  ) as Box | null
}

test('the whole place frames each scan in no room by itself: two of them far apart do not pass the 40 m test together', () => {
  // The kitchen is the newest room. One scan nobody filed is 30 m from it, the other 60 m: between them they average 15 m.
  const box = placeBoxOf(
    [{ id: 'kitchen', scans: [scan('k1', true)] }, { id: NO_ROOM_ID, scans: [scan('near', false), scan('far', false)] }],
    { k1: roomBox(0), near: roomBox(-30), far: roomBox(60) },
  )
  assert.deepEqual(box, { min: [-32, 0, -2], max: [2, 2.4, 2] })
})

// ─── Another place ───────────────────────────────────────────────────────────

/** What initWorldScene does to the rooms' names and the corner's room, run on stand-ins. */
function sceneClears(desk: boolean, homePicked: string | null) {
  const lines = VIEWER.slice(VIEWER.indexOf('\nfunction initWorldScene('), VIEWER.indexOf('\n}\n', VIEWER.indexOf('\nfunction initWorldScene(')))
    .split('\n').filter((line) => /homeLabels|room-here/.test(line) && !line.trimStart().startsWith('//'))
  const removed: string[] = []
  const label = (id: string) => ({ id, el: { remove: () => { removed.push(id) } } })
  const corner = { hidden: false }
  const left = new Function('DESK_ON', 'homePicked', 'document', 'labels',
    `let homeLabels = labels\n${stripTypeScriptTypes(lines.join('\n'))}\nreturn homeLabels`,
  )(desk, homePicked, { getElementById: (id: string) => (id === 'room-here' ? corner : null) }, [label('kitchen'), label('hall')]) as unknown[]
  return { removed, left, cornerHidden: corner.hidden }
}

test('a place opened drops the last one\'s room names and its corner, whether or not its own scans ever draw', () => {
  // openPlace lets go of the room and loads the place, and the load rebuilds the scene before it waits for anything.
  const open = viewerFunction('openPlace')
  assert.ok(open.indexOf('homePicked = null') < open.indexOf('loadWorldProject()'))
  const load = viewerFunction('loadWorldProject')
  assert.ok(load.indexOf('initWorldScene()') < load.indexOf('await '))
  assert.deepEqual(sceneClears(true, null), { removed: ['kitchen', 'hall'], left: [], cornerHidden: true })
})

test('the same place read again keeps its corner on the room it is in', () => {
  // Another device deleting a scan reloads the place without leaving the room.
  assert.deepEqual(sceneClears(true, 'kitchen'), { removed: ['kitchen', 'hall'], left: [], cornerHidden: false })
})
