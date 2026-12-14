/**
 * The words for what a scan holds (src/ui/scan-summary.ts): the status line while walking, the Stop question, and the
 * card after it.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-scan-summary.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { framesLine, rememberSavedScan, showSavedScanCard, tallyLine, unreadLine } from '../../../src/ui/scan-summary.ts'
import { FakeWindow } from './support/fake-event-dom.ts'

test('the line counts photos and objects, or photos still being read while any wait', () => {
  assert.equal(tallyLine({ photos: 1, objects: 4, frames: 0 }), '1 photo · 4 objects')
  assert.equal(tallyLine({ photos: 12, objects: 8, frames: 0, unread: 3 }), '12 photos · 3 being read')
  assert.equal(tallyLine({ photos: 12, objects: 8, frames: 0, unread: 0 }), '12 photos · 8 objects')
})

test('the walking line fits the status row on one line', () => {
  // mock-scanner-startup-budget holds the steady status to 28 characters.
  assert.ok(tallyLine({ photos: 999, objects: 999, frames: 0, unread: 6 }).length <= 28)
  assert.ok(tallyLine({ photos: 999, objects: 999, frames: 0 }).length <= 28)
})

test('the Stop question says what is unread and whether camera frames went', () => {
  assert.equal(unreadLine(1), '1 photo still being identified.')
  assert.equal(unreadLine(3), '3 photos still being identified.')
  assert.match(framesLine({ photos: 2, objects: 0, frames: 19 }), /^19 camera frames sent/)
  assert.match(framesLine({ photos: 2, objects: 0, frames: 0 }), /turn on Stream under More/)
})

test('camera frames still waiting are said to be deleted if the app is closed first, on the question and on the card', (t) => {
  const one = '1 camera frame still waiting to be sent. It is deleted, unsent, if you close the app first.'
  const three = '3 camera frames still waiting to be sent. They are deleted, unsent, if you close the app first.'
  assert.equal(framesLine({ photos: 2, objects: 0, frames: 0, waiting: 1 }), one)
  assert.equal(framesLine({ photos: 2, objects: 0, frames: 19, waiting: 3 }), `19 camera frames sent to your server. ${three}`)

  const kept = new Map<string, string>()
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) }
  const before = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  Object.defineProperty(globalThis, 'sessionStorage', { value: storage, configurable: true, writable: true })
  t.after(() => {
    if (before) Object.defineProperty(globalThis, 'sessionStorage', before)
    else delete (globalThis as { sessionStorage?: unknown }).sessionStorage
  })
  const { document } = new FakeWindow()
  const paths = document.createElement('div')
  paths.id = 'start-paths'
  document.body.append(paths)
  rememberSavedScan({ photos: 2, objects: 1, frames: 0, waiting: 3, where: 'queued', signIn: true })
  assert.ok(showSavedScanCard(() => {}, () => {}, document as unknown as Document))
  const card = document.getElementById('saved-scan-card')!
  assert.equal(card.findAll((element) => element.tagName === 'P')[0]!.textContent, `2 photos · 1 object. Sign in to send it to your server. ${three}`)
})
