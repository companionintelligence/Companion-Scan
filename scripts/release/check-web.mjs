#!/usr/bin/env node
// Boot the real server on loopback with mock inference and temporary storage.
// Assert byte identity so an HTML fallback with HTTP 200 cannot masquerade as a bundle.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { startServer } from '../../tests/unit/server/server_core_harness.ts'
import { appVersions, versionProblems } from '../native/check-versions.mjs'

assert.equal(process.argv.length, 3, 'Usage: check-web.mjs path/to/dist')
const root = resolve(process.argv[2])
assert.deepEqual(versionProblems(), [])
const api = await startServer({ LISTEN_HOST: '127.0.0.1', STATIC_DIR: root, SCAN_MASK_AUTO: '0' })
try {
  const health = (await api.get('/health')).json()
  assert.equal(health.status, 'ok')
  assert.equal(health.version, Object.values(appVersions())[0])
  assert.equal(health.captureProtocol?.discovery, '/api/scan/v1')
  const origin = 'http://127.0.0.1:' + api.port
  const checked = new Set()
  async function check(route) {
    const url = new URL(route, origin)
    assert.equal(url.origin, origin)
    if (checked.has(url.pathname)) return
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) })
    assert.equal(response.status, 200, route)
    const payload = Buffer.from(await response.arrayBuffer())
    assert(payload.length && payload.equals(await readFile(resolve(root, file))), 'Incorrect body for ' + file)
    checked.add(url.pathname)
    if (file.endsWith('.html')) {
      assert.match(response.headers.get('content-type') || '', /^text\/html/)
      const refs = payload.toString().matchAll(/\b(?:src|href)="(\/?assets\/[^"]+)"/g)
      for (const [, ref] of refs) await check(ref)
    }
  }
  for (const entry of ['/', '/viewer.html', '/room-proposal.html', '/room-compare.html', '/scanner.html', '/pair.html', '/agents.html', '/webxr.html',
    '/quest.html', '/xr-world.html', '/icon-192.png', '/manifest.json', '/sw.js']) await check(entry)
  assert(checked.size > 11, 'No linked assets exercised')
  console.log(JSON.stringify({ server: health.version, checked: checked.size, files: [...checked] }, null, 2))
} finally {
  await api.stop()
}
