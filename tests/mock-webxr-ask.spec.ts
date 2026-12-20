import { test, expect, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { PANEL_PX } from '../src/ar/xr-panel-layout'
import { AUTO_CAPTURE_KEY } from '../src/shared/storage-keys'
import { panel, pressButton } from './support/xr-panel'
import { finishSheet } from './support/finish'

async function capture(page: Page, name: string) {
  const png = await page.evaluate(() => (window as Window & { __card?: HTMLCanvasElement }).__card?.toDataURL())
  if (!png) throw new Error('Missing panel canvas')
  await writeFile(test.info().outputPath(name + '.png'), Buffer.from(png.split(',')[1]!, 'base64'))
}

// Both profiles use IWER's Quest input model. PICO exercises browser detection and
// its tracking-only fallback here, not the vendor runtime or native hand input.
for (const profile of ['Quest', 'PICO'] as const) {
  test.describe(profile + ' browser on IWER', () => {
    test.use({ serviceWorkers: 'block', ...(profile === 'PICO'
      ? { userAgent: 'Mozilla/5.0 (Linux; Android 16; Pico-emulator OS6.3.0; wv) Mobile VR' } : {}) })
    test('ask for help in an immersive walk', async ({ page }) => {
      test.setTimeout(90_000)
      let requests = 0
      await page.route('**/capture/ask*', route => { requests++; return route.abort() })
      const walk = async () => (await panel(page))?.state.walk
      const highlighted = () => page.evaluate(() => window.__xrSessionPanel?.tabs.filter(t => t.highlighted).length)
      await page.addInitScript(({ key, width, height }) => {
        localStorage.setItem(key, 'off')
        const original = HTMLCanvasElement.prototype.getContext
        HTMLCanvasElement.prototype.getContext = new Proxy(original, {
          apply(target, canvas, params) {
            if (params[0] === '2d' && canvas.width === width && canvas.height === height) {
              Object.assign(window, { __card: canvas })
            }
            return Reflect.apply(target, canvas, params)
          },
        })
      }, { key: AUTO_CAPTURE_KEY, ...PANEL_PX })
      await page.goto('/?ar=webxr&xrscene=on&mock=webxr&mockscene=room&onboarding=0')
      await expect.poll(() => page.evaluate(() => '__iwerDevice' in window), { timeout: 15_000 }).toBe(true)
      await page.locator('#start-ar-btn').click()
      await expect.poll(async () => (await panel(page))?.state.walk?.things, { timeout: 30_000 }).toBeGreaterThanOrEqual(2)
      await capture(page, profile + '-walk')
      await pressButton(page, 'ask', 'hand')
      await expect.poll(async () => (await walk())?.page).toBe('ask')
      await expect.poll(async () => (await walk())?.labels).toEqual(expect.arrayContaining(['sofa', 'table']))
      if (profile === 'PICO') expect(await page.evaluate(() => window.__xrSessionPanel?.state.camera)).toBe('no-images')
      await capture(page, profile + '-ask')
      await pressButton(page, 'things', 'controller')
      await expect.poll(async () => (await walk())?.page).toBe('things')
      await capture(page, profile + '-things')
      await pressButton(page, 'back', 'hand')
      await expect.poll(async () => (await walk())?.page).toBe('ask')
      await pressButton(page, 'things', 'hand')
      const target = (await panel(page))?.buttons.find(b => b.label === 'table')
      expect(target).toBeDefined()
      await pressButton(page, target!.action, 'controller')
      await expect.poll(highlighted).toBe(1)
      await expect.poll(async () => (await walk())?.context).toBe('Find · table')
      await expect.poll(async () => (await walk())?.coach).toContain('gold tag')
      await capture(page, profile + '-find')
      await pressButton(page, 'dismiss-guide', 'hand')
      await expect.poll(highlighted).toBe(0)
      await pressButton(page, 'ask', 'controller')
      await pressButton(page, 'guide', 'hand')
      await expect.poll(async () => (await walk())?.guide).toMatch(/active|skippable|done/)
      await capture(page, profile + '-guide')
      await pressButton(page, 'dismiss-guide', 'controller')
      await pressButton(page, 'ask', 'controller')
      await pressButton(page, 'back', 'controller')
      await expect.poll(async () => (await walk())?.page).toBe('walk')
      expect((await panel(page))?.state.streaming).toBe(false)
      expect(requests).toBe(0)
      await pressButton(page, 'finish-scan', 'hand')
      await expect(finishSheet(page)).toBeVisible()
    })
  })
}

test.describe('PICO browser window in front of the immersive card', () => {
  test.use({ userAgent: 'Mozilla/5.0 (Linux; Android 16; Pico-emulator OS6.3.0; wv) Mobile VR', serviceWorkers: 'block' })
  test('the tracking preview explains missing images and keeps Find out of an empty walk', async ({ page }) => {
    await page.addInitScript(key => localStorage.setItem(key, 'off'), AUTO_CAPTURE_KEY)
    await page.goto('/?ar=webxr&xrscene=on&mock=webxr&onboarding=0')
    await page.locator('#start-ar-btn').click()
    await expect.poll(() => page.evaluate(() => window.__xrSessionPanel?.state.camera), { timeout: 30_000 }).toBe('no-images')
    // IWER's XR layer owns pointer input. Exercise the flat window's accessible
    // actions separately from the controller and pinch paths above.
    await page.getByRole('button', { name: 'Ask Companion', exact: true }).press('Enter')
    const chat = page.getByRole('dialog', { name: 'Ask Companion' })
    await expect(chat).toContainText('Tracking preview · 0 tags')
    await expect(chat).toContainText('No camera images or tags yet')
    await expect(chat.getByRole('button', { name: 'Find a tag' })).toHaveCount(0)
    await expect(chat.getByRole('button', { name: 'Guide rescan' })).toBeEnabled()
    await chat.getByRole('button', { name: 'Plan a room scan' }).press('Enter')
    await expect(chat.locator('textarea')).toHaveValue(/plan a room scan/)
    await chat.screenshot({ path: test.info().outputPath('pico-browser-preview.png') })
  })
})

test('empty walk offers a guide instead of a dead Find button', async ({ page }) => {
  await page.addInitScript(key => localStorage.setItem(key, 'off'), AUTO_CAPTURE_KEY)
  await page.goto('/?ar=webxr&mock=webxr&onboarding=0')
  await page.locator('#start-ar-btn').click()
  await expect.poll(async () => (await panel(page))?.placed, { timeout: 30_000 }).toBe(true)
  await pressButton(page, 'ask', 'controller')
  await expect.poll(async () => (await panel(page))?.state.walk?.page).toBe('ask')
  const actions = (await panel(page))!.buttons.map(b => b.action)
  expect(actions).not.toContain('things')
  expect(actions).toContain('guide')
  await pressButton(page, 'back', 'controller')
  await expect.poll(async () => (await panel(page))?.state.walk?.page).toBe('walk')
})
