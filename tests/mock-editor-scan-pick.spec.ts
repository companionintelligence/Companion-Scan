/**
 * The scan a person picks in the editor stays picked, and the job buttons name it.
 *
 * Once a Place's scans had all loaded, the editor selected the newest one to frame the first view, whatever had been
 * picked meanwhile. Train splat, Detect, Generate floor plan and the guided steps run on the selected scan, so the next
 * job went to another scan than the one picked. A reload of the Place, as after deleting another scan, did the same.
 *
 * Run against a Vite server started from this checkout:
 *   VITE_URL=https://127.0.0.1:5199 npx playwright test --project=chromium-mock mock-editor-scan-pick
 */
import { test, expect, type Page } from '@playwright/test'
import { mockTinyPlace, openTinyPlace, TINY_SLUG, tinyPlaceLoaded } from './support/tiny-place'
import { openEditorTab, openScanPanel } from './support/editor-page'

test.use({ serviceWorkers: 'block' })

const KITCHEN = { id: 'kitchen', name: 'Kitchen', capturedAt: '2026-11-01T10:00:00.000Z' }
/** The newest capture: the one the editor selects when nothing has been picked. */
const HALLWAY = { id: 'hallway', name: 'Hallway', capturedAt: '2026-11-20T10:00:00.000Z' }

const BATHROOM = { id: 'bathroom', name: 'Bathroom', capturedAt: '2026-11-10T10:00:00.000Z' }

const row = (page: Page, name: string) => page.locator('.scan-item', { hasText: name })
const selected = (page: Page) => page.locator('.scan-item.active .scan-name')

test('with nothing picked, the newest scan is selected when the Place has loaded', async ({ page }) => {
  await mockTinyPlace(page, [KITCHEN, HALLWAY])
  await openTinyPlace(page, 2)
  await tinyPlaceLoaded(page)
  await expect(selected(page)).toHaveText('Hallway')
})

test('a scan picked while another is still loading stays picked, and its job runs on it', async ({ page }) => {
  const place = await mockTinyPlace(page, [KITCHEN, { ...HALLWAY, held: true }])
  await openTinyPlace(page, 2)
  await expect(row(page, 'Kitchen').locator('.scan-status')).toHaveText('Ready')
  await openEditorTab(page, 'scans')
  await row(page, 'Kitchen').click()

  place.release('hallway')
  await tinyPlaceLoaded(page)
  await expect(row(page, 'Hallway').locator('.scan-status')).toHaveText('Ready')
  await expect(selected(page)).toHaveText('Kitchen')

  await openScanPanel(page)
  await page.click('#floor-plan-section > summary')
  await expect(page.locator('#job-target-plan')).toHaveText('Runs on the selected scan, Kitchen.')
  await page.click('#btn-floor-plan')
  await expect.poll(() => place.jobs.length).toBe(1)
  expect(place.jobs[0]).toMatchObject({ type: 'floor-plan', scanId: 'kitchen' })
})

test('a scan picked before its geometry arrived is shown when it does', async ({ page }) => {
  const place = await mockTinyPlace(page, [{ ...KITCHEN, held: true }, { ...HALLWAY, held: true }])
  await openTinyPlace(page, 2)
  await openEditorTab(page, 'scans')
  await row(page, 'Kitchen').click()

  place.release('kitchen')
  place.release('hallway')
  await tinyPlaceLoaded(page)
  await expect(selected(page)).toHaveText('Kitchen')
  // Its page says what can be done with a scan once it is in the view.
  await openScanPanel(page)
  await expect(page.locator('#scan-details-now')).toHaveText('Kitchen')
  await expect(page.locator('#scan-line-up')).toBeVisible()
})

test('the line by the job buttons follows a thing picked in another scan', async ({ page }) => {
  await mockTinyPlace(page, [KITCHEN, HALLWAY])
  await openTinyPlace(page, 2)
  await tinyPlaceLoaded(page)
  await openScanPanel(page)
  await expect(page.locator('#job-target-guided')).toHaveText('Runs on the selected scan, Hallway.')

  await page.evaluate(() => (window as unknown as { __editorTest: { selectFirstMesh: (scanId: string) => unknown } }).__editorTest.selectFirstMesh('kitchen'))
  await openScanPanel(page)
  await expect(page.locator('#job-target-guided')).toHaveText('Runs on the selected scan, Kitchen.')
  const preview = process.env.VITE_ENABLE_PLACEHOLDER_JOBS === 'true'
  await expect(page.locator('[data-workflow="prepare"]')).toHaveCount(preview ? 1 : 0)
  for (const type of ['ingest', 'semantic-pass']) {
    await expect(page.locator(`#job-type option[value="${type}"]`)).toHaveCount(preview ? 1 : 0)
  }
  const request = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/jobs'))
  await page.click('[data-workflow="understand"]')
  expect((await request).postDataJSON()).toMatchObject({ type: 'thing-correspondence', scanId: 'kitchen' })
  await expect(page.locator('#job-list')).not.toContainText('No jobs queued yet.')
})

