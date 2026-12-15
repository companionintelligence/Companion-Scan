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
import { openingRoom, VIEW_COPY } from '../src/ui/fp/view-copy'
import { planObjectRevert } from '../src/world/object-revert'

test.use({
  viewport: { width: 411, height: 960 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
})

const NOW = Date.now()
const SCANNED = new Date(NOW - 60 * 60_000).toISOString()
const MATRIX = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

/** One thing in the room: its node's name and extras, its box's size and its middle. */
interface Thing { id: string, label: string, confidence: number, size: [number, number, number], at: [number, number, number], description?: string }

const THINGS: Thing[] = [
  { id: 'sofa', label: 'sofa', confidence: 0.95, size: [2, 0.9, 0.9], at: [-0.8, 0.45, -1.0], description: 'Grey, three seats' },
  { id: 'rug', label: 'rug', confidence: 0.9, size: [1.8, 0.02, 1.2], at: [0, 0.01, 0.2] },
  { id: 'desk', label: 'desk', confidence: 0.88, size: [1.2, 0.75, 0.6], at: [1.3, 0.38, 1.1] },
  { id: 'cabinet', label: 'cabinet', confidence: 0.92, size: [0.84, 1.2, 0.45], at: [1.6, 0.6, -1.2], description: 'Dark wood, with drawers' },
  { id: 'tv', label: 'TV', confidence: 0.97, size: [1.2, 0.7, 0.1], at: [0, 1.3, -1.45] },
  { id: 'lamp', label: 'lamp', confidence: 0.9, size: [0.3, 1.5, 0.3], at: [-1.8, 0.75, 1.3] },
  { id: 'toy', label: 'toy', confidence: 0.54, size: [0.3, 0.25, 0.3], at: [0.6, 0.13, 0.6] },
]

/** A binary glTF: the room's walls and floor as dots, with each thing a labelled box the editor names. */
function roomGlb(): Buffer {
  const dots: number[] = []
  const step = 0.08
  for (let x = -2; x <= 2.0001; x += step) for (let z = -1.5; z <= 1.5001; z += step) dots.push(x, 0, z)
  for (let y = 0; y <= 2.4001; y += step) {
    for (let x = -2; x <= 2.0001; x += step) dots.push(x, y, -1.5, x, y, 1.5)
    for (let z = -1.5; z <= 1.5001; z += step) dots.push(-2, y, z, 2, y, z)
  }
  const box = [-0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, -0.5, -0.5, 0.5, -0.5, -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0.5]
  const faces = [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 3, 2, 6, 3, 6, 7, 0, 3, 7, 0, 7, 4, 1, 5, 6, 1, 6, 2]
  const dotBytes = Buffer.from(new Float32Array(dots).buffer)
  const boxBytes = Buffer.from(new Float32Array(box).buffer)
  const faceBytes = Buffer.from(new Uint16Array(faces).buffer)
  const bin = Buffer.concat([dotBytes, boxBytes, faceBytes, Buffer.alloc((4 - ((dotBytes.length + boxBytes.length + faceBytes.length) % 4)) % 4)])
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: THINGS.map((_, i) => i + 1).concat(0) }],
    nodes: [
      { name: 'points', mesh: 0 },
      ...THINGS.map((thing) => ({
        name: thing.id, mesh: 1, translation: thing.at, scale: thing.size,
        extras: { label: thing.label, confidence: thing.confidence, ...(thing.description ? { description: thing.description } : {}) },
      })),
    ],
    meshes: [
      { primitives: [{ attributes: { POSITION: 0 }, mode: 0 }] },
      { primitives: [{ attributes: { POSITION: 1 }, indices: 2, mode: 4 }] },
    ],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: dotBytes.length },
      { buffer: 0, byteOffset: dotBytes.length, byteLength: boxBytes.length },
      { buffer: 0, byteOffset: dotBytes.length + boxBytes.length, byteLength: faceBytes.length },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: dots.length / 3, type: 'VEC3', min: [-2, 0, -1.5], max: [2, 2.4, 1.5] },
      { bufferView: 1, componentType: 5126, count: 8, type: 'VEC3', min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
      { bufferView: 2, componentType: 5123, count: faces.length, type: 'SCALAR' },
    ],
  }
  let text = Buffer.from(JSON.stringify(json))
  text = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)])
  const header = Buffer.alloc(12)
  header.write('glTF', 0)
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(12 + 8 + text.length + 8 + bin.length, 8)
  const chunk = (bytes: Buffer, kind: string): Buffer => {
    const head = Buffer.alloc(8)
    head.writeUInt32LE(bytes.length, 0)
    head.write(kind, 4)
    return Buffer.concat([head, bytes])
  }
  return Buffer.concat([header, chunk(text, 'JSON'), chunk(bin, 'BIN\0')])
}

