/**
 * The static handler's Cache-Control (server/wp-a-static.ts), for the pages and the one stylesheet they link.
 *
 * Before the stylesheet was one file (public/styles/app.css), each page carried its own styles, and a page is `no-cache`: a release
 * reached a returning visitor on their next load, styles and all. The stylesheet is one address in every release (it is not hashed,
 * as the bundle's files are), and served for a day like any other file it let a visitor load a new page drawn with last release's
 * styles, for up to a day.
 *
 *   node --test tests/unit/server/server_core_static_cache.test.ts
 */
import { assert, assertEquals } from './assert.ts'
import { staticCacheControl } from '../../../server/wp-a-static.ts'
import { REPO_ROOT } from '../../../server/repo-root.ts'
import * as fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const ASK_AGAIN = 'no-cache'
const A_DAY = 'public, max-age=86400'

test('static cache: every page, and the one stylesheet, is asked for again on a load', () => {
  for (const path of ['/index.html', '/viewer.html', '/scanner.html', '/webxr.html', '/smoke.html', '/404.html', '/PAIR.HTML', '/styles/app.css']) {
    assertEquals(staticCacheControl(path), ASK_AGAIN, path)
  }
})

test('static cache: a file whose address changes with it, and an asset, is kept for a day', () => {
  for (const path of ['/assets/index-3f9a1c.js', '/assets/index-3f9a1c.css', '/icon-192.png', '/manifest.json', '/sw.js', '/xr.js', '/draco/draco_decoder.wasm', '/brand-mark.svg']) {
    assertEquals(staticCacheControl(path), A_DAY, path)
  }
})

test('static cache: only the one stylesheet, not a path that merely ends like it', () => {
  for (const path of ['/styles/app.css.map', '/styles/other.css', '/x/styles/app.css', '/styles/app.css/x']) {
    assertEquals(staticCacheControl(path), A_DAY, path)
  }
})

test('static cache: main.ts asks the rule, and the page that links the stylesheet is the stylesheet\'s own path', async () => {
  const read = (rel: string) => fs.readFile(fileURLToPath(new URL(rel, REPO_ROOT)), 'utf8')
  const [main, index, sw] = await Promise.all([read('server/main.ts'), read('index.html'), read('public/sw.js')])
  assert(main.includes("'Cache-Control': staticCacheControl(p)"), 'the server static handler')
  assert(!main.includes("'public, max-age=86400'"), 'main.ts has no cache rule of its own beside it')
  // The path the rule names is the one the pages link and the worker asks the network for first.
  assert(index.includes('<link rel="stylesheet" href="/styles/app.css"'), 'the scanner links the stylesheet at the rule\'s path')
  assert(sw.includes("const STYLESHEET_PATH = '/styles/app.css'"), 'the worker names the same path')
})

test('updated simulator layers are revalidated without affecting other model paths', () => {
  for (const file of ['manifest.json', 'rooms/Room/points.glb', 'rooms/Room/nerf.mp4']) {
    assertEquals(staticCacheControl('/atlas/' + file), 'private, no-cache')
    assertEquals(staticCacheControl('/other/atlas/' + file), A_DAY)
  }
})
