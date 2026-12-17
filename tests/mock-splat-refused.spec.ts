/**
 * A trained splat the load budget refuses, in the Spatial Editor (viewer.html).
 *
 * The splat-train manifest says 'ok' and nothing is drawn, so the editor must not say the splat is ready, count it as
 * View content or offer it for download, and the rest of the editor must not say there is no splat either.
 * ./unit/node/wp-splat-load-policy.test.ts covers the policy and the wording; this covers what the editor does with
 * them.
 *
 * The backend is mocked with page.route, so this runs against the Vite dev server alone. Nothing is rendered by
 * Spark: every splat file here is either refused or answered 404.
 *
 * Run: node scripts/test-box.mjs tests/mock-splat-refused.spec.ts --workers=1 --retries=0
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { openEditorTab } from './support/editor-page'

const BASE = 'hall-scan'
const SCAN_ID = 'hall-scan'
const GIB = 1024 * 1024 * 1024
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const GEO = { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }
const STAMP = '2026-11-27T10:00:00.000Z'

/** A splat-only scan: its GLB is a 404, so the splat is all there could be to show. */
const WORLD = {
  worldId: 'world-default',
  name: 'Test Place',
  shareSlug: 'default',
  projectId: null,
  originGeoPose: GEO,
  localFrame: { type: 'ENU_Y_UP', origin: GEO, units: 'meters', axes: { x: 'east', y: 'up', z: 'north' } },
  scans: [{
    scanId: SCAN_ID,
    projectId: null,
    sessionId: null,
    filename: `${BASE}.glb`,
    name: 'Hall scan',
    glbUrl: `/scans/${BASE}.glb`,
    geoPose: GEO,
    localToWorld: IDENTITY,
    accuracyM: null,
    geoDistanceM: null,
    capturedAt: null,
    pointCount: null,
    detectionCount: null,
    layerIndex: [],
    status: 'ready',
  }],
  things: [],
  thingObservations: [],
  members: [],
  comments: [],
  jobs: [],
  editPatches: [],
  createdAt: STAMP,
  updatedAt: STAMP,
  shareLinks: {},
}

interface SplatSidecars {
  train: Record<string, unknown>
  /** Absent: the finish job has not run (404). */
  finish?: Record<string, unknown>
  /** A 4D person sequence beside the scan. Its frames are answered 404, which is still a sequence. */
  fourD?: Record<string, unknown>
}

/** Mock the Place and its splat manifests. Returns the `/scans/` filenames the page asked for. */
async function mockPlace(page: Page, sidecars: SplatSidecars): Promise<string[]> {
  const asked: string[] = []
  const json = (route: Route, body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

  await page.route(/\/projects(\?.*)?$/, (route) => json(route, []))
  await page.route(/\/project-locations(\?.*)?$/, (route) => json(route, []))
  await page.route(/\/scans\//, (route) => {
    const file = new URL(route.request().url()).pathname.split('/').pop() ?? ''
    asked.push(file)
    if (file === `${BASE}.splat-train.manifest.json`) return json(route, sidecars.train)
    if (file === `${BASE}.splat-finish.manifest.json` && sidecars.finish) return json(route, sidecars.finish)
    if (file === `${BASE}.4d-capture.manifest.json` && sidecars.fourD) return json(route, sidecars.fourD)
    return route.fulfill({ status: 404, body: 'not in this mock' })
  })
  await page.route(/\/worlds\/default\/jobs(\?.*)?$/, (route) => json(route, []))
  await page.route(/\/worlds\/default\/comments(\?.*)?$/, (route) => json(route, []))
  await page.route(/\/worlds\/default\/patches(\?.*)?$/, (route) => json(route, []))
  await page.route(/\/worlds\/default(\?.*)?$/, (route) => json(route, WORLD))
  return asked
}

async function openEditorOnScan(page: Page): Promise<void> {
  await page.goto('/viewer.html?world=default&mock=editor')
  await page.locator('#viewer-canvas').waitFor({ state: 'visible', timeout: 30_000 })
  await expect(page.locator('#toolbar-scan-count')).toHaveText('1', { timeout: 30_000 })
  await selectScan(page)
}

async function selectScan(page: Page): Promise<void> {
  await page.locator('.scan-item', { hasText: 'Hall scan' }).dispatchEvent('click')
}

const NOTHING_HERE = 'No splat or scanned mesh: this place has neither yet.'
const WITHHELD = 'Nothing to show: a trained splat here was not loaded. See Splat tools under Layers.'

/** The View menu reads the scene each time it opens. This Place has no mesh, so only a drawn splat enables the row. */
async function expectNoViewContent(page: Page, reason: string): Promise<void> {
  // `toggle` fires after the click returns, and the rows still show the last read until it has. The menu's own listener
  // was added first, so by the time this one runs the menu has read the scene again.
  await page.locator('#view-menu').evaluate((menu) => new Promise<void>((read) => {
    menu.addEventListener('toggle', () => read(), { once: true })
    menu.querySelector('summary')!.click()
  }))
  await expect(page.locator('#view-toggle-mesh')).toBeDisabled()
  await expect(page.locator('#view-reason-splats')).toHaveText(reason)
}

async function expectNotDrawn(page: Page, reason: string): Promise<void> {
  await expect(page.locator('#splat-download-link')).toHaveAttribute('hidden', '')
  await expect(page.locator('#splat-download-sog-link')).toHaveAttribute('hidden', '')
  await expect(page.locator('#splat-layer-status')).not.toContainText('ready')
  await expectNoViewContent(page, reason)
}

