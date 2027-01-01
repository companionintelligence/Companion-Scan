/**
 * The solid home (src/viewer/solid-home.ts, solid-things.ts and solid-home-view.ts): walls, openings, floor and furniture
 * drawn from a measured plan. The rooms here are made up.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { homeInput, solidHome, solidHomeText, WALL_M, type HomeInput, type SeenThing, type SolidBox, type SolidHome, type SolidPart } from '../../../src/viewer/solid-home.ts'
import { releaseSolidHome, solidHomeFile, solidHomeGroup, thingBehind, thingsSeen } from '../../../src/viewer/solid-home-view.ts'
import { thingBoxes, thingKind, usualSize, type Size, type ThingKind } from '../../../src/viewer/solid-things.ts'
import { turned } from '../../../src/viewer/room-outline.ts'
import type { PlanFileData } from '../../../src/viewer/schematic-map.ts'

const FLOOR = -1.2
const at = (x: number, z: number) => ({ u: x, v: -z })
const wall = (x1: number, z1: number, x2: number, z2: number, heights: readonly [number, number] | null = [FLOOR, FLOOR + 2.5]) => ({ a: at(x1, z1), b: at(x2, z2), heights })
/** A room of 5 x 4 m. A tracked floor stops short of its walls. */
const room = (over: Partial<HomeInput> = {}): HomeInput => ({
  walls: [wall(0, 0, 5, 0), wall(5, 0, 5, 4), wall(5, 4, 0, 4), wall(0, 4, 0, 0)],
  openings: [], floors: [[at(0.5, 0.5), at(4.5, 0.5), at(4.5, 3.5), at(0.5, 3.5)]], floorY: FLOOR, ceilingY: FLOOR + 2.5, ...over,
})
const door = (x1: number, z1: number, x2: number, z2: number, over: Partial<HomeInput['openings'][number]> = {}) => ({ a: at(x1, z1), b: at(x2, z2), kind: 'door' as const, heights: [FLOOR, FLOOR + 2] as const, ...over })
const thing = (label: string, x: number, z: number, up = 0.4, over: Partial<SeenThing> = {}): SeenThing => ({ key: `${label} ${x} ${z}`, label, at: { x, y: FLOOR + up, z }, ...over })

const parts = (home: SolidHome, kind: SolidPart['kind']): SolidPart[] => home.parts.filter((part) => part.kind === kind)
/** The boxes a point is in, the point in the home's axes. */
const over = (boxes: readonly SolidBox[], x: number, y: number, z: number): SolidBox[] => boxes.filter((box) => {
  const own = turned(x - box.x, z - box.z, -box.turn)
  return Math.abs(own.x) < box.w / 2 && Math.abs(y - box.y) < box.h / 2 && Math.abs(own.z) < box.d / 2
})
const all = (home: SolidHome, kind: SolidPart['kind']): SolidBox[] => parts(home, kind).flatMap(({ boxes }) => boxes)
/** A point of the scan in the home's axes. */
const inHome = (home: SolidHome, x: number, z: number) => turned(x, z, home.turn)
const built = (input: HomeInput, things: SeenThing[] = []): SolidHome => {
  const home = solidHome(input, things)
  assert.ok(home)
  return home
}

