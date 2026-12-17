/**
 * The Spatial Editor's Room map, Details section and objects added by hand, on a mocked Place (WP-3 of the 0.2.2 test
 * release: core scanning and tagging of a schematic map).
 *
 * The scan's GLB is built here in the shape the scanner's export and the Unity app write (src/world/types.ts, "Scene
 * structure"; the build brief's wire conventions): a `scene-planes` group of `xr_plane` nodes (floor, two walls, a door)
 * with their outlines in the scan frame and no `label`, and a `detections` group of three boxes with facts, sources
 * and, for the Space Setup sofa, a measured `obb`. A second variant has no planes, and its walls come from a floor-plan
 * file the floor-plan job drew from room planes (`tool: 'scene-planes'`). Others add what a test needs (SceneOptions):
 * the point cloud, the near walls and the ceiling of a Space Setup room, a stool in the optimized GLB's shape, and tags
 * placed with the scanner's Tag control. Every server route is answered here: the world, the patch log (which keeps
 * each posted body, as the server does, and answers with the world, or fails or waits when a test asks), the floor-plan
 * files, and `POST /infer` in describe mode.
 *
 * What runs for real: the editor's load, replay, map, Details form (with Fill with AI from the scanner's crop and from a
 * render of what was scanned around the object), Add tools and saves, in Chromium. What does not: the server's handling
 * of the new patch fields and of describe mode (WP-1's), which this spec answers with canned replies.
 *
 * Run against a Vite server started from this checkout (no Scan server is needed):
 *   VITE_URL=https://localhost:5184 npx playwright test --project=chromium-mock mock-editor-map --workers=1
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { closeView, openEditorTab, openScanPanel, openView, renamePicked, unfold } from './support/editor-page'

const WORLD_ID = 'world-map'
const SCAN_ID = 'map-scan'
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const GEO = { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }
const STAMP = '2026-11-28T10:00:00.000Z'
const LAMP = `${SCAN_ID}:lamp_002:lod`
const SOFA = `${SCAN_ID}:sofa_001:lod`
const CHAIR = `${SCAN_ID}:chair_003:lod`
const STOOL = `${SCAN_ID}:stool_004:lod`
const MUG = `${SCAN_ID}:mug_005:lod`
/** A second scan of the Place, with no room planes: a phone scan whose floor plan the floor-plan job drew. */
const PLAN_SCAN_ID = 'plan-scan'
/** A 1 x 1 PNG: the crop the scanner keeps with a detection. */
const THUMBNAIL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

interface NodeSpec {
  name: string
  translation?: [number, number, number]
  scale?: [number, number, number]
  positions?: number[]
  indices?: number[]
  /** The primitive's glTF mode: 0 draws points (a point cloud); triangles otherwise. */
  mode?: number
  material?: number
  extras?: Record<string, unknown>
  children?: NodeSpec[]
}

/** A binary glTF of these nodes: meshes of positions and indices, extras on the nodes, `sceneExtras` on the scene. */
function buildGlb(roots: NodeSpec[], sceneExtras: Record<string, unknown>): Buffer {
  const nodes: Array<Record<string, unknown>> = []
  const meshes: unknown[] = []
  const accessors: unknown[] = []
  const bufferViews: unknown[] = []
  const chunks: Buffer[] = []
  let offset = 0
  const view = (data: Buffer, target: number): number => {
    const pad = (4 - (offset % 4)) % 4
    if (pad) { chunks.push(Buffer.alloc(pad)); offset += pad }
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: data.length, target })
    chunks.push(data)
    offset += data.length
    return bufferViews.length - 1
  }
  const add = (spec: NodeSpec): number => {
    const node: Record<string, unknown> = { name: spec.name }
    if (spec.translation) node['translation'] = spec.translation
    if (spec.scale) node['scale'] = spec.scale
    if (spec.extras) node['extras'] = spec.extras
    if (spec.positions) {
      const min = [Infinity, Infinity, Infinity]
      const max = [-Infinity, -Infinity, -Infinity]
      for (let i = 0; i < spec.positions.length; i++) {
        min[i % 3] = Math.min(min[i % 3]!, spec.positions[i]!)
        max[i % 3] = Math.max(max[i % 3]!, spec.positions[i]!)
      }
      accessors.push({ bufferView: view(Buffer.from(new Float32Array(spec.positions).buffer), 34962), componentType: 5126, count: spec.positions.length / 3, type: 'VEC3', min, max })
      const primitive: Record<string, unknown> = { attributes: { POSITION: accessors.length - 1 }, material: spec.material ?? 0 }
      if (spec.mode !== undefined) primitive['mode'] = spec.mode
      if (spec.indices) {
        accessors.push({ bufferView: view(Buffer.from(new Uint16Array(spec.indices).buffer), 34963), componentType: 5123, count: spec.indices.length, type: 'SCALAR' })
        primitive['indices'] = accessors.length - 1
      }
      meshes.push({ primitives: [primitive] })
      node['mesh'] = meshes.length - 1
    }
    const index = nodes.length
    nodes.push(node)
    if (spec.children?.length) node['children'] = spec.children.map(add)
    return index
  }
  const sceneNodes = roots.map(add)
  const pad = (4 - (offset % 4)) % 4
  if (pad) { chunks.push(Buffer.alloc(pad)); offset += pad }
  const bin = Buffer.concat(chunks)
  let json = Buffer.from(JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: sceneNodes, extras: sceneExtras }],
    nodes,
    meshes,
    materials: [
      { doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [0.6, 0.7, 0.75, 1] } },
      { doubleSided: true, alphaMode: 'BLEND', pbrMetallicRoughness: { baseColorFactor: [0.5, 0.6, 0.7, 0.25] } },
    ],
    accessors,
    bufferViews,
    buffers: [{ byteLength: bin.length }],
  }))
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)])
  const header = Buffer.alloc(12)
  header.write('glTF', 0)
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8)
  const jsonHeader = Buffer.alloc(8)
  jsonHeader.writeUInt32LE(json.length, 0)
  jsonHeader.write('JSON', 4)
  const binHeader = Buffer.alloc(8)
  binHeader.writeUInt32LE(bin.length, 0)
  binHeader.write('BIN\0', 4)
  return Buffer.concat([header, jsonHeader, json, binHeader, bin])
}

/** A quad's two triangles. */
const QUAD = [0, 1, 2, 0, 2, 3]

/** A plane node of the room: its outline is its mesh, in the scan frame (identity transform). */
function plane(name: string, label: string, orientation: 'horizontal' | 'vertical', outline: number[][]): NodeSpec {
  return {
    name,
    positions: outline.flat(),
    indices: QUAD,
    material: 1,
    extras: { type: 'xr_plane', planeId: name, semanticLabel: label, rawSemanticLabel: label.toUpperCase(), orientation, outline, areaM2: 1, source: 'webxr' },
  }
}

