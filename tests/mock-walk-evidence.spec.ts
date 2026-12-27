import { test, expect, type Page } from '@playwright/test'
import { actAsDesktop, actAsPhone, HUB_SLUG, startHubServer, type HubServer } from './support/hub-server'
import { openEditorTab, openScanPanel } from './support/editor-page'
import { tinyPlaceLoaded } from './support/tiny-place'

test.use({ serviceWorkers: 'block', viewport: { width: 1280, height: 820 } })
let hub: HubServer
test.afterEach(async () => { await hub?.close() })

async function open(page: Page, phone = false, answers = {}) {
  hub = await startHubServer({ admitsPage: !phone, answers })
  if (phone) await actAsPhone(page, hub)
  else await actAsDesktop(page, hub)
  await page.goto('/viewer.html?world=' + HUB_SLUG + '&mock=editor')
  await tinyPlaceLoaded(page)
  await openEditorTab(page, 'scans')
  await page.locator('.scan-item').first().locator('.scan-name').click()
  await openScanPanel(page)
  await page.locator('#review-walk').click()
  const walk = page.getByRole('dialog', { name: 'Review scan' })
  await expect(walk.getByRole('img', { name: 'Photo 2' })).toBeVisible({ timeout: 15000 })
  if (phone) await page.setViewportSize({ width: 390, height: 844 })
  await walk.getByText('Find photo evidence').click()
  return walk
}

for (const phone of [false, true]) test((phone ? 'phone' : 'desktop') + ' checks local tags and opens the original signed photo', async ({ page }) => {
  const walk = await open(page, phone)
  const requests = () => hub.asked.filter(r => r.path.startsWith('/sessions/') || r.path.includes('/frames/'))
  const before = requests()
  const topic = walk.getByLabel('Object to find')
  await topic.selectOption('chair')
  await expect(walk).toContainText('Possible match')
  await expect(walk.getByRole('button', { name: /^Photo / })).toHaveCount(0)
  await topic.selectOption('door')
  await expect(walk).toContainText('No matching tags')
  await topic.selectOption('chair')
  const all = walk.getByLabel('Check the whole walk')
  await all.check()
  await expect(walk).toContainText('2 photos tagged')
  expect(requests()).toEqual(before)
  expect(hub.asked.filter(r => r.url.includes('chair') || r.path.includes('infer'))).toEqual([])
  await page.screenshot({ path: test.info().outputPath('evidence.png') })
  await walk.getByRole('button', { name: 'Photo 3' }).click()
  await expect(walk.getByRole('img', { name: 'Photo 3' })).toBeVisible()
  expect(requests().at(-1)).toMatchObject({ path: '/sessions/sess-hall/keyframes/kf-00002.jpg', token: 'right' })
  await all.uncheck()
  await expect(walk).toContainText('Through photo 3')
  await walk.getByRole('button', { name: 'Previous view' }).click()
  await expect(walk).toContainText('Possible match')
  await expect(walk.getByRole('button', { name: /^Photo / })).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new Event('companion-place-access-ended')))
  await expect(walk).toHaveCount(0)
})

test('a deleted tag invalidates old citations before reading the photo', async ({ page }) => {
  const answers: Record<string, unknown> = {}
  const walk = await open(page, false, answers)
  await walk.getByLabel('Object to find').selectOption('chair')
  await walk.getByLabel('Check the whole walk').check()
  answers['/sessions/sess-hall'] = {
    sessionId: 'sess-hall', glbFilename: 'sess-hall.glb', registeredScanId: 'hall',
    keyframeIndices: [0, 1, 2], frameTags: [],
  }
  const reads = () => hub.asked.filter(r => r.path.includes('/keyframes/')).length
  const before = reads()
  await walk.getByRole('button', { name: 'Photo 3' }).click()
  await expect(walk).toHaveCount(0)
  expect(reads()).toEqual(before)
})

test('revocation during source verification clears the walk without reading the photo', async ({ page }) => {
  const walk = await open(page)
  await walk.getByLabel('Object to find').selectOption('chair')
  await walk.getByLabel('Check the whole walk').check()
  hub.takesToken = false
  const start = hub.asked.length
  await walk.getByRole('button', { name: 'Photo 3' }).click()
  await expect(walk).toHaveCount(0)
  expect(hub.asked.slice(start).filter(r => r.path.includes('/keyframes/'))).toEqual([])
})

test('seeking while a citation is checked discards its late answer', async ({ page }) => {
  const walk = await open(page)
  await walk.getByLabel('Object to find').selectOption('chair')
  await walk.getByLabel('Check the whole walk').check()
  let deliver!: () => void
  const release = new Promise<void>(resolve => { deliver = resolve })
  const url = hub.origin + '/sessions/sess-hall'
  await page.route(url, async route => {
    await release
    await route.continue()
  })
  const requested = page.waitForRequest(url)
  await walk.getByRole('button', { name: 'Photo 3' }).click()
  await requested
  await walk.getByRole('button', { name: 'Previous view' }).click()
  await expect(walk.getByRole('img', { name: 'Photo 1' })).toBeVisible()
  const read = page.waitForResponse(url)
  deliver()
  await (await read).finished()
  await walk.getByLabel('Check the whole walk').uncheck()
  await expect(walk).toContainText('Through photo 1')
  expect(hub.asked.filter(r => r.path.endsWith('kf-00002.jpg') && r.method === 'GET')
    .length).toBe(0)
})

test('a photo withdrawn between verification and download invalidates the snapshot', async ({ page }) => {
  const walk = await open(page)
  await walk.getByLabel('Object to find').selectOption('chair')
  await walk.getByLabel('Check the whole walk').check()
  const source = hub.origin + '/sessions/sess-hall/keyframes/kf-00002.jpg'
  await page.route(source, async route => {
    const response = await route.fetch()
    await route.fulfill({ response, status: 410, body: '' })
  })
  await walk.getByRole('button', { name: 'Photo 3' }).click()
  await expect(walk).toHaveCount(0)
})
