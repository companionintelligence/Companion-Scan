/**
 * The footprint (wave 29, docs/factory/29-footprint-redesign/0006): the tiles a walk fills (src/capture/footprint-tiles.ts)
 * and the drawing of them at every size (src/ui/fp/footprint.ts), in a fake DOM (tests/support/fake-dom.ts). The walk's
 * frame; each tile rule and threshold; holes, open edges and walls; the gap the coach names; each preset's size; each
 * state; the names on a plan; the screen-reader name and how often it changes; the legend's words.
 * tests/mock-footprint-drawing.spec.ts draws the same in Chromium.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/footprint_drawing.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  FOOTPRINT_GAP_MIN_TILES,
  FOOTPRINT_MAX_TICK_S,
  FOOTPRINT_POINT_BELOW_FLOOR_M,
  FOOTPRINT_SEEN_MIN_POINTS,
  FOOTPRINT_SEEN_SECONDS,
  FOOTPRINT_TILE_M,
  FOOTPRINT_VIEW_MAX_M,
  FootprintTiles,
  flatHeading,
  footprintFloorY,
  fromPlan,
  gapDirection,
  gridFromTiles,
  seenShare,
  toPlan,
  walkFrameFrom,
  type FootprintSnapshot,
  type TileState,
} from '../../../src/capture/footprint-tiles.ts'
import type { RayCamera } from '../../../src/ar/ground-gate.ts'
import {
  FOOTPRINT_LABEL_INTERVAL_MS,
  FOOTPRINT_LEGEND,
  FOOTPRINT_MAX_NAMES,
  FOOTPRINT_PAUSED,
  FootprintLabel,
  FootprintView,
  cropAround,
  drawFootprint,
  drawPlacePlan,
  fpEmptyPlan,
  fpFootprintLegend,
  footprintSpeech,
  namedThings,
  type FootprintRoom,
} from '../../../src/ui/fp/footprint.ts'
import { canonicalPlace, canonicalRoom } from '../../../src/ui/fp/footprint-rooms.ts'
import { tableTextWidth } from '../../../src/ui/fp/text-width.ts'
import { asDocument, fake, FakeDocument, type FakeElement } from '../../support/fake-dom.ts'

const doc = (): Document => asDocument(new FakeDocument())

/** A unit quaternion turning `deg` degrees about an axis. */
function quat(axis: 'x' | 'y', deg: number): { x: number, y: number, z: number, w: number } {
  const half = (deg * Math.PI) / 360
  return { x: axis === 'x' ? Math.sin(half) : 0, y: axis === 'y' ? Math.sin(half) : 0, z: 0, w: Math.cos(half) }
}

/** a then b, as the camera turns: yaw about the world's up, then pitch about the camera's own x. */
function mul(a: ReturnType<typeof quat>, b: ReturnType<typeof quat>): ReturnType<typeof quat> {
  return {
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  }
}

/** A phone 1.5 m over the floor at x, z, turned `yaw` degrees left and tilted `pitch` degrees down. */
function camera(pitch: number, yaw = 0, x = 0, z = 0, y = 1.5): RayCamera {
  return { position: { x, y, z }, rotation: mul(quat('y', yaw), quat('x', -pitch)), fovYDeg: 60, aspect: 0.75 }
}

function stateOf(snap: FootprintSnapshot, c: number, r: number): TileState | null {
  const cc = c - snap.col0
  const rr = r - snap.row0
  if (cc < 0 || rr < 0 || cc >= snap.cols || rr >= snap.rows) return null
  return snap.tiles[rr * snap.cols + cc] ?? null
}

const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-9

// ── The tile model ───────────────────────────────────────────────────────────────────────────────────────────────

test('the thresholds are the design\'s: 50 cm tiles, in view within 4 m for 2 s with surface points over them', () => {
  assert.equal(FOOTPRINT_TILE_M, 0.5)
  assert.equal(FOOTPRINT_VIEW_MAX_M, 4)
  assert.equal(FOOTPRINT_SEEN_SECONDS, 2)
  assert.equal(FOOTPRINT_SEEN_MIN_POINTS, 1)
  assert.equal(FOOTPRINT_GAP_MIN_TILES, 2)
})

