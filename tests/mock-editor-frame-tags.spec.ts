import { expect, test } from '@playwright/test'
import { mockTinyPlace, openTinyPlace, tinyPlaceLoaded } from './support/tiny-place'
import { openEditorTab } from './support/editor-page'

test.use({ serviceWorkers: 'block' })
const scan = { id: 'saved', name: 'Office', sessionId: 'sess-saved', capturedAt: '2026-11-01T10:00:00.000Z' }
const other = { ...scan, id: 'other', name: 'Hall', sessionId: 'sess-other' }
const tag = { label: 'chair', confidence: .91, bbox: [.1, .25, .6, .75] }
const record = {
  sessionId: scan.sessionId, keyframeIndices: [2, 8],
  frameTags: [
    { index: 8, detections: [{ ...tag, label: 'book', confidence: .8 }] },
    { index: 1, detections: [{ ...tag, label: 'couch' }] },
    { index: 2, detections: [tag, { ...tag, label: '<svg onload="alert()">' }, { ...tag, label: 'person' },
      { ...tag, confidence: 1.3 }, { ...tag, bbox: [.8, .25, .6, .75] }, { ...tag, bbox: [0, 0, 2, 1] }] },
    { index: 2, detections: [{ ...tag, label: 'duplicate' }] },
  ],
}

test('saved photo tags use real frame numbers without a GLB and only load the requested photo', async ({ page }) => {
  const place = await mockTinyPlace(page, [scan, other])
  await page.route('**/scans/*.glb', route => route.fulfill({ status: 404 }))
  await page.route('**/sessions/sess-saved', route => route.fulfill({ json: record }))
  await page.route('**/sessions/sess-other', route => route.fulfill({ status: 403 }))
  const photos: string[] = []
  await page.route('**/sessions/*/keyframes/*', route => {
    photos.push(new URL(route.request().url()).pathname)
    if (photos.length > 1) return route.fulfill({ status: 404 })
    return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"/>' })
  })
  await openTinyPlace(page, 2)
  await tinyPlaceLoaded(page)
  await openEditorTab(page, 'scans')
  await page.click('.scan-item[data-scan-id="saved"]')
  await openEditorTab(page, 'photos')
  const panel = page.locator('#frame-tags')
  await expect(panel).toBeVisible()
  await expect(panel).toContainText('2 tagged photos')
  await expect(panel).toContainText('Frame #2')
  await expect(panel.locator('li')).toHaveText(['chair · 91%'])
  expect(photos).toEqual([])
  await panel.getByRole('button', { name: 'Show photo' }).click()
  const box = panel.locator('.frame-tags-stage span')
  await expect(box).toBeVisible()
  expect(photos).toEqual(['/sessions/sess-saved/keyframes/kf-00002.jpg'])
  const image = (await panel.locator('img').boundingBox())!
  const rect = (await box.boundingBox())!
  expect((rect.x - image.x) / image.width).toBeCloseTo(.1)
  expect((rect.y - image.y) / image.height).toBeCloseTo(.25)
  expect(rect.width / image.width).toBeCloseTo(.5)
  expect(rect.height / image.height).toBeCloseTo(.5)
  await panel.getByRole('button', { name: 'Next tagged photo' }).click()
  await expect(panel).toContainText('Frame #8')
  await expect(panel.locator('li')).toHaveText(['book · 80%'])
  await expect(panel).toContainText('Photo unavailable.')
  await expect(box).toHaveCount(0)
  expect(photos.at(-1)).toBe('/sessions/sess-saved/keyframes/kf-00008.jpg')
  await openEditorTab(page, 'scans')
  await page.click('.scan-item[data-scan-id="other"]')
  await openEditorTab(page, 'photos')
  await expect(panel).toBeHidden()
  await expect(panel.locator('li')).toHaveCount(0)
  expect(place.patches).toEqual([])
})

test('an answer for another session cannot put its detections on this scan', async ({ page }) => {
  await mockTinyPlace(page, [scan])
  await page.route('**/sessions/sess-saved', route => route.fulfill({ json: { ...record, sessionId: 'sess-wrong' } }))
  await openTinyPlace(page, 1)
  await tinyPlaceLoaded(page)
  const answer = page.waitForResponse('**/sessions/sess-saved')
  await openEditorTab(page, 'photos')
  await answer
  await expect(page.locator('#frame-tags')).toBeHidden()
  await expect(page.locator('#frame-tags li')).toHaveCount(0)
})

