import { expect, test, type Page } from '@playwright/test'
import { AUTO_CAPTURE_KEY } from '../src/shared/storage-keys'
import { finishSheet } from './support/finish'
import { capturePanel, panel, pressButton, watchPanelCanvas } from './support/xr-panel'

// These are simulated browser capabilities on IWER's Quest input model.
// They make no assumptions about what a particular Aura browser will grant.
async function startWalk(page: Page, mode: 'no-camera' | 'no-media-api' | 'fake-video', room: boolean) {
  const remote: string[] = []
  // Keep the session anonymous and offline even when the dev server has a live proxy.
  await page.route(/\/(?:authenticate\/whoami|health|projects|capabilities)(?:\?.*)?$/, route => route.abort())
  await page.route(/\/(?:capture\/ask|upload-scan)(?:\?.*)?$/, route => {
    remote.push(new URL(route.request().url()).pathname)
    return route.abort()
  })
  await watchPanelCanvas(page)
  await page.addInitScript(({ key, mode }) => {
    localStorage.setItem(key, 'off')
    if (mode === 'no-media-api') Object.defineProperty(navigator, 'mediaDevices', { value: undefined })
    if (mode === 'no-camera') navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException('Emulated glasses have no camera', 'NotFoundError')
    }
    // The chromium-mock project provides a moving synthetic video for fake-video.
  }, { key: AUTO_CAPTURE_KEY, mode })
  await page.goto('/?ar=webxr&xrscene=on&mock=webxr&onboarding=0' + (room ? '&mockscene=room' : ''))
  await expect.poll(() => page.evaluate(() => '__iwerDevice' in window), { timeout: 15_000 }).toBe(true)
  await page.locator('#start-ar-btn').click()
  await expect.poll(() => page.evaluate(() => window.__xrSessionPanel?.state.camera), { timeout: 30_000 })
    .toBe(mode === 'fake-video' ? 'live' : 'no-images')
  await expect.poll(async () => (await panel(page))?.placed).toBe(true)
  return remote
}

test.describe('Android XR browser profile on IWER', () => {
  test.use({ serviceWorkers: 'block', userAgent: 'Mozilla/5.0 (Linux; Android 14; AndroidXR) Mobile VR' })
  test('Find distinguishes a photo ray from a placed tag as the walk changes', async ({ page }) => {
    const remote = await startWalk(page, 'fake-video', false)
    const walk = async () => (await panel(page))?.state.walk
    const highlights = () => page.evaluate(() => window.__xrSessionPanel?.tabs.filter(t => t.highlighted).length)
    const observe = (mixed: boolean) => page.evaluate(async mixed => {
      const photo = { label: 'lamp', x: 0, y: 1, z: -2, fallback: true }
      const placed = { ...photo, x: 1, fallback: false }
      const { __playwright_hooks } = window as unknown as { __playwright_hooks: { placeThings(tags: typeof photo[]): Promise<void> } }
      await __playwright_hooks.placeThings(mixed ? [photo, placed] : [photo])
    }, mixed)
    await observe(false)
    await expect.poll(async () => (await walk())?.things).toBe(1)
    await pressButton(page, 'ask', 'hand')
    await expect.poll(async () => (await walk())?.labels).toContain('lamp')
    await pressButton(page, 'find-0', 'controller')
    await expect.poll(async () => (await walk())?.context).toBe('Find · lamp')
    await capturePanel(page, 'android-photo-only')
    expect(await highlights()).toBe(0)
    expect((await walk())?.coach).toMatch(/Depth unknown.*side view/i)
    await observe(true)
    await expect.poll(highlights).toBe(1)
    await expect.poll(async () => (await walk())?.coach).toContain('gold tag')
    await capturePanel(page, 'android-mixed-depth')
    expect((await walk())?.coach).toContain('Depth unknown for 1 of 2')
    await pressButton(page, 'dismiss-guide', 'hand')
    await expect.poll(highlights).toBe(0)
    await expect.poll(async () => (await walk())?.guide).toBe('available')
    expect(remote).toEqual([])
  })

  test('no colour camera or room data offers a local practice walk', async ({ page }) => {
    const remote = await startWalk(page, 'no-camera', false)
    expect(await page.evaluate(() => navigator.userAgent)).toContain('AndroidXR')
    await pressButton(page, 'ask', 'hand')
    await expect.poll(async () => (await panel(page))?.state.walk?.page).toBe('ask')
    expect((await panel(page))?.buttons.map(b => b.action)).not.toContain('things')
    await capturePanel(page, 'android-xr-ask')
    await pressButton(page, 'guide', 'hand')
    const guide = page.locator('.fp-guide')
    await expect(guide).toContainText('Practice 1 of 3')
    await pressButton(page, 'guide', 'controller')
    await expect(guide).toContainText('ceiling')
    await capturePanel(page, 'android-xr-guide')
    await pressButton(page, 'dismiss-guide', 'hand')
    await pressButton(page, 'finish-scan', 'controller')
    await expect(finishSheet(page)).toContainText('Only the headset path')
    expect(remote).toEqual([])
  })
})

