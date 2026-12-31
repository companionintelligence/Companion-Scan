// Synthetic account and camera, real local SQLite receipt and private task and pin routes. No device, real sign-in or public link.
// Run from the repository root with rendered room inputs, matching original scene plan JSON directory and a fresh output directory.
import path from 'node:path'
import * as fs from 'node:fs'
import os from 'node:os'
import assert from 'node:assert/strict'
import { createServer as stub } from 'node:http'
import { once } from 'node:events'
import { registerObservations } from '../../server/observations/routes.ts'
import { ObservationStore } from '../../server/observations/store.ts'
import { Hono } from 'hono'
import { chromium, webkit } from '@playwright/test'
import { createServer } from 'vite'

const [inputs, plans, output] = process.argv.slice(2)
assert(inputs && plans && output, 'Provide rendered room inputs, plans, and a new output directory')
fs.mkdirSync(output)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-work-'))
const api = stub((req, res) => {
  const responses = {
    '/authenticate/status': { enabled: false },
    '/projects': [],
    '/health': { ok: true },
    '/capabilities?versions=0': { pipelines: [] },
    '/project-locations': [],
  }
  res.writeHead(Object.hasOwn(responses, req.url) ? 200 : 404, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(responses[req.url] ?? {}))
})
api.listen(0, '127.0.0.1')
let vite
try {
  await once(api, 'listening')
  process.env.TAILSCALE_HOSTNAME = 'localhost'
  process.env.API_TARGET = 'http://127.0.0.1:' + api.address().port
  vite = await createServer({
    cacheDir: path.join(tmp, 'cache'),
    server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, watch: null },
  })
  await vite.listen()
  const base = vite.resolvedUrls.local[0]
  const drivers = { chromium, webkit }
  if (process.env.ENGINE) assert(Object.hasOwn(drivers, process.env.ENGINE))
  for (const [engine, driver] of Object.entries(drivers)) {
    if (process.env.ENGINE && process.env.ENGINE !== engine) continue
    const target = path.join(output, engine)
    fs.mkdirSync(target)
    const store = new ObservationStore(path.join(tmp, engine))
    const browser = await driver.launch()
    try {
      async function account(sub) {
        const app = new Hono()
        const owner = { sub, email: sub + '@test.invalid' }
        registerObservations(app, {
          store,
          owner: async () => owner,
          matches: (c) => c.req.header('X-Scan-Owner') === owner.sub,
          allowed: () => true,
        })

        const context = await browser.newContext({
          viewport: { width: 390, height: 844 },
          deviceScaleFactor: 1,
          isMobile: true,
          hasTouch: true,
          colorScheme: 'dark',
          ignoreHTTPSErrors: true,
          serviceWorkers: 'block',
        })
        const p = await context.newPage()
        await p.route('**/*', (route) =>
          new URL(route.request().url()).origin === new URL(base).origin ? route.continue() : route.abort(),
        )
        p.setDefaultTimeout(20000)
        p.on('pageerror', (e) => console.log('page error', e.stack?.split('\n').slice(0, 4).join(' ')))
        await p.routeWebSocket('**/*', () => {})
        await p.route('**/authenticate/status', (r) => r.fulfill({ json: { enabled: true } }))
        await p.route(/\/authenticate\/whoami(?:\?optional=1)?$/, (r) => r.fulfill({ json: owner }))
        await p.route('**/api/scan/obs**', async (r) => {
          const req = r.request()
          const resp = await app.request(req.url(), {
            method: req.method(),
            headers: req.headers(),
            body: req.postData() || undefined,
          })
          return r.fulfill({ status: resp.status, contentType: 'application/json', body: await resp.text() })
        })
        const button = (name) => p.getByRole('button', { name, exact: true })

        await p.goto(base + '?mock=xr8')
        await p.locator('#home-place-meta').waitFor({ timeout: 40000 })
        await p.locator('#home-ways-more').click()
        await p.locator('#home-quick-capture').click()
        await button('Inbox').waitFor()
        return { p, button, owner }
      }
      const { p, button, owner } = await account('sender')
      await p.getByLabel('Title', { exact: true }).fill('Private kitchen photo')
      await p.locator('[data-obs="photo"]').first().setInputFiles(path.join(inputs, 'Bedroom/first/kf-00003.jpg'))
      await p.locator('.obs-photo').waitFor()
      await p.getByLabel('Required detail').fill('Photograph the lower hinge on cabinet 3')
      await button('Add').click()
      await p.getByText('Saved on this device', { exact: true }).waitFor()
      await button('Send').click()
      await p.getByText(/Received by server/).waitFor()
      await button('Assign a task').click()
      console.log('owner ready', engine)
      const receiver = await account('receiver')
      await receiver.button('Inbox').click()
      await receiver.button('Team tasks').click()
      await receiver.button('Get receiving code').click()
      const code = await receiver.p.getByLabel('My receiving code').inputValue()
      await p.getByLabel('Receiving code', { exact: true }).fill(code)
      await button('Assign this text for 7 days').click()
      await button('Revoke task').waitFor()
      await receiver.p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await receiver.p.getByLabel('My receiving code').waitFor({ state: 'hidden' })
      await receiver.button('Refresh tasks').click()
      await receiver.button('Report done').waitFor()
      await receiver.p.screenshot({ path: path.join(target, 'received.png') })
      assert(!(await receiver.p.locator('body').innerText()).includes('Private kitchen photo'))
      await receiver.button('Report done').click()
      await receiver.p.getByText(/Reported done/).waitFor()
      await button('Refresh tasks').click()
      await p.getByText(/Reported done/).waitFor()
      await p.screenshot({ path: path.join(target, 'sent.png') })
      await button('Revoke task').click()
      await p.getByText('Access revoked.').waitFor()
      await receiver.button('Refresh tasks').click()
      await receiver.p.getByText(/No active tasks/).waitFor()
      assert.equal(store.read(owner, store.list(owner)[0].id, Date.now()).observation.checklist[0].review, 'needed')
      console.log('report and revoke passed', engine)
      const results = []
      for (const key of fs.readdirSync(plans).filter((key) => key.endsWith('.json'))) {
        const name = key.slice(0, -5)
        const stamp = Date.now() + results.length
        const media = fs.readFileSync(path.join(inputs, name, 'first/kf-00003.jpg'))
        const receipt = store.save(
          owner,
          {
            id: crypto.randomUUID(),
            updatedAt: stamp,
            capturedAt: stamp,
            title: name + ' · Manual test point',
            media: 'data:image/jpeg;base64,' + media.toString('base64'),
            checklist: [],
          },
          stamp,
        )
        assert(receipt)
        const text = fs.readFileSync(path.join(plans, key), 'utf8')
        const wall = JSON.parse(text).walls[0]
        const along = String(Math.floor(wall.lengthM * 400) / 1000)
        async function open() {
          await p.evaluate(
            async ({ text, name }) => {
              const { reviewFloorPlan } = await import('/src/viewer/floor-plan-review.ts')
              await reviewFloorPlan(new Response(text), name + '.glb', () => true)
            },
            { name, text },
          )
          await p.locator('.pr-pins summary').click()
          await p.locator('.pin-load').click()
          await p.locator('.pin-capture').waitFor()
          await p.locator('.pin-capture').selectOption(receipt.id)
        }
        async function close() {
          await p.locator('.pr-close').click()
          await p.locator('dialog.plan-review').waitFor({ state: 'detached' })
        }
        await open()
        assert(await p.locator('.pin-remove').isHidden())
        const svg = p.locator('.pin-wall-view svg')
        const size = await svg.boundingBox()
        await svg.click({ position: { x: size.width * 0.5, y: size.height * 0.35 } })
        assert.match(await p.locator('.pin-status').textContent(), /Preview only/)
        assert(Math.abs(Number(await p.locator('.pin-up').inputValue()) - (wall.topZ - wall.bottomZ) * 0.5) > 0.001)
        await p.locator('.pin-along').fill(along)
        await p.locator('.pin-up').fill('0.9')
        await p.locator('.pin-save').click()
        await p.getByText(/Pin saved on/).waitFor()
        await p.locator('.pin-up').fill('1.125')
        await p.locator('.pin-save').click()
        await p.getByText(/Pin saved on/).waitFor()
        await close()
        await open()
        assert.equal(await p.locator('.pin-along').inputValue(), along)
        assert.equal(await p.locator('.pin-up').inputValue(), '1.125')
        await p.locator('.pin-preview').click()
        await p.locator('.pin-source img').waitFor()
        const coords = await p.locator('.pin-coords').textContent()
        const overflow = await p.locator('.pr-pins').evaluate((e) => e.scrollWidth - e.clientWidth)
        if (overflow)
          console.log(
            await p
              .locator('.pr-pins *')
              .evaluateAll((items) =>
                items
                  .filter((e) => e.scrollWidth > e.clientWidth)
                  .map((e) => [e.className, e.scrollWidth, e.clientWidth]),
              ),
          )
        assert.equal(overflow, 0)
        assert.match(coords, /Scan XYZ/)
        results.push({ name, coords, overflow })
        console.log(name, coords, 'overflow', overflow)
        await p.setViewportSize({ width: 1200, height: 1200 })
        await p.locator('.pr-pins').screenshot({ path: path.join(target, name + '.png') })
        await close()
        await p.setViewportSize({ width: 390, height: 844 })
      }
      assert.equal(results.length, 9)
      fs.writeFileSync(path.join(target, 'results.json'), JSON.stringify(results, null, 2))
    } finally {
      store.close()
      await browser.close()
    }
  }
} finally {
  await vite?.close()
  api.close()
  fs.rmSync(tmp, { recursive: true, force: true })
}
