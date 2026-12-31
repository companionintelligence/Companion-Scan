import { test, expect, type Page } from '@playwright/test'
import { pressButton } from './support/xr-panel'
import { finishSheet, saveFrom } from './support/finish'
import type { SessionPanelTestState } from '../src/ar/xr-session-panel'
import { AUTO_CAPTURE_KEY, SCAN_SERVER_KEY } from '../src/shared/storage-keys'
import { pressWay } from './support/home'

// PICO OS 6.3 advertises immersive AR and VR even on an emulator that rejects both.
test.use({ userAgent: 'Mozilla/5.0 (Linux; Android 16; Pico-emulator OS6.3.0; wv) Mobile VR', serviceWorkers: 'block' })

async function openScanner(page: Page, shell: boolean, server = '', advertised = true) {
  await page.addInitScript(({ shell, server, key, advertised }) => {
    const opened: string[] = []
    Object.assign(window, { opened })
    if (shell) {
      if (server) localStorage.setItem(key, server)
      Object.assign(window, { Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: { Browser: { open: async ({ url }: { url: string }) => {
          opened.push(url)
          throw new Error('No browser installed')
        } } },
      } })
    }
    Object.defineProperty(navigator, 'xr', { value: {
      isSessionSupported: async () => advertised,
      requestSession: async () => { throw new DOMException('Unsupported configuration', 'NotSupportedError') },
    } })
  }, { shell, server, key: SCAN_SERVER_KEY, advertised })
  await page.route('https://scan.example/**', route => route.abort())
  await page.goto('/?ar=webxr&onboarding=0&debug=pose#private')
  await page.locator(advertised ? '#start-ar-btn' : '#home-pico-options').click()
  await expect(page.locator('#cant-start')).toHaveAttribute('data-problem', 'no-live')
  await expect(page.locator('#cant-start h1')).toHaveText('Live tracking unavailable')
  await expect(page.locator('#ar-help')).not.toContainText('unproven')
  await expect(page.locator('#home-ways-off-why')).not.toContainText('phone')
  await expect(page.locator('#cant-start-tripod')).toHaveCount(0)
}

// A PICO 4 Ultra can grant CAMERA without exposing a phone camera to the WebView.
async function noRegularCamera(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.assign(window, { cameraRequests: 0 })
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      (window as Window & { cameraRequests?: number }).cameraRequests = 1
      throw new DOMException('Camera unavailable', 'NotReadableError')
    } })
  })
}

async function importMedia(page: Page, kind: 'video' | 'photos') {
  const video = kind === 'video'
  await expect(page.locator('#upload-film')).toHaveCount(0)
  await expect(page.locator('#upload-intro')).not.toContainText(/Film/i)
  await expect(page.locator('#upload-gives')).toContainText('no file picker')
  const choose = async () => {
    const ready = page.waitForEvent('filechooser')
    await page.locator('#upload-choose').click()
    return ready
  }
  const cancel = await choose()
  expect(cancel.isMultiple()).toBe(!video)
  expect(await cancel.element().getAttribute('capture')).toBeNull()
  await cancel.element().dispatchEvent('cancel')
  await expect(page.locator('#upload-none')).toBeVisible()
  const picker = await choose()
  const count = video ? 1 : 20
  await picker.setFiles(Array.from({ length: count }, (_, i) => ({
    name: video ? 'room.mp4' : 'angle-' + i + '.jpg',
    mimeType: video ? 'video/mp4' : 'image/jpeg', buffer: Buffer.from('test file'),
  })))
  await expect(page.locator('#upload')).toContainText(video ? 'room.mp4' : '20 photos chosen.')
  await expect(page.locator('#upload-send')).toBeEnabled()
  expect(await page.evaluate(() => Reflect.get(window, 'cameraRequests'))).toBe(0)
}

// The local test server need not have a reconstruction model installed.
// Exercise both outcomes explicitly instead of racing its capability reply.
async function reconstruction(page: Page, status: 'ready' | 'missing') {
  await page.route('**/capabilities?versions=0', route => route.fulfill({
    json: { pipelines: [{ id: 'lingbot-map-reconstruct', status }] },
  }))
}

