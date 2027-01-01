/**
 * The editor's Photos tab and photo viewer (wave 25, tickets 0003 and 0004): a scan's keyframe photos are listed with
 * the things each one shows, a thing is marked where it lands on the photo, and a tag edited on the photo is one
 * EditPatch that every view of the tag then shows: the photo, the 3D label and the Items list, and again after a reload.
 *
 * The backend is mocked with page.route, as tests/mock-spatial-editor.spec.ts does, so this runs against the Vite dev
 * server alone and writes nothing anywhere. The Place has one scan: a GLB with one labelled node, "chair", 1.5 m in
 * front of the scan's one keyframe, whose camera stands at (0, 0.5, 0) looking down -Z. Every patch the editor posts
 * is recorded, and the mock answers with the updated world, as the server does.
 *
 * Run: node scripts/test-box.mjs tests/mock-photo-tags.spec.ts --workers=1 --retries=0
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { NO_CATEGORY_GROUP, TAG_MENU } from '../src/shared/thing-categories'
import { closeShow, openEditorTab, openShow, renamePicked, showSwitch, unfold } from './support/editor-page'

const WORLD_SLUG = 'default'
const WORLD_ID = 'world-default'
const SCAN_ID = 'photo-scan'
const SESSION_ID = 'sess-photo'
const GLB_PATH = '/scans/photo-scan.glb'
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const GEO = { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }
const STAMP = '2026-12-08T10:00:00.000Z'
const CHAIR_ID = 'chair_001'
/** The id the editor writes the chair's edits against: its LOD's, keyed by the node's objectId, the same id a 3D-view edit names. */
const TARGET_ID = `${SCAN_ID}:${CHAIR_ID}:lod`

/** A 2 × 2 grey PNG: the browser sniffs the type, so it stands in for the keyframe JPEG. */
const PHOTO = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNcuXIlAwMDEwMDAwMDAwATRQIRDRJWYQAAAABJRU5ErkJggg==', 'base64')

/** One frame: a 480 × 640 portrait photo, camera at (0, 0.5, 0), unturned, so -Z is straight ahead. */
const FRAME = {
  frameId: `${SESSION_ID}-00000`,
  scanId: SCAN_ID,
  rgbUrl: `/sessions/${SESSION_ID}/keyframes/kf-00000.jpg`,
  timestamp: 1000,
  pose: { position: { x: 0, y: 0.5, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
  posed: true,
  epoch: 0,
  intrinsics: { width: 480, height: 640, fovYDeg: 60, fx: 554, fy: 554, cx: 240, cy: 320 },
  frustum: { nearM: 0.05, farM: 8, fovYDeg: 60, aspect: 0.75 },
}

const LAYER_INDEX = [
  { id: 'layer-mesh', type: 'mesh', label: 'Meshes', visibleByDefault: true, encodedInGlb: true, source: 'glb', count: null },
  { id: 'layer-cameraPath', type: 'cameraPath', label: 'Camera path', visibleByDefault: true, encodedInGlb: false, source: 'derived', count: 1 },
  { id: 'layer-cameraFrustums', type: 'cameraFrustums', label: 'Camera frustums', visibleByDefault: true, encodedInGlb: false, source: 'derived', count: 1 },
  { id: 'layer-rgbFrames', type: 'rgbFrames', label: 'RGB frames', visibleByDefault: false, encodedInGlb: false, source: 'derived', count: 1 },
]

interface MockState {
  patches: Array<Record<string, unknown>>
  posted: Array<Record<string, unknown>>
}

/**
 * Two unlabelled walls of scanned mesh facing the camera, for tagging from the photo: one 3 m ahead on the right
 * (x 0.3 to 2), one 7 m ahead on the left (x -3 to -0.3), each from y -1 to 3. Two triangles each, wound to face +Z.
 */
const BACKDROP = [
  { name: 'backdrop-near', z: -3, x0: 0.3, x1: 2 },
  { name: 'backdrop-far', z: -7, x0: -3, x1: -0.3 },
]

/**
 * A binary glTF with one triangle in a node "chair" at (0, 0.5, -1.5), labelled as a detection is, with `extras` added;
 * with `backdrop`, the BACKDROP walls as well.
 */
function chairGlb(extras: Record<string, unknown> = {}, backdrop = false, colour = false): Buffer {
  const meshes: Array<{ name: string; vertices: number[]; translation: number[]; extras?: Record<string, unknown> }> = [
    { name: 'chair', vertices: [-0.2, -0.2, 0, 0.2, -0.2, 0, 0, 0.2, 0], translation: [0, 0.5, -1.5], extras: { label: 'chair', objectId: CHAIR_ID, confidence: 0.9, ...extras } },
    ...(backdrop ? BACKDROP.map(({ name, z, x0, x1 }) => ({
      name,
      vertices: [x0, -1, 0, x1, -1, 0, x1, 3, 0, x0, -1, 0, x1, 3, 0, x0, 3, 0],
      translation: [0, 0, z],
    })) : []),
  ]
  const chunks = meshes.map((mesh) => Buffer.from(new Float32Array(mesh.vertices).buffer))
  // The two six-vertex walls can share one set of vertex colours.
  if (colour) chunks.push(Buffer.from(new Float32Array(18).fill(0.65).buffer))
  const positions = Buffer.concat(chunks)
  let offset = 0
  const views = chunks.map((chunk) => {
    const view = { buffer: 0, byteOffset: offset, byteLength: chunk.length }
    offset += chunk.length
    return view
  })
  const bounds = (vertices: number[], axis: number) => vertices.filter((_, i) => i % 3 === axis)
  let json = Buffer.from(JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: meshes.map((_, i) => i) }],
    nodes: meshes.map((mesh, i) => ({ name: mesh.name, mesh: i, translation: mesh.translation, ...(mesh.extras ? { extras: mesh.extras } : {}) })),
    meshes: meshes.map((_, i) => ({ primitives: [{ attributes: { POSITION: i, ...(colour && i > 0 ? { COLOR_0: meshes.length } : {}) } }] })),
    accessors: [...meshes.map((mesh, i) => ({
      bufferView: i,
      componentType: 5126,
      count: mesh.vertices.length / 3,
      type: 'VEC3',
      min: [0, 1, 2].map((axis) => Math.min(...bounds(mesh.vertices, axis))),
      max: [0, 1, 2].map((axis) => Math.max(...bounds(mesh.vertices, axis))),
    })), ...(colour ? [{ bufferView: meshes.length, componentType: 5126, count: 6, type: 'VEC3' }] : [])],
    bufferViews: views,
    buffers: [{ byteLength: positions.length }],
  }))
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)])
  const header = Buffer.alloc(12)
  header.write('glTF', 0)
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(12 + 8 + json.length + 8 + positions.length, 8)
  const jsonHeader = Buffer.alloc(8)
  jsonHeader.writeUInt32LE(json.length, 0)
  jsonHeader.write('JSON', 4)
  const binHeader = Buffer.alloc(8)
  binHeader.writeUInt32LE(positions.length, 0)
  binHeader.write('BIN\0', 4)
  return Buffer.concat([header, jsonHeader, json, binHeader, positions])
}

