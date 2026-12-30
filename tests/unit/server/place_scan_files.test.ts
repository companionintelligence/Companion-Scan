/**
 * A scan's files under its Place (server/world/place_scan_files.ts), as a person who opened the Place by a share link reads
 * them. With sign-in on, `/scans/<file>` asks for a Companion session, which a link holder has none of; the link's token reads
 * the same files through `GET /worlds/:slug/scans/...`: the GLB and the optimizer's copies, the trained splat in each form, the
 * layers, the floor plan, and the files the editor's detection layers read. Run against the real server, with sign-in on.
 *
 *   node --experimental-strip-types --no-warnings --test tests/unit/server/place_scan_files.test.ts
 */
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { Hono } from 'hono'
import { assert, assertEquals, assertFalse, assertMatch, assertStringIncludes } from './assert.ts'
import { registerPlaceScanFileRoutes, type PlaceScanFileDeps } from '../../../server/world/place_scan_files.ts'
import { PLACE_SCAN_ARTIFACT_SUFFIXES, placeScanFileOwner, placeScanFilePath, placeSequenceOwner } from '../../../src/shared/place-scan-files.ts'
import { builtWorldTokens, companionSession, SIGN_IN_ON, startServer, TEST_EMAIL, type RunningServer } from './server_core_harness.ts'

const FILE = '1800000000000_home-walk.glb'
const BASE = FILE.replace(/\.glb$/, '')
const OFFICE = '1800000000100_office-walk.glb'
const OFFICE_BASE = OFFICE.replace(/\.glb$/, '')
const SLUG = 'project-p1'

const bytes = (seed: number, length = 600): Uint8Array => new Uint8Array(length).fill(seed)
const text = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value))
const FLOOR_SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>')
const DXF = new TextEncoder().encode('0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n')
/** A run record that names where it ran, as a runner's does: what the route serves has the folders cut to file names. */
const TRAIN = { status: 'ok', gaussianCount: 5, workdir: `/srv/scan/runs/${BASE}/solve` }

interface Served {
  /** The name after /worlds/:slug/scans/, and the bytes on disk. */
  name: string
  body: Uint8Array
  type: RegExp
}

/** Every kind of file the Place serves beside the scan, as the editor asks for it. */
const SERVED: Served[] = [
  { name: FILE, body: bytes(1), type: /^model\/gltf-binary/ },
  { name: `${BASE}.opt.glb`, body: bytes(2), type: /^model\/gltf-binary/ },
  { name: `${BASE}.lod1.glb`, body: bytes(3), type: /^model\/gltf-binary/ },
  { name: `${BASE}.lidar.glb`, body: bytes(4), type: /^model\/gltf-binary/ },
  { name: `${BASE}.splat.glb`, body: bytes(5), type: /^model\/gltf-binary/ },
  { name: `${BASE}.splat.ply`, body: bytes(6, 2048), type: /^application\/octet-stream/ },
  { name: `${BASE}.compressed.ply`, body: bytes(7), type: /^application\/octet-stream/ },
  { name: `${BASE}.sog`, body: bytes(8), type: /^application\/octet-stream/ },
  { name: `${BASE}.floor-plan.svg`, body: FLOOR_SVG, type: /^image\/svg\+xml/ },
  { name: `${BASE}.floor-plan.dxf`, body: DXF, type: /^image\/vnd\.dxf/ },
]

/** The JSON files, by suffix: the route serves them as JSON. */
const JSON_SUFFIXES = PLACE_SCAN_ARTIFACT_SUFFIXES.filter((suffix) => suffix.endsWith('.json'))

/** A file the Place does not serve: still on disk, and only reachable with a session on `/scans`. */
const NOT_SERVED = [
  `${BASE}.json`,
  `${BASE}.splat-train.log`,
  `${BASE}.roomplan.json`,
  `${BASE}.lingbot.glb`,
  `${BASE}.depth-reconstruct.manifest.json`,
  `${BASE}.layers.json`,
]

const place = (id: string, name: string) => ({ projectId: id, name, createdAt: 1, updatedAt: 1, floors: [] })

async function seedScan(scansDir: string, file: string, projectId: string, extra: Record<string, unknown> = {}): Promise<void> {
  await fs.writeFile(`${scansDir}/${file}`, bytes(1))
  await fs.writeFile(`${scansDir}/${file.replace(/\.glb$/, '.json')}`, JSON.stringify({ projectId, scanName: file, capturedAt: '2026-11-10T18:00:00.000Z', ...extra }))
}

