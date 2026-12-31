/**
 * WP-2B: the WebXR scanner in scene mode (`?xrscene=on`, what /quest.html opens) on iwer's emulated Quest 3 with a room.
 *
 * `?mockscene=room` gives the emulator the room src/test/webxr-emulation.ts builds (a floor, a ceiling, four walls as
 * planes, a couch and a table as labelled meshes), as iwer's own XRPlane and XRMesh objects in each frame: iwer fills
 * `detectedPlanes` and `detectedMeshes` only from a synthetic environment, and this repo has no `@iwer/sem`. The session
 * must ask for the room and require nothing, the provider must read it (the panel counts it), and the panel's Add tag
 * must place a label where a controller's ray meets the floor. The panel's Export must export a sparse scan without
 * the page's low-quality confirm(), which nobody in the headset can see or answer. The panel's state is on
 * `window.__xrSessionPanel` under `?mock=`.
 *
 * Run: npx playwright test --project=chromium-mock mock-webxr-scene
 */
import { test, expect, type Page } from '@playwright/test'
import { withoutSavedPlaces } from './support/start-scan'
import { AUTO_CAPTURE_KEY, SCAN_DB_NAME, SCAN_OUTBOX_DB_NAME } from '../src/shared/storage-keys'
import { OTHER_LABEL, TAG_MENU } from '../src/shared/thing-categories'

type Vec3 = { x: number; y: number; z: number }
interface PanelHook {
  placed: boolean
  state: {
    mode: string
    walk?: import('../src/ar/xr-panel-layout').PanelWalk
    status?: string
    roomPlanes?: string
    scene?: { planes: number; meshes: number; volumes: number; roomSetup: string }
    tag?: import('../src/ar/xr-panel-layout').PanelTag
  }
  buttons: Array<{ action: string; label: string; enabled?: boolean; world: Vec3 | null }>
  pressed: string[]
  tabs: Array<{key:string;position:Vec3;selected:boolean}>
  tags: Array<{ worldPos: Vec3; label: string; category?: string | null; sceneObjectId?: string }>
  aim: Vec3 | null
}

/** Where the controller is held: right hand, a little below the eyes. */
const HAND: Vec3 = { x: 0.15, y: 1.3, z: 0 }

/** The quaternion that turns -Z, the way a controller points, towards `d`. */
function aimAt(d: Vec3): { x: number; y: number; z: number; w: number } {
  const len = Math.hypot(d.x, d.y, d.z)
  const b = { x: d.x / len, y: d.y / len, z: d.z / len }
  const q = { x: b.y, y: -b.x, z: 0, w: 1 - b.z }
  const n = Math.hypot(q.x, q.y, q.z, q.w)
  return { x: q.x / n, y: q.y / n, z: q.z / n, w: q.w / n }
}

async function panel(page: Page): Promise<PanelHook | null> {
  return page.evaluate(() => (window as never as { __xrSessionPanel?: PanelHook }).__xrSessionPanel ?? null)
}

/** Holds the right hand or controller at HAND, pointing at `target`. */
async function point(page: Page, target: Vec3): Promise<void> {
  const q = aimAt({ x: target.x - HAND.x, y: target.y - HAND.y, z: target.z - HAND.z })
  await page.evaluate(({ origin, q }) => {
    const device = (window as never as { __iwerDevice: any }).__iwerDevice
    const input = device.primaryInputMode === 'hand' ? device.hands.right : device.controllers.right
    input.position.set(origin.x, origin.y, origin.z)
    input.quaternion.set(q.x, q.y, q.z, q.w)
  }, { origin: HAND, q })
}

async function pull(page: Page): Promise<void> {
  for (const pressure of [1, 0]) {
    await page.evaluate(value => {
      const device = (window as never as { __iwerDevice: any }).__iwerDevice
      if (device.primaryInputMode === 'hand') device.hands.right.updatePinchValue(value)
      else device.controllers.right.updateButtonValue('trigger', value)
    }, pressure)
    await page.waitForTimeout(300)
  }
}

