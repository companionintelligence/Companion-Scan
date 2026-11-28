/**
 * A trained splat the load budget refuses, in the Spatial Editor (viewer.html).
 *
 * The splat-train manifest says 'ok' and nothing is drawn, so the editor must not say the splat is ready, count it as
 * View content or offer it for download. ./unit/node/wp-splat-load-policy.test.ts covers the policy and the wording;
 * this covers what the editor does with them.
 *
 * The backend is mocked with page.route, so this runs against the Vite dev server alone. Nothing is rendered by
 * Spark: every file here is either refused or answered 404.
 *
 * Run: node scripts/test-box.mjs tests/mock-splat-refused.spec.ts --workers=1 --retries=0
 */
import { test, expect, type Page, type Route } from '@playwright/test'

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

async function expectNotDrawn(page: Page): Promise<void> {
  await expect(page.locator('#splat-download-link')).toHaveAttribute('hidden', '')
  await expect(page.locator('#splat-download-sog-link')).toHaveAttribute('hidden', '')
  await expect(page.locator('#splat-layer-status')).not.toContainText('ready')
  // The View menu reads the scene each time it opens: there is no splat and no mesh in this Place.
  await page.click('#view-menu > summary')
  await expect(page.locator('#view-toggle-mesh')).toBeDisabled()
  await expect(page.locator('#view-reason-splats')).toHaveText('No splat or scanned mesh: this place has neither yet.')
}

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
    await expect(page.locator('#splat-layer-toggle')).not.toBeChecked()
    await expectNotDrawn(page)
    for (const file of [`${BASE}.sog`, `${BASE}.compressed.ply`, `${BASE}.splat.ply`]) {
      expect(asked).not.toContain(file)
    }

    // Not cached: selecting the scan again reads the manifests again, so a smaller file would be picked up.
    const reads = () => asked.filter((file) => file === `${BASE}.splat-finish.manifest.json`).length
    const before = reads()
    await selectScan(page)
    await expect.poll(reads).toBeGreaterThan(before)
  })

  test('over the byte budget with no finish run: gives the estimated size and points to Splat finish', async ({ page }) => {
    await mockPlace(page, { train: { status: 'ok', gaussianCount: 5_000_000, params: { shDegree: 3 } } })
    await openEditorOnScan(page)

    await expect(page.locator('#splat-layer-status')).toContainText('Trained splat not shown — raw .ply: about ')
    await expect(page.locator('#splat-layer-status')).toContainText('over the 1024.0 MB limit on desktops.')
    await expect(page.locator('#splat-layer-stats')).toContainText('Splat finish (compress)')
    await expectNotDrawn(page)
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
    await expectNotDrawn(page)
  })
})
