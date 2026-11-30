/**
 * The native AR runtime (src/ar/native.ts) in the browser, with the ScanAR plugin stood in.
 *
 *   - A shell with a usable native session takes the native path: the scanner runs on the pose and
 *     points that session sends, and the page goes transparent so the native camera shows through.
 *   - A native session that cannot start hands over to the web runtime, which here is the scripted
 *     8th Wall mock (`?mock=xr8`), the same engine the 8th Wall specs use.
 *
 * The stand-in is installed before the page's scripts run (addInitScript), so main.ts sees a
 * Capacitor shell with a ScanAR plugin. It emits pose and points on a timer, as a session would.
 *
 * Run: npx playwright test --project=chromium-mock mock-native-ar
 */
import { test, expect, type Page } from '@playwright/test'
import { AUTO_CAPTURE_KEY } from '../src/shared/storage-keys'
import { openScanMore } from './support/scan-more'
import { startArScan } from './support/start-scan'

interface FakeScanAROptions {
  /** A message to reject start() with, to exercise the fallback. Null starts the session. */
  failStart: string | null
  /** How many capabilities() answers say ARCore is still checking, before the answer settles as supported. */
  checkingAnswers?: number
}

/** Installs a Capacitor shell with a fake ScanAR plugin before any page script runs. */
async function installFakeScanAR(page: Page, options: FakeScanAROptions): Promise<void> {
  await page.addInitScript((opts: FakeScanAROptions) => {
    const w = window as unknown as Record<string, unknown>
    const counters = { started: 0, stopped: 0, captures: 0 }
    w.__scanAR = counters
    const listeners = new Map<string, Array<(e: unknown) => void>>()
    const emit = (name: string, data: unknown) => {
      for (const listener of listeners.get(name) ?? []) listener(data)
    }
    const aspect = 0.75
    const contained = (): { x: number; y: number; width: number; height: number } => {
      const vw = window.innerWidth
      const vh = window.innerHeight
      let width = vw
      let height = width / aspect
      if (height > vh) {
        height = vh
        width = height * aspect
      }
      return { x: (vw - width) / 2, y: (vh - height) / 2, width, height }
    }
    const perspective = (fovYDeg: number, a: number): number[] => {
      const t = Math.tan((fovYDeg * Math.PI) / 360)
      return [1 / (a * t), 0, 0, 0, 0, 1 / t, 0, 0, 0, 0, -1.0002, -1, 0, 0, -0.02, 0]
    }
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    let poseTimer: ReturnType<typeof setInterval> | null = null
    let pointsTimer: ReturnType<typeof setInterval> | null = null

    let capabilityAnswers = 0
    const plugin = {
      async capabilities() {
        capabilityAnswers += 1
        if (capabilityAnswers <= (opts.checkingAnswers ?? 0)) {
          return {
            platform: 'android',
            engine: 'none',
            supported: false,
            depth: false,
            checking: true,
            reason: 'ARCore is still checking this device. Try again in a moment.',
          }
        }
        return { platform: 'android', engine: 'arcore', supported: true, depth: false }
      },
      async start() {
        if (opts.failStart) throw new Error(opts.failStart)
        counters.started += 1
        const rect = contained()
        poseTimer = setInterval(() => {
          emit('pose', {
            timestamp: performance.now() / 1000,
            transform: identity,
            projection: perspective(60, aspect),
            tracking: 'normal',
          })
        }, 33)
        pointsTimer = setInterval(() => {
          const points: number[] = []
          for (let i = 0; i < 30; i++) {
            points.push((Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2, -1 - Math.random() * 2)
          }
          emit('points', { timestamp: performance.now() / 1000, points })
        }, 200)
        return { rect, cameraAspect: aspect }
      },
      async stop() {
        counters.stopped += 1
        sessionStorage.setItem('fake-scanar-stopped', '1')
        if (poseTimer) clearInterval(poseTimer)
        if (pointsTimer) clearInterval(pointsTimer)
        poseTimer = null
        pointsTimer = null
      },
      async captureFrame() {
        counters.captures += 1
        const canvas = document.createElement('canvas')
        canvas.width = 96
        canvas.height = 128
        const ctx = canvas.getContext('2d')
        if (ctx) {
          // Not one flat colour, which the scanner reads as a dead camera and refuses, and mid-contrast, so it raises
          // no reflective-surface warning either.
          for (let y = 0; y < 128; y += 8) {
            for (let x = 0; x < 96; x += 8) {
              ctx.fillStyle = (x + y) % 16 === 0 ? '#7f8a94' : '#55606a'
              ctx.fillRect(x, y, 8, 8)
            }
          }
        }
        return {
          timestamp: performance.now() / 1000,
          width: 96,
          height: 128,
          jpegBase64: canvas.toDataURL('image/jpeg').split(',')[1],
          transform: identity,
          projection: perspective(60, aspect),
        }
      },
      async hitTest() {
        return { hit: false }
      },
      async addListener(event: string, listener: (e: unknown) => void) {
        const list = listeners.get(event) ?? []
        list.push(listener)
        listeners.set(event, list)
        return {
          remove: async () => {
            listeners.set(event, (listeners.get(event) ?? []).filter((l) => l !== listener))
          },
        }
      },
    }

    w.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: { ScanAR: plugin },
    }
  }, options)
}

