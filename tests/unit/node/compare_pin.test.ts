import { strict as assert } from 'node:assert'
import test from 'node:test'
import { createPin, pinScope, savedPin, type PinScope } from '../../../src/viewer/proposal/compare-pin.ts'
import { createPersistentAnchorStore } from '../../../src/ar/anchors.ts'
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
    release: () => {},
    dispose: () => {},
    anchorPose: () => (tracking ? pose : null),
    restorePersistentAnchor: async () => ({ status: 'restored' as const, handle }),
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
    stats: () => ({ ended, requested, removed }),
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
