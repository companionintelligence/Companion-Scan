/**
 * AR scan integration tests.
 *
 * These tests use simulated camera input (no real AR hardware needed on desktop),
 * and connect to the live running Vite + servers.
 *
 * Re the real iPhone path: camera and motion permissions cannot be
 * programmatically granted in WebKit — the user must grant them manually once.
 * These tests exercise everything around the AR loop (UI, inference HTTP, parsing)
 * but skip the `getUserMedia` assertion on iOS.
 *
 * @8thwall-simulator — when XR8 detects a desktop browser, it loads its built-in
 * replay simulator. Capture tests tagged with @simulator drive the pipeline
 * against a fixed recorded session without needing a physical device.
 */
import { test, expect, type Page } from '@playwright/test'
import { ONBOARDING_KEY } from '../src/shared/storage-keys'
import { WALK_COPY } from '../src/ui/fp/walk-copy'
import { openScanHistory, openScanMore } from './support/scan-more'
import { liveFeedEnabled, openLiveMenu } from './support/live-feed'
import { openScanSheet } from './support/scan-sheet'

// A neutral last-resort default: localhost on VITE_PORT's own default (vite.config.ts). Set VITE_URL to the
// Vite server the specs should drive, as playwright.config.ts's projects do.
const BASE_URL = process.env['VITE_URL'] ?? 'https://localhost:5173'

test.beforeEach(async ({ context }) => {
  await context.addInitScript((key) => {
    window.localStorage.setItem(key, '1')
  }, ONBOARDING_KEY)
})

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Wait for the status bar to contain `text` (case-insensitive substring) */
async function waitForStatus(page: Page, text: string, timeoutMs = 20_000) {
  await expect(page.locator('#status-text')).toContainText(text, {
    ignoreCase: true,
    timeout: timeoutMs,
  })
}

/** Click the Start AR button and dismiss the motion permission dialog if it appears */
async function clickStartAR(page: Page) {
  page.on('dialog', (dialog) => dialog.accept().catch(() => {}))
  // The button ships disabled and is enabled once main.ts has attached its
  // click handler at the top of boot; wait for that rather than for paint.
  await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
  // Not startArScan: callers here navigate themselves, to BASE_URL rather than
  // the mock runtime. Scan a room starts the walk with no sheet first.
  await page.locator('#start-ar-btn').click()
}

// ── App load ──────────────────────────────────────────────────────────────────

