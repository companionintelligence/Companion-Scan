/**
 * Zooming a plan (src/ui/fp/plan-zoom.ts): the view's arithmetic and what the drawings do with it (src/ui/fp/footprint.ts).
 * The fingers themselves are tested in Chromium: tests/mock-footprint-room.spec.ts and mock-footprint-3d-view.spec.ts.
 *
 * Run: npm run test:footprint
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { drawFootprint, drawPlacePlan, FOOTPRINT_HALF_SCALE_LABEL, FOOTPRINT_SCALE_LABEL, type FootprintRoom } from '../../../src/ui/fp/footprint.ts'
import { canonicalPlace, canonicalRoom } from '../../../src/ui/fp/footprint-rooms.ts'
import { maxPlanScale, movePlan, WHOLE_PLAN, zoomPlan, type PlanView } from '../../../src/ui/fp/plan-zoom.ts'
import { asDocument, fake, FakeDocument, type FakeElement } from '../../support/fake-dom.ts'

const doc = (): Document => asDocument(new FakeDocument())
const FRAME = { w: 360, h: 240 }
const number = (el: FakeElement, name: string): number => Number(el.getAttribute(name))

/** The point of the whole drawing that shows at `at`. */
const under = (view: PlanView, at: { x: number, y: number }) => ({ x: (at.x - view.x) / view.scale, y: (at.y - view.y) / view.scale })

test('a zoom keeps what is under the fingers under them', () => {
  const at = { x: 200, y: 90 }
  const before = under(WHOLE_PLAN, at)
  const once = zoomPlan(WHOLE_PLAN, 1.5, at, FRAME, 4)
  const twice = zoomPlan(once, 1.6, at, FRAME, 4)
  assert.ok(Math.abs(twice.scale - 2.4) < 1e-9)
  for (const view of [once, twice]) {
    assert.ok(Math.abs(under(view, at).x - before.x) < 1e-9)
    assert.ok(Math.abs(under(view, at).y - before.y) < 1e-9)
  }
})

test('a plan zooms no closer than its most and no further out than the whole plan', () => {
  const close = zoomPlan(WHOLE_PLAN, 100, { x: 10, y: 10 }, FRAME, 4)
  assert.equal(close.scale, 4)
  assert.deepEqual(zoomPlan(close, 0.01, { x: 300, y: 200 }, FRAME, 4), WHOLE_PLAN, 'pinched out, it is the whole plan again')
})

test('a plan can\'t be dragged out of its frame and the whole plan doesn\'t move', () => {
  assert.deepEqual(movePlan(WHOLE_PLAN, 50, -50, FRAME), WHOLE_PLAN)
  const view = zoomPlan(WHOLE_PLAN, 2, { x: 180, y: 120 }, FRAME, 4)
  assert.deepEqual(movePlan(view, 1000, 1000, FRAME), { scale: 2, x: 0, y: 0 })
  assert.deepEqual(movePlan(view, -1000, -1000, FRAME), { scale: 2, x: -360, y: -240 })
  assert.deepEqual(movePlan(view, 30, -20, FRAME), { scale: 2, x: -150, y: -140 })
})

test('how close a plan zooms follows its tiles: a big home closer than a small room and nothing drawn doesn\'t zoom', () => {
  assert.equal(maxPlanScale(0), 1)
  assert.equal(maxPlanScale(60), 2, 'a small room fills the frame already')
  assert.equal(maxPlanScale(24), 4)
  assert.equal(maxPlanScale(4), 8)
})

const svgOf = (room: FootprintRoom, view?: PlanView, extra: Parameters<typeof drawFootprint>[2] = {}) => {
  const { svg, info } = drawFootprint(doc(), room, { preset: 'plan', width: 360, height: 240, ...(view ? { view } : {}), ...extra })
  return { svg: fake(svg), info }
}

