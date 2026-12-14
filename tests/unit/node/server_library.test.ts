/**
 * "Scans on your server" (src/ui/server-library.ts): how the server's answers become the list on the scanner's start
 * screen, what each problem says, and where its links go. What stays on screen after a sign-out or a change of server,
 * and which links are offered, are read from the drawing in a stand-in DOM (./support/fake-event-dom.ts); how it looks
 * is a browser's.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/server_library.test.ts
 */
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { SCAN_SERVER_CHANGE_EVENT } from '../../../src/shared/api-base.ts'
import {
  addUploadedScan,
  editorSearch,
  findUploadedScanId,
  formatDay,
  headsetBrowser,
  mountServerLibrary,
  placeLine,
  pointSavedScanLink,
  problemCopy,
  processingState,
  readPlaces,
  readPlaceScans,
  scanLine,
  shapePlaces,
  shapeScans,
  summaryLine,
  vrEditorHref,
  type LibraryPlace,
} from '../../../src/ui/server-library.ts'
import { FakeWindow } from './support/fake-event-dom.ts'

/** What the stand-in server answers for a path: a status and body, a dead network, or nothing yet. */
type Routes = Record<string, { status?: number; body: unknown } | 'throw' | 'hang'>

/** A fetch stand-in: a canned status and body per path, and what was asked. An unlisted path fails like a dead network. */
function fakeFetch(routes: Routes) {
  const asked: string[] = []
  const fetchFn = ((input: string | URL | Request): Promise<Response> => {
    const path = String(input)
    asked.push(path)
    const route = routes[path]
    if (route === 'hang') return new Promise<Response>(() => {})
    if (route === 'throw' || route === undefined) return Promise.reject(new TypeError('network down'))
    const text = typeof route.body === 'string' ? route.body : JSON.stringify(route.body)
    return Promise.resolve(new Response(text, { status: route.status ?? 200, headers: { 'content-type': 'application/json' } }))
  }) as typeof fetch
  return { fetchFn, asked }
}

const location = (projectId: string, name: string, scanCount: number, capturedAt: string | null = null) =>
  ({ projectId, name, address: null, lat: null, lng: null, scanCount, capturedAt })

const manifest = (scanId: string, extra: Record<string, unknown> = {}) => ({
  scanId,
  projectId: 'p1',
  filename: `${scanId}.glb`,
  name: scanId,
  capturedAt: '2026-05-01T10:00:00.000Z',
  status: 'ready',
  qualitySummary: null,
  detectionCount: 3,
  ...extra,
})

const world = (projectId: string | null, shareSlug: string, scans: unknown[], jobs: unknown[] = []) =>
  ({ projectId, shareSlug, scans, jobs })

test('a link opens the Place and the scan, and a scan with no Place opens the default world', () => {
  assert.equal(editorSearch({ projectId: 'p1' }, 'scan-a'), '?project=p1&scan=scan-a')
  assert.equal(editorSearch({ projectId: 'p1', worldSlug: 'project-p1' }, 'scan-a', true), '?project=p1&scan=scan-a&edit=1')
  assert.equal(editorSearch({ projectId: null }), '?project=proj-default&world=default')
  assert.equal(
    editorSearch({ projectId: 'proj-default', worldSlug: 'default' }, 'scan-b'),
    '?project=proj-default&world=default&scan=scan-b',
    'the default world is named, since ?project=proj-default alone opens another world',
  )
  assert.equal(editorSearch({ projectId: 'proj-default', worldSlug: 'project-proj-default' }, 'scan-c'), '?project=proj-default&scan=scan-c')
  assert.equal(vrEditorHref('project-p 1'), '/xr-world.html?world=project-p%201')
})

