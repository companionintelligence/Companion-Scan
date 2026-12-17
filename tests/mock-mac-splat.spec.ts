/**
 * "Solve on this Mac" in the editor, with the desktop app and its server stood in (src/viewer/mac-splat-panel.ts): a
 * Mac desktop shell offers it for a scan with a captured session, downloads that session's frames, hands them to the
 * app, shows progress with Cancel, draws the splat in the scan, and saves and discards it. The app's side is
 * desktop/src-tauri/src/splat_solve.rs and the solver is mobile/ios/SplatKit; here a file stands in for the SPZ it
 * writes.
 *
 * Run: npx playwright test --project=chromium-mock mock-mac-splat
 */
import { gzipSync } from 'node:zlib'
import { test, expect, type Page } from '@playwright/test'
import { tinyGlb, tinyPlaceLoaded } from './support/tiny-place'
import { openEditorTab, openScanPanel } from './support/editor-page'

const SESSION = 'sess-mock-mac-splat'
const SCAN = 'scan-mac-splat'
const FRAMES = 20

/** An SPZ (version 2, no SH) of two large round splats: red above, blue below. */
function spz(): Buffer {
  const splats: Array<{ position: [number, number, number], color: [number, number, number] }> = [
    { position: [0, 1.45, 0], color: [0.95, 0.1, 0.1] },
    { position: [0, 0.55, 0], color: [0.1, 0.2, 0.95] },
  ]
  const n = splats.length
  const header = Buffer.alloc(16)
  header.writeUInt32LE(0x5053474e, 0)
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(n, 8)
  header.writeUInt8(12, 13)
  const positions = Buffer.alloc(n * 9)
  splats.forEach((s, i) => s.position.forEach((v, k) => { positions.writeIntLE(Math.round(v * 4096), i * 9 + k * 3, 3) }))
  const colorScale = 0.28209479177387814 / 0.15
  const colors = Buffer.from(splats.flatMap((s) => s.color.map((c) => Math.round(((c - 0.5) / colorScale + 0.5) * 255))))
  return gzipSync(Buffer.concat([
    header, positions, Buffer.alloc(n, 250), colors,
    Buffer.alloc(n * 3, Math.round((Math.log(0.18) + 10) * 16)), Buffer.alloc(n * 3, 128),
  ]))
}

const geoPose = { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }

function world() {
  return {
    worldId: 'world-default', name: 'Default World Scan', shareSlug: 'default', projectId: null, originGeoPose: geoPose,
    localFrame: { type: 'ENU_Y_UP', origin: geoPose, units: 'meters', axes: { x: 'east', y: 'up', z: 'south' } },
    scans: [{
      scanId: SCAN, projectId: null, areaId: null, sessionId: SESSION, filename: 'mac-splat.glb', name: 'Kitchen',
      glbUrl: '/scans/mac-splat.glb', geoPose, localToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      accuracyM: null, geoDistanceM: null, capturedAt: null, pointCount: null, detectionCount: null, layerIndex: [],
      frameSetUrl: `/worlds/default/frames/${SCAN}`, status: 'ready',
    }],
    things: [], thingObservations: [], members: [], editPatches: [], comments: [], jobs: [], createdAt: '2026-11-29T00:00:00Z',
    updatedAt: '2026-11-29T00:00:00Z',
  }
}

const frames = () => ({
  scanId: SCAN, sessionId: SESSION, count: FRAMES,
  frames: Array.from({ length: FRAMES }, (_, i) => ({
    frameId: `${SESSION}-${i}`, scanId: SCAN, rgbUrl: `/sessions/${SESSION}/keyframes/kf-${String(i).padStart(5, '0')}.jpg`,
    timestamp: i, posed: true, epoch: 0,
    pose: { position: { x: Math.sin(i / 4) * 1.5, y: 0.2, z: Math.cos(i / 4) * 1.5 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    intrinsics: { width: 960, height: 1280, fx: 900, fy: 900, cx: 480, cy: 640 },
    frustum: { nearM: 0.05, farM: 8, fovYDeg: 70, aspect: 0.75 },
  })),
})

/** A Mac desktop shell: Tauri's globals, with the splat commands answering as the app does, one step at a time. */
async function installDesktop(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>
    const calls: string[] = []
    const gates: Array<() => void> = []
    w.__splatCalls = calls
    w.__splatContinue = () => gates.shift()?.()
    class Channel { onmessage: (message: unknown) => void = () => {} }
    w.__TAURI_INTERNALS__ = {}
    w.__TAURI__ = {
      core: {
        Channel,
        invoke: async (command: string, args?: { onEvent?: Channel }) => {
          calls.push(command)
          if (command === 'splat_solve_status') return { available: true }
          if (command === 'splat_solve_begin') return 'job-1'
          if (command === 'splat_solve_run') {
            args!.onEvent!.onmessage({ event: 'progress', stage: 'training', label: 'Training', fraction: 0.5 })
            await new Promise<void>((resolve) => gates.push(resolve))
            return { gaussians: 2, frames: 20, iterations: 500, seconds: 3 }
          }
          if (command === 'splat_solve_output') return await (await fetch('/__mac_splat__/view.spz')).arrayBuffer()
          if (command === 'splat_solve_save') return true
          return null
        },
      },
    }
  })
}

