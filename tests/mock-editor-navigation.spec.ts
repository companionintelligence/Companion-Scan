/** Editor navigation across the compact bar, the layer popover and the home panel. */
import { test, expect } from '@playwright/test'
import { openSampleHome, sampleHome } from './support/sample-home'

test.use({ serviceWorkers: 'block' })

test('More gives the open menu focus and Escape returns it to the visible trigger', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await sampleHome(page, { account: true })
  await openSampleHome(page)
  const more = page.locator('#rest-menu > summary')
  for (const id of ['help-menu', 'account-menu']) {
    await more.focus()
    await page.keyboard.press('Enter')
    await page.locator(`[data-opens="${id}"]`).press('Enter')
    const heading = page.locator('#' + id + ' .ed-pop-title').first()
    await expect(heading).toBeFocused()
    await expect(heading).toBeInViewport({ ratio: 1 })
    await page.keyboard.press('Escape')
    await expect(heading).toBeHidden()
    await expect(more).toBeFocused()
  }
})

test('the panel icons keep their names and keyboard navigation skips hidden tabs', async ({ page }) => {
  await sampleHome(page)
  await openSampleHome(page)
  const tabs = page.locator('#sidebar-tabs')
  await expect(tabs.locator('.ed-tab:visible svg[aria-hidden="true"]')).toHaveCount(4)
  await tabs.getByRole('tab', { name: 'Rooms' }).focus()
  for (const [key, name] of [['ArrowLeft', 'Notes'], ['Home', 'Rooms'], ['ArrowRight', 'Things'], ['ArrowRight', 'Photos'], ['End', 'Notes']] as const) {
    await page.keyboard.press(key)
    const selected = tabs.getByRole('tab', { selected: true, name })
    await expect(selected).toBeFocused()
    await expect(page.locator('#tab-' + name.toLowerCase())).toBeVisible()
    await expect(tabs.locator('.ed-tab:visible[tabindex="0"]')).toHaveCount(1)
  }
})

test.describe('compact editor', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 568 } })
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }]) {
    test(`the room sheet leaves readable, reachable 3D labels at ${viewport.width}px`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await sampleHome(page)
      await openSampleHome(page)
      await page.locator('#sidebar-reopen-tab').tap()
      await expect(page.locator('#rooms-list .ed-row')).toHaveCount(5)
      const plates = page.locator('#room-plates .is-anchored:visible')
      await expect.poll(() => plates.count()).toBeGreaterThanOrEqual(viewport.width === 390 ? 4 : 2)
      await expect.poll(() => plates.evaluateAll(buttons => {
        const bar = document.getElementById('tool-dock')!.getBoundingClientRect()
        const top = document.getElementById('viewport')!.getBoundingClientRect().top
        const boxes = buttons.map(button => button.getBoundingClientRect())
        return boxes.length > 0 && boxes.every((a, i) => a.top >= top && a.bottom <= bar.top
          && a.left >= 0 && a.right <= window.innerWidth
          && boxes.every((b, j) => i === j || a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top))
      })).toBe(true)
      await page.locator('#sidebar-close').tap()
      await expect(page.locator('#room-plates .is-anchored:visible')).toHaveCount(0)
      await expect(page.locator('#room-plates button:visible')).toHaveCount(4)
    })
  }

  test('all five tools fit without scrolling and layer labels remain usable tap targets', async ({ page }) => {
    await sampleHome(page)
    await openSampleHome(page)
    const tools = page.locator('#tool-dock .ed-tool')
    await expect(tools).toHaveCount(5)
    for (const button of await tools.all()) {
      await expect(button).toBeInViewport({ ratio: 1 })
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      expect(await button.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    }
    await page.locator('#show-menu > summary').tap()
    for (const look of await page.locator('#show-panel [data-look]').all()) {
      expect(await look.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    }
    const layers = page.locator('#show-switches')
    await expect(layers.locator('label svg[aria-hidden="true"]')).toHaveCount(6)
    const toggle = layers.getByRole('switch', { name: 'Things', exact: true })
    const label = layers.locator('label').filter({ has: page.getByRole('switch', { name: 'Things', exact: true }) })
    const before = await toggle.isChecked()
    expect((await label.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await label.locator('svg').tap()
    await expect(toggle).toBeChecked({ checked: !before })
    await expect(page.locator('#show-panel')).toBeInViewport({ ratio: 1 })
  })
})
