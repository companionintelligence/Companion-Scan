/**
 * Camera frames that could not be sent are kept for the run of the app that captured them
 * (src/capture/held-frames.ts, src/shared/app-launch.ts).
 *
 * The rules are unit-tested without a browser (tests/unit/node/wp-held-frames.test.ts, wp-held-frames-mount.test.ts,
 * wp-app-launch.test.ts). What needs one is the real pages, the real database and the real worker: that refused frames
 * outlast a reload and a sign-in in another tab and reach the server afterwards with their finalize, that the next
 * opening of the app deletes what is left without sending it, and that the worker never queues or sends a frame.
 *
 * The server here has sign-in off, so the refusal is put in front of it: the browser answers 401 for it.
 *
 * Run: npm run test:box -- tests/mock-held-frames.spec.ts --project=chromium-mock
 */
import { test, expect, type BrowserContext, type Page } from '@playwright/test'
import { APP_RUN_ID_KEY, APP_RUN_SESSION_KEY, HELD_FRAMES_DB_NAME, KEYFRAME_CONSENT_KEY, OFFLINE_QUEUE_DB_NAME } from '../src/shared/storage-keys'
import { KEYFRAME_CONSENT_COPY_VERSION } from '../src/capture/keyframe-consent'
import { APP_OPEN_LOCK } from '../src/shared/app-launch'
import { pressPhotosFor3d } from './support/scan-more'
import { startArScan, withoutSavedPlaces } from './support/start-scan'
import { openScanSheet } from './support/scan-sheet'

test.use({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true })

/** A yes on record, so that a scan streams on its own. */
async function agreed(page: Page): Promise<void> {
  // A Place another test saved would offer room calibration before automatic streaming starts.
  await withoutSavedPlaces({ page })
  await page.addInitScript(([key, copyVersion]) => {
    if (window.localStorage.getItem(key as string)) return
    window.localStorage.setItem(key as string, JSON.stringify({ state: 'granted', at: '2026-12-12T09:00:00.000Z', copyVersion, server: window.location.origin }))
  }, [KEYFRAME_CONSENT_KEY, KEYFRAME_CONSENT_COPY_VERSION])
}

/** Shuts More once Photos for 3D has been turned off in it, as the person would, so the camera is clear again. */
async function closeScanMore(page: Page): Promise<void> {
  await page.locator('dialog.fp-more-sheet .fp-sheet-close').click()
  await expect(page.locator('dialog.fp-more-sheet')).toHaveCount(0)
}

interface Gate { refuse: boolean, sessionId: string, accepted: string[] }

/** Answers 401 for frames and finalizes while `refuse` is set, and notes what the server was given otherwise. */
async function signInGate(page: Page, refuse = false): Promise<Gate> {
  const gate: Gate = { refuse, sessionId: '', accepted: [] }
  await page.route(/\/sessions\/[^/]+\/(keyframes|finalize)$/, async (route) => {
    if (gate.refuse) {
      await route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"Sign in with your Companion Account to use this Scan."}' })
      return
    }
    gate.accepted.push(new URL(route.request().url()).pathname)
    await route.continue()
  })
  page.on('response', (response) => {
    if (response.request().method() !== 'POST' || new URL(response.url()).pathname !== '/sessions') return
    void response.json().then((body: { sessionId: string }) => { gate.sessionId = body.sessionId }, () => {})
  })
  return gate
}

/** The ids in one of the app's databases. */
function idsIn(page: Page, name: string, store: string): Promise<string[]> {
  return page.evaluate(([db, records]) => new Promise<string[]>((resolve, reject) => {
    const open = indexedDB.open(db!)
    open.onupgradeneeded = () => open.result.createObjectStore(records!, { keyPath: 'id' })
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const request = open.result.transaction(records!).objectStore(records!).getAllKeys()
      request.onsuccess = () => { open.result.close(); resolve(request.result.map(String)) }
      request.onerror = () => reject(request.error)
    }
  }), [name, store])
}

