/**
 * The Room page (wave 29's 0011, the design's A18) at 411 x 960: a tap on a room on Home opens it, with its head, news,
 * plan, things, Check these, Make more, scans and notes. Each change it makes is sent to the server as the editor or the
 * walk sends it: a tag edit, a job, a comment, the place written whole, a scan deleted.
 *
 * The Scan server is routed in the page, as tests/mock-footprint-home.spec.ts routes it, so the page reads a place with
 * rooms and the inventory the design draws without a real scan behind them. Set SHOTS to a folder to keep pictures.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { join } from 'node:path'
import { ROOM_COPY, roomMeta } from '../src/ui/fp/room-copy'
import { roomGlb } from './support/room-glb'
import { doubleTap, moveFingers, pageZoom, pinch } from './support/touch'

test.use({
  viewport: { width: 411, height: 960 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
})

const NOW = Date.now()
const SCANNED = new Date(NOW - 60 * 60_000).toISOString()
const EARLIER = new Date(NOW - 5 * 86_400_000).toISOString()

interface Place {
  projectId: string
  name: string
  floors: unknown[]
  areas: { areaId: string, name: string, kind: string }[]
  createdAt: number
  updatedAt: number
  revision?: number
}

const place = (): Place => ({
  projectId: 'home',
  name: 'Home',
  floors: [],
  areas: [{ areaId: 'living', name: 'Living room', kind: 'room' }, { areaId: 'kitchen', name: 'Kitchen', kind: 'room' }],
  createdAt: 1,
  updatedAt: 1,
  revision: 1,
})

const MATRIX = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const scan = (scanId: string, areaId: string, capturedAt: string, detectionCount: number | null, calibrationStatus = 'verified') =>
  ({ scanId, sessionId: `sess-${scanId}`, filename: `${scanId}.glb`, areaId, capturedAt, calibrationStatus, localToWorld: MATRIX, calibratedLocalToWorld: MATRIX, detectionCount })

/** A row of the place's inventory, seen by the living room's newest scan. */
const row = (id: string, label: string, extra: Record<string, unknown> = {}) => ({
  id: `s-living:${id}:lod`,
  thingId: null,
  label,
  labelSource: 'scan',
  description: null,
  confidence: 0.92,
  position: { x: 0, y: 0, z: 0 },
  scanId: 's-living',
  scanIds: ['s-living'],
  photos: [{ frameId: `f-${id}`, scanId: 's-living', url: `/sessions/sess/keyframes/${id}.jpg`, u: 320, v: 240, width: 640, height: 480, depthM: 2 }],
  ...extra,
})

const INVENTORY = [
  row('tv', 'TV', { description: 'Wall-mounted, black' }),
  row('desk', 'Desk', { description: 'Wood, with a monitor' }),
  row('cabinet', 'Cabinet', { description: 'Dark wood, with drawers' }),
  row('lamp', 'Lamp', { description: 'Floor lamp, white shade' }),
  row('toy', 'toy', { confidence: 0.54 }),
  row('curtain', 'Curtain', { position: null }),
]

/** A 2 x 2 JPEG-sized PNG: the keyframes' stand-in. */
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVQI12P4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64')

interface ServerState {
  place: Place
  world: { scans: unknown[], things: unknown[], jobs: unknown[], editPatches: unknown[], comments: unknown[] }
  inventory: ReturnType<typeof row>[]
  tagEdits: { filename: string, body: unknown }[]
  jobs: unknown[]
  comments: unknown[]
  deleted: string[]
  puts: Place[]
}

