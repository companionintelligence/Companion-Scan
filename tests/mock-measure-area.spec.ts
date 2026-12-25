/**
 * The editor's area and angle tool (src/viewer/measure-area-tool.ts) on a live page: real clicks on a real scan, the
 * order of the tool's listeners against the editor's own, the two measuring tools taking turns, and the floor plan rooms
 * of the splat fixture. The geometry and units are covered without a browser (tests/unit/node/measure_area*.test.ts).
 *
 * Requirements: Vite dev server (VITE_URL), the server behind its proxy, a seeded default world and the splat fixture.
 * Run: npm run test:box -- tests/mock-measure-area.spec.ts
 */
import { test, expect, type Page } from '@playwright/test'
import { drawSeededScans } from './support/seeded-editor'
import { openEditorTab } from './support/editor-page'

const FIXTURE_SCAN_ID = 'scan-splat-fixture'

interface Hook {
  active: boolean
  closed: boolean
  points: Array<{ position: { x: number; y: number; z: number }; source: { scale: string; scanId: string | null } }>
  measurement: { area: number | null; perimeter: number } | null
}

const state = (page: Page): Promise<Hook> =>
  page.evaluate(() => {
    const tool = (window as unknown as { __areaMeasureTool: Hook }).__areaMeasureTool
    return JSON.parse(JSON.stringify({
      active: tool.active,
      closed: tool.closed,
      points: tool.points.map((p) => ({ position: p.position, source: p.source })),
      measurement: tool.measurement && { area: tool.measurement.area, perimeter: tool.measurement.perimeter },
    })) as Hook
  })

async function openEditor(page: Page): Promise<string[]> {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  // The editor reloads the Place, with a loading overlay over the canvas and the tool closed, whenever any scan is deleted.
  // The specs share one server and others delete scans while this one runs, so this page takes no events from it.
  await page.routeWebSocket('**/events', () => {})
  // ?mock=editor: window.__areaMeasureTool exists only in a dev build opened with it (src/viewer/viewer.ts).
  await page.goto('/viewer.html?world=default&mock=editor')
  // A Ready chip exists as soon as geometry loads, even with the Scans list closed.
  await expect(page.locator('.scan-status', { hasText: /Ready/ }).first()).toBeAttached({ timeout: 60_000 })
  return errors
}