/** Held records: `<ms>|frame|…` for a frame, `<ms>|end|…` for a finalize. */
const keptIds = (page: Page): Promise<string[]> => idsIn(page, HELD_FRAMES_DB_NAME, 'records')
const keptFrames = async (page: Page): Promise<number> => (await keptIds(page)).filter((id) => id.includes('|frame|')).length

interface Session { keyframeCount: number, keyframeIndices: number[], finalizedAt?: string }
const session = async (page: Page, id: string): Promise<Session> => (await (await page.request.get(`/sessions/${id}`)).json()) as Session

/** Streams until the server refuses, then stops the stream: frames and the finalize of their session are kept. */
async function walkWithSignInRunningOut(page: Page, gate: Gate): Promise<number> {
  await startArScan(page)
  // Photos for 3D's switch (#stream-btn) is on the page with More shut, so its state is read without opening it.
  await expect(page.locator('#stream-btn')).toHaveClass(/active/, { timeout: 15_000 })
  await expect.poll(() => gate.accepted.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1)

  gate.refuse = true
  await expect.poll(() => keptFrames(page), { timeout: 45_000 }).toBeGreaterThanOrEqual(2)
  await openScanSheet(page, 'settings')
  await expect(page.locator('#keyframe-consent-status')).toContainText('Sign in to send frames')
  await expect(page.locator('#keyframe-consent-status')).toContainText('deleted unsent the next time you open the app')
  await page.keyboard.press('Escape')

  await pressPhotosFor3d(page)
  await expect(page.locator('#stream-btn')).not.toHaveClass(/active/, { timeout: 15_000 })
  await closeScanMore(page)
  await expect.poll(async () => (await keptIds(page)).filter((id) => id.includes('|end|')).length).toBe(1)
  return keptFrames(page)
}

