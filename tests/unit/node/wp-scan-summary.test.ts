/**
 * The words for what a scan holds (src/ui/scan-summary.ts): the status line while walking, the Stop question, and the
 * card after it.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-scan-summary.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { framesLine, tallyLine, unreadLine } from '../../../src/ui/scan-summary.ts'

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