test('the headset editor is offered to a browser with VR only, never to an app', async () => {
  const nav = (supported: boolean) => ({ xr: { isSessionSupported: async () => supported } })
  assert.equal(await headsetBrowser(nav(true)), true)
  assert.equal(await headsetBrowser(nav(false)), false)
  assert.equal(await headsetBrowser({}), false)
  assert.equal(await headsetBrowser({ xr: { isSessionSupported: async () => { throw new Error('denied') } } }), false)

  const g = globalThis as unknown as Record<string, unknown>
  g['Capacitor'] = { isNativePlatform: () => true }
  try {
    assert.equal(await headsetBrowser(nav(true)), false, 'an app leaves the headset editor out of its bundle')
  } finally {
    delete g['Capacitor']
  }
})

test('Places: the larger of the two counts, empty ones left out, newest first', () => {
  const places = shapePlaces(
    [
      location('proj-default', 'Unassigned', 2, '2026-01-02T00:00:00.000Z'),
      location('p1', 'Garage', 1, '2026-03-01T00:00:00.000Z'),
      location('p2', 'Video only', 0),
      location('p3', 'Nothing yet', 0),
      location('p4', '  ', 4),
    ],
    [
      { projectId: null, shareSlug: 'default', scanCount: 5, scanCountTotal: 5 },
      { projectId: 'proj-default', shareSlug: 'project-proj-default', scanCount: 2, scanCountTotal: 2 },
      { projectId: 'p1', shareSlug: 'project-p1', scanCount: 1, scanCountTotal: 1 },
      { projectId: 'p2', shareSlug: 'project-p2', scanCount: 3, scanCountTotal: 3 },
    ],
  )
  assert.deepEqual(places.map((p) => [p.projectId, p.name, p.scanCount]), [
    ['p1', 'Garage', 1],
    ['proj-default', 'Unassigned', 7],
    ['p4', 'Unnamed place', 4],
    ['p2', 'Video only', 3],
  ])
  assert.deepEqual(shapePlaces([null, 'x', { name: 'no id' }]), [], 'rows that are not Places are passed over')
})

test('a scan with no capture check is not passed off as checked, whatever its manifest status says', () => {
  const [scan] = shapeScans(world('p1', 'project-p1', [manifest('a')]), 'p1')
  assert.equal(scan!.verdict.state, 'unknown')
  assert.equal(scan!.verdict.label, 'Not checked')
  assert.equal(scan!.processing, null)
  assert.equal(scan!.objects, 3)

  const [rescan, review, ready] = shapeScans(world('p1', 'project-p1', [
    manifest('r', { capturedAt: '2026-05-03T00:00:00.000Z', qualitySummary: { status: 'needs-rescan', coverageScore: 0.1, recommendations: ['Walk slower.'] } }),
    manifest('v', { capturedAt: '2026-05-02T00:00:00.000Z', qualitySummary: { status: 'needs-review', coverageScore: 0.6, recommendations: [] } }),
    manifest('g', { capturedAt: '2026-05-01T00:00:00.000Z', qualitySummary: { status: 'ready', coverageScore: 0.9, recommendations: [] } }),
  ]), 'p1')
  assert.equal(rescan!.verdict.label, 'Scan again')
  assert.match(rescan!.verdict.detail, /Walk slower\./)
  assert.equal(review!.verdict.label, 'Check scan')
  assert.equal(ready!.verdict.state, 'ok')
})