test('the walk\'s frame: up is the way the phone faced as the walk began, flattened onto the floor', () => {
  const ahead = walkFrameFrom({ position: { x: 0, y: 1.5, z: 0 }, rotation: quat('y', 0) })!
  assert.deepEqual(toPlan(ahead, 0, -1).map((v) => v + 0), [0, -2], '1 m ahead is two tiles up')
  assert.deepEqual(toPlan(ahead, 1, 0).map((v) => v + 0), [2, 0], '1 m to the right is two tiles right')
  // Facing +x: what lies on +x is up and +z is to the right.
  const turned = walkFrameFrom({ position: { x: 2, y: 1.5, z: 3 }, rotation: quat('y', -90) })!
  const [ux, uy] = toPlan(turned, 3, 3)
  assert.ok(near(ux, 0) && near(uy, -2))
  const [rx, ry] = toPlan(turned, 2, 4)
  assert.ok(near(rx, 2) && near(ry, 0))
  const back = fromPlan(turned, 3.25, -1.5)
  const [bx, by] = toPlan(turned, back.x, back.z)
  assert.ok(near(bx, 3.25) && near(by, -1.5), 'plan and floor convert both ways')
  // A phone held flat over the floor faces the way the top of its screen points.
  const flat = flatHeading(mul(quat('y', 0), quat('x', -90)))!
  assert.ok(near(flat.x, 0) && near(flat.z, -1))
  assert.equal(flatHeading({ x: 0, y: 0, z: 0, w: 0 }), null)
})

test('the floor the tiles fill from is the ground estimate once locked, never a fallback', () => {
  assert.equal(footprintFloorY({ y: -1.4, locked: true }), -1.4)
  assert.equal(footprintFloorY({ y: -1.4, locked: false }), null)
  assert.equal(footprintFloorY({ y: -1.4, locked: true, fallback: true }), null)
  assert.equal(footprintFloorY({ y: Number.NaN, locked: true }), null)
  assert.equal(footprintFloorY(null), null)
})

test('a tile in view is seen a little at first and seen after 2 s in all with a surface point over it', () => {
  const tiles = new FootprintTiles()
  // Tilted 45 degrees down: the floor 1.5 m ahead is in the middle of the frame, plan tile (0, -3).
  const cam = camera(45)
  for (let i = 0; i < 4; i++) tiles.observe(cam, 0, 0.25)
  assert.equal(stateOf(tiles.snapshot(), 0, -3), 'little', 'one second in view')
  for (let i = 0; i < 4; i++) tiles.observe(cam, 0, 0.25)
  assert.equal(stateOf(tiles.snapshot(), 0, -3), 'little', 'two seconds but no surface point over it')
  tiles.addPoints([{ x: 0.2, y: 0.01, z: -1.4 }], 0)
  assert.equal(stateOf(tiles.snapshot(), 0, -3), 'seen')
  assert.equal(stateOf(tiles.snapshot(), 0, 1), 'unseen', 'behind you: not in view, outlined as the floor around you')
  assert.equal(stateOf(tiles.snapshot(), 0, 3), null, 'further behind: nothing drawn')
})

test('time in view adds up over the walk; one frame never counts for more than a quarter second', () => {
  const tiles = new FootprintTiles()
  tiles.addPoints([], 0)
  const cam = camera(45)
  tiles.observe(cam, 0, 30)
  tiles.addPoints([{ x: 0.2, y: 0, z: -1.4 }], 0)
  assert.equal(stateOf(tiles.snapshot(), 0, -3), 'little', `a stalled frame counts ${FOOTPRINT_MAX_TICK_S} s`)
  for (let i = 0; i < 7; i++) tiles.observe(cam, 0, 0.25)
  assert.equal(stateOf(tiles.snapshot(), 0, -3), 'seen', 'eight quarter seconds make two')
})

test('floor further than 4 m away is never in view; a point under the floor is not a surface', () => {
  const tiles = new FootprintTiles()
  // Nearly level: the floor in the middle of the frame is 1.5 / tan(10 degrees), about 8.5 m away.
  const level = camera(10)
  for (let i = 0; i < 12; i++) tiles.observe(level, 0, 0.25)
  const snap = tiles.snapshot()
  for (let r = 0; r < snap.rows; r++) {
    for (let c = 0; c < snap.cols; c++) {
      const s = snap.tiles[r * snap.cols + c]
      if (s !== 'seen' && s !== 'little') continue
      const centre = fromPlan(tiles.walkFrame!, c + snap.col0 + 0.5, r + snap.row0 + 0.5)
      assert.ok(Math.hypot(centre.x, 1.5, centre.z) <= FOOTPRINT_VIEW_MAX_M, `tile ${c}, ${r} is within 4 m`)
    }
  }
  const down = new FootprintTiles()
  const cam = camera(45)
  for (let i = 0; i < 8; i++) down.observe(cam, 0, 0.25)
  down.addPoints([{ x: 0.2, y: -FOOTPRINT_POINT_BELOW_FLOOR_M - 0.01, z: -1.4 }], 0)
  assert.equal(stateOf(down.snapshot(), 0, -3), 'little')
})

