/**
 * The saves of what the server keeps no patches of (the place's name, kind and what it is part of, a room's name, a scan's
 * room, name and notes) and the Undo of each (wave 30, docs/factory/30-editor-redesign/0009). They live in
 * src/viewer/viewer.ts, which runs its DOM code when it is imported, so each piece is taken from its source and run here
 * with stand-ins for what it calls, as wp-v5-leave-guard-copy.test.ts runs the leave-page guard. The Undo stack itself is
 * the real one (./object-undo.ts).
 *
 * Run: node --experimental-strip-types --no-warnings --test tests/unit/node/setting_saves.test.ts
 */
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readCreatedPlace } from '../../../src/project/frame-sync.ts'
import { putPlaceChange } from '../../../src/project/place-write.ts'
import { ROOM_COPY } from '../../../src/ui/fp/room-copy.ts'
import { isPermanentEditError } from '../../../src/viewer/editor.ts'
import { ObjectUndoStack, UNDO_COPY } from '../../../src/viewer/object-undo.ts'
import { saveScanDetails } from '../../../src/world/scan-geo-client.ts'
import type { PlaceArea, Project } from '../../../src/world/types.ts'

const viewerSource = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

/** A top-level declaration of viewer.ts, from the line that starts with `head` to the closing brace at column 0. */
function topLevel(head: string): string {
  const from = viewerSource.indexOf('\n' + head)
  assert.notEqual(from, -1, 'viewer.ts declares ' + head)
  const to = viewerSource.indexOf('\n}\n', from)
  assert.notEqual(to, -1, 'viewer.ts ends ' + head)
  return viewerSource.slice(from + 1, to + 2)
}

/** The source from the line that starts with `start` up to, and without, the line that starts with `end`. */
function between(start: string, end: string): string {
  const from = viewerSource.indexOf(start)
  assert.notEqual(from, -1, 'viewer.ts has ' + start)
  const to = viewerSource.indexOf(end, from)
  assert.notEqual(to, -1, 'viewer.ts has ' + end + ' after ' + start)
  return viewerSource.slice(from, to)
}

/** The one line of viewer.ts that starts with `start` once its indentation is removed. */
function sourceLine(start: string): string {
  const lines = viewerSource.split('\n').filter((line) => line.trimStart().startsWith(start))
  assert.equal(lines.length, 1, 'viewer.ts has one line that starts with: ' + start)
  return lines[0]!
}

/** Runs TypeScript `code` with each of `scope`'s names bound to its value, and gives what the code returns. */
function run<T>(code: string, scope: Record<string, unknown>): T {
  // Wrapped in a function so the code can return: TypeScript allows no return outside one.
  const body = stripTypeScriptTypes(`function body() {\n${code}\n}`)
  return new Function(...Object.keys(scope), `${body}\nreturn body()`)(...Object.values(scope)) as T
}

const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

const SETTING_CHANGED_SINCE = run<string>(`${sourceLine('const SETTING_CHANGED_SINCE')}\nreturn SETTING_CHANGED_SINCE`, {})
const REFUSED_COPY = run<string>(`${sourceLine('const REFUSED_COPY')}\nreturn REFUSED_COPY`, {})
const refusedForGood = run<(status: number | undefined) => boolean>(`${topLevel('function refusedForGood')}\nreturn refusedForGood`, { isPermanentEditError })

const place = (over: Partial<Project> = {}): Project => ({ projectId: 'home', name: 'Home', updatedAt: 1, ...over } as Project)

/** savingSetting with the counter it keeps, and a record of what the Undo button saw each time it was drawn. */
function settingCounter(): { savingSetting: <T>(save: () => Promise<T>) => Promise<T>; count: () => number; drawn: number[] } {
  const drawn: number[] = []
  const made = run<{ savingSetting: <T>(save: () => Promise<T>) => Promise<T>; count: () => number }>(
    `let settingSaves = 0\nfunction renderObjectUndo() { drawn.push(settingSaves) }\n${topLevel('async function savingSetting')}\nreturn { savingSetting, count: () => settingSaves }`,
    { drawn },
  )
  return { ...made, drawn }
}