async function standInServer(page: Page): Promise<{ requested: string[] }> {
  const requested: string[] = []
  const json = (body: unknown) => ({ contentType: 'application/json', body: JSON.stringify(body) })
  await page.route(/\/worlds(\/.*)?(\?.*)?$/, (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/worlds/default') return route.fulfill(json(world()))
    if (url.pathname === `/worlds/default/frames/${SCAN}`) {
      requested.push(url.pathname + url.search)
      return route.fulfill(json(frames()))
    }
    if (url.pathname === '/worlds') return route.fulfill(json([]))
    return route.fulfill(json(url.pathname.endsWith('/share') ? { links: {} } : []))
  })
  await page.route(/\/projects(\?.*)?$/, (route) => route.fulfill(json([])))
  await page.route(/\/scans\/mac-splat\..*/, (route) => route.fulfill({ status: 404, body: '' }))
  // A failed GLB load covers the canvas with the empty-state panel. Give both test splats a real floor below them.
  await page.route(/\/scans\/mac-splat\.glb(\?.*)?$/, (route) => route.fulfill({ contentType: 'model/gltf-binary', body: tinyGlb() }))
  await page.route(`**/sessions/${SESSION}/keyframes/*`, (route) => {
    requested.push(new URL(route.request().url()).pathname)
    return route.fulfill({ contentType: 'image/jpeg', body: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) })
  })
  await page.route('**/__mac_splat__/view.spz', (route) => route.fulfill({ contentType: 'application/octet-stream', body: spz() }))
  return { requested }
}

test.use({
  serviceWorkers: 'block',
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
  viewport: { width: 1440, height: 900 },
})

/** Opens the editor, selects the scan, and opens the Splat tools. */
async function openPanel(page: Page): Promise<void> {
  await page.goto('/viewer.html?world=default')
  // A shell with no Scan server saved asks for one; this test's server is the page's own origin.
  const dialog = page.locator('dialog[open]')
  if (await dialog.waitFor({ timeout: 3_000 }).then(() => true, () => false)) await page.keyboard.press('Escape')
  await tinyPlaceLoaded(page)
  await openEditorTab(page, 'scans')
  await page.locator('.scan-item').first().click()
  await openScanPanel(page)
  const tools = page.locator('#splat-toolbox-section')
  if (!(await tools.evaluate((el) => (el as HTMLDetailsElement).open))) await tools.locator(':scope > summary').click()
  await tools.scrollIntoViewIfNeeded()
}

/** Where the canvas shows red and blue, as the mean row of each, from 0 (top) to 1; null for none. */
async function redAndBlue(page: Page): Promise<{ red: number | null, blue: number | null }> {
  const box = (await page.locator('#viewer-canvas').boundingBox())!
  const png = (await page.screenshot({ clip: box })).toString('base64')
  return page.evaluate(async (data: string) => {
    const image = new Image()
    image.src = `data:image/png;base64,${data}`
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const context = canvas.getContext('2d')!
    context.drawImage(image, 0, 0)
    const pixels = context.getImageData(0, 0, image.width, image.height).data
    const mean = (wanted: (r: number, g: number, b: number) => boolean) => {
      let sum = 0
      let count = 0
      for (let y = 0; y < image.height; y++) {
        for (let x = 0; x < image.width; x++) {
          const i = (y * image.width + x) * 4
          if (wanted(pixels[i]!, pixels[i + 1]!, pixels[i + 2]!)) {
            sum += y
            count += 1
          }
        }
      }
      return count > 100 ? sum / count / image.height : null
    }
    return { red: mean((r, g, b) => r > 150 && g < 90 && b < 90), blue: mean((r, g, b) => b > 150 && r < 90 && g < 110) }
  }, png)
}

