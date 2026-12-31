/**
 * Sending camera frames needs this device's yes (WP-15b, decision D15).
 *
 * The scanner streams pose-tagged camera photos to its Scan server so reconstruction jobs can build a model of the
 * room. A photograph of the inside of a home is personal data, so the stream asks first, stops at once when it is
 * turned off, and starts by itself only on a device that has already said yes. The rules are
 * unit-tested without a browser (tests/unit/node/wp-15b-*.test.ts); what needs one is that the real page asks when
 * Photos for 3D is turned on in More, in Your first room's words (A04), that a no sends nothing, that a yes starts the
 * stream and is kept with the Scan server it was given for, that turning the switch off in the side panel stops the
 * requests, and that with a yes on record a scan streams on its own, a scan outside a Place included.
 *
 * The browser tests count the requests the page makes to the server's session routes, rather than trusting the
 * button's colour.
 *
 * Run: npx playwright test --project=chromium-mock mock-keyframe-consent
 */
import { test, expect, type Page } from '@playwright/test'
import { KEYFRAME_CONSENT_KEY } from '../src/shared/storage-keys'
import { KEYFRAME_CONSENT_COPY, KEYFRAME_CONSENT_COPY_VERSION, firstRunWhere } from '../src/capture/keyframe-consent'
import { pressPhotosFor3d } from './support/scan-more'
import { startArScan, withoutSavedPlaces } from './support/start-scan'
import { openScanSheet } from './support/scan-sheet'