test.describe('camera frames refused for sign-in', () => {
  test.setTimeout(150_000)
  // A worker's requests do not pass through page.route. The page runs the offline queue itself without one.
  test.use({ serviceWorkers: 'block' })

  test('are kept through a reload, then reach the server with their finalize', async ({ page }) => {
    await agreed(page)
    const gate = await signInGate(page)
    const frames = await walkWithSignInRunningOut(page, gate)
    const sentBefore = gate.accepted.length

    // A sign-in on the web leaves the page and comes back to it, and End scan reloads it.
    await page.reload()
    const banner = page.locator('#queue-held-banner')
    await expect(banner).toContainText(`${frames} camera frames are waiting on this device`, { timeout: 30_000 })
    await expect(banner).toContainText('They are deleted, unsent, the next time you open the app.')
    await expect(banner.getByRole('link', { name: 'Sign in' })).toBeVisible()
    expect(await keptFrames(page), 'refused again after the reload, and still here').toBe(frames)

    gate.refuse = false
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => keptIds(page), { timeout: 30_000 }).toEqual([])
    await expect(banner).toHaveCount(0)

    const given = gate.accepted.slice(sentBefore)
    expect(given.filter((path) => path.endsWith('/keyframes')).length).toBe(frames)
    expect(given.at(-1), 'the finalize goes last').toBe(`/sessions/${gate.sessionId}/finalize`)
    const record = await session(page, gate.sessionId)
    // The frames the server took before the refusal and those kept through it, with no gap.
    expect(record.keyframeIndices).toEqual(record.keyframeIndices.map((_, i) => i))
    expect(record.keyframeCount).toBeGreaterThan(frames)
    expect(record.finalizedAt).toBeTruthy()
  })

  test('are kept when the editor\'s sign-in opens a tab of its own and that tab is what comes back', async ({ page, context }) => {
    await agreed(page)
    const gate = await signInGate(page)
    const frames = await walkWithSignInRunningOut(page, gate)
    // Over the editor the link opens a new tab, so that unsaved work stays where it is.
    await page.goto('/viewer.html')
    await context.route(/\/authenticate\/oidc/, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Sign in</h1>' }))
    const link = page.locator('#queue-held-banner').getByRole('link', { name: 'Sign in' })
    await expect(link).toBeVisible({ timeout: 30_000 })
    const [tab] = await Promise.all([context.waitForEvent('page'), link.click()])
    await tab.waitForLoadState()
    expect(await tab.evaluate((key) => [sessionStorage.getItem(key), window.opener], APP_RUN_SESSION_KEY)).toEqual(['1', null])

    // The browser lets the first tab go while the person signs in, and they come back to the app in the new one.
    await page.close()
    const after = await signInGate(tab)
    await tab.goto('/?mock=xr8')
    await expect.poll(() => keptIds(tab), { timeout: 45_000 }).toEqual([])
    expect(after.accepted.filter((path) => path.endsWith('/keyframes')).length).toBe(frames)
  })

  test('are deleted, not sent, by the next opening of the app', async ({ page, context }) => {
    await agreed(page)
    const gate = await signInGate(page)
    const frames = await walkWithSignInRunningOut(page, gate)
    const sessionId = gate.sessionId
    const taken = (await session(page, sessionId)).keyframeIndices
    await page.close()

    // A new tab is a new launch: same database, new run. The server would now take everything.
    const next = await context.newPage()
    await agreed(next)
    const after = await signInGate(next)
    await next.goto('/?mock=xr8')
    await expect.poll(() => keptIds(next), { timeout: 45_000 }).toEqual([])
    await next.waitForTimeout(2_000)
    expect(after.accepted.filter((path) => path.endsWith('/keyframes')), `none of the ${frames} frames was sent`).toEqual([])
    await expect(next.locator('#queue-held-banner')).toHaveCount(0)
    await expect(next.locator('#upload-video-progress')).toHaveText(`Deleted ${frames} camera frames not sent before the app closed.`)
    await expect(next.locator('#upload-video-progress')).toBeInViewport({ ratio: 1 })
    // Its finalize holds no picture: it is kept and sent, and counts what the server had.
    const record = await session(next, sessionId)
    expect(record.keyframeIndices).toEqual(taken)
    expect(record.keyframeCount).toBe(taken.length)
    expect(record.finalizedAt).toBeTruthy()
  })

  /** Another site, served by the test: where a tab goes when it leaves the app. It sends no referrer on. */
  async function elsewhere(context: BrowserContext, then = '', arrived = (): void => {}): Promise<void> {
    await context.route('https://elsewhere.test/**', (route) => {
      arrived()
      return route.fulfill({ status: 200, contentType: 'text/html', body: `<meta name="referrer" content="no-referrer"><h1>Elsewhere</h1>${then}` })
    })
  }

  /** A page that goes on once it has loaded, so that the browser counts it as a page of its own in the tab's history. */
  const onward = (url: string): string => `<script>addEventListener('load', () => setTimeout(() => location.assign(${JSON.stringify(url)}), 50))</script>`

  test('are deleted when the tab goes to another site and the person comes back by the address, not by going back', async ({ page, context }) => {
    await agreed(page)
    const gate = await signInGate(page)
    const frames = await walkWithSignInRunningOut(page, gate)
    await elsewhere(context)

    // Going back is returning to the page that was left: the frames are still there, and still refused.
    await page.goto('https://elsewhere.test/')
    await page.goBack()
    await expect(page.locator('#queue-held-banner')).toContainText(`${frames} camera frames are waiting`, { timeout: 30_000 })

    // The address typed, with nothing of the app behind it, is opening the app.
    await page.goto('https://elsewhere.test/')
    gate.refuse = false
    const sent = gate.accepted.length
    await page.goto('/?mock=xr8')
    await expect.poll(() => keptIds(page), { timeout: 45_000 }).toEqual([])
    expect(gate.accepted.slice(sent).filter((path) => path.endsWith('/keyframes'))).toEqual([])
    await expect(page.locator('#upload-video-progress')).toHaveText(`Deleted ${frames} camera frames not sent before the app closed.`)
  })

  test('are kept through a sign-in in the same tab that comes back with no referrer', async ({ page, context }) => {
    await agreed(page)
    const gate = await signInGate(page)
    const frames = await walkWithSignInRunningOut(page, gate)
    await page.reload()
    // The server's sign-in, which goes to the account's site and comes back: nothing names the page that led there.
    // The server takes frames again once the account's site has been reached.
    const home = new URL('/?mock=xr8', page.url()).href
    let sent = 0
    await elsewhere(context, onward(home), () => { sent = gate.accepted.length; gate.refuse = false })
    await context.route(/\/authenticate\/oidc/, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: onward('https://elsewhere.test/sign-in') }))
    const link = page.locator('#queue-held-banner').getByRole('link', { name: 'Sign in' })
    await expect(link).toBeVisible({ timeout: 30_000 })
    const back = page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame() && frame.url() === home)
    await link.click()
    await back
    await page.waitForLoadState()
    // Exactly what a typed address looks like, so only the sign-in having been left for keeps the frames.
    expect(await page.evaluate(() => [
      (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).type,
      document.referrer,
      (window as unknown as { navigation: { currentEntry: { index: number } } }).navigation.currentEntry.index,
    ])).toEqual(['navigate', '', 0])
    await expect.poll(() => keptIds(page), { timeout: 45_000 }).toEqual([])
    expect(gate.accepted.slice(sent).filter((path) => path.endsWith('/keyframes')).length).toBe(frames)
  })

  test('are deleted, not sent, when camera frames are turned off, and the session is still closed', async ({ page }) => {
    await agreed(page)
    const gate = await signInGate(page, true)
    await startArScan(page)
    await expect.poll(() => keptFrames(page), { timeout: 45_000 }).toBeGreaterThanOrEqual(1)

    await openScanSheet(page, 'settings')
    const toggle = page.locator('#keyframe-consent-switch')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await expect.poll(() => keptFrames(page)).toBe(0)

    gate.refuse = false
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => keptIds(page), { timeout: 30_000 }).toEqual([])
    await page.waitForTimeout(2_000)
    // The close of the session, which holds no picture, is all that left the phone after it was turned off.
    expect(gate.accepted).toEqual([`/sessions/${gate.sessionId}/finalize`])
  })
})

