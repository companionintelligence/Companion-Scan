/**
 * A scan captured with no connection is kept in the browser's own database, sent once the phone is back and the app
 * reloads, and sent again after a refusal, under the key the first try named. A scan the server wants a sign-in for is
 * kept too, and sent at once when the person is back from signing in. With the server away and the phone still saying it
 * is online, as a VPN has it say, the scan goes by itself once the server answers again.
 *
 * This runs the real outbox (src/capture/scan-outbox-page.ts, IndexedDB and fetch) in a page of the dev server. The
 * server is a route. While the test is offline the browser has no network, as on a phone with no signal, and the page
 * sends nothing. The rows are read from IndexedDB directly, so what is checked is what a reload would find.
 *
 * Run: npm run test:mock -- mock-scan-outbox
 */
import { test, expect, type Page } from '@playwright/test'

type OutboxModule = typeof import('../src/capture/scan-outbox-page.ts')

const OUTBOX_MODULE = '/src/capture/scan-outbox-page.ts'
const OUTBOX_DB = 'companion-scan-outbox'

interface StoredRow {
  state: string
  attempts: number
  localId: string
}

// These walks were opened online as this user. The camera can finish one offline.
test.beforeEach(async ({ page }) => {
  await page.route('**/health', route => route.fulfill({ json: { status: 'ok' } }))
  await page.route(/\/authenticate\/whoami(?:\?optional=1)?$/, route => route.fulfill({ json: { sub: 'walk-owner' } }))
})

const BODY = {
  glb: Array.from(new TextEncoder().encode('glTF-body')),
  metadata: '{"scanName":"room-scan-mock","detectionCount":0}',
  roomPlan: null as string | null,
  crops: [] as Array<{ objectId: string; jpeg: number[] }>,
}

/** Loads the outbox module while the phone is still online: a module the page has not loaded cannot load offline. */
async function warm(page: Page): Promise<void> {
  await page.evaluate(async (module) => {
    await import(/* @vite-ignore */ module)
  }, OUTBOX_MODULE)
}

/** Opens the page's outbox, as the scanner does, and captures one scan into it. */
async function captureScan(page: Page, filename: string): Promise<{ outcome: string; localId?: string }> {
  const json = await page.evaluate(async ({ filename, body, module }) => {
    const outbox = await import(/* @vite-ignore */ module) as OutboxModule
    const handle = await outbox.openScanOutbox({ fetch: window.fetch.bind(window), notify: () => {}, synced: () => {} })
    if (!handle) throw new Error('the outbox did not open')
    const result = await handle.capture({
      destination: { server: location.origin, subject: 'walk-owner' },
      filename,
      sessionId: null,
      scanKey: 'entry-mock',
      autoSaved: false,
      objectIds: [],
      body: {
        glb: new Uint8Array(body.glb),
        metadata: body.metadata,
        roomPlan: body.roomPlan,
        crops: body.crops.map((crop) => ({ objectId: crop.objectId, jpeg: new Uint8Array(crop.jpeg) })),
      },
    })
    return JSON.stringify(result)
  }, { filename, body: BODY, module: OUTBOX_MODULE })
  return JSON.parse(json) as { outcome: string; localId?: string }
}

/** The rows as IndexedDB holds them, read without the outbox: what a reload finds. */
async function storedRows(page: Page): Promise<StoredRow[]> {
  return await page.evaluate((name) => new Promise<StoredRow[]>((resolve, reject) => {
    const open = indexedDB.open(name)
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const read = db.transaction('scans', 'readonly').objectStore('scans').getAll()
      read.onerror = () => reject(read.error)
      read.onsuccess = () => {
        db.close()
        resolve((read.result as StoredRow[]).map((row) => ({ state: row.state, attempts: row.attempts, localId: row.localId })))
      }
    }
  }), OUTBOX_DB)
}

/** Sends what is due now, as the page does when the person asks. */
async function sendNow(page: Page, trigger: 'online' | 'retry'): Promise<void> {
  await page.evaluate(async ({ how, module }) => {
    const outbox = await import(/* @vite-ignore */ module) as OutboxModule
    const handle = await outbox.openScanOutbox({ fetch: window.fetch.bind(window), notify: () => {}, synced: () => {} })
    await handle?.flush(how)
  }, { how: trigger, module: OUTBOX_MODULE })
}

/** The server is there: the outbox asks before each try. */
test.beforeEach(async ({ page }) => {
  await page.route('**/health', route => route.fulfill({ json: { status: 'ok' } }))
  await page.route('**/health', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"status":"ok","model":"mock"}' }))
})

test('a scan captured offline is kept on the phone, and sent once the phone is back and the app reloads, under the key the capture named', async ({ page, context }) => {
  const keys: string[] = []
  await page.route('**/upload-scan', async (route) => {
    keys.push(route.request().headers()['idempotency-key'] ?? '')
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ filename: 'server-mock.glb', size: 9, job: 'job-mock' }) })
  })
  await page.goto('/404.html')
  await warm(page)

  await context.setOffline(true)
  const captured = await captureScan(page, 'room-scan-mock.glb')
  expect(captured.outcome).toBe('queued')
  expect(await storedRows(page)).toEqual([{ state: 'local', attempts: 0, localId: captured.localId }])
  expect(keys).toEqual([])

  // Taking the phone online fires `online` on the old page, which may start a try the reload then cuts off. That row is
  // left uploading, as a page that stopped mid-send leaves it. The scanner opens its outbox on load, and does the same
  // here: the row is due again and is sent, and every try names it with the key the capture gave it.
  await context.setOffline(false)
  await page.reload()
  await sendNow(page, 'online')
  await expect.poll(async () => (await storedRows(page))[0]?.state).toBe('synced')
  expect(keys.length).toBeGreaterThan(0)
  expect(new Set(keys)).toEqual(new Set([`no-session:${captured.localId}`]))
})

