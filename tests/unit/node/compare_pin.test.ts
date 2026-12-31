import { strict as assert } from 'node:assert'
import test from 'node:test'
import {
  createPin,
  forgetPin,
  pinScope,
  savedPin,
  type PinScope,
} from '../../../src/viewer/proposal/compare-pin.ts'
import {
  ANCHOR_FORGET_AFTER_REFUSALS,
  createPersistentAnchorStore,
  type RestoreResult,
} from '../../../src/ar/anchors.ts'
import type { Pair } from '../../../src/viewer/proposal/compare-model.ts'

const turn = async () => {
  await Promise.resolve()
  await Promise.resolve()
}
function fixture() {
  let storage = '',
    alive = true,
    tracking = true,
    ended = 0,
    requested = 0,
    released = 0,
    removed = 0
  const store = createPersistentAnchorStore({
    getItem: () => storage || null,
    setItem: (_, s) => {
      storage = s
    },
    removeItem: () => {
      storage = ''
    },
  })
  const owner: PinScope = { projectId: 'test', current: () => alive }
  const handle = { id: 'unit' }
  const pose = { position: { x: 2, y: 1, z: -3 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
  const runtime = {
    onFrame: () => {},
    usable: true,
    supportsPersistence: true,
    createAnchor: async () => handle,
    anchorDisplacement: () => null,
    rebase: () => {},
    onMoved: () => () => {},
    onLost: () => () => {},
    onReturned: () => () => {},
    onExpired: () => () => {},
    persistentIdOf: () => null,
    persistentAnchorIds: () => null,
    release: () => {
      released++
    },
    dispose: () => {},
    anchorPose: () => (tracking ? pose : null),
    restorePersistentAnchor: async (): Promise<RestoreResult> => ({ status: 'restored', handle }),
    requestPersistentHandle: async (): Promise<string | null> => {
      requested++
      return 'handle-1'
    },
    deletePersistentAnchor: async () => {
      removed++
      return true
    },
  }
  const session = {
    visibilityState: 'visible',
    end: async () => {
      ended++
    },
  } as unknown as XRSession
  const viewer = {
    emulatedPosition: false,
    transform: { position: pose.position, orientation: pose.rotation },
  }
  const frame = { getViewerPose: () => viewer } as unknown as XRFrame
  const make = (intent: 'place' | 'save' | 'restore') => {
    const pin = createPin(
      intent,
      owner,
      () => {},
      store,
      () => runtime,
    )
    pin.start(session)
    return { pin, step: () => pin.frame(frame, {} as XRReferenceSpace, performance.now()) }
  }
  return {
    make,
    store,
    owner,
    runtime,
    viewer,
    pose,
    lose: () => (tracking = false),
    find: () => (tracking = true),
    signout: () => (alive = false),
    stats: () => ({ ended, requested, removed, released }),
  }
}

test('a pin belongs to the exact models, fit and active profile even when file order changes', async () => {
  let marker: string | null = null
  const one = { moving: { digest: 'A' }, reference: { digest: 'B' }, transform: [1] } as Pair
  const two = { ...one, moving: { digest: 'C' } } as Pair
  const read = (...pairs: Pair[]) => pinScope(pairs, { getItem: () => marker })
  const local = await read(one, two)
  assert.ok(local)
  assert.equal(local.projectId, (await read(two, one))?.projectId)
  assert.notEqual(local.projectId, (await read(one))?.projectId)
  assert.notEqual(local.projectId, (await read(one, { ...two, transform: [2] }))?.projectId)
  marker = 'hub:' + crypto.randomUUID()
  assert.equal(local.current(), false)
  assert.notEqual(local.projectId, (await read(one, two))?.projectId)
  marker = '1'
  assert.equal(await read(one, two), null)
  assert.equal(
    await pinScope([one], {
      getItem() {
        throw Error('blocked')
      },
    }),
    null,
  )
})

test('session-only preview uses the gaze direction and never requests persistence', async () => {
  const f = fixture(),
    { pin, step } = f.make('place')
  assert.deepEqual(step()?.position, { x: 2, y: 0.88, z: -4.35 })
  assert.equal(pin.select(), false)
  await turn()
  assert.deepEqual(step(), f.pose)
  assert.equal(pin.select(), true)
  assert.equal(f.stats().requested, 0)
  assert.equal(f.store.list().length, 0)
})

test('tracking is required to save and to switch, and restoration hides during tracking loss', async () => {
  const f = fixture(),
    first = f.make('save')
  first.step()
  first.pin.select()
  await turn()
  f.lose()
  assert.equal(first.step(), null)
  assert.equal(f.stats().requested, 0)
  f.find()
  first.step()
  await turn()
  assert.equal(savedPin(f.owner, f.store)?.uuid, 'handle-1')
  first.pin.dispose()
  const next = f.make('restore')
  await turn()
  assert.deepEqual(next.step(), f.pose)
  f.lose()
  assert.equal(next.step(), null)
  assert.equal(next.pin.select(), false)
  f.find()
  assert.deepEqual(next.step(), f.pose)
  f.viewer.emulatedPosition = true
  assert.equal(next.step(), null)
  f.signout()
  assert.equal(next.step(), null)
  assert.equal(f.stats().ended, 1)
  assert.equal(savedPin(f.owner, f.store), undefined)
})
test('an account boundary during a save discards the late runtime handle', async () => {
  const f = fixture(),
    { pin, step } = f.make('save')
  step()
  pin.select()
  await turn()
  step()
  f.signout()
  await turn()
  assert.equal(f.stats().removed, 1)
  assert.equal(f.store.list().length, 0)
})
test('a persistence refusal retains only session tracking', async () => {
  const f = fixture(),
    { pin, step } = f.make('save')
  f.runtime.requestPersistentHandle = async () => null
  step()
  pin.select()
  await turn()
  step()
  await turn()
  assert.match(pin.caption(), /session only/)
  assert.deepEqual(step(), f.pose)
  assert.equal(f.store.list().length, 0)
})
test('a handle already owned elsewhere cannot be overwritten or deleted', async () => {
  const f = fixture(),
    { pin, step } = f.make('save')
  f.store.save({ uuid: 'handle-1', projectId: 'other', role: 'other', savedAtMs: 100 })
  step()
  pin.select()
  await turn()
  step()
  await turn()
  assert.equal(f.store.list()[0].projectId, 'other')
  assert.equal(f.stats().removed, 0)
  assert.equal(savedPin(f.owner, f.store), undefined)
})

function withPin() {
  const f = fixture()
  const row = { uuid: 'saved', projectId: f.owner.projectId, role: 'comparison-miniature-v1', savedAtMs: 1 }
  f.store.save(row)
  const replacement = { ...row, savedAtMs: 2 }
  return { ...f, row, replacement }
}

test('restore never adopts a link replaced while the headset or the runtime is starting', async () => {
  const f = withPin()
  let calls = 0
  f.runtime.restorePersistentAnchor = async () => {
    calls++
    return { status: 'restored', handle: { id: 'late' } }
  }
  const pin = createPin(
    'restore',
    f.owner,
    () => {},
    f.store,
    () => f.runtime,
  )
  f.store.save(f.replacement)
  pin.start({} as XRSession)
  assert.equal(calls, 0)
  const pending = f.make('restore')
  f.store.save(f.row)
  await turn()
  assert.equal(calls, 1)
  assert.equal(pending.step(), null)
  assert.equal(f.stats().released, 1)
  assert.deepEqual(f.store.list(), [f.row])
})

test('removing a saved pin hides the active miniature, blocks select and releases the handle once', async () => {
  const f = withPin()
  const live = f.make('restore')
  await turn()
  assert.deepEqual(live.step(), f.pose)
  f.store.remove(f.row.uuid)
  assert.equal(live.pin.select(), false)
  assert.equal(live.step(), null)
  assert.match(live.pin.caption(), /changed/)
  live.pin.dispose()
  assert.equal(f.stats().released, 1)
})

test('an explicit refusal expires only the selected old pin after the grace count', async () => {
  const f = withPin()
  const sibling = { ...f.row, uuid: 'sibling', projectId: 'another' }
  f.store.save(sibling)
  f.store.save({ ...f.row, refusals: ANCHOR_FORGET_AFTER_REFUSALS - 1 })
  f.runtime.restorePersistentAnchor = async () => ({ status: 'no-answer' })
  f.make('restore')
  await turn()
  assert.equal(savedPin(f.owner, f.store)?.refusals, ANCHOR_FORGET_AFTER_REFUSALS - 1)
  f.runtime.restorePersistentAnchor = async () => ({ status: 'refused' })
  const next = f.make('restore')
  await turn()
  assert.match(next.pin.caption(), /expired/)
  assert.deepEqual(f.store.list(), [sibling])
  assert.equal(f.stats().removed, 0)
})

test('a late refusal cannot change a replacement pin or write after sign-out', async () => {
  for (const logout of [false, true]) {
    const f = withPin()
    f.runtime.restorePersistentAnchor = async () => ({ status: 'refused' })
    f.make('restore')
    if (logout) f.signout()
    else f.store.save(f.replacement)
    await turn()
    assert.deepEqual(f.store.list(), [logout ? f.row : f.replacement])
  }
})

test('confirmation, headset entry and runtime deletion must refer to the same pin', async () => {
  for (const replace of ['before', 'permission', 'runtime', 'never']) {
    const f = withPin()
    let sessions = 0,
      deletes = 0,
      ends = 0
    const xr = {
      requestSession: async () => {
        sessions++
        if (replace === 'permission') f.store.save(f.replacement)
        return {
          environmentBlendMode: 'alpha-blend',
          restorePersistentAnchor: async () => {},
          deletePersistentAnchor: async () => {
            deletes++
            if (replace === 'runtime') f.store.save(f.replacement)
          },
          end: async () => {
            ends++
          },
        } as unknown as XRSession
      },
    }
    if (replace === 'before') f.store.save(f.replacement)
    assert.equal(await forgetPin(f.owner, f.row, f.store, xr), replace === 'never')
    assert.equal(sessions, replace === 'before' ? 0 : 1)
    assert.equal(ends, sessions)
    assert.equal(deletes, replace === 'runtime' || replace === 'never' ? 1 : 0)
    assert.deepEqual(f.store.list(), replace === 'never' ? [] : [f.replacement])
  }
})