test.describe('camera frames waiting when a page is left mid-walk', () => {
  test.setTimeout(150_000)
  // A worker's requests do not pass through page.route.
  test.use({ serviceWorkers: 'block' })

  interface Stall { holding: boolean, release: () => void, asked: number, accepted: string[], sessionId: string }

  /** A server that takes the first frames, and then lets the next ones hang: they are in the page, or on their way, when it is left. */
  async function slowServer(page: Page): Promise<Stall> {
    let release = (): void => {}
    const released = new Promise<void>((resolve) => { release = resolve })
    const stall: Stall = { holding: false, release: () => release(), asked: 0, accepted: [], sessionId: '' }
    await page.route(/\/sessions\/[^/]+\/(keyframes|finalize)$/, async (route) => {
      if (stall.holding && route.request().url().endsWith('/keyframes')) {
        stall.asked++
        await released
        await route.abort().catch(() => {})
        return
      }
      stall.accepted.push(new URL(route.request().url()).pathname)
      await route.continue()
    })
    page.on('response', (response) => {
      if (response.request().method() !== 'POST' || new URL(response.url()).pathname !== '/sessions') return
      void response.json().then((body: { sessionId: string }) => { stall.sessionId = body.sessionId }, () => {})
    })
    return stall
  }

  /** Streams until one frame is taken, then holds every later one, and waits until the page has some waiting. */
  async function walkWithFramesWaiting(page: Page): Promise<Stall> {
    const stall = await slowServer(page)
    await startArScan(page)
    await expect(page.locator('#stream-btn')).toHaveClass(/active/, { timeout: 15_000 })
    await expect.poll(() => stall.accepted.filter((path) => path.endsWith('/keyframes')).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1)
    stall.holding = true
    // One is on its way and the page queues more behind it, up to the streamer's queue of three.
    await expect.poll(() => stall.asked, { timeout: 30_000 }).toBeGreaterThanOrEqual(1)
    await page.waitForTimeout(6_000)
    expect(await keptFrames(page), 'nothing has been kept yet: they are waiting in the page').toBe(0)
    return stall
  }

  test('are kept as it is left, and a page of the same run sends them with their finalize', async ({ page }) => {
    await agreed(page)
    const stall = await walkWithFramesWaiting(page)
    const taken = stall.accepted.filter((path) => path.endsWith('/keyframes')).length

    // A step to the editor, a page of the app: the run goes on.
    await page.goto('/viewer.html')
    await expect.poll(() => keptFrames(page), { timeout: 15_000 }).toBeGreaterThanOrEqual(1)
    const kept = (await keptIds(page)).filter((id) => id.includes('|frame|'))
    const run = await page.evaluate((key) => localStorage.getItem(key), APP_RUN_ID_KEY)
    for (const id of kept) expect(id.split('|')[3], 'kept under the run of the app it was taken in').toBe(run)
    // Indices follow the ones the server took: no frame was lost between.
    const indices = kept.map((id) => Number(id.split('|')[2]!.split('.')[1])).sort((a, b) => a - b)
    expect(indices[0]).toBe(taken)

    stall.holding = false
    stall.release()
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => keptIds(page), { timeout: 45_000 }).toEqual([])
    const record = await session(page, stall.sessionId)
    expect(record.keyframeIndices).toEqual(record.keyframeIndices.map((_, i) => i))
    expect(record.keyframeCount).toBeGreaterThanOrEqual(taken + indices.length)
  })

  test('are deleted, not sent, by the next opening of the app, as any other kept frame is', async ({ page, context }) => {
    await agreed(page)
    const stall = await walkWithFramesWaiting(page)
    await page.goto('/viewer.html')
    await expect.poll(() => keptFrames(page), { timeout: 15_000 }).toBeGreaterThanOrEqual(1)
    const frames = await keptFrames(page)
    await page.close()

    const next = await context.newPage()
    await agreed(next)
    const after = await signInGate(next)
    await next.goto('/?mock=xr8')
    await expect.poll(() => keptIds(next), { timeout: 45_000 }).toEqual([])
    await next.waitForTimeout(2_000)
    expect(after.accepted.filter((path) => path.endsWith('/keyframes')), `none of the ${frames} frames was sent`).toEqual([])
    await expect(next.locator('#upload-video-progress')).toHaveText(`Deleted ${frames} camera ${frames === 1 ? 'frame' : 'frames'} not sent before the app closed.`)
    expect(stall.sessionId).not.toBe('')
  })
})

