/**
 * How the editor's left panel is wired into src/viewer/viewer.ts (docs/factory/30-editor-redesign/0004): what a pick, a
 * switch of place and a refused change do to it. viewer.ts touches the DOM when it loads, so, like tag_crud_wiring.test.ts,
 * this reads the source for the lines a regression would break. What the panel lists is home_panel.test.ts, and the panel's
 * sizes and keys are editor_panels.test.ts. tests/mock-editor-panels.spec.ts does Add a room in Chromium.
 *
 * Run: node --no-warnings --test tests/unit/node/home_panel_wiring.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { roomPageHref } from '../../../src/viewer/room-view-model.ts'
import { panelTabs } from '../../../src/viewer/home-panel.ts'
import { panelRooms, roomHereLine } from '../../../src/viewer/home-panel-model.ts'
import { homeModel, scanBuilt, scanFileNeverMade, scanFileReady } from '../../../src/project/home-model.ts'
import { newRoomArea, withRoom } from '../../../src/project/new-room.ts'
import { ROOM_COPY } from '../../../src/ui/fp/room-copy.ts'
import type { Project, ScanManifest, WorldJob, WorldProject } from '../../../src/world/types.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8')
const viewer = read('src/viewer/viewer.ts')
const html = read('viewer.html')

/** The body of the function declared by `head`, up to the first line that closes it. */
function functionBody(source: string, head: string): string {
  const start = source.indexOf(head)
  assert.ok(start >= 0, `${head} is in the source`)
  const end = source.indexOf('\n}\n', start)
  assert.ok(end > start, `${head} ends`)
  return source.slice(start, end)
}

test('a thing pressed in Things stays framed: the glide to its room is stopped before the view goes to the thing', () => {
  const focus = functionBody(viewer, '\nfunction focusItem(')
  const stop = focus.indexOf('glide.stop()')
  assert.ok(stop >= 0, 'the glide is stopped')
  assert.ok(stop < focus.indexOf('camera.position.copy(target)'), 'before the camera is put on the thing')
})

test('a thing picked in the view marks its row in Things', () => {
  assert.match(functionBody(viewer, '\nfunction selectEditableObject('), /\n {2}refreshPanel\(\)\n?$/)
})

test('a place opened from inside a room shows one of the place\'s lists, not the room\'s Scans', () => {
  assert.ok(!panelTabs(null).includes('scans') && panelTabs('kitchen').includes('scans'))
  const load = functionBody(viewer, '\nasync function loadWorldProject(')
  assert.match(load, /if \(DESK_ON && !panelTabs\(homePicked\)\.includes\(panelTab\)\) switchSidebarTab\(panelTab, false\)\n\s*else refreshPanel\(\)/)
  // switchSidebarTab falls back to the first list the place has.
  assert.match(functionBody(viewer, '\nfunction switchSidebarTab('), /panelTab = tabs\.find\(\(tab\) => tab === name\) \?\? tabs\[0\]!/)
})

test('a change the server refuses takes up the place it sends, so the next try is made on its revision', () => {
  // savePlace sends through sendPlace, which reads the answer.
  const save = functionBody(viewer, '\nasync function sendPlace(')
  // Read from a copy, as readCreatedPlace reads the answer itself.
  assert.match(save, /response\?\.status === 409\s*\?\s*\(await response\.clone\(\)\.json\(\)[^\n]*\)\?\.current \?\? null/)
  const refused = save.slice(save.indexOf('if (!saved?.ok) {'))
  assert.match(refused.slice(0, refused.indexOf('return response && refusedForGood(response.status)')), /changed\?\.projectId === place\.projectId && currentProject\?\.projectId === place\.projectId\) showSavedPlace\(changed, access, place\)/)
  // What a saved place does is the same function, so the two cannot drift.
  assert.match(save, /showSavedPlace\(saved\.place, access, place\)/)
  assert.match(functionBody(viewer, '\nfunction showSavedPlace('), /currentProject = shown[\s\S]*refreshPanel\(\)/)
})

