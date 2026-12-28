/**
 * Finish, saving and sending (wave 29, docs/factory/29-footprint-redesign/0009) in Chromium at 411 x 960, on the mock
 * 8th Wall engine: the Finish sheet over the running camera with the suggested name and the place (A15), Keep scanning,
 * Save room naming a new room in the place and Home saying so (A17 to A17c), a save with no connection (A17d) and one
 * the server refuses (A17e) with Scans on this phone and Delete (A17f). Each state is screenshotted to the test's output
 * folder, to set beside the mockups.
 *
 * The places are this spec's own: `GET /projects` answers what each test says, and the writes Save room makes (`POST
 * /projects` for Home, `PUT /projects/:id` for a new room, which the scan brings) are answered here and kept, so the
 * shared mock server's places are not touched. The upload goes to the mock server unless a test answers it. The words, the room rule and the
 * sheet's states are unit-tested in tests/unit/node/footprint_finish.test.ts.
 *
 * Run: npx playwright test --project=chromium-mock mock-footprint-finish
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { startArScan } from './support/start-scan'
import { finishSheet, keepScanning, openFinish, saveFrom } from './support/finish'
import { PLACE_SELECTION_SESSION_KEY, PROJECTS_DB_NAME, SCAN_DB_NAME } from '../src/shared/storage-keys'

test.use({
  viewport: { width: 411, height: 960 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
})

interface Hooks {
  holdCamera(held: { lighting?: string, verdict?: string } | null): void
  placeThings(things: Array<{ label: string, x: number, y: number, z: number, confidence?: number, fallback?: boolean, captureIndex?: number }>): Promise<boolean>
}

const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), animations: 'disabled' })

function place(page: Page, things: Parameters<Hooks['placeThings']>[0]): Promise<boolean> {
  return page.evaluate((list) => (window as unknown as { __playwright_hooks: Hooks }).__playwright_hooks.placeThings(list), things)
}
function hold(page: Page, held: { verdict?: string } | null): Promise<void> {
  return page.evaluate((h) => (window as unknown as { __playwright_hooks: Hooks }).__playwright_hooks.holdCamera(h), held)
}

/** A place as `GET /projects` lists it: a whole-place site area, and the rooms given. */
function placeOf(projectId: string, name: string, rooms: Array<{ areaId: string, name: string }> = []) {
  return {
    projectId,
    name,
    placeType: 'building',
    placeKind: 'home',
    parentProjectId: null,
    createdAt: 1797200000000,
    updatedAt: 1797200000000,
    areas: [
      { areaId: `${projectId}-site`, name, kind: 'site', parentAreaId: null },
      ...rooms.map((room) => ({ ...room, kind: 'room', parentAreaId: `${projectId}-site` })),
    ],
    floors: [{ floorId: `${projectId}-floor`, name: 'Ground Floor', level: 0, rooms: [] }],
  }
}

type Place = ReturnType<typeof placeOf>