test('a headset walk too short to solve says to scan again and is not offered as a 3D view', () => {
  // As the server leaves it: the model's name with no file, marked for a rescan, and the solve skipped with its reason.
  const walk = manifest('w', { sessionId: 'walk-1', filename: 'walk-1.glb', status: 'needs-rescan' })
  const skipped = {
    scanId: 'w', type: 'colmap-poses', status: 'completed', createdAt: '2026-12-12T00:00:00.000Z',
    artifacts: [{ type: 'colmap-poses-skip', label: 'x', metadata: { skippedReason: 'only 3 camera frame(s). Walk the room again.' } }],
  }
  const shape = (scan: unknown, jobs: unknown[]) => shapeScans(world('p1', 'project-p1', [scan], jobs), 'p1')[0]!
  const short = shape(walk, [skipped])
  assert.deepEqual([short.hasModel, short.verdict.label, short.verdict.detail], [false, 'Scan again', 'Only 3 camera frame(s). Walk the room again.'])
  // A model is offered when one was uploaded under its own name, or a later job wrote one.
  assert.equal(shape({ ...walk, filename: '1800000000000_home.glb' }, [skipped]).hasModel, true)
  const solved = { ...skipped, createdAt: '2026-12-12T01:00:00.000Z', artifacts: [{ type: 'scan-glb', label: 'x' }] }
  assert.equal(shape(walk, [skipped, solved]).hasModel, true)
  // Another reason to scan again leaves the model that is there to be seen.
  const poor = shape(walk, [])
  assert.deepEqual([poor.hasModel, poor.verdict.label], [true, 'Scan again'])
})

test('scans: newest first, only this Place from a shared world, and no model is offered where there is none', () => {
  const scans = shapeScans(world(null, 'default', [
    manifest('old', { projectId: null, capturedAt: '2026-01-01T00:00:00.000Z' }),
    manifest('elsewhere', { projectId: 'p9' }),
    manifest('new', { projectId: undefined, capturedAt: '2026-02-01T00:00:00.000Z', name: '  ', status: 'processing', detectionCount: undefined }),
    { name: 'no id' },
  ]), 'proj-default')
  assert.deepEqual(scans.map((s) => s.scanId), ['new', 'old'])
  assert.equal(scans[0]!.name, 'Unnamed scan')
  assert.equal(scans[0]!.hasModel, false)
  assert.equal(scans[0]!.objects, null, 'no count is not zero objects')
  assert.equal(scans[0]!.processing!.label, 'No 3D model yet')
  assert.equal(scans[1]!.hasModel, true)
  assert.equal(scans[1]!.worldSlug, 'default')
  assert.deepEqual(shapeScans(null, 'p1'), [])
  assert.deepEqual(shapeScans({ scans: 'no' }, 'p1'), [])
})

test('processing is what the jobs say, and a finished job is not reported as anything', () => {
  const job = (status: string, createdAt: string, extra: Record<string, unknown> = {}) =>
    ({ status: status as 'queued', type: 'reconstruct' as never, createdAt, ...extra })
  assert.equal(processingState('ready', []), null)
  assert.equal(processingState('ready', [job('completed', '2026-01-01')]), null)
  assert.equal(processingState('ready', [job('queued', '2026-01-02')])!.label, 'Waiting to process')
  assert.equal(processingState('processing', [job('queued', '2026-01-02'), job('processing', '2026-01-01')])!.label, 'Processing')
  const failed = processingState('processing', [job('failed', '2026-01-02', { error: 'out of memory' })])!
  assert.equal(failed.tone, 'problem')
  assert.match(failed.detail, /out of memory/)
  assert.equal(
    processingState('ready', [job('failed', '2026-01-01'), job('completed', '2026-01-02')]),
    null,
    'an older failure that a later run replaced is not shown',
  )
  assert.equal(processingState('error', [])!.label, 'Processing failed')
  assert.equal(processingState('processing', [job('completed', '2026-01-01', { outcome: 'skipped' })])!.label, 'No 3D model yet')
})

test('words: dates are only shown when there is one, and counts are singular when one', () => {
  const now = new Date('2026-06-15T12:00:00.000Z')
  assert.equal(formatDay(null, now), '')
  assert.equal(formatDay('not a date', now), '')
  assert.match(formatDay('2025-03-04T12:00:00.000Z', now), /2025/)
  assert.doesNotMatch(formatDay('2026-03-04T12:00:00.000Z', now), /2026/)
  const place: LibraryPlace = { projectId: 'p1', name: 'Garage', scanCount: 1, capturedAt: null }
  assert.equal(placeLine(place, now), '1 scan')
  assert.equal(summaryLine([]), 'No scans yet.')
  assert.equal(summaryLine([place, { ...place, projectId: 'p2', scanCount: 4 }]), '5 scans in 2 places')
  const [scan] = shapeScans(world('p1', 'project-p1', [manifest('a', { detectionCount: 1, capturedAt: undefined })]), 'p1')
  assert.equal(scanLine(scan!, now), '1 object')
})