const scanRow = (page: Page) => page.locator('.scan-item', { hasText: 'Hall scan' }).locator('.scan-status')

const finishOk = (sizes: Record<string, number>) => ({
  status: 'ok',
  sogPath: `${BASE}.sog`,
  compressedPlyPath: `${BASE}.compressed.ply`,
  sizes,
})

test.describe('A trained splat over the load budget', () => {
  // The service worker would answer requests out of reach of page.route.
  test.use({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
  test.setTimeout(120_000)

  test('over the gaussian budget: says it is not shown and why, with no ready claim, View content or download', async ({ page }) => {
    const asked = await mockPlace(page, {
      train: { status: 'ok', gaussianCount: 9_000_000, params: { shDegree: 2 } },
      finish: finishOk({ inputBytes: 2 * GIB, sogBytes: 100_000_000, compressedBytes: 200_000_000 }),
    })
    await openEditorOnScan(page)

    await expect(page.locator('#splat-layer-status')).toHaveText(
      /^Trained splat not shown — \.sog: 9\D000\D000 gaussians, over the 8\D000\D000 limit on desktops\.$/,
    )
    await expect(page.locator('#splat-layer-stats')).toContainText('BRUSH_MAX_SPLATS')
    await expectNotDrawn(page, WITHHELD)
    // The rest of the editor: neither "there is no splat" nor "it is on screen".
    await expect(scanRow(page)).toHaveText('Trained splat only, not shown here. See Splat tools under Layers.')
    await expect(page.locator('#quality-blurb')).toHaveText('Trained Gaussian splat — not shown here. See Splat tools.')
    for (const file of [`${BASE}.sog`, `${BASE}.compressed.ply`, `${BASE}.splat.ply`]) {
      expect(asked).not.toContain(file)
    }

    // "Show trained splat" does not stay ticked over a splat that is not drawn.
    const toggle = page.locator('#splat-layer-toggle')
    await toggle.dispatchEvent('click')
    await expect(toggle).toBeChecked()

    // Not cached: selecting the scan again reads the manifests again, so a smaller file would be picked up.
    const reads = () => asked.filter((file) => file === `${BASE}.splat-finish.manifest.json`).length
    const before = reads()
    await selectScan(page)
    await expect.poll(reads).toBeGreaterThan(before)
    await expect(toggle).not.toBeChecked()
  })

  test('over the byte budget with no finish run: the size, and a way to Splat finish that works', async ({ page }) => {
    await mockPlace(page, { train: { status: 'ok', gaussianCount: 5_000_000, params: { shDegree: 3 } } })
    await openEditorOnScan(page)

    await expect(page.locator('#splat-layer-status')).toContainText('Trained splat not shown — raw .ply: about ')
    await expect(page.locator('#splat-layer-status')).toContainText('over the 1024.0 MB limit on desktops.')
    await expect(page.locator('#splat-layer-stats')).toContainText('open “Advanced queue”')
    await expectNotDrawn(page, WITHHELD)

    // Follow the advice as written.
    await openEditorTab(page, 'world')
    await page.locator('summary', { hasText: 'Advanced queue' }).click()
    await page.locator('#job-type').selectOption({ label: 'Splat finish (compress)' })
    const queued = page.waitForRequest((request) => request.method() === 'POST' && /\/worlds\/default\/jobs/.test(request.url()))
    await page.getByRole('button', { name: 'Queue Job' }).click()
    expect((await queued).postDataJSON()).toMatchObject({ type: 'splat-finish', scanId: SCAN_ID })
  })

  test('a file that fails to load still lists the ones the budget refused', async ({ page }) => {
    await mockPlace(page, {
      train: { status: 'ok', gaussianCount: 200_000, params: { shDegree: 2 } },
      // The compressed PLY is within budget and answers 404; the other two are over it.
      finish: finishOk({ inputBytes: 3 * GIB, sogBytes: 2 * GIB, compressedBytes: 1_000_000 }),
    })
    await openEditorOnScan(page)

    await expect(page.locator('#splat-layer-status')).toContainText('Failed to load trained splat:', { timeout: 30_000 })
    await expect(page.locator('#splat-layer-stats')).toContainText('.sog: 2048.0 MB, over the 1024.0 MB limit on desktops')
    await expect(page.locator('#splat-layer-stats')).toContainText('raw .ply: 3072.0 MB')
    await expectNotDrawn(page, NOTHING_HERE)
  })

  // A skipped run has a layer, which is cached, and nothing in it is loaded.
  test('a training run that was skipped is not View content', async ({ page }) => {
    await mockPlace(page, { train: { status: 'skipped', skippedReason: 'no trainer on this server' } })
    await openEditorOnScan(page)

    await expect(page.locator('#splat-layer-status')).toHaveText('Skipped: no trainer on this server')
    await expectNoViewContent(page, NOTHING_HERE)
  })

  test('beside a 4D sequence, a refused static splat is still reported', async ({ page }) => {
    await mockPlace(page, {
      train: { status: 'ok', gaussianCount: 9_000_000 },
      fourD: { status: 'ok', frameCount: 3, fps: 5 },
    })
    await openEditorOnScan(page)

    await expect(page.locator('#splat-layer-status')).toContainText('4D person ready — 3 frames', { timeout: 30_000 })
    await expect(page.locator('#splat-layer-stats')).toContainText('Trained splat not shown — raw .ply: 9')
  })
})
