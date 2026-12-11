/**
 * The Place picker when the first fix comes late, as it does in the Android app when the person takes a while over
 * Android's location prompt: the WebView's watchPosition timeout runs while that prompt is up, so a timeout comes first
 * and the fix after it (src/geo/geo-tracker.ts, GEO_TIMEOUT).
 *
 * The page's geolocation is a fake whose callbacks the test calls, so the order is the test's: a timeout, then a fix.
 * A timeout used to be taken for "no location": the list was drawn once without one and never again, so the picker said
 * "Location unavailable" while the phone had a fix. And the one redraw rebuilt the sheet under a person typing a new
 * Place, which closed the form and lost what they had typed.
 *
 * Runs under the chromium-mock project. Needs the Vite + servers up (npm start).
 *   npx playwright test --project=chromium-mock mock-place-picker-late-fix --workers=1
 */
import { test, expect, type Page } from '@playwright/test'
import { AUTO_CAPTURE_KEY, GEOCODE_CONSENT_KEY, ONBOARDING_KEY } from '../src/shared/storage-keys'
import { GEOCODER_HOST } from '../src/geo/geocode-consent'

test.use({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' })

test.beforeEach(async ({ context }) => {
  await context.addInitScript(([onboarding, autoCapture, consentKey, consent]) => {
    window.localStorage.setItem(onboarding, '1')
    window.localStorage.setItem(autoCapture, 'off')
    // No address lookups: the consent card would otherwise come up over the sheet with the first fix.
    window.localStorage.setItem(consentKey, consent)
    type Callback = (value: unknown) => void
    const gps: { fix: Callback | null; error: Callback | null } = { fix: null, error: null }
    ;(window as unknown as { __gps: typeof gps }).__gps = gps
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        watchPosition(fix: Callback, error: Callback) {
          gps.fix = fix
          gps.error = error
          return 1
        },
        clearWatch() {},
        getCurrentPosition() {},
      },
    })
  }, [ONBOARDING_KEY, AUTO_CAPTURE_KEY, GEOCODE_CONSENT_KEY, JSON.stringify({ host: GEOCODER_HOST, allowed: false })] as const)
})

async function openPicker(page: Page): Promise<void> {
  await page.goto('/?mock=xr8')
  await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
  await page.click('#start-ar-btn')
  await expect(page.locator('#place-skip-btn')).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => page.evaluate(() => (window as unknown as { __gps: { fix: unknown } }).__gps.fix !== null)).toBe(true)
}

const timeout = (page: Page) =>
  page.evaluate(() => (window as unknown as { __gps: { error: (e: unknown) => void } }).__gps.error({ code: 3, message: 'Timeout expired' }))

const fix = (page: Page) =>
  page.evaluate(() => (window as unknown as { __gps: { fix: (p: unknown) => void } }).__gps.fix({
    coords: { latitude: 51.5, longitude: -0.12, accuracy: 8, altitude: null, altitudeAccuracy: null, heading: null, speed: null },
    timestamp: Date.now(),
  }))

test('a timeout and then a fix: the picker shows the fix', async ({ page }) => {
  await openPicker(page)
  await timeout(page)
  await fix(page)
  await expect(page.locator('#place-location-status')).toContainText('51.50000, -0.12000')
})

test('a fix that comes while a new Place is being typed keeps the form and its text, then shows once the form closes', async ({ page }) => {
  await openPicker(page)
  await page.click('#place-new-btn')
  await page.fill('#place-new-name', 'Back room')
  await timeout(page)
  await fix(page)
  // Give the redraw it would have been a moment to land.
  await page.waitForTimeout(500)
  await expect(page.locator('#place-new-popup')).toBeVisible()
  await expect(page.locator('#place-new-name')).toHaveValue('Back room')
  // The fix still reaches the form's empty coordinates: blank ones would save the Place at 0, 0.
  await expect(page.locator('#place-new-lat')).toHaveValue('51.5')
  await expect(page.locator('#place-new-lng')).toHaveValue('-0.12')
  await page.click('#place-new-close')
  await expect(page.locator('#place-location-status')).toContainText('51.50000, -0.12000')
})

test('a fix that comes while the nearby list is open leaves it open, then shows once it closes', async ({ page }) => {
  await openPicker(page)
  await page.click('#place-nearby-btn')
  await timeout(page)
  await fix(page)
  await page.waitForTimeout(500)
  await expect(page.locator('#place-nearby-popup')).toBeVisible()
  await page.click('#place-nearby-close')
  await expect(page.locator('#place-location-status')).toContainText('51.50000, -0.12000')
})
