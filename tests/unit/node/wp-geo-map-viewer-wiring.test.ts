/**
 * The hook sites of the map placement editor and the scan name and notes form (TAM-8, TAM-9) in the hub files: src/viewer/viewer.ts,
 * viewer.html and its rules in public/styles/app.css; and the placement dialog's own DOM code (src/viewer/geo-placement-map.ts), which needs Leaflet and a page.
 *
 * viewer.ts runs its DOM code when it is imported, so a test cannot load it. What the editor decides is tested where it lives
 * (wp-geo-map-editor.test.ts: the model, and the client against the real routes); what none of those tests can see is a call that
 * was lost when the hub files are merged from several packages: a save on the map that leaves the scan drawn where it was, a gizmo
 * that drags it back from its old place, a footprint drawn from a floor plan in another frame, or a form whose caps differ from
 * the server's. These checks pin each call site, scoped to the function it sits in, in the style of georef_viewer_wiring.test.ts.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/wp-geo-map-viewer-wiring.test.ts
 */
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSchematicMap, type PlanFileData, type ScanMapData } from '../../../src/viewer/schematic-map.ts'
import { planFootprint } from '../../../src/world/scan-geo.ts'
import { SCAN_NAME_MAX_LENGTH, SCAN_NOTES_MAX_LENGTH } from '../../../server/world/scan_details.ts'

const read = (path: string): string => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')
const viewer = read('src/viewer/viewer.ts')
const page = read('viewer.html')
/** The editor's rules in the one stylesheet (public/styles/app.css), its page class taken off, as viewport_zoom.test.ts reads them. */
const styles = read('public/styles/app.css').split('.page-viewer ').join('')
const dialog = read('src/viewer/geo-placement-map.ts')

/** One top-level function, from its declaration to the closing brace at column 0. */
function fn(source: string, name: string): string {
  const start = source.search(new RegExp('(?:async )?function ' + name + '\\('))
  assert.notEqual(start, -1, name + ' is declared')
  const end = source.indexOf('\n}\n', start)
  assert.notEqual(end, -1, name + ' closes at column 0')
  return source.slice(start, end)
}

/** One function declared inside `createGeoPlacementMap`, from its declaration to its closing brace at two spaces. */
function inner(source: string, name: string): string {
  const start = source.search(new RegExp('\\n  (?:async )?function ' + name + '\\('))
  assert.notEqual(start, -1, name + ' is declared in the dialog')
  const end = source.indexOf('\n  }\n', start + 1)
  assert.notEqual(end, -1, name + ' closes at two spaces')
  return source.slice(start, end)
}

function inOrder(text: string, before: string | RegExp, after: string | RegExp, what: string): void {
  const a = typeof before === 'string' ? text.indexOf(before) : text.search(before)
  const b = typeof after === 'string' ? text.indexOf(after) : text.search(after)
  assert.notEqual(a, -1, `${what}: the first call is there`)
  assert.notEqual(b, -1, `${what}: the second call is there`)
  assert.ok(a < b, what)
}