test('Undo is drawn again as a setting starts saving and once it is answered, so it waits meanwhile', async () => {
  const { savingSetting, drawn } = settingCounter()
  let answer!: () => void
  const saving = savingSetting(() => new Promise<void>((resolve) => { answer = resolve }))
  assert.deepEqual(drawn, [1], 'drawn with the save on its way')
  answer()
  await saving
  assert.deepEqual(drawn, [1, 0])
})

test('a scan\'s name or notes count as on their way from the moment they are queued, until the last is answered', async () => {
  const { savingSetting, count } = settingCounter()
  const answers: Array<(saved: boolean) => void> = []
  const sent: string[] = []
  const save = (field: string): Promise<boolean> => {
    sent.push(field)
    return new Promise((resolve) => answers.push(resolve))
  }
  const queue = between('let saving = Promise.resolve(true)', 'for (const field of [\'name\', \'notes\'] as const) inputs[field].addEventListener(\'change\'')
  const form = run<{ queue: (field: string) => void; saving: () => Promise<boolean> }>(`${queue}\nreturn { queue, saving: () => saving }`, { savingSetting, save })

  form.queue('name')
  assert.equal(count(), 1, 'counted before its turn comes')
  form.queue('notes')
  assert.equal(count(), 2)
  await settled()
  assert.deepEqual(sent, ['name'], 'one after the other')
  answers[0]!(true)
  await settled()
  assert.deepEqual([sent, count()], [['name', 'notes'], 1])
  answers[1]!(true)
  assert.equal(await form.saving(), true)
  assert.equal(count(), 0)
})

test('Place settings send only what the form changed, so a field somebody else changed meanwhile keeps their value', async () => {
  const read = place({ name: 'Den', placeType: 'room', parentProjectId: null, buildingName: 'Main', floorName: 'First', roomName: 'Den' } as Partial<Project>)
  const form: Record<string, { value: string } | { textContent: string }> = {
    'project-place-name': { value: 'Den' },
    'project-place-type': { value: 'room' },
    'project-floor-name': { value: 'Second' },
    'project-building-name': { value: 'Main' },
    'project-hierarchy-status': { textContent: '' },
  }
  const asked: Array<{ what: string; change: (base: Project) => Project }> = []
  const save = run<() => Promise<void>>(`${topLevel('async function saveProjectHierarchy')}\nreturn saveProjectHierarchy`, {
    document: { getElementById: (id: string) => form[id] },
    currentProject: read,
    PLACE_SETTINGS_COPY: { nameMissing: 'Give the place a name.' },
    matchingParentProjectId: () => null,
    UNDO_COPY,
    editPlace: async (what: string, change: (base: Project) => Project) => {
      asked.push({ what, change })
      return null
    },
  })
  await save()
  assert.equal(asked.length, 1)
  // Somebody else moved it to another building meanwhile: the save made again on their version keeps it.
  const theirs = place({ ...read, buildingName: 'North wing', updatedAt: 2 })
  const sent = asked[0]!.change(theirs)
  assert.deepEqual([sent.floorName, sent.buildingName, sent.name, sent.roomName], ['Second', 'North wing', 'Den', 'Den'])

  // Nothing changed: nothing is sent.
  ;(form['project-floor-name'] as { value: string }).value = 'First'
  await save()
  assert.equal(asked.length, 1)
})

