/**
 * Map-quality headline tests for the World Scan Editor's Layers tab.
 *
 * Covers the per-scan quality tier badge (Preview → Reconstructed → Photoreal)
 * and the "Improving your scan — …" processing line:
 *   1. computeQualityTier maps artifact presence to the right tier (pure unit).
 *   2. A plain seeded scan (GLB only, no session) reads Preview.
 *   3. The splat-fixture scan (trained-splat manifest present) reads Photoreal.
 *   4. The processing line appears when a quality-relevant job is queued.
 *
 * Seeding: plain scans come through the real upload pipeline (like
 * mock-editor-homes); the Photoreal scan is the synthetic splat fixture from
 * scripts/make-splat-fixture.mjs (valid 3DGS .ply + status:ok train manifest).
 * /scans fetches are forwarded to API_URL so the viewer's manifest reads (and
 * SparkJS's own URL resolution) hit the test server, mirroring mock-splat-train.
 *
 * Run:
 *   npm run test:box -- tests/mock-editor-quality.spec.ts   # its own servers, homes and fixture
 * or against servers of your own:
 *   npm run gen:test-data                 # once, for the plain homes
 *   npm run test:splat:make-fixture       # once, for the Photoreal fixture
 *   API_URL=http://localhost:8000 VITE_URL=http://localhost:5173 \
 *     npx playwright test --project=chromium-mock mock-editor-quality
 */
import { test, expect } from '@playwright/test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pipelineScreenshot } from './support/pipeline-screenshot'
import { splatFixtureServed } from './support/splat-specs'
import { openEditorTab, openScanPanel } from './support/editor-page'

const SCAN_BASE = 'splat-fixture'
const HOMES_DIR = join(process.cwd(), 'test-data', 'homes')

const API_URL = process.env['API_URL'] ?? ''
const apiPath = (p: string): string => (API_URL ? `${API_URL}${p}` : p)

let fixtureReady = false
const homesAvailable = existsSync(join(HOMES_DIR, 'index.json'))

// Forward in-page /scans + /sessions fetches to the API server so the viewer's
// manifest reads resolve against the seeded corpus.
async function routeArtifacts(page: import('@playwright/test').Page): Promise<void> {
  if (!API_URL) return
  await page.route('**/scans/**', async (route) => {
    const url = new URL(route.request().url())
    const res = await fetch(`${API_URL}${url.pathname}${url.search}`)
    const buf = Buffer.from(await res.arrayBuffer())
    await route.fulfill({ status: res.status, body: buf, headers: Object.fromEntries(res.headers.entries()) })
  })
  await page.route('**/sessions/**', async (route) => {
    const url = new URL(route.request().url())
    const res = await fetch(`${API_URL}${url.pathname}${url.search}`)
    const buf = Buffer.from(await res.arrayBuffer())
    await route.fulfill({ status: res.status, body: buf, headers: Object.fromEntries(res.headers.entries()) })
  })
}

