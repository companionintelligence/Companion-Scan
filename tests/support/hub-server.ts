/**
 * A Companion Hub for browser specs of the apps' editor: its login on a real HTTP server, so the browser itself decides
 * what a picture, a link, a worker and a WebSocket send. ./hub-login.ts says what the login does and has the stand-in the
 * unit tests use. Behind it is a Scan server with its own sign-in off, as a Hub installs it, and one small made-up Place: a
 * room with a model, three photos, two of them with tags, a floor plan and a trained splat.
 *
 * The desktop app talks to it at http://localhost, as it may to its own computer's server. A phone app's server is https,
 * so {@link actAsPhone} answers for one from it. Every name and token is made up, and it listens on this computer alone.
 */
import { createHash } from 'node:crypto'
import { createServer, type IncomingHttpHeaders, type RequestListener, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import type { Page } from '@playwright/test'
import { tinyGlb } from './tiny-place'

export const HUB_SLUG = 'hub-place'
/** The Portal's token for this Hub. */
export const HUB_TOKEN = 'made-up-portal-token'
/** The address a phone app has for the Scan server. */
export const PHONE_SCAN = 'https://scan.example.test'
const SCAN_ID = 'hall'
const SESSION = 'sess-hall'
/** The scan's files are named after its walk, as the server names a model it built from one. */
const SCAN_FILES = `/scans/${SESSION}`
const NOW = '2026-12-20T10:00:00.000Z'
const NO_GEO = { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

/** A 2 × 2 grey PNG: the browser sniffs the type, so it stands in for the keyframe JPEG. */
const PHOTO = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNcuXIlAwMDEwMDAwMDAwATRQIRDRJWYQAAAABJRU5ErkJggg==', 'base64')
/** What the server makes of a floor plan that was corrected. */
export const CORRECTED_PLAN = 'A corrected plan, made up.'
export const PLAN_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="#fff"/></svg>'

/** A trained splat as the server keeps it, a binary PLY of two large round gaussians: red above, blue below. */
export function tinySplat(): Buffer {
  const names = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3']
  const tint = (value: number) => (value - 0.5) / 0.28209479177387814
  const splat = (y: number, [r, g, b]: number[]) => [0, y, 0, tint(r!), tint(g!), tint(b!), 6, -1.7, -1.7, -1.7, 1, 0, 0, 0]
  const rows = [splat(0.55, [0.95, 0.1, 0.1]), splat(1.45, [0.1, 0.2, 0.95])]
  const head = ['ply', 'format binary_little_endian 1.0', `element vertex ${rows.length}`, ...names.map((name) => `property float ${name}`), 'end_header', ''].join('\n')
  return Buffer.concat([Buffer.from(head), Buffer.from(new Float32Array(rows.flat()).buffer)])
}

const frame = (index: number) => ({
  frameId: `${SESSION}-${String(index).padStart(5, '0')}`,
  scanId: SCAN_ID,
  rgbUrl: `/sessions/${SESSION}/keyframes/kf-${String(index).padStart(5, '0')}.jpg`,
  timestamp: 1000 + index * 1000,
  pose: { position: { x: index * 0.2, y: 0.5, z: 1.5 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
  posed: true,
  poseSource: 'device',
  epoch: 0,
  intrinsics: { width: 480, height: 640, fovYDeg: 60, fx: 554, fy: 554, cx: 240, cy: 320 },
  frustum: { nearM: 0.05, farM: 8, fovYDeg: 60, aspect: 0.75 },
})

const world = {
  worldId: 'world-hub', name: 'Hub Place', shareSlug: HUB_SLUG, projectId: null, originGeoPose: NO_GEO,
  localFrame: { type: 'ENU_Y_UP', origin: NO_GEO, units: 'meters', axes: { x: 'east', y: 'up', z: 'north' } },
  scans: [{
    scanId: SCAN_ID, projectId: null, sessionId: SESSION, filename: `${SESSION}.glb`, name: 'Hall', glbUrl: `${SCAN_FILES}.glb`,
    geoPose: NO_GEO, localToWorld: IDENTITY, accuracyM: null, geoDistanceM: null, capturedAt: NOW, pointCount: null,
    detectionCount: 1, layerIndex: [], frameSetUrl: `/worlds/${HUB_SLUG}/frames/${SCAN_ID}`, status: 'ready',
  }],
  things: [], thingObservations: [], members: [], comments: [], jobs: [], editPatches: [], createdAt: NOW, updatedAt: NOW,
}

interface Answer { status: number, type?: string, body?: string | Buffer }
const json = (value: unknown, status = 200): Answer => ({ status, type: 'application/json', body: JSON.stringify(value) })
const photo: Answer = { status: 200, type: 'image/png', body: PHOTO }
const tag = { label: 'chair', confidence: 0.91, bbox: [0.1, 0.25, 0.6, 0.75] }

/** A room of 4 × 3 m. */
const PLAN = {
  schemaVersion: 1, units: 'm', frame: 'scan', upAxis: 'y', tool: 'made-up', openings: [], disclaimer: 'Made up.',
  rooms: [{ polygon: [[0, 0], [4, 0], [4, 3], [0, 3]], areaM2: 12, method: 'made-up' }],
  walls: [[0, 0, 4, 0], [4, 0, 4, 3], [4, 3, 0, 3], [0, 3, 0, 0]].map(([x1 = 0, y1 = 0, x2 = 0, y2 = 0]) => ({ x1, y1, x2, y2, lengthM: Math.hypot(x2 - x1, y2 - y1) })),
  floorZ: 0, ceilingZ: 2.5, areaM2: 12, perimeterM: 14, wallCount: 4,
}

/** What the Scan server has. Everything else is its 404, as with sign-in off every route of a sign-in is. */
const FILES: Record<string, Answer> = {
  '/health': json({ status: 'ok', model: 'made-up' }),
  '/authenticate/status': json({ enabled: false }),
  '/projects': json([]),
  '/project-locations': json([]),
  [`/worlds/${HUB_SLUG}`]: json(world),
  [`/worlds/${HUB_SLUG}/share`]: json({ worldId: world.worldId, shareSlug: HUB_SLUG, links: {} }),
  [`/worlds/${HUB_SLUG}/jobs`]: json([]),
  [`/worlds/${HUB_SLUG}/comments`]: json([]),
  [`/worlds/${HUB_SLUG}/patches`]: json([]),
  [`/worlds/${HUB_SLUG}/frames/${SCAN_ID}`]: json({ scanId: SCAN_ID, sessionId: SESSION, count: 3, frames: [0, 1, 2].map(frame) }),
  [`/sessions/${SESSION}`]: json({
    sessionId: SESSION, glbFilename: `${SESSION}.glb`, registeredScanId: SCAN_ID, keyframeIndices: [0, 1, 2], frameTags: [{ index: 1, detections: [tag] }, { index: 2, detections: [tag] }],
  }),
  ...Object.fromEntries([0, 1, 2].map((index) => [frame(index).rgbUrl, photo])),
  [`${SCAN_FILES}.glb`]: { status: 200, type: 'model/gltf-binary', body: tinyGlb() },
  [`${SCAN_FILES}.floor-plan.manifest.json`]: json({
    status: 'ok', units: 'm', createdAt: NOW, planPath: `${SESSION}.floor-plan.json`, svgPath: `${SESSION}.floor-plan.svg`, wallCount: 4, roomCount: 1,
  }),
  [`${SCAN_FILES}.floor-plan.json`]: json(PLAN),
  [`${SCAN_FILES}.glb/floor-plan-review`]: { status: 200, type: 'image/vnd.dxf', body: CORRECTED_PLAN },
  [`${SCAN_FILES}.floor-plan.svg`]: { status: 200, type: 'image/svg+xml', body: PLAN_SVG },
  [`${SCAN_FILES}.splat-train.manifest.json`]: json({ status: 'ok', gaussianCount: 2, params: { shDegree: 0 }, createdAt: NOW }),
  [`${SCAN_FILES}.splat.ply`]: { status: 200, type: 'application/octet-stream', body: tinySplat() },
}

/** One request that reached the Hub for Scan, and whether it brought the token: 'none' is a request with no sign-in at all. */
export interface HubAsk { method: string, path: string, url: string, token: 'right' | 'wrong' | 'none' }

export interface HubServer {
  /** The Scan server's address, at http://localhost. */
  origin: string
  asked: HubAsk[]
  /** The opening requests of WebSockets, apart from the rest, and how many of them were let in. */
  sockets: HubAsk[]
  socketsOpened: number
  /** Whether the login still takes the token. Turned off, it refuses it, as for a person who no longer belongs to the Hub. */
  takesToken: boolean
  /** Turns {@link takesToken} off, and ends the live connections that were let in. */
  endSignIn(): void
  /** What reached the sign-in page a redirect names, at an address of its own. */
  signInPage: Array<{ url: string, authorization: string | null }>
  close(): Promise<void>
}

export interface HubOptions {
  /** The Hub's own answers let the app's page read them, as they do for the desktop app and not for the phones. */
  admitsPage?: boolean
  /** The Hub's login is off for Scan. */
  loginOff?: boolean
  /** The login lets in a WebSocket that brings no token, while it takes the token. No Hub does so yet. */
  letsSocketsIn?: boolean
  /** What Scan answers besides its small Place, by path. */
  answers?: Record<string, unknown>
}

async function listen(handler: RequestListener): Promise<{ server: Server, origin: string }> {
  const server = createServer(handler)
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  return { server, origin: `http://localhost:${(server.address() as AddressInfo).port}` }
}

export async function startHubServer({ admitsPage = true, loginOff = false, letsSocketsIn = false, answers = {} }: HubOptions = {}): Promise<HubServer> {
  const hub: HubServer = {
    origin: '', asked: [], sockets: [], socketsOpened: 0, takesToken: true, signInPage: [], endSignIn: () => {}, close: async () => {},
  }
  const page = await listen((request, response) => {
    hub.signInPage.push({ url: request.url ?? '', authorization: request.headers.authorization ?? null })
    response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Sign in</title><p>Sign in to your Hub</p>')
  })

  /** The login's answer, or null for a request it lets through. */
  const login = (kept: HubAsk[], method: string, url: string, headers: IncomingHttpHeaders): { status: number, location?: string } | null => {
    const token = headers.authorization === undefined ? 'none' : hub.takesToken && headers.authorization === `Bearer ${HUB_TOKEN}` ? 'right' : 'wrong'
    kept.push({ method, path: new URL(url, 'http://hub.invalid').pathname, url, token })
    if (loginOff || token === 'right') return null
    return token === 'wrong' ? { status: 401 } : { status: 302, location: `${page.origin}/sign-in?redirect=${encodeURIComponent(url)}` }
  }

  const { server, origin } = await listen((request, response) => {
    const { method = 'GET', url = '/', headers } = request
    const cors = {
      'access-control-allow-origin': headers.origin ?? '*',
      'access-control-allow-credentials': 'true',
      'access-control-allow-headers': 'authorization, content-type, cache-control, x-anon-id',
      'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
      vary: 'Origin',
    }
    if (method === 'OPTIONS') return response.writeHead(204, cors).end()
    const refused = login(hub.asked, method, url, headers)
    if (refused) {
      return response.writeHead(refused.status, { ...(admitsPage ? cors : {}), ...(refused.location ? { location: refused.location } : {}) }).end()
    }
    const { pathname } = new URL(url, origin)
    const { status, type, body }: Answer = pathname in answers ? json(answers[pathname]) : FILES[pathname] ?? { status: 404, type: 'text/plain', body: '404 Not Found' }
    // The server lets a browser keep a scan's files and a walk's photos for a while, and none of its other answers.
    const kept = pathname.startsWith(SCAN_FILES) || pathname.includes('/keyframes/')
    response.writeHead(status, { ...cors, 'content-type': type ?? 'text/plain', ...(kept ? { 'cache-control': 'private, max-age=300' } : {}) }).end(body)
  })
  /** The live connections let in. The server no longer counts them as its own, so closing it does not end them. */
  const live = new Set<Duplex>()
  server.on('upgrade', (request, socket) => {
    socket.on('error', () => {})
    const refused = login(hub.sockets, 'GET', request.url ?? '/', request.headers)
    if (refused && !(letsSocketsIn && hub.takesToken)) {
      const location = refused.location ? `Location: ${refused.location}\r\n` : ''
      return socket.end(`HTTP/1.1 ${refused.status} Refused\r\n${location}Content-Length: 0\r\nConnection: close\r\n\r\n`)
    }
    const accept = createHash('sha1').update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    hub.socketsOpened += 1
    live.add(socket)
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
  })

  const endLive = (): void => {
    for (const socket of live) socket.destroy()
    live.clear()
  }

  hub.origin = origin
  hub.endSignIn = () => {
    hub.takesToken = false
    endLive()
  }
  hub.close = async () => {
    endLive()
    await Promise.all([server, page.server].map((one) => new Promise<void>((resolve) => {
      one.close(() => resolve())
      one.closeAllConnections()
    })))
  }
  return hub
}

/** Keeps a server and a Companion Account sign-in on the device, as the apps keep them. No sign-in is one that has ended. */
function keepServer({ scan, token }: { scan: string, token: string | null }): void {
  localStorage.setItem('companion-scan-server', scan)
  if (token === null) return
  localStorage.setItem('companion-scan-portal-session', JSON.stringify({
    portal: 'https://portal.example.test', accessToken: token, refreshToken: 'made-up-refresh', expiresAt: Date.now() + 86_400_000,
    device: 'urn:ci:device:made-up-hub', scan, account: 'Ada',
  }))
}

/** The page is the desktop app's, whose server is `hub`, at this computer's own address. */
export async function actAsDesktop(page: Page, hub: HubServer, { signedIn = true }: { signedIn?: boolean } = {}): Promise<void> {
  await page.addInitScript(() => {
    ;(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {}
  })
  await page.addInitScript(keepServer, { scan: hub.origin, token: signedIn ? HUB_TOKEN : null })
}

/** What the phone's own share sheet was handed. */
export interface Shared { name: string, text: string }

/** The page is the Android app's, whose server is {@link PHONE_SCAN}, answered by `hub`. */
export async function actAsPhone(page: Page, hub: HubServer, { signedIn = true }: { signedIn?: boolean } = {}): Promise<{ shared(): Promise<Shared[]> }> {
  await page.route(`${PHONE_SCAN}/**`, async (route) => {
    const response = await route.fetch({ url: route.request().url().replace(PHONE_SCAN, hub.origin), maxRedirects: 0 })
    // Playwright lets every page read what it answers unless the answer says otherwise, as the Hub's own do to a phone's.
    await route.fulfill({ response, headers: { 'access-control-allow-origin': 'https://hub.example.test', ...response.headers() } })
  })
  // The app's own HTTP, which has no rule about origins and does not follow a redirect it is asked not to.
  await page.exposeFunction('hubNativeGet', async (url: string) => {
    const response = await fetch(url.replace(PHONE_SCAN, hub.origin), { redirect: 'manual' })
    return { status: response.status, headers: {}, url, data: await response.text() }
  })
  await page.addInitScript(() => {
    const shared: Array<{ name: string, text: string }> = []
    const w = window as unknown as Record<string, unknown> & { hubNativeGet(url: string): Promise<unknown> }
    w.hubShared = shared
    let prepared: { name: string, text: string } | null = null
    w.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        CapacitorHttp: { request: ({ url }: { url: string }) => w.hubNativeGet(url) },
        ScanExport: {
          prepare: async ({ name, base64 }: { name: string, base64: string }) => {
            prepared = { name, text: atob(base64) }
            return { uri: `file:///cache/${name}` }
          },
        },
        Share: { share: async ({ files }: { files: string[] }) => { if (prepared && files.length === 1) shared.push(prepared) } },
      },
    }
  })
  await page.addInitScript(keepServer, { scan: PHONE_SCAN, token: signedIn ? HUB_TOKEN : null })
  return { shared: () => page.evaluate(() => (window as unknown as { hubShared: Shared[] }).hubShared) }
}