test.describe('XREAL Aura browser profile on IWER', () => {
  test.use({ serviceWorkers: 'block', userAgent: 'Mozilla/5.0 (Linux; Android 14; XREAL_Aura) Mobile VR' })
  test('tracking-only Find releases the target on a reference space reset', async ({ page }) => {
    const remote = await startWalk(page, 'no-media-api', true)
    const walk = async () => (await panel(page))?.state.walk
    const highlights = () => page.evaluate(() => window.__xrSessionPanel?.tabs.some(t => t.highlighted))
    await expect.poll(async () => (await walk())?.things).toBeGreaterThanOrEqual(2)
    await pressButton(page, 'ask', 'controller')
    await pressButton(page, 'find-0', 'hand')
    await expect.poll(highlights).toBe(true)
    await expect.poll(async () => (await walk())?.context).toMatch(/^Find · /)
    await page.evaluate(() => (window as unknown as { __iwerDevice: { recenter(): void } }).__iwerDevice.recenter())
    await expect.poll(async () => (await walk())?.guide).toBe('available')
    await expect.poll(highlights).toBe(false)
    expect((await walk())?.context).not.toMatch(/^Find · /)
    await capturePanel(page, 'aura-recenter')
    await pressButton(page, 'ask', 'hand')
    await expect.poll(async () => (await walk())?.page).toBe('ask')
    expect(remote).toEqual([])
  })

  test('an unsupported glasses browser keeps retry and review without suggesting phone motion tracking', async ({ page }) => {
    await page.route('**/authenticate/**', route => route.abort())
    await page.addInitScript(() => Object.defineProperty(navigator, 'xr', { value: undefined }))
    await page.goto('/webxr.html?world=studio')
    await expect(page.getByRole('status')).toContainText('Chrome on Android XR')
    await expect(page.locator('#btn-browser-scan')).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Try anyway' })).toHaveAttribute('href', '/?world=studio&ar=webxr')
    await expect(page.getByRole('link', { name: 'Open the editor' })).toHaveAttribute('href', '/viewer.html?world=studio')
    await page.screenshot({ path: test.info().outputPath('aura-browser-fallback.png') })
  })

  for (const source of ['no-media-api', 'fake-video'] as const) {
    test('finds a room mesh with ' + source, async ({ page }) => {
      const remote = await startWalk(page, source, true)
      expect(await page.evaluate(() => navigator.userAgent)).toContain('XREAL_Aura')
      await expect.poll(async () => (await panel(page))?.state.walk?.things).toBeGreaterThanOrEqual(2)
      await pressButton(page, 'ask', 'controller')
      await expect.poll(async () => (await panel(page))?.state.walk?.labels).toContain('table')
      await capturePanel(page, 'aura-ask-' + source)
      const table = (await panel(page))!.buttons.find(b => b.label === 'table')
      expect(table).toBeDefined()
      await pressButton(page, table!.action, 'hand')
      const highlights = () => page.evaluate(() => window.__xrSessionPanel?.tabs.filter(t => t.highlighted).length)
      await expect.poll(highlights).toBe(1)
      await expect.poll(async () => (await panel(page))?.state.walk?.context).toBe('Find · table')
      await capturePanel(page, 'aura-find-' + source)
      await pressButton(page, 'dismiss-guide', 'hand')
      await expect.poll(highlights).toBe(0)
      expect((await panel(page))?.state.streaming).toBe(false)
      if (source === 'no-media-api') {
        // A tracking-only session can still own room geometry. It must not be
        // classified as a path-only preview or lose the tag we just inspected.
        await pressButton(page, 'finish-scan', 'controller')
        const sheet = finishSheet(page)
        await expect(sheet.getByRole('button', { name: 'Save room' })).toBeEnabled()
        await expect(sheet).not.toContainText('Only the headset path')
        await page.evaluate(() => { Object.defineProperty(navigator, 'onLine', { value: false }) })
        await sheet.getByRole('button', { name: 'Save room' }).press('Enter')
        await expect(sheet.locator('.fp-sheet-title')).toHaveText('Saved on this headset', { timeout: 20_000 })
        const saved = await page.evaluate(async module => {
          const { indexedDbOutboxStore } = await import(/* @vite-ignore */ module) as typeof import('../src/capture/scan-outbox-page.ts')
          const store = indexedDbOutboxStore(indexedDB)
          const row = (await store.list()).find(r => !r.autoSaved)
          const body = row && await store.body(row.localId)
          if (!body) throw new Error('Missing saved room')
          const metadata = JSON.parse(body.metadata)
          // The first chunk of a binary glTF holds the JSON nodes and mesh references.
          const bytes = new DataView(body.glb.buffer, body.glb.byteOffset, body.glb.byteLength)
          const json = new TextDecoder().decode(body.glb.subarray(20, 20 + bytes.getUint32(12, true)))
          const { nodes } = JSON.parse(json) as { nodes: { name?: string; children?: number[]; mesh?: number }[] }
          const surfaces = nodes.find(node => node.name === 'scene-planes')?.children ?? []
          return {
            labels: metadata.detections.map((d: { label: string }) => d.label),
            planes: metadata.sceneGraph?.planes?.length,
            meshedPlanes: surfaces.filter(index => nodes[index]?.mesh !== undefined).length,
          }
        }, '/src/capture/scan-outbox-page.ts')
        expect(saved).toEqual({ labels: expect.arrayContaining(['table', 'sofa']), planes: 6, meshedPlanes: 6 })
      }
      expect(remote).toEqual([])
    })
  }
})
