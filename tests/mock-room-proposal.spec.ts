import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { readProposal } from '../src/viewer/proposal/model'
import { openSampleHome, sampleHome } from './support/sample-home'

const fixture = 'tests/fixtures/room-proposal.glb'
test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' })
async function open(page: Page) {
  await page.locator('#file').setInputFiles(fixture)
  await expect(page.getByRole('heading', { name: 'Room proposal', exact: true })).toBeVisible()
  await expect(page.locator('#counts')).toHaveText('1 movable · 1 fixed')
  await expect(page.locator('#piece option')).toHaveCount(1)
  await expect(page.locator('canvas')).toBeInViewport({ ratio: 0.99 })
}

test('the Place menu opens an independent proposal page without carrying the Place, query or referrer', async ({
  page,
}) => {
  const home = await sampleHome(page)
  await openSampleHome(page)
  await page.locator('#place-menu > summary').click()
  await page.getByRole('link', { name: 'Review a room proposal' }).click()
  await expect(page).toHaveURL(/\/room-proposal\.html$/)
  expect(await page.evaluate(() => document.referrer)).toBe('')
  await expect(page.locator('#command')).toHaveText('python3 scripts/video-room.py VIDEO OUTPUTDIR')
  await page.locator('#source').selectOption('photos')
  await expect(page.locator('#command')).toHaveText(
    'python3 scripts/video-room.py --frames DIRECTORY OUTPUTDIR',
  )
  await page.locator('#finish').selectOption('photo')
  await expect(page.locator('#command')).toHaveText('python3 scripts/video-room.py --dense --photo-detail --frames DIRECTORY OUTPUTDIR')
  await open(page)
  expect(home.writes).toEqual([])
})

test('a shared Place link never hands a token to the local proposal picker', async ({ page }) => {
  await sampleHome(page, { world: { members: [{ memberId: 'editor', role: 'editor', token: 'editor-key' }] } })
  await openSampleHome(page, '&token=editor-key')
  await expect(page.locator('[href="/room-proposal.html"]')).toHaveCount(0)
})

test('Android can pick a room reported as generic binary and only validated bytes open', async ({ page }) => {
  await page.goto('/room-proposal.html')
  async function pick(buffer: Buffer) {
    const dialog = page.waitForEvent('filechooser')
    await page.locator('#open').click()
    const chooser = await dialog
    expect(await chooser.element().getAttribute('accept')).toBeNull()
    await chooser.setFiles({ name: 'room.glb', mimeType: 'application/octet-stream', buffer })
  }
  await pick(Buffer.from('invalid binary'))
  await expect(page.locator('#status')).toContainText('Could not open this file')
  await expect(page.locator('canvas')).toHaveCount(0)
  await pick(readFileSync(fixture))
  await expect(page.locator('#counts')).toHaveText('1 movable · 1 fixed')
})

for (const [width, height] of [
  [1440, 900],
  [390, 844],
  [320, 568],
  [568, 320],
]) {
  test(
    'a local edit exports a new GLB and resets without account or evidence access at ' + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height })
      const requests: string[] = []
      page.on('request', (request) => {
        const url = new URL(request.url())
        if (
          request.method() !== 'GET' ||
          (['xhr', 'fetch'].includes(request.resourceType()) && url.protocol !== 'blob:')
        ) {
          requests.push(request.method() + ' ' + url.pathname)
        }
      })
      await page.goto('/room-proposal.html')
      await open(page)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      for (const id of ['#fit', '#top', '#export', '#another']) {
        const button = page.locator(id)
        await expect(button).toBeInViewport({ ratio: 0.99 })
        expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      }
      await page.locator('#appearance').selectOption('light')
      await expect(page.locator('#detail-count')).toContainText('surface splats')
      await page.locator('#top').click()
      await page.locator('#fit').click()
      await page.locator('#x').press('ArrowRight')
      await page.locator('#z').press('ArrowLeft')
      await page.locator('#y').press('ArrowRight')
      await expect(page.locator('#reset')).toBeEnabled()
      await page.screenshot({ path: test.info().outputPath('room-' + width + '.png') })
      const download = page.waitForEvent('download')
      await page.locator('#export').click()
      const saved = await download
      expect(saved.suggestedFilename()).toBe('room-design.glb')
      const file = readProposal(Uint8Array.from(readFileSync(await saved.path())).buffer)
      expect(file.parts[0].position).toEqual([0.5, -1, -1])
      expect(file.parts[1].position).toEqual([0.01, -0.49, -0.51])
      await page.locator('#reset').click()
      await expect(page.locator('#dx')).toHaveText('0')
      await expect(page.locator('#reset-all')).toBeDisabled()
      await page.locator('#back').click()
      await page.getByRole('button', { name: 'Keep editing' }).click()
      await expect(page.locator('canvas')).toBeVisible()
      expect(requests).toEqual([])
    },
  )
}

