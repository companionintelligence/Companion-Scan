import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import {
  newDesign,
  newItem,
  designStore,
  designReply,
  readDesign,
  validateDraft,
  type DesignAPI,
  type DesignState,
} from '../../../src/viewer/guide/design.ts'
import { clearSpot, anchorIssue, designAnchor } from '../../../src/viewer/guide/designAnchor.ts'
import { createDialogue, type Plan } from '../../../src/viewer/guide/guideChannel.ts'
import type { Comparison } from '../../../src/viewer/guide/spatialVisits.ts'

const plan: Plan = {
  outlines: [
    [
      [0, 0],
      [5, 0],
      [5, 4],
      [0, 4],
    ],
  ],
  openings: [],
  walls: [],
}
function sample() {
  const design = newDesign()
  design.registration = {
    marks: [
      [0, 0],
      [4, 0],
      [1, 2],
    ],
    position: [0.5, 0.5],
  }
  design.layouts[0].items.push({ ...newItem('dishwasher', [2, 2]), open: true })
  return design
}
function saved(): DesignState {
  return {
    scope: crypto.randomUUID(),
    version: 1,
    design: sample(),
    history: [{ version: 1, name: 'Option 1', decision: 'draft', note: '' }],
  }
}
async function open(api: DesignAPI) {
  let active = true,
    failed = false
  const store = designStore(
    api,
    () => active,
    () => {},
  )
  await store.load('a')
  const host = {
    store,
    record: 'a' as const,
    source: 'https://paired.invalid',
    plan,
    current: () => active,
    invalidate: () => {
      failed = true
    },
  }
  return {
    store,
    host,
    ended: () => failed,
    revoke: () => {
      active = false
    },
  }
}
test('registration accepts only three physical points and a guide spot, never a runtime handle or transform', () => {
  const d = sample()
  validateDraft(d)
  for (const registration of [
    { ...d.registration, uuid: crypto.randomUUID() },
    { ...d.registration, position: [0, 0, 0] },
    {
      ...d.registration,
      marks: [
        [0, 0],
        [2, 0],
        [4, 0.1],
      ],
    },
    { ...d.registration, position: [0, Infinity] },
    {
      marks: [
        [0, 0],
        [4, 0],
        [1, 2],
      ],
      matrix: new Array(16).fill(0),
    },
  ]) {
    assert.throws(() => validateDraft({ ...d, registration }))
  }
  const state = saved()
  assert.deepEqual(readDesign(state), state)
})
test('real-world placement rejects outside controls, panel intrusion, conflicts and empty layouts', () => {
  const d = sample()
  assert.equal(anchorIssue(d, plan), '')
  const list = d.layouts[0].items
  assert.equal(clearSpot(list, [2, 2.88]), false)
  assert.equal(clearSpot(list, [2, 3.2]), true)
  d.registration!.position = [2, 2.6]
  assert.match(anchorIssue(d, plan), /guide spot/)
  d.registration!.position = null
  assert.match(anchorIssue(d, { ...plan, openings: [[1.5, 2.8, 3, 2.8]] }), /conflict/)
  d.registration!.marks[0] = [-1, 0]
  assert.match(anchorIssue(d, plan), /points/)
  list.length = 0
  assert.match(anchorIssue(d, plan), /item/)
})
test('a design grant alone cannot transmit floor points or accept them back', async () => {
  const channel = new MessageChannel()
  const grant = createDialogue(
    { guide: 'iris', design: true },
    {} as Comparison,
    channel.port1,
    () => true,
    false,
    true,
  )
  try {
    const state = saved()
    assert.throws(() =>
      grant.api.design!({
        action: 'design-save',
        scope: state.scope,
        record: 'a',
        version: 1,
        design: state.design,
      }),
    )
    const request = grant.api.design!({ action: 'design-read', record: 'a' })
    const { id } = await new Promise<{ id: string }>((ok) => {
      channel.port2.onmessage = ({ data }) => ok(data)
    })
    assert.throws(() => grant.receive({ type: 'companion.dialogue.response.v1', id, state }))
    grant.close()
    await assert.rejects(request)
  } finally {
    channel.port1.close()
    channel.port2.close()
  }
})
test('a stale design never becomes visible, including a reused version under another plan scope', async () => {
  for (const patch of [
    { scope: crypto.randomUUID() },
    { version: 2 },
    { design: null },
    { design: { ...sample(), registration: null } },
  ]) {
    const initial = saved()
    let calls = 0
    const { host, ended } = await open(async () => (calls++ === 0 ? initial : { ...initial, ...patch }))
    const lease = designAnchor(host)!
    assert.equal(lease.room.ready!(), false)
    await tick()
    assert(!lease.room.current())
    assert(ended())
    lease.dispose()
  }
})
test('without fresh permission, a late initial read cannot reattach a placement', async () => {
  const initial = saved()
  let call = 0
  let finish!: (d: DesignState) => void
  const late = new Promise<DesignState>((resolve) => {
    finish = resolve
  })
  const { host, revoke } = await open(async () => (call++ === 0 ? initial : late))
  const lease = designAnchor(host)!
  assert(!lease.room.ready!())
  assert.equal(await lease.room.save([1, 1]), false)
  revoke()
  finish(initial)
  await tick()
  assert(!lease.room.current())
  assert(!lease.room.ready!())
  lease.dispose()
})
test('guide movement preserves selected layout, confirms lost receipt once, and rejects another device edit', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let state = saved(),
    writes = 0
  const { host, store, ended } = await open(async (req) => {
    assert.equal(req.record, 'a')
    if (req.action === 'design-save') {
      writes++
      assert.equal(req.scope, state.scope)
      assert.deepEqual(req.design?.layouts, state.design?.layouts)
      state = {
        ...state,
        version: 2,
        design: req.design,
        history: [...state.history, { ...state.history[0], version: 2 }],
      }
      throw Error('lost save response')
    }
    return structuredClone(state)
  })
  const lease = designAnchor(host)!
  t.after(() => lease.dispose())
  await tick()
  assert(lease.room.ready!())
  assert.equal(await lease.room.save([2, 2.7]), false)
  assert.equal(await lease.room.save([1, 3]), true)
  assert.equal(writes, 1)
  assert.deepEqual(store.value()?.registration?.position, [1, 3])
  assert(lease.room.current())
  state = { ...state, version: 3, design: null, history: [] }
  t.mock.timers.tick(10001)
  await tick()
  assert(!lease.room.current())
  assert(ended())
  assert.equal(writes, 1)
})
test('clearing points with explicit null handles omission on readback and leaves no anchored preview', async () => {
  const initial = saved()
  const { host, store } = await open(async (req) => {
    if (req.action === 'design-read') return initial
    assert.equal(req.design?.registration, null)
    const next = structuredClone(req.design!)
    delete next.registration
    return {
      ...initial,
      version: 2,
      design: next,
      history: [...initial.history, { ...initial.history[0], version: 2 }],
    }
  })
  store.edit({ ...initial.design!, registration: null })
  assert.equal(designAnchor(host), undefined)
  await store.save()
  assert.equal(store.dirty(), false)
  assert(!store.conflict())
  assert.equal(designAnchor(host), undefined)
})

test('all three guides explain the proposed center in the checked plan frame and never infer an observed move', () => {
  const design = sample()
  for (const guide of ['oscar', 'june', 'iris'] as const) {
    assert.match(
      designReply(design, plan, guide, 'Where is the dishwasher?'),
      /proposed dishwasher center is 283 cm from point 1 and 283 cm from point 2/,
    )
    assert.match(designReply(design, plan, guide, 'Where was the dishwasher installed?'), /cannot establish/)
    assert.match(designReply(design, plan, guide, 'How do I anchor this?'), /point|features/i)
    assert.match(
      designReply({ ...design, registration: null }, plan, guide, 'Where is the dishwasher?'),
      /Set floor points/,
    )
  }
})