/** editPlace run on a place the stand-in server keeps: `server` is what a write is made on when it is made again. */
function placeEditor(start: Project, server: { place: Project; answer?: Project | null }) {
  const objectUndo = new ObjectUndoStack()
  const sent: Project[] = []
  const editor = run<{ editPlace: (what: string, change: (base: Project) => Project) => Promise<string | null>; now: () => Project; set: (next: Project) => void }>(`
    let currentProject = start
    async function savePlace(change, again) {
      const made = change(server.place)
      sent.push(made)
      server.place = made
      if (server.answer !== undefined) {
        currentProject = server.answer
        return null
      }
      currentProject = made
      return null
    }
    ${topLevel('async function editPlace')}
    return { editPlace, now: () => currentProject, set: (next) => { currentProject = next } }`,
  { start, server, sent, objectUndo, renderObjectUndo: () => {}, SETTING_CHANGED_SINCE })
  return { ...editor, objectUndo, sent }
}

test('Undo of a place setting puts back what was there while the place still has what this editor saved', async () => {
  const server = { place: place() }
  const editor = placeEditor(place(), server)
  assert.equal(await editor.editPlace(UNDO_COPY.placeName, (base) => ({ ...base, name: 'Flat' })), null)
  assert.equal(editor.objectUndo.newest()?.what, UNDO_COPY.placeName)
  assert.equal(await editor.objectUndo.newest()!.back!(), null)
  assert.equal(editor.sent.at(-1)?.name, 'Home')

  // Changed again since in what this editor shows: nothing is sent, and the Undo says so.
  await editor.editPlace(UNDO_COPY.placeName, (base) => ({ ...base, name: 'Flat' }))
  editor.set(place({ name: 'Loft' }))
  const before = editor.sent.length
  assert.equal(await editor.objectUndo.newest()!.back!(), SETTING_CHANGED_SINCE)
  assert.equal(editor.sent.length, before)

  // Changed again on the server, which the write made again on its version finds: it is left as they made it.
  editor.set(place({ name: 'Flat' }))
  server.place = place({ name: 'Loft', updatedAt: 3 })
  assert.equal(await editor.objectUndo.newest()!.back!(), SETTING_CHANGED_SINCE)
  assert.equal(server.place.name, 'Loft')
})

test('a place setting answered after a switch to another place puts nothing on its Undo stack', async () => {
  const server: { place: Project; answer?: Project | null } = { place: place(), answer: place({ projectId: 'office', name: 'Office' }) }
  const editor = placeEditor(place(), server)
  await editor.editPlace(UNDO_COPY.placeName, (base) => ({ ...base, name: 'Flat' }))
  assert.equal(editor.objectUndo.size, 0)
})

/** renameRoom run with a stand-in dialog, on a place whose rooms the stand-in saveAreas changes. */
function roomRenamer(areas: PlaceArea[]) {
  const objectUndo = new ObjectUndoStack()
  const host: { save?: (name: string) => Promise<string | null>; switchTo?: Project; saved: string[] } = { saved: [] }
  const renamer = run<{ rename: (area: PlaceArea) => void; set: (next: Project) => void; now: () => Project }>(`
    let currentProject = start
    async function saveAreas(change, again) {
      currentProject = { ...currentProject, areas: change(currentProject.areas ?? []) }
      host.saved.push(currentProject.areas.map((area) => area.name).join())
      if (host.switchTo) currentProject = host.switchTo
      return null
    }
    function askText(options) { host.save = options.save }
    ${topLevel('function renameRoom')}
    return { rename: renameRoom, set: (next) => { currentProject = next }, now: () => currentProject }`,
  { start: place({ areas }), host, objectUndo, renderObjectUndo: () => {}, ROOM_COPY, UNDO_COPY, SETTING_CHANGED_SINCE })
  return { ...renamer, host, objectUndo }
}

