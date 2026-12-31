/**
 * Turning the picture on Finish with a finger, before Save room and while it saves (src/ui/fp/finish-preview.ts): the 3D
 * preview turns and tilts, the map turns with its names upright, and neither scrolls or closes the sheet.
 *
 * Run: npx playwright test --project=chromium-mock mock-finish-turn
 */
import { test, expect, type Locator, type Page } from '@playwright/test'

test.use({ serviceWorkers: 'block', hasTouch: true, isMobile: true })

/** Finish on a made-up 4 x 3 m room. `flat`: a walk that found no surfaces, so the map alone. */
async function finish(page: Page, flat = false): Promise<Locator> {
  await page.route('**/src/agents/agents-page.ts', (route) => route.fulfill({ contentType: 'text/javascript', body: 'export {}' }))
  await page.goto('/agents.html')
  await page.evaluate(async (flat) => {
    document.documentElement.setAttribute('data-theme', 'dark')
    document.body.className = 'page-scan'
    document.body.replaceChildren()
    const at = ['/src/ui/fp/finish-sheet.ts', '/src/ui/fp/finish-preview.ts', '/src/ui/fp/finish-preview.css']
    const { openFinishSheet } = await import(/* @vite-ignore */ at[0]) as typeof import('../src/ui/fp/finish-sheet')
    const { drawFinishPreview, finishMap, showFinishMap } = await import(/* @vite-ignore */ at[1]) as typeof import('../src/ui/fp/finish-preview')
    await import(/* @vite-ignore */ at[2])
    const plane = (label: string, outline: Array<[number, number, number]>) => ({
      id: label, source: 'webxr', epoch: 0, semanticLabel: label, rawSemanticLabel: null, orientation: 'horizontal', areaM2: 9, polygon: [], outline,
      pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    })
    const planes = flat ? [] : [
      plane('floor', [[-2, 0, -1.5], [2, 0, -1.5], [2, 0, 1.5], [-2, 0, 1.5]]),
      plane('wall', [[-2, 0, -1.5], [2, 0, -1.5], [2, 2.4, -1.5], [-2, 2.4, -1.5]]),
      plane('door', [[2, 0, -.5], [2, 0, .4], [2, 2, .4], [2, 2, -.5]]),
    ]
    const sheet = openFinishSheet(document, {
      ready: true, things: 2, walkMs: 60_000, frameShifts: 0, lowLightFrames: 0, kind: 'room', labels: ['sofa'], place: 'Home', linedUpWith: null,
      server: 'home-server', photosSent: 0, canBuild: true,
    } as unknown as Parameters<typeof openFinishSheet>[1], {
      drawHero: (into: HTMLElement) => {
        const map = finishMap(document, {
          name: '', cols: 8, rows: 6, tiles: Array.from({ length: 48 }, () => 'seen' as const), path: [[1, 1], [6, 1], [6, 4]],
          things: [{ id: 'sofa', name: 'Sofa', x: 1.5, y: 4.5, size: 9 }, { id: 'lamp', name: 'Lamp', x: 7, y: 1, size: 2 }],
        }, { preset: 'hero' })
        showFinishMap(document, into, map)
        drawFinishPreview(document, into, map, {
          epoch: 0, planes: planes as unknown as NonNullable<Parameters<typeof drawFinishPreview>[3]['planes']>,
          poses: [{ position: { x: -1, y: 1.4, z: 1 } }, { position: { x: 1, y: 1.4, z: 0 } }], features: new Float32Array(), depth: new Float32Array(),
        })
      },
      unread: () => 0, empty: () => false, subscribe: () => () => {}, changePlace: async () => null, save: () => {}, discard: () => {}, stop: () => {},
    } as unknown as Parameters<typeof openFinishSheet>[2])
    Object.assign(window, { finishSheet: sheet })
  }, flat)
  const sheet = page.locator('.fp-finish-sheet')
  await expect(sheet).toBeVisible()
  await sheet.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((each) => each.finished)))
  return sheet
}

