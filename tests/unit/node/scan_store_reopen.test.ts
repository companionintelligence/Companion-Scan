/**
 * The scan store (src/scene/store.ts) after the browser closed its database under it.
 *
 * A browser closes a page's connection itself when the storage under it fails. DevTools' Delete database does too.
 * The store kept the closed connection, so every later photo failed with "The database connection is closing" and Save
 * room said the server didn't take the scan, until a reload lost the walk. It now opens the database again at the next
 * read or write, as the Places store does (src/project/project-store.ts). While that fails it says it lost its
 * database, so the finish sheet names the phone's storage instead of the server.
 *
 * Opens the store against the small in-memory IndexedDB in ./support/fake-scan-idb.ts.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/scan_store_reopen.test.ts
 */
import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DetectionStore } from '../../../src/scene/store.ts'
import type { StoredDetection } from '../../../src/scene/store.ts'
import type { WorldDetection } from '../../../src/spatial/resolver.ts'
import type { CaptureResult } from '../../../src/capture/capture.ts'
import { fakeScanIdb, type FakeScanIdb } from './support/fake-scan-idb.ts'

let idb: FakeScanIdb

beforeEach(() => {
  idb = fakeScanIdb()
  Object.defineProperty(globalThis, 'indexedDB', { value: idb.factory, configurable: true, writable: true })
})

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'indexedDB')
})

async function walking(): Promise<DetectionStore> {
  const store = new DetectionStore()
  await store.open()
  store.startArRun('run-a')
  const [key, sofa] = placed('sofa', 0)
  await store.upsert(new Map([[key, sofa]]), new Map())
  await store.putCapture({ captureIndex: 1, timestamp: 1, pose: pose(), blob: frame() })
  return store
}

function placed(label: string, x: number): [string, WorldDetection] {
  return [`${label}:${x.toFixed(1)},0.0,0.0`, {
    label,
    confidence: 0.9,
    description: `a ${label}`,
    bbox: [0, 0, 1, 1],
    worldPos: { x, y: 0, z: 0 },
    worldRot: { x: 0, y: 0, z: 0, w: 1 },
    captureTimestamp: 1_000,
  } as unknown as WorldDetection]
}

const pose = (): CaptureResult['pose'] => ({ position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } })
const frame = (): Blob => new Blob([new Uint8Array(8)], { type: 'image/jpeg' })

type SessionRow = { sessionId: string; detections: Array<[string, StoredDetection]> }
const sessionRows = (): SessionRow[] => idb.rows('sessions') as unknown as SessionRow[]
const labelsOnDisk = (sessionId: string): string[] =>
  (sessionRows().find((row) => row.sessionId === sessionId)?.detections ?? []).map(([, det]) => det.label).sort()
const capturesOnDisk = (): number => idb.rows('captures').length

test('a connection the browser closed is opened again at the next write, so the photos and the save are kept', async () => {
  const store = await walking()
  idb.lose()
  const [key, lamp] = placed('lamp', 1)
  await store.upsert(new Map([[key, lamp]]), new Map())
  await store.putCapture({ captureIndex: 2, timestamp: 2, pose: pose(), blob: frame() })
  assert.equal(await store.saveSnapshot(), true)
  assert.deepEqual(labelsOnDisk(store.sessionId), ['lamp', 'sofa'])
  assert.equal(capturesOnDisk(), 2)
  assert.equal(store.lostDatabase, false)
})

test('a database deleted under the store is made again and the scan written into it, not taken for an erase', async () => {
  const store = await walking()
  const session = store.sessionId
  idb.lose({ deleted: true })
  const [key, lamp] = placed('lamp', 1)
  await store.upsert(new Map([[key, lamp]]), new Map())
  assert.equal(store.sessionId, session, 'the walk goes on under its own id')
  assert.equal(store.detections.size, 2, 'nothing of the walk is dropped')
  assert.deepEqual(labelsOnDisk(session), ['lamp', 'sofa'], 'the record is written again, whole')
  assert.equal(await store.saveSnapshot(), true)
})

test('a save fails while the database will not open again, the store says it lost it and a later write tries again', async () => {
  const store = await walking()
  idb.lose()
  idb.refuseOpens = true
  const [key, lamp] = placed('lamp', 1)
  await assert.rejects(store.upsert(new Map([[key, lamp]]), new Map()), { name: 'InvalidStateError' })
  await assert.rejects(store.saveSnapshot(), { name: 'InvalidStateError' })
  assert.equal(store.lostDatabase, true)
  assert.equal(store.detections.size, 2, 'the walk is whole in memory')
  const capture = await store.putCapture({ captureIndex: 2, timestamp: 2, pose: pose(), blob: frame() })
  assert.ok(capture, 'a photo stays in memory, as one whose write failed does')
  // The storage works again: the next write opens the database and keeps all of it.
  idb.refuseOpens = false
  assert.equal(await store.saveSnapshot(), true)
  assert.equal(store.lostDatabase, false)
  assert.deepEqual(labelsOnDisk(store.sessionId), ['lamp', 'sofa'])
})

test('a save that failed because the scan store lost its database says the phone\'s storage, not the server', () => {
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  assert.match(main, /await showOutcome\(ended, outcome, outcome === 'failed' && store\.lostDatabase \? 'storage' : undefined\)/)
  const sheet = readFileSync(new URL('../../../src/ui/fp/finish-sheet.ts', import.meta.url), 'utf8')
  assert.match(sheet, /ending\.failure === 'storage' \? 'Could not save on this device'/)
})
