/**
 * How many uploads POST /ingest-video and /ingest-photos take at once (server/ingest_slots.ts, S-08 of the 2026-12-02
 * iOS review): what INGEST_MAX_CONCURRENT comes to, the slots, and the middleware that answers 503 with Retry-After once
 * they are all taken. The running server is in ingest_stream_server.test.ts.
 *
 *   node --test tests/unit/server/ingest_slots.test.ts
 */
import { assertEquals } from './assert.ts'
import {
  busyBody,
  createIngestSlots,
  DEFAULT_INGEST_MAX_CONCURRENT,
  INGEST_MAX_CONCURRENT_ENV,
  INGEST_RETRY_AFTER_S,
  ingestSlotGuard,
  ingestSlotLimit,
} from '../../../server/ingest_slots.ts'
import { MAX_TAKE_MEMBERS } from '../../../server/world/rtc_rooms.ts'
import { REPO_ROOT } from '../../../server/repo-root.ts'
import { Hono } from 'hono'
import * as fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

test('the default is twice MAX_TAKE_MEMBERS, so every phone of a full take finds a slot while others are held', () => {
  assertEquals(INGEST_MAX_CONCURRENT_ENV, 'INGEST_MAX_CONCURRENT')
  assertEquals(DEFAULT_INGEST_MAX_CONCURRENT, 2 * MAX_TAKE_MEMBERS)
  assertEquals(DEFAULT_INGEST_MAX_CONCURRENT, 16)
})

test('.env.example and deploy/cscan.env.example show the default, as a value the server takes', async () => {
  for (const file of ['.env.example', 'deploy/cscan.env.example']) {
    const text = await fs.readFile(fileURLToPath(new URL(file, REPO_ROOT)), 'utf8')
    const shown = /^#INGEST_MAX_CONCURRENT=(.*)$/m.exec(text)?.[1]
    assertEquals(shown, String(DEFAULT_INGEST_MAX_CONCURRENT), file)
    assertEquals(ingestSlotLimit(shown), DEFAULT_INGEST_MAX_CONCURRENT, file)
  }
})

test('INGEST_MAX_CONCURRENT is a whole number of 1 or more, and anything else is the default', () => {
  assertEquals(ingestSlotLimit('3'), 3)
  assertEquals(ingestSlotLimit(' 1 '), 1)
  assertEquals(ingestSlotLimit('20'), 20)
  for (const raw of [undefined, '', '  ', '0', '-2', '1.5', 'two', 'Infinity', 'NaN']) {
    assertEquals(ingestSlotLimit(raw), DEFAULT_INGEST_MAX_CONCURRENT, JSON.stringify(raw))
  }
})

test('a slot is taken up to the limit, and giving one back twice frees it once', () => {
  const slots = createIngestSlots(2)
  const first = slots.take()
  const second = slots.take()
  assertEquals([first !== null, second !== null, slots.take()], [true, true, null])
  assertEquals(slots.taken, 2)
  first?.()
  first?.()
  assertEquals(slots.taken, 1)
  const third = slots.take()
  assertEquals([third !== null, slots.take()], [true, null])
})

/** An app whose upload route waits until `release` is called, with the guard in front of it at `limit` slots. */
function uploadApp(limit: number) {
  const slots = createIngestSlots(limit)
  const app = new Hono()
  const waiting: Array<() => void> = []
  app.use('/ingest-video', ingestSlotGuard(slots))
  app.post('/ingest-video', async (c) => {
    if (c.req.query('fail') === '1') throw new Error('the ingest script failed')
    await new Promise<void>((resolve) => waiting.push(resolve))
    return c.json({ taken: slots.taken }, 202)
  })
  app.get('/ingest-video', (c) => c.json({ ok: true }))
  app.onError((_, c) => c.json({ error: 'failed' }, 500))
  const send = (method = 'POST', query = '') => app.request(`/ingest-video${query}`, { method })
  return { slots, send, release: () => waiting.shift()?.(), waiting: () => waiting.length }
}

async function until(check: () => boolean): Promise<void> {
  for (let n = 0; n < 200 && !check(); n++) await new Promise((resolve) => setTimeout(resolve, 5))
}

test('an upload past the limit is answered 503 with Retry-After before it is read, and one is let in once a slot frees', async () => {
  const app = uploadApp(1)
  const held = app.send()
  await until(() => app.waiting() === 1)
  const busy = await app.send()
  assertEquals(busy.status, 503)
  assertEquals(busy.headers.get('Retry-After'), String(INGEST_RETRY_AFTER_S))
  assertEquals(await busy.json(), busyBody(1))
  assertEquals(busyBody(1).code, 'busy')
  assertEquals((await app.send('GET')).status, 200, 'a read takes no slot')

  app.release()
  assertEquals((await held).status, 202)
  assertEquals(app.slots.taken, 0)
  const next = app.send()
  await until(() => app.waiting() === 1)
  app.release()
  assertEquals((await next).status, 202)
})

test('an upload whose route fails gives its slot back', async () => {
  const app = uploadApp(1)
  assertEquals((await app.send('POST', '?fail=1')).status, 500)
  assertEquals(app.slots.taken, 0)
})