function worldFixture(state: MockState): Record<string, unknown> {
  return {
    worldId: WORLD_ID,
    name: 'Photo Place',
    shareSlug: WORLD_SLUG,
    projectId: null,
    originGeoPose: GEO,
    localFrame: { type: 'ENU_Y_UP', origin: GEO, units: 'meters', axes: { x: 'east', y: 'up', z: 'north' } },
    scans: [{
      scanId: SCAN_ID,
      projectId: null,
      sessionId: SESSION_ID,
      filename: 'photo-scan.glb',
      name: 'Desk scan',
      glbUrl: GLB_PATH,
      geoPose: GEO,
      localToWorld: IDENTITY,
      accuracyM: null,
      geoDistanceM: null,
      capturedAt: STAMP,
      pointCount: null,
      detectionCount: 1,
      layerIndex: LAYER_INDEX,
      frameSetUrl: `/worlds/${WORLD_SLUG}/frames/${SCAN_ID}`,
      status: 'ready',
    }],
    things: [],
    thingObservations: [],
    members: [],
    comments: [],
    jobs: [],
    editPatches: state.patches,
    createdAt: STAMP,
    updatedAt: STAMP,
  }
}

/** A frame like FRAME, `index` in the session, with its camera at `at`, unturned (looking down -Z). */
function frameAt(index: number, at: { x: number; y: number; z: number }): typeof FRAME {
  const kf = `kf-${String(index).padStart(5, '0')}.jpg`
  return { ...FRAME, frameId: `${SESSION_ID}-${String(index).padStart(5, '0')}`, rgbUrl: `/sessions/${SESSION_ID}/keyframes/${kf}`, timestamp: 1000 + index, pose: { ...FRAME.pose, position: at } }
}

/** The mocked Place. `state` carries over between page loads, as the server's world file does. */
async function mockPlace(
  page: Page,
  state: MockState,
  frames: Array<typeof FRAME> = [FRAME],
  chairExtras: Record<string, unknown> = {},
  backdrop = false,
): Promise<void> {
  const glb = chairGlb(chairExtras, backdrop)
  const json = (route: Route, body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  await page.route(/\/projects(\?.*)?$/, (route) => json(route, []))
  await page.route(/\/project-locations(\?.*)?$/, (route) => json(route, []))
  // Playwright matches the most recently registered route first, so the catch-alls go first.
  await page.route(/\/scans\//, (route) => route.fulfill({ status: 404, body: 'not in this mock' }))
  await page.route(/\/scans\/photo-scan\.glb(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'model/gltf-binary', body: glb }))
  await page.route(/\/sessions\/sess-photo\/keyframes\/kf-\d{5}\.jpg(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PHOTO }))
  await page.route(/\/worlds\/default\/frames\/photo-scan(\?.*)?$/, (route) => json(route, { scanId: SCAN_ID, sessionId: SESSION_ID, count: frames.length, frames }))
  await page.route(/\/worlds\/default\/share(\?.*)?$/, (route) => json(route, { worldId: WORLD_ID, shareSlug: WORLD_SLUG, links: {} }))
  await page.route(/\/worlds\/default\/jobs(\?.*)?$/, (route) => json(route, []))
  await page.route(/\/worlds\/default\/comments(\?.*)?$/, (route) => json(route, []))
  await page.route(/\/worlds\/default\/patches(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'POST') return json(route, state.patches)
    const body = route.request().postDataJSON() as Record<string, unknown>
    state.posted.push(body)
    const patch = { ...body, patchId: `patch-${state.patches.length + 1}`, worldId: WORLD_ID, createdAt: new Date().toISOString() }
    state.patches.push(patch)
    return json(route, { ok: true, patch, world: worldFixture(state) })
  })
  await page.route(/\/worlds\/default(\?.*)?$/, (route) => json(route, worldFixture(state)))
}