test('without a floor nothing fills, but the path and you still move', () => {
  const tiles = new FootprintTiles()
  tiles.observe(camera(45), null, 0.25)
  tiles.observe(camera(45, 0, 0, -1), null, 0.25)
  const snap = tiles.snapshot()
  assert.ok(snap.tiles.every((s) => s === null || s === 'unseen'), 'only the floor around you is outlined')
  assert.equal(snap.path!.length, 2)
  assert.ok(near(snap.you!.y - snap.path![0]![1], -2), 'you moved two tiles up')
  assert.deepEqual(snap.you!.heading.map((v) => Math.round(v * 1e6) / 1e6 + 0), [0, -1])
})

test('holes inside the seen floor are outlined, however big', () => {
  const ring: Array<readonly [number, number, 'seen']> = []
  for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++) if (r === 0 || c === 0 || r === 4 || c === 4) ring.push([c, r, 'seen'])
  const snap = gridFromTiles({ viewed: ring })
  for (let r = 1; r < 4; r++) for (let c = 1; c < 4; c++) assert.equal(stateOf(snap, c, r), 'unseen', `hole tile ${c}, ${r}`)
  assert.equal(snap.cols, 7, 'one tile of margin all round')
  assert.equal(stateOf(snap, -1, 2), 'unseen', 'an open edge')
  assert.equal(stateOf(snap, -1, -1), 'unseen', 'a corner touches a seen tile')
})

test('an edge a wall closes draws nothing; the floor around you is outlined', () => {
  const strip: Array<readonly [number, number, 'seen' | 'little']> = [[0, 0, 'seen'], [1, 0, 'little']]
  const open = gridFromTiles({ viewed: strip })
  assert.equal(stateOf(open, 2, 0), 'unseen')
  const walled = gridFromTiles({ viewed: strip, walls: [[2, -1, 2, 2]] })
  assert.equal(stateOf(walled, 2, 0), null, 'the wall closes the edge')
  assert.equal(stateOf(walled, 2, -1), null, 'and the corners beyond it')
  assert.equal(stateOf(walled, -1, 0), 'unseen', 'the other end stays open')
  const alone = gridFromTiles({ viewed: [], you: { x: 5.5, y: 5.5, heading: [0, -1] } })
  assert.equal(alone.cols, 3)
  assert.ok(alone.tiles.every((s) => s === 'unseen'))
})

test('walls from the AR session close edges on the walk\'s plan', () => {
  const tiles = new FootprintTiles()
  const cam = camera(45)
  for (let i = 0; i < 8; i++) tiles.observe(cam, 0, 0.25)
  const before = tiles.snapshot()
  // A wall across the floor 2.5 m ahead (z = -2.5), the far edge of what the phone sees.
  tiles.setWalls([[{ x: -5, z: -2.5 }, { x: 5, z: -2.5 }]])
  const after = tiles.snapshot()
  const outlined = (s: FootprintSnapshot): number => s.tiles.filter((t) => t === 'unseen').length
  assert.ok(outlined(after) < outlined(before))
})

test('the gap the coach names: two outlined tiles or more one way, relative to the way you face', () => {
  const grid = (cells: Array<[number, number]>, heading: readonly [number, number]): FootprintSnapshot => {
    const cols = 11
    const tiles: Array<TileState | null> = new Array(cols * cols).fill('seen')
    for (const [c, r] of cells) tiles[r * cols + c] = 'unseen'
    return { cols, rows: cols, col0: 0, row0: 0, tiles, you: { x: 5.5, y: 5.5, heading } }
  }
  assert.equal(gapDirection(grid([[2, 5], [3, 5]], [0, -1])).dir, 'left')
  assert.equal(gapDirection(grid([[2, 5]], [0, -1])).dir, null, 'one tile is not a gap')
  assert.equal(gapDirection(grid([[5, 2], [5, 3]], [0, -1])).dir, 'ahead')
  assert.equal(gapDirection(grid([[5, 2], [5, 3]], [1, 0])).dir, 'left', 'facing right, up the plan is to your left')
  assert.equal(gapDirection(grid([[5, 8], [5, 9]], [0, -1])).dir, 'behind')
  assert.equal(gapDirection(grid([[10, 0], [0, 10]], [0, -1])).dir, null, 'more than five tiles away')
  // The canonical walk at A10's moment has its gap to the left, as A10's name says.
  assert.equal(canonicalRoom('living', 0.5).gap, 'left')
})

