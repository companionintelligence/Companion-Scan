/**
 * The scanner on a site that runs no Scan server, as the public site scan.ci.computer is (docs/operations/DEPLOY.md): a
 * static host that answers every server path with a 404 or 405. Nothing on the way from the first screen to a kept scan may
 * say a server is connected, ask to send photos to the site or promise to send later. And a Hub whose proxy answers 404
 * while the app restarts is a server that is away, not a missing one.
 *
 * The words are unit-tested in tests/unit/node/footprint_first_run.test.ts and footprint_problems.test.ts.
 *
 * Run: npx playwright test --project=chromium-mock mock-footprint-no-server-site
 */
import { test, expect, type Page } from '@playwright/test'
import { FIRST_ROOM_COPY } from '../src/ui/fp/first-run'
import { SERVER_PROBLEM_COPY, serverProblemText } from '../src/ui/fp/problem-copy'
import { SETTINGS_COPY } from '../src/ui/fp/settings-copy'
import { KEYFRAME_CONSENT_KEY, ONBOARDING_KEY, SCAN_DB_NAME, SCAN_OUTBOX_DB_NAME, SERVER_ANSWERED_KEY } from '../src/shared/storage-keys'
import { saveWalk } from './support/finish.ts'

test.use({
  viewport: { width: 411, height: 960 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  // The worker would answer the requests page.route stands in for.
  serviceWorkers: 'block',
})

/** The dev server's origin is https://localhost:<port>, so a server there would be called localhost. */
const SITE = 'localhost'
/** The server's routes the scanner asks for, as vite.config.ts proxies them. */
const SERVER_PATHS = /^\/(infer|health|capabilities|memory|upload-scan|ingest-video|ingest-photos|scans|process-scan|projects|worlds|scan-locations|project-locations|map-tiles|sessions|jobs|client-logs|authenticate)(\/|$)/

/** Every server path is a missing route, as a static host answers. Returns the paths asked, with their method. */
async function staticSite(page: Page, status = 404): Promise<string[]> {
  const asked: string[] = []
  await page.route((url) => url.hostname === SITE && SERVER_PATHS.test(url.pathname), (route) => {
    asked.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`)
    return route.fulfill({ status, contentType: 'text/html', body: '<!doctype html><title>Not found</title>' })
  })
  return asked
}

async function shot(page: Page, name: string): Promise<void> {
  if (!process.env['SHOTS']) return
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${process.env['SHOTS']}/${name}.png` })
}

const card = (page: Page) => page.locator('.fp-home-banner')

/** Why each of the walk's photos lost its image, or null: 'quality' is too dark or too shiny to read. */
const photoImages = (page: Page) => page.evaluate((name) => new Promise<Array<string | null>>((resolve, reject) => {
  const open = indexedDB.open(name)
  open.onerror = () => reject(open.error)
  open.onsuccess = () => {
    const db = open.result
    const rows = db.transaction('captures').objectStore('captures').getAll()
    rows.onerror = () => { db.close(); reject(rows.error) }
    rows.onsuccess = () => {
      db.close()
      resolve((rows.result as Array<{ frameDropped?: string }>).map((row) => row.frameDropped ?? null))
    }
  }
}), SCAN_DB_NAME)
/** How many of the walk's photos kept only their record: the image was dropped as too dark or too shiny to read. */
const droppedPhotos = async (page: Page) => (await photoImages(page)).filter((why) => why === 'quality').length

/** Records the words of every toast the page shows from now on, in order, for `toastsSaid`. A toast that moves counts once. */
const recordToasts = (page: Page) => page.addInitScript(() => {
  const said: string[] = []
  const seen = new WeakSet<Element>()
  ;(globalThis as unknown as { __toastsSaid: string[] }).__toastsSaid = said
  new MutationObserver((changes) => {
    for (const change of changes) {
      for (const node of change.addedNodes) {
        if (!(node instanceof Element)) continue
        for (const message of [node, ...node.querySelectorAll('.fp-toast-msg')]) {
          if (!message.matches('.fp-toast-msg') || seen.has(message)) continue
          seen.add(message)
          said.push(message.textContent ?? '')
        }
      }
    }
  }).observe(document, { childList: true, subtree: true })
})
const toastsSaid = (page: Page) => page.evaluate(() => (globalThis as unknown as { __toastsSaid: string[] }).__toastsSaid)

async function startLocalWalk(page: Page): Promise<string[]> {
  const asked = await staticSite(page, 404)
  await page.goto('/?mock=xr8&firstrun=1')
  await page.getByRole('button', { name: 'Start scanning' }).click()
  await expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 30_000 })
  return asked
}

test('aborting the final GLB read keeps the walk open without saving a four-byte file', async ({ page }) => {
  test.setTimeout(90_000)
  const asked = await startLocalWalk(page)
  await page.evaluate(() => {
    const read = FileReader.prototype.readAsArrayBuffer
    let reads = 0
    FileReader.prototype.readAsArrayBuffer = function (blob) {
      read.call(this, blob)
      // Three reads the binary chunk first and then the assembled GLB. Abort the latter once.
      if (blob.type === 'application/octet-stream' && ++reads === 2) {
        FileReader.prototype.readAsArrayBuffer = read
        queueMicrotask(() => this.abort())
      }
    }
  })
  await retryLocalWalk(page, asked)
})

