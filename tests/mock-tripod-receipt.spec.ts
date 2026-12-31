import { expect, test } from '@playwright/test'
import { pressWay } from './support/home'

test('a tripod upload shows skipped photos and the server’s warning when the tripod closes', async ({ page }) => {
  test.setTimeout(60_000)
  await page.route(/\/authenticate\/whoami(\?optional=1)?$/, route => route.fulfill({ status: 404, json: {} }))
  await page.route('**/authenticate/status', route => route.fulfill({ json: { enabled: false } }))
  const place = {
    projectId: 'home', name: 'Home', floors: [], areas: [{ areaId: 'study', name: 'Study', kind: 'room' }],
    createdAt: 1, updatedAt: 1, revision: 1,
  }
  await page.route('**/projects', route => route.fulfill({ json: [place] }))
  await page.route('**/projects/home', route => route.fulfill({ json: place }))
  await page.route('**/projects/home/world', route => route.fulfill({ json: { scans: [], jobs: [], things: [], editPatches: [], comments: [] } }))
  // Whether the test server's computer has the tools to build does not matter here.
  await page.route('**/capabilities?versions=0', route => route.fulfill({
    json: { pipelines: ['capture-inference', 'colmap-poses'].map(id => ({ id, status: 'ready' })) },
  }))
  const warning = 'Spots 1 and 2 photographed almost the same view. Depth and size may be unreliable.'
  // Import photos as on a headset where the browser refuses camera access.
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async () => { throw new DOMException('Unavailable', 'NotAllowedError') },
    })
  })
  await page.route('**/ingest-photos', route => route.fulfill({
    status: 202,
    json: { frameCount: 4, droppedBlurry: 2, warnings: [warning, 'Another warning'] },
  }))
  await page.goto('/?mock=xr8&project=home')
  await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
  await pressWay(page, 'tripod')
  await expect(page.locator('#tripod-say-body')).toContainText(/floor.*ceiling/)
  for (let spot = 1; spot <= 3; ++spot) {
    await page.locator(spot === 1 ? '#tripod-start' : '#tripod-next').click()
    const picker = page.waitForEvent('filechooser')
    await page.locator('#tripod-gallery').click()
    await (await picker).setFiles([1, 2].map(i => ({
      name: `spot-${spot}-${i}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.from([255, 216, 255, 217]),
    })))
    await expect(page.locator('#tripod-count')).toContainText('2 photos')
    await page.locator('#tripod-spot-done').click()
    if (spot === 2) await page.locator('#tripod-skip-distance').click()
  }
  await page.locator('#tripod-room-name').fill('Study')
  await page.locator('#tripod-send').click()
  await expect(page.locator('#tripod')).toHaveCount(0)
  const toast = page.locator('.fp-toast-host')
  await expect(toast).toContainText(`Processing 4 photos from 3 spots. 2 blurry photos skipped. ${warning}`)
  await expect(toast).not.toContainText('Another warning')
})
