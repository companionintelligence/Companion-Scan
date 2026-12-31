/**
 * The street map under the scans in the editor's 3D view (src/viewer/map-plane-panel.ts): on where the Place has a location,
 * nothing asked of a tile host before the person says yes, its credit beside it, and why it isn't there where it can't be.
 *
 *   VITE_URL=https://localhost:5199 npx playwright test --project=chromium-mock mock-editor-street-map
 */
import { test, expect, type Page } from '@playwright/test'
import { closeShow, openShow, showSwitch } from './support/editor-page'
import { openSampleHome, sampleHome } from './support/sample-home'

test.use({ serviceWorkers: 'block' })
test.setTimeout(120_000)

/** Greenwich, where the meridian is. */
const LOCATED = { localFrame: { axes: { x: 'east', y: 'up', z: 'south' }, units: 'meters' }, originGeoPose: { lat: 51.4779, lng: -0.0015 } }
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

async function tileServer(page: Page): Promise<string[]> {
  const asked: string[] = []
  await page.route(/\/capabilities(\?|$)/, (route) => route.fulfill({ json: { basemap: {
    kind: 'raster', urlTemplate: 'https://tiles.example.test/{z}/{x}/{y}.png', attribution: [{ text: '© Example maps', href: 'https://example.test/' }], maxZoom: 19,
  } } }))
  await page.route(/tiles\.example\.test/, (route) => {
    asked.push(route.request().url())
    // Two places with one picture read as a notice from the host, not a map, so each has its own bytes.
    return route.fulfill({ contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: Buffer.concat([PIXEL, Buffer.from(route.request().url())]) })
  })
  return asked
}

for (const viewport of [{ width: 1440, height: 860 }, { width: 390, height: 844 }]) {
  test(`a located place asks once, then has its map under the rooms, at ${viewport.width} px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await sampleHome(page, { world: LOCATED })
    const asked = await tileServer(page)
    await openSampleHome(page)
    const panel = page.locator('#map-plane-panel')
    await expect(panel).toContainText('Show map tiles from tiles.example.test?')
    expect(asked, 'nothing is asked of the host before a yes').toEqual([])
    await panel.getByRole('button', { name: 'Show map' }).click()
    await expect(panel.getByRole('link', { name: '© Example maps' })).toBeVisible({ timeout: 20_000 })
    expect(asked.length).toBeGreaterThan(0)
    // Answered, it is one line and the credit. Opened, it says what the place's location is worth.
    await expect(panel.locator('details')).toHaveJSProperty('open', false)
    await panel.locator('summary').click()
    await expect(panel).toContainText('Placed roughly')
    await panel.locator('summary').click()

    // A room's name, the compass, the scale and the map's panel lie beside or under one another.
    await page.locator('#room-plates button', { hasText: 'Living room' }).click()
    // The left panel names the room on a computer.
    const roomName = page.locator('#room-here')
    await (viewport.width > 720 ? expect(roomName).toBeHidden() : expect(roomName).toBeVisible())
    const boxes = await Promise.all([...(viewport.width > 720 ? [] : ['#room-here']), '#compass-widget', '#scale-widget', '#map-plane-panel'].map(async (id) => ({ id, ...(await page.locator(id).boundingBox())! })))
    for (const [i, a] of boxes.entries()) {
      for (const b of boxes.slice(i + 1)) {
        expect(a.x + a.width <= b.x + 0.5 || b.x + b.width <= a.x + 0.5 || a.y + a.height <= b.y + 0.5 || b.y + b.height <= a.y + 0.5, `${a.id} over ${b.id}`).toBe(true)
      }
    }

    await openShow(page)
    await expect(showSwitch(page, 'streetMap')).toBeChecked()
    await showSwitch(page, 'streetMap').uncheck()
    await closeShow(page)
    await expect(panel).toBeHidden()
  })
}

test('a place with no location says so in Show and opens where it is set', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 860 })
  await sampleHome(page, { world: { localFrame: LOCATED.localFrame } })
  const asked = await tileServer(page)
  await openSampleHome(page)
  await expect(page.locator('#map-plane-panel')).toBeHidden()
  await openShow(page)
  await expect(showSwitch(page, 'streetMap')).toBeDisabled()
  await expect(page.locator('#show-why-streetMap')).toHaveText('This Place has no location yet: set one in Place location first.')
  await page.locator('#show-locate').click()
  await expect(page.locator('#show-menu')).toHaveJSProperty('open', false)
  await expect(page.locator('#picked-place')).toBeVisible()
  expect(asked).toEqual([])
})

test('the map of every place is in the place menu', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 860 })
  await sampleHome(page)
  await openSampleHome(page)
  await page.locator('#place-menu > summary').click()
  await page.locator('#place-menu-map').click()
  await expect(page.locator('#geomap-drawer')).toHaveClass(/geomap-open/)
  await expect(page.locator('#place-menu')).toHaveJSProperty('open', false)
})