test('each problem says what happened and what to do', () => {
  assert.equal(problemCopy('offline', true).short, 'You are offline.')
  assert.equal(problemCopy('offline').short, 'Server not reachable.')
  assert.equal(problemCopy('sign-in').action, 'sign-in')
  for (const problem of ['closed', 'refused', 'missing', 'server-error'] as const) {
    assert.equal(problemCopy(problem).action, 'retry', problem)
    assert.ok(problemCopy(problem).long.length > 0, problem)
  }
})

test('the list comes from the Places and worlds routes', async () => {
  const { fetchFn, asked } = fakeFetch({
    '/project-locations': { body: [location('p1', 'Garage', 2, '2026-03-01T00:00:00.000Z')] },
    '/worlds': { body: [] },
  })
  const read = await readPlaces(fetchFn)
  assert.ok(read.ok)
  assert.deepEqual(read.value.map((p) => p.projectId), ['p1'])
  assert.deepEqual(asked.sort(), ['/project-locations', '/worlds'])
})

test('no server here, a sign-in, a closed server, a dead network and a failing server are told apart', async () => {
  const problemOf = async (routes: Parameters<typeof fakeFetch>[0]) => {
    const read = await readPlaces(fakeFetch(routes).fetchFn)
    return read.ok ? 'ok' : read.problem
  }
  const empty = { '/worlds': { body: [] } }
  assert.equal(await problemOf({ '/project-locations': { status: 404, body: 'not found' }, ...empty }), 'no-server')
  assert.equal(await problemOf({ '/project-locations': { body: '<!doctype html>' }, ...empty }), 'no-server')
  assert.equal(await problemOf({ '/project-locations': { body: { places: [] } }, ...empty }), 'no-server')
  assert.equal(await problemOf({ '/project-locations': { status: 401, body: {} }, '/authenticate/status': { body: { enabled: true } } }), 'sign-in')
  assert.equal(await problemOf({ '/project-locations': { status: 401, body: {} }, '/authenticate/status': { body: { enabled: false } } }), 'closed')
  assert.equal(await problemOf({ '/project-locations': { status: 401, body: {} } }), 'sign-in', 'an unreadable status still offers sign-in')
  assert.equal(await problemOf({ '/project-locations': { status: 403, body: {} } }), 'refused')
  assert.equal(await problemOf({}), 'offline')
  assert.equal(await problemOf({ '/project-locations': { status: 500, body: {} }, ...empty }), 'server-error')
  assert.equal(await problemOf({ '/project-locations': { body: [] }, ...empty }), 'server-error', 'an empty list is a failed read')
  assert.equal(
    await problemOf({ '/project-locations': { body: [location('proj-default', 'Unassigned', 0)] }, '/worlds': { status: 500, body: {} } }),
    'server-error',
    '"no scans" is not said when the worlds, which count uploads, could not be read',
  )
  assert.equal(await problemOf({ '/project-locations': { body: [location('proj-default', 'Unassigned', 0)] }, ...empty }), 'ok')
})

test('Unassigned scans come from both their worlds, and the headset opens the one with the newest', async () => {
  const { fetchFn } = fakeFetch({
    '/projects/proj-default/world': { body: world('proj-default', 'project-proj-default', [manifest('filed', { projectId: 'proj-default', capturedAt: '2026-01-01T00:00:00.000Z' })]) },
    '/worlds/default': { body: world(null, 'default', [manifest('loose', { projectId: null, capturedAt: '2026-02-01T00:00:00.000Z' })]) },
  })
  const read = await readPlaceScans('proj-default', fetchFn)
  assert.ok(read.ok)
  assert.deepEqual(read.value.scans.map((s) => [s.scanId, s.worldSlug]), [['loose', 'default'], ['filed', 'project-proj-default']])
  assert.equal(read.value.vrSlug, 'default')

  const missing = await readPlaceScans('proj-default', fakeFetch({
    '/projects/proj-default/world': { body: world('proj-default', 'project-proj-default', []) },
    '/worlds/default': { status: 404, body: {} },
  }).fetchFn)
  assert.ok(missing.ok, 'an install with no loose uploads has no default world')
  assert.deepEqual(missing.value, { scans: [], vrSlug: null })
})

