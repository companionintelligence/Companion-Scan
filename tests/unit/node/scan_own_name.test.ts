import { scanFileReady } from '../../../src/project/home-model.ts'
/**
 * A scan with a name a person gave it goes by that name everywhere it is named: the editor's Scans row (scanRowWords), the
 * title of its page, Delete scan's question and Show's list of scans (scanTitle in viewer.ts) and the phone's room page.
 * A walk's file name ("room-scan-2026-12-16T08-44-33") is not a name of its own. Nor is the session id a scan sent with
 * no name is named by, nor the room's name the phone's upload page and tripod sent with a scan: those scans go by when
 * they were made. A name saved in Name and notes is the scan's own even when it reads as its room's, but a walk's file
 * name or a session's id saved back by Undo is still only what the scan is stored under. Undo of the first name saved
 * leaves the scan with none saved again.
 *
 * viewer.ts runs its DOM code when imported, so node cannot load it. Its functions are taken from the source and run with
 * what they call, as picked_panel_wiring.test.ts does.
 *
 * Run: node --no-warnings --test tests/unit/node/scan_own_name.test.ts
 */
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { scanLabel } from '../../../server/agent_mcp/place_facts.ts'
import { scanDownloadName } from '../../../server/download_name.ts'
import { memoryScanName } from '../../../server/memory_push.ts'
import type { IngestRequest } from '../../../src/capture/ingest-send.ts'
import { CONFIRM_DELETE_SCANS_TEXT } from '../../../src/capture/keyframe-consent.ts'
import * as roomModels from '../../../src/project/room-model.ts'
import { MEMORY_KEEPS_COPY } from '../../../src/shared/memory-keep.ts'
import { readServerStages } from '../../../src/shared/server-capabilities.ts'
import { createBackStack } from '../../../src/ui/fp/back-stack.ts'
import { scanWhen } from '../../../src/ui/fp/room-copy.ts'
import { openRoomPage, type RoomPageHandlers, type RoomPageView } from '../../../src/ui/fp/room-page.ts'
import { openUploadPage, type UploadHost } from '../../../src/ui/fp/upload-page.ts'
import { scanRowWords } from '../../../src/viewer/picked-panel-model.ts'
import { aboutScanName, nameSaved, ownScanName, shownScanName } from '../../../src/world/scan-name.ts'
import type { EditPatch, PlaceArea, Project, ScanManifest, WorldProject } from '../../../src/world/types.ts'
import { asDocument, FakeDocument, FakeEvent, FakeHistory } from '../../support/fake-dom.ts'

const VIEWER = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

function viewerFunction(name: string): string {
  const from = VIEWER.search(new RegExp(`\\n(async )?function ${name}\\(`))
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3))
}

const AT = '2026-12-25T01:57:00Z'
const NOW = Date.parse('2026-12-25T03:00:00Z')
const WHEN = scanWhen(Date.parse(AT), NOW)
const SESSION = 'sess-photo-20261225-015700-1a2b3c4d'

const PLACE = {
  projectId: 'home', name: 'Test flat', floors: [], createdAt: 1, updatedAt: 1,
  areas: [{ areaId: 'living', name: 'Living room', kind: 'room' }],
} as unknown as Project

/** The editor's world: its edit patches, which a test sets and afterEach clears. */
const WORLD = { editPatches: [] as EditPatch[] }

type NameAbout = { room: string | null, saved: boolean }
let aboutOfScan: ((scan: Partial<ScanManifest>) => NameAbout) | undefined
/** viewer.ts's scanNameAbout, in the Place above and the world's patches. */
function scanNameAbout(scan: Partial<ScanManifest>): NameAbout {
  aboutOfScan ??= new Function('currentProject', 'world', 'aboutScanName', `${viewerFunction('scanNameAbout')}\nreturn scanNameAbout`)(
    PLACE, WORLD, aboutScanName,
  ) as typeof aboutOfScan
  return aboutOfScan!(scan)
}

const scanTitle = new Function('ownScanName', 'scanWhen', 'Date', 'scanNameAbout', `${viewerFunction('scanTitle')}\nreturn scanTitle`)(
  ownScanName, scanWhen, { parse: Date.parse, now: () => NOW }, scanNameAbout,
) as (scan: Partial<ScanManifest>) => string

