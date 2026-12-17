/**
 * A person who opens a Place by a share link, with sign-in on and no session of their own, sees a scan's trained splat and its
 * floor plan as well as its 3D model: the editor asks the Place for each file (GET /worlds/:slug/scans/..., server/world/place_scan_files.ts)
 * once `/scans/...` has refused it, and `/scans` is never asked again for the files the Place serves.
 *
 * The test server has sign-in off, so the refusal is put in front of it: every request for `/scans/...` is answered 401, as the
 * session guard answers a page with no session. The Place's own routes are the server's, so the splat and the drawing are read
 * from it for real. A page with the same link and no refusal in front of it (sign-in off) reads `/scans/...` as before.
 *
 * Fixture: scripts/make-splat-fixture.mjs writes the `splat-fixture` scan, its trained splat and its floor plan; the test box
 * generates them into its own scans folder.
 *
 * Run:
 *   TEST_BOX_API_PORT=… TEST_BOX_VITE_PORT=… npm run test:box -- tests/mock-guest-scan-files.spec.ts --project=chromium-mock
 */
import { test, expect, type Page } from '@playwright/test'
import { splatFixtureServed } from './support/splat-specs'
import { openEditorTab } from './support/editor-page'

const SCAN_BASE = 'splat-fixture'
const SCAN_ID = `scan-${SCAN_BASE}`

const API_URL = process.env['API_URL'] ?? ''
const apiPath = (p: string): string => (API_URL ? `${API_URL}${p}` : p)

// The viewer registers /sw.js, and a service worker sends fetches past page.route: the refusal below would not be seen.
test.use({ serviceWorkers: 'block' })

let fixtureReady = false

test.beforeAll(async () => {
  fixtureReady = await splatFixtureServed(`${SCAN_BASE}.floor-plan.manifest.json`) && await splatFixtureServed(`${SCAN_BASE}.splat-train.manifest.json`)
})

test.beforeEach(() => {
  test.skip(!fixtureReady, 'Fixture missing: run npm run test:splat:make-fixture, or run this through scripts/test-box.mjs')
})

interface Seen {
  /** What the page asked `/scans/...` for, which the refusal answered. */
  refused: string[]
  /** What it asked the Place for. */
  place: string[]
}

/** Answers every request for `/scans/...` with the 401 the session guard gives a page with no session, and notes what each asked. */
async function refuseScans(page: Page): Promise<Seen> {
  const seen: Seen = { refused: [], place: [] }
  await page.route((url) => url.pathname === '/scans' || url.pathname.startsWith('/scans/'), (route) => {
    const url = new URL(route.request().url())
    seen.refused.push(`${url.pathname}${url.search}`)
    return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'Sign in to Companion first' }) })
  })
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname.startsWith('/worlds/default/scans/')) seen.place.push(`${url.pathname}${url.search}`)
  })
  return seen
}

async function viewerToken(request: import('@playwright/test').APIRequestContext): Promise<string> {
  const share = await request.get(apiPath('/worlds/default/share'))
  expect(share.ok(), 'the default world offers its share links').toBeTruthy()
  const { links } = await share.json() as { links: Record<string, string> }
  const token = new URL(links['viewer']!, 'http://placeholder.invalid').searchParams.get('token')
  expect(token, 'the view link carries a token').toBeTruthy()
  return token!
}

test.describe('a link holder with no session', () => {
  test.setTimeout(120_000)

  test('sees the trained splat and the floor plan, each read through the Place', async ({ page, request }) => {
    const token = await viewerToken(request)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const seen = await refuseScans(page)

    await page.goto(`/viewer.html?world=default&token=${encodeURIComponent(token)}`)
    await openEditorTab(page, 'scans')
    const row = page.locator(`.scan-item[data-scan-id="${SCAN_ID}"]`)
    await expect(row).toBeVisible({ timeout: 60_000 })
    await row.click()
    await openEditorTab(page, 'layers')

    // The trained splat loads, and says so.
    await expect(page.locator('#splat-layer-status')).toContainText('Trained splat ready', { timeout: 60_000 })
    expect(await page.locator('#splat-layer-status').textContent()).not.toMatch(/token|https?:|\/worlds\//)

    // The floor plan: its numbers, and the drawing, which the browser loads by itself from the Place.
    await page.locator('#floor-plan-section summary').click()
    await expect(page.locator('#floor-plan-status')).toContainText('Floor plan ready', { timeout: 30_000 })
    await expect(page.locator('#floor-plan-stats')).toContainText('4 walls')
    const preview = page.locator('#floor-plan-preview-img')
    await expect.poll(() => preview.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), {
      message: 'the drawing loads',
      timeout: 15_000,
    }).toBe(true)
    const src = new URL((await preview.getAttribute('src'))!, 'http://placeholder.invalid')
    expect(src.pathname).toBe(`/worlds/default/scans/${SCAN_BASE}.floor-plan.svg`)
    expect(src.searchParams.get('token')).toBe(token)
    expect(await page.locator('#floor-plan-download-json').getAttribute('href')).toContain(`/worlds/default/scans/${SCAN_BASE}.floor-plan.json?v=`)
    expect(await page.locator('#splat-download-link').getAttribute('href')).toContain(`/worlds/default/scans/${SCAN_BASE}.splat.ply`)

    // The Place was asked for the splat's manifest and one splat file, and the plan's manifest and drawing.
    const placed = seen.place.map((path) => path.split('?')[0]!)
    for (const name of [`${SCAN_BASE}.splat-train.manifest.json`, `${SCAN_BASE}.floor-plan.manifest.json`, `${SCAN_BASE}.floor-plan.svg`]) {
      expect(placed, name).toContain(`/worlds/default/scans/${name}`)
    }
    expect(placed.some((path) => /\.(splat\.ply|compressed\.ply|sog)$/.test(path)), `a splat file: ${placed.join(', ')}`).toBe(true)
    // `/scans` was never asked for a splat file or the plan's files: only what a page asks before it has found out.
    const refused = seen.refused.map((path) => path.split('?')[0]!)
    expect(refused.filter((path) => /\.(splat\.ply|compressed\.ply|sog|floor-plan\.svg|floor-plan\.json)$/.test(path)), refused.join(', ')).toEqual([])
    // Every request the page sent the Place carried the link's token, once.
    for (const path of seen.place) expect(new URL(path, 'http://placeholder.invalid').searchParams.getAll('token'), path).toEqual([token])
    expect(errors, errors.join('\n')).toEqual([])
  })

  test('with sign-in off the same link reads /scans as before, and never the Place\'s routes for a file', async ({ page, request }) => {
    const token = await viewerToken(request)
    const places: string[] = []
    page.on('request', (req) => {
      const path = new URL(req.url()).pathname
      if (path.startsWith('/worlds/default/scans/')) places.push(path)
    })
    await page.goto(`/viewer.html?world=default&token=${encodeURIComponent(token)}`)
    await openEditorTab(page, 'scans')
    const row = page.locator(`.scan-item[data-scan-id="${SCAN_ID}"]`)
    await expect(row).toBeVisible({ timeout: 60_000 })
    await row.click()
    await openEditorTab(page, 'layers')
    await expect(page.locator('#splat-layer-status')).toContainText('Trained splat ready', { timeout: 60_000 })
    await page.locator('#floor-plan-section summary').click()
    await expect(page.locator('#floor-plan-status')).toContainText('Floor plan ready', { timeout: 30_000 })
    expect(places, 'nothing was refused, so nothing is asked of the Place').toEqual([])
  })
})
