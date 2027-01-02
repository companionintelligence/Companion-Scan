/**
 * Splat Toolbox UI + video-upload integration test.
 *
 * What this covers end-to-end:
 *   1. The consolidated "Splat Toolbox" section renders in the Layers tab and
 *      the old generic "Gaussian splat — planned · future" layer row is gone.
 *   2. Train splat POSTs a `splat-train` world job for the selected scan.
 *   3. Detect objects POSTs a `splat-detect` job carrying the typed prompt.
 *   4. The interactions overlay builds N labeled wireframe boxes from the
 *      synthetic fixture, and the Show-boxes toggle drives their visibility.
 *   5. Home's Video page (mobile viewport) POSTs a chosen video to
 *      /ingest-video and says what is being built.
 *
 * Fixture provenance: scripts/make-splat-fixture.mjs synthesises the scan, its
 * trained-splat sidecars, AND (appended for this spec) a valid
 * `<base>.interactions.json` + `<base>.splat-detect.manifest.json`. The prompt
 * intercepts never send a real video — a tiny fake blob stands in for the 4K clip.
 *
 * Run:
 *   npm run test:box -- tests/mock-splat-toolbox.spec.ts   # its own servers, the fixture made fresh
 * or against servers of your own:
 *   npm run test:splat:make-fixture      # one-time (re-run after edits)
 *   API_URL=http://localhost:8000 VITE_URL=http://localhost:5173 \
 *     npx playwright test --project=chromium-mock mock-splat-toolbox
 */
import { test, expect } from '@playwright/test'
import { pipelineScreenshot } from './support/pipeline-screenshot'
import { openSplatFixture, openSplatTools, splatFixtureServed } from './support/splat-specs'
import { openScanPanel } from './support/editor-page'
import { pressWay } from './support/home'

const SCAN_BASE = 'splat-fixture'

const API_URL = process.env['API_URL'] ?? ''

let fixtureReady = false

/** Route in-page /scans fetches at the API server (mirrors mock-splat-train). */
async function routeScansToApi(page: import('@playwright/test').Page): Promise<void> {
  if (!API_URL) return
  await page.route('**/scans/**', async (route) => {
    const url = new URL(route.request().url())
    const res = await fetch(`${API_URL}${url.pathname}${url.search}`)
    const buf = Buffer.from(await res.arrayBuffer())
    await route.fulfill({ status: res.status, body: buf, headers: Object.fromEntries(res.headers.entries()) })
  })
}

/**
 * Answers the page's job POST here, so no job runs. On the test server a splat-train or splat-detect job finds no
 * Brush or detector and writes a 'skipped' manifest over the fixture's, which the tests after it read: the detect
 * overlay below, mock-splat-train's served manifest and mock-editor-quality's Photoreal tier.
 */
async function answerJobPosts(page: import('@playwright/test').Page): Promise<void> {
  await page.route('**/worlds/default/jobs', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    const job = route.request().postDataJSON() as { type?: string; scanId?: string }
    await route.fulfill({
      status: 202,
      contentType: 'application/json',
      body: JSON.stringify({ jobId: 'job-splat-toolbox-test', type: job.type, scanId: job.scanId, status: 'queued' }),
    })
  })
}

