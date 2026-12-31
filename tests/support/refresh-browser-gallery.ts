/** Optional browser surfaces. No Scan server, account, device inputs or issued credentials. */
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { chromium, expect } from '@playwright/test'
import { createServer } from 'vite'

const output = 'docs/images/screens/browser'
await mkdir('.test-run', { recursive: true })
const stage = await mkdtemp(resolve('.test-run/browser-gallery-'))
const app = await createServer({
  configFile: false, envDir: false, cacheDir: join(stage, 'cache'),
  server: { host: '127.0.0.1', port: 48627, hmr: false, open: false },
})
const files: string[] = []
try {
  await app.listen()
  const origin = app.resolvedUrls!.local[0]!
  const browser = await chromium.launch()
  try {
    for (const [name, path, width, height] of [
      ['agents', 'agents.html', 1280, 900],
      ['pair', 'pair.html?enter=1', 393, 852],
      ['explore', 'explore.html?local=1', 1280, 800],
      ['compass-bench', 'compass-bench.html', 820, 1180],
      ['camera-check', 'camera-check.html', 393, 852],
      ['locar-viewer', 'locar-viewer.html', 393, 852],
    ] as const) {
      const page = await browser.newPage({ viewport: { width, height }, serviceWorkers: 'block' })
      const failures: string[] = []
      page.on('pageerror', e => failures.push(e.message))
      await page.route('**/*', route => {
        const request = route.request()
        const url = new URL(request.url())
        if (url.origin !== new URL(origin).origin || request.method() !== 'GET') {
          failures.push('Blocked ' + request.method() + ' ' + url.pathname)
          return route.abort()
        }
        if (url.pathname === '/authenticate/status') return route.fulfill({ json: { enabled: true } })
        if (url.pathname === '/worlds') return route.fulfill({ json: [
          { shareSlug: 'project-studio', projectId: 'studio', name: 'Sample studio', scanCount: 2 },
        ] })
        if (url.pathname === '/project-locations') return route.fulfill({ json: [] })
        if (url.pathname === '/memory/status') return route.fulfill({ json: { enabled: false } })
        return route.continue()
      })
      await page.addInitScript(() => {
        navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Permission denied', 'NotAllowedError') }
        navigator.mediaDevices.enumerateDevices = async () => []
      })
      await page.goto(new URL(path, origin).href)
      if (name === 'agents') await expect(page.locator('#places')).toContainText('Sample studio')
      if (name === 'pair') {
        await expect(page.locator('#code')).toBeVisible()
        await expect(page.locator('#code')).toHaveValue('')
      }
      if (name === 'explore') await expect(page.locator('#file')).toHaveCount(1)
      if (name === 'camera-check') await expect(page.locator('#out')).toContainText('NotAllowedError')
      if (name === 'compass-bench') await expect(page.locator('#src')).toContainText('waiting')
      if (name === 'locar-viewer') await expect(page.getByRole('button', { name: 'OK', exact: true })).toBeVisible()
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      await page.screenshot({ path: join(stage, name + '.png'), fullPage: true, animations: 'disabled' })
      expect(failures).toEqual([])
      files.push(name + '.png')
      console.log('Checked', name)
      await page.close()
    }
  } finally { await browser.close() }
} finally { await app.close() }
await mkdir(output, { recursive: true })
for (const file of files) await copyFile(join(stage, file), join(output, file))
await rm(stage, { recursive: true, force: true })
