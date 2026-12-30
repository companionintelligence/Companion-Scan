/**
 * The scan store (src/scene/store.ts) after the browser closed its database under it.
 *
 * A browser closes a page's connection itself when the storage under it fails. DevTools' Delete database does too.
 * The store kept the closed connection, so every later photo failed with "The database connection is closing" and Save
 * room said the server didn't take the scan, until a reload lost the walk. It now opens the database again at the next
 * read or write, as the Places store does (src/project/project-store.ts). From the close until a save is written to it
 * again it says it lost its database, so autosave says the walk isn't kept on the phone.
 *
 * Opens the store against the small in-memory IndexedDB in ./support/fake-scan-idb.ts.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/scan_store_reopen.test.ts
 */
import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { DetectionStore, loadTripodCapture } from '../../../src/scene/store.ts'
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

const mainSource = (): string => readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')

/** A top-level async function of src/main.ts, as plain JavaScript to call here. */
function mainFunction<T>(name: string): T {
  const main = mainSource()
  const from = main.indexOf(`\nasync function ${name}(`)
  assert.notEqual(from, -1, `main.ts declares ${name}`)
  const source = stripTypeScriptTypes(main.slice(from + 1, main.indexOf('\n}\n', from) + 3))
  return new Function(`${source}\nreturn ${name}`)() as T
}

/** Wait a few turns for writes nothing awaits, until `done` holds or the turns run out. */
async function eventually(done: () => boolean, turns = 100): Promise<void> {
  for (let turn = 0; turn < turns && !done(); turn++) await new Promise((resolve) => setTimeout(resolve, 5))
}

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

for (const reopenFirst of [false, true]) {
  test(`closing during Blob fallback keeps the photo (replay ${reopenFirst ? 'before' : 'after'} conversion)`, async () => {
    const store = await walking()
    const owner = store.sessionId
    const photo = new Blob(['second photo'], { type: 'image/jpeg' })
    const reading = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const read = photo.arrayBuffer.bind(photo)
    photo.arrayBuffer = async () => {
      reading.resolve()
      await release.promise
      return read()
    }
    idb.beforePut = (_, row) => {
      if (row['blob'] === photo) throw new DOMException('Blob refused', 'DataCloneError')
    }
    const saving = store.putCapture({ captureIndex: 2, timestamp: 2, pose: pose(), blob: photo })
    await reading.promise
    idb.lose()
    if (reopenFirst) {
      delete idb.beforePut
      assert.equal(await store.saveSnapshot(), true)
      await eventually(() => capturesOnDisk() === 2 && !store.hasUnsavedPhotos)
      assert.equal(capturesOnDisk(), 2)
    }
    release.resolve()
    const row = await saving
    assert.ok(row)
    assert.equal(store.getCapture(row.captureId)?.blob, photo)
    assert.equal(store.hasUnsavedPhotos, !reopenFirst)
    if (!reopenFirst) assert.equal(await store.saveSnapshot(), true)
    await eventually(() => !store.hasUnsavedPhotos)
    assert.equal(store.hasUnsavedPhotos, false)
    const reader = new DetectionStore()
    await reader.open()
    const saved = reader.getCapture(row.captureId)
    assert.equal(saved?.sessionId, owner)
    assert.equal(await saved?.blob?.text(), 'second photo')
  })
}

test('adoption without storage preserves the memory-only photo warning', async () => {
  idb.refuseOpens = true
  const store = await walking()
  assert.equal(store.hasUnsavedPhotos, true)
  assert.equal(await store.adoptServerSession('sess-offline'), true)
  assert.equal(store.hasUnsavedPhotos, true)
})