const save = (page: Page): Promise<void> => page.evaluate(() => {
  const sheet = (window as unknown as { finishSheet: import('../src/ui/fp/finish-sheet').FinishSheet }).finishSheet
  sheet.saving('Living room', 'home-server')
  sheet.progress(4_000_000, 9_000_000)
})

/** One finger put down in the middle of `on`, moved and lifted. */
async function drag(page: Page, on: Locator, dx: number, dy: number): Promise<void> {
  const box = (await on.boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx * i / 8, y: y + dy * i / 8 }] })
  // The finger rests before it lifts. Lifted on the move it starts a fling, and the next tap only stops that.
  await page.waitForTimeout(200)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
}

const picture = (canvas: Locator): Promise<string> => canvas.evaluate((el) => (el as HTMLCanvasElement).toDataURL())
/** The page's own scroll, the sheet's and where the sheet is. */
const still = (sheet: Locator) => sheet.evaluate((el) => ({ page: scrollY, body: el.querySelector('.fp-sheet-body')!.scrollTop, top: Math.round(el.getBoundingClientRect().top) }))

for (const [name, size] of Object.entries({ 'a phone': { width: 393, height: 852 }, 'an iPad Pro': { width: 1366, height: 1024 } })) {
  test.describe(name, () => {
    test.use({ viewport: size })

    test('one finger turns and tilts the 3D preview, before the save and during it', async ({ page }) => {
      const sheet = await finish(page)
      const model = sheet.locator('.fp-preview-model')
      for (const saving of [false, true]) {
        if (saving) {
          await save(page)
          await expect(sheet.getByRole('progressbar')).toBeVisible()
        }
        const before = await still(sheet)
        const seen = [await picture(model)]
        for (const [dx, dy] of [[90, 0], [0, 70], [0, -120], [-60, 30]] as const) {
          await drag(page, model, dx, dy)
          seen.push(await picture(model))
        }
        expect(new Set(seen).size, 'each drag drew it another way').toBe(seen.length)
        expect(await still(sheet)).toEqual(before)
        await expect(sheet).toBeVisible()
        await page.screenshot({ path: test.info().outputPath(saving ? 'saving-3d.png' : 'finish-3d.png') })
      }
    })

    test('the map turns too while it saves, names upright and inside the picture', async ({ page }) => {
      const sheet = await finish(page)
      await save(page)
      await sheet.getByRole('button', { name: 'Map', exact: true }).tap()
      const map = sheet.locator('.fp-footprint')
      await expect(map).toBeVisible()
      const before = await still(sheet)
      await expect(map.locator('.fp-turned')).toHaveCount(0)
      await drag(page, map, 80, 0)
      const turned = map.locator('.fp-turned')
      const first = await turned.getAttribute('transform')
      expect(first).toMatch(/^rotate\((3\d|4\d)/)
      // The drawing under the finger was replaced: the next drag, and the button, go on from there.
      await drag(page, map, 80, 0)
      await sheet.getByRole('button', { name: 'Turn map' }).tap()
      expect(await turned.getAttribute('transform')).not.toBe(first)
      expect(await still(sheet)).toEqual(before)
      const frame = (await map.locator('svg').boundingBox())!
      for (const label of await map.locator('.fp-name').all()) {
        const box = (await label.boundingBox())!
        expect(box.width, 'reads across').toBeGreaterThan(box.height)
        expect(box.x >= frame.x && box.y >= frame.y && box.x + box.width <= frame.x + frame.width && box.y + box.height <= frame.y + frame.height).toBe(true)
      }
      await page.screenshot({ path: test.info().outputPath('saving-map.png') })
    })

    test('a walk with nothing to show in 3D has its map to turn, by finger or button', async ({ page }) => {
      const sheet = await finish(page, true)
      await expect(sheet.locator('.fp-preview-model')).toHaveCount(0)
      await drag(page, sheet.locator('.fp-footprint'), 60, 0)
      const first = await sheet.locator('.fp-turned').getAttribute('transform')
      await sheet.getByRole('button', { name: 'Turn map' }).tap()
      await expect(sheet.locator('.fp-turned')).not.toHaveAttribute('transform', first!)
      await page.screenshot({ path: test.info().outputPath('map-only.png') })
    })
  })
}
