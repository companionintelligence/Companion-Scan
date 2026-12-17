/**
 * The phone's 3D view of a room (wave 29's 0012, the design's A19 to A22) at 411 x 960: Look around in 3D on a Room page
 * opens the room in the editor's page with the view over it. It names the five biggest things, measures, draws the plan,
 * shows and hides layers, opens a thing's sheet and places a thing whose spot wasn't found. Back lands on the Room page.
 *
 * The Scan server's place is routed in the page, as tests/mock-footprint-room.spec.ts routes it. So is the room's
 * scan: a small model this spec writes, a 4 x 3 m room of dots with seven things in it. Nothing is written to the
 * server under test. Set SHOTS to a folder to keep a screenshot of each state.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { join } from 'node:path'
import { ROOM_COPY } from '../src/ui/fp/room-copy'
import { SHARE_COPY, shareTitle } from '../src/ui/fp/share-copy'
import { openingRoom, VIEW_COPY } from '../src/ui/fp/view-copy'
import { planObjectRevert } from '../src/world/object-revert'
import { PIXEL, roomGlb, type GlbThing } from './support/room-glb'
import { moveFingers, pageZoom, pinch } from './support/touch'

test.use({
  viewport: { width: 411, height: 960 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
})

const NOW = Date.now()
const SCANNED = new Date(NOW - 60 * 60_000).toISOString()
const MATRIX = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

type Thing = GlbThing

const THINGS: Thing[] = [
  { id: 'sofa', label: 'sofa', confidence: 0.95, size: [2, 0.9, 0.9], at: [-0.8, 0.45, -1.0], description: 'Grey, three seats' },
  { id: 'rug', label: 'rug', confidence: 0.9, size: [1.8, 0.02, 1.2], at: [0, 0.01, 0.2] },
  { id: 'desk', label: 'desk', confidence: 0.88, size: [1.2, 0.75, 0.6], at: [1.3, 0.38, 1.1] },
  { id: 'cabinet', label: 'cabinet', confidence: 0.92, size: [0.84, 1.2, 0.45], at: [1.6, 0.6, -1.2], description: 'Dark wood, with drawers' },
  { id: 'tv', label: 'TV', confidence: 0.97, size: [1.2, 0.7, 0.1], at: [0, 1.3, -1.45] },
  { id: 'lamp', label: 'lamp', confidence: 0.9, size: [0.3, 1.5, 0.3], at: [-1.8, 0.75, 1.3] },
  { id: 'toy', label: 'toy', confidence: 0.54, size: [0.3, 0.25, 0.3], at: [0.6, 0.13, 0.6] },
]

const GLB = roomGlb(THINGS)

const place = () => ({
  projectId: 'home',
  name: 'Home',
  floors: [],
  areas: [{ areaId: 'living', name: 'Living room', kind: 'room' }, { areaId: 'kitchen', name: 'Kitchen', kind: 'room' }],
  createdAt: 1,
  updatedAt: 1,
  revision: 1,
})

const SCAN = {
  scanId: 's-living', projectId: 'home', areaId: 'living', filename: 's-living.glb', name: 'Living room', glbUrl: '/scans/s-living.glb',
  capturedAt: SCANNED, calibrationStatus: 'verified', localToWorld: MATRIX, calibratedLocalToWorld: MATRIX, pointCount: 9000,
  detectionCount: THINGS.length, status: 'ready', layerIndex: [],
}

/** The living room's inventory as the Room page reads it: the things above plus a curtain whose spot wasn't found. */
const row = (id: string, label: string, extra: Record<string, unknown> = {}) => ({
  id: `s-living:${id}:lod`, thingId: null, label, labelSource: 'scan', description: null, confidence: 0.92, position: { x: 0, y: 0, z: 0 },
  scanId: 's-living', scanIds: ['s-living'],
  photos: [{ frameId: `f-${id}`, scanId: 's-living', url: `/sessions/sess/keyframes/${id}.jpg`, u: 320, v: 240, width: 640, height: 480, depthM: 2 }],
  ...extra,
})

interface ServerState { tagEdits: { filename: string, body: unknown }[], patches: unknown[], reverted: string[] }

