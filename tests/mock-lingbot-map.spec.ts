/**
 * LingBot-Map UI + server-processing integration test.
 *
 * What this covers end-to-end:
 *   1. Server serves the lingbot-map.{ply,poses,manifest} artifacts the
 *      worker writes — gated allowlist, correct mime types, 404 on bad names.
 *   2. The world job pipeline queues `lingbot-map-reconstruct`.
 *   3. The viewer loads the fixture session, renders the point cloud overlay
 *      under the selected scan, and toggles visibility via the checkboxes.
 *
 * scripts/make-lingbot-fixture.mjs builds a session from a reference clip
 * or the test box's synthetic keyframes. The real Python
 * worker needs torch+the LingBot-Map checkpoint and can't run in CI, so the
 * fixture's PLY+poses+manifest are synthesised — the data path remains the
 * same one the real worker produces.
 *
 * Run:
 *   npm run test:box -- tests/mock-lingbot-map.spec.ts
 * or with the reference clip on your own test servers:
 *   npm run test:lingbot:fetch-video      # one-time
 *   npm run test:lingbot:make-fixture     # one-time (re-run after edits)
 *   API_URL=http://localhost:8000 VITE_URL=http://localhost:5173 \
 *     npx playwright test --project=chromium-mock mock-lingbot-map
 */
import { test, expect } from '@playwright/test'
import { mockTinyPlace, openTinyPlace, tinyPlaceLoaded } from './support/tiny-place'
import { pipelineScreenshot } from './support/pipeline-screenshot'
import { openScanPanel } from './support/editor-page'

const SESSION_ID = 'sess-fixture-lingbot'

/**
 * The chromium-mock Playwright project sets baseURL to the Vite dev server
 * (so the viewer can fetch its source modules), but artifact endpoints live
 * on the API server. When API_URL is set, hit it directly so the test doesn't
 * depend on Vite's hardcoded :8000 proxy.
 */
const API_URL = process.env['API_URL'] ?? ''
const apiPath = (p: string): string => (API_URL ? `${API_URL}${p}` : p)

const manifestPath = apiPath(`/sessions/${SESSION_ID}/lingbot-map.manifest.json`)