test('the share seen is over the whole grid', () => {
  assert.equal(seenShare({ cols: 2, rows: 2, tiles: ['seen', 'little', 'unseen', null] }), 0.5)
  assert.equal(seenShare({ cols: 0, rows: 0, tiles: [] }), 0)
  assert.equal(seenShare(canonicalRoom('living')), 75 / 80)
})

// ── The drawing ──────────────────────────────────────────────────────────────────────────────────────────────────

function svgOf(room: FootprintRoom, options: Parameters<typeof drawFootprint>[2]): FakeElement {
  return fake(drawFootprint(doc(), room, options).svg)
}

const count = (svg: FakeElement, selector: string): number => svg.querySelectorAll(selector).length

test('each preset draws at its size', () => {
  const living = canonicalRoom('living')
  const size = (svg: FakeElement): string => `${svg.getAttribute('width')} x ${svg.getAttribute('height')}`
  assert.equal(size(svgOf(canonicalRoom('living', 0.5), { preset: 'panel' })), '136 x 136')
  assert.equal(size(svgOf(living, { preset: 'thumb' })), '48 x 48')
  assert.equal(size(svgOf(living, { preset: 'hero', width: 379 })), '379 x 200')
  assert.equal(size(svgOf(living, { preset: 'plan', width: 377 })), '377 x 240')
  assert.equal(size(svgOf(living, { preset: 'art', width: 260 })), '260 x 176')
  assert.equal(size(svgOf(canonicalRoom('living', 0.5), { preset: 'map', width: 379 })), '379 x 324')
  const panel = drawFootprint(doc(), canonicalRoom('living', 0.5), { preset: 'panel' })
  assert.equal(panel.info.tile, 12, 'ten tiles across the panel, 5 m')
})

test('the radar uses its whole map cell and keeps the legend to scale even on a paused rotation', () => {
  const d = doc()
  const view = new FootprintView(d, 'panel')
  const scale = d.createElement('span')
  let resized!: (width: number, height: number) => void
  let disconnected = false
  Object.assign(d.defaultView!, {
    ResizeObserver: class {
      constructor(callback: ResizeObserverCallback) {
        resized = (width, height) => callback([{ contentRect: { width, height } } as ResizeObserverEntry], this)
      }
      observe(element: Element) { assert.equal(element, view.el) }
      unobserve() {}
      disconnect() { disconnected = true }
    },
  })
  const stop = view.observePanel(scale)
  const svg = () => fake(view.el).querySelector('svg')!
  const ruler = () => fake(scale).querySelector('.fp-radar-ruler')!.style.getPropertyValue('width')
  resized(145, 181)
  view.draw({ name: '', cols: 0, rows: 0, tiles: [] }, {}, 0)
  assert.equal(scale.textContent, '1 m')
  assert.equal(ruler(), '26px', '5 m across before the first tracked pose')
  const room: FootprintRoom = { name: 'Hall', cols: 9, rows: 14, tiles: new Array(9 * 14).fill('seen') }
  const info = view.draw(room, { state: 'paused' }, 11_000)
  assert.equal(svg().getAttribute('viewBox'), '0 0 145 181')
  assert.equal(svg().querySelector('.fp-scale-bar'), null, 'no second scale taking space inside the map')
  assert.equal(info.tile, 12, 'all 14 rows fit, with no wasted strip for the scale')
  assert.equal(ruler(), '24px')
  const current = svg()
  resized(0, 0)
  resized(145, 181)
  assert.equal(svg(), current, 'hidden or unchanged dimensions do not redraw the walk')
  resized(180, 236)
  assert.equal(svg().getAttribute('viewBox'), '0 0 180 236')
  assert.equal(svg().getAttribute('aria-label'), info.label)
  assert.equal(svg().getAttribute('data-state'), 'paused')
  assert.equal(scale.textContent, '1 m')
  assert.equal(ruler(), '32px', 'a wider phone still fits a metre')
  resized(188, 256)
  assert.equal(scale.textContent, '50 cm')
  assert.equal(ruler(), '17px', 'the shorter bar is exactly one tile')
  resized(166.5, 96)
  assert.equal(svg().getAttribute('viewBox'), '0 0 166.5 96')
  assert.equal(scale.textContent, '1 m')
  assert.equal(ruler(), '12px', 'the height now limits the tile size')
  stop()
  assert.ok(disconnected)
  resized(300, 400)
  assert.equal(svg().getAttribute('viewBox'), '0 0 166.5 96', 'a queued resize after disconnect cannot redraw')
})

