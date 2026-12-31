/**
 * How the scanner and the editor are wired to the tag edits that outlive an upload, to the version checks and to Undo
 * (TAM-5, TAM-7, TAM-14), checked against source. src/main.ts and src/viewer/viewer.ts touch the DOM when they load, so,
 * like frame_epoch_wiring.test.ts, this reads the source for the lines a regression would break. The behaviour behind
 * each line is tested where it lives: the phone's record and requests in uploaded_tags.test.ts, the store's listener in
 * store_tag_edits.test.ts, the phone's Place write in place_write.test.ts, the Undo stack and its request in
 * object_undo.test.ts, and the server's side in tests/unit/server/tag_crud_routes.test.ts. What only these pages can get
 * wrong is the wiring.
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/tag_crud_wiring.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8')
const main = read('src/main.ts')
const gltf = read('src/export/gltf.ts')
const viewer = read('src/viewer/viewer.ts')
const places = read('src/viewer/places.ts')
const homeScreen = read('src/ui/fp/home-screen.ts')
const html = read('viewer.html')
const server = read('server/main.ts')

/** The body of the function declared by `head`, up to the first line that closes it. */
function functionBody(source: string, head: string): string {
  const start = source.indexOf(head)
  assert.ok(start >= 0, `${head} is in the source`)
  const end = source.indexOf('\n}\n', start)
  assert.ok(end > start, `${head} ends`)
  return source.slice(start, end)
}

test('TAM-5: each upload the server took records the tags it carried, whichever save made it', () => {
  // Told under the server's filename, after the upload: a save kept only on the phone holds nothing to patch.
  assert.match(gltf, /if \(uploadedFilename\) tellUploadListeners\(uploadedFilename, objectIds\)/)
  assert.match(main, /onScanUploaded\(\(filename, objectIds\) => uploadedTags\.record\(filename, objectIds\)\)/)
})