test('Undo of a room\'s name puts the old one back only while the room has the one given here', async () => {
  const den = { areaId: 'a1', name: 'Den' } as PlaceArea
  const rooms = roomRenamer([den])
  rooms.rename(den)
  assert.equal(await rooms.host.save!('Study'), null)
  assert.equal(rooms.objectUndo.newest()?.what, UNDO_COPY.roomName)
  assert.equal(await rooms.objectUndo.newest()!.back!(), null)
  assert.deepEqual(rooms.host.saved, ['Study', 'Den'])

  rooms.rename(den)
  await rooms.host.save!('Study')
  rooms.set(place({ areas: [{ areaId: 'a1', name: 'Office' } as PlaceArea] }))
  assert.equal(await rooms.objectUndo.newest()!.back!(), SETTING_CHANGED_SINCE)
  assert.deepEqual(rooms.host.saved, ['Study', 'Den', 'Study'], 'nothing is saved over Office')
})

test('a room\'s name answered after a switch to another place puts nothing on its Undo stack', async () => {
  const den = { areaId: 'a1', name: 'Den' } as PlaceArea
  const rooms = roomRenamer([den])
  rooms.host.switchTo = place({ projectId: 'office', name: 'Office' })
  rooms.rename(den)
  await rooms.host.save!('Study')
  assert.equal(rooms.objectUndo.size, 0)
})

/** The listener on the scan's room, run with a stand-in putScanInRoom that files the scan as the server would. */
function scanFiler() {
  const objectUndo = new ObjectUndoStack()
  const host: { listener?: (event: unknown) => void; filed: Array<string | null>; switchTo?: Project } = { filed: [] }
  const filer = run<{ world: { scans: Array<{ scanId: string; areaId?: string }> }; set: (next: Project) => void }>(`
    let currentProject = start
    const world = { scans: [{ scanId: 's1', areaId: 'den' }] }
    const selectedScanId = 's1'
    const document = { getElementById: () => ({ addEventListener: (type, listener) => { host.listener = listener } }) }
    async function putScanInRoom(scanId, areaId) {
      host.filed.push(areaId)
      const scan = world.scans.find((one) => one.scanId === scanId)
      if (areaId) scan.areaId = areaId
      else delete scan.areaId
      if (host.switchTo) currentProject = host.switchTo
      return null
    }
    ${between('document.getElementById(\'scan-room\')!.addEventListener(\'change\'', 'document.getElementById(\'place-kind\')!.addEventListener(\'change\'')}
    return { world, set: (next) => { currentProject = next } }`,
  { start: place(), host, objectUndo, renderObjectUndo: () => {}, sayIfNot: () => {}, UNDO_COPY, SETTING_CHANGED_SINCE })
  return { ...filer, host, objectUndo }
}

test('Undo of a scan\'s room files it back only while it is still in the room chosen here', async () => {
  const filer = scanFiler()
  filer.host.listener!({ target: { value: 'study' } })
  await settled()
  assert.equal(await filer.objectUndo.newest()!.back!(), null)
  assert.deepEqual(filer.host.filed, ['study', 'den'])

  filer.host.listener!({ target: { value: 'study' } })
  await settled()
  filer.world.scans[0]!.areaId = 'hall'
  assert.equal(await filer.objectUndo.newest()!.back!(), SETTING_CHANGED_SINCE)
  assert.deepEqual(filer.host.filed, ['study', 'den', 'study'], 'it stays in the hall')
})

test('a scan filed after a switch to another place puts nothing on its Undo stack', async () => {
  const filer = scanFiler()
  filer.host.switchTo = place({ projectId: 'office', name: 'Office' })
  filer.host.listener!({ target: { value: 'study' } })
  await settled()
  assert.equal(filer.objectUndo.size, 0)
})

