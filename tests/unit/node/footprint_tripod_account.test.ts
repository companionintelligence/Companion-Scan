import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { clearTripodCapture, deleteTripodSpot, loadTripodCapture, saveTripodCapture } from '../../../src/scene/store.ts'
import { localCaptureOwner } from '../../../src/shared/scan-destination.ts'
import { restoreTripodCapture } from '../../../src/capture/tripod-persistence.ts'
import { fakeScanIdb, type FakeScanIdb } from './support/fake-scan-idb.ts'

let idb: FakeScanIdb

beforeEach(() => {
  idb = fakeScanIdb()
  Object.defineProperty(globalThis, 'indexedDB', { value: idb.factory, configurable: true })
})

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'indexedDB')
})

const a = { server: 'https://one.example', subject: 'user-a', ignored: 'a-credential-that-must-not-be-stored' }
const b = { server: a.server, subject: 'user-b' }
const other = { server: 'https://two.example', subject: a.subject }
const open = { server: a.server, subject: null }
const otherOpen = { server: other.server, subject: null }
const owners = [a, b, other, open, otherOpen]
const meta = { id: 'meta', savedAt: 1, spotKeys: ['spot-1'], target: 3 }
const spot = (name: string) => ({ id: 'spot-1', files: [new File([name], name + '.jpg', { type: 'image/jpeg' })] })

test('a missing identity or Portal account without a verified subject never falls back to a guest draft', () => {
  assert.equal(localCaptureOwner(null, false), null)
  assert.equal(localCaptureOwner(null, true), null)
  assert.equal(localCaptureOwner(open, true), null)
  assert.equal(localCaptureOwner(open, false), open)
  assert.equal(localCaptureOwner(a, true), a)
  assert.equal(localCaptureOwner(a, false), a)
})

test('equal spot ids, server changes and a guest server cannot cross a Tripod account boundary', async () => {
  for (const [i, owner] of owners.entries()) {
    assert.equal(await loadTripodCapture(owner), null)
    assert.equal(await saveTripodCapture(owner, { ...meta, roomName: String(i) }, spot(String(i))), true)
  }
  assert.ok(!JSON.stringify(idb.rows('tripod')).includes(a.ignored))
  for (const [i, owner] of owners.entries()) {
    const draft = await loadTripodCapture(owner)
    assert.ok(draft)
    assert.deepEqual(draft.meta, { ...meta, roomName: String(i) })
    assert.deepEqual(draft.banks.map(bank => bank.id), ['spot-1'])
    assert.equal(await draft.banks[0]!.files[0]!.text(), String(i))
  }
  await deleteTripodSpot(b, 'spot-1')
  assert.deepEqual((await loadTripodCapture(b))?.banks, [])
  await clearTripodCapture(b)
  assert.equal(await loadTripodCapture(b), null)
  await clearTripodCapture(open)
  assert.equal(await loadTripodCapture(open), null)
  for (const owner of [a, other, otherOpen]) assert.equal((await loadTripodCapture(owner))?.banks.length, 1)
})

test('legacy photos remain locally recoverable and are neither claimed nor cleared by any current destination', async () => {
  const legacy = { ...meta, roomName: 'Prior draft' }
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('ci-xr-scan', 3)
    request.onsuccess = () => {
      const tx = request.result.transaction('tripod', 'readwrite')
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
      tx.objectStore('tripod').put(legacy)
      tx.objectStore('tripod').put(spot('Legacy'))
    }
  })
  for (const owner of owners) {
    assert.equal(await loadTripodCapture(owner), null)
    assert.ok(await saveTripodCapture(owner, meta, spot('New')))
    await deleteTripodSpot(owner, 'spot-1')
    await clearTripodCapture(owner)
  }
  // A trusted local recovery can still use the original version-3 records.
  const rows = idb.rows('tripod')
  assert.equal(rows.length, 2)
  const banks = rows.filter((row): row is { id: string, files: File[] } => typeof row.id === 'string' && Array.isArray(row.files))
  const restored = restoreTripodCapture(rows.find(row => row.id === 'meta'), banks)
  assert.equal(restored?.roomName, 'Prior draft')
  assert.equal(await restored?.spotFiles[0]?.[0]?.text(), 'Legacy')
})
