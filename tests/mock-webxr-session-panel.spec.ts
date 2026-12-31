/**
 * Wave 19, 0002: the WebXR scanner inside a headset session, where the browser draws no `dom-overlay`.
 *
 * iwer's emulated Quest 3 offers no `dom-overlay`, as Quest Browser does not, so the session it starts is the headset
 * case. The in-session panel (src/ar/xr-session-panel.ts) must show, and a controller's trigger, or a hand's pinch, aimed
 * at one of its buttons must press the scanner's own control on the page: `#stream-btn` for Start photos, `#capture-btn`
 * for Capture. The panel's state is on `window.__xrSessionPanel` under `?mock=`.
 *
 * Run: npx playwright test --project=chromium-mock mock-webxr-session-panel
 */
import { test, expect } from '@playwright/test'
import { AUTO_CAPTURE_KEY } from '../src/shared/storage-keys'
import { aimAt, panel, pressButton } from './support/xr-panel'
import { finishSheet } from './support/finish'

test.describe('WebXR scanner in a headset session (no dom-overlay)', () => {
  test.setTimeout(90_000)

  test('the panel shows, and a trigger or a pinch on its buttons presses the scanner\'s own controls', async ({ page }) => {
    // Auto-capture off: a photo it was taking would hold Capture busy, and the panel presses no busy button.
    await page.addInitScript((key) => localStorage.setItem(key, 'off'), AUTO_CAPTURE_KEY)
    await page.goto('/?ar=webxr&mock=webxr')
    await expect.poll(() => page.evaluate(() => !!(window as never as { __iwerDevice?: unknown }).__iwerDevice), {
      timeout: 15_000,
    }).toBeTruthy()
    // The emulated Quest 3 offers no dom-overlay, as Quest Browser does not.
    expect(await page.evaluate(() => (window as never as { __iwerDevice: any }).__iwerDevice.supportedFeatures.includes('dom-overlay'))).toBe(false)

    await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
    await page.click('#start-ar-btn')

    // The panel is placed in front of the viewer once the session gives a pose.
    await expect.poll(async () => (await panel(page))?.placed ?? false, {
      timeout: 30_000,
      message: 'the in-session panel is placed: the session had no dom-overlay',
    }).toBe(true)
    const first = await panel(page)
    // IWER advertises AR and VR. The headset panel also offers a tag for the room.
    expect(first!.buttons.map((b) => b.action)).toEqual(['more', 'ask', 'things', 'finish-scan'])
    await expect.poll(async () => (await panel(page))?.state.walk?.timer).toMatch(/^\d+:\d\d$/)
    const coach = page.locator('#camera-hud .fp-coach-line')
    await expect.poll(async () => (await panel(page))?.state.walk?.coach === (await coach.textContent())?.trim()).toBe(true)
    await pressButton(page, 'more', 'controller')
    expect((await panel(page))!.buttons.map((b) => b.action)).toEqual(['back', 'export', 'add-tag', 'toggle-scan', 'capture', 'finish-scan'])
    // A headset with no camera model: its keyframes carry the eyes' pose, and the panel says so.
    expect((first as never as { state: { pose: string } }).state.pose).toBe('pose: the eyes, no camera model set')

    // Count presses of the scanner's own controls, whatever they then do.
    await page.evaluate(() => {
      const w = window as never as { __clicks: Record<string, number> }
      w.__clicks = { 'stream-btn': 0, 'capture-btn': 0 }
      for (const id of ['stream-btn', 'capture-btn']) {
        document.getElementById(id)?.addEventListener('click', () => { w.__clicks[id] = (w.__clicks[id] ?? 0) + 1 })
      }
    })
    const clicks = () => page.evaluate(() => (window as never as { __clicks: Record<string, number> }).__clicks)

    await pressButton(page, 'toggle-scan', 'controller')
    await expect.poll(async () => (await clicks())['stream-btn'], { timeout: 5_000 }).toBe(1)
    expect((await panel(page))!.pressed).toContain('toggle-scan')

    // This browser has never agreed to send camera frames, so Start photos, which presses Photos for 3D's switch (parked
    // in its hidden holder while More is shut), opens the scanner's "Send photos for 3D?" question, which the headset
    // cannot show: the panel asks it instead. Answer "Not now", so nothing is sent.
    await expect.poll(async () => (await panel(page))?.state.mode, { timeout: 5_000 }).toBe('consent')
    expect((await panel(page))!.buttons.map((b) => b.action)).toEqual(['consent-allow', 'consent-decline'])
    const asked = await page.evaluate(() => (window as never as { __xrSessionPanel: { state: { consent: string[] } } }).__xrSessionPanel.state.consent.join(' '))
    expect(asked).toContain('open More and choose Stop photos')
    expect(asked).not.toContain('your phone')
    await expect(page.locator('#keyframe-consent-allow')).toHaveCount(1)
    await pressButton(page, 'consent-decline', 'controller')
    await expect.poll(async () => (await panel(page))?.state.mode, { timeout: 5_000 }).toBe('scan')
    await expect(page.locator('#keyframe-consent-allow')).toHaveCount(0)
    expect((await panel(page))!.pressed).toEqual(['more', 'toggle-scan', 'consent-decline'])

    // A pinch is a select too.
    await pressButton(page, 'capture', 'hand')
    await expect.poll(async () => (await clicks())['capture-btn'], { timeout: 5_000 }).toBe(1)

    // A trigger pressed with the ray off the card presses nothing: here it points to the right, away from the card.
    const sideways = aimAt({ x: 1, y: 0, z: 0 })
    await page.evaluate((q) => {
      const device = (window as never as { __iwerDevice: any }).__iwerDevice
      device.primaryInputMode = 'controller'
      device.controllers.right.position.set(0.15, 1.3, 0)
      device.controllers.right.quaternion.set(q.x, q.y, q.z, q.w)
      device.controllers.right.updateButtonValue('trigger', 1)
    }, sideways)
    await page.waitForTimeout(300)
    await page.evaluate(() => (window as never as { __iwerDevice: any }).__iwerDevice.controllers.right.updateButtonValue('trigger', 0))
    await page.waitForTimeout(300)
    const after = await clicks()
    expect(after['stream-btn']).toBe(1)
    expect(after['capture-btn']).toBe(1)

    await pressButton(page, 'back', 'hand')
    await pressButton(page, 'things', 'hand')
    await expect.poll(async () => (await panel(page))?.state.walk?.page).toBe('things')
    await pressButton(page, 'finish-scan', 'hand')
    await expect(finishSheet(page)).toBeVisible()
    await expect.poll(() => panel(page)).toBeNull()
    await expect(finishSheet(page).getByRole('button', { name: 'Keep scanning' })).toHaveCount(0)
  })

  test('a headset session with a camera model in the address reports the camera\'s pose, and the device keeps the model', async ({ page }) => {
    await page.goto('/?ar=webxr&mock=webxr&camoffset=0,-0.02,-0.05&camfov=60')
    await expect.poll(() => page.evaluate(() => !!(window as never as { __iwerDevice?: unknown }).__iwerDevice), {
      timeout: 15_000,
    }).toBeTruthy()
    // The emulated Quest 3 reports two views, as a headset does (with stereo off, iwer only narrows the right eye's
    // viewport to nothing), so the camera model applies.
    await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
    await page.click('#start-ar-btn')
    await expect.poll(async () => (await panel(page) as never as { state?: { pose?: string } } | null)?.state?.pose ?? '', {
      timeout: 30_000,
    }).toBe('pose: the camera (offset 0, -0.02, -0.05 m, fov 60°; from the address)')
    expect(await page.evaluate(() => localStorage.getItem('scan-xr-camera-model'))).toContain('"fovYDeg":60')
  })
})