test('zoomed, the tiles grow and dots, names and the frame keep their size', () => {
  const room = canonicalRoom('living')
  const whole = svgOf(room)
  const near = svgOf(room, { scale: 2, x: -100, y: -60 })
  assert.equal(near.info.tile, whole.info.tile * 2)
  assert.equal(near.svg.getAttribute('viewBox'), whole.svg.getAttribute('viewBox'))
  const tile = (svg: FakeElement) => svg.querySelector('.fp-seen')!
  assert.equal(number(tile(near.svg), 'width'), whole.info.tile * 2 - 1)
  // A whole view is what it always was.
  assert.equal(svgOf(room, WHOLE_PLAN).svg.querySelectorAll('.fp-zoom-plate').length, 0)
  const name = (svg: FakeElement) => svg.querySelector('.fp-labels .fp-plate')!
  assert.equal(number(name(near.svg), 'height'), number(name(whole.svg), 'height'))
})

test('zoomed, the names go to the things in view, so a crowded room names more of them', () => {
  // Twelve things in two corners of a 10 x 8 room: the eight names go to the big ones at the left.
  const things = [...Array(12)].map((_, i) => ({
    id: `t${i}`, name: `Thing ${i}`, size: i < 8 ? 10 : 1,
    x: i < 8 ? 0.6 + (i % 2) * 2.2 : 7.4 + (i % 2) * 1.8, y: i < 8 ? 0.6 + Math.floor(i / 2) * 2.1 : 1 + Math.floor((i - 8) / 2) * 3,
  }))
  const room: FootprintRoom = { cols: 10, rows: 8, tiles: Array(80).fill('seen'), name: 'Store', things }
  const whole = svgOf(room).info
  assert.ok(whole.names.every((name) => Number(name.slice(6)) < 8), 'the biggest are named first')
  const right = svgOf(room, { scale: 2, x: -360, y: -120 }).info
  assert.ok(right.names.length > 0 && right.names.every((name) => Number(name.slice(6)) >= 8), `the right side's own: ${right.names.join(', ')}`)
})

test('zoomed, the bar and the arrow stay in their corners on plates and the bar is 50 cm once a metre is too wide', () => {
  const room = canonicalRoom('living')
  const options = { scaleAt: 'bottom', compass: 30, compassStart: true } as const
  const { info } = svgOf(room, undefined, options)
  const bar = (scale: number) => {
    const { svg, info: drawn } = svgOf(room, { scale, x: -40, y: -40 }, options)
    const plates = svg.querySelectorAll('.fp-zoom-plate')
    assert.equal(plates.length, 2)
    for (const plate of plates) {
      assert.ok(number(plate, 'x') >= 0 && number(plate, 'x') + number(plate, 'width') <= 360, 'in the frame')
      assert.ok(number(plate, 'y') >= 0 && number(plate, 'y') + number(plate, 'height') <= 240, 'in the frame')
    }
    return { label: svg.querySelector('.fp-scale-bar .fp-scale-t')!.textContent, metre: drawn.tile * 2 }
  }
  const near = bar(90 / (info.tile * 2))
  assert.deepEqual([near.label, Math.round(near.metre)], [FOOTPRINT_SCALE_LABEL, 90])
  assert.equal(bar(130 / (info.tile * 2)).label, FOOTPRINT_HALF_SCALE_LABEL)
})

test('zoomed, a wall keeps its place on the tiles', () => {
  const room: FootprintRoom = { ...canonicalRoom('living'), walls: [[0, 0, 4, 0]] }
  const end = (view?: PlanView) => {
    const line = svgOf(room, view, { walls: true }).svg.querySelector('line[data-wall]')!
    return { x: number(line, 'x2'), y: number(line, 'y2') }
  }
  const whole = end()
  const near = end({ scale: 3, x: -50, y: -20 })
  assert.ok(Math.abs(near.x - (whole.x * 3 - 50)) < 0.02 && Math.abs(near.y - (whole.y * 3 - 20)) < 0.02)
})

test('Home\'s plan zooms the same way', () => {
  const draw = (view?: PlanView) => drawPlacePlan(doc(), canonicalPlace(), { place: 'Home', width: 360, height: 400, ...(view ? { view } : {}) })
  const whole = draw()
  const near = draw({ scale: 2, x: -120, y: -90 })
  assert.equal(near.tile, whole.tile * 2)
  assert.ok(Math.abs(near.offX - (whole.offX * 2 - 120)) < 1e-9 && Math.abs(near.offY - (whole.offY * 2 - 90)) < 1e-9)
  assert.equal(number(fake(near.svg).querySelector('.fp-plate')!, 'height'), 22)
})
