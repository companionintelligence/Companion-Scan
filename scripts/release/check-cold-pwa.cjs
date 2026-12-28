// Run from a Companion-Scan checkout after npm run build. No access to live accounts.
const { chromium } = require(require.resolve('playwright', { paths: [process.cwd()] }))
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const root = path.resolve(process.argv[2] || 'dist')
if (!fs.existsSync(path.join(root, 'sw.js'))) throw Error('Build the browser distribution first')
const types = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
}
async function test(browser, redirect, warm) {
  const row = { redirect, warm, start: '/?source=pwa' }
  const server = http.createServer((req, res) => {
    let url = new URL(req.url, 'http://localhost')
    let name = url.pathname
    if (redirect && (name === '/index.html' || name === '/scanner.html')) {
      res.writeHead(308, { location: (name === '/index.html' ? '/' : '/scanner') + url.search }).end()
      return
    }
    if (name === '/') name = '/index.html'
    if (name === '/scanner') name = '/scanner.html'
    const f = path.resolve(root, '.' + name)
    if (
      req.method !== 'GET' ||
      !f.startsWith(root + path.sep) ||
      !fs.statSync(f, { throwIfNoEntry: false })?.isFile()
    ) {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' })
    fs.createReadStream(f).pipe(res)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const origin = 'http://127.0.0.1:' + server.address().port
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  try {
    await ctx.route('**/*', (r) => (new URL(r.request().url()).origin === origin ? r.continue() : r.abort()))
    const p = await ctx.newPage()
    await p.goto(origin + row.start, { waitUntil: 'load' })
    await p.waitForFunction(() => navigator.serviceWorker?.controller?.state === 'activated', null, {
      timeout: 20000,
    })
    if (warm) await p.reload({ waitUntil: 'load' })
    await p.waitForTimeout(2000)
    const stats = () =>
      p.evaluate(async () => {
        const files = (
          await Promise.all(
            (await caches.keys()).map(async (k) =>
              (await (await caches.open(k)).keys()).map((r) => new URL(r.url).pathname),
            ),
          )
        ).flat()
        return {
          scripts: files.filter((p) => p.startsWith('/assets/') && p.endsWith('.js')).length,
          mounted: !!document.querySelector('.fp-page'),
          bodyChars: document.body.innerText.trim().length,
          ui: document.querySelectorAll('[class*="fp-"]').length,
        }
      })
    row.online = await stats()
    server.close()
    server.closeAllConnections()
    await ctx.setOffline(true)
    let bad = 0
    p.on('requestfailed', (r) => {
      if (r.resourceType() === 'script') bad++
    })
    const res = await p.reload({ waitUntil: 'load', timeout: 12000 })
    await p.waitForTimeout(1500)
    row.offline = {
      ...(await stats()),
      status: res.status(),
      fromWorker: res.fromServiceWorker(),
      failedScripts: bad,
    }
  } catch (e) {
    row.error = String(e.message).split('\n')[0]
  } finally {
    await ctx.close()
    if (server.listening) {
      server.closeAllConnections()
      server.close()
    }
  }
  return row
}
;(async () => {
  const b = await chromium.launch()
  try {
    const rows = []
    for (const r of [false, true]) for (const w of [false, true]) rows.push(await test(b, r, w))
    console.log(JSON.stringify(rows, null, 2))
    if (
      rows.some(
        (r) =>
          r.error || !r.offline.fromWorker || r.offline.failedScripts || !r.offline.mounted || !r.offline.scripts,
      )
    )
      process.exitCode = 1
  } finally {
    await b.close()
  }
})()
