import { test, expect } from '@playwright/test'
import { buildGlb } from './unit/server/khr_glb_fixture'

test.use({ serviceWorkers: 'block' })
const cloud = Buffer.from(
  buildGlb([
    {
      name: 'Points',
      attributes: [{ semantic: 'POSITION', type: 'VEC3', values: [0, 1, 0, 1, 0, 1, -1, 2, -1] }],
    },
  ]),
)
const file = { name: 'test.glb', mimeType: 'model/gltf-binary', buffer: cloud }

test('local GLB works without a server and offers only available layers', async ({ page }) => {
  const reads: string[] = []
  page.on('request', (r) => {
    if (/^\/(scans|worlds|atlas)\b/.test(new URL(r.url()).pathname)) reads.push(r.url())
  })
  await page.goto('/explore.html?local=1')
  await page.locator('#file').setInputFiles(file)
  await expect(page.locator('#hint')).toContainText('3 points')
  await expect(page.locator('#hint')).toContainText('No trained NeRF')
  await expect(page.locator('#processing')).toBeHidden()
  await expect(page.locator('#media canvas')).toBeVisible()
  await expect(page.locator('#layers')).not.toContainText('Live NeRF')
  await expect(page.locator('#download')).toHaveAttribute('href', /^blob:/)
  await page.locator('#file').setInputFiles({ ...file, buffer: Buffer.from('not GLB') })
  await expect(page.locator('#hint')).toContainText('self-contained')
  await expect(page.locator('#media canvas')).toBeVisible()
  expect(reads).toEqual([])
})

test('reconstruction waits for the right job, opens its saved file and keeps it after a failed rebuild', async ({
  page,
}) => {
  const job = {
    jobId: 'a',
    type: 'room-reconstruct',
    scanId: 'scan',
    createdAt: '2026-12-16',
    status: 'queued',
  }
  let posted = 0,
    built = false,
    opened = 0
  const done = {
    ...job,
    status: 'completed',
    artifacts: [
      {
        type: 'room-model',
        url: '/scans/sample.glb/room.glb',
        metadata: { fieldNote: 'Not enough photos.' },
      },
    ],
  }
  await page.route('**/worlds', (r) =>
    r.fulfill({ json: [{ shareSlug: 'home', name: 'House', scanCount: 1 }] }),
  )
  await page.route('**/worlds/home', (r) =>
    r.fulfill({ json: { scans: [{ filename: 'sample.glb', scanId: 'scan' }], jobs: built ? [done] : [] } }),
  )
  await page.route('**/scans/sample.floor-plan.json', (r) =>
    r.fulfill({ json: { rooms: [], walls: [], floorZ: 0 } }),
  )
  await page.route('**/scans/sample.glb', (r) => r.fulfill({ body: cloud }))
  await page.route('**/scans/sample.glb/room.glb', (r) => {
    opened++
    return r.fulfill({ body: cloud })
  })
  await page.route('**/worlds/home/jobs', (r) => {
    if (r.request().method() === 'POST') {
      expect(r.request().postDataJSON()).toEqual({ type: job.type, scanId: 'scan' })
      posted++
      return r.fulfill({
        json: posted === 1 ? job : { ...job, jobId: 'b', status: 'failed', error: 'Insufficient data.' },
      })
    }
    built = true
    return r.fulfill({ json: [{ ...job, jobId: 'other' }, done] })
  })
  await page.goto('/explore.html?room=scan')
  await expect(page.locator('#hint')).toContainText('3 points')
  await page.locator('#build').click()
  await expect(page.locator('#build')).toBeDisabled()
  await expect(page.locator('#progress')).toContainText('Not enough photos.', { timeout: 12000 })
  await expect(page.locator('#hint')).toContainText('3 points')
  expect(opened).toBe(1)
  await page.reload()
  await expect(page.locator('#hint')).toContainText('3 points')
  expect(opened).toBe(2)
  await page.locator('#build').click()
  await expect(page.locator('#progress')).toContainText('Insufficient data.')
  await expect(page.locator('#media canvas')).toBeVisible()
  expect(posted).toBe(2)
  await page.goto('/explore.html?room=scan&view=plan')
  await expect(page.locator('#layers')).toContainText('Point cloud')
  await expect(page.locator('#download')).toHaveAttribute('href', /^blob:/)
  expect(opened).toBe(3)
})