/** Load the editor, open the Photos tab, and open the scan's one photo. */
async function openPhoto(page: Page): Promise<void> {
  await page.goto('/viewer.html?world=default&mock=editor')
  await page.locator('#viewer-canvas').waitFor({ state: 'visible', timeout: 30_000 })
  await expect(page.locator('.scan-item')).toHaveCount(1, { timeout: 30_000 })
  await openEditorTab(page, 'photos')
  const card = page.locator('.photo-card')
  await expect(card).toHaveCount(1, { timeout: 30_000 })
  await card.click()
  await expect(page.locator('#photo-viewer')).toBeVisible()
  await expect(page.getByRole('button', { name: /^(Copy|Save) for Photo Time Machine$/ })).toBeVisible()
}

/** Picks the chair by its name on the photo and opens More details, which has the tag menu. */
async function openTags(page: Page): Promise<void> {
  await page.locator('.pv-marker', { hasText: 'Chair' }).click()
  await expect(page.locator('#picked-thing')).toBeVisible()
  await unfold(page, '#picked-thing', ['thing-more'])
}

test.describe('photo tags', () => {
  // The service worker would answer the page's POSTs itself, out of reach of page.route.
  test.use({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(120_000)

  test('the Photos tab lists the photo with the thing it shows, marked where it lands', async ({ page }) => {
    await mockPlace(page, { patches: [], posted: [] })
    await openPhoto(page)
    await expect(page.locator('.photo-card')).toHaveAttribute('title', 'Chair')
    // Straight ahead of the camera: the principal point, (240, 320) of 480 × 640, so the middle of the photo.
    const marker = page.locator('.pv-marker', { hasText: 'Chair' })
    await expect(marker).toBeVisible()
    // Placed through custom properties since #371's one stylesheet (`.pv-marker` reads --pv-x and --pv-y).
    await expect(marker).toHaveAttribute('style', /--pv-x: 50%; --pv-y: 50%/)
    // The right panel says what is in it.
    await expect(page.locator('#picked-title')).toHaveText('Photo 1 of 1')
    await expect(page.locator('#picked-photo .ed-row', { hasText: 'Chair' })).toBeVisible()
    await unfold(page, '#picked-photo')
    await expect(page.locator('#photo-taken-line')).toContainText('480 x 640 px')
    // No category yet: the one its name implies is offered, marked as a suggestion.
    await openTags(page)
    await expect(page.locator('.pv-current')).toContainText('Furniture?')
  })

  test('a category set on the photo is one patch, and the photo shows it after a reload', async ({ page }) => {
    const state: MockState = { patches: [], posted: [] }
    await mockPlace(page, state)
    await openPhoto(page)
    await openTags(page)
    const suggested = page.locator('.pv-chips .tag-chip.suggested')
    await expect(suggested).toHaveText('Furniture')
    await suggested.click()
    await expect.poll(() => state.posted.length, { timeout: 15_000 }).toBe(1)
    expect(state.posted[0]).toMatchObject({ targetId: TARGET_ID, scope: 'object', scanId: SCAN_ID, facts: { category: 'Furniture' } })
    expect(state.posted[0]).not.toHaveProperty('label')
    await expect(page.locator('.pv-category-source')).toHaveText('Set by a person')
    await expect(page.locator('.pv-status')).toHaveText('Category saved')

    // A new page reads the tag back from the patch log alone.
    await page.reload()
    await openPhoto(page)
    await openTags(page)
    await expect(page.locator('.pv-category-source')).toHaveText('Set by a person', { timeout: 30_000 })
    await expect(page.locator('.pv-current')).toContainText('Furniture')
  })

  test('a quick tag on the photo renames the thing in the 3D view and the Things list too', async ({ page }) => {
    const state: MockState = { patches: [], posted: [] }
    await mockPlace(page, state)
    await openPhoto(page)
    await openTags(page)
    await page.locator('.pv-chips .tag-chip', { hasText: /^table$/ }).click()
    await expect.poll(() => state.posted.length, { timeout: 15_000 }).toBe(1)
    // A label picked in a group of the tag menu is filed under it: one patch, the label and the category together.
    expect(state.posted[0]).toMatchObject({ targetId: TARGET_ID, label: 'table', facts: { category: 'Furniture' } })
    // The photo, the 3D label and the Things list all read the same patch.
    await expect(page.locator('.pv-marker', { hasText: 'Table' })).toBeVisible()
    await expect(page.locator('.label3d', { hasText: 'table' }).first()).toBeAttached()
    await openEditorTab(page, 'things')
    await expect(page.locator('#things-list')).toContainText('Table')
  })

  test('the tag editor is the one tag menu: the current tag above, the same groups in the same order as the scanners', async ({ page }) => {
    const state: MockState = { patches: [], posted: [] }
    await mockPlace(page, state)
    await openPhoto(page)
    await openTags(page)
    // The thing's current tag, above the groups: its name, and the category its name implies, not set yet.
    await expect(page.locator('.pv-current')).toContainText('chair')
    await expect(page.locator('.pv-current')).toContainText('Furniture?')
    // The quick groups as chips, the rest in More, in TAG_MENU's order: the order the phone sheet and the headset use.
    const groups = page.getByLabel('Companion Memory category', { exact: true })
    const quick = await groups.locator('.tag-chip').allTextContents()
    const more = await page.getByLabel('More Companion Memory categories').locator('option').allTextContents()
    expect([...quick, ...more.slice(1)]).toEqual(TAG_MENU.map((group) => group.name))
    // The open group is the one its name implies; its labels are under it.
    const labels = page.getByLabel('Quick tags', { exact: true }).locator('.tag-chip')
    await expect(labels).toHaveText(TAG_MENU[0]!.labels.filter((label) => label !== 'other'))
    // The group Memory has no category for opens without saving anything.
    await groups.locator('.tag-chip', { hasText: NO_CATEGORY_GROUP }).click()
    await expect(labels).toHaveText(['lamp', 'plant', 'door', 'window'])
    expect(state.posted).toHaveLength(0)
    // A group from More files the thing under it, and opens it.
    await page.getByLabel('More Companion Memory categories').selectOption('Photography')
    await expect.poll(() => state.posted.length, { timeout: 15_000 }).toBe(1)
    expect(state.posted[0]).toMatchObject({ targetId: TARGET_ID, facts: { category: 'Photography' } })
    expect(state.posted[0]).not.toHaveProperty('label')
    await expect(page.locator('.pv-current')).toContainText('Photography')
  })

  test('a tag the scanner filed reads back in the editor under the same group, as a person\'s', async ({ page }) => {
    // What the phone's Tag sheet or the headset panel stores for a sofa picked under Furniture (src/scene/manual-tag.ts),
    // as the GLB export carries it (src/export/gltf.ts).
    await mockPlace(page, { patches: [], posted: [] }, [FRAME], { origin: 'user', facts: { category: 'Furniture' }, factSources: { category: 'user' } })
    await openPhoto(page)
    await openTags(page)
    await expect(page.locator('.pv-current')).toContainText('Furniture')
    await expect(page.locator('.pv-category-source')).toHaveText('Set by a person')
    await expect(page.getByLabel('Companion Memory category', { exact: true }).locator('.tag-chip.active')).toHaveText('Furniture')
  })

  test('Photos, on a thing\'s panel, narrows the Photos list to the photos that show it', async ({ page }) => {
    await mockPlace(page, { patches: [], posted: [] })
    await openPhoto(page)
    await openTags(page)
    await page.locator('#thing-photos').click()
    await expect(page.locator('#photos-summary')).toContainText('Possible views of Chair · Projected from the current tag position')
    await expect(page.locator('.photo-card')).toHaveCount(1)
    await page.locator('#photos-summary button').click()
    await expect(page.locator('#photos-summary')).toBeEmpty()
  })

  /**
   * A frustum's far plane and an object under the same pixel: the nearer takes the click. The camera stands at
   * (0, 0.5, -0.5) looking down -Z. A metre away the chair is drawn as its mid-distance stand-in (createMediumPolyAsset),
   * whose seat is a 0.5 m box 0.4 m above the chair's node, so the click aims at the seat's centre (0, 0.9, -1.5). The
   * ray through it meets the seat first and then, at z = -1.95, the far plane of a photo taken from (0, 1.08, -1.7). A
   * third photo looks the same way from 0.6 m to the side, with nothing in front of its far plane. Pixels come from the
   * editor's own camera (`viewPixelOf`), not from screen guesses.
   */
  test('a click on an object with a photo\'s far plane behind it selects the object; a far plane alone opens its photo', async ({ page }) => {
    type Hooks = { __editorTest: {
      lookFrom: (scanId: string, from: [number, number, number], to: [number, number, number]) => boolean
      viewPixelOf: (scanId: string, x: number, y: number, z: number) => { x: number; y: number } | null
    } }
    const behind = frameAt(1, { x: 0, y: 1.08, z: -1.7 })
    const aside = frameAt(2, { x: 0.6, y: 0.5, z: -1.7 })
    await mockPlace(page, { patches: [], posted: [] }, [FRAME, behind, aside])
    await page.goto('/viewer.html?world=default&mock=editor')
    await page.locator('#viewer-canvas').waitFor({ state: 'visible', timeout: 30_000 })
    await expect(page.locator('.scan-item')).toHaveCount(1, { timeout: 30_000 })
    // The photos (and so their frustums) are in: the Photos tab lists all three.
    await openEditorTab(page, 'photos')
    await expect(page.locator('.photo-card')).toHaveCount(3, { timeout: 30_000 })
    // Where photos were taken starts off (wave 30's 0003).
    await openShow(page)
    await showSwitch(page, 'photos').check()
    await closeShow(page)

    const pixel = (x: number, y: number, z: number) =>
      page.evaluate(([scanId, px, py, pz]) => (window as unknown as Hooks).__editorTest.viewPixelOf(scanId as string, px as number, py as number, pz as number), [SCAN_ID, x, y, z] as const)
    expect(await page.evaluate(([scanId]) => (window as unknown as Hooks).__editorTest.lookFrom(scanId!, [0, 0.5, -0.5], [0, 0.5, -3]), [SCAN_ID])).toBe(true)

    // The seat's centre: the far plane of the photo behind the chair is on the same line, further away.
    const chair = await pixel(0, 0.9, -1.5)
    expect(chair).not.toBeNull()
    await page.mouse.click(chair!.x, chair!.y)
    await expect(page.locator('#picked-title')).toHaveText('Chair')
    await expect(page.locator('#photo-viewer')).toBeHidden()

    // The picked chair's panel is over that side of the view.
    await page.locator('#details-collapse-btn').click()
    // The far plane's centre of the photo to the side: nothing in front of it, so its photo opens.
    const farPlane = await pixel(0.6, 0.5, -1.95)
    expect(farPlane).not.toBeNull()
    await page.mouse.click(farPlane!.x, farPlane!.y)
    await expect(page.locator('#photo-viewer')).toBeVisible()
    await expect(page.locator('.pv-count')).toHaveText('Photo 3 of 3')
  })

  test('an edit made with the Photos tab closed leaves its list alone, and opening the tab shows the edit', async ({ page }) => {
    await mockPlace(page, { patches: [], posted: [] })
    await openPhoto(page)
    await page.locator('#details-collapse-btn').click()
    await expect(page.locator('#photo-viewer')).toBeHidden()
    // Mark the drawn card, so a redraw (a new card) shows.
    await page.locator('.photo-card').evaluate((card) => { (card as HTMLElement).dataset['probe'] = 'kept' })
    await openEditorTab(page, 'things')

    const selected = await page.evaluate((scanId) => (window as unknown as {
      __editorTest: { selectFirstLod: (scanId: string) => { name: string } | null }
    }).__editorTest.selectFirstLod(scanId), SCAN_ID)
    expect(selected).not.toBeNull()
    await renamePicked(page, 'Office chair')
    await expect(page.locator('#picked-title')).toHaveText('Office chair')
    // The closed tab's list was not drawn again.
    await expect(page.locator('.photo-card')).toHaveAttribute('data-probe', 'kept')

    await openEditorTab(page, 'photos')
    await expect(page.locator('.photo-card')).not.toHaveAttribute('data-probe', 'kept')
    await expect(page.locator('.photo-card')).toHaveAttribute('title', 'Office chair')
  })

  test('the photo says whose category it is, and only a person\'s can be taken back out', async ({ page }) => {
    const state: MockState = { patches: [], posted: [] }
    // The scan itself filed the chair as Furniture (a fact with no source is the vision model's).
    await mockPlace(page, state, [FRAME], { facts: { category: 'Furniture' } })
    await openPhoto(page)
    await openTags(page)
    const source = page.locator('.pv-category-source')
    const categories = page.getByLabel('Companion Memory category', { exact: true })
    const takeBack = page.locator('.tag-chip', { hasText: 'Scan’s category' })
    await expect(source).toHaveText('From the scan')
    await expect(categories.locator('.tag-chip.active')).toHaveText('Furniture')
    await expect(takeBack).toHaveCount(0)

    await categories.locator('.tag-chip', { hasText: /^Office$/ }).click()
    await expect.poll(() => state.posted.length, { timeout: 15_000 }).toBe(1)
    await expect(source).toHaveText('Set by a person')
    await expect(categories.locator('.tag-chip.active')).toHaveText('Office')

    await takeBack.click()
    await expect.poll(() => state.posted.length, { timeout: 15_000 }).toBe(2)
    expect(state.posted[1]).toMatchObject({ targetId: TARGET_ID, facts: { category: null } })
    await expect(source).toHaveText('From the scan')
    await expect(categories.locator('.tag-chip.active')).toHaveText('Furniture')
    await expect(takeBack).toHaveCount(0)
  })

  test('a click on the photo where nothing is tagged adds a tag where its ray meets the scan\'s mesh', async ({ page }) => {
    const state: MockState = { patches: [], posted: [] }
    await mockPlace(page, state, [FRAME], {}, true)
    await openPhoto(page)
    // Pixel (420, 100) of 480 × 640: right of and above the chair, so its ray (camera at (0, 0.5, 0), fx = fy = 554)
    // runs clear of the chair and meets the near wall, 3 m ahead, at x = 3·180/554, y = 0.5 + 3·220/554.
    const photo = page.locator('.pv-stage img')
    const box = (await photo.boundingBox())!
    await photo.click({ position: { x: (420 / 480) * box.width, y: (100 / 640) * box.height } })
    const along = Math.hypot(180 / 554, 220 / 554, 1)
    // The spot is marked, with its distance, while its name is asked.
    await expect(page.locator('#add-object-prompt')).toBeVisible()
    await expect(page.locator('#add-object-title')).toContainText(`${(3 * along).toFixed(2)} m from the camera of photo #0 in Desk scan`)
    await expect(page.locator('.pv-pending')).toHaveText(`New thing, ${(3 * along).toFixed(2)} m`)
    expect(state.posted).toHaveLength(0)

    await page.fill('#add-object-label', 'lamp')
    await page.press('#add-object-label', 'Enter')
    await expect.poll(() => state.posted.length, { timeout: 15_000 }).toBe(1)
    const posted = state.posted[0] as { targetId: string; scope: string; scanId: string; label: string; create: unknown; transform: { position: { x: number; y: number; z: number } } }
    expect(posted).toMatchObject({ scope: 'object', scanId: SCAN_ID, label: 'lamp', create: { kind: 'object', origin: 'user', placedFrom: 'editor-photo' } })
    expect(posted.targetId).toMatch(new RegExp(`^${SCAN_ID}:user-[A-Za-z0-9_-]+$`))
    expect(posted.transform.position.x).toBeCloseTo((3 * 180) / 554, 1)
    expect(posted.transform.position.y).toBeCloseTo(0.5 + (3 * 220) / 554, 1)
    expect(posted.transform.position.z).toBeCloseTo(-3, 3)

    // The new tag is marked on the photo where it was clicked, and its editor is open.
    await expect(page.locator('.pv-pending')).toHaveCount(0)
    await expect(page.locator('.pv-note')).toHaveText('Added lamp.')
    const lamp = page.locator('.pv-marker', { hasText: 'Lamp' })
    await expect(lamp).toHaveClass(/is-picked/)
    const at = (await lamp.getAttribute('style')) ?? ''
    expect(Number(/--pv-x: ([\d.]+)%/.exec(at)?.[1])).toBeCloseTo(87.5, 0)
    expect(Number(/--pv-y: ([\d.]+)%/.exec(at)?.[1])).toBeCloseTo(15.6, 0)
    await expect(page.locator('#picked-title')).toHaveText('Lamp')
  })

  test('a click on the photo whose ray meets no mesh within 6 m adds nothing, and says why', async ({ page }) => {
    const state: MockState = { patches: [], posted: [] }
    await mockPlace(page, state, [FRAME], {}, true)
    await openPhoto(page)
    // Pixel (60, 100): left of the chair, past the near wall's edge, onto the far wall 7 m ahead (about 7.9 m along).
    const photo = page.locator('.pv-stage img')
    const box = (await photo.boundingBox())!
    await photo.click({ position: { x: (60 / 480) * box.width, y: (100 / 640) * box.height } })
    await expect(page.locator('.pv-note')).toContainText('within 6 m of the camera')
    await expect(page.locator('#add-object-prompt')).toBeHidden()
    await expect(page.locator('.pv-pending')).toHaveCount(0)
    // Nothing is posted: a tag is never put at a guessed distance.
    await page.waitForTimeout(500)
    expect(state.posted).toHaveLength(0)
  })

  test('Fill with AI describes the scanner\'s crop: the file beside the scan, or the data URL an older scan carries', async ({ page }) => {
    // Bytes that start like a JPEG and say where they came from: the editor sends the picture as it got it.
    const jpegSaying = (words: string) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from(words)])
    const asked: string[] = []
    const crops: string[] = []
    const describeWith = async (chairExtras: Record<string, unknown>) => {
      await mockPlace(page, { patches: [], posted: [] }, [FRAME], chairExtras)
      // After mockPlace, whose catch-all answers 404 for anything else under /scans/.
      await page.route(/\/scans\/photo-scan\.crops\/chair_001\.jpg(\?.*)?$/, (route) => {
        crops.push(new URL(route.request().url()).pathname)
        return route.fulfill({ status: 200, contentType: 'image/jpeg', body: jpegSaying('CROP-FROM-FILE') })
      })
      await page.route(/\/infer(\?.*)?$/, (route) => {
        asked.push(route.request().postDataBuffer()?.toString('latin1') ?? '')
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ label: 'chair', bbox: [0, 0, 1, 1], confidence: 0.8, description: 'a wooden chair' }]) })
      })
      await openPhoto(page)
      await openTags(page)
      await page.click('#details-fill-ai')
      await expect(page.locator('#details-status')).toContainText('from the vision model')
    }

    await describeWith({ thumbnailUrl: 'photo-scan.crops/chair_001.jpg' })
    // The thing's panel shows the same crop, so it can be read twice.
    expect([...new Set(crops)]).toEqual(['/scans/photo-scan.crops/chair_001.jpg'])
    const read = crops.length
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatch(/name="image"; filename="object.jpg"\r\nContent-Type: image\/jpeg\r\n\r\n\xff\xd8\xffCROP-FROM-FILE\r\n/)

    await describeWith({ thumbnailDataUrl: `data:image/jpeg;base64,${jpegSaying('CROP-FROM-DATA-URL').toString('base64')}` })
    expect(crops).toHaveLength(read)
    expect(asked).toHaveLength(2)
    expect(asked[1]).toMatch(/\r\n\r\n\xff\xd8\xffCROP-FROM-DATA-URL\r\n/)
  })
})