test.describe('Area and angle measurement in the editor', () => {
  test.setTimeout(120_000)
  test.use({ serviceWorkers: 'block' })

  test('picks points on a scan, closes the shape, reads it out, and gives way to the distance tool', async ({ page }) => {
    await drawSeededScans(page, file => file.endsWith('home-00-studio-a.glb'))
    const errors = await openEditor(page)
    // Frame one scan, so that clicks about the middle of the view land on it.
    await openEditorTab(page, 'scans')
    await page.locator('.scan-item:visible', { has: page.locator('.scan-status', { hasText: /Ready/ }) }).first().locator('.scan-name').click()
    await page.waitForTimeout(1500)

    const button = page.locator('#measure-area')
    const strip = page.locator('#measure-strip')
    await expect(strip).toBeHidden()
    await page.click('#btn-measure')
    await expect(strip).toBeVisible()
    await button.click()
    await expect(button).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('#measure-distance'), 'one measuring tool at a time').toHaveAttribute('aria-pressed', 'false')
    await expect(page.locator('#measure-say')).toHaveText('Click the corners. Click the first corner again to close it.')

    // Try spots over the view until three have landed on geometry. A spot can miss, or lie under an object chip.
    const canvas = page.locator('#viewer-canvas')
    const box = (await canvas.boundingBox())!
    const spots = [[0.45, 0.45], [0.58, 0.47], [0.52, 0.6], [0.4, 0.55], [0.6, 0.58], [0.5, 0.4], [0.47, 0.52], [0.55, 0.53]] as const
    for (const [x, y] of spots) {
      if ((await state(page)).points.length >= 3) break
      await canvas.click({ position: { x: box.width * x, y: box.height * y } })
    }
    const picked = await state(page)
    expect(picked.points.length, 'three clicks landed on the scan').toBe(3)

    // Enter must close, not press whatever has focus.
    await page.locator('#measure-say').click()
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await state(page)).closed).toBe(true)
    const closed = await state(page)
    expect(closed.measurement!.perimeter).toBeGreaterThan(0)
    await page.locator('#measure-numbers > summary').click()
    await expect(page.locator('#measure-area-results')).toContainText('Perimeter:')
    await expect(page.locator('#measure-area-results')).toContainText('Angle at 3:')
    await expect(page.locator('.measure-area-label-total')).toBeVisible()
    await expect(page.locator('.measure-area-label-corner')).toHaveCount(3)
    // The test homes record no unit, so the numbers are approximate metres and say the unit is not confirmed.
    expect(closed.points.every((p) => p.source.scale === 'unrecorded' && p.source.scanId !== null), JSON.stringify(closed.points)).toBe(true)
    await expect(page.locator('#measure-area-results')).toContainText('≈')
    await expect(page.locator('#measure-area-results')).toContainText('does not record its unit')
    await expect(page.locator('#measure-area-results')).not.toContainText('units')
    await page.screenshot({ path: test.info().outputPath('measure-area-closed.png') })

    await page.click('#measure-clear')
    await expect.poll(async () => (await state(page)).points.length).toBe(0)
    await expect(page.locator('.measure-area-label')).toHaveCount(0)

    await page.click('#measure-distance')
    await expect(button).toHaveAttribute('aria-pressed', 'false')
    expect((await state(page)).active).toBe(false)
    await page.click('#measure-done')
    await expect(strip).toBeHidden()
    await expect(page.locator('#btn-measure')).toHaveAttribute('aria-pressed', 'false')
    expect(errors, `page errors: ${errors.join('; ')}`).toEqual([])
  })

  test('at phone width the strip stays on screen, over the tools', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const errors = await openEditor(page)
    await page.locator('#btn-measure').click()
    await page.locator('#measure-area').click()
    const strip = (await page.locator('#measure-strip').boundingBox())!
    const tool = (await page.locator('#btn-measure').boundingBox())!
    expect(strip.x).toBeGreaterThanOrEqual(0)
    expect(strip.x + strip.width).toBeLessThanOrEqual(390)
    expect(strip.y + strip.height, 'the strip ends above the tools').toBeLessThanOrEqual(tool.y)
    await page.screenshot({ path: test.info().outputPath('measure-area-phone.png') })
    await page.locator('#measure-done').click()
    await expect(page.locator('#measure-strip')).toBeHidden()
    expect(errors, `page errors: ${errors.join('; ')}`).toEqual([])
  })

  test('shows the rooms of the floor plan the editor has loaded, and drops them when the tool closes', async ({ page }) => {
    const world = await (await page.request.get('/worlds/default')).json() as { scans: Array<{ scanId: string; filename: string }> }
    const fixture = world.scans.find((scan) => scan.scanId === FIXTURE_SCAN_ID)
    test.skip(!fixture,
      'Fixture missing: run npm run test:splat:make-fixture, or run this through scripts/test-box.mjs')
    await drawSeededScans(page, file => file === fixture?.filename)
    const errors = await openEditor(page)
    await expect(page.locator('.scan-item')).toHaveCount(1)
    await openEditorTab(page, 'scans')
    await page.locator(`.scan-item[data-scan-id="${FIXTURE_SCAN_ID}"]`).click()
    await page.click('#btn-measure')
    await page.click('#measure-area')
    const rooms = page.locator('#measure-area-floor-plan')
    // The numbers are there once there is something to measure and the rooms of the plan are among them.
    await page.locator('#measure-numbers').evaluate((fold) => { (fold as HTMLDetailsElement).hidden = false; (fold as HTMLDetailsElement).open = true })
    await expect(rooms).toBeVisible({ timeout: 20_000 })
    await expect(rooms).toContainText('Floor plan rooms:')
    await expect(rooms).toContainText('Room 1: 12.0 m²')
    await expect(rooms).toContainText('derived, not surveyed')
    await expect(rooms.locator('button, input, a')).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath('measure-area-floor-plan.png') })

    await page.click('#measure-done')
    await expect(page.locator('#measure-strip')).toBeHidden()
    await expect(rooms).toBeHidden()
    expect(errors, `page errors: ${errors.join('; ')}`).toEqual([])
  })
})
