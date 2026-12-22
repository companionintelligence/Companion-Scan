/**
 * EA-02: with sign-in on, a view, comment or edit link opened the Place and showed no 3D. The editors loaded each scan
 * from /scans/*, which asks for a Companion session, and a link holder has none. The link's token may read each scan's
 * GLB, and the files beside it, through the Place (GET /worlds/:slug/scans/:filename, server/world/place_scan_files.ts), so
 * that is where the editors go when /scans refuses them (src/viewer/world-rules.ts). Run against the real server, with
 * sign-in on, as a link opens it. The other files (the splat, the floor plan) are in editor_place_scan_files.test.ts.
 *
 * Also here: that both editors take the GLB's address from that rule, read in their source because neither can be
 * imported, and what a scan that failed to load says about it.
 *
 *   node --test tests/unit/server/editor_share_scans.test.ts
 */
import { assert, assertEquals, assertFalse, assertMatch } from './assert.ts'
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import * as THREE from 'three'
import { addAccessToken } from '../../../src/shared/access-token.ts'
import { errorWords, fullScanGlbPath, isMissingFile, previewScanGlb, readScanSource, scanFilePath, scanGlbPath, scanLoadFailureText, splatLoadFailureText } from '../../../src/viewer/world-rules.ts'
import { companionSession, SIGN_IN_ON, startServer, worldTokens, type RunningServer } from './server_core_harness.ts'

const FILE = '1800000000000_home-walk.glb'
const GLB = new Uint8Array(2048).fill(7)
const OPTIMIZED = new Uint8Array(512).fill(8)
const PREVIEW = new Uint8Array(128).fill(9)

/** A Place with one stored scan, as an upload leaves it: its GLB and its sidecar, and the optimizer's files when asked for. */
async function placeWithAScan(env: Record<string, string>, optimized = false): Promise<RunningServer> {
  return startServer(env, async ({ scansDir, projectsFile }) => {
    await fs.writeFile(projectsFile, JSON.stringify([{ projectId: 'p1', name: 'Test Home', createdAt: 1, updatedAt: 1, floors: [] }]))
    await fs.writeFile(`${scansDir}/${FILE}`, GLB)
    await fs.writeFile(`${scansDir}/${FILE.replace(/\.glb$/, '.json')}`, JSON.stringify({ projectId: 'p1', scanName: 'Home walk', capturedAt: '2026-11-10T18:00:00.000Z' }))
    if (!optimized) return
    const base = FILE.replace(/\.glb$/, '')
    await fs.writeFile(`${scansDir}/${base}.opt.glb`, OPTIMIZED)
    await fs.writeFile(`${scansDir}/${base}.lod1.glb`, PREVIEW)
    await fs.writeFile(`${scansDir}/${base}.manifest.json`, JSON.stringify({
      artifacts: {
        optimized: { filename: `${base}.opt.glb`, bytes: OPTIMIZED.length, draco: true, quantized: true },
        lods: [{ filename: `${base}.lod1.glb`, bytes: PREVIEW.length, points: 10, voxelM: 0.1 }],
      },
    }))
  })
}

/** A browser's session cookie: with sign-in on, a Place's world reads with it or with a link's token. */
const signedIn = async (): Promise<string> => `cs_session=${encodeURIComponent(await companionSession())}`

/** The server's Place world as a page holding `token`, or signed in with `cookie`, reads it, and the scan in it. */
async function openPlace(server: RunningServer, token: string | null, cookie?: string) {
  const read = await server.get('/worlds/project-p1', { ...(token ? { token } : {}), ...(cookie ? { cookie } : {}) })
  assertEquals(read.status, 200, `${read.text}\n${server.log()}`)
  const world = read.json<{ shareSlug: string; scans: Array<{ filename: string; glbUrl: string }> }>()
  const scan = world.scans.find((s) => s.filename === FILE)
  assert(scan, `the Place lists its scan: ${read.text}`)
  return { world, scan }
}

/**
 * What both editors do for one scan (readScanSource): ask for the manifest, note whether /scans refused this page, and
 * load the GLB from where the rule says. `oldPath` is what they asked for before.
 */
