import { test, expect, type Page } from '@playwright/test'
import sharp from 'sharp'
import { SCAN_SERVER_KEY } from '../src/shared/storage-keys'
import { openSampleHome, sampleHome } from './support/sample-home'

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' })

async function preview(page: Page) {
  await page.locator('#show-menu > summary').click()
  await page.getByRole('button', { name: 'Scene preview', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Scene preview' })
  await expect(dialog).toBeVisible({ timeout: 4500 })
  await expect(dialog.locator('#viewer-canvas')).toBeInViewport()
  return dialog
}

for (const [width, height] of [
  [1440, 900],
  [390, 844],
  [320, 568],
]) {
  test(
    'inspect the visible scene, save just its pixels and return to the editor at ' + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height })
      const home = await sampleHome(page)
      await openSampleHome(page)
      const pixel = () =>
        page.evaluate(() => {
          const hooks = window as unknown as {
            __editorTest: {
              viewPixelOf(id: string, x: number, y: number, z: number): { x: number; y: number }
            }
          }
          return hooks.__editorTest.viewPixelOf('s-living', 1, 0, 1)
        })
      const initial = await pixel()
      const dialog = await preview(page)
      const canvas = dialog.locator('canvas')
      await expect(canvas).toHaveJSProperty('clientWidth', width)
      await expect(canvas).toHaveJSProperty('clientHeight', height)
      await expect(dialog.getByRole('button', { name: 'Back to editor' })).toBeFocused()
      await expect(dialog.locator('#preview-save')).toBeVisible()
      await page.screenshot({ path: test.info().outputPath('inspect-' + width + '.png') })
      await dialog.getByRole('button', { name: 'Top view' }).click()
      await page.screenshot({ path: test.info().outputPath('top-' + width + '.png') })
      await dialog.getByRole('button', { name: 'Fit scene' }).click()
      await page.mouse.move(width / 2, height / 2)
      await page.mouse.down()
      await page.mouse.move(width / 2 + 110, height / 2 + 25, { steps: 5 })
      await page.mouse.up()
      const saved = page.waitForEvent('download', { timeout: 6500 })
      await dialog.getByRole('button', { name: 'Save PNG' }).click()
      const file = await saved
      expect(file.suggestedFilename()).toBe('scan-view.png')
      const path = await file.path()
      const png = sharp(path)
      expect(await png.metadata()).toMatchObject({ format: 'png', width: width * 2, height: height * 2 })
      expect((await png.stats()).channels.some((c) => c.max - c.min > 24)).toBe(true)
      await file.saveAs(test.info().outputPath('view-' + width + '.png'))
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      await expect(page.locator('#show-menu > summary')).toBeFocused()
      await expect(page.locator('#viewport > #viewer-canvas')).toBeVisible()
      await expect.poll(pixel).toEqual(initial)
      expect(home.writes).toEqual([])
    },
  )
}

test('a viewer link may inspect the current room without a PNG action', async ({ page }) => {
  await sampleHome(page, {
    world: { members: [{ memberId: 'viewer', role: 'viewer', token: 'viewer-key' }] },
    share: { status: 403, json: { role: 'viewer' } },
  })
  await openSampleHome(page, '&token=viewer-key')
  const dialog = await preview(page)
  await expect(dialog.locator('#preview-save')).toBeHidden()
  await dialog.getByRole('button', { name: 'Back to editor' }).click()
  await expect(page.locator('#viewport > #viewer-canvas')).toBeVisible()
})

test('an editor link cannot save a local image or bypass the layer guard', async ({ page }) => {
  await sampleHome(page, {
    world: { members: [{ memberId: 'editor', role: 'editor', token: 'editor-key' }] },
    share: { status: 200, json: { role: 'editor' } },
  })
  await openSampleHome(page, '&token=editor-key')
  const dialog = await preview(page)
  await expect(dialog.locator('#preview-save')).toBeHidden()
  await page.keyboard.press('Escape')
  await page.locator('#show-menu > summary').click()
  await page.locator('#view-toggle-map-plane').evaluate((input) => {
    ;(input as HTMLInputElement).checked = true
  })
  await page.locator('#preview-open').click()
  await expect(dialog).toBeHidden()
})

test('a Place opened without a token waits for its server role before offering a PNG', async ({ page }) => {
  await sampleHome(page)
  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/worlds/project-home/share', async (route) => {
    await pending
    await route.fulfill({ status: 403, json: { role: 'viewer' } })
  })
  try {
    await openSampleHome(page)
    const dialog = await preview(page)
    await expect(dialog.locator('#preview-save')).toBeHidden({ timeout: 1500 })
    release()
    await expect(page.locator('body')).toHaveAttribute('data-may', 'look')
    await expect(dialog.locator('#preview-save')).toBeHidden()
  } finally {
    release()
  }
})

