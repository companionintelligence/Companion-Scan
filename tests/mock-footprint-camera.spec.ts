/**
 * The camera during a walk (wave 29, docs/factory/29-footprint-redesign/0007) in Chromium at 411 x 960, on the mock
 * 8th Wall engine: the timer, the coach and the footprint as the walk goes; Finish at Ready; a room too dark to scan;
 * the map sheet over the running camera, closed with Back; and the names and dots over 80 things. Each state is
 * screenshotted to the test's output folder, to set beside the mockups (A09, A10, A10b, A11, A12).
 *
 * The mock engine walks a lit room and never reaches Ready, so the page's test hooks (`__playwright_hooks`, installed
 * under ?mock= only) hold the walk dark or at Ready and place things in front of the camera. The coach's order and
 * pace, the names' layout and the HUD's words are unit-tested in tests/unit/node/footprint_camera.test.ts.
 *
 * Run: npx playwright test --project=chromium-mock mock-footprint-camera
 */
import { test, expect, type Page } from '@playwright/test'
import { COACH_COPY } from '../src/capture/coach'
import { AR_NAME_MS, AR_ZONE_BOTTOM_PX, AR_ZONE_TOP_PX } from '../src/ui/ar-marks'
import { CAMERA_COPY } from '../src/ui/fp/camera-copy'
import { MAP_NOTE } from '../src/ui/fp/camera'
import { FOOTPRINT_PAUSED } from '../src/ui/fp/footprint'
import { AUTO_CAPTURE_KEY } from '../src/shared/storage-keys'
import { startArScan, withoutSavedPlaces } from './support/start-scan'
import { keepScanning, openFinish } from './support/finish.ts'
import { pageZoom, pinch } from './support/touch'

test.use({
  viewport: { width: 411, height: 960 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
})

interface Hooks {
  holdCamera(held: { lighting?: string, verdict?: string } | null): void
  placeThings(things: Array<{ label: string, x: number, y: number, z: number, confidence?: number, fallback?: boolean }>): Promise<boolean>
}

const hud = (page: Page) => page.locator('#camera-hud')
const coach = (page: Page) => page.locator('#camera-hud .fp-coach-line')
const timer = (page: Page) => page.locator('#camera-hud .fp-cam-timer')
const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), animations: 'disabled' })

function hold(page: Page, held: { lighting?: string, verdict?: string } | null): Promise<void> {
  return page.evaluate((h) => (window as unknown as { __playwright_hooks: Hooks }).__playwright_hooks.holdCamera(h), held)
}

/**
 * Things in front of the mock camera, which stands at z 2.4, 1.5 m up, looking down -z, and slides 1.2 m either side
 * of x 0. A thing 10 m out stays in the picture all the way across.
 */
function place(page: Page, things: Parameters<Hooks['placeThings']>[0]): Promise<boolean> {
  return page.evaluate((list) => (window as unknown as { __playwright_hooks: Hooks }).__playwright_hooks.placeThings(list), things)
}

/** The timer's seconds. */
async function seconds(page: Page): Promise<number> {
  const [m, s] = ((await timer(page).textContent()) ?? '0:00').split(':').map(Number)
  return m! * 60 + s!
}

type Box = { x: number, y: number, width: number, height: number }
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/**
 * Where everything `selector` matches is drawn, found and measured in one go. A locator finds the elements first and
 * measures them in a second call. The camera redraws its marks in between, and one that has gone measures as a box at 0, 0.
 */
async function boxesOf(page: Page, selector: string): Promise<Box[]> {
  return page.evaluate((wanted) => [...document.querySelectorAll(wanted)].map((el) => {
    const r = el.getBoundingClientRect()
    return { x: r.x, y: r.y, width: r.width, height: r.height }
  }), selector)
}