/** The server's places for this test, and the writes Save room makes to them. */
async function places(page: Page, start: Place[]) {
  const state = { places: [...start], created: [] as unknown[], written: [] as Place[], refuseWrites: false, silent: false, asked: 0 }
  const json = (route: Route, status: number, body: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
  await page.route(/\/projects(\?[^/]*)?$/, async (route) => {
    const request = route.request()
    if (request.method() === 'GET') return json(route, 200, state.places)
    if (request.method() === 'POST') {
      const body = request.postDataJSON() as { name: string, placeKind?: string }
      state.created.push(body)
      const made = placeOf(`p-${state.created.length}`, body.name)
      state.places = [made, ...state.places]
      return json(route, 201, made)
    }
    return route.fallback()
  })
  await page.route(/\/projects\/[^/?]+$/, async (route) => {
    const request = route.request()
    if (request.method() === 'GET') {
      state.asked += 1
      // A phone with a connection whose server doesn't answer: the request stays open.
      if (state.silent) return
      const one = state.places.find((candidate) => request.url().endsWith(`/projects/${candidate.projectId}`))
      return one ? json(route, 200, one) : json(route, 404, { error: 'Not found' })
    }
    if (request.method() !== 'PUT') return route.fallback()
    if (state.refuseWrites) return route.abort('internetdisconnected')
    const body = request.postDataJSON() as Place & { expectedUpdatedAt?: number }
    const { expectedUpdatedAt: _named, ...saved } = { ...body, updatedAt: body.updatedAt + 1 }
    state.written.push(saved)
    state.places = state.places.map((one) => (one.projectId === saved.projectId ? saved : one))
    return json(route, 200, saved)
  })
  return state
}

/** The place Home showed last time, as the app keeps it: the walk saves into it. */
async function remember(page: Page, projectId: string): Promise<void> {
  await page.addInitScript(([key, id]) => localStorage.setItem(key!, JSON.stringify({ projectId: id })), [PLACE_SELECTION_SESSION_KEY, projectId])
}

/** The walks with things in them that this phone keeps a record of, read from the scanner's own database. */
async function walksKept(page: Page): Promise<number> {
  return page.evaluate((name) => new Promise<number>((resolve, reject) => {
    const open = indexedDB.open(name)
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const all = db.transaction('sessions', 'readonly').objectStore('sessions').getAll()
      all.onerror = () => reject(all.error)
      all.onsuccess = () => {
        db.close()
        resolve((all.result as Array<{ detections: unknown[] }>).filter((walk) => walk.detections.length > 0).length)
      }
    }
  }), SCAN_DB_NAME)
}

/** The scans this phone keeps, as a page opened now would find them: each one's state and the name of the room it brings. */
async function scansKept(page: Page): Promise<Array<{ state: string, room: string | null }>> {
  return page.evaluate(async (module) => {
    const { indexedDbOutboxStore } = await import(/* @vite-ignore */ module) as typeof import('../src/capture/scan-outbox-page.ts')
    const rows = await indexedDbOutboxStore(indexedDB).list()
    return rows.filter((row) => !row.autoSaved).map((row) => ({ state: row.state, room: row.newRoom?.area.name ?? null }))
  }, '/src/capture/scan-outbox-page.ts')
}

/** A walk in a remembered place opens with the place's calibration card over the camera; these tests go on without it. */
async function skipCalibration(page: Page): Promise<void> {
  await page.locator('#project-calibration-skip').click({ timeout: 30_000 })
  await expect(page.locator('#project-calibration')).toHaveCount(0)
}

/** The metadata part of an upload's multipart body. */
function metadataOf(body: Buffer): Record<string, unknown> {
  const text = body.toString('latin1')
  const at = text.indexOf('name="metadata"')
  const start = text.indexOf('\r\n\r\n', at) + 4
  return JSON.parse(text.slice(start, text.indexOf('\r\n--', start))) as Record<string, unknown>
}

