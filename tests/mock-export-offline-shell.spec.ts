/**
 * The phone and desktop apps keep an upload made offline, and send it later (wave 14, ticket 0003, F-15).
 *
 * The apps have no service worker, so the scanner runs the worker's queue in the page there
 * (src/page-upload-queue.ts). This drives the real install, the real IndexedDB store and the real replay in a
 * browser: a Capacitor shell is faked before any page script runs (as tests/mock-native-ar.spec.ts does), the
 * worker is blocked so the page queue is the only queue, and the network is cut for /upload-scan.
 *
 * Run: npx playwright test --project=chromium-mock mock-export-offline-shell
 */
import { test, expect, type Page } from '@playwright/test'
import { SCAN_SERVER_KEY, SHELL_SESSION_KEY } from '../src/shared/storage-keys'
import type { QueuedRequest } from '../src/page-upload-queue'

// The page queue is the only queue here, as in an app: a worker would take the request first.
test.use({ serviceWorkers: 'block' })

/** The rows in the queue database the worker and the page queue share. */
function queuedRows(page: Page): Promise<Array<Pick<QueuedRequest, 'id' | 'url' | 'headers' | 'destination'>>> {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('companion-scan-offline-queue', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('requests', { keyPath: 'id' })
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const tx = open.result.transaction('requests', 'readonly')
      const all = tx.objectStore('requests').getAll()
      all.onsuccess = () => {
        resolve(all.result.map(({ id, url, headers, destination }: QueuedRequest) => ({ id, url, headers, destination })))
        open.result.close()
      }
      all.onerror = () => reject(all.error)
    }
  }))
}

test.describe('an upload made offline in an app', () => {
  test.setTimeout(90_000)

  test('is kept in IndexedDB and sent only for its owner on reconnect', async ({ page }) => {
    await page.addInitScript(({ server, session }) => {
      // An Android shell with no ScanAR plugin: the scanner takes the web runtime (?mock=xr8), and isNativeShell() is true.
      ;(window as unknown as Record<string, unknown>).Capacitor = {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
        Plugins: {},
      }
      // A shell needs a selected server and a verified owner before the network goes away.
      localStorage.setItem(server, location.origin)
      if (!localStorage.getItem(session)) localStorage.setItem(session, 'test-a')
    }, { server: SCAN_SERVER_KEY, session: SHELL_SESSION_KEY })
    await page.route(/\/authenticate\/whoami(?:\?optional=1)?$/, route => {
      const auth = route.request().headers().authorization
      if (auth === 'Bearer test-b') return route.fulfill({ json: { sub: 'user-b' } })
      if (auth === 'Bearer test-a' || auth === 'Bearer renewed-a') return route.fulfill({ json: { sub: 'user-a' } })
      return route.fulfill({ status: 401, json: {} })
    })
    // Offline, for the scan upload only.
    let online = false
    const delivered: Array<{ auth?: string, body: string | null }> = []
    await page.route('**/upload-scan', async (route) => {
      if (!online) return route.abort('internetdisconnected')
      delivered.push({ auth: route.request().headers().authorization, body: route.request().postData() })
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ filename: 'room-scan.glb' }) })
    })

    await page.goto('/?mock=xr8')
    // The queue is installed during the boot, before the Start button is made ready.
    await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
    await expect(page.locator('#start-screen')).toHaveAttribute('data-probe', 'settled')

    const upload = (body: string) => page.evaluate(async bytes => {
      const response = await fetch('/upload-scan', { method: 'POST', body: bytes, headers: { Authorization: 'Bearer not-stored' } })
      return { status: response.status, queued: response.headers.get('X-Companion-Queued-Offline'), body: await response.json() }
    }, body)
    const reconnect = async () => {
      online = true
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
    }
    const answer = await upload('glb-a')
    expect(answer.status, 'the worker\'s answer for a queued write').toBe(202)
    expect(answer.queued).toBe('1')
    expect(answer.body).toMatchObject({ ok: false, queuedOffline: true })

    const rows = await queuedRows(page)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.id).toMatch(/^\d+-scan-[a-z0-9]+$/)
    expect(rows[0]!.url).toMatch(/\/upload-scan$/)
    expect(rows[0]!.destination).toEqual({ server: new URL(page.url()).origin, subject: 'user-a' })
    expect(rows[0]!.headers.map(([name]) => name.toLowerCase()), 'no token in IndexedDB').not.toContain('authorization')
    await expect(page.locator('#autosave-status')).toHaveText('Saved offline - sync pending')

    // Prove a replay actually ran for B, while A's upload stayed untouched.
    await page.evaluate(key => localStorage.setItem(key, 'test-b'), SHELL_SESSION_KEY)
    await page.reload()
    await expect(page.locator('#start-screen')).toHaveAttribute('data-probe', 'settled')
    expect((await upload('glb-b')).queued).toBe('1')
    const both = await queuedRows(page)
    expect(both).toHaveLength(2)
    const second = both.find(row => row.id !== rows[0]!.id)
    expect(second?.destination).toEqual({ server: new URL(page.url()).origin, subject: 'user-b' })
    expect(second!.headers.map(([name]) => name.toLowerCase())).not.toContain('authorization')
    await reconnect()
    await expect.poll(() => queuedRows(page), { timeout: 15_000 }).toEqual(rows)
    const fromB = { auth: 'Bearer test-b', body: 'glb-b' }
    expect(delivered).toEqual([fromB])

    // The owner can resume with a new credential. The original token was never retained.
    online = false
    await page.evaluate(key => localStorage.setItem(key, 'renewed-a'), SHELL_SESSION_KEY)
    await page.reload()
    await expect(page.locator('#start-screen')).toHaveAttribute('data-probe', 'settled')
    await reconnect()
    await expect.poll(async () => (await queuedRows(page)).length, { timeout: 15_000 }).toBe(0)
    expect(delivered).toEqual([fromB, { auth: 'Bearer renewed-a', body: 'glb-a' }])
    await expect(page.locator('#autosave-status')).toHaveText('Offline scan synced')
  })
})