test('PICO Browser keeps media imports available after an AR rejection without reopening the camera', async ({ page }) => {
  await reconstruction(page, 'ready')
  await noRegularCamera(page)
  await openScanner(page, false)
  await expect(page.locator('#home-way-tripod')).toHaveCount(0)
  await page.locator('#cant-start-video').click()
  await importMedia(page, 'video')
})

test('PICO Browser explains a missing reconstruction worker before choosing a video', async ({ page }) => {
  await reconstruction(page, 'missing')
  await noRegularCamera(page)
  await openScanner(page, false)
  await page.locator('#cant-start-video').click()
  await expect(page.locator('#upload-cant-build')).toContainText("can't build rooms from a video yet")
  await expect(page.locator('#upload-choose')).toBeDisabled()
  await expect(page.locator('#upload-film')).toHaveCount(0)
  await expect(page.locator('#upload-gives')).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'cameraRequests'))).toBe(0)
})

for (const [failure, problem] of [['NotReadableError', 'didnt-start'], ['NotAllowedError', 'camera']] as const) {
  test(`PICO headset recovery after ${failure} offers imports and practice without retrying a camera`, async ({ page }) => {
    await noRegularCamera(page)
    await page.addInitScript(failure => {
      Object.defineProperty(navigator, 'xr', { value: {
        isSessionSupported: async () => true,
        requestSession: async () => { throw new DOMException('Session failed', failure) },
      } })
    }, failure)
    await page.goto('/?ar=webxr&onboarding=0')
    await page.locator('#start-ar-btn').click()
    await expect(page.locator('#cant-start')).toHaveAttribute('data-problem', problem)
    await expect(page.locator('#cant-start-tripod')).toHaveCount(0)
    await expect(page.locator('#cant-start-simulation')).toBeVisible()
    await expect(page.locator('#cant-start-photos')).toBeVisible()
    await expect(page.locator('#cant-start-again')).toBeVisible()
    expect(await page.evaluate(() => Reflect.get(window, 'cameraRequests'))).toBe(0)
  })
}

// The tests above name WebXR in the address. At the plain one, a refusal used to open 8th Wall's camera view.
test('PICO Browser at the plain address answers a refused AR question with its own page, not with 8th Wall', async ({ page }) => {
  const said: string[] = []
  page.on('console', message => said.push(message.text()))
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'xr', { value: {
      isSessionSupported: async () => true,
      // What PICO Browser reports after "Never allow".
      requestSession: async () => { throw new DOMException('The specified session configuration is not supported.', 'NotSupportedError') },
    } })
  })
  await page.goto('/?mock=xr8&onboarding=0')
  await page.locator('#start-ar-btn').click()
  await expect(page.locator('#cant-start')).toHaveAttribute('data-problem', 'no-live')
  await expect(page.locator('#cant-start h1')).toHaveText('Live tracking unavailable')
  expect(said.filter(line => line.includes('[xr8-mock] running'))).toEqual([])
})

test('PICO Browser at the plain address downloads no 8th Wall engine', async ({ page }) => {
  const engine: string[] = []
  page.on('request', request => { if (/^\/xr(?:-\w+)?\.js$/.test(new URL(request.url()).pathname)) engine.push(request.url()) })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'xr', { value: {
      isSessionSupported: async () => true,
      requestSession: async () => { throw new DOMException('The specified session configuration is not supported.', 'NotSupportedError') },
    } })
  })
  await page.goto('/?onboarding=0')
  await page.locator('#start-ar-btn').click()
  await expect(page.locator('#cant-start')).toHaveAttribute('data-problem', 'no-live')
  expect(engine).toEqual([])
})

test('webxr.html offers a PICO without WebXR AR no 8th Wall scanner', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'xr', { value: { isSessionSupported: async () => false } })
  })
  await page.goto('/webxr.html?world=studio')
  await expect(page.getByRole('status')).toContainText('did not report WebXR AR')
  await expect(page.locator('#btn-browser-scan')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Try anyway', exact: true })).toHaveAttribute('href', '/?world=studio&ar=webxr')
})

