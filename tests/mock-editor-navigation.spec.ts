/** Editor navigation across the compact bar, the layer popover and the home panel. */
import { test, expect } from '@playwright/test'
import { openSampleHome, sampleHome } from './support/sample-home'

test.use({ serviceWorkers: 'block' })

test('? opens Help at once when there is no account behind it, and shuts it again', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await sampleHome(page)
  await openSampleHome(page)
  const help = page.locator('#rest-menu > summary')
  await help.click()
  await expect(page.locator('#help-menu .ed-pop-title').first()).toBeFocused()
  await expect(page.locator('#rest-menu')).toHaveJSProperty('open', false)
  await help.click()
  await expect(page.locator('#help-menu')).toHaveJSProperty('open', false)
  await help.press('Enter')
  await expect(page.locator('#help-menu')).toHaveJSProperty('open', true)
  await page.keyboard.press('Escape')
  await expect(help).toBeFocused()
})

test('? gives the open menu focus and Escape returns it to the visible trigger', async ({ page }) => {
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
  await expect(tabs.locator('.ed-tab:visible .sc-orb')).toHaveCount(1)
  await tabs.getByRole('tab', { name: 'Rooms' }).focus()
  for (const [key, name] of [['ArrowLeft', 'Ask Companion'], ['ArrowLeft', 'Notes'], ['Home', 'Ask Companion'], ['ArrowRight', 'Rooms'], ['ArrowRight', 'Things'], ['ArrowRight', 'Photos'], ['End', 'Notes']] as const) {
    await page.keyboard.press(key)
    const selected = tabs.getByRole('tab', { selected: true, name })
    await expect(selected).toBeFocused()
    await expect(page.locator('#tab-' + name.toLowerCase().split(' ')[0])).toBeVisible()
    await expect(tabs.locator('.ed-tab:visible[tabindex="0"]')).toHaveCount(1)
  }
})

test.describe('compact editor', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 568 } })
  test('landscape keeps the room list, layers and object details reachable through rotation', async ({ page }) => {
    await page.setViewportSize({ width: 568, height: 320 })
    await sampleHome(page)
    await openSampleHome(page)
    const list = page.locator('#sidebar-body')
    const living = list.locator('[data-room="living"] .ed-row-main')
    const show = page.locator('#show-menu > summary')
    const panel = page.locator('#show-panel')
    await page.locator('#sidebar-reopen-tab').tap()
    await expect(living).toBeInViewport({ ratio: 1 })
    await expect(page.locator('#btn-add-room')).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: test.info().outputPath('editor-landscape.png'), animations: 'disabled' })
    await show.tap()
    await expect(panel).toBeInViewport({ ratio: 1 })
    const names = panel.getByRole('switch', { name: 'Names on things' })
    const wasChecked = await names.isChecked()
    await names.tap()
    await expect(names).toBeChecked({ checked: !wasChecked })
    // Tapping a checkbox doesn't transfer keyboard focus on iOS.
    await names.focus()
    await page.keyboard.press('Escape')
    await expect(show).toBeFocused()
    await expect(living).toBeInViewport({ ratio: 1 })
    await living.tap()
    const thing = list.locator('#things-list .ed-row-main').first()
    await expect(thing).toBeInViewport({ ratio: 1 })
    await thing.tap()
    await page.locator('#details-reopen-tab').tap()
    const close = page.locator('#details-collapse-btn')
    await expect(close).toBeInViewport({ ratio: 1 })
    await show.tap()
    await expect(panel).toBeInViewport({ ratio: 1 })
    await show.tap()
    await expect(close).toBeVisible()
    await page.setViewportSize({ width: 500, height: 320 })
    await expect(page.locator('#btn-reset-camera')).toBeInViewport({ ratio: 1 })

    // Once the details sheet becomes a side drawer, the dock has less
    // horizontal space even though the browser window is now wider.
    await page.setViewportSize({ width: 844, height: 390 })
    await expect(close).toBeVisible()
    await show.tap()
    await expect(panel).toBeInViewport({ ratio: 1 })
    await expect(close).toBeVisible()
    expect(await panel.evaluate(el => el.getBoundingClientRect().right
      <= document.getElementById('details-drawer')!.getBoundingClientRect().left)).toBe(true)
    await show.tap()
    await page.locator('#btn-reset-camera').tap({ timeout: 5_000 })
  })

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

  test('the tools keep their size and the picked button its row when a thing is picked', async ({ page }) => {
    await sampleHome(page)
    await openSampleHome(page)
    await page.locator('#sidebar-reopen-tab').tap()
    await page.locator('#tab-btn-things').tap()
    await page.locator('#things-list .ed-row-main').first().tap()
    const picked = page.locator('#details-reopen-tab')
    await expect(picked).toBeVisible()
    for (const [width, height] of [[320, 568], [320, 460], [375, 460], [500, 320], [568, 320]] as const) {
      await page.setViewportSize({ width, height })
      const tools = await page.locator('#tool-dock .ed-tool').evaluateAll(all => all.map(el => {
        const box = el.getBoundingClientRect()
        return { name: el.textContent!.trim(), width: box.width, wordFits: el.scrollWidth <= el.clientWidth,
          size: Number.parseFloat(getComputedStyle(el).fontSize), onScreen: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight }
      }))
      expect(tools).toHaveLength(6)
      for (const { name, width: wide, wordFits, onScreen, size } of tools) {
        expect.soft(size, `${name} at ${width}x${height}`).toBeGreaterThanOrEqual(13)
        expect.soft({ wordFits, onScreen }, `${name} at ${width}x${height}`).toEqual({ wordFits: true, onScreen: true })
        expect.soft(wide, `${name} at ${width}x${height}`).toBeGreaterThanOrEqual(40)
      }
      await page.screenshot({ path: test.info().outputPath(`picked-${width}x${height}.png`) })
      if (height > 500) expect((await picked.boundingBox())!.width).toBe(width - 24)
    }
  })

  test('on its side, the list button brings back the list that Show lay over', async ({ page }) => {
    await page.setViewportSize({ width: 568, height: 320 })
    await sampleHome(page)
    await openSampleHome(page)
    const list = page.locator('#sidebar-reopen-tab')
    const rows = page.locator('#rooms-list .ed-row-main').first()
    await list.tap()
    await expect(rows).toBeVisible()
    await page.locator('#show-menu > summary').tap()
    await expect(rows).toBeHidden()
    await list.tap()
    await expect(page.locator('#show-panel')).toBeHidden()
    await expect(rows).toBeVisible()
    await list.tap()
    await expect(page.locator('#sidebar')).toHaveClass(/collapsed/)
  })

  test('the list button and all five tools fit without scrolling and layer labels remain usable tap targets', async ({ page }) => {
    await sampleHome(page)
    await openSampleHome(page)
    const tools = page.locator('#tool-dock .ed-tool')
    await expect(tools).toHaveCount(6)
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

test('the editor wears the app icon\'s own logo', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await sampleHome(page)
  await openSampleHome(page)
  const logo = page.getByRole('img', { name: 'Companion Scan', exact: true })
  await expect(logo).toBeVisible()
  await expect(logo).toHaveAttribute('src', '/brand-mark.svg')
  expect(await logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
  await page.locator('#top-toolbar').screenshot({ path: test.info().outputPath('bar.png') })
})