/** The patch the scan details route stores when a person saves a scan's name or notes (server/world/scan_details.ts). */
function detailsPatch(scan: ScanManifest, scanDetails: NonNullable<EditPatch['scanDetails']>): EditPatch {
  return { patchId: `p-${scan.scanId}`, worldId: 'w', scanId: scan.scanId, targetId: scan.filename, scope: 'scan', actorId: 'a', scanDetails, createdAt: AT } as EditPatch
}

function scan(scanId: string, extra: Partial<ScanManifest> = {}): ScanManifest {
  return { scanId, filename: `1798163653172_${scanId}.glb`, name: `room-scan-2026-12-25T01-57-10`, areaId: 'living', capturedAt: AT, status: 'ready', ...extra } as unknown as ScanManifest
}

test('a scan\'s page and Delete scan name it as its Scans row does', () => {
  const named = scan('a', { name: 'Living room, first walk' })
  assert.equal(scanTitle(named), 'Living room, first walk')
  assert.equal(scanTitle(named), scanRowWords(named, 4, false, NOW).title)
  // The Delete scan button asks with that title (wp-geo-map-viewer-wiring.test.ts holds the call).
  assert.match(viewerFunction('scanPage'), /void removeScanFromServer\(scan, scanTitle\(scan\)\)/)
})

test('a scan with no name of its own goes by when it was made, then by its file', () => {
  assert.equal(scanTitle(scan('a')), WHEN)
  assert.equal(scanTitle(scan('a', { name: 'autosave-room-scan-2026-12-25T01-57-10' })), WHEN)
  // A scan from a headset, a video or photos sent with no name is named by its session (scanNameFor in server/main.ts).
  for (const session of [SESSION, 'sess-0b6f1c2e-5a4d-4e8f-9c3b-2d7a1e6f4b90']) {
    const sent = scan('a', { name: session, filename: `${session}.glb` })
    assert.equal(scanTitle(sent), WHEN, session)
    assert.equal(scanRowWords(sent, 4, false, NOW).title, WHEN, session)
  }
  assert.equal(scanTitle(scan('a', { name: '', capturedAt: undefined })), '1798163653172_a.glb')
  assert.equal(scanTitle(scan('a', { capturedAt: undefined })), 'room-scan-2026-12-25T01-57-10')
})

function roomOf(scans: ScanManifest[], editPatches: EditPatch[] = []) {
  const world = { worldId: 'w', projectId: 'home', scans, things: [], jobs: [], editPatches, comments: [] } as unknown as WorldProject
  return roomModels.roomModel({ place: PLACE, world, roomId: 'living', inventory: [], stages: readServerStages({ pipelines: [] }) })!
}

const opened: Array<{ close(): void }> = []
afterEach(() => {
  for (const page of opened.splice(0)) page.close()
  WORLD.editPatches = []
})

async function scanRows(scans: ScanManifest[], editPatches: EditPatch[] = []): Promise<Array<{ title: string, line: string }>> {
  const fakeDoc = new FakeDocument()
  const handlers = new Proxy({} as RoomPageHandlers, { get: (target, key) => key in target ? target[key as keyof RoomPageHandlers] : async () => null })
  const view: RoomPageView = { placeName: 'Test flat', serverName: '127.0.0.1', offline: false, thingsLoading: false, canEdit: true, photosOn: false, now: NOW, model: roomOf(scans, editPatches) }
  const history = new FakeHistory()
  opened.push(openRoomPage(asDocument(fakeDoc), view, handlers, createBackStack(history, history)))
  await new Promise<void>((resolve) => setImmediate(resolve))
  const list = fakeDoc.getElementById('room-page-scans')
  assert.ok(list, 'the room page lists its scans')
  return list.querySelectorAll('[data-scan]').map((row) => ({
    title: row.querySelector('.fp-row-title')?.textContent ?? '',
    line: row.querySelector('.fp-row-meta')?.textContent ?? '',
  }))
}