test('the selected scan\'s row offers "Place on map" and "Name and notes", and the stylesheet shows them on that row only', () => {
  const item = fn(viewer, 'buildScanItem')
  assert.match(item, /data-scan-action="place"/)
  assert.match(item, /data-scan-action="details"/)
  // The row's own click selects the scan and moves the camera to it: an action's click must not reach it.
  inOrder(item, 'event.stopPropagation()', 'openScanPlacement(scan.scanId)', 'the click stops at the button before the map opens')
  assert.match(item, /openScanDetailsForm\(item, scan\.scanId\)/)
  assert.match(item, /class="scan-notes"\$\{scan\.notes \? '' : ' hidden'\}>\$\{escHtml\(scan\.notes \?\? ''\)\}/, 'the notes are escaped, and hidden when there are none')
  assert.match(styles, /\.scan-item-actions \{ display: none;/)
  assert.match(styles, /\.scan-item\.active \.scan-item-actions \{ display: flex; \}/)
  // A hidden attribute loses to an author display rule, so the clamped notes need their own.
  assert.match(styles, /\.scan-notes\[hidden\] \{ display: none; \}/)
})

test('a save on the map puts the scan where the server placed it, marks that placement saved, stands the gizmo on it again, and reads the world again', () => {
  const placed = fn(viewer, 'scanPlacedOnMap')
  inOrder(placed, 'applyMatrix(loaded.root, placement)', 'stitch?.markSaved(loaded.root, placement)', 'the scan moves, then the server\'s placement is its saved one')
  // Without the second attach the pivot proxy keeps the old placement, and the next drag starts the scan from there.
  assert.match(placed, /if \(selectedTransformTarget === loaded\.root\) attachTransformTarget\(loaded\.root\)/)
  inOrder(placed, 'stitch?.markSaved(loaded.root, placement)', 'void refreshWorldScans()', 'the world is read again for the patch the save wrote')

  const host = /const geoPlacement = createGeoPlacementMap\(\{([\s\S]*?)\n\}\)/.exec(viewer)?.[1]
  assert.ok(host, 'viewer.ts creates the map placement editor')
  assert.match(host, /worldSlug: \(\) => world\?\.shareSlug \?\? null/)
  assert.match(host, /env: scanGeoEnv/)
  assert.match(host, /footprintOf: scanFootprint/)
  assert.match(host, /placed: scanPlacedOnMap/)

  // The world routes take the editor's access token, and a save is never queued by the service worker.
  const env = fn(viewer, 'scanGeoEnv')
  assert.match(env, /url: withAccessToken/)
  assert.match(env, /noQueue: noQueueHeaders/)

  // A move in the 3D view that is not saved is not dropped by the map without a word.
  inOrder(fn(viewer, 'openScanPlacement'), 'stitch?.isUnsaved(loaded.root)', 'geoPlacement.open(scanId)', 'an unsaved move is asked about before the map opens')
})

test('every world the editor reads redraws the scan rows\' names and notes, so another editor\'s save shows (TAM-7, TAM-9)', () => {
  assert.match(fn(viewer, 'drawTakenWorld'), /showWorldScanDetails\(\)/)

  // viewer.ts's own two functions, with their types erased, over stand-in rows.
  const source = stripTypeScriptTypes(`${fn(viewer, 'showScanDetails')}\n}\n${fn(viewer, 'showWorldScanDetails')}\n}\n`)
  const element = () => ({ textContent: '', hidden: false, title: '', label: '', setAttribute(_: string, value: string) { this.label = value } })
  const name = element()
  const notes = element()
  const remove = element()
  const parts: Record<string, ReturnType<typeof element>> = { '.scan-name': name, '.scan-notes': notes, '.scan-delete-btn': remove }
  const rows = new Map([['scan-a', { querySelector: (selector: string) => parts[selector] ?? null }]])
  const manifest: { name: string; notes?: string } = { name: 'kitchen', notes: 'old' }
  const world = { scans: [{ scanId: 'scan-a', name: 'Pantry' }] as Array<{ scanId: string; name: string; notes?: string }> }
  const show = new Function('world', 'loadedScans', 'scanItems', `${source}\nreturn showWorldScanDetails`)(world, new Map([['scan-a', { manifest }]]), rows) as () => void

  show()
  assert.deepEqual([name.textContent, notes.textContent, notes.hidden], ['Pantry', '', true])
  assert.deepEqual([remove.title, remove.label], ['Delete Pantry', 'Delete scan Pantry'], 'the delete button names the scan as it is now')
  assert.deepEqual(manifest, { name: 'Pantry' }, 'the loaded scan says the same, its cleared notes gone')
  world.scans[0]!.notes = 'South side'
  show()
  assert.deepEqual([notes.textContent, notes.hidden, manifest.notes], ['South side', false, 'South side'])
})

test('the delete names the scan as it is when it is pressed, not as its row was built', () => {
  const item = fn(viewer, 'buildScanItem')
  assert.match(item, /const displayName = \(\) => \{\s*const row = world\?\.scans\.find\(\(candidate\) => candidate\.scanId === scan\.scanId\) \?\? scan/)
  assert.match(item, /void removeScanFromServer\(scan, displayName\(\), deleteBtn\)/)
  assert.match(item, /item\.append\(checkbox, details, deleteBtn, actions\)/, 'the row keeps its delete button beside its actions')
  assert.match(fn(viewer, 'removeScanFromServer'), /confirm\(`Delete "\$\{displayName\}" from your Companion Server\?/)
})

test('the footprint on the map is the Room map\'s reading of the scan alone, in its own frame, so a floor plan in another frame is not drawn', () => {
  const footprint = fn(viewer, 'scanFootprint')
  assert.match(footprint, /buildSchematicMap\(\[\{/)
  assert.match(footprint, /data: scanMapData\(loaded\.root\)/)
  assert.match(footprint, /plan: floorPlanFiles\.get\(scanId\)\?\.plan \?\? null/)
  assert.doesNotMatch(footprint, /toMap/, 'one scan drawn with no toMap is in its own frame, as the anchor\'s placement expects')
  assert.match(footprint, /boundsFootprint\(scanLocalBounds\(loaded\.root\)\)/, 'a scan with no plan is drawn as the box of its geometry')

  // The same composition as scanFootprint, on a plan in the scan's frame and one in the point cloud's.
  const noPlanes: ScanMapData = { planes: [], objects: [], estimatedFloor: null, floorY: null }
  const plan = (frame: string, units: string): PlanFileData => ({
    tool: 'floor-plan', frame, units, floorY: 0,
    walls: [[{ u: 0, v: 0 }, { u: 4, v: 0 }]],
    rooms: [[{ u: 0, v: 0 }, { u: 4, v: 0 }, { u: 4, v: 3 }, { u: 0, v: 3 }]],
    openings: [],
  })
  const shapesOf = (file: PlanFileData) => {
    const model = buildSchematicMap([{ scanId: 'scan-a', name: 'Kitchen', data: noPlanes, plan: file }])
    return planFootprint({ walls: model.walls.map((wall) => [wall.a, wall.b] as const), rooms: model.floors.map((floor) => floor.points) })
  }
  const inScanFrame = shapesOf(plan('scan', 'm'))
  const ring = inScanFrame.find((shape) => shape.kind === 'ring')
  assert.ok(ring, 'the room is a ring')
  // Plan v is the scan's -z (planPointOf): the room 3 m "up" the plan lies 3 m along the scan's -Z, where it faces.
  // (+ 0 folds a -0 into 0: the sign of a zero is not what is checked.)
  assert.deepEqual(ring.points.map((p) => [p.x + 0, p.z + 0]), [[0, 0], [4, 0], [4, -3], [0, -3]])
  assert.ok(inScanFrame.some((shape) => shape.kind === 'line'), 'the wall is a line')
  assert.deepEqual(shapesOf(plan('cloud', 'cloud')), [], 'a plan in the point cloud\'s frame is not drawn')
})

test('the name and notes form takes the server\'s caps, reads the revision before it saves, and keeps a conflict in view', () => {
  const form = fn(viewer, 'openScanDetailsForm')
  assert.match(form, new RegExp(`<input name="name" maxlength="${SCAN_NAME_MAX_LENGTH}"`))
  assert.match(form, new RegExp(`<textarea name="notes" rows="3" maxlength="${SCAN_NOTES_MAX_LENGTH}"`))
  inOrder(form, 'fetchScanDetails(slug, scanId, scanGeoEnv())', 'saveScanDetails(slug, scanId, revision,', 'the revision a save names is the one read')
  // A conflict shows what the scan holds now and takes its revision, so a second Save is a deliberate overwrite.
  assert.match(form, /revision = outcome\.current\.revision\s*\n\s*showScanDetails\(outcome\.current\)/)
  const shown = fn(viewer, 'showScanDetails')
  assert.match(shown, /nameEl\.textContent = details\.name/, 'the name is set as text, never as HTML')
  assert.match(shown, /notesEl\.textContent = details\.notes \?\? ''/)
})

test('the placement dialog: a save reaches the 3D view even after Close, a Close waits for the save, and the datum offers only what the Place can use', () => {
  const save = inner(dialog, 'save')
  assert.match(save, /if \(!editor \|\| !scanId \|\| !slug \|\| saving\) return/, 'a second Save waits for the first')
  // saveDraft tells the 3D view of every saved or conflicting answer, whatever became of the dialog (wp-geo-map-editor.test.ts).
  inOrder(save, 'await saveDraft(', '(placement) => host.placed(id, placement)', 'the 3D view is told through saveDraft')
  inOrder(save, '(placement) => host.placed(id, placement)', 'if (mine !== generation || editor !== sent) return', 'before the dialog checks it still shows that scan')
  assert.doesNotMatch(save, /host\.placed\(scanId/, 'not only when the dialog is still open')
  assert.match(save, /closing = closeWhenSaved && outcome\.status === 'saved'/, 'a Close asked for meanwhile closes only a saved dialog')
  inOrder(save, '} finally {', 'if (closing) close()', 'and only once the save is no longer on its way')

  const close = inner(dialog, 'close')
  inOrder(close, 'if (saving) {', "globalThis.confirm?.('Close without saving where the scan is?')", 'a Close during a save is not asked whether to drop it')
  inOrder(close, 'closeWhenSaved = true', 'generation++', 'and does not drop its answer')

  // The height datum select is built from the editor's choices: a datum the Place floor is not in is never offered.
  assert.match(inner(dialog, 'render'), /renderDatumChoices\(datum\)/)
  assert.match(inner(dialog, 'renderDatumChoices'), /editor\.heightDatumChoices\(\)/)
  assert.doesNotMatch(dialog, /<option value="(?:ellipsoid|orthometric)">/, 'no fixed datum options')
  assert.match(dialog, /problem = editor\.setHeightDatum\(input\.value as HeightDatumChoice\)/, 'a datum refused is said')
})

test('the map under the scans (G26): each editor lays it out before it draws, the 3D view hands it the dialog\'s saves, and the pages have its switch and panel', () => {
  // src/viewer/map-plane-panel.ts chooses the tiles, the grid's step and the camera's near plane in frame(): after the draw they
  // would be a frame late, and a near plane raised after the draw lets the floor show through the map for that frame.
  inOrder(fn(viewer, 'startRenderLoop'), 'mapPlane.frame()', 'renderer.render(scene, camera)', 'the plane is laid out before the 3D view is drawn')
  // A save on the map dialog replaces what a nudge made before it: the nudge ends, and a nudge's own save keeps it open.
  inOrder(fn(viewer, 'scanPlacedOnMap'), 'mapPlane.scanPlaced(scanId, placement)', 'void refreshWorldScans()', 'the plane hears of every save on the map')
  const host = /const mapPlane = createEditorMapPlane\(\{([\s\S]*?)\n\}\)/.exec(viewer)?.[1]
  assert.ok(host, 'viewer.ts creates the map plane')
  assert.match(host, /nudged: scanNudgedOnMap/)
  assert.match(host, /placed: scanPlacedOnMap/, 'a nudge\'s save goes the way the dialog\'s does')
  assert.match(host, /env: scanGeoEnv/)
  assert.match(host, /footprintOf: scanFootprint/)
  // A nudge moves the scan itself, so the gizmo has to stand on where it is now, as after a save on the map.
  const nudged = fn(viewer, 'scanNudgedOnMap')
  inOrder(nudged, 'applyMatrix(loaded.root, placement)', 'if (selectedTransformTarget === loaded.root) attachTransformTarget(loaded.root)', 'the gizmo follows a nudge')
  assert.match(page, /<label class="view-toggle"[^>]*><span>Map under scans<\/span><input id="view-toggle-map-plane" type="checkbox" \/><\/label>/)
  assert.match(page, /<section id="map-plane-panel" hidden><\/section>/)

  const xr = read('src/viewer/xr-world.ts')
  const frameAt = xr.indexOf('  private frame(frame?: XRFrame): void {')
  const frame = xr.slice(frameAt, xr.indexOf('\n  }\n', frameAt))
  inOrder(frame, 'this.mapPlane.frame(this.inputSources)', 'this.renderer.render(this.scene, this.preview)', 'the headset editor lays it out before it draws')
  assert.match(xr, /this\.mapPlane\.setWorld\(world\)/, 'the headset editor gives it the Place it opened')
  const redraw = xr.slice(xr.indexOf('  private redraw(world: WorldProject): void {'), xr.indexOf('\n  }\n', xr.indexOf('  private redraw(world: WorldProject): void {')))
  assert.match(redraw, /this\.mapPlane\.setWorld\(world\)/, 'and the world it reads again after another editor\'s save')
  assert.match(xr, /container: document\.getElementById\('xr-map'\)/)
  assert.match(read('xr-world.html'), /<div id="xr-map" hidden><\/div>/)
})