test('an invalid replacement cannot erase the previous proposal or request external images', async ({
  page,
}) => {
  await page.goto('/room-proposal.html')
  await open(page)
  await page.locator('#x').press('ArrowRight')
  let leaked = false
  await page.route('https://example.invalid/**', async (r) => {
    leaked = true
    await r.abort()
  })
  const bad = Buffer.from('{"images":[{"uri":"https://example.invalid/asset.png"}]}')
  await page.locator('#file').setInputFiles({ name: 'room.glb', mimeType: 'model/gltf-binary', buffer: bad })
  await page.getByRole('button', { name: 'Discard edits' }).click()
  await expect(page.locator('#status')).toContainText('Could not open')
  await expect(page.locator('#reset-all')).toBeEnabled()
  await expect(page.locator('#dx')).toHaveText('0.01')
  await expect(page.locator('canvas')).toBeVisible()
  expect(leaked).toBe(false)
})

test('an emulated headset can view a local tabletop and return to the same edits', async ({ page }) => {
  await page.goto('/room-proposal.html')
  await page.evaluate(async () => {
    const module = '/src/test/webxr-emulation.ts'
    const { installWebXREmulation } = await import(/* @vite-ignore */ module)
    await installWebXREmulation()
    const xr = navigator.xr!
    const request = xr.requestSession.bind(xr)
    xr.requestSession = async (mode, options) => {
      const session = await request(mode, options)
      ;(window as unknown as { reviewSession: XRSession }).reviewSession = session
      return session
    }
  })
  await open(page)
  await page.locator('#z').press('ArrowRight')
  await page.locator('#vr').click()
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { reviewSession?: XRSession }).reviewSession?.renderState.baseLayer != null,
      ),
    )
    .toBe(true)
  await page.evaluate(() => (window as unknown as { reviewSession: XRSession }).reviewSession.end())
  await expect(page.locator('#dz')).toHaveText('0.01')
  await page.locator('#reset-all').click()
  await expect(page.locator('#dz')).toHaveText('0')
  await expect(page.locator('canvas')).toBeInViewport({ ratio: 0.99 })
})

for (const [width, height] of [[390, 844], [320, 568], [568, 320], [1440, 900]]) {
  test('reference length estimates preserve model units and expire on replacement at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await page.goto('/room-proposal.html')
    await open(page)
    const canvas = page.locator('canvas')
    const start = page.locator('#ref-start')
    await start.click()
    await expect(page.locator('#x')).toBeDisabled()
    await expect(canvas).toBeFocused()
    await canvas.press('Enter')
    await expect(page.locator('#ref-note')).toContainText('second point')
    await canvas.press('Enter')
    await expect(page.locator('#ref-note')).toContainText('farther away')
    await page.locator('#ref-undo').click()
    await expect(page.locator('#ref-note')).toContainText('first point')
    const rect = (await canvas.boundingBox())!
    const tap = (fraction: number) => canvas.click({ position: { x: rect.width * fraction, y: rect.height * 0.5 } })
    await tap(0.5)
    await tap(0.55)
    const length = page.locator('#length')
    await expect(length).toBeEnabled()
    await page.screenshot({ path: test.info().outputPath('reference-' + width + '.png') })
    await length.fill('-2')
    await page.locator('#ref-apply').click()
    await expect(page.locator('#x')).toBeDisabled()
    await length.fill('2')
    await length.press('Enter')
    await expect(page.locator('#offset-units')).toHaveText('Estimated offsets in metres')
    await expect(page.locator('#x')).toBeEnabled()
    await page.locator('#x').press('ArrowRight')
    await expect(page.locator('#dx')).toHaveText(/^≈ [0-9.]+ m$/)
    await expect(page.locator('#dx')).not.toHaveText('≈ 0 m')
    await page.screenshot({ path: test.info().outputPath('estimate-' + width + '.png') })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    const download = page.waitForEvent('download')
    await page.locator('#export').click()
    const copy = readProposal(Uint8Array.from(readFileSync(await (await download).path())).buffer)
    expect(copy.parts[1].position).toEqual([0.01, -0.5, -0.5])
    await start.click()
    await page.keyboard.press('Escape')
    await expect(page.locator('#dx')).toContainText('≈')
    await open(page)
    await expect(page.locator('#dx')).toHaveText('0')
    await expect(page.locator('#offset-units')).toHaveText('Offsets in model units')
  })
}
