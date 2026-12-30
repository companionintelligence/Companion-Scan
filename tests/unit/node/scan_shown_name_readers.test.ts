/**
 * The pages that name a scan away from its own page and its room's Scans list call it by the name it goes by
 * (shownScanName, src/world/scan-name.ts): its own, else its room's, else when it was made, else what it is stored under.
 * A scan sent with no name, from a headset or as photos or a video sent with none, is stored under its session id
 * ("sess-photo-..."). Read as it is stored, these pages showed that id where the room's name says more: the line under
 * Name and notes, the editor's job list, the Move banner, the scan results dialog, the Mac's splat panel, Compare walks,
 * the phone's server library, Explore and the headset editor's layer list.
 *
 * viewer.ts runs its DOM code when imported, so node cannot load it. Its functions are taken from the source and run with
 * what they call, as scan_own_name.test.ts does.
 *
 * Run: node --no-warnings --test tests/unit/node/scan_shown_name_readers.test.ts
 */
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { listScans } from '../../../src/explore/model.ts'
import { HOME_COPY } from '../../../src/ui/fp/home-copy.ts'
import { scanWhen } from '../../../src/ui/fp/room-copy.ts'
import { shapeScans } from '../../../src/ui/server-library.ts'
import { describeRegisterResult, type PlaceRegisterResult, type PlaceRegisterScanRef } from '../../../src/world/register-proposal.ts'
import { aboutScanName, ownScanName, shownScanName } from '../../../src/world/scan-name.ts'
import type { EditPatch, Project, ScanManifest } from '../../../src/world/types.ts'

const source = (path: string): string => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')
const VIEWER = source('src/viewer/viewer.ts')

function viewerFunction(name: string): string {
  const from = VIEWER.search(new RegExp(`\\n(async )?function ${name}\\(`))
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  return VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3)
}

const AT = '2026-12-28T05:57:17Z'
const NOW = Date.parse('2026-12-28T07:00:00Z')
const WHEN = scanWhen(Date.parse(AT), NOW)
const SESSION = 'sess-photo-20261228-055717-bf16d82f'
const WALK_FILE = 'room-scan-2026-12-28T05-55-02'

const PLACE = {
  projectId: 'home', name: 'Test flat', floors: [], createdAt: 1, updatedAt: 1,
  areas: [{ areaId: 'kitchen', name: 'Kitchen', kind: 'room' }, { areaId: 'site', name: 'Test flat', kind: 'site' }],
} as unknown as Project

const WORLD = { editPatches: [] as EditPatch[], scans: [] as ScanManifest[] }
afterEach(() => {
  WORLD.editPatches = []
  WORLD.scans = []
})

function scan(scanId: string, extra: Partial<ScanManifest> = {}): ScanManifest {
  return { scanId, filename: `${SESSION}.glb`, name: SESSION, source: 'photo-ingest', areaId: 'kitchen', capturedAt: AT, status: 'ready', ...extra } as unknown as ScanManifest
}

interface ViewerNames {
  scanNameAbout(scan: ScanManifest): { room: string | null, saved: boolean }
  scanShownName(scan: ScanManifest): string
}
let viewerNames: ViewerNames | undefined
/** viewer.ts's scanNameAbout and scanShownName, over the Place and the world above, at NOW. */
function viewer(): ViewerNames {
  viewerNames ??= new Function('currentProject', 'world', 'aboutScanName', 'shownScanName', 'scanWhen', 'Date', `
    ${stripTypeScriptTypes(viewerFunction('scanNameAbout'))}
    ${stripTypeScriptTypes(viewerFunction('scanShownName'))}
    return { scanNameAbout, scanShownName }`)(PLACE, WORLD, aboutScanName, shownScanName, scanWhen, { parse: Date.parse, now: () => NOW }) as ViewerNames
  return viewerNames
}

test('the shown name: its own, else its room\'s, else what the page gives, else what it is stored under', () => {
  const sent = scan('p')
  assert.equal(shownScanName(sent, { room: 'Kitchen' }, WHEN), 'Kitchen')
  assert.equal(shownScanName(sent, { room: null }, WHEN), WHEN)
  assert.equal(shownScanName(sent, { room: null }), SESSION, 'a file or an agent\'s answer gives no time')
  assert.equal(shownScanName(scan('n', { name: 'Kitchen corner' }), { room: 'Kitchen' }, WHEN), 'Kitchen corner')
  assert.equal(shownScanName(scan('w', { name: WALK_FILE, source: undefined }), { room: null }, WHEN), WHEN)
})