test.use({
  viewport: { width: 393, height: 852 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
})
// A Place that another test left on the shared server must not open its alignment over the walk.
test.beforeEach(withoutSavedPlaces)

/** The scripted scan, asking about photos as a phone's does. */
const ASKING = '/?mock=xr8&askphotos=1'

/** The POSTs the page makes to open a capture session and to send a frame. */
function watchSessionRequests(page: Page): { opened: () => number; frames: () => number } {
  let opened = 0
  let frames = 0
  page.on('request', (request) => {
    if (request.method() !== 'POST') return
    const path = new URL(request.url()).pathname
    if (path === '/sessions') opened += 1
    else if (/^\/sessions\/[^/]+\/keyframes$/.test(path)) frames += 1
  })
  return { opened: () => opened, frames: () => frames }
}

const storedConsent = (page: Page): Promise<{ state?: string; server?: string } | null> =>
  page.evaluate((key) => {
    const raw = window.localStorage.getItem(key)
    return raw ? JSON.parse(raw) as { state?: string; server?: string } : null
  }, KEYFRAME_CONSENT_KEY)

/** Shuts More. It is modal, so the side panel behind it takes no tap while it is up. */
async function closeScanMore(page: Page): Promise<void> {
  await page.locator('dialog.fp-more-sheet .fp-sheet-close').click()
  await expect(page.locator('dialog.fp-more-sheet')).toHaveCount(0)
}

test.describe('sending camera frames', () => {
  test.setTimeout(90_000)

  test('turning on Photos for 3D asks first, and Not now sends nothing and keeps nothing', async ({ page }) => {
    const requests = watchSessionRequests(page)
    await startArScan(page)

    await pressPhotosFor3d(page)
    const dialog = page.locator('dialog.fp-ask-photos')
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText(KEYFRAME_CONSENT_COPY.firstRun.title)
    await expect(dialog).toContainText(KEYFRAME_CONSENT_COPY.firstRun.body)
    // It names the host the photos go to, which here is the page's own.
    await expect(dialog).toContainText(firstRunWhere(new URL(page.url()).host))
    await expect(page.locator('#keyframe-consent-allow')).toHaveText(KEYFRAME_CONSENT_COPY.firstRun.ask)
    await expect(page.locator('#keyframe-consent-decline')).toHaveText(KEYFRAME_CONSENT_COPY.decline)

    await page.click('#keyframe-consent-decline')
    await expect(dialog).toHaveCount(0)
    await page.waitForTimeout(2_000)
    expect(requests.opened(), 'no session was opened for a no').toBe(0)
    await expect(page.locator('#stream-btn')).not.toHaveClass(/active/)
    expect(await storedConsent(page), 'declining records nothing: the person is not asked to decide twice by accident').toBeNull()
  })

  test('Send photos for 3D starts the stream and the answer is kept on this device', async ({ page }) => {
    const requests = watchSessionRequests(page)
    await startArScan(page)

    await pressPhotosFor3d(page)
    await page.click('#keyframe-consent-allow')
    await expect(page.locator('#stream-btn')).toHaveClass(/active/, { timeout: 15_000 })
    expect(requests.opened()).toBe(1)
    expect((await storedConsent(page))?.state).toBe('granted')
    expect((await storedConsent(page))?.server, 'the yes names the Scan server it was given for').toBe(new URL(page.url()).origin)

    // The side panel's row says the same, and the switch is on.
    await closeScanMore(page)
    await openScanSheet(page, 'settings')
    await expect(page.locator('#keyframe-consent-switch')).toHaveAttribute('aria-checked', 'true')
    await expect(page.locator('#keyframe-consent-line')).toHaveText(KEYFRAME_CONSENT_COPY.line)
  })

  test('turning the switch off in the side panel stops sending at once and says what became of what was sent', async ({ page }) => {
    const requests = watchSessionRequests(page)
    await startArScan(page)
    await pressPhotosFor3d(page)
    await page.click('#keyframe-consent-allow')
    await expect(page.locator('#stream-btn')).toHaveClass(/active/, { timeout: 15_000 })

    await closeScanMore(page)
    await openScanSheet(page, 'settings')
    const toggle = page.locator('#keyframe-consent-switch')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await expect(page.locator('#stream-btn')).not.toHaveClass(/active/)
    await expect(page.locator('#keyframe-consent-result')).toHaveText(KEYFRAME_CONSENT_COPY.stopped)
    expect((await storedConsent(page))?.state).toBe('withdrawn')

    const sentAtStop = requests.frames()
    await page.waitForTimeout(3_000)
    expect(requests.frames(), 'not one more frame left the phone after it was turned off').toBe(sentAtStop)
  })

  test('a walk asks at its start where this server was never answered, and Not now is remembered and shown', async ({ page }) => {
    const requests = watchSessionRequests(page)
    // A mock scan does not ask unless a test wants it to, so that the other specs start with the camera uncovered.
    await startArScan(page, { url: ASKING })
    const dialog = page.locator('dialog.fp-ask-photos')
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText(KEYFRAME_CONSENT_COPY.firstRun.body)
    await page.click('#keyframe-consent-decline')
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('.fp-cam-sending')).toContainText('No 3D photos')
    expect(requests.opened(), 'no session was opened for a no').toBe(0)
    expect(await storedConsent(page), 'Not now is not an answer').toBeNull()

    // The next walk does not ask again, and still says that no photos are being sent.
    await startArScan(page, { url: ASKING })
    await expect(page.locator('.fp-cam-sending')).toContainText('No 3D photos')
    await expect(dialog).toHaveCount(0)

    // A tap there asks, and a yes sends from then on.
    await page.locator('.fp-cam-sending').click()
    await page.click('#keyframe-consent-allow')
    await expect.poll(() => requests.opened(), { timeout: 15_000 }).toBe(1)
    await expect(page.locator('.fp-cam-sending')).not.toContainText('No 3D photos')
    expect((await storedConsent(page))?.state).toBe('granted')
  })

  test('with a yes on record, a scan outside a Place streams on its own', async ({ page }) => {
    // A yes is for the Scan server the dialog named, which here is the page's own: the record names it, as a yes in the dialog does.
    await page.addInitScript(([key, copyVersion]) => {
      window.localStorage.setItem(key as string, JSON.stringify({
        state: 'granted',
        at: '2026-11-16T09:00:00.000Z',
        copyVersion,
        server: window.location.origin,
      }))
    }, [KEYFRAME_CONSENT_KEY, KEYFRAME_CONSENT_COPY_VERSION])
    const requests = watchSessionRequests(page)
    await startArScan(page)
    // startArScan skips the Place picker, so this scan is in no Place: a yes on record is enough.
    await expect.poll(() => requests.opened(), { timeout: 15_000 }).toBe(1)
    await expect(page.locator('#stream-btn')).toHaveClass(/active/)
    await openScanSheet(page, 'settings')
    await expect(page.locator('#keyframe-consent-switch')).toHaveAttribute('aria-checked', 'true')
  })
})
