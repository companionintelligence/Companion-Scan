import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { DetectionStore } from '../../../src/scene/store.ts'
import { HomeVault, type SealedHome } from '../../../src/scene/home-vault.ts'
import { fakeScanIdb } from './support/fake-scan-idb.ts'

const image = new Blob(['synthetic photo'], { type: 'image/jpeg' })
const frame = {
  captureIndex: 1,
  timestamp: 12,
  blob: image,
  pose: { position: { x: 2, y: 1.5, z: -3 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
  checkpoint: { wholeHome: true, room: 2, epoch: 4 },
}
function setup(t: TestContext) {
  const idb = fakeScanIdb()
  Object.defineProperty(globalThis, 'indexedDB', { value: idb.factory, configurable: true, writable: true })
  t.after(() => Reflect.deleteProperty(globalThis, 'indexedDB'))
  let allowed = true
  async function reopen() {
    const s = new DetectionStore()
    s.guardHistory(
      async () => {},
      () => true,
      () => true,
      () => allowed,
    )
    await s.open()
    return s
  }
  return {
    idb,
    reopen,
    allow(value: boolean) {
      allowed = value
    },
    rows: () => idb.rows('captures') as unknown as SealedHome[],
  }
}

test('the private envelope survives status updates, reload and discard, without a plaintext pose or photo', async (t) => {
  const db = setup(t)
  const store = await db.reopen()
  const id = store.sessionId
  store.startArRun('synthetic')
  const c = await store.putCapture(frame)
  assert.ok(c)
  assert.ok(await store.saveSnapshot())
  const [first] = db.rows()
  const seal = first.homeSeal
  assert.equal(seal.key.extractable, false)
  assert.equal(seal.key.algorithm.name, 'AES-GCM')
  assert.deepEqual(Object.keys(first).sort(), [
    'arRunId',
    'captureId',
    'captureIndex',
    'homeSeal',
    'sessionId',
  ])
  await store.attachDetections(c.captureId, ['synthetic-coordinate'])
  const [updated] = db.rows()
  assert.notDeepEqual(updated.homeSeal.iv, seal.iv)
  assert.ok(!JSON.stringify(updated).includes('synthetic-coordinate'))
  const vault = new HomeVault()
  for (const change of [
    { sessionId: 'local-other' },
    { captureId: 'another' },
    { captureIndex: 2 },
    { arRunId: 'other' },
  ]) {
    await assert.rejects(vault.open({ ...updated, ...change }))
  }
  const again = await db.reopen()
  await again.resumeLatestSession()
  const [restored] = again.localRoomPhotos(id)
  assert.deepEqual(restored.pose, frame.pose)
  assert.deepEqual(restored.checkpoint, frame.checkpoint)
  assert.equal(await restored.blob?.text(), 'synthetic photo')
  assert.equal(restored.status, 'inferred')
  assert.equal(await again.adoptServerSession('sess-other'), false)
  db.allow(false)
  assert.equal(again.getCapture(c.captureId), undefined)
  assert.equal(again.captures.size, 0)
  assert.equal(await again.standaloneRoom(id), false)
  const signed = await db.reopen()
  db.allow(true)
  assert.equal(signed.getCapture(c.captureId), undefined)
  assert.ok(await again.discardFrame(c.captureId, 'budget'))
  const [dropped] = db.rows()
  // Prove that a rewrite after restart uses the same session key.
  assert.equal(
    (await vault.open({ ...dropped, homeSeal: { ...dropped.homeSeal, key: seal.key } })).blob,
    null,
  )
  const after = await db.reopen()
  assert.equal(after.getCapture(c.captureId)?.frameDropped, 'budget')
  assert.deepEqual(after.localRoomPhotos(id), [])
  await after.deleteSession(id)
  assert.deepEqual(db.rows(), [])
})

test('a failed CryptoKey clone never falls back to an ordinary Blob or byte copy', async (t) => {
  const db = setup(t)
  const store = await db.reopen()
  let attempts = 0
  db.idb.beforePut = (name, row) => {
    if (name !== 'captures') return
    if (row.homeSeal) {
      attempts++
      throw new DOMException('synthetic clone failure', 'DataCloneError')
    }
  }
  const c = await store.putCapture({ ...frame, checkpoint: undefined, privateHome: true })
  assert.ok(c)
  assert.equal(store.hasUnsavedPhotos, true)
  assert.equal(attempts, 1)
  assert.deepEqual(db.rows(), [])
  db.idb.beforePut = undefined
  await store.markCaptureFailed(c.captureId, 'offline')
  assert.equal(store.hasUnsavedPhotos, false)
  assert.ok(db.rows()[0].homeSeal)
})

test('bad envelopes cannot masquerade as legacy rows or destroy valid older captures', async (t) => {
  const db = setup(t)
  const store = await db.reopen()
  store.startArRun('synthetic')
  await store.saveSnapshot()
  db.idb.beforePut = (name, row) => {
    if (name !== 'captures') return
    if (row.captureIndex === 1) Object.assign(row, frame, { homeSeal: null })
    if (row.captureIndex === 2) row.checkpoint = frame.checkpoint // previous plaintext format
  }
  const a = await store.putCapture(frame)
  const b = await store.putCapture({ ...frame, captureIndex: 2, checkpoint: undefined })
  assert.ok(a && b)
  db.idb.beforePut = undefined
  const again = await db.reopen()
  await again.resumeLatestSession()
  assert.equal(again.getCapture(a.captureId), undefined)
  assert.equal(await again.getCapture(b.captureId)?.blob?.text(), 'synthetic photo')
  assert.equal(await again.putCapture(frame), false)
  assert.deepEqual(
    db.rows().map((r) => r.homeSeal),
    [null, undefined],
  )
  db.allow(false)
  assert.equal(again.getCapture(b.captureId), undefined)
})

test('revocation during encryption cancels the write, and a session destination blocks restore', async (t) => {
  const db = setup(t)
  const store = await db.reopen()
  store.startArRun('synthetic')
  const saving = store.putCapture(frame)
  db.allow(false)
  assert.equal(await saving, false)
  assert.deepEqual(db.rows(), [])
  db.allow(true)
  db.idb.beforePut = (name, row) => {
    if (name === 'sessions') row.destination = { server: 'https://invalid.test', subject: 'another' }
  }
  const c = await store.putCapture(frame)
  assert.ok(c)
  await store.saveSnapshot()
  const again = await db.reopen()
  assert.equal(again.getCapture(c.captureId), undefined)
  assert.equal(await again.standaloneRoom(c.sessionId), false)
  assert.ok(db.rows()[0].homeSeal)
})