test.describe('camera frames and the offline queue', () => {
  test.setTimeout(150_000)

  async function workerReady(page: Page): Promise<void> {
    await page.goto('/?mock=xr8')
    await page.waitForFunction(() => navigator.serviceWorker?.controller != null, { timeout: 30_000 })
  }

  const queued = (page: Page): Promise<string[]> => idsIn(page, OFFLINE_QUEUE_DB_NAME, 'requests')

  test('a walk that goes offline keeps its frames in the app, none in the queue, and sends them when it is back', async ({ page, context }) => {
    await agreed(page)
    await workerReady(page)
    const gate = await signInGate(page)
    await startArScan(page)
    await expect(page.locator('#stream-btn')).toHaveClass(/active/, { timeout: 15_000 })
    await expect.poll(() => gate.sessionId, { timeout: 30_000 }).not.toBe('')
    await expect.poll(async () => (await session(page, gate.sessionId)).keyframeIndices.length, { timeout: 30_000 }).toBeGreaterThanOrEqual(1)

    await context.setOffline(true)
    await expect.poll(() => keptFrames(page), { timeout: 45_000 }).toBeGreaterThanOrEqual(2)
    expect((await queued(page)).filter((id) => id.includes('-session-')), 'the queue holds no frame').toEqual([])
    await pressPhotosFor3d(page)
    await expect(page.locator('#stream-btn')).not.toHaveClass(/active/, { timeout: 30_000 })

    await context.setOffline(false)
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => keptIds(page), { timeout: 45_000 }).toEqual([])
    const record = await session(page, gate.sessionId)
    expect(record.keyframeIndices).toEqual(record.keyframeIndices.map((_, i) => i))
    expect(record.keyframeCount).toBe(record.keyframeIndices.length)
    expect(record.finalizedAt).toBeTruthy()
  })

  test('a frame an earlier build queued is deleted, not sent, when the queue is next flushed', async ({ page }) => {
    await workerReady(page)
    const id = await page.evaluate(async () => (await (await fetch('/sessions', { method: 'POST' })).json() as { sessionId: string }).sessionId)
    // As the build before this one left it: a keyframe upload and the finalize of its session, waiting.
    await page.evaluate(([db, sessionId]) => new Promise<void>((resolve, reject) => {
      const open = indexedDB.open(db!, 1)
      open.onupgradeneeded = () => open.result.createObjectStore('requests', { keyPath: 'id' })
      open.onerror = () => reject(open.error)
      open.onsuccess = () => {
        const form = new FormData()
        form.append('image', new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' }), 'kf-0.jpg')
        form.append('meta', JSON.stringify({ index: 0, timestamp: 1 }))
        const frame = new Request(`/sessions/${sessionId}/keyframes`, { method: 'POST', body: form })
        void frame.arrayBuffer().then((body) => {
          const transaction = open.result.transaction('requests', 'readwrite')
          const rows = transaction.objectStore('requests')
          const at = Date.now()
          rows.put({ id: `${at}-session-aaaa`, url: frame.url, method: 'POST', headers: [...frame.headers], body, createdAt: at, attempts: 0 })
          rows.put({
            id: `${at + 1}-session-bbbb`, url: new URL(`/sessions/${sessionId}/finalize`, location.href).href, method: 'POST',
            headers: [['content-type', 'application/json']], body: new TextEncoder().encode('{}').buffer, createdAt: at + 1, attempts: 0,
          })
          transaction.oncomplete = () => { open.result.close(); resolve() }
          transaction.onerror = () => reject(transaction.error)
        })
      }
    }), [OFFLINE_QUEUE_DB_NAME, id])

    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => queued(page), { timeout: 45_000 }).toEqual([])
    const record = await session(page, id)
    expect(record.keyframeCount, 'the frame was never sent').toBe(0)
    expect(record.finalizedAt).toBeTruthy()
    await expect(page.locator('#upload-video-progress')).toHaveText('Deleted 1 camera frame not sent before the app closed.')
  })
})