async function scanServer(page: Page, glb = GLB): Promise<ServerState> {
  const state: ServerState = { tagEdits: [], patches: [], reverted: [] }
  const world = {
    worldId: 'w', projectId: 'home', name: 'Home', shareSlug: 'project-home', scans: [SCAN], things: [], thingObservations: [], members: [], comments: [], jobs: [],
    editPatches: [], createdAt: SCANNED, updatedAt: SCANNED, patchRevision: 0,
  }
  // The first-run tour is over on this phone, so Home opens straight from the 3D view's Back.
  await page.addInitScript(() => localStorage.setItem('companion-scan-onboarded', '1'))
  await page.route('**/projects', (route: Route) => (route.request().method() === 'GET' ? route.fulfill({ json: [place()] }) : route.fallback()))
  await page.route(/\/projects\/home$/, (route: Route) => (route.request().method() === 'GET' ? route.fulfill({ json: place() }) : route.fallback()))
  await page.route(/\/projects\/home\/world$/, (route: Route) => route.fulfill({ json: world }))
  // The place's edit log, as the server keeps it: a patch is stored with the next revision and answered with the world.
  await page.route('**/worlds/project-home/patches', (route: Route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    const body = route.request().postDataJSON() as Record<string, unknown>
    state.patches.push(body)
    const patch = { ...body, patchId: `p${state.patches.length}`, worldId: 'w', revision: state.patches.length, createdAt: new Date().toISOString(), actorId: 'me' }
    world.editPatches = [...world.editPatches, patch] as never[]
    world.patchRevision = state.patches.length
    return route.fulfill({ json: { ok: true, patch, world } })
  })
  // An undo is a new patch that puts back what the old one changed, planned as the server plans it.
  await page.route('**/worlds/project-home/patches/revert', (route: Route) => {
    const body = route.request().postDataJSON() as { patchId: string, transform?: null }
    state.reverted.push(body.patchId)
    const plan = planObjectRevert(world as unknown as Parameters<typeof planObjectRevert>[0], { patchId: body.patchId, transform: body.transform ?? null })
    if (!plan.ok) return route.fulfill({ status: plan.status, json: { error: plan.message } })
    const revision = world.patchRevision + 1
    const patch = { ...plan.patch, patchId: `p-undo-${revision}`, actorId: 'me', createdAt: new Date().toISOString(), revision }
    world.editPatches = [...world.editPatches, patch] as never[]
    world.patchRevision = revision
    return route.fulfill({ json: { ok: true, patch, reverted: plan.reverted.patchId, revision, world } })
  })
  await page.route('**/worlds/default', (route: Route) => route.fulfill({ status: 404, json: {} }))
  await page.route('**/worlds/project-home/inventory', (route: Route) => route.fulfill({
    json: [...THINGS.map((thing) => row(thing.id, thing.label, { confidence: thing.confidence })), row('curtain', 'curtain', { position: null })],
  }))
  await page.route(/\/scans\/s-living\.glb(\?.*)?$/, (route: Route) => (route.request().method() === 'GET'
    ? route.fulfill({ contentType: 'model/gltf-binary', body: glb })
    : route.fallback()))
  await page.route(/\/scans\/[^/]+\/tag-edits$/, (route: Route) => {
    state.tagEdits.push({ filename: decodeURIComponent(new URL(route.request().url()).pathname.split('/')[2]!), body: route.request().postDataJSON() })
    return route.fulfill({ json: { ok: true } })
  })
  await page.route('**/sessions/sess/keyframes/*', (route: Route) => route.fulfill({ contentType: 'image/png', body: PIXEL }))
  return state
}

/** A tap on a thing's name or dot. Marks take no pointer events of their own: the tap reaches them through the canvas. */
async function tapMark(page: Page, text: string): Promise<void> {
  const mark = page.locator('.label3d:not(.is-hidden)', { hasText: text })
  await expect(mark).toHaveCount(1, { timeout: 15_000 })
  const box = (await mark.boundingBox())!
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
}

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env['SHOTS']
  if (dir) await page.screenshot({ path: join(dir, `${name}.png`) })
}