async function scanServer(page: Page): Promise<ServerState> {
  const state: ServerState = {
    place: place(),
    world: {
      scans: [scan('s-living', 'living', SCANNED, 18), scan('s-living-old', 'living', EARLIER, null), scan('s-kitchen', 'kitchen', EARLIER, 13, 'uncalibrated')],
      // A server's world has things only once its matching job has run, which most places' never has. The inventory counts.
      things: [],
      jobs: [{ jobId: 'j1', worldId: 'w', type: 'lingbot-map-reconstruct', scanId: 's-living', status: 'processing', capabilities: [], createdAt: '', updatedAt: '' }],
      editPatches: [],
      comments: [],
    },
    inventory: INVENTORY.map((item) => ({ ...item })),
    tagEdits: [],
    jobs: [],
    comments: [],
    deleted: [],
    puts: [],
  }
  await page.route('**/projects', (route: Route) => (route.request().method() === 'GET' ? route.fulfill({ json: [state.place] }) : route.fallback()))
  await page.route(/\/projects\/home$/, (route: Route) => {
    const request = route.request()
    if (request.method() === 'PUT') {
      const body = request.postDataJSON() as Place & { expectedUpdatedAt: number }
      state.puts.push(body)
      if (body.expectedUpdatedAt !== state.place.updatedAt) {
        return route.fulfill({ status: 409, json: { current: state.place } })
      }
      state.place = { ...body, updatedAt: state.place.updatedAt + 1, revision: (state.place.revision ?? 1) + 1 }
      return route.fulfill({ json: state.place })
    }
    if (request.method() === 'GET') return route.fulfill({ json: state.place })
    return route.fallback()
  })
  await page.route(/\/projects\/[^/]+\/world$/, (route: Route) => route.fulfill({ json: state.world }))
  await page.route('**/worlds/default', (route: Route) => route.fulfill({ status: 404, json: {} }))
  await page.route('**/worlds/project-home/inventory', (route: Route) => route.fulfill({ json: state.inventory }))
  await page.route('**/worlds/project-home/jobs', (route: Route) => {
    const body = route.request().postDataJSON() as { type: string, scanId: string }
    state.jobs.push(body)
    state.world.jobs = [...state.world.jobs, { jobId: `j${state.jobs.length + 1}`, worldId: 'w', type: body.type, scanId: body.scanId, status: 'queued', capabilities: [], createdAt: '', updatedAt: '' }]
    return route.fulfill({ status: 202, json: {} })
  })
  await page.route('**/worlds/project-home/comments', (route: Route) => {
    const body = route.request().postDataJSON() as { body: string, areaId?: string }
    state.comments.push(body)
    state.world.comments = [{ commentId: `c${state.comments.length}`, worldId: 'w', body: body.body, areaId: body.areaId ?? null, actorId: 'me', actorRole: 'owner', createdAt: new Date().toISOString() }, ...state.world.comments]
    return route.fulfill({ status: 201, json: {} })
  })
  await page.route(/\/scans\/[^/]+\/tag-edits$/, (route: Route) => {
    const filename = decodeURIComponent(new URL(route.request().url()).pathname.split('/')[2]!)
    const body = route.request().postDataJSON() as { objectId: string, label?: string, visible?: boolean }
    state.tagEdits.push({ filename, body })
    state.inventory = state.inventory.flatMap((item) => {
      if (item.id !== `s-living:${body.objectId}:lod`) return [item]
      if (body.visible === false) return []
      return [{ ...item, label: body.label ?? item.label, labelSource: 'person' }]
    })
    return route.fulfill({ json: { ok: true } })
  })
  await page.route(/\/scans\/[^/]+\.glb$/, (route: Route) => {
    if (route.request().method() !== 'DELETE') return route.fallback()
    const filename = decodeURIComponent(new URL(route.request().url()).pathname.split('/')[2]!)
    state.deleted.push(filename)
    state.world.scans = state.world.scans.filter((item) => (item as { filename: string }).filename !== filename)
    return route.fulfill({ json: { ok: true, filename } })
  })
  await page.route('**/sessions/sess/keyframes/*', (route: Route) => route.fulfill({ contentType: 'image/png', body: PIXEL }))
  await page.route('**/capabilities?versions=0', (route: Route) => route.fulfill({
    json: { pipelines: [
      { id: 'capture-inference', status: 'ready' },
      { id: 'lingbot-map-reconstruct', status: 'ready' },
      { id: 'splat-train', status: 'ready' },
      { id: 'floor-plan', status: 'ready' },
      { id: 'panoptic-scan', status: 'missing' },
    ] },
  }))
  return state
}

async function openRoom(page: Page, name = 'Living room'): Promise<void> {
  await page.goto('/?mock=xr8&project=home')
  await expect(page.locator('#home-place-meta')).toBeVisible({ timeout: 30_000 })
  await page.locator('#home-rooms .fp-row', { hasText: name }).first().click()
  await expect(page.locator('#room-page')).toBeVisible()
  // The inventory has things for the living room only: the Make more list comes with the server's report either way.
  await expect(page.locator(name === 'Living room' ? '#room-page-things' : '#room-page-make')).toBeVisible({ timeout: 15_000 })
}

