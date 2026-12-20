/** Local non-Studio preview. The bridge is installed at serve time only, never in a built page. */
import { parseArgs } from 'node:util'
import { createServer } from 'vite'
import { startServer } from '../tests/unit/server/server_core_harness.ts'

export async function startPreview(port) {
  // The Desktop proxy and Vite use different ports on the same loopback host.
  // Automated runs use a literal address. A second Vite on IPv4 :5173 can
  // otherwise intercept a localhost WebSocket while HTTP resolves to IPv6.
  const host = port === 0 ? '127.0.0.1' : 'localhost'
  const api = await startServer({ LISTEN_HOST: '127.0.0.1', ALLOWED_ORIGIN_PREFIX: 'http://' + host })
  let app
  const close = async () => {
    try { await app?.close() } finally { await api.stop() }
  }
  try {
    Object.assign(process.env, {
      TAILSCALE_HOSTNAME: 'localhost', SCAN_XR_DESKTOP: '1', VITE_DISABLE_PWA: '1', VITE_API_BASE: '',
      API_TARGET: 'http://127.0.0.1:' + api.port,
    })
    app = await createServer({
      // Running another Scan build in parallel must not re-optimize this
      // preview's dependencies and reload the user in the middle of a walk.
      cacheDir: 'node_modules/.vite-xr8-preview',
      // Keep Vite's socket listener alive. An unanswered client upgrade can
      // block subsequent /events and /rtc-signal connections in Chromium.
      server: { host, port: port || 8888, strictPort: port !== 0, watch: null, open: false },
      plugins: [{
        name: 'scan-8thwall-desktop',
        apply: 'serve',
        transformIndexHtml(html, ctx) {
          if (ctx.path !== '/index.html') return html
          return [{ tag: 'script', injectTo: 'head-prepend', attrs: {
            src: 'https://cdn.jsdelivr.net/npm/@8thwall/ecs@3.2.1/dev8/dev8.js',
            integrity: 'sha384-C+5HOSA1W5u2CVNQLGL1ZOZXAxlPxKwz+RxPhMaB4ngLpfHwL/Vn4cZ4P9ZzkcK+',
            crossorigin: 'anonymous',
          } }]
        },
      }],
    })
    await app.listen()
    return { app, close }
  } catch (error) {
    await close()
    throw error
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { port: { type: 'string' } } })
  const value = values.port ?? process.env.PORT ?? '8888'
  if (!/^\d{1,5}$/.test(value) || Number(value) < 1 || Number(value) > 65535) throw new Error('Expected a TCP port from 1 to 65535')
  const { app, close } = await startPreview(Number(value))
  try {
    console.log('8th Wall preview • Temporary Scan API with simulated inference. Saves expire when this server stops.')
    app.printUrls()
    await new Promise(resolve => {
      for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, resolve)
    })
  } finally {
    await close()
  }
}