/** A box of size (sx, sy, sz) about the origin: 8 corners, 12 triangles. */
function box(sx: number, sy: number, sz: number): { positions: number[]; indices: number[] } {
  const positions: number[] = []
  for (const x of [-sx / 2, sx / 2]) for (const y of [-sy / 2, sy / 2]) for (const z of [-sz / 2, sz / 2]) positions.push(x, y, z)
  const indices = [0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3]
  return { positions, indices }
}

/** The tags placed with the scanner's Tag control: node name, label, where. */
const SCANNER_TAGS: Array<[string, string, [number, number, number]]> = [['mug_005', 'mug', [3.3, 0.8, -2.4]], ['keys_006', 'keys', [0.4, 0.75, -0.4]]]

/** What a test's scan holds beside the three detections. */
interface SceneOptions {
  /** The room planes of a Quest or WebXR scan: floor, two walls and a door. False: a phone scan without them. Default on. */
  planes?: boolean
  /** A Quest Space Setup room: the two walls nearest the editor's camera and the ceiling too, all see-through. */
  spaceSetup?: boolean
  /** The scan's point cloud, over the floor. */
  points?: boolean
  /** A stool in the optimized GLB's shape: a labelled node holding the box the optimize pass hoisted, at its scale. */
  stool?: boolean
  /** Two tags placed with the scanner's Tag control (origin 'user', placement 'manual'): a mug and the keys. */
  tags?: boolean
}

