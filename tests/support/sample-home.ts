/**
 * A home for the editor's browser specs (wave 30): a Living room, a Kitchen and a Hall lined up side by side, a Bedroom
 * scanned and not lined up, and a Kids room with no scan. Each scan is a small model with its things in it
 * (./room-glb.ts). The Scan server is routed in the page, so none is needed and nothing is written anywhere. Specs that use
 * it block the service worker, whose requests page.route cannot see.
 */
import { expect, type Page, type Route } from '@playwright/test'
import { PIXEL, roomGlb, type GlbThing } from './room-glb'

/** The windows every ticket of the wave is checked at. */
export const WINDOWS = [{ width: 1280, height: 600 }, { width: 1536, height: 649 }, { width: 1920, height: 1080 }]

const NOW = Date.now()
export const hoursAgo = (hours: number): string => new Date(NOW - hours * 3_600_000).toISOString()
/** A scan's matrix: the room's middle `x` and `z` metres from the Living room's. */
const moved = (x: number, z: number): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, z, 1]
const thing = (id: string, label: string, at: [number, number, number], size: [number, number, number], confidence = 0.93): GlbThing => ({ id, label, confidence, size, at })

/** Each scanned room: its scan, its things and where it stands. The rooms are 4 x 3 m with a 0.2 m wall between them. */
export const ROOMS = [
  {
    scanId: 's-living', areaId: 'living', name: 'Living room', matrix: moved(0, 0), hours: 1, status: 'verified',
    things: [
      thing('sofa', 'sofa', [-0.8, 0.45, -1], [2, 0.9, 0.9]), thing('tv', 'TV', [0, 1.3, -1.45], [1.2, 0.7, 0.1]),
      thing('shelf', 'shelf', [1.6, 1, 0.2], [0.4, 2, 1]), thing('desk', 'desk', [1.2, 0.38, 1.1], [1.2, 0.75, 0.6]),
      thing('plant', 'plant', [-1.7, 0.5, 1.2], [0.4, 1, 0.4]), thing('lamp', 'lamp', [-1.7, 0.75, 0.3], [0.3, 1.5, 0.3]),
      thing('toy', 'toy', [0.3, 0.13, 0.5], [0.3, 0.25, 0.3], 0.54),
    ],
  },
  { scanId: 's-kitchen', areaId: 'kitchen', name: 'Kitchen', matrix: moved(4.2, 0), hours: 30, status: 'verified', things: [thing('table', 'table', [0, 0.38, 0], [1.4, 0.75, 0.9]), thing('fridge', 'fridge', [1.6, 0.9, -1.1], [0.7, 1.8, 0.7])] },
  { scanId: 's-hall', areaId: 'hall', name: 'Hall', matrix: moved(0, -3.2), hours: 120, status: 'provisional', things: [thing('coat-rack', 'coat rack', [1.5, 0.9, 1.2], [0.4, 1.8, 0.4])] },
  { scanId: 's-bedroom', areaId: 'bedroom', name: 'Bedroom', matrix: moved(-9, 0), hours: 48, status: 'uncalibrated', things: [thing('bed', 'bed', [0, 0.3, 0], [2, 0.6, 1.6])] },
]

const GLBS = new Map<string, Buffer>(ROOMS.map((room) => [room.scanId, roomGlb(room.things)]))