async function loadScan(server: RunningServer, token: string | null, cookie?: string) {
  const { world, scan } = await openPlace(server, token, cookie)
  const opts = cookie ? { cookie } : {}
  const source = await readScanSource(
    scan,
    async (path) => {
      const reply = await server.get(addAccessToken(path, token ?? ''), opts)
      return new Response(reply.body as BodyInit, { status: reply.status })
    },
    () => ({ worldSlug: world.shareSlug, linkToken: token !== null, scansRefused: false }),
  )
  const glb = await server.get(addAccessToken(source.glbPath, token ?? ''), opts)
  return { ...source, glb, oldPath: await server.get(addAccessToken(fullScanGlbPath(scan, source.manifest), token ?? ''), opts) }
}

test('sign-in on: a view link holder, refused by /scans, loads each scan through the Place', async () => {
  const server = await placeWithAScan(SIGN_IN_ON)
  try {
    await openPlace(server, null, await signedIn())
    const tokens = await worldTokens(server, 'project-p1')
    for (const role of ['viewer', 'commenter', 'editor']) {
      const loaded = await loadScan(server, tokens[role]!)
      assertEquals(loaded.oldPath.status, 401, `${role}: what the editors asked for before refuses a link holder`)
      assertEquals(loaded.manifest, null, `${role}: the Place has no manifest for this scan`)
      assertEquals(previewScanGlb(loaded.manifest), null, `${role}: so no preview is asked for`)
      assertEquals(loaded.scansRefused, true, `${role}: the refusal is noted`)
      assertEquals(loaded.glbPath, `/worlds/project-p1/scans/${FILE}`)
      assertEquals(loaded.glb.status, 200, `${role}: ${loaded.glb.text.slice(0, 200)}`)
      assertEquals([...loaded.glb.body], [...GLB], `${role}: the scan's own GLB`)
    }
    // No token, no session: nothing is read, through the Place or otherwise.
    assertEquals((await server.get(`/worlds/project-p1/scans/${FILE}`)).status, 401)
    assertEquals((await server.get(`/scans/${FILE}`)).status, 401)
  } finally {
    await server.stop()
  }
})

test('sign-in on: a link holder reads the manifest, the optimizer\'s copy and its preview through the Place, as a signed-in person reads them from /scans', async () => {
  const server = await placeWithAScan(SIGN_IN_ON, true)
  try {
    await openPlace(server, null, await signedIn())
    const tokens = await worldTokens(server, 'project-p1')
    const base = FILE.replace(/\.glb$/, '')
    const viewer = tokens['viewer']!
    const loaded = await loadScan(server, viewer)
    assert(loaded.manifest !== null, 'the manifest is read')
    assertEquals(loaded.scansRefused, true, 'the refusal of /scans is noted')
    assertEquals(loaded.glbPath, `/worlds/project-p1/scans/${base}.opt.glb`)
    assertEquals([loaded.glb.status, [...loaded.glb.body]], [200, [...OPTIMIZED]])
    assertEquals(loaded.oldPath.status, 401, 'the optimizer\'s copy by its own address is refused a link holder')
    const preview = previewScanGlb(loaded.manifest)!
    const through = scanFilePath(preview.path, { worldSlug: 'project-p1', linkToken: true, scansRefused: true })
    assertEquals(through, `/worlds/project-p1/scans/${base}.lod1.glb`)
    const lod = await server.get(addAccessToken(through, viewer))
    assertEquals([lod.status, [...lod.body]], [200, [...PREVIEW]])
    // A signed-in person is not refused, so asks /scans for all of it, with a link token or without one.
    const cookie = `cs_session=${encodeURIComponent(await companionSession())}`
    for (const token of [viewer, null]) {
      const own = await loadScan(server, token, cookie)
      assertEquals([own.scansRefused, own.glbPath], [false, `/scans/${base}.opt.glb`])
      assertEquals([own.glb.status, [...own.glb.body]], [200, [...OPTIMIZED]])
    }
  } finally {
    await server.stop()
  }
})

