/**
 * A new Place with no coordinates. Without a location the picker asks for coordinates to be typed in. A Save with them
 * left blank used to make the Place anyway, at 0, 0:
 * an empty number field reads '' and Number('') is 0, which passed the form's check (src/main.ts, createPlace).
 *
 * The page's geolocation is a fake whose callbacks the test calls (as tests/mock-place-picker-late-fix.spec.ts does). It
 * refuses once the form is open, so no fix fills the form and the redraw that answer brings is held until the form
 * closes: nothing rebuilds the sheet under the test. Every create is read and then refused, so the test server's Places
 * stay as they were even when a test fails.
 *
 * Runs under the chromium-mock project. Needs the Vite + servers up (npm start).
 *   npx playwright test --project=chromium-mock mock-place-picker-blank-coordinates --workers=1
 */
import { test, expect, type Page, type Request, type Route } from '@playwright/test'
import { AUTO_CAPTURE_KEY, GEOCODE_CONSENT_KEY, ONBOARDING_KEY } from '../src/shared/storage-keys'
import { GEOCODER_HOST } from '../src/geo/geocode-consent'

test.use({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' })

test.beforeEach(async ({ context }) => {
  await context.addInitScript(([onboarding, autoCapture, consentKey, consent]) => {
    window.localStorage.setItem(onboarding, '1')
    window.localStorage.setItem(autoCapture, 'off')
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

async function openNewPlaceForm(page: Page, { refuse = true } = {}): Promise<void> {
  await page.goto('/?mock=xr8')
  await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
  await page.click('#start-ar-btn')
  await expect(page.locator('#place-skip-btn')).toBeVisible({ timeout: 30_000 })
  await expect.poll(() => page.evaluate(() => (window as unknown as { __gps: { error: unknown } }).__gps.error !== null)).toBe(true)
  await page.click('#place-new-btn')
  await expect(page.locator('#place-new-popup')).toBeVisible({ timeout: 10_000 })
  await page.fill('#place-new-name', 'Back room')
  // Location is refused while the form is open: no fix will fill it.
  if (refuse) await page.evaluate(() => (window as unknown as { __gps: { error: (e: unknown) => void } }).__gps.error({ code: 1, message: 'User denied Geolocation' }))
}

const isCreate = (request: Request) => request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/projects')

/** Reads each create and refuses it, so no Place is made on the test server. */
async function readCreates(page: Page): Promise<Array<{ geoPose?: { lat?: number; lng?: number } }>> {
  const sent: Array<{ geoPose?: { lat?: number; lng?: number } }> = []
  await page.route('**/projects', async (route: Route) => {
    if (!isCreate(route.request())) return route.fallback()
    sent.push(route.request().postDataJSON())
    await route.abort()
  })
  return sent
}

test('a new Place with blank coordinates is not saved', async ({ page }) => {
  const creates = await readCreates(page)
  await openNewPlaceForm(page)
  await expect(page.locator('#place-new-lat')).toHaveValue('')
  await expect(page.locator('#place-new-lng')).toHaveValue('')
  await page.click('#place-new-save')
  await expect(page.locator('#place-new-status')).toHaveText('Enter a project name and valid latitude/longitude.')
  await expect(page.locator('#place-new-popup')).toBeVisible()
  expect(creates).toEqual([])
})

test('coordinates typed as 0, 0 are still sent as 0, 0', async ({ page }) => {
  const creates = await readCreates(page)
  await openNewPlaceForm(page)
  await page.fill('#place-new-lat', '0')
  await page.fill('#place-new-lng', '0')
  await page.click('#place-new-save')
  await expect.poll(() => creates.length).toBe(1)
  expect(creates[0]!.geoPose?.lat).toBe(0)
  expect(creates[0]!.geoPose?.lng).toBe(0)
})

test('a fix that comes after a refused Save fills the coordinates and takes the message away', async ({ page }) => {
  const creates = await readCreates(page)
  await openNewPlaceForm(page, { refuse: false })
  await page.click('#place-new-save')
  await expect(page.locator('#place-new-status')).toHaveText('Enter a project name and valid latitude/longitude.')
  await page.evaluate(() => (window as unknown as { __gps: { fix: (p: unknown) => void } }).__gps.fix({
    coords: { latitude: 51.5, longitude: -0.12, accuracy: 8, altitude: null, altitudeAccuracy: null, heading: null, speed: null },
    timestamp: Date.now(),
  }))
  await expect(page.locator('#place-new-lat')).toHaveValue('51.5')
  await expect(page.locator('#place-new-lng')).toHaveValue('-0.12')
  await expect(page.locator('#place-new-status')).toHaveText('')
  expect(creates).toEqual([])
})