test('a scan the server did not take is kept across a reload, and sent again under the same key', async ({ page }) => {
  let calls = 0
  const keys: string[] = []
  await page.route('**/upload-scan', async (route) => {
    calls += 1
    keys.push(route.request().headers()['idempotency-key'] ?? '')
    if (calls === 1) {
      await route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"busy"}' })
      return
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ filename: 'server-mock.glb', size: 9, job: 'job-mock' }) })
  })
  await page.goto('/404.html')
  const first = await captureScan(page, 'room-scan-busy.glb')
  expect(first.outcome).toBe('queued')
  expect(await storedRows(page)).toEqual([{ state: 'queued', attempts: 1, localId: first.localId }])

  await page.reload()
  expect(await storedRows(page)).toEqual([{ state: 'queued', attempts: 1, localId: first.localId }])
  await sendNow(page, 'retry')
  await expect.poll(async () => (await storedRows(page))[0]?.state).toBe('synced')
  expect(keys).toEqual([`no-session:${first.localId}`, `no-session:${first.localId}`])
})

test('a scan the server refused for a sign-in is kept, and sent at once when the person is back from signing in', async ({ page }) => {
  let calls = 0
  const keys: string[] = []
  await page.route('**/upload-scan', async (route) => {
    calls += 1
    keys.push(route.request().headers()['idempotency-key'] ?? '')
    if (calls === 1) {
      await route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"Sign in with your Companion Account to use this Scan."}' })
      return
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ filename: 'server-mock.glb', size: 9, job: 'job-mock' }) })
  })
  await page.goto('/404.html')
  const first = await captureScan(page, 'room-scan-signin.glb')
  expect(first.outcome).toBe('queued')
  expect(await storedRows(page)).toEqual([{ state: 'queued', attempts: 0, localId: first.localId }])

  await page.evaluate(() => window.dispatchEvent(new Event('companion-scan-retry-held')))
  await expect.poll(async () => (await storedRows(page))[0]?.state).toBe('synced')
  expect(new Set(keys)).toEqual(new Set([`no-session:${first.localId}`]))
})

test('a scan kept while the server is away goes by itself once it answers, with no online event and no reload', async ({ page }) => {
  let away = true
  let health = 0
  const keys: string[] = []
  await page.route('**/health', async (route) => {
    health += 1
    await (away ? route.abort() : route.fulfill({ status: 200, contentType: 'application/json', body: '{"status":"ok","model":"mock"}' }))
  })
  await page.route('**/upload-scan', async (route) => {
    keys.push(route.request().headers()['idempotency-key'] ?? '')
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ filename: 'server-mock.glb', size: 9, job: 'job-mock' }) })
  })
  await page.clock.install()
  await page.goto('/404.html')
  const captured = await captureScan(page, 'room-scan-away.glb')
  expect(captured.outcome).toBe('queued')
  expect(await page.evaluate(() => navigator.onLine)).toBe(true)
  await expect.poll(() => storedRows(page)).toEqual([{ state: 'queued', attempts: 0, localId: captured.localId }])

  // Two minutes away: the server is asked whether it is there, and the scan is not uploaded or counted.
  for (let ticks = 0; ticks < 8; ticks += 1) {
    const before = health
    await page.clock.runFor(15_000)
    await expect.poll(() => health).toBeGreaterThan(before)
  }
  expect(keys).toEqual([])
  expect(await storedRows(page)).toEqual([{ state: 'queued', attempts: 0, localId: captured.localId }])

  away = false
  await page.clock.runFor(15_000)
  await expect.poll(async () => (await storedRows(page))[0]?.state).toBe('synced')
  expect(keys).toEqual([`no-session:${captured.localId}`])
})


test('an offline scan survives an account change and reload, and waits for its original owner', async ({ page, context }) => {
  let sub = 'walk-owner'
  await page.route(/\/authenticate\/whoami(?:\?optional=1)?$/, route => route.fulfill({ json: { sub } }))
  await page.route('**/health', route => route.fulfill({ json: { status: 'ok' } }))
  const owners: string[] = []
  await page.route('**/upload-scan', route => {
    owners.push(route.request().headers()['x-scan-owner'] ?? '')
    return route.fulfill({ json: { filename: 'owner.glb' } })
  })
  await page.goto('/404.html')
  await warm(page)
  await context.setOffline(true)
  const captured = await captureScan(page, 'private.glb')
  sub = 'other'
  await context.setOffline(false)
  await page.reload()
  await sendNow(page, 'retry')
  expect(owners).toEqual([])
  expect(await storedRows(page)).toEqual([{ state: 'queued', attempts: 0, localId: captured.localId }])
  sub = 'walk-owner'
  await sendNow(page, 'retry')
  expect(owners).toEqual(['walk-owner'])
  expect((await storedRows(page))[0]?.state).toBe('synced')
})