test('sign-in on: a signed-in person keeps reading /scans, with a link token or without one', async () => {
  const server = await placeWithAScan(SIGN_IN_ON)
  try {
    await openPlace(server, null, await signedIn())
    const tokens = await worldTokens(server, 'project-p1')
    const cookie = `cs_session=${encodeURIComponent(await companionSession())}`
    for (const token of [tokens['owner']!, null]) {
      const loaded = await loadScan(server, token, cookie)
      assertEquals(loaded.scansRefused, false)
      assertEquals(loaded.glbPath, `/scans/${FILE}`, 'the scan\'s own address, so the optimized copy and previews are used when there are any')
      assertEquals(loaded.glb.status, 200, loaded.glb.text.slice(0, 200))
    }
  } finally {
    await server.stop()
  }
})

test('sign-in off: nothing is refused, so nothing changes', async () => {
  const server = await placeWithAScan({})
  try {
    await openPlace(server, null)
    const tokens = await worldTokens(server, 'project-p1')
    for (const token of [tokens['viewer']!, null]) {
      const loaded = await loadScan(server, token)
      assertEquals(loaded.scansRefused, false)
      assertEquals(loaded.glbPath, `/scans/${FILE}`)
      assertEquals(loaded.glb.status, 200, loaded.glb.text.slice(0, 200))
    }
  } finally {
    await server.stop()
  }
})

test('the rule: the Place\'s route only for a link token that /scans refused', () => {
  const scan = { filename: 'a b.glb', glbUrl: '/scans/a%20b.glb' }
  const manifest = { artifacts: { optimized: { filename: 'a b.opt.glb', bytes: 1, draco: true, quantized: true }, lods: [] } }
  const access = (linkToken: boolean, scansRefused: boolean) => ({ worldSlug: 'project-p 1', linkToken, scansRefused })
  assertEquals(scanGlbPath(scan, manifest, access(true, true)), '/worlds/project-p%201/scans/a%20b.opt.glb', 'encoded, and the optimizer\'s copy the manifest names')
  assertEquals(scanGlbPath(scan, null, access(true, true)), '/worlds/project-p%201/scans/a%20b.glb', 'encoded, and the scan\'s own GLB')
  for (const [linkToken, refused] of [[false, false], [false, true], [true, false]] as const) {
    assertEquals(scanGlbPath(scan, manifest, access(linkToken, refused)), '/scans/a%20b.opt.glb')
    assertEquals(scanGlbPath(scan, null, access(linkToken, refused)), '/scans/a%20b.glb')
  }
  // With no slug there is no Place to ask: the scan's own address, which says "sign in".
  assertEquals(scanGlbPath(scan, manifest, { worldSlug: '', linkToken: true, scansRefused: true }), '/scans/a%20b.opt.glb')
})

test('a refusal counts whether this scan met it or another did meanwhile, and nothing else counts as one', async () => {
  const scan = { filename: 'a.glb', glbUrl: '/scans/a.glb' }
  const throughPlace = '/worlds/project-p1/scans/a.glb'
  let pageRefused = false
  const access = () => ({ worldSlug: 'project-p1', linkToken: true, scansRefused: pageRefused })
  const answers = (status: number) => () => Promise.resolve(new Response('{}', { status }))
  const unreachable = () => Promise.reject(new TypeError('Failed to fetch'))

  for (const request of [answers(403), answers(404), answers(500), unreachable]) {
    const source = await readScanSource(scan, request, access)
    assertEquals([source.manifest, source.scansRefused, source.glbPath], [null, false, '/scans/a.glb'])
  }
  const own = await readScanSource(scan, answers(401), access)
  assertEquals([own.manifest, own.scansRefused, own.glbPath], [null, true, throughPlace])
  // This scan's request gets no answer, and another scan is refused while it is out.
  const other = await readScanSource(scan, () => { pageRefused = true; return unreachable() }, access)
  assertEquals([other.scansRefused, other.glbPath], [true, throughPlace])
})