test('a room is four walls with filled corners, from the floor to the ceiling, and a floor that reaches them', () => {
  const home = built(room())
  assert.equal(parts(home, 'wall').length, 4)
  assert.ok(Math.abs(home.height - 2.5) < 1e-9 && !home.heightGuessed)
  for (const [x, z] of [[0, 0], [5, 0], [5, 4], [0, 4]] as const) {
    const corner = inHome(home, x, z)
    for (const [dx, dz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
      for (const y of [0.1, 2.4]) assert.ok(over(all(home, 'wall'), corner.x + 0.03 * dx, y, corner.z + 0.03 * dz).length > 0, `corner ${x} ${z}`)
    }
  }
  for (let x = 0.05; x < 5; x += 0.35) for (let z = 0.05; z < 4; z += 0.35) {
    const spot = inHome(home, x, z)
    assert.equal(over(all(home, 'floor'), spot.x, -0.05, spot.z).length, 1, `floor at ${x} ${z}`)
  }
  const beyond = inHome(home, 6, 2)
  assert.equal(over(all(home, 'floor'), beyond.x, -0.05, beyond.z).length, 0)
  assert.equal(parts(home, 'floor')[0]!.guess, 'edges', 'the floor by the walls was filled in')
})

test('a wall found in pieces is one wall, and a bench is none', () => {
  const pieces = built(room({ walls: [wall(0, 0, 2, 0.03), wall(1.8, -0.04, 5, 0), ...room().walls.slice(1), wall(1, 2, 2.5, 2, [FLOOR, FLOOR + 0.5])] }))
  assert.equal(parts(pieces, 'wall').length, 4)
})

test('a door is a hole to the floor with a leaf in it, and a window a hole with a sill and glass', () => {
  const home = built(room({ openings: [door(2, 4, 2.9, 4), { a: at(1, 0), b: at(2.5, 0), kind: 'window', heights: [FLOOR + 0.9, FLOOR + 2.1] }] }))
  assert.deepEqual([parts(home, 'door').map(({ name }) => name), parts(home, 'window').map(({ name }) => name)], [['Door 1'], ['Window 1']])
  const through = inHome(home, 2.45, 4)
  assert.deepEqual([1, 2.3].map((y) => over(all(home, 'wall'), through.x, y, through.z).length), [0, 1])
  assert.deepEqual(over(all(home, 'door'), through.x, 1, through.z).map(({ tone }) => tone), ['door'])
  const pane = inHome(home, 1.75, 0)
  assert.deepEqual([0.4, 1.5, 2.3].map((y) => over(all(home, 'wall'), pane.x, y, pane.z).length), [1, 0, 1])
  assert.deepEqual(over(all(home, 'window'), pane.x, 1.5, pane.z).map(({ tone }) => tone), ['glass'])
})

test('an open doorway has no leaf, and a wide opening has a leaf for each door', () => {
  const open = built(room({ openings: [door(2, 4, 3, 4, { doorless: true })] }))
  assert.equal(parts(open, 'door')[0]!.name, 'Doorway 1')
  assert.ok(parts(open, 'door')[0]!.boxes.every(({ tone }) => tone === 'trim'))
  const wide = built(room({ openings: [door(1, 4, 4.2, 4)] }))
  assert.equal(parts(wide, 'door')[0]!.boxes.filter(({ tone }) => tone === 'door').length, 3)
})

test('what the phone calls a door and is none is left out: a strip, a panel over a door, one in the middle of a room', () => {
  const home = built(room({ openings: [door(2, 4, 2.2, 4), door(2, 4, 2.9, 4, { heights: [FLOOR + 1.7, FLOOR + 2.2] }), door(2, 2, 2.9, 2)] }))
  assert.equal(parts(home, 'door').length, 0)
  assert.equal(parts(home, 'wall').length, 4)
})

test('a window in a gap of a wall closes the wall, and one door seen twice is one', () => {
  const [north, ...rest] = [wall(0, 0, 1.5, 0), wall(3.2, 0, 5, 0), ...room().walls.slice(1)]
  const home = built(room({
    walls: [north!, ...rest],
    openings: [{ a: at(1.5, 0), b: at(3.2, 0), kind: 'window', heights: [FLOOR + 0.9, FLOOR + 2.1] }, door(2, 4, 2.9, 4), door(2.1, 4.05, 3, 4.05)],
  }))
  assert.equal(parts(home, 'wall').length, 4)
  assert.equal(parts(home, 'window').length, 1)
  assert.equal(parts(home, 'door').length, 1)
  const sill = inHome(home, 2.3, 0)
  assert.equal(over(all(home, 'wall'), sill.x, 0.4, sill.z).length, 1)
})

test('a wall seen through a window, with no floor by it, is left out', () => {
  const home = built(room({ walls: [...room().walls, wall(9, 0, 9, 4)] }))
  assert.equal(parts(home, 'wall').length, 4)
})

test('without a ceiling the height comes from the walls, else it is an ordinary one, and is a guess', () => {
  const byWalls = built(room({ ceilingY: null }))
  assert.ok(Math.abs(byWalls.height - 2.5) < 1e-9)
  const bare = built(room({ ceilingY: null, walls: [wall(0, 0, 5, 0, null), wall(5, 0, 5, 4, null)] }))
  assert.equal(bare.height, 2.4)
  assert.ok(byWalls.heightGuessed && bare.heightGuessed)
  assert.ok(parts(bare, 'wall').every(({ guess }) => guess === 'height'))
  assert.match(solidHomeText([bare]), /The ceiling's height is a guess\./)
})

test('no walls, or no floor height to stand them on, is no home', () => {
  assert.equal(solidHome(room({ walls: [] })), null)
  assert.equal(solidHome(room({ floorY: null, walls: [wall(0, 0, 5, 0, null)] })), null)
})

test('a sofa seen at a wall stands with its back to it, at an ordinary size that is marked as a guess', () => {
  const home = built(room(), [thing('sofa', 2.5, 0.9)])
  const [sofa] = parts(home, 'thing')
  assert.equal(sofa!.guess, 'size')
  const back = sofa!.boxes.reduce((high, box) => (box.y + box.h / 2 > high.y + high.h / 2 ? box : high))
  const spot = turned(back.x, back.z, -home.turn)
  assert.ok(Math.abs(spot.x - 2.5) < 0.05 && spot.z > WALL_M / 2 && spot.z < 0.4, `back at ${spot.x} ${spot.z}`)
  assert.ok(Math.min(...sofa!.boxes.map(({ y, h }) => y - h / 2)) > -1e-9)
})

test('a guessed thing stays in its room: short of the next wall, out of the one it was seen in', () => {
  const home = built(room({ walls: [...room().walls, wall(3.3, 0, 3.3, 2)] }), [thing('sofa', 2.4, 0.5), thing('chair', 0.05, 2)])
  const reach = (part: SolidPart) => part.boxes.flatMap((box) => [-1, 1].flatMap((i) => [-1, 1].map((j) => {
    const corner = turned(i * box.w / 2, j * box.d / 2, box.turn)
    return turned(box.x + corner.x, box.z + corner.z, -home.turn)
  })))
  const [sofa, chair] = ['sofa', 'chair'].map((name) => parts(home, 'thing').find((part) => part.name === name)!)
  assert.ok(Math.max(...reach(sofa!).map(({ x }) => x)) <= 3.3 - WALL_M / 2 + 1e-6)
  assert.ok(Math.min(...reach(chair!).map(({ x }) => x)) >= WALL_M / 2 - 1e-6)
})

test('a measured box keeps its size and place, and is no guess', () => {
  const size: Size = [1.8, 0.7, 0.8]
  const home = built(room(), [thing('sofa', 2.5, 2, 0.35, { box: { size, turn: 0 } }), thing('kettle', 1, 1, 0.9, { box: { size: [0.2, 0.3, 0.2], turn: 0 } })])
  const [sofa, kettle] = parts(home, 'thing')
  assert.ok(!sofa!.guess && !kettle!.guess)
  const span = (pick: (box: SolidBox) => readonly [number, number]) => { const ends = sofa!.boxes.flatMap(pick); return Math.max(...ends) - Math.min(...ends) }
  assert.ok(Math.abs(span(({ y, h }) => [y - h / 2, y + h / 2]) - 0.7) < 1e-6)
  assert.ok(Math.abs(kettle!.boxes[0]!.y - 0.9) < 1e-6)
})

test('a measured box stands square to the walls it was square to, however the scan is turned', () => {
  for (const angle of [0, 0.3, -0.3, 0.7]) {
    const spin = (x: number, z: number) => turned(x, z, angle)
    const turnedWall = (x1: number, z1: number, x2: number, z2: number) => { const [a, b] = [spin(x1, z1), spin(x2, z2)]; return wall(a.x, a.z, b.x, b.z) }
    const middle = spin(2.5, 2)
    const home = built(room({
      walls: [turnedWall(0, 0, 5, 0), turnedWall(5, 0, 5, 4), turnedWall(5, 4, 0, 4), turnedWall(0, 4, 0, 0)],
      floors: [[[0.5, 0.5], [4.5, 0.5], [4.5, 3.5], [0.5, 3.5]].map(([x, z]) => { const p = spin(x!, z!); return at(p.x, p.z) })],
    }), [{ key: 't', label: 'table', at: { x: middle.x, y: FLOOR + 0.35, z: middle.z }, box: { size: [1.6, 0.7, 0.8], turn: angle } }])
    for (const { turn } of parts(home, 'thing')[0]!.boxes) assert.ok(Math.abs(Math.sin(2 * turn)) < 1e-6, `${angle}: table at ${turn}`)
  }
})

test('a door or window in a slanted wall is a clear hole in one wall', () => {
  const along = (from: number, to: number) => { const p = (s: number) => at(6 - s / Math.SQRT2, 3 + s / Math.SQRT2); return { a: p(from), b: p(to) } }
  const length = Math.hypot(2, 2)
  for (const width of [0.9, 1.1, 1.4]) for (const kind of ['door', 'window'] as const) {
    const home = built(room({
      walls: [wall(0, 0, 6, 0), wall(6, 0, 6, 3), wall(6, 3, 4, 5), wall(4, 5, 0, 5), wall(0, 5, 0, 0)],
      floors: [[at(0, 0), at(6, 0), at(6, 3), at(4, 5), at(0, 5)]],
      openings: [{ ...along((length - width) / 2, (length + width) / 2), kind, heights: kind === 'door' ? [FLOOR, FLOOR + 2] : [FLOOR + 0.9, FLOOR + 2.1] }],
    }))
    const middle = inHome(home, 5, 4)
    assert.equal(parts(home, 'wall').length, 5, `${kind} ${width}`)
    assert.equal(over(all(home, 'wall'), middle.x, 1.5, middle.z).length, 0, `${kind} ${width}`)
  }
})

test('what was measured on another floor is not drawn on this one', () => {
  const box = { size: [1.8, 0.7, 0.8] as Size, turn: 0 }
  const home = built(room({ openings: [door(2, 4, 2.9, 4, { heights: [FLOOR - 2.8, FLOOR - 0.8] }), { a: at(1, 2), b: at(4, 2), kind: 'window', heights: [FLOOR + 3.6, FLOOR + 4.8] }] }),
    [thing('sofa', 2.5, 2, -2.4, { box }), thing('bed', 2.5, 2, 3.2, { box })])
  assert.deepEqual([parts(home, 'wall').length, parts(home, 'door').length, parts(home, 'window').length, parts(home, 'thing').length], [4, 0, 0, 0])
})

test('the ceiling is this storey\'s, and not a box round a pipe', () => {
  const flat = (kind: 'ceiling' | 'floor', y: number, w: number, d: number) => ({ kind, outline: [[0, 0], [w, 0], [w, d], [0, d]].map(([x, z]) => ({ x: x!, y, z: z! })) })
  const height = (...ceilings: Array<readonly [number, number, number]>) => homeInput({ planes: [flat('floor', FLOOR, 5, 4), ...ceilings.map(([y, w, d]) => flat('ceiling', FLOOR + y, w, d))], estimatedFloor: null, floorY: FLOOR }, null).ceilingY
  const near = (value: number | null, metres: number) => assert.ok(value !== null && Math.abs(value - FLOOR - metres) < 1e-9, `${value}`)
  near(height([2.5, 5, 4], [3.6, 3, 3]), 2.5)
  near(height([5.3, 5, 4], [2.5, 5, 4]), 2.5)
  near(height([2.5, 5, 4], [2.1, 1, 0.5]), 2.5)
  assert.equal(height([1.2, 5, 4]), null)
})

test('a guessed thing in a corner is clear of both walls', () => {
  const home = built(room(), [thing('table', 0.35, 0.32)])
  const corners = parts(home, 'thing')[0]!.boxes.flatMap((box) => [-1, 1].flatMap((i) => [-1, 1].map((j) => turned(box.x + i * box.w / 2, box.z + j * box.d / 2, -home.turn))))
  assert.ok(Math.min(...corners.map(({ x }) => x)) >= WALL_M / 2 - 1e-6 && Math.min(...corners.map(({ z }) => z)) >= WALL_M / 2 - 1e-6)
})

test('a floor measured up to its walls is no guess', () => {
  assert.equal(parts(built(room({ floors: [[at(0, 0), at(5, 0), at(5, 4), at(0, 4)]] })), 'floor')[0]!.guess, undefined)
})

test('a walk over two floors gives the home of the one with the most floor', () => {
  const level = (kind: 'ceiling' | 'floor', y: number, w: number, d: number) => ({ kind, outline: [[0, 0], [w, 0], [w, d], [0, d]].map(([x, z]) => ({ x: x!, y, z: z! })) })
  const upright = (kind: 'wall' | 'door', x1: number, z1: number, x2: number, z2: number, top: number) => ({ kind, outline: [{ x: x1, y: 0, z: z1 }, { x: x2, y: 0, z: z2 }, { x: x2, y: top, z: z2 }, { x: x1, y: top, z: z1 }] })
  for (const other of [2.8, -2.8]) {
    const home = solidHome(homeInput({
      planes: [level('floor', 0, 5, 4), level('floor', other, 2, 2), level('ceiling', 2.5, 5, 4), upright('wall', 0, 0, 5, 0, 2.5), upright('wall', 5, 0, 5, 4, 2.5), upright('wall', 5, 4, 0, 4, 2.5), upright('wall', 0, 4, 0, 0, 2.5), upright('door', 2, 0, 2.9, 0, 2)],
      estimatedFloor: null, floorY: other / 2,
    }, null), [{ key: 's', label: 'sofa', at: { x: 2.5, y: 0.4, z: 2 } }])!
    assert.deepEqual([home.floorY, home.height, parts(home, 'door').length, parts(home, 'thing').length], [0, 2.5, 1, 1], `${other}`)
  }
})

test('on two floors neither a floor in many pieces nor the plan file\'s one ceiling gives the wrong storey', () => {
  const level = (kind: 'ceiling' | 'floor', y: number, x: number, z: number, w: number, d: number) => ({ kind, outline: [[x, z], [x + w, z], [x + w, z + d], [x, z + d]].map(([px, pz]) => ({ x: px!, y, z: pz! })) })
  const box = (y: number, w: number, d: number) => [[0, 0, w, 0], [w, 0, w, d], [w, d, 0, d], [0, d, 0, 0]].map(([x1, z1, x2, z2]) =>
    ({ kind: 'wall' as const, outline: [{ x: x1!, y, z: z1! }, { x: x2!, y, z: z2! }, { x: x2!, y: y + 2.5, z: z2! }, { x: x1!, y: y + 2.5, z: z1! }] }))
  const file = (ceilingY: number | null) => (ceilingY === null ? null : { tool: null, frame: 'scan', units: 'm', floorY: 1.4, ceilingY, walls: [], rooms: [], openings: [] })
  for (const [bigger, smaller] of [[0, 2.8], [2.8, 0]] as const) {
    // The bigger storey's floor is three pieces, each smaller than the other storey's one.
    const planes = [0, 2, 4].map((x) => level('floor', bigger, x, 0, 2, 4)).concat([level('floor', smaller, 0, 0, 3, 3), level('ceiling', bigger + 2.5, 0, 0, 6, 4), level('ceiling', smaller + 2.5, 0, 0, 3, 3)])
    for (const ceiling of [null, 2.5, 3.9, 5.3]) {
      const home = solidHome(homeInput({ planes: [...planes, ...box(bigger, 6, 4), ...box(smaller, 3, 3)], estimatedFloor: null, floorY: 1.4 }, file(ceiling) as Parameters<typeof homeInput>[1]))!
      assert.ok(home, `${bigger} ${ceiling}`)
      assert.deepEqual([Math.round(home.floorY * 100) / 100, Math.round(home.height * 100), parts(home, 'wall').length], [bigger, 250, 4], `${bigger} ${ceiling}`)
    }
  }
})

test('a guessed thing in a sharp corner is drawn', () => {
  const sharp = room({ walls: [wall(0, 0, 5, 0), wall(5, 0, 5, 4), wall(5, 4, 1.5, 4), wall(1.5, 4, 0, 0)], floors: [[at(0, 0), at(5, 0), at(5, 4), at(1.5, 4)]] })
  for (const [label, x, z] of [['chair', 0.35, 0.25], ['table', 0.9, 0.35], ['armchair', 0.6, 0.4], ['plant', 0.3, 0.2]] as const) assert.equal(parts(built(sharp, [thing(label, x, z)]), 'thing').length, 1, label)
})

test('a wall found in pieces is one wall where an opening is over the join or past its end', () => {
  const on = (s: number) => at(6 - s / Math.SQRT2, 3 + s / Math.SQRT2)
  const piece = (from: number, to: number) => ({ ...wall(0, 0, 1, 0), a: on(from), b: on(to) })
  const length = 3 * Math.SQRT2
  const cases = [
    { pieces: [piece(0, 2.1), piece(2.1, length)], kind: 'window', from: 1.4, to: 2.8 },
    { pieces: [piece(0, 2.1), piece(2.1, length)], kind: 'door', from: 1.65, to: 2.55 },
    { pieces: [piece(0, 3.4)], kind: 'window', from: 2, to: 3.6 },
  ] as const
  for (const { pieces, kind, from, to } of cases) {
    const home = built(room({
      walls: [wall(0, 0, 6, 0), wall(6, 0, 6, 3), ...pieces, wall(3, 6, 0, 6), wall(0, 6, 0, 0)],
      floors: [[at(0, 0), at(6, 0), at(6, 3), at(3, 6), at(0, 6)]],
      openings: [{ a: on(from), b: on(to), kind, heights: kind === 'door' ? [FLOOR, FLOOR + 2] : [FLOOR + 0.9, FLOOR + 2.1] }],
    }))
    assert.deepEqual([parts(home, 'wall').length, parts(home, kind).length], [5, 1], `${kind} ${from}`)
    for (const s of [from + 0.15, (from + to) / 2, to - 0.15]) {
      const spot = inHome(home, 6 - s / Math.SQRT2, 3 + s / Math.SQRT2)
      assert.equal(over(all(home, 'wall'), spot.x, 1.5, spot.z).length, 0, `${kind} ${from} at ${s}`)
    }
  }
})

test('a window right beside a door is drawn, and the glass of a door is no window', () => {
  const window = (from: number, to: number) => ({ a: at(from, 0), b: at(to, 0), kind: 'window' as const, heights: [FLOOR + 0.9, FLOOR + 2.1] as const })
  const of = (from: number, to: number) => { const home = built(room({ openings: [door(0.5, 0, 1.4, 0), window(from, to)] })); return [parts(home, 'door').length, parts(home, 'window').length] }
  assert.deepEqual(of(1.4, 3), [1, 1])
  assert.deepEqual(of(1.45, 3), [1, 1])
  assert.deepEqual(of(0.6, 1.3), [1, 0])
})

test('in a narrow room a guessed thing stands between the walls', () => {
  const narrow = (w: number, d: number) => room({ walls: [wall(0, 0, w, 0), wall(w, 0, w, d), wall(w, d, 0, d), wall(0, d, 0, 0)], floors: [[at(0, 0), at(w, 0), at(w, d), at(0, d)]] })
  for (const [label, w, d, x, z] of [['table', 1.3, 4, 0.5, 2], ['bed', 1.9, 3.5, 0.8, 1.7]] as const) {
    const home = built(narrow(w, d), [thing(label, x, z)])
    for (const box of parts(home, 'thing')[0]!.boxes) {
      for (const [i, j] of [[-1, -1], [-1, 1], [1, -1], [1, 1]] as const) {
        const corner = turned(i * box.w / 2, j * box.d / 2, box.turn)
        const { x: px } = turned(box.x + corner.x, box.z + corner.z, -home.turn)
        assert.ok(px > WALL_M / 2 - 0.01 && px < w - WALL_M / 2 + 0.01, `${label} at ${px} of ${w}`)
      }
    }
  }
})

test('one thing seen twice is one, a chair stays under its table, and what is off the floor or part of the room is left out', () => {
  const home = built(room(), [
    thing('table', 2.5, 2), thing('table', 2.7, 2.1), thing('chair', 2.5, 2.5), thing('chair', 8, 2), thing('spoon', 1, 1), thing('door', 2.5, 4), thing('rug', 2, 2),
  ])
  assert.deepEqual(parts(home, 'thing').map(({ name }) => name).sort(), ['chair', 'table'])
  assert.match(solidHomeText([home]), /^Drawn from the measured plan: 4 walls and 2 things\. The furniture's sizes are guesses\.$/)
})

test('a cupboard seen over a person\'s chest hangs on the wall', () => {
  const home = built(room(), [thing('cabinet', 2.5, 0.3, 1.7)])
  assert.ok(Math.min(...parts(home, 'thing')[0]!.boxes.map(({ y, h }) => y - h / 2)) >= 1.25)
})

test('the same room turned in its scan gives the same home', () => {
  const things = [thing('sofa', 2.5, 0.9), thing('table', 2.5, 2.2)]
  const sizes = (home: SolidHome) => home.parts.map((part) => [part.name, ...part.boxes.map(({ w, h, d }) => [w, h, d].map((n) => n.toFixed(2)).join(' ')).sort()].join('|')).sort()
  const straight = built(room({ openings: [door(2, 4, 2.9, 4)] }), things)
  for (const angle of [0.3, 1.1, -0.6]) {
    const spin = ({ u, v }: { u: number, v: number }) => { const p = turned(u, -v, angle); return at(p.x, p.z) }
    const input = room({ openings: [door(2, 4, 2.9, 4)] })
    const home = built({
      ...input, walls: input.walls.map((w) => ({ ...w, a: spin(w.a), b: spin(w.b) })), openings: input.openings.map((o) => ({ ...o, a: spin(o.a), b: spin(o.b) })), floors: input.floors.map((loop) => loop.map(spin)),
    }, things.map((one) => { const p = turned(one.at.x, one.at.z, angle); return { ...one, at: { ...one.at, x: p.x, z: p.z } } }))
    assert.deepEqual(sizes(home).filter((line) => !line.startsWith('Floor') && !line.startsWith('Wall')).map((line) => line.replace(/\d+\|/, '|')), sizes(straight).filter((line) => !line.startsWith('Floor') && !line.startsWith('Wall')).map((line) => line.replace(/\d+\|/, '|')))
    assert.equal(parts(home, 'wall').length, 4)
  }
})

test('a plan file fills in what the scan\'s own planes lack, and one in another frame is not used', () => {
  const file: PlanFileData = {
    tool: null, frame: 'scan', units: 'm', floorY: FLOOR, walls: [[at(0, 0), at(5, 0)]], wallHeights: [[FLOOR, FLOOR + 2.5]], ceilingY: FLOOR + 2.5,
    rooms: [[at(0, 0), at(5, 0), at(5, 4)]], openings: [{ a: at(1, 0), b: at(2, 0), kind: 'door', doorless: true }], closed: [], footprints: [], areaM2: null,
  }
  const none = { planes: [], estimatedFloor: null, floorY: null }
  assert.deepEqual([homeInput(none, file).walls.length, homeInput(none, file).openings[0]!.doorless, homeInput(none, file).ceilingY], [1, true, FLOOR + 2.5])
  assert.equal(homeInput(none, { ...file, frame: 'pointcloud' }).walls.length, 0)
  assert.equal(homeInput(none, { ...file, units: 'scene' }).walls.length, 0)
  assert.equal(homeInput(none, null).walls.length, 0)
})

test('every stand-in fits the size it is given', () => {
  const kinds: ThingKind[] = ['sofa', 'armchair', 'chair', 'bed', 'table', 'lowTable', 'desk', 'cabinet', 'wallCabinet', 'counter', 'shelf', 'wardrobe', 'fridge', 'oven', 'washer', 'tv', 'toilet', 'bath', 'stairs', 'fireplace', 'plant', 'block']
  for (const kind of kinds) {
    for (const size of [usualSize(kind) ?? [1, 1, 1], [0.3, 0.3, 0.3], [3, 2.4, 1.2]] as Size[]) {
      for (const box of thingBoxes(kind, size)) {
        const name = `${kind} ${size}`
        assert.ok(box.w > 0 && box.h > 0 && box.d > 0, name)
        assert.ok(Math.abs(box.x) + box.w / 2 <= size[0] / 2 + 1e-6 && Math.abs(box.z) + box.d / 2 <= size[2] / 2 + 1e-6, name)
        assert.ok(box.y - box.h / 2 >= -1e-6 && box.y + box.h / 2 <= size[1] + 1e-6, name)
      }
    }
  }
})

test('words name the stand-in, and a small thing has one only when it was measured', () => {
  assert.deepEqual(['coffee table', 'armchair', 'dining_table', 'TV stand', 'wall', 'picture', 'spoon'].map((word) => thingKind(word, false)), ['lowTable', 'armchair', 'table', 'cabinet', null, null, null])
  assert.deepEqual([thingKind('spoon', true), thingKind('mirror', true)], ['block', null])
  assert.deepEqual(['wardrobe, closet, press', 'refrigerator, icebox', 'toilet, can, stool, throne', 'bed frame', 'sofa set', 'stove top', 'Sofa A', 'toilet bowl'].map((word) => thingKind(word, false)),
    ['wardrobe', 'fridge', 'toilet', 'bed', 'sofa', 'oven', 'sofa', 'toilet'])
  assert.deepEqual([thingKind('hair dryer', false), thingKind('hair dryer', true), thingKind('dryer', false), thingKind('bed sheet', false)], [null, 'block', 'washer', null])
  // A name ends in what the thing is.
  for (const word of ['table lamp', 'desk lamp', 'toilet paper', 'bath towel', 'sofa cushion', 'game console', 'closet door', 'cabinet door']) assert.equal(thingKind(word, false), null, word)
  assert.deepEqual(['chair with armrests', 'table with chairs', 'kitchen island', 'chest of drawers', 'sofa bed', 'office chair (2)', 'storage unit', 'Desk 3'].map((word) => thingKind(word, false)),
    ['chair', 'table', 'counter', 'cabinet', 'sofa', 'chair', 'cabinet', 'desk'])
})

// ─── Drawn ───────────────────────────────────────────────────────────────────

const labelled = (label: string, position: readonly [number, number, number], size: Size, basis: string | null): THREE.Mesh => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size))
  mesh.position.set(...position)
  mesh.userData = { label, ...(basis ? { dimensionsBasis: basis } : {}) }
  return mesh
}