/** The tags placed by hand that the scanner's store has written to the browser's database, with their facts. */
async function storedUserTags(page: Page): Promise<Array<{ label: string; facts?: Record<string, unknown>; factSources?: Record<string, string> }>> {
  return page.evaluate((name) => new Promise((resolve, reject) => {
    const open = indexedDB.open(name)
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const read = db.transaction('sessions', 'readonly').objectStore('sessions').getAll()
      read.onerror = () => reject(read.error)
      read.onsuccess = () => {
        const records = read.result as Array<{ detections: Array<[string, { origin?: string; label: string; facts?: Record<string, unknown>; factSources?: Record<string, string> }]> }>
        db.close()
        resolve(records.flatMap((record) => record.detections.map(([, det]) => det)).filter((det) => det.origin === 'user'))
      }
    }
  }), SCAN_DB_NAME)
}

async function pressButton(page: Page, action: string): Promise<void> {
  const target = (await panel(page))?.buttons.find((b) => b.action === action)?.world
  expect(target, `the panel has a ${action} button with a place in the room`).toBeTruthy()
  await point(page, target!)
  await page.waitForTimeout(200)
  await pull(page)
}

test.describe('WebXR scene mode on an emulated Quest 3 with a room', () => {
  test.setTimeout(120_000)

  test('the session asks for the room, the panel counts it, and Add tag places a label where the ray meets the floor', async ({ page }) => {
    const lines: string[] = []
    page.on('console', (message) => lines.push(message.text()))
    await page.goto('/?ar=webxr&xrscene=on&mock=webxr&mockscene=room')
    await expect.poll(() => page.evaluate(() => !!(window as never as { __iwerDevice?: unknown }).__iwerDevice), { timeout: 15_000 }).toBeTruthy()
    await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
    await page.click('#start-ar-btn')

    // One line says what was asked for and what the emulated Quest granted: the room, and nothing required.
    await expect.poll(() => lines.find((line) => line.startsWith('[webxr] session:')) ?? '', { timeout: 30_000 }).toContain('mode scene')
    const session = lines.find((line) => line.startsWith('[webxr] session:'))!
    expect(session).toContain('asked required [] optional [local-floor, hit-test, anchors, plane-detection, mesh-detection, dom-overlay, hand-tracking]')
    expect(session).toMatch(/granted \[[^\]]*plane-detection[^\]]*\]/)
    expect(session).toMatch(/granted \[[^\]]*mesh-detection[^\]]*\]/)

    // The panel counts the emulated room: six planes, the two meshes, and both meshes as objects. iwer has no room setup,
    // so Set up room is not offered; Export is, dim while the scan has nothing to export.
    await expect.poll(async () => (await panel(page))?.state.scene?.planes ?? 0, { timeout: 30_000 }).toBe(6)
    await expect.poll(async () => (await panel(page))?.state.scene).toEqual({ planes: 6, meshes: 2, volumes: 2, roomSetup: 'none' })
    expect(lines.some((line) => line.startsWith('[webxr] scene label "couch" → sofa'))).toBe(true)
    await expect.poll(async () => (await panel(page))!.buttons.map(b => b.action))
      .toEqual(['more', 'ask', 'things', 'finish-scan'])
    await pressButton(page, 'more')
    const actions = (await panel(page))!.buttons.map((b) => b.action)
    expect(actions).toEqual(['back', 'export', 'add-tag', 'tag-sync', 'toggle-scan', 'capture', 'finish-scan'])
    // During navigation into More the first objects may already have enabled Export.
    await expect.poll(async () => (await panel(page))!.buttons.find(b => b.action === 'export')?.enabled
      === await page.locator('#panel-export-glb-btn').isEnabled()).toBe(true)

    const planes = 'Planes · Floor 1 · Walls 4 · Ceiling 1'
    await expect(page.locator('#room-plane-counts')).toHaveText(planes, { timeout: 10_000 })
    await expect.poll(async () => (await panel(page))?.state.roomPlanes).toBe(planes)

    // This controller action runs locally while the document is hidden in WebXR.
    const guide = page.locator('#camera-hud .fp-guide')
    await expect(guide).toBeHidden()
    await pressButton(page, 'back')
    await pressButton(page, 'ask')
    await pressButton(page, 'guide')
    await expect(guide).toBeVisible()
    await expect.poll(async () => (await panel(page))?.state.walk?.page).toBe('walk')
    await pressButton(page, 'dismiss-guide')
    await expect(guide).toBeHidden()

    // Pinch alone must give both a visible aim preview and a select event.
    await page.evaluate(() => { (window as never as { __iwerDevice: any }).__iwerDevice.primaryInputMode = 'hand' })
    // Add tag: the one tag menu (wave 27, 0004). Its groups in its order: Next steps to the second, Previous back to the
    // first. Open it, one step along its labels, then the floor 1.5 m ahead.
    await pressButton(page, 'more')
    await pressButton(page, 'tag-sync')
    await expect.poll(async () => (await panel(page))?.state.tag?.sync).toBe('origin')
    await pressButton(page, 'tag-back')
    await expect.poll(async () => (await panel(page))?.state.walk?.page).toBe('walk')
    await pressButton(page, 'things')
    await expect.poll(async () => (await panel(page))?.state.walk?.page).toBe('things')
    await pressButton(page, 'add-tag')
    await expect.poll(async () => (await panel(page))?.state.mode).toBe('tag')
    expect((await panel(page))!.state.tag).toMatchObject({ group: TAG_MENU[0]!.name, label: null })
    await pressButton(page, 'tag-next')
    await expect.poll(async () => (await panel(page))?.state.tag?.group).toBe(TAG_MENU[1]!.name)
    await pressButton(page, 'tag-prev')
    await expect.poll(async () => (await panel(page))?.state.tag?.group).toBe(TAG_MENU[0]!.name)
    await pressButton(page, 'tag-open')
    await expect.poll(async () => (await panel(page))?.state.tag?.label).toBe(TAG_MENU[0]!.labels[0])
    await pressButton(page, 'tag-next')
    const label = TAG_MENU[0]!.labels[1]!
    await expect.poll(async () => (await panel(page))?.state.tag?.label).toBe(label)
    await point(page, { x: 0.15, y: 0, z: -1.5 })
    await expect.poll(async () => (await panel(page))?.state.tag?.aim, { timeout: 10_000 }).toBe('floor')
    await pull(page)
    await expect.poll(async () => (await panel(page))?.tags.length ?? 0).toBe(1)
    const tag = (await panel(page))!.tags[0]!
    expect(tag.label).toBe(label)
    expect(tag.category).toBe('Furniture')
    expect(tag.sceneObjectId).toMatch(/^plane-/)
    expect(Math.abs(tag.worldPos.z + 1.5)).toBeLessThan(0.05)
    // The scanner stores it with its category as a person's fact, in Memory's spelling: what the editor and the
    // inventory read back once the scan is uploaded.
    await expect.poll(async () => (await storedUserTags(page)).map((det) => [det.label, det.facts?.['category'], det.factSources?.['category']]), { timeout: 15_000 })
      .toEqual([[label, 'Furniture', 'user']])

    // `other` is in every group, so only the group it was picked in can file it: two steps back from the second label
    // wraps to the last, `other`, and it is stored under Furniture (src/main.ts passes the panel's category on).
    await pressButton(page, 'tag-prev')
    await pressButton(page, 'tag-prev')
    await expect.poll(async () => (await panel(page))?.state.tag?.label).toBe(OTHER_LABEL)
    await point(page, { x: -0.15, y: 0, z: -1.5 })
    await expect.poll(async () => (await panel(page))?.state.tag?.aim, { timeout: 10_000 }).toBe('floor')
    await pull(page)
    await expect.poll(async () => (await panel(page))?.tags.length ?? 0).toBe(2)
    await expect.poll(async () => (await storedUserTags(page))
      .map((det) => [det.label, det.facts?.['category'], det.factSources?.['category']])
      .sort((x, y) => String(x[0]).localeCompare(String(y[0]))), { timeout: 15_000 })
      .toEqual([[OTHER_LABEL, 'Furniture', 'user'], [label, 'Furniture', 'user']])

    // Done, and a trigger at the floor no longer tags.
    await pressButton(page, 'tag-done')
    await expect.poll(async () => (await panel(page))?.state.mode).toBe('scan')
    await point(page, { x: 0.15, y: 0, z: -1.5 })
    await page.waitForTimeout(200)
    await pull(page)
    expect((await panel(page))!.tags.length).toBe(2)
    // The label remains targetable after placement ends. Hit the actual tab,
    // not the ground underneath it. A second press clears the selection.
    const tab = async () => (await panel(page))?.tabs.find(t => Math.abs(t.position.x-.15)<.05 && Math.abs(t.position.z+1.5)<.05)
    await expect.poll(tab).toBeDefined()
    const saved = (await tab())!
    await point(page, saved.position)
    await pull(page)
    await expect.poll(async () => (await tab())?.selected).toBe(true)
    await page.screenshot({path:test.info().outputPath('selected-tab.png')})
    await pull(page)
    await expect.poll(async () => (await tab())?.selected).toBe(false)
    expect((await panel(page))!.tags.length).toBe(2)
  })
})