test('the camera panel fits 5 to 7 m and then follows you', () => {
  const big: FootprintRoom = {
    name: 'Hall',
    cols: 30,
    rows: 30,
    tiles: new Array(900).fill('seen'),
    you: { x: 25.5, y: 25.5, heading: [0, -1] },
    things: [{ id: 'far', name: 'Bench', x: 2, y: 2, size: 9 }, { id: 'near', name: 'Chair', x: 24, y: 24, size: 9 }],
  }
  const cropped = cropAround(big, 14)
  assert.equal(cropped.cols, 14)
  assert.equal(cropped.rows, 14)
  assert.ok(cropped.you!.x > 0 && cropped.you!.x < 14 && cropped.you!.y > 0 && cropped.you!.y < 14)
  assert.deepEqual(cropped.things!.map((th) => th.id), ['near'])
  const panel = drawFootprint(doc(), big, { preset: 'panel' })
  assert.ok(panel.info.tile * 14 <= 136 - 12 - 20, 'all 14 tiles fit above the scale bar')
  const small: FootprintRoom = { name: 'Nook', cols: 3, rows: 3, tiles: new Array(9).fill('seen') }
  assert.equal(drawFootprint(doc(), small, { preset: 'panel' }).info.tile, 12, 'never bigger than 10 tiles across')
})

test('live: tiles, the path on its casing, you with a wedge, dots only on seen floor and the 1 m bar', () => {
  const room = canonicalRoom('living', 0.5)
  const svg = svgOf(room, { preset: 'panel' })
  assert.equal(svg.getAttribute('data-state'), 'live')
  assert.equal(count(svg, '.fp-you'), 1)
  assert.equal(count(svg, '.fp-wedge'), 1)
  assert.equal(count(svg, '.fp-casing'), 1)
  assert.equal(count(svg, '.fp-trail'), 1)
  assert.equal(svg.querySelector('.fp-trail')!.getAttribute('stroke-width'), '2')
  assert.equal(svg.querySelector('.fp-scale-t')!.textContent, '1 m')
  assert.equal(count(svg, '.fp-name'), 0, 'no names on the camera panel')
  const seenThings = room.things!.filter((th) => (th.size >= 6) && room.tiles[Math.floor(th.y) * room.cols + Math.floor(th.x)] === 'seen')
  assert.equal(count(svg, '.fp-dot'), seenThings.length)
  assert.ok(count(svg, '.fp-dot') < count(svgOf(canonicalRoom('living'), { preset: 'plan', width: 377 }), '.fp-dot'))
})

test('paused: tiles at 50%, no arrow and the word Paused; nothing else changes the picture', () => {
  const svg = svgOf(canonicalRoom('living', 0.62), { preset: 'panel', state: 'paused' })
  assert.equal(svg.querySelector('.fp-tiles')!.getAttribute('opacity'), '0.5')
  assert.equal(count(svg, '.fp-you'), 0)
  assert.equal(count(svg, '.fp-wedge'), 0)
  assert.equal(svg.querySelector('.fp-paused-t')!.textContent, FOOTPRINT_PAUSED)
  assert.equal(FOOTPRINT_PAUSED, 'Paused')
  assert.equal(svg.querySelector('.fp-trail')!.getAttribute('opacity'), '0.5')
})

test('ready, finished and not lined up', () => {
  const ready = drawFootprint(doc(), canonicalRoom('living'), { preset: 'panel', state: 'ready' })
  assert.equal(count(fake(ready.svg), '.fp-you'), 1, 'ready keeps you on the map')
  assert.equal(ready.info.label, 'Floor map. Looks complete.')
  const finished = svgOf(canonicalRoom('living'), { preset: 'hero', width: 379 })
  assert.equal(count(finished, '.fp-you'), 0)
  assert.equal(finished.getAttribute('aria-label'), 'Plan of Living room.')
  // A walk's room is drawn before it has a name: it is never read out as "Plan of ."
  assert.equal(svgOf({ ...canonicalRoom('living'), name: '' }, { preset: 'hero', width: 379 }).getAttribute('aria-label'), 'Plan of this room.')
  assert.equal(svgOf({ ...canonicalRoom('living'), name: '  ' }, { preset: 'hero', width: 379 }).getAttribute('aria-label'), 'Plan of this room.')
  assert.equal(svgOf({ ...canonicalRoom('living'), name: ' Den ' }, { preset: 'hero', width: 379 }).getAttribute('aria-label'), 'Plan of Den.', 'a name typed with spaces round it is read without them')
  const notLinedUp = svgOf(canonicalRoom('bedroom'), { preset: 'thumb', state: 'notLinedUp' })
  assert.equal(count(notLinedUp, '.fp-dash'), 1)
  assert.equal(notLinedUp.querySelector('.fp-tiles')!.getAttribute('opacity'), '0.6')
  const thumb = svgOf(canonicalRoom('kitchen'), { preset: 'thumb' })
  assert.equal(count(thumb, '.fp-dot') + count(thumb, '.fp-name') + count(thumb, '.fp-scale'), 0, 'a thumbnail is tiles alone')
})

