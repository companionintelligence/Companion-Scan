/**
 * Spatial Editor v1 (viewer.html at /editor): the top bar, the View menu, the SHARE entries,
 * the drawer chevrons, the object editor panel and the origin decal (wave 16).
 *
 * Where wave 14 got there first, these checks follow wave 14's editor: the hidden-objects list and
 * its Show buttons (F-20), the toolbar's layer count (F-19), the camera layers (F-21) and the one
 * switch per layer (F-41). tests/mock-editor-inventory.spec.ts covers those on their own.
 *
 * The backend is mocked with page.route, so this runs against the Vite dev server alone. The
 * place has one scan whose GLB is a single synthetic mesh named "chair". Every edit the object
 * editor makes is recorded as the POST /worlds/default/patches body it sends, and the mock
 * answers with the updated world, as the server does.
 *
 * Run: node scripts/test-box.mjs tests/mock-spatial-editor.spec.ts --workers=1 --retries=0
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { createHash } from 'node:crypto'
import { planObjectRevert } from '../src/world/object-revert.ts'
import type { TransformPatch, WorldProject } from '../src/world/types.ts'
import { buildSceneGraph, editSceneGraph } from '../server/scene_graph/graph.ts'
import { provisionalSceneToTracking } from '../src/viewer/scene-ar.ts'
import { closeView, openEditorTab, openScanPanel, openView, renamePicked, unfold } from './support/editor-page'

const WORLD_SLUG = 'default'
const WORLD_ID = 'world-default'
const SCAN_ID = 'chair-scan'
const GLB_PATH = '/scans/chair-scan.glb'
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
/** The id the editor gives the chair's box when it is a detection. */
const CHAIR_LOD = `${SCAN_ID}:chair_001:lod`
const GEO = { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }
const STAMP = '2026-11-16T10:00:00.000Z'

const LAYER_INDEX = [
  { id: 'layer-points', type: 'points', label: 'Point cloud', visibleByDefault: true, encodedInGlb: true, source: 'glb', count: 0 },
  { id: 'layer-mesh', type: 'mesh', label: 'Meshes', visibleByDefault: true, encodedInGlb: true, source: 'glb', count: null },
  { id: 'layer-floor', type: 'floor', label: 'Floors', visibleByDefault: true, encodedInGlb: true, source: 'glb', count: null },
  { id: 'layer-detections', type: 'detections', label: 'Detections', visibleByDefault: true, encodedInGlb: true, source: 'glb', count: 0 },
  { id: 'layer-cameraPath', type: 'cameraPath', label: 'Camera path', visibleByDefault: true, encodedInGlb: true, source: 'derived', count: 0 },
  { id: 'layer-cameraFrustums', type: 'cameraFrustums', label: 'Camera frustums', visibleByDefault: false, encodedInGlb: false, source: 'derived', count: 0 },
  { id: 'layer-rgbFrames', type: 'rgbFrames', label: 'RGB frames', visibleByDefault: false, encodedInGlb: false, source: 'future', count: 0 },
  { id: 'layer-splat', type: 'splat', label: 'Gaussian splat', visibleByDefault: false, encodedInGlb: false, source: 'future', count: null },
]

const JOBS = [
  { jobId: 'job-1', worldId: WORLD_ID, type: 'ingest', status: 'completed', scanId: SCAN_ID, capabilities: [], progress: 100, createdAt: STAMP, updatedAt: STAMP },
  { jobId: 'job-2', worldId: WORLD_ID, type: 'splat-train', status: 'processing', scanId: SCAN_ID, capabilities: [], progress: 40, createdAt: STAMP, updatedAt: STAMP },
  { jobId: 'job-3', worldId: WORLD_ID, type: 'semantic-pass', status: 'queued', scanId: SCAN_ID, capabilities: [], createdAt: STAMP, updatedAt: STAMP },
]

interface MockState {
  patches: Array<Record<string, unknown>>
  posted: Array<Record<string, unknown>>
  /** Set for a scan whose box is a detection a Thing claims: the box's GLB node, the scan's placement, the Thing. */
  matched?: boolean
}

