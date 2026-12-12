/**
 * A new Place with no coordinates. Without a location the picker asks for coordinates to be typed in. A Save with them
 * left blank used to make the Place anyway, at 0, 0:
 * an empty number field reads '' and Number('') is 0, which passed the form's check (src/main.ts, createPlace).
 *
 * The page's geolocation is a fake that refuses, so no fix fills the form.
 *
 * Runs under the chromium-mock project. Needs the Vite + servers up (npm start).
 *   npx playwright test --project=chromium-mock mock-place-picker-blank-coordinates --workers=1
 */
import { test, expect, type Page, type Request } from '@playwright/test'
import { AUTO_CAPTURE_KEY, GEOCODE_CONSENT_KEY, ONBOARDING_KEY } from '../src/shared/storage-keys'
import { GEOCODER_HOST } from '../src/geo/geocode-consent'

test.use({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' })

test.beforeEach(async ({ context }) => {
  await context.addInitScript(([onboarding, autoCapture, consentKey, consent]) => {
    window.localStorage.setItem(onboarding, '1')
    window.localStorage.setItem(autoCapture, 'off')
    window.localStorage.setItem(consentKey, consent)
    type Callback = (value: unknown) => void
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        watchPosition(_fix: Callback, error: Callback) {
          setTimeout(() => error({ code: 1, message: 'User denied Geolocation' }), 0)
          return 1
        },
        clearWatch() {},
        getCurrentPosition(_fix: Callback, error: Callback) {
          setTimeout(() => error({ code: 1, message: 'User denied Geolocation' }), 0)
        },
      },
    })
  }, [ONBOARDING_KEY, AUTO_CAPTURE_KEY, GEOCODE_CONSENT_KEY, JSON.stringify({ host: GEOCODER_HOST, allowed: false })] as const)
})

async function openNewPlaceForm(page: Page): Promise<void> {
  await page.goto('/?mock=xr8')
  await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
  await page.click('#start-ar-btn')
  await expect(page.locator('#place-skip-btn')).toBeVisible({ timeout: 30_000 })
  await page.click('#place-new-btn')
  await expect(page.locator('#place-new-popup')).toBeVisible({ timeout: 10_000 })
  await page.fill('#place-new-name', 'Back room')
}

const isCreate = (request: Request) => request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/projects')

test('a new Place with blank coordinates is not saved', async ({ page }) => {
  const creates: string[] = []
  page.on('request', (request) => { if (isCreate(request)) creates.push(request.url()) })
  await openNewPlaceForm(page)
  await expect(page.locator('#place-new-lat')).toHaveValue('')
  await expect(page.locator('#place-new-lng')).toHaveValue('')
  await page.click('#place-new-save')
  await expect(page.locator('#place-new-status')).toHaveText('Enter a project name and valid latitude/longitude.')
  await expect(page.locator('#place-new-popup')).toBeVisible()
  expect(creates).toEqual([])
})

test('coordinates typed as 0, 0 are still sent as 0, 0', async ({ page }) => {
  let sent: { geoPose?: { lat?: number; lng?: number } } | null = null
  // The Place is not made: the request is read, then refused, so the test server's Places stay as they were.
  await page.route('**/projects', async (route) => {
    if (!isCreate(route.request())) return route.fallback()
    sent = route.request().postDataJSON()
    await route.abort()
  })
  await openNewPlaceForm(page)
  await page.fill('#place-new-lat', '0')
  await page.fill('#place-new-lng', '0')
  await page.click('#place-new-save')
  await expect.poll(() => sent).not.toBeNull()
  expect(sent!.geoPose?.lat).toBe(0)
  expect(sent!.geoPose?.lng).toBe(0)
})