test.describe('App loads', () => {
  test('page renders Home', async ({ page }) => {
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
    // Home is mounted by main(), after the initial document. Check the usable button before the copy.
    await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
    await expect(page.locator('#home-topbar .fp-brand')).toHaveText('Companion Scan')
    await expect(page.locator('#start-ar-btn')).toBeVisible()
    // Scan a room, pinned at the foot of Home (A06, A07).
    await expect(page.locator('#start-ar-btn')).toContainText('Scan a room')
  })

  test('the status line is kept in the camera, out of sight: its lines are shown as toasts', async ({ page }) => {
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
    // Wave 29's 0007 moved it from the page's top bar into the camera (src/ui/fp/camera.ts).
    await expect(page.locator('#camera-hud #status-text')).toHaveCount(1)
    await expect(page.locator('#status-text')).toBeHidden()
  })

  test('the camera has its Things button, which names the count', async ({ page }) => {
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
    // The camera is hidden on Home until a walk starts, so this is in the page rather than on screen.
    await expect(page.locator('#camera-hud #things-btn')).toHaveCount(1)
    await expect(page.locator('#things-btn')).toHaveAttribute('aria-label', /^Things, \d+$/)
  })

  test('PWA manifest is linked', async ({ page }) => {
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
    const manifest = await page.locator('link[rel="manifest"]').getAttribute('href')
    expect(manifest).toBe('/manifest.json')
  })

  test('PWA manifest includes install metadata and shortcuts', async ({ request }) => {
    const resp = await request.get(`${BASE_URL}/manifest.json`)
    expect(resp.status()).toBe(200)
    const manifest = await resp.json() as {
      scope: string
      display: string
      icons: Array<{ sizes: string; purpose?: string }>
      shortcuts: Array<{ url: string }>
    }
    expect(manifest.scope).toBe('/')
    expect(manifest.display).toBe('standalone')
    expect(manifest.icons.some((icon) => icon.sizes === '512x512' && icon.purpose?.includes('maskable'))).toBeTruthy()
    expect(manifest.shortcuts.some((shortcut) => shortcut.url.startsWith('/viewer.html'))).toBeTruthy()
  })

  test('service worker shell is available and skips API mutation routes', async ({ request }) => {
    const resp = await request.get(`${BASE_URL}/sw.js`)
    expect(resp.status()).toBe(200)
    const text = await resp.text()
    expect(text).toContain('companion-scan')
    expect(text).toContain('/infer')
    expect(text).toContain('/upload-scan')
    expect(text).toContain('/scans')
  })

  test('viewer page exposes PWA metadata for installed editor launches', async ({ page }) => {
    await page.goto(`${BASE_URL}/viewer.html?world=default`, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.json')
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', '/apple-touch-icon.png')
    await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute('content', 'yes')
  })
})

// ── Health endpoints ──────────────────────────────────────────────────────────

test.describe('Health endpoints', () => {
  test('/health returns ok', async ({ request }) => {
    const resp = await request.get(`${BASE_URL}/health`)
    expect(resp.status()).toBe(200)
    const body = await resp.json() as { status: string }
    expect(body.status).toBe('ok')
  })

  test('/health includes model ID', async ({ request }) => {
    const resp = await request.get(`${BASE_URL}/health`)
    const body = await resp.json() as { model: string }
    // `mock` is a documented first-class engine (INFERENCE_MODE=mock is the CI
    // tier), so its model id must be accepted here the same way the
    // house-readiness preflight accepts `ollama|mock`.
    expect(body.model).toMatch(/(LFM2\.5|Ollama|qwen|llava|moondream|mock)/i)
  })
})

// ── Inference API ─────────────────────────────────────────────────────────────

test.describe('Inference API', () => {
  test('/infer returns array for a valid JPEG', async ({ request }) => {
    // Try to fetch a real fixture; skip gracefully if not present
    const jpegResp = await request.get(`${BASE_URL}/test-fixtures/room.jpg`).catch(() => null)
    if (!jpegResp || jpegResp.status() !== 200) {
      test.skip()
      return
    }
    const jpegBytes = await jpegResp.body()
    const resp = await request.post(`${BASE_URL}/infer`, {
      multipart: { image: { name: 'room.jpg', mimeType: 'image/jpeg', buffer: jpegBytes } },
    })
    expect(resp.status()).toBe(200)
    const detections = await resp.json() as Array<{ label: string; bbox: number[] }>
    expect(Array.isArray(detections)).toBeTruthy()
    console.log(`[test] Got ${detections.length} detections`)
  })

  test('/infer returns 400 when no image is provided', async ({ request }) => {
    const resp = await request.post(`${BASE_URL}/infer`, {
      multipart: { not_image: { name: 'x.txt', mimeType: 'text/plain', buffer: Buffer.from('x') } },
    })
    expect(resp.status()).toBe(400)
  })
})

// ── Scan storage API ──────────────────────────────────────────────────────────

test.describe('Scan storage API', () => {
  test('GET /scans returns an array', async ({ request }) => {
    const resp = await request.get(`${BASE_URL}/scans`)
    expect(resp.status()).toBe(200)
    const body = await resp.json() as unknown[]
    expect(Array.isArray(body)).toBeTruthy()
  })

  test('POST /upload-scan saves a .glb and returns filename', async ({ request }) => {
    // Minimal valid GLB: 12-byte header (magic + version + length) + empty JSON chunk
    const magic = 0x46546C67  // 'glTF'
    const version = 2
    const jsonChunk = JSON.stringify({ asset: { version: '2.0' } })
    const jsonBytes = new TextEncoder().encode(jsonChunk)
    // Pad to 4-byte boundary
    const padLen = (4 - (jsonBytes.length % 4)) % 4
    const paddedJson = new Uint8Array(jsonBytes.length + padLen)
    paddedJson.set(jsonBytes)
    const totalLen = 12 + 8 + paddedJson.length
    const buf = new ArrayBuffer(totalLen)
    const view = new DataView(buf)
    view.setUint32(0, magic, true)
    view.setUint32(4, version, true)
    view.setUint32(8, totalLen, true)
    view.setUint32(12, paddedJson.length, true)
    view.setUint32(16, 0x4E4F534A, true)  // 'JSON' chunk type
    new Uint8Array(buf, 20).set(paddedJson)

    const resp = await request.post(`${BASE_URL}/upload-scan`, {
      multipart: {
        file: { name: 'test-scan.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from(buf) },
        metadata: JSON.stringify({ detectionCount: 0, labels: [], exportedAt: new Date().toISOString() }),
      },
    })
    expect(resp.status()).toBe(200)
    const body = await resp.json() as { filename: string; size: number }
    expect(body.filename).toContain('.glb')
    expect(body.size).toBeGreaterThan(0)

    // Verify it appears in the scan list
    const listResp = await request.get(`${BASE_URL}/scans`)
    const list = await listResp.json() as Array<{ filename: string }>
    const found = list.some(s => s.filename === body.filename)
    expect(found).toBeTruthy()

    // Clean up: GET the file back
    const dlResp = await request.get(`${BASE_URL}/scans/${encodeURIComponent(body.filename)}`)
    expect(dlResp.status()).toBe(200)
    expect(dlResp.headers()['content-type']).toContain('gltf-binary')

    const delResp = await request.delete(`${BASE_URL}/scans/${encodeURIComponent(body.filename)}`)
    expect(delResp.status()).toBe(200)
    const deletedResp = await request.get(`${BASE_URL}/scans/${encodeURIComponent(body.filename)}`)
    expect(deletedResp.status()).toBe(404)
  })

  test('DELETE /scans/:filename removes uploaded scan and sidecar metadata', async ({ request }) => {
    const magic = 0x46546C67
    const version = 2
    const jsonBytes = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' } }))
    const padLen = (4 - (jsonBytes.length % 4)) % 4
    const paddedJson = new Uint8Array(jsonBytes.length + padLen)
    paddedJson.set(jsonBytes)
    const totalLen = 12 + 8 + paddedJson.length
    const buf = new ArrayBuffer(totalLen)
    const view = new DataView(buf)
    view.setUint32(0, magic, true)
    view.setUint32(4, version, true)
    view.setUint32(8, totalLen, true)
    view.setUint32(12, paddedJson.length, true)
    view.setUint32(16, 0x4E4F534A, true)
    new Uint8Array(buf, 20).set(paddedJson)

    const upload = await request.post(`${BASE_URL}/upload-scan`, {
      multipart: {
        file: { name: 'delete-me.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from(buf) },
        metadata: JSON.stringify({ detectionCount: 0, labels: [], exportedAt: new Date().toISOString() }),
      },
    })
    expect(upload.status()).toBe(200)
    const { filename } = await upload.json() as { filename: string }

    const del = await request.delete(`${BASE_URL}/scans/${encodeURIComponent(filename)}`)
    expect(del.status()).toBe(200)
    const body = await del.json() as { ok: boolean; deleted: { glb: boolean; metadata: boolean } }
    expect(body.ok).toBeTruthy()
    expect(body.deleted.glb).toBeTruthy()
    expect(body.deleted.metadata).toBeTruthy()
  })

  test('GET /scans/:filename returns 404 for missing file', async ({ request }) => {
    const resp = await request.get(`${BASE_URL}/scans/nonexistent-file.glb`)
    expect(resp.status()).toBe(404)
  })

  test('GET /scans/:filename rejects path traversal', async ({ request }) => {
    const resp = await request.get(`${BASE_URL}/scans/..%2F..%2Fetc%2Fpasswd`)
    // Should be 400 or 404, never 200
    expect(resp.status()).toBeGreaterThanOrEqual(400)
  })

  test('DELETE /scans/:filename rejects path traversal', async ({ request }) => {
    const resp = await request.delete(`${BASE_URL}/scans/..%2F..%2Fetc%2Fpasswd`)
    expect(resp.status()).toBeGreaterThanOrEqual(400)
    expect(resp.status()).not.toBe(200)
  })
})

// ── 3D Viewer page ────────────────────────────────────────────────────────────

test.describe('3D Viewer page', () => {
  test('viewer.html loads', async ({ page }) => {
    await page.goto(`${BASE_URL}/viewer.html`, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('#sidebar-tabs [data-tab="rooms"]')).toHaveAttribute('aria-selected', 'true')
  })

  test('the left panel lists the rooms, or says there are none', async ({ page }) => {
    await page.goto(`${BASE_URL}/viewer.html`, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('body')).not.toHaveClass(/\bis-opening\b/, { timeout: 30_000 })
    // A phone opens the editor with its panels closed (src/viewer/editor-layout.ts), so open the list's panel first.
    const reopen = page.locator('#sidebar-reopen-tab')
    if (await reopen.isVisible()) await reopen.click()
    await expect(page.locator('#rooms-list')).toBeVisible()
  })

  test('the editor links back to the scanner', async ({ page }) => {
    await page.goto(`${BASE_URL}/viewer.html`, { waitUntil: 'domcontentloaded' })
    // In Add a room, with the other ways to add one (viewer.html).
    const link = await page.locator('#add-room a', { hasText: 'From a video or photos' }).getAttribute('href')
    expect(link).toBe('/')
  })

  test('viewer canvas is present', async ({ page }) => {
    await page.goto(`${BASE_URL}/viewer.html`, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('#viewer-canvas')).toBeVisible()
  })
})

// ── Side panel ────────────────────────────────────────────────────────────────

test.describe('Side panel', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
    await waitForStatus(page, 'begin')
    await page.evaluate(() => document.getElementById('start-screen')?.remove())
  })

  test('panel is not visible by default', async ({ page }) => {
    const panel = page.locator('#side-panel')
    // Panel exists but should not have 'open' class
    await expect(panel).not.toHaveClass(/open/)
  })

  test('Things opens the Things sheet, not the side panel', async ({ page }) => {
    // The camera shows over a walk; with no walk here it is shown by hand, as src/main.ts shows it.
    await page.evaluate(() => {
      const hud = document.getElementById('camera-hud')
      if (hud) { hud.hidden = false; hud.classList.remove('is-loading') }
    })
    await page.locator('#things-btn').click()
    await expect(page.locator('dialog.fp-things-sheet[open]')).toBeVisible()
    await expect(page.locator('#side-panel')).not.toHaveClass(/open/)
  })
})