test.describe('Finish, saving and sending', () => {
  test.setTimeout(120_000)

  test('A15: Finish opens over the running camera with the picture, the suggested name and Home (new); Keep scanning goes back', async ({ page }) => {
    await places(page, [])
    await startArScan(page)
    await place(page, [
      { label: 'bed', x: -0.6, y: 0.6, z: -8 },
      { label: 'lamp', x: 0.6, y: 1.2, z: -8 },
    ])
    await expect(page.locator('#things-btn')).toHaveAttribute('aria-label', 'Things, 2')
    await hold(page, { verdict: 'ready' })
    await expect(page.locator('#stop-scan-btn')).toHaveClass(/is-ready/)

    const sheet = await openFinish(page)
    // The picture first, then the verdict, which names the sheet.
    await expect(sheet.locator('.fp-sheet-body > .fp-finish-hero svg')).toHaveCount(1)
    await expect(sheet.locator('.fp-sheet-body > .fp-sheet-title')).toHaveText(/^Looks complete\. 2 things found in \d+ (s|min)/)
    const name = sheet.getByLabel('Room name')
    await expect(name).toHaveValue('Bedroom')
    await expect(sheet.locator('.fp-finish-hint')).toHaveText('Suggested from the things found.')
    await expect(sheet.locator('.fp-finish-chips button')).toHaveText(['Office', 'Kitchen', 'Other'])
    await expect(sheet.locator('.fp-finish-place .fp-row-title')).toHaveText('Home (new)')
    await expect(sheet.locator('.fp-finish-3d').first()).toHaveText('No photos for 3D were sent on this walk.')
    await expect(sheet.locator('.fp-finish-actions button')).toHaveText(['Save room', 'Keep scanning', 'Discard scan'])
    await expect(sheet.getByRole('button', { name: 'Save room' })).toBeFocused()
    await shot(page, 'A15-finish')

    // A chip puts its name in the field; Other empties it for typing, and the hint goes.
    await sheet.locator('.fp-finish-chips button', { hasText: 'Office' }).click()
    await expect(name).toHaveValue('Office')
    await expect(sheet.locator('.fp-finish-hint')).toBeHidden()
    await expect(sheet.locator('.fp-finish-chips button')).toHaveText(['Bedroom', 'Kitchen', 'Other'])
    await sheet.locator('.fp-finish-chips button', { hasText: 'Other' }).click()
    await expect(name).toHaveValue('')
    await expect(name).toBeFocused()

    // The camera runs on under the sheet, and Keep scanning goes back to it.
    const timer = page.locator('#camera-hud .fp-cam-timer')
    const before = await timer.textContent()
    await expect.poll(() => timer.textContent(), { timeout: 5_000 }).not.toBe(before)
    await keepScanning(page)
    await expect(page.locator('#camera-hud')).toBeVisible()
    await expect(page.locator('#stop-scan-btn')).toBeEnabled()
  })

  test('Save room names a new room in the place, shows the save in bytes and the room\'s page says it was saved', async ({ page }) => {
    const server = await places(page, [placeOf('home', 'Home', [{ areaId: 'kitchen', name: 'Kitchen' }])])
    await remember(page, 'home')
    let upload: Buffer | null = null
    let answer = (): void => {}
    const answered = new Promise<void>((resolve) => { answer = resolve })
    await page.route('**/upload-scan', async (route) => {
      upload = route.request().postDataBuffer()
      await answered
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ filename: 'room-scan-living.glb' }) })
    })
    await startArScan(page)
    await skipCalibration(page)
    await place(page, [
      { label: 'sofa', x: -0.6, y: 0.6, z: -8 },
      { label: 'television', x: 0.6, y: 1.2, z: -8 },
    ])
    const sheet = await openFinish(page)
    await expect(sheet.getByLabel('Room name')).toHaveValue('Living room')
    await expect(sheet.locator('.fp-finish-place .fp-row-title')).toHaveText('Home')
    await saveFrom(sheet)

    // A17: the picture stays, the title is the save's and the bar has no buttons under it.
    await expect(sheet.locator('.fp-sheet-title')).toHaveText('Saving Living room')
    await expect(sheet.locator('.fp-progress')).toHaveAttribute('role', 'progressbar')
    await expect(sheet.locator('.fp-progress-meta')).toHaveText(/^Sending to localhost\./)
    await expect.poll(() => upload !== null, { timeout: 30_000 }).toBe(true)
    await shot(page, 'A17-saving')

    // The new room went to the server with the place, before the upload, and the scan names it.
    expect(server.written).toHaveLength(1)
    const added = server.written[0]!.areas.find((area) => area.name === 'Living room')
    expect(added).toMatchObject({ kind: 'room', parentAreaId: 'home-site' })
    expect(added!.areaId).toMatch(/^area-/)
    expect(server.written[0]!.areas.map((area) => area.name)).toEqual(['Home', 'Kitchen', 'Living room'])
    const metadata = metadataOf(upload!)
    expect(metadata['projectId']).toBe('home')
    expect(metadata['areaId']).toBe(added!.areaId)

    expect(await walksKept(page), 'the phone keeps the walk until the server has it').toBe(1)
    answer()
    // A17c: the room's page, with the toast over it. Back goes to Home on the place, with the room's row.
    const room = page.locator('#room-page')
    await expect(page.locator('#room-page-title')).toHaveText('Living room', { timeout: 30_000 })
    await expect(page.locator('.fp-toast').last()).toHaveText('Living room saved')
    await shot(page, 'A17c-saved')
    await expect.poll(() => walksKept(page), { message: 'the server has the walk, so the phone\'s copy went' }).toBe(0)
    await page.goBack()
    await expect(room).toHaveCount(0)
    await expect(page.locator('#start-ar-btn')).toBeVisible()
    await expect(page.locator('#home-rooms .fp-row-title', { hasText: /^Living room$/ })).toBeVisible()
    await page.reload()
    await expect(page.locator('#start-ar-btn')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('#home-rooms .fp-row-title', { hasText: /^Living room$/ })).toBeVisible()
    await expect(page.locator('#room-page'), 'a reload shows Home').toHaveCount(0)
  })

  test('a failed Place write offers recovery, and Discard drops the offline autosave before reloading', async ({ page }) => {
    await places(page, [])
    const uploads: string[] = []
    await page.route('**/upload-scan', (route) => {
      uploads.push(route.request().url())
      return route.fulfill({ json: { filename: 'unexpected.glb' } })
    })
    await startArScan(page)
    await place(page, [{ label: 'bed', x: 0, y: 0.6, z: -8 }])
    const sheet = await openFinish(page)
    await page.evaluate((dbName) => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (...args) {
        if (this.transaction.db.name === dbName && this.name === 'scans') {
          IDBObjectStore.prototype.put = put
          throw new DOMException('No space', 'QuotaExceededError')
        }
        return put.apply(this, args)
      }
    }, PROJECTS_DB_NAME)
    await saveFrom(sheet)
    await expect(sheet.locator('.fp-sheet-actions button')).toHaveText(['Try again', 'Keep the scan open'])
    await expect(sheet.locator('.fp-sheet-title')).toHaveText('Could not save on this device')
    await expect(sheet).toContainText('Check free space')
    // This page is offline. The reload can reach the dev server again.
    await page.evaluate(() => Object.defineProperty(navigator, 'onLine', { value: false, configurable: true }))
    await sheet.getByRole('button', { name: 'Keep the scan open' }).click()
    await expect(page.locator('#things-btn')).toHaveAttribute('aria-label', 'Things, 1')
    const stored = () => page.evaluate(async (module) => {
      const { indexedDbOutboxStore } = await import(/* @vite-ignore */ module) as typeof import('../src/capture/scan-outbox-page.ts')
      return (await indexedDbOutboxStore(indexedDB).list()).map((row) => [row.autoSaved, row.state])
    }, '/src/capture/scan-outbox-page.ts')
    await expect.poll(stored, { timeout: 15_000 }).toEqual([[true, 'local']])
    const again = await openFinish(page)
    await again.getByRole('button', { name: 'Discard scan' }).click()
    await page.locator('dialog.fp-confirm[open]').getByRole('button', { name: 'Discard scan' }).click()
    await expect(page.locator('#start-ar-btn')).toBeVisible({ timeout: 30_000 })
    expect(await stored()).toEqual([])
    expect(uploads).toEqual([])
  })

  test('A17d: with no connection the scan is saved on this phone in the room it was named and the room goes to the server with it', async ({ page }) => {
    const server = await places(page, [placeOf('home', 'Home')])
    await remember(page, 'home')
    await startArScan(page)
    await skipCalibration(page)
    await place(page, [{ label: 'desk', x: -0.6, y: 0.8, z: -8 }, { label: 'monitor', x: 0.6, y: 1.2, z: -8 }])
    const sheet = await openFinish(page)
    await expect(sheet.getByLabel('Room name')).toHaveValue('Office')
    await sheet.getByLabel('Room name').fill('Study')
    await page.context().setOffline(true)
    await saveFrom(sheet)
    await expect(sheet.locator('.fp-sheet-title')).toHaveText('Saved on this phone', { timeout: 30_000 })
    await expect(sheet.locator('.fp-finish-state-line')).toHaveText('It goes to localhost when you\'re back online.')
    await expect(sheet.locator('.fp-sheet-actions button')).toHaveText(['Open Study'])
    expect(server.written, 'the place could not be written offline').toHaveLength(0)
    await shot(page, 'A17d-on-this-phone')
    // Exercise the previously reported freeze after 75 seconds offline on release rehearsals.
    if (process.env['SCAN_OFFLINE_SOAK'] === '1') {
      test.setTimeout(210_000)
      await page.waitForTimeout(95_000)
      await expect(sheet.getByRole('button', { name: 'Open Study' })).toBeEnabled()
    }

    // The dev server's page can't load offline, so the connection is back for the reload and the place stays out of reach.
    const uploads: Buffer[] = []
    await page.route('**/upload-scan', (route) => {
      uploads.push(route.request().postDataBuffer()!)
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ filename: 'room-scan-study.glb' }) })
    })
    server.refuseWrites = true
    await page.context().setOffline(false)
    await sheet.locator('.fp-sheet-actions button').click()
    await expect(page.locator('#room-page-title')).toHaveText('Study', { timeout: 30_000 })
    await shot(page, 'A17d-new-room-page')
    await page.goBack()
    await expect(page.locator('#home-rooms .fp-row-title', { hasText: /^Study$/ })).toBeVisible()
    await shot(page, 'A17d-new-room-home')
    expect(uploads, 'the scan waits for its room').toHaveLength(0)

    // The place can be written again: the room goes first, under the id Home has been drawing and the scan is filed in it.
    server.refuseWrites = false
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => uploads.length, { timeout: 15_000 }).toBe(1)
    expect(server.written).toHaveLength(1)
    const study = server.written[0]!.areas.find((area) => area.name === 'Study')
    expect(study).toMatchObject({ kind: 'room', parentAreaId: 'home-site' })
    expect(metadataOf(uploads[0]!)['areaId']).toBe(study!.areaId)
    await expect.poll(() => scansKept(page)).toEqual([{ state: 'synced', room: 'Study' }])
  })

  test('A17d: a server that doesn\'t answer never holds the scan in memory and the sheet says so in about 10 s', async ({ page }) => {
    const server = await places(page, [placeOf('home', 'Home')])
    await remember(page, 'home')
    let uploads = 0
    await page.route('**/upload-scan', (route) => {
      uploads += 1
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ filename: 'room-scan-study.glb' }) })
    })
    await startArScan(page)
    await skipCalibration(page)
    await place(page, [{ label: 'desk', x: -0.6, y: 0.8, z: -8 }, { label: 'monitor', x: 0.6, y: 1.2, z: -8 }])
    const sheet = await openFinish(page)
    await sheet.getByLabel('Room name').fill('Study')
    server.silent = true
    await saveFrom(sheet)
    await expect.poll(() => server.asked, { timeout: 20_000 }).toBe(1)
    const asked = Date.now()
    // On the phone already, with its room, while the server is still being asked.
    expect(await scansKept(page)).toEqual([{ state: 'uploading', room: 'Study' }])
    await expect(sheet.locator('.fp-sheet-title')).toHaveText('Saving Study')
    await expect(sheet.locator('.fp-sheet-title')).toHaveText('Saved on this phone', { timeout: 15_000 })
    expect(Date.now() - asked).toBeLessThan(13_000)
    await expect(sheet.locator('.fp-sheet-actions button')).toHaveText(['Open Study'])
    expect(uploads).toBe(0)
  })

  test('a pinned cabinet stays distinct through an offline save, reload and GLB replay', { tag: '@rescan-replay' }, async ({ page }) => {
    await places(page, [placeOf('home', 'Home', [{ areaId: 'kitchen', name: 'Kitchen' }])])
    await remember(page, 'home')
    await startArScan(page)
    await skipCalibration(page)
    const observe = (left: number, right: number) => place(page, [left, right].map((captureIndex, i) =>
      ({ label: 'cabinet', x: i * 2.5, y: 1.3, z: -8, captureIndex })))
    await observe(1, 1)
    const chat = page.getByRole('dialog', { name: 'Ask Companion' })
    const guide = page.getByRole('region', { name: 'Companion guide' })
    const ask = async (question: string) => {
      await page.locator('.walk-companion').getByRole('button', { name: 'Ask Companion' }).tap()
      await chat.getByRole('textbox', { name: 'Question' }).fill(question)
      await chat.getByRole('button', { name: 'Send question' }).tap()
    }
    await ask('Rescan the cabinet')
    await expect(chat).toContainText('2 matching tags')
    await chat.getByRole('button', { name: 'Show matches' }).tap()
    await guide.getByRole('button', { name: 'List' }).tap()
    await page.getByRole('button', { name: 'More for Cabinet' }).last().tap()
    await page.getByText('Rescan this one', { exact: true }).filter({ visible: true }).last().tap()
    await expect(guide).toContainText('Waiting for a new sighting')
    // The WebKit camera HUD redraw can follow the guide text by one frame.
    const ring = page.locator('.fp-ar.is-companion-match[aria-label="cabinet"]')
    await expect(ring).toHaveCount(1)
    const selected = await ring.getAttribute('data-key')
    expect(selected).toMatch(/^cabinet:[01]$/)
    const left = selected === 'cabinet:0'
    await observe(left ? 1 : 2, left ? 2 : 1)
    await ask('Did you get it?')
    await expect(chat).toContainText('Waiting for a new sighting')
    await observe(left ? 3 : 2, left ? 2 : 3)
    await expect(guide).toContainText('Tag confirmed')
    await chat.getByRole('button', { name: 'Check rescan' }).tap()
    await expect(chat).toContainText('dimensions are still unverified')
    await shot(page, 'cabinet-verified')
    await chat.getByRole('textbox', { name: 'Question' }).fill('Stop guiding')
    await chat.getByRole('button', { name: 'Send question' }).tap()
    await expect(chat).toBeHidden()
    const sheet = await openFinish(page)
    await sheet.getByLabel('Room name').fill('Kitchen')
    await page.context().setOffline(true)
    await saveFrom(sheet)
    await expect(sheet.locator('.fp-sheet-title')).toHaveText('Saved on this phone', { timeout: 30_000 })
    await expect(sheet.locator('.fp-sheet-actions button')).toHaveText(['Open Kitchen'])
    await shot(page, 'cabinet-offline')
    await page.route('**/upload-scan', route => route.abort())
    await page.context().setOffline(false)
    await sheet.locator('.fp-sheet-actions button').click()
    await expect(page.locator('#room-page-title')).toHaveText('Kitchen', { timeout: 30_000 })
    // Reopen the actual outbox, then check the binary export and sidecar independently.
    const saved = await page.evaluate(async module => {
      const { indexedDbOutboxStore } = await import(/* @vite-ignore */ module) as typeof import('../src/capture/scan-outbox-page.ts')
      const outbox = indexedDbOutboxStore(indexedDB)
      const rows = (await outbox.list()).filter(row => !row.autoSaved)
      if (rows.length !== 1) throw Error('Expected one retained walk')
      const body = await outbox.body(rows[0]!.localId)
      if (!body) throw Error('Missing export')
      const binary = body.glb
      const size = new DataView(binary.buffer, binary.byteOffset, binary.byteLength).getUint32(12, true)
      const json = JSON.parse(new TextDecoder().decode(binary.subarray(20, 20 + size)))
      const nodes = (json.nodes as Array<{extras?: Record<string, unknown>}>)
        .flatMap(node => node.extras?.['label'] === 'cabinet' ? [node.extras] : [])
      return { nodes, detections: JSON.parse(body.metadata).detections as Array<{objectId: string, captureIndex: number, worldPos: {x: number}}> }
    }, '/src/capture/scan-outbox-page.ts')
    expect(saved.nodes).toHaveLength(2)
    expect(new Set(saved.detections.map(d => d.objectId)).size).toBe(2)
    for (const d of saved.detections) {
      expect(d.captureIndex).toBe((d.worldPos.x === 0) === left ? 3 : 2)
      expect(saved.nodes.find(row => row['objectId'] === d.objectId))
        .toMatchObject({ captureIndex: d.captureIndex, dimensionsEstimated: true })
    }
    const uploads: Buffer[] = []
    await page.unroute('**/upload-scan')
    await page.route('**/upload-scan', route => {
      uploads.push(route.request().postDataBuffer()!)
      return route.fulfill({ json: { filename: 'room-scan-cabinets.glb' } })
    })
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => walksKept(page), { timeout: 15_000 }).toBe(0)
    expect(uploads).toHaveLength(1)
    expect(metadataOf(uploads[0]!)['detections']).toEqual(saved.detections)
  })

  test('A17d: saved with no connection into a room the place has, Open Kitchen opens the room\'s page', { tag: '@rescan-replay' }, async ({ page }) => {
    await places(page, [placeOf('home', 'Home', [{ areaId: 'kitchen', name: 'Kitchen' }])])
    await remember(page, 'home')
    await startArScan(page)
    await skipCalibration(page)
    await place(page, [{ label: 'oven', x: 0, y: 0.8, z: -8 }])
    const sheet = await openFinish(page)
    await expect(sheet.getByLabel('Room name')).toHaveValue('Kitchen')
    await page.context().setOffline(true)
    await saveFrom(sheet)
    await expect(sheet.locator('.fp-sheet-title')).toHaveText('Saved on this phone', { timeout: 30_000 })
    await expect(sheet.locator('.fp-sheet-actions button')).toHaveText(['Open Kitchen'])
    await shot(page, 'A17d-open-kitchen')
    // The dev server's page can't load offline, so the connection is back for the reload and the upload stays refused.
    await page.route('**/upload-scan', (route) => route.abort())
    await page.context().setOffline(false)
    await sheet.locator('.fp-sheet-actions button').click()
    await expect(page.locator('#room-page-title')).toHaveText('Kitchen', { timeout: 30_000 })
    await expect(page.locator('.fp-toast', { hasText: 'saved' }), 'the sheet has said it').toHaveCount(0)
    await shot(page, 'A17d-room-page')
    // Not sent yet, so the phone's record of the walk stays. It goes once the upload gets through.
    expect(await walksKept(page)).toBe(1)
    await page.unroute('**/upload-scan')
    await page.route('**/upload-scan', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ filename: 'room-scan-kitchen.glb' }) }))
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(() => walksKept(page), { timeout: 15_000 }).toBe(0)
  })

  test('A17e: a server that refuses the scan keeps it on this phone, with Details, Scans on this phone and Delete', async ({ page }) => {
    await places(page, [placeOf('home', 'Home')])
    await remember(page, 'home')
    await page.route('**/upload-scan', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"disk full"}' }))
    await startArScan(page)
    await skipCalibration(page)
    await place(page, [{ label: 'oven', x: 0, y: 0.8, z: -8 }])
    const sheet = await openFinish(page)
    await expect(sheet.getByLabel('Room name')).toHaveValue('Kitchen')
    await saveFrom(sheet)

    await expect(sheet.locator('.fp-sheet-title')).toHaveText('localhost didn\'t take the scan', { timeout: 30_000 })
    await expect(sheet.locator('.fp-finish-state-line')).toHaveText('It\'s kept on this phone with its 3D dots, photos and things, until it\'s sent or you delete it.')
    const actions = sheet.locator('.fp-sheet-actions')
    await expect(actions.getByRole('button')).toHaveText(['Try again', 'Scans on this phone', 'Details'])
    await actions.getByRole('button', { name: 'Details' }).click()
    await expect(sheet.locator('.fp-finish-details')).toHaveText('the server did not take it (500)')
    await shot(page, 'A17e-refused')

    // A17f: the walk has ended, so the sheet goes and the page shows the scan, its room and why it waits, with Try again
    // and Delete. Its Back goes to Home.
    await actions.getByRole('button', { name: 'Scans on this phone' }).click()
    await expect(finishSheet(page)).toHaveCount(0)
    const outbox = page.locator('.fp-page.fp-outbox')
    await expect(outbox.locator('.fp-topbar')).toContainText('Home')
    await expect(outbox.locator('.fp-page-title')).toHaveText('Scans on this phone')
    await expect(outbox.locator('.fp-outbox-intro')).toHaveText('Current server is localhost. Each scan waits on this phone for its original server and account. You can delete a local copy here.')
    const row = outbox.locator('.fp-outbox-row')
    await expect(row).toHaveCount(1)
    await expect(row.locator('.fp-row-title')).toHaveText(/^Kitchen, today at \d{1,2}:\d{2}$/)
    await expect(row.locator('.fp-row-meta')).toHaveText('Waiting to send. localhost refused it (500).')
    await expect(row.getByRole('button')).toHaveText(['Try again', 'Delete'])
    // The walk's last toast (the skipped calibration's line) lasts its 4 s and goes.
    await expect(page.locator('.fp-toast')).toHaveCount(0, { timeout: 10_000 })
    // A page follows the phone's light or dark setting; only the trash icon is red.
    const deleteButton = row.getByRole('button', { name: 'Delete' })
    expect(await deleteButton.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(await deleteButton.locator('.fp-icon').evaluate((el) => getComputedStyle(el).color))
    await shot(page, 'A17f-scans-on-this-phone')
    await page.emulateMedia({ colorScheme: 'dark' })
    await shot(page, 'A17f-scans-on-this-phone-dark')
    await page.emulateMedia({ colorScheme: 'light' })

    expect(await walksKept(page)).toBe(1)
    await row.getByRole('button', { name: 'Delete' }).click()
    const confirm = page.locator('dialog.fp-confirm[open]:not(.is-closing)')
    await expect(confirm.locator('.fp-sheet-title')).toHaveText('Delete this scan?')
    await expect(confirm).toContainText('This phone holds the only copy of it. This can\'t be undone.')
    await expect(confirm.getByRole('button', { name: 'Keep it' })).toBeFocused()
    await confirm.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(outbox.locator('.fp-outbox-none')).toHaveText('No scan is kept on this phone.')
    await expect.poll(() => walksKept(page), { message: 'Delete takes the walk\'s photos and things too' }).toBe(0)

    // Back goes to Home.
    await page.goBack()
    await expect(page.locator('#start-ar-btn')).toBeVisible({ timeout: 30_000 })
  })
})

