/**
 * The pinned Playwright can install its browsers with the Node this repository runs on (.node-version). 1.59.0 could not:
 * under Node 26 it downloaded a browser and never finished unpacking it, so `npx playwright install` hung.
 *
 * Its own installer is run for ffmpeg, the smallest thing it installs, into a temporary folder. The archive is made here and
 * served from this computer, so nothing is downloaded.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/playwright_install.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'

const CLI = fileURLToPath(new URL('../../../node_modules/@playwright/test/cli.js', import.meta.url))

test('the pinned Playwright installs a browser\'s files with this Node, and comes to an end', async () => {
  const program = randomBytes(300_000)
  // What each system's archive holds, winldd's among them, which Windows gets as well.
  const archive = zipSync(Object.fromEntries(['ffmpeg-linux', 'ffmpeg-mac', 'ffmpeg-win64.exe', 'PrintDeps.exe'].map((name) => [name, program])), { level: 0 })
  const server = createServer((_req, res) => res.writeHead(200, { 'Content-Length': archive.length }).end(archive)).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const browsers = mkdtempSync(join(tmpdir(), 'playwright-install-'))
  try {
    const env = { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsers, PLAYWRIGHT_DOWNLOAD_HOST: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
    const { stopped, output } = await new Promise<{ stopped: boolean; output: string }>((resolve) => {
      execFile(process.execPath, [CLI, 'install', 'ffmpeg'], { env, timeout: 60_000 }, (error, stdout, stderr) => {
        resolve({ stopped: error?.killed === true, output: `${error ? `${error.message}\n` : ''}${stdout}${stderr}` })
      })
    })
    assert.equal(stopped, false, `still installing after a minute:\n${output}`)
    const [installed] = globSync('ffmpeg-*/ffmpeg-*', { cwd: browsers })
    assert.ok(installed, output)
    assert.deepEqual(readFileSync(join(browsers, installed)), program)
  } finally {
    server.close()
    server.closeAllConnections()
    rmSync(browsers, { recursive: true, force: true, maxRetries: 5 })
  }
})