test('the Mac app solves a scan\'s session, draws the splat upright in the scan, saves and discards it', async ({ page }) => {
  await installDesktop(page)
  const server = await standInServer(page)
  await openPanel(page)
  const status = page.locator('#mac-splat-status')
  const solve = page.locator('#btn-mac-splat-solve')
  await expect(solve).toBeEnabled()
  // Loading the scan also fetches the frames for its camera path. Check the requests made by Solve separately.
  const beforeSolve = server.requested.length
  await solve.click()
  await expect(status).toHaveText('Training…')
  await expect(page.locator('#btn-mac-splat-cancel')).toBeVisible()
  await expect(solve).toBeHidden()
  // With Solve gone, Cancel is the row: the panel gives it .is-grow (src/viewer/mac-splat-panel.ts), which the stylesheet makes flex: 1.
  const fill = await page.locator('#btn-mac-splat-cancel').evaluate((cancel) => {
    const row = cancel.parentElement!
    const style = getComputedStyle(row)
    return { cancel: cancel.getBoundingClientRect().width, row: row.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) }
  })
  expect(fill.cancel, 'Cancel fills the row Solve leaves').toBeCloseTo(fill.row, 0)
  await page.evaluate(() => (window as unknown as { __splatContinue: () => void }).__splatContinue())
  await expect(status).toHaveText('Solved on this Mac: 2 Gaussians from 20 frames in 3 s. Save it to keep it.')

  const requests = server.requested.slice(beforeSolve)
  expect(requests[0]).toBe(`/worlds/default/frames/${SCAN}?limit=2000`)
  expect(requests.filter((path) => path.includes('/keyframes/'))).toHaveLength(FRAMES)
  const calls = () => page.evaluate(() => (window as unknown as { __splatCalls: string[] }).__splatCalls)
  expect((await calls()).filter((c) => c === 'splat_solve_frame')).toHaveLength(FRAMES)
  expect(await calls()).not.toContain('splat_solve_discard')

  // The splat is in the scene, with its Y up: the red one is drawn above the blue one.
  await expect.poll(async () => {
    const { red, blue } = await redAndBlue(page)
    return red !== null && blue !== null && red < blue
  }, { timeout: 15_000 }).toBe(true)
  await page.locator('#mac-splat-show').uncheck()
  await expect.poll(async () => (await redAndBlue(page)).red, { timeout: 10_000 }).toBeNull()
  await page.locator('#mac-splat-show').check()

  await page.locator('#btn-mac-splat-save-spz').click()
  await expect(status).toContainText('Saved as .spz.')
  await page.locator('#btn-mac-splat-discard').click()
  await expect(page.locator('#mac-splat-result')).toBeHidden()
  expect(await calls()).toContain('splat_solve_discard')
})

test('Cancel stops a solve and tells the app', async ({ page }) => {
  await installDesktop(page)
  await standInServer(page)
  await openPanel(page)
  await page.locator('#btn-mac-splat-solve').click()
  await expect(page.locator('#mac-splat-status')).toHaveText('Training…')
  await page.locator('#btn-mac-splat-cancel').click()
  await page.evaluate(() => (window as unknown as { __splatContinue: () => void }).__splatContinue())
  await expect(page.locator('#btn-mac-splat-solve')).toBeEnabled()
  await expect(page.locator('#mac-splat-result')).toBeHidden()
  const calls = await page.evaluate(() => (window as unknown as { __splatCalls: string[] }).__splatCalls)
  expect(calls).toContain('splat_solve_cancel')
  expect(calls).not.toContain('splat_solve_output')
})

test('a browser, and a desktop app on another system, show no such block', async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    baseURL, ignoreHTTPSErrors: true, serviceWorkers: 'block',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)',
  })
  const page = await context.newPage()
  await installDesktop(page)
  await standInServer(page)
  await openPanel(page)
  await expect(page.locator('#btn-splat-train')).toBeVisible()
  await expect(page.locator('#mac-splat')).toBeHidden()
  expect(await page.evaluate(() => (window as unknown as { __splatCalls: string[] }).__splatCalls)).not.toContain('splat_solve_status')
  await context.close()
})