test('Play the walk turns through the photos in order, faded into the 3D view behind them, and stops where it is told', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const state: MockState = { patches: [], posted: [] }
  const frames = Array.from({ length: 12 }, (_, i) => ({ ...frameAt(i + 1, { x: i * 0.1, y: 0.5, z: 0 }), timestamp: 1000 + i * 1600 }))
  await mockPlace(page, state, frames)
  await page.goto('/viewer.html?world=default&mock=editor')
  await expect(page.locator('.scan-item')).toHaveCount(1, { timeout: 30_000 })
  await openEditorTab(page, 'photos')
  await page.locator('.photo-card').first().click()
  const count = page.locator('.pv-count')
  await expect(count).toHaveText('Photo 1 of 12')
  // Faded, it stays faded from photo to photo.
  const fade = page.locator('#picked-photo input[type=range]')
  await fade.fill(String(await fade.evaluate((input: HTMLInputElement) => (Number(input.min) + Number(input.max)) / 2)))
  const faded = await page.locator('.pv-stage').evaluate((stage) => Number((stage as HTMLElement).style.opacity))
  expect(faded).toBeLessThan(0.9)
  await page.getByRole('button', { name: 'Play the walk' }).click()
  await expect(count).toHaveText('Photo 3 of 12')
  await page.getByRole('button', { name: 'Pause' }).click()
  const stopped = await count.textContent()
  await page.waitForTimeout(900)
  await expect(count, 'Pause stays on the photo').toHaveText(stopped!)
  expect(await page.locator('.pv-stage').evaluate((stage) => Number((stage as HTMLElement).style.opacity))).toBe(faded)
  // On to the end, where it stops by itself and can be played again.
  await page.getByRole('button', { name: 'Play the walk' }).click()
  await expect(count).toHaveText('Photo 12 of 12', { timeout: 15_000 })
  await expect(page.getByRole('button', { name: 'Play the walk' })).toBeVisible()
  await page.getByRole('button', { name: 'Play the walk' }).click()
  await expect(count).toHaveText('Photo 2 of 12')
  // A step by hand ends it too.
  await page.getByRole('button', { name: 'Previous' }).click()
  await expect(page.getByRole('button', { name: 'Play the walk' })).toBeVisible()
  await page.getByRole('button', { name: 'Play the walk' }).click()
  await page.getByRole('button', { name: 'Close photo', exact: true }).click()
  await page.waitForTimeout(900)
  await expect(page.locator('#photo-viewer')).toBeHidden()
  expect(state.posted).toEqual([])
})

