#!/usr/bin/env node
import { trainedFixture } from '../../tests/support/trained-room.ts'
// The regular conversation fixtures intentionally block workers. Exercise a real worker here.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { startServer } from '../../tests/unit/server/server_core_harness.ts'

assert.equal(process.argv.length, 3, 'Usage: check-pwa.mjs path/to/dist')
const api = await startServer({
  LISTEN_HOST: '127.0.0.1', STATIC_DIR: resolve(process.argv[2]), SCAN_MASK_AUTO: '0',
})
const origin = 'http://127.0.0.1:' + api.port
let running = true
let browser
try {
  browser = await chromium.launch()
  const context = await browser.newContext({ serviceWorkers: 'allow' })
  await context.route('**/*', route =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  const page = await context.newPage()
  const initial = await page.goto(origin + '/scanner.html', { waitUntil: 'load' })
  assert.equal(initial.status(), 200)
  await page.waitForFunction(() => navigator.serviceWorker?.controller?.state === 'activated')
  const script = await page.evaluate(() => navigator.serviceWorker.controller.scriptURL)
  assert.equal(script, origin + '/sw.js')
  const warm = await page.reload({ waitUntil: 'load' })
  assert(warm.fromServiceWorker())
  const title = await page.title()
  assert(title.length > 0)
  await page.locator('#start-ar-btn').waitFor({ state: 'attached' })
  await page.evaluate(() => fetch('/health').then(res => res.status === 200 || Promise.reject(Error('Health unavailable'))))
  await api.stop()
  running = false
  await context.setOffline(true)
  const offline = await page.reload({ waitUntil: 'load' })
  assert(offline.fromServiceWorker() && offline.ok(), 'Offline shell did not come from the worker')
  assert.equal(await page.title(), title)
  await page.locator('#start-ar-btn').waitFor({ state: 'attached' })
  const paths = await page.evaluate(async () => {
    const result = []
    for (const name of await caches.keys()) {
      for (const request of await (await caches.open(name)).keys()) result.push(new URL(request.url).pathname)
    }
    return result
  })
  for (const file of ['/scanner.html', '/styles/app.css', '/viewer.html']) assert(paths.includes(file), file)
  assert(!paths.includes('/health'), 'Health responses must stay out of the offline shell')
  // Neither room page has been visited. Cached markup alone cannot open a file.
  for (const [route, multiple] of [['/room-proposal.html', false], ['/room-compare', true]]) {
    const firstVisit = await page.goto(origin + route, { waitUntil: 'load' })
    assert(firstVisit?.fromServiceWorker() && firstVisit.ok(), route)
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 8000 }),
      page.locator('#open').click({ timeout: 8000 }),
    ])
    assert.equal(chooser.isMultiple(), multiple, route)
    await chooser.setFiles([])
    if (route === '/room-proposal.html') {
      // The separate renderer and its Spark dependency must be in the
      // first-install cache, not just the HTML and file chooser.
      await page.locator('#trained-files').setInputFiles(trainedFixture().pair())
      await page.locator('#trained-reset:enabled').waitFor({ timeout: 45_000 })
      await page.locator('#trained-close').click()
    }
  }
  console.log(JSON.stringify({ title, offlineRoomPickers: 2, cachedEntries: paths.length, serverStopped: true, offlineReload: true }))
} finally {
  try { await browser?.close() } finally { if (running) await api.stop() }
}