test('Undo of a scan\'s notes saves the old ones only while the scan has what this editor saved, and shows them in its open form', async () => {
  const answers: unknown[] = []
  let server = { scanId: 's1', filename: 's1.glb', revision: 4, name: 'Kitchen', notes: 'New tiles' as string | null }
  const saves: Array<[number, string, string]> = []
  let refusal: unknown = null
  const openForms = [{ dataset: { scan: 's2' } }, { dataset: { scan: 's1' } }].map((form) => ({
    ...form,
    dispatchEvent: (event: { type: string; detail: unknown }) => answers.push([form.dataset.scan, event.type, event.detail]),
  }))
  const putBack = run<(slug: string, scanId: string, field: 'name' | 'notes', value: string, saved: string | null) => Promise<string | null>>(
    `${topLevel('async function putScanFieldBack')}\nreturn putScanFieldBack`, {
      fetchScanDetails: async () => server,
      saveScanField: async (_slug: string, _scanId: string, revision: number, field: string, value: string) => {
        saves.push([revision, field, value])
        if (refusal) return refusal
        server = { ...server, revision: revision + 1, notes: value }
        return { status: 'saved', details: server, unchanged: false }
      },
      scanGeoEnv: () => ({}),
      ROOM_COPY,
      SETTING_CHANGED_SINCE,
      REFUSED_COPY,
      refusedForGood,
      document: { querySelectorAll: () => openForms },
      CustomEvent: class { type: string; detail: unknown; constructor(type: string, init: { detail: unknown }) { this.type = type; this.detail = init.detail } },
    })

  assert.equal(await putBack('home', 's1', 'notes', 'Old tiles', 'New tiles'), null)
  assert.deepEqual(saves, [[4, 'notes', 'Old tiles']])
  assert.deepEqual(answers, [['s1', 'scan-details', server]], 'the form open on the scan takes the answer and its revision')

  // Somebody else wrote other notes since: theirs stay.
  server = { ...server, revision: 6, notes: 'Their notes' }
  assert.equal(await putBack('home', 's1', 'notes', 'Old tiles', 'New tiles'), SETTING_CHANGED_SINCE)
  assert.equal(saves.length, 1)

  // Refused for good, it says so and its Undo leaves the stack (undoSetting). A server error keeps it for another try.
  server = { ...server, notes: 'New tiles' }
  refusal = { status: 'failed', reason: 'You can only look.', offline: false, httpStatus: 403 }
  assert.equal(await putBack('home', 's1', 'notes', 'Old tiles', 'New tiles'), REFUSED_COPY)
  refusal = { status: 'invalid', reasons: ['Notes are too long.'] }
  assert.equal(await putBack('home', 's1', 'notes', 'Old tiles', 'New tiles'), REFUSED_COPY)
  refusal = { status: 'failed', reason: 'The server had a problem.', offline: false, httpStatus: 503 }
  assert.equal(await putBack('home', 's1', 'notes', 'Old tiles', 'New tiles'), 'The server had a problem.')
})

