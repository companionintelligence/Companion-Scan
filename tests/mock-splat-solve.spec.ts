/**
 * The iOS app's on-device splat solve in the browser, with the ScanAR plugin stood in (src/ar/splat-solve.ts,
 * src/viewer/solved-splat.ts): the start screen offers the card, the card opens the native flow, and the splat the
 * flow ends with is shown by the editor, upright, alone, and shareable. The native solve itself is Swift
 * (mobile/ios/SplatKit); the file here stands in for the SPZ it writes, in the same coordinates (Y up). Whether the
 * editor offers to send it to the server hangs on the server's sign-in (solvedSplatSendAccess), so each test says what
 * the server answers.
 *
 * Run: npx playwright test --project=chromium-mock mock-splat-solve
 */
import { gzipSync } from 'node:zlib'
import { test, expect, type Page } from '@playwright/test'

const ID = 'splat-20261129-081500'

const SPLAT = {
  id: ID,
  createdAt: '2026-11-29T16:15:00Z',
  spzPath: `/private/splats/${ID}/${ID}.spz`,
  plyPath: `/private/splats/${ID}/${ID}.ply`,
  gaussianCount: 2,
  backgroundSplatCount: 0,
  frameCount: 120,
  iterations: 576,
  durationSeconds: 90,
  sizeBytes: 1_200_000,
  center: [0, 0, 0],
  radius: 0.6,
  viewFrom: [0, 0, 2],
}

/** An SPZ (version 2, no SH) of large round splats, so each is easy to find on screen. */
function spz(splats: Array<{ position: [number, number, number], color: [number, number, number] }>): Buffer {
  const n = splats.length
  const fractionalBits = 12
  const header = Buffer.alloc(16)
  header.writeUInt32LE(0x5053474e, 0)
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(n, 8)
  header.writeUInt8(0, 12)
  header.writeUInt8(fractionalBits, 13)
  const positions = Buffer.alloc(n * 9)
  splats.forEach((splat, i) => splat.position.forEach((value, k) => {
    positions.writeIntLE(Math.round(value * (1 << fractionalBits)), i * 9 + k * 3, 3)
  }))
  const alphas = Buffer.alloc(n, 250)
  const colorScale = 0.28209479177387814 / 0.15
  const colors = Buffer.from(splats.flatMap((splat) => splat.color.map((c) => Math.round(((c - 0.5) / colorScale + 0.5) * 255))))
  const scales = Buffer.alloc(n * 3, Math.round((Math.log(0.18) + 10) * 16))
  const rotations = Buffer.alloc(n * 3, 128)
  return gzipSync(Buffer.concat([header, positions, alphas, colors, scales, rotations]))
}

/** A Capacitor iOS shell with a ScanAR plugin whose splat solve ends at once with SPLAT. */
async function installShell(page: Page, options: { splatSolve: boolean }): Promise<void> {
  await page.addInitScript(({ splat, splatSolve }) => {
    const w = window as unknown as Record<string, unknown>
    const listeners = new Map<string, Array<(e: unknown) => void>>()
    const plugin = {
      capabilities: async () => ({ platform: 'ios', engine: 'arkit', supported: true, depth: false, splatSolve }),
      openSplatSolve: async () => {
        sessionStorage.setItem('test-opened', '1')
        setTimeout(() => listeners.get('splatSolveClosed')?.forEach((l) => l({ splatId: splat.id })), 50)
      },
      closeSplatSolve: async () => {},
      listSplats: async () => ({ splats: [splat] }),
      shareSplat: async ({ id }: { id: string }) => sessionStorage.setItem('test-shared', id),
      addListener: async (name: string, listener: (e: unknown) => void) => {
        listeners.set(name, [...(listeners.get(name) ?? []), listener])
        return { remove: async () => {} }
      },
    }
    w.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'ios',
      Plugins: { ScanAR: plugin },
      convertFileSrc: (path: string) => `/__native_file__${path}`,
    }
  }, { splat: SPLAT, splatSolve: options.splatSolve })
  await page.route('**/__native_file__/**', (route) => route.fulfill({
    contentType: 'application/octet-stream',
    body: spz([
      { position: [0, 0.45, 0], color: [0.95, 0.1, 0.1] },
      { position: [0, -0.45, 0], color: [0.1, 0.2, 0.95] },
    ]),
  }))
}