test('the editor names a scan with no name of its own by its room, else by when it was made', () => {
  assert.equal(viewer().scanShownName(scan('p')), 'Kitchen')
  assert.equal(viewer().scanShownName(scan('w', { name: WALK_FILE, source: undefined, filename: `${WALK_FILE}.glb` })), 'Kitchen')
  assert.equal(viewer().scanShownName(scan('p', { areaId: null })), WHEN)
  assert.equal(viewer().scanShownName(scan('p', { areaId: 'site' })), WHEN, 'the Place\'s own area is no room')
  assert.equal(viewer().scanShownName(scan('p', { areaId: null, capturedAt: undefined })), SESSION, 'with no time, what it is stored under')
  assert.equal(viewer().scanShownName(scan('n', { name: 'Kitchen corner' })), 'Kitchen corner')
  // An upload stored with the room's name goes by the room; once a person saved that name it is its own.
  const old = scan('o', { name: 'Kitchen', filename: 'old.glb' })
  assert.equal(viewer().scanShownName(old), 'Kitchen')
  assert.equal(viewer().scanShownName({ ...old, areaId: null }), 'Kitchen', 'in no room a name it was sent with is its own')
})

test('the line under Name and notes gives the name a person gave the scan, never its session id or its walk\'s file name', () => {
  const line = viewerFunction('scanPage').split('\n').find((text) => text.includes("getElementById('scan-details-now')"))
  assert.ok(line, 'scanPage writes the line under Name and notes')
  assert.match(line, /\[ownScanName\(scan, scanNameAbout\(scan\)\), scan\.notes\]\.filter\(Boolean\)\.join\('\. '\)/)
  const said = (one: ScanManifest) => [ownScanName(one, viewer().scanNameAbout(one)), one.notes].filter(Boolean).join('. ')
  assert.equal(said(scan('p')), '')
  assert.equal(said(scan('p', { notes: 'By the window' })), 'By the window')
  assert.equal(said(scan('w', { name: WALK_FILE, source: undefined })), '')
  assert.equal(said(scan('n', { name: 'Kitchen corner', notes: 'By the window' })), 'Kitchen corner. By the window')
})