/** The scan: with its room planes (a Quest or WebXR scan), or without (a phone scan whose walls come from its floor plan). */
function sceneGlb(options: SceneOptions = {}): Buffer {
  const { planes: withPlanes = true, spaceSetup = false, points = false, stool = false, tags = false } = options
  const sofaBox = box(2, 0.8, 0.9)
  const lampBox = box(0.4, 1.2, 0.4)
  const chairBox = box(0.5, 0.9, 0.5)
  const planes: NodeSpec[] = withPlanes
    ? [{
      name: 'scene-planes',
      children: [
        plane('plane-floor-1', 'floor', 'horizontal', [[0, 0, 0], [4, 0, 0], [4, 0, -3], [0, 0, -3]]),
        plane('plane-wall-1', 'wall', 'vertical', [[0, 0, -3], [4, 0, -3], [4, 2.5, -3], [0, 2.5, -3]]),
        plane('plane-wall-2', 'wall', 'vertical', [[0, 0, 0], [0, 0, -3], [0, 2.5, -3], [0, 2.5, 0]]),
        plane('plane-door-1', 'door', 'vertical', [[1, 0, 0], [1.9, 0, 0], [1.9, 2, 0], [1, 2, 0]]),
        ...(spaceSetup
          ? [
            plane('plane-wall-3', 'wall', 'vertical', [[4, 0, 0], [0, 0, 0], [0, 2.5, 0], [4, 2.5, 0]]),
            plane('plane-wall-4', 'wall', 'vertical', [[4, 0, -3], [4, 0, 0], [4, 2.5, 0], [4, 2.5, -3]]),
            // Its faces look down, into the room, as the runtime's normal does.
            plane('plane-ceiling-1', 'ceiling', 'horizontal', [[0, 2.5, 0], [0, 2.5, -3], [4, 2.5, -3], [4, 2.5, 0]]),
          ]
          : []),
      ],
    }]
    : []
  const cloud: number[] = []
  for (let x = 0.1; x < 4; x += 0.2) for (let z = -0.1; z > -3; z -= 0.2) cloud.push(x, 0.01, z)
  const pointCloud: NodeSpec[] = points ? [{ name: 'point-cloud', positions: cloud, mode: 0 }] : []
  const extraDetections: NodeSpec[] = [
    ...(stool
      ? [{
        name: 'stool_004', translation: [0.6, 0.25, -2.6] as [number, number, number],
        extras: {
          objectId: 'stool_004', objectType: 'detection', label: 'stool', tag: 'stool', confidence: 0.7, worldPos: { x: 0.6, y: 0.25, z: -2.6 },
          dimensionsEstimated: true, dimensionsBasis: 'placeholder', placeholder: true, reviewedByUser: false,
        },
        // The optimize pass quantized the box: it moved into a child of its own, with the dequantization scale.
        children: [{ name: 'stool_004_quantized', scale: [0.2, 0.25, 0.2] as [number, number, number], ...box(2, 2, 2) }],
      }]
      : []),
    ...(tags ? SCANNER_TAGS : []).map(([name, label, at]) => ({
      name, translation: at, ...box(0.1, 0.1, 0.1),
      extras: {
        objectId: name, objectType: 'detection', label, tag: label, origin: 'user', labelSource: 'user', placement: 'manual',
        worldPos: { x: at[0], y: at[1], z: at[2] },
        dimensionsEstimated: true, dimensionsBasis: 'placeholder', placeholder: true, reviewedByUser: true,
      },
    })),
  ]
  return buildGlb([{
    name: 'Floor_Ground',
    children: [{
      name: 'Room_Unknown',
      children: [
        ...pointCloud,
        ...planes,
        {
          name: 'detections',
          children: [
            ...extraDetections,
            {
              name: 'sofa_001', translation: [2, 0.4, -2.2], ...sofaBox,
              extras: {
                objectId: 'sofa_001', objectType: 'detection', label: 'sofa', tag: 'sofa', origin: 'scene', labelSource: 'scene',
                placement: 'scene-volume', sceneObjectId: 'volume-1', worldPos: { x: 2, y: 0.4, z: -2.2 },
                obb: { center: { x: 2, y: 0.4, z: -2.2 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, size: { x: 2, y: 0.8, z: 0.9 }, basis: 'scene-volume' },
                facts: { lengthMm: 2000, widthMm: 900, heightMm: 800, category: 'furniture' },
                factSources: { lengthMm: 'measured', widthMm: 'measured', heightMm: 'measured', category: 'measured' },
                dimensionsEstimated: false, dimensionsBasis: 'scene-volume', placeholder: false, reviewedByUser: false,
              },
            },
            {
              name: 'lamp_002', translation: [3.5, 0.6, -0.6], ...lampBox,
              extras: {
                objectId: 'lamp_002', objectType: 'detection', label: 'lamp', tag: 'lamp', confidence: 0.82,
                description: 'black floor lamp', thumbnailDataUrl: THUMBNAIL, worldPos: { x: 3.5, y: 0.6, z: -0.6 },
                facts: { colors: ['black'], massG: 2500, materials: ['metal'] },
                factSources: { colors: 'vision', massG: 'vision', materials: 'vision' },
                dimensionsEstimated: true, dimensionsBasis: 'placeholder', placeholder: true, reviewedByUser: false,
              },
            },
            {
              name: 'chair_003', translation: [1, 0.45, -1.2], ...chairBox,
              extras: {
                objectId: 'chair_003', objectType: 'detection', label: 'chair', tag: 'chair', confidence: 0.9,
                description: 'wooden chair', worldPos: { x: 1, y: 0.45, z: -1.2 },
                dimensionsEstimated: true, dimensionsBasis: 'placeholder', placeholder: true, reviewedByUser: false,
              },
            },
          ],
        },
      ],
    }],
  }], { generator: 'ci-spatial', version: '2.0', floorY: 0, detectionCount: 3 + extraDetections.length })
}

interface MockState {
  patches: Array<Record<string, unknown>>
  posted: Array<Record<string, unknown>>
  infer: string[]
  /** Patch posts still to fail with a 500 (a server that is down for a moment). They are not kept. */
  failNext?: number
  /** While set, a patch post is answered only once it resolves (a slow server). */
  hold?: Promise<void> | null
  /** How many patch posts have waited on `hold`. */
  held?: number
  /** More of the Place: a second scan, and the Things the matcher made. */
  scans?: Array<Record<string, unknown>>
  things?: unknown[]
  thingObservations?: unknown[]
}

const newState = (extra: Partial<MockState> = {}): MockState => ({ patches: [], posted: [], infer: [], ...extra })

function worldFixture(state: MockState): Record<string, unknown> {
  return {
    worldId: WORLD_ID,
    name: 'Map Place',
    shareSlug: 'default',
    projectId: null,
    originGeoPose: GEO,
    localFrame: { type: 'ENU_Y_UP', origin: GEO, units: 'meters', axes: { x: 'east', y: 'up', z: 'north' } },
    scans: [{
      scanId: SCAN_ID, projectId: null, sessionId: null, filename: 'map-scan.glb', name: 'Living room', glbUrl: '/scans/map-scan.glb',
      geoPose: GEO, localToWorld: IDENTITY, accuracyM: null, geoDistanceM: null, capturedAt: STAMP, pointCount: null,
      detectionCount: 3, layerIndex: [], status: 'ready',
    }, ...(state.scans ?? [])],
    things: state.things ?? [],
    thingObservations: state.thingObservations ?? [],
    members: [],
    comments: [],
    jobs: [],
    editPatches: state.patches,
    createdAt: STAMP,
    updatedAt: STAMP,
  }
}

const DESCRIBE_REPLY = [{
  label: 'lamp', bbox: [0, 0, 1, 1], confidence: 0.8, description: 'Tall black floor lamp with a fabric shade',
  attributes: { name: 'Black floor lamp', brand: 'Ikea', colors: ['black', 'white'], materials: 'steel and fabric', mass: '3 kg', dimensions: '30 x 30 x 150 cm' },
}]

const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function mockPlace(page: Page, state: MockState = newState(), scene: SceneOptions = {}): Promise<MockState> {
  const glb = sceneGlb(scene)
  await page.route(/\/projects(\?.*)?$/, (route) => json(route, []))
  await page.route(/\/project-locations(\?.*)?$/, (route) => json(route, []))
  await page.route(/\/authenticate\//, (route) => route.fulfill({ status: 404, contentType: 'text/plain', body: '404 Not Found' }))
  await page.route(/\/sessions\//, (route) => route.fulfill({ status: 404, contentType: 'text/plain', body: '404 Not Found' }))
  // The route registered last answers first, so the catch-all goes first.
  await page.route(/\/scans\//, (route) => json(route, { error: 'Artifact not found' }, 404))
  await page.route(/\/scans\/map-scan\.glb(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: 'model/gltf-binary', body: glb }))
  await page.route(/\/worlds\/default\/share(\?.*)?$/, (route) => json(route, { worldId: WORLD_ID, shareSlug: 'default', links: {} }))
  await page.route(/\/worlds\/default\/jobs(\?.*)?$/, (route) => json(route, []))
  await page.route(/\/worlds\/default\/comments(\?.*)?$/, (route) => json(route, []))
  await page.route(/\/worlds\/default\/patches(\?.*)?$/, async (route) => {
    if (route.request().method() !== 'POST') return json(route, state.patches)
    const body = route.request().postDataJSON() as Record<string, unknown>
    if (state.hold) {
      state.held = (state.held ?? 0) + 1
      await state.hold
    }
    if ((state.failNext ?? 0) > 0) {
      state.failNext! -= 1
      return json(route, { error: 'The world store is not available' }, 500)
    }
    state.posted.push(body)
    const patch = { ...body, patchId: `patch-${state.patches.length + 1}`, worldId: WORLD_ID, createdAt: new Date().toISOString() }
    state.patches.push(patch)
    return json(route, { ok: true, patch, world: worldFixture(state) })
  })
  await page.route(/\/worlds\/default(\?.*)?$/, (route) => json(route, worldFixture(state)))
  await page.route(/\/infer(\?.*)?$/, (route) => {
    state.infer.push(route.request().postDataBuffer()?.toString('latin1') ?? '')
    return json(route, DESCRIBE_REPLY)
  })
  return state
}

/**
 * The floor-plan job's files for one scan (by its file's base name), drawn from room planes: three walls, the room and
 * a door. Returns the URLs the editor asked for.
 */
async function mockFloorPlan(page: Page, base: string): Promise<string[]> {
  const asked: string[] = []
  const manifest = {
    schemaVersion: 1, tool: 'scene-planes', status: 'ok', createdAt: STAMP, planPath: `${base}.floor-plan.json`,
    svgPath: `${base}.floor-plan.svg`, areaM2: 12, wallCount: 3, roomCount: 1, ceilingHeightM: 2.5, units: 'm', frame: 'scan',
    params: {},
  }
  const plan = {
    schemaVersion: 1, tool: 'scene-planes', units: 'm', frame: 'scan', upAxis: 'y', floorZ: 0,
    walls: [{ x1: 0, y1: 0, x2: 4, y2: 0, lengthM: 4 }, { x1: 4, y1: 0, x2: 4, y2: 3, lengthM: 3 }, { x1: 0, y1: 3, x2: 4, y2: 3, lengthM: 4 }],
    rooms: [{ polygon: [[0, 0], [4, 0], [4, 3], [0, 3]], areaM2: 12, method: 'scene-planes' }],
    openings: [{ x1: 1, y1: 0, x2: 1.9, y2: 0, kind: 'door' }],
  }
  const escaped = base.replace(/[.-]/g, '\\$&')
  await page.route(new RegExp(`/scans/${escaped}\\.floor-plan\\.manifest\\.json(\\?.*)?$`), (route) => {
    asked.push(route.request().url())
    return json(route, manifest)
  })
  await page.route(new RegExp(`/scans/${escaped}\\.floor-plan\\.json(\\?.*)?$`), (route) => {
    asked.push(route.request().url())
    return json(route, plan)
  })
  return asked
}

/** A second scan of the Place, ten metres along x: a phone scan with no room planes (its GLB and its world entry). */
async function mockPlanScan(page: Page, state: MockState): Promise<void> {
  const glb = sceneGlb({ planes: false })
  state.scans = [{
    scanId: PLAN_SCAN_ID, projectId: null, sessionId: null, filename: `${PLAN_SCAN_ID}.glb`, name: 'Kitchen', glbUrl: `/scans/${PLAN_SCAN_ID}.glb`,
    geoPose: GEO, localToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1], accuracyM: null, geoDistanceM: null,
    capturedAt: '2026-11-27T10:00:00.000Z', pointCount: null, detectionCount: 3, layerIndex: [], status: 'ready',
  }]
  await page.route(new RegExp(`/scans/${PLAN_SCAN_ID}\\.glb(\\?.*)?$`), (route) => route.fulfill({ status: 200, contentType: 'model/gltf-binary', body: glb }))
}

type Hooks = {
  __editorTest: {
    selectObject: (scanId: string, objectId: string) => boolean
    objectState: (scanId: string, objectId: string) => Record<string, unknown> | null
    mapSummary: () => { floors: string[]; walls: number; openings: string[]; raised: number; objects: Array<{ id: string; label: string; origin: string; footprint: boolean; measured: boolean; factsLine: string }>; notes: string[] } | null
    mapPixelOf: (scanId: string, objectId: string) => { x: number; y: number } | null
    mapPixelOfPoint: (u: number, v: number) => { x: number; y: number } | null
    viewPixelOf: (scanId: string, x: number, y: number, z: number) => { x: number; y: number } | null
    worldTransform: () => { position: [number, number, number]; scale: [number, number, number] } | null
    nudgeAndSave: (dx: number, dy: number, dz: number) => Promise<boolean>
  }
}

const worldTransform = (page: Page) => page.evaluate(() => (window as unknown as Hooks).__editorTest.worldTransform())

const objectState = (page: Page, id: string, scan = SCAN_ID) => page.evaluate(([scanId, objectId]) => (window as unknown as Hooks).__editorTest.objectState(scanId!, objectId!), [scan, id])
const mapSummary = (page: Page) => page.evaluate(() => (window as unknown as Hooks).__editorTest.mapSummary())
const selectObject = (page: Page, id: string, scan = SCAN_ID) => page.evaluate(([scanId, objectId]) => (window as unknown as Hooks).__editorTest.selectObject(scanId!, objectId!), [scan, id])

/** A patch as the server stored it, before this release (no LOD ids yet) or since. */
const storedPatch = (n: number, body: Record<string, unknown>): Record<string, unknown> => ({
  patchId: `stored-${n}`, worldId: WORLD_ID, scope: 'object', scanId: SCAN_ID, createdAt: `2026-11-2${n}T09:00:00.000Z`, ...body,
})

async function openEditor(page: Page): Promise<void> {
  await page.goto('/viewer.html?world=default&mock=editor')
  await page.locator('#viewer-canvas').waitFor({ state: 'visible', timeout: 30_000 })
  await expect.poll(() => objectState(page, SOFA), { timeout: 30_000 }).not.toBeNull()
}

async function openMap(page: Page): Promise<void> {
  await page.click('#btn-schematic-map')
  await expect(page.locator('#schematic-map-panel')).toBeVisible()
  await expect.poll(async () => (await mapSummary(page))?.objects.length ?? 0).toBeGreaterThan(0)
}

test.describe('Room map, details and objects added by hand', () => {
  // The service worker would answer the page's POSTs itself, out of reach of page.route.
  test.use({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(120_000)

  test('collapsed drawer tabs leave the space controls clear on tablets', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 })
    await mockPlace(page, newState(), { points: true })
    await openEditor(page)
    for (const side of ['sidebar', 'details']) {
      const tab = page.locator('#' + side + '-reopen-tab')
      if (!(await tab.isVisible())) await page.locator('#' + side + '-collapse-btn').click()
      await expect(tab).toBeVisible()
    }
    const left = await page.locator('#sidebar-reopen-tab').boundingBox()
    const right = await page.locator('#details-reopen-tab').boundingBox()
    const controls = page.locator('#space-views :is(button, a, select):visible')
    expect(await controls.count()).toBeGreaterThan(2)
    for (const control of await controls.all()) {
      const rect = await control.boundingBox()
      expect(rect!.x).toBeGreaterThanOrEqual(left!.x + left!.width)
      expect(rect!.x + rect!.width).toBeLessThanOrEqual(right!.x)
    }
  })

  test('the map draws the room planes and every object, the layers file the planes, and a click selects', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const state = await mockPlace(page, newState(), { points: true })
    await openEditor(page)

    // The planes are the Planes layer; nothing about them reads as a detection.
    await openView(page)
    await expect(page.locator('#layer-list .layer-item[data-layer="floor"] .layer-meta')).toContainText('4 objects')
    await closeView(page)

    await openMap(page)
    const summary = await mapSummary(page)
    expect(summary?.floors).toEqual(['planes'])
    expect(summary?.walls).toBe(2)
    expect(summary?.openings).toEqual(['door'])
    expect(summary?.notes).toEqual([])
    const objects = new Map(summary!.objects.map((object) => [object.id, object]))
    expect([...objects.keys()].sort()).toEqual([CHAIR, LAMP, SOFA].sort())
    expect(objects.get(SOFA)).toMatchObject({ origin: 'scene', footprint: true, measured: true, factsLine: '2 × 0.9 × 0.8 m' })
    expect(objects.get(LAMP)).toMatchObject({ origin: 'vision', footprint: false, factsLine: '2.5 kg · black · metal' })
    const svg = page.locator('#schematic-map-canvas svg')
    await expect(svg.locator('.map-wall')).toHaveCount(2)
    await expect(svg.locator('.map-object')).toHaveCount(3)
    await expect(svg.locator('.map-label', { hasText: 'sofa' })).toHaveCount(1)
    await expect(page.locator('#schematic-map-status')).toContainText('3 objects on Living room')

    // A click on the lamp's marker selects it, the selection a pick makes: the right panel says what it is and the map rings it.
    const at = await page.evaluate(([scanId, id]) => (window as unknown as Hooks).__editorTest.mapPixelOf(scanId!, id!), [SCAN_ID, LAMP])
    expect(at).not.toBeNull()
    await page.mouse.click(at!.x, at!.y)
    await expect(page.locator('#picked-title')).toHaveText('Lamp')
    await expect(page.locator('#picked-thing')).toBeVisible()
    await expect(svg.locator('.map-object.is-selected')).toHaveAttribute('data-object-id', LAMP)

    await page.locator('#schematic-map-panel').screenshot({ path: test.info().outputPath('room-map.png') })

    // A browser outline on this SVG group can grow to several metres on the plan.
    const sofa = svg.locator('.map-object[data-object-id="' + SOFA + '"]')
    await sofa.press('Enter')
    await expect(sofa).toBeFocused()
    await expect(sofa).toHaveClass(/is-selected/)
    await expect(sofa).toHaveCSS('outline-style', 'none')
    await expect(sofa.locator('.map-marker')).toHaveCSS('stroke-width', '4px')
    await expect(sofa.locator('.map-marker')).toHaveAttribute('vector-effect', 'non-scaling-stroke')

    // The chair has no crop of its own: Fill with AI sends a render of what was scanned around it (the point cloud), as
    // a JPEG.
    expect(await selectObject(page, CHAIR)).toBe(true)
    await unfold(page, '#picked-thing', ['thing-more'])
    await page.click('#details-fill-ai')
    await expect(page.locator('#details-status')).toContainText('from the vision model')
    expect(state.infer).toHaveLength(1)
    expect(state.infer[0]).toMatch(/name="image"; filename="object.jpg"\r\nContent-Type: image\/jpeg/)
    expect(state.infer[0]).toMatch(/name="label"\r\n\r\nchair\r\n/)
    expect(errors, errors.join('\n')).toEqual([])
  })

  test('a scan with no room planes takes its walls and room from the floor-plan job, and the section says how it was drawn', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await mockPlace(page, newState(), { planes: false })
    await mockFloorPlan(page, 'map-scan')
    await openEditor(page)

    await openScanPanel(page)
    await page.locator('#floor-plan-section summary').click()
    await expect(page.locator('#floor-plan-status')).toContainText('Drawn from the room planes the AR runtime reported', { timeout: 20_000 })
    await expect(page.locator('#floor-plan-stats')).toHaveText('3 walls · 1 room · area 12.0 m² · ceiling 2.50 m')

    // The section's own way to the map.
    await page.click('#btn-floor-plan-map')
    await expect(page.locator('#schematic-map-panel')).toBeVisible()
    await expect.poll(async () => (await mapSummary(page))?.walls ?? 0).toBe(3)
    const summary = (await mapSummary(page))!
    expect(summary.floors).toEqual(['plan'])
    expect(summary.openings).toEqual(['door'])
    expect(summary.notes.join(' ')).toContain('walls from the floor-plan job')
    expect(summary.objects).toHaveLength(3)
    await expect(page.locator('#schematic-map-notes')).toContainText('walls from the floor-plan job')
    expect(errors, errors.join('\n')).toEqual([])
  })

  test('details: badges, a save of only the changed facts, revert, a tag chip without the label, Fill with AI, delete and show', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const state = await mockPlace(page)
    await openEditor(page)
    expect(await page.evaluate(([scanId, id]) => (window as unknown as Hooks).__editorTest.selectObject(scanId!, id!), [SCAN_ID, LAMP])).toBe(true)
    await unfold(page, '#picked-thing')
    await expect(page.locator('#edit-details-section')).toBeVisible()

    // The scan's values, each with where it came from.
    await expect(page.locator('#details-input-mass')).toHaveValue('2.5')
    await expect(page.locator('#details-input-colors')).toHaveValue('black')
    await expect(page.locator('#details-input-description')).toHaveValue('black floor lamp')
    await expect(page.locator('[data-badge="mass"]')).toHaveText('AI')
    await expect(page.locator('[data-revert="mass"]')).toBeHidden()
    await page.locator('#edit-details-section').scrollIntoViewIfNeeded()
    await page.screenshot({ path: test.info().outputPath('details-page.png') })

    // Save posts one patch with only what changed, in canonical units.
    await page.fill('#details-input-mass', '3.2')
    await page.fill('#details-input-brand', 'Ikea')
    await page.click('#details-save')
    await expect.poll(() => state.posted.length).toBe(1)
    // Every body carries the revision of the log the editor drew (TAM-7): this mocked world gives no patch a revision, so 0.
    expect(state.posted[0]).toEqual({ scope: 'object', scanId: SCAN_ID, targetId: LAMP, facts: { brand: 'Ikea', massG: 3200 }, baseRevision: 0 })
    await expect(page.locator('#details-status')).toHaveText('Saved.')
    await expect(page.locator('[data-badge="mass"]')).toHaveText('you')
    expect((await objectState(page, LAMP))?.['factSources']).toMatchObject({ massG: 'user', brand: 'user', colors: 'vision' })

    // Revert posts a null, and the scan's value and badge come back.
    await page.click('[data-revert="mass"]')
    await expect.poll(() => state.posted.length).toBe(2)
    expect(state.posted[1]).toEqual({ scope: 'object', scanId: SCAN_ID, targetId: LAMP, facts: { massG: null }, baseRevision: 0 })
    await expect(page.locator('#details-input-mass')).toHaveValue('2.5')
    await expect(page.locator('[data-badge="mass"]')).toHaveText('AI')

    // A tag chip posts the category and nothing else: the label is no longer frozen by it.
    await page.click('.tag-chip[data-tag="light-fixture"]')
    await expect.poll(() => state.posted.length).toBe(3)
    expect(state.posted[2]).toEqual({ scope: 'object', scanId: SCAN_ID, targetId: LAMP, category: 'light-fixture', baseRevision: 0 })
    // A note, then a cleared note: an empty note is a clear.
    await page.click('#thing-add-note')
    await page.fill('#edit-notes', 'by the window')
    await page.click('#edit-save-notes')
    await expect.poll(() => state.posted.length).toBe(4)
    expect(state.posted[3]).toEqual({ scope: 'object', scanId: SCAN_ID, targetId: LAMP, notes: 'by the window', baseRevision: 0 })
    await page.click('#thing-add-note')
    await page.fill('#edit-notes', '')
    await page.click('#edit-save-notes')
    await expect.poll(() => state.posted.length).toBe(5)
    expect(state.posted[4]).toEqual({ scope: 'object', scanId: SCAN_ID, targetId: LAMP, notes: null, baseRevision: 0 })

    // Fill with AI: the crop goes to /infer in describe mode with the label, and only empty or AI rows are filled, for review.
    await page.click('#details-fill-ai')
    await expect(page.locator('#details-status')).toContainText('from the vision model. Check them, then Save.')
    expect(state.infer).toHaveLength(1)
    expect(state.infer[0]).toMatch(/name="mode"\r\n\r\ndescribe\r\n/)
    expect(state.infer[0]).toMatch(/name="label"\r\n\r\nlamp\r\n/)
    expect(state.infer[0]).toMatch(/name="image"; filename="object.jpg"/)
    await expect(page.locator('#details-input-name')).toHaveValue('Black floor lamp')
    await expect(page.locator('#details-input-name')).toHaveClass(/is-proposed/)
    // The brand is the person's (saved above): the model's answer does not replace it.
    await expect(page.locator('#details-input-brand')).toHaveValue('Ikea')
    expect(state.posted).toHaveLength(5)
    await page.locator('#edit-details-section').screenshot({ path: test.info().outputPath('details-filled.png') })
    await page.click('#details-save')
    await expect.poll(() => state.posted.length).toBe(6)
    const filled = state.posted[5]!
    expect(filled['targetId']).toBe(LAMP)
    expect(filled['description']).toBe('Tall black floor lamp with a fabric shade')
    expect(filled['facts']).toMatchObject({ name: 'Black floor lamp', colors: ['black', 'white'], materials: ['steel', 'fabric'], massG: 3000, lengthMm: 300, widthMm: 300, heightMm: 1500 })
    expect(filled['facts']).not.toHaveProperty('brand')
    expect(filled).not.toHaveProperty('label')

    // A name is saved by itself, at once.
    await renamePicked(page, 'reading lamp')
    await expect.poll(() => state.posted.length).toBe(7)
    expect(state.posted[6]).toEqual({ scope: 'object', scanId: SCAN_ID, targetId: LAMP, label: 'reading lamp', baseRevision: 0 })
    expect((await objectState(page, LAMP))?.['chip']).toBe('reading lamp 82%')
    await expect(page.locator('#picked-title')).toHaveText('Reading lamp')

    // Remove is a hide: the thing leaves the view and the map and Show it brings it back.
    await page.click('#thing-remove')
    await expect.poll(() => state.posted.length).toBe(8)
    expect(state.posted[7]).toEqual({ targetId: LAMP, scope: 'object', scanId: SCAN_ID, visible: false, baseRevision: 0 })
    expect((await objectState(page, LAMP))?.['hidden']).toBe(true)
    await openMap(page)
    expect((await mapSummary(page))?.objects.map((object) => object.id)).not.toContain(LAMP)
    const hiddenRow = page.locator('#hidden-objects-list .ed-row')
    await openEditorTab(page, 'things')
    await expect(hiddenRow).toContainText('Reading lamp')
    await hiddenRow.getByRole('button', { name: 'Show it' }).click()
    await expect.poll(() => state.posted.length).toBe(9)
    expect(state.posted[8]).toEqual({ scope: 'object', targetId: LAMP, scanId: SCAN_ID, visible: true, baseRevision: 0 })
    await expect.poll(async () => (await mapSummary(page))?.objects.map((object) => object.id)).toContain(LAMP)

    // A reload replays the log: the facts, the description, the tag and the cleared note land where the edits left them.
    await page.reload()
    await expect.poll(() => objectState(page, LAMP), { timeout: 30_000 }).not.toBeNull()
    const replayed = (await objectState(page, LAMP))!
    expect(replayed['label']).toBe('reading lamp')
    expect(replayed['labelSource']).toBe('user')
    expect(replayed['tag']).toBe('light-fixture')
    expect(replayed['notes']).toBeUndefined()
    expect(replayed['description']).toBe('Tall black floor lamp with a fabric shade')
    expect(replayed['facts']).toMatchObject({ brand: 'Ikea', massG: 3000, name: 'Black floor lamp' })
    expect(replayed['factSources']).toMatchObject({ brand: 'user', massG: 'user' })
    expect(replayed['hidden']).toBe(false)
    expect(errors, errors.join('\n')).toEqual([])
  })

  test('objects added by hand, on the map and in 3D: create patches, drawn again after a reload, in the lists', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    // A Space Setup room: every wall and the ceiling are see-through planes, and the editor's camera looks in from
    // outside, above the ceiling.
    const state = await mockPlace(page, newState(), { spaceSetup: true })
    await openEditor(page)
    await openMap(page)

    // On the map: Add, a click on the floor, a name.
    await page.click('#schematic-map-add')
    await expect(page.locator('#schematic-map-status')).toContainText('Click the floor where the new object is')
    const spot = await page.evaluate(() => (window as unknown as Hooks).__editorTest.mapPixelOfPoint(3, 1))
    await page.mouse.click(spot!.x, spot!.y)
    await expect(page.locator('#add-object-prompt')).toBeVisible()
    await page.fill('#add-object-label', 'laundry basket')
    await page.press('#add-object-label', 'Enter')
    await expect.poll(() => state.posted.length).toBe(1)
    const created = state.posted[0]!
    expect(created['scope']).toBe('object')
    expect(created['scanId']).toBe(SCAN_ID)
    expect(String(created['targetId'])).toMatch(new RegExp(`^${SCAN_ID}:user-[0-9a-f-]{32,36}$`))
    expect(created['label']).toBe('laundry basket')
    expect(created['create']).toEqual({ kind: 'object', origin: 'user', placedFrom: 'editor-map' })
    const position = (created['transform'] as { position: { x: number; y: number; z: number } }).position
    expect(position.x).toBeCloseTo(3, 1)
    expect(position.y).toBeCloseTo(0, 5)
    expect(position.z).toBeCloseTo(-1, 1)
    const basketId = String(created['targetId'])

    // It is an object like any other: on the map, in the right panel, chipped and in the Things list.
    await expect.poll(async () => (await mapSummary(page))?.objects.find((object) => object.id === basketId)?.origin).toBe('user')
    await expect(page.locator('#picked-title')).toHaveText('Laundry basket')
    expect((await objectState(page, basketId))?.['chip']).toBe('laundry basket')
    await openEditorTab(page, 'things')
    await expect(page.locator('#things-list')).toContainText('Laundry basket')

    // In 3D: the Add tool, a click on a scanned surface, a name from the quick list. The map is closed so the click
    // reaches the 3D view. The click is on a spot of the floor seen through the near wall: the object goes on the floor
    // there, not on the wall or the ceiling in front of it.
    await page.click('#schematic-map-close')
    await expect(page.locator('#schematic-map-panel')).toBeHidden()
    await page.click('#btn-add-object')
    await expect(page.locator('#btn-add-object')).toHaveAttribute('aria-pressed', 'true')
    const floorSpot = await page.evaluate(([scanId]) => (window as unknown as Hooks).__editorTest.viewPixelOf(scanId!, 0.6, 0, -0.5), [SCAN_ID])
    await page.mouse.click(floorSpot!.x, floorSpot!.y)
    await expect(page.locator('#add-object-prompt')).toBeVisible()
    await page.locator('#add-object-quick .tag-chip', { hasText: /^plant$/ }).click()
    await expect.poll(() => state.posted.length).toBe(2)
    const placed = state.posted[1]!
    expect(placed['label']).toBe('plant')
    expect(placed['create']).toEqual({ kind: 'object', origin: 'user', placedFrom: 'editor-3d' })
    const where = (placed['transform'] as { position: { x: number; y: number; z: number } }).position
    expect(where.x).toBeCloseTo(0.6, 1)
    expect(where.y).toBeCloseTo(0, 2)
    expect(where.z).toBeCloseTo(-0.5, 1)

    // A rename of the new object posts its label alone, against its own id.
    await renamePicked(page, 'fern')
    await expect.poll(() => state.posted.length).toBe(3)
    // With the revision of the log the editor drew (TAM-7): no patch of this mocked world has one, so 0.
    expect(state.posted[2]).toEqual({ scope: 'object', scanId: SCAN_ID, targetId: placed['targetId'], label: 'fern', baseRevision: 0 })

    // A reload draws both again from their create patches, the rename laid over the second.
    await page.reload()
    await expect.poll(() => objectState(page, basketId), { timeout: 30_000 }).not.toBeNull()
    expect(await objectState(page, basketId)).toMatchObject({ label: 'laundry basket', origin: 'user', hidden: false })
    expect(await objectState(page, String(placed['targetId']))).toMatchObject({ label: 'fern', origin: 'user', chip: 'fern' })
    await openMap(page)
    const labels = (await mapSummary(page))!.objects.map((object) => object.label).sort()
    expect(labels).toEqual(['chair', 'fern', 'lamp', 'laundry basket', 'sofa'])
    await page.screenshot({ path: test.info().outputPath('editor-with-map.png') })
    await openEditorTab(page, 'things')
    await expect(page.locator('#things-list .ed-row', { hasText: 'Laundry basket' })).toHaveCount(1)
    expect(errors, errors.join('\n')).toEqual([])
  })

  test('Fill with AI never describes the editor\'s own geometry: with nothing scanned around an object, there is no picture', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    // A Unity Quest scan: room planes and boxes, no point cloud. The chair has no crop.
    const state = await mockPlace(page)
    await openEditor(page)
    expect(await selectObject(page, CHAIR)).toBe(true)
    await unfold(page, '#picked-thing', ['thing-more'])
    await page.click('#details-fill-ai')
    await expect(page.locator('#details-status')).toHaveText('There is no picture of this object to describe.')
    expect(state.infer, 'the stock proxy and the planes are not sent to be described').toHaveLength(0)
    await expect(page.locator('#details-fill-ai')).toBeEnabled()
    expect(errors, errors.join('\n')).toEqual([])
  })

  test('old patches on an optimized GLB\'s labelled node: its move stays on that node, and its fields fold with the LOD\'s', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    // Before the LOD ids, the Items list selected the labelled node of an optimized GLB: a move, a relabel and a tag chip
    // were saved against it. Since, Scan's tag cleared the tag on the LOD.
    const moved = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1.6, 0.25, -2.6, 1]
    await mockPlace(page, newState({
      patches: [
        storedPatch(1, { targetId: 'stool_004', transform: { matrix: moved, position: { x: 1.6, y: 0.25, z: -2.6 } } }),
        storedPatch(2, { targetId: 'stool_004', label: 'footstool' }),
        storedPatch(3, { targetId: 'stool_004', category: 'chair' }),
        storedPatch(4, { targetId: STOOL, category: null }),
      ],
    }), { stool: true })
    await openEditor(page)
    await expect.poll(() => objectState(page, STOOL)).not.toBeNull()

    // The move: the labelled node is where it was moved to, and the LOD inside keeps its dequantization scale.
    expect(await selectObject(page, STOOL)).toBe(true)
    const placed = (await worldTransform(page))!
    expect(placed.position[0]).toBeCloseTo(1.6, 3)
    expect(placed.position[1]).toBeCloseTo(0.25, 3)
    expect(placed.position[2]).toBeCloseTo(-2.6, 3)
    expect(placed.scale[0]).toBeCloseTo(0.2, 3)
    expect(placed.scale[1]).toBeCloseTo(0.25, 3)

    // The fields: the relabel stands, and the later clear on the LOD took the old tag out.
    expect(await objectState(page, STOOL)).toMatchObject({ label: 'footstool', labelSource: 'user', tag: 'stool' })
    // The lists read the same patches: the row is the relabel, and it can be cleared.
    await openEditorTab(page, 'things')
    await expect(page.locator('#things-list .ed-row', { hasText: 'Footstool' })).toHaveCount(1)
    await page.locator('#things-list .ed-row-main', { hasText: 'Footstool' }).click()
    await page.click('#thing-rename')
    await expect(page.getByRole('button', { name: 'Use the AI\'s name' })).toBeVisible()
    await page.keyboard.press('Escape')

    // A move made now is saved against the LOD, as the LOD's own matrix, on top of the old one: a reload puts it back
    // in the same place, at the same scale.
    expect(await selectObject(page, STOOL)).toBe(true)
    expect(await page.evaluate(() => (window as unknown as Hooks).__editorTest.nudgeAndSave(0.5, 0, 0))).toBe(true)
    const nudged = (await worldTransform(page))!
    expect(nudged.position[0]).toBeCloseTo(2.1, 3)
    await page.reload()
    await expect.poll(() => objectState(page, STOOL), { timeout: 30_000 }).not.toBeNull()
    expect(await selectObject(page, STOOL)).toBe(true)
    const reloaded = (await worldTransform(page))!
    for (let i = 0; i < 3; i++) {
      expect(reloaded.position[i]).toBeCloseTo(nudged.position[i]!, 3)
      expect(reloaded.scale[i]).toBeCloseTo(nudged.scale[i]!, 3)
    }
    expect(errors, errors.join('\n')).toEqual([])
  })

  test('details: typing in other rows survives a Revert and a Save, a failed save is sent again by Save, and Fill leaves typed rows', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const state = await mockPlace(page)
    await openEditor(page)
    expect(await selectObject(page, LAMP)).toBe(true)
    await unfold(page, '#picked-thing', ['thing-more'])
    await page.fill('#details-input-mass', '3.2')
    await page.click('#details-save')
    await expect.poll(() => state.posted.length).toBe(1)

    // A brand typed and not saved stays through the Revert of another row, and the next Save posts it.
    await page.fill('#details-input-brand', 'Muuto')
    await page.click('[data-revert="mass"]')
    await expect.poll(() => state.posted.length).toBe(2)
    // With the revision of the log the editor drew (TAM-7): no patch of this mocked world has one, so 0.
    expect(state.posted[1]).toEqual({ scope: 'object', scanId: SCAN_ID, targetId: LAMP, facts: { massG: null }, baseRevision: 0 })
    await expect(page.locator('#details-input-mass')).toHaveValue('2.5')
    await expect(page.locator('#details-input-brand')).toHaveValue('Muuto')
    await expect(page.locator('.details-row[data-field="brand"]')).toHaveClass(/is-dirty/)
    // Typed while a save is out: the model stays as typed once the brand's save is answered.
    let release = () => {}
    state.hold = new Promise<void>((resolve) => { release = resolve })
    await page.click('#details-save')
    await expect.poll(() => state.held ?? 0).toBe(1)
    await page.fill('#details-input-model', 'Twiggy')
    state.hold = null
    release()
    await expect.poll(() => state.posted.length).toBe(3)
    expect(state.posted[2]).toEqual({ scope: 'object', scanId: SCAN_ID, targetId: LAMP, facts: { brand: 'Muuto' }, baseRevision: 0 })
    await expect(page.locator('#details-status')).toHaveText('Saved.')
    await expect(page.locator('#details-input-model')).toHaveValue('Twiggy')
    await expect(page.locator('.details-row[data-field="model"]')).toHaveClass(/is-dirty/)
    await expect(page.locator('.details-row[data-field="brand"]')).not.toHaveClass(/is-dirty/)

    // The server is down for one post: the status says to save again, and Save does send it.
    state.failNext = 1
    await page.click('#details-save')
    await expect(page.locator('#details-status')).toHaveText('Not saved. Save again to retry.')
    expect(state.posted).toHaveLength(3)
    await page.click('#details-save')
    await expect.poll(() => state.posted.length).toBe(4)
    expect(state.posted[3]).toEqual({ scope: 'object', scanId: SCAN_ID, targetId: LAMP, facts: { model: 'Twiggy' }, baseRevision: 0 })
    await expect(page.locator('#details-status')).toHaveText('Saved.')
    // A failed Revert is sent again by Save as well.
    state.failNext = 1
    await page.click('[data-revert="model"]')
    await expect(page.locator('#details-status')).toHaveText('Not saved. Save again to retry.')
    await page.click('#details-save')
    await expect.poll(() => state.posted.length).toBe(5)
    expect(state.posted[4]).toEqual({ scope: 'object', scanId: SCAN_ID, targetId: LAMP, facts: { model: null }, baseRevision: 0 })

    // Fill with AI fills the rows nobody typed in, and leaves the colours typed and not saved.
    await page.fill('#details-input-colors', 'green')
    await page.click('#details-fill-ai')
    await expect(page.locator('#details-status')).toContainText('from the vision model. Check them, then Save.')
    await expect(page.locator('#details-input-colors')).toHaveValue('green')
    await expect(page.locator('#details-input-colors')).not.toHaveClass(/is-proposed/)
    await expect(page.locator('#details-input-name')).toHaveValue('Black floor lamp')
    expect(errors, errors.join('\n')).toEqual([])
  })

  test('the Room map reads the floor plan of every scan it draws, also one it starts drawing after it opened', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const state = newState()
    await mockPlace(page, state)
    await mockPlanScan(page, state)
    const asked = await mockFloorPlan(page, PLAN_SCAN_ID)
    await openEditor(page)
    await expect.poll(() => objectState(page, `${PLAN_SCAN_ID}:sofa_001:lod`, PLAN_SCAN_ID), { timeout: 30_000 }).not.toBeNull()

    // The map opens on the living room's selection: only its plan is read.
    expect(await selectObject(page, SOFA)).toBe(true)
    await openMap(page)
    await expect.poll(async () => (await mapSummary(page))?.walls).toBe(2)
    expect(asked).toEqual([])

    // A pick in the kitchen draws the kitchen, and its plan is read for it: walls, room and door from the plan.
    expect(await selectObject(page, `${PLAN_SCAN_ID}:sofa_001:lod`, PLAN_SCAN_ID)).toBe(true)
    await expect.poll(async () => (await mapSummary(page))?.walls).toBe(3)
    const summary = (await mapSummary(page))!
    expect(summary.floors).toEqual(['plan'])
    expect(summary.openings).toEqual(['door'])
    expect(summary.notes.join(' ')).toContain('walls from the floor-plan job')
    expect(asked.some((url) => url.includes(`${PLAN_SCAN_ID}.floor-plan.json`))).toBe(true)
    expect(errors, errors.join('\n')).toEqual([])
  })

  test('a tag placed with the scanner is listed once: as its Thing when the matcher took it, as its own row when not', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const at = { x: 3.3, y: 0.8, z: -2.4 }
    await mockPlace(page, newState({
      // The matcher made a Thing of the mug tag; the keys tag is in no Thing yet. An object added in the editor is in none.
      things: [{
        thingId: 'thing-mug', worldId: WORLD_ID, canonicalLabel: 'mug', representativeTargetId: MUG, position: at,
        firstSeenScanId: SCAN_ID, lastSeenScanId: SCAN_ID, observationIds: ['obs-mug'], createdAt: STAMP, updatedAt: STAMP, origin: 'matcher',
      }],
      thingObservations: [{
        observationId: 'obs-mug', thingId: 'thing-mug', scanId: SCAN_ID, sessionId: null, targetId: MUG, label: 'mug',
        canonicalLabel: 'mug', confidence: null, worldPos: at, observedAt: STAMP, origin: 'matcher',
      }],
      patches: [storedPatch(1, {
        targetId: `${SCAN_ID}:user-6f1c2a2e-1b7d-4c55-9a51-0d9f0b9e2a10`, label: 'laundry basket',
        create: { kind: 'object', origin: 'user', placedFrom: 'editor-map' }, transform: { position: { x: 3, y: 0, z: -1 } },
      })],
    }), { tags: true })
    await openEditor(page)
    await expect.poll(() => objectState(page, MUG)).not.toBeNull()
    await openEditorTab(page, 'things')
    const rows = page.locator('#things-list .ed-row')
    await expect(rows.filter({ hasText: 'Laundry basket' })).toHaveCount(1)
    await expect(rows.filter({ hasText: 'Keys' })).toHaveCount(1)
    await expect(rows.filter({ hasText: 'Mug' })).toHaveCount(1)
    // The scan's own detections are in no Thing either, and each is still listed once: they were all left out as soon as
    // one Thing existed, while the 3D view went on drawing them.
    for (const label of ['Chair', 'Lamp', 'Sofa']) await expect(rows.filter({ hasText: label })).toHaveCount(1)
    await expect(rows).toHaveCount(6)
    expect(errors, errors.join('\n')).toEqual([])
  })
})
