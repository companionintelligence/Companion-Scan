#!/usr/bin/env node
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
  console.log(JSON.stringify({ title, cachedEntries: paths.length, serverStopped: true, offlineReload: true }))
} finally {
  try { await browser?.close() } finally { if (running) await api.stop() }
}