// The native apps have no service worker. The dev server's would answer the file URL itself, past the stand-in.
test.use({ serviceWorkers: 'block' })

test('the card makes a splat and the editor shows it, upright and alone', async ({ page }) => {
  await installShell(page, { splatSolve: true })
  // Sign-in off: no whoami, and no send offered, so the status is the splat's own.
  await page.route('**/authenticate/whoami', (route) => route.fulfill({ status: 404, json: { error: 'Not Found' } }))
  await page.goto('/?onboarding=0')
  const card = page.locator('#start-splat-card')
  await expect(card).toBeVisible()
  await card.click()
  await page.waitForURL(`**/viewer.html?solvedSplat=${ID}`)
  expect(await page.evaluate(() => sessionStorage.getItem('test-opened'))).toBe('1')

  await expect(page.locator('#solved-splat-status')).toHaveText('2 Gaussians from 120 frames · 1.2 MB on this iPhone', { timeout: 30_000 })
  for (const hidden of ['#top-toolbar', '#sidebar', '#details-drawer', '#hud-controls', '#viewer-placeholder']) {
    await expect(page.locator(hidden), hidden).toBeHidden()
  }
  await expect(page.locator('#solved-splat-back')).toHaveAttribute('href', '/')

  // The file's Y is up on screen: the red splat is drawn above the blue one.
  await page.waitForTimeout(1500)
  const box = (await page.locator('#viewer-canvas').boundingBox())!
  const shot = await page.screenshot({ clip: box })
  const rows = await page.evaluate(async (png: string) => {
    const image = new Image()
    image.src = `data:image/png;base64,${png}`
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const context = canvas.getContext('2d')!
    context.drawImage(image, 0, 0)
    const { data, width, height } = context.getImageData(0, 0, image.width, image.height)
    const mean = (wanted: (r: number, g: number, b: number) => boolean) => {
      let sum = 0
      let count = 0
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4
          if (wanted(data[i]!, data[i + 1]!, data[i + 2]!)) {
            sum += y
            count += 1
          }
        }
      }
      return count > 100 ? sum / count / height : null
    }
    return { red: mean((r, g, b) => r > 150 && g < 90 && b < 90), blue: mean((r, g, b) => b > 150 && r < 90 && g < 110) }
  }, shot.toString('base64'))
  expect(rows.red, 'the red splat is on screen').not.toBeNull()
  expect(rows.blue, 'the blue splat is on screen').not.toBeNull()
  expect(rows.red!).toBeLessThan(0.45)
  expect(rows.blue!).toBeGreaterThan(0.55)

  await page.locator('#solved-splat-share').click()
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('test-shared'))).toBe(ID)
})

test('signed out of a server with sign-in on, the editor says to sign in and offers no send', async ({ page }) => {
  await installShell(page, { splatSolve: true })
  await page.route('**/authenticate/whoami', (route) => route.fulfill({ status: 401, json: { error: 'not signed in' } }))
  // Scans to send to, which the page does not offer: the send would be refused without a session.
  await page.route('**/scans', (route) => route.fulfill({ json: [{ filename: '1700000000001_room.glb' }] }))
  await page.goto(`/viewer.html?solvedSplat=${ID}`)
  await expect(page.locator('#solved-splat-status')).toHaveText(
    '2 Gaussians from 120 frames · 1.2 MB on this iPhone. Sign in with your Companion Account to send it to one of the server\'s scans.',
    { timeout: 30_000 },
  )
  await expect(page.locator('#solved-splat-send')).toBeHidden()
  await expect(page.locator('#solved-splat-scan')).toBeHidden()
})

test('a phone that cannot train is not offered the card', async ({ page }) => {
  await installShell(page, { splatSolve: false })
  await page.goto('/?onboarding=0')
  await expect(page.locator('#start-ar-btn')).toBeEnabled()
  await expect(page.locator('#start-splat-card')).toBeHidden()
})
