/**
 * A saved room's outline and walls as the plans draw them (src/viewer/room-outline.ts).
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/room_outline.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { TileState } from '../../../src/capture/footprint-tiles.ts'
import {
  openingInWall, outlineOfTiles, squareOfPoints, squareOfWalls, squareTurn, standsAsWall, tidyWalls, turned, wallsByFloor, type PlanWall,
} from '../../../src/viewer/room-outline.ts'

/** `#` seen, `+` seen a little, `.` no floor. */
function grid(...lines: string[]) {
  const tiles = lines.flatMap((line) => [...line].map((mark): TileState | null => (mark === '#' ? 'seen' : mark === '+' ? 'little' : null)))
  return { cols: lines[0]!.length, rows: lines.length, tiles }
}

test('a room seen in full is a rectangle, and one never seen has no outline', () => {
  assert.deepEqual(outlineOfTiles(grid('####', '####', '####')), [[[0, 0], [4, 0], [4, 3], [0, 3]]])
  assert.deepEqual(outlineOfTiles(grid('..', '..')), [])
})

test('the floor a bed or table hides is still floor, and so are corners the walk missed', () => {
  assert.deepEqual(outlineOfTiles(grid(
    '.######.',
    '########',
    '##...###',
    '##.+.###',
    '########',
    '.######.',
  )), [[[0, 0], [8, 0], [8, 6], [0, 6]]])
})

test('an L keeps its bend', () => {
  assert.deepEqual(outlineOfTiles(grid(
    '########',
    '########',
    '########',
    '###.....',
    '###.....',
    '###.....',
  )), [[[0, 0], [8, 0], [8, 3], [3, 3], [3, 6], [0, 6]]])
})

test('floor glimpsed through a door is left out, and a second real piece is not', () => {
  assert.equal(outlineOfTiles(grid('######..', '######..', '######..', '######.#', '######..')).length, 1)
  assert.equal(outlineOfTiles(grid('####.###', '####.###', '####.###')).length, 2)
})

test('a side is pulled onto the wall measured beside it, and the far sides back to where the points end', () => {
  const floor = grid('####', '####', '####')
  assert.deepEqual(outlineOfTiles(floor, { walls: [[0, -0.3, 4, -0.3], [4.4, 0, 4.4, 3]] }), [[[0, -0.3], [4.4, -0.3], [4.4, 3], [0, 3]]])
  assert.deepEqual(outlineOfTiles(floor, { trim: [3.6, 2.5] }), [[[0, 0], [3.6, 0], [3.6, 2.5], [0, 2.5]]])
  // One that covers little of the side, or stands well off it, is another wall.
  assert.deepEqual(outlineOfTiles(floor, { walls: [[0, -0.3, 1, -0.3], [6, 0, 6, 3]] }), [[[0, 0], [4, 0], [4, 3], [0, 3]]])
})

test('every outline closes and turns at each corner, whatever was seen', () => {
  let seed = 7
  const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (let round = 0; round < 400; round++) {
    const cols = 1 + Math.floor(random() * 9)
    const rows = 1 + Math.floor(random() * 9)
    const share = random()
    const tiles = Array.from({ length: cols * rows }, (): TileState | null => (random() < share ? 'seen' : null))
    for (const loop of outlineOfTiles({ cols, rows, tiles })) {
      assert.ok(loop.length >= 4 && loop.length % 2 === 0, `${loop.length} corners`)
      loop.forEach(([x, y], i) => {
        const [nx, ny] = loop[(i + 1) % loop.length]!
        assert.equal(Number(x !== nx) + Number(y !== ny), 1, 'each side runs across or down')
        assert.ok(x >= 0 && y >= 0 && x <= cols && y <= rows)
      })
    }
  }
})

test('pieces of one wall are joined, nearly square walls made square and corners meet', () => {
  const walls: PlanWall[] = [[0.2, 0, 3, 0.1], [3.6, 0.2, 7.6, 0.1], [8, 0.3, 8.1, 5]]
  const [right, top, ...more] = tidyWalls(walls)
  assert.deepEqual(more, [])
  assert.equal(top![1], top![3])
  assert.equal(right![0], right![2])
  assert.equal(top![2], right![0], 'the top wall runs up to the right one')
  assert.equal(right![1], top![1], 'and the right one up to the top')
})