test('Add in Notes adds the note without sending the form, which reloaded the page', () => {
  assert.match(html, /<form class="ed-compose" id="review-comment-form">[\s\S]*?<button id="review-comment-submit"[^>]*type="submit"/)
  assert.match(viewer, /getElementById\('review-comment-form'\)\?\.addEventListener\('submit', \(event\) => \{\s*event\.preventDefault\(\)\s*void addReviewComment\(\)/)
  assert.doesNotMatch(viewer, /getElementById\('review-comment-submit'\)\?\.addEventListener\('click'/, 'one handler, so a note is not added twice')
})

test('Add a room asks for the name, adds the room to the place as the phone does and goes to it', () => {
  assert.match(read('src/viewer/home-panel.ts'), /add\.addEventListener\('click', \(\) => host\.addRoom\(\)\)/)
  const add = functionBody(viewer, '\nfunction addRoom(')
  assert.match(add, /askText\(\{[\s\S]*label: ROOM_COPY\.roomName,[\s\S]*action: ROOM_COPY\.add,/)
  // The same PUT as Rename, with its revision and its one retry (savePlace's `again`).
  assert.match(add, /const area = newRoomArea\(name\)\s*const problem = await savePlace\(\(base\) => withRoom\(base, area\), true\)\s*if \(problem === null\) goToRoom\(area\.areaId\)\s*return problem/)
  // A world that is no place's has no areas, so there Add a room has only the ways to scan.
  assert.match(add, /if \(!currentProject\) \{\s*openAddRoom\(null\)/)

  // Where it goes, the room says it has no scan yet, and its Scan opens the ways to scan it.
  const home = { projectId: 'p', name: 'Home', floors: [], scanIds: [], areas: [{ areaId: 'site', name: 'Home', kind: 'site' }, { areaId: 'k', name: 'Kitchen', kind: 'room', parentAreaId: 'site' }] } as unknown as Project
  const added = withRoom(home, newRoomArea('Study'))
  const listed = panelRooms(added, homeModel(added, { worldId: 'w', name: 'Home', scans: [], jobs: [], things: [], chains: [] } as unknown as WorldProject), { things: () => null, scans: () => 0 })
  const study = listed.find((room) => room.name === 'Study')
  assert.ok(study, 'the new room is listed')
  assert.equal(roomHereLine(study, Date.now()), 'No scan yet.')
  assert.match(read('src/viewer/home-panel.ts'), /if \(room\.scans === 0\) return button\(PANEL_COPY\.scan, 'is-line is-small', \(\) => host\.scan\(room\)\)/)
})

test("a room's Scan again opens Scan's start page from this computer on the room, as the phone's link does", () => {
  const open = functionBody(viewer, '\nfunction openAddRoom(')
  const room = open.indexOf('scanRoom = room === null || room.id === NO_ROOM_ID ? null : room.id')
  const link = open.indexOf("files.href = currentProject ? roomPageHref(currentProject.projectId, scanRoom) : '/'")
  assert.ok(room >= 0 && link > room, 'the link is the room the phone\'s link names')
  assert.match(open, /const files = document\.getElementById\('scan-place-link'\) as HTMLAnchorElement/)
  // The start page with the place and the room opens the room's page (takeRoomFirst in src/main.ts), as the 3D view's Back.
  assert.equal(roomPageHref('home', 'hall'), '/?project=home&room=hall')
  assert.equal(roomPageHref('home', null), '/?project=home')
  assert.match(html, /<a href="\/" id="scan-place-link"/)
})

test('in a place of two floors a scan the address names, or one whose page a reload kept, is shown on its floor and framed', () => {
  const load = functionBody(viewer, '\nasync function loadWorldProject(')
  // Read before the newest scan is picked for a place opened with none.
  const kept = load.indexOf("const kept = asked || picked === 'scan' ? selectedScanId : null")
  assert.ok(kept >= 0 && kept < load.indexOf('keepSelection(newest?.scanId)'), 'the pick is read before the newest is picked')
  assert.match(load, /deskReady\(kept, asked \|\| pickedMeanwhile\)/)
  const ready = functionBody(viewer, '\nfunction deskReady(')
  // A bookmarked scan wins over the open room, the previous level and the most recent walk.
  assert.match(ready, /showFloor\(initialFloor\(scan \?\? null\), true\)/)
  const initial = functionBody(viewer, '\nfunction initialFloor(')
  assert.match(initial, /const target = scan \? deskLevels\.get\(scan\.areaId \?\? NO_ROOM_ID\)/)
  assert.match(initial, /return target \?\? here \?\? kept \?\? newestFloor\(\) \?\? floors\[0\]!\.id/)
  // Framed after the floor's switch framed the whole place, and before the whole place, or the room opened meanwhile, is gone to.
  const frame = ready.indexOf('else if (box) lookAt(box)')
  assert.ok(frame > ready.indexOf('showFloor('), 'after the floor')
  assert.ok(frame < ready.indexOf('goToRoom(homePicked, false, keepPage)'), 'instead of the whole place, or the room opened meanwhile')
  assert.match(ready, /const box = scan && loadedScans\.get\(scan\.scanId\)\?\.loaded \? scansBox\(\[scan\.scanId\]\) : null/)
})

test("a room's More offers Download once the server has its 3D file, whether or not the view could draw it, as the phone does", () => {
  const menu = functionBody(viewer, '\nfunction roomMenu(')
  assert.match(menu, /const file = lead \? world\?\.scans\.find\(\(one\) => one\.scanId === lead\) : undefined/)
  assert.match(menu, /file && scanFileReady\(file, world\?\.jobs \?\? \[\]\) \? \[\{ word: ROOM_COPY\.download, icon: 'download' as const, run: \(\) => void downloadRoom\(file\) \}\]/)
  assert.doesNotMatch(menu, /loadedScans/, 'what the view drew has no say in it')
  // The phone's room page asks the same of its lead scan.
  assert.match(read('src/ui/fp/room-page.ts'), /\.\.\.\(lead\?\.file \? \[\{ label: ROOM_COPY\.download/)
  // A walk is built once it is sent, a video once the server has made its shape.
  assert.equal(scanBuilt({ scanId: 'w', status: 'processing' } as ScanManifest, []), true)
  assert.equal(scanBuilt({ scanId: 'v', source: 'video-ingest', status: 'processing' } as ScanManifest, []), false)
  // As the server leaves a walk under eight frames: its solve skipped, marked for a rescan, with no file to come.
  const short = { scanId: 'w', sessionId: 'sess-w', filename: 'sess-w.glb', source: 'quest-passthrough', status: 'needs-rescan' } as ScanManifest
  const skipped = { jobId: 'j', scanId: 'w', type: 'colmap-poses', status: 'completed', outcome: 'skipped', artifacts: [{ type: 'colmap-poses-skip', label: 'x' }] } as WorldJob
  assert.equal(scanFileNeverMade(short, [skipped]), true)
  assert.equal(scanFileNeverMade(short, [{ ...skipped, scanId: 'other' }]), false, 'another scan\'s solve says nothing of it')
  assert.equal(scanFileNeverMade(short, [skipped, { ...skipped, jobId: 'k', outcome: undefined, artifacts: [{ type: 'scan-glb', label: 'x' }] }]), false, 'a solve wrote it')
  assert.equal(scanFileNeverMade(short, [{ ...skipped, status: 'processing' }]), false, 'a solve still running may write it')
  assert.equal(scanFileNeverMade({ ...short, status: 'ready' }, [skipped]), false)
  assert.equal(scanFileNeverMade({ ...short, filename: '1800000000000_porch.glb' }, [skipped]), false, 'sent with its own file')
  // A walk the server still calls processing has no file on disk: a solve skipped for want of COLMAP, one that failed,
  // or a later job that set a short walk back to processing.
  const waiting = { ...short, status: 'processing' } as ScanManifest
  assert.equal(scanFileNeverMade(waiting, [{ ...skipped, artifacts: [{ type: 'colmap-poses-skip', label: 'x', metadata: { skippedReason: 'COLMAP was not found' } }] }]), true)
  assert.equal(scanFileNeverMade(waiting, [{ ...skipped, status: 'failed', outcome: undefined, artifacts: undefined }]), true, 'a solve that failed')
  assert.equal(scanFileNeverMade(waiting, [{ ...skipped, status: 'queued', outcome: undefined, artifacts: undefined }]), false, 'a solve still to run may write it')
  assert.equal(scanFileNeverMade({ ...short, status: 'needs-review' }, [skipped]), false)
  assert.equal(scanFileReady(short, [skipped]), false)
  assert.equal(scanFileReady({ ...short, source: 'person-capture', status: 'ready' }, []), false)
  // A video's LingBot-Map cloud builds it, a layer beside the file Download reads. The server keeps the scan processing
  // until that file is on disk.
  const video = { scanId: 'v', source: 'video-ingest', status: 'processing' } as ScanManifest
  const cloud = [{ jobId: 'j', scanId: 'v', type: 'lingbot-map-reconstruct', status: 'completed' }] as WorldJob[]
  assert.equal(scanBuilt(video, cloud), true)
  assert.equal(scanFileReady(video), false)
  assert.equal(scanFileReady({ ...video, status: 'ready' }), true)
  assert.equal(scanFileReady({ ...video, status: 'needs-rescan' }), true, 'a verdict on the capture, with its file')
})

test("a room's Download the server answers with 404 says its file isn't ready, not that the server can't be reached", () => {
  const download = functionBody(viewer, '\nasync function downloadRoom(')
  const missing = download.indexOf('if (response.status === 404) {')
  assert.ok(missing >= 0 && missing < download.indexOf('if (!response.ok) throw'), 'before the failure that says it can\'t reach the server')
  assert.match(download.slice(missing), /^if \(response\.status === 404\) \{\s*void response\.body\?\.cancel\(\)\s*say\(\{ message: ROOM_COPY\.fileNotReady, kind: 'err' \}\)\s*return\s*\}/)
  // An app reads it through downloadFile, which says the same of a 404.
  assert.match(download, /downloadFile\([^\n]*missing: ROOM_COPY\.fileNotReady \}\)/)
  // So does the phone's room page, in the app.
  assert.match(read('src/main.ts'), /download: \(filename\) => \{ void downloadFile\(document, `\/scans\/\$\{encodeURIComponent\(filename\)\}`, \{ name: filename, missing: ROOM_COPY\.fileNotReady \}\) \}/)
  assert.equal(ROOM_COPY.fileNotReady, 'This room\'s 3D file isn\'t ready yet.')
})

test('a list opened over the view goes once a scan or a photo is picked from it, as it does for a thing', () => {
  const open = functionBody(viewer, '\nfunction openScan(')
  const go = open.indexOf('panels.letGo()')
  assert.ok(go >= 0 && go < open.indexOf("pickPage('scan', true)"), 'before the scan page opens')
  // A photo card tells the editor it was chosen, and the panel over the view would lie over the photo.
  assert.match(read('src/viewer/photo-inventory.ts'), /card\.addEventListener\('click', \(\) => \{\s*host\.chosen\(\)/)
  assert.match(viewer, /chosen: \(\) => \{\s*\/\/[^\n]*\n\s*if \(sheetLayout\(\)\) panels\.setLeft\('rail'\)\s*else panels\.letGo\(\)\s*dropPicked\(\)/)
  assert.match(functionBody(viewer, '\nfunction openThingRow('), /panels\.letGo\(\)/)
})