/** A binary glTF with one triangle in a node named "chair". `matched`: the node is a detection, as the scanner writes it. */
function syntheticGlb(matched = false): Buffer {
  const positions = Buffer.from(new Float32Array([0, 0, 0, 0.5, 0, 0, 0, 0.5, 0]).buffer)
  let json = Buffer.from(JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [matched ? { name: 'chair_001', mesh: 0, extras: { label: 'chair', objectId: 'chair_001' } } : { name: 'chair', mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [0.5, 0.5, 0] }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: positions.length }],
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

function worldFixture(state: MockState, links: Record<string, string>): Record<string, unknown> {
  return {
    worldId: WORLD_ID,
    name: 'Test Place',
    shareSlug: WORLD_SLUG,
    projectId: null,
    originGeoPose: GEO,
    localFrame: { type: 'ENU_Y_UP', origin: GEO, units: 'meters', axes: { x: 'east', y: 'up', z: 'north' } },
    scans: [{
      scanId: SCAN_ID,
      projectId: null,
      sessionId: null,
      filename: 'chair-scan.glb',
      name: 'Chair scan',
      glbUrl: GLB_PATH,
      geoPose: GEO,
      localToWorld: state.matched ? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1] : IDENTITY,
      accuracyM: null,
      geoDistanceM: null,
      capturedAt: null,
      pointCount: null,
      detectionCount: null,
      layerIndex: LAYER_INDEX,
      status: 'ready',
    }],
    things: state.matched
      ? [{ thingId: 'thing-chair', worldId: WORLD_ID, canonicalLabel: 'chair', representativeTargetId: CHAIR_LOD, position: { x: 10.25, y: 0.25, z: 0 }, firstSeenScanId: SCAN_ID, lastSeenScanId: SCAN_ID, observationIds: ['obs-chair'], createdAt: STAMP, updatedAt: STAMP, origin: 'matcher' }]
      : [],
    thingObservations: state.matched
      ? [{ observationId: 'obs-chair', thingId: 'thing-chair', scanId: SCAN_ID, targetId: CHAIR_LOD, label: 'chair', canonicalLabel: 'chair', confidence: 0.9, worldPos: { x: 10.25, y: 0.25, z: 0 }, observedAt: STAMP, origin: 'matcher' }]
      : [],
    members: [],
    comments: [],
    jobs: JOBS,
    editPatches: state.patches,
    createdAt: STAMP,
    updatedAt: STAMP,
    shareLinks: links,
  }
}

async function mockPlace(page: Page, links: Record<string, string>, matched = false): Promise<MockState> {
  const state: MockState = { patches: [], posted: [], matched }
  const glb = syntheticGlb(matched)
  const json = (route: Route, body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

  await page.route(/\/projects(\?.*)?$/, (route) => json(route, []))
  // No other places: the viewer takes its name from the first location, so a live API would rename this world.
  await page.route(/\/project-locations(\?.*)?$/, (route) => json(route, []))
  // Playwright matches the most recently registered route first, so the catch-all goes first.
  await page.route(/\/scans\//, (route) => route.fulfill({ status: 404, body: 'not in this mock' }))
  await page.route(/\/scans\/chair-scan\.glb(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'model/gltf-binary', body: glb }))
  await page.route(/\/worlds\/default\/share(\?.*)?$/, (route) => json(route, { worldId: WORLD_ID, shareSlug: WORLD_SLUG, links }))
  await page.route(/\/worlds\/default\/jobs(\?.*)?$/, (route) => json(route, JOBS))
  await page.route(/\/worlds\/default\/comments(\?.*)?$/, (route) => json(route, []))
  await page.route(/\/worlds\/default\/patches(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'POST') return json(route, state.patches)
    const body = route.request().postDataJSON() as Record<string, unknown>
    state.posted.push(body)
    const patch = { ...body, patchId: `patch-${state.patches.length + 1}`, worldId: WORLD_ID, createdAt: new Date().toISOString() }
    state.patches.push(patch)
    return json(route, { ok: true, patch, world: worldFixture(state, links) })
  })
  await page.route(/\/worlds\/default(\?.*)?$/, (route) => json(route, worldFixture(state, links)))
  return state
}

const LINKS = {
  viewer: 'http://127.0.0.1:5199/editor?world=default&token=viewer-token',
  editor: 'http://127.0.0.1:5199/editor?world=default&token=editor-token',
  scanner: 'http://127.0.0.1:5199/scanner.html?world=default&token=scanner-token',
}

async function firstMeshVisible(page: Page): Promise<boolean | null> {
  return page.evaluate(() => (window as unknown as {
    __editorTest: { firstMeshVisible: (scanId: string) => boolean | null }
  }).__editorTest.firstMeshVisible('chair-scan'))
}

/** Open the View menu, unless it is already open (a click on its summary would close it). */
async function openViewMenu(page: Page): Promise<void> {
  const menu = page.locator('#view-menu')
  if (!(await menu.evaluate((node) => (node as HTMLDetailsElement).open))) await page.click('#view-menu > summary')
}

async function openEditor(page: Page): Promise<void> {
  await page.goto('/viewer.html?world=default&mock=editor')
  await page.locator('#viewer-canvas').waitFor({ state: 'visible', timeout: 30_000 })
  await expect(page.locator('#toolbar-scan-count')).toHaveText('1', { timeout: 30_000 })
}

