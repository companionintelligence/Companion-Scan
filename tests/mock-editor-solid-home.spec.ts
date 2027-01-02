/**
 * Show > Solid home: the rooms as walls, doors, a floor and furniture drawn from their measured plan (src/viewer/solid-home.ts).
 *
 *   VITE_URL=https://localhost:5199 npx playwright test --project=chromium-mock mock-editor-solid-home
 */
import { readFile } from 'node:fs/promises'
import { test, expect, type Page } from '@playwright/test'
import { closeShow, openScanPanel, openShow, showSwitch, unfold } from './support/editor-page'
import { openSampleHome, sampleHome } from './support/sample-home'

test.use({ serviceWorkers: 'block' })
test.setTimeout(120_000)

const side = (x1: number, y1: number, x2: number, y2: number) => ({ x1, y1, x2, y2, bottomZ: 0, topZ: 2.5 })
/** The plan of a room of the sample home: 4 x 3 m, its middle at the scan's origin, a door to the south. */
const PLAN = {
  tool: 'test', frame: 'scan', units: 'm', floorZ: 0, ceilingZ: 2.5, areaM2: 12,
  walls: [side(-2, -1.5, 2, -1.5), side(2, -1.5, 2, 1.5), side(2, 1.5, -2, 1.5), side(-2, 1.5, -2, -1.5)],
  rooms: [{ polygon: [[-2, -1.5], [2, -1.5], [2, 1.5], [-2, 1.5]] }],
  openings: [{ kind: 'door', x1: -0.5, y1: -1.5, x2: 0.4, y2: -1.5, bottomZ: 0, topZ: 2 }], objects: [],
}

async function plans(page: Page, scans: readonly string[]): Promise<void> {
  for (const scan of scans) {
    await page.route((url) => url.pathname.endsWith(`/scans/${scan}.floor-plan.manifest.json`), (route) =>
      route.fulfill({ json: { status: 'ok', createdAt: '2026-01-01T00:00:00.000Z', units: 'm', frame: 'scan', areaM2: 12 } }))
    await page.route((url) => url.pathname.endsWith(`/scans/${scan}.floor-plan.json`), (route) => route.fulfill({ json: PLAN }))
  }
}

/** The parts drawn, as "wall", "thing:sofa". */
const drawn = (page: Page) => page.evaluate(() => {
  interface Node3D { type: string, name: string, visible: boolean, parent: Node3D | null, userData: Record<string, unknown>, traverse(visit: (node: Node3D) => void): void }
  const scene = (window as never as { __measureTool: { getScene(): Node3D } }).__measureTool.getScene()
  const seen = (node: Node3D | null): boolean => node === null || (node.visible && seen(node.parent))
  const found = { parts: [] as string[], dots: 0 }
  scene.traverse((node) => {
    const part = node.userData['part']
    if (part && seen(node)) found.parts.push(part === 'thing' ? `thing:${node.name}` : String(part))
    if (node.type === 'Points' && seen(node)) found.dots++
  })
  return { parts: found.parts.sort(), dots: found.dots }
})
const count = (parts: string[], kind: string) => parts.filter((part) => part === kind).length
const look = (page: Page, of: string) => page.locator(`[data-look="${of}"]`)

test('the rooms with a plan are drawn solid, the others stay as they are, and it is undone by another look', async ({ page }) => {
  await sampleHome(page)
  await plans(page, ['s-living', 's-kitchen'])
  await openSampleHome(page)
  await openShow(page)
  await look(page, 'dots').click()
  const before = (await drawn(page)).dots
  await expect(look(page, 'home')).toBeEnabled()
  await look(page, 'home').click()
  await expect(look(page, 'home')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('#show-look-say')).toContainText('Drawn from the measured plan: 8 walls, 2 doors')
  await expect(showSwitch(page, 'path')).toBeDisabled()
  const home = await drawn(page)
  expect([count(home.parts, 'wall'), count(home.parts, 'door'), count(home.parts, 'floor')]).toEqual([8, 2, 2])
  expect(home.parts).toEqual(expect.arrayContaining(['thing:sofa', 'thing:desk', 'thing:table', 'thing:fridge']))
  expect(home.dots).toBeLessThan(before)

  // Things, in Show, is the furniture too.
  await showSwitch(page, 'things').uncheck()
  expect((await drawn(page)).parts.filter((part) => part.startsWith('thing'))).toEqual([])
  await showSwitch(page, 'things').check()
  expect((await drawn(page)).parts).toContain('thing:sofa')

  await look(page, 'dots').click()
  expect(await drawn(page)).toEqual({ parts: [], dots: before })
})