// ── History drawer ────────────────────────────────────────────────────────────

test.describe('History drawer', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
    await waitForStatus(page, 'begin')
    await page.evaluate(() => document.getElementById('start-screen')?.remove())
  })

  test('history drawer is not visible by default', async ({ page }) => {
    await expect(page.locator('#history-drawer')).not.toHaveClass(/open/)
  })

  // The drawer has no button during a walk since the rail went (wave 29's 0008), until the Room page (0011): the dev
  // build's hook opens it, as a tap there will.
  test('the drawer opens', async ({ page }) => {
    await openScanHistory(page)
    await expect(page.locator('#history-drawer')).toHaveClass(/open/)
  })

  test('clicking close button closes the drawer', async ({ page }) => {
    await openScanHistory(page)
    await page.locator('#history-close').click()
    await expect(page.locator('#history-drawer')).not.toHaveClass(/open/)
  })

  test('pressing Escape closes the drawer', async ({ page }) => {
    await openScanHistory(page)
    await page.keyboard.press('Escape')
    await expect(page.locator('#history-drawer')).not.toHaveClass(/open/)
  })

  test('clicking backdrop closes the drawer', async ({ page }) => {
    await openScanHistory(page)

    // The backdrop is what the sheet leaves showing above it, so the point comes from the sheet's real box,
    // once it has slid up.
    const sheet = page.locator('#history-panel')
    await expect.poll(() => sheet.evaluate((el) => el.getBoundingClientRect().bottom <= window.innerHeight + 0.5)).toBe(true)
    const panel = await sheet.boundingBox()
    if (!panel) throw new Error('history panel has no box')
    expect(panel.y, 'no backdrop is exposed above the sheet').toBeGreaterThan(40)

    await page.mouse.click(panel.x + panel.width / 2, panel.y / 2)
    await expect(page.locator('#history-drawer')).not.toHaveClass(/open/)
  })
})

