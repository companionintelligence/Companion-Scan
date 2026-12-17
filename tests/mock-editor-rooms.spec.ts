/**
 * Going to a room in the editor on a computer (wave 30's 0002): from its name in the view, its row in the list, its dots or
 * the address. The view turns to it, the other rooms drop back and the address names it, so a reload opens it and Back
 * returns. A room nobody lined up works like the others. Esc and the place's name go back to the whole place.
 *
 *   VITE_URL=https://localhost:5199 npx playwright test --project=chromium-mock mock-editor-rooms
 */
import { test, expect, type Page } from '@playwright/test'
import { openSampleHome, ROOMS, sampleHome, sampleHomeDrawn, WINDOWS } from './support/sample-home'

test.use({ serviceWorkers: 'block' })

const plate = (page: Page, name: string) => page.locator('#room-plates button', { hasText: name })
const here = (page: Page) => page.locator('#home-here h1')

/** Where the camera looks, and how much of the view's height a scan's room takes, from the editor's test hook. */
async function cornerOf(page: Page, scanId: string): Promise<{ x: number, y: number }[]> {
  return page.evaluate((id) => {
    const hook = (window as never as { __editorTest: { viewPixelOf(scanId: string, x: number, y: number, z: number): { x: number, y: number } | null } }).__editorTest
    return [[-2, -1.5], [2, -1.5], [-2, 1.5], [2, 1.5]].map(([x, z]) => hook.viewPixelOf(id, x!, 0, z!)!)
  }, scanId)
}

/** Waits until the view stands still. */
async function settled(page: Page, scanId: string): Promise<{ x: number, y: number }[]> {
  let before = ''
  await expect.poll(async () => {
    const now = JSON.stringify((await cornerOf(page, scanId)).map((at) => [Math.round(at.x), Math.round(at.y)]))
    const still = now === before
    before = now
    return still
  }, { intervals: [120] }).toBe(true)
  return cornerOf(page, scanId)
}

test.describe('going to a room', () => {
  test.setTimeout(120_000)

  for (const viewport of WINDOWS) {
    test.describe(`in a ${viewport.width} x ${viewport.height} window`, () => {
      test.use({ viewport })

      test('its name in the view goes to it, and the address, a reload, Back and Esc agree', async ({ page }) => {
        await sampleHome(page)
        await openSampleHome(page)
        // Every scanned room is named, lined up or not. The Kids room has no scan and no name in the view.
        await expect(page.locator('#room-plates button')).toHaveText(['Living room', 'Kitchen', 'Hall', 'Bedroom'])
        await expect(page.locator('#home-here')).toBeHidden()

        await page.locator('#btn-reset-camera').click()
        await settled(page, 's-kitchen')
        await plate(page, 'Kitchen').click()
        await expect(here(page)).toHaveText('Kitchen')
        await expect(page).toHaveURL(/[?&]room=kitchen(&|$)/)
        // Its floor is in the view, as wide as the view allows or as tall.
        const view = (await page.locator('#viewport').boundingBox())!
        const floor = await settled(page, 's-kitchen')
        for (const at of floor) {
          expect(at.x).toBeGreaterThan(view.x)
          expect(at.x).toBeLessThan(view.x + view.width)
          expect(at.y).toBeGreaterThan(view.y)
          expect(at.y).toBeLessThan(view.y + view.height)
        }
        const spread = (pick: (at: { x: number, y: number }) => number): number => Math.max(...floor.map(pick)) - Math.min(...floor.map(pick))
        expect(Math.max(spread((at) => at.x) / view.width, spread((at) => at.y) / view.height)).toBeGreaterThan(0.35)
        // The others drop back, names and dots.
        await expect(page.locator('#room-plates button.is-dim')).toHaveText(['Living room', 'Hall', 'Bedroom'])
        await expect(plate(page, 'Kitchen')).toHaveAttribute('aria-pressed', 'true')

        await page.reload()
        await sampleHomeDrawn(page)
        await expect(here(page)).toHaveText('Kitchen')

        // A room that isn't lined up, from the list of the whole place.
        await page.locator('#home-here button').first().click()
        await expect(page.locator('#home-here')).toBeHidden()
        const row = page.locator('#rooms-list .ed-row', { hasText: 'Bedroom' })
        await row.locator('.ed-row-main').click()
        await expect(here(page)).toHaveText('Bedroom')
        await expect(page).toHaveURL(/[?&]room=bedroom(&|$)/)

        await page.goBack()
        await expect(page.locator('#home-here')).toBeHidden()
        await page.goBack()
        await expect(here(page)).toHaveText('Kitchen')
        await page.goForward()
        await expect(page.locator('#home-here')).toBeHidden()
        await page.goForward()
        await expect(here(page)).toHaveText('Bedroom')

        // The first Esc may let go of a thing. With none picked it goes back to the whole place.
        await page.locator('#viewport canvas').first().hover()
        await page.keyboard.press('Escape')
        await expect(page.locator('#home-here')).toBeHidden()
        await expect(page).not.toHaveURL(/room=/)
        await expect(page.locator('#room-plates button.is-dim')).toHaveCount(0)
      })
    })
  }

  test("a click on a room's dots goes there, and the place's name goes back", async ({ page }) => {
    await sampleHome(page)
    await openSampleHome(page, '&room=living')
    await expect(here(page)).toHaveText('Living room')
    await page.locator('#home-here button').first().click()
    await expect(page.locator('#home-here')).toBeHidden()
    await settled(page, 's-kitchen')
    // The far corner of the Kitchen's floor: dots, and no name over them.
    const spot = await page.evaluate(() => (window as never as { __editorTest: { viewPixelOf(scanId: string, x: number, y: number, z: number): { x: number, y: number } } }).__editorTest.viewPixelOf('s-kitchen', 1.2, 0, 1.2))
    await page.mouse.click(spot.x, spot.y)
    await expect(here(page)).toHaveText('Kitchen')
  })

  test('with less motion asked for, the view cuts to the room', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await sampleHome(page)
    await openSampleHome(page)
    await page.locator('#btn-reset-camera').click()
    await plate(page, 'Hall').click()
    await expect(here(page)).toHaveText('Hall')
    const first = await cornerOf(page, 's-hall')
    await page.waitForTimeout(400)
    const later = await cornerOf(page, 's-hall')
    // The controls' own damping still moves it by less than a pixel or two.
    first.forEach((at, i) => expect(Math.hypot(at.x - later[i]!.x, at.y - later[i]!.y)).toBeLessThan(3))
  })

  test('an address with a room of another place, or one that is gone, opens the whole place', async ({ page }) => {
    await sampleHome(page)
    await openSampleHome(page, '&room=attic')
    await expect(page.locator('#home-here')).toBeHidden()
    expect(ROOMS.length).toBe(4)
  })
})
