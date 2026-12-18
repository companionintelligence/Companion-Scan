/**
 * The words for what a walk holds and what its save leaves for the page that loads after it (src/ui/scan-summary.ts):
 * the status line while walking, the room to open and the toast over it.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-scan-summary.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { rememberSavedScan, savedNews, takeSavedScan, tallyLine, type SavedScan } from '../../../src/ui/scan-summary.ts'
import { LAST_SAVED_SCAN_KEY } from '../../../src/shared/storage-keys.ts'

const saved = (over: Partial<SavedScan> = {}): SavedScan => ({
  where: 'uploaded', projectId: 'home', areaId: 'living', name: 'Living room', held: 0, ...over,
})

test('the line counts photos and objects, or photos still being read while any wait', () => {
  assert.equal(tallyLine({ photos: 1, objects: 4 }), '1 photo · 4 objects')
  assert.equal(tallyLine({ photos: 12, objects: 8, unread: 3 }), '12 photos · 3 being read')
  assert.equal(tallyLine({ photos: 12, objects: 8, unread: 0 }), '12 photos · 8 objects')
})

test('the walking line fits the status row on one line', () => {
  // mock-scanner-startup-budget holds the steady status to 28 characters.
  assert.ok(tallyLine({ photos: 999, objects: 999, unread: 6 }).length <= 28)
  assert.ok(tallyLine({ photos: 999, objects: 999 }).length <= 28)
})

test('A17c: a scan the server has says its room was saved; one kept on this phone says nothing the sheet has said', () => {
  assert.deepEqual(savedNews(saved()), { message: 'Living room saved', kind: 'ok' })
  assert.equal(savedNews(saved({ where: 'queued' })), null)
})

test('photos for 3D still on this phone are said to be deleted if the app is closed first, saved or not', () => {
  assert.deepEqual(savedNews(saved({ held: 3 })), {
    message: 'Living room saved. 3 photos for 3D are waiting to send. They\'re deleted if you close the app first.',
    kind: 'warn',
  })
  assert.deepEqual(savedNews(saved({ where: 'queued', held: 1 })), {
    message: '1 photo for 3D is waiting to send. It\'s deleted if you close the app first.',
    kind: 'warn',
  })
})

test('what a save leaves is read once and what an older app left is not read at all', (t) => {
  const kept = new Map<string, string>()
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) }
  const before = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  Object.defineProperty(globalThis, 'sessionStorage', { value: storage, configurable: true, writable: true })
  t.after(() => {
    if (before) Object.defineProperty(globalThis, 'sessionStorage', before)
    else delete (globalThis as { sessionStorage?: unknown }).sessionStorage
  })
  assert.equal(takeSavedScan(), null)
  rememberSavedScan(saved({ areaId: null }))
  assert.deepEqual(takeSavedScan(), saved({ areaId: null }))
  assert.equal(takeSavedScan(), null, 'a reload says nothing')

  kept.set(LAST_SAVED_SCAN_KEY, JSON.stringify({ photos: 2, objects: 1, frames: 0, where: 'kept', model: 'a.glb' }))
  assert.equal(takeSavedScan(), null)
  assert.equal(kept.size, 0)
})

// Node cannot load the scanner's boot code, so its source is read here; mock-footprint-finish.spec.ts runs it.
test('the scanner hands the saved room and its toast to Home and the sheet names a room only when one opens', () => {
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  assert.match(main, /const saved = takeSavedScan\(\)/)
  assert.match(main, /savedNews: saved \? savedNews\(saved\) : null/)
  assert.match(main, /const roomToOpen = \(end: WalkEnd\): string => \(end\.areaId \? end\.name : ''\)/)
  assert.equal(main.match(/kind: '(?:kept-model|offline)', name: roomToOpen\(end\)/g)?.length, 3)
})

test('a completed save still warns about photos that failed recognition', () => {
  assert.deepEqual(savedNews(saved({ unlabelled: 1 })), {
    kind: 'warn', message: 'Living room saved. Couldn’t identify objects in 1 photo.',
  })
})

test('a room upload does not imply a confirmed sync point', () => {
  assert.deepEqual(savedNews(saved({ standalone: true })), { message: 'Living room saved without a sync point', kind: 'ok' })
  assert.equal(savedNews(saved({ where: 'queued', standalone: true })), null)
  assert.deepEqual(savedNews(saved({ syncPointStatus: 'saved' })), { message: 'Living room saved with sync point', kind: 'ok' })
  assert.equal(savedNews(saved({ syncPointStatus: 'rejected' }))?.kind, 'warn')
  assert.match(savedNews(saved({ syncPointStatus: 'rejected' }))!.message, /Living room saved.*could not use the sync point/)
  assert.match(savedNews(saved({ syncPointStatus: 'unconfirmed' }))!.message, /Living room saved.*did not confirm/)
  assert.equal(savedNews(saved({ where: 'queued', syncPointStatus: 'saved' })), null)
})
