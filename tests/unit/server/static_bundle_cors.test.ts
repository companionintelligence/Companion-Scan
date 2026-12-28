/**
 * A file the static handler serves (main.ts, the production and Hub install) answers the same whoever asks: no
 * Access-Control-* header and no `Vary: Origin` (server/wp-a-static.ts dropCorsHeaders).
 *
 * The CORS layer used to put both on every answer, the bundle's files included. A page asks for its scripts with an Origin
 * header and the offline worker's install (public/sw.js) asks for the same files with none, so under `Vary: Origin` the
 * browser's cache could not give the worker the copies the page had just fetched. A first visit downloaded most of the
 * bundle twice. The API keeps its CORS headers: the phone and desktop apps call it from their own origin.
 *
 *   node --test tests/unit/server/static_bundle_cors.test.ts
 */
import { assertEquals } from './assert.ts'
import { startServer, type RunningServer } from './server_core_harness.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import { dropCorsHeaders, staticCacheControl } from '../../../server/wp-a-static.ts'
import * as fs from 'node:fs/promises'
import { after, before, test } from 'node:test'

/** The harness's host name (TAILSCALE_HOSTNAME), whose HTTPS origin the CORS layer allows. */
const ALLOWED = 'https://scan.test'
const FILES = ['/index.html', '/assets/index-3f9a1c.js', '/assets/index-3f9a1c.css', '/styles/app.css', '/sw.js', '/brand-mark.svg']

test('dropCorsHeaders: the CORS layer\'s headers go while any other Vary stays', () => {
  const headers = new Headers({
    'Access-Control-Allow-Origin': ALLOWED,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Expose-Headers': 'X-Scan-Engine,X-Inference-Ms',
    Vary: 'Accept-Encoding, Origin',
    'Cache-Control': 'public, max-age=86400',
  })
  dropCorsHeaders(headers)
  assertEquals([...headers.entries()], [['cache-control', 'public, max-age=86400'], ['vary', 'Accept-Encoding']])
  const onlyOrigin = new Headers({ Vary: 'origin' })
  dropCorsHeaders(onlyOrigin)
  assertEquals(onlyOrigin.get('Vary'), null, 'a Vary of Origin alone goes')
})

let bundle = ''
let server: RunningServer | null = null
before(async () => {
  // A stand-in bundle, with the names `npm run build` gives its files in dist/.
  bundle = await makeTempDir({ prefix: 'static-cors-' })
  await fs.mkdir(`${bundle}/assets`)
  await fs.mkdir(`${bundle}/styles`)
  for (const file of FILES) await fs.writeFile(`${bundle}${file}`, `/* ${file} */\n`)
  server = await startServer({ STATIC_DIR: bundle })
})
after(async () => {
  await server?.stop()
  if (bundle) await fs.rm(bundle, { recursive: true, force: true })
})

test('a file of the bundle answers the same with an Origin header or without one and varies on nothing', async () => {
  const own = `http://127.0.0.1:${server!.port}`
  for (const path of FILES) {
    for (const origin of [null, own, ALLOWED, 'https://elsewhere.example']) {
      const reply = await server!.get(path, origin ? { headers: { Origin: origin } } : {})
      const what = `${path} asked ${origin ? `from ${origin}` : 'with no Origin'}`
      assertEquals(reply.status, 200, what)
      assertEquals(reply.text, `/* ${path} */\n`, what)
      assertEquals(reply.headers.get('vary'), null, `${what}: Vary`)
      assertEquals(reply.headers.get('access-control-allow-origin'), null, `${what}: Access-Control-Allow-Origin`)
      assertEquals(reply.headers.get('access-control-allow-credentials'), null, `${what}: Access-Control-Allow-Credentials`)
      assertEquals(reply.headers.get('access-control-expose-headers'), null, `${what}: Access-Control-Expose-Headers`)
      assertEquals(reply.headers.get('cache-control'), staticCacheControl(path), `${what}: Cache-Control`)
    }
  }
})

test('the API keeps its CORS headers: an allowed origin is named back in an answer that varies on Origin', async () => {
  const reply = await server!.get('/health', { headers: { Origin: ALLOWED } })
  assertEquals(reply.status, 200)
  assertEquals(reply.headers.get('access-control-allow-origin'), ALLOWED)
  assertEquals(reply.headers.get('access-control-allow-credentials'), 'true')
  assertEquals(reply.headers.get('vary'), 'Origin')
  const refused = await server!.get('/health', { headers: { Origin: 'https://elsewhere.example' } })
  assertEquals(refused.headers.get('access-control-allow-origin'), null, 'an origin the layer refuses is not named')
  assertEquals(refused.headers.get('vary'), 'Origin')
  // A preflight for a bundle file is the layer's own answer and keeps its headers.
  const preflight = await server!.request('OPTIONS', '/assets/index-3f9a1c.js', {
    headers: { Origin: ALLOWED, 'Access-Control-Request-Method': 'GET' },
  })
  assertEquals(preflight.status, 204)
  assertEquals(preflight.headers.get('access-control-allow-origin'), ALLOWED)
})

test('a path with no file in the bundle is not found, with the layer\'s headers as before', async () => {
  const reply = await server!.get('/assets/missing-0000.js', { headers: { Origin: ALLOWED } })
  assertEquals(reply.status, 404)
  assertEquals(reply.headers.get('access-control-allow-origin'), ALLOWED)
  assertEquals(reply.headers.get('vary'), 'Origin')
})