test('things are read where they stand in the scan the home is drawn from, with the size that was measured', () => {
  const [root, other] = [new THREE.Group(), new THREE.Group()]
  root.position.set(10, 0, 0)
  root.rotation.y = 0.4
  other.position.set(10, 0, 0)
  const own = labelled('sofa', [1, 0.4, 2], [2, 0.8, 0.9], 'scene-volume')
  own.rotation.y = 0.2
  root.add(own)
  const apart = labelled('table', [1, 0.4, 0], [1, 0.7, 1], 'placeholder')
  other.add(apart)
  const [sofa, table] = thingsSeen([own, apart], root).map((found) => found.thing)
  assert.ok(Math.abs(sofa!.at.x - 1) < 1e-6 && Math.abs(sofa!.at.z - 2) < 1e-6)
  assert.ok(Math.abs(sofa!.box!.turn - 0.2) < 1e-6)
  assert.deepEqual(sofa!.box!.size.map((side) => +side.toFixed(3)), [2, 0.8, 0.9])
  assert.ok(!table!.box && !table!.about, 'a placeholder says nothing of the size')
  const back = turned(1, 0, -0.4)
  assert.ok(Math.abs(table!.at.x - back.x) < 1e-6 && Math.abs(table!.at.z - back.z) < 1e-6)
})