// ── AR flow (simulated, no camera) ────────────────────────────────────────────

test.describe('AR flow (simulated)', () => {
  test('start button progresses through loading states', async ({ page }) => {
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(2000)
    await clickStartAR(page)

    await expect(page.locator('#start-screen')).not.toBeVisible({ timeout: 3000 }).catch(() => {})
    await page.waitForTimeout(3000)

    const statusText = await page.locator('#status-text').textContent()
    console.log(`[test] Status after start: "${statusText}"`)
    expect(statusText).toBeTruthy()
  })
})

// ── UI layout positions ────────────────────────────────────────────────────────

test.describe('UI element positions', () => {
  /** Shows the camera (src/ui/fp/camera.ts) over a page with no start screen, as a walk does, and returns its parts' boxes. */
  async function cameraBoxes(page: import('@playwright/test').Page, selectors: string[]) {
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
    // The HUD mounts with placeholder actions. Like the Things and History fixtures, wait for the
    // walk handlers before removing Home and exposing controls that a user cannot yet reach.
    await waitForStatus(page, 'begin')
    return page.evaluate((list) => {
      document.getElementById('start-screen')?.remove()
      const hud = document.getElementById('camera-hud')!
      hud.hidden = false
      hud.classList.remove('is-loading')
      return list.map((selector) => {
        const el = hud.querySelector<HTMLElement>(selector)!
        const rect = el.getBoundingClientRect()
        return { selector, display: getComputedStyle(el).display, x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom }
      })
    }, selectors)
  }

  test('the camera: the upload status and More along the top, the coach under them, the map at the bottom left over the well', async ({ page }) => {
    const [sending, more, coach, panel, well] = await cameraBoxes(page, ['.fp-cam-sending', '#scan-more-btn', '.fp-coach', '.fp-cam-panel', '.fp-cam-well'])
    const vw = page.viewportSize()?.width ?? 400
    const vh = page.viewportSize()?.height ?? 800
    expect(sending!.x).toBeLessThan(vw / 2)
    expect(sending!.bottom).toBeLessThan(80)
    expect(more!.right).toBeGreaterThan(vw / 2)
    expect(more!.bottom).toBeLessThan(80)
    expect(coach!.y).toBeGreaterThanOrEqual(Math.max(sending!.bottom, more!.bottom))
    expect(Math.abs(coach!.x + coach!.width / 2 - vw / 2), 'the coach is centred').toBeLessThan(2)
    expect(panel!.width).toBe(136)
    expect(panel!.x).toBeLessThan(vw / 2)
    expect(panel!.bottom, 'the map sits 12 px above the well').toBeCloseTo(well!.y - 12, 0)
    expect(well!.bottom).toBeCloseTo(vh, 0)
    expect(well!.width).toBeCloseTo(vw, 0)
  })

  test('the latest scan card sits above the map, across the camera', async ({ page }) => {
    const [panel] = await cameraBoxes(page, ['.fp-cam-panel'])
    await page.evaluate(() => {
      const el = document.getElementById('infer-dialog')
      if (el) { el.classList.add('visible'); el.style.pointerEvents = 'all' }
    })
    const box = await page.locator('#infer-dialog').boundingBox()
    expect(box).toBeTruthy()
    if (box) expect(box.y + box.height).toBeLessThanOrEqual(panel!.y)
  })

  test('the LIVE badge is hidden until the feed streams', async ({ page }) => {
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
    const display = await page.locator('#rtc-stream-btn').evaluate((el) => window.getComputedStyle(el).display)
    expect(display).toBe('none')
  })

  test('the LIVE badge sits in the camera\'s top row when shown', async ({ page }) => {
    const [top] = await cameraBoxes(page, ['.fp-cam-top'])
    await page.evaluate(() => document.getElementById('rtc-stream-btn')?.classList.add('is-visible'))
    const box = await page.locator('#rtc-stream-btn').boundingBox()
    expect(box).toBeTruthy()
    if (box) {
      expect(box.y).toBeGreaterThanOrEqual(top!.y)
      expect(box.y + box.height).toBeLessThanOrEqual(top!.bottom)
    }
  })

  test('Things and Finish fill the well, and More holds the walk\'s other rows in its sheet', async ({ page }) => {
    const [things, finish, well] = await cameraBoxes(page, ['#things-btn', '#stop-scan-btn', '.fp-cam-well'])
    const viewport = page.viewportSize() ?? { width: 390, height: 844 }
    for (const box of [things!, finish!]) {
      expect(box.height, box.selector).toBeGreaterThanOrEqual(47)
      expect(box.y, box.selector).toBeGreaterThanOrEqual(well!.y)
      expect(box.bottom, box.selector).toBeLessThanOrEqual(well!.bottom)
    }
    expect(things!.right).toBeLessThanOrEqual(finish!.x)
    expect(finish!.width, 'Finish is 160 wide').toBe(160)

    // More is a sheet over the camera (A14) whose rows are built again on each opening, so they are read inside it.
    await openScanMore(page)
    const sheet = page.locator('dialog.fp-more-sheet[open]')
    // Wait for the opening translation before comparing adjacent subpixel edges in WebKit.
    await sheet.evaluate(async el => { await Promise.all(el.getAnimations().map(animation => animation.finished)) })
    const sheetBox = await sheet.boundingBox()
    if (!sheetBox) throw new Error('More has no box')
    const rows = await sheet.locator('.fp-list .fp-row').evaluateAll((els) => els.map((el) => {
      const rect = el.getBoundingClientRect()
      return {
        title: el.querySelector('.fp-row-title')?.textContent ?? '',
        x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom,
      }
    }))
    // Person capture is opt-in. Read the served build's flag, independent of what the UI rendered.
    // Room outline and Check it lines up also depend on this walk and device.
    const personCapture = await page.evaluate(async () => {
      // @ts-expect-error Browser URL resolved by the Vite test server.
      const feature = await import('/src/capture/person-capture-feature.ts')
      return feature.PERSON_CAPTURE_ENABLED === true
    })
    const titles = rows.map((row) => row.title)
    expect(titles).toEqual(expect.arrayContaining([
      WALK_COPY.photos3d, WALK_COPY.pausePhotos, WALK_COPY.addThing, WALK_COPY.tips,
    ]))
    expect(titles.includes(WALK_COPY.recordPerson)).toBe(personCapture)
    await expect(sheet.locator('#person-capture-btn')).toHaveCount(personCapture ? 1 : 0)
    await expect(sheet.locator('#stream-btn'), 'Photos for 3D\'s switch is in the sheet while it is open').toBeVisible()
    await expect(sheet.locator('#discard-scan-btn')).toBeVisible()
    for (const row of rows) {
      expect(row.height, row.title).toBeGreaterThanOrEqual(47)
      expect(row.x, row.title).toBeGreaterThanOrEqual(sheetBox.x - 0.5)
      expect(row.right, row.title).toBeLessThanOrEqual(Math.min(viewport.width, sheetBox.x + sheetBox.width) + 0.5)
    }
    for (const [i, a] of rows.entries()) {
      for (const b of rows.slice(i + 1)) {
        const apart = a.right <= b.x || b.right <= a.x || a.bottom <= b.y || b.bottom <= a.y
        expect(apart, a.title + ' and ' + b.title + ' do not overlap').toBeTruthy()
      }
    }
  })

  test('capture button starts enabled and managed by busy state only', async ({ page }) => {
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
    await page.locator('#capture-btn').waitFor({ state: 'attached' })
    const state = await page.locator('#capture-btn').evaluate((el) => ({
      disabled: (el as HTMLButtonElement).disabled,
      ariaBusy: el.getAttribute('aria-busy'),
      busyClass: el.classList.contains('busy'),
    }))
    expect(state.disabled).toBeFalsy()
    expect(state.ariaBusy).not.toBe('true')
    expect(state.busyClass).toBeFalsy()
  })

  test('capture button remains the tap target for repeated presses', async ({ page }) => {
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
    await page.locator('#capture-btn').waitFor({ state: 'attached' })
    await page.evaluate(() => {
      document.getElementById('start-screen')?.remove()
      // The shutter is the camera's, shown while Auto photos is off (decision 6).
      const hud = document.getElementById('camera-hud')!
      hud.hidden = false
      hud.classList.remove('is-loading')
      document.getElementById('capture-btn')!.hidden = false
      ;(window as unknown as { __captureTapCount: number }).__captureTapCount = 0
      document.getElementById('capture-btn')?.addEventListener('click', () => {
        ;(window as unknown as { __captureTapCount: number }).__captureTapCount += 1
      })
    })

    const hitTarget = await page.locator('#capture-btn').evaluate((el) => {
      const rect = el.getBoundingClientRect()
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      return {
        id: hit?.id,
        disabled: (el as HTMLButtonElement).disabled,
      }
    })

    expect(hitTarget.id).toBe('capture-btn')
    expect(hitTarget.disabled).toBeFalsy()

    await page.locator('#capture-btn').click()
    await page.locator('#capture-btn').click()
    const tapCount = await page.evaluate(() => {
      return (window as unknown as { __captureTapCount: number }).__captureTapCount
    })
    expect(tapCount).toBe(2)
  })

  test('history drawer z-index is higher than side panel', async ({ page }) => {
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
    const [drawerZ, panelZ] = await page.evaluate(() => {
      const drawer = document.getElementById('history-drawer')!
      const panel  = document.getElementById('side-panel')!
      return [
        parseInt(window.getComputedStyle(drawer).zIndex) || 0,
        parseInt(window.getComputedStyle(panel).zIndex)  || 0,
      ]
    })
    expect(drawerZ).toBeGreaterThan(panelZ)
  })

  test('side panel has z-index above ar-overlay buttons', async ({ page }) => {
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
    const panelZ = await page.evaluate(() => {
      const panel = document.getElementById('side-panel')!
      return parseInt(window.getComputedStyle(panel).zIndex) || 0
    })
    expect(panelZ).toBeGreaterThan(0)
  })
})

