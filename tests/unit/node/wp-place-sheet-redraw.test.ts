/**
 * When the Place picker redraws itself (src/project/place-sheet-redraw.ts). Its render() rebuilds the sheet, so a redraw
 * that lands while the person is in the new-Place form, the nearby list or the new-Area form closes it and loses what
 * they typed. The GPS redraw was held while they were busy. The redraw for frames that reached the server was not, so
 * an upload finishing under a person typing a new Place closed the form.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-place-sheet-redraw.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { redrawGate } from '../../../src/project/place-sheet-redraw.ts'

/** A sheet whose busy and shown states the test sets. It records each draw as whether it reused the list. */
function sheet() {
  const state = { busy: false, shown: true }
  const draws: boolean[] = []
  const gate = redrawGate({
    busy: () => state.busy,
    shown: () => state.shown,
    draw: (reuseList) => {
      draws.push(reuseList)
      gate.drawn()
    },
  })
  return { state, draws, gate }
}

test('a redraw with nothing open draws at once, reusing the list only when asked to', () => {
  const { draws, gate } = sheet()
  assert.equal(gate.request(true), true)
  assert.equal(gate.request(false), true)
  assert.deepEqual(draws, [true, false])
  assert.equal(gate.held(), null)
})

test('frames reaching the server while a form is open: no draw until the form closes, then a fresh list', () => {
  const { state, draws, gate } = sheet()
  state.busy = true
  assert.equal(gate.request(false), false)
  assert.deepEqual(draws, [])
  assert.equal(gate.held(), 'fetch')
  gate.release()
  assert.deepEqual(draws, [], 'still in the form: nothing is drawn')
  state.busy = false
  gate.release()
  assert.deepEqual(draws, [false])
  assert.equal(gate.held(), null)
  gate.release()
  assert.deepEqual(draws, [false], 'a held redraw runs once')
})

test('a GPS answer while a form is open is held as a redraw of the list already fetched', () => {
  const { state, draws, gate } = sheet()
  state.busy = true
  assert.equal(gate.request(true), false)
  assert.equal(gate.held(), 'reuse')
  state.busy = false
  gate.release()
  assert.deepEqual(draws, [true])
})

test('a GPS answer and an upload both held: the list is read again, whichever came first', () => {
  for (const order of [[true, false], [false, true]]) {
    const { state, draws, gate } = sheet()
    state.busy = true
    for (const reuseList of order) gate.request(reuseList)
    assert.equal(gate.held(), 'fetch')
    state.busy = false
    gate.release()
    assert.deepEqual(draws, [false])
  }
})

test('a form opened while a redraw was reading the list: the redraw is held again, not drawn over the form', () => {
  const { state, draws, gate } = sheet()
  assert.equal(gate.request(false), true)
  assert.deepEqual(draws, [false])
  // render() is still waiting on GET /projects when the person taps New place.
  state.busy = true
  assert.equal(gate.proceed(true), false)
  assert.equal(gate.held(), 'reuse')
  state.busy = false
  gate.release()
  assert.deepEqual(draws, [false, true])
  assert.equal(gate.proceed(true), true, 'nothing open: the redraw goes ahead')
})

test('a held upload redraw is not dropped by a GPS redraw that comes once nothing is open', () => {
  const { state, draws, gate } = sheet()
  state.busy = true
  gate.request(false)
  // The form went with a rebuild of the sheet, not its Close button, so nothing released the redraw.
  state.busy = false
  assert.equal(gate.request(true), true)
  assert.deepEqual(draws, [false], 'the list is read again, not reused from before the upload')
  assert.equal(gate.held(), null)
})

test('a held redraw waits while the sheet is hidden; a draw made meanwhile drops it', () => {
  const { state, draws, gate } = sheet()
  state.busy = true
  gate.request(false)
  state.busy = false
  state.shown = false
  gate.release()
  assert.deepEqual(draws, [])
  // The next open draws the sheet itself, which covers what was held.
  state.shown = true
  gate.drawn()
  gate.release()
  assert.deepEqual(draws, [])
})