const GLB = roomGlb()
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVQI12P4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64')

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

async function scanServer(page: Page): Promise<ServerState> {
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
    ? route.fulfill({ contentType: 'model/gltf-binary', body: GLB })
    : route.fallback()))
  await page.route(/\/scans\/[^/]+\/tag-edits$/, (route: Route) => {
    state.tagEdits.push({ filename: decodeURIComponent(new URL(route.request().url()).pathname.split('/')[2]!), body: route.request().postDataJSON() })
    return route.fulfill({ json: { ok: true } })
  })
  await page.route('**/sessions/sess/keyframes/*', (route: Route) => route.fulfill({ contentType: 'image/png', body: PIXEL }))
  return state
}

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env['SHOTS']
  if (dir) await page.screenshot({ path: join(dir, `${name}.png`) })
}

/** The editor on the living room's scan, as Look around in 3D opens it, once the room is drawn. */
async function openView(page: Page, extra = ''): Promise<void> {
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
    await expect(page.locator('#room-view-compass')).toBeVisible()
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
    // From the empty dark above the room: a chip takes its own taps.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height * 0.2 + 10, { steps: 4 })
    await page.mouse.up()
    await expect(page.locator('#room-view-hint')).toBeHidden()
    await page.reload()
    await expect(page.locator('#room-view-opening')).toBeHidden({ timeout: 60_000 })
    await expect(page.locator('#room-view-hint')).toBeHidden()
  })

  test('A20: Measure asks for two points; Undo point and Clear start again', async ({ page }) => {
    await scanServer(page)
    await openView(page)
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
    await openView(page)
    await page.locator('#room-view-tool-plan').click()
    await expect(page.locator('#room-view-plan-rough svg')).toBeVisible()
    await expect(page.locator('#room-view-plan')).toContainText(VIEW_COPY.roughCaption)
    await shot(page, 'A21a-rough-plan')
    await page.locator('#room-view-top').getByRole('radio', { name: VIEW_COPY.floorPlan }).click()
    await expect(page.locator('#room-view-plan-none')).toContainText(VIEW_COPY.planNotBuilt)
    await shot(page, 'A21c-not-built')
  })

  test('A19c: Show switches the editor\'s layers; the 3D model not built is said so', async ({ page }) => {
    await scanServer(page)
    await openView(page)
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
    await openView(page)
    await page.locator('.label3d', { hasText: 'Cabinet' }).click()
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

    await page.locator('.label3d', { hasText: 'Toy?' }).click()
    await expect(page.locator('#room-view-thing')).toContainText('Is it a toy?')
    await expect(page.locator('#room-view-thing')).toContainText('Not sure (54%)')
    await shot(page, 'A22-unsure')
  })

  test('A22: Remove saves the edit, says "Cabinet removed." and Undo brings it back', async ({ page }) => {
    const state = await scanServer(page)
    await openView(page)
    await page.locator('.label3d', { hasText: 'Cabinet' }).click()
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
    await openView(page, '&place=curtain&name=curtain&from=s-living.glb')
    await expect(page.locator('#room-view-place-title')).toHaveText(VIEW_COPY.tapWhere)
    await expect(page.locator('#room-view-plate')).toContainText('Curtain')
    await expect(page.locator('#room-view-plate img.fp-room-crop')).toHaveCount(1)
    await shot(page, 'A22b2-tap-where')
    await page.locator('#room-view-place-cancel').click()
    await expect(page.locator('#room-view-plate')).toBeHidden()
  })

  test('Back goes to the Room page; its Place it and Add a thing open the view to place one', async ({ page }) => {
    await scanServer(page)
    await openView(page)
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

  test('on a computer\'s width or to line up, the page is still the editor', async ({ page }) => {
    await scanServer(page)
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/editor?project=home&scan=s-living')
    await expect(page.locator('#sidebar')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('#room-view')).toHaveCount(0)
    await page.setViewportSize({ width: 411, height: 960 })
    await page.goto('/editor?project=home&scan=s-living&edit=1')
    await expect(page.locator('#top-toolbar')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('#room-view')).toHaveCount(0)
  })
})