test.describe('LingBot-Map server processing + viewer overlay', () => {
  test.use({ serviceWorkers: 'block' })
  // The test API may serve an isolated scans directory. Ask it which fixtures it has.
  test.beforeAll(async ({ request }) => {
    const manifest = await request.get(manifestPath)
    test.skip(manifest.status() === 404, 'Fixture missing — run: npm run test:lingbot:fetch-video && npm run test:lingbot:make-fixture')
    expect(manifest.ok(), 'the fixture manifest can be read').toBeTruthy()
  })
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(120_000)

  test('server serves all three LingBot-Map artifacts', async ({ request }) => {
    const manifest = await request.get(manifestPath)
    expect(manifest.ok(), 'manifest 200').toBeTruthy()
    expect(manifest.headers()['content-type']).toContain('application/json')
    const body = await manifest.json() as { status: string; pointCount?: number }
    expect(body.status).toBe('ok')
    expect(body.pointCount ?? 0).toBeGreaterThan(0)

    const poses = await request.get(apiPath(`/sessions/${SESSION_ID}/lingbot-map.poses.json`))
    expect(poses.ok(), 'poses 200').toBeTruthy()
    const posesBody = await poses.json() as { frames: unknown[] }
    expect(posesBody.frames.length).toBeGreaterThan(0)

    const ply = await request.get(apiPath(`/sessions/${SESSION_ID}/lingbot-map.point-cloud.ply`))
    expect(ply.ok(), 'ply 200').toBeTruthy()
    const bytes = await ply.body()
    expect(new TextDecoder().decode(bytes.subarray(0, 3))).toBe('ply')
  })

  test('artifact route rejects unknown files', async ({ request }) => {
    const bad = await request.get(apiPath(`/sessions/${SESSION_ID}/lingbot-map.evil.json`))
    expect(bad.status()).toBe(400)
    const traversal = await request.get(apiPath(`/sessions/${SESSION_ID}/../../main.ts`))
    expect([400, 404]).toContain(traversal.status())
  })

  test('the server queues a lingbot-map-reconstruct job', async ({ request }) => {
    const resp = await request.post(apiPath('/worlds/default/jobs'), {
      // No scan keeps the job from replacing a fixture's artifacts: it is queued and fails by name. A scan id no world
      // holds is refused with a 404 before anything is queued (tests/unit/server/job_request_bounds.test.ts).
      data: { type: 'lingbot-map-reconstruct' },
    })
    expect(resp.status()).toBe(202)
    expect(await resp.json()).toMatchObject({ type: 'lingbot-map-reconstruct', status: 'queued' })
  })

  test('viewer shows LingBot-Map panel and toggle controls', async ({ page }) => {
    page.on('pageerror', (err) => console.error('[page]', err))
    await mockTinyPlace(page, [{ id: 'fixture-scan', name: 'Test room', capturedAt: '2026-12-01T00:00:00.000Z' }])
    await openTinyPlace(page, 1)
    await tinyPlaceLoaded(page)
    await openScanPanel(page)
    await page.locator('#lingbot-map-section summary').click()
    await expect(page.locator('#lingbot-map-points-toggle')).toBeVisible()
    await expect(page.locator('#lingbot-map-path-toggle')).toBeVisible()
    await pipelineScreenshot(page, 'lingbot-map', 'viewer-lingbot-panel.png')
  })

  test('PLY parser handles the fixture artifact', async ({ request }) => {
    // Parse the served PLY in Node — proves the binary format is correct and
    // the served bytes round-trip back to the synthetic point count.
    const ply = await request.get(apiPath(`/sessions/${SESSION_ID}/lingbot-map.point-cloud.ply`))
    expect(ply.ok()).toBeTruthy()
    const bytes = new Uint8Array(await ply.body())
    const { parseLingBotMapPLY } = await import('../src/shared/lingbot_map_ply.ts')
    const parsed = parseLingBotMapPLY(bytes)
    expect(parsed.count).toBeGreaterThan(1000)
    expect(parsed.xyz.length).toBe(parsed.count * 3)
    expect(parsed.rgb?.length).toBe(parsed.count * 3)
  })

  test('reconstruct option appears in the processing-queue dropdown', async ({ page }) => {
    await mockTinyPlace(page, [{ id: 'fixture-scan', name: 'Test room', capturedAt: '2026-12-01T00:00:00.000Z' }])
    await openTinyPlace(page, 1)
    await tinyPlaceLoaded(page)
    await openScanPanel(page)
    await page.locator('#queue-section > summary').click()
    const select = page.locator('#job-type')
    await expect(select).toBeVisible()
    const options = await select.locator('option').allTextContents()
    expect(options.some((o) => o.toLowerCase().includes('lingbot'))).toBeTruthy()
    await pipelineScreenshot(page, 'lingbot-map', 'viewer-job-dropdown.png')

    // Select the LingBot-Map option so the dropdown rendering reflects it in
    // the closed state, then re-screenshot. This is the picture that goes
    // into the docs walkthrough.
    await select.selectOption('lingbot-map-reconstruct')
    await pipelineScreenshot(page, 'lingbot-map', 'viewer-job-dropdown-selected.png')
  })

  test('overlay loads under selected scan when artifacts are present', async ({ page }) => {
    // The tiny scan's session id matches the served fixture. Let the viewer load its
    // reconstruction and draw the result, including the two real visibility controls.
    await mockTinyPlace(page, [{ id: 'fixture-scan', sessionId: SESSION_ID, name: 'Test room', capturedAt: '2026-12-01T00:00:00.000Z' }])
    await page.route(`**/sessions/${SESSION_ID}/lingbot-map.*`, async route => {
      if (!API_URL) return route.continue()
      const url = new URL(route.request().url())
      const response = await page.request.get(apiPath(url.pathname + url.search))
      await route.fulfill({ response })
    })
    await openTinyPlace(page, 1)
    await tinyPlaceLoaded(page)
    await openScanPanel(page)
    await page.locator('#lingbot-map-section summary').click()
    await expect(page.locator('#lingbot-map-status')).toHaveText(
      /^Reconstruction ready .+ [1-9][\d,. ]* points, [1-9][\d,. ]* poses\.$/, { timeout: 20_000 })
    await page.locator('#lingbot-map-points-toggle').check()
    await page.locator('#lingbot-map-path-toggle').check()
    await pipelineScreenshot(page, 'lingbot-map', 'viewer-lingbot-panel-loaded.png')
  })
})