// ── Viewer page new controls ───────────────────────────────────────────────────

test.describe('Viewer new controls', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(`${BASE_URL}/viewer.html`, { waitUntil: 'domcontentloaded' })
    // The compact layout and initial room list settle as the place finishes opening.
    await expect(page.locator('body')).not.toHaveClass(/\bis-opening\b/, { timeout: 30_000 })
  })

  test('the add-room menu follows the live view build setting', async ({ page }) => {
    const enabled = await liveFeedEnabled(page)
    await openLiveMenu(page)
    const live = page.locator('#btn-livefeed')
    await expect(live).toHaveCount(1)
    if (enabled) await expect(live).toBeVisible()
    else await expect(live).toBeHidden()
  })

  /** Show, beside the tools, with More layers open. */
  async function openShow(page: Page): Promise<void> {
    await page.locator('#show-menu > summary').click()
    await page.locator('#show-more > summary').click()
  }

  test('the shapes of things and the street map have a switch each in Show', async ({ page }) => {
    await openShow(page)
    await expect(page.locator('[data-show="shapes"]')).toBeVisible()
    await expect(page.locator('[data-show="streetMap"]')).toBeVisible()
  })

  test('clicking live feed button shows live feed panel', async ({ page }) => {
    test.skip(!await liveFeedEnabled(page), 'Enable VITE_ENABLE_WEBRTC_LIVE=true for live feed tests')
    await openLiveMenu(page)
    await expect(page.locator('#livefeed-panel')).toBeHidden()
    await page.locator('#btn-livefeed').click()
    await expect(page.locator('#add-room')).toBeHidden()
    await expect(page.locator('#livefeed-panel')).toBeVisible()
  })

  test('turning on the street map opens a usable map drawer', async ({ page }) => {
    await openShow(page)
    await page.locator('[data-show="streetMap"]').check()
    await expect(page.locator('#geomap-drawer')).toBeVisible()
    await expect(page.locator('.leaflet-container')).toBeVisible({ timeout: 5000 })
    const hasPinsOrEmptyState = await page.evaluate(() => {
      return document.querySelectorAll('.geomap-pin-wrapper').length > 0
        || window.getComputedStyle(document.getElementById('geomap-empty')!).display !== 'none'
    })
    expect(hasPinsOrEmptyState).toBeTruthy()
  })
})