test('a scan deleted in another editor leaves the picked one picked, though the Place reloads twice', async ({ page }) => {
  // The server can announce a delete twice and the editor reloads the Place for each.
  let announce: (filename: string) => void = () => {}
  await page.routeWebSocket('**/events*', (socket) => {
    announce = (filename) => socket.send(JSON.stringify({ type: 'scan-deleted', filename }))
  })
  const place = await mockTinyPlace(page, [KITCHEN, BATHROOM, HALLWAY])
  await openTinyPlace(page, 3)
  await tinyPlaceLoaded(page)
  await openEditorTab(page, 'scans')
  // A row's words have the panel's width.
  expect((await row(page, 'Kitchen').locator('.ed-row-main').boundingBox())!.width).toBeGreaterThan(250)
  await row(page, 'Kitchen').click()
  await expect(selected(page)).toHaveText('Kitchen')

  // Here a scan is deleted from its own page, which picks it, so this one goes in another editor.
  place.remove('bathroom')
  announce('bathroom.glb')
  announce('bathroom.glb')
  await expect(page.locator('.scan-item')).toHaveCount(2)
  await expect(row(page, 'Hallway').locator('.scan-status')).toHaveText('Ready')
  await tinyPlaceLoaded(page)
  await expect(selected(page)).toHaveText('Kitchen')
  await openScanPanel(page)
  await expect(page.locator('#job-target-guided')).toHaveText('Runs on the selected scan, Kitchen.')
})

test('deleting the picked scan moves the selection to the newest one left', async ({ page }) => {
  await mockTinyPlace(page, [KITCHEN, BATHROOM, HALLWAY])
  page.on('dialog', (dialog) => { void dialog.accept() })
  await openTinyPlace(page, 3)
  await tinyPlaceLoaded(page)
  await openEditorTab(page, 'scans')
  await row(page, 'Kitchen').click()

  await page.click('#scan-delete')
  await expect(page.locator('.scan-item')).toHaveCount(2)
  await expect(selected(page)).toHaveText('Hallway')
})

test('Send summary explicitly queues counts for the selected scan and never asks for a full export', async ({ page }) => {
  const place = await mockTinyPlace(page, [KITCHEN, HALLWAY])
  await openTinyPlace(page, 2)
  await tinyPlaceLoaded(page)
  await openEditorTab(page, 'scans')
  await row(page, 'Kitchen').click()
  await openScanPanel(page)
  await expect(page.locator('#summary-scope')).toContainText('Media, locations and notes stay here')
  expect(place.jobs).toHaveLength(0)
  await page.click('#btn-memory-summary')
  await expect(page.locator('#processing-flow-status')).toContainText('Summary queued')
  expect(place.jobs).toHaveLength(1)
  expect(place.jobs[0]).toMatchObject({ type: 'memory-summary', scanId: 'kitchen' })
})

test('Send summary says why the server refused it: a scan gone since it was picked, or a full queue', async ({ page }) => {
  await mockTinyPlace(page, [KITCHEN, HALLWAY])
  // What POST /worlds/:slug/jobs answers when the picked scan was deleted from another device, then when the world
  // already has as many jobs waiting as it takes (server/main.ts).
  const full = '200 jobs are already waiting in this world. Try again when some have finished.'
  const answers = [
    { status: 404, json: { error: 'Scan not found' } },
    { status: 503, headers: { 'Retry-After': '60' }, json: { error: full, code: 'queue-full' } },
  ]
  await page.route(new RegExp(`/worlds/${TINY_SLUG}/jobs(\\?.*)?$`), (route) => {
    const answer = route.request().method() === 'POST' ? answers.shift() : undefined
    return answer ? route.fulfill(answer) : route.fallback()
  })
  await openTinyPlace(page, 2)
  await tinyPlaceLoaded(page)
  await openEditorTab(page, 'scans')
  await row(page, 'Kitchen').click()
  await openScanPanel(page)
  await page.click('#btn-memory-summary')
  await expect(page.locator('#processing-flow-status')).toHaveText('Scan not found')
  await page.click('#btn-memory-summary')
  await expect(page.locator('#processing-flow-status')).toHaveText(full)
})

test('a delayed patch read cannot bring back a scan deleted before it first appeared', async ({ page }) => {
  let send: ((event: object) => void) | undefined
  await page.routeWebSocket('**/events*', socket => {
    send = event => socket.send(JSON.stringify(event))
  })
  const scans = [KITCHEN]
  await mockTinyPlace(page, scans)
  const url = '**/worlds/' + TINY_SLUG
  const initial = page.waitForResponse(url)
  await openTinyPlace(page, 1)
  await tinyPlaceLoaded(page)
  await expect.poll(() => typeof send).toBe('function')
  const stale = await (await initial).json()
  stale.scans.push({ ...stale.scans[0], scanId: 'bathroom', filename: 'bathroom.glb', name: 'Bathroom' })
  const patch = { type: 'world-patched', worldId: 'world-tiny', scanId: 'kitchen' }
  let hold!: (release: () => Promise<void>) => void
  const held = new Promise<() => Promise<void>>(resolve => { hold = resolve })
  await page.route(url, route => hold(() => route.fulfill({ json: stale })), { times: 1 })
  send!({ ...patch, patchId: 'first' })
  const release = await held
  // Another patch acknowledges the ordered deletion before we let the older read finish.
  const newer = page.waitForResponse(url)
  send!({ type: 'scan-deleted', filename: 'bathroom.glb' })
  send!({ ...patch, patchId: 'second' })
  await (await newer).finished()
  // The follow-up read must see the current list, including a different new scan.
  scans.push(HALLWAY)
  await release()
  await expect(row(page, 'Hallway')).toHaveCount(1)
  await expect(row(page, 'Bathroom')).toHaveCount(0)
  await expect(selected(page)).toHaveText('Kitchen')
})