async function homeWithFiles(env: Record<string, string>): Promise<RunningServer> {
  return startServer(env, async ({ root, scansDir, projectsFile }) => {
    await fs.writeFile(projectsFile, JSON.stringify([place('p1', 'Test Home'), place('p2', 'Test Office')]))
    // The sidecar names who made the scan: the one file here that no token of the Place may read.
    await seedScan(scansDir, FILE, 'p1', { owner: { sub: 'sub-1', email: TEST_EMAIL } })
    await seedScan(scansDir, OFFICE, 'p2')
    for (const { name, body } of SERVED) if (name !== FILE) await fs.writeFile(`${scansDir}/${name}`, body)
    for (const suffix of JSON_SUFFIXES) await fs.writeFile(`${scansDir}/${BASE}${suffix}`, text(suffix.includes('splat-train') ? TRAIN : { suffix, status: 'ok' }))
    await fs.writeFile(`${scansDir}/${BASE}.manifest.json`, text({ artifacts: { optimized: { filename: `${BASE}.opt.glb`, bytes: 600, draco: true, quantized: true }, lods: [{ filename: `${BASE}.lod1.glb`, bytes: 600, points: 10, voxelM: 0.1 }] } }))
    await fs.mkdir(`${scansDir}/${BASE}.4d`)
    await fs.writeFile(`${scansDir}/${BASE}.4d/frame-00000.sog`, bytes(9))
    await fs.writeFile(`${scansDir}/${BASE}.4d/notes.txt`, 'not a frame')
    await fs.mkdir(`${scansDir}/${BASE}.crops`)
    await fs.writeFile(`${scansDir}/${BASE}.crops/obj1.jpg`, bytes(10))
    // The layers: an index, and a file for each record.
    const record = (type: string, file: string) => ({
      id: type, type, layerType: type === 'lidar-points' ? 'points' : 'splat', file, node: type, encoding: type === 'lidar-points' ? 'gltf-points' : 'KHR_gaussian_splatting',
      frame: 'scan', units: 'm', producer: 'test', count: 3, createdAt: '2026-12-05T10:00:00.000Z', source: { job: 'depth-reconstruct' },
    })
    await fs.writeFile(`${scansDir}/${BASE}.layers.json`, JSON.stringify({ scan: FILE, layers: [record('lidar-points', `${BASE}.lidar.glb`), record('gaussian-splat', `${BASE}.splat.glb`)] }))
    for (const name of NOT_SERVED) if (!(await fs.stat(`${scansDir}/${name}`).then(() => true, () => false))) await fs.writeFile(`${scansDir}/${name}`, text({ owner: TEST_EMAIL }))
    // Beside the scans folder, which no name may reach.
    await fs.writeFile(`${root}/escape.floor-plan.json`, text({ secret: 'outside' }))
    await fs.writeFile(`${scansDir}/${OFFICE_BASE}.splat.ply`, bytes(11))
    await fs.writeFile(`${scansDir}/${OFFICE_BASE}.floor-plan.json`, text({ office: true }))
  })
}

/** Reads the Place's world, which builds it on first use, and the tokens of its members. */
async function placeTokens(server: RunningServer, slug = SLUG): Promise<Record<string, string>> {
  return await builtWorldTokens(server, slug)
}

/** Every path of the Place that serves a file, for one scan: what the editor may ask for. */
function placePaths(base = BASE): string[] {
  return [
    ...SERVED.map(({ name }) => `/worlds/${SLUG}/scans/${encodeURIComponent(name)}`),
    ...JSON_SUFFIXES.map((suffix) => `/worlds/${SLUG}/scans/${encodeURIComponent(`${base}${suffix}`)}`),
    `/worlds/${SLUG}/scans/${encodeURIComponent(`${base}.glb`)}/manifest`,
    `/worlds/${SLUG}/scans/${encodeURIComponent(`${base}.glb`)}/layers`,
    `/worlds/${SLUG}/scans/${encodeURIComponent(`${base}.4d`)}/frame-00000.sog`,
  ]
}