test.describe('map-quality headline', () => {
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(120_000)

  test.beforeAll(async ({ request }) => {
    fixtureReady = await splatFixtureServed(`${SCAN_BASE}.splat-train.manifest.json`)
    if (!homesAvailable) return
    const index = JSON.parse(readFileSync(join(HOMES_DIR, 'index.json'), 'utf8')) as
      Array<{ file: string; meta: string }>
    for (const entry of index.slice(0, 2)) {
      const resp = await request.post(apiPath('/upload-scan'), {
        multipart: {
          file: {
            name: entry.file,
            mimeType: 'model/gltf-binary',
            buffer: readFileSync(join(HOMES_DIR, entry.file)),
          },
          metadata: readFileSync(join(HOMES_DIR, entry.meta), 'utf8'),
        },
      })
      expect(resp.ok(), `seed upload ${entry.file}`).toBeTruthy()
    }
  })

  // ── Pure tier mapping (no browser state) ──────────────────────────────────
  test('computeQualityTier maps artifacts to the right tier', async ({ page }) => {
    await page.goto('/viewer.html?world=default')
    const result = await page.evaluate(async () => {
      // @ts-expect-error browser-runtime specifier, resolved by Vite in the page — not resolvable by tsc
      const mod = await import('/src/viewer/quality-tier.ts') as
        typeof import('../src/viewer/quality-tier')
      return {
        preview: mod.computeQualityTier({ reconstructedOk: false, splatOk: false }),
        reconstructed: mod.computeQualityTier({ reconstructedOk: true, splatOk: false }),
        photoreal: mod.computeQualityTier({ reconstructedOk: true, splatOk: true }),
        // splat wins even if reconstruction step was skipped
        photorealNoRecon: mod.computeQualityTier({ reconstructedOk: false, splatOk: true }),
        train: mod.jobProcessingLabel('splat-train'),
        recon: mod.jobProcessingLabel('lingbot-map-reconstruct'),
        detect: mod.jobProcessingLabel('splat-detect'),
      }
    })
    expect(result.preview.tier).toBe('preview')
    expect(result.preview.nextStep).toContain('Reconstructed')
    expect(result.reconstructed.tier).toBe('reconstructed')
    expect(result.reconstructed.nextStep).toContain('Photoreal')
    expect(result.photoreal.tier).toBe('photoreal')
    expect(result.photoreal.nextStep).toBeNull()
    expect(result.photorealNoRecon.tier).toBe('photoreal')
    expect(result.train).toBe('training splat')
    expect(result.recon).toBe('reconstructing')
    expect(result.detect).toBe('detecting objects')
  })

  test('a plain scan reads Preview', async ({ page }) => {
    test.skip(!homesAvailable, 'test-data missing — run: npm run gen:test-data')
    page.on('pageerror', (err) => console.error('[page]', err))
    await routeArtifacts(page)
    await page.goto('/viewer.html?world=default')
    // A Ready chip exists as soon as geometry loads, even with the Scans list closed.
    await expect(page.locator('.scan-status', { hasText: /Ready/ }).first())
      .toBeAttached({ timeout: 60_000 })

    // Pick a plain (non-fixture) scan in the list, then read the badge under Advanced on its page.
    await openEditorTab(page, 'scans')
    const plain = page.locator('.scan-item', { hasText: 'Studio Apartment' }).first()
    await plain.click()
    await openScanPanel(page)
    const current = page.locator('#quality-stepper .quality-step.current .quality-step-label')
    await expect(current).toHaveText('Preview', { timeout: 15_000 })
    await expect(page.locator('#quality-next')).toContainText('Reconstructed')
    await page.locator('#quality-next').scrollIntoViewIfNeeded()
    await expect(page.locator('#quality-stepper .quality-step.current')).toBeInViewport()
    await pipelineScreenshot(page, 'splat-train', 'editor-quality-preview.png')
  })

  test('a trained fixture with ten passing held-out views reads Photoreal', async ({ page }) => {
    test.skip(!fixtureReady, 'fixture missing — run: npm run test:splat:make-fixture, or run this through scripts/test-box.mjs')
    test.skip(!API_URL, 'API_URL required to route fixture artifacts')
    page.on('pageerror', (err) => console.error('[page]', err))
    await routeArtifacts(page)
    await page.route('**/scans/*splat-fixture.splat-train.manifest.json*', async route => {
      const url = new URL(route.request().url())
      const scan = await (await fetch(API_URL + url.pathname)).json() as Record<string, unknown>
      await route.fulfill({ json: { ...scan, frameCount: 80, quality: { status: 'ready', degenerate: false },
        holdout: { heldOutFrames: 10, trainingFrames: 70, every: 8, computedBy: 'server', psnr: 25, ssim: 0.9, colourCorrected: false } } })
    })
    await page.goto('/viewer.html?world=default')

    await openEditorTab(page, 'scans')
    const fixture = page.locator('.scan-item', { hasText: 'splat-fixture' }).first()
    await expect(fixture).toBeVisible({ timeout: 30_000 })
    await fixture.click()
    await openScanPanel(page)
    const current = page.locator('#quality-stepper .quality-step.current .quality-step-label')
    await expect(current).toHaveText('Photoreal', { timeout: 20_000 })
    // Photoreal is the top tier — no next-step nudge.
    await expect(page.locator('#quality-next')).toBeHidden()
    await page.locator('#quality-stepper').scrollIntoViewIfNeeded()
    await expect(page.locator('#quality-stepper .quality-step.current')).toBeInViewport()
    await pipelineScreenshot(page, 'splat-train', 'editor-quality-photoreal.png')
  })

  test('the processing line appears when a quality job is queued', async ({ page }) => {
    test.skip(!fixtureReady, 'fixture missing — run: npm run test:splat:make-fixture, or run this through scripts/test-box.mjs')
    test.skip(!API_URL, 'API_URL required to route fixture artifacts')
    page.on('pageerror', (err) => console.error('[page]', err))
    await routeArtifacts(page)
    // ?mock=editor: window.__quality exists only in a dev build opened with it (src/viewer/viewer.ts).
    await page.goto('/viewer.html?world=default&mock=editor')

    await openEditorTab(page, 'scans')
    const fixture = page.locator('.scan-item', { hasText: 'splat-fixture' }).first()
    await expect(fixture).toBeVisible({ timeout: 30_000 })
    await fixture.click()
    await openScanPanel(page)
    await expect(page.locator('#quality-stepper .quality-step.current')).toBeVisible({ timeout: 20_000 })

    // Inject a queued job for the selected scan and re-render the world panel;
    // the processing line reads world.jobs, so this exercises the real path
    // without waiting on a GPU trainer. A missing hook fails here, by name, rather
    // than leaving the assertion below to time out.
    const injected = await page.evaluate(() => {
      const w = window as unknown as {
        __quality?: { injectJob: (type: string, scanId: string | null) => void }
      }
      if (!w.__quality) return false
      w.__quality.injectJob('splat-train', null)
      return true
    })
    expect(injected, 'window.__quality is installed (dev build, ?mock=editor)').toBe(true)
    await expect(page.locator('#quality-processing')).toBeVisible({ timeout: 10_000 })
    await expect(page.locator('#quality-processing-text')).toContainText('training splat')
    await page.locator('#quality-processing').scrollIntoViewIfNeeded()
    await expect(page.locator('#quality-stepper .quality-step.current')).toBeInViewport()
    await pipelineScreenshot(page, 'splat-train', 'editor-quality-processing.png')
  })
})
