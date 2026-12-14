/**
 * Regression test for a real-device failure caught 2026-08-26 on an XREAL
 * companion device.
 *
 * `navigator.xr.isSessionSupported('immersive-ar')` answered true — the
 * WebXR *API* is present — but `requestSession('immersive-ar', ...)`
 * rejected with "The specified session configuration is not supported",
 * because the device has no ARCore installed to actually back a session.
 * isSessionSupported() only promises the API exists, never that a backing AR
 * service does.
 *
 * The permission banner already reported this correctly. The bug was that
 * capture-btn / stream-btn / auto-capture-btn / person-capture-btn are wired
 * up in section 4 of main(), before provider.start() ever runs, and stayed
 * fully interactive after it failed. Tapping "Stream keyframes" opened a real
 * server session and flipped the status to "Streaming keyframes — walk the
 * room" — confident, active-looking UI with no scanner.start() behind it, so
 * no frame would ever arrive to correct it. The session sat open forever
 * with keyframeCount: 0.
 *
 * Run: npx playwright test --project=chromium-mock mock-webxr-session-failure
 */
import { test, expect } from '@playwright/test'

test.describe('WebXR session-start failure', () => {
  test.setTimeout(60_000)

  test('a requestSession rejection disables the capture controls instead of leaving them live', async ({ page }) => {
    // Stubs navigator.xr to reproduce the exact real-device shape: the API
    // exists and claims support, but starting a session fails. Installed via
    // addInitScript so it exists before any of the page's own scripts run —
    // in particular before main()'s support probe.
    await page.addInitScript(() => {
      const fakeXR = {
        isSessionSupported: async () => true,
        requestSession: async () => {
          throw new DOMException(
            'The specified session configuration is not supported.',
            'NotSupportedError',
          )
        },
      }
      Object.defineProperty(navigator, 'xr', { value: fakeXR, configurable: true })
    })

    // ?ar=webxr forces the native path (skips 8th Wall / xr.js entirely),
    // matching the real device — this app has no WebXR-scanner fallback to
    // 8th Wall once forced, so the failure has nowhere else to go but here.
    // &onboarding=0 skips the first run, which otherwise covers the start
    // screen and intercepts the very first click. The boot skips it under
    // ?mock= normally, but this test does not set ?mock=: it stubs
    // navigator.xr itself instead of using the iwer/xr8 mock hooks.
    await page.goto('/?ar=webxr&onboarding=0')

    // Scan a room starts the walk at once, with no sheet first (docs/factory/29-footprint-redesign/0004).
    await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
    await page.locator('#start-ar-btn').click()

    // The banner must explain the failure and offer the way out, and must not
    // claim a camera-permission problem this device never had.
    //
    // It used to assert the raw exception text ("session configuration is not
    // supported") appeared on screen. That was the bug, not the contract: a
    // person who cannot run AR was handed a WebXR internals string, no retry,
    // and no route to the one path their device CAN do. The raw message still
    // goes to console.error for whoever is debugging; what reaches the screen
    // is now a consequence plus a next step. Asserting the exception text here
    // would re-require the defect.
    //
    // The way out is matched by what it IS, not by a label. It used to be
    // /Upload Content/, the label on a start-screen card until #223, and Home
    // names Video and Photos now; preflight.ts deliberately names no control.
    const banner = page.locator('#permission-error-msg')
    await expect(banner).toContainText('AR could not start', { timeout: 15_000 })
    await expect(banner, 'the banner must point at the path this device can still use')
      .toContainText(/video or photos/i)
    await expect(banner, 'this device never hit a permission prompt — do not claim one')
      .not.toContainText(/permission|denied|blocked/i)

    // The shutter and Photos for 3D's switch must be disabled, not merely
    // present in the DOM, which the old bug's buttons always were. The switch
    // is checked in its hidden holder, with More shut, where the headset
    // panel presses it.
    for (const id of ['capture-btn', 'stream-btn']) {
      await expect(page.locator(`#${id}`), `#${id} must be disabled after a failed AR start`)
        .toBeDisabled({ timeout: 5_000 })
    }

    // The regression itself: a disabled <button> suppresses click events —
    // including scripted ones — so this proves the handler cannot fire, not
    // just that the button looks disabled. A live switch would ask to send
    // photos (this browser never agreed) and then open a server session.
    // The start screen covers the camera after a failed start, so the tap is scripted, as the app's own panel does.
    let opened = 0
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/sessions') opened += 1
    })
    await page.evaluate(() => (document.getElementById('stream-btn') as HTMLButtonElement).click())
    await page.waitForTimeout(3_000)
    await expect(page.locator('#keyframe-consent-allow'), 'no question about sending photos').toHaveCount(0)
    expect(opened, 'no server session was opened').toBe(0)

    // More's rows that start a capture say why they can't, rather than offering a tap that does nothing. More is
    // opened by a scripted tap too, for the same reason.
    await page.evaluate(() => (document.getElementById('scan-more-btn') as HTMLButtonElement).click())
    const more = page.locator('dialog.fp-more-sheet[open]')
    await expect(more).toBeVisible()
    for (const id of ['add-thing-btn', 'person-capture-btn']) {
      await expect(more.locator(`#${id}`), `More's #${id} must be unavailable after a failed AR start`).toHaveAttribute('aria-disabled', 'true')
      await expect(more.locator(`#${id} .fp-row-reason`)).toHaveText('AR did not start — live capture is unavailable')
    }
    await expect(more.locator('#stream-btn')).toBeDisabled()
    await more.locator('.fp-sheet-close').click()
    await expect(page.locator('dialog.fp-more-sheet')).toHaveCount(0)

    // Navigation controls are deliberately left alone — they don't imply a
    // live session and stay useful (the scan's Things, Finish) after a failure.
    await expect(page.locator('#things-btn')).toBeEnabled()
    await expect(page.locator('#stop-scan-btn'), 'the way out stays after a failed start').toBeEnabled()
  })
})
