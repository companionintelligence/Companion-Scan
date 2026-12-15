/**
 * Where the 3D view's names, dots and count bubbles go (src/viewer/room-marks.ts, the design's A19) and where its
 * compass points (viewHeading, src/viewer/room-view-model.ts). The browser's part is tests/mock-footprint-3d-view.spec.ts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { BUBBLE_R, DOT_R, overlaps, type Rect } from '../../../src/ui/ar-marks.ts'
import { nameRect, nameSlide, placeRoomMarks, type RoomMarkArea, type RoomMarkThing } from '../../../src/viewer/room-marks.ts'
import { needleRad, planNeedleDeg, viewHeading } from '../../../src/viewer/room-view-model.ts'

const AREA: RoomMarkArea = { width: 411, height: 960, top: 60, nameHeight: 36, avoid: [] }
const thing = (key: string, x: number, y: number, nameWidth: number | null = null): RoomMarkThing => ({ key, x, y, nameWidth })
const round = (x: number, y: number, r: number): Rect => ({ left: x - r, top: y - r, right: x + r, bottom: y + r })

/** Every key the layout draws, whichever way. */
function drawn({ dots, bubbles }: ReturnType<typeof placeRoomMarks>): string[] {
  return [...dots.map((dot) => dot.key), ...bubbles.flatMap((bubble) => bubble.keys)].sort()
}

test('a big thing is its name beside its dot, the rest are dots', () => {
  const { dots, bubbles } = placeRoomMarks([thing('sofa', 100, 300, 80), thing('lamp', 250, 400)], AREA)
  assert.deepEqual(bubbles, [])
  assert.deepEqual(dots, [{ key: 'sofa', x: 100, y: 300, side: 'right', slide: 0 }, { key: 'lamp', x: 250, y: 400, side: null, slide: 0 }])
})

test('a name by the screen\'s edge sits on the side with room', () => {
  const side = (x: number, y: number) => placeRoomMarks([thing('sofa', x, y, 80)], AREA).dots[0]!.side
  assert.equal(side(390, 300), 'left')
  assert.equal(placeRoomMarks([thing('sofa', 205, 300, 250)], AREA).dots[0]!.side, 'above', 'too wide for either side')
  assert.equal(placeRoomMarks([thing('sofa', 205, 90, 250)], AREA).dots[0]!.side, 'below', 'the top bar is above')
  assert.equal(placeRoomMarks([thing('sofa', 205, 300, 500)], AREA).dots[0]!.side, null, 'too wide for the screen: a dot')
})

test('by the edge with the near side taken, a name above its dot slides to stay on the screen', () => {
  // The rug's name fills the space to the cabinet's left.
  const { dots } = placeRoomMarks([thing('rug', 195, 515, 61), thing('cabinet', 366, 499, 97)], AREA)
  const cabinet = dots.find((dot) => dot.key === 'cabinet')!
  assert.equal(cabinet.side, 'above')
  assert.equal(cabinet.slide, 411 - (366 + 97 / 2))
  // A dot in the very corner keeps its name over it: the name would leave its dot behind.
  assert.ok(nameSlide(408, 97, 411) > -97 / 2)
})

test('dots that crowd become one bubble that counts them and a name keeps its place beside them', () => {
  const layout = placeRoomMarks([thing('desk', 200, 300, 70), thing('a', 100, 500), thing('b', 106, 504), thing('c', 110, 498)], AREA)
  assert.deepEqual(layout.dots, [{ key: 'desk', x: 200, y: 300, side: 'right', slide: 0 }])
  assert.equal(layout.bubbles.length, 1)
  assert.deepEqual(layout.bubbles[0]!.keys, ['a', 'b', 'c'])
})

test('a near dot never takes a big thing\'s name away: what the name covers joins the nearest bubble', () => {
  // Marks on every side of the desk. Beside it on the right is the fewest to cover.
  const around = [thing('r', 240, 300), thing('l1', 160, 300), thing('l2', 130, 300), thing('u', 200, 262), thing('u2', 180, 262), thing('d', 200, 338), thing('d2', 225, 338)]
  const layout = placeRoomMarks([thing('desk', 200, 300, 70), ...around], AREA)
  const desk = layout.dots.find((dot) => dot.key === 'desk')!
  assert.equal(desk.side, 'right')
  assert.deepEqual(drawn(layout), ['d', 'd2', 'desk', 'l1', 'l2', 'r', 'u', 'u2'])
  assert.equal(layout.dots.some((dot) => dot.key === 'r'), false, 'the covered one is counted in a bubble')
})