test('another Place reads its own world only', async () => {
  const { fetchFn, asked } = fakeFetch({ '/projects/p%201/world': { body: world('p 1', 'project-p 1', [manifest('a', { projectId: 'p 1' })]) } })
  const read = await readPlaceScans('p 1', fetchFn)
  assert.ok(read.ok)
  assert.equal(read.value.vrSlug, 'project-p 1')
  assert.deepEqual(asked, ['/projects/p%201/world'])
})

/** A stand-in for an <a>: its attributes only. */
function fakeLink(href: string) {
  const attributes = new Map([['href', href]])
  return {
    getAttribute: (name: string) => attributes.get(name) ?? null,
    setAttribute: (name: string, value: string) => { attributes.set(name, value) },
  }
}

const uploadRoutes = {
  '/projects/p1/world': { body: world('p1', 'project-p1', [manifest('scan-new', { filename: '17-room.glb' })]) },
  '/worlds/default': { body: world(null, 'default', [manifest('scan-loose', { filename: '18-room.glb', projectId: null })]) },
}

test('an upload is linked by the scan the server names for its file', async () => {
  const { fetchFn } = fakeFetch(uploadRoutes)
  assert.equal(await findUploadedScanId({ projectId: 'p1', filename: '17-room.glb' }, fetchFn), 'scan-new')
  assert.equal(await findUploadedScanId({ projectId: null, filename: '18-room.glb' }, fetchFn), 'scan-loose')
  assert.equal(await findUploadedScanId({ projectId: 'p1', filename: 'gone.glb' }, fetchFn), null)
  assert.equal(await findUploadedScanId({ projectId: 'p2', filename: '17-room.glb' }, fetchFn), null)

  const link = fakeLink('/viewer.html?project=p1')
  await addUploadedScan(link, { projectId: 'p1', filename: '17-room.glb' }, fetchFn)
  assert.equal(link.getAttribute('href'), '/viewer.html?project=p1&scan=scan-new')

  const unknown = fakeLink('/viewer.html?project=p1')
  await addUploadedScan(unknown, { projectId: 'p1', filename: 'gone.glb' }, fetchFn)
  assert.equal(unknown.getAttribute('href'), '/viewer.html?project=p1', 'the link still opens the Place')
})

test('a link a later upload took over keeps the later address', async () => {
  const { fetchFn } = fakeFetch(uploadRoutes)
  const link = fakeLink('/viewer.html?project=p1')
  const first = addUploadedScan(link, { projectId: 'p1', filename: '17-room.glb' }, fetchFn)
  link.setAttribute('data-upload', 'the-next-one.glb')
  await first
  assert.equal(link.getAttribute('href'), '/viewer.html?project=p1')
})

test('the saved card opens the Place the scan went to, then the scan', async () => {
  const { fetchFn } = fakeFetch(uploadRoutes)
  const kept = fakeLink('/viewer.html')
  pointSavedScanLink(kept, { where: 'kept', projectId: 'p1' }, fetchFn)
  assert.equal(kept.getAttribute('href'), '/viewer.html')

  const older = fakeLink('/viewer.html')
  pointSavedScanLink(older, { where: 'uploaded' }, fetchFn)
  assert.equal(older.getAttribute('href'), '/viewer.html', 'a summary kept before the Place was recorded')

  const queued = fakeLink('/viewer.html')
  pointSavedScanLink(queued, { where: 'queued', projectId: null }, fetchFn)
  assert.equal(queued.getAttribute('href'), '/editor?project=proj-default&world=default')

  const uploaded = fakeLink('/viewer.html')
  pointSavedScanLink(uploaded, { where: 'uploaded', projectId: 'p1', filename: '17-room.glb' }, fetchFn)
  assert.equal(uploaded.getAttribute('href'), '/editor?project=p1')
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(uploaded.getAttribute('href'), '/editor?project=p1&scan=scan-new')
})

