/**
 * Motion/orientation permission denial must be visible.
 *
 * Regression: what says so fired only from a `catch`. But iOS's
 * `DeviceOrientationEvent.requestPermission()` **resolves** with the string
 * `'denied'` — it rejects only when called outside a user gesture. The
 * resolved values were awaited and discarded, so a user who tapped
 * "Don't Allow" was told nothing and landed in a session that never tracks,
 * staring at "Move camera to initialise tracking…" with nothing to explain it.
 * `../docs/product/UX_FLOW.md` §3.2 item 3 was written to kill exactly this path.
 * Since wave 29's 0016 the walk does not start without motion access: Motion
 * access is off (A32c) opens over Home instead of a banner over the camera.
 *
 * Each test installs the API it wants via `addInitScript` before the app's
 * module runs. Do not rely on the browser lacking `requestPermission`: newer
 * Chromium builds ship it, so the
 * no-API case removes it explicitly.
 *
 * Run: npx playwright test --project=chromium-mock mock-motion-permission
 */
import { test, expect, type Page } from '@playwright/test'
import { startArScan } from './support/start-scan'

test.use({
  viewport: { width: 393, height: 852 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
})

/** Install an iOS-style permission API that answers with `outcome`. */
async function stubPermissionApi(page: Page, outcome: 'granted' | 'denied' | 'reject'): Promise<void> {
  await page.addInitScript((result) => {
    const respond = () => result === 'reject'
      ? Promise.reject(new Error('requestPermission requires a user gesture'))
      : Promise.resolve(result)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(DeviceOrientationEvent as any).requestPermission = respond
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(DeviceMotionEvent as any).requestPermission = respond
  }, outcome)
}

async function startAR(page: Page): Promise<void> {
  // waitForPoints: false — the whole point of these cases is that AR may never
  // reach a scan, so the camera's point count is not the signal to wait on. The page that says why is.
  await startArScan(page, { waitForPoints: false })
}

test.describe('motion permission', () => {
  test.setTimeout(90_000)

  test('a denial the user taps is surfaced, not swallowed', async ({ page }) => {
    await stubPermissionApi(page, 'denied')
    await startAR(page)

    const why = page.locator('#cant-start')
    await expect(why).toHaveAttribute('data-problem', 'motion', { timeout: 15_000 })
    await expect(why).toContainText('Motion & Orientation')
    await expect(page.locator('#camera-hud'), 'the camera does not open').toBeHidden()
  })

  test('a rejected request is surfaced too', async ({ page }) => {
    // The other failure mode: the promise rejects rather than resolving
    // 'denied'. The user is equally without motion access, so they get the
    // same guidance — this is the path the old catch-only code did cover.
    await stubPermissionApi(page, 'reject')
    await startAR(page)

    await expect(page.locator('#cant-start')).toHaveAttribute('data-problem', 'motion', { timeout: 15_000 })
  })

  test('granting starts the walk', async ({ page }) => {
    await stubPermissionApi(page, 'granted')
    await startAR(page)

    // Give the scan a moment to get going: a page that appears late would
    // be just as wrong as one that never appears.
    await expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 30_000 })
    await expect(page.locator('#cant-start')).toHaveCount(0)
  })

  test('a browser with neither sensor event constructor starts the walk', async ({ page }) => {
    await page.addInitScript(() => {
      Reflect.deleteProperty(window, 'DeviceOrientationEvent')
      Reflect.deleteProperty(window, 'DeviceMotionEvent')
    })
    await startArScan(page)
    await expect(page.locator('#cant-start')).toHaveCount(0)
  })

  test('without orientation events the remaining motion permission is still required', async ({ page }) => {
    await page.addInitScript(() => {
      Reflect.deleteProperty(window, 'DeviceOrientationEvent')
      Object.assign(DeviceMotionEvent, { requestPermission: () => Promise.resolve('denied') })
    })
    await startAR(page)
    await expect(page.locator('#cant-start')).toHaveAttribute('data-problem', 'motion', { timeout: 15_000 })
  })

  test('a platform without the API starts the walk', async ({ page }) => {
    // Android and desktop have no requestPermission at all. There is nothing
    // to grant, so nothing to warn about — the filter that drops the absent
    // calls is what keeps this quiet. Remove the method explicitly, because
    // this browser may ship it.
    await page.addInitScript(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      delete (DeviceOrientationEvent as any).requestPermission
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      delete (DeviceMotionEvent as any).requestPermission
    })
    await startAR(page)

    await expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 30_000 })
    await expect(page.locator('#cant-start')).toHaveCount(0)
  })
})