test('the glass keeps an alpha channel, updates only on change and never lights a disabled key', async ({ page }) => {
  await page.goto('/')
  const result = await page.evaluate(async () => {
    const scanner = '/src/ar/xr-session-panel.ts'
    const glass = '/src/ar/xr-panel-glass.ts'
    const three = '/tests/support/browser-three.ts'
    const { XrSessionPanel } = await import(scanner) as typeof import('../src/ar/xr-session-panel')
    const { paintGlass, paintKey } = await import(glass) as typeof import('../src/ar/xr-panel-glass')
    const THREE = await import(three) as typeof import('three')
    const scene = new THREE.Scene()
    const doc = document.implementation.createHTMLDocument()
    const panel = new XrSessionPanel(scene, new EventTarget() as XRSession, {
      doc, refSpace: () => null, describePose: () => '',
    })
    try {
      const mesh = scene.getObjectByName('xr session panel') as import('three').Mesh<
        import('three').PlaneGeometry, import('three').MeshBasicMaterial
      >
      const texture = mesh.material.map!
      const ctx = (texture.image as HTMLCanvasElement).getContext('2d')!
      panel.onFrame({} as XRFrame, null, 1)
      const corner = ctx.getImageData(0, 0, 1, 1).data[3]
      const center = ctx.getImageData(440, 300, 1, 1).data[3]
      const between = ctx.getImageData(300, 510, 1, 1).data[3]
      const version = texture.version
      panel.onFrame({} as XRFrame, null, 251)
      const key = (enabled: boolean, hover: boolean) => {
        paintGlass(ctx, 448)
        paintKey(ctx, { x: 40, y: 460, w: 240, h: 100, enabled }, hover)
        return Array.from(ctx.getImageData(36, 510, 12, 1).data)
      }
      return {
        corner, center, between, transparent: mesh.material.transparent, uploads: texture.version - version,
        disabled: key(false, false), disabledHover: key(false, true),
        enabled: key(true, false), enabledHover: key(true, true),
      }
    } finally {
      panel.dispose()
    }
  })
  expect(result.transparent).toBe(true)
  expect(result.corner).toBe(0)
  expect(result.center).toBeGreaterThan(230)
  expect(result.center).toBeLessThan(255)
  expect(result.between).toBeGreaterThan(0)
  expect(result.between).toBeLessThan(205)
  expect(result.uploads).toBe(0)
  expect(result.disabledHover).toEqual(result.disabled)
  expect(result.enabledHover).not.toEqual(result.enabled)
})
