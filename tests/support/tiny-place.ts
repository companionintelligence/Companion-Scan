/**
 * A Place of small made-up scans for browser specs of the editor. Each scan is a real GLB (a floor and one labelled
 * chair), and the world API is mocked with page.route, so no Scan server is needed and nothing is written anywhere.
 * A scan's GLB can be held back, to arrive after the person has done something. Specs that use it block the service
 * worker, which page.route cannot see.
 */
import { expect, type Page, type Route } from '@playwright/test'

export const TINY_SLUG = 'tiny-place'

export interface TinyScan {
  id: string
  name: string
  capturedAt: string
  /** A served or mocked session with artifacts for this scan. */
  sessionId?: string
  /** Its GLB is answered only once `release` is called. */
  held?: boolean
  /** What its calibration recorded one unit of its AR session to be worth. Absent, as on most scans, when it recorded none. */
  scaleKind?: 'metric' | 'estimated-metric' | 'arbitrary'
}

export interface TinyPlace {
  /** The bodies posted to the job, patch and comment routes, in order. */
  jobs: Array<Record<string, unknown>>
  patches: Array<Record<string, unknown>>
  comments: Array<Record<string, unknown>>
  release(scanId: string): void
  /** Takes a scan away on the server, as another editor deleting it does. The page hears of it from /events. */
  remove(scanId: string): void
}

const NO_GEO = { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }
const NOW = '2026-11-20T10:00:00.000Z'

/** A box of these half sizes around the origin: positions and triangle indices. */
function box(x: number, y: number, z: number): { positions: number[]; indices: number[] } {
  const positions: number[] = []
  for (const sx of [-x, x]) for (const sy of [-y, y]) for (const sz of [-z, z]) positions.push(sx, sy, sz)
  const indices = [0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3]
  return { positions, indices }
}

/** A binary glTF: `Floor_Ground` holds a floor mesh and, under `detections`, one labelled chair. */
export function tinyGlb(): Buffer {
  const views: Array<Record<string, number>> = []
  const accessors: Array<Record<string, unknown>> = []
  const chunks: Buffer[] = []
  let offset = 0
  const view = (data: Buffer, target: number): number => {
    const pad = (4 - (offset % 4)) % 4
    if (pad) { chunks.push(Buffer.alloc(pad)); offset += pad }
    views.push({ buffer: 0, byteOffset: offset, byteLength: data.length, target })
    chunks.push(data)
    offset += data.length
    return views.length - 1
  }
  const mesh = (shape: { positions: number[]; indices: number[] }) => {
    const min = [Infinity, Infinity, Infinity]
    const max = [-Infinity, -Infinity, -Infinity]
    for (let i = 0; i < shape.positions.length; i++) {
      min[i % 3] = Math.min(min[i % 3]!, shape.positions[i]!)
      max[i % 3] = Math.max(max[i % 3]!, shape.positions[i]!)
    }
    accessors.push({ bufferView: view(Buffer.from(new Float32Array(shape.positions).buffer), 34962), componentType: 5126, count: shape.positions.length / 3, type: 'VEC3', min, max })
    accessors.push({ bufferView: view(Buffer.from(new Uint16Array(shape.indices).buffer), 34963), componentType: 5123, count: shape.indices.length, type: 'SCALAR' })
    return { primitives: [{ attributes: { POSITION: accessors.length - 2 }, indices: accessors.length - 1, material: 0 }] }
  }
  const meshes = [mesh(box(2, 0.02, 2)), mesh(box(0.3, 0.4, 0.3))]
  const nodes = [
    { name: 'Floor_Ground', children: [1, 2] },
    { name: 'floor', mesh: 0 },
    { name: 'detections', children: [3] },
    {
      name: 'chair_001', mesh: 1, translation: [0.5, 0.4, -0.5],
      extras: {
        objectId: 'chair_001', objectType: 'detection', label: 'chair', tag: 'chair', confidence: 0.9,
        worldPos: { x: 0.5, y: 0.4, z: -0.5 }, dimensionsEstimated: true, dimensionsBasis: 'placeholder', placeholder: true,
      },
    },
  ]
  const bin = Buffer.concat([...chunks, Buffer.alloc((4 - (offset % 4)) % 4)])
  let json = Buffer.from(JSON.stringify({
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes,
    meshes,
    materials: [{ doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [0.6, 0.7, 0.75, 1] } }],
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: bin.length }],
  }))
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)])
  const header = Buffer.alloc(12)
  header.write('glTF', 0)
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8)
  const chunkHeader = (length: number, type: number) => {
    const head = Buffer.alloc(8)
    head.writeUInt32LE(length, 0)
    head.writeUInt32LE(type, 4)
    return head
  }
  return Buffer.concat([header, chunkHeader(json.length, 0x4e4f534a), json, chunkHeader(bin.length, 0x004e4942), bin])
}

