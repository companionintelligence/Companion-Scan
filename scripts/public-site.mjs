#!/usr/bin/env node
/**
 * The public site's build. `npm run build:public-site` is `npm run build`, then this, which takes out of dist/ what
 * no published bundle carries, so that `wrangler pages deploy dist` (docs/operations/DEPLOY.md) puts up the site and
 * nothing else.
 *
 * `npm run build` itself keeps everything: a Scan server serves the same dist/ (`vite preview`, DEPLOY.md), and the
 * device tests that run against one fetch /test-fixtures/ from it (tests/ar-scan.spec.ts). The public site is a
 * published bundle like the apps, so it leaves out what they leave out, NATIVE_EXCLUDED in
 * scripts/native/build-web.mjs:
 * - the test fixtures;
 * - the device-test screenshots, which show a test machine's address bar;
 * - any model weights that download_models.py put in public/models, whose licence is unchecked.
 *
 * Until 2026-11-25 the deploy ran `npm run build` alone, so scan.ci.computer served /test-fixtures/ and
 * /real-camera-artifacts/.
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { NATIVE_EXCLUDED } from './native/build-web.mjs'

/** What the public site leaves out of dist/: the apps' list. Keys are paths in the bundle; values say why. */
export const PUBLIC_SITE_EXCLUDED = NATIVE_EXCLUDED

/** Takes PUBLIC_SITE_EXCLUDED out of `outDir`, and returns the names it removed. */
export function prunePublicSite(outDir) {
  const removed = []
  for (const name of Object.keys(PUBLIC_SITE_EXCLUDED)) {
    const path = join(outDir, name)
    if (!existsSync(path)) continue
    rmSync(path, { recursive: true, force: true })
    removed.push(name)
  }
  return removed
}

/** Give Pages a new URL when the CSS bytes change. Keep the file at the path the worker precaches for offline use. */
function versionStylesheet(outDir) {
  const version = bytes => createHash('sha256').update(bytes).digest('hex').slice(0, 12)
  const css = '/styles/app.css?v=' + version(readFileSync(join(outDir, 'styles/app.css')))

  // The editor bootstrap matches the link's exact URL and retries it once. Publish that pair together so a
  // returning visitor cannot get the old matcher from cache. Only the Pages copy of the bootstrap changes.
  const editor = join(outDir, 'editor-start.js')
  const start = readFileSync(editor, 'utf8')
  const updated = start.replace(/'\/styles\/app\.css(?:\?v=[a-f0-9]+)?([?&]retry=1)?'/g,
    (_, retry) => `'${css}${retry ? '&retry=1' : ''}'`)
  if (!updated.includes(`'${css}'`) || !updated.includes(`'${css}&retry=1'`)) throw new Error('Missing editor stylesheet retry')
  if (updated !== start) writeFileSync(editor, updated)

  for (const name of readdirSync(outDir)) {
    if (!name.endsWith('.html')) continue
    const file = join(outDir, name)
    const html = readFileSync(file, 'utf8')
    const tagged = html
      .replace(/href="\/styles\/app\.css(?:\?v=[a-f0-9]+)?"/g, `href="${css}"`)
      .replace(/src="\/editor-start\.js(?:\?v=[a-f0-9]+)?"/g, `src="/editor-start.js?v=${version(updated)}"`)
    if (tagged !== html) writeFileSync(file, tagged)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const outDir = resolve(process.argv[2] ?? 'dist')
  if (!existsSync(join(outDir, 'index.html'))) {
    console.error(`[public site] ${outDir} has no index.html: run npm run build first`)
    process.exit(1)
  }
  // A cached scanner can start without a network or a first-run health check.
  // Only mark the static artifact. A normal build can be served by a real Hub.
  const scanner = join(outDir, 'index.html')
  const html = readFileSync(scanner, 'utf8')
  const marker = '<meta name="scan-static-site" content="1">'
  if (!html.includes('</head>')) throw new Error('Missing scanner head in the public build')
  if (!html.includes(marker)) writeFileSync(scanner, html.replace('</head>', `${marker}\n  </head>`))
  versionStylesheet(outDir)
  for (const name of prunePublicSite(outDir)) console.log(`[public site] left out ${name}/: ${PUBLIC_SITE_EXCLUDED[name]}`)
}