test('an unavailable role never authorizes a PNG, even if tools remain editable', async ({ page }) => {
  await sampleHome(page, { share: { status: 500, json: { role: 'editor' } } })
  await openSampleHome(page)
  const dialog = await preview(page)
  await expect(dialog.locator('#preview-save')).toBeHidden({ timeout: 1500 })
})

test('leaving while an image is encoded invalidates the pending download', async ({ page }) => {
  await sampleHome(page)
  await openSampleHome(page)
  const dialog = await preview(page)
  await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#viewer-canvas')!
    canvas.toBlob = (callback) => {
      window.addEventListener(
        'done-encoding',
        () => callback(new Blob(['late image'], { type: 'image/png' })),
        { once: true },
      )
    }
  })
  const downloaded: string[] = []
  page.on('download', (file) => downloaded.push(file.suggestedFilename()))
  await dialog.locator('#preview-save').click()
  await expect(dialog.locator('#preview-save')).toBeDisabled()
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.dispatchEvent(new Event('done-encoding')))
  const reopened = await preview(page)
  await expect(reopened.locator('#preview-save')).toBeEnabled()
  expect(downloaded).toEqual([])
})

test.describe('phone scene preview', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })
  test('rotating refits the active scene and preserves accessible touch controls', async ({ page }) => {
    await sampleHome(page)
    await openSampleHome(page)
    const dialog = await preview(page)
    await dialog.locator('#preview-above').tap()
    await page.setViewportSize({ width: 568, height: 320 })
    const canvas = dialog.locator('canvas')
    await expect(canvas).toHaveJSProperty('width', 568)
    await expect(canvas).toHaveJSProperty('height', 320)
    for (const btn of await dialog.getByRole('button').all()) {
      await expect(btn).toBeInViewport({ ratio: 1 })
      expect((await btn.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    }
    await page.screenshot({ path: test.info().outputPath('touch-568.png') })
    await dialog.locator('#preview-close').tap()
    await expect(page.locator('#viewport > #viewer-canvas')).toBeVisible()
  })
})

test('closing on WebGL loss leaves the editor available after recovery', async ({ page }) => {
  await sampleHome(page)
  await openSampleHome(page)
  const dialog = await preview(page)
  await dialog.locator('canvas').evaluate(async (el) => {
    const gl = (el as HTMLCanvasElement).getContext('webgl2')!
    const ext = gl.getExtension('WEBGL_lose_context')!
    await new Promise<void>((resolve) => {
      el.addEventListener('webglcontextrestored', () => resolve(), { once: true })
      el.addEventListener('webglcontextlost', () => setTimeout(() => ext.restoreContext(), 100), {
        once: true,
      })
      ext.loseContext()
    })
  })
  await expect(dialog).toBeHidden()
  await expect(page.locator('#viewport > #viewer-canvas')).toBeVisible()
  await preview(page)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})

test('the phone app sends a PNG to its own share sheet only on request', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript((serverKey) => {
    const uri = 'file:///cache/scan-view.png'
    ;(window as unknown as Record<string, unknown>)['Capacitor'] = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        App: {
          addListener(name: string, fn: (event: { canGoBack: boolean }) => void) {
            if (name === 'backButton') window.addEventListener('android-back', () => fn({ canGoBack: true }))
          },
        },
        ScanExport: {
          async prepare(file: { name: string; base64: string }) {
            if (file.name !== 'scan-view.png' || !file.base64.startsWith('iVBORw0KGgo'))
              throw new Error('Invalid PNG')
            return { uri }
          },
        },
        Share: {
          async share({ files }: { files: string[] }) {
            document.body.dataset['shared'] = files.join(',')
          },
        },
      },
    }
    localStorage.setItem(serverKey, location.origin)
  }, SCAN_SERVER_KEY)
  const home = await sampleHome(page)
  await openSampleHome(page)
  const dialog = await preview(page)
  await expect(page.locator('body')).not.toHaveAttribute('data-shared')
  await dialog.getByRole('button', { name: 'Share PNG' }).click()
  await expect(page.locator('body')).toHaveAttribute('data-shared', 'file:///cache/scan-view.png')
  await page.evaluate(() => window.dispatchEvent(new Event('android-back')))
  await expect(dialog).toBeHidden()
  await expect(page.locator('#viewport > #viewer-canvas')).toBeVisible()
  expect(home.writes).toEqual([])
})

test('the editor without WebGL never offers a blank preview or download', async ({ page }) => {
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = new Proxy(HTMLCanvasElement.prototype.getContext, {
      apply: (target, self, args) => String(args[0]).includes('webgl') ? null : Reflect.apply(target, self, args),
    })
  })
  await sampleHome(page)
  await page.goto('/editor?project=home&mock=editor')
  await expect(page.getByText("This browser can't show 3D", { exact: true })).toBeVisible()
  await expect(page.locator('#preview-open')).toHaveJSProperty('hidden', true)
  await expect(page.locator('#scene-preview')).toBeHidden()
})
