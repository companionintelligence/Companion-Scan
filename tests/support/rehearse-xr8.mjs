/** Exercise the shipped XR8 engine without a webcam. Static motion fixtures
 * cannot establish depth or scale. Use Desktop for synchronized motion. */
import assert from 'node:assert/strict'
import { access, mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium, expect } from '@playwright/test'
import { startPreview } from '../../scripts/serve-8thwall.mjs'
import { KEYFRAME_CONSENT_COPY_VERSION } from '../../src/capture/keyframe-consent.ts'
import { KEYFRAME_CONSENT_KEY } from '../../src/shared/storage-keys.ts'

const { values } = parseArgs({ options: { video: { type: 'string' }, out: { type: 'string' } } })
const out = resolve(values.out ?? 'test-results/xr8-sim')
const video = values.video && resolve(values.video)
if (video) await access(video)
await mkdir(out, { recursive: true })
const { app, close } = await startPreview(0)
let browser
try {
  const base = app.resolvedUrls.local[0]
  const html = await (await fetch(base)).text()
  assert.match(html, /@8thwall\/ecs@[^"]+\/dev8\/dev8\.js" integrity="sha384-/)
  const viewer = await fetch(new URL('/viewer.html', base))
  assert.ok(viewer.ok)
  assert.doesNotMatch(await viewer.text(), /dev8\/dev8\.js/)
  browser = await chromium.launch({ args: [
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio',
    '--enable-unsafe-swiftshader', ...(video ? ['--use-file-for-fake-video-capture=' + video] : []),
  ] })
  for (const phone of [false, true]) {
    const page = await browser.newPage({
      viewport: { width: 412, height: 892 }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block',
      ...(phone ? { userAgent: 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36' } : {}),
    })
    page.setDefaultTimeout(45_000)
    // Desktop is tested separately. No CDN, user account, or external inference here.
    await page.route('**/*', r => new URL(r.request().url()).origin === new URL(base).origin ? r.continue() : r.abort())
    const assets = new Set()
    const events = new Set()
    let trackingResets = 0
    const errors = []
    const starts = []
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/sessions') starts.push(request.url())
    })
    // Exercise the return visit in a disposable context. A viewer cannot
    // take photos even if the user agreed on a previous walk.
    if (!phone) await page.addInitScript(([key, copyVersion]) => {
      localStorage.setItem(key, JSON.stringify({ state: 'granted', at: new Date().toISOString(),
        copyVersion, server: location.origin }))
    }, [KEYFRAME_CONSENT_KEY, KEYFRAME_CONSENT_COPY_VERSION])
    page.on('pageerror', e => errors.push(e.message))
    page.on('response', r => { if (r.ok()) assets.add(new URL(r.url()).pathname) })
    page.on('console', m => {
      const match = m.text().match(/^\[8thwall\] (?:Camera status|trackingStatus): (\w+)/)
      if (match) events.add(match[1])
      if (m.text().startsWith('[8thwall] frame discontinuity ')) trackingResets++
      if (m.text().startsWith('[main] Captured blob:')) events.add('jpeg')
    })
    if (phone) await page.addInitScript(() => {
      // Chromium's virtual camera has no front/back metadata. Keep XR8's
      // actual dimensions, constraints, frames and tracking computations.
      const acquire = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = c => {
        const copy = structuredClone(c)
        if (copy?.video?.facingMode?.exact === 'environment') delete copy.video.facingMode
        return acquire(copy)
      }
    })
    await page.goto(base + '?ar=8thwall&onboarding=0')
    if (!phone) {
      const handshake = await page.evaluate(() => new Promise(resolve => {
        const socket = new WebSocket('ws://' + location.host + '/events')
        const timer = setTimeout(() => { socket.close(); resolve('timeout') }, 10_000)
        socket.onmessage = event => { clearTimeout(timer); socket.close(); resolve(JSON.parse(event.data).type) }
        socket.onerror = () => { clearTimeout(timer); resolve('failed') }
      }))
      assert.equal(handshake, 'hello', 'preview cannot receive Scan API events')
    }
    await page.locator('#start-ar-btn').click()
    if (!phone) {
      await expect(page.locator('#cant-start')).toHaveAttribute('data-problem', 'no-live', { timeout: 30_000 })
      await expect(page.getByRole('button', { name: 'Choose photos', exact: true })).toBeVisible()
      assert.ok(events.has('hasDesktop3D'))
      await page.screenshot({ path: resolve(out, 'desktop.png') })
    } else {
      await expect.poll(() => events.has('hasVideo'), { timeout: 30_000 }).toBe(true)
      if (video) {
        await expect.poll(() => events.has('jpeg'), { timeout: 45_000 }).toBe(true)
        assert.ok(events.has('NORMAL'))
      }
      await page.screenshot({ path: resolve(out, 'camera.png') })
      await page.locator('.walk-companion').getByRole('button', { name: 'Ask Companion' }).tap()
      const chat = page.getByRole('dialog', { name: 'Ask Companion' })
      await page.screenshot({ path: resolve(out, 'ask.png') })
      try {
        await chat.getByRole('button', { name: 'Guide rescan' }).tap()
        await expect(chat).toBeHidden({ timeout: 15_000 })
        await expect(page.getByRole('button', { name: 'Dismiss guide' })).toBeVisible({ timeout: 15_000 })
      } catch (error) {
        await page.screenshot({ path: resolve(out, 'guide-failure.png') })
        throw error
      }
      await page.screenshot({ path: resolve(out, 'guide.png') })
      const dismiss = page.getByRole('button', { name: 'Dismiss guide' })
      await dismiss.tap()
      await expect(dismiss).toBeHidden()
    }
    assert.ok(assets.has('/xr.js') && assets.has('/xr-slam.js') && !assets.has('/test-fixtures/xr8-mock.js'))
    if (!phone) await expect(page.locator('#stream-btn')).not.toHaveClass(/\bactive\b/)
    assert.deepEqual(starts, [], 'No camera or no consent should open no 3D photo session')
    assert.deepEqual(errors, [])
    const record = { profile: phone ? 'synthetic Android camera' : 'desktop', video: !!video && phone,
      events: [...events], trackingResets }
    console.log(record)
    await writeFile(resolve(out, phone ? 'phone.json' : 'desktop.json'), JSON.stringify(record, null, 2))
    await page.close()
  }
} finally {
  try { await browser?.close() } finally { await close() }
}
