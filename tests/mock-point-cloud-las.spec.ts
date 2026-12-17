/**
 * The LAS downloads in the Spatial Editor, against the test box's server.
 *
 * The spec uploads a scan of its own (a GLB holding the scanner's `point-cloud` node, and a sidecar naming a session and
 * a point count), then, in the Layers tab's LingBot-Map section for that scan:
 *   1. Download live-scan LAS gives a LAS file the real server made from that GLB.
 *   2. Download LAS appears once a ready reconstruction has loaded. The session's three LingBot-Map files are answered
 *      here (the real worker needs torch and a checkpoint), so only the link is checked; the file the server makes from
 *      a stored cloud is tests/unit/server/point_cloud_las*.test.ts's.
 *
 * Run:
 *   TEST_BOX_API_PORT=… TEST_BOX_VITE_PORT=… node scripts/test-box.mjs tests/mock-point-cloud-las.spec.ts --workers=1 --retries=0
 */
import { test, expect } from '@playwright/test'
import { Document, NodeIO, Primitive } from '@gltf-transform/core'
import { readFile } from 'node:fs/promises'
import { drawSeededScans } from './support/seeded-editor'
import { openEditorTab, openScanPanel } from './support/editor-page'

const API_URL = process.env['API_URL'] ?? ''
const apiPath = (p: string): string => (API_URL ? `${API_URL}${p}` : p)

const SESSION_ID = 'sess-las-editor'
const POINTS = 300

/** A scan GLB as far as the LAS download reads one: a `point-cloud` node tagged as the scanner tags it. */
async function liveGlb(): Promise<Uint8Array> {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const positions = new Float32Array(POINTS * 3)
  for (let i = 0; i < POINTS; i++) positions.set([(i % 20) * 0.2, (i % 5) * 0.5, Math.floor(i / 20) * 0.2], i * 3)
  const accessor = doc.createAccessor().setType('VEC3').setArray(positions).setBuffer(buffer)
  const prim = doc.createPrimitive().setMode(Primitive.Mode.POINTS).setAttribute('POSITION', accessor)
  const node = doc.createNode('point-cloud')
    .setMesh(doc.createMesh().addPrimitive(prim))
    .setExtras({ type: 'slam_feature_points', count: POINTS })
  doc.createScene().addChild(node)
  return await new NodeIO().writeBinary(doc)
}

test.describe('LAS downloads in the editor\'s LingBot-Map section', () => {
  test.setTimeout(180_000)
  // The viewer registers /sw.js, and a service worker sends fetches past page.route.
  test.use({ serviceWorkers: 'block' })

  let filename = ''

  test.beforeAll(async ({ playwright, baseURL }) => {
    const request = await playwright.request.newContext({ baseURL, ignoreHTTPSErrors: true })
    const reply = await request.post(apiPath('/upload-scan'), {
      multipart: {
        file: { name: 'las-editor.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from(await liveGlb()) },
        metadata: JSON.stringify({ sessionId: SESSION_ID, pointCount: POINTS, scanName: 'las-editor' }),
      },
    })
    expect(reply.ok(), `upload ${reply.status()}`).toBeTruthy()
    filename = (await reply.json() as { filename: string }).filename
    await request.dispose()
  })

  test.afterAll(async ({ playwright, baseURL }) => {
    if (!filename) return
    const request = await playwright.request.newContext({ baseURL, ignoreHTTPSErrors: true })
    // Best effort: a refusal (a job still running on the scan) leaves it in the box's throwaway scans dir.
    await request.delete(apiPath(`/scans/${filename}`))
    await request.dispose()
  })

  test('the live cloud downloads as LAS, and a ready reconstruction offers its own', async ({ page }) => {
    const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    await page.route(`**/sessions/${SESSION_ID}/lingbot-map.manifest.json*`, (route) =>
      route.fulfill(json({ status: 'ok', frameCount: 2, pointCount: 2 })))
    await page.route(`**/sessions/${SESSION_ID}/lingbot-map.poses.json*`, (route) => route.fulfill(json({ frames: [] })))
    await page.route(`**/sessions/${SESSION_ID}/lingbot-map.point-cloud.ply*`, (route) => {
      const header = 'ply\nformat binary_little_endian 1.0\nelement vertex 2\n' +
        'property float x\nproperty float y\nproperty float z\nend_header\n'
      return route.fulfill({
        status: 200,
        contentType: 'application/octet-stream',
        body: Buffer.concat([Buffer.from(header), Buffer.from(new Float32Array([0, 0, 0, 1, 1, 1]).buffer)]),
      })
    })

    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))
    await page.routeWebSocket('**/events', () => {})
    await drawSeededScans(page, file => file === filename)
    await page.goto('/viewer.html?world=default')
    await expect(page.locator('.scan-item')).toHaveCount(1, { timeout: 30_000 })
    await expect(page.locator('#loading-overlay')).not.toHaveClass(/visible/, { timeout: 60_000 })
    const scanId = `scan-${filename.replace(/\.glb$/, '').toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-')}`
    await openEditorTab(page, 'scans')
    const row = page.locator(`.scan-item[data-scan-id="${scanId}"]`)
    await expect(row).toBeVisible({ timeout: 90_000 })
    await row.click()
    await openScanPanel(page)
    await page.locator('#lingbot-map-section summary').click()

    const lingbot = page.locator('#lingbot-map-download-las')
    await expect(page.locator('#lingbot-map-status')).toContainText('Reconstruction ready', { timeout: 30_000 })
    await expect(lingbot).toBeVisible()
    expect(await lingbot.getAttribute('href')).toContain(`${filename}/point-cloud.las?source=lingbot-map`)
    await expect(page.locator('#point-cloud-las-note')).toContainText('estimated, not surveyed')

    const live = page.locator('#live-cloud-download-las')
    await expect(live).toBeVisible()
    const [download] = await Promise.all([page.waitForEvent('download'), live.click()])
    // The route names the file for the stored scan and the cloud.
    expect(download.suggestedFilename()).toBe(filename.replace(/\.glb$/, '.live.las'))
    const bytes = await readFile(await download.path())
    expect(bytes.subarray(0, 4).toString('latin1')).toBe('LASF')
    expect(bytes.readUInt32LE(107), 'point count').toBe(POINTS)

    await page.locator('#lingbot-map-section').scrollIntoViewIfNeeded()
    await page.screenshot({ path: test.info().outputPath('las-downloads.png') })
    await page.unrouteAll({ behavior: 'wait' })
    expect(errors, `page errors: ${errors.join('; ')}`).toEqual([])
  })
})