test('a citation opens its original frame, selects the right box and refuses stale revisions', async ({ page }) => {
  const { frameTagRevision, savedFrameTags } = await import('../src/shared/quest-frame-tags.ts')
  const frame = savedFrameTags(record.frameTags, 2000).find(f => f.index === 8)!
  const rev = await frameTagRevision(scan.sessionId, frame)
  await mockTinyPlace(page, [scan, other])
  await page.route('**/sessions/sess-saved', r => r.fulfill({ json: record }))
  let photos = 0
  await page.route('**/sessions/*/keyframes/*', r => {
    photos++
    return r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"/>' })
  })
  const path = '/viewer.html?world=tiny-place&mock=editor&scan=saved&frame=8&detection=0&revision='
  await page.goto(path+rev)
  await tinyPlaceLoaded(page)
  await expect(page.locator('#frame-tags li[aria-current]')).toContainText('book')
  await expect(page.locator('#frame-tags')).toContainText('Frame #8')
  // The line that names the cited box starts where the Photo tags heading under it does, not at the window's edge.
  const textLeft = (locator: ReturnType<typeof page.locator>) => locator.evaluate((element) => {
    const range = document.createRange()
    range.selectNodeContents(element)
    return range.getBoundingClientRect().left
  })
  const cited = page.locator('#tab-photos > p[role=status]')
  await expect(cited).toHaveText('Cited observation · Box 1 on frame #8')
  expect(Math.abs(await textLeft(cited) - await textLeft(page.locator('#frame-tags .items-eyebrow')))).toBeLessThan(1)
  expect(photos).toBe(0)
  await page.getByRole('button', { name:'Show photo', exact:true }).click()
  await expect(page.locator('.frame-tags-stage span.cited')).toBeVisible()
  expect(photos).toBe(1)
  await page.goto(path+'0'.repeat(32))
  await tinyPlaceLoaded(page)
  await expect(page.getByText('This observation changed or is unavailable.', { exact:false })).toBeVisible()
  await expect(page.locator('#frame-tags')).toBeHidden()
  expect(photos).toBe(1)
})

test('a reviewed multi-view match becomes one named object even before a model exists', async ({ page }) => {
  const place = await mockTinyPlace(page, [scan])
  const indices = [1, 2, 8]
  const id = 'pc-' + 'a'.repeat(32)
  const position = { x: 0, y: 0.7, z: -3 }
  await page.route('**/scans/*.glb', r => r.fulfill({ status: 404 }))
  await page.route('**/sessions/sess-saved', r => r.fulfill({ json: {
    sessionId: scan.sessionId, keyframeIndices: indices, frameTags: indices.map(index => ({ index, detections: [tag] })),
  } }))
  await page.route('**/sessions/*/keyframes/*', r => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"/>' }))
  await page.route('**/worlds/tiny-place/photo-candidates/saved', r => r.fulfill({ json: { candidates: [{
    id, position, scanId: 'saved', label: 'chair', uncertaintyM: .12,
    observations: indices.map(frameIndex => ({ frameIndex, detectionIndex: 0 })),
  }] } }))
  await openTinyPlace(page, 1)
  await tinyPlaceLoaded(page)
  await openEditorTab(page, 'scans')
  await page.click('.scan-item[data-scan-id="saved"]')
  await openEditorTab(page, 'photos')
  await page.getByRole('button', { name: 'Check for 3D matches' }).click()
  await page.getByRole('button', { name: 'View #8' }).click()
  await expect(page.locator('.frame-tags-stage span.cited')).toBeVisible()
  await expect(page.locator('.frame-tags-counter')).toHaveText('Frame #8')
  expect(place.patches).toHaveLength(0)
  await page.getByLabel('Name for chair').fill('Office chair')
  await page.getByRole('button', { name: 'Confirm one object' }).click()
  await expect.poll(() => place.patches.length).toBe(1)
  expect(place.patches[0]).toMatchObject({
    label: 'Office chair', targetId: 'saved:user-' + id, transform: { position },
    create: { kind: 'object', placedFrom: 'editor-photo', origin: 'user' },
  })
  await expect(page.locator('.photo-proposal')).toContainText('Added Office chair')
})

test('an anonymous citation prompts for sign-in without claiming a missing photo', async ({ page }) => {
  await mockTinyPlace(page, [scan])
  await page.route('**/sessions/sess-saved', r => r.fulfill({ status: 401 }))
  await page.goto('/viewer.html?world=tiny-place&mock=editor&scan=saved&frame=8&detection=0&revision=' + 'a'.repeat(32))
  await tinyPlaceLoaded(page)
  await expect(page.getByText('Sign in with your Scan account to open the cited photo.')).toBeVisible()
  await expect(page.locator('#frame-tags')).toBeHidden()
})