test('a slanted wall stays as measured and a stray piece is not drawn', () => {
  assert.deepEqual(tidyWalls([[0, 0, 3, 3], [10, 10, 10.4, 10]]), [[0, 0, 3, 3]])
})

/** Points on the four walls of a room, turned by `angle`. */
function walled(angle: number): number[] {
  const out: number[] = []
  for (let i = 0; i <= 80; i++) {
    for (const [x, z] of [[i / 80 * 5, 0], [i / 80 * 5, 3], [0, i / 80 * 3], [5, i / 80 * 3]] as const) {
      const at = turned(x, z, -angle)
      out.push(at.x, 1, at.z)
    }
  }
  return out
}

test('a room walked at a slant is stood square, by its walls or else by its points', () => {
  for (const deg of [-40, -20, 10, 30]) {
    const angle = deg * Math.PI / 180
    const found = squareTurn([squareOfPoints(walled(angle))]) * 180 / Math.PI
    assert.ok(Math.abs(found - deg) <= 2, `${found} for ${deg}`)
  }
  const a = turned(4, 0, -0.3)
  assert.ok(Math.abs(squareTurn([squareOfWalls([[0, 0, a.x, a.z]])]) - 0.3) < 1e-6)
  assert.equal(squareTurn([null, squareOfWalls([])]), 0)
})

test('an open space with no walls is not turned', () => {
  const round: number[] = []
  for (let i = 0; i < 2000; i++) round.push(3 * Math.sqrt(i / 2000) * Math.cos(i * 2.39996), 0, 3 * Math.sqrt(i / 2000) * Math.sin(i * 2.39996))
  assert.equal(squareOfPoints(round), null)
})

test('furniture, a cupboard on a wall and the floor above are not walls, and a wall behind a sofa is', () => {
  const stands = (from: number, to: number) => standsAsWall([from - 1.2, to - 1.2], -1.2, 1.3)
  assert.equal(stands(0, 2.5), true, 'floor to ceiling')
  assert.equal(stands(0.9, 2.4), true, 'seen above a sofa only')
  assert.equal(stands(0.1, 4.8), true, 'beside a stairwell')
  assert.equal(stands(0.1, 0.9), false, 'the side of a sofa')
  assert.equal(stands(2.0, 2.5), false, 'over a door')
  assert.equal(stands(4.7, 5.1), false, 'the floor above')
})

test('with no heights, or a room height that can not be right, every wall stands', () => {
  assert.equal(standsAsWall(null, 0, 2.5), true)
  assert.equal(standsAsWall([0, 0.5], null, 2.5), true)
  assert.equal(standsAsWall([0, 0.5], 0, 0.7), true)
})

test('a short slanted piece is not drawn', () => {
  assert.deepEqual(tidyWalls([[0, 0, 1, 1]]), [])
})

test('a wall is drawn as far as the floor it stands by, and one seen through a window is not', () => {
  const floor = [[[0, 0], [8, 0], [8, 6], [0, 6]]] as const
  assert.deepEqual(wallsByFloor([[4, 0, 4, 6], [12, 0, 12, 6]], floor), [[4, 0, 4, 6]])
  const [cut] = wallsByFloor([[4, 0, 4, 12]], floor)
  assert.equal(cut![1], 0)
  assert.ok(cut![3] >= 6 && cut![3] <= 6.5, `${cut![3]}`)
  assert.deepEqual(wallsByFloor([[4, 0, 4, 12]], []), [[4, 0, 4, 12]])
})

test('a door is drawn on the wall it is in, and one in no wall is not', () => {
  const walls: PlanWall[] = [[0, 0, 8, 0], [8, 0, 8, 6]]
  assert.deepEqual(openingInWall([2, 0.3, 4, 0.3], walls), [2, 0, 4, 0])
  assert.equal(openingInWall([2, 3, 4, 3], walls), null, 'in the middle of the room')
  assert.equal(openingInWall([2, -1, 2, 1], walls), null, 'across the wall')
})