test.describe('Spatial Editor v1', () => {
  // The service worker would answer the page's POSTs itself, out of reach of page.route.
  test.use({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(120_000)

  test('with no link, as the Mac app starts it, the editor opens the Place holding the newest scan', async ({ page }) => {
    const state = await mockPlace(page, LINKS)
    const json = (route: Route, body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    const place = worldFixture(state, LINKS) as { scans: Array<Record<string, unknown>> }
    const placeWorld = {
      ...place,
      worldId: 'world-project-proj-default',
      shareSlug: 'project-proj-default',
      projectId: 'proj-default',
      scans: place.scans.map((scan) => ({ ...scan, projectId: 'proj-default', capturedAt: STAMP })),
    }
    // The scanner files unassigned walks in the Unassigned Place's world; `default` holds nothing.
    await page.route(/\/project-locations(\?.*)?$/, (route) => json(route, [
      { projectId: 'proj-default', name: 'Unassigned', lat: null, lng: null, address: null, scanCount: 1, capturedAt: STAMP },
    ]))
    await page.route(/\/worlds\/default(\?.*)?$/, (route) => json(route, { ...worldFixture(state, LINKS), scans: [] }))
    await page.route(/\/worlds\/project-proj-default\/(share|jobs|comments|patches)(\?.*)?$/, (route) => json(route, []))
    await page.route(/\/worlds\/project-proj-default(\?.*)?$/, (route) => json(route, placeWorld))

    await page.goto('/viewer.html?mock=editor')
    await expect(page.locator('#toolbar-scan-count')).toHaveText('1', { timeout: 30_000 })
  })

  test('the top bar names the product and shows scans, layers and job progress', async ({ page }) => {
    await mockPlace(page, LINKS)
    await openEditor(page)
    await expect(page).toHaveTitle(/Spatial Editor/)
    await expect(page.locator('#top-toolbar-title')).toContainText('Companion')
    await expect(page.locator('#top-toolbar-title')).toContainText('Scan')
    await expect(page.locator('#toolbar-project-name')).toHaveText('Test Place')
    await expect(page.locator('#toolbar-scan-count')).toHaveText('1')
    // One of three jobs has completed: current / total, with a bar at a third.
    await expect(page.locator('#toolbar-job-count')).toHaveText('1 / 3')
    await expect(page.locator('#toolbar-job-fill')).toHaveAttribute('style', /width: 33%/)
    // The layer count is the number of Layers rows with something to show (F-19): the synthetic mesh.
    await expect(page.locator('#toolbar-layer-count')).toHaveText('1', { timeout: 30_000 })
  })

  test('loaded geometry exposes the bounds switch and keeps the Layers row in sync', async ({ page }) => {
    await mockPlace(page, LINKS)
    await openEditor(page)
    const row = page.locator('#layer-toggle-detections')
    const button = page.locator('#btn-toggle-bounds')
    await expect(row).not.toBeChecked()
    await expect(button).toBeVisible()
    await button.click()
    await expect(row).toBeChecked()
    await expect(button).toHaveAttribute('aria-pressed', 'true')
    await openView(page)
    await row.uncheck()
    await expect(button).toHaveAttribute('aria-pressed', 'false')
  })

  test('the View menu has six layer toggles; an empty layer is disabled with its reason', async ({ page }) => {
    await mockPlace(page, LINKS)
    await openEditor(page)
    await page.click('#view-menu > summary')
    await expect(page.locator('[data-view-layer]')).toHaveCount(6)
    await expect(page.locator('#view-show-all')).toBeVisible()
    await expect(page.locator('#view-hide-all')).toBeVisible()

    // The synthetic mesh is the only geometry, so the splat/photogrammetry layer is the one with data.
    await expect(page.locator('#view-toggle-mesh')).toBeEnabled({ timeout: 30_000 })
    await expect(page.locator('#view-toggle-mesh')).toBeChecked()

    const emptyLayers: Array<[string, string, string]> = [
      // The camera layers are drawn from a frame set alone (F-21), and this scan has none.
      ['#view-toggle-path', '#view-reason-cameraTrail', 'No camera trail: no scan here has frames to draw it from.'],
      ['#view-toggle-frustums', '#view-reason-scannedImages', 'No scanned images: no scan here has frames to draw them from.'],
      ['#view-toggle-detections', '#view-reason-detectedObjects', 'No detected objects: nothing has been detected in this place yet.'],
      ['#view-toggle-points', '#view-reason-hitPoints', 'No hit points: this place has no point cloud yet.'],
      ['#view-toggle-floor', '#view-reason-planes', 'No planes: no ground plane was found in this place.'],
    ]
    for (const [toggle, reason, text] of emptyLayers) {
      await expect(page.locator(toggle)).toBeDisabled()
      await expect(page.locator(reason)).toBeVisible()
      await expect(page.locator(reason)).toHaveText(text)
    }

    // Show all turns on what has data and leaves the rest off; hide all turns everything off.
    await page.click('#view-hide-all')
    await expect(page.locator('#view-toggle-mesh')).not.toBeChecked()
    await page.click('#view-show-all')
    await expect(page.locator('#view-toggle-mesh')).toBeChecked()
    await expect(page.locator('#view-toggle-floor')).not.toBeChecked()
    await expect(page.locator('#toolbar-layer-count')).toHaveText('1')
    // The menu writes the one switch per layer the Layers rows show (F-41).
    await page.click('#view-hide-all')
    await expect(page.locator('#layer-toggle-mesh')).not.toBeChecked()
    await page.click('#view-show-all')
    await expect(page.locator('#layer-toggle-mesh')).toBeChecked()
  })

  test('the SHARE menu copies the existing view-only link and says Coming soon for a missing one', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await mockPlace(page, LINKS)
    await openEditor(page)
    await page.click('#share-menu > summary')
    await expect(page.locator('#share-entry-view')).toBeEnabled({ timeout: 15_000 })
    await expect(page.locator('#share-entry-edit')).toBeEnabled()
    // No commenter link was issued for this place, so that entry is disabled.
    await expect(page.locator('#share-entry-comment')).toBeDisabled()
    await expect(page.locator('#share-entry-comment .share-entry-note')).toHaveText('Coming soon')

    await page.click('#share-entry-view')
    await expect(page.locator('#share-entry-view .share-entry-note')).toHaveText('Link copied')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(LINKS.viewer)
  })

  test('the left panel closes to the rail and opens again and the right one is there while something is picked', async ({ page }) => {
    await mockPlace(page, LINKS)
    await openEditor(page)
    const button = page.locator('#btn-panel')
    await expect(button).toHaveText('Hide panel')
    await button.click()
    await expect(page.locator('#sidebar')).toBeHidden()
    await expect(page.locator('#home-rail')).toBeVisible()
    await expect(button).toHaveText('Show panel')
    await button.click()
    await expect(page.locator('#sidebar')).toBeVisible()
    await expect(page.locator('#home-rail')).toBeHidden()

    await expect(page.locator('#details-drawer')).toBeHidden()
    await page.evaluate(() => (window as unknown as { __editorTest: { selectFirstMesh: (scanId: string) => unknown } }).__editorTest.selectFirstMesh('chair-scan'))
    await expect(page.locator('#details-drawer')).toBeVisible()
    await page.click('#details-collapse-btn')
    await expect(page.locator('#details-drawer')).toBeHidden()
  })

  test('a whole scan is placed by Line up: it has no name, size or numbers of its own to change', async ({ page }) => {
    const state = await mockPlace(page, LINKS)
    await openEditor(page)
    await expect(page.locator('#view-toggle-mesh')).toBeEnabled({ timeout: 30_000 })
    await openScanPanel(page)
    await expect(page.locator('#thing-rename')).toHaveCount(0)
    await expect(page.locator('#thing-remove')).toHaveCount(0)
    await page.click('#scan-line-up')
    await expect(page.locator('#picked-lineup')).toBeVisible()
    await expect(page.locator('#move-numbers')).toBeHidden()
    await expect(page.locator('#transform-fields')).toBeHidden()
    await page.click('#move-cancel')
    await expect(page.locator('#picked-scan')).toBeVisible()
    expect(state.posted).toEqual([])
  })

  test('a verified two-point scan draws its origin decal with the heading arrow and no north tick', async ({ page }) => {
    const state = await mockPlace(page, LINKS)
    // The route registered last answers first, so this one scan is calibrated for this test only.
    await page.route(/\/worlds\/default(\?.*)?$/, (route) => {
      const world = worldFixture(state, LINKS) as { scans: Record<string, unknown>[] }
      world.scans[0] = { ...world.scans[0], calibrationStatus: 'verified', calibrationMethod: 'two-point-ground', calibrationSeparationM: 1.8 }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(world) })
    })
    await openEditor(page)
    await expect.poll(() => page.evaluate(() => (window as unknown as {
      __editorTest: { originDecal: (scanId: string) => { decal: boolean; arrow: boolean; north: boolean } | null }
    }).__editorTest.originDecal('chair-scan')), { timeout: 30_000 }).toEqual({ decal: true, arrow: true, north: false })
  })

  test('global position previews an eastward object move before saving and offers GIS downloads', async ({page})=>{
    const state=await mockPlace(page,LINKS)
    await page.route(/\/worlds\/default(\?.*)?$/,route=>{
      const w=worldFixture(state,LINKS) as {scans:Record<string,unknown>[]}
      const origin={...GEO,lat:0,lng:1}
      w.scans[0] = {...w.scans[0],placementSource:'gps-compass',geoPose:origin}
      return route.fulfill({json:{...w,originGeoPose:origin,localFrame:{type:'ENU_Y_UP',origin,units:'meters',axes:{x:'east',y:'up',z:'south'}}}})
    })
    await openEditor(page)
    await expect(page.locator('#view-toggle-mesh')).toBeEnabled({timeout:30000})
    await page.evaluate(()=>(window as unknown as {__editorTest:{selectFirstMesh:(id:string)=>unknown}}).__editorTest.selectFirstMesh('chair-scan'))
    await page.click('#thing-by-numbers')
    await unfold(page, '#picked-move')
    await expect(page.locator('#earth-note')).toContainText('Approximate')
    await expect(page.locator('#earth-height-label')).toBeHidden()
    const lon=Number(await page.inputValue('#earth-lng'))
    await page.fill('#earth-lng','181')
    await page.click('#apply-earth')
    await expect(page.locator('#earth-feedback')).toContainText('Check')
    await page.fill('#earth-lng','-179')
    await page.click('#apply-earth')
    await expect(page.locator('#earth-feedback')).toContainText('outside the local scene')
    await page.fill('#earth-lng',String(lon+0.00001))
    await page.click('#apply-earth')
    await expect(page.locator('#earth-feedback')).toHaveText('Moved. Press Done to keep it.')
    expect(Number(await page.inputValue('#xf-position-x'))).toBeCloseTo(1.113,2)
    expect(state.posted).toHaveLength(0)
    await page.click('#move-done')
    await expect.poll(()=>state.posted.length).toBe(1)
    expect((state.posted[0]['transform'] as { position: { x: number } }).position.x).toBeCloseTo(1.113,2)
    await expect(page.locator('#scan-earth-glb')).toHaveAttribute('href',/includeGeoPose=1/)
    await expect(page.locator('#scan-earth-json')).toHaveAttribute('href',/objects\.geojson/)
  })

  test('a thing is moved by numbers, renamed, removed and shown again and each is recorded', async ({ page }) => {
    const state = await mockPlace(page, LINKS)
    await openEditor(page)
    await expect(page.locator('#view-toggle-mesh')).toBeEnabled({ timeout: 30_000 })

    const pickMesh = () => page.evaluate(() => (window as unknown as {
      __editorTest: { selectFirstMesh: (scanId: string) => { name: string; objectId: string } | null }
    }).__editorTest.selectFirstMesh('chair-scan'))
    const selected = await pickMesh()
    expect(selected?.name).toBe('chair')

    await expect(page.locator('#picked-title')).toHaveText('Chair')
    await unfold(page, '#picked-thing', ['thing-advanced'])
    await expect(page.locator('#edit-thing-link')).toHaveText('Not linked to a physical thing')

    // Every number it has, under Move. A number moves it and nothing is saved until Done.
    await page.click('#thing-by-numbers')
    await unfold(page, '#picked-move', ['move-more'])
    await expect(page.locator('#xf-position-x')).toHaveValue('0')
    await expect(page.locator('#object-earth')).toBeHidden()
    await page.fill('#xf-position-x', '2.5')
    await page.press('#xf-position-x', 'Enter')
    // Typed degrees come back as typed degrees.
    await page.fill('#xf-rotation-z', '90')
    await page.press('#xf-rotation-z', 'Enter')
    await expect(page.locator('#xf-rotation-z')).toHaveValue('90')
    // A zero scale is refused.
    await page.fill('#xf-scale-x', '0')
    await page.press('#xf-scale-x', 'Enter')
    await expect(page.locator('#xf-scale-x')).toHaveClass(/is-invalid/)
    await expect(page.locator('#edit-object-status')).toHaveText('A scale cannot be zero.')
    expect(state.posted).toEqual([])

    await page.click('#move-done')
    await expect.poll(() => state.posted.length).toBe(1)
    expect((state.posted[0]['transform'] as { position: { x: number } }).position.x).toBeCloseTo(2.5, 6)
    await expect(page.locator('.fp-toast')).toContainText('Chair moved.')

    // This raw mesh has no detection label for the Things list. Pick it again in the scene.
    expect((await pickMesh())?.objectId).toBe(selected?.objectId)
    await expect(page.locator('#picked-title')).toHaveText('Chair')
    await renamePicked(page, 'Office chair')
    await expect.poll(() => state.posted.length).toBe(2)
    expect(state.posted[1]['targetId']).toBe(selected?.objectId)
    expect(state.posted[1]['label']).toBe('Office chair')
    expect(state.posted[1]['scope']).toBe('object')
    await expect(page.locator('#picked-title')).toHaveText('Office chair')

    // Remove, then Show it from Removed things (F-20), which names it by its new name.
    await page.click('#thing-remove')
    await expect.poll(() => state.posted.length).toBe(3)
    expect(state.posted[2]['visible']).toBe(false)
    await expect.poll(() => firstMeshVisible(page)).toBe(false)
    await expect(page.locator('#details-drawer')).toBeHidden()
    await openEditorTab(page, 'things')
    const hiddenRow = page.locator('#hidden-objects-list .ed-row')
    await expect(hiddenRow).toHaveCount(1)
    await expect(hiddenRow).toContainText('Office chair')
    // A layer toggle must not bring a hidden object back.
    await openViewMenu(page)
    await page.click('#view-show-all')
    await expect(page.locator('#view-toggle-mesh')).toBeChecked()
    await expect.poll(() => firstMeshVisible(page)).toBe(false)
    await closeView(page)
    await hiddenRow.getByRole('button', { name: 'Show it' }).click()
    await expect.poll(() => state.posted.length).toBe(4)
    expect(state.posted[3]['visible']).toBe(true)
    await expect.poll(() => firstMeshVisible(page)).toBe(true)
    await expect(page.locator('#hidden-objects-section')).toBeHidden()
  })
})

