import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import type { PhotoIssue, PhotoReport, PhotoView } from '../src/viewer/photo-review-types.ts'

test.use({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })

test.beforeEach(async ({ page }) => {
  // Use Vite to load the real panel in isolation. No scan, server credentials or WebGL needed.
  await page.route('**/review-fixture', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/styles/app.css"><body class="page-viewer"></body>',
    }),
  )
  await page.goto('/review-fixture')
})

test('compare a camera, adjust a linked tag and export only the reviewed data', async ({ page }) => {
  await page.evaluate(async () => {
    const path = '/src/viewer/photo-review-panel.ts'
    const { openPhotoReview } = (await import(path)) as typeof import('../src/viewer/photo-review-panel.ts')
    const photo = document.createElement('canvas').toDataURL()
    const views: PhotoView[] = (['rotation', 'pose', 'unresolved'] as const).map((mode, i) => ({
      frame: String(i),
      photo,
      render: photo,
      width: 300,
      height: 150,
      camera: {
        mode,
        reason: 'Sample camera',
        inliers: 112,
        heldOut: 29,
        errorPx: 0.45,
        translation: null,
        rotation:
          i === 2
            ? null
            : [
                [1, 0, 0],
                [0, 1, 0],
                [0, 0, 1],
              ],
      },
    }))
    views[0].recovered = {
      seedFrameId: '0',
      poseSource: 'capture',
      epoch: 1,
      rotation: [0, 0, 0, 1],
      position: null,
      lens: [150, 150, 149.5, 74.5],
    }
    const issue: PhotoIssue = {
      frame: '0',
      targetId: 'tag-4',
      label: 'Table',
      box: [0.1, 0.1, 0.5, 0.9],
      kind: 'alignment',
      score: 0.85,
      views: 2,
      detail: 'Check edge',
      dx: 0.02,
      dy: 0,
    }
    const issues: PhotoIssue[] = [
      issue,
      { ...issue, frame: '1', targetId: null, label: 'Chair' },
      { ...issue, frame: '2', label: 'Unregistered' },
      {
        ...issue,
        targetId: null,
        label: 'Rafter',
        kind: 'coverage',
        suggestion: 'Inspect the support.',
        box: [0.25, 0.25, 0.75, 0.75],
      },
    ]
    openPhotoReview({
      title: 'Demo',
      current: () => true,
      run: async () => ({ scanId: 'demo', revision: 'demo-1', views, issues }),
      apply: async (tag, x, y) => JSON.stringify([tag.targetId, x, y]),
    })
  })
  const panel = page.getByRole('dialog')
  const control = (name: string) => panel.getByRole('button', { name, exact: true })
  const field = panel.getByLabel('Right (px)')
  await expect(panel.getByText('Rotation only')).toBeVisible()
  await expect(panel.getByText('Unregistered')).toHaveCount(0)
  const split = panel.getByRole('slider')
  await split.press('ArrowRight')
  await expect(split).toHaveValue('31')
  await control('Photo').click()
  await expect(split).toBeHidden()
  await control('Split').click()
  await panel.getByLabel('Review frame').selectOption('2')
  await expect(panel.getByText('Unresolved camera')).toBeVisible()
  await expect(field).toBeHidden()
  await panel.getByText('Chair').click()
  await control('Keep proposal').click()
  await expect(panel.getByRole('checkbox')).toBeHidden()
  await control('Dismiss').click()
  const [cameras] = await Promise.all([page.waitForEvent('download'), control('Export cameras').click()])
  const first = JSON.parse(await readFile(await cameras.path(), 'utf8'))
  expect(first.proposals).toEqual([])
  expect(first.views[0].recovered.position).toBeNull()
  expect(cameras.suggestedFilename()).toBe('photo-cameras.json')
  await panel.getByText('Rafter').click()
  const action = panel.getByLabel('Repair action')
  const area = panel.getByLabel('Region size')
  const note = panel.getByLabel('Correction note')
  await expect(field).toBeHidden()
  await expect(note).toHaveValue('Inspect the support.')
  const marker = panel.locator('.rv-mark')
  const original = await marker.boundingBox()
  await action.selectOption('Fit a plane')
  await area.fill('50')
  expect((await marker.boundingBox())!.width).toBeCloseTo(original!.width * 0.5, 0)
  await note.fill('Try a new angle')
  await control('Reset').click()
  await expect(area).toHaveValue('100')
  await expect(action).toHaveValue('Capture another angle')
  await expect(note).toHaveValue('Inspect the support.')
  await action.selectOption('Rebuild thin structure')
  await area.fill('150')
  await note.fill('Fit a narrow beam')
  await control('Dismiss').click()
  await control('Restore').click()
  await expect(area).toHaveValue('150')
  await expect(action).toHaveValue('Rebuild thin structure')
  await control('Keep proposal').click()
  await expect(panel.getByRole('checkbox')).toBeHidden()
  await panel.getByText('Table').click()
  await field.fill('350')
  await expect(control('Keep proposal')).toBeDisabled()
  await control('Reset').click()
  await expect(field).toHaveValue('6')
  await field.fill('90')
  await control('Keep proposal').click()
  await expect(panel.getByRole('checkbox')).toBeHidden()
  await expect(control('Export draft')).toBeEnabled()
  await field.fill('-12')
  await panel.getByLabel('Correction note').fill('Check the table corner')
  await control('Keep proposal').click()
  const apply = control('Apply to editor draft')
  await expect(apply).toBeDisabled()
  await panel.getByRole('checkbox').check()
  await apply.click()
  await expect(panel.getByRole('status')).toHaveText('["tag-4",-0.04,0]')
  const [download] = await Promise.all([page.waitForEvent('download'), control('Export draft').click()])
  const text = await readFile(await download.path(), 'utf8')
  expect(text).not.toContain('data:image')
  const packet = JSON.parse(text)
  expect(packet.scanId).toBe('demo')
  expect(packet.revision).toBe('demo-1')
  expect(packet.views[0].camera).toMatchObject({ mode: 'rotation', inliers: 112 })
  expect(packet.views[0].recovered).toMatchObject({
    seedFrameId: '0',
    position: null,
    lens: [150, 150, 149.5, 74.5],
  })
  expect(packet.views[2]).not.toHaveProperty('recovered')
  expect(packet.proposals).toEqual([
    expect.objectContaining({ targetId: 'tag-4', dx: -0.04, note: 'Check the table corner', staged: true }),
    expect.objectContaining({
      targetId: null,
      kind: 'coverage',
      action: 'Rebuild thin structure',
      originalBox: [0.25, 0.25, 0.75, 0.75],
      box: [0.125, 0.125, 0.875, 0.875],
      note: 'Fit a narrow beam',
      staged: false,
    }),
  ])
  expect(packet.proposals[1]).not.toHaveProperty('dx')
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
})

test('a stale result after retry cannot replace another scan', async ({ page }) => {
  await page.evaluate(async () => {
    const path = '/src/viewer/photo-review-panel.ts'
    const { openPhotoReview } = (await import(path)) as typeof import('../src/viewer/photo-review-panel.ts')
    let live = true
    let first = true
    openPhotoReview({
      title: 'Retry',
      current: () => live,
      run: async (signal): Promise<PhotoReport> => {
        if (first) {
          first = false
          throw Error('No valid image.')
        }
        signal.addEventListener('abort', () => (document.title = 'Cancelled'))
        live = false
        return { revision: 'stale', views: [], issues: [] }
      },
    })
  })
  await expect(page.getByText('No valid image.')).toBeVisible()
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page).toHaveTitle('Cancelled')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})