test('an explicit browser attempt uses only the configured origin and the headset entry point', async ({ page }) => {
  await openScanner(page, true, 'https://scan.example')
  const opened = () => page.evaluate(() => (window as Window & { opened?: string[] }).opened)
  expect(await opened()).toEqual([])
  await page.locator('#cant-start-browser').click()
  expect(await opened()).toEqual(['https://scan.example/webxr.html?xrscene=on'])
  await expect(page.locator('#cant-start [role="status"]')).toHaveText('Open this address in PICO Browser: https://scan.example/webxr.html?xrscene=on')
  await expect(page.locator('#cant-start-simulation')).toBeVisible()
})

test('no server on the headset still allows a simulated room without live parameters', async ({ page }) => {
  await openScanner(page, true)
  await expect(page.locator('#cant-start-browser')).toHaveCount(0)
  await expect(page.locator('#cant-start')).toContainText('PICO Browser')
  await page.locator('#cant-start-simulation').click()
  await expect(page.locator('body')).toHaveAttribute('data-sim-ready', /.+/, { timeout: 30_000 })
  const practice = new URL(page.url())
  expect(practice.hash).toBe('')
  expect(practice.searchParams.get('simulation')).toBe('1')
  expect([...practice.searchParams.keys()].filter(key => key !== 'scene')).toEqual(['simulation'])
  await expect(page.locator('#sim-export')).toBeEnabled()
})

test('a headset browser never offers a recursive handoff', async ({ page }) => {
  await openScanner(page, false)
  await expect(page.locator('#cant-start-browser')).toHaveCount(0)
  await expect(page.locator('#cant-start')).not.toContainText('PICO Browser')
  await expect(page.locator('#cant-start-video')).toBeVisible()
})

test('a WebView without AR at boot also offers headset recovery', async ({ page }) => {
  await openScanner(page, true, 'https://scan.example', false)
  await expect(page.locator('#cant-start-browser')).toBeVisible()
})

test('the browser entry offers its own sign-in and keeps headset mode without promising tracking', async ({ page }) => {
  await page.route('**/authenticate/pair/status', route => route.fulfill({ json: { enabled: true } }))
  await page.route('**/authenticate/whoami', route => route.fulfill({ status: 401 }))
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'xr', { value: { isSessionSupported: async () => true } })
  })
  await page.goto('/webxr.html?xrscene=on')
  await expect(page.locator('#xr-account')).toBeVisible()
  await expect(page.locator('#xr-status')).toContainText('check live tracking')
  await expect(page.locator('#btn-start')).toHaveAttribute('href', '/?xrscene=on&ar=webxr')
})

test('headset welcome and guide describe an optional preview without promising photos', async ({ page }) => {
  await page.goto('/?ar=webxr&firstrun=welcome')
  const welcome = page.locator('.fp-welcome')
  await expect(welcome).toContainText('Scan with your headset')
  await expect(welcome).toContainText('Live tracking depends on your headset')
  await expect(welcome).not.toContainText(/phone/i)
  await welcome.getByRole('button', { name: 'No server yet?' }).click()
  await expect(page.locator('.fp-sheet')).toContainText('this headset')
  await page.goto('/?ar=webxr&onboarding=1')
  const step = page.locator('#onboarding-overlay .onboard-step.active')
  await expect(step).toContainText('Tracking may work without camera images')
  await page.locator('#onboard-next-btn').click()
  await expect(step).toContainText('floor')
  await expect(step).toContainText('ceiling')
  await expect(page.locator('#onboarding-overlay')).not.toContainText(/phone/i)
})

test('the headset first-room screen keeps the photo decision and explains tracking-only mode', async ({ page }) => {
  await page.addInitScript(({ key }) => {
    localStorage.setItem(key, 'https://scan.example')
    Object.assign(window, { Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {} } })
  }, { key: SCAN_SERVER_KEY })
  await page.route('https://scan.example/**', route => route.abort())
  await page.goto('/?ar=webxr&firstrun=1')
  const room = page.locator('.fp-first-room')
  await expect(room).not.toContainText(/phone/i)
  await expect(room).toContainText('preview only')
  await expect(room).toContainText('floor')
  await expect(room).toContainText('ceiling')
  await expect(room).toContainText('scan.example')
  await expect(room.getByRole('button', { name: 'Start with photos for 3D' })).toBeVisible()
  await expect(room.getByRole('button', { name: 'Start without them' })).toBeVisible()
})