test('two big things at one spot: the bigger is named and the other goes with the rest', () => {
  const { dots } = placeRoomMarks([thing('wardrobe', 200, 300, 90), thing('curtain', 206, 302, 80)], AREA)
  assert.equal(dots.find((dot) => dot.key === 'wardrobe')!.side !== null, true)
  const other = dots.find((dot) => dot.key === 'curtain')!
  assert.equal(other.side, null)
  assert.ok(Math.hypot(other.x - 200, other.y - 300) >= DOT_R * 2, 'beside the named dot, not over it')
})

test('in a crowded room every thing is drawn once and no name covers a mark or another name', () => {
  // A fixed scatter of 61 things in the middle of the screen, as a real desk wall gives.
  let seed = 7
  const next = (): number => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const things = Array.from({ length: 61 }, (_, i) => thing(String(i), 90 + next() * 230, 280 + next() * 200, i < 5 ? 60 + i * 12 : null))
  for (let turn = 0; turn < 24; turn++) {
    const spun = things.map((one) => ({ ...one, x: 205 + (one.x - 205) * Math.cos(turn / 4) }))
    const layout = placeRoomMarks(spun, AREA)
    assert.deepEqual(drawn(layout), things.map((one) => one.key).sort(), `turn ${turn}`)
    const names = layout.dots.filter((dot) => dot.side).map((dot) => nameRect(dot.x, dot.y, things[Number(dot.key)]!.nameWidth!, 36, dot.side!, dot.slide))
    const marks = [...layout.dots.map((dot) => round(dot.x, dot.y, DOT_R)), ...layout.bubbles.map((bubble) => round(bubble.x, bubble.y, BUBBLE_R))]
    for (const [i, name] of names.entries()) {
      assert.equal(names.some((other, j) => j !== i && overlaps(name, other)), false, `turn ${turn}: two names`)
      assert.equal(marks.some((mark) => overlaps(name, mark)), false, `turn ${turn}: a name over a mark`)
    }
  }
  assert.equal(placeRoomMarks(things, AREA).dots.filter((dot) => dot.side).length, 5, 'all five are named as the room opens')
})

test('what a room\'s plate covers gives way', () => {
  const plate = { left: 80, top: 280, right: 160, bottom: 316 }
  const { dots } = placeRoomMarks([thing('bed', 120, 300, 60), thing('lamp', 300, 300)], { ...AREA, avoid: [plate] })
  assert.deepEqual(dots.map((dot) => dot.key), ['lamp'])
})

test('the compass says north only once a heading put the scan there', () => {
  const start = { x: 1, z: 0 }
  assert.deepEqual(viewHeading('south', 'georeference', start), { north: true, x: 0, z: -1 })
  assert.deepEqual(viewHeading('south', 'gps-compass', start), { north: true, x: 0, z: -1 })
  // The axes are called east and north in every world, measured or not.
  for (const source of ['grid', 'place-frame', undefined] as const) assert.deepEqual(viewHeading('south', source, start), { north: false, x: 1, z: 0 })
  assert.equal(viewHeading('north', 'gps-compass', start).north, false, 'a mirrored world knows no north')
  assert.deepEqual(viewHeading('south', undefined, null), { north: false, x: 0, z: -1 })
})

test('the needle points at the heading, in the view and on Plan', () => {
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is ${b}`)
  const north = { north: true, x: 0, z: -1 }
  near(needleRad({ x: 0, z: -1 }, north), 0)
  // Looking east, north is to the left.
  near(needleRad({ x: 1, z: 0 }, north), -Math.PI / 2)
  near(needleRad({ x: 1, z: 0 }, { north: false, x: 1, z: 0 }), 0)
  near(planNeedleDeg(north), 0)
  // A walk that began facing the plan's right.
  near(planNeedleDeg({ north: false, x: 1, z: 0 }), 90)
})