test('a scan\'s form shows what an Undo saved and keeps a save for Undo only while its place is on screen', () => {
  const form = topLevel('async function openScanDetailsForm')
  assert.match(form, /form\.addEventListener\('scan-details', \(event\) => take\(\(event as CustomEvent<ScanDetailsAnswer>\)\.detail\)\)/)
  assert.match(form, /if \(world\?\.shareSlug === slug\) \{\n\s+const saved = outcome\.details\[field\]\n\s+objectUndo\.putBack\(field === 'name' \? UNDO_COPY\.scanName : UNDO_COPY\.scanNotes, \(\) => putScanFieldBack\(slug, scanId, field, before, saved\)\)/)
})

/** undoSetting with the real Undo stack and the toast it would show. */
function settingUndo() {
  const objectUndo = new ObjectUndoStack()
  const said: Array<[string, string]> = []
  const undo = run<(entry: unknown, back: () => Promise<string | null>) => Promise<void>>(`
    let objectUndoBusy = false
    const worldGen = 1
    ${topLevel('async function undoSetting')}
    return undoSetting`,
  { objectUndo, sayUndo: (message: string, kind = 'plain') => said.push([message, kind]), renderObjectUndo: () => {}, SETTING_CHANGED_SINCE, REFUSED_COPY })
  return { undo, objectUndo, said }
}

test('a setting changed again since leaves the stack with its Undo, and a failed one stays for another try', async () => {
  const { undo, objectUndo, said } = settingUndo()
  const kept = objectUndo.putBack(UNDO_COPY.placeName, async () => ROOM_COPY.notSaved)
  await undo(kept, kept.back!)
  assert.equal(objectUndo.newest(), kept)
  const changed = objectUndo.putBack(UNDO_COPY.scanNotes, async () => SETTING_CHANGED_SINCE)
  await undo(changed, changed.back!)
  assert.equal(objectUndo.newest(), kept, 'asking again would meet the same answer')
  const refused = objectUndo.putBack(UNDO_COPY.roomName, async () => REFUSED_COPY)
  await undo(refused, refused.back!)
  assert.equal(objectUndo.newest(), kept, 'refused for good, so asking again would be refused again')
  assert.deepEqual(said, [[ROOM_COPY.notSaved, 'err'], [SETTING_CHANGED_SINCE, 'err'], [REFUSED_COPY, 'err']])
})

test('a setting\'s save is refused for good by a 4xx other than 408, 409 and 429, and kept for another try otherwise', () => {
  for (const status of [400, 401, 403, 404, 413, 422]) assert.equal(refusedForGood(status), true, String(status))
  for (const status of [undefined, 200, 408, 409, 429, 500, 502, 503]) assert.equal(refusedForGood(status), false, String(status))
})

/** sendPlace with a stand-in server answering each write with the next of `statuses` (null: no answer). */
async function placeSent(statuses: Array<number | null>): Promise<string | null> {
  const send = run<(change: (base: Project) => Project, again: boolean) => Promise<string | null>>(`
    let currentProject = start
    let knownProjects = []
    const world = null
    ${topLevel('async function sendPlace')}
    return sendPlace`, {
    start: place(),
    fetch: async () => {
      const status = statuses.shift()
      if (status === null || status === undefined) throw new TypeError('Failed to fetch')
      const body = status === 200 ? place({ name: 'Flat', floors: [] } as Partial<Project>) : status === 409 ? { current: place({ updatedAt: 2 }) } : {}
      return new Response(JSON.stringify(body), { status })
    },
    withAccessToken: (path: string) => path,
    putPlaceChange,
    readCreatedPlace,
    refusedForGood,
    REFUSED_COPY,
    ROOM_COPY,
    setText: () => {},
    nameThePage: () => {},
    renderPlaceMenu: () => {},
    renderProjectHierarchyEditor: () => {},
    drawHomeLabels: () => {},
    refreshPanel: () => {},
  })
  return send((base) => ({ ...base, name: 'Flat' }), true)
}

test('a place setting the server refuses for good says so, and one that may go through later asks for another try', async () => {
  assert.equal(await placeSent([200]), null)
  for (const status of [400, 403, 404]) assert.equal(await placeSent([status]), REFUSED_COPY, String(status))
  assert.equal(await placeSent([500]), ROOM_COPY.notSaved)
  assert.equal(await placeSent([null]), ROOM_COPY.notSaved, 'no answer')
  assert.equal(await placeSent([409, 409]), ROOM_COPY.notSaved, 'changed again while it was made again')
})

test('a scan\'s details the server refuses for good carry its answer, so their Undo can leave the stack', async () => {
  const answering = (status: number) => ({ fetchFn: async () => new Response(JSON.stringify({ error: 'No.' }), { status }), url: (path: string) => path })
  const forbidden = await saveScanDetails('home', 's1', 3, { notes: 'Old tiles' }, answering(403))
  assert.deepEqual([forbidden.status, forbidden.status === 'failed' && forbidden.httpStatus], ['failed', 403])
  const offline = await saveScanDetails('home', 's1', 3, { notes: 'Old tiles' }, { fetchFn: async () => { throw new TypeError('Failed to fetch') }, url: (path: string) => path })
  assert.deepEqual([offline.status, offline.status === 'failed' && offline.httpStatus], ['failed', undefined])
})

test('Ctrl+Z does nothing while a setting or an edit is on its way, as the Undo button waits for them', () => {
  type Saves = { inFlight: boolean; pendingCount: number; refusedCount: number }
  const idle: Saves = { inFlight: false, pendingCount: 0, refusedCount: 0 }
  const press = (settingSaves: number, editSaves: Saves = idle): number => {
    let undone = 0
    const listeners: Array<(event: unknown) => void> = []
    run(`let objectUndoBusy = false\n${topLevel('function undoWaits')}\n${between('window.addEventListener(\'keydown\', (event) => {\n  if (!DESK_ON || event.key.toLowerCase() !== \'z\'', '/** The name of what the gizmo would move')}`, {
      window: { addEventListener: (_type: string, listener: (event: unknown) => void) => listeners.push(listener) },
      DESK_ON: true,
      typing: () => false,
      doing: null,
      settingSaves,
      editSaves,
      undoObjectEdit: async () => { undone++ },
    })
    listeners[0]!({ key: 'z', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, preventDefault: () => {} })
    return undone
  }
  assert.equal(press(0), 1)
  assert.equal(press(1), 0, 'a setting on its way')
  assert.equal(press(0, { ...idle, inFlight: true, pendingCount: 1 }), 0, 'an edit on its way')
  assert.equal(press(0, { ...idle, pendingCount: 1 }), 0, 'an edit that waits to be sent again')
  assert.equal(press(0, { ...idle, pendingCount: 1, refusedCount: 1 }), 1, 'a refused edit is never sent again, so Undo goes on')
  // The button reads the same.
  assert.match(topLevel('function renderObjectUndo'), /button\.disabled = undoWaits\(\)/)
})

/** sendScanToRoom with a stand-in server answering `status` (null: no answer), which switches places while it answers. */
async function fileScanAnswered(status: number | null, switchTo: Project | null): Promise<{ problem: string | null; redrawn: number }> {
  let redrawn = 0
  const send = run<(scanId: string, areaId: string | null) => Promise<string | null>>(`
    let currentProject = start
    async function sendUnlessReferencesDiffer() {
      if (switchTo) currentProject = switchTo
      return status === null ? null : new Response('{}', { status })
    }
    ${topLevel('async function sendScanToRoom')}
    return sendScanToRoom`, {
    start: place({ areas: [{ areaId: 'study', name: 'Study' } as PlaceArea] }),
    status,
    switchTo,
    fetch: () => { throw new Error('not reached') },
    withAccessToken: (path: string) => path,
    noQueueHeaders: () => ({}),
    confirm: () => false,
    assignQuestion: (message: string) => message,
    world: { scans: [{ scanId: 's1' }] },
    loadedScans: new Map(),
    drawHomeLabels: () => {},
    refreshWorldScans: async () => {},
    refreshPanel: () => { redrawn++ },
    ROOM_COPY,
    REFUSED_COPY,
    refusedForGood,
    ASSIGN_NEEDS_CONNECTION: 'needs a connection',
  })
  return { problem: await send('s1', 'study'), redrawn }
}

test('a scan filed while another place opened says how it went, and redraws nothing of the new place', async () => {
  const office = place({ projectId: 'office', name: 'Office' })
  assert.deepEqual(await fileScanAnswered(200, null), { problem: null, redrawn: 1 })
  assert.deepEqual(await fileScanAnswered(200, office), { problem: null, redrawn: 0 })
  assert.deepEqual(await fileScanAnswered(500, office), { problem: ROOM_COPY.notSaved, redrawn: 0 }, 'a failure is not said to be saved')
  assert.deepEqual(await fileScanAnswered(null, office), { problem: 'needs a connection', redrawn: 0 })
  // Refused for good: its Undo leaves the stack (undoSetting).
  assert.deepEqual(await fileScanAnswered(403, null), { problem: REFUSED_COPY, redrawn: 1 })
})