test('sign-in on: a view, comment or edit link reads every kind of scan file through the Place, and /scans still asks for a session', async () => {
  const server = await homeWithFiles(SIGN_IN_ON)
  try {
    const tokens = await placeTokens(server)
    for (const role of ['viewer', 'commenter', 'editor', 'owner']) {
      const token = tokens[role]!
      for (const { name, body, type } of SERVED) {
        const reply = await server.get(`/worlds/${SLUG}/scans/${encodeURIComponent(name)}`, { token })
        assertEquals(reply.status, 200, `${role} ${name}: ${reply.text.slice(0, 200)}\n${server.log()}`)
        assertEquals([...reply.body], [...body], `${role} ${name}: the file's own bytes`)
        assertMatch(reply.headers.get('content-type') ?? '', type, `${role} ${name}`)
        assertFalse(/public/.test(reply.headers.get('cache-control') ?? ''), `${role} ${name}: no shared cache keeps it`)
      }
      for (const suffix of JSON_SUFFIXES) {
        const reply = await server.get(`/worlds/${SLUG}/scans/${encodeURIComponent(`${BASE}${suffix}`)}`, { token })
        assertEquals(reply.status, 200, `${role} ${suffix}: ${reply.text}`)
        assertMatch(reply.headers.get('content-type') ?? '', /^application\/json/)
        assertEquals(reply.json<{ status: string }>().status, 'ok', `${role} ${suffix}`)
      }
    }
    const viewer = { token: tokens['viewer']! }
    // The same bytes the session-guarded route gives, so the editor sees one file by either route.
    const session = { bearer: await companionSession() }
    for (const name of [`${BASE}.splat.ply`, `${BASE}.floor-plan.svg`, `${BASE}.splat-train.manifest.json`, `${BASE}.opt.glb`]) {
      const own = await server.get(`/scans/${encodeURIComponent(name)}`, session)
      const through = await server.get(`/worlds/${SLUG}/scans/${encodeURIComponent(name)}`, viewer)
      assertEquals(own.status, 200, name)
      assertEquals([through.status, [...through.body]], [200, [...own.body]], name)
      assertEquals(through.headers.get('content-security-policy'), own.headers.get('content-security-policy'), `${name}: the drawing runs nothing`)
      assertEquals((await server.get(`/scans/${encodeURIComponent(name)}`, viewer)).status, 401, `${name}: /scans takes no world token`)
    }
    // A run record's folder is cut to a file name, as /scans does it.
    const train = await server.get(`/worlds/${SLUG}/scans/${encodeURIComponent(`${BASE}.splat-train.manifest.json`)}`, viewer)
    assertFalse(train.text.includes('/srv/scan'), train.text)
    // The manifest and the layer list, with the layer files they name.
    const manifest = await server.get(`/worlds/${SLUG}/scans/${encodeURIComponent(FILE)}/manifest`, viewer)
    assertEquals(manifest.json<{ artifacts: { optimized: { filename: string } } }>().artifacts.optimized.filename, `${BASE}.opt.glb`)
    const layers = await server.get(`/worlds/${SLUG}/scans/${encodeURIComponent(FILE)}/layers`, viewer)
    assertEquals(layers.status, 200, layers.text)
    assertEquals(layers.json<{ scan: string; layers: Array<{ file: string }> }>().layers.map((layer) => layer.file), [`${BASE}.lidar.glb`, `${BASE}.splat.glb`])
    // A person's 4D sequence.
    const frame = await server.get(`/worlds/${SLUG}/scans/${BASE}.4d/frame-00000.sog`, viewer)
    assertEquals([frame.status, [...frame.body]], [200, [...bytes(9)]])
    // A part of a splat, as a viewer asks for one.
    const part = await server.get(`/worlds/${SLUG}/scans/${encodeURIComponent(`${BASE}.splat.ply`)}`, { ...viewer, headers: { Range: 'bytes=0-9' } })
    assertEquals([part.status, part.body.length], [206, 10])
    // The editor's address for each file is the Place's route for it.
    for (const { name } of SERVED) assertEquals(placeScanFilePath(`/scans/${encodeURIComponent(name)}`, SLUG), `/worlds/${SLUG}/scans/${encodeURIComponent(name)}`)
  } finally {
    await server.stop()
  }
})