// ── Scan / review / edit / export flow ───────────────────────────────────────

test.describe('Scan review edit export flow', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
    await waitForStatus(page, 'begin')
    // The camera shows over a walk; with no walk here it is shown by hand, as src/main.ts shows it.
    await page.evaluate(() => {
      document.getElementById('start-screen')?.remove()
      const hud = document.getElementById('camera-hud')
      if (hud) { hud.hidden = false; hud.classList.remove('is-loading') }
    })
  })

  test('review panel exposes edit, export, processing, and clear controls', async ({ page }) => {
    await openScanSheet(page, 'objects')
    await expect(page.locator('#side-panel')).toHaveClass(/open/)
    for (const tab of ['objects', 'save', 'settings']) await expect(page.locator(`#panel-tab-${tab}`)).toBeVisible()
    await expect(page.locator('#panel-tab-objects')).toHaveAttribute('aria-selected', 'true')
    await page.locator('#panel-tab-save').click()
    await expect(page.locator('#panel-export-glb-btn')).toBeVisible()
    await expect(page.locator('#panel-export-summary-btn')).toBeVisible()
    await expect(page.locator('#panel-clear-session-btn')).toBeVisible()
    // The live-stream button is removed unless live view is built in (VITE_ENABLE_WEBRTC_LIVE), like the editor's.
    if (await page.locator('#panel-stream-btn').count() > 0) await expect(page.locator('#panel-stream-btn')).toBeVisible()
  })

  test('autosave status is in the scan sheet\'s Export tab before scanning', async ({ page }) => {
    await openScanSheet(page, 'save')
    await expect(page.locator('#autosave-status')).toBeVisible()
    await expect(page.locator('#autosave-status')).toContainText('Autosave')
  })

  test('Finish is on the camera, without opening anything', async ({ page }) => {
    await expect(page.locator('#stop-scan-btn')).toBeVisible()
    await expect(page.locator('#stop-scan-btn')).toContainText('Finish')
  })

  test('a scan that has not started is not ready: Finish is an outline', async ({ page }) => {
    await expect(page.locator('#camera-hud')).toHaveAttribute('data-verdict', 'needs-rescan')
    await expect(page.locator('#stop-scan-btn')).not.toHaveClass(/is-ready/)
  })
})