test.describe('native AR runtime', () => {
  test.setTimeout(120_000)
  // The apps ship no service worker, and one would carry the uploads past page.route.
  test.use({ serviceWorkers: 'block' })

  test('the scanner runs on the native session, and the page goes transparent while it runs', async ({ page }) => {
    await installFakeScanAR(page, { failStart: null })
    await startArScan(page, { url: '/?ar=native&mock=xr8' })

    const counters = await page.evaluate(() => (window as unknown as { __scanAR: { started: number; captures: number } }).__scanAR)
    expect(counters.started).toBeGreaterThanOrEqual(1)
    await expect(page.locator('html')).toHaveClass(/native-ar/)

    // The overlay canvas covers the native camera rect (contained, 3:4), not the whole screen.
    const canvasBox = await page.locator('#camerafeed').boundingBox()
    const viewport = page.viewportSize()
    expect(canvasBox).not.toBeNull()
    expect(viewport).not.toBeNull()
    if (canvasBox && viewport) {
      expect(canvasBox.width / canvasBox.height).toBeCloseTo(0.75, 1)
      expect(canvasBox.width).toBeLessThanOrEqual(viewport.width + 1)
      expect(canvasBox.height).toBeLessThanOrEqual(viewport.height + 1)
    }
  })

  test('Stop saves the walk, with no photo taken, then stops the session and starts fresh', async ({ page }) => {
    await installFakeScanAR(page, { failStart: null })
    const uploads: Array<{ body: string; stoppedYet: string | null }> = []
    await page.route('**/upload-scan', async (route) => {
      const stoppedYet = await page.evaluate(() => sessionStorage.getItem('fake-scanar-stopped'))
      uploads.push({ body: route.request().postDataBuffer()?.toString('latin1') ?? '', stoppedYet })
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ filename: 'room-scan-test.glb' }) })
    })
    await startArScan(page, { url: '/?ar=native&mock=xr8' })
    await expect(page.locator('#scan-stats')).toHaveText(/\d+ pts/, { timeout: 30_000 })
    await page.locator('#stop-scan-btn').click()
    await expect(page.getByRole('dialog', { name: 'Stop scanning?' })).toBeVisible()
    await page.locator('#sheet-cancel').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(uploads, 'Keep scanning sends nothing').toHaveLength(0)
    await page.locator('#stop-scan-btn').click()
    await page.locator('#sheet-confirm').click()
    await expect(page.locator('#stop-scan-btn')).toHaveText('Saved ✓')
    await expect(page.locator('#start-ar-btn')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('#saved-scan-card')).toContainText('Scan saved to your server')

    expect(uploads, 'one final upload').toHaveLength(1)
    expect(uploads[0]!.body).toContain('filename="room-scan-')
    expect(uploads[0]!.stoppedYet, 'saved before the camera session stopped').toBeNull()
    expect(await page.evaluate(() => sessionStorage.getItem('fake-scanar-stopped'))).toBe('1')
    expect(Number(await page.evaluate(() => localStorage.getItem('companion-scan-ended-at')))).toBeGreaterThan(0)
  })

  test('Stop keeps the scan open when the server does not take it', async ({ page }) => {
    await installFakeScanAR(page, { failStart: null })
    await page.route('**/upload-scan', (route) => route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"no"}' }))
    await startArScan(page, { url: '/?ar=native&mock=xr8' })
    await expect(page.locator('#scan-stats')).toHaveText(/\d+ pts/, { timeout: 30_000 })
    await page.locator('#stop-scan-btn').click()
    // Yes to ending, no to ending without the server's copy.
    await page.locator('#sheet-confirm').click()
    await expect(page.getByRole('dialog', { name: 'The server did not take it' })).toBeVisible()
    await page.locator('#sheet-cancel').click()
    await expect(page.locator('#stop-scan-btn')).toHaveText('Stop')
    await expect(page.locator('#stop-scan-btn')).toBeEnabled()
    expect(await page.evaluate(() => sessionStorage.getItem('fake-scanar-stopped'))).toBeNull()
    expect(await page.evaluate(() => localStorage.getItem('companion-scan-ended-at'))).toBeNull()
    // Staying queues an autosave, which is refused too, and says so rather than "Autosaved locally".
    await expect(page.locator('#autosave-status')).toContainText('Not uploaded', { timeout: 15_000 })
  })

  test('auto-capture is on by default, uploads nothing until Stop, and is remembered once off', async ({ page }) => {
    await installFakeScanAR(page, { failStart: null })
    let uploads = 0
    await page.route('**/upload-scan', async (route) => {
      uploads += 1
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ filename: 'room-scan-test.glb' }) })
    })
    await startArScan(page, { url: '/?ar=native&mock=xr8', autoCapture: true })
    await expect(page.locator('#auto-capture-btn')).toHaveClass(/active/)
    const taken = () => page.evaluate(() => (window as unknown as { __scanAR: { captures: number } }).__scanAR.captures)
    await expect.poll(taken, { timeout: 20_000 }).toBeGreaterThan(0)
    await expect(page.locator('#autosave-status')).toContainText('Saves when you stop', { timeout: 30_000 })
    expect(uploads, 'nothing is uploaded while auto-capture runs').toBe(0)

    await page.locator('#stop-scan-btn').click()
    await page.locator('#sheet-confirm').click()
    await expect(page.locator('#start-ar-btn')).toBeVisible({ timeout: 30_000 })
    expect(uploads, 'one upload for the walk, from Stop').toBe(1)

    await startArScan(page, { url: '/?ar=native&mock=xr8', autoCapture: true })
    await openScanMore(page)
    await page.locator('#auto-capture-btn').click()
    await expect(page.locator('#auto-capture-btn')).not.toHaveClass(/active/)
    expect(await page.evaluate((key) => localStorage.getItem(key), AUTO_CAPTURE_KEY)).toBe('off')
  })

  test('the shutter is free while a photo is still being identified, and Stop can wait for them', async ({ page }) => {
    await installFakeScanAR(page, { failStart: null })
    let release = (): void => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    await page.route('**/infer', async (route) => {
      await held
      await route.continue()
    })
    await page.route('**/upload-scan', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ filename: 'room-scan-test.glb' }) }))
    await startArScan(page, { url: '/?ar=native&mock=xr8' })
    await expect(page.locator('#scan-stats')).toHaveText(/\d+ pts/, { timeout: 30_000 })
    const taken = () => page.evaluate(() => (window as unknown as { __scanAR: { captures: number } }).__scanAR.captures)

    await page.locator('#capture-btn').click()
    await expect.poll(taken).toBe(1)
    await expect(page.locator('#capture-btn'), 'the shutter does not wait for the model').toBeEnabled()
    await page.locator('#capture-btn').click()
    await expect.poll(taken).toBe(2)
    await expect(page.locator('#status-text')).toContainText('2 photos · 2 being read')

    await page.locator('#stop-scan-btn').click()
    await expect(page.getByRole('dialog')).toContainText('2 photos still being identified.')
    await page.locator('#sheet-alternative').click()
    await expect(page.locator('#stop-scan-btn')).toHaveText('Save now')
    release()
    await expect(page.locator('#saved-scan-card')).toContainText('Scan saved to your server', { timeout: 60_000 })
    await expect(page.locator('#saved-scan-card')).not.toContainText('not identified')
  })

  test('the drawer close buttons start below the status bar', async ({ page }) => {
    await installFakeScanAR(page, { failStart: null })
    const session = await page.context().newCDPSession(page)
    await session.send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { top: 59 } } as never)
    await startArScan(page, { url: '/?ar=native&mock=xr8' })

    await openScanMore(page)
    await page.locator('#finish-scan-btn').click()
    await expect(page.locator('#side-panel')).toHaveClass(/open/)
    const panelClose = page.getByRole('button', { name: 'Close panel' })
    await expect.poll(async () => (await panelClose.boundingBox())?.y ?? 0).toBeGreaterThanOrEqual(59)
    await panelClose.click()
    await expect(page.locator('#side-panel')).not.toHaveClass(/open/)

    await openScanMore(page)
    await page.locator('#history-btn').click()
    await expect.poll(async () => (await page.locator('#history-close').boundingBox())?.y ?? 0).toBeGreaterThanOrEqual(59)
  })

  test('a native session that cannot start hands over to the web runtime', async ({ page }) => {
    await installFakeScanAR(page, { failStart: 'ARCore session could not be created' })
    await startArScan(page, { url: '/?ar=native&mock=xr8' })

    const counters = await page.evaluate(() => (window as unknown as { __scanAR: { started: number } }).__scanAR)
    expect(counters.started).toBe(0)
    await expect(page.locator('html')).not.toHaveClass(/native-ar/)
    // Points still accumulate: the 8th Wall mock took over the session.
    await expect(page.locator('#scan-stats')).toHaveText(/\d+ pts/, { timeout: 30_000 })
    await expect(page.locator('#place-skip-btn')).toBeHidden()
  })

  test('a phone whose ARCore check has not settled at boot still starts on the native session', async ({ page }) => {
    await installFakeScanAR(page, { failStart: null, checkingAnswers: 2 })
    await startArScan(page, { url: '/?ar=native&mock=xr8' })

    const counters = await page.evaluate(() => (window as unknown as { __scanAR: { started: number } }).__scanAR)
    expect(counters.started).toBeGreaterThanOrEqual(1)
    await expect(page.locator('html')).toHaveClass(/native-ar/)
  })
})