test.describe('generic Android WebView', () => {
  test.use({ userAgent: 'Mozilla/5.0 (Linux; Android 14; wv) Mobile Safari/537.36 CompanionScan' })

  for (const kind of ['video', 'photos'] as const) {
    test(`WebXR-only APK imports ${kind} through the system picker after sign-in, with no camera`, async ({ page }) => {
      await noRegularCamera(page)
      await page.addInitScript(({ key }) => {
        localStorage.setItem(key, 'https://scan.example')
        Object.assign(window, { Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {} } })
        Object.defineProperty(navigator, 'xr', { value: { isSessionSupported: async () => false } })
      }, { key: SCAN_SERVER_KEY })
      await page.route('https://scan.example/**', route => route.abort())
      await page.route('**/?ar=webxr&firstrun=1', async route => {
        const response = await route.fetch({ maxRetries: 1 })
        const body = (await response.text()).replace('<head>', '<head><meta name="scan-ar-runtime" content="webxr">')
        await route.fulfill({ response, body })
      })
      await page.goto('/?ar=webxr&firstrun=1')
      await page.locator('.fp-first-room').getByRole('button', { name: 'Other ways to scan' }).click()
      await expect(page.locator('#home-pico-options')).toBeVisible()
      await expect(page.locator('#home-way-tripod')).toHaveCount(0)
      await expect(page.locator('#home-tripod-kept')).toBeHidden()
      const way = page.locator('#home-way-' + kind)
      await expect(way).toContainText('Import ' + kind)
      await pressWay(page, kind)
      await importMedia(page, kind)
    })
  }

  test('phone WebXR query still allows Tripod and Film now', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'xr', { value: { isSessionSupported: async () => false } })
    })
    await page.goto('/?ar=webxr&onboarding=0')
    await expect(page.locator('#home-way-tripod')).toBeVisible()
    await pressWay(page, 'video')
    await expect(page.locator('#upload-film')).toBeVisible()
  })

  for (const headset of [false, true]) {
    test(`the WebXR query alone keeps phone guidance, dedicated headset bundle = ${headset}`, async ({ page }) => {
      await page.addInitScript(() => {
        Object.assign(window, { Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: {} } })
      })
      if (headset) {
        await page.route('**/?ar=webxr&firstrun=welcome', async route => {
          const response = await route.fetch({ maxRetries: 1 })
          const body = (await response.text()).replace('<head>', '<head><meta name="scan-ar-runtime" content="webxr">')
          await route.fulfill({ response, body })
        })
      }
      await page.goto('/?ar=webxr&firstrun=welcome')
      const welcome = page.locator('.fp-welcome')
      // An intercepted entry document can still be loading its modules on a busy runner.
      await expect(welcome).toBeVisible({ timeout: 30_000 })
      await expect(welcome).toContainText(headset ? 'Scan with your headset' : 'Walk around a room with your phone.')
      await expect(welcome).not.toContainText(headset ? /phone/i : /headset/i)
      await expect(welcome.getByRole('button', { name: headset ? 'Enter code or scan QR' : 'Scan sign-in QR' })).toBeVisible()
      if (headset) {
        await expect(welcome.getByRole('button', { name: 'Scan sign-in QR' })).toHaveCount(0)
        await expect(welcome.getByRole('link', { name: 'Try a simulated room' })).toBeVisible()
        await welcome.getByRole('button', { name: 'Enter code or scan QR' }).click()
        await expect(page.getByLabel('Scan server address')).toBeVisible()
        await expect(page.getByLabel(/8 letters/)).toBeVisible()
      }
    })
  }
})