test('TAM-5: a person\'s edit or Delete on the phone is sent to the uploaded scans that hold the tag', () => {
  assert.match(main, /store\.onDetectionEdited\(\(_key, before, after\) => \{\s*const change = tagEditOf\(before, after\)/)
  // A Delete is the editor's Delete: the tag is hidden in the scan, not cut out of the file.
  assert.match(main, /store\.onDetectionRemoved\(\(_key, det\) => sendUploadedTagChange\(det\.objectId, \{ visible: false \}\)\)/)
  // And a duplicate the merge folded away, only in the scans that also hold the tag that took it in.
  assert.match(main, /store\.onDetectionFolded\(\(gone, into\) => \{\s*const scans = foldedTagScans\(uploadedTags, gone\.objectId, into\.objectId\)\s*void sendTagEdit\(tagEditSender, uploadedTags, gone\.objectId, \{ visible: false \}, scans\)/)
  assert.match(main, /apiUrl\(`\/scans\/\$\{encodeURIComponent\(filename\)\}\/tag-edits`\)/)
})

test('TAM-1: a scan delete the server answers by putting the replaced copy back says so, and the Place is read again', () => {
  // The server's 409 is `restored` (tests/unit/server/scan_resave_route.test.ts), not a running job, which it answers 202.
  const remove = functionBody(viewer, 'async function removeScanFromServer(')
  const at = remove.indexOf('if (response.status === 409) {')
  assert.ok(at >= 0, 'the 409 is handled')
  const branch = remove.slice(at, remove.indexOf('return', at))
  assert.match(branch, /const body = await response\.json\(\)\.catch\(\(\) => null\)/)
  assert.match(branch, /alert\(typeof body\?\.error === 'string' && body\.error \? body\.error : /, 'the server\'s own words')
  assert.match(branch, /await loadWorldProject\(\)/)
  assert.doesNotMatch(remove, /processing job is using this scan/)
})

test('TAM-7: the editor\'s object saves name the revision they were made on, and Place saves the version they replace', () => {
  // The revision is the one drawn when the edit was made, not the one held when it is sent (src/viewer/edit-bases.ts; the
  // behaviour is in edit_conflict.test.ts, inputs 2 and 3). A save made at once takes the revision drawn when it is sent.
  const post = functionBody(viewer, 'async function postEditPatch(body: PatchBody, base?: number): Promise<void> {')
  // The page keeps an edit that isn't saved, so the worker is asked to keep no copy (sw_offline_queue.test.ts).
  assert.match(post, /headers: \{ 'Content-Type': 'application\/json', \.\.\.noQueueHeaders\(\) \}/)
  assert.match(post, /body: JSON\.stringify\(\{ \.\.\.body, baseRevision: base \?\? movedNodeBase\(body\) \?\? editBases\.revision \}\)/)
  assert.doesNotMatch(viewer, /baseRevision: currentPatchRevision\(world\)/, 'never the revision of the world held when the save is sent')
  // Object fields: staged with the revision drawn then, sent with it, forgotten once nothing of them is left staged.
  assert.match(functionBody(viewer, 'function saveObjectFields('), /objectFields\.stage\(key, fields\)\n\s+editBases\.stage\(key\)/)
  const fields = functionBody(viewer, 'async function postObjectFields(')
  assert.match(fields, /\.\.\.body,\n\s+\}, editBases\.baseOf\(key\)\)/)
  assert.match(fields, /objectFields\.settle\(key, body\)\n\s+if \(isEmptyObjectFields\(objectFields\.get\(key\)\)\) editBases\.forget\(key\)/)
  // A Hide or a Show waiting in the queue: staged when pressed, sent with that revision.
  const queued = functionBody(viewer, 'function queueEditPatch(')
  assert.match(queued, /const stamp = editBases\.stage\(key\)/)
  assert.match(queued, /await postEditPatch\(body, editBases\.baseOf\(key\)\)/)
  assert.match(functionBody(viewer, 'function hideObject('), /await queueEditPatch\(visibilitySaveKey\(body\), body\)/)
  assert.match(functionBody(viewer, 'function unhideObject('), /void queueEditPatch\(visibilitySaveKey\(item\), unhidePatch\(item\)\)/)
  // A move kept on top of a redraw was made on the world drawn before it: its save is made against that revision.
  const redraw = functionBody(viewer, 'function redrawPatchedScans(')
  assert.match(redraw, /if \(unsaved\.has\(node\)\) editBases\.stage\(moveKey\(node\)\)\n\s+else editBases\.forget\(moveKey\(node\)\)\n\s+\}\n\s+applyStoredPatches\(loaded\.root, scan\)/)
  assert.match(functionBody(viewer, 'function movedNodeBase('), /return node \? editBases\.baseOf\(moveKey\(node\)\) : undefined/)
  assert.match(functionBody(viewer, 'function moveKey('), /return `transform:\$\{node\.uuid\}`/)
  // A moved object that is a sighting of a Thing moves the Thing too, with a second patch: that one is made on the
  // revision the move was made on, so a move of the Thing made elsewhere meanwhile is refused, not written over.
  const save = functionBody(viewer, 'async function saveSelectedTransform(')
  assert.match(save, /const base = editBases\.baseOf\(moveKey\(target\)\) \?\? editBases\.revision\n/)
  assert.ok(save.indexOf('const base = editBases.baseOf') < save.indexOf('await postEditPatch('), 'read before the object patch moves the revision on')
  assert.match(save, /await moveThingWith\(scan\.manifest\.scanId, targetId, put, gen, base\)/)
  assert.match(functionBody(viewer, 'async function moveThingWith('), /transform: \{ position, scanPosition: put \} \}, base\)/)
  // Reviewed conversational moves must use the same base for both writes.
  assert.match(viewer, /await postEditPatch\(body, base\)/)
  assert.match(viewer, /await moveThingWith\(item.scanId, body.targetId, body.transform.scanPosition, gen, base\)/)
  // Started with the world the Place loads with, and the staged revisions dropped with the edits on a Place switch.
  assert.match(functionBody(viewer, 'async function loadWorldProject('), /world = scopedWorld\n(?:\s*\/\/[^\n]*\n)*\s+editBases\.loaded\(scopedWorld\)/)
  assert.match(functionBody(viewer, 'function initWorldScene(): void {'), /objectFields\.clear\(\)\n\s+editBases\.clear\(\)/)
  // A Place's save that isn't made again goes out with the version the editor read. One that is goes through putPlaceChange,
  // as the phone's does (below).
  assert.match(functionBody(viewer, 'async function sendPlace('), /again \? await putPlaceChange\(send, kept, change\) : await send\(\{ \.\.\.change\(kept\), expectedUpdatedAt: place\.updatedAt \}\)/)
  assert.match(places, /body: JSON\.stringify\(\{ \.\.\.project, expectedUpdatedAt: project\.updatedAt \}\)/)
  // The phone's one Place write is Place settings' (docs/factory/29-footprint-redesign/0005), through
  // src/project/place-write.ts: it names the version it was made on and makes the change again on the Place a 409 returns.
  assert.equal(main.match(/method: 'PUT'/g)?.length, 1)
  assert.match(main, /putPlace: \(update, owner = captureDestination\(\)\) => fetch\(apiUrl\(`\/projects\/\$\{encodeURIComponent\(update\.projectId\)\}`\), \{\n\s+method: 'PUT',\s+headers: \{[^}]*\.\.\.placeOwnerHeaders\(owner\)/)
  assert.match(homeScreen, /await putPlaceChange\(options\.putPlace, place, /)
})

test('TAM-7: the editor sends the version in the body, because a shell\'s editor is on another origin and CORS admits no If-Match', () => {
  // The server reads If-Match too, for clients outside a browser. A browser on another origin (the desktop and mobile
  // shells) asks first which headers it may send, and a header the server's CORS does not list stops the save.
  const allowed = /allowHeaders: \[([^\]]*)\]/.exec(server)?.[1]
  assert.ok(allowed !== undefined, 'the server lists the headers it admits')
  if (!/'If-Match'/.test(allowed)) {
    assert.doesNotMatch(viewer, /'If-Match'/)
    assert.doesNotMatch(places, /'If-Match'/)
    assert.doesNotMatch(main, /'If-Match'/)
  }
})

test('TAM-7: another editor\'s patch is taken from the event, and this editor\'s own is not loaded twice', () => {
  assert.match(viewer, /msg\.type === EVENT\.WORLD_PATCHED/)
  // Read again unless it is drawn: a patch the world holds is not one the screen shows (edit_conflict.test.ts, input 1).
  assert.match(viewer, /msg\.worldId === world\.worldId && !editBases\.isDrawn\(msg\.patchId\)/)
  assert.doesNotMatch(viewer, /world\.editPatches\.some\(\(patch\) => patch\.patchId === msg\.patchId\)/)
})

test('TAM-7: a save or undo captures the deletion revision before the request and reconciles a late reply', () => {
  for (const [name, request] of [
    ['postEditPatch', 'await fetch('],
    ['postPatchRevert', 'await requestRevert('],
    ['undoObjectEdit', 'await requestObjectRevert('],
  ] as const) {
    const body = functionBody(viewer, `async function ${name}(`)
    const captured = body.indexOf('const deletionRevision = scanDeletionRevision')
    assert.ok(captured >= 0 && captured < body.indexOf(request), `${name} records the revision before sending`)
  }
  const scope = functionBody(viewer, 'function scopeWorldToActiveProject(')
  const stale = scope.indexOf('if (deletionRevision !== scanDeletionRevision)')
  const filter = scope.indexOf('scans = scans.filter(scan => current.get(scan.scanId) === scan.filename)')
  const refresh = scope.indexOf('scheduleWorldRefresh()')
  const observations = scope.indexOf('const scanIds = new Set(')
  assert.ok(stale >= 0 && stale < filter && filter < refresh && refresh < observations,
    'filter stale scan identities before scoping the linked observations and comments')
})

test('TAM-7: every world the editor takes draws the patches in it the editor has not drawn', () => {
  // The behaviour is in edit_conflict.test.ts (input 1). Each place viewer.ts takes a world draws it next.
  const taken = [...viewer.matchAll(/^(\s*)world = scopeWorldToActiveProject\(([^)]*)\)\n/gm)]
  assert.deepEqual(taken.map((match) => match[2]), [
    'reply.world, deletionRevision', 'payload.world, deletionRevision',
    'answered, deletionRevision', 'answered, deletionRevision', 'updated', 'updated',
  ],
    'the refusal, the answer, the scan undo, the object undo, the refresh and the event')
  for (const match of taken) {
    const after = viewer.slice(match.index! + match[0].length).split('\n').filter((line) => !line.trim().startsWith('//')).slice(0, 2).join('\n')
    assert.match(after, /drawTakenWorld\(/, `drawn after world = scopeWorldToActiveProject(${match[2]})`)
  }
  const post = functionBody(viewer, 'async function postEditPatch(body: PatchBody, base?: number): Promise<void> {')
  assert.match(post, /if \(drawTakenWorld\(payload\.patch \?\? null\)\) refreshPanel\(\)/, 'the answer\'s own patch is on screen already')
  assert.match(functionBody(viewer, 'async function takeRemotePatches('), /drawTakenWorld\(null, scans\.map\(\(scanId\) => scanId \|\| null\)\)/)
  const draw = functionBody(viewer, 'function drawTakenWorld(')
  assert.match(draw, /for \(const scanId of editBases\.undrawnScans\(world, own\)\) redraw\.add\(scanId\)/)
  assert.match(draw, /if \(redraw\.has\(null\)\) redrawPatchedScans\(null, refusedMove\)\n\s+else for \(const scanId of redraw\) redrawPatchedScans\(scanId, refusedMove\)\n\s+editBases\.drew\(world, own\)/)
})

test('TAM-7: a save refused for a conflict drops the refused value before the other person\'s is drawn, and is not sent again', () => {
  // The behaviour of each step is in edit_conflict.test.ts; these are the lines of viewer.ts that take them.
  const post = functionBody(viewer, 'async function postEditPatch(body: PatchBody, base?: number): Promise<void> {')
  assert.match(post, /const fields = reply\.conflicts\.length > 0 \? conflictingFields\(body, reply\.conflicts\) : null\n\s+if \(gen === worldGen\) takeEditRefusal\(body, reply, fields, deletionRevision\)/)
  // Dropped first: the redraw lays whatever is still staged over the world the refusal answered with.
  const refusal = functionBody(viewer, 'function takeEditRefusal(body: PatchBody, reply: RefusalReply, fields: string[] | null, deletionRevision: number): void {')
  assert.match(refusal, /if \(fields\) objectFields\.drop\(`fields:\$\{body\.originTargetId \?\? body\.targetId\}`, fields\)\n\s+if \(reply\.world\) \{\n\s+world = scopeWorldToActiveProject\(reply\.world, deletionRevision\)\n\s+drawTakenWorld\(null, \[body\.scanId \?\? null\], node && fields\?\.includes\('transform'\) \? node : null\)/)
  assert.match(refusal, /if \(selectedTransformTarget === node\) syncThingForms\(node\)/)
  assert.match(refusal, /\n\s+stitch\?\.refresh\(\)$/, 'the stitching tools learn the refused move is gone')
  assert.match(post, /throw Object\.assign\(new Error\(editConflictNote\), \{ status: 409, conflict: true \}\)/)
  // A refused move is not put back over the move that won.
  const redraw = functionBody(viewer, 'function redrawPatchedScans(')
  assert.match(redraw, /nodes\.filter\(\(node\) => node !== refusedMove && stitch\?\.isUnsaved\(node\)\)/)
  assert.match(redraw, /else if \(node === refusedMove \|\| !matricesClose\(matrixOf\(node\), was\)\) stitch\?\.markSaved\(node, matrixOf\(node\)\)/)
  // What is still staged after the drop is the person's change to other fields: sent again on its own.
  const fields = functionBody(viewer, 'async function postObjectFields(')
  assert.match(fields, /if \(isEditConflictError\(error\) && !isEmptyObjectFields\(objectFields\.get\(key\)\)\) void editSaves\.save\(key, \(\) => postObjectFields\(obj, key\)\)/)
  // Nothing left staged: the revision goes too, so a field made again is made on the world drawn by then.
  assert.match(fields, /postObjectFields\(obj, key\)\)\n\s+if \(isEmptyObjectFields\(objectFields\.get\(key\)\)\) editBases\.forget\(key\)\n\s+throw error/)
})

test('TAM-14: an object save is kept for Undo once the server stored it, and only while its Place is on screen', () => {
  const answered = viewer.indexOf('const payload = await response.json() as PatchResponse')
  assert.ok(answered > 0, 'the save reads the stored patch')
  const stillShown = viewer.indexOf('if (gen !== worldGen) return', answered)
  const recorded = viewer.indexOf('objectUndo.record(payload.patch)', answered)
  assert.ok(stillShown > answered && recorded > stillShown, 'a save answered after a Place switch is not kept')
  // A Place switch starts the stack again: an undo must never reach into the Place left behind.
  assert.match(functionBody(viewer, 'function initWorldScene(): void {'), /objectUndo\.clear\(\)/)
})

test('TAM-14: the Undo button is in the top bar, which nothing closes and asks the revert route', () => {
  const bar = html.indexOf('id="toolbar-spacer"')
  const button = html.indexOf('id="edit-undo-btn"')
  assert.ok(bar > 0 && button > bar && html.indexOf('id="main-area"') > button)
  assert.match(viewer, /document\.getElementById\('edit-undo-btn'\)\?\.addEventListener\('click', \(\) => void undoObjectEdit\(\)\)/)
  const undo = functionBody(viewer, 'async function undoObjectEdit(immediate = false): Promise<void> {')
  assert.match(undo, /immediate \? noQueueHeaders\(\)/)
  assert.match(undo, /\/patches\/revert`/)
  assert.match(undo, /await requestObjectRevert\(/)
  // A change the server keeps no patch of is saved back instead (undoSetting).
  assert.match(undo, /if \(entry\.back\) return undoSetting\(entry, entry\.back\)/)
  const render = functionBody(viewer, 'function renderObjectUndo(): void {')
  // It waits for a setting on its way too, which goes on the stack once it is saved (undoWaits, setting_saves.test.ts).
  assert.match(render, /button\.disabled = undoWaits\(\)/)
  assert.match(functionBody(viewer, 'function undoWaits(): boolean {'), /return objectUndoBusy \|\| settingSaves > 0 \|\| editSaves\.inFlight \|\| /)
})