test('phone photo actions are above the sheet handles and the photo can be closed', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await mockPlace(page, { patches: [], posted: [] }, [{ ...FRAME, posed: false }])
  await openPhoto(page)
  await expect(page.locator('#sidebar')).toHaveClass(/collapsed/)
  await page.getByRole('button', { name: /^(Copy|Save) for Photo Time Machine$/ }).click({ trial: true })
  // The list comes back over the open photo, to choose another, and goes again.
  const list = page.locator('#sidebar-reopen-tab')
  const picked = page.locator('#details-reopen-tab')
  await picked.click({ trial: true })
  expect((await list.boundingBox())!.x + (await list.boundingBox())!.width).toBeLessThanOrEqual((await picked.boundingBox())!.x)
  await page.screenshot({ path: test.info().outputPath('photo-phone.png') })
  await list.click()
  await expect(page.locator('.photo-card')).toBeInViewport()
  await expect(page.locator('#photo-viewer')).toBeVisible()
  await list.click()
  await expect(page.locator('#sidebar')).toHaveClass(/collapsed/)
  await page.getByRole('button', { name: 'Close photo', exact: true }).click()
  await expect(page.locator('#photo-viewer')).toBeHidden()
  await expect(list).toBeVisible()
})

test('a saved frame without a camera pose opens for Photo without projecting tags or inventing a camera', async ({ page }) => {
  const state: MockState = { patches: [], posted: [] }
  await mockPlace(page, state, [{ ...FRAME, posed: false }])
  await openPhoto(page)
  await expect(page.locator('.pv-marker')).toHaveCount(0)
  await expect(page.locator('.pv-stage img')).toHaveAttribute('title', 'Photo 1 of 1')
  await page.locator('.pv-stage img').click()
  await expect(page.locator('.pv-pending')).toHaveCount(0)
  expect(state.patches).toHaveLength(0)
})

