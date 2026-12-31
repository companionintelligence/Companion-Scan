/**
 * The iOS app's on-device splat solve, as the web app sees it: the start screen's card (src/ar/splat-solve.ts), the
 * editor's view of a splat on the phone (src/viewer/solved-splat.ts), and the places where the page, the native plugin
 * and the Xcode project have to agree. The solve itself is Swift (mobile/ios/SplatKit, with its own tests).
 *
 * Run: npm run test:splat-solve
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { NativeSplat, ScanARPlugin } from '../../../src/ar/native-bridge.ts'
import { mountSplatSolveCard, SPLAT_CARD_ID, SPLAT_NOTE_ID } from '../../../src/ar/splat-solve.ts'
import { mountHome } from '../../../src/ui/fp/home.ts'
import { asDocument, FakeDocument } from '../../support/fake-dom.ts'
import {
  findSolvedSplat,
  readSolvedSplat,
  readSolvedSplatPly,
  solvedSplatCamera,
  solvedSplatIdFrom,
  SIGN_IN_TO_SEND_TEXT,
  solvedSplatPage,
  solvedSplatSendAccess,
  solvedSplatSummary,
  solvedSplatTargets,
} from '../../../src/viewer/solved-splat.ts'
import { plyHeaderBytes, sendDeviceSplat, sendRefusalText, splatLayerPath } from '../../../src/viewer/device-splat-send.ts'
import { SPLAT_BUDGETS } from '../../../src/viewer/splat-budget.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

const SPLAT: NativeSplat = {
  id: 'splat-20261129-081500',
  createdAt: '2026-11-29T16:15:00Z',
  spzPath: '/var/mobile/Containers/Data/Application/X/Documents/splats/splat-20261129-081500/splat-20261129-081500.spz',
  plyPath: '/var/mobile/Containers/Data/Application/X/Documents/splats/splat-20261129-081500/splat-20261129-081500.ply',
  gaussianCount: 250_000,
  backgroundSplatCount: 6000,
  frameCount: 300,
  iterations: 1450,
  durationSeconds: 120,
  sizeBytes: 84_000_000,
  center: [0, -0.8, -1],
  radius: 0.9,
  viewFrom: [0.2, -0.2, 0.6],
}

// ── The viewer's side ──────────────────────────────────────────────────────────

test('the editor page of a splat names it, and only a folder name is taken back', () => {
  assert.equal(solvedSplatPage(SPLAT.id), '/viewer.html?solvedSplat=splat-20261129-081500')
  assert.equal(solvedSplatIdFrom('?solvedSplat=splat-20261129-081500'), SPLAT.id)
  assert.equal(solvedSplatIdFrom('?project=p1'), null)
  for (const bad of ['', '..', '../../Library', 'a/b', '.hidden', 'x'.repeat(65), 'a%00']) {
    assert.equal(solvedSplatIdFrom(`?solvedSplat=${encodeURIComponent(bad)}`), null, JSON.stringify(bad))
  }
})

test('the camera starts where the capture saw the scene, and falls back to a view from above and in front', () => {
  assert.deepEqual(solvedSplatCamera(SPLAT), { position: [0.2, -0.2, 0.6], target: [0, -0.8, -1] })
  for (const viewFrom of [undefined, [Number.NaN, 0, 0], [0, -0.8, -1], [100, 0, 0], [1, 2]]) {
    const camera = solvedSplatCamera({ ...SPLAT, viewFrom })
    assert.deepEqual(camera.target, [0, -0.8, -1])
    assert.ok(camera.position.every(Number.isFinite), String(viewFrom))
    assert.ok(camera.position[1] > camera.target[1], 'above')
    assert.ok(camera.position[2] > camera.target[2], 'in front')
  }
  assert.deepEqual(solvedSplatCamera({ center: [], radius: Number.NaN }).target, [0, 0, 0])
})

test('the bar says how many Gaussians, frames and bytes', () => {
  assert.equal(solvedSplatSummary(SPLAT), '250,000 Gaussians from 300 frames · 84 MB on this iPhone')
  assert.match(solvedSplatSummary({ ...SPLAT, sizeBytes: 6_400_000 }), /6\.4 MB/)
})

test('the splat is found on the phone and read through the web view\'s file URL', async () => {
  const plugin = { listSplats: async () => ({ splats: [SPLAT] }) } as unknown as ScanARPlugin
  assert.equal((await findSolvedSplat(plugin, SPLAT.id)).spzPath, SPLAT.spzPath)
  await assert.rejects(findSolvedSplat(plugin, 'splat-gone'), /no longer on the phone/)
  await assert.rejects(findSolvedSplat(null, SPLAT.id), /Open it in the Scan app/)

  const asked: string[] = []
  const fetcher = (async (url: string) => {
    asked.push(url)
    return new Response(new Uint8Array([1, 2, 3]))
  }) as unknown as typeof fetch
  const file = await readSolvedSplat(SPLAT, (path) => `capacitor://localhost/_capacitor_file_${path}`, fetcher)
  assert.deepEqual(asked, [`capacitor://localhost/_capacitor_file_${SPLAT.spzPath}`])
  assert.equal(file.fileName, `${SPLAT.id}.spz`)
  assert.equal(file.fileBytes.byteLength, 3)
  const missing = (async () => new Response('', { status: 404 })) as unknown as typeof fetch
  await assert.rejects(readSolvedSplat(SPLAT, (path) => path, missing), /HTTP 404/)
  await assert.rejects(readSolvedSplat(SPLAT, undefined, fetcher), /cannot read files/)
})

// ── The start screen's card ────────────────────────────────────────────────────

/** The two elements the card module uses, and a document holding them. */
function fakePage() {
  const listeners: Array<() => void> = []
  const card = { hidden: true, disabled: false, addEventListener: (_: string, listener: () => void) => listeners.push(listener) }
  const note = { hidden: true, textContent: '' }
  const doc = { getElementById: (id: string) => (id === SPLAT_CARD_ID ? card : id === SPLAT_NOTE_ID ? note : null) }
  return { card, note, doc: doc as unknown as Document, tap: () => listeners.forEach((listener) => listener()) }
}

