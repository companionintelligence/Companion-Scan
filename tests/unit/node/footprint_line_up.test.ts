/**
 * Line up by hand (A26 and A26b, docs/factory/29-footprint-redesign/0013): the words against the design, when the editor
 * page draws it, Turn's and Nudge's steps, a drag and a two-finger turn on the plan, the dragged room's tiles, the plan's
 * margin, the match sheet's two lines and the words for no match.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { FOOTPRINT_TILE_M } from '../../../src/capture/footprint-tiles.ts'
import {
  angleStep,
  fingerAngle,
  LINE_UP_NUDGE_M,
  LINE_UP_TURN_DEG,
  matchIsBusy,
  matchLines,
  movedBy,
  movedTiles,
  noMatchText,
  nudgeStep,
  planBounds,
  planShift,
  planTurn,
  tilesMiddle,
  turnStep,
} from '../../../src/viewer/line-up-model.ts'
import { homeViewWanted, lineUpWanted, roomPageHref, type RoomTiles } from '../../../src/viewer/room-view-model.ts'
import { translateBy, yawMatrix, yawOf } from '../../../src/viewer/transform-tools.ts'
import { transformPoint } from '../../../src/world/geo.ts'
import {
  dragInto,
  LINE_UP_COPY,
  linedUpWith,
  lineUpTitle,
  matchBusy,
  matchingTo,
  matchTo,
  placedByHand,
} from '../../../src/ui/fp/view-copy.ts'

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

function near(actual: number, expected: number, message?: string): void {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${message ?? ''} ${actual} is not ${expected}`)
}

test('the words are the design\'s (A26, A26b)', () => {
  assert.equal(lineUpTitle('Bedroom'), 'Line up Bedroom')
  assert.equal(dragInto('Bedroom'), 'Drag Bedroom into place. Turn it with two fingers.')
  assert.equal(LINE_UP_COPY.cancel, 'Cancel')
  assert.equal(LINE_UP_COPY.done, 'Done')
  assert.equal(LINE_UP_COPY.turn, 'Turn')
  assert.equal(LINE_UP_COPY.turnLeft, '15° left')
  assert.equal(LINE_UP_COPY.turnRight, '15° right')
  assert.equal(LINE_UP_COPY.nudge, 'Nudge')
  assert.deepEqual([LINE_UP_COPY.left, LINE_UP_COPY.right, LINE_UP_COPY.up, LINE_UP_COPY.down], ['Left', 'Right', 'Up', 'Down'])
  assert.equal(matchTo('Hall'), 'Match to Hall')
  assert.equal(matchingTo('Hall'), 'Matching to Hall')
  assert.equal(LINE_UP_COPY.accept, 'Accept match')
  assert.equal(LINE_UP_COPY.discard, 'Discard')
  assert.equal(placedByHand('Bedroom'), 'Bedroom placed by hand.')
  assert.equal(linedUpWith('Bedroom', 'Hall'), 'Bedroom lined up with Hall.')
  assert.equal(LINE_UP_COPY.undo, 'Undo')
  assert.equal(matchBusy('beta-red'), 'Another match is running on beta-red. Try again in a moment.')
})

test('the editor draws the line-up page for a place\'s scan opened to edit, on a phone only', () => {
  assert.equal(lineUpWanted('?project=p1&scan=s1&edit=1', true), true)
  assert.equal(lineUpWanted('?project=p1&scan=s1&edit=1&back=room', true), true)
  // A computer keeps the editor's Edit tab.
  assert.equal(lineUpWanted('?project=p1&scan=s1&edit=1', false), false)
  assert.equal(lineUpWanted('?project=p1&scan=s1', true), false)
  assert.equal(lineUpWanted('?project=p1&edit=1', true), false)
  assert.equal(lineUpWanted('?world=default&scan=s1&edit=1', true), false)
  // Home in 3D is a different page.
  assert.equal(homeViewWanted('?project=p1&scan=s1&edit=1', true), false)
})

test('Back to the Room page names the room; Home has no room', () => {
  assert.equal(roomPageHref('p1', 'area-bed'), '/?project=p1&room=area-bed')
  assert.equal(roomPageHref('p1', null), '/?project=p1')
})

test('Turn turns 15° and left is counter-clockwise on the plan', () => {
  assert.equal(LINE_UP_TURN_DEG, 15)
  assert.equal(turnStep('left'), 15)
  assert.equal(turnStep('right'), -15)
  // A positive yaw carries +z (down the plan) toward +x (right): counter-clockwise as the plan is drawn.
  const turned = transformPoint(yawMatrix(turnStep('left')), { x: 0, y: 0, z: 1 })
  assert.ok(turned.x > 0 && turned.z > 0)
})

test('Nudge moves 10 cm, and up on the plan is the place\'s -z', () => {
  assert.equal(LINE_UP_NUDGE_M, 0.1)
  assert.deepEqual(nudgeStep('left'), { x: -0.1, z: 0 })
  assert.deepEqual(nudgeStep('right'), { x: 0.1, z: 0 })
  assert.deepEqual(nudgeStep('up'), { x: 0, z: -0.1 })
  assert.deepEqual(nudgeStep('down'), { x: 0, z: 0.1 })
})

test('a drag on the plan moves the room by tiles drawn', () => {
  assert.equal(FOOTPRINT_TILE_M, 0.5)
  // 20 px a tile: 40 px right and 20 px up is a metre right and half a metre toward -z.
  assert.deepEqual(planShift(40, -20, 20), { x: 1, z: -0.5 })
  // Before the plan is drawn there is no scale, so nothing moves.
  assert.deepEqual(planShift(40, -20, 0), { x: 0, z: 0 })
})

test('two fingers turning clockwise on the screen turn the room clockwise on the plan', () => {
  const a = { x: 100, y: 100 }
  // From pointing right to pointing down: a quarter turn clockwise, since the screen's y runs down.
  const step = angleStep(fingerAngle(a, { x: 200, y: 100 }), fingerAngle(a, { x: 100, y: 200 }))
  near(step, Math.PI / 2)
  near(planTurn(step), -90)
  // Across ±180° the step is the short way round.
  near(angleStep(Math.PI - 0.1, -Math.PI + 0.1), 0.2)
  near(angleStep(-Math.PI + 0.1, Math.PI - 0.1), -0.2)
})

test('a turn is about the room\'s middle, and a shift moves it across the floor only', () => {
  const start = translateBy(IDENTITY, { x: 0, y: 1.2, z: 0 })
  const turned = movedBy(start, { yawDeg: 90, about: { x: 1, z: 0 } })
  // The middle stays; a point a metre down the plan from it swings a metre right.
  const middle = transformPoint(turned, { x: 1, y: 0, z: 0 })
  near(middle.x, 1)
  near(middle.z, 0)
  const below = transformPoint(turned, { x: 1, y: 0, z: 1 })
  near(below.x, 2)
  near(below.z, 0)
  // The height stays.
  near(turned[13]!, 1.2)
  const shifted = movedBy(start, { shift: { x: 0.1, z: -0.1 } })
  near(shifted[12]!, 0.1)
  near(shifted[13]!, 1.2)
  near(shifted[14]!, -0.1)
  near(yawOf(shifted), 0)
})

const TILES: RoomTiles = { cols: 4, rows: 2, tiles: new Array(8).fill('seen'), floorY: 0, originX: 0, originZ: 0 }

test('the dragged room\'s tiles follow its move, and its turn is drawn on the plan', () => {
  assert.deepEqual(tilesMiddle(TILES), { x: 1, z: 0.5 })
  const shifted = movedTiles(TILES, IDENTITY, translateBy(IDENTITY, { x: 1, y: 0, z: 2 }))
  near(shifted.tiles.originX, 1)
  near(shifted.tiles.originZ, 2)
  assert.equal(shifted.rot, 0)
  // Turned 15° left about its middle: the middle stays and the plan draws it 15° counter-clockwise.
  const turned = movedTiles(TILES, IDENTITY, movedBy(IDENTITY, { yawDeg: turnStep('left'), about: tilesMiddle(TILES) }))
  near(turned.tiles.originX, 0)
  near(turned.tiles.originZ, 0)
  near(turned.rot, -15)
  // What it was when the page opened is the start: a scan already turned reads no turn until it is moved.
  const already = movedBy(IDENTITY, { yawDeg: 40, about: { x: 3, z: 3 } })
  assert.equal(movedTiles(TILES, already, already).rot, 0)
})

test('the plan keeps a margin round the rooms so a room dragged to the edge stays on it', () => {
  assert.equal(planBounds([], 2), null)
  assert.deepEqual(planBounds([
    { x: 0, y: 0, room: { cols: 4, rows: 2 } },
    { x: 5, y: -1, room: { cols: 2, rows: 2 } },
  ], 2), { minX: -2, minY: -3, maxX: 9, maxY: 4 })
})

test('the match sheet says the move, then the fit without "(RMS)" (A26b)', () => {
  const lines = matchLines({
    move: { translationM: 0.54, yawDeg: -3, dyM: 0, sizeRatio: 1 },
    fit: { inliers: 1199, cells: 1199, overlapFraction: 1, rmsM: 0.025, score: 0.9 },
  })
  assert.deepEqual(lines, {
    move: 'Moves it 54 cm and turns it 3.0°.',
    fit: '1199 of 1199 wall cells line up (100%), 2.5 cm apart.',
  })
  assert.deepEqual(matchLines({ move: null, fit: null }), { move: null, fit: null })
})

test('no match: the server\'s reason in the room\'s name, without its own advice, then the page\'s next step', () => {
  assert.equal(
    noMatchText('Too little overlap with "scan-2026-12-14.glb".', 'scan-2026-12-14.glb', 'Hall'),
    'Too little overlap with Hall. Line it up by hand, or drag it closer and match again.',
  )
  assert.equal(
    noMatchText('Too little overlap: this scan and "hall.glb" are too far apart to share a wall within the 2 m and 30° a match may move a scan. Drag it nearer the place it belongs, then match again.', 'hall.glb', 'Hall'),
    'Too little overlap: this scan and Hall are too far apart to share a wall within the 2 m and 30° a match may move a scan. Line it up by hand, or drag it closer and match again.',
  )
  assert.equal(
    noMatchText('The walls do not line up closely enough: they are 9 cm apart (RMS), and a match needs 4 cm or less.', 'hall.glb', 'Hall'),
    'The walls do not line up closely enough: they are 9 cm apart, and a match needs 4 cm or less. Line it up by hand, or drag it closer and match again.',
  )
  assert.equal(
    noMatchText('It would take a bigger move than a match makes (2 m, 30° and 50 cm of height). Drag the scan nearer the place it belongs, then match again.', 'hall.glb', 'Hall'),
    'It would take a bigger move than a match makes (2 m, 30° and 50 cm of height). Line it up by hand, or drag it closer and match again.',
  )
  assert.equal(noMatchText('', 'hall.glb', 'Hall'), 'Line it up by hand, or drag it closer and match again.')
})

test('only the server\'s one-at-a-time refusal is busy', () => {
  assert.equal(matchIsBusy(503, JSON.stringify({ error: 'busy', code: 'match-busy' })), true)
  assert.equal(matchIsBusy(503, JSON.stringify({ error: 'down' })), false)
  assert.equal(matchIsBusy(503, 'not json'), false)
  assert.equal(matchIsBusy(500, JSON.stringify({ code: 'match-busy' })), false)
})