test('a phone copy finishes once on the current frame across an editor refresh', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() => {
    const testWindow = window as Window & { finishCopy?: () => void; copyCount?: number }
    testWindow.copyCount = 0
    Object.defineProperty(navigator, 'clipboard', { value: {
      write: async (items: ClipboardItem[]) => {
        testWindow.copyCount = (testWindow.copyCount ?? 0) + 1
        const pixels = await items[0]!.getType('image/png')
        if (pixels.size === 0) throw new Error('Expected photo pixels')
        await new Promise<void>(resolve => { testWindow.finishCopy = resolve })
      },
    } })
  })
  await mockPlace(page, { patches: [], posted: [] })
  await openPhoto(page)
  const copy = page.getByRole('button', { name: 'Copy for Photo Time Machine' })
  await expect(page.locator('.pv-stage img')).toHaveJSProperty('complete', true)
  await copy.click()
  await page.waitForFunction(() => 'finishCopy' in window)
  // Picking an object redraws the strip while the clipboard is still working.
  await page.locator('.pv-marker', { hasText: 'Chair' }).click()
  await expect(copy).toBeDisabled()
  await page.evaluate(() => (window as Window & { finishCopy?: () => void }).finishCopy!())
  await expect(page.getByText(/Photo copied/)).toBeVisible()
  await expect(copy).toBeEnabled()
  expect(await page.evaluate(() => (window as Window & { copyCount?: number }).copyCount)).toBe(1)
  await page.getByRole('button', { name: 'Close photo', exact: true }).click()
  await openEditorTab(page, 'photos')
  await page.locator('.photo-card').first().click()
  await expect(page.getByText(/Photo copied/)).toHaveCount(0)
})

