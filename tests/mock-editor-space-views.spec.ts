import { test, expect, type Page } from '@playwright/test'
import { openShow } from './support/editor-page'
import { buildGlb } from './unit/server/khr_glb_fixture'

test.use({ serviceWorkers: 'block' })
test.setTimeout(90_000)

const scanId = 'scan-splat-fixture'
const cloud = Buffer.from(buildGlb([{ name: 'Cloud', attributes: [
  { semantic: 'POSITION', type: 'VEC3', values: [-1, 0, -1, 0, 1, 0, 1, 0, 1, 1, 1, 1] },
] }]))

async function loadEditor(page: Page, optIn = false) {
  if (optIn) {
    await page.route(/\/viewer\.html/, async route => {
      const response = await route.fetch()
      await route.fulfill({ response, body: (await response.text()).replace('<head>',
        '<head><meta name="scan-explore" content="/explore.html">') })
    })
  }
  await page.route(/\/scans\/splat-fixture(?:\.opt)?\.glb(?:\?|$)/, route =>
    route.fulfill({ body: cloud, contentType: 'model/gltf-binary' }))
  await page.goto('/viewer.html?world=default&scan=' + scanId)
  await expect(page.locator('.scan-item.active')).toHaveAttribute('data-scan-id', scanId, { timeout: 45_000 })
  await expect(page.locator('#loading-overlay')).not.toHaveClass(/visible/, { timeout: 45_000 })
  await expect(page.locator('#space-visual option[value=cloud]')).toHaveCount(1)
  await openShow(page)
}

test('one layer alone shows the points by themselves until another switch or Off puts the rest back', async ({ page }) => {
  let requests = 0
  page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/atlas/')) requests++ })
  await loadEditor(page)
  const visual = page.getByRole('combobox', { name: 'One layer alone' })
  const things = page.locator('[data-show="things"]')
  const before = await things.isChecked()
  await visual.selectOption('cloud')
  await expect(page.locator('#space-status')).toHaveText('4 points')
  await page.locator('#space-dot-size').press('ArrowRight')
  await expect(page.locator('#space-size output')).toHaveText('3.5 px')
  await page.locator('#space-cut').check()
  // It is a look and no switch: the switches stay as they were.
  expect(await things.isChecked()).toBe(before)
  await page.locator('[data-show="names"]').click()
  await expect(visual).toHaveValue('')
  await expect(page.locator('#space-size')).toBeHidden()
  await visual.selectOption('cloud')
  await expect(page.locator('#space-status')).toHaveText('4 points')
  await visual.selectOption('')
  await expect(page.locator('#space-status')).toHaveText('')
  await expect(page.locator('#space-film')).toBeHidden()
  // The scan picked here is the room the 3D rooms page opens on.
  await page.keyboard.press('Escape')
  await page.locator('#place-menu > summary').click()
  await expect(page.getByRole('link', { name: 'Explore 3D rooms' })).toHaveAttribute('href', '/explore.html?room=' + scanId)
  await expect(page.getByRole('link', { name: 'Open a room file' })).toHaveAttribute('href', '/explore.html?local=1')
  expect(requests).toBe(0)
})

test('opt-in renderings load only on request and a late cloud cannot replace a newer layer', async ({ page }) => {
  let reads = 0
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  await page.route('**/atlas/manifest.json', route => route.fulfill({
    json: { rooms: [{ key: 'Room', slug: 'default', scanId, hasVideo: false, hasPoints: true }] },
  }))
  await page.route('**/atlas/rooms/Room/points.glb', async route => {
    reads++
    if (reads === 1) await hold
    await route.fulfill({ body: cloud, contentType: 'model/gltf-binary' })
  })
  await loadEditor(page, true)
  const visual = page.locator('#space-visual')
  await expect(page.locator('#space-explore')).toHaveAttribute('href', '/explore.html?room=Room')
  await expect(page.locator('#space-film')).toBeHidden()
  expect(reads).toBe(0)
  await visual.selectOption('points')
  await expect.poll(() => reads).toBe(1)
  await visual.selectOption('cloud')
  release()
  await expect(page.locator('#space-status')).toHaveText('4 points')
  await visual.selectOption('points')
  await expect(page.locator('#space-status')).toContainText('4 points · Learned')
  await expect(page.locator('#space-cut')).toBeChecked()
  await visual.selectOption('')
  await expect(page.locator('#space-size')).toBeHidden()
})