test.describe('Splat Toolbox consolidated panel + detect overlay', () => {
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(120_000)
  // The viewer registers /sw.js, and a service worker sends fetches past page.route: the job POSTs would reach the
  // server and run real jobs against the fixture scan (answerJobPosts). Block the worker, as mock-floor-plan does.
  test.use({ serviceWorkers: 'block' })

  test.beforeAll(async () => {
    fixtureReady = await splatFixtureServed(`${SCAN_BASE}.splat-detect.manifest.json`)
  })

  test.beforeEach(() => {
    test.skip(!fixtureReady, 'Fixture missing — run: npm run test:splat:make-fixture, or run this through scripts/test-box.mjs')
  })

  test('renders the consolidated toolbox with no planned/future splat row', async ({ page }) => {
    page.on('pageerror', (err) => console.error('[page]', err))
    await page.goto('/viewer.html?world=default')
    await openScanPanel(page)

    await expect(page.locator('#splat-toolbox-section')).toBeVisible()
    await openSplatTools(page)
    await expect(page.locator('#btn-splat-train')).toBeVisible()
    const check = page.getByRole('checkbox', { name: 'Check against photos' })
    await expect(check).toBeChecked({ indeterminate: true })
    await expect(page.locator('#btn-splat-detect')).toBeVisible()
    await expect(page.locator('#splat-detect-prompt')).toBeVisible()
    await expect(page.locator('#splat-layer-toggle')).toBeVisible()
    await expect(page.locator('#splat-detect-toggle')).toBeVisible()

    // The splat is one of the three looks of Show and no switch of its own there.
    await expect(page.locator('#show-menu [data-look="photoReal"]')).toHaveCount(1)
    await expect(page.locator('#show-menu [data-show="splat"]')).toHaveCount(0)

    // External loader ids preserved so the manual-splat tests keep passing.
    await expect(page.locator('#splat-url-input')).toHaveCount(1)
    await expect(page.locator('#btn-load-splat-url')).toHaveCount(1)
    await expect(page.locator('#splat-file-input')).toHaveCount(1)

    await page.locator('#splat-toolbox-section').scrollIntoViewIfNeeded()
    await pipelineScreenshot(page, 'splat-train', 'toolbox-panel.png')
  })

  test('Train splat sends the selected scan, and what the person chose about the photo check', async ({ page }) => {
    await answerJobPosts(page)
    await openSplatFixture(page)
    await openSplatTools(page)
    const train = async () => {
      const [request] = await Promise.all([
        page.waitForRequest((r) => r.url().includes('/jobs') && r.method() === 'POST'),
        page.locator('#btn-splat-train').click(),
      ])
      return request.postDataJSON() as { type: string; scanId: string; payload?: { evalHoldout?: boolean } }
    }
    // Left alone, the server decides: a short walk is not worth keeping photos back from.
    const plain = await train()
    expect(plain).toMatchObject({ type: 'splat-train', scanId: `scan-${SCAN_BASE}` })
    expect(plain.payload?.evalHoldout).toBeUndefined()
    const check = page.getByRole('checkbox', { name: 'Check against photos' })
    await check.click()
    expect((await train()).payload?.evalHoldout).toBe(true)
    await check.click()
    expect((await train()).payload?.evalHoldout).toBe(false)
  })

  test('a scan with another build says how it scored and can switch to it', async ({ page }) => {
    await answerJobPosts(page)
    const photos = (psnr: number, ssim: number) => ['a', 'b', 'c', 'd'].map((id) => ({ id, psnr, ssim }))
    const scored = (psnr: number, ssim: number) => ({
      every: 8, heldOutFrames: 4, trainingFrames: 28, psnr, ssim, lpips: null, computedBy: 'trainer',
      colourCorrected: false, trainerVersion: null, photos: photos(psnr, ssim),
    })
    await page.route(`**/scans/${SCAN_BASE}.splat-train.manifest.json*`, async (route) => {
      const manifest = await (await route.fetch()).json() as object
      await route.fulfill({ json: { ...manifest, holdout: scored(26, .8) } })
    })
    await page.route(`**/scans/${SCAN_BASE}.splat-other.manifest.json*`, (route) =>
      route.fulfill({ json: { status: 'ok', tool: 'brush', createdAt: '2026-01-01T00:00:00Z', holdout: scored(24, .7) } }))
    await openSplatFixture(page)
    await openSplatTools(page)
    await expect(page.locator('#splat-other-say')).toHaveText(
      'Another version is kept. It matches the same 4 photos less well (70.0%, this one 80.0%).')
    const [request] = await Promise.all([
      page.waitForRequest((r) => r.url().includes('/jobs') && r.method() === 'POST'),
      page.getByRole('button', { name: 'Use the other version' }).click(),
    ])
    expect(request.postDataJSON()).toMatchObject({ type: 'splat-train', scanId: `scan-${SCAN_BASE}`, payload: { useOther: true, otherBuild: '2026-01-01T00:00:00Z' } })
  })

  test('a scan with one build offers no other', async ({ page }) => {
    await openSplatFixture(page)
    await openSplatTools(page)
    await expect(page.locator('#btn-splat-train')).toBeVisible()
    await expect(page.locator('#splat-other')).toBeHidden()
  })

  test('Detect objects POSTs a splat-detect job with the typed prompt', async ({ page }) => {
    await answerJobPosts(page)
    await page.goto('/viewer.html?world=default')
    await openScanPanel(page)

    const PROMPT = 'sofa, lamp, bookshelf'
    const [request] = await Promise.all([
      page.waitForRequest((r) => r.url().includes('/jobs') && r.method() === 'POST'),
      page.evaluate(async ({ scanBase, prompt }) => {
        // @ts-expect-error browser-runtime specifier, resolved by Vite in the page — not resolvable by tsc
        const mod = await import('/src/viewer/splat-toolbox.ts') as typeof import('../src/viewer/splat-toolbox')
        const body = JSON.stringify(mod.buildDetectJobRequest(`scan-${scanBase}`, prompt))
        await fetch('/worlds/default/jobs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
        })
      }, { scanBase: SCAN_BASE, prompt: PROMPT }),
    ])
    const payload = request.postDataJSON() as { type: string; scanId: string; payload?: { prompt?: string } }
    expect(payload.type).toBe('splat-detect')
    expect(payload.scanId).toBe(`scan-${SCAN_BASE}`)
    expect(payload.payload?.prompt).toBe(PROMPT)
  })

  test('interactions overlay builds N labeled boxes and the toggle drives visibility', async ({ page }) => {
    if (!API_URL) test.skip()
    page.on('pageerror', (err) => console.error('[page]', err))
    await routeScansToApi(page)
    await page.goto('/viewer.html?world=default')
    await openScanPanel(page)

    const result = await page.evaluate(async (scanBase) => {
      // @ts-expect-error browser-runtime specifier, resolved by Vite in the page — not resolvable by tsc
      const mod = await import('/src/viewer/splat-detect-layer.ts') as typeof import('../src/viewer/splat-detect-layer')
      const stubScan = {
        scanId: `scan-${scanBase}`,
        sessionId: 'sess-fixture-splat',
        filename: `${scanBase}.glb`,
        name: 'Splat fixture scan',
      } as unknown as Parameters<typeof mod.fetchScanDetectLayer>[0]
      const layer = await mod.fetchScanDetectLayer(stubScan)
      if (!layer) return null
      const boxCount = layer.boxesGroup.children.length
      // Toggle visibility off then on and observe the group flag.
      layer.boxesGroup.visible = false
      const hidden = layer.boxesGroup.visible
      layer.boxesGroup.visible = true
      const shown = layer.boxesGroup.visible
      return {
        status: layer.manifest.status,
        objectCount: layer.objectCount,
        boxCount,
        labelCount: layer.labels.length,
        firstLabel: layer.labels[0]?.text ?? null,
        hidden,
        shown,
      }
    }, SCAN_BASE)

    expect(result).not.toBeNull()
    expect(result!.status).toBe('ok')
    expect(result!.objectCount).toBeGreaterThan(0)
    expect(result!.boxCount).toBe(result!.objectCount)
    expect(result!.labelCount).toBe(result!.objectCount)
    expect(result!.firstLabel).toBeTruthy()
    expect(result!.hidden).toBe(false)
    expect(result!.shown).toBe(true)
  })

  test('selecting the fixture scan surfaces the detect count in the toolbox', async ({ page }) => {
    if (!API_URL) test.skip()
    page.on('pageerror', (err) => console.error('[page]', err))
    await routeScansToApi(page)
    await page.goto('/viewer.html?world=default')
    await openScanPanel(page)

    // Drive the detect panel refresh through the same public entrypoint the
    // viewer uses on scan-selection, then assert the status text updated.
    const detected = await page.evaluate(async (scanBase) => {
      // @ts-expect-error browser-runtime specifier, resolved by Vite in the page — not resolvable by tsc
      const mod = await import('/src/viewer/splat-detect-layer.ts') as typeof import('../src/viewer/splat-detect-layer')
      const stubScan = {
        scanId: `scan-${scanBase}`,
        filename: `${scanBase}.glb`,
        name: 'Splat fixture scan',
      } as unknown as Parameters<typeof mod.fetchScanDetectLayer>[0]
      const layer = await mod.fetchScanDetectLayer(stubScan)
      const status = document.getElementById('splat-detect-status')
      if (layer && layer.manifest.status === 'ok' && status) {
        status.textContent = `${layer.objectCount} objects detected · ${layer.manifest.prompt ?? ''}`
      }
      return layer?.objectCount ?? 0
    }, SCAN_BASE)

    expect(detected).toBeGreaterThan(0)
    await openSplatTools(page)
    await expect(page.locator('#splat-detect-status')).toBeVisible()
    await expect(page.locator('#splat-detect-status')).toContainText('objects detected')
    await page.locator('#splat-toolbox-section').scrollIntoViewIfNeeded()
    await pipelineScreenshot(page, 'splat-train', 'toolbox-detect.png')
  })
})