test('the editor retries a missing stylesheet once before a headset frame handoff', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockPlace(page, { patches: [], posted: [] })
  let requests = 0
  await page.route('**/styles/app.css*', route => ++requests === 1 ? route.abort() : route.continue())
  await page.goto('/viewer.html?world=default&mock=editor')
  await expect.poll(() => requests).toBe(2)
  await expect(page.locator('.scan-item')).toHaveCount(1, { timeout: 30_000 })
  await openEditorTab(page, 'photos')
  await page.locator('.photo-card').first().click()
  await expect(page.getByRole('button', { name: /^(Copy|Save) for Photo Time Machine$/ })).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
  expect(requests).toBe(2)
})

test('a tag without a reconstructed surface cannot generate a camera correction', async ({ page }) => {
  const state: MockState = { patches: [], posted: [] }
  await mockPlace(page, state)
  await openPhoto(page)
  await page.getByRole('button', { name: 'Check reconstruction' }).click()
  await expect(page.getByRole('dialog', { name: 'Photo review' })).toContainText('textured or vertex-coloured mesh')
  await page.keyboard.press('Escape')
  await expect(page.locator('#photo-viewer')).toBeVisible()
  expect(state.posted).toHaveLength(0)
})

if (process.env.SCAN_PHOTO_FIXTURE && process.env.SCAN_PHOTO_SOURCE) {
  test('opens an exported Play room scan and compares the photo with the OpenCV worker', async ({ page }) => {
    const state: MockState = { patches: [], posted: [] }
    const { spawnSync } = await import('node:child_process')
    const turn = -(315 - 16 - 6) * Math.PI / 360
    const focal = 480 / Math.tan(40 * Math.PI / 180)
    const photo = {
      ...FRAME,
      pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: Math.sin(turn), z: 0, w: Math.cos(turn) } },
      intrinsics: { width: 960, height: 720, fovYDeg: 64, fx: focal, fy: focal, cx: 480, cy: 360 },
    }
    await mockPlace(page, state, [photo])
    await page.route('**/scans/photo-scan.glb*', route => route.fulfill({ path: process.env.SCAN_PHOTO_FIXTURE! }))
    await page.route('**/sessions/sess-photo/keyframes/kf-00000.jpg*', route => route.fulfill({ path: process.env.SCAN_PHOTO_SOURCE! }))
    await page.route('**/worlds/default/scans/photo-scan/photo-review', async route => {
      const worker = spawnSync(process.env.SCAN_PHOTO_REVIEW_PYTHON || 'python3', ['-B', 'scripts/photo_review/review.py'], {
        input: route.request().postDataBuffer()!, maxBuffer: 7000000, timeout: 35000,
      })
      expect(worker.status).toBe(0)
      await route.fulfill({ contentType: 'application/json', body: worker.stdout })
    })
    await openPhoto(page)
    await page.getByRole('button', { name: 'Check reconstruction' }).click()
    const panel = page.getByRole('dialog', { name: 'Photo review' })
    await expect(panel).toContainText('Rotation only', { timeout: 20000 })
    await expect(panel).toContainText('no rendered sample')
    await page.screenshot({ path: test.info().outputPath('verified-coverage.png') })
    await page.keyboard.press('Escape')
    expect(state.posted).toHaveLength(0)
  })
}

