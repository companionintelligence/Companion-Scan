/** Run only from scripts/pico-guest-ask.sh. The guest's WebXR implementation owns the session. */
import { strict as assert } from 'node:assert'
import { execFile } from 'node:child_process'
import { realpath, stat, writeFile } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { promisify } from 'node:util'
import { chromium, expect } from '@playwright/test'

const [out, pid, avd, server] = process.argv.slice(2)
const run = promisify(execFile)
const target = 'emulator-5596'
const origin = 'https://127.0.0.1:59564'
const cdp = 'http://127.0.0.1:59339'
const site = await realpath(resolve(out, 'site'))
const report = { controls: [], session: null, passed: false }
const save = () => writeFile(resolve(out, 'result.json'), JSON.stringify(report, null, 2) + '\n')

async function cli(...args) {
  const { stdout } = await run('pico-cli', [...args, '--format', 'json'], { timeout: 60_000 })
  const response = JSON.parse(stdout)
  assert.equal(response.tool_status, 'SUCCESS')
  return response.data
}

async function guard() {
  assert.equal(process.env.ADB_SERVER_SOCKET, 'tcp:26347')
  assert.equal(process.env.ANDROID_ADB_SERVER_PORT, '26347')
  assert.equal(process.env.ANDROID_SERIAL, target)
  assert.equal((await run('lsof', ['-nP', '-iTCP:26347', '-sTCP:LISTEN', '-t'])).stdout.trim(), server)
  const guest = await cli('emulator', 'status', '--adb-device', target)
  assert.ok(guest.adbOnline && guest.adbDeviceId === target && guest.state.bootCompleted)
  assert.equal(guest.state.pid, Number(pid))
  assert.equal(guest.state.avd, avd)
}

async function press(label, prompt) {
  const pkg = ['--device', target, '--package', 'com.picoxr.browser', '--compact']
  await guard()
  const ui = await cli('interact', 'query', ...pkg)
  // Never grant by button caption alone. Only the two loopback prompts qualify.
  if (prompt) assert.equal(ui.content[0]?.name, '127.0.0.1:59564 wants to ' + prompt)
  const matches = ui.controls.filter(c => c.name === label && c.actions.some(a => a.id === 16))
  assert.equal(matches.length, 1, 'Expected one action for ' + label)
  await guard()
  const result = await cli('interact', 'act', ...pkg, '--node', matches[0].node, '--action-id', '16')
  assert.ok(result.performed && result.published && result.node === matches[0].node)
  report.controls.push({ label, operation: result.operationId })
  await save()
}

// Serve only this checkout to the one disposable browser tab. Keep service and Hub requests offline.
await guard()
const tabs = await (await fetch(cdp + '/json/list')).json()
assert.equal(tabs.length, 1)
assert.equal(tabs[0].url, origin + '/webxr.html')
const browser = await chromium.connectOverCDP(cdp)
try {
  const pages = browser.contexts().flatMap(c => c.pages())
  assert.equal(pages.length, 1)
  const page = pages[0]
  page.setDefaultTimeout(45_000)
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin || route.request().method() !== 'GET') return route.abort()
    const file = await realpath(resolve(site, url.pathname === '/' ? 'index.html' : '.' + url.pathname)).catch(() => null)
    if (!file?.startsWith(site + sep) || !(await stat(file)).isFile()) return route.fulfill({ status: 404 })
    return route.fulfill({ path: file })
  })
  // Observe native grants and real guest frames. Do not replace the XR runtime or feed mock data.
  await page.addInitScript(() => {
    if (!navigator.xr) return
    const request = navigator.xr.requestSession.bind(navigator.xr)
    navigator.xr.requestSession = async (mode, init) => {
      const session = await request(mode, init)
      const evidence = window.guestEvidence = {
        mode, granted: [...session.enabledFeatures], interaction: session.interactionMode,
        overlay: session.domOverlayState?.type ?? null, stereo: 0, frames: 0, surfaces: null,
      }
      const ref = await session.requestReferenceSpace('local')
      session.requestAnimationFrame(function observe(_time, frame) {
        const pose = frame.getViewerPose(ref)
        evidence.frames++
        if (pose?.views.length === 2) evidence.stereo++
        if (pose) evidence.surfaces = {
          planes: frame.detectedPlanes?.size ?? null, meshes: frame.detectedMeshes?.size ?? null,
          cameras: pose.views.filter(v => v.camera).length,
        }
        if (evidence.frames < 180) session.requestAnimationFrame(observe)
      })
      return session
    }
  })
  await page.goto(origin + '/webxr.html?xrscene=on&onboarding=0', { waitUntil: 'domcontentloaded' })
  const start = page.locator('#start-ar-btn')
  await expect(start).toBeEnabled({ timeout: 30_000 })
  assert.equal(new URL(page.url()).origin, origin)
  await start.click()
  await pause(1500)
  await press('Allow while visiting the site', 'create a 3D map of your surroundings and track camera position')
  await press('Allow while visiting the site', 'track your hands')
  await page.waitForFunction(() => window.guestEvidence?.stereo >= 30, null, { timeout: 60_000 })
  report.session = await page.evaluate(() => window.guestEvidence)
  assert.equal(report.session.mode, 'immersive-ar')
  assert.equal(report.session.interaction, 'world-space')
  assert.equal(report.session.overlay, null)

  async function step(label, outcome) {
    await press(label)
    await expect(page.getByText(outcome).first()).toBeVisible({ timeout: 20_000 })
    report.controls.at(-1).observed = outcome
    await save()
  }
  await press('Hide XR panel')
  await expect(page.getByRole('button', { name: 'Show XR panel' })).toBeVisible()
  await step('Ask Companion', 'Plan a room scan')
  await expect(page.getByRole('button', { name: 'Guide rescan' })).toBeVisible()
  await guard()
  if (process.env.PICO_GUEST_SCREENSHOT === '1') {
    await cli('capture', 'screenshot', '--device', target, '--out', resolve(out, 'ask.png'))
  }
  await step('Guide rescan', 'Practice 1 of 3')
  await step('Next', 'Practice 2 of 3')
  await step('Next', 'Practice 3 of 3')
  await expect(page.getByRole('button', { name: 'Next', exact: true })).toHaveCount(0)
  await press('Dismiss guide')
  await expect(page.getByText('Practice 3 of 3')).toBeHidden()
  report.session = await page.evaluate(() => window.guestEvidence)
  await step('Finish', 'Only the headset path')
  await expect(page.getByRole('button', { name: 'Save preview' })).toBeEnabled()
  report.passed = true
} finally {
  await save()
  await browser.close()
}