/** Keeps one frame of the run this page is in, as a walk whose sign-in ran out would have: it goes nowhere on its own. */
async function keepFrameOfThisRun(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), APP_RUN_ID_KEY), { timeout: 15_000 }).not.toBeNull()
  await page.evaluate(([db, key]) => new Promise<void>((resolve, reject) => {
    const run = localStorage.getItem(key!)
    const open = indexedDB.open(db!, 1)
    open.onupgradeneeded = () => open.result.createObjectStore('records', { keyPath: 'id' })
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const transaction = open.result.transaction('records', 'readwrite')
      transaction.objectStore('records').put({
        id: `${Date.now()}|frame|sess-left.0|${run}|${location.origin}`, sessionId: 'sess-left', index: 0,
        image: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer, meta: JSON.stringify({ index: 0 }),
      })
      transaction.oncomplete = () => { open.result.close(); resolve() }
      transaction.onerror = () => reject(transaction.error)
    }
  }), [HELD_FRAMES_DB_NAME, APP_RUN_ID_KEY])
  expect(await keptFrames(page)).toBe(1)
}

/** Another site, served by the test: where a tab goes when it leaves the app. */
async function otherSite(context: BrowserContext): Promise<void> {
  await context.route('https://elsewhere.test/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<meta name="referrer" content="no-referrer"><h1>Elsewhere</h1>' }))
}

/**
 * A page that holds an open WebSocket is not kept by the browser's back/forward cache, and the dev server's page holds one for
 * hot reload (a built page does not). The test's pages answer that one connection with nothing, and no other.
 */
async function withoutHotReload(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const Real = window.WebSocket
    window.WebSocket = new Proxy(Real, {
      construct(target, args: [string | URL, (string | string[])?]) {
        return [args[1]].flat().includes('vite-hmr') ? Object.assign(new EventTarget(), { readyState: 0, close() {}, send() {} }) : new target(...args)
      },
    })
  })
}