test('a reviewed offset stages a cancellable tag move at its current depth', async ({ page }) => {
  test.setTimeout(120000)
  const state: MockState = { patches: [], posted: [] }
  const tracked = { ...FRAME, poseSource: 'device', intrinsics: { width: 320, height: 320, fovYDeg: 60, fx: 300, fy: 300, cx: 160, cy: 160 } }
  await mockPlace(page, state, [tracked])
  await page.route('**/scans/photo-scan.glb*', route => route.fulfill({ contentType: 'model/gltf-binary', body: chairGlb({}, true, true) }))
  await page.route('**/worlds/default/scans/photo-scan/photo-review', async route => {
    const view = route.request().postDataJSON().views[0]
    const depth = Buffer.from(view.depth, 'base64')
    expect(depth.readUInt16LE(2 * (160 * 320 + 220))).toBe(3000)
    expect(depth.readUInt16LE(2 * (160 * 320 + 100))).toBe(7000)
    expect(view.targets).toHaveLength(1)
    expect(view.targets[0].id).toBe(TARGET_ID)
    const photo = 'data:image/png;base64,' + PHOTO.toString('base64')
    const camera = { mode: 'rotation', rotation: [[1,0,0],[0,1,0],[0,0,1]], translation: null, inliers: 50, heldOut: 12, errorPx: 0.25, reason: 'Fixture' }
    await route.fulfill({ json: {
      revision: 'fixture',
      views: [{frame:view.frame, photo, render:photo, width:320, height:320, camera}],
      issues: [{frame:view.frame, targetId:TARGET_ID, label:'Chair', kind:'alignment', score:0.8, views:1, dx:20/320, dy:0, box:view.targets[0].box, detail:'Offset fixture'}],
    } })
  })
  await openPhoto(page)
  await page.getByRole('button', { name: 'Check reconstruction' }).click()
  const panel = page.getByRole('dialog', { name: 'Photo review' })
  await panel.getByText('Keep proposal').click()
  await panel.getByRole('checkbox').check()
  await panel.getByText('Apply to editor draft').click()
  await expect(panel).toContainText('Move staged')
  page.once('dialog', dialog => dialog.accept())
  await page.keyboard.press('Escape')
  await expect(page.locator('#move-cancel')).toBeVisible()
  await page.locator('#move-cancel').click()
  await expect(page.locator('#move-cancel')).toBeHidden()
  expect(state.posted).toHaveLength(0)
})