test.describe('The Room page', () => {
  test.setTimeout(90_000)

  test('A18: the plan is the walk\'s floor with its things on it, read from the scan\'s model', async ({ page }) => {
    const state = await scanServer(page)
    // Where things stand in the model's 4 x 3 m room, whose middle is its origin.
    const spots: Record<string, { x: number, z: number }> = { TV: { x: 0, z: -1.4 }, Desk: { x: 1.3, z: 1.1 }, Cabinet: { x: 1.2, z: -1 }, Lamp: { x: -1.6, z: 1.2 }, toy: { x: -0.4, z: 0.2 } }
    state.inventory = state.inventory.map((item) => ({ ...item, ...(spots[item.label] ? { position: { x: spots[item.label]!.x, y: 0, z: spots[item.label]!.z } } : {}) }))
    await page.route(/\/scans\/s-living\.glb$/, (route: Route) => (route.request().method() === 'GET'
      ? route.fulfill({ contentType: 'model/gltf-binary', body: roomGlb([]) })
      : route.fallback()))
    await openRoom(page)
    const plan = page.locator('#room-page-plan')
    const drawing = plan.locator('svg')
    await expect(drawing).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('#room-page-plan-caption')).toHaveText(ROOM_COPY.planCaption)
    // One floor in place of its tiles, at the plan's height and the page's width, with the 1 m bar.
    await expect(drawing.locator('.fp-floor')).toHaveCount(1)
    await expect(drawing.locator('.fp-seen')).toHaveCount(0)
    expect((await plan.boundingBox())!.height).toBe(240)
    expect((await drawing.boundingBox())!.width).toBeLessThanOrEqual((await plan.boundingBox())!.width)
    await expect(drawing).toContainText('1 m')
    // The sure things are named, the one to check is a dot and the one with no spot is not on it.
    await expect(drawing.locator('.fp-dot')).toHaveCount(5)
    for (const name of ['TV', 'Desk', 'Cabinet', 'Lamp']) await expect(drawing).toContainText(name)
    await expect(drawing).not.toContainText('Toy')
    await expect(drawing).not.toContainText('Curtain')
    const shots = process.env['SHOTS']
    if (shots) await page.screenshot({ path: join(shots, 'A18-plan.png') })

    await page.locator('#room-page-check .fp-row').first().getByRole('button', { name: ROOM_COPY.remove }).click()
    await expect(drawing.locator('.fp-dot')).toHaveCount(4)
  })

  test('A18: two fingers zoom the plan and not the page; one moves it, a double tap shows it all and then scrolls the page', async ({ page }) => {
    await scanServer(page)
    await page.route(/\/scans\/s-living\.glb$/, (route: Route) => (route.request().method() === 'GET'
      ? route.fulfill({ contentType: 'model/gltf-binary', body: roomGlb([]) })
      : route.fallback()))
    await openRoom(page)
    const frame = page.locator('#room-page-plan > .fp-footprint')
    const tile = frame.locator('.fp-floor').first()
    await expect(tile).toBeVisible({ timeout: 15_000 })
    // A pinch replaces the SVG between input frames. Read its bounds in the
    // page in one step, without a handle to the previous frame's tile.
    const tileBounds = () => frame.evaluate(element => {
      const bounds = element.querySelector('.fp-floor')!.getBoundingClientRect()
      return { width: bounds.width, y: bounds.y }
    })
    const whole = await tileBounds()
    const box = (await page.locator('#room-page-plan').boundingBox())!
    const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    const scrolled = () => page.evaluate(() => [...document.querySelectorAll('*')].reduce((sum, el) => sum + el.scrollTop, 0))

    // Home, under the room page, was scrolled to reach the room.
    const atStart = await scrolled()

    await pinch(page, middle, 80, 150)
    await expect(frame).toHaveClass(/is-zoomed/)
    await expect.poll(async () => (await tileBounds()).width).toBeGreaterThan(whole.width * 1.5)
    expect(await pageZoom(page), 'the page keeps its size').toBe(1)
    const shots = process.env['SHOTS']
    if (shots) await page.screenshot({ path: join(shots, 'A18-plan-zoomed.png') })

    // Zoomed in, one finger moves the plan and the page stays where it is.
    const before = await tileBounds()
    await moveFingers(page, [middle], [{ x: middle.x + 40, y: middle.y + 50 }])
    await expect.poll(async () => (await tileBounds()).y).toBeGreaterThan(before.y + 20)
    expect(await scrolled()).toBe(atStart)

    // A double tap goes back to the whole plan and another zooms to the spot.
    await doubleTap(page, middle)
    await expect(frame).not.toHaveClass(/is-zoomed/)
    await expect.poll(async () => Math.round((await tileBounds()).width)).toBe(Math.round(whole.width))
    await page.waitForTimeout(400)
    await doubleTap(page, middle)
    await expect(frame).toHaveClass(/is-zoomed/)
    await page.waitForTimeout(400)
    await pinch(page, middle, 200, 40)
    await expect(frame).not.toHaveClass(/is-zoomed/)

    // The whole plan leaves one finger to the page, which scrolls.
    await moveFingers(page, [middle], [{ x: middle.x, y: middle.y - 150 }])
    await expect.poll(scrolled).toBeGreaterThan(atStart + 50)
    await expect(frame).not.toHaveClass(/is-zoomed/)

    // Off the plan a pinch is the page's own, for anyone who needs it bigger (WCAG 1.4.4).
    const caption = (await page.locator('#room-page-things').boundingBox())!
    await pinch(page, { x: caption.x + caption.width / 2, y: caption.y + 12 }, 80, 160)
    await expect.poll(() => pageZoom(page)).toBeGreaterThan(1.2)
    await expect(frame).not.toHaveClass(/is-zoomed/)
  })

  test('A18: a model that can\'t be read leaves the empty plan, with no caption', async ({ page }) => {
    await scanServer(page)
    const asked = page.waitForResponse(/\/scans\/s-living\.glb$/)
    await page.route(/\/scans\/s-living\.glb$/, (route: Route) => (route.request().method() === 'GET' ? route.fulfill({ status: 404, json: {} }) : route.fallback()))
    await openRoom(page)
    await asked
    await expect(page.locator('#room-page-plan.is-empty')).toBeVisible()
    await expect(page.locator('#room-page-plan')).toHaveText(ROOM_COPY.planNone)
    await expect(page.locator('#room-page-plan .fp-footprint')).toHaveCount(0)
    await expect(page.locator('#room-page-plan-caption')).toBeHidden()
  })

  test('A18: a room on Home opens its page, with the head, news, plan, things, Check these, Make more, scans and notes', async ({ page }) => {
    await scanServer(page)
    await openRoom(page)
    await expect(page.locator('#room-page-title')).toHaveText('Living room')
    await expect(page.locator('#room-page-meta')).toHaveText(roomMeta(Date.parse(SCANNED), INVENTORY.length, Date.now()))
    await expect(page.locator('#room-page-pill')).toHaveText(ROOM_COPY.linedUp)
    await expect(page.locator('#room-page-news')).toHaveText(/Building the 3D model on .+\./)
    await expect(page.locator('#room-page-not-lined-up')).toHaveCount(0)
    await expect(page.locator('#room-page-plan')).toBeVisible()
    await expect(page.locator('#room-page-look')).toHaveText(ROOM_COPY.lookAround)
    await expect(page.locator('#room-page-scan-again')).toHaveText(ROOM_COPY.scanAgain)

    const things = page.locator('#room-page-things .fp-row')
    await expect(things.locator('.fp-row-title')).toHaveText(['TV', 'Desk', 'Cabinet', 'Show all 4 things', ROOM_COPY.addThing])
    await expect(things.first().locator('.fp-row-meta')).toHaveText('Wall-mounted, black')
    await expect(things.first().locator('img.fp-room-crop')).toHaveCount(1)
    await page.locator('#room-page-show-all').click()
    await expect(things.locator('.fp-row-title')).toHaveText(['TV', 'Desk', 'Cabinet', 'Lamp', ROOM_COPY.addThing])

    const check = page.locator('#room-page-check .fp-row')
    await expect(check).toHaveCount(2)
    await expect(check.nth(0).locator('.fp-row-title')).toHaveText('Is this a toy?')
    await expect(check.nth(0)).toContainText('Not sure (54%)')
    await expect(check.nth(0).getByRole('button')).toHaveText([ROOM_COPY.yes, ROOM_COPY.rename, ROOM_COPY.remove])
    await expect(check.nth(1)).toContainText(ROOM_COPY.notFound)

    const make = page.locator('#room-page-make .fp-room-make')
    await expect(make.locator('.fp-row-title')).toHaveText(['3D model', 'Photo-real 3D', 'Floor plan', 'Deeper analysis'])
    await expect(page.locator('#room-page-make-model')).toContainText(ROOM_COPY.building)
    await expect(page.locator('#room-page-make-photoReal').getByRole('button')).toHaveText(ROOM_COPY.makeIt)
    await expect(page.locator('#room-page-make-floorPlan')).toContainText(ROOM_COPY.needsModel)
    await expect(page.locator('#room-page-make-deeper')).toContainText(/Not on .+\. Whoever set up .+ can add it\./)

    const scans = page.locator('#room-page-scans .fp-row')
    await expect(scans).toHaveCount(2)
    await expect(scans.nth(0).locator('.fp-row-meta')).toHaveText('18 things.')
    await expect(page.locator('#room-page-notes')).toContainText(ROOM_COPY.noNotes)
    await expect(page.locator('#room-page-notes')).toContainText('Notes are for you and the people you share Home with.')

    // Back closes the page and leaves Home as it was.
    await page.locator('#room-page .fp-topbar .is-back').click()
    await expect(page.locator('#room-page')).toHaveCount(0)
    await expect(page.locator('#home-rooms')).toBeVisible()
  })

  test('Check these: Yes keeps the name through the scan\'s tag edit, and Remove takes the thing off', async ({ page }) => {
    const state = await scanServer(page)
    await openRoom(page)
    const toy = page.locator('#room-page-check .fp-row', { hasText: 'Is this a toy?' })
    await toy.getByRole('button', { name: ROOM_COPY.yes }).click()
    await expect.poll(() => state.tagEdits).toEqual([{ filename: 's-living.glb', body: { objectId: 'toy', label: 'toy' } }])
    await expect(page.locator('#room-page-check .fp-row', { hasText: 'Is this a toy?' })).toHaveCount(0)
    await page.locator('#room-page-show-all').click()
    await expect(page.locator('#room-page-things .fp-row-title')).toContainText(['Toy'])

    const lamp = { filename: 's-living.glb', body: { objectId: 'lamp', visible: false } }
    // Remove on a sure thing is the 3D view's (0012); Check these' Remove is for the unsure. Here: a second unsure find.
    state.inventory.push(row('vase', 'vase', { confidence: 0.4 }))
    await page.locator('#room-page .fp-topbar .is-back').click()
    await openRoom(page)
    await page.locator('#room-page-check .fp-row', { hasText: 'Is this a vase?' }).getByRole('button', { name: ROOM_COPY.remove }).click()
    await expect.poll(() => state.tagEdits.at(-1)).toEqual({ filename: 's-living.glb', body: { objectId: 'vase', visible: false } })
    await expect(page.locator('#room-page-check .fp-row', { hasText: 'vase' })).toHaveCount(0)
    expect(state.tagEdits).not.toContainEqual(lamp)
  })

  test('Make it queues the job for the room\'s newest scan, and the row says Building', async ({ page }) => {
    const state = await scanServer(page)
    await openRoom(page)
    await page.locator('#room-page-make-photoReal').getByRole('button', { name: ROOM_COPY.makeIt }).click()
    await expect.poll(() => state.jobs).toEqual([{ type: 'splat-train', scanId: 's-living' }])
    await expect(page.locator('#room-page-make-photoReal')).toContainText(ROOM_COPY.building)
  })

  test('Add a note posts it on the room, and the note is listed', async ({ page }) => {
    const state = await scanServer(page)
    await openRoom(page)
    await page.locator('#room-page-add-note').click()
    await page.locator('#room-page-note-input').fill('The lamp needs a new bulb')
    await page.locator('#room-page-note-save').click()
    await expect.poll(() => state.comments).toEqual([{ body: 'The lamp needs a new bulb', areaId: 'living' }])
    await expect(page.locator('#room-page-notes')).toContainText('The lamp needs a new bulb')
  })

  test('More: Rename writes the place with the room\'s new name; Remove room keeps scans, photos and notes accessible', async ({ page }) => {
    const state = await scanServer(page)
    await openRoom(page)
    await page.locator('#room-page-more').click()
    await page.getByRole('menuitem', { name: ROOM_COPY.rename }).click()
    await page.locator('#room-page-rename-input').fill('Lounge')
    await page.locator('#room-page-rename-save').click()
    await expect(page.locator('#room-page-title')).toHaveText('Lounge')
    expect(state.puts.at(-1)?.areas.find((area) => area.areaId === 'living')?.name).toBe('Lounge')

    await page.locator('#room-page-more').click()
    await page.getByRole('menuitem', { name: ROOM_COPY.removeRoom }).click()
    const confirm = page.getByRole('alertdialog')
    await expect(confirm).toContainText('Remove Lounge?')
    await expect(confirm).toContainText('No room set')
    state.world.comments = [{ commentId: 'c1', areaId: 'living', body: 'Keep this note', createdAt: SCANNED }]
    await confirm.getByRole('button', { name: ROOM_COPY.removeRoom }).click()
    await expect(page.locator('#room-page')).toHaveCount(0)
    await expect(page.locator('.fp-toast')).toContainText('Lounge removed.')
    expect(state.deleted).toEqual([])
    expect(state.puts.at(-1)?.areas.map((area) => area.areaId)).toEqual(['kitchen'])
    await expect(page.locator('#home-rooms .fp-row', { hasText: 'Lounge' })).toHaveCount(0)
    await openRoom(page, 'No room set')
    await expect(page.locator('#room-page-title')).toHaveText('No room set')
    await expect(page.locator('#room-page-scans .fp-row')).toHaveCount(2)
    await expect(page.locator('#room-page-notes')).toContainText('Keep this note')
    await expect(page.locator('#room-page-scans [data-scan="s-living-old"]').getByRole('button', { name: 'Open' })).toBeVisible()
    await page.locator('#room-page-more').click()
    await expect(page.getByRole('menuitem', { name: ROOM_COPY.removeRoom })).toHaveCount(0)
    await expect(page.getByRole('menuitem', { name: ROOM_COPY.rename })).toHaveCount(0)
  })

  test('Remove room does not retry or delete scans if another device changed the room during confirmation', async ({ page }) => {
    const state = await scanServer(page)
    await openRoom(page)
    await page.locator('#room-page-more').click()
    await page.getByRole('menuitem', { name: ROOM_COPY.removeRoom }).click()
    const confirm = page.getByRole('alertdialog')
    await expect(confirm).toBeVisible()
    state.place.updatedAt += 1
    state.place.areas[0]!.name = 'New room'
    await confirm.getByRole('button', { name: ROOM_COPY.removeRoom }).click()
    await expect(page.locator('.fp-toast')).toContainText('Could not save')
    expect(state.deleted).toEqual([])
    expect(state.puts).toHaveLength(1)
    expect(state.place.areas[0]?.name).toBe('New room')
  })

  test('Delete scan refuses a stale room selection after a move to a different room', async ({ page }) => {
    const state = await scanServer(page)
    await openRoom(page)
    const older = page.locator('#room-page-scans .fp-row').nth(1)
    await older.getByRole('button', { name: /More for the scan/ }).click()
    await page.getByRole('menuitem', { name: ROOM_COPY.deleteScan }).click()
    const confirm = page.getByRole('alertdialog')
    await expect(confirm).toContainText('s-living-old.glb')
    const moved = state.world.scans[1] as { areaId: string }
    moved.areaId = 'kitchen'
    await confirm.getByRole('button', { name: ROOM_COPY.deleteScan }).click()
    await expect(page.locator('#room-page-scans .fp-row')).toHaveCount(1)
    expect(state.deleted).toEqual([])
  })

  test('Delete scan reports a pending job without claiming the scan is gone', async ({ page }) => {
    const state = await scanServer(page)
    await page.route('**/scans/s-living-old.glb', (route: Route) => route.request().method() === 'DELETE'
      ? route.fulfill({ status: 202, json: { ok: true, filename: 's-living-old.glb', pending: true } })
      : route.fallback())
    await openRoom(page)
    const older = page.locator('#room-page-scans .fp-row').nth(1)
    await older.getByRole('button', { name: /More for the scan/ }).click()
    await page.getByRole('menuitem', { name: ROOM_COPY.deleteScan }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: ROOM_COPY.deleteScan }).click()
    await expect(page.locator('.fp-toast')).toContainText(ROOM_COPY.scanPending)
    expect(state.deleted).toEqual([])
  })

  test('a scan\'s More: Delete scan asks first, then deletes that scan alone', async ({ page }) => {
    const state = await scanServer(page)
    await openRoom(page)
    const older = page.locator('#room-page-scans .fp-row').nth(1)
    await older.getByRole('button', { name: /More for the scan/ }).click()
    await page.getByRole('menuitem', { name: ROOM_COPY.deleteScan }).click()
    const confirm = page.getByRole('alertdialog')
    await expect(confirm).toContainText(ROOM_COPY.deleteScanTitle)
    await confirm.getByRole('button', { name: ROOM_COPY.deleteScan }).click()
    await expect.poll(() => state.deleted).toEqual(['s-living-old.glb'])
    await expect(page.locator('#room-page-scans .fp-row')).toHaveCount(1)
  })

  test('a room not lined up says so with Line up, beside the place\'s other room', async ({ page }) => {
    await scanServer(page)
    await openRoom(page, 'Kitchen')
    await expect(page.locator('#room-page-pill')).toHaveText(ROOM_COPY.notLinedUp)
    await expect(page.locator('#room-page-not-lined-up')).toContainText('Not lined up with Home\'s other rooms.')
    await expect(page.locator('#room-page-line-up')).toHaveText(ROOM_COPY.lineUp)
  })

  test('A18: a room whose walk sent no photos for 3D says so over Make more and Turn on turns them on', async ({ page }, testInfo) => {
    const state = await scanServer(page)
    state.world.jobs = []
    for (const item of state.world.scans as { scanId: string, sessionId: string | null }[]) if (item.scanId === 's-living') item.sessionId = null
    await openRoom(page)
    const line = page.locator('#room-page-no-photos')
    await expect(line).toContainText(ROOM_COPY.noPhotos)
    for (const kind of ['model', 'photoReal']) await expect(page.locator(`#room-page-make-${kind}`).getByRole('button')).toHaveCount(0)
    await line.scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('a18-no-photos.png') })
    // It asks as More does and Not now changes nothing.
    const turnOn = line.getByRole('button', { name: ROOM_COPY.turnOn })
    await turnOn.click()
    const ask = page.locator('dialog[open]:not(.is-closing)')
    await expect(ask).toContainText('Send photos for 3D?')
    await page.waitForTimeout(400)
    await page.screenshot({ path: testInfo.outputPath('a18-turn-on.png') })
    await ask.getByRole('button', { name: 'Not now' }).click()
    await expect(ask).toHaveCount(0)
    await expect(line).toContainText(ROOM_COPY.noPhotos)
    await page.waitForTimeout(400)
    await turnOn.click()
    await ask.getByRole('button', { name: 'Send photos for 3D' }).click()
    await expect(line).toHaveText(ROOM_COPY.noPhotosButOn)
    await expect(line.getByRole('button')).toHaveCount(0)

    // The switch in Settings says the same.
    await page.goBack()
    await page.getByRole('button', { name: 'Settings' }).first().click()
    await expect(page.getByRole('switch', { name: 'Photos for 3D' })).toHaveAttribute('aria-checked', 'true')
  })

})

for (const theme of ['dark', 'light'] as const) {
  test.describe(`The Room page in the ${theme} theme`, () => {
    test.use({ colorScheme: theme })
    test.setTimeout(90_000)

    test(`A18 is drawn (${theme})`, async ({ page }, testInfo) => {
      await scanServer(page)
      await openRoom(page)
      await expect(page.locator('#room-page-things img.fp-room-crop').first()).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath(`a18-${theme}.png`) })
      await page.locator('#room-page-make').scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath(`a18-2-${theme}.png`) })
      await page.locator('#room-page-notes').scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath(`a18-3-${theme}.png`) })
    })
  })
}
