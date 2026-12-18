/**
 * The scale bar in the editor's 3D view says metres only for scans that record metres.
 *
 * It used to say "1 m", "5 m" and so on whatever the scan's unit was. A scan whose AR session ran in the runtime's own
 * unit, or whose sidecar records no unit at all (most scans from a phone that was not calibrated), is not known to be in
 * metres, and a bar that says so is a measurement nobody made (src/viewer/scale-bar.ts).
 *
 * The world API is mocked with page.route (tests/support/tiny-place.ts): no Scan server is needed and nothing is written.
 *
 * Run: npm run test:box -- tests/mock-editor-scale-bar.spec.ts --project=chromium-mock
 */
import { test, expect, type Page } from '@playwright/test'
import { mockTinyPlace, openTinyPlace, tinyPlaceLoaded, type TinyScan } from './support/tiny-place'

test.use({ serviceWorkers: 'block' })

const WHEN = '2026-11-20T10:00:00.000Z'
const label = (page: Page) => page.locator('#scale-label')

async function openWith(page: Page, scans: TinyScan[]): Promise<void> {
  await mockTinyPlace(page, scans)
  await openTinyPlace(page, scans.length)
  await tinyPlaceLoaded(page)
}

test('a scan that records metres gets a bar in metres', async ({ page }) => {
  await openWith(page, [{ id: 'metric', name: 'Metric room', capturedAt: WHEN, scaleKind: 'metric' }])
  await expect(label(page)).toHaveText(/^\d+(\.\d+)? (m|cm)$/)
  await expect(page.locator('#scale-widget')).not.toHaveAttribute('title', /.+/)
})

test('a scan that records no unit gets a bar that says the unit is not confirmed', async ({ page }) => {
  await openWith(page, [{ id: 'silent', name: 'Silent room', capturedAt: WHEN }])
  await expect(label(page)).toHaveText(/^About \d+(\.\d+)? (m|cm), unit not checked$/)
  await expect(page.locator('#scale-widget')).toHaveAttribute('title', /does not record its unit/)
})

test('a scan in the runtime\'s own unit gets a bar in units, not metres', async ({ page }) => {
  await openWith(page, [{ id: 'own', name: 'Own units room', capturedAt: WHEN, scaleKind: 'arbitrary' }])
  await expect(label(page)).toHaveText(/^\d+(\.\d+)? units?$/)
  await expect(page.locator('#scale-widget')).toHaveAttribute('title', /Not metres/)
})

test('one scan with no recorded metres takes the whole bar out of metres', async ({ page }) => {
  await openWith(page, [
    { id: 'metric', name: 'Metric room', capturedAt: WHEN, scaleKind: 'metric' },
    { id: 'own', name: 'Own units room', capturedAt: '2026-11-21T10:00:00.000Z', scaleKind: 'arbitrary' },
  ])
  await expect(label(page)).toHaveText(/units?$/)
})

test('turning the view doesn\'t change what the bar says', async ({ page }) => {
  await openWith(page, [{ id: 'metric', name: 'Metric room', capturedAt: WHEN, scaleKind: 'metric' }])
  const lookFrom = (from: [number, number, number]) => page.evaluate((at) => (window as unknown as {
    __editorTest: { lookFrom: (scanId: string, from: [number, number, number], to: [number, number, number]) => boolean }
  }).__editorTest.lookFrom('metric', at, [0, 0.5, 0]), from)
  const bar = async () => `${await label(page).textContent()} in ${await page.locator('#scale-bar').evaluate((el) => getComputedStyle(el).getPropertyValue('--scale-bar-width'))}`
  expect(await lookFrom([0, 4, 6])).toBe(true)
  await page.waitForTimeout(300)
  const ahead = await bar()
  for (const from of [[6, 4, 0], [-6, 4, 0], [4.2426, 4, 4.2426]] as Array<[number, number, number]>) {
    await lookFrom(from)
    await expect.poll(bar, `from ${from.join(', ')}`).toBe(ahead)
  }
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('the longest label fits on the screen, clear of the left edge', async ({ page }) => {
    await openWith(page, [{ id: 'silent', name: 'Silent room', capturedAt: WHEN }])
    await expect(label(page)).toContainText('unit not checked')
    const box = (await page.locator('#scale-widget').boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(390)
  })
})

test('a stationary viewer keeps the scale text and its drawing buffer intact', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await openWith(page, [{ id: 'metric', name: 'Metric room', capturedAt: WHEN, scaleKind: 'metric' }])
  await expect(label(page)).toHaveText(/^\d+(\.\d+)? (m|cm)$/)
  const writes = await page.evaluate(async () => {
    const scale = document.getElementById('scale-label')!
    const canvas = document.getElementById('viewer-canvas')!
    let text = 0, size = 0
    const observer = new MutationObserver(records => {
      for (const record of records) {
        if (record.target === scale) text++
        else size++
      }
    })
    observer.observe(scale, { childList: true })
    observer.observe(canvas, { attributes: true, attributeFilter: ['width', 'height'] })
    // Overlaid drawers and host resize events can signal a resize without
    // changing the viewport. Neither should trigger a buffer reallocation.
    for (let i = 0; i < 4; i++) {
      window.dispatchEvent(new Event('resize'))
      await new Promise(requestAnimationFrame)
    }
    observer.disconnect()
    return { text, size }
  })
  expect(writes).toEqual({ text: 0, size: 0 })
})