test('sign-in on: no token, another Place\'s token, a made-up token and a role below a viewer read nothing; an account signed in reads as a viewer', async () => {
  const server = await homeWithFiles(SIGN_IN_ON)
  try {
    const tokens = await placeTokens(server)
    const other = await placeTokens(server, 'project-p2')
    const paths = placePaths()
    for (const path of paths) {
      assertEquals((await server.get(path)).status, 401, `${path}: no token and no session`)
      assertEquals((await server.get(path, { token: other['owner']! })).status, 403, `${path}: another Place's owner token`)
      assertEquals((await server.get(path, { token: 'made-up-token' })).status, 403, `${path}: a token no member holds`)
    }
    // The GLB's own route says what a role below a viewer gets; every other file is answered the same.
    const scannerGlb = (await server.get(paths[0]!, { token: tokens['scanner']! })).status
    assertEquals(scannerGlb, 403, 'a scanner link may send scans, not read them')
    for (const path of paths) assertEquals((await server.get(path, { token: tokens['scanner']! })).status, scannerGlb, `${path}: as the GLB's route`)
    // A signed-in account holds a role on every Place, so it reads through the Place with no link at all.
    const cookie = `cs_session=${encodeURIComponent(await companionSession())}`
    for (const path of paths) assertEquals((await server.get(path, { cookie })).status, 200, `${path}: a signed-in account`)
    // The scan's own session-guarded routes are unchanged.
    assertEquals((await server.get(`/scans/${encodeURIComponent(`${BASE}.splat.ply`)}`, { token: tokens['owner']! })).status, 401)
  } finally {
    await server.stop()
  }
})

test('a name no scan of the Place accounts for is not served: another Place\'s scan, a file of a scan the world borrowed, and what the Place never serves', async () => {
  const server = await homeWithFiles(SIGN_IN_ON)
  try {
    const tokens = await placeTokens(server)
    const viewer = { token: tokens['viewer']! }
    const under = (name: string, suffix = '') => `/worlds/${SLUG}/scans/${encodeURIComponent(name)}${suffix}`
    // The office's scan is on disk but not in this Place's world.
    for (const path of [under(OFFICE), under(`${OFFICE_BASE}.splat.ply`), under(`${OFFICE_BASE}.floor-plan.json`), under(OFFICE, '/layers'), under(OFFICE, '/manifest')]) {
      assertEquals((await server.get(path, viewer)).status, 404, path)
    }
    // A world that is no Place's still lists, in its file, a scan filed under a Place (a world an older build saved), and serves
    // none of its files: the rule the GLB's route keeps, and the agent's reads.
    const defaults = await builtWorldTokens(server, 'default')
    const home = JSON.parse(await fs.readFile(`${server.worldsDir}/${SLUG}.json`, 'utf8')) as { scans: Array<{ filename: string }> }
    const borrowed = home.scans.find((scan) => scan.filename === FILE)
    assert(borrowed !== undefined, 'the Place\'s world lists its scan')
    const file = `${server.worldsDir}/default.json`
    const world = JSON.parse(await fs.readFile(file, 'utf8')) as { scans: Array<{ filename: string }> }
    world.scans.push(borrowed)
    await fs.writeFile(file, JSON.stringify(world, null, 2))
    assertEquals((await server.get('/worlds/default', { token: defaults['viewer']! })).status, 200)
    assert((await fs.readFile(file, 'utf8')).includes(FILE), 'the saved row stays, so the route is asked about it')
    for (const path of placePaths().map((path) => path.replace(`/worlds/${SLUG}/`, '/worlds/default/'))) {
      assertEquals((await server.get(path, { token: defaults['viewer']! })).status, 404, `${path}: listed here, filed under a Place`)
    }
    assertEquals((await server.get(under(FILE), viewer)).status, 200, 'and the Place\'s own world serves it')
    // Files that stay behind the session: the sidecar that names who made the scan, the solver's log, a layer index and the rest.
    for (const name of NOT_SERVED) {
      const reply = await server.get(under(name), viewer)
      assertEquals(reply.status, 404, name)
      assertFalse(reply.text.includes(TEST_EMAIL), name)
    }
    assertEquals((await server.get(under(`${BASE}.crops`, '/obj1.jpg'), viewer)).status, 404, 'a crop is not a frame')
    assertEquals((await server.get(under(`${BASE}.4d`, '/notes.txt'), viewer)).status, 404, 'nor is any other file of the sequence\'s folder')
    // A scan that does not exist, and the files named for one.
    for (const name of ['ghost.glb', 'ghost.splat.ply', 'ghost.floor-plan.svg', 'ghost.opt.glb']) assertEquals((await server.get(under(name), viewer)).status, 404, name)
    assertEquals((await server.get(under('ghost.glb', '/layers'), viewer)).status, 404)
    assertEquals((await server.get(under('ghost.4d', '/frame-00000.sog'), viewer)).status, 404)
    // The layer list and the manifest are a scan's own: a file made from it has none.
    assertEquals((await server.get(under(`${BASE}.opt.glb`, '/layers'), viewer)).status, 404)
    // A file the Place lists a scan for, that the scan never had.
    assertEquals((await server.get(under(`${BASE}.floor-plan.manifest.json`), viewer)).status, 200)
    await fs.rm(`${server.scansDir}/${BASE}.floor-plan.svg`)
    assertEquals((await server.get(under(`${BASE}.floor-plan.svg`), viewer)).status, 404)
  } finally {
    await server.stop()
  }
})