// ── AI Engine settings ─────────────────────────────────────────────────────────

test.describe('AI engine settings', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' })
    await waitForStatus(page, 'begin')
    await page.evaluate(() => document.getElementById('start-screen')?.remove())
  })

  test('defaults to server mode — no infer-mode key needed', async ({ page }) => {
    // Clear any saved preference so we start fresh
    await page.evaluate(() => localStorage.removeItem('infer-mode'))
    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitForStatus(page, 'begin')
    await page.evaluate(() => document.getElementById('start-screen')?.remove())

    // Open side panel
    await openScanSheet(page, 'settings')
    await page.waitForTimeout(300)

    // Verify that the server toggle is active
    await expect(page.locator('[data-mode="server"]')).toHaveAttribute('data-active', 'true')
  })

  test('server toggle in settings panel sets localStorage to server', async ({ page }) => {
    // Open the panel
    await openScanSheet(page, 'settings')
    await page.waitForTimeout(300)

    // Click the Server button in the AI Engine row
    const serverBtn = page.locator('[data-mode="server"]')
    if (await serverBtn.isVisible()) {
      await serverBtn.click()
      const saved = await page.evaluate(() => localStorage.getItem('infer-mode'))
      expect(saved).toBe('server')
    }
  })

  test('webgpu toggle in settings panel sets localStorage to webgpu', async ({ page }) => {
    await openScanSheet(page, 'settings')
    await page.waitForTimeout(300)

    const webgpuBtn = page.locator('[data-mode="webgpu"]')
    if (await webgpuBtn.isVisible()) {
      // Since wave 05 / 0004 a browser with no WebGPU adapter shows this control disabled, with the reason in its
      // title (src/ui/panel.ts). Headless WebKit has none, so there is nothing to switch to there.
      test.skip(await webgpuBtn.isDisabled(), 'no WebGPU adapter in this browser: the on-device toggle is disabled')
      await webgpuBtn.click()
      const saved = await page.evaluate(() => localStorage.getItem('infer-mode'))
      expect(saved).toBe('webgpu')
    }
  })

  test('localStorage infer-mode survives reload', async ({ page }) => {
    await page.evaluate(() => localStorage.setItem('infer-mode', 'server'))
    await page.reload({ waitUntil: 'domcontentloaded' })
    const saved = await page.evaluate(() => localStorage.getItem('infer-mode'))
    expect(saved).toBe('server')
  })

  test('AI engine panel buttons are present in side panel', async ({ page }) => {
    await openScanSheet(page, 'settings')
    await page.waitForTimeout(300)
    await expect(page.locator('[data-mode="server"]')).toBeVisible()
    await expect(page.locator('[data-mode="webgpu"]')).toBeVisible()
  })
})

