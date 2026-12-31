import test from 'node:test'
import assert from 'node:assert/strict'
import {
  newDesign,
  newItem,
  auditLayout,
  validateDraft,
  designReply,
  alternativePosition,
} from '../../../src/viewer/guide/design.ts'
import { aperture, replaySwing, tip, type Door } from '../../../src/viewer/guide/designSwing.ts'
import { floorArea, materialPacks, rollCount } from '../../../src/viewer/guide/designMaterials.ts'
import type { Plan } from '../../../src/viewer/guide/guideChannel.ts'

function fixture() {
  const d = newDesign()
  const door: Door = {
    opening: 0,
    side: 'right',
    hinge: 'start',
    height: 2,
    width: 0.9,
    travel: 90,
    source: 'plan',
  }
  const plan: Plan = {
    outlines: [
      [
        [0, 0],
        [4, 0],
        [4, 4],
        [0, 4],
      ],
    ],
    walls: [[0, 0, 4, 0]],
    openings: [[1.55, 0, 2.45, 0]],
  }
  const chair = { ...newItem('chair', [1.79, 0.58]), width: 0.32, depth: 0.32, height: 0.82 }
  const layout = d.layouts[0]
  layout.items.push(chair)
  layout.doors = [door]
  return { d, door, plan, chair, layout }
}
test('continuous sweep contacts low or full height chair and stops replay at the first event', () => {
  const { d, door, plan, chair } = fixture()
  for (const height of [0.82, 0.3]) {
    chair.height = height
    const result = auditLayout(d, plan)
    assert.deepEqual(result.conflicts, [chair.id])
    const s = result.swings[0]
    assert.equal(s.contacts.length, 1)
    assert.ok(Math.abs(s.contacts[0].angle - 46.3971810273) < 1e-7)
    assert.equal(replaySwing(s, 40)?.contact, undefined)
    assert.equal(replaySwing(s, 170)?.contact?.itemId, chair.id)
    assert.equal(replaySwing(s, Infinity), null)
    assert.match(designReply(d, plan, 'iris', 'Will this door hit the chair?'), /chair 1 at 46.4°/)
  }
  const before = structuredClone(d)
  const move = alternativePosition(d, plan, 0)!
  assert.ok(move)
  assert.deepEqual(d, before)
  ;[chair.x, chair.z] = move
  assert.deepEqual(auditLayout(d, plan).conflicts, [])
  chair.x = 1.79
  chair.z = 0.58
  door.side = 'slide'
  assert.equal(auditLayout(d, plan).conflicts.length, 0)
  assert.equal(replaySwing(auditLayout(d, plan).swings[0], 90), null)
  door.side = 'right'
  door.travel = 45
  assert.equal(auditLayout(d, plan).conflicts.length, 0)
})
test('all 510 near-boundary placements classified correctly at zero tolerance', () => {
  const { d, plan, chair } = fixture()
  let total = 0
  for (let deg = 5; deg <= 85; deg += 5)
    for (let mm = -30; mm <= 30; mm += 2) {
      if (!mm) continue
      const r = 0.9 + mm / 1000,
        a = (deg * Math.PI) / 180
      chair.x = 1.55 + r * Math.cos(a) + 0.16
      chair.z = r * Math.sin(a) + 0.16
      assert.equal(
        !!auditLayout(d, plan).swings[0].contacts.length,
        mm < 0,
        'angle ' + deg + ', offset ' + mm,
      )
      total++
    }
  assert.equal(total, 510)
  chair.x = 1.79
  chair.z = 1.08
  assert.equal(auditLayout(d, plan).swings[0].contacts.length, 0)
  d.tolerance = 0.03
  assert.equal(auditLayout(d, plan).swings[0].contacts[0].uncertain, true)
})
test('hinge changes keep the requested side of the directed opening, even on diagonal walls', () => {
  const { d, door, plan, chair } = fixture()
  door.hinge = 'end'
  chair.x = 2.21
  assert.equal(auditLayout(d, plan).swings[0].contacts[0].itemId, chair.id)
  door.side = 'left'
  assert.equal(auditLayout(d, plan).swings[0].contacts.length, 0)
  plan.openings[0] = [0, 0, 0.54, 0.72]
  const p = tip(auditLayout(d, plan).swings[0], 90)
  assert.ok(Math.hypot(p[0] - 1.26, p[1] - 0.18) < 1e-6)
})
test('the local aperture is constrained by actual approach obstructions, height, tolerance and travel', () => {
  const { d, door, plan, chair, layout } = fixture()
  chair.z = 2
  const check = () => aperture(auditLayout(d, plan).swings[0], layout.items, chair, d.tolerance)
  assert.equal(check()?.result, 'within')
  door.height = NaN
  assert.equal(check(), null)
  door.height = 2
  door.travel = 20
  assert.equal(check()?.result, 'blocked')
  door.travel = 90
  door.height = 0.83
  d.tolerance = 0.02
  assert.equal(check()?.result, 'uncertain')
  door.height = 0.5
  assert.equal(check()?.result, 'blocked')
  door.height = 2
  door.width = 0.95
  assert.equal(check(), null)
  door.width = 0.9
  door.side = 'slide'
  layout.items.push({ ...newItem('cabinet', [2, 0.08]), width: 4, depth: 0.08, height: 0.3 })
  assert.equal(check()?.result, 'blocked')
  assert.equal(check()?.gap, 0)
  assert.match(designReply(d, plan, 'iris', 'Can the chair fit through the door?'), /too large/)
  delete layout.doors
  assert.match(designReply(d, plan, 'iris', 'Will this door open?'), /Confirm/)
})
test('nearby walls, opposing appliance panels and overlapping door swings are checked independently', () => {
  const { d, door, plan, layout } = fixture()
  layout.items = []
  plan.walls.push([1.6, 0.35, 2.4, 0.35])
  assert.match(auditLayout(d, plan).warnings[0], /wall 2/)
  plan.walls.pop()
  plan.openings.push([1.55, 0.5, 2.45, 0.5])
  layout.doors!.push({ ...door, opening: 1, side: 'left' })
  assert.deepEqual(auditLayout(d, plan).swings[0].shared, [1])
  const a = { ...newItem('dishwasher', [1, 1]), open: true },
    b = { ...newItem('oven', [1, 2.5]), rotation: 180 as const, open: true }
  layout.items = [a, b]
  assert.equal(auditLayout(d, plan).conflicts.length, 2)
  b.x = 3
  assert.equal(auditLayout(d, plan).conflicts.length, 0)
})
test('invalid doorway data and duplicate observation links fail closed', () => {
  const { d, door, layout, chair } = fixture()
  validateDraft(d)
  for (const patch of [
    { opening: 128 },
    { opening: 0.5 },
    { width: 0 },
    { source: 'ai' },
    { height: NaN },
    { travel: 181 },
    { side: 'other' },
    { hinge: null },
    { extra: true },
  ]) {
    const bad = structuredClone(d)
    Object.assign(bad.layouts[0].doors![0], patch)
    assert.throws(() => validateDraft(bad))
  }
  layout.doors!.push(door)
  assert.throws(() => validateDraft(d))
  layout.doors!.pop()
  chair.observedId = 'a'.repeat(32)
  validateDraft(d)
  layout.items.push({ ...chair, id: crypto.randomUUID() })
  assert.throws(() => validateDraft(d))
  layout.items.pop()
  chair.observedId = 'wrong'
  assert.throws(() => validateDraft(d))
})
test('net areas and whole cuts exclude impossible rolls and negative areas', () => {
  assert.equal(
    floorArea([
      [0, 0],
      [0, 4],
      [7, 4],
      [7, 0],
    ]),
    28,
  )
  assert.equal(materialPacks(30, 2, 7, 2.4)?.count, 13)
  assert.equal(materialPacks(28, 28, 7, 2.4), null)
  assert.equal(materialPacks(28, 0, 7, NaN), null)
  assert.equal(rollCount(4, 3.1, 0.5, 2, 0), null)
  assert.deepEqual(rollCount(4, 3.1, 0.5, 10, 0), { strips: 8, yieldPerRoll: 3, count: 3 })
})