test('the phone\'s room page lists a named scan by its name, with when it was made in its line', async () => {
  assert.equal(roomOf([scan('a', { name: 'Living room, first walk' })]).scans[0]!.name, 'Living room, first walk')
  assert.equal(roomOf([scan('a')]).scans[0]!.name, null, 'a walk\'s file name is not a name of its own')
  const rows = await scanRows([scan('a', { name: 'Living room, first walk', detectionCount: 4 })])
  assert.deepEqual(rows, [{ title: 'Living room, first walk', line: `${WHEN}. 4 things.` }])
})

test('the phone\'s room page still lists a scan with no name by when it was made', async () => {
  assert.deepEqual(await scanRows([scan('a', { detectionCount: 4 })]), [{ title: WHEN, line: '4 things.' }])
  const sent = scan('b', { name: SESSION, filename: `${SESSION}.glb`, detectionCount: 4 })
  assert.equal(roomOf([sent]).scans[0]!.name, null, 'a session\'s id is not a name of its own')
  assert.deepEqual(await scanRows([sent]), [{ title: WHEN, line: '4 things.' }])
})

/** The question Delete scan asks, from viewer.ts's removeScanFromServer, with the title the scan's page gives it. */
async function deleteQuestion(sent: ScanManifest): Promise<string> {
  const asked: string[] = []
  const remove = new Function('stitch', 'confirm', `${viewerFunction('removeScanFromServer')}\nreturn removeScanFromServer`)(
    null, (question: string) => { asked.push(question); return false },
  ) as (scan: ScanManifest, displayName: string) => Promise<void>
  await remove(sent, scanTitle(sent))
  assert.equal(asked.length, 1, 'Delete scan asks first')
  return asked[0]!
}

test('Deleting a scan says that Companion Memory keeps its copy and where to delete it, in the editor and with the photos it was made from', async () => {
  assert.ok((await deleteQuestion(scan('a'))).endsWith(MEMORY_KEEPS_COPY))
  assert.ok(CONFIRM_DELETE_SCANS_TEXT.endsWith(MEMORY_KEEPS_COPY))
})

/** A row of Show's list of scans, from the list in viewer.ts. */
function showRow(sent: ScanManifest): string {
  const list = VIEWER.match(/\n {4}list: \(world\?\.scans \?\? \[\]\)\.map\((\(scan\) => \(\{[^\n]*\}\))\),\n/)
  assert.ok(list, 'Show lists the scans')
  const row = new Function('roomNameOf', 'scanTitle', 'tickedScans', `return ${list[1]}`)(
    () => 'Living room', scanTitle, new Set<string>(),
  ) as (scan: ScanManifest) => { words: string }
  return row(sent).words
}

// The upload page and the tripod sent the room's name as the scan's, as it was typed: the room it saved into (roomNamed)
// may have it in other case.
const UPLOAD = scan('u', { name: 'Living room', filename: `${SESSION}.glb`, source: 'photo-ingest', keyframeCount: 12, detectionCount: 4 })
const TRIPOD = scan('t', { name: 'living room', filename: 'sess-photo-20261225-020500-5e6f7a8b.glb', source: 'station-dome', keyframeCount: 24, detectionCount: 4 })

test('a scan sent from the phone with its room\'s name goes by when it was made in the editor, as one sent with no name does', async () => {
  for (const sent of [UPLOAD, TRIPOD]) {
    assert.equal(scanTitle(sent), WHEN, `the page of the ${sent.source} scan`)
    const question = await deleteQuestion(sent)
    assert.ok(question.startsWith(`Delete "${WHEN}" from your Companion Server?`), question)
    assert.equal(showRow(sent), `Living room, ${WHEN}`, sent.source)
    assert.deepEqual(scanNameAbout(sent), { room: 'Living room', saved: false })
    assert.deepEqual(scanRowWords(sent, 4, false, NOW, scanNameAbout(sent)), { title: WHEN, line: '4 things. Not lined up.' }, sent.source)
  }
  // A name of its own in that room still counts.
  assert.equal(scanTitle({ ...UPLOAD, name: 'Living room, by the window' }), 'Living room, by the window')
})

