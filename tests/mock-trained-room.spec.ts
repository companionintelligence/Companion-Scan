import { createHash } from 'node:crypto'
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
    await page.locator('#glass').selectOption('pick')
    await expect(page.locator('#command')).toHaveText('python -m scripts.video_room.train_splat walk.zip windows.html --archive --pick-panes')
    await expect(page.locator('#glass-tip')).toContainText('private photos')
    await page.locator('#glass').selectOption('train')
    await expect(page.locator('#command')).toHaveText('python -m scripts.video_room.train_splat walk.zip OUTPUTDIR --archive --panes panes.json')
    await page.locator('#source').selectOption('photos')
    await expect(page.locator('#glass')).toHaveValue('standard')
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

test('Brush depth order keeps the front splat red and the thin blue splat bright at two resolutions', async ({ page }) => {
  const { ply, start, report, pair } = trainedFixture()
  // Deliberately overlap a red splat that is nearer in Z and a green
  // splat that is nearer by radius. The third is much smaller than a pixel.
  const stride = (ply.length - start) / report.quality.count
  for (let i = 0; i < report.quality.count; i++) {
    const pos = start + i * stride
    ply.writeFloatLE(i < 3 ? 8 : -32, pos + stride - 44)
    for (let j = 0; j < 3; j++) {
      ply.writeFloatLE(i === j ? 1.7 : -1.7, pos + j * 4)
      ply.writeFloatLE(Math.log(i === 2 ? 0.0004 : 0.24), pos + stride - 24 + j * 4)
    }
    ply.writeFloatLE([0.82, 0.65, 0][i] ?? 0, pos + stride - 12)
    ply.writeFloatLE(0, pos + stride - 8)
    ply.writeFloatLE(i === 1 ? -2.04 : -2, pos + stride - 4)
  }
  report.sha256 = createHash('sha256').update(ply).digest('hex')
  Object.assign(report.camera, { height: 256 })
  await page.setViewportSize({ width: 1080, height: 760 })
  await page.goto('/room-proposal.html')
  await page.addStyleTag({ content: '#trained-stage {position:fixed;top:0;left:0;z-index:5} #trained-stage nav {display:none}' })
  for (const scale of [1, 2]) {
    await page.locator('#trained-stage').evaluate((el, s) => {
      el.style.width = 384 * s + 'px'
      el.style.height = 256 * s + 'px'
    }, scale)
    await page.locator('#trained-files').setInputFiles(pair())
    await page.locator('#trained-reset:enabled').waitFor({ state: 'attached', timeout: 45_000 })
    const image = await page.locator('#trained-canvas canvas').screenshot()
    const [red, green, blue] = await page.evaluate(async png => {
      const img = new Image()
      img.src = 'data:image/png;base64,' + png
      await img.decode()
      const canvas = document.createElement('canvas')
      canvas.width = img.width
      canvas.height = img.height
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(img, 0, 0)
      const x = img.width / 2, y = img.height / 2
      const front = ctx.getImageData(Math.round(x + img.width / 4), y, 1, 1).data
      const tiny = ctx.getImageData(x, y, 1, 1).data
      return [front[0], front[1], tiny[2]]
    }, image.toString('base64'))
    expect(red).toBeGreaterThan(190)
    expect(green).toBeLessThan(55)
    expect(blue).toBeGreaterThan(scale === 1 ? 75 : 165)
    await page.locator('#trained-close').evaluate(el => (el as HTMLButtonElement).click())
  }
})