// The PICO user agent takes the camera-free path on IWER's world-space session.
// This exercises the browser code with injected planes, independent of headset hardware.
test('PICO preview shows room planes while keeping photo acquisition disabled', async ({ page }) => {
  // Keep this offline save isolated from the dev server.
  await page.route('**/projects', route => route.abort())
  await page.route('**/upload-scan', route => route.abort())
  await page.addInitScript(key => localStorage.setItem(key, 'off'), AUTO_CAPTURE_KEY)
  await page.goto('/?ar=webxr&xrscene=on&mock=webxr&mockscene=room&onboarding=0')
  await expect.poll(() => page.evaluate(() => '__iwerDevice' in window), { timeout: 15_000 }).toBe(true)
  await page.locator('#start-ar-btn').click()
  await expect(page.locator('#camera-hud .fp-coach-line')).toHaveText('Preview only. Camera images unavailable.')
  await expect.poll(() => page.evaluate(() => window.__xrSessionPanel?.state.roomPlanes), { timeout: 15_000 })
    .toBe('Planes · Floor 1 · Walls 4 · Ceiling 1')
  const ui: SessionPanelTestState | undefined = await page.evaluate(() => window.__xrSessionPanel)
  expect(ui?.state.camera).toBe('no-images')
  expect(ui?.state.streaming).toBe(false)
  expect(ui?.buttons.some(b => b.action === 'capture' || b.action === 'toggle-scan')).toBe(false)
  await expect(page.locator('#capture-btn')).toBeHidden()
  await expect(page.locator('#capture-btn')).toBeDisabled()
  await expect(page.locator('#stop-scan-btn')).not.toHaveClass(/is-ready/)

  // A PICO visitor can leave the tag picker, finish tracking and reach the browser's Save room sheet.
  expect(ui?.state.walk?.coach).toBe('Preview only. Camera images unavailable.')
  await expect.poll(() => page.evaluate(() => window.__xrSessionPanel?.buttons.map(b => b.action)))
    .toEqual(['more', 'ask', 'things', 'finish-scan'])
  for (const action of ['more', 'tag-sync', 'tag-back', 'more', 'back', 'things', 'add-tag', 'tag-more', 'pick-0', 'tag-done', 'finish-scan']) {
    await pressButton(page, action, 'controller')
    if (action !== 'finish-scan') {
      await expect.poll(() => page.evaluate(() => window.__xrSessionPanel?.pressed.at(-1))).toBe(action)
      expect(await page.evaluate(() => window.__xrSessionPanel?.buttons.some(b =>
        b.action === 'capture' || b.action === 'toggle-scan'))).toBe(false)
    }
  }
  await expect.poll(() => page.evaluate(() => !!window.__xrSessionPanel)).toBe(false)
  const sheet = finishSheet(page)
  await expect(sheet).toBeVisible()
  await expect(sheet.getByRole('button', { name: 'Save room' })).toBeEnabled()
  await expect(sheet.getByRole('button', { name: 'Keep scanning' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Back to review' }).click()
  await expect(sheet).toBeVisible()

  // The session has ended, but the offline save must still contain the observed room and its GLB.
  await page.evaluate(() => { Object.defineProperty(navigator, 'onLine', { value: false }) })
  await saveFrom(sheet)
  await expect(sheet.locator('.fp-sheet-title')).toHaveText('Saved on this headset', { timeout: 20_000 })
  const saved = await page.evaluate(async module => {
    const { indexedDbOutboxStore } = await import(/* @vite-ignore */ module) as typeof import('../src/capture/scan-outbox-page.ts')
    const store = indexedDbOutboxStore(indexedDB)
    const row = (await store.list()).find(r => !r.autoSaved)
    const body = row && await store.body(row.localId)
    if (!body) return null
    const scene = JSON.parse(body.metadata).sceneGraph
    return { magic: new TextDecoder().decode(body.glb.slice(0, 4)), planes: scene.planes.length, meshes: scene.meshes.length }
  }, '/src/capture/scan-outbox-page.ts')
  expect(saved).toEqual({ magic: 'glTF', planes: 6, meshes: 2 })
})

test('AR that ends while the scan is being saved leaves the save alone, and one that cannot be sent is kept', async ({ page }) => {
  // A missing server or unknown account is saved locally without attempting the upload under test.
  await page.route('**/health', route => route.fulfill({ json: { status: 'ok' } }))
  await page.route('**/authenticate/whoami*', route => route.fulfill({ json: { sub: 'pico-save-fixture' } }))
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route('**/upload-scan', async route => { await held; await route.abort() })
  await page.route('**/projects', route => route.abort())
  await page.addInitScript(key => localStorage.setItem(key, 'off'), AUTO_CAPTURE_KEY)
  await page.goto('/?xrscene=on&mock=webxr&mockscene=room&onboarding=0')
  await expect.poll(() => page.evaluate(() => '__iwerDevice' in window), { timeout: 15_000 }).toBe(true)
  await page.locator('#start-ar-btn').click()
  await expect.poll(() => page.evaluate(() => window.__xrSessionPanel?.state.roomPlanes), { timeout: 15_000 })
    .toBe('Planes · Floor 1 · Walls 4 · Ceiling 1')
  await page.locator('#stop-scan-btn').press('Enter')
  const sheet = finishSheet(page)
  try {
    await Promise.all([
      page.waitForRequest('**/upload-scan', { timeout: 20_000 }),
      sheet.getByRole('button', { name: 'Save room' }).press('Enter'),
    ])
    await page.evaluate(() => window.__iwerDevice!.activeSession!.end())
    await page.waitForTimeout(500)
    await expect(sheet.locator('.fp-sheet-title')).toHaveText('Saving the scan')
  } finally {
    release()
  }
  await expect(sheet.locator('.fp-sheet-title')).toHaveText('Saved on this headset', { timeout: 20_000 })
})

// PICO OS shows the browser window beside AR, so Finish can already be open there when Home or Back ends the session.
// On a Quest, 8th Wall stands behind WebXR.
for (const [headset, open] of [['PICO', false], ['PICO', true], ['Quest', false]] as const) test.describe(headset, () => {
  if (headset === 'Quest') test.use({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Quest 3) OculusBrowser/34.0 Mobile VR' })

  if (headset === 'Quest') test('motion sensors blocked in the browser do not stop a walk the headset tracks itself', async ({ page }) => {
    await page.addInitScript(() => {
      for (const type of ['DeviceMotionEvent', 'DeviceOrientationEvent'] as const) {
        Object.defineProperty(window[type], 'requestPermission', { configurable: true, value: async () => 'denied' })
      }
    })
    await page.goto('/?xrscene=on&mock=webxr&mockscene=room&onboarding=0')
    await expect.poll(() => page.evaluate(() => '__iwerDevice' in window), { timeout: 15_000 }).toBe(true)
    await page.locator('#start-ar-btn').click()
    await expect.poll(() => page.evaluate(() => window.__xrSessionPanel?.state.roomPlanes), { timeout: 15_000 })
      .toBe('Planes · Floor 1 · Walls 4 · Ceiling 1')
  })

  test(`Home or Back brings the scan to its review, Finish already open = ${open}`, async ({ page }) => {
    await page.route('**/projects', route => route.abort())
    await page.addInitScript(key => localStorage.setItem(key, 'off'), AUTO_CAPTURE_KEY)
    await page.goto('/?xrscene=on&mock=webxr&mockscene=room&onboarding=0')
    await expect.poll(() => page.evaluate(() => '__iwerDevice' in window), { timeout: 15_000 }).toBe(true)
    await page.locator('#start-ar-btn').click()
    await expect.poll(() => page.evaluate(() => window.__xrSessionPanel?.state.roomPlanes), { timeout: 15_000 })
      .toBe('Planes · Floor 1 · Walls 4 · Ceiling 1')
    const sheet = finishSheet(page)
    if (open) {
      await page.locator('#stop-scan-btn').press('Enter')
      await sheet.getByLabel('Room name').fill('Den')
      await expect(sheet.getByRole('button', { name: 'Keep scanning' })).toBeVisible()
    }

    await page.evaluate(() => window.__iwerDevice!.activeSession!.end())
    await expect(sheet.locator('.fp-sheet-title')).toHaveText('AR ended. Review your scan.')
    await expect(sheet.getByRole('button', { name: 'Keep scanning' })).toHaveCount(0)
    await expect(sheet.getByRole('button', { name: 'Save room' })).toBeEnabled()
    if (open) await expect(sheet.getByLabel('Room name')).toHaveValue('Den')
    const timer = page.locator('#camera-hud .fp-cam-timer .fp-pill-label')
    // The camera is drawn every 750 ms, so its last drawing can come after the end.
    await page.waitForTimeout(1_000)
    const stopped = await timer.textContent()
    await page.waitForTimeout(2_500)
    expect(await timer.textContent()).toBe(stopped)
  })
})