test('both editors load the GLB from where readScanSource says, and the desktop editor remembers a refusal', async () => {
  const editor = await fs.readFile(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')
  const start = editor.indexOf('async function loadScanIntoWorld(')
  const load = editor.slice(start, editor.indexOf('\nfunction loadGlbRoot(', start))
  assert(start > 0 && load.length > 0, 'the desktop editor\'s scan load')
  assertMatch(load, /const source = await readScanSource\(/, 'asked through the shared rule')
  // The page's own flag goes in and comes out: the next scan and the events stream read it.
  assertMatch(load, /\(path\) => withTransientRetry\(\(\) => fetch\(withAccessToken\(path\)\)\),\n\s*scanAccess,\n/, 'what the page already knows')
  const access = editor.slice(editor.indexOf('function scanAccess('), editor.indexOf('\n}\n', editor.indexOf('function scanAccess(')))
  assertMatch(access, /linkToken: Boolean\(accessToken\), scansRefused \}/)
  // With no slug the Place's own route cannot be asked, and a link holder gets no 3D.
  assertMatch(access, /worldSlug: world\?\.shareSlug \?\? worldSlugFrom\(location\.search\),/)
  assertMatch(load, /if \(source\.scansRefused\) scansRefused = true\b/, 'and what this scan found')
  assertMatch(load, /await loadGlbRoot\(source\.glbPath\)/, 'the full GLB comes from where the rule says')
  assertMatch(load, /setScanStatus\(scan\.scanId, missingGeometry \? noGeometryStatus\(scan\.scanId\) : scanLoadFailureText\(message\)\)/, 'a failure is put in our own words')
  // A scan the server asks to have taken again is not waiting for a job, and its room is not said to be there.
  assertMatch(editor, /status === 'needs-rescan'\n\s*\? 'No 3D model\. Your server asks for this to be scanned again\.'/)
  assertMatch(editor, /placementVerdictOf\(scanPanopticLayers\.get\(scanId\) \?\? null, !hasNoModel\(scanId\)\)/)
  assertFalse(/\$\{message\}/.test(load), 'the loader\'s words are not put on screen')

  const headset = await fs.readFile(new URL('../../../src/viewer/xr-world.ts', import.meta.url), 'utf8')
  assertMatch(headset, /const source = await readScanSource\(/, 'the headset editor asks through the same rule')
  assertMatch(headset, /linkToken: this\.token !== ''/)
  assertMatch(headset, /worldSlug: this\.world\?\.shareSlug \?\? ''/)
  assertMatch(headset, /this\.loader\.loadAsync\(addAccessToken\(source\.glbPath, this\.token\)\)/)
})

test('the file\'s address is read when it is asked for, so a session that ended in between is seen', async () => {
  let pageRefused = false
  const source = await readScanSource(
    { filename: 'a.glb', glbUrl: '/scans/a.glb' },
    () => Promise.resolve(new Response('{}', { status: 404 })),
    () => ({ worldSlug: 'project-p1', linkToken: true, scansRefused: pageRefused }),
  )
  assertEquals(source.glbPath, '/scans/a.glb')
  pageRefused = true
  assertEquals(source.glbPath, '/worlds/project-p1/scans/a.glb')
})

test('a failed splat load is told without the address it asked for', async () => {
  // SparkJS words its fetch error this way, with the address that carries the page's key.
  const address = 'https://scan.example/scans/a.spz?token=link-secret'
  assertEquals(splatLoadFailureText(`Failed to fetch "${address}": 401 Unauthorized`), 'Failed to load trained splat: the server answered 401.')
  for (const message of [`Could not read ${address} (truncated)`, `Bad response [url:${address}]`, 'No file at /scans/a.spz?token=link-secret.', 'file=/scans/a.spz is short', 'refused ?token=link-secret']) {
    const said = splatLoadFailureText(message)
    assertFalse(/link-secret|scan\.example|a\.spz/.test(said), said)
    assertMatch(said, /^Failed to load trained splat: .*(\(address\)|token=…)/)
  }
  assertEquals(splatLoadFailureText('Unsupported splat format'), 'Failed to load trained splat: Unsupported splat format')
  // Read through the Place, the address names the Place and the file as well as the link's token.
  const place = 'https://scan.example/worlds/project-p1/scans/1800000000000_home-walk.splat.ply?token=link-secret'
  assertEquals(splatLoadFailureText(`Failed to fetch "${place}": 403 Forbidden`), 'Failed to load trained splat: the server answered 403.')
  for (const message of [`Could not read ${place} (truncated)`, `Bad response [url:${place}]`, 'No file at /worlds/project-p1/scans/1800000000000_home-walk.splat.ply?token=link-secret.', 'file=/worlds/project-p1/scans/a.sog is short']) {
    const said = splatLoadFailureText(message)
    assertFalse(/link-secret|scan\.example|project-p1|home-walk|\.sog|\.ply/.test(said), said)
  }
  // A splat a person added by its own address is told the same way, and its name in the list drops the query.
  assertEquals(splatLoadFailureText(`Failed to fetch "https://bucket.example/a.spz?X-Signature=link-secret": 403 Forbidden`, 'splat'), 'Failed to load splat: the server answered 403.')
  const editor = await fs.readFile(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')
  assertMatch(editor, /status\.textContent = splatLoadFailureText\(e instanceof Error \? e\.message : String\(e\)\)\n/)
  // A refusal for this device's limits says why in full; anything else is told without the address.
  assertMatch(editor, /const failure = refused \? message : splatLoadFailureText\(message, 'splat'\)\n/)
  const splats = await fs.readFile(new URL('../../../src/viewer/splat-viewer.ts', import.meta.url), 'utf8')
  assertMatch(splats, /const address = source\.kind === 'url' \? source\.url\.split\(\/\[\?#\]\/\)\[0\]! : ''\n\s*const label = source\.kind === 'url' \? \(address\.split\('\/'\)\.pop\(\) \|\| address\) : source\.fileName/)
})

test('what a failed load says holds no address, whatever the loader put in its message', async (t) => {
  const link = 'https://scan.example/worlds/project-p1/scans/a.glb?token=link-secret'
  let answer = { status: 0, statusText: '' }
  t.mock.method(globalThis, 'fetch', async (request: Request) => ({ ...answer, url: request.url }) as Response)
  for (const [status, statusText, said] of [
    [401, 'Unauthorized', 'Sign in to open this scan.'],
    [403, 'Forbidden', 'This link is not allowed to open this scan.'],
    [502, 'Bad Gateway', 'This scan could not be loaded (the server answered 502).'],
  ] as const) {
    answer = { status, statusText }
    // The words Three's own loader fails with, taken from the loader: it names the whole address it asked for.
    const message = await new THREE.FileLoader().loadAsync(link).then(() => '', (error: Error) => error.message)
    assert(message.includes('?token=link-secret'), `Three names the address: ${message}`)
    const text = scanLoadFailureText(message)
    assertEquals(text, said)
    assertFalse(/link-secret|token|https:|scan\.example/.test(text), text)
  }
  // Only a request that got no answer blames the connection, in the three browsers' words.
  for (const message of ['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.', 'network error']) {
    assertEquals(scanLoadFailureText(message), 'This scan could not be loaded. Check the connection, then reload.')
  }
  // A file that arrived and could not be read says why, with any address taken out.
  assertEquals(scanLoadFailureText('Scan GLB has no scene graph'), 'This scan could not be opened: Scan GLB has no scene graph')
  assertEquals(scanLoadFailureText(`Unexpected end of data from ${link}`), 'This scan could not be opened: Unexpected end of data from (address)')
  const path = scanLoadFailureText('Failed to load buffer "/scans/a.glb?token=link-secret".')
  assertFalse(/link-secret|scans/.test(path), path)
  // An address may hold brackets and apostrophes: none of what follows them stays on screen.
  for (const text of [scanLoadFailureText("Refused https://host/a_(1)'s.glb?X-Amz-Signature=link-secret now"), splatLoadFailureText('Refused https://host/a_(1).ply?sig=link-secret now')]) {
    assertFalse(/link-secret|host|\.glb|\.ply/.test(text), text)
  }
  // Three's Draco worker fails with its message object, whose words are what is shown.
  assertEquals(scanLoadFailureText(errorWords({ type: 'error', id: 1, error: 'DRACOLoader: Decoding failed' })), 'This scan could not be opened: DRACOLoader: Decoding failed')
  assertEquals(errorWords(new Error('plain')), 'plain')
  assertEquals(errorWords(null), 'null')
  // Missing is the server's 404 alone: a scan file may be named after room 404.
  assert(isMissingFile('fetch for "https://host/a.glb" responded with 404: Not Found'))
  assertFalse(isMissingFile('fetch for "https://host/room-404.glb" responded with 401: Unauthorized'))
})