test('the job list, the Move banner, the Mac\'s splat panel, an anchor pin and the scan results dialog use those names', () => {
  assert.match(viewerFunction('renderJobs'), /const jobScan = job\.scanId \? world\?\.scans\.find\(scan => scan\.scanId === job\.scanId\) : undefined\n\s+const scanName = jobScan \? scanShownName\(jobScan\) : null/)
  assert.match(viewerFunction('moveName'), /return scan \? scanShownName\(scan\) : 'this scan'/)
  assert.match(VIEWER, /currentScan: \(\) => \{[\s\S]{0,400}name: scanShownName\(scan\),/)
  assert.match(VIEWER, /buildAnchorPin\(ANCHOR_ACTUAL_COLOR, `actual \$\{name\} \S \$\{scanShownName\(scan\)\}`\)/)
  // The dialog is titled as the scan's page it opens over is (scanTitle).
  assert.match(VIEWER, /showScanResults\(\{\n\s+scan: chosen,\n\s+name: scanTitle\(chosen\),/)
  const results = source('src/viewer/scan-results.ts')
  assert.match(results, /const name = element\('h2', opts\.name\)/)
  assert.doesNotMatch(results, /scan\.name \|\| scan\.filename/)
  // Compare walks names each walk the same way, with "Walk 2" or "Untitled" where it has neither name.
  assert.match(VIEWER, /name: \(walk, otherwise\) => shownScanName\(walk, scanNameAbout\(walk\), otherwise\),/)
  const paired = source('src/viewer/paired-review.ts')
  assert.match(paired, /name\(w, 'Walk ' \+ \(i \+ 1\)\)/)
  assert.match(paired, /walk \? options\.name\(walk, 'Untitled'\) : 'Untitled'/)
  assert.doesNotMatch(paired, /\.name \|\| /)
})

/** viewer.ts's scanName for the alignment check card (registerProposalHost), over the Place and the world above. */
function cardScanName(): (scanId: string) => string | null {
  const arrow = VIEWER.match(/\nconst registerProposalHost = \{\n {2}world: \(\) => world,\n(?: {2}\/\/[^\n]*\n)* {2}scanName: (\(scanId: string\) => \{\n[\s\S]*?\n {2}\}),\n/)
  assert.ok(arrow, 'the card\'s host names its scans')
  return new Function('world', 'ownScanName', 'scanNameAbout', 'scanShownName', `return ${stripTypeScriptTypes(arrow[1]!)}`)(
    WORLD, ownScanName, viewer().scanNameAbout, viewer().scanShownName,
  ) as (scanId: string) => string | null
}

test('the alignment check card names a scan by the name a person gave it, else by the name it is stored under now', () => {
  // Two walks in Kitchen with no name typed, as the check stored them: by their files' names. Named after the room, the card
  // would read "Kitchen" and "Compared with Kitchen."
  const walks = [WALK_FILE, 'room-scan-2026-12-28T06-10-40'].map((name, i) => scan(`w${i}`, { name, filename: `${name}.glb`, source: undefined }))
  WORLD.scans = [...walks, scan('n', { name: 'Kitchen corner' }), scan('p')]
  const scanName = cardScanName()
  assert.deepEqual(['w0', 'w1', 'n', 'p', 'gone'].map(scanName), [WALK_FILE, 'room-scan-2026-12-28T06-10-40', 'Kitchen corner', SESSION, null])
  const ref = (one: ScanManifest): PlaceRegisterScanRef => ({ scanId: one.scanId, filename: one.filename, name: one.name, localToWorld: [] })
  const result = {
    proposal: { status: 'refused', transform: null, reason: 'ambiguous', score: 0.1, overlapFraction: 0.5 },
    moving: ref(walks[0]!), reference: ref(walks[1]!), comparisons: [], params: {}, comparedAt: AT, elapsedMs: 1,
  } as unknown as PlaceRegisterResult
  const named = (one: PlaceRegisterScanRef): string => scanName(one.scanId) ?? (one.name || one.filename)
  assert.equal(named(result.moving), WALK_FILE)
  assert.ok(describeRegisterResult(result, named).lines.includes('Compared with room-scan-2026-12-28T06-10-40.'))
  // A name a person gives the reference after the check is the one it says.
  WORLD.scans[1] = { ...walks[1]!, name: 'Kitchen, by the door' }
  WORLD.editPatches = [{ patchId: 'd', worldId: 'w', scanId: 'w1', targetId: walks[1]!.filename, scope: 'scan', scanDetails: { name: 'Kitchen, by the door' }, createdAt: AT } as EditPatch]
  assert.ok(describeRegisterResult(result, named).lines.includes('Compared with Kitchen, by the door.'))
  // A check run after that name stored it. Undo of the name puts back the walk's file name as none of its own. The
  // card says that name, not the one the check stored.
  const checkedNamed = { ...result, reference: { ...result.reference, name: 'Kitchen, by the door' } } as PlaceRegisterResult
  WORLD.scans[1] = walks[1]!
  WORLD.editPatches = [...WORLD.editPatches, { patchId: 'u', worldId: 'w', scanId: 'w1', targetId: walks[1]!.filename, scope: 'scan', scanDetails: { name: walks[1]!.name, own: false }, createdAt: AT } as EditPatch]
  assert.ok(describeRegisterResult(checkedNamed, named).lines.includes('Compared with room-scan-2026-12-28T06-10-40.'))
})

test('the alignment check card reads the host\'s names, else the names the job stored', () => {
  const card = source('src/viewer/register-proposal.ts')
  assert.match(card, /const named = \(ref: PlaceRegisterScanRef\): string => host\.scanName\?\.\(ref\.scanId\) \?\? \(ref\.name \|\| ref\.filename\)/)
  assert.match(card, /describeRegisterResult\(result, named\)/)
  assert.match(card, /describeSfmResult\(result, named\)/)
  assert.match(card, /register-title', named\(result\.moving\)\)/)
})

test('a scan in no room is named by its own name or when it was made where the editor would give its room', () => {
  const roomOrScan = new Function('roomNameOf', 'HOME_COPY', 'scanShownName', `${stripTypeScriptTypes(viewerFunction('roomOrScan'))}\nreturn roomOrScan`)(
    (one: ScanManifest) => one.areaId === 'kitchen' ? 'Kitchen' : HOME_COPY.noRoom, HOME_COPY, viewer().scanShownName,
  ) as (scan: ScanManifest) => string
  assert.equal(roomOrScan(scan('p')), 'Kitchen')
  assert.equal(roomOrScan(scan('p', { areaId: null })), WHEN)
  assert.equal(roomOrScan(scan('n', { name: 'Hall walk', areaId: null })), 'Hall walk')
  assert.match(viewerFunction('findRoomArea'), /return \{ areaId, name: area\?\.name \|\| scanShownName\(scan\) \}/)
})

test('the phone\'s server library calls a scan by its room, else "Unnamed scan", never by its session id', () => {
  const world = (scans: ScanManifest[], editPatches: EditPatch[] = []) => ({ shareSlug: 'project-home', projectId: 'home', scans, jobs: [], editPatches })
  const walk = scan('w', { name: WALK_FILE, source: undefined, filename: `${WALK_FILE}.glb`, capturedAt: '2026-12-28T05:55:02Z' })
  const named = scan('n', { name: '  Kitchen corner  ', filename: 'corner.glb', capturedAt: '2026-12-28T05:50:00Z' })
  const loose = scan('l', { areaId: null, filename: 'loose.glb', capturedAt: '2026-12-28T05:40:00Z' })
  const listed = shapeScans(world([scan('p'), walk, named, loose]), 'home', PLACE.areas)
  assert.deepEqual(listed.map((one) => one.name), ['Kitchen', 'Kitchen', 'Kitchen corner', 'Unnamed scan'])
  // With no areas to read, as for the Unassigned Place, no scan is called by a room.
  assert.deepEqual(shapeScans(world([scan('p')]), 'home').map((one) => one.name), ['Unnamed scan'])
  // A name a person saved for it is its own, even a walk's that reads as the room's. An upload sent with it is not.
  const walkNamed = scan('k', { name: 'Kitchen', filename: 'k.glb', source: undefined })
  const upload = scan('u', { name: 'kitchen', filename: 'u.glb', capturedAt: '2026-12-28T05:30:00Z' })
  const saved = { patchId: 'p-1', worldId: 'w', scanId: 'u', targetId: 'u.glb', scope: 'scan', actorId: 'a', scanDetails: { name: 'kitchen' }, createdAt: AT } as EditPatch
  assert.deepEqual(shapeScans(world([walkNamed, upload]), 'home', PLACE.areas).map((one) => one.name), ['Kitchen', 'Kitchen'])
  assert.deepEqual(shapeScans(world([walkNamed, upload], [saved]), 'home', PLACE.areas).map((one) => one.name), ['Kitchen', 'kitchen'])
})

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

test('Explore lists a Place\'s scans by the names they go by, with the Place\'s rooms from /projects', async () => {
  const answers = new Map<string, unknown>([
    ['/worlds', [{ shareSlug: 'project-home', name: 'Test flat', scanCount: 3 }]],
    ['/worlds/project-home', {
      projectId: 'home', editPatches: [], jobs: [],
      scans: [scan('p'), scan('n', { name: 'Kitchen corner', filename: 'corner.json' }), scan('l', { areaId: null, filename: 'loose.json' })],
    }],
    ['/projects', [PLACE]],
  ])
  const fetched: string[] = []
  let places = true
  globalThis.fetch = (async (input: string | URL | Request) => {
    const path = new URL(String(input), 'http://scan.test').pathname
    fetched.push(path)
    if (path === '/projects' && !places) return new Response('no', { status: 500 })
    return answers.has(path) ? Response.json(answers.get(path)) : new Response('missing', { status: 404 })
  }) as typeof fetch
  const names = async () => (await listScans()).map((space) => space.name)
  // The session id's GLB has no floor plan here, which leaves it listed with an empty plan.
  assert.deepEqual(await names(), ['Test flat · Kitchen', 'Test flat · Kitchen corner', `Test flat · ${SESSION}`])
  assert.ok(fetched.includes('/projects'))
  // A Place list that can't be read names no room. Explore still lists the scans.
  places = false
  assert.deepEqual(await names(), [`Test flat · ${SESSION}`, 'Test flat · Kitchen corner', `Test flat · ${SESSION}`])
})

test('the headset editor lists a scan\'s layers by the name it goes by, with the Place\'s rooms', () => {
  const xr = source('src/viewer/xr-world.ts')
  assert.match(xr, /if \(world\.projectId\) this\.placeAreas = \(await this\.readJson<Project>\(`\/projects\/\$\{encodeURIComponent\(world\.projectId\)\}`\)\)\?\.areas \?\? null/)
  assert.match(xr, /const name = shownScanName\(scan, aboutScanName\(scan, this\.world\?\.editPatches, this\.placeAreas\), scan\.name \? null : scan\.filename\)\n\s+void this\.layers\.addScan\(\{ \.\.\.scan, name \}, root\)/)
  // The rooms are read before the scans load, so the first list already has them.
  assert.ok(xr.indexOf('this.placeAreas = (await') < xr.indexOf('scans.map(scan => this.loadScan(scan))'))
})