/** Two photos of the Living room's walk, from its south end looking north: both see the sofa and the TV. */
const FRAMES = [0, 1].map((n) => ({
  frameId: `sess-living-0000${n}`, scanId: 's-living', rgbUrl: `/sessions/sess-living/kf-0000${n}.jpg`, timestamp: 1000 * (n + 1), posed: true, epoch: 0,
  pose: { position: { x: n - 0.5, y: 1.4, z: 1.4 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
  intrinsics: { width: 640, height: 480, fovYDeg: 60, fx: 415, fy: 415, cx: 320, cy: 240 }, frustum: { nearM: 0.05, farM: 8, fovYDeg: 60, aspect: 4 / 3 },
}))

export const homePlace = (): Record<string, unknown> => ({
  projectId: 'home', name: 'Home', floors: [], createdAt: 1, updatedAt: 1, revision: 1,
  areas: [...ROOMS.map((room) => ({ areaId: room.areaId, name: room.name, kind: 'room' })), { areaId: 'kids', name: 'Kids room', kind: 'room' }],
})

export function homeWorld(): Record<string, unknown> {
  const layer = (type: string): Record<string, unknown> => ({ id: `layer-${type}`, type, label: type, visibleByDefault: true, encodedInGlb: true, source: 'glb', count: 1 })
  return {
    worldId: 'w', projectId: 'home', name: 'Home', shareSlug: 'project-home',
    scans: ROOMS.map((room) => ({
      scanId: room.scanId, projectId: 'home', areaId: room.areaId, filename: `${room.scanId}.glb`, name: `${room.name} scan`, glbUrl: `/scans/${room.scanId}.glb`,
      capturedAt: hoursAgo(room.hours), calibrationStatus: room.status, localToWorld: room.matrix, calibratedLocalToWorld: room.matrix,
      pointCount: 9000, detectionCount: room.things.length, status: 'ready', layerIndex: ['points', 'detections', 'labels'].map(layer),
    })),
    things: ROOMS.flatMap((room) => room.things.map((each) => ({
      thingId: `t-${each.id}`, label: each.label, canonicalLabel: each.label, areaId: room.areaId, observations: [`o-${each.id}`],
      firstSeenScanId: room.scanId, lastSeenScanId: room.scanId, createdAt: hoursAgo(room.hours), updatedAt: hoursAgo(room.hours),
    }))),
    thingObservations: ROOMS.flatMap((room) => room.things.map((each) => ({
      observationId: `o-${each.id}`, thingId: `t-${each.id}`, scanId: room.scanId, sessionId: null, targetId: `${room.scanId}:${each.id}:lod`, label: each.label, canonicalLabel: each.label,
      confidence: each.confidence, worldPos: { x: room.matrix[12]! + each.at[0], y: each.at[1], z: room.matrix[14]! + each.at[2] }, observedAt: null, origin: 'matcher',
    }))),
    members: [], comments: [], jobs: [], editPatches: [], createdAt: hoursAgo(200), updatedAt: hoursAgo(1), patchRevision: 0,
  }
}

/** Every request that changes something on the server, in order. */
export interface SampleHome { writes: Array<{ method: string, path: string, body: unknown }> }

/** `photos`: the Living room's scan has its photos. `account`: sign-in is on and nobody has signed in. */
export async function sampleHome(page: Page, over: { world?: Record<string, unknown>, share?: { status: number, json: unknown }, photos?: boolean, account?: boolean } = {}): Promise<SampleHome> {
  const state: SampleHome = { writes: [] }
  const world = { ...homeWorld(), ...over.world }
  page.on('request', (request) => {
    if (request.method() === 'GET' || !/\/(worlds|projects|scans|jobs|sessions)(\/|$)/.test(new URL(request.url()).pathname)) return
    let body: unknown = null
    try { body = request.postDataJSON() } catch { body = request.postData() }
    state.writes.push({ method: request.method(), path: new URL(request.url()).pathname, body })
  })
  /** A GET whose path ends like this. A link's key is in the query, so the query doesn't count. */
  const reads = (path: RegExp, answer: (route: Route) => Promise<void>): Promise<unknown> =>
    page.route((url) => path.test(url.pathname), (route) => (route.request().method() === 'GET' ? answer(route) : route.fallback()))
  // The newest route is asked first: whatever has no answer below is a thing this server hasn't got.
  await page.route(/\/(worlds|scans|sessions|jobs|memory|authenticate)\//, (route) => route.fulfill({ status: 404, json: { error: 'Not found' } }))
  // The editor says so over its tools while the server doesn't answer.
  await reads(/\/health$/, (route) => route.fulfill({ json: { status: 'ok' } }))
  await reads(/\/project-locations$/, (route) => route.fulfill({ json: [{ projectId: 'home', name: 'Home', lat: null, lng: null, address: null, capturedAt: hoursAgo(1), scanCount: ROOMS.length }] }))
  await reads(/\/projects$/, (route) => route.fulfill({ json: [homePlace()] }))
  await reads(/\/projects\/home$/, (route) => route.fulfill({ json: homePlace() }))
  await reads(/\/projects\/home\/world$/, (route) => route.fulfill({ json: world }))
  await reads(/\/worlds\/project-home$/, (route) => route.fulfill({ json: world }))
  await reads(/\/worlds\/project-home\/inventory$/, (route) => route.fulfill({ json: [] }))
  await reads(/\/worlds\/project-home\/jobs$/, (route) => route.fulfill({ json: [] }))
  await reads(/\/worlds\/project-home\/share$/, (route) => route.fulfill(over.share ?? { status: 200, json: { role: 'editor', worldId: 'w', shareSlug: 'project-home', links: {} } }))
  await reads(/\/scans\/(s-[a-z]+)\.glb$/, (route) => {
    const glb = GLBS.get(/\/scans\/(s-[a-z]+)\.glb/.exec(route.request().url())?.[1] ?? '')
    return glb ? route.fulfill({ contentType: 'model/gltf-binary', body: glb }) : route.fulfill({ status: 404, json: {} })
  })
  if (over.account) await reads(/\/authenticate\/whoami$/, (route) => route.fulfill({ status: 401, json: { error: 'not signed in' } }))
  if (over.photos) {
    const living = (world['scans'] as Array<Record<string, unknown>>).find((scan) => scan['scanId'] === 's-living')!
    Object.assign(living, { sessionId: 'sess-living', frameSetUrl: '/worlds/project-home/frames/s-living' })
    await reads(/\/worlds\/project-home\/frames\/s-living$/, (route) => route.fulfill({ json: { scanId: 's-living', sessionId: 'sess-living', count: FRAMES.length, frames: FRAMES } }))
    await reads(/\/sessions\/sess-living\/kf-\d{5}\.jpg/, (route) => route.fulfill({ contentType: 'image/png', body: PIXEL }))
  }
  return state
}

/** The editor on the home, once its rooms are drawn and named. */
export async function openSampleHome(page: Page, query = ''): Promise<void> {
  await page.goto(`/editor?project=home&mock=editor${query}`)
  await sampleHomeDrawn(page)
}

export async function sampleHomeDrawn(page: Page): Promise<void> {
  await expect(page.locator('#loading-overlay')).toBeHidden({ timeout: 60_000 })
  await expect(page.locator('#room-plates button')).toHaveCount(ROOMS.length, { timeout: 30_000 })
}