test('the phone\'s room page lists a scan sent with its room\'s name by when it was made, as one sent with no name', async () => {
  assert.deepEqual(roomOf([UPLOAD, TRIPOD]).scans.map((one) => one.name), [null, null], 'the room\'s name is not a name of its own')
  const rows = await scanRows([UPLOAD, TRIPOD])
  assert.deepEqual(rows.map((row) => row.title), [WHEN, WHEN])
  const noName = (sent: ScanManifest): ScanManifest => ({ ...sent, name: sent.filename.replace(/\.glb$/, '') })
  assert.deepEqual(rows, await scanRows([noName(UPLOAD), noName(TRIPOD)]))
  // A name of its own in that room still counts.
  assert.equal(roomOf([{ ...UPLOAD, name: 'Living room, by the window' }]).scans[0]!.name, 'Living room, by the window')
})

test('a name saved in Name and notes shows whatever it matches, the room\'s name included', async () => {
  // An upload named after its room, then that same name saved by a person; and a walk given its room's name.
  const upload = { ...UPLOAD, name: 'Living room' } as ScanManifest
  const walk = scan('w', { name: 'living room' })
  WORLD.editPatches = [detailsPatch(upload, { name: 'Living room' }), detailsPatch(walk, { name: 'living room' })]
  // The phone's room page first, then the editor.
  assert.deepEqual(roomOf([upload, walk], WORLD.editPatches).scans.map((one) => one.name), ['Living room', 'living room'])
  const rows = await scanRows([upload], WORLD.editPatches)
  assert.deepEqual(rows, [{ title: 'Living room', line: rows[0]!.line }])
  assert.ok(rows[0]!.line.startsWith(`${WHEN}.`), rows[0]!.line)
  for (const [sent, name] of [[upload, 'Living room'], [walk, 'living room']] as const) {
    assert.deepEqual(scanNameAbout(sent), { room: 'Living room', saved: true })
    assert.equal(scanTitle(sent), name)
    assert.ok((await deleteQuestion(sent)).startsWith(`Delete "${name}" from your Companion Server?`))
    assert.equal(showRow(sent), `Living room, ${name}`)
    assert.deepEqual(scanRowWords(sent, 4, false, NOW, scanNameAbout(sent)), { title: name, line: `${WHEN}. 4 things. Not lined up.` })
  }
})

test('only a saved name counts as saved: notes alone leave an upload named after its room going by its time', async () => {
  const notes = [detailsPatch(UPLOAD, { notes: 'By the window' })]
  WORLD.editPatches = notes
  assert.equal(roomOf([UPLOAD], notes).scans[0]!.name, null)
  assert.deepEqual(scanNameAbout(UPLOAD), { room: 'Living room', saved: false })
  assert.equal(scanTitle(UPLOAD), WHEN)
  // Another scan's saved name is not this one's.
  WORLD.editPatches = [detailsPatch(TRIPOD, { name: 'living room' })]
  assert.equal(scanTitle(UPLOAD), WHEN)
})

test('a walk with its room\'s name keeps it: only the upload page and the tripod sent the room\'s name', async () => {
  const walk = scan('w', { name: 'Living room', detectionCount: 4 })
  assert.equal(roomOf([walk]).scans[0]!.name, 'Living room')
  assert.deepEqual(await scanRows([walk]), [{ title: 'Living room', line: `${WHEN}. 4 things.` }])
  assert.equal(scanTitle(walk), 'Living room')
  assert.equal(scanRowWords(walk, 4, false, NOW, scanNameAbout(walk)).title, 'Living room')
})

/** An anchor of the editor's downloads, as far as viewer.ts sets it. */
interface FakeLink { hidden: boolean, href: string, download: string, removeAttribute(name: string): void, setAttribute(name: string, value: string): void }

/**
 * The names the editor gives a scan's downloads, keyed by the link's id: the located GLB, the GeoJSON and the tagged GLB
 * (showLasDownloads), then the splat's PLY and SOG (setSplatDownloadLink).
 */