test('a tile\'s look follows its state: a full square, a half square centred, a 1 px outline', () => {
  const svg = svgOf({ name: 'Test', cols: 3, rows: 1, tiles: ['seen', 'little', 'unseen'] }, { preset: 'art', tile: 22, names: false })
  const seen = svg.querySelector('.fp-seen')!
  const little = svg.querySelector('.fp-little')!
  const unseen = svg.querySelector('.fp-unseen')!
  assert.deepEqual([seen.getAttribute('x'), seen.getAttribute('width')], ['0.5', '21'])
  assert.deepEqual([little.getAttribute('x'), little.getAttribute('width')], ['27.75', '10.5'])
  assert.deepEqual([unseen.getAttribute('x'), unseen.getAttribute('width')], ['45', '20'])
  assert.equal(count(svg, 'rect'), 3, 'nothing drawn for a tile with no state')
})

test('names: up to 8, biggest and surest first, never a thing the AI isn\'t sure of', () => {
  const things = canonicalRoom('living').things!
  const auto = namedThings(things, 8)
  assert.equal(auto.length, FOOTPRINT_MAX_NAMES)
  assert.ok(auto.every((th) => !th.unsure))
  for (let i = 1; i < auto.length; i++) assert.ok(auto[i - 1]!.size >= auto[i]!.size)
  assert.equal(namedThings(things, 20).length, 8, 'never more than 8')
  const tie = namedThings([
    { id: 'a', name: 'A', x: 0, y: 0, size: 5, confidence: 0.4 },
    { id: 'b', name: 'B', x: 0, y: 0, size: 5, confidence: 0.9 },
  ], 2)
  assert.deepEqual(tie.map((th) => th.id), ['b', 'a'], 'the surer first among things of one size')
  assert.deepEqual(namedThings(things, ['lamp', 'tv']).map((th) => th.id), ['lamp', 'tv'])
  assert.deepEqual(namedThings(things, false), [])
})

test('names on a plan stay inside the frame and never overlap each other, a dot or the scale bar', () => {
  for (const [preset, width] of [['plan', 377], ['hero', 379], ['plan', 300]] as const) {
    const { svg, info } = drawFootprint(doc(), canonicalRoom('living'), { preset, width })
    const plates = fake(svg).querySelectorAll('.fp-plate').map((p) => ({
      x: Number(p.getAttribute('x')), y: Number(p.getAttribute('y')), w: Number(p.getAttribute('width')), h: Number(p.getAttribute('height')),
    }))
    assert.ok(plates.length >= 1 && plates.length <= 8)
    assert.equal(plates.length, info.names.length)
    const W = Number(svg.getAttribute('width'))
    const H = Number(svg.getAttribute('height'))
    for (const [i, a] of plates.entries()) {
      assert.ok(a.x >= 3 && a.y >= 3 && a.x + a.w <= W - 3 && a.y + a.h <= H - 3, `${preset} plate ${i} inside`)
      for (const b of plates.slice(i + 1)) {
        assert.ok(!(a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y), `${preset} plates ${i} overlap`)
      }
    }
  }
  const plan = svgOf(canonicalRoom('living'), { preset: 'plan', width: 377 })
  assert.ok(plan.querySelectorAll('.fp-name').every((n) => /^[A-Z]/.test(n.textContent)), 'Title case on plans')
  const hero = svgOf(canonicalRoom('living'), { preset: 'hero', width: 379 })
  assert.ok(hero.querySelectorAll('.fp-name').every((n) => n.textContent === n.textContent.toLowerCase()), 'lower case on the hero')
})