/** What Share reads: the links by role, or the refusal someone without the place's edit role gets, the world and Memory. */
async function shareLinks(page: Page, status = 200): Promise<void> {
  const link = (role: string) => `https://beta-red.example/editor?world=project-home&token=tok-${role}`
  await page.route('**/worlds/project-home/share', (route: Route) => route.fulfill(status === 200
    ? { json: { role: 'editor', links: { viewer: link('viewer'), commenter: link('commenter'), editor: link('editor') } } }
    : { status, json: { error: 'Forbidden' } }))
  await page.route(/\/worlds\/project-home$/, (route: Route) => route.fulfill({ json: { projectId: 'home', name: 'Home', scans: [SCAN], members: [], jobs: [] } }))
  await page.route('**/memory/status', (route: Route) => route.fulfill({ json: { enabled: true } }))
}

/** The editor on the living room's scan, as Look around in 3D opens it, once the room is drawn. */
async function openShow(page: Page, extra = ''): Promise<void> {
  await page.goto(`/editor?project=home&scan=s-living${extra}`)
  await expect(page.locator('#room-view')).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('#room-view-opening')).toBeHidden({ timeout: 60_000 })
  await expect(page.locator('#room-view-failed')).toBeHidden()
}

test.describe('The 3D view of a room', () => {
  test.setTimeout(120_000)
  test.use({ serviceWorkers: 'block' })

  test('A19: the room opens with its name, the first-time hint, five names, the tool bar, compass and scale', async ({ page }) => {
    await scanServer(page)
    await page.goto('/editor?project=home&scan=s-living')
    await expect(page.locator('#room-view-back-label')).toHaveText('Living room', { timeout: 30_000 })
    const opening = page.locator('#room-view-opening')
    if (await opening.isVisible()) await expect(opening).toContainText(openingRoom('Living room'))
    await expect(opening).toBeHidden({ timeout: 60_000 })
    await expect(page.locator('#room-view-mode')).toHaveText(VIEW_COPY.dots)
    await expect(page.locator('#room-view-hint')).toHaveText(VIEW_COPY.hint)
    await expect(page.locator('#room-view-tools button')).toHaveText([VIEW_COPY.plan, VIEW_COPY.measure, VIEW_COPY.show, VIEW_COPY.recenter])
    // Nothing says where north is, so the compass points the way the walk started and says so.
    await expect(page.locator('#room-view-compass')).toHaveText(VIEW_COPY.start)
    await expect(page.locator('#room-view-scale-word')).not.toHaveText('')
    // The editor's own chrome is out of the way.
    for (const id of ['#top-toolbar', '#sidebar', '#details-drawer']) await expect(page.locator(id)).toBeHidden()
    // The five biggest things are named; the rest are dots; the unsure one asks.
    const chips = page.locator('.label3d:not(.is-hidden)')
    await expect(chips).toHaveCount(THINGS.length, { timeout: 15_000 })
    await expect(page.locator('.label3d:not(.label3d-dot)')).toHaveCount(5)
    await expect(page.locator('.label3d.label3d-room-unsure')).toHaveText('Toy?')
    await expect(page.locator('.label3d:not(.label3d-dot)', { hasText: 'Sofa' })).toHaveCount(1)
    await shot(page, 'A19a-dots')

    // The first drag puts the hint away for good.
    const canvas = page.locator('#viewport canvas').first()
    const box = (await canvas.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height * 0.2 + 10, { steps: 4 })
    await page.mouse.up()
    await expect(page.locator('#room-view-hint')).toBeHidden()
    await page.reload()
    await expect(page.locator('#room-view-opening')).toBeHidden({ timeout: 60_000 })
    await expect(page.locator('#room-view-hint')).toBeHidden()
  })

  test('A19: a thing is its name, with no box or stand-in model drawn; moving one draws its box until it is done', async ({ page }) => {
    await scanServer(page)
    await openShow(page, '&mock=editor')
    await expect(page.locator('.label3d:not(.is-hidden)')).toHaveCount(THINGS.length, { timeout: 15_000 })
    // What a camera draws is on layer 0. The editor's measure hook reaches the scene.
    const drawn = () => page.evaluate(() => {
      interface Node3D { type: string, layers: { mask: number }, parent: Node3D | null, userData: Record<string, unknown>, traverse(visit: (node: Node3D) => void): void }
      const scene = (window as never as { __measureTool: { getScene(): Node3D } }).__measureTool.getScene()
      const names = new Set<string>()
      let things = 0
      scene.traverse((node) => {
        if (node.type !== 'Mesh') return
        let thing: Node3D | null = node
        while (thing && !thing.userData['label']) thing = thing.parent
        if (!thing) return
        things += 1
        if (node.layers.mask & 1) names.add(String(thing.userData['label']))
      })
      return { things, names: [...names] }
    })
    expect(await drawn()).toEqual({ things: THINGS.length, names: [] })

    await tapMark(page, 'Cabinet')
    await page.locator('#room-view-thing-move').click()
    await expect(page.locator('#room-view-move-done')).toBeVisible()
    expect((await drawn()).names).toEqual(['cabinet'])
    await shot(page, 'A22-moving')
    await page.getByRole('button', { name: VIEW_COPY.cancel }).click()
    expect((await drawn()).names).toEqual([])
  })

  test('A19: where dots crowd, a bubble counts them and opens them as a list; every thing is somewhere', async ({ page }) => {
    const books: Thing[] = Array.from({ length: 6 }, (_, i) => ({
      id: `book-${i}`, label: 'book', confidence: 0.9, size: [0.1, 0.2, 0.1], at: [-1.5 + i * 0.02, 0.9, 0.2],
    }))
    await scanServer(page, roomGlb([...THINGS, ...books]))
    await openShow(page)
    const bubble = page.locator('.room-view-bubble', { hasText: '6' })
    await expect(bubble).toHaveCount(1, { timeout: 15_000 })
    await expect(bubble).toHaveAttribute('aria-label', '6 things here')
    await expect(page.locator('.label3d:not(.is-hidden)')).toHaveCount(THINGS.length)
    await shot(page, 'A19d-bubble')
    await expect(page.locator('.label3d:not(.label3d-dot):not(.is-hidden)')).toHaveCount(5)

    const box = (await bubble.boundingBox())!
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    const list = page.locator('#room-view-things')
    await expect(list.locator('.fp-sheet-title')).toHaveText('6 things here')
    await expect(list.locator('.fp-row')).toHaveText(Array.from({ length: 6 }, () => 'Book'))
    await shot(page, 'A19d-things-here')
    await list.locator('.fp-row').first().click()
    await expect(list).toBeHidden()
    await expect(page.locator('#room-view-thing .fp-sheet-title')).toHaveText('Book')
    // Back closes the thing and leaves the 3D view.
    await page.goBack()
    await expect(page.locator('#room-view-thing')).toBeHidden()
    await expect(page.locator('#room-view')).toBeVisible()
  })

  test('A19: a drag that starts on a name turns the view and opens nothing', async ({ page }) => {
    await scanServer(page)
    await openShow(page)
    const mark = page.locator('.label3d:not(.is-hidden)', { hasText: 'Cabinet' })
    await expect(mark).toHaveCount(1, { timeout: 15_000 })
    const before = (await mark.boundingBox())!
    await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2)
    await page.mouse.down()
    await page.mouse.move(before.x + before.width / 2 + 90, before.y + before.height / 2, { steps: 6 })
    await page.mouse.up()
    await expect.poll(async () => Math.abs(((await mark.boundingBox())?.x ?? before.x) - before.x)).toBeGreaterThan(10)
    await expect(page.locator('#room-view-thing')).toBeHidden()
  })

  test('A20: Measure asks for two points; Undo point and Clear start again', async ({ page }) => {
    await scanServer(page)
    await openShow(page)
    await page.locator('#room-view-tool-measure').click()
    await expect(page.locator('#room-view-tool-measure')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('#room-view-measure-title')).toHaveText(VIEW_COPY.tapTwo)
    await expect(page.locator('#room-view-top')).toContainText(VIEW_COPY.distance)
    await expect(page.locator('#room-view-measure-undo')).toBeDisabled()
    await shot(page, 'A20-measure')
    // Two taps on the floor's dots, clear of the chips. This scan's metres were never confirmed. The result says so.
    const canvas = (await page.locator('#viewport canvas').first().boundingBox())!
    await page.mouse.click(canvas.x + canvas.width * 0.3, canvas.y + canvas.height * 0.5)
    await expect(page.locator('#room-view-measure-title')).toHaveText(VIEW_COPY.tapSecond)
    await page.mouse.click(canvas.x + canvas.width * 0.7, canvas.y + canvas.height * 0.55)
    await expect(page.locator('#room-view-measure-title')).toHaveText(/^About \d+(\.\d)? m, unit not checked$/)
    await expect(page.locator('#room-view-plate')).toContainText(VIEW_COPY.onDots)
    await shot(page, 'A20-measured')
    await page.locator('#room-view-measure-undo').click()
    await expect(page.locator('#room-view-measure-title')).toHaveText(VIEW_COPY.tapSecond)
    await page.locator('#room-view-measure-clear').click()
    await expect(page.locator('#room-view-measure-title')).toHaveText(VIEW_COPY.tapTwo)
    await page.locator('#room-view-top').getByRole('radio', { name: VIEW_COPY.area }).click()
    await expect(page.locator('#room-view-measure-title')).toHaveText(VIEW_COPY.tapCorners)
    await page.locator('#room-view-tool-measure').click()
    await expect(page.locator('#room-view-plate')).toBeHidden()
  })

  test('A21: Plan draws the rough plan from the walk; the floor plan says it isn\'t built', async ({ page }) => {
    await scanServer(page)
    await openShow(page)
    await page.locator('#room-view-tool-plan').click()
    await expect(page.locator('#room-view-plan-rough svg')).toBeVisible()
    await expect(page.locator('#room-view-plan')).toContainText(VIEW_COPY.roughCaption)
    await shot(page, 'A21a-rough-plan')
    // Two fingers zoom the plan, not the page. Its bar and arrow stay in the corners.
    const frame = page.locator('#room-view-plan-rough > .fp-footprint')
    const box = (await frame.boundingBox())!
    const tile = async () => (await frame.locator('.fp-tiles rect').first().boundingBox())!.width
    const whole = await tile()
    await pinch(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, 80, 160)
    await expect(frame).toHaveClass(/is-zoomed/)
    await expect.poll(tile).toBeGreaterThan(whole * 1.5)
    expect(await pageZoom(page)).toBe(1)
    await expect(frame.locator('.fp-zoom-plate')).toHaveCount(2)
    await shot(page, 'A21a-rough-plan-zoomed')
    await page.locator('#room-view-top').getByRole('radio', { name: VIEW_COPY.floorPlan }).click()
    await expect(page.locator('#room-view-plan-none')).toContainText(VIEW_COPY.planNotBuilt)
    await shot(page, 'A21c-not-built')
  })

  test('A21b: two fingers zoom the floor plan; the pinch picks no wall and a tap then picks one where it was zoomed', async ({ page }) => {
    await scanServer(page)
    // The floor-plan job's files for the room: four walls, 4 x 3 m, in the scan's own frame.
    const wall = (x1: number, y1: number, x2: number, y2: number) => ({ x1, y1, x2, y2 })
    await page.route(/\/scans\/s-living\.floor-plan\.manifest\.json(\?.*)?$/, (route: Route) => route.fulfill({
      json: { schemaVersion: 1, tool: 'scene-planes', status: 'ok', createdAt: SCANNED, wallCount: 4, units: 'm', frame: 'scan' },
    }))
    await page.route(/\/scans\/s-living\.floor-plan\.json(\?.*)?$/, (route: Route) => route.fulfill({
      json: { tool: 'scene-planes', frame: 'scan', units: 'm', floorZ: 0, rooms: [], walls: [wall(-2, -1.5, 2, -1.5), wall(2, -1.5, 2, 1.5), wall(2, 1.5, -2, 1.5), wall(-2, 1.5, -2, -1.5)] },
    }))
    await openShow(page)
    await page.locator('#room-view-tool-plan').click()
    await page.locator('#room-view-top').getByRole('radio', { name: VIEW_COPY.floorPlan }).click()
    const frame = page.locator('#room-view-plan-floor > .fp-footprint')
    await expect(frame.locator('.fp-wall')).toHaveCount(4)
    const box = (await frame.boundingBox())!
    const longest = () => frame.locator('.fp-wall:not(.is-tapped)').evaluateAll((walls) => Math.max(...walls.map((line) => line.getBoundingClientRect().width)))
    const whole = await longest()
    await pinch(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, 80, 130)
    await expect(frame).toHaveClass(/is-zoomed/)
    await expect.poll(longest).toBeGreaterThan(whole * 1.4)
    expect(await pageZoom(page)).toBe(1)
    await expect(page.locator('#room-view-wall')).toHaveCount(0)
    await shot(page, 'A21b-floor-plan-zoomed')

    // A finger moves the plan until its left wall is in view and a tap on the wall picks it with the plan left as it is.
    await moveFingers(page, [{ x: box.x + 60, y: box.y + box.height / 2 }], [{ x: box.x + 260, y: box.y + box.height / 2 }])
    await expect(page.locator('#room-view-wall')).toHaveCount(0)
    const zoomed = await longest()
    const left = await frame.locator('.fp-wall').evaluateAll((walls) => Math.min(...walls.map((line) => line.getBoundingClientRect().left)))
    expect(left).toBeGreaterThan(box.x)
    await page.touchscreen.tap(left + 2, box.y + box.height / 2)
    await expect(page.locator('#room-view-wall')).toBeVisible()
    await expect(frame).toHaveClass(/is-zoomed/)
    expect(await longest()).toBeCloseTo(zoomed, 0)
    await shot(page, 'A21b-floor-plan-wall')
  })

  test('A19c: Show switches the editor\'s layers; the 3D model not built is said so', async ({ page }) => {
    await scanServer(page)
    await openShow(page)
    await page.locator('#room-view-tool-show').click()
    const show = page.locator('#room-view-show')
    await expect(show).toBeVisible()
    await expect(show).toContainText(VIEW_COPY.notBuilt)
    await expect(page.locator('#room-view-scans-value')).toHaveText(VIEW_COPY.allScans)
    await shot(page, 'A19c-show')
    // Names on things off: the chips become dots.
    await page.locator('#room-view-layer-names').click()
    await expect(page.locator('body')).toHaveClass(/room-view-no-names/)
    await page.locator('#room-view-layer-names').click()
    await expect(page.locator('body')).not.toHaveClass(/room-view-no-names/)
    // Things off: no chips.
    await page.locator('#room-view-layer-things').click()
    await expect(page.locator('.label3d:not(.is-hidden)')).toHaveCount(0)
  })

  test('A22: a chip opens its thing\'s sheet; the unsure one asks "Is it a toy?"', async ({ page }) => {
    await scanServer(page)
    await openShow(page)
    await tapMark(page, 'Cabinet')
    const sheet = page.locator('#room-view-thing')
    await expect(sheet).toBeVisible()
    await expect(sheet.locator('.fp-sheet-title')).toHaveText('Cabinet')
    await expect(sheet).toContainText('Living room, Home')
    await expect(sheet).toContainText('Dark wood, with drawers')
    await expect(sheet).toContainText('Sure (92%)')
    // This scan recorded no true size, so the sheet gives none.
    await expect(sheet).not.toContainText(' wide')
    await expect(sheet.locator('#room-view-thing-details')).toBeHidden()
    await shot(page, 'A22-thing')
    await sheet.getByRole('button', { name: VIEW_COPY.details }).click()
    await expect(sheet.locator('#room-view-thing-details')).toContainText('Id: cabinet')
    await sheet.getByRole('button', { name: 'Close' }).click()
    await expect(sheet).toBeHidden()

    await tapMark(page, 'Toy?')
    await expect(page.locator('#room-view-thing')).toContainText('Is it a toy?')
    await expect(page.locator('#room-view-thing')).toContainText('Not sure (54%)')
    await shot(page, 'A22-unsure')
  })

  test('A22: Remove saves the edit, says "Cabinet removed." and Undo brings it back', async ({ page }) => {
    const state = await scanServer(page)
    await openShow(page)
    await tapMark(page, 'Cabinet')
    await page.locator('#room-view-thing-remove').click()
    await expect(page.locator('#room-view-thing')).toBeHidden()
    const toast = page.locator('.fp-toast', { hasText: 'Cabinet removed.' })
    await expect(toast).toBeVisible()
    await expect.poll(() => state.patches.length).toBe(1)
    await expect(page.locator('.label3d:not(.is-hidden)', { hasText: 'Cabinet' })).toHaveCount(0)
    await shot(page, 'A22-removed')
    await toast.getByRole('button', { name: VIEW_COPY.undo }).click()
    await expect(page.locator('.label3d:not(.is-hidden)', { hasText: 'Cabinet' })).toHaveCount(1, { timeout: 15_000 })
  })

  test('A22b: Place it opens the view with the thing\'s name over "Tap where it is."; Cancel leaves it unplaced', async ({ page }) => {
    await scanServer(page)
    await openShow(page, '&place=curtain&name=curtain&from=s-living.glb')
    await expect(page.locator('#room-view-place-title')).toHaveText(VIEW_COPY.tapWhere)
    await expect(page.locator('#room-view-plate')).toContainText('Curtain')
    await expect(page.locator('#room-view-plate img.fp-room-crop')).toHaveCount(1)
    await shot(page, 'A22b2-tap-where')
    await page.locator('#room-view-place-cancel').click()
    await expect(page.locator('#room-view-plate')).toBeHidden()
  })

  test('Back goes to the Room page; its Place it and Add a thing open the view to place one', async ({ page }) => {
    await scanServer(page)
    await openShow(page)
    await page.locator('#room-view-back').click()
    await expect(page.locator('#room-page')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('#room-page-title')).toHaveText('Living room')
    expect(new URL(page.url()).searchParams.get('room'), 'the room is taken off the address').toBeNull()

    await expect(page.locator('#room-page-add-thing')).toHaveText(ROOM_COPY.addThing)
    const curtain = page.locator('#room-page-check .fp-row', { hasText: ROOM_COPY.notFound })
    await curtain.getByRole('button', { name: ROOM_COPY.placeIt }).click()
    await page.waitForURL(/\/editor\?/)
    const query = new URL(page.url()).searchParams
    expect(Object.fromEntries(query)).toEqual({ project: 'home', scan: 's-living', place: 'curtain', name: 'curtain', from: 's-living.glb' })
    await expect(page.locator('#room-view-place-title')).toHaveText(VIEW_COPY.tapWhere, { timeout: 60_000 })

    await page.goBack()
    await expect(page.locator('#home-place-meta')).toBeVisible({ timeout: 30_000 })
  })

  test('A29: Share opens over the room, its link opens on this room and Download has its file; Back comes back to the room', async ({ page }) => {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await scanServer(page)
    await shareLinks(page)
    await openShow(page)
    await page.locator('#room-view-share').click()
    const sheet = page.locator('#share-sheet')
    await expect(sheet.locator('.fp-sheet-title')).toHaveText(shareTitle('Home'))
    await shot(page, 'A29-from-the-3d-view')
    await sheet.getByRole('button', { name: SHARE_COPY.copyLink }).click()
    await expect(page.locator('.fp-toast')).toContainText(SHARE_COPY.linkCopied)
    const link = new URL(await page.evaluate(() => navigator.clipboard.readText()))
    expect(link.searchParams.get('scan')).toBe('s-living')
    expect(link.searchParams.get('token')).toBe('tok-viewer')
    await page.locator('#share-download').click()
    await expect(page.locator('#share-download-sheet .fp-row-title')).toHaveText([
      `${SHARE_COPY.roomFile} ${SHARE_COPY.glb}`, `${SHARE_COPY.placeFile} ${SHARE_COPY.glb}`, SHARE_COPY.summary,
    ])
    await page.goBack()
    await expect(page.locator('#share-download-sheet')).toHaveCount(0)
    await expect(page.locator('#room-view')).toBeVisible()
    await expect(page).toHaveURL(/\/editor\?project=home&scan=s-living$/)
  })

  test('A29: a link that can\'t change the place gets Download alone', async ({ page }) => {
    await scanServer(page)
    await shareLinks(page, 403)
    await openShow(page)
    await page.locator('#room-view-share').click()
    await expect(page.locator('#share-sheet #share-download')).toBeVisible()
    await expect(page.locator('#share-sheet .fp-row')).toHaveCount(1)
    await expect(page.locator('#share-sheet .fp-share-link')).toBeHidden()
  })

  test('on a computer\'s width the page is still the editor, and Line up is its own page', async ({ page }) => {
    await scanServer(page)
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/editor?project=home&scan=s-living')
    await expect(page.locator('#sidebar')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('#room-view')).toHaveCount(0)
    await page.setViewportSize({ width: 411, height: 960 })
    // On a phone, Line up's address is the line-up page (A26, tests/mock-footprint-line-up.spec.ts), not the 3D view.
    await page.goto('/editor?project=home&scan=s-living&edit=1')
    await expect(page.locator('#line-up')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('#room-view')).toHaveCount(0)
  })
})
