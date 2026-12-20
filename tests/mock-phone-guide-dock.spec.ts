/** Script the camera rect and sightings. Use the real scanner, tag picker, HUD and layout observer. */
import { test, expect } from '@playwright/test'
import { startArScan, withoutSavedPlaces } from './support/start-scan'

test.use({ serviceWorkers: 'block', isMobile: true, hasTouch: true })
test.beforeEach(withoutSavedPlaces)

for (const dock of ['bottom', 'right']) {
  test(`camera highlights stay visible alongside the ${dock} dock and yield to blocking prompts`, async ({ page }) => {
    const portrait = dock === 'bottom'
    await page.setViewportSize(portrait ? { width: 393, height: 852 } : { width: 852, height: 393 })
    await startArScan(page)
    const feed = page.locator('#camerafeed')
    // The XR8 mock rewrites the canvas's inline size on every pose.
    await page.addStyleTag({ content: `#camerafeed {
      width: ${portrait ? 393 : 524}px !important;
      height: ${portrait ? 524 : 393}px !important;
      margin: 0 !important;
    }` })
    const hud = page.locator('#camera-hud')
    await expect(hud).toHaveAttribute('data-layout', dock)
    await page.evaluate(group => {
      type Pin = { label: string, x: number, y: number, z: number, confidence: number }
      type Hooks = { placeThings(things: Pin[]): Promise<boolean> }
      const pin = { label: 'chair', x: 0, y: 1.3, z: -8, confidence: .28 }
      return (window as unknown as { __playwright_hooks: Hooks }).__playwright_hooks.placeThings(
        group ? [pin, { ...pin, label: 'lamp' }] : [pin],
      )
    }, !portrait)
    await page.locator('.walk-companion').getByRole('button', { name: 'Ask Companion' }).tap()
    const chat = page.getByRole('dialog', { name: 'Ask Companion' })
    await chat.getByRole('button', { name: 'Find a tag' }).tap()
    await chat.getByRole('button', { name: /chair/i }).tap()
    const guide = hud.getByRole('region', { name: 'Companion guide' })
    const list = guide.getByRole('button', { name: 'List' })
    const mark = hud.locator('.fp-ar.is-companion-match ' + (portrait ? '.fp-ar-dot' : '.fp-ar-count'))
    await expect(guide).toContainText('Follow the rings')
    await expect(mark).toBeVisible()
    await expect(mark).toHaveCSS('box-shadow', /rgb\(255, 207, 116\)/)
    if (portrait) await expect(hud.locator('.fp-ar-name.is-unsure')).toHaveCSS('border-style', 'dashed')
    else await expect(mark).toHaveText('2')

    // A fresh result replaces ordinary coaching in the dock, leaving the image free.
    const result = hud.locator('#infer-dialog')
    await result.evaluate(dialog => {
      dialog.querySelector('#infer-dialog-body')!.textContent = 'Room measured'
      dialog.classList.add('visible')
    })
    await expect(result).toBeVisible()
    await expect(list).toBeInViewport({ ratio: 1 })
    const photo = (await feed.boundingBox())!
    const card = (await guide.boundingBox())!
    expect(card.x).toBeGreaterThanOrEqual(photo.x)
    expect(card.y).toBeGreaterThanOrEqual(photo.y)
    expect(card.x + card.width).toBeLessThanOrEqual(photo.x + photo.width)
    expect(card.y + card.height).toBeLessThanOrEqual(photo.y + photo.height)
    await page.screenshot({ path: test.info().outputPath('highlight.png') })
    await result.locator('#infer-dialog-close').tap()

    const coach = hud.locator('.fp-coach')
    await coach.evaluate(el => el.classList.add('is-block'))
    await expect(coach).toBeVisible()
    await expect(guide.locator('.fp-guide-pause')).toBeVisible()
    await expect(list).toBeHidden()
    await coach.evaluate(el => el.classList.remove('is-block'))
    await expect(list).toBeVisible()
    await guide.getByRole('button', { name: 'Dismiss guide' }).tap()
    await expect(guide).toBeHidden()
    await expect(hud.locator('.is-companion-match')).toHaveCount(0)
  })
}