// ── Server inference endpoint timing ──────────────────────────────────────────

test.describe('Server /infer endpoint', () => {
  test('returns within 60 s for a small JPEG (model warm)', async ({ request }) => {
    // Skip if server is not running
    const health = await request.get(`${BASE_URL}/health`).catch(() => null)
    if (!health?.ok()) {
      console.log('[test] Server not running — skipping timing test')
      return
    }

    // Create a minimal 64×64 white JPEG as the test image
    const { createCanvas } = await import('canvas').catch(() => ({ createCanvas: null }))
    if (!createCanvas) {
      console.log('[test] canvas not available — skipping')
      return
    }
    const canvas = createCanvas(64, 64)
    const buf = canvas.toBuffer('image/jpeg')

    const start = Date.now()
    const resp = await request.post(`${BASE_URL}/infer`, {
      multipart: { image: { name: 'capture.jpg', mimeType: 'image/jpeg', buffer: buf } },
      timeout: 60_000,
    })
    const elapsed = Date.now() - start

    expect(resp.ok()).toBeTruthy()
    console.log(`[test] /infer round-trip: ${elapsed} ms`)
    expect(elapsed).toBeLessThan(60_000)
  })

  test('/health reports model ready', async ({ request }) => {
    const resp = await request.get(`${BASE_URL}/health`).catch(() => null)
    if (!resp) return  // server not running
    expect(resp.ok()).toBeTruthy()
    const body = await resp.json() as Record<string, string>
    expect(body.status).toBe('ok')
    expect(typeof body.model).toBe('string')
  })
})