test('the arrow stands clear of the tiles, whatever the room\'s shape and reads N or Start', () => {
  for (const [cols, rows] of [[10, 8], [8, 6], [14, 4], [4, 14], [9, 9], [1, 1]] as const) {
    const room: FootprintRoom = { name: 'Den', cols, rows, tiles: new Array(cols * rows).fill('seen') }
    const svg = svgOf(room, { preset: 'plan', state: 'ready', width: 379, height: 341, scale: true, scaleAt: 'bottom', compass: 0, compassStart: true })
    const tiles = svg.querySelectorAll('.fp-seen')
    const right = Math.max(...tiles.map((tile) => Number(tile.getAttribute('x')) + Number(tile.getAttribute('width'))))
    const top = Math.min(...tiles.map((tile) => Number(tile.getAttribute('y'))))
    const word = svg.querySelector('.fp-compass')!.querySelector('.fp-scale-t')!
    assert.equal(word.textContent, 'Start')
    const half = tableTextWidth('Start', 13) / 2
    assert.ok(top > Number(word.getAttribute('y')) || right < Number(word.getAttribute('x')) - half, `${cols} x ${rows}: the tiles start at ${top} and end at ${right}`)
  }
  const north = svgOf(canonicalRoom('living'), { preset: 'plan', width: 377, compass: -20 })
  assert.equal(north.querySelector('.fp-compass')!.querySelector('.fp-scale-t')!.textContent, 'N')
  assert.equal(drawFootprint(doc(), canonicalRoom('living'), { preset: 'plan', width: 377, compass: -20 }).info.tile, 26, 'the design\'s room keeps its size')
})

test('the 1 m bar stands beside the room, whatever the room\'s shape', () => {
  for (const [cols, rows] of [[8, 6], [12, 4], [10, 8], [11, 18], [3, 3]] as const) {
    const room: FootprintRoom = { name: 'Den', cols, rows, tiles: new Array(cols * rows).fill('seen') }
    for (const preset of ['plan', 'hero'] as const) {
      const svg = svgOf(room, { preset, width: 377 })
      const right = Math.max(...svg.querySelectorAll('.fp-seen').map((tile) => Number(tile.getAttribute('x')) + Number(tile.getAttribute('width'))))
      const bar = Number(/^M([\d.]+)/.exec(svg.querySelector('.fp-scale')!.getAttribute('d')!)![1])
      assert.ok(bar > right, `${preset} ${cols} x ${rows}: the bar starts at ${bar}, the room ends at ${right}`)
    }
  }
  assert.equal(drawFootprint(doc(), canonicalRoom('living'), { preset: 'plan', width: 377 }).info.tile, 26, 'the design\'s room keeps its size')
})

test('a name is text, never markup', () => {
  const room: FootprintRoom = {
    name: '<b>Den</b>',
    cols: 4,
    rows: 4,
    tiles: new Array(16).fill('seen'),
    things: [{ id: 'x', name: '<img src=x onerror=alert(1)>', x: 2, y: 2, size: 5 }],
  }
  const svg = svgOf(room, { preset: 'plan', width: 377, nameCase: 'title' })
  const name = svg.querySelector('.fp-name')!
  assert.equal(name.textContent, '<img src=x onerror=alert(1)>')
  assert.equal(name.children.length, 0)
  assert.equal(count(svg, 'img'), 0)
  assert.equal(svg.getAttribute('aria-label'), 'Plan of <b>Den</b>.')
})

test('the screen-reader name: how much is seen and which way the gap is, Looks complete only on the verdict', () => {
  assert.equal(footprintSpeech({ ready: false, share: 0.7, gap: 'left' }), 'Floor map. Mostly seen. Some floor to your left isn\'t covered yet.')
  assert.equal(footprintSpeech({ ready: false, share: 0.3, gap: 'right' }), 'Floor map. Partly seen. Some floor to your right isn\'t covered yet.')
  assert.equal(footprintSpeech({ ready: false, share: 0.3, gap: 'ahead' }), 'Floor map. Partly seen. Some floor ahead isn\'t covered yet.')
  assert.equal(footprintSpeech({ ready: false, share: 0.3, gap: 'behind' }), 'Floor map. Partly seen. Some floor behind you isn\'t covered yet.')
  assert.equal(footprintSpeech({ ready: false, share: 1, gap: null }), 'Floor map. Mostly seen.', 'every tile seen is still not the verdict')
  assert.equal(footprintSpeech({ ready: true, share: 0.2, gap: 'left' }), 'Floor map. Looks complete.')
  const a10 = drawFootprint(doc(), canonicalRoom('living', 0.5), { preset: 'panel' })
  assert.equal(a10.info.label, 'Floor map. Mostly seen. Some floor to your left isn\'t covered yet.')
  assert.equal(fake(a10.svg).getAttribute('role'), 'img')
  assert.equal(fake(a10.svg).getAttribute('aria-live'), null, 'never announced on its own')
  const rough = drawFootprint(doc(), canonicalRoom('living', 0.5), { preset: 'panel', directionTrusted: false })
  assert.equal(rough.info.label, 'Floor map. Mostly seen.', 'no direction when the pose can\'t be trusted for one')
  const verdict = drawFootprint(doc(), canonicalRoom('living', 0.5), { preset: 'panel', verdictReady: true })
  assert.equal(verdict.info.label, 'Floor map. Looks complete.')
})