test('the meshes stand on the scan\'s walls, lead back to their things, and show a guess paler', () => {
  const spin = 0.3
  const input = room()
  const turn = (p: { u: number, v: number }) => { const q = turned(p.u, -p.v, spin); return at(q.x, q.z) }
  const where = turned(2.5, 2, spin)
  const guessed = { ...thing('table', where.x, where.z), key: 'a' }
  const place = turned(1, 3, spin)
  const home = built({ ...input, walls: input.walls.map((w) => ({ ...w, a: turn(w.a), b: turn(w.b) })), floors: input.floors.map((loop) => loop.map(turn)) },
    [guessed, { ...thing('table', place.x, place.z), key: 'b', box: { size: [0.6, 0.7, 0.6], turn: spin } }])
  const node = new THREE.Object3D()
  const group = solidHomeGroup(home, new Map([['a', node]]))
  group.updateMatrixWorld(true)
  const box = new THREE.Box3()
  for (const mesh of group.children) if (mesh.userData['part'] === 'wall') box.union(new THREE.Box3().setFromObject(mesh, true))
  const corners = [[0, 0], [5, 0], [5, 4], [0, 4]].map(([x, z]) => turned(x!, z!, spin))
  assert.ok(Math.abs(box.min.x - Math.min(...corners.map(({ x }) => x))) < 0.15 && Math.abs(box.max.z - Math.max(...corners.map(({ z }) => z))) < 0.15)
  assert.ok(Math.abs(box.min.y - FLOOR) < 1e-6 && Math.abs(box.max.y - FLOOR - 2.5) < 1e-6)
  const tables = group.children.filter((mesh) => mesh.userData['part'] === 'thing') as THREE.Mesh[]
  const [pale, sure] = [tables.find((mesh) => thingBehind(mesh) === node)!, tables.find((mesh) => !thingBehind(mesh))!]
  const saturation = (mesh: THREE.Mesh) => { const c = new THREE.Color().fromBufferAttribute(mesh.geometry.getAttribute('color') as THREE.BufferAttribute, 0); return c.getHSL({ h: 0, s: 0, l: 0 }).s }
  assert.ok(saturation(pale) < saturation(sure))
  assert.ok(group.children.every((mesh) => !mesh.userData['label']), 'a wall is no thing to pick')
  releaseSolidHome(group)
})

