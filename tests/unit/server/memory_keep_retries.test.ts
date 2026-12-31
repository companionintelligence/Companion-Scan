/** When the scans that Companion Memory did not take are tried again (server/memory_keep_retries.ts). */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KeepRetries } from '../../../server/memory_keep_retries.ts'

/** Retries on a clock the test moves: `waits` holds the minutes of each wait that stands, by Place. */
function retries() {
  const tries: string[] = []
  const due = new Set<{ minutes: number; run: () => void }>()
  const keep = new KeepRetries((slug) => tries.push(slug), (run, ms) => {
    const wait = { minutes: ms / 60_000, run }
    due.add(wait)
    return () => due.delete(wait)
  })
  const pass = () => {
    const [next] = due
    due.delete(next!)
    next!.run()
  }
  return { keep, tries, pass, waits: () => [...due].map((wait) => wait.minutes) }
}

test('one try waits for a Place, however many of its scans failed, and each wait is twice the last, up to a day', () => {
  const { keep, tries, pass, waits } = retries()
  const waited = []
  for (let round = 0; round < 10; round++) {
    for (let scan = 0; scan < 8; scan++) keep.failed('home')
    waited.push(...waits())
    pass()
  }
  assert.deepEqual(waited, [10, 20, 40, 80, 160, 320, 640, 1280, 1440, 1440])
  assert.equal(tries.length, 10)
  keep.failed('home')
  keep.failed('cabin')
  assert.deepEqual(waits(), [1440, 10], 'each Place has a wait of its own')
})

test('once a push arrives, a scan that failed beside it is tried after ten minutes, not at the end of a long wait', () => {
  const { keep, tries, pass, waits } = retries()
  for (let round = 0; round < 5; round++) {
    keep.failed('home')
    if (round < 4) pass()
  }
  assert.deepEqual(waits(), [160])
  keep.arrived('home')
  assert.deepEqual(waits(), [10])
  pass()
  assert.equal(tries.length, 5)
  // With nothing waiting an arrival starts no try, and the next failure is a first one.
  keep.arrived('home')
  assert.deepEqual(waits(), [])
  keep.failed('home')
  assert.deepEqual(waits(), [10])
})