interface MoveHooks {
  selectFirstLod: (scanId: string) => { objectId: string } | null
  nudgeAndSave: (dx: number, dy: number, dz: number) => Promise<boolean>
}

test.describe('moving a matched object', () => {
  test.use({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
  test.setTimeout(120_000)

  test('a move says where it put the object, and puts its Thing there', async ({ page }) => {
    const state = await mockPlace(page, LINKS, true)
    await openEditor(page)
    await expect.poll(() => page.evaluate((scanId) => (window as unknown as { __editorTest: MoveHooks }).__editorTest.selectFirstLod(scanId)?.objectId ?? null, SCAN_ID), { timeout: 30_000 }).toBe(CHAIR_LOD)
    const nudge = (dx: number) => page.evaluate((x) => (window as unknown as { __editorTest: MoveHooks }).__editorTest.nudgeAndSave(x, 0, 0), dx)

    await nudge(1)
    await expect.poll(() => state.posted.length).toBe(2)
    // The box's centre, 0.25 m into the triangle, a metre along: in the scan's frame on the object, and in the Place's too
    // on the Thing.
    expect(state.posted[0]).toMatchObject({ scope: 'object', scanId: SCAN_ID, targetId: CHAIR_LOD, transform: { scanPosition: { x: 1.25, y: 0.25, z: 0 } } })
    expect(state.posted[1]).toEqual({ scope: 'thing', scanId: SCAN_ID, targetId: 'thing-chair', originTargetId: CHAIR_LOD, baseRevision: 0, transform: { position: { x: 11.25, y: 0.25, z: 0 }, scanPosition: { x: 1.25, y: 0.25, z: 0 } } })

    // A save that moves nothing says nothing about where the object is.
    await nudge(0)
    await expect.poll(() => state.posted.length).toBe(3)
    await page.waitForTimeout(500)
    expect(state.posted.length).toBe(3)
    expect((state.posted[2] as { transform: Record<string, unknown> }).transform).not.toHaveProperty('scanPosition')
  })

  test('Undo takes the object and its Thing back together, and a reload shows both where they were', async ({ page }) => {
    const state = await mockPlace(page, LINKS, true)
    // The undo is planned from the Place as it stands, as POST /patches/revert plans it.
    await page.route(/\/worlds\/default\/patches\/revert(\?.*)?$/, async (route) => {
      const world = worldFixture(state, LINKS) as unknown as Parameters<typeof planObjectRevert>[0]
      const plan = planObjectRevert(world, route.request().postDataJSON() as { patchId: string; transform?: TransformPatch })
      if (!plan.ok) return route.fulfill({ status: plan.status, contentType: 'application/json', body: JSON.stringify({ error: plan.message }) })
      const patch = { ...plan.patch, patchId: `patch-${state.patches.length + 1}`, createdAt: new Date().toISOString() }
      state.patches.push(patch)
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, patch, world: worldFixture(state, LINKS) }) })
    })
    const chair = () => page.evaluate((scanId) => {
      const hooks = (window as unknown as { __editorTest: MoveHooks & { worldTransform: () => { position: number[] } | null } }).__editorTest
      return hooks.selectFirstLod(scanId) ? hooks.worldTransform()!.position.map((v) => Math.round(v * 100) / 100) : null
    }, SCAN_ID)
    await openEditor(page)
    await expect.poll(chair, { timeout: 30_000 }).not.toBeNull()
    const home = await chair()

    await page.evaluate(() => (window as unknown as { __editorTest: MoveHooks }).__editorTest.nudgeAndSave(1, 0, 0))
    await expect.poll(() => state.posted.length).toBe(2)
    await expect.poll(chair).not.toEqual(home)

    await expect(page.locator('#edit-undo-btn')).toBeEnabled()
    await page.click('#edit-undo-btn')
    await expect(page.locator('.fp-toast')).toContainText('Undone.')
    await expect.poll(chair).toEqual(home)

    // Read back from the log alone: the Thing's move went with the object's.
    await openEditor(page)
    await expect.poll(chair, { timeout: 30_000 }).toEqual(home)
  })
})