test('the file has a named part for each, says what is a guess, and holds no id', async (t) => {
  const globals = globalThis as { FileReader?: unknown }
  const before = globals.FileReader
  t.after(() => { globals.FileReader = before })
  globals.FileReader = class {
    result: ArrayBuffer | null = null
    onloadend: (() => void) | null = null
    readAsArrayBuffer(blob: Blob): void { void blob.arrayBuffer().then((data) => { this.result = data; this.onloadend?.() }) }
  }
  const home = built(room({ openings: [door(2, 4, 2.9, 4)] }), [{ ...thing('sofa', 2.5, 0.9), key: 'scan-77:secret' }])
  const bytes = Buffer.from(await solidHomeFile(home))
  assert.equal(bytes.toString('ascii', 0, 4), 'glTF')
  const json = bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12))
  const gltf = JSON.parse(json) as { nodes: Array<{ name?: string, extras?: Record<string, unknown> }> }
  for (const name of ['Floor', 'Wall 1', 'Door 1', 'sofa']) assert.ok(gltf.nodes.some((node) => node.name?.replace(/_/g, ' ') === name), name)
  assert.deepEqual(gltf.nodes.find((node) => node.name === 'sofa')!.extras, { kind: 'thing', measured: false, guessed: 'size' })
  assert.ok(!json.includes('secret'))
})