test.describe('camera frames and a page the browser kept after it was left', () => {
  test.setTimeout(90_000)

  test('a page kept in the back/forward cache does not keep the app open: the next opening deletes the frames, unsent', async ({ playwright, baseURL }) => {
    // Playwright starts every browser with the back/forward cache off, and with it off a page that was left is gone, with
    // what it held. This one is started with it on, as a person's is.
    const browser = await playwright.chromium.launch({
      ignoreDefaultArgs: ['--disable-back-forward-cache'],
      ...(process.env['CHROMIUM_EXECUTABLE_PATH'] ? { executablePath: process.env['CHROMIUM_EXECUTABLE_PATH'] } : { channel: 'chromium' as const }),
    })
    try {
      const context = await browser.newContext({ baseURL, ignoreHTTPSErrors: true, serviceWorkers: 'block' })
      const page = await context.newPage()
      await agreed(page)
      await withoutHotReload(page)
      await signInGate(page, true)
      // Told to localStorage, for the other tab to read: Playwright cannot run a script in a page the browser has restored.
      await page.addInitScript(() => addEventListener('pageshow', (event) => { if (event.persisted) localStorage.setItem('test-restored', '1') }))
      await page.goto('/agents.html')
      await keepFrameOfThisRun(page)
      await otherSite(context)
      await page.goto('https://elsewhere.test/')

      const next = await context.newPage()
      await agreed(next)
      await withoutHotReload(next)
      const after = await signInGate(next)
      await next.goto('/agents.html')
      await expect.poll(() => keptIds(next), { timeout: 30_000 }).toEqual([])
      await next.waitForTimeout(2_000)
      expect(after.accepted.filter((path) => path.endsWith('/keyframes')), 'the frame of the run before was not sent').toEqual([])

      // The first page was in the cache: it is shown again as it was, not loaded, and holds the app open once more.
      const holds = () => next.evaluate(async (name) => (await navigator.locks.query()).held?.filter((lock) => lock.name === name).length, APP_OPEN_LOCK)
      expect(await holds(), 'the page in the cache holds nothing').toBe(1)
      // From inside the page: Playwright's own goBack waits for a load that a restored page never has again.
      await page.evaluate(() => history.back())
      await expect.poll(() => next.evaluate(() => localStorage.getItem('test-restored')), { timeout: 15_000 }).toBe('1')
      await expect.poll(holds, { timeout: 15_000 }).toBe(2)
    } finally {
      await browser.close()
    }
  })
})

test.describe('camera frames and the entry pages', () => {
  test.setTimeout(90_000)
  test.use({ serviceWorkers: 'block' })

  for (const [name, enter] of [
    ['/scanner.html, which forwards at once', async (page: Page) => { await page.goto('/scanner.html?mock=xr8') }],
    ['/webxr.html, and its link into the scanner', async (page: Page) => {
      await page.goto('/webxr.html?mock=xr8')
      await page.click('#btn-start')
    }],
  ] as const) {
    test(`a tab that went to another site and comes back by ${name} opens the app: the frames are deleted, unsent`, async ({ page, context }) => {
      await agreed(page)
      const gate = await signInGate(page, true)
      await page.goto('/agents.html')
      await keepFrameOfThisRun(page)
      await otherSite(context)
      await page.goto('https://elsewhere.test/')

      gate.refuse = false
      await enter(page)
      await expect.poll(() => keptIds(page), { timeout: 30_000 }).toEqual([])
      await page.waitForTimeout(2_000)
      expect(gate.accepted.filter((path) => path.endsWith('/keyframes')), 'none was sent').toEqual([])
    })
  }

  test('a link from a page of the app to an entry page is a step within the app: the frames stay', async ({ page }) => {
    await agreed(page)
    const gate = await signInGate(page, true)
    await page.goto('/agents.html')
    await keepFrameOfThisRun(page)
    await page.goto('/webxr.html?mock=xr8')
    await page.click('#btn-start')
    await page.waitForURL(/ar=webxr/)
    await page.waitForTimeout(3_000)
    expect(await keptFrames(page)).toBe(1)
    expect(gate.accepted).toEqual([])
  })
})