// The saved card's link is set up by the scanner's boot code, which node cannot load.
test('the scanner points the saved card\'s "View in 3D" at what was saved', () => {
  const main = readFileSync(new URL('../../../src/main.ts', import.meta.url), 'utf8')
  assert.match(main, /const savedCard = showSavedScanCard\(/)
  assert.match(main, /^ *if \(savedCard\?\.view\) pointSavedScanLink\(savedCard\.view, savedCard\.saved\)$/m)
})

// ─── The drawing ─────────────────────────────────────────────────────────────

/** Gives the stub's answers time to be read and drawn, and fails with `what` when they never are. */
async function until(done: () => boolean, what: string): Promise<void> {
  for (let turn = 0; turn < 500 && !done(); turn++) await new Promise((resolve) => setImmediate(resolve))
  assert.ok(done(), what)
}

const listenedBefore = (globalThis as { addEventListener?: unknown }).addEventListener

/**
 * The start screen's area, drawn from `routes` into a stand-in DOM. `vr`: the browser can start the headset editor.
 * `globalThis` hears of a change of server, as a page's does; Node's is not an event target.
 */
function startScreen(t: TestContext, routes: Routes, vr = false) {
  const doc = new FakeWindow().document
  const root = doc.createElement('section')
  doc.body.appendChild(root)
  const page = new EventTarget()
  const scope = globalThis as { addEventListener?: unknown }
  scope.addEventListener = page.addEventListener.bind(page)
  t.after(() => {
    if (listenedBefore) scope.addEventListener = listenedBefore
    else delete scope.addEventListener
  })
  const { fetchFn, asked } = fakeFetch(routes)
  const library = mountServerLibrary(root as unknown as HTMLElement, { fetchFn, headset: async () => vr })
  library.start()
  return {
    library,
    asked,
    serverChanged: () => page.dispatchEvent(new Event(SCAN_SERVER_CHANGE_EVENT)),
    shows: (words: string): boolean => root.textContent.includes(words),
    /** The links drawn and what each reads, by the key it is drawn with: `view:<scan>`, `edit:<scan>`, `vr:<place>`. */
    links: (): Map<string, string> => new Map(root
      .findAll((element) => element.tagName === 'A' && !!element.dataset['key'])
      .map((element) => [element.dataset['key']!, element.textContent])),
  }
}

/** One Place with one scan, on a server that lets this page save to it. The Place is open, as the newest one is. */
const oneScan = (): Routes => ({
  '/project-locations': { body: [location('p1', 'Garage', 1, '2026-03-01T00:00:00.000Z')] },
  '/worlds': { body: [] },
  '/projects/p1/world': { body: world('p1', 'project-p1', [manifest('bench', { name: 'Workbench scan' })]) },
  '/worlds/project-p1/share': { body: { links: {} } },
})

test('after a sign-out or a refusal, nothing an earlier session read stays on a shared device', async (t) => {
  const refusals: Array<[string, Routes]> = [
    ['Sign in needed.', { '/project-locations': { status: 401, body: {} }, '/authenticate/status': { body: { enabled: true } } }],
    ['Server closed.', { '/project-locations': { status: 401, body: {} }, '/authenticate/status': { body: { enabled: false } } }],
    ['Not allowed.', { '/project-locations': { status: 403, body: {} } }],
  ]
  for (const [said, refusal] of refusals) {
    const routes = oneScan()
    const screen = startScreen(t, routes)
    await until(() => screen.shows('Workbench scan'), 'the list is drawn')
    Object.assign(routes, refusal)
    screen.library.refresh()
    await until(() => screen.shows(said), said)
    assert.equal(screen.shows('Garage') || screen.shows('Workbench scan'), false, `${said} takes the names off the screen`)
    // Signed in again, perhaps by someone else: the Place's scans are read afresh, and none from before is drawn meanwhile.
    Object.assign(routes, oneScan(), { '/projects/p1/world': 'hang' })
    screen.library.refresh()
    await until(() => screen.shows('Garage'), 'the list is back')
    assert.ok(screen.shows('Loading scans…'), said)
    assert.equal(screen.shows('Workbench scan'), false, `${said} forgets the scans read before it`)
  }
})

test('a change of Scan server takes the old server\'s Places off the screen before the new one answers', async (t) => {
  const routes = oneScan()
  const screen = startScreen(t, routes)
  await until(() => screen.shows('Workbench scan'), 'the list is drawn')
  Object.assign(routes, { '/project-locations': 'hang', '/worlds': 'hang' })
  screen.serverChanged()
  assert.equal(screen.shows('Garage') || screen.shows('Workbench scan'), false)
  assert.equal(screen.asked.filter((path) => path === '/project-locations').length, 2, 'the new server is asked')
})

test('a scan with no model to show is offered as an editor page, never as a 3D view', async (t) => {
  const routes = oneScan()
  routes['/projects/p1/world'] = {
    body: world('p1', 'project-p1', [
      manifest('bench', { name: 'Workbench scan' }),
      manifest('failed', { name: 'Stairwell scan', status: 'error' }),
      manifest('video', { name: 'Yard video', status: 'processing' }),
    ]),
  }
  const screen = startScreen(t, routes)
  await until(() => screen.shows('Stairwell scan'), 'the scans are drawn')
  assert.equal(screen.links().get('view:bench'), 'View 3D')
  for (const id of ['failed', 'video']) {
    assert.equal(screen.links().has(`view:${id}`), false, `${id} has nothing to view`)
    assert.equal(screen.links().get(`edit:${id}`), 'Open in editor')
  }
})

const NEEDS_EDIT_LINK = 'Moving and renaming need this Place’s Edit link.'

test('a Place this page may not save to offers no Edit and no headset editor, and says what they need', async (t) => {
  // The share route asks for an editor, so its refusal means a move or a new name would be refused too.
  for (const status of [401, 403]) {
    const screen = startScreen(t, { ...oneScan(), '/worlds/project-p1/share': { status, body: {} } }, true)
    await until(() => screen.shows('Workbench scan'), 'the scan is drawn')
    assert.ok(screen.asked.includes('/worlds/project-p1/share'), 'the Place\'s own world is asked about')
    assert.deepEqual([...screen.links().keys()], ['view:bench'], `${status}: View 3D only`)
    assert.ok(screen.shows(NEEDS_EDIT_LINK), String(status))
  }
})

test('any other answer from the share route leaves Edit offered: nothing is hidden on a guess', async (t) => {
  const answers: Array<Routes[string]> = [{ body: { links: {} } }, { status: 404, body: {} }, { status: 500, body: {} }, 'throw']
  for (const answer of answers) {
    const said = JSON.stringify(answer)
    const screen = startScreen(t, { ...oneScan(), '/worlds/project-p1/share': answer }, true)
    await until(() => screen.shows('Workbench scan') && screen.links().has('vr:p1'), `${said}: the headset editor is offered`)
    assert.deepEqual([...screen.links().keys()], ['vr:p1', 'view:bench', 'edit:bench'], said)
    assert.equal(screen.links().get('edit:bench'), 'Edit', said)
    assert.equal(screen.links().get('vr:p1'), 'Edit this place in VR', said)
    assert.equal(screen.shows(NEEDS_EDIT_LINK), false, said)
  }
})