test('no name reaches a file outside the scans folder, however it is written', async () => {
  const server = await homeWithFiles(SIGN_IN_ON)
  try {
    const tokens = await placeTokens(server)
    const viewer = { token: tokens['viewer']! }
    const names = [
      '..%2Fescape.floor-plan.json',
      '%2e%2e%2fescape.floor-plan.json',
      '..%5Cescape.floor-plan.json',
      `${BASE}.floor-plan.json%2F..%2F..%2Fescape.floor-plan.json`,
      `${BASE}%2F..%2F..%2Fescape.floor-plan.json`,
      '%2Fetc%2Fhosts.floor-plan.json',
      '.hidden.floor-plan.json',
      `${BASE}.floor-plan.json%00.svg`,
      `${BASE}.floor-plan.json%00`,
      `${BASE}.floor-plan.json%0a`,
      `${BASE}.floor-plan.json%`,
      '',
    ]
    for (const name of names) {
      for (const path of [`/worlds/${SLUG}/scans/${name}`, `/worlds/${SLUG}/scans/${name}/layers`, `/worlds/${SLUG}/scans/${name}/manifest`, `/worlds/${SLUG}/scans/${name}/frame-00000.sog`, `/worlds/${SLUG}/scans/${BASE}.4d/${name}`]) {
        const reply = await server.get(path, viewer)
        assert(reply.status >= 400 && reply.status < 500, `${path}: ${reply.status} ${reply.text.slice(0, 120)}`)
        assertFalse(reply.text.includes('outside'), `${path} serves a file beside the scans folder`)
      }
    }
  } finally {
    await server.stop()
  }
})

test('sign-in off: the Place serves the files as it serves the GLB, with no token on an open install and with one', async () => {
  const server = await homeWithFiles({})
  try {
    const tokens = await placeTokens(server)
    for (const path of placePaths()) {
      const anonymous = await server.get(path)
      assertEquals(anonymous.status, 200, `${path}: ${anonymous.text.slice(0, 120)}`)
      assertEquals((await server.get(path, { token: tokens['viewer']! })).status, 200, path)
      assertEquals((await server.get(path, { token: 'made-up-token' })).status, 403, path)
    }
    assertEquals((await server.get(`/worlds/${SLUG}/scans/${encodeURIComponent(`${BASE}.json`)}`)).status, 404, 'the sidecar is still not a Place file')
  } finally {
    await server.stop()
  }
})

test('the names: which scan a file belongs to, and the 4D folder\'s', () => {
  const scans = [FILE, 'a.b.glb', 'room.splat.glb']
  const owner = (name: string) => placeScanFileOwner(name, scans)
  assertEquals(owner(FILE), FILE)
  assertEquals(owner(`${BASE}.splat.ply`), FILE)
  assertEquals(owner(`${BASE}.opt.glb`), FILE)
  assertEquals(owner(`${BASE}.lod12.glb`), FILE)
  assertEquals(owner('a.b.splat.ply'), 'a.b.glb', 'the longest base a scan accounts for')
  assertEquals(owner('a.b.floor-plan.svg'), 'a.b.glb')
  assertEquals(owner('room.splat.glb'), 'room.splat.glb', 'a scan that is itself named like a layer is its own')
  for (const name of [`${BASE}.json`, `${BASE}.lingbot.glb`, `${BASE}.splat-train.log`, `${BASE}.roomplan.json`, `${BASE}.crops`, 'ghost.splat.ply', '.splat.ply', '.glb', `${BASE}.glb.splat.ply`, `${BASE}.floor-plan.exe`]) {
    assertEquals(owner(name), null, name)
  }
  assertEquals(placeSequenceOwner(`${BASE}.4d`, scans), FILE)
  assertEquals(placeSequenceOwner('.4d', scans), null)
  assertEquals(placeSequenceOwner(`${BASE}`, scans), null)
  assertEquals(placeSequenceOwner('ghost.4d', scans), null)
})