test('Finish keeps the original place when an earlier Home refresh returns 403 during a walk', async ({ page }) => {
  await places(page, [placeOf('workshop', 'Workshop')])
  await remember(page, 'workshop')
  await page.route('**/authenticate/whoami', route => route.fulfill({ json: { sub: 'user-a' } }))
  await page.route('**/projects/*/world', route => route.fulfill({ json: { scans: [], things: [], jobs: [], editPatches: [] } }))
  await page.goto('/?mock=xr8&project=workshop')
  await expect(page.locator('#home-place-name')).toHaveText('Workshop', { timeout: 30_000 })
  await expect(page.locator('#start-screen')).toHaveAttribute('data-probe', 'settled', { timeout: 30_000 })
  let release = (): void => {}
  let signalRequest = (): void => {}
  const held = new Promise<void>(resolve => { release = resolve })
  const asked = new Promise<void>(resolve => { signalRequest = resolve })
  await page.route('**/projects', async route => {
    signalRequest()
    await held
    return route.fulfill({ status: 403, json: {} })
  })
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await asked
  await page.locator('#start-ar-btn').click()
  await skipCalibration(page)
  const denied = page.waitForResponse(response => response.url().endsWith('/projects') && response.status() === 403)
  release()
  await denied
  await place(page, [{ label: 'table', x: 0.4, y: 0.6, z: -8 }])
  await expect(page.locator('#things-btn')).toHaveAttribute('aria-label', 'Things, 1')
  const sheet = await openFinish(page)
  await expect(sheet.locator('.fp-finish-place .fp-row-title')).toHaveText('Workshop')
})

test('a first walk from a linked room keeps its verified Place and area', async ({ page }) => {
  test.setTimeout(60_000)
  const server = await places(page, [placeOf('flat-1', 'Test flat', [{ areaId: 'k-1', name: 'Kitchen' }])])
  let upload: Buffer | null = null
  await page.route('**/upload-scan', route => {
    upload = route.request().postDataBuffer()
    return route.fulfill({ json: { filename: 'linked-kitchen.glb' } })
  })
  await page.goto('/?world=project-flat-1&project=flat-1&room=k-1&mock=xr8&firstrun=1')
  await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Start without them' }).click()
  await expect(page.locator('#camera-hud')).toHaveAttribute('data-points', /^[1-9]\d*$/, { timeout: 20_000 })
  const sheet = await openFinish(page)
  await expect(sheet.locator('.fp-finish-place .fp-row-title')).toHaveText('Test flat')
  await expect(sheet.getByLabel('Room name')).toHaveValue('Kitchen')
  await saveFrom(sheet)
  await expect.poll(() => upload !== null, { timeout: 20_000 }).toBe(true)
  expect(metadataOf(upload!)).toMatchObject({ projectId: 'flat-1', areaId: 'k-1' })
  expect(server.created).toHaveLength(0)
})
