/**
 * FTUE (first-time user experience) test: Home's ways in.
 *
 * Home (A06, A07; docs/factory/29-footprint-redesign/0004) pins Scan a room at its foot and lists the other ways to
 * scan above it. This checks that each way in works:
 *   - the live path   : #start-ar-btn (Scan a room) starts live AR (?mock=xr8, points
 *                       accumulate in #camera-hud's data-points), with no sheet first
 *   - the upload path : Video and Photos (#home-way-video, #home-way-photos) open their page; a
 *                       video chosen there and sent POSTs to the REAL
 *                       /ingest-video route on the isolated mock server (a
 *                       tiny fake blob, never a real video). We assert the
 *                       request reaches the route (a non-404 response) rather
 *                       than intercepting it.
 *   - onboarding overlay shows once, then not again (localStorage). Since
 *     wave 29 a new phone opens on the first run instead and the overlay is
 *     what Help opens; the first run's own once-only check is in
 *     tests/mock-footprint-first-run.spec.ts
 *
 * What Home says, and in which order, is tests/mock-footprint-home.spec.ts's.
 *
 * Mobile iPhone-15 viewport, chromium-mock project.
 *
 * Run: npx playwright test --project=chromium-mock mock-ftue
 */
import { test, expect } from '@playwright/test'
import { ONBOARDING_KEY } from '../src/shared/storage-keys'
import { pressWay } from './support/home'