/**
 * What the route does with the scan's state, asked in this process with the handlers replaced by stubs: a scan whose deletion
 * has been asked for is not served by any of the routes, and the checks run in the order that tells an outsider nothing.
 */
function appWith(overrides: Partial<PlaceScanFileDeps> = {}) {
  const calls: string[] = []
  const world = { scans: [{ filename: FILE }], projectId: 'p1' } as never
  const answer = (what: string) => (_c: unknown, ...rest: unknown[]) => { calls.push(`${what}:${rest.join(':')}`); return Promise.resolve(new Response(what)) }
  const deps: PlaceScanFileDeps = {
    findWorld: async (slug) => (slug === 'known' ? world : null),
    worldNotFound: { error: 'World not found' },
    viewerDenial: async (c) => (c.req.query('token') === 'yes' ? null : new Response('denied', { status: 401 })),
    safeName: (raw) => (raw && !raw.includes('/') && !raw.startsWith('.') ? raw : null),
    filedUnderPlace: async () => true,
    scanIsBeingDeleted: () => false,
    glb: (name) => { calls.push(`glb:${name}`); return Promise.resolve(new Response('glb')) },
    artifact: answer('artifact') as never,
    optimizationManifest: answer('manifest') as never,
    layers: answer('layers') as never,
    sequenceFrame: answer('frame') as never,
    ...overrides,
  }
  const app = new Hono()
  registerPlaceScanFileRoutes(app, deps)
  // Registered after, as the placement route is in main.ts: the sequence route passes on what is not its own.
  app.get('/worlds/:slug/scans/:scanId/geo-pose', (c) => c.text('geo-pose'))
  const get = async (path: string) => {
    const reply = await app.request(path)
    return { status: reply.status, text: await reply.text() }
  }
  return { get, calls }
}

test('a scan being deleted is served by none of the routes, and nothing is read before the gate has answered', async () => {
  const paths = [
    `/worlds/known/scans/${BASE}.glb`, `/worlds/known/scans/${BASE}.opt.glb`, `/worlds/known/scans/${BASE}.splat.ply`, `/worlds/known/scans/${BASE}.floor-plan.svg`,
    `/worlds/known/scans/${FILE}/manifest`, `/worlds/known/scans/${FILE}/layers`, `/worlds/known/scans/${BASE}.4d/frame-00001.ply`,
  ].map((path) => `${path}?token=yes`)
  const open = appWith()
  for (const path of paths) assertEquals((await open.get(path)).status, 200, path)
  const deleting = appWith({ scanIsBeingDeleted: (filename) => filename === FILE })
  for (const path of paths) assertEquals(await deleting.get(path), { status: 404, text: JSON.stringify({ error: 'Scan not found' }) }, path)
  assertEquals(deleting.calls, [], 'nothing was read')
  const other = appWith({ scanIsBeingDeleted: (filename) => filename === 'another.glb' })
  for (const path of paths) assertEquals((await other.get(path)).status, 200, `${path}: another scan's deletion does not stop this one`)
  // A scan filed under another Place is not served, and says no more than a scan that is not there.
  const elsewhere = appWith({ filedUnderPlace: async () => false })
  for (const path of paths) assertEquals((await elsewhere.get(path)).status, 404, path)
  assertEquals(elsewhere.calls, [])
  // The gate answers first: a stranger learns nothing of which scans exist, or are being deleted.
  const stranger = appWith({ scanIsBeingDeleted: () => true })
  assertEquals((await stranger.get(`/worlds/known/scans/${BASE}.splat.ply`)).status, 401)
  assertEquals((await stranger.get('/worlds/ghost/scans/x.glb?token=yes')).status, 404)
  assertEquals(stranger.calls, [])
  // The routes of a scan's placement and details are still reached: the sequence route passes on what is not its own.
  assertEquals(await open.get(`/worlds/known/scans/scan-1/geo-pose?token=yes`), { status: 200, text: 'geo-pose' })
})

