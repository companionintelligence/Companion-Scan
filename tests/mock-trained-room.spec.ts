import { expect, test } from '@playwright/test'
import { WALK_ACCOUNT_BOUNDARY_KEY } from '../src/shared/storage-keys.ts'
import { trainedFixture } from './support/trained-room.ts'

test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' })

for (const [width, height] of [[390, 844], [1120, 700]]) {
  test('a local Brush pair opens with image scores and clears on an account boundary at ' + width, async ({ page }) => {
    const writes: string[] = []
    page.on('request', request => {
      if (request.method() !== 'GET' || /\/api\/|\/scans\/|\/worlds\//.test(request.url())) writes.push(request.url())
    })
    await page.setViewportSize({ width, height })
    await page.goto('/room-proposal.html')
    await page.locator('#source').selectOption('archive')
    await expect(page.locator('#command')).toHaveText('python -m scripts.video_room.train_splat walk.zip OUTPUTDIR --archive')
    await page.locator('#source').selectOption('photos')
    await expect(page.locator('#command')).toHaveText('python -m scripts.video_room.train_splat DIRECTORY OUTPUTDIR --frames')
    const { pair, report } = trainedFixture()
    const files = page.locator('#trained-files')
    const digest = report.sha256
    report.sha256 = '0'.repeat(64)
    await files.setInputFiles(pair())
    await expect(page.locator('#trained-error')).toContainText('Cannot verify')
    await expect(page.locator('canvas')).toHaveCount(0)
    report.sha256 = digest
    await files.setInputFiles(pair())
    await expect(page.locator('#trained-reset')).toBeEnabled({ timeout: 45_000 })
    await expect(page.locator('#trained-result')).toHaveText('Report passed the image checks')
    await expect(page.locator('#trained-stats')).toContainText('10 of 10 withheld views scored')
    await expect(page.locator('#trained-canvas canvas')).toBeInViewport({ ratio: 0.98 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    await page.locator('#trained-reset').click()
    await page.locator('#trained-close').click()
    await expect(page.locator('canvas')).toHaveCount(0)
    Object.assign(report.quality, { passed: false, reasons: ['registration'], scored: 9, registered: 9 })
    report.quality.views.pop()
    await files.setInputFiles(pair())
    await expect(page.locator('#trained-result')).toHaveText('Needs another pass')
    await expect(page.locator('#trained-stats')).toContainText('9 of 10')
    await page.evaluate(key => window.dispatchEvent(new StorageEvent('storage', { key })), WALK_ACCOUNT_BOUNDARY_KEY)
    await expect(page.locator('#intro')).toBeVisible()
    await expect(page.locator('#trained-stats')).toBeEmpty()
    await expect(page.locator('canvas')).toHaveCount(0)
    expect(writes).toEqual([])
  })
}

test('a trained room enters immersive VR and returns without requesting a physical anchor', async ({ page }) => {
  await page.goto('/room-proposal.html')
  await page.evaluate(async () => {
    const path = '/src/test/webxr-emulation.ts'
    const { installWebXREmulation } = await import(/* @vite-ignore */ path)
    await installWebXREmulation()
    const xr = navigator.xr!
    const request = xr.requestSession.bind(xr)
    xr.requestSession = async (mode, options) => {
      if (mode !== 'immersive-vr' || options?.requiredFeatures || options?.optionalFeatures) throw new Error('Unexpected XR request')
      const session = await request(mode, options)
      Object.assign(window, { trainedSession: session })
      return session
    }
  })
  await page.locator('#trained-files').setInputFiles(trainedFixture().pair())
  await page.locator('#trained-vr').click({ timeout: 45_000 })
  await page.waitForFunction(() =>
    (window as unknown as { trainedSession?: XRSession }).trainedSession?.renderState.baseLayer != null)
  await page.evaluate(() => (window as unknown as { trainedSession: XRSession }).trainedSession.end())
  await page.locator('#trained-reset').click()
  await expect(page.locator('#trained-canvas canvas')).toBeInViewport({ ratio: 0.98 })
  await page.locator('#trained-close').click()
  await expect(page.locator('canvas')).toHaveCount(0)
})
