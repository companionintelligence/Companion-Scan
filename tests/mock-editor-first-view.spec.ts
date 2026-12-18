/**
 * The editor's first view on a computer (wave 30's 0003): the whole home with its rooms' names and nothing else over it.
 * The walked path, where photos were taken, the floors, the grid and the things' boxes start off, and each has its switch.
 * A room has its five biggest things named and the rest as dots, as on the phone.
 *
 *   VITE_URL=https://localhost:5199 npx playwright test --project=chromium-mock mock-editor-first-view
 */
import { test, expect, type Page } from '@playwright/test'
import { closeShow, openShow, showSwitch } from './support/editor-page'
import { openSampleHome, sampleHome, WINDOWS } from './support/sample-home'

test.use({ serviceWorkers: 'block' })

const marks = (page: Page) => page.locator('.label3d.is-mark:not(.is-hidden)')
const names = (page: Page) => page.locator('.label3d.is-mark:not(.is-hidden):not(.label3d-dot)')
const dots = (page: Page) => page.locator('.label3d.is-mark.label3d-dot:not(.is-hidden)')

/** The labels of the things whose shape a camera draws (layer 0), from the measure tool's test hook. */
const shapes = (page: Page) => page.evaluate(() => {
  interface Node3D { type: string, layers: { mask: number }, parent: Node3D | null, userData: Record<string, unknown>, traverse(visit: (node: Node3D) => void): void }
  const scene = (window as never as { __measureTool: { getScene(): Node3D } }).__measureTool.getScene()
  const drawn = new Set<string>()
  scene.traverse((node) => {
    if (node.type !== 'Mesh' || !(node.layers.mask & 1)) return
    let thing: Node3D | null = node
    while (thing && !thing.userData['label']) thing = thing.parent
    if (thing) drawn.add(String(thing.userData['label']))
  })
  return [...drawn].sort()
})

test.describe('the first view', () => {
  test.setTimeout(120_000)

  for (const viewport of WINDOWS) {
    test.describe(`in a ${viewport.width} x ${viewport.height} window`, () => {
      test.use({ viewport })

      test('the whole home shows its rooms, and a room its things', async ({ page }) => {
        await sampleHome(page)
        await openSampleHome(page)
        await expect(page.locator('#room-plates button:not(.is-hidden)')).toHaveCount(4)
        await expect(marks(page)).toHaveCount(0)
        expect(await shapes(page)).toEqual([])
        // Every room's name is in the part of the view nothing covers.
        const dock = (await page.locator('#dock-row').boundingBox())!
        for (const box of await page.locator('#room-plates button').all()) {
          const at = (await box.boundingBox())!
          expect(at.y + at.height).toBeLessThanOrEqual(dock.y)
        }
        await openShow(page)
        await expect(page.locator('[data-look="dots"]')).toHaveAttribute('aria-pressed', 'true')
        for (const key of ['path', 'photos', 'surfaces', 'shapes', 'floorGrid', 'streetMap', 'marks', 'wires']) await expect(showSwitch(page, key), key).not.toBeChecked()
        for (const key of ['things', 'names']) await expect(showSwitch(page, key), key).toBeChecked()
        await closeShow(page)

        await page.locator('#room-plates button', { hasText: 'Living room' }).click()
        // Seven things: five names and two dots. The toy is one of the AI's guesses.
        await expect(names(page)).toHaveCount(5)
        await expect(dots(page)).toHaveCount(2)
        await expect(page.locator('.label3d-room-unsure')).toHaveText('Toy?')
        await expect(marks(page).filter({ hasText: /Table|Fridge|Bed/ })).toHaveCount(0)
      })

      test('a dot says its name under the mouse, and a click on it picks the thing and draws its shape', async ({ page }) => {
        await sampleHome(page)
        await openSampleHome(page, '&room=living')
        await expect(dots(page)).toHaveCount(2)
        await page.waitForTimeout(500)
        const dot = dots(page).first()
        const name = (await dot.textContent())!
        const at = (await dot.boundingBox())!
        await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
        await expect(names(page).filter({ hasText: name })).toHaveCount(1)
        await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2)
        await expect(page.locator('.label3d.is-picked')).toHaveText(name)
        expect((await shapes(page)).map((label) => label.toLowerCase())).toEqual([name.replace('?', '').toLowerCase()])
        // Esc lets go of it and stays in the room.
        await page.keyboard.press('Escape')
        await expect.poll(() => shapes(page)).toEqual([])
        await expect(page.locator('#home-here h1')).toHaveText('Living room')
      })

      test('a click in the whole home goes to the room and Shapes of things draws every one', async ({ page }) => {
        await sampleHome(page)
        await openSampleHome(page)
        // The middle of the Kitchen's table, which isn't drawn and has no mark.
        const spot = await page.evaluate(() => (window as never as { __editorTest: { viewPixelOf(scanId: string, x: number, y: number, z: number): { x: number, y: number } } }).__editorTest.viewPixelOf('s-kitchen', 0.5, 0.75, 0.3))
        await page.mouse.click(spot.x, spot.y)
        await expect(page.locator('#home-here h1')).toHaveText('Kitchen')

        await openShow(page)
        await showSwitch(page, 'shapes').check()
        expect(await shapes(page)).toEqual(['TV', 'bed', 'coat rack', 'desk', 'fridge', 'lamp', 'plant', 'shelf', 'sofa', 'table', 'toy'])
        await showSwitch(page, 'shapes').uncheck()
        expect(await shapes(page)).toEqual([])
      })
    })
  }
})