test('main.ts hands the routes the gate, the deletion state and the handlers the /scans routes use', async () => {
  const main = await fs.readFile(new URL('../../../server/main.ts', import.meta.url), 'utf8')
  const start = main.indexOf('registerPlaceScanFileRoutes(app, {')
  const wiring = main.slice(start, main.indexOf('\n})', start))
  assert(start > 0 && wiring.length > 0, 'registered once')
  assertEquals(main.split('registerPlaceScanFileRoutes(app,').length - 1, 1)
  assertMatch(wiring, /viewerDenial: async \(c, world\) => \(await worldAccess\(c, world, 'viewer'\)\)\.denied,/, 'a viewer, as the GLB\'s route asked')
  assertMatch(wiring, /safeName: safeScanName,/)
  // The rule lives in one function (filedUnderWorldPlace), which the keyframe check (listsScanOfWalk), the frames and the
  // inventory ask too.
  assertMatch(wiring, /filedUnderPlace: scanFiledUnderWorldPlace,/, 'filed under the Place')
  const filedStart = main.indexOf('async function scanFiledUnderWorldPlace(')
  const filed = main.slice(filedStart, main.indexOf('\n}', filedStart))
  assert(filedStart > 0, 'one function says whether a scan is filed under a world\'s Place')
  assertMatch(filed, /return filedUnderWorldPlace\(world, await ownershipRecord\(scanMetaPath\(filename\)\)\)/, 'by the scan\'s own sidecar')
  assertMatch(filed, /if \(error instanceof OwnershipUnavailable\) return false/, 'a sidecar there but unreadable files it nowhere')
  const walkStart = main.indexOf('async function listsScanOfWalk(')
  assert(walkStart > 0, 'the keyframe check')
  assertMatch(main.slice(walkStart, main.indexOf('\n}', walkStart)), /filedUnderWorldPlace\(world, sidecar\) && !isAnotherAccountsWalk\(sidecar, walk\)/, 'one read of the sidecar for both rules')
  const ruleStart = main.indexOf('function filedUnderWorldPlace(')
  assertMatch(main.slice(ruleStart, main.indexOf('\n}', ruleStart)), /belongsToWorldProject\(world\.projectId \?\? null, scanProjectId\(sidecar \?\? \{\}\)\)/)
  assertMatch(wiring, /scanIsBeingDeleted,\n/)
  for (const [dep, handler] of [['glb', 'scanGlbResponse'], ['artifact', 'servedScanArtifact'], ['optimizationManifest', 'servedOptimizationManifest'], ['layers', 'servedScanLayers'], ['sequenceFrame', 'servedScanFolderFile']]) {
    assertMatch(wiring, new RegExp(`${dep}: ${handler},`), `${dep} is what /scans serves`)
    assertStringIncludes(main, `function ${handler}(`)
  }
  assertMatch(main, /app\.get\('\/scans\/:filename\/manifest', \(c\) => servedOptimizationManifest\(c, c\.req\.param\('filename'\)\)\)/)
  assertMatch(main, /app\.get\('\/scans\/:filename\/layers', \(c\) => servedScanLayers\(c, c\.req\.param\('filename'\)\)\)/)
  assertMatch(main, /app\.get\('\/scans\/:base\/:frame', \(c\) => servedScanFolderFile\(c, c\.req\.param\('base'\), c\.req\.param\('frame'\)\)\)/)
  assertMatch(main, /\(c\) => servedScanArtifact\(c, c\.req\.param\('filename'\)\)\)/)
})

test('every suffix the Place lists is one /scans serves, so a name the editor asks for is never answered "invalid"', async () => {
  const server = await homeWithFiles(SIGN_IN_ON)
  try {
    const session = { bearer: await companionSession() }
    for (const suffix of PLACE_SCAN_ARTIFACT_SUFFIXES) {
      const reply = await server.get(`/scans/${encodeURIComponent(`${BASE}${suffix}`)}`, session)
      assertEquals(reply.status, 200, `${suffix}: ${reply.text.slice(0, 120)}`)
    }
  } finally {
    await server.stop()
  }
})