test('a model the browser cannot clone leaves no empty scan and the same walk can be saved again', async ({ page }) => {
  test.setTimeout(90_000)
  const asked = await startLocalWalk(page)
  await page.evaluate((outbox) => {
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (...args) {
      if (this.transaction.db.name === outbox && this.name === 'bodies') {
        IDBObjectStore.prototype.add = add
        // The row request is pending. Let the browser itself throw DataCloneError on the body.
        return add.call(this, { ...args[0], uncloneable: () => {} })
      }
      return add.apply(this, args)
    }
  }, SCAN_OUTBOX_DB_NAME)
  await retryLocalWalk(page, asked)
})

async function retryLocalWalk(page: Page, asked: string[]): Promise<void> {
  const sheet = await saveWalk(page, { name: 'Study' })
  await expect(sheet.getByRole('button', { name: 'Keep the scan open' })).toBeVisible({ timeout: 30_000 })
  const saved = () => page.evaluate(async (url) => {
    const { indexedDbOutboxStore } = await import(/* @vite-ignore */ url) as typeof import('../src/capture/scan-outbox-page.ts')
    const store = indexedDbOutboxStore(indexedDB)
    const scans = (await store.list()).filter(row => !row.autoSaved)
    return Promise.all(scans.map(async row => new TextDecoder().decode((await store.body(row.localId))?.glb.slice(0, 4))))
  }, '/src/capture/scan-outbox-page.ts')
  expect(await saved()).toEqual([])
  await sheet.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(sheet).toContainText("It's kept on this phone", { timeout: 30_000 })
  await page.reload()
  expect(await saved()).toEqual(['glTF'])
  expect(asked.filter(path => path.startsWith('POST '))).toEqual([])
}

for (const [width, height] of [[320, 780], [390, 844], [1440, 960]] as const) {
  test(`local first run at ${width}px offers practice without requesting the camera`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    const asked = await staticSite(page)
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        sessionStorage.setItem('camera-requested', 'yes')
        throw new Error('Practice never needs a camera')
      }
    })
    await page.goto('/?firstrun=1')
    const room = page.locator('.fp-first-room')
    const practice = room.getByRole('link', { name: 'Try a simulated room' })
    await expect(practice).toBeInViewport({ ratio: 1 })
    await expect(practice).toHaveAccessibleDescription('Practice without using your camera.')
    await expect(room.getByRole('button', { name: 'Start scanning' })).toBeInViewport({ ratio: 1 })
    await expect(room.locator('details button')).toBeHidden()
    await room.getByText('Using a Scan server').press('Enter')
    await expect(room.locator('details button')).toBeVisible()
    expect(await room.locator('.fp-page-body').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
    await practice.click()
    await expect(page.locator('html')).toHaveClass(/scan-simulation/)
    await expect(page.locator('canvas').first()).toBeVisible()
    expect(await page.evaluate(() => sessionStorage.getItem('camera-requested'))).toBeNull()
    expect(asked.filter(path => path.startsWith('POST '))).toEqual([])
  })
}