function fakePlugin(options: { splatSolve?: boolean, openError?: string, withMethod?: boolean } = {}) {
  let closed: ((e: { splatId?: string }) => void) | null = null
  let opened = 0
  const plugin = {
    capabilities: async () => ({ platform: 'ios', engine: 'arkit', supported: true, depth: false, splatSolve: options.splatSolve ?? true }),
    ...(options.withMethod === false ? {} : {
      openSplatSolve: async () => {
        opened += 1
        if (options.openError) throw new Error(options.openError)
      },
    }),
    addListener: async (event: string, listener: (e: { splatId?: string }) => void) => {
      if (event === 'splatSolveClosed') closed = listener
      return { remove: async () => {} }
    },
  } as unknown as ScanARPlugin
  return { plugin, opened: () => opened, close: (splatId?: string) => closed?.({ splatId }) }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

test('the card is shown only in the iOS app, on a phone whose plugin says it can train', async () => {
  for (const [why, options, plugin] of [
    ['not the iOS app', { iosShell: false }, fakePlugin().plugin],
    ['no plugin', { iosShell: true }, null],
    ['an older native layer', { iosShell: true }, fakePlugin({ withMethod: false }).plugin],
    ['a phone that cannot train', { iosShell: true }, fakePlugin({ splatSolve: false }).plugin],
  ] as const) {
    const page = fakePage()
    assert.equal(await mountSplatSolveCard({ doc: page.doc, plugin, ...options }), false, why)
    assert.equal(page.card.hidden, true, why)
  }
})

test('a tap opens the native solve, and a finished or picked splat opens in the editor', async () => {
  const page = fakePage()
  const native = fakePlugin()
  const navigated: string[] = []
  assert.equal(await mountSplatSolveCard({ doc: page.doc, plugin: native.plugin, iosShell: true, navigate: (url) => navigated.push(url) }), true)
  assert.equal(page.card.hidden, false)
  page.tap()
  await settle()
  assert.equal(native.opened(), 1)
  assert.equal(page.card.disabled, false)
  assert.equal(page.note.hidden, true)
  native.close()
  assert.deepEqual(navigated, [], 'closed without a splat')
  native.close(SPLAT.id)
  assert.deepEqual(navigated, [solvedSplatPage(SPLAT.id)])
})

test('a refusal from the native layer is said under the card', async () => {
  const page = fakePage()
  const native = fakePlugin({ openError: 'Stop the scan before making a splat: ARKit runs one session at a time.' })
  await mountSplatSolveCard({ doc: page.doc, plugin: native.plugin, iosShell: true, navigate: () => {} })
  page.tap()
  await settle()
  assert.equal(page.note.hidden, false)
  assert.match(page.note.textContent, /ARKit runs one session at a time/)
  assert.equal(page.card.disabled, false)
})

// ── The page, the plugin and the project agree ─────────────────────────────────

// ── Send to server (src/viewer/device-splat-send.ts) ──

/** A PLY's first bytes as SplatKit writes them, then rows: what the send reads its header from. */
function ply(rows = 2): Blob {
  const header = 'ply\nformat binary_little_endian 1.0\ncomment splatelier: turned 180 degrees about z from a y-up world\n'
    + `element vertex ${rows}\nproperty float x\nend_header\n`
  return new Blob([header, new Uint8Array(rows * 4)])
}

interface Sent { url: string, init: RequestInit }

function server(...answers: Array<Response | Error>) {
  const sent: Sent[] = []
  const fetcher = (async (url: string, init: RequestInit) => {
    sent.push({ url, init })
    const next = answers.shift()
    if (!next) throw new Error('no answer left')
    if (next instanceof Error) throw next
    return next
  }) as unknown as typeof fetch
  return { sent, fetcher }
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const UPLOAD = { scanFile: '1700000000001_room.glb', trained: 'own-session' as const, background: SPLAT.backgroundSplatCount }
/** The words of the module itself. The editor hands in the ones that ask a login first (editor_hub_login.test.ts). */
const asSaid = async (_status: number, words: string): Promise<string> => words

test('the phone\'s splat is sent as its PLY, read through the web view\'s file URL', async () => {
  const asked: string[] = []
  const fetcher = (async (url: string) => {
    asked.push(url)
    return new Response(new Uint8Array([1, 2, 3, 4]))
  }) as unknown as typeof fetch
  const blob = await readSolvedSplatPly(SPLAT, (path) => `capacitor://localhost/_capacitor_file_${path}`, fetcher)
  assert.deepEqual(asked, [`capacitor://localhost/_capacitor_file_${SPLAT.plyPath}`])
  assert.equal(blob.size, 4)
  await assert.rejects(readSolvedSplatPly(SPLAT, (path) => path, (async () => new Response('', { status: 404 })) as unknown as typeof fetch), /HTTP 404/)
})

test('the scans a splat can be sent to are the server\'s, newest first; none when no server answers', async () => {
  const listing = [{ filename: 'b.glb' }, { filename: 'a.glb' }, { filename: '../x.glb' }, { filename: 'notes.txt' }, null]
  assert.deepEqual(await solvedSplatTargets('/scans', (async () => json(200, listing)) as unknown as typeof fetch), ['b.glb', 'a.glb'])
  assert.deepEqual(await solvedSplatTargets('/scans', (async () => json(401, { error: 'Sign in' })) as unknown as typeof fetch), [])
  assert.deepEqual(await solvedSplatTargets('/scans', (async () => { throw new TypeError('offline') }) as unknown as typeof fetch), [])
  assert.deepEqual(await solvedSplatTargets('/scans', (async () => json(200, { scans: [] })) as unknown as typeof fetch), [])
})

test('the phone offers Send only signed in to a server with sign-in on; signed out it says to sign in; sign-in off, nothing', async () => {
  const asked: Array<{ url: string; init?: RequestInit }> = []
  const answering = (reply: () => Response) => (async (url: string, init?: RequestInit) => {
    asked.push({ url, init })
    return reply()
  }) as unknown as typeof fetch
  const whoami = 'https://scan.example.org/authenticate/whoami'
  assert.equal(await solvedSplatSendAccess(whoami, answering(() => json(200, { sub: 'u1', name: 'A' })), { credentials: 'include' }), 'signed-in')
  assert.deepEqual(asked, [{ url: whoami, init: { credentials: 'include' } }])
  // Sign-in on, and no session: the send would be refused, so the page says what would let it in.
  assert.equal(await solvedSplatSendAccess(whoami, answering(() => json(401, { error: 'Not signed in' }))), 'sign-in-first')
  assert.match(SIGN_IN_TO_SEND_TEXT, /^Sign in with your Companion Account/)
  // Sign-in off has no whoami: only a world's owner token lets a splat in, and the phone holds none.
  assert.equal(await solvedSplatSendAccess(whoami, answering(() => json(404, { error: 'Not Found' }))), 'cannot-send')
  // An account the server does not allow, an answer from something else, or no server at all.
  assert.equal(await solvedSplatSendAccess(whoami, answering(() => json(403, { error: 'Not authorized for this scanner' }))), 'cannot-send')
  assert.equal(await solvedSplatSendAccess(whoami, answering(() => json(500, {}))), 'cannot-send')
  // A 200 that names no account is not whoami's: a page answered for every path, say, in front of a server without it.
  const page = () => new Response('<!doctype html><title>Scan</title>', { status: 200, headers: { 'content-type': 'text/html' } })
  assert.equal(await solvedSplatSendAccess(whoami, answering(page)), 'cannot-send')
  assert.equal(await solvedSplatSendAccess(whoami, answering(() => json(200, {}))), 'cannot-send')
  assert.equal(await solvedSplatSendAccess(whoami, answering(() => json(200, { sub: '' }))), 'cannot-send')
  assert.equal(await solvedSplatSendAccess(whoami, (async () => { throw new TypeError('offline') }) as unknown as typeof fetch), 'cannot-send')
  // The editor asks it before it lists the server's scans, and offers Send for 'signed-in' alone.
  const viewer = read('src/viewer/viewer.ts')
  const offer = viewer.slice(viewer.indexOf('async function offerSolvedSplatSend'), viewer.indexOf('// ─── Boot'))
  assert.match(offer, /solvedSplatSendAccess\(apiUrl\('\/authenticate\/whoami'\)/)
  assert.match(offer, /if \(access === 'sign-in-first'\) status\.textContent = `\$\{solvedSplatSummary\(splat\)\}\. \$\{SIGN_IN_TO_SEND_TEXT\}`/)
  assert.ok(offer.indexOf('if (access !== \'signed-in\') return') < offer.indexOf('solvedSplatTargets('), 'asked before the scans are listed')
})

test('the upload path says where the splat was trained, its background, and a session only when it is one', () => {
  assert.equal(splatLayerPath(UPLOAD), '/scans/1700000000001_room.glb/splat-layer?trained=own-session&background=6000')
  assert.equal(
    splatLayerPath({ ...UPLOAD, trained: 'scan-session', sessionId: 'sess-123-abc' }, true),
    '/scans/1700000000001_room.glb/splat-layer?trained=scan-session&background=6000&session=sess-123-abc&check=1',
  )
  assert.equal(splatLayerPath({ ...UPLOAD, scanFile: 'a b#.glb', sessionId: 'local-1' }), '/scans/a%20b%23.glb/splat-layer?trained=own-session&background=6000')
})

test('the PLY\'s header goes first, alone, then the whole PLY; success says what the layer holds', async () => {
  const { sent, fetcher } = server(json(200, { ok: true, gaussians: 2, bytes: 1 }), json(201, { layer: { count: 1234 }, replaced: false }))
  const phases: string[] = []
  const outcome = await sendDeviceSplat({ upload: UPLOAD, failed: asSaid, ply: ply(), url: (path) => `https://scan.example.org${path}`, fetcher, onPhase: (p) => phases.push(p) })
  assert.deepEqual(outcome, { ok: true, replaced: false, gaussians: 1234, text: 'Sent: the scan\'s splat layer now holds 1,234 Gaussians.' })
  assert.deepEqual(phases, ['checking', 'sending'])
  assert.deepEqual(sent.map((s) => s.url), [
    'https://scan.example.org/scans/1700000000001_room.glb/splat-layer?trained=own-session&background=6000&check=1',
    'https://scan.example.org/scans/1700000000001_room.glb/splat-layer?trained=own-session&background=6000',
  ])
  assert.ok(sent.every((s) => s.init.method === 'POST' && (s.init.headers as Record<string, string>)['Content-Type'] === 'application/octet-stream'))
  const header = sent[0]!.init.body as Uint8Array
  assert.ok(new TextDecoder().decode(header).endsWith('end_header\n'), 'only the header is checked')
  assert.equal((sent[1]!.init.body as Blob).size, ply().size)
  const again = server(json(200, { ok: true }), json(200, { layer: { count: 5 }, replaced: true }))
  assert.equal((await sendDeviceSplat({ upload: UPLOAD, failed: asSaid, ply: ply(), url: (p) => p, fetcher: again.fetcher })).text,
    'Sent: the scan\'s splat layer now holds 5 Gaussians, in place of the one it had.')
})

test('each refusal is said in words, and a refusal of the header sends nothing more', async () => {
  const cases: Array<[number, unknown, RegExp]> = [
    // A 401 asks for what the server says is missing: the session with sign-in on. With it off, the owner token of the
    // scan's world, whose link nothing there gives anyone, so it says the send needs sign-in.
    [401, { error: 'Sign in with your Companion Account to use this Scan.', code: 'needs-session' }, /^Only the scan's owner can send it a splat\. Sign in with your Companion Account, then send it again\.$/],
    [401, { error: 'Only the scan\'s owner may send it a splat', code: 'needs-owner-token' }, /^Sending a scan its splat needs sign-in, which is off on this server\. Once it is on, sign in with your Companion Account, then send it again\.$/],
    // One that names neither asks for nothing that might not work.
    [401, { error: 'A owner token is required' }, /^Only the scan's owner can send it a splat, and the server did not take this send as the owner's\.$/],
    [403, { error: 'owner capability required' }, /this link is not the owner's/],
    // The world's refusal of a lower link names its role. The owner gate asks the world only with sign-in off.
    [403, { error: 'owner capability required', role: 'editor' }, /^This link isn't the scan owner's\. Sending a scan its splat needs sign-in, which is off on this server\. /],
    [404, { error: 'Scan not found' }, /no longer has this scan/],
    [408, { error: 'stopped' }, /upload stopped/],
    // A pause may pass on another try; a rate the server will not wait for needs a faster connection, not the same one.
    [408, { error: 'The upload stopped: nothing arrived for 120 s.', code: 'timeout' }, /^The upload stopped before it ended\. Try again\.$/],
    [408, { error: 'The upload was too slow', code: 'too-slow' }, /^The upload was too slow for the server, which makes one splat at a time\. Send it again over a faster connection\.$/],
    [408, { error: 'The upload took longer than 60 minutes', code: 'too-long' }, /^The upload was too slow for the server, which makes one splat at a time\. Send it again over a faster connection\.$/],
    [413, { error: 'It holds 9000000 Gaussians, more than the 8000000 the server takes for one splat.' }, /did not take this splat\. It holds 9000000/],
    [415, { error: 'This is an SPZ file, and the server cannot read SPZ.' }, /cannot read SPZ/],
    [422, { error: 'Its PLY does not say which way up it is' }, /which way up/],
    [400, { error: 'Its header declares 3 Gaussians' }, /declares 3 Gaussians/],
    [503, { error: 'busy', code: 'busy' }, /another splat into a layer\. Try again in a moment/],
    [500, { error: 'boom' }, /could not make this splat into a layer \(HTTP 500\)/],
  ]
  for (const [status, body, words] of cases) {
    assert.match(sendRefusalText(status, body), words, String(status))
    const { sent, fetcher } = server(json(status, body))
    const outcome = await sendDeviceSplat({ upload: UPLOAD, failed: asSaid, ply: ply(), url: (p) => p, fetcher })
    assert.equal(outcome.ok, false)
    assert.match(outcome.text, words, String(status))
    assert.equal(sent.length, 1, `${status}: the PLY is not sent after its header is refused`)
  }
  // Refused after the header passed: the whole PLY's own refusal.
  const late = server(json(200, { ok: true }), json(422, { error: 'Gaussian 7 of the splat has a value that is not a finite number' }))
  assert.match((await sendDeviceSplat({ upload: UPLOAD, failed: asSaid, ply: ply(), url: (p) => p, fetcher: late.fetcher })).text, /Gaussian 7/)
  // A connection that ends: the server may have answered, but the page cannot tell.
  const cut = server(json(200, { ok: true }), new TypeError('Load failed'))
  assert.deepEqual(await sendDeviceSplat({ upload: UPLOAD, failed: asSaid, ply: ply(), url: (p) => p, fetcher: cut.fetcher }),
    { ok: false, text: 'The connection to the server ended before it answered. Try again.' })
})

test('a splat larger than the server takes, or a file that is not a PLY, is not sent at all', async () => {
  const { sent, fetcher } = server()
  const huge = { size: SPLAT_BUDGETS.desktop.maxBytes + 1, slice: () => new Blob() } as unknown as Blob
  assert.match((await sendDeviceSplat({ upload: UPLOAD, failed: asSaid, ply: huge, url: (p) => p, fetcher })).text, /more than the 1074 MB the server takes/)
  assert.match((await sendDeviceSplat({ upload: UPLOAD, failed: asSaid, ply: new Blob([new Uint8Array([0x1f, 0x8b, 8])]), url: (p) => p, fetcher })).text, /not a PLY/)
  assert.equal(sent.length, 0)
  assert.equal(plyHeaderBytes(new TextEncoder().encode('ply\r\nend_header\r\nrows'))!.length, 'ply\r\nend_header\r\n'.length)
})

test('Home builds the card hidden, as Photo-real on this iPhone, and the scanner mounts it once Home is drawn', () => {
  const doc = new FakeDocument()
  const container = doc.createElement('div')
  const start = doc.createElement('button')
  container.appendChild(start)
  doc.body.appendChild(container)
  const ignore = () => {}
  const home = mountHome(asDocument(doc), container as unknown as HTMLElement, start as unknown as HTMLButtonElement, {
    settings: ignore, connect: ignore, setUpServer: ignore, switchPlace: ignore, lookAround: ignore, openRoom: ignore, lineUp: ignore, way: ignore,
  })
  home.update({ placeName: 'Home', model: null, offline: false, noServer: true, problem: { kind: 'no-server' }, serverAddress: '', live: true, rebuilds: 'unknown', serverName: '' })
  const card = doc.getElementById(SPLAT_CARD_ID)!
  assert.equal(card.tagName, 'BUTTON')
  assert.equal(card.hidden, true, 'shown by mountSplatSolveCard on an iPhone that can solve splats')
  assert.ok(card.textContent.includes('Photo-real on this iPhone'))
  const note = doc.getElementById(SPLAT_NOTE_ID)!
  assert.equal(note.getAttribute('hidden'), '', 'its error line is hidden until there is one')
  assert.ok(card.contains(note), 'its error is the line under it')
  const main = read('src/main.ts')
  const mounted = main.indexOf('void mountSplatSolveCard()')
  assert.ok(mounted > main.indexOf('\n  mountHomePage()\n'), 'after Home builds the card')
  const viewer = read('viewer.html')
  for (const id of ['solved-splat-bar', 'solved-splat-back', 'solved-splat-status', 'solved-splat-share', 'solved-splat-scan', 'solved-splat-send']) {
    assert.ok(viewer.includes(`id="${id}"`), id)
  }
})

test('the iOS plugin has the methods the bridge types name, and refuses while ARKit is busy', () => {
  const plugin = read('mobile/ios/App/App/ScanARPlugin.swift')
  const solve = read('mobile/ios/App/App/ScanARPlugin+SplatSolve.swift')
  for (const method of ['openSplatSolve', 'closeSplatSolve', 'listSplats', 'shareSplat']) {
    assert.ok(plugin.includes(`CAPPluginMethod(name: "${method}"`), `${method} is registered`)
    assert.match(solve, new RegExp(`@objc func ${method}\\(_ call: CAPPluginCall\\)`), `${method} is implemented`)
  }
  assert.match(solve, /guard !self\.isScanRunning else/, 'not while a scan runs')
  assert.match(solve, /guard !self\.isGeoViewOpen else/, 'not while the geo view runs')
  assert.match(plugin, /guard self\.splatSolve == nil else \{\s*call\.reject\("Close the splat capture before opening the geo view/)
  assert.match(solve, /notifyListeners\("splatSolveClosed", data: data, retainUntilConsumed: true\)/)
  for (const field of ['id', 'spzPath', 'plyPath', 'gaussianCount', 'backgroundSplatCount', 'frameCount', 'iterations',
    'durationSeconds', 'sizeBytes', 'center', 'radius', 'viewFrom', 'createdAt']) {
    assert.ok(solve.includes(`"${field}"`), `listSplats() sends ${field}, which NativeSplat names`)
  }
})

/** A method of a Swift source, from its signature to the brace that closes it. */
function swiftMethod(source: string, signature: string): string {
  const at = source.indexOf(signature)
  assert.notEqual(at, -1, `the source has ${signature}`)
  const indent = source.slice(source.lastIndexOf('\n', at) + 1, at).match(/^ */)![0]
  return source.slice(at, source.indexOf(`\n${indent}}`, at))
}

test('a call or another app ends a capture: nothing ARKit does afterwards reaches the splat, and what was taken is kept', () => {
  const session = read('mobile/ios/SplatKit/Sources/Capture/ARKitCaptureSession.swift')
  assert.match(swiftMethod(session, 'func sessionWasInterrupted(_ session: ARSession)'), /stretch\.interrupt\(\)\s+if stretch\.cutShort \{ stateChange\?\(\.interrupted\) \}/)
  assert.match(session, /private var capturing: Bool \{ stretch\.takesFrames \}/)
  assert.match(swiftMethod(session, 'func session(_ session: ARSession, didUpdate frame: ARFrame)'), /guard capturing else \{ return \}[^]*pending\.append\(PendingFrame\(/)
  // ARKit removes the old anchors when it starts over, and a frame whose anchor is gone is left out of the solve.
  for (const change of ['didUpdate anchors', 'didRemove anchors']) {
    assert.match(swiftMethod(session, `func session(_ session: ARSession, ${change}: [ARAnchor])`), /\{\s+guard stretch\.takesAnchors else \{ return \}/, change)
  }
  const failed = swiftMethod(session, 'func session(_ session: ARSession, didFailWithError error: Error)')
  assert.match(failed, /stretch\.interrupt\(\)/)
  assert.doesNotMatch(failed, /resume\(throwing:/, 'a failed session does not throw away a stop that is under way')

  const model = read('mobile/ios/SplatKit/Sources/SplatSolve/UI/SplatSolveModel.swift')
  const poll = swiftMethod(model, 'private func pollCapture()')
  assert.match(poll, /if snapshot\.interrupted && captureEnded == nil \{/)
  assert.match(poll, /if let reason = captureEnded, UIApplication\.shared\.applicationState == \.active \{ return endCapture\(because: reason\) \}/, 'the check after it works on the GPU')
  assert.doesNotMatch(swiftMethod(model, 'func captureFailed(_ message: String)'), /discardCapture\(\)/, 'a failed session keeps the frames too')
  assert.match(swiftMethod(model, 'private func endCapture(because reason: String)'), /if diagnostics\.keptFrameCount > 0 \{ return stopCapture\(because: reason\) \}/)
})

test('the Xcode project links SplatKit, targets iOS 18 and carries the increased memory limit', () => {
  const project = read('mobile/ios/App/App.xcodeproj/project.pbxproj')
  assert.match(project, /relativePath = \.\.\/SplatKit;/)
  assert.match(project, /SplatSolve in Frameworks/)
  const targets = [...project.matchAll(/IPHONEOS_DEPLOYMENT_TARGET = ([0-9.]+);/g)].map((m) => m[1])
  assert.deepEqual(targets, ['18.0', '18.0', '18.0', '18.0'])
  assert.equal([...project.matchAll(/CODE_SIGN_ENTITLEMENTS = App\/App\.entitlements;/g)].length, 2, 'Debug and Release')
  assert.match(read('mobile/ios/App/App/App.entitlements'), /<key>com\.apple\.developer\.kernel\.increased-memory-limit<\/key>\s*<true\/>/)
  // cap sync writes this manifest from the project; SwiftPM knows .iOS(.v18) only from tools 6.0.
  const capApp = read('mobile/ios/App/CapApp-SPM/Package.swift')
  assert.match(capApp, /^\/\/ swift-tools-version: 6\.0\n/)
  assert.match(capApp, /platforms: \[\.iOS\(\.v18\)\]/)
  assert.match(read('mobile/capacitor.config.ts'), /swiftToolsVersion: '6\.0'/)
})
