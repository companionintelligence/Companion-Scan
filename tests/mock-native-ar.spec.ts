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
import type { FloorMark } from '../src/ar/floor-mark.ts'
import { AUTO_CAPTURE_KEY, KEPT_MODEL_NAMES_KEY, ROOM_MODEL_KEY, SCAN_OUTBOX_DB_NAME, SCAN_SERVER_KEY, SHELL_SESSION_KEY } from '../src/shared/storage-keys'
import { FINISH_COPY } from '../src/ui/fp/finish-copy'
import { WALK_COPY } from '../src/ui/fp/walk-copy'
import { openScanHistory, openScanMore } from './support/scan-more'
import { openScanSheet } from './support/scan-sheet'
import { startArScan } from './support/start-scan'
import { keepScanning, openFinish, saveWalk } from './support/finish.ts'
import { pressWay } from './support/home'

/** Where the native layer shows the camera picture, in CSS pixels of the page: what start() answers with. */
interface Rect { x: number; y: number; width: number; height: number }

/** What the stand-in plugin counts and was told, read back with `scanAR(page)`. */
interface ScanARCounters {
  started: number
  stopped: number
  captures: number
  roomCaptures: number
  /** The models the phone keeps with no Scan server, by file name: now, and as RoomPlan's screen opened. */
  models: string[]
  modelsAtRoom: string[]
  /** The rect start() answered with. Null until a session has started. */
  rect: Rect | null
  /** What hitTest() was asked, in order: a point as fractions of that rect. */
  hits: Array<{ x: number; y: number }>
}

const scanAR = (page: Page): Promise<ScanARCounters> =>
  page.evaluate(() => (window as unknown as { __scanAR: ScanARCounters }).__scanAR)

interface FakeScanAROptions {
  /** A message to reject start() with, to exercise the fallback. Null starts the session. */
  failStart: string | null
  /** How many capabilities() answers say ARCore is still checking, before the answer settles as supported. */
  checkingAnswers?: number
  roomPlanes?: boolean
  /** Vary the pitch toward two floor marks, keeping the phone in one tracking frame. */
  syncFloor?: 'arkit' | 'arcore'
  /** Stand in for a LiDAR iPhone with Apple's RoomPlan. */
  roomPlan?: boolean
  /** RoomPlan's screen never answers: the app ends while it is open. */
  roomNeverEnds?: boolean
}