/** Spatial authoring is under Advanced in a picked thing's panel. */
async function openAuthoring(page: Page): Promise<void> {
  await expect(page.locator('#view-toggle-mesh')).toBeEnabled({ timeout: 30_000 })
  await page.evaluate(() => (window as unknown as { __editorTest: { selectFirstMesh: (scanId: string) => unknown } }).__editorTest.selectFirstMesh('chair-scan'))
  await unfold(page, '#picked-thing', ['thing-advanced'])
  await page.click('#scene-authoring > summary')
}

test.describe('Spatial authoring', () => {
  test.setTimeout(120_000)
  test.use({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
  test('VPS needs an owner click, requests only camera access and never falls back to hit testing', async ({page}) => {
    const world = worldFixture(await mockPlace(page, LINKS), LINKS) as unknown as WorldProject
    world.scans[0].sessionId = 'sess-fixture'
    world.members = [{memberId:'test',role:'owner',token:'owner-token',createdAt:STAMP}]
    const graph = buildSceneGraph(world, ['desk','screen'].map((label,i)=>({
      scanId: SCAN_ID, label, objectId: 'obj-'+i, scanPosition: { x:i*2,y:0,z:0 },
    })))
    for(const n of graph.nodes) {
      n.thingId = n.id
      n.reviewRequired = false
    }
    graph.annotations.push({id:'label',kind:'label',nodeId:graph.nodes[0].id,title:'Workstation',offset:{x:0,y:.3,z:0},
      revision:1,position:graph.nodes[0].position,stale:false,frameVersion:graph.nodes[0].frameVersion})
    await page.route(/\/worlds\/default(\?.*)?$/,route=>route.fulfill({json:world}))
    await page.route(/\/worlds\/default\/scene-graph(\?.*)?$/,route=>route.fulfill({json:graph}))
    const requests:string[][]=[]
    await page.exposeFunction('captureRequest',(features:string[])=>requests.push(features))
    await page.addInitScript(()=>{
      Object.defineProperty(navigator,'xr',{value:{
        isSessionSupported: async () => true,
        requestSession: async (_mode:string, options:XRSessionInit) => {
          await (window as unknown as {captureRequest:(features?:string[])=>Promise<void>}).captureRequest(options.requiredFeatures)
          throw new Error('No device')
        },
      }})
    })
    const open = async(token:string)=>{
      await page.goto('/viewer.html?world=default&mock=editor&token='+token)
      await expect(page.locator('#toolbar-scan-count')).toHaveText('1', {timeout:30_000})
      await openAuthoring(page)
      await page.click('#sa-ar-tools > summary')
    }
    await open('viewer-token')
    await expect(page.locator('#sa-vps')).toBeDisabled()
    await expect(page.locator('#sa-ar')).toBeEnabled()
    await page.click('#sa-ar')
    await expect.poll(()=>requests).toEqual([['hit-test']])
    graph.nodes.pop()
    await open('owner-token')
    await expect(page.locator('#sa-ar')).toBeDisabled()
    await expect(page.locator('#sa-vps-disclosure')).toContainText('two camera photos')
    await expect(page.locator('#sa-vps')).toBeEnabled()
    expect(requests).toEqual([['hit-test']])
    await page.click('#sa-vps')
    await expect(page.locator('#sa-message')).toContainText('raw camera access')
    expect(requests).toEqual([['hit-test'],['camera-access']])
  })
  test('source frames use only the scan session and verified pixels, then clear on selection', async ({ page }) => {
    const world = worldFixture(await mockPlace(page, LINKS), LINKS) as unknown as WorldProject
    world.scans[0].sessionId = 'sess-fixture'
    await page.route(/\/worlds\/default(\?.*)?$/, route => route.fulfill({ json: world }))
    const data = await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 160
      canvas.height = 120
      return canvas.toDataURL('image/jpeg').split(',')[1]
    })
    const jpeg = Buffer.from(data, 'base64')
    const imageSha256 = createHash('sha256').update(jpeg).digest('hex')
    const graph = buildSceneGraph(world, ['desk', 'screen'].map((label, i) => ({
      scanId: SCAN_ID, label, objectId: 'frame-' + i, scanPosition: { x: i, y: 0, z: 0 },
    })))
    const observation = graph.nodes[0].observations[0]
    Object.assign(observation, {
      sessionId: 'sess-untrusted',
      sourceView: { file: 'kf-00001.jpg', imageSha256, bboxPx: [40, 40, 99, 89], sessionId: 'sess-untrusted' },
    })
    await page.route(/\/worlds\/default\/scene-graph(\?.*)?$/, route => route.fulfill({ json: graph }))
    const paths: string[] = []
    await page.route('**/sessions/*/keyframes/*', route => {
      expect(route.request().headers().referer).toBeUndefined()
      paths.push(new URL(route.request().url()).pathname)
      return route.fulfill({ body: paths.length === 1 ? Buffer.concat([jpeg, Buffer.from('altered')]) : jpeg, contentType: 'image/jpeg' })
    })
    await openEditor(page)
    await openAuthoring(page)
    await page.getByText('Source observations', { exact: true }).click()
    expect(paths).toEqual([])
    const canvas = page.locator('#sa-evidence canvas')
    await page.getByText('Show frame #1').click()
    await expect(page.locator('#sa-evidence')).toContainText('could not be verified')
    await expect(canvas).toHaveCount(0)
    await page.getByText('Hide frame').click()
    await page.getByText('Show frame #1').click()
    await expect(canvas).toBeVisible()
    expect(paths).toEqual(Array(2).fill('/sessions/sess-fixture/keyframes/kf-00001.jpg'))
    expect(await canvas.evaluate(el => Array.from((el as HTMLCanvasElement).getContext('2d')!.getImageData(100, 65, 1, 1).data)))
      .toEqual([255, 207, 129, 255])
    await page.selectOption('#sa-object', graph.nodes[1].id)
    await expect(canvas).toHaveCount(0)
  })
  test('provisional AR fit reproduces both landmarks in tracking space and rejects a height or distance mismatch', () => {
    const a = { x: 3, y: 4, z: 7 },
      b = { x: 5, y: 4.2, z: 7 }
    const x = { x: 1, y: 1, z: -2 },
      y = { x: 1, y: 1.2, z: -4 }
    const m = provisionalSceneToTracking(a, b, x, y)!.elements
    for (const [point, hit] of [
      [a, x],
      [b, y],
    ] as const) {
      expect(m[0] * point.x + m[8] * point.z + m[12]).toBeCloseTo(hit.x)
      expect(point.y + m[13]).toBeCloseTo(hit.y)
      expect(m[2] * point.x + m[10] * point.z + m[14]).toBeCloseTo(hit.z)
    }
    expect(provisionalSceneToTracking(a, b, x, { ...y, z: -6 })).toBeNull()
    expect(provisionalSceneToTracking(a, b, x, { ...y, y: 2.3 })).toBeNull()
    expect(provisionalSceneToTracking(a, a, x, x)).toBeNull()
  })

  test('identity, state, links and a preview stay anchored to a selected object and stale saves stop', async ({
    page,
  }) => {
    const fixture = await mockPlace(page, LINKS)
    const world = worldFixture(fixture, LINKS) as unknown as WorldProject
    const tags = ['monitor', 'keyboard', 'display'].map((label, i) => ({
      label,
      scanId: SCAN_ID,
      objectId: 'candidate-' + i,
      derivedBy: 'grounded-sam2',
      scanPosition: { x: 0.25 + i * 0.1, y: 0.25 - i * 0.15, z: 0 },
      confidence: 0.8,
    }))
    const graph = () => buildSceneGraph(world, tags)
    const ids = tags.map((t) => graph().nodes.find((n) => n.label === t.label)!.id)
    const writes: string[] = []
    let refuse = false
    let notify: (() => void) | undefined
    await page.routeWebSocket('**/events*', (socket) => {
      notify = () =>
        socket.send(JSON.stringify({ type: 'scene-graph-changed', worldId: WORLD_ID, revision: graph().revision }))
    })
    await page.route(/\/worlds\/default\/scene-graph(\?.*)?$/, async (route) => {
      if (route.request().method() === 'POST') {
        const patch = route.request().postDataJSON()
        writes.push(patch.op)
        if (refuse) return route.fulfill({ status: 409, json: { error: 'Stale' } })
        world.sceneGraph = editSceneGraph(graph(), world.sceneGraph, patch, STAMP)
      }
      return route.fulfill({ json: graph() })
    })
    await openEditor(page)
    await openAuthoring(page)
    await expect(page.locator('#sa-object option')).toHaveCount(3)
    await page.selectOption('#sa-object', ids[0])
    await page.click('#sa-focus')
    const pin = page.locator('.sa-marker[title$=" monitor"]')
    await expect(pin).toBeVisible()
    await pin.click()
    await expect(page.locator('#sa-request')).toBeHidden()
    await page.click('#sa-confirm')
    await expect(page.locator('#sa-status')).toHaveText('Confirmed')
    await page.fill('#sa-request', 'Show a dashboard above this chair')
    await page.click('#sa-preview')
    await expect(page.locator('#sa-message')).toContainText('does not match')
    await page.fill('#sa-request', 'Put a floating dashboard above this monitor')
    await page.click('#sa-preview')
    await expect(page.locator('#sa-layer .sa-preview')).toBeVisible()
    expect(writes).toEqual(['confirm'])
    await page.click('#sa-save')
    await expect(page.locator('#sa-layer .sa-display')).toHaveCount(1)
    await expect(page.locator('#sa-layer .sa-preview')).toHaveCount(0)
    await page.getByText('State & history', { exact: true }).click()
    await page.fill('#sa-key', 'Power')
    await page.fill('#sa-value', 'Off')
    await page.click('#sa-state button')
    await expect(page.locator('.sa-display')).toContainText('Power · Off')
    // Another device records the new state. The overlay follows it without a page refresh.
    const current = graph()
    world.sceneGraph = editSceneGraph(
      current,
      world.sceneGraph,
      {
        op: 'state',
        id: ids[0],
        key: 'Power',
        value: 'On',
        expectedVersion: current.version,
        expectedRevision: current.revision,
      },
      STAMP,
    )
    await expect.poll(() => !!notify).toBe(true)
    notify!()
    await expect(page.locator('.sa-display')).toContainText('Power · On')
    await page.selectOption('#sa-object', ids[1])
    await page.click('#sa-confirm')
    await expect(page.locator('#sa-status')).toHaveText('Confirmed')
    await page.getByText('Parts & relationships', { exact: true }).click()
    await page.selectOption('#sa-relation', 'connected-to')
    await page.fill('#sa-proof', 'Inspected the cable')
    await page.click('#sa-link button')
    await expect(page.locator('#sa-relations')).toContainText('Inspected the cable')
    await page.selectOption('#sa-object', ids[2])
    await page.selectOption('#sa-identity', ids[0])
    await page.click('#sa-confirm')
    await expect(page.locator('#sa-object option')).toHaveCount(2)
    await expect(page.locator('#sa-object')).toHaveValue(ids[0])
    expect(writes).toEqual(['confirm', 'annotate', 'state', 'confirm', 'relate', 'confirm'])
    expect(graph().nodes.find((n) => n.id === ids[0])?.observations).toHaveLength(2)
    const previous = await page.locator('.sa-display').evaluate((el) => el.getAttribute('style'))
    for (const tag of tags) tag.scanPosition.x += 0.12
    await page.click('#sa-reload')
    await expect.poll(() => page.locator('.sa-display').evaluate((el) => el.getAttribute('style'))).not.toBe(previous)
    await expect(page.locator('#sa-relations')).toContainText('needs review')
    await expect(page.locator('.sa-display')).not.toContainText('Power ·')
    refuse = true
    await page.fill('#sa-request', 'Add a label "Monitor"')
    await page.click('#sa-preview')
    await page.click('#sa-save')
    await expect(page.locator('#sa-message')).toContainText('Scene changed')
    await expect(page.locator('#sa-save')).toBeDisabled()
    await expect(page.locator('.sa-display')).toHaveCount(0)
    page.once('dialog', (dialog) => dialog.accept())
    await page.click('#sa-reload')
    await expect(page.locator('#sa-request')).toBeEnabled()
    await page.click('#sa-saved button')
    await expect(page.locator('#sa-message')).toContainText('Scene changed')
  })
})