test('a home with no walls says so', async ({ page }) => {
  await sampleHome(page)
  await openSampleHome(page)
  await openShow(page)
  await expect(look(page, 'home')).toBeDisabled()
  await expect(page.locator('#show-look-say')).toContainText('No walls were found here')
})

test('a click on the furniture picks the thing it stands for', async ({ page }) => {
  await sampleHome(page)
  await plans(page, ['s-kitchen'])
  await openSampleHome(page)
  await page.locator('#room-plates button', { hasText: 'Kitchen' }).click()
  await openShow(page)
  await look(page, 'home').click()
  await closeShow(page)
  await page.locator('#btn-plan').click()
  await page.waitForTimeout(1200) // Plan turns the view over a moment.
  // On the table's top, clear of its name.
  const name = (await page.locator('.label3d', { hasText: 'Table' }).boundingBox())!
  await page.mouse.click(name.x, name.y + name.height + 20)
  await expect(page.locator('#picked-title')).toHaveText('Table')
})

/** Where the sofa's stand-in is, across the room. Null when it isn't drawn. */
const sofaAt = (page: Page) => page.evaluate(() => {
  interface Node3D { name: string, userData: Record<string, unknown>, children: Node3D[], matrixWorld: { elements: number[] }, traverse(visit: (node: Node3D) => void): void }
  const scene = (window as never as { __measureTool: { getScene(): Node3D } }).__measureTool.getScene()
  const found: number[] = []
  scene.traverse((node) => {
    if (node.userData['part'] === 'thing' && node.name === 'sofa') node.traverse((mesh) => { const { geometry } = mesh as never as { geometry?: { computeBoundingBox(): void, boundingBox: { min: { x: number }, max: { x: number } } } }; if (geometry) { geometry.computeBoundingBox(); found.push((geometry.boundingBox.min.x + geometry.boundingBox.max.x) / 2 + mesh.matrixWorld.elements[12]!) } })
  })
  return found[0] === undefined ? null : Math.round(found[0] * 100) / 100
})

test('a thing that is moved takes its stand-in along, and a move taken back brings it back', async ({ page }) => {
  await sampleHome(page)
  await plans(page, ['s-living'])
  await openSampleHome(page)
  await openShow(page)
  await look(page, 'home').click()
  await closeShow(page)
  await page.locator('#find-thing').fill('sofa')
  await page.locator('#find-results [role="option"]').first().click()
  const before = await sofaAt(page)
  expect(before).not.toBeNull()
  await page.click('#thing-by-numbers')
  await unfold(page, '#picked-move', ['move-more'])
  await page.fill('#xf-position-x', '0.9')
  await page.press('#xf-position-x', 'Enter')
  await expect.poll(() => sofaAt(page)).not.toBe(before)
  await page.click('#move-cancel')
  await expect.poll(() => sofaAt(page)).toBe(before)
  // Show reads the homes: the one drawn stays.
  await openShow(page)
  await expect(page.locator('#show-look-say')).toContainText('Drawn from the measured plan')
  expect((await drawn(page)).parts).toContain('thing:sofa')
})

test('the scan\'s files have the solid home as one 3D file', async ({ page }) => {
  await sampleHome(page)
  await plans(page, ['s-living'])
  await openSampleHome(page)
  await openScanPanel(page, { room: 'Living room' })
  const button = page.locator('#solid-home-download')
  await button.evaluate((node) => { for (let fold = node.closest('details'); fold; fold = fold.parentElement?.closest('details') ?? null) fold.open = true })
  const download = page.waitForEvent('download')
  await button.click()
  const file = await download
  expect(file.suggestedFilename()).toBe('solid-home.glb')
  const bytes = await readFile((await file.path())!)
  expect(bytes.toString('ascii', 0, 4)).toBe('glTF')
  expect(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12))).not.toContain('s-living')
})

for (const width of [320, 390]) {
  test(`at ${width} px wide the five looks are whole words`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 })
    await sampleHome(page)
    await plans(page, ['s-living'])
    await openSampleHome(page)
    await openShow(page)
    for (const button of await page.locator('#show-panel [data-look]').all()) {
      expect(await button.evaluate((node) => node.scrollWidth <= node.clientWidth), await button.innerText()).toBe(true)
    }
  })
}