function downloadNames(sent: ScanManifest): Record<string, string> {
  const links = new Map<string, FakeLink>()
  const link = (id: string): FakeLink => {
    let one = links.get(id)
    if (!one) {
      const made: FakeLink = { hidden: true, href: '', download: '', removeAttribute: () => {}, setAttribute: (name, value) => { if (name === 'download') made.download = value } }
      links.set(id, one = made)
    }
    return one
  }
  const document = { getElementById: link, querySelector: (selector: string) => link(selector.replace(/^#/, '')) }
  const [showLasDownloads, setSplatDownloadLink] = new Function(
    'document', 'world', 'scansRefused', 'accessToken', 'objectEarthFrame', 'signedHref', 'showPointCloudLasLinks',
    'scanFilePath', 'splatPlyUrl', 'splatSogUrl', 'scanAccess', 'showBlenderDownload', 'canEdit', 'shownScanName', 'scanNameAbout', 'scanFileReady',
    `${viewerFunction('showLasDownloads')}\n${viewerFunction('setSplatDownloadLink')}\nreturn [showLasDownloads, setSplatDownloadLink]`,
  )(
    document, { shareSlug: 'test-flat' }, false, '', () => true, (url: string) => url, () => {},
    (url: string) => url, () => '/scans/a.splat.ply', () => '/scans/a.sog', () => null, () => {}, () => false, shownScanName, scanNameAbout, scanFileReady,
  ) as [(scan: ScanManifest, points: number) => void, (scan: ScanManifest, layer: unknown) => void]
  showLasDownloads(sent, 0)
  setSplatDownloadLink(sent, { finish: { status: 'ok', sogPath: 'a.sog' } })
  const names = Object.fromEntries([...links].filter(([, one]) => one.download).map(([id, one]) => [id, one.download]))
  assert.deepEqual(Object.keys(names).sort(), ['scan-earth-glb', 'scan-earth-json', 'scan-tagged-glb', 'splat-download-link', 'splat-download-sog-link'])
  return names
}

/** Each of a scan's downloads, named `name`. */
const namedAs = (name: string): Record<string, string> => ({
  'scan-earth-glb': `${name}.located.glb`, 'scan-earth-json': `${name}.geojson`, 'scan-tagged-glb': `${name}.tagged.glb`,
  'splat-download-link': `${name}.splat.ply`, 'splat-download-sog-link': `${name}.sog`,
})

test('the editor names a scan\'s downloads by the name it is stored under, so two walks of one room with no names save apart', () => {
  // Two walks in Living room with no name typed, each stored under its file's name, as on main.
  const first = scan('w1', { name: 'room-scan-2026-12-25T01-57-10' })
  const second = scan('w2', { name: 'room-scan-2026-12-25T02-04-31' })
  assert.deepEqual(downloadNames(first), namedAs('room-scan-2026-12-25T01-57-10'))
  assert.deepEqual(downloadNames(second), namedAs('room-scan-2026-12-25T02-04-31'))
  assert.deepEqual(downloadNames(scan('w', { areaId: undefined })), namedAs('room-scan-2026-12-25T01-57-10'), 'in no room the same')
  // A scan sent with no name (from a headset, or photos sent with none) is stored under its session's id (scanNameFor in server/main.ts).
  const sent = scan('s', { name: SESSION, filename: `${SESSION}.glb`, source: 'photo-ingest' })
  assert.deepEqual(downloadNames(sent), namedAs(SESSION))
  // One the upload page sent with the room's name as the scan's is stored under it.
  assert.deepEqual(downloadNames(UPLOAD), namedAs('Living room'))
  // A name saved in Name and notes is the one the row holds, also when it reads as its room's.
  assert.deepEqual(downloadNames({ ...sent, name: 'Living room, by the window' }), namedAs('Living room, by the window'))
  WORLD.editPatches = [detailsPatch(first, { name: 'living room' })]
  assert.deepEqual(downloadNames({ ...first, name: 'living room' }), namedAs('living room'))
})

test('what a scan goes by to a person or a tool: its own name, else its room\'s, else what it is stored under', () => {
  const sent = scan('s', { name: SESSION, filename: `${SESSION}.glb`, source: 'photo-ingest' })
  const about = aboutScanName(sent, [], PLACE.areas)
  assert.deepEqual(about, { room: 'Living room', saved: false })
  assert.equal(shownScanName({ ...sent, name: 'Living room, by the window' }, about), 'Living room, by the window')
  assert.equal(shownScanName(sent, about), 'Living room')
  assert.equal(shownScanName(sent, aboutScanName({ ...sent, areaId: undefined }, [], PLACE.areas)), SESSION)
  assert.equal(shownScanName({ ...sent, name: '' }, {}), 's', 'with no name at all, its id')
  // The Place's own area is no room, as Home has none for it.
  const site = [...PLACE.areas!, { areaId: 'whole', name: 'Test flat', kind: 'site' as const }]
  assert.deepEqual(aboutScanName({ ...sent, areaId: 'whole' }, [], site), { room: null, saved: false })
})

test('a walk\'s file name or a session\'s id put back by Undo of a rename is still no name of its own', () => {
  // Undo of a rename saves the name the scan had before (putScanFieldBack in viewer.ts), as a details patch.
  const walk = scan('w')
  const sent = scan('s', { name: SESSION, filename: `${SESSION}.glb`, source: 'photo-ingest' })
  WORLD.editPatches = [detailsPatch(walk, { name: walk.name }), detailsPatch(sent, { name: SESSION })]
  for (const one of [walk, sent]) {
    assert.deepEqual(scanNameAbout(one), { room: 'Living room', saved: true })
    assert.equal(ownScanName(one, scanNameAbout(one)), null, one.name)
    assert.equal(scanTitle(one), WHEN, one.name)
    assert.equal(shownScanName(one, scanNameAbout(one)), 'Living room', one.name)
  }
  assert.deepEqual(roomOf([walk, sent], WORLD.editPatches).scans.map((one) => one.name), [null, null])
})

test('Undo of the first name saved for an upload in its room leaves it going by its time again, as the scan beside it does', async () => {
  // Renamed "Big kitchen", then Undo: putScanFieldBack saves the room's name the upload was stored under with own: false.
  const undone = [detailsPatch(UPLOAD, { name: 'Big kitchen' }), detailsPatch(UPLOAD, { name: 'Living room', own: false })]
  WORLD.editPatches = undone
  assert.equal(nameSaved(undone, UPLOAD), false)
  assert.deepEqual(scanNameAbout(UPLOAD), { room: 'Living room', saved: false })
  assert.equal(scanTitle(UPLOAD), WHEN)
  assert.ok((await deleteQuestion(UPLOAD)).startsWith(`Delete "${WHEN}" from your Companion Server?`))
  assert.equal(showRow(UPLOAD), `Living room, ${WHEN}`)
  assert.deepEqual(scanRowWords(UPLOAD, 4, false, NOW, scanNameAbout(UPLOAD)), scanRowWords(TRIPOD, 4, false, NOW, scanNameAbout(TRIPOD)))
  assert.deepEqual(roomOf([UPLOAD, TRIPOD], undone).scans.map((one) => one.name), [null, null])
  // What the server names it by is what it was before the rename too: the room's, also once it leaves the room.
  assert.equal(memoryScanName(UPLOAD, { name: 'Living room' }, aboutScanName(UPLOAD, undone, PLACE.areas)), 'Living room')
  assert.equal(ownScanName({ ...UPLOAD, areaId: undefined }, aboutScanName({ ...UPLOAD, areaId: undefined }, undone, PLACE.areas)), 'Living room')
  // A name typed after that is saved again. Undo of a later rename puts a saved name back as saved.
  for (const later of [[...undone, detailsPatch(UPLOAD, { name: 'Living room' })], [...undone, detailsPatch(UPLOAD, { name: 'Den' }), detailsPatch(UPLOAD, { name: 'Living room' })]]) {
    WORLD.editPatches = later
    assert.equal(nameSaved(later, UPLOAD), true)
    assert.equal(scanTitle(UPLOAD), 'Living room')
  }
})

/** The fields the phone's upload page sends photos into Living room with, from the page itself over a stand-in server. */
async function sentFromUploadPage(): Promise<Readonly<Record<string, string>>> {
  const fakeDoc = new FakeDocument()
  const sends: IngestRequest[] = []
  const host: UploadHost = {
    kind: 'photos',
    serverName: () => 'beta-red',
    canBuild: () => true,
    canWalk: () => true,
    place: () => PLACE,
    pickPlace: async () => PLACE,
    target: async (place) => ({ place, areaId: 'living' }),
    send: (request) => {
      sends.push(request)
      return { answer: new Promise(() => {}), cancel: () => {} }
    },
    signIn: (done) => done(),
    sent: () => {},
  }
  const history = new FakeHistory()
  opened.push(openUploadPage(asDocument(fakeDoc), host, createBackStack(history, history)))
  const tap = (id: string): void => {
    const button = fakeDoc.getElementById(id)
    assert.ok(button, `#${id} is on the page`)
    button.click()
  }
  tap('upload-choose')
  const picker = fakeDoc.body.querySelectorAll('input').find((input) => (input as unknown as { type?: string }).type === 'file')
  assert.ok(picker, 'a picker is open')
  ;(picker as unknown as { files: File[] }).files = Array.from({ length: 24 }, (_, i) => new File([`photo ${i}`], `p${i}.jpg`, { type: 'image/jpeg' }))
  picker.dispatchEvent(new FakeEvent('change'))
  await new Promise<void>((resolve) => setImmediate(resolve))
  tap('upload-change-saves')
  const room = fakeDoc.getElementById('upload-room-name')!
  room.value = 'Living room'
  room.dispatchEvent(new FakeEvent('input', { bubbles: true }))
  tap('upload-saves-done')
  tap('upload-send')
  for (let i = 0; i < 4 && sends.length === 0; i += 1) await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(sends.length, 1, 'the photos are sent')
  return sends[0]!.fields
}

/** The row a server makes of photos sent with `fields`: named by the name they came with, else by their session (registerSessionScan and scanNameFor in server/main.ts). */
function storedFrom(fields: Readonly<Record<string, string>>): ScanManifest {
  return scan('u', { name: fields['name'] || SESSION, filename: `${SESSION}.glb`, source: 'photo-ingest', areaId: fields['areaId'], projectId: fields['projectId'] })
}

test('photos the upload page sends into a room are stored under the room\'s name, so a server with none of these readers names them by it', async () => {
  const fields = await sentFromUploadPage()
  assert.deepEqual(fields, { name: 'Living room', projectId: 'home', areaId: 'living' })
  // An older server shows a scan by the name it is stored under, on every page and in every file: the room's, not the session's id.
  const stored = storedFrom(fields)
  assert.equal(stored.name, 'Living room')
  // This one sets it aside while the scan is in that room: its page goes by when it was made and the rest by the room.
  assert.equal(scanTitle(stored), WHEN)
  assert.equal(shownScanName(stored, scanNameAbout(stored)), 'Living room')
  assert.deepEqual(downloadNames(stored), namedAs('Living room'))
})

test('a scan the upload page sent into a room keeps the room\'s name once moved to no room or into another Place', async () => {
  const stored = storedFrom(await sentFromUploadPage())
  const office: PlaceArea[] = [{ areaId: 'desk', name: 'Desk', kind: 'room' } as PlaceArea]
  // No room set on its page (putScanInRoom), then filed under another Place in its room Desk.
  const moved: Array<[ScanManifest, readonly PlaceArea[], { name: string } | null]> = [
    [{ ...stored, areaId: undefined } as ScanManifest, PLACE.areas!, null],
    [{ ...stored, projectId: 'office', areaId: 'desk' }, office, { name: 'Desk' }],
  ]
  for (const [one, areas, room] of moved) {
    const about = aboutScanName(one, [], areas)
    assert.equal(scanDownloadName(one, 'tagged.glb'), 'Living room.tagged.glb', one.areaId ?? 'no room')
    assert.equal(memoryScanName(one, room, about), 'Living room')
    assert.equal(scanLabel({ scan: one, nameAbout: about }), 'Living room')
    assert.equal(ownScanName(one, about), 'Living room')
  }
  const noRoom = moved[0]![0]
  assert.equal(scanTitle(noRoom), 'Living room')
  assert.deepEqual(downloadNames(noRoom), namedAs('Living room'))
})
