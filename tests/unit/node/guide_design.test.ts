import test from 'node:test'
import assert from 'node:assert/strict'
import {
  readDesign,
  newDesign,
  newItem,
  auditLayout,
  designReply,
  designStore,
  type DesignRequest,
} from '../../../src/viewer/guide/design.ts'
import { createDialogue } from '../../../src/viewer/guide/guideChannel.ts'
import type { Comparison } from '../../../src/viewer/guide/spatialVisits.ts'
const plan = {
  outlines: [
    [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
    ],
  ] as [number, number][][],
  openings: [],
  walls: [],
}
const scope = crypto.randomUUID()
const fixture = () => {
  const design = newDesign()
  const item = newItem('dishwasher', [1, 1])
  design.layouts[0].items.push(item)
  design.aisle = 1
  return { design, item }
}
const empty = { version: 0, scope, history: [], design: null }
test('An open dishwasher uses its full footprint even near the floor. The gap is not a route.', () => {
  const { design, item } = fixture()
  const counter = newItem('counter', [1, 2.6])
  design.layouts[0].items.push(counter)
  assert.equal(auditLayout(design, plan).gap, '100 cm')
  item.open = true
  assert.equal(auditLayout(design, plan).gap, '40 cm')
  for (const guide of ['oscar', 'june', 'iris'] as const) {
    const answer = designReply(design, plan, guide, 'Can I get past the dishwasher?')
    assert.match(answer, /40 cm/)
    assert.match(answer, /propos/i)
    assert.doesNotMatch(answer, /safe to|fits|can get past/i)
  }
  design.aisle = 1.35
  design.tolerance = 0.05
  assert.equal(auditLayout(design, plan).gap, '70–80 cm')
  design.aisle = null
  assert.equal(auditLayout(design, plan).gap, null)
  counter.z = 1.95
  assert.deepEqual(auditLayout(design, plan).conflicts.sort(), [item.id, counter.id].sort())
  item.rotation = 90
  assert.equal(auditLayout(design, plan).conflicts.length, 0)
})
test('An interior notch, a wall and a doorway cannot be filled without a warning', () => {
  const { design, item } = fixture()
  item.width = 2
  item.x = 2
  const notch: [number, number][] = [
    [0, 0],
    [4, 0],
    [4, 4],
    [2.1, 4],
    [2.1, 0.8],
    [1.9, 0.8],
    [1.9, 4],
    [0, 4],
  ]
  for (const testPlan of [
    { ...plan, outlines: [notch] },
    { ...plan, walls: [[2, 0, 2, 4] as [number, number, number, number]] },
    { ...plan, openings: [[1.9, 1, 2.1, 1] as [number, number, number, number]] },
  ]) {
    assert.deepEqual(auditLayout(design, testPlan).conflicts, [item.id])
  }
})
test('Scoped design reads reject malformed and oversized data', () => {
  const { design, item } = fixture()
  const history = [{ version: 1, name: design.layouts[0].name, decision: 'draft', note: '' }]
  const good = { ...empty, version: 1, design, history }
  assert.deepEqual(readDesign(good), good)
  for (const patch of [
    { scope: 'x' },
    { design: { ...design, selected: 1 } },
    { extra: true },
    { history: Array(13).fill(history[0]) },
    { design: { ...design, note: 'x\n' } },
    { design: { ...design, aisle: NaN } },
  ]) {
    assert.throws(() => readDesign({ ...good, ...patch }))
  }
  for (const patch of [
    { kind: 'sink' },
    { open: 1 },
    { projection: 0, open: true },
    { x: Infinity },
    { depth: -1 },
    { rotation: 25 },
    { owner: 'test' },
  ]) {
    assert.throws(() =>
      readDesign({
        ...good,
        design: { ...design, layouts: [{ name: 'A', items: [{ ...item, ...patch }] }] },
      }),
    )
  }
})
test('Design grant must match the launch, independent of room access', () => {
  const channel = new MessageChannel()
  try {
    const open = (v: unknown, allowed: boolean) =>
      createDialogue(v, {} as Comparison, channel.port1, () => true, false, allowed)
    assert.throws(() => open({ guide: 'oscar', design: true }, false))
    assert.throws(() => open({ guide: 'iris' }, true))
    assert.ok(open({ guide: 'june', design: true }, true).api.design)
    assert.equal(open({ guide: 'june' }, false).api.design, undefined)
  } finally {
    channel.port1.close()
    channel.port2.close()
  }
})
test('A lost receipt reads back the exact version without replaying a write. An unrelated version never confirms it.', async () => {
  const { design } = fixture()
  for (const match of [true, false]) {
    let n = 0
    const calls: DesignRequest[] = []
    const store = designStore(
      async (req) => {
        calls.push(req)
        if (n++ === 0) return empty
        if (req.action === 'design-save') throw Error('Receipt lost')
        return { scope, version: 1, design: { ...design, note: match ? '' : 'other device' }, history: [] }
      },
      () => true,
      () => {},
    )
    await store.load('a')
    store.edit(design)
    await store.save()
    assert.equal(store.dirty(), !match)
    assert.deepEqual(
      calls.map((c) => c.action),
      ['design-read', 'design-save', 'design-read'],
    )
    assert.equal(store.value()?.note, '')
    if (!match) {
      await store.save()
      assert.equal(calls.length, 3)
    }
  }
})
test('Guides calculate a hypothetical opening without writing it back and flag nearer furniture', () => {
  const { design, item } = fixture()
  design.layouts[0].items.push(newItem('counter', [1, 2.6]))
  const original = structuredClone(design)
  for (const guide of ['oscar', 'june', 'iris'] as const) {
    const answer = designReply(design, plan, guide, 'What if I open the dishwasher?')
    assert.match(answer, /40 cm/)
    assert.match(answer, /If the dishwasher were open/)
  }
  assert.deepEqual(design, original)
  item.open = true
  assert.equal(auditLayout(design, plan).front, '40 cm')
  design.layouts[0].items[1].z = 2.4
  assert.equal(auditLayout(design, plan).front, '20 cm')
  assert.match(designReply(design, plan, 'oscar', 'What is the gap?'), /less room/)
  assert.match(designReply(design, plan, 'iris', 'What moved?'), /cannot establish/)
})
test('A delayed record A receipt cannot replace record B after switching or revocation', async () => {
  let resolve!: (s: typeof empty) => void
  const store = designStore(
    (req) =>
      req.record === 'a'
        ? new Promise((done) => {
            resolve = done
          })
        : Promise.resolve({ ...empty, version: 2 }),
    () => true,
    () => {},
  )
  const old = store.load('a')
  await store.load('b')
  resolve(empty)
  await old
  assert.equal(store.state()?.version, 2)
  store.reset()
  assert.equal(store.value(), undefined)
})
