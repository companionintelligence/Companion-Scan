/**
 * When the editor sends an edit again that didn't reach the server (src/viewer/save-retry.ts), with a clock of the test's own.
 *
 * Run: node --no-warnings --test tests/unit/node/save_retry.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createSaveRetry, SAVE_RETRY_WAITS_MS } from '../../../src/viewer/save-retry.ts'
import { PendingSaves } from '../../../src/viewer/editor.ts'

function clock() {
  let waiting: { run: () => void, ms: number } | null = null
  return {
    later: (run: () => void, ms: number) => (waiting = { run, ms }),
    cancel: (timer: unknown) => { if (waiting === timer) waiting = null },
    wait: () => waiting?.ms ?? null,
    pass() {
      const due = waiting
      waiting = null
      due?.run()
    },
  }
}

test('the waits grow, the last one repeats and a save that arrives starts them over', () => {
  const time = clock()
  let sent = 0
  const retry = createSaveRetry(() => { sent++ }, time.later, time.cancel)
  const waits: Array<number | null> = []
  for (let i = 0; i < 7; i++) {
    retry.ran(true)
    waits.push(time.wait())
    time.pass()
  }
  assert.deepEqual(waits, [...SAVE_RETRY_WAITS_MS, SAVE_RETRY_WAITS_MS.at(-1), SAVE_RETRY_WAITS_MS.at(-1)])
  assert.equal(sent, 7)
  retry.ran(false)
  assert.equal(time.wait(), null, 'nothing waits, so nothing is sent')
  retry.ran(true)
  assert.equal(time.wait(), SAVE_RETRY_WAITS_MS[0])
})

test('the server coming back sends what waits at once and only once. With nothing waiting it sends nothing', () => {
  const time = clock()
  let sent = 0
  const retry = createSaveRetry(() => { sent++ }, time.later, time.cancel)
  retry.now()
  assert.equal(sent, 0)
  retry.ran(true)
  retry.now()
  retry.now()
  assert.equal(sent, 1)
  assert.equal(time.wait(), null)
})

test('another Place opening drops the wait and starts the waits over', () => {
  const time = clock()
  let sent = 0
  const retry = createSaveRetry(() => { sent++ }, time.later, time.cancel)
  for (let i = 0; i < 3; i++) {
    retry.ran(true)
    time.pass()
  }
  retry.ran(true)
  assert.equal(time.wait(), SAVE_RETRY_WAITS_MS[3])
  retry.reset()
  assert.equal(time.wait(), null, 'nothing of the last Place is sent')
  retry.now()
  assert.equal(sent, 3)
  retry.ran(true)
  assert.equal(time.wait(), SAVE_RETRY_WAITS_MS[0], 'the new Place\'s first failed save waits the shortest time')
})

test('viewer.ts starts the waits over when it opens a Place, with the saves it forgets', () => {
  const viewer = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')
  const start = viewer.indexOf('\nfunction initWorldScene(')
  assert.notEqual(start, -1)
  const body = viewer.slice(start, viewer.indexOf('\n}\n', start))
  assert.match(body, /\n  editSaves\.clear\(\)\n  saveRetry\.reset\(\)\n/)
})

test('with the editor\'s saves: an edit that failed is sent until it arrives and a refused one never again', async () => {
  const time = clock()
  const posts: string[] = []
  let up = false
  const saves: PendingSaves = new PendingSaves((state) => {
    if (state !== 'saving') retry.ran(saves.pendingCount > saves.refusedCount)
  })
  const retry = createSaveRetry(() => void saves.save(null), time.later, time.cancel)
  const post = (name: string, refused = false) => async () => {
    posts.push(name)
    if (refused) throw Object.assign(new Error('403'), { status: 403 })
    if (!up) throw new TypeError('Failed to fetch')
  }
  const silence = console.error
  console.error = () => {}
  try {
    await saves.save('object:refused', post('refused', true))
    assert.equal(time.wait(), null, 'a refused edit alone is not tried again')
    await saves.save('object:sofa', post('sofa'))
    time.pass()
    await saves.save(null)
    up = true
    retry.now()
    await saves.save(null)
  } finally {
    console.error = silence
  }
  assert.equal(posts.filter((name) => name === 'refused').length, 1)
  assert.ok(posts.filter((name) => name === 'sofa').length >= 2)
  assert.deepEqual([saves.pendingCount, saves.refusedCount], [1, 1])
  assert.equal(time.wait(), null)
})