test.describe('WebXR scene mode: Export from the headset panel', () => {
  test.setTimeout(120_000)
  // The upload is answered here, and a service worker would send it past the route (see mock-export-outcome.spec.ts).
  test.use({ serviceWorkers: 'block' })

  async function openRoom(page: Page, outcome: 'saved' | 'offline' | 'sign-in') {
    const dialogs: string[] = []
    page.on('dialog', (dialog) => {
      dialogs.push(`${dialog.type()}: ${dialog.message()}`)
      void dialog.dismiss()
    })
    let manualPosts = 0
    let owner: string | undefined
    let sidecar: {
      autoSaved?: boolean
      sceneGraph?: { syncAnchor?: { label: string; epoch: number; forward: Vec3; position: Vec3 }; epoch: number }
    } = {}
    // Keep the account, its empty library, and the outbox's optional
    // owner check consistent, even when other specs use the same server.
    await withoutSavedPlaces({ page })
    await page.route('**/projects/proj-default/world', route => route.fulfill({ status: 404, json: {} }))
    await page.route('**/worlds/default', route => route.fulfill({ status: 404, json: {} }))
    await page.route(/\/capabilities(?:\?.*)?$/, route => route.fulfill({ json: { pipelines: [] } }))
    await page.route('**/authenticate/status', route => route.fulfill({ json: { enabled: true } }))
    await page.route('**/health', route => outcome === 'offline'
      ? route.fulfill({ status: 503, json: { status: 'unavailable' } })
      : route.fulfill({ json: { status: 'ok' } }))
    await page.route(/\/authenticate\/whoami(?:\?optional=1)?$/, route => route.fulfill({ json: { sub: 'xr-test' } }))
    await page.route('**/upload-scan', async (route) => {
      const request = route.request()
      const data = await new Response(new Uint8Array(request.postDataBuffer()!), {
        headers: { 'content-type': request.headers()['content-type']! },
      }).formData()
      // A concurrent autosave uses this route too. Only the manual upload
      // proves the panel exported this scan under the expected account.
      const metadata: typeof sidecar = JSON.parse(String(data.get('metadata')))
      if (metadata.autoSaved === false) {
        manualPosts++
        sidecar = metadata
        owner = request.headers()['x-scan-owner']
      }
      if (outcome === 'sign-in') return route.fulfill({ status: 401, json: { error: 'Sign in' } })
      await route.fulfill({
        status: 200, contentType: 'application/json', body: JSON.stringify({ filename: 'room-scan-headset.glb' }),
      })
    })
    // Auto photos off: a photo taken just after the export writes "Capturing…" over the line this test reads, and on this
    // mock it is never answered. The panel's Export comes on with the room's objects, not with photos.
    await page.addInitScript((key) => localStorage.setItem(key, 'off'), AUTO_CAPTURE_KEY)
    await page.goto('/?ar=webxr&xrscene=on&mock=webxr&mockscene=room')
    await expect.poll(() => page.evaluate(() => !!(window as never as { __iwerDevice?: unknown }).__iwerDevice), { timeout: 15_000 }).toBeTruthy()
    await expect(page.locator('#start-ar-btn')).toBeEnabled({ timeout: 30_000 })
    await page.click('#start-ar-btn')

    // The room's couch and table are the scan's first objects, so the panel's Export comes on. Seconds in, the scan is
    // sparse, and the page's own Export would ask "Export anyway?" first: a question nobody in the headset can see.
    await expect.poll(async () => (await panel(page))?.placed ?? false, { timeout: 30_000 }).toBe(true)
    return { dialogs, upload: () => ({ manualPosts, owner, sidecar }) }
  }

  test('a sparse scan is exported without a confirm() the headset cannot show, and the panel says it is sparse (review C3)', async ({ page }) => {
    const { dialogs, upload } = await openRoom(page, 'saved')
    await pressButton(page, 'things')
    await expect.poll(async () => (await panel(page))?.state.walk?.labels ?? [], { timeout: 30_000 }).toEqual(expect.arrayContaining(['sofa', 'table']))
    await pressButton(page, 'back')
    await pressButton(page, 'more')
    await pressButton(page, 'tag-sync')
    await point(page, { x: -.9, y: 0, z: -1.5 })
    await expect.poll(async () => (await panel(page))?.state.tag?.floorAim?.ready).toBe(true)
    await pull(page)
    await point(page, { x: -.35, y: 0, z: -1.5 })
    await expect.poll(async () => (await panel(page))?.state.tag?.floorAim).toEqual({ ready: false, distanceCm: 55 })
    await pull(page)
    expect((await panel(page))?.state.tag?.sync).toBe('heading')
    expect((await panel(page))?.tags).toHaveLength(0)
    await point(page, { x: .15, y: 0, z: -1.5 })
    await expect.poll(async () => (await panel(page))?.state.tag?.floorAim).toEqual({ ready: true, distanceCm: 105 })
    await pull(page)
    await expect.poll(async () => (await panel(page))?.tags.at(-1)?.label).toBe('Sync point')
    await expect.poll(async () => (await storedUserTags(page)).map(t=>t.label)).toContain('Sync point')
    await pressButton(page, 'more')
    await expect.poll(async () => (await panel(page))?.buttons.find((b) => b.action === 'export')?.enabled, { timeout: 30_000 }).toBe(true)
    await expect(page.locator('#camera-hud')).toHaveAttribute('data-verdict', 'needs-rescan', { timeout: 10_000 })
    await pressButton(page, 'export')

    await expect.poll(async () => (await panel(page))?.state.status ?? '', {
      timeout: 45_000,
      message: 'the export ran, and the line the panel shows says the scan is sparse',
    }).toContain('Exported, but scan quality is low')
    const { owner, sidecar } = upload()
    expect(owner).toBe('xr-test')
    expect(sidecar.autoSaved).toBe(false)
    const anchor=sidecar.sceneGraph?.syncAnchor
    expect(anchor?.label).toBe('Sync point')
    expect(anchor?.epoch).toBe(sidecar.sceneGraph?.epoch)
    expect(anchor?.forward.x).toBeCloseTo(1,2)
    expect(anchor?.position.x).toBeCloseTo(-.9,2)
    expect(dialogs, 'no dialog was raised').toEqual([])
    expect((await panel(page))!.pressed).toContain('export')
  })

  for (const outcome of ['offline', 'sign-in'] as const) {
    test(`the panel explains why a manual export is queued (${outcome})`, async ({ page }) => {
      const { dialogs, upload } = await openRoom(page, outcome)
      await pressButton(page, 'more')
      await expect.poll(async () => (await panel(page))?.buttons.find(b => b.action === 'export')?.enabled, { timeout: 30_000 }).toBe(true)
      await pressButton(page, 'export')
      const signIn = outcome === 'sign-in'
      const message = signIn ? 'Saved here · Sign in to send' : 'Saved here · Waiting for network'
      await expect.poll(async () => (await panel(page))?.state.status, { timeout: 45_000 }).toBe(message)
      expect((await panel(page))?.pressed).toContain('export')
      expect(dialogs).toEqual([])
      expect(upload().manualPosts).toBe(signIn ? 1 : 0)
      expect(upload().owner).toBe(signIn ? 'xr-test' : undefined)
      // A status alone cannot prove the model is still on this headset.
      const held = await page.evaluate(name => new Promise((resolve, reject) => {
        const open = indexedDB.open(name)
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const db = open.result
          const tx = db.transaction(['scans', 'bodies'])
          const scans = tx.objectStore('scans').getAll()
          const bodies = tx.objectStore('bodies').getAll()
          tx.onabort = () => reject(tx.error)
          tx.oncomplete = () => {
            db.close()
            const row = scans.result.find(r => r.autoSaved === false)
            const body = bodies.result.find(b => b.localId === row?.localId)
            resolve({ state: row?.state, reason: row?.reason, owner: row?.destination?.subject, kept: body?.glb.byteLength > 0 })
          }
        }
      }), SCAN_OUTBOX_DB_NAME)
      expect(held).toEqual({
        state: 'queued', owner: 'xr-test', kept: true,
        reason: signIn ? 'the server wants a sign-in' : 'waiting for a connection',
      })
    })
  }
})