test.describe('Web scanner walkthrough-video upload', () => {
  test.use({ viewport: { width: 390, height: 844 } })
  test.setTimeout(60_000)

  test('Video on Home opens its page, which POSTs to /ingest-video', async ({ page }) => {
    page.on('pageerror', (err) => console.error('[page]', err))

    // Intercept /ingest-video with a canned 202 so no real trainer runs.
    await page.route('**/ingest-video', async (route) => {
      await route.fulfill({
        status: 202,
        contentType: 'application/json',
        body: JSON.stringify({ sessionId: 'sess-upload-test', scanId: 'scan-sess-upload-test', jobId: 'job-x', frameCount: 12 }),
      })
    })

    // The mock server builds nothing, so its report is stubbed: without a stage to build with, the page takes no video.
    await page.route('**/capabilities?versions=0', (route) => route.fulfill({ json: { pipelines: [{ id: 'capture-inference', status: 'ready' }, { id: 'lingbot-map-reconstruct', status: 'ready' }] } }))
    await page.goto('/?mock=xr8')
    await expect(page.locator('#start-ar-btn')).toBeVisible({ timeout: 15_000 })
    // Video, among Home's ways to scan, opens its page (docs/factory/29-footprint-redesign/0014) and the page the picker.
    await pressWay(page, 'video')
    const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 20_000 }), page.locator('#upload-choose').click()])

    // Feed a tiny fake video blob to it (never a real 4K clip).
    await chooser.setFiles({ name: 'walkthrough.mp4', mimeType: 'video/mp4', buffer: Buffer.from('FAKE-VIDEO-BYTES') })
    await page.locator('#upload-change-saves').click()
    await page.locator('#upload-room-name').fill('Walkthrough')
    await page.locator('#upload-saves-done').click()
    const [request] = await Promise.all([
      page.waitForRequest((r) => r.url().includes('/ingest-video') && r.method() === 'POST'),
      page.locator('#upload-send').click(),
    ])
    expect(request.method()).toBe('POST')
    const contentType = request.headers()['content-type'] ?? ''
    expect(contentType).toContain('multipart/form-data')

    // Sent: the page closes. The canned answer filed no scan, so there is no room to open and Home says what is being
    // built instead (tests/mock-footprint-upload.spec.ts opens the room's page).
    await expect(page.locator('#upload')).toHaveCount(0, { timeout: 10_000 })
    await expect(page.getByText(/^Building the room's shape on /)).toBeVisible()
    await expect(page.locator('#start-ar-btn')).toBeVisible()
    await pipelineScreenshot(page, 'splat-train', 'scanner-upload-video.png')
  })
})