/** Mock the Place's world and scan routes. Call before the page is opened. */
export async function mockTinyPlace(page: Page, scans: TinyScan[]): Promise<TinyPlace> {
  const deleted = new Set<string>()
  const gates = new Map<string, { open: () => void; opened: Promise<void> }>()
  for (const scan of scans.filter((entry) => entry.held)) {
    let open!: () => void
    const opened = new Promise<void>((resolve) => { open = resolve })
    gates.set(scan.id, { open, opened })
  }
  const place: TinyPlace = {
    jobs: [],
    patches: [],
    comments: [],
    release(scanId) {
      const gate = gates.get(scanId)
      if (!gate) throw new Error(`no held scan ${scanId}`)
      gate.open()
    },
    remove(scanId) {
      deleted.add(scanId)
    },
  }
  const world = () => ({
    worldId: 'world-tiny',
    name: 'Tiny Place',
    shareSlug: TINY_SLUG,
    projectId: null,
    originGeoPose: NO_GEO,
    localFrame: { type: 'ENU_Y_UP', origin: NO_GEO, units: 'meters', axes: { x: 'east', y: 'up', z: 'north' } },
    // Side by side, 6 m apart, so no scan hides another.
    scans: scans.filter((scan) => !deleted.has(scan.id)).map((scan, index) => ({
      scanId: scan.id, projectId: null, sessionId: scan.sessionId ?? null, filename: `${scan.id}.glb`, name: scan.name, glbUrl: `/scans/${scan.id}.glb`,
      geoPose: NO_GEO, localToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, index * 6, 0, 0, 1], accuracyM: null,
      status: 'ready', capturedAt: scan.capturedAt, detectionCount: 1, layerIndex: [],
      ...(scan.scaleKind ? { scaleKind: scan.scaleKind } : {}),
    })),
    things: [],
    thingObservations: [],
    members: [],
    comments: [],
    jobs: [],
    editPatches: place.patches.map((body, index) => ({ ...body, patchId: `patch-${index + 1}`, worldId: 'world-tiny', createdAt: NOW })),
    createdAt: NOW,
    updatedAt: NOW,
  })
  const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
  const posted = (route: Route) => route.request().postDataJSON() as Record<string, unknown>

  await page.route('**/health', (route) => json(route, { status: 'ok' }))
  await page.route(/\/projects(\?.*)?$/, (route) => json(route, []))
  await page.route(/\/project-locations(\?.*)?$/, (route) => json(route, []))
  await page.route(/\/(authenticate|sessions)\//, (route) => route.fulfill({ status: 404, contentType: 'text/plain', body: '404 Not Found' }))
  // The route registered last answers first, so the catch-all goes before the GLBs.
  await page.route(/\/scans\//, (route) => json(route, { error: 'Artifact not found' }, 404))
  const glb = tinyGlb()
  for (const scan of scans) {
    await page.route(new RegExp(`/scans/${scan.id}\\.glb(\\?.*)?$`), async (route) => {
      if (route.request().method() === 'DELETE') {
        deleted.add(scan.id)
        return json(route, { ok: true })
      }
      await gates.get(scan.id)?.opened
      await route.fulfill({ status: 200, contentType: 'model/gltf-binary', body: glb })
    })
  }
  await page.route(new RegExp(`/worlds/${TINY_SLUG}/share(\\?.*)?$`), (route) => json(route, { worldId: 'world-tiny', shareSlug: TINY_SLUG, links: {} }))
  await page.route(new RegExp(`/worlds/${TINY_SLUG}/jobs(\\?.*)?$`), (route) => {
    if (route.request().method() !== 'POST') return json(route, [])
    const body = posted(route)
    place.jobs.push(body)
    return json(route, { ...body, jobId: `job-${place.jobs.length}`, worldId: 'world-tiny', status: 'queued', capabilities: [], createdAt: NOW, updatedAt: NOW })
  })
  await page.route(new RegExp(`/worlds/${TINY_SLUG}/comments(\\?.*)?$`), (route) => {
    if (route.request().method() !== 'POST') return json(route, [])
    const body = posted(route)
    place.comments.push(body)
    return json(route, { ...body, commentId: `comment-${place.comments.length}`, actorRole: 'owner', createdAt: NOW })
  })
  await page.route(new RegExp(`/worlds/${TINY_SLUG}/patches(\\?.*)?$`), (route) => {
    if (route.request().method() !== 'POST') return json(route, [])
    place.patches.push(posted(route))
    return json(route, { ok: true, patch: world().editPatches.at(-1), world: world() })
  })
  await page.route(new RegExp(`/worlds/${TINY_SLUG}(\\?.*)?$`), (route) => json(route, world()))
  return place
}

/** Open the editor on the mocked Place, with its scans listed. They may still be loading. */
export async function openTinyPlace(page: Page, scanCount: number): Promise<void> {
  await page.goto(`/viewer.html?world=${TINY_SLUG}&mock=editor`)
  await expect(page.locator('.scan-item')).toHaveCount(scanCount, { timeout: 30_000 })
}

/** Every scan's load has ended, and the editor has made its first selection. */
export async function tinyPlaceLoaded(page: Page): Promise<void> {
  await expect(page.locator('#loading-overlay')).not.toHaveClass(/visible/, { timeout: 30_000 })
}