for (const status of [404, 405]) test.describe('a site without a server · ' + status, () => {
  test.setTimeout(120_000)

  test('the first run says so, asks for no photos and the scan is kept on the phone', async ({ page }) => {
    const asked = await staticSite(page, status)
    await recordToasts(page)
    // Exercise the drop path with real clipping. Ordinary high contrast is valid texture.
    await page.route('**/xr8-mock.js', async (route) => {
      const response = await route.fetch()
      const body = (await response.text()).replace(
        'var imageData = feedCtx.getImageData',
        `feedCtx.fillStyle = '#fff'
         feedCtx.fillRect(0, 0, FEED_W * 0.75, FEED_H)
         var imageData = feedCtx.getImageData`,
      )
      return route.fulfill({ response, body })
    })
    await page.goto('/?mock=xr8&firstrun=1')
    const room = page.locator('.fp-page.fp-first-room')
    await expect(room.getByRole('status')).toHaveText('Local only · No server', { timeout: 20_000 })
    await expect(room).not.toContainText(/Connected|localhost|photos/i)
    await expect(room.locator('.fp-get p')).toHaveText(FIRST_ROOM_COPY.noServer.get)
    await expect(room.locator('.fp-local-server p')).toHaveText(FIRST_ROOM_COPY.noServer.body)
    await expect(room.locator('.fp-local-server button')).toHaveText(['How to set one up'])
    await expect(room.locator('.fp-starts').getByRole('button')).toHaveText(['Start scanning'])
    await shot(page, 'first-room')

    await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
    await room.getByRole('button', { name: 'Start scanning' }).click()
    await expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 30_000 })
    const kept = await page.evaluate(([consent, onboarded]) => [
      (JSON.parse(localStorage.getItem(consent!) ?? 'null') as { state?: string } | null)?.state, localStorage.getItem(onboarded!),
    ], [KEYFRAME_CONSENT_KEY, ONBOARDING_KEY])
    expect(kept, 'photos for 3D are a no, so the walk does not ask either').toEqual(['withdrawn', '1'])
    // Glare covers three quarters of the test camera's frame, so the phone drops each photo's image and keeps its record.
    // The first such photo of the walk says why in a toast. The ones after it say nothing more, so the walk isn't
    // covered in toasts. None says the photo was kept. Under load the test camera can hand over a frame the check
    // passes. Only such a photo says it is kept. There is nothing to try again either.
    const reflective = page.locator('.fp-toast-msg', { hasText: 'Reflective surface' })
    await expect(reflective).toBeVisible({ timeout: 30_000 })
    await expect(reflective).toHaveText('Reflective surface. Shift the angle')
    await shot(page, 'camera')
    await expect.poll(() => droppedPhotos(page), { timeout: 60_000 }).toBeGreaterThan(3)
    const said = await toastsSaid(page)
    const images = await photoImages(page)
    expect(said.filter((text) => text.includes('Reflective surface')), 'said once a walk').toEqual(['Reflective surface. Shift the angle'])
    const passed = images.filter((why) => why !== 'quality').length
    expect(said.filter((text) => text.startsWith('Photo kept')).length, 'only a photo the check passed is kept').toBeLessThanOrEqual(passed)
    expect(said.filter((text) => text.includes('Capture failed'))).toEqual([])
    await expect(page.getByText('Capture failed')).toHaveCount(0)

    const sheet = await saveWalk(page, { name: 'Office' })
    await expect(sheet).toContainText('It\'s kept on this phone', { timeout: 30_000 })
    expect(asked.filter((path) => path.includes('/sessions')), 'no photo session was opened').toEqual([])
    await page.reload()
    const retained = await page.evaluate(async (url) => {
      const { indexedDbOutboxStore } = await import(/* @vite-ignore */ url) as typeof import('../src/capture/scan-outbox-page.ts')
      const store = indexedDbOutboxStore(indexedDB)
      const scans = (await store.list()).filter(row => !row.autoSaved)
      const scan = scans[0]
      if (!scan) return null
      const body = await store.body(scan.localId)
      return { count: scans.length, assigned: !!scan.destination, header: new TextDecoder().decode(body?.glb.slice(0, 4)) }
    }, '/src/capture/scan-outbox-page.ts')
    expect(retained).toEqual({ count: 1, assigned: false, header: 'glTF' })
    expect(asked.filter((path) => path.startsWith('POST ')), 'a local walk sends neither photos nor a scan').toEqual([])
  })

  test('Home and Settings say there is no server here and how to get one', async ({ page, context }) => {
    await staticSite(page, status)
    await context.route('https://hub.ci.computer/**', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Hub</title>' }))
    await page.goto('/?mock=xr8')
    await expect(card(page)).toContainText(serverProblemText({ kind: 'site-without-server' }, SITE), { timeout: 30_000 })
    await expect(card(page).getByRole('button')).toHaveText([SERVER_PROBLEM_COPY.setUpServer])
    await expect(page.locator('.fp-topbar-offline')).toHaveCount(0)
    await expect(page.locator('#start-ar-btn'), 'a walk works with no server').toBeEnabled({ timeout: 30_000 })
    await shot(page, 'home')
    const popup = page.waitForEvent('popup')
    await page.locator('#home-set-up-server').click()
    await (await popup).waitForURL('https://hub.ci.computer/**')

    // Read again: the first read is not taken for a server's own answer.
    await page.reload()
    await expect(card(page)).toContainText('No server here', { timeout: 30_000 })

    await page.getByRole('button', { name: 'Settings' }).first().click()
    const settings = page.locator('.fp-page:not(.fp-home)').last()
    await expect(settings.locator('.fp-list').first()).toContainText(SETTINGS_COPY.siteWithoutServer, { timeout: 15_000 })
    await expect(settings).not.toContainText(/localhost|Not answering|Photos for 3D|Where things get named/)
    await expect(settings.getByRole('button', { name: SETTINGS_COPY.setUpServer })).toBeVisible()
    await shot(page, 'settings')
  })

  test('a server that answered here before is away, whatever its proxy says', async ({ page }) => {
    await staticSite(page, status)
    await page.addInitScript((key) => localStorage.setItem(key, JSON.stringify({ origin: location.origin, at: Date.now() - 60_000 })), SERVER_ANSWERED_KEY)
    await page.goto('/?mock=xr8')
    // It never said whose scan one made now would be, so the card doesn't promise to send it.
    await expect(card(page)).toContainText(serverProblemText({ kind: 'not-answering', status, lastAnswerAt: null }, SITE, 'phone', false), { timeout: 30_000 })
    await expect(card(page).getByRole('button')).toHaveText([SERVER_PROBLEM_COPY.tryAgain, SERVER_PROBLEM_COPY.details])
  })
})