// iPhone-15-ish viewport on the chromium-mock browser (a webkit device
// descriptor can't be used under the chromium project, so set the metrics
// explicitly), matching mock-ui-mobile.spec.ts.
test.use({
  viewport: { width: 393, height: 852 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
})

test.describe('FTUE: Home\'s ways in', () => {
  test.setTimeout(90_000)

  test('Scan a room and the upload ways are on Home, each a button of its own', async ({ page }) => {
    await page.goto('/?mock=xr8')

    const scan = page.locator('#start-ar-btn')
    const video = page.locator('#home-way-video')
    const photos = page.locator('#home-way-photos')

    await expect(scan).toBeVisible({ timeout: 15_000 })
    await expect(scan).toBeEnabled({ timeout: 30_000 })
    await page.getByRole('button', { name: 'More ways to scan' }).click()
    await expect(video).toBeVisible()
    await expect(photos).toBeVisible()

    // All at Home's foot: Scan a room is the bar's, and Photos and Video are under More ways to scan.
    await expect(scan).toHaveAccessibleName('Scan a room')
    await expect(page.locator('#start-screen .fp-pinned #start-ar-btn')).toHaveCount(1)
    await expect(page.locator('#home-ways #home-way-video')).toHaveCount(1)
    await expect(page.locator('#home-ways #home-way-photos')).toHaveCount(1)
    await expect(video.locator('.fp-way-title')).toHaveText('Video')
    await expect(photos.locator('.fp-way-title')).toHaveText('Photos')

    // The tap targets: at least 52 px for the main one and 48 px for the others.
    expect((await scan.boundingBox())!.height).toBeGreaterThanOrEqual(52)
    expect((await video.boundingBox())!.height).toBeGreaterThanOrEqual(48)
    expect((await photos.boundingBox())!.height).toBeGreaterThanOrEqual(48)

    expect(await video.evaluate((el) => el.tagName)).toBe('BUTTON')
    expect(await photos.evaluate((el) => el.tagName)).toBe('BUTTON')

    // #start-ar-btn stays a <button>, which the iOS motion-permission request needs: a real user gesture.
    expect(await scan.evaluate((el) => el.tagName)).toBe('BUTTON')
  })

  test('Scan button ships not-pressable and is enabled once its handler is live', async ({ page, request }) => {
    // Half one — what index.html *ships*, asserted against the served markup
    // rather than a live page. main() now enables the button ~300ms after
    // load, so a browser-side assertion of the pre-boot state would be a race
    // against that (it was a comfortable ~6.5s window only while the handler
    // was attached at the end of the boot, which is the bug that was fixed).
    const html = await (await request.get('/')).text()
    const startBtnTag = /<button id="start-ar-btn"[^>]*>/.exec(html)?.[0] ?? ''
    expect(startBtnTag, '#start-ar-btn tag in the served markup').toContain('disabled')
    expect(startBtnTag).toContain('aria-busy="true"')
    expect(html).toMatch(/class="start-path-status[ "]/)

    // Half two — it does not stay that way. Enablement is the signal that a
    // tap will now be honoured, and it lands during the boot, not after it.
    await page.goto('/?mock=xr8')
    const scan = page.locator('#start-ar-btn')
    await expect(scan).toBeEnabled({ timeout: 30_000 })
    await expect(scan).not.toHaveAttribute('aria-busy', 'true')
    // The "Preparing…" line is words for a screen reader while the button can't be pressed. Once it can, the button
    // is named by what it does, and nothing else.
    await expect(scan).toHaveAccessibleName('Scan a room')
  })

  test('Scan path starts live AR and points accumulate', async ({ page }) => {
    await page.goto('/?mock=xr8')
    // toBeEnabled, not toBeVisible: the button paints from static markup
    // ~250ms in, but ships disabled, and enablement is what marks its click
    // handler as live. Clicking on visibility used to land on nothing and be
    // silently dropped (this test failed 3 runs out of 3 that way).
    //
    // Enablement happens at the top of the boot, before the place list is
    // back, so this click can land first. Scan a room starts the walk in the
    // place Home shows either way, with no sheet first (decision 2). Whether
    // the click lands early here is down to the boot's timing; that window is
    // held open on purpose, and tested, in mock-start-tap-race.spec.ts.
    await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
    await page.click('#start-ar-btn')

    // Home goes and the mock SLAM engine accumulates points.
    await expect(page.locator('#start-screen')).toHaveCount(0, { timeout: 10_000 })
    await expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 20_000 })
    const pts = await page.locator('#camera-hud').getAttribute('data-points')
    expect(parseInt(pts ?? '0', 10)).toBeGreaterThan(0)
  })

  test('Upload path POSTs the picked video to the real /ingest-video route', async ({ page }) => {
    // Watch the network for the real POST — no interception. Against the
    // isolated mock server the tiny fake blob fails ffmpeg extraction and the
    // route returns 500, which still proves the request reached the real route
    // (a non-404). The point is the wiring, not a successful reconstruction.
    let ingestStatus: number | null = null
    page.on('response', (resp) => {
      if (resp.url().endsWith('/ingest-video') && resp.request().method() === 'POST') {
        ingestStatus = resp.status()
      }
    })

    // The mock server builds nothing, so its report is stubbed: without a stage to build with, the page takes no video.
    await page.route('**/capabilities?versions=0', (route) => route.fulfill({ json: { pipelines: [{ id: 'capture-inference', status: 'ready' }, { id: 'lingbot-map-reconstruct', status: 'ready' }] } }))
    await page.goto('/?mock=xr8')
    await pressWay(page, 'video')
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 20_000 }),
      page.locator('#upload-choose').click(),
    ])
    expect(await chooser.element().getAttribute('accept')).toBe('video/*')

    // Feed a tiny fake blob through it.
    await chooser.setFiles({
      name: 'walkthrough.webm',
      mimeType: 'video/webm',
      buffer: Buffer.from('fake-video-bytes'),
    })
    await page.locator('#upload-change-saves').click()
    await page.locator('#upload-room-name').fill('Walkthrough')
    await page.locator('#upload-saves-done').click()
    await page.locator('#upload-send').click()

    // The real route answers (any non-404 status proves the POST landed there).
    await expect.poll(() => ingestStatus, { timeout: 20_000 }).not.toBeNull()
    expect(ingestStatus).not.toBe(404)

    // The page says how it ended: the room's page for a 202, or the card for an answer that isn't one.
    await expect(page.locator('#room-page, #upload-refused, #upload-no-answer')).toBeVisible({ timeout: 20_000 })
  })

  test('on a short phone both ends of setup are reachable and the scanner stays covered', async ({ page }) => {
    await page.setViewportSize({ width: 568, height: 320 })
    await page.goto('/?mock=xr8&onboarding=1')
    const overlay = page.locator('#onboarding-overlay')
    const next = overlay.getByRole('button', { name: 'Continue' })
    await expect(next).toBeVisible({ timeout: 15_000 })
    await expect(overlay).toHaveCSS('background-color', /^rgb\(/)
    await next.click()
    const title = overlay.getByText('Walk slowly', { exact: true })
    await title.scrollIntoViewIfNeeded()
    await expect(title).toBeInViewport({ ratio: 1 })
    await next.scrollIntoViewIfNeeded()
    await expect(next).toBeInViewport({ ratio: 1 })
    await next.click()
    await expect(overlay).toBeHidden()
  })

  test('onboarding shows once, then not again', async ({ page }) => {
    const overlay = page.locator('#onboarding-overlay')

    // First visit (onboarding forced on under the mock runtime): overlay shows.
    await page.goto('/?mock=xr8&onboarding=1')
    await expect(overlay).toBeVisible({ timeout: 15_000 })

    // Step through every step until the overlay closes, rather than a hardcoded
    // count: it already went 3 → 5 once (fd6d459) and silently broke this test.
    const nextBtn = page.locator('#onboard-next-btn')
    for (let i = 0; i < 10 && await overlay.isVisible(); i++) {
      await expect(nextBtn).toHaveText('Continue')
      await nextBtn.click()
    }
    await expect(overlay).toBeHidden({ timeout: 5_000 })

    const flag = await page.evaluate((key) => localStorage.getItem(key), ONBOARDING_KEY)
    expect(flag).toBe('1')

    // Reload with the same forced-on flag: because localStorage records the
    // completion, onboarding must NOT reappear.
    await page.goto('/?mock=xr8&onboarding=1')
    await expect(page.locator('#start-ar-btn')).toBeVisible({ timeout: 15_000 })
    await expect(overlay).toBeHidden()
  })
})
