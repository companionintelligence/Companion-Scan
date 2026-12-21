/**
 * A Scan a room tap that lands before the place list is ready must not be lost.
 *
 * Regression: main() enables #start-ar-btn at the top of the boot, before it has
 * opened its IndexedDB stores and asked the server for the Place list (src/main.ts,
 * "Start-AR gesture gate"). The click handler once answered a tap in that window
 * with a status line and nothing else, so the person had to tap again. On a quick
 * machine the window is a few milliseconds and nobody sees it; on a loaded one, or
 * a slow phone, it is seconds, and about one start-AR spec in 25 timed out.
 *
 * Since Home (docs/factory/29-footprint-redesign/0004) the tap starts the walk in
 * the place Home shows, with no sheet first: the motion permission is asked inside
 * the tap, and AR starts as soon as the boot reaches it. The first pose opens the
 * optional location window.
 *
 * Timing cannot reproduce that window reliably, so this holds it open instead: an
 * init script keeps every IndexedDB open() from completing until the test releases
 * it. By then the button is enabled and its handler is live, which is the state a
 * real early tap meets.
 *
 * Run: npx playwright test --project=chromium-mock mock-start-tap-race
 */
import { test, expect, type Page } from '@playwright/test'
import { keepScanning, openFinish } from './support/finish'
import { withoutSavedPlaces } from './support/start-scan'

// Same mobile viewport as mock-ftue.spec.ts, the other spec about this screen.
test.use({
  viewport: { width: 393, height: 852 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
})

interface BootProbe {
  __releaseStoreOpens: () => void
}

/** The line main() logs once AR has started, which a second start would log again. */
const STARTED = '[main] Room scanner started'

/**
 * Hold the stores closed until `releaseStores()`.
 *
 * The two stores main() awaits before the place list is read (the scan database
 * and the project database) wrap `indexedDB.open()` in a promise that resolves
 * from `request.onsuccess`. The request is the real one, so `onupgradeneeded`
 * still runs when it should (a schema that never gets created would be a
 * different bug) and only the success callback waits for the gate.
 */
async function holdStores(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const probe = window as unknown as BootProbe
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    probe.__releaseStoreOpens = release

    const realOpen = IDBFactory.prototype.open
    IDBFactory.prototype.open = function (this: IDBFactory, ...args: Parameters<IDBFactory['open']>) {
      const request = realOpen.apply(this, args)
      let onsuccess: IDBOpenDBRequest['onsuccess'] = null
      Object.defineProperty(request, 'onsuccess', {
        configurable: true,
        get: () => onsuccess,
        set: (handler: IDBOpenDBRequest['onsuccess']) => { onsuccess = handler },
      })
      request.addEventListener('success', (event) => {
        void gate.then(() => onsuccess?.call(request, event))
      })
      return request
    }
  })
}

const releaseStores = (page: Page) =>
  page.evaluate(() => (window as unknown as BootProbe).__releaseStoreOpens())

/** Counts the times AR started on `page`. */
function countStarts(page: Page): () => number {
  let starts = 0
  page.on('console', (message) => { if (message.text().includes(STARTED)) starts += 1 })
  return () => starts
}

test.describe('a Scan a room tap before the place list is ready', () => {
  test.setTimeout(90_000)

  test('starts the walk once the boot reaches it, with no second tap', async ({ page }) => {
    await holdStores(page)
    const starts = countStarts(page)
    await page.goto('/?mock=xr8')

    // Enablement is what marks the handler live (mock-ftue.spec.ts holds the button to
    // that). With the stores held it comes while the place list is not read.
    const scan = page.locator('#start-ar-btn')
    await expect(scan).toBeEnabled({ timeout: 30_000 })
    await scan.click()

    // The tap landed in the window: it is taken, and AR waits for the boot. Home stays up meanwhile.
    await expect(page.locator('#status-text')).toContainText(/Starting AR/, { timeout: 5_000 })
    await expect(page.locator('#start-screen')).toHaveCount(1)
    expect(starts()).toBe(0)

    // The stores finish opening, and the walk the tap asked for starts.
    await releaseStores(page)
    await expect(page.locator('#start-screen')).toHaveCount(0, { timeout: 20_000 })
    await expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 30_000 })
    expect(starts()).toBe(1)
  })

  test('twice starts one walk', async ({ page }) => {
    await holdStores(page)
    const starts = countStarts(page)
    await page.goto('/?mock=xr8')

    const scan = page.locator('#start-ar-btn')
    await expect(scan).toBeEnabled({ timeout: 30_000 })
    await scan.click()
    await scan.click()
    await expect(page.locator('#status-text')).toContainText(/Starting AR/, { timeout: 5_000 })

    await releaseStores(page)
    await expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 30_000 })
    // Give a second start, had one been queued, the time to log itself.
    await page.waitForTimeout(1_000)
    expect(starts(), 'the two early taps start one walk').toBe(1)
  })
})

test.describe('foreground location during a room walk', () => {
  test.beforeEach(withoutSavedPlaces)
  for (const granted of [true, false]) {
    test(granted ? 'early start waits for AR, Finish releases GPS and Keep scanning starts one watch' : 'a room can start and finish without location', async ({ context, page }) => {
      if (granted) await context.grantPermissions(['camera', 'geolocation'])
      await holdStores(page)
      await page.addInitScript(() => {
        const events: string[] = []
        let id = 0
        // Leave permission checks to Chromium. Never ask the machine for an actual position.
        Object.defineProperties(navigator.geolocation, {
          calls: { value: events },
          watchPosition: { value: () => { events.push('start'); return ++id } },
          clearWatch: { value: (watchId: number) => events.push('stop-' + watchId) },
        })
      })
      const calls = () => page.evaluate(() => (navigator.geolocation as Geolocation & { calls: string[] }).calls)
      await page.goto('/?mock=xr8')
      await page.locator('#start-ar-btn').click()
      await expect(page.locator('#status-text')).toContainText(/Starting AR/)
      expect(await calls()).toEqual([])
      await releaseStores(page)
      await expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 30_000 })
      await expect.poll(calls).toEqual(granted ? ['start'] : [])
      await openFinish(page)
      expect(await calls()).toEqual(granted ? ['start', 'stop-1'] : [])
      await keepScanning(page)
      await expect.poll(calls).toEqual(granted ? ['start', 'stop-1', 'start'] : [])
      await openFinish(page)
      expect(await calls()).toEqual(granted ? ['start', 'stop-1', 'start', 'stop-2'] : [])
    })
  }
})