/** Installs a Capacitor shell with a fake ScanAR plugin before any page script runs. */
async function installFakeScanAR(page: Page, options: FakeScanAROptions): Promise<void> {
  await page.addInitScript((opts: FakeScanAROptions) => {
    const w = window as unknown as Record<string, unknown>
    const counters: ScanARCounters = { started: 0, stopped: 0, captures: 0, roomCaptures: 0, models: [], modelsAtRoom: [], rect: null, hits: [] }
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
    let transform = identity
    let floorHit: number[] | null = null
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
        if (opts.roomPlan) return { platform: 'ios', engine: 'arkit', supported: true, depth: true, roomPlan: true }
        if (opts.syncFloor === 'arkit') return { platform: 'ios', engine: 'arkit', supported: true, depth: true, planes: true }
        return { platform: 'android', engine: 'arcore', supported: true, depth: false, planes: !!(opts.roomPlanes || opts.syncFloor) }
      },
      async captureRoom() {
        counters.roomCaptures += 1
        counters.modelsAtRoom = [...counters.models]
        if (opts.roomNeverEnds) return new Promise<never>(() => {})
        return { room: {
          version: 1, source: 'roomplan', frame: 'scan', roomPlanVersion: 2,
          osVersion: '18.0', capturedAt: '2026-12-03T10:00:00Z',
          walls: [{ id: 'A1B2C3D4-0000-4000-8000-000000000001', dimensions: [4, 2.5, 0], transform: identity, confidence: 'high' }],
          windows: [], doors: [], openings: [], floors: [],
          objects: [{ id: 'A1B2C3D4-0000-4000-8000-000000000002', category: 'refrigerator', dimensions: [0.7, 1.8, 0.7], transform: identity, confidence: 'high' }],
        } }
      },
      async start() {
        if (opts.failStart) throw new Error(opts.failStart)
        counters.started += 1
        if (opts.syncFloor) {
          w.__aimFloor = (forward: number, height: number) => {
            const pitch = -Math.atan2(height, forward)
            const c = Math.cos(pitch), s = Math.sin(pitch)
            transform = [1,0,0,0, 0,c,s,0, 0,-s,c,0, 0,0,0,1]
            floorHit = [0, -height, -forward]
            emit('planes', { timestamp: performance.now() / 1000, planes: [{
              id: 'floor', type: 'HORIZONTAL_UPWARD_FACING', position: [0, -height, 0], rotation: [0,0,0,1],
              polygon: [-4,-4, 4,-4, 4,4, -4,4], ...(opts.syncFloor === 'arkit' ? { semantic: 'floor' } : {}),
            }] })
          }
        }
        if (opts.roomPlanes) {
          w.__emitPlanes = (ceiling: boolean) => emit('planes', {
            timestamp: performance.now() / 1000,
            planes: [
              { id: 'base', type: 'HORIZONTAL_UPWARD_FACING', position: [0, -1, 0], rotation: [0, 0, 0, 1], polygon: [-1,-1, 1,-1, 1,1, -1,1] },
              { id: 'side', type: 'VERTICAL', position: [0, 0, -1], rotation: [0.707, 0, 0, 0.707], polygon: [-1,-1, 1,-1, 1,1, -1,1] },
              ...(ceiling ? [{ id: 'top', type: 'HORIZONTAL_DOWNWARD_FACING', position: [0, 1, 0], rotation: [1, 0, 0, 0], polygon: [-1,-1, 1,-1, 1,1, -1,1] }] : []),
            ],
          })
        }
        const rect = contained()
        counters.rect = rect
        poseTimer = setInterval(() => {
          emit('pose', {
            timestamp: performance.now() / 1000,
            transform,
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
          transform,
          projection: perspective(60, aspect),
        }
      },
      async writeKeptFile(part: { name: string; last: boolean }) {
        if (counters.models.includes(part.name)) throw new Error('A model is never overwritten')
        if (part.last) counters.models.push(part.name)
      },
      async listKeptFiles() {
        return { files: counters.models.map((name) => ({ name, bytes: 1024, createdAt: '2026-12-30T08:00:00Z' })) }
      },
      async deleteKeptFiles({ names }: { names: string[] }) {
        counters.models = counters.models.filter((name) => !names.includes(name))
      },
      async hitTest(point: { x: number; y: number }) {
        counters.hits.push({ x: point.x, y: point.y })
        if (floorHit) return { hit: true, position: floorHit }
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
      getPlatform: () => opts.roomPlan || opts.syncFloor === 'arkit' ? 'ios' : 'android',
      Plugins: { ScanAR: plugin },
    }
  }, options)
}

test.describe('native AR runtime', () => {
  test.setTimeout(120_000)
  // The apps ship no service worker, and one would carry the uploads past page.route.
  test.use({ serviceWorkers: 'block' })

  test('Skip moves past a high ceiling without marking it captured, restarting restores the prompt', async ({ page }, info) => {
    await page.setViewportSize({ width: 360, height: 800 })
    await installFakeScanAR(page, { failStart: null, roomPlanes: true })
    await mockHome(page)
    await startArScan(page, { url: '/?ar=native&mock=xr8' })
    await skipMarks(page)
    const ceiling = (present: boolean) => page.evaluate(top => {
      (window as unknown as { __emitPlanes(present: boolean): void }).__emitPlanes(top)
    }, present)
    const guide = page.getByRole('region', { name: 'Companion guide' })
    const open = async () => {
      await page.locator('.walk-companion').getByRole('button', { name: 'Ask Companion' }).click()
      await page.getByRole('dialog', { name: 'Ask Companion' }).getByRole('button', { name: 'Guide rescan' }).click()
    }
    await ceiling(false)
    const counts = page.locator('#room-plane-counts')
    await expect(counts).toContainText('Ceiling 0')
    await open()
    await expect(guide).toContainText('Look up along the ceiling edge')
    await expect(guide).toContainText('Ceiling not detected yet')
    await expect(page.locator('.fp-coach-line')).toBeHidden()
    const skip = guide.getByRole('button', { name: 'Skip', exact: true })
    await expect(skip).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: info.outputPath('defer-ceiling.png'), animations: 'disabled' })
    await skip.click()
    await expect(guide).not.toContainText('Ceiling')
    await expect(guide).toBeVisible()
    await expect(counts).toContainText('Ceiling 0')
    await guide.getByRole('button', { name: 'Dismiss guide' }).click()
    await expect(page.locator('.fp-coach-line')).toBeVisible()
    await open()
    await expect(skip).toBeVisible()
    await ceiling(true)
    await expect(guide).toContainText('Ceiling detected')
    await expect(guide.getByRole('button', { name: 'Next' })).toBeVisible()
    await expect(counts).toContainText('Ceiling 1')
  })

  test('live phone coverage distinguishes a missing ceiling and refreshes the open map', async ({ page }, info) => {
    await page.setViewportSize({ width: 360, height: 800 })
    await installFakeScanAR(page, { failStart: null, roomPlanes: true })
    await mockHome(page)
    await startArScan(page, { url: '/?ar=native&mock=xr8' })
    await skipMarks(page)
    const emit = (ceiling: boolean) => page.evaluate(top => {
      (window as unknown as { __emitPlanes(present: boolean): void }).__emitPlanes(top)
    }, ceiling)
    // The same 360 × 480 preview and safe areas as the Android portrait camera.
    await page.locator('#camerafeed').evaluate(canvas => canvas.style.setProperty('--ar-native-y', '68px'))
    const hud = page.locator('#camera-hud')
    await hud.evaluate(el => el.style.setProperty('--fp-cam-bottom', '24px'))
    await expect(hud).toHaveAttribute('data-layout', 'bottom')
    await emit(false)
    const counts = page.locator('#room-plane-counts')
    await expect(counts).toHaveText('Planes · Floor 1 · Walls 1 · Ceiling 0')
    await expect(counts).toBeVisible()
    const panel = page.locator('#camera-hud .fp-cam-panel')
    await expect(panel.locator('.fp-cam-legend #room-plane-counts')).toBeVisible()
    await expect(panel.locator('.fp-radar-scale')).toContainText(/\d+ (?:c?m)/)
    await expect(panel).toHaveAccessibleDescription('Planes · Floor 1 · Walls 1 · Ceiling 0')
    await expect(hud.locator('.fp-cam-timer')).toHaveCSS('clip-path', 'inset(50%)')
    await expect(hud.locator('.fp-cam-timer .fp-pill-dot')).toHaveCount(0)
    const rect = async (selector: string) => (await page.locator(selector).boundingBox())!
    const [feed, radar, coach, sync, items, finish, more] = await Promise.all([
      '#camerafeed', '.fp-cam-panel', '.fp-coach', '.fp-sync-shortcut', '#things-btn', '#stop-scan-btn', '#scan-more-btn',
    ].map(rect))
    expect(feed!.width).toBe(360)
    expect(coach!.y).toBeGreaterThanOrEqual(feed!.y + feed!.height)
    expect(coach!.y + coach!.height).toBeLessThanOrEqual(radar!.y)
    expect(coach!.x + coach!.width).toBeLessThanOrEqual(more!.x)
    expect(radar!.height).toBeGreaterThan(radar!.width)
    expect(radar!.y).toBeCloseTo(sync!.y, 0)
    expect(radar!.y + radar!.height).toBeCloseTo(finish!.y + finish!.height, 0)
    for (const action of [sync!, items!, finish!]) {
      expect(action.height).toBeGreaterThanOrEqual(44)
      expect(action.x - radar!.x - radar!.width).toBeCloseTo(8, 0)
    }
    expect(items!.y - sync!.y - sync!.height).toBeCloseTo(finish!.y - items!.y - items!.height, 0)
    await page.screenshot({ path: info.outputPath('phone-coverage.png') })
    await panel.click()
    const signal = page.locator('dialog.fp-cam-map .fp-room-coverage')
    await expect(signal).toContainText('Missing ceiling')
    const map = page.locator('dialog.fp-cam-map .fp-footprint')
    await expect.poll(async () => (await map.locator('svg').boundingBox())!.width)
      .toBeLessThanOrEqual((await map.boundingBox())!.width + 1)
    await expect(signal).toContainText('0 photos sent for 3D')
    await page.screenshot({ path: info.outputPath('phone-map.png'), animations: 'disabled' })
    await emit(true)
    await expect(signal).toContainText('Walls 1 · Ceiling 1')
    await expect(signal).toContainText('only part of a surface')
  })

  test('the scanner runs on the native session, and the page goes transparent while it runs', async ({ page }) => {
    await installFakeScanAR(page, { failStart: null })
    await startArScan(page, { url: '/?ar=native&mock=xr8' })

    const counters = await scanAR(page)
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
    // And it is that rect to the pixel: the one the native layer was told to draw the picture in, which a tap on the canvas
    // is read against (public/styles/app.css: the scan page's own rule for this canvas is by id, and an id outranks a class).
    expect(counters.rect).not.toBeNull()
    if (canvasBox && counters.rect) {
      for (const side of ['x', 'y', 'width', 'height'] as const) expect(canvasBox[side], side).toBeCloseTo(counters.rect[side], 0)
    }
  })

  test.describe('on a phone, where the camera picture does not fill the screen', () => {
    // 3:4 in 393x852 is the full width, 524 high and 164 down: black above and below it.
    test.use({ viewport: { width: 393, height: 852 } })

    for (const engine of ['arkit', 'arcore'] as const) {
      test(engine + ' sync ring blocks a short direction and can redo point 1 after a floor refit', async ({ page }, info) => {
        await installFakeScanAR(page, { failStart: null, syncFloor: engine })
        await page.route('**/authenticate/whoami', route => route.fulfill({ json: { sub: 'sync-test' } }))
        await page.route('**/health', route => route.fulfill({ json: { status: 'ok', model: 'mock' } }))
        await mockHome(page)
        await startArScan(page, { url: '/?ar=native&mock=xr8' })
        await skipMarks(page)
        const aim = (forward: number, height = 1.6) => page.evaluate(([d, h]) => {
          (window as unknown as { __aimFloor(d: number, h: number): void }).__aimFloor(d!, h!)
        }, [forward, height])
        const guide = page.locator('#camera-hud .fp-floor-guide')
        const ring = guide.locator('.fp-floor-target')
        const place = page.locator('.fp-sync-place')
        const redo = page.locator('.fp-sync-retake')
        await page.locator('.fp-sync-shortcut').click()
        await expect(place).toBeDisabled()
        await aim(1)
        await expect(ring).toBeEnabled()
        await ring.click()
        await expect(redo).toBeVisible()
        await expect(guide.locator('.fp-floor-pin').first()).toBeHidden()
        await aim(1.55)
        await expect(guide).toContainText(/Aim \d+ cm farther/)
        await expect(ring).toBeDisabled()
        await expect(place).toBeDisabled()
        await aim(2, 1.4)
        await expect(guide).toContainText('Floor changed')
        await expect(place).toBeDisabled()
        await redo.click()
        await expect(redo).toBeHidden()
        await place.click()
        await expect(redo).toBeVisible()
        await aim(3, 1.4)
        await expect(ring).toBeEnabled()
        const pin = await guide.locator('.fp-floor-pin').first().boundingBox()
        const caption = await guide.locator('.fp-floor-label').boundingBox()
        expect(pin).not.toBeNull()
        expect(caption!.y + caption!.height).toBeLessThan(pin!.y)
        await page.screenshot({ path: info.outputPath('phone-sync-direction.png') })
        await ring.click()
        await expect(page.locator('.fp-sync-shortcut')).toContainText('Sync point set')
        await expect(page.locator('#stop-scan-btn')).toBeVisible()
        const { hits } = await scanAR(page)
        expect(hits.length).toBeGreaterThanOrEqual(3)
        expect(hits.every(hit => hit.x === 0.5 && hit.y === 0.5)).toBe(true)
        // The corrected pair (not the discarded first point) must reach the export.
        let metadata: { sceneGraph?: { epoch: number; syncAnchor?: FloorMark } } = {}
        await page.route('**/upload-scan', async route => {
          const request = route.request()
          const data = await new Response(new Uint8Array(request.postDataBuffer()!), {
            headers: { 'content-type': request.headers()['content-type']! },
          }).formData()
          metadata = JSON.parse(String(data.get('metadata')))
          await route.fulfill({ json: { filename: 'phone-sync.glb', syncPointStatus: 'saved' } })
        })
        const finish = await openFinish(page)
        await finish.getByRole('button', { name: 'Save with sync point', exact: true }).click()
        await expect.poll(() => metadata.sceneGraph?.syncAnchor?.label, { timeout: 15_000 }).toBe('Sync point')
        const anchor = metadata.sceneGraph!.syncAnchor!
        expect(anchor.epoch).toBe(metadata.sceneGraph!.epoch)
        expect(anchor.position.y).toBeCloseTo(-1.4)
        expect(anchor.position.z).toBeCloseTo(-2)
        expect(anchor.forward.z).toBeCloseTo(-1)
      })
    }

    test('the preview stays unobstructed while tracking, syncing and changing camera aspect', async ({ page }, info) => {
      await installFakeScanAR(page, { failStart: null, roomPlanes: true })
      await mockHome(page)
      await startArScan(page, { url: '/?ar=native&mock=xr8' })
      await skipMarks(page)
      await expect(page.locator('.fp-sync-shortcut')).toBeVisible()
      // Give the transparent stand-in the same boundary as a real preview.
      await page.locator('#camerafeed').evaluate(async canvas => {
        const background = new Image()
        background.src = '/test-fixtures/room.jpg'
        await background.decode()
        canvas.style.background = 'url(/test-fixtures/room.jpg) center / cover'
      })
      const check = async (layout: string) => {
        await expect(page.locator('#camera-hud')).toHaveAttribute('data-layout', layout)
        const overlaps = () => page.evaluate(() => {
          const image = document.querySelector('#camerafeed')!.getBoundingClientRect()
          const controls = [...document.querySelectorAll('#camera-hud :is(.fp-cam-badges > button, #scan-more-btn, .fp-coach, .fp-cam-panel, .fp-sync-shortcut, .fp-cam-well > button, #capture-btn, #infer-dialog.visible)')]
          const boxes = controls.map(el => ({ el, box: el.getBoundingClientRect() })).filter(c => c.box.height && c.box.width)
          const issues: string[] = []
          for (const { el, box } of boxes) {
            const crosses = (b: DOMRect) => Math.min(b.right, box.right) - Math.max(b.left, box.left) > 1 &&
              Math.min(b.bottom, box.bottom) - Math.max(b.top, box.top) > 1
            if (crosses(image) || box.left < -1 || box.top < -1 || box.bottom > innerHeight + 1 || box.right > innerWidth + 1) issues.push(el.className)
            for (const c of boxes) if (c.el !== el && crosses(c.box)) issues.push(el.className + ' meets ' + c.el.className)
          }
          return issues
        })
        await expect.poll(overlaps).toEqual([])
      }
      await check('rows')
      // A move without a resize must also update the HUD, including the aiming guide.
      await page.locator('#camerafeed').evaluate(canvas => canvas.style.setProperty('--ar-native-y', '10px'))
      await check('bottom')
      const panel = page.locator('#camera-hud .fp-cam-panel')
      expect((await panel.boundingBox())!.width).toBeGreaterThanOrEqual(150)
      // Stand in for a server action that finishes before any photo result.
      await page.locator('#infer-dialog').evaluate(dialog => {
        dialog.querySelector('#infer-dialog-body')!.textContent = 'Room measured'
        dialog.classList.add('visible')
      })
      await expect(panel).toBeHidden()
      await check('bottom')
      await page.locator('#infer-dialog-body').click()
      await expect(page.locator('#infer-dialog')).toBeVisible()
      await page.locator('#infer-dialog-close').click()
      await expect(panel).toBeVisible()
      // The identity camera's upper field is now usable. Neither tags nor a
      // cluster should be clipped by a fixed top exclusion left by the old HUD.
      await page.evaluate(() => {
        type Pin = { label: string, x: number, y: number, z: number }
        const hooks = (window as unknown as { __playwright_hooks: { placeThings(pins: Pin[]): Promise<boolean> } }).__playwright_hooks
        return hooks.placeThings([
          { label: 'lamp', x: -0.4, y: 0.9, z: -2 },
          { label: 'cup', x: 0.4, y: 0.9, z: -2 },
          { label: 'glass', x: 0.42, y: 0.9, z: -2 },
        ])
      })
      const dot = page.locator('#camera-hud .fp-ar[data-key="lamp:0"] .fp-ar-dot')
      const cluster = page.locator('#camera-hud .fp-ar-count')
      await expect(cluster).toHaveText('2')
      for (const tag of [dot, cluster]) {
        await expect(tag).toBeVisible()
        const box = (await tag.boundingBox())!
        const image = (await page.locator('#camerafeed').boundingBox())!
        expect(box.y).toBeGreaterThanOrEqual(image.y)
        expect(box.y + box.height).toBeLessThan(150)
      }
      await page.screenshot({ path: info.outputPath('phone-camera.png') })
      await page.locator('.fp-sync-shortcut').click()
      await expect(page.locator('.fp-sync-place')).toBeVisible()
      await expect(dot).toBeHidden()
      await expect(cluster).toBeHidden()
      await check('bottom')
      await expect(page.locator('#camera-hud .fp-floor-guide')).toHaveCSS('top', '10px')
      await page.locator('.fp-cam-cancel').click()
      await expect(dot).toBeVisible()
      await expect(cluster).toBeVisible()
      await expect(page.locator('#stop-scan-btn')).toBeVisible()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.locator('#camerafeed').evaluate(canvas => {
        for (const [k, v] of Object.entries({ x: 120, y: 0, w: 1200, h: 900 })) canvas.style.setProperty('--ar-native-' + k, v + 'px')
      })
      await check('sides')
      await page.locator('#camerafeed').evaluate(canvas => canvas.style.setProperty('--ar-native-x', '0px'))
      await check('right')
      expect((await panel.boundingBox())!.width).toBeGreaterThanOrEqual(216)
      await page.screenshot({ path: info.outputPath('wide-camera.png') })
      await page.setViewportSize({ width: 852, height: 393 })
      await page.locator('#camerafeed').evaluate(canvas => {
        for (const [k, v] of Object.entries({ x: 0, y: 0, w: 524, h: 393 })) canvas.style.setProperty('--ar-native-' + k, v + 'px')
      })
      await check('right')
      expect((await panel.boundingBox())!.height).toBeGreaterThanOrEqual(180)
      // Object scans share this slot with room guidance. Inspect it in one
      // frame before the running room walk replaces the object cue.
      const arcHeight = await page.locator('#room-arc-progress').evaluate((arc: HTMLElement) => {
        const previous = { text: arc.textContent, hidden: arc.hidden }
        arc.textContent = 'Object arc · 4/8 views'
        arc.hidden = false
        const height = arc.getBoundingClientRect().height
        arc.hidden = previous.hidden
        arc.textContent = previous.text
        return height
      })
      expect(arcHeight).toBeGreaterThan(0)
      await page.locator('#camerafeed').evaluate(canvas => {
        canvas.style.setProperty('--ar-native-w', '852px')
      })
      await expect(page.locator('#camera-hud')).toHaveAttribute('data-layout', 'overlay')
    })

    test('a tap is read in the picture\'s own box, and one on the black above or below it is not a tap', async ({ page }) => {
      await installFakeScanAR(page, { failStart: null })
      await mockHome(page)
      await startArScan(page, { url: '/?ar=native&mock=xr8' })
      await skipMarks(page)
      const { rect } = await scanAR(page)
      expect(rect).not.toBeNull()
      const picture = rect!
      expect(picture.y, 'black above the picture').toBeGreaterThan(110)
      expect(852 - (picture.y + picture.height), 'black below the picture').toBeGreaterThan(110)

      // More's Add a thing arms the next tap on the camera view. The tap goes to the native layer's hit test as a point of
      // the picture, in fractions of its width and height, which is the box the canvas has to be. A tap on the row closes
      // More, and the camera's plate says what to do, with Cancel in the well.
      await openScanMore(page)
      await page.locator('dialog.fp-more-sheet #add-thing-btn').click()
      await expect(page.locator('dialog.fp-more-sheet')).toHaveCount(0)
      await expect(page.locator('#camera-hud')).toHaveClass(/is-adding/)
      await expect(page.locator('#camera-hud .fp-coach-line')).toHaveText(WALK_COPY.plate)
      await expect(page.locator('#camera-hud .fp-cam-cancel')).toBeVisible()
      // One tap may ask more than once (a read that finds nothing is tried again), so the points are counted as distinct ones.
      const asked = async () => {
        const points: Array<{ x: number; y: number }> = []
        for (const hit of (await scanAR(page)).hits) {
          if (!points.some((seen) => Math.abs(seen.x - hit.x) < 1e-6 && Math.abs(seen.y - hit.y) < 1e-6)) points.push(hit)
        }
        return points
      }
      const above = { x: 200, y: 100 }
      const first = { x: 120, y: 330 }
      const below = { x: 200, y: 740 }
      // High in the picture, clear of the plate, which says the first tap's read found nothing.
      const second = { x: 300, y: 250 }
      const onCamera = (point: { x: number; y: number }) => page.evaluate(({ x, y }) => document.elementFromPoint(x, y) instanceof HTMLCanvasElement, point)
      const fractionsOf = (point: { x: number; y: number }) => ({ x: (point.x - picture.x) / picture.width, y: (point.y - picture.y) / picture.height })

      // Each tap that is not one waits for the next that is, so a late answer to it would be in the list by then.
      await page.mouse.click(above.x, above.y)
      expect(await onCamera(first), 'nothing of the HUD over the first tap').toBe(true)
      await page.mouse.click(first.x, first.y)
      await expect.poll(async () => (await asked()).length).toBe(1)
      // Nothing was found there (the stand-in's hit test finds nothing), so the mode stays on for another try.
      await expect(page.locator('#camera-hud .fp-coach-line')).toHaveText(WALK_COPY.miss)
      await page.mouse.click(below.x, below.y)
      expect(await onCamera(second), 'nothing of the HUD over the second tap').toBe(true)
      await page.mouse.click(second.x, second.y)
      await expect.poll(async () => (await asked()).length).toBe(2)

      const points = await asked()
      expect(points, 'the two taps on the picture, and nothing for the two on the black').toHaveLength(2)
      for (const [index, tap] of [first, second].entries()) {
        expect(points[index]!.x, `tap ${index + 1} across`).toBeCloseTo(fractionsOf(tap).x, 3)
        expect(points[index]!.y, `tap ${index + 1} down`).toBeCloseTo(fractionsOf(tap).y, 3)
      }
    })
  })

  // A previous test can create Home on a shared server. Make the choice explicit
  // and use the real Not now button before testing the controls behind it.
  async function mockHome(page: Page): Promise<void> {
    await page.route('**/projects', (route) => route.fulfill({ json: [
      { projectId: 'home', name: 'Home', floors: [], areas: [{ areaId: 'whole', name: 'Whole home', kind: 'room' }], createdAt: 1, updatedAt: 1 },
    ] }))
  }

  async function skipMarks(page: Page): Promise<void> {
    await page.locator('#project-calibration-skip').click({ timeout: 30_000 })
    await expect(page.locator('#project-calibration')).toHaveCount(0)
  }

  for (const kind of ['room', 'object', 'whole-home'] as const) {
    test(`Room outline on a LiDAR phone when saving the ${kind} walk`, async ({ page }) => {
      await installFakeScanAR(page, { failStart: null, roomPlan: true })
      const uploads: Array<{ captures: number; attached: boolean; walls: boolean; fridge: boolean }> = []
      await page.route('**/health', (route) => route.fulfill({ json: { status: 'ok', model: 'mock' } }))
      await mockHome(page)
      await page.route('**/upload-scan', async (route) => {
        const body = route.request().postDataBuffer()?.toString('latin1') ?? ''
        const metadata = /name="metadata"\r\n(?:[^\r]+\r\n)*\r\n(.*?)\r\n--/s.exec(body)?.[1] ?? '{}'
        const sent = JSON.parse(metadata) as { sceneGraph?: { planes: Array<{ semanticLabel: string }> }, detections?: Array<{ label: string, obb?: { basis: string } }> }
        uploads.push({
          captures: (await scanAR(page)).roomCaptures,
          attached: body.includes('name="roomPlan"'),
          walls: !!sent.sceneGraph?.planes.some((plane) => plane.semanticLabel === 'wall'),
          fridge: !!sent.detections?.some((thing) => thing.label === 'refrigerator' && thing.obb?.basis === 'scene-volume'),
        })
        await route.fulfill({ json: { filename: 'room-scan-test.glb' } })
      })
      const url = '/?ar=native&mock=xr8'
      if (kind === 'room') {
        await startArScan(page, { url })
      } else {
        await page.addInitScript((key) => localStorage.setItem(key, 'off'), AUTO_CAPTURE_KEY)
        await page.goto(url)
        await pressWay(page, kind)
        await expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 30_000 })
      }
      // A new Place has no marks. Only room walks offer to establish them.
      const marks = page.locator('#project-calibration-offer')
      if (kind === 'object') await expect(marks).toBeHidden()
      else {
        await expect(marks).toBeVisible()
        // Dismiss the real calibration offer before tapping the controls beneath it.
        await skipMarks(page)
      }
      await openScanMore(page)
      const room = page.locator('#room-model-btn')
      if (kind === 'room') {
        await expect(room).toContainText(WALK_COPY.roomOutlineLine)
      }
      await expect.soft(room).toHaveCount(kind === 'object' ? 0 : 1)
      if (kind !== 'object') {
        // Nobody has to find it: it is on.
        await expect(room).toHaveAttribute('aria-pressed', 'true')
        await expect(room.locator('.fp-row-value')).toHaveText('On')
      }
      await page.locator('dialog.fp-more-sheet .fp-sheet-close').click()
      await saveWalk(page, kind === 'object' ? { name: 'Vase' } : {})
      await expect.poll(() => uploads.length, { timeout: 15_000 }).toBe(1)
      const measured = kind !== 'object'
      expect(uploads).toEqual([{ captures: measured ? 1 : 0, attached: measured, walls: measured, fridge: measured }])
    })
  }

  test('Room outline turned off stays off, and the scan saves without RoomPlan', async ({ page }) => {
    await installFakeScanAR(page, { failStart: null, roomPlan: true })
    const uploads: boolean[] = []
    await page.route('**/health', (route) => route.fulfill({ json: { status: 'ok', model: 'mock' } }))
    await mockHome(page)
    await page.route('**/upload-scan', async (route) => {
      uploads.push(!!route.request().postDataBuffer()?.includes('name="roomPlan"'))
      await route.fulfill({ json: { filename: 'room-scan-test.glb' } })
    })
    await startArScan(page, { url: '/?ar=native&mock=xr8' })
    await expect(page.locator('#project-calibration-offer')).toBeVisible()
    await skipMarks(page)
    await openScanMore(page)
    await page.locator('#room-model-btn').click()
    expect(await page.evaluate((key) => localStorage.getItem(key), ROOM_MODEL_KEY)).toBe('off')
    await saveWalk(page)
    await expect.poll(() => uploads.length, { timeout: 15_000 }).toBe(1)
    expect(uploads).toEqual([false])
    expect((await scanAR(page)).roomCaptures).toBe(0)
  })

  /** The scans whose bytes this phone holds for the server: whether each has the walk's dots, its path and RoomPlan's room. */
  const scansOnPhone = (page: Page) => page.evaluate(async (name) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open(name)
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
    })
    const bodies = await new Promise<Array<{ metadata: string; roomPlan: string | null }>>((resolve, reject) => {
      const read = db.transaction('bodies').objectStore('bodies').getAll()
      read.onsuccess = () => resolve(read.result)
      read.onerror = () => reject(read.error)
    })
    db.close()
    return bodies.map(({ metadata, roomPlan }) => {
      const { pointCount, poseCount } = JSON.parse(metadata) as { pointCount: number; poseCount: number }
      return { dots: pointCount > 0, path: poseCount > 0, room: roomPlan !== null }
    })
  }, SCAN_OUTBOX_DB_NAME)
  const WITHOUT_ROOM = { dots: true, path: true, room: false }

  /** A server that answers each scan with `status`, and what it was sent. */
  async function scanUploads(page: Page, status = 200) {
    const uploads: Array<{ dots: boolean; path: boolean; room: boolean; outline: string | undefined; captures: number }> = []
    await page.route('**/health', (route) => route.fulfill({ json: { status: 'ok', model: 'mock' } }))
    await mockHome(page)
    await page.route('**/upload-scan', async (route) => {
      const body = route.request().postDataBuffer()?.toString('latin1') ?? ''
      const { pointCount, poseCount } = JSON.parse(/name="metadata"\r\n(?:[^\r]+\r\n)*\r\n(.*?)\r\n--/s.exec(body)?.[1] ?? '{}')
      uploads.push({
        dots: pointCount > 0, path: poseCount > 0, room: body.includes('name="roomPlan"'),
        outline: /"roomOutline":\{"outcome":"(\w+)"/.exec(body)?.[1], captures: (await scanAR(page)).roomCaptures,
      })
      await route.fulfill(status === 200 ? { json: { filename: 'room-scan-test.glb' } } : { status, json: { error: 'no' } })
    })
    return uploads
  }

  test('the walk is on this phone before Apple\'s room screen opens, so an app that ends there still sends it, whole and once', async ({ page }) => {
    await installFakeScanAR(page, { failStart: null, roomPlan: true, roomNeverEnds: true })
    const uploads = await scanUploads(page)
    await startArScan(page, { url: '/?ar=native&mock=xr8' })
    await skipMarks(page)
    await page.evaluate((name) => window.dispatchEvent(new CustomEvent(name, { detail: { worldPos: { x: 0, y: -0.5, z: -1.5 }, label: 'sofa' } })), 'scan:add-manual-tag')
    await expect(page.locator('#things-btn')).toHaveAttribute('aria-label', 'Things, 1')
    await saveWalk(page)
    await expect.poll(async () => (await scanAR(page)).roomCaptures, { timeout: 15_000 }).toBe(1)
    expect(await scansOnPhone(page)).toEqual([WITHOUT_ROOM])
    // What waits on this phone goes as soon as there is a connection. This walk waits for its room.
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await page.waitForTimeout(1_000)
    expect(uploads).toEqual([])
    await page.reload()
    await expect.poll(() => uploads.length, { timeout: 30_000 }).toBe(1)
    await expect.poll(() => scansOnPhone(page), { message: 'the server has it, so its bytes leave the phone' }).toEqual([])
    expect(uploads).toEqual([{ ...WITHOUT_ROOM, outline: undefined, captures: 0 }])
    // It was sent, so Home does not say that an earlier scan was kept and not exported.
    await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
    await expect(page.locator('#home-notice-kept-walk')).toHaveCount(0)
  })

  test('a phone with no space to keep the walk saves it without Apple\'s room screen, and the scan says why', async ({ page }) => {
    await installFakeScanAR(page, { failStart: null, roomPlan: true })
    await fullOutbox(page, 0)
    const uploads = await scanUploads(page)
    await startArScan(page, { url: '/?ar=native&mock=xr8' })
    await skipMarks(page)
    await saveWalk(page)
    await expect.poll(() => uploads.length, { timeout: 15_000 }).toBe(1)
    expect(uploads).toEqual([{ ...WITHOUT_ROOM, outline: 'unavailable', captures: 0 }])
  })

  test('a save that fails after Apple\'s room screen leaves the walk on this phone, and the sheet says it is there', async ({ page }) => {
    await installFakeScanAR(page, { failStart: null, roomPlan: true })
    await fullOutbox(page, 1)
    const uploads = await scanUploads(page, 503)
    await startArScan(page, { url: '/?ar=native&mock=xr8' })
    await skipMarks(page)
    const sheet = await saveWalk(page)
    await expect(sheet).toContainText(FINISH_COPY.keptLine, { timeout: 30_000 })
    expect(await scansOnPhone(page)).toEqual([WITHOUT_ROOM])
    // The save with its room, then the walk as it was kept. The outbox may ask a server that refused it once more.
    const [first, ...later] = uploads.map(({ room }) => room)
    expect([first, ...new Set(later)]).toEqual([true, false])
  })

  test('with no Scan server the walk is a model on this phone before Apple\'s room screen opens, and the saved one takes its place', async ({ page, baseURL }) => {
    await installFakeScanAR(page, { failStart: null, roomPlan: true })
    // The app's own bundle is https://localhost with no port. Only there does a page have no server at all, so the dev
    // page is served at that address, file by file.
    await page.route('https://localhost/**', async (route) => {
      const url = new URL(route.request().url())
      await route.fulfill({ response: await route.fetch({ url: `${new URL(baseURL!).origin}${url.pathname}${url.search}` }) })
    })
    await startArScan(page, { url: 'https://localhost/?ar=native&mock=xr8' })
    const sheet = await saveWalk(page, { name: 'Office' })
    await expect(sheet.locator('.fp-sheet-title')).toContainText('Saved on this phone', { timeout: 30_000 })
    const { roomCaptures, modelsAtRoom, models } = await scanAR(page)
    expect(roomCaptures).toBe(1)
    expect(modelsAtRoom).toEqual([expect.stringMatching(/^room-scan-.+\.glb$/)])
    const saved = models.find((name) => name.endsWith('.glb'))!
    expect(models).toEqual([saved.replace(/\.glb$/, '.roomplan.json'), saved])
    expect(modelsAtRoom).not.toContain(saved)
    // What the person called it is kept for the list on Home, under the one file that stayed.
    const names = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, string>, KEPT_MODEL_NAMES_KEY)
    expect(names).toEqual({ [saved]: 'Office' })
  })

  test('Finish saves the walk, with no photo taken, then stops the session and starts fresh', async ({ page }) => {
    await installFakeScanAR(page, { failStart: null })
    const uploads: Array<{ body: string; stoppedYet: string | null }> = []
    await page.route('**/upload-scan', async (route) => {
      const stoppedYet = await page.evaluate(() => sessionStorage.getItem('fake-scanar-stopped'))
      uploads.push({ body: route.request().postDataBuffer()?.toString('latin1') ?? '', stoppedYet })
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ filename: 'room-scan-test.glb' }) })
    })
    await startArScan(page, { url: '/?ar=native&mock=xr8' })
    await expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 30_000 })
    const firstFinish = await openFinish(page)
    await expect(firstFinish.locator('.fp-sheet-title')).toContainText('include the floor and ceiling')
    await keepScanning(page)
    expect(uploads, 'Keep scanning sends nothing').toHaveLength(0)
    await saveWalk(page)
    await expect(page.locator('#start-ar-btn')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('.fp-toast').last()).toContainText(' saved')

    expect(uploads, 'one final upload').toHaveLength(1)
    expect(uploads[0]!.body).toContain('filename="room-scan-')
    expect(uploads[0]!.stoppedYet, 'saved before the camera session stopped').toBeNull()
    expect(await page.evaluate(() => sessionStorage.getItem('fake-scanar-stopped'))).toBe('1')
    expect(Number(await page.evaluate(() => localStorage.getItem('companion-scan-ended-at')))).toBeGreaterThan(0)
  })

  test('a server that refuses the scan ends Save room on A17e, with the scan kept on this phone and the walk ended', async ({ page }) => {
    await installFakeScanAR(page, { failStart: null })
    await page.route('**/upload-scan', (route) => route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"no"}' }))
    await startArScan(page, { url: '/?ar=native&mock=xr8' })
    await expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 30_000 })
    const sheet = await saveWalk(page)
    // The outbox keeps a refused scan (src/capture/scan-outbox.ts), so nothing is lost and the walk ends (0009).
    await expect(sheet.locator('.fp-sheet-title')).toContainText("didn't take the scan", { timeout: 30_000 })
    await expect(sheet).toContainText("It's kept on this phone with its 3D dots, photos and things, until it's sent or you delete it.")
    const actions = sheet.locator('.fp-sheet-actions')
    await expect(actions.getByRole('button')).toHaveText(['Try again', 'Scans on this phone', 'Details'])
    await actions.getByRole('button', { name: 'Details' }).click()
    await expect(sheet.locator('.fp-finish-details')).toHaveText('the server refused it (400)')
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('fake-scanar-stopped')), { timeout: 15_000 }).toBe('1')
    expect(Number(await page.evaluate(() => localStorage.getItem('companion-scan-ended-at')))).toBeGreaterThan(0)
    // Back leaves for Home; the scan stays on the phone.
    await page.goBack()
    await expect(page.locator('#start-ar-btn')).toBeVisible({ timeout: 30_000 })
  })

  test('a refused Save room retries from Scans on this phone with the same upload key after the walk ends', async ({ page }) => {
    await installFakeScanAR(page, { failStart: null })
    const keys: string[] = []
    await page.route('**/upload-scan', (route) => {
      if (route.request().postDataBuffer()?.includes('"autoSaved":true')) return route.fulfill({ json: { filename: 'auto.glb' } })
      keys.push(route.request().headers()['idempotency-key'] ?? '')
      return keys.length === 1
        ? route.fulfill({ status: 400, json: { error: 'no' } })
        : route.fulfill({ json: { filename: 'room-scan-retried.glb' } })
    })
    await startArScan(page, { url: '/?ar=native&mock=xr8' })
    const sheet = await saveWalk(page)
    await sheet.getByRole('button', { name: 'Scans on this phone' }).click({ timeout: 30_000 })
    const row = page.locator('.fp-outbox-row')
    await expect(row.getByRole('button', { name: 'Delete' })).toBeVisible()
    expect(await page.evaluate(() => sessionStorage.getItem('fake-scanar-stopped'))).toBe('1')
    expect(keys).toHaveLength(1)
    expect(keys[0]).toBeTruthy()
    await row.getByRole('button', { name: 'Try again' }).click()
    await expect(row).toHaveCount(0)
    expect(keys).toEqual([keys[0], keys[0]])
  })

  /** The outbox can write nothing once RoomPlan's screen has opened `after` times. */
  const fullOutbox = (page: Page, after: number) => page.addInitScript(([outbox, rooms]) => {
    const transaction = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (...args) {
      const full = (window as unknown as { __scanAR: ScanARCounters }).__scanAR.roomCaptures >= rooms
      if (full && this.name === outbox && args[1] === 'readwrite') throw new DOMException('Out of space', 'QuotaExceededError')
      return transaction.apply(this, args)
    }
  }, [SCAN_OUTBOX_DB_NAME, after] as const)

  test('a refused upload and full outbox keep the native walk open', async ({ page }) => {
    await installFakeScanAR(page, { failStart: null })
    await fullOutbox(page, 0)
    await page.route('**/upload-scan', (route) => route.fulfill({ status: 400, json: { error: 'no' } }))
    await startArScan(page, { url: '/?ar=native&mock=xr8' })
    const sheet = await saveWalk(page)
    await sheet.getByRole('button', { name: 'Keep the scan open' }).click({ timeout: 30_000 })
    await expect(page.locator('#stop-scan-btn')).toBeEnabled()
    expect(await page.evaluate(() => sessionStorage.getItem('fake-scanar-stopped'))).toBeNull()
    expect(await page.evaluate(() => localStorage.getItem('companion-scan-ended-at'))).toBeNull()
  })

  test('auto-capture is on by default, uploads nothing until Finish, and is remembered once Settings turns it off', async ({ page }) => {
    await installFakeScanAR(page, { failStart: null })
    await mockHome(page)
    let uploads = 0
    await page.route('**/upload-scan', async (route) => {
      uploads += 1
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ filename: 'room-scan-test.glb' }) })
    })
    await startArScan(page, { url: '/?ar=native&mock=xr8', autoCapture: true })
    await skipMarks(page)
    // With Auto photos on the camera takes the photos itself, so it shows no shutter (decision 6 of wave 29).
    await expect(page.locator('#camera-hud')).toBeVisible()
    await expect(page.locator('#capture-btn')).toBeHidden()
    const taken = () => page.evaluate(() => (window as unknown as { __scanAR: { captures: number } }).__scanAR.captures)
    await expect.poll(taken, { timeout: 20_000 }).toBeGreaterThan(0)
    await expect(page.locator('#autosave-status')).toContainText('Saves when you stop', { timeout: 30_000 })
    expect(uploads, 'nothing is uploaded while auto-capture runs').toBe(0)

    await saveWalk(page)
    await expect(page.locator('#start-ar-btn')).toBeVisible({ timeout: 30_000 })
    expect(uploads, 'one upload for the walk, from Finish').toBe(1)

    // A walk has no Auto photos control: it is a developer switch in Home's Settings (About > Developer tools).
    await page.locator('#home-topbar').getByRole('button', { name: 'Settings' }).click()
    const settings = page.locator('.fp-page.fp-settings').last()
    const row = (title: string) => settings.locator('.fp-row').filter({ has: page.locator('.fp-row-title', { hasText: new RegExp(`^${title}$`) }) })
    await row('About').click()
    await row('Developer tools').click()
    const auto = settings.getByRole('switch', { name: 'Auto photos' })
    await expect(auto).toHaveAttribute('aria-checked', 'true')
    await auto.click()
    await expect(auto).toHaveAttribute('aria-checked', 'false')
    expect(await page.evaluate((key) => localStorage.getItem(key), AUTO_CAPTURE_KEY)).toBe('off')

    // The next walk keeps the answer: the shutter is back, for the photos the person takes.
    await startArScan(page, { url: '/?ar=native&mock=xr8', autoCapture: true })
    await skipMarks(page)
    await expect(page.locator('#capture-btn')).toBeVisible()
  })

  test('the shutter is free while a photo is still being identified, and Finish can wait for them', async ({ page }) => {
    await installFakeScanAR(page, { failStart: null })
    // Match a paired phone. Without a saved server the native shell treats any failed
    // request to its bundled pages as a missing server, including a mock HTTP 504.
    await page.addInitScript((key) => localStorage.setItem(key, location.origin), SCAN_SERVER_KEY)
    let tries = 0
    let uploads = 0
    let release = (): void => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    await page.route('**/infer', async (route) => {
      await held
      if (++tries === 1) {
        await route.fulfill({ status: 504, json: { error: 'test model timed out', code: 'timeout' } })
        return
      }
      await route.continue()
    })
    await page.route('**/upload-scan', async (route) => {
      uploads++
      await route.fulfill({ status: 200, json: { filename: 'room-scan-test.glb' } })
    })
    await startArScan(page, { url: '/?ar=native&mock=xr8' })
    await expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 30_000 })
    const taken = () => page.evaluate(() => (window as unknown as { __scanAR: { captures: number } }).__scanAR.captures)

    await page.locator('#capture-btn').click()
    await expect.poll(taken).toBe(1)
    await expect(page.locator('#capture-btn'), 'the shutter does not wait for the model').toBeEnabled()
    await page.locator('#capture-btn').click()
    await expect.poll(taken).toBe(2)
    await expect(page.locator('#status-text')).toContainText('2 photos · 2 being read')

    const sheet = await openFinish(page)
    await expect(sheet.locator('.fp-finish-reading')).toHaveText('Finding objects in 2 photos. Save will include the results.')
    await sheet.getByRole('button', { name: 'Save room', exact: true }).click()
    await expect(sheet.locator('.fp-finish-queue')).toHaveText('Finding objects · 2 photos left')
    await expect(sheet.getByRole('button', { name: 'Save now' })).toHaveCount(0)
    await page.waitForTimeout(3_250)
    await expect(sheet.locator('.fp-finish-queue')).toBeVisible()
    expect(uploads).toBe(0)
    release()
    await expect(page.locator('.fp-toast').last()).toContainText(' saved', { timeout: 60_000 })
    expect(tries, 'one timeout and both photos successfully processed').toBe(3)
    expect(uploads, 'one export after the queue drains').toBe(1)
  })

  test('a paired phone shows a quick preview but only counts and saves full recognition', async ({ page }, info) => {
    await page.setViewportSize({ width: 393, height: 852 })
    await installFakeScanAR(page, { failStart: null })
    await page.addInitScript(([server, session]) => {
      localStorage.setItem(server, location.origin)
      localStorage.setItem(session, 'mock-shell')
    }, [SCAN_SERVER_KEY, SHELL_SESSION_KEY])
    await mockHome(page)
    await page.route('**/capabilities?versions=0', (route) => route.fulfill({
      json: { inferenceConcurrency: 2, inferencePreview: 'nanodet', pipelines: [{ id: 'capture-inference', status: 'ready' }] },
    }))
    let release = (): void => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    const uploads: Buffer[] = []
    const seen: string[] = []
    await page.route('**/infer', async (route) => {
      const preview = route.request().postDataBuffer()?.includes('name="mode"\r\n\r\npreview')
      seen.push(preview ? 'preview' : 'full')
      if (!preview) await held
      await route.fulfill({ json: [{ label: preview ? 'chair' : 'kettle', bbox: [0.1, 0.1, 0.6, 0.6], confidence: 0.93 }] })
    })
    await page.route('**/upload-scan', async (route) => {
      uploads.push(route.request().postDataBuffer()!)
      await route.fulfill({ json: { filename: 'room-scan-preview.glb' } })
    })
    await startArScan(page, { url: '/?ar=native&mock=xr8' })
    await skipMarks(page)
    await page.locator('#capture-btn').click()
    const context = page.locator('#camera-hud .fp-coach-ctx')
    const count = page.locator('#things-btn .fp-cam-count')
    await expect(context).toHaveText('Preview · chair')
    await expect(context).toBeVisible()
    await expect(count).toHaveText('0')
    await page.screenshot({ path: info.outputPath('phone-preview.png') })
    const sheet = await openFinish(page)
    await sheet.getByRole('button', { name: 'Save room', exact: true }).click()
    await expect(sheet.locator('.fp-finish-queue')).toHaveText('Finding objects · 1 photo left')
    release()
    await expect.poll(() => uploads.length, { timeout: 15_000 }).toBe(1)
    expect(seen.sort()).toEqual(['full', 'preview'])
    expect(uploads[0].includes('"label":"kettle"')).toBe(true)
    expect(uploads[0].includes('"label":"chair"')).toBe(false)
  })

  test('a pooled server handles two photos at once and saves all three even when the first finishes last', async ({ page }) => {
    await installFakeScanAR(page, { failStart: null })
    await page.addInitScript((key) => localStorage.setItem(key, location.origin), SCAN_SERVER_KEY)
    await mockHome(page)
    await page.route('**/capabilities?versions=0', (route) => route.fulfill({
      json: { inferenceConcurrency: 2, pipelines: [{ id: 'capture-inference', status: 'ready' }] },
    }))
    const releases: Array<() => void> = []
    const labels = ['toaster', 'kettle', 'plate']
    const uploads: Buffer[] = []
    await page.route('**/infer', async (route) => {
      const label = labels[releases.length]
      await new Promise<void>((resolve) => releases.push(resolve))
      await route.fulfill({ json: [{ label, bbox: [0.1, 0.1, 0.6, 0.6], confidence: 0.93, description: label }] })
    })
    await page.route('**/upload-scan', async (route) => {
      uploads.push(route.request().postDataBuffer()!)
      await route.fulfill({ json: { filename: 'room-scan-pool.glb' } })
    })
    await startArScan(page, { url: '/?ar=native&mock=xr8' })
    await skipMarks(page)
    for (let i = 1; i <= 3; i++) {
      await page.locator('#capture-btn').click()
      await expect.poll(async () => (await scanAR(page)).captures).toBe(i)
    }
    const sheet = await openFinish(page)
    await sheet.getByRole('button', { name: 'Save room', exact: true }).click()
    const count = sheet.locator('.fp-finish-queue')
    const found = sheet.locator('.fp-finish-labels')
    await expect(count).toHaveText('Finding objects · 3 photos left')
    await expect.poll(() => releases.length).toBe(2)
    releases[1]()
    await expect(found).toContainText(/kettle/i)
    await expect.poll(() => releases.length).toBe(3)
    releases[2]()
    await expect(count).toHaveText('Finding objects · 1 photo left')
    await expect(found).toContainText(/plate/i)
    expect(uploads).toHaveLength(0)
    releases[0]()
    await expect.poll(() => uploads.length, { timeout: 15_000 }).toBe(1)
    // The upload contains both the model and its JSON sidecar. Each saved sighting must name its
    // original shutter index even though worker completion order was 2, 3, 1.
    const body = uploads[0].toString('latin1')
    const at = body.indexOf('name="metadata"')
    const start = body.indexOf('\r\n\r\n', at) + 4
    const metadata = JSON.parse(body.slice(start, body.indexOf('\r\n--', start)))
    expect(metadata.detections).toHaveLength(labels.length)
    for (const [i, label] of labels.entries()) {
      expect(metadata.detections).toContainEqual(expect.objectContaining({
        label, captureIndex: i + 1,
        captureObservations: [expect.objectContaining({ label, captureIndex: i + 1 })],
      }))
    }
  })

  test('the drawer close buttons start below the status bar', async ({ page }) => {
    await installFakeScanAR(page, { failStart: null })
    await mockHome(page)
    const session = await page.context().newCDPSession(page)
    await session.send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { top: 59 } } as never)
    await startArScan(page, { url: '/?ar=native&mock=xr8' })
    await skipMarks(page)

    await openScanSheet(page, 'save')
    await expect(page.locator('#side-panel')).toHaveClass(/open/)
    const panelClose = page.getByRole('button', { name: 'Close panel' })
    await expect.poll(async () => (await panelClose.boundingBox())?.y ?? 0).toBeGreaterThanOrEqual(59)
    await panelClose.click()
    await expect(page.locator('#side-panel')).not.toHaveClass(/open/)

    await openScanHistory(page)
    await expect.poll(async () => (await page.locator('#history-close').boundingBox())?.y ?? 0).toBeGreaterThanOrEqual(59)
  })

  test('a native session that cannot start hands over to the web runtime', async ({ page }) => {
    await installFakeScanAR(page, { failStart: 'ARCore session could not be created' })
    await startArScan(page, { url: '/?ar=native&mock=xr8' })

    const counters = await page.evaluate(() => (window as unknown as { __scanAR: { started: number } }).__scanAR)
    expect(counters.started).toBe(0)
    await expect(page.locator('html')).not.toHaveClass(/native-ar/)
    // Points still accumulate: the 8th Wall mock took over the session.
    await expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 30_000 })
    // Home went when the walk started, and the handover did not bring it back.
    await expect(page.locator('#start-screen')).toHaveCount(0)
  })

  test('a phone whose ARCore check has not settled at boot still starts on the native session', async ({ page }) => {
    await installFakeScanAR(page, { failStart: null, checkingAnswers: 2 })
    await startArScan(page, { url: '/?ar=native&mock=xr8' })

    const counters = await page.evaluate(() => (window as unknown as { __scanAR: { started: number } }).__scanAR)
    expect(counters.started).toBeGreaterThanOrEqual(1)
    await expect(page.locator('html')).toHaveClass(/native-ar/)
  })
})