test('a synchronous refusal on the second move rolls back every photo and its storage warning', async () => {
  const store = await walking()
  const owner = store.sessionId
  idb.beforePut = (name, row) => {
    if (name === 'captures' && row['captureIndex'] === 2) throw new DOMException('Storage full', 'QuotaExceededError')
  }
  assert.ok(await store.putCapture({ captureIndex: 2, timestamp: 2, pose: pose(), blob: frame() }))
  assert.equal(store.hasUnsavedPhotos, true)
  assert.equal(await store.adoptServerSession('sess-refused'), false)
  assert.equal(store.sessionId, owner)
  assert.deepEqual(idb.rows('captures').map(row => row['sessionId']), [owner])
  assert.equal(store.hasUnsavedPhotos, true)
  delete idb.beforePut
  assert.equal(await store.adoptServerSession('sess-retry'), true)
  assert.deepEqual(idb.rows('captures').map(row => row['sessionId']), ['sess-retry', 'sess-retry'])
  assert.equal(store.hasUnsavedPhotos, false)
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

test('a deleted database another opener made again first is still taken for a new one, so the walk is kept', async () => {
  const store = await walking()
  const session = store.sessionId
  idb.lose({ deleted: true })
  // The tripod helpers open the same database and make it again before the store does.
  await loadTripodCapture({ server: 'https://scan.example', subject: 'someone' })
  const [key, lamp] = placed('lamp', 1)
  assert.equal(await store.upsert(new Map([[key, lamp]]), new Map()), true)
  assert.equal(store.sessionId, session, 'not taken for an erase')
  assert.equal(store.detections.size, 2)
  assert.deepEqual(labelsOnDisk(session), ['lamp', 'sofa'])
})

// The stale tab has to recognize the erase or move from the records themselves.
async function withoutChannel(run: () => Promise<void>): Promise<void> {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'BroadcastChannel')
  Reflect.deleteProperty(globalThis, 'BroadcastChannel')
  try {
    await run()
  } finally {
    if (saved) Object.defineProperty(globalThis, 'BroadcastChannel', saved)
  }
}

for (const otherRows of [false, true]) {
  test(`a reopen never restores an erased walk or any of its photos (${otherRows ? 'other walks remain' : 'last walk'})`, () => withoutChannel(async () => {
    const stale = await walking()
    const session = stale.sessionId
    const [photo] = stale.captures.keys()
    idb.lose()
    const other = new DetectionStore()
    await other.open()
    assert.equal(await other.deleteSession(session), true)
    if (otherRows) assert.equal(await other.saveSnapshot(), true)
    assert.equal(capturesOnDisk(), 0)

    // A photo update can reopen the database before the next save checks for the session.
    assert.equal(await stale.attachDetections(photo!, []), false)
    assert.equal(await stale.saveSnapshot(), false)
    assert.equal(stale.sessionId, '')
    assert.equal(stale.captures.size, 0)
    assert.equal(capturesOnDisk(), 0)
    assert.deepEqual(sessionRows().map(row => row.sessionId), otherRows ? [other.sessionId] : [])
  }))
}

test('reopening with a save or a server move cannot revive a walk erased in another tab', () => withoutChannel(async () => {
  for (const move of [false, true]) {
    const stale = await walking()
    idb.lose()
    const other = new DetectionStore()
    await other.open()
    assert.equal(await other.deleteSession(stale.sessionId), true)
    assert.equal(await (move ? stale.adoptServerSession('sess-reopened') : stale.saveSnapshot()), false)
    assert.equal(stale.sessionId, '')
    assert.equal(capturesOnDisk(), 0)
    assert.deepEqual(sessionRows(), [])
  }
}))

test('a move made in another tab supersedes a reconnecting store before it can replay its photos', () => withoutChannel(async () => {
  const stale = await walking()
  const session = stale.sessionId
  idb.lose()
  const other = new DetectionStore()
  await other.open()
  assert.equal(await other.loadSession(session), true)
  assert.equal(await other.adoptServerSession('sess-moved'), true)
  assert.equal(await stale.saveSnapshot(), false)
  assert.equal(stale.isSuperseded, true)
  assert.deepEqual(sessionRows().map(row => row.sessionId), ['sess-moved'])
  assert.deepEqual(idb.rows('captures').map(row => row['sessionId']), ['sess-moved'])
}))

test('an erase while the reopened store is replaying photos leaves no photo behind', () => withoutChannel(async () => {
  const stale = await walking()
  for (const index of [2, 3, 4, 5]) await stale.putCapture({ captureIndex: index, timestamp: index, pose: pose(), blob: frame() })
  idb.lose()
  const other = new DetectionStore()
  await other.open()
  await stale.allSessions() // Starts the background replay.
  assert.equal(await other.deleteSession(stale.sessionId), true)
  await eventually(() => false, 12)
  assert.equal(capturesOnDisk(), 0)
  assert.deepEqual(sessionRows(), [])
}))

test('the photos of a walk whose database was deleted are written into the new one', async () => {
  const store = await walking()
  idb.lose({ deleted: true })
  assert.equal(await store.saveSnapshot(), true)
  await eventually(() => capturesOnDisk() === 1)
  assert.equal(capturesOnDisk(), 1)
})

test('photos taken or identified while the database would not open are written once it opens', async () => {
  const store = await walking()
  const [first] = [...store.captures.keys()]
  idb.lose()
  idb.refuseOpens = true
  assert.ok(await store.putCapture({ captureIndex: 2, timestamp: 2, pose: pose(), blob: frame() }))
  assert.equal(await store.attachDetections(first!, []), true)
  idb.refuseOpens = false
  assert.equal(await store.saveSnapshot(), true)
  const status = (): string[] =>
    (idb.rows('captures') as Array<{ captureIndex: number, status: string }>)
      .sort((a, b) => a.captureIndex - b.captureIndex).map((row) => `${row.captureIndex}:${row.status}`)
  await eventually(() => status().join() === '1:inferred,2:pending')
  assert.deepEqual(status(), ['1:inferred', '2:pending'])
})

test('a server session is not taken on while the database will not open again, so the scan is not split once it does', async () => {
  const store = await walking()
  const local = store.sessionId
  idb.lose()
  idb.refuseOpens = true
  assert.equal(await store.adoptServerSession('sess-11111111-2222-3333-4444-555555555555'), false)
  assert.equal(store.sessionId, local)
  idb.refuseOpens = false
  assert.equal(await store.saveSnapshot(), true)
  assert.deepEqual(sessionRows().map((row) => row.sessionId), [local], 'one record for the walk')
  const [photo] = [...store.captures.keys()]
  assert.equal(await store.attachDetections(photo!, []), true, 'the photo is still written')
})

test('on a full disk that still opens, a save after the close fails as it commits and the store says it lost its database', async () => {
  const store = await walking()
  const session = store.sessionId
  idb.fullDisk = true
  idb.lose()
  const [key, lamp] = placed('lamp', 1)
  await assert.rejects(store.upsert(new Map([[key, lamp]]), new Map()), { name: 'QuotaExceededError' })
  assert.equal(store.lostDatabase, true, 'not taken as kept on the phone')
  assert.deepEqual(labelsOnDisk(session), ['sofa'])
  // The browser closes the connection after the failed commit. Then the disk has room again.
  await eventually(() => false, 4)
  idb.fullDisk = false
  assert.equal(await store.saveSnapshot(), true)
  assert.equal(store.lostDatabase, false)
  assert.deepEqual(labelsOnDisk(session), ['lamp', 'sofa'])
})

test('a disk that fails every write and closes again is opened once for each use, not over and over', async () => {
  const store = await walking()
  for (const index of [2, 3, 4, 5]) await store.putCapture({ captureIndex: index, timestamp: index, pose: pose(), blob: frame() })
  let opens = 0
  const factory = idb.factory as { open: (...args: unknown[]) => unknown }
  const open = factory.open
  factory.open = (...args) => {
    opens++
    return open(...args)
  }
  idb.fullDisk = true
  idb.lose()
  await assert.rejects(store.saveSnapshot(), { name: 'QuotaExceededError' })
  await eventually(() => opens > 1, 20)
  assert.equal(opens, 1)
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

test('an autosave the lost database stopped says the walk is not on the phone and a failed Save room names the phone storage', () => {
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  // An autosave that fails while the database won't open ends in its catch. The line there asks the store and still says
  // the autosave failed, since nothing else says the walk didn't go up.
  const start = main.indexOf('async function runAutoSave(')
  const autosave = main.slice(start, main.indexOf('\n  arOverlay.mount(', start))
  const failed = autosave.slice(autosave.lastIndexOf('} catch (error) {'))
  assert.match(failed, /setAutosaveStatus\(store\.lostDatabase \? `Autosave failed\. \$\{onPhoneLine\('', false\)\}` : 'Autosave failed'\)/)
  // Save room sends the walk from memory when its snapshot can't be written (src/ar/reanchor-host.ts), and a scan the
  // outbox kept ends as kept. One that still fails had nowhere on the phone to go either, so with the store's database
  // lost the sheet names the phone's storage.
  const from = main.indexOf('  async function saveWalk(')
  const saveWalk = main.slice(from, main.indexOf('\n  }\n', from))
  assert.match(saveWalk, /await showOutcome\(ended, outcome, outcome === 'failed' && store\.lostDatabase \? 'storage' : undefined\)$/)
})

test('an autosave whose snapshot the lost database refused still goes on to its upload and says the walk is not on the phone', async () => {
  const keepSnapshot = mainFunction<(store: DetectionStore) => Promise<boolean>>('keepSnapshot')
  const store = await walking()
  idb.lose()
  idb.refuseOpens = true
  assert.equal(await keepSnapshot(store), false, 'the refusal is answered, not thrown')
  assert.equal(store.lostDatabase, true)
  idb.refuseOpens = false
  assert.equal(await keepSnapshot(store), true)
  assert.equal(store.lostDatabase, false)
  // runAutoSave writes the snapshot through it before the export, and both lines that say where the walk is ask it.
  const main = mainSource()
  const start = main.indexOf('async function runAutoSave(')
  const autosave = main.slice(start, main.indexOf('\n  arOverlay.mount(', start))
  assert.doesNotMatch(autosave, /await store\.saveSnapshot\(\)/, 'no rejected snapshot can end the autosave before its upload')
  const kept = autosave.indexOf('const snapshotKept = await keepSnapshot(store)')
  assert.ok(kept !== -1 && kept < autosave.indexOf('await exportToGLB('), 'the snapshot is written first, then the upload')
  assert.match(autosave, /const keptOnPhone = !store\.lostDatabase && !store\.hasUnsavedPhotos && snapshotKept\n/)
  assert.match(autosave, /const walkOnPhone = result\.keptOnDevice === true \|\| \(!store\.lostDatabase && !store\.hasUnsavedPhotos && snapshotKept\)\n/)
})

test('a removed thing whose write the lost database refused does not stop Save room: the save goes on without it', async () => {
  const commitRemovals = mainFunction<(keys: string[], remove: (key: string) => Promise<unknown>) => Promise<void>>('commitRemovals')
  const store = await walking()
  const [key, lamp] = placed('lamp', 1)
  await store.upsert(new Map([[key, lamp]]), new Map())
  const keys = [...store.detections.keys()]
  idb.lose()
  idb.refuseOpens = true
  let refused = 0
  await commitRemovals(keys, (removed) => store.removeDetection(removed).catch((error: unknown) => {
    refused++
    throw error
  }))
  assert.equal(refused, 2, 'each write was refused')
  assert.equal(store.detections.size, 0, 'each removal is made in memory, the one after a refused write too')
  idb.refuseOpens = false
  assert.equal(await store.saveSnapshot(), true)
  assert.deepEqual(labelsOnDisk(store.sessionId), [], 'and the save leaves them out')
  // Save room makes them through it, before its sheet can show the save.
  const main = mainSource()
  const settle = main.slice(main.indexOf('  async function settleRemovals('), main.indexOf('\n  }\n', main.indexOf('  async function settleRemovals(')))
  assert.match(settle, /await commitRemovals\(keys, \(key\) => store\.removeDetection\(key\)\)/)
  assert.doesNotMatch(settle, /await store\.removeDetection/)
})
