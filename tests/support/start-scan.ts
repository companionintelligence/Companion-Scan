/**
 * The one shared "get a live scan running" sequence for the browser specs.
 *
 * It exists because the sequence changed underneath every spec at once: from PR #205 a Scan tap opened the Place
 * picker before AR, and sixteen specs inlined a sequence that only four had learned. Since wave 29 (Home, docs/factory/
 * 29-footprint-redesign/0004) Scan a room starts the walk in the place Home shows, with no sheet first, so the sequence
 * is goto, tap and wait for points again. Keeping it here means the next change to it is made once.
 */
import { expect, type Page } from '@playwright/test'
import { AUTO_CAPTURE_KEY } from '../../src/shared/storage-keys'

/** AR dots follow every pose. WebKit waits indefinitely for locator.tap's
 * stationary frames, so hit-test the current centre and send one real touch.
 * No forced events or retries after the finger goes down. */
export async function openMovingTag(page: Page, key: string, label: string) {
  const dot = page.locator(`#camera-hud .fp-ar[data-key="${key}"] .fp-ar-dot`)
  await expect(dot).toBeVisible()
  await expect(dot).toBeInViewport()
  const point = await dot.evaluate(el => {
    const rect = el.getBoundingClientRect()
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2
    const top = document.elementFromPoint(x, y)
    if (!top || top.closest('.fp-ar') !== el.closest('.fp-ar')) throw new Error('AR dot is covered')
    return { x, y }
  })
  await page.touchscreen.tap(point.x, point.y)
  await expect(page.locator('dialog.fp-thing-card[open] .fp-sheet-title')).toHaveText(label, { ignoreCase: true })
}

/** A standalone walk. A parallel calibration spec can otherwise leave a single
 * marked place on the shared server, opening "Find the marks first" over the
 * walk and intentionally hiding its tags. Leave writes and other routes real. */
export async function withoutSavedPlaces({ page }: { page: Page }): Promise<void> {
  await page.route(/\/projects(?:\?.*)?$/, route =>
    route.request().method() === 'GET' ? route.fulfill({ json: [] }) : route.fallback())
}

/** A fresh simulated walk has no accepted keyframes or active guide. Only the
 * tracking age varies. Keep exact payload checks so raw poses cannot slip in. */
export function expectInitialCapture(request: unknown) {
  const capture = (request as { live?: { capture?: { poseAgeMs?: unknown } } })?.live?.capture
  const poseAgeMs = capture?.poseAgeMs
  if (poseAgeMs !== null) {
    expect(Number.isSafeInteger(poseAgeMs)).toBe(true)
    expect(poseAgeMs).toBeGreaterThanOrEqual(0)
    expect(poseAgeMs).toBeLessThanOrEqual(86_400_000)
  }
  expect(capture).toEqual({
    epoch: 0, acceptedPhotos: 0, lastAcceptedAgeMs: null, poseAgeMs, target: null, state: 'unknown',
  })
  return capture
}

export interface StartArScanOptions {
  /** Where to boot. Defaults to the scripted 8th Wall mock engine. */
  url?: string
  /**
   * Register a dialog handler BEFORE navigating, and accept (true) or dismiss
   * (false) what it raises. A short mock scan lands at `needs-rescan`, so
   * anything that then exports raises the low-quality confirm; Playwright
   * dismisses dialogs by default — which is itself the cancel path — so callers
   * that care say which one they want. Omit to leave dialogs alone.
   */
  confirmLowQuality?: boolean
  /**
   * Wait for points to accumulate before returning (default true). Set false
   * for specs where AR is expected not to reach a scan — a denied motion
   * permission, a failing session — or that do their own best-effort wait.
   */
  waitForPoints?: boolean
  /**
   * Leave auto-capture on, as the app has it by default. Off unless asked, so a spec decides which photos are taken;
   * with it on, photos are not uploaded until the scan is stopped.
   */
  autoCapture?: boolean
}

/**
 * Boot the mock AR runtime and drive it to a live, point-accumulating scan.
 */
export async function startArScan(page: Page, options: StartArScanOptions = {}): Promise<void> {
  const { url = '/?mock=xr8', confirmLowQuality, waitForPoints = true, autoCapture = false } = options

  if (!autoCapture) await page.addInitScript((key) => localStorage.setItem(key, 'off'), AUTO_CAPTURE_KEY)

  if (confirmLowQuality !== undefined) {
    page.on('dialog', (dialog) => {
      void (confirmLowQuality ? dialog.accept() : dialog.dismiss()).catch(() => {})
    })
  }

  await page.goto(url)

  // toBeEnabled, not toBeVisible: the button paints from static markup ~250ms
  // in, but ships disabled, and enablement is what marks its click handler as
  // live. Clicking on visibility used to land on nothing and be silently
  // dropped (that failed 3 runs out of 3).
  //
  // Enablement happens at the top of the boot, before the place list is back,
  // so this click can land first. Scan a room starts the walk at once either
  // way. The first pose opens the optional location window.
  // mock-start-tap-race.spec.ts holds the start window open on
  // purpose, and is where it is tested.
  await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
  await page.click('#start-ar-btn')

  if (waitForPoints) {
    await expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 30_000 })
  }
}