test('a live map\'s name changes at most every 10 s', () => {
  assert.equal(FOOTPRINT_LABEL_INTERVAL_MS, 10_000)
  const label = new FootprintLabel()
  assert.equal(label.next('A', 0), 'A')
  assert.equal(label.next('B', 4_000), 'A')
  assert.equal(label.next('B', 9_999), 'A')
  assert.equal(label.next('B', 10_000), 'B')
  assert.equal(label.next('C', 12_000), 'B')
  assert.equal(label.next('B', 13_000), 'B')
  const d = doc()
  const view = new FootprintView(d, 'panel')
  view.draw(canonicalRoom('living', 0.15), {}, 0)
  const first = fake(view.el).querySelector('svg')!.getAttribute('aria-label')
  view.draw(canonicalRoom('living', 0.5), {}, 5_000)
  assert.equal(fake(view.el).querySelectorAll('svg').length, 1, 'one drawing at a time')
  assert.equal(fake(view.el).querySelector('svg')!.getAttribute('aria-label'), first)
  view.draw(canonicalRoom('living', 0.5), {}, 10_000)
  assert.equal(fake(view.el).querySelector('svg')!.getAttribute('aria-label'), 'Floor map. Mostly seen. Some floor to your left isn\'t covered yet.')
})

test('Home\'s place plan: the lined-up rooms at one scale, named inside; the place card\'s plan has no names or dots', () => {
  const { svg } = drawPlacePlan(doc(), canonicalPlace(), { place: 'Home', width: 377 })
  const plan = fake(svg)
  assert.equal(plan.getAttribute('aria-label'), 'Plan of Home: Living room, Kitchen and Hall.')
  assert.equal(plan.getAttribute('height'), '216')
  assert.deepEqual(plan.querySelectorAll('.fp-room').map((n) => n.textContent), ['Living room', 'Kitchen', 'Hall'])
  assert.equal(count(plan, '.fp-name'), 0, 'things have no names at this size')
  const card = fake(drawPlacePlan(doc(), canonicalPlace(), { place: 'Home', width: 64, height: 64, thumb: true }).svg)
  assert.equal(count(card, '.fp-room') + count(card, '.fp-dot'), 0)
  const dragging = fake(drawPlacePlan(doc(), canonicalPlace({ bedroom: 'dragging' }), { place: 'Home', width: 377, height: 298 }).svg)
  assert.equal(count(dragging, '.fp-dash'), 1)
  assert.equal(dragging.getAttribute('aria-label'), 'Plan of Home: Living room, Kitchen, Hall and Bedroom.')
})

test('the empty plan is hairline dots, never tiles, hidden from screen readers', () => {
  const empty = fake(fpEmptyPlan(doc(), { width: 377, height: 96 }))
  const svg = empty.querySelector('svg')!
  assert.equal(svg.getAttribute('aria-hidden'), 'true')
  assert.equal(count(svg, '.fp-emptydot'), 110)
  assert.equal(count(svg, 'rect'), 0)
})

test('the legend says what the design says', () => {
  assert.deepEqual({ ...FOOTPRINT_LEGEND }, {
    seen: 'Filled: seen.',
    little: 'Small square: seen a little.',
    unseen: 'Outline: not seen yet.',
    up: 'Up is the way you faced when you started.',
  })
  const legend = fake(fpFootprintLegend(doc()))
  assert.deepEqual(legend.querySelectorAll('.fp-legend-item').map((item) => item.textContent),
    ['Filled: seen.', 'Small square: seen a little.', 'Outline: not seen yet.'])
  assert.equal(legend.querySelector('.fp-legend-up')!.textContent, 'Up is the way you faced when you started.')
  assert.equal(count(legend, '.fp-lg[aria-hidden="true"]'), 3)
})

test('text widths come from Manrope 600 when no font can be measured', () => {
  assert.equal(Math.ceil(tableTextWidth('cabinet', 13) + 12), 60)
  assert.equal(Math.ceil(tableTextWidth('1 m', 13) + 6), 26)
  assert.ok(tableTextWidth('Café', 13) > tableTextWidth('Caf', 13), 'a character outside the table still has a width')
})