test.describe('the camera during a walk', () => {
  test.setTimeout(120_000)
  test.beforeEach(withoutSavedPlaces)

  test('no shutter at any moment of a walk that takes its own photos, from the first draw to Finish', async ({ page }) => {
    // Every state the shutter has been in since the camera was built, not only the ones a test happens to look at.
    await page.addInitScript(() => {
      const seen = window as unknown as { shutterShown: number }
      seen.shutterShown = 0
      const look = (): void => {
        const shutter = document.getElementById('capture-btn')
        if (shutter && !shutter.hidden) seen.shutterShown++
      }
      new MutationObserver(look).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] })
    })
    await startArScan(page, { autoCapture: true })
    await page.locator('#stop-scan-btn').click()
    await expect(page.locator('dialog.fp-finish-sheet[open]')).toBeVisible()
    await page.waitForTimeout(1_500)
    expect(await page.evaluate(() => (window as unknown as { shutterShown: number }).shutterShown)).toBe(0)
  })

  test('A09 to A10: the timer runs, the coach starts with its start lines and the footprint fills', async ({ page }) => {
    await startArScan(page, { waitForPoints: false })
    await shot(page, 'a09b-loading')
    await expect(hud(page)).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 30_000 })
    await expect(hud(page)).toBeVisible()

    // The first 5 s: only start lines, nothing judged.
    await expect(coach(page)).toHaveText(new RegExp(`^(${COACH_COPY.sideToSide}|${COACH_COPY.walls})$`.replace(/\./g, '\\.')))
    await expect(page.locator('#camera-hud .fp-coach-ctx')).toHaveText(/^New room( in .+)?$/)
    await expect(timer(page)).toHaveAttribute('aria-label', /^Recording, \d+ seconds?$/)
    await shot(page, 'a09-first-seconds')

    // The walk goes on: the timer counts and the footprint has seen floor.
    const before = await seconds(page)
    await expect.poll(() => seconds(page), { timeout: 10_000 }).toBeGreaterThan(before + 2)
    await expect(page.locator('#camera-hud .fp-cam-panel svg .fp-seen').first()).toBeAttached({ timeout: 20_000 })
    await expect(coach(page)).not.toHaveText(COACH_COPY.sideToSide, { timeout: 15_000 })
    await expect(page.locator('#stop-scan-btn')).toHaveText(CAMERA_COPY.finish)
    await expect(page.locator('#things-btn')).toHaveAccessibleName(/^Things, \d+$/)
    await shot(page, 'a10-walk')
  })

  test('an object walk is coached around its object, never along walls or over the floor (#968)', async ({ page }) => {
    // Every line since the camera was built. No photos are sent, so the photo guide says nothing.
    await page.addInitScript((key) => {
      localStorage.setItem(key, 'off')
      const seen = window as unknown as { coachLines: string[] }
      seen.coachLines = []
      new MutationObserver(() => {
        const said = document.querySelector('#camera-hud .fp-coach-line')?.textContent
        if (said && said !== seen.coachLines.at(-1)) seen.coachLines.push(said)
      }).observe(document, { subtree: true, childList: true, characterData: true })
    }, AUTO_CAPTURE_KEY)
    await page.goto('/?mock=xr8')
    await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
    await page.locator('[data-way="object"]:visible').click()
    await expect(hud(page)).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 30_000 })
    await expect(coach(page)).toHaveText('If clear, move slowly around one object. Keep it centered.', { timeout: 15_000 })
    // Past the start lines and well into the time a room walk is sent to its walls and its gaps.
    await expect.poll(() => seconds(page), { timeout: 40_000 }).toBeGreaterThanOrEqual(16)
    const lines = await page.evaluate(() => (window as unknown as { coachLines: string[] }).coachLines)
    expect(lines.length).toBeGreaterThan(0)
    expect(lines.filter((said) => /wall|floor|tile/i.test(said))).toEqual([])
    await shot(page, 'object-walk')
  })

  test('Ready: the coach says Looks complete and Finish fills with its check', async ({ page }) => {
    await startArScan(page)
    await expect(page.locator('#stop-scan-btn')).not.toHaveClass(/is-ready/)
    await hold(page, { verdict: 'ready' })
    await expect(hud(page)).toHaveAttribute('data-verdict', 'ready', { timeout: 5_000 })
    await expect(page.locator('#stop-scan-btn')).toHaveClass(/is-ready/)
    await expect(page.locator('#stop-scan-btn .fp-cam-finish-icon svg')).toHaveCount(1)
    await expect(page.locator('#stop-scan-btn')).toHaveText(CAMERA_COPY.finish, { useInnerText: true })
    await expect(coach(page)).toHaveText(COACH_COPY.complete, { timeout: 10_000 })
    await shot(page, 'a10-ready')
  })

  test('too dark: the coach says so at once with the moon, the map reads Paused, the timer runs and Finish works', async ({ page }) => {
    await startArScan(page)
    // Past the first 5 s, where only start lines show.
    await expect.poll(() => seconds(page), { timeout: 15_000 }).toBeGreaterThanOrEqual(6)
    await hold(page, { lighting: 'too-dark' })
    // At once: the next scanner tick (750 ms), whatever line was showing.
    await expect(coach(page)).toHaveText(COACH_COPY.tooDark, { timeout: 2_000 })
    await expect(page.locator('#camera-hud .fp-coach')).toHaveAttribute('role', 'alert')
    await expect(page.locator('#camera-hud .fp-coach-line svg')).toHaveCount(1)
    await expect(page.locator('#camera-hud .fp-coach-ctx')).toBeHidden()
    await expect(page.locator('#camera-hud .fp-cam-panel')).toHaveAttribute('aria-label', CAMERA_COPY.mapButtonPaused)
    await expect(page.locator('#camera-hud .fp-cam-panel svg')).toContainText(FOOTPRINT_PAUSED, { timeout: 2_000 })
    const at = await seconds(page)
    await expect.poll(() => seconds(page), { timeout: 5_000 }).toBeGreaterThan(at)
    await shot(page, 'a11-too-dark')

    // Finish opens over the running camera, and Keep scanning goes back to it (A15, 0009).
    await openFinish(page)
    await keepScanning(page)

    await hold(page, null)
    await expect(coach(page)).not.toHaveText(COACH_COPY.tooDark, { timeout: 2_000 })
    await expect(page.locator('#camera-hud .fp-cam-panel')).toHaveAttribute('aria-label', CAMERA_COPY.mapButton)
  })

  test('A10b: the map opens over the running camera and closes with Back', async ({ page }) => {
    await startArScan(page)
    await expect(page.locator('#camera-hud .fp-cam-panel svg .fp-seen').first()).toBeAttached({ timeout: 20_000 })
    await page.locator('#camera-hud .fp-cam-panel').click()
    const sheet = page.locator('dialog.fp-cam-map')
    await expect(sheet).toBeVisible()
    await expect(sheet.locator('.fp-sheet-title')).toHaveText(CAMERA_COPY.mapTitle)
    await expect(sheet).toContainText(MAP_NOTE)
    await expect(sheet.locator('svg .fp-seen').first()).toBeAttached()
    // The camera keeps running under it.
    const at = await seconds(page)
    await expect.poll(() => seconds(page), { timeout: 5_000 }).toBeGreaterThan(at)
    await shot(page, 'a10b-map')

    // Two fingers zoom the map, which goes on drawing the walk and not the page.
    const map = sheet.locator('.fp-footprint.is-map')
    // Each redraw replaces the tiles, so the one just found can be gone before it is measured: 0 then, and asked again.
    const tile = async () => (await map.locator('.fp-tiles rect').first().boundingBox())?.width ?? 0
    let whole = 0
    await expect.poll(async () => { whole = await tile(); return whole }).toBeGreaterThan(0)
    const box = (await map.boundingBox())!
    await pinch(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, 80, 160)
    await expect.poll(tile).toBeGreaterThan(whole * 1.3)
    expect(await pageZoom(page)).toBe(1)
    await page.waitForTimeout(1_200)
    await expect.poll(tile, { message: 'it stays zoomed as the walk draws on', timeout: 1_000 }).toBeGreaterThan(whole * 1.3)
    await shot(page, 'a10b-map-zoomed')

    await page.goBack()
    await expect(sheet).toBeHidden()
    await expect(hud(page)).toBeVisible()
    await expect(page).toHaveURL(/mock=xr8/)
  })

  test('A12: three names at most, each shrinking to its dot after 3 s, and nothing in the bands or over the HUD', async ({ page }) => {
    await startArScan(page)
    // 80 things, as many as the acceptance asks for: 60 spread over a wall 10 m ahead and 20 crowded into a shelf,
    // whose dots merge into count bubbles.
    const things = [
      ...Array.from({ length: 60 }, (_, i) => ({
        label: `Box ${i + 1}`, x: -2 + (i % 10) * 0.44, y: 0.4 + Math.floor(i / 10) * 0.4, z: -8,
      })),
      ...Array.from({ length: 20 }, (_, i) => ({
        label: `Jar ${i + 1}`, x: 0.5 + (i % 5) * 0.04, y: 1.0 + Math.floor(i / 5) * 0.04, z: -8,
      })),
    ]
    await place(page, things)
    await expect(page.locator('#things-btn')).toHaveAccessibleName('Things, 80', { timeout: 5_000 })
    await expect(page.locator('#camera-hud .fp-ar-dot').first()).toBeVisible()
    await expect(page.locator('#camera-hud .fp-ar-count').first()).toBeVisible()

    const image = (await page.locator('#camerafeed').boundingBox())!
    const overlay = await hud(page).getAttribute('data-layout') === 'overlay'
    const glass = await boxesOf(page, '#camera-hud .fp-cam-top, #camera-hud .fp-coach, #camera-hud .fp-cam-panel, #camera-hud .fp-cam-well, #camera-hud .fp-cam-shutter:not([hidden])')
    for (let i = 0; i < 6; i++) {
      const names = await boxesOf(page, '#camera-hud .fp-ar-name')
      expect(names.length, 'three names at most').toBeLessThanOrEqual(3)
      const drawn = [
        ...await boxesOf(page, '#camera-hud .fp-ar-dot, #camera-hud .fp-ar-count'),
        ...names,
      ]
      for (const box of drawn) {
        expect(box.width).toBeGreaterThan(0)
        expect(box.height).toBeGreaterThan(0)
        expect(box.x, 'inside the camera left edge').toBeGreaterThanOrEqual(image.x - 0.5)
        expect(box.y, 'inside the camera top edge').toBeGreaterThanOrEqual(image.y - 0.5)
        expect(box.x + box.width, 'inside the camera right edge').toBeLessThanOrEqual(image.x + image.width + 0.5)
        expect(box.y + box.height, 'inside the camera bottom edge').toBeLessThanOrEqual(image.y + image.height + 0.5)
        if (overlay) {
          expect(box.y, 'outside the top overlay').toBeGreaterThanOrEqual(AR_ZONE_TOP_PX - 0.5)
          expect(box.y + box.height, 'outside the bottom overlay').toBeLessThanOrEqual(960 - AR_ZONE_BOTTOM_PX + 0.5)
        }
        for (const part of glass) expect(overlaps(box, part), 'nothing over the HUD').toBe(false)
      }
      await page.waitForTimeout(500)
    }
    await shot(page, 'a12-names')

    // Each name shrinks to its dot after 3 s, and isn't named again for a while.
    const named = await page.locator('#camera-hud .fp-ar:has(.fp-ar-name)').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset['key']))
    expect(named.length).toBeGreaterThan(0)
    await page.waitForTimeout(AR_NAME_MS + 500)
    for (const key of named) {
      await expect(page.locator(`#camera-hud .fp-ar[data-key="${key}"] .fp-ar-name`), `${key} shrank to its dot`).toHaveCount(0)
    }
  })

  test('an unsure name has its question mark; a thing at the fallback depth is a hollow ring with no distance', async ({ page }) => {
    await startArScan(page)
    await place(page, [
      { label: 'Lamp', x: 0, y: 1.3, z: -8, confidence: 0.5 },
      { label: 'Rug', x: 0, y: 0.7, z: -8, fallback: true },
    ])
    const lamp = page.locator('#camera-hud .fp-ar[data-key="Lamp:0"]')
    const rug = page.locator('#camera-hud .fp-ar[data-key="Rug:1"]')
    await expect(lamp.locator('.fp-ar-word')).toHaveText('lamp?', { timeout: 5_000 })
    await expect(lamp.locator('.fp-ar-name')).toHaveClass(/is-unsure/)
    await expect(lamp.locator('.fp-ar-dist')).toHaveText(/^\d+(\.\d)? m$|^\d+ cm$/)
    await expect(rug.locator('.fp-ar-dot')).toHaveClass(/is-hollow/)
    await expect(rug.locator('.fp-ar-word')).toHaveText('rug')
    await expect(rug.locator('.fp-ar-dist')).toBeHidden()
  })
})
