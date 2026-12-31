// Use a local Vite dev server only for the UI. Intercept fixture media and all app API requests.
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
export async function capture({ scan, output }) {
  const cache = join(output, 'work', 'ui')
  mkdirSync(cache, { recursive: true })
  const req = createRequire(scan + '/package.json')
  const { chromium } = req('playwright')
  const { createServer } = await import(req.resolve('vite'))
  const temp = mkdtempSync(join(cache, 'vite-'))
  const app = await createServer({
    root: scan,
    configFile: false,
    envFile: false,
    cacheDir: temp,
    server: { host: '127.0.0.1', port: 0, hmr: false, open: false, watch: null },
    logLevel: 'error',
  })
  let browser
  try {
    await app.listen()
    const url = app.resolvedUrls.local[0]
    const origin = new URL(url).origin
    browser = await chromium.launch({
      args: ['--disable-background-timer-throttling', '--no-first-run', '--disable-renderer-backgrounding'],
    })
    const shots = {}
    let active, tags
    const blocked = []
    const routes = {
      '/projects': [],
      '/capabilities': { pipelines: [{ id: 'ingest', status: 'ready' }] },
      '/health': { status: 'ok', engineLoadState: 'ready' },
      '/scans': [],
      '/worlds': [
        { shareSlug: 'studio', name: 'Design studio', scanCount: 2 },
        { shareSlug: 'store', name: 'Storage room', scanCount: 1 },
      ],
      '/worlds/studio/members': { assigned: true, scans: 2, enabled: true, members: [] },
    }
    async function intercept(r) {
      const request = r.request(),
        u = new URL(request.url()),
        p = u.pathname
      if (u.origin !== origin) {
        blocked.push(u.hostname)
        return r.abort()
      }
      if (p === '/test-fixtures/xr8-mock.js') {
        const js = readFileSync(scan + '/public' + p, 'utf8')
          .replace(
            'function currentPose() {',
            'function currentPose(){return {position:{x:0,y:1.5,z:2.4},rotation:{x:0,y:0,z:0,w:1}};',
          )
          .replace('function worldPoints() {', 'function worldPoints() {return [];')
          .replace('hitTest: function (x, y) {', 'hitTest: function(x,y){return [];')
          .replace('fy: 400', 'fy: 180')
        return r.fulfill({ contentType: 'application/javascript', body: js })
      }
      if (p === '/capture/ask') {
        const seen = request.postDataJSON()
        console.log('scripted response for', seen.live?.observations)
        if (!seen.live?.observations?.some((o) => o.kind === active.target))
          throw Error('No matching tag ' + active.target)
        return r.fulfill({
          json: {
            answer: active.answer,
            mode: 'evidence',
            evidence: seen.live.observations.map(
              (t) => t.kind + ' · ' + t.count + (t.uncertain ? ' (' + t.uncertain + ' uncertain)' : ''),
            ),
            actions: [{ id: 'find:' + active.target }],
          },
        })
      }
      if (p === '/api/mcp')
        return r.fulfill({
          status: 401,
          json: { jsonrpc: '2.0', error: { code: -32001, message: 'Companion Scan needs a key.' }, id: null },
        })
      if (routes[p]) return r.fulfill({ json: routes[p] })
      if (
        request.method() !== 'GET' ||
        (['fetch', 'xhr'].includes(request.resourceType()) && !p.includes('.'))
      )
        return r.fulfill({ json: [] })
      return r.continue()
    }
    const take = async (page, key) => {
      await page.evaluate(() => document.fonts.ready)
      await page.waitForTimeout(310)
      const data = await page.screenshot({ path: cache + '/' + key + '.png', animations: 'disabled' })
      shots[key] = data.length
      console.log(key, data.length)
    }
    const init = async (p) => {
      p.setDefaultTimeout(45000)
      p.on('pageerror', (e) => blocked.push(e.message.slice(0, 170)))
      await p.route('**/*', intercept)
      await p.addInitScript(() => {
        localStorage.setItem('companion-scan-auto-capture', 'off')
        localStorage.setItem('companion-scan-onboarded', '1')
        localStorage.setItem('vite-ui-theme', 'dark')
      })
    }
    const desktop = await browser.newPage({
      serviceWorkers: 'block',
      viewport: { width: 480, height: 820 },
      deviceScaleFactor: 2.5,
      colorScheme: 'dark',
    })
    await init(desktop)
    await desktop.goto(origin + '/agents.html?world=studio')
    await desktop.locator('#places input[type=radio]').first().waitFor()
    await desktop.locator('#places input[type=radio]').first().check()
    await desktop.locator('#grant-days').selectOption('7')
    assert.equal(await desktop.locator('#grant-days').inputValue(), '7')
    assert.ok(await desktop.locator('#places input[type=radio]').first().isChecked())
    await take(desktop, 'access')
    await desktop.getByRole('tab', { name: 'Hermes' }).click()
    await desktop.locator('#agent-heading').evaluate((el) => el.scrollIntoView({ block: 'start' }))
    assert.equal(await desktop.locator('#grant-days').inputValue(), '7')
    await take(desktop, 'clients')
    await desktop.close()
    for (const sample of [
      {
        name: 'studio',
        target: 'monitor',
        question: 'What did I tag at my desk?',
        answer: 'Two possible matches. Check the monitor and chair.',
      },
      { name: 'window', target: 'telescope' },
    ]) {
      active = sample
      const p = await browser.newPage({
        serviceWorkers: 'block',
        viewport: { width: 396, height: 858 },
        // Newer Chromium asks the page for motion access, and the headless one grants nothing by itself (tests/support/walk-permissions.ts).
        permissions: ['camera', 'accelerometer', 'gyroscope'],
        deviceScaleFactor: 2.5,
        isMobile: true,
        hasTouch: true,
        colorScheme: 'dark',
      })
      await init(p)
      tags = (sample.name === 'studio' ? ['chair', 'monitor'] : ['pillow', 'telescope']).map((label, i) => ({
        label,
        x: i * 0.6 - 0.3,
        y: 1.5,
        z: 0.4,
        fallback: true,
        confidence: 0.59,
      }))
      await p.goto(origin + '/?mock=xr8', { waitUntil: 'domcontentloaded' })
      await p.locator('#start-ar-btn').waitFor()
      await p.locator('#start-ar-btn').click()
      await p.locator('#camera-hud').waitFor()
      await p.waitForTimeout(650)
      const skip = p.getByRole('button', { name: 'Not now', exact: true })
      if (await skip.isVisible()) await skip.click()
      await p.evaluate((t) => window.__playwright_hooks.placeThings(t), tags)
      await p.locator('#things-btn[aria-label="Things, 2"]').waitFor()
      const shot = (name) => take(p, sample.name + '-' + name)

      await p.locator('.walk-companion').getByRole('button', { name: 'Ask Companion' }).tap()
      const chat = p.getByRole('dialog', { name: 'Ask Companion' })
      if (sample.name === 'window') {
        await shot('open')
        await chat.getByRole('button', { name: 'Find a tag' }).tap()
        await shot('picker')
        await chat.getByRole('searchbox').fill('tel')

        await chat.getByRole('button', { name: /telescope/ }).tap()
      } else {
        await chat.getByRole('textbox', { name: 'Question' }).fill(sample.question)
        await shot('ask')
        await chat.getByRole('button', { name: 'Send question' }).tap()
        await chat.getByText(sample.answer, { exact: true }).waitFor()

        await chat.getByText('Scene evidence (2)').tap()
        for (const label of ['chair', 'monitor'])
          await chat.getByText(label + ' · 1 (1 uncertain)', { exact: true }).waitFor()
        await shot('evidence')
        await chat
          .getByRole('button', { name: 'Find ' + sample.target, exact: true })
          .last()
          .tap()
      }
      await p.locator('.is-companion-match .fp-ar-dot').first().waitFor()
      await p
        .getByRole('region', { name: 'Companion guide' })
        .getByText(/Try a side view/)
        .waitFor()

      await p.close()
    }
    assert.deepEqual(blocked, [])
    const git = (...args) => execFileSync('git', ['-C', scan, ...args], { encoding: 'utf8' }).trim()
    writeFileSync(
      cache + '/capture.json',
      JSON.stringify(
        {
          base: git('rev-parse', 'HEAD'),
          modified: git(
            'diff',
            '--name-only',
            'HEAD',
            '--',
            'src',
            'public',
            'styles',
            'index.html',
            'agents.html',
          )
            .split('\n')
            .filter(Boolean),
          chromium: browser.version(),
          shots,
          blocked: [...new Set(blocked)],
        },
        null,
        2,
      ),
    )
  } finally {
    await browser?.close()
    await app.close()
    rmSync(temp, { recursive: true, force: true })
  }
}
