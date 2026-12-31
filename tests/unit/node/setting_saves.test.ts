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
import { isProxyRefusal, NO_QUEUE_HEADER } from '../../../src/shared/offline-queue.ts'
import { ROOM_COPY } from '../../../src/ui/fp/room-copy.ts'
import { isPermanentEditError, PendingSaves, unsavedChanges } from '../../../src/viewer/editor.ts'
import { ASSIGN_NEEDS_CONNECTION, sendUnlessReferencesDiffer } from '../../../src/viewer/frame-mismatch.ts'
import { ObjectUndoStack, UNDO_COPY } from '../../../src/viewer/object-undo.ts'
import { createSaveRetry, SAVE_RETRY_WAITS_MS, type SaveRetry } from '../../../src/viewer/save-retry.ts'
import { saveScanDetails } from '../../../src/world/scan-geo-client.ts'
import { aboutScanName, ownScanName } from '../../../src/world/scan-name.ts'
import type { EditPatch, PlaceArea, Project, ScanManifest } from '../../../src/world/types.ts'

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
  scope = { capturePlaceRequest: () => () => true, ...scope }
  // Wrapped in a function so the code can return: TypeScript allows no return outside one.
  const body = stripTypeScriptTypes(`function body() {\n${code}\n}`)
  return new Function(...Object.keys(scope), `${body}\nreturn body()`)(...Object.values(scope)) as T
}

const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

const SETTING_CHANGED_SINCE = run<string>(`${sourceLine('const SETTING_CHANGED_SINCE')}\nreturn SETTING_CHANGED_SINCE`, {})
const REFUSED_COPY = run<string>(`${sourceLine('const REFUSED_COPY')}\nreturn REFUSED_COPY`, {})
const refusedForGood = run<(status: number | undefined) => boolean>(`${topLevel('function refusedForGood')}\nreturn refusedForGood`, { isPermanentEditError })

const place = (over: Partial<Project> = {}): Project => ({ projectId: 'home', name: 'Home', updatedAt: 1, ...over } as Project)

/**
 * What keeps the settings that aren't saved (unsavedSettings, settingAnswered) and sends them again (settingRetry,
 * sendSettingsAgain), with no top bar to draw. Its retry never sends by itself unless `clocked`: then the scope's
 * createSaveRetry is the one used, with the test's clock.
 */
const keptSettings = (clocked = false): string => [
  'let worldGen = 0',
  clocked ? '' : 'const createSaveRetry = () => ({ ran() {}, now() {}, reset() {} })',
  sourceLine('const unsavedSettings'),
  sourceLine('const settingRetry'),
  topLevel('function settingAnswered'),
  sourceLine('let settingsSending'),
  topLevel('function sendSettingsAgain'),
  topLevel('function settingsWait'),
  'function drawSave() {}',
].join('\n')
type Kept = Map<string, (() => Promise<unknown>) | null>

test('an offline edit cannot be sent by the next login on reconnect', async () => {
  let current = true
  const retry = run<() => Promise<Kept>>(`
    ${keptSettings()}
    settingAnswered('place:form', 'Offline', again)
    return async () => { await sendSettingsAgain(); return unsavedSettings }`,
  { capturePlaceRequest: () => () => current, REFUSED_COPY, again: () => assert.fail('sent as the next account') })
  current = false
  assert.equal((await retry()).get('place:form'), null)
})

/** savingSetting with the counter it keeps, and a record of what the Undo button saw each time it was drawn. */
function settingCounter(): { savingSetting: <T>(save: () => Promise<T>) => Promise<T>; count: () => number; drawn: number[] } {
  const drawn: number[] = []
  const made = run<{ savingSetting: <T>(save: () => Promise<T>) => Promise<T>; count: () => number }>(
    `let settingSaves = 0\nfunction renderObjectUndo() { drawn.push(settingSaves) }\nfunction drawSave() {}\nfunction readPlaceHeard() {}\n${topLevel('async function savingSetting')}\nreturn { savingSetting, count: () => settingSaves }`,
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
  const asked: Array<{ what: string; change: (base: Project) => Project; retry: { key: string; again: () => Promise<unknown> } }> = []
  const answered: Array<[string, string | null]> = []
  const save = run<() => Promise<void>>(`${sourceLine('const PLACE_FORM_KEY')}\n${topLevel('async function saveProjectHierarchy')}\nreturn saveProjectHierarchy`, {
    document: { getElementById: (id: string) => form[id] },
    currentProject: read,
    PLACE_SETTINGS_COPY: { nameMissing: 'Give the place a name.' },
    matchingParentProjectId: () => null,
    UNDO_COPY,
    editPlace: async (what: string, change: (base: Project) => Project, retry: { key: string; again: () => Promise<unknown> }) => {
      asked.push({ what, change, retry })
      return null
    },
    settingAnswered: (key: string, problem: string | null) => answered.push([key, problem]),
  })
  await save()
  assert.equal(asked.length, 1)
  // Not saved, it waits for Try again, which saves what the form says then: it has every field of it not saved yet.
  assert.deepEqual([asked[0]!.retry.key, asked[0]!.retry.again], ['place:form', save])
  // Somebody else moved it to another building meanwhile: the save made again on their version keeps it.
  const theirs = place({ ...read, buildingName: 'North wing', updatedAt: 2 })
  const sent = asked[0]!.change(theirs)
  assert.deepEqual([sent.floorName, sent.buildingName, sent.name, sent.roomName], ['Second', 'North wing', 'Den', 'Den'])

  // Nothing changed: nothing is sent.
  ;(form['project-floor-name'] as { value: string }).value = 'First'
  await save()
  assert.equal(asked.length, 1)
  assert.deepEqual(answered, [['place:form', null]], 'nothing of the form waits for Try again')

  // Undo names what changed: what the place is part of, or whether it is a building, floor or room.
  assert.equal(asked[0]!.what, UNDO_COPY.placePart)
  ;(form['project-place-type'] as { value: string }).value = 'floor'
  await save()
  assert.equal(asked.at(-1)!.what, UNDO_COPY.placeLevel)
  assert.equal(UNDO_COPY.placeLevel, 'whether it is a building, floor or room')
})

/** editPlace run on a place the stand-in server keeps: `server` is what a write is made on when it is made again. */
function placeEditor(start: Project, server: { place: Project; answer?: Project | null; problem?: string }) {
  const objectUndo = new ObjectUndoStack()
  const sent: Project[] = []
  const editor = run<{ editPlace: (what: string, change: (base: Project) => Project) => Promise<string | null>; now: () => Project; set: (next: Project) => void; unsavedSettings: Kept }>(`
    let currentProject = start
    ${keptSettings()}
    async function savePlace(change, again) {
      // Another place opened while it was on its way.
      if (server.answer !== undefined) currentProject = server.answer
      if (server.problem) return server.problem
      const made = change(server.place)
      sent.push(made)
      server.place = made
      if (server.answer === undefined) currentProject = made
      return null
    }
    ${topLevel('async function editPlace')}
    return { editPlace, now: () => currentProject, set: (next) => { currentProject = next }, unsavedSettings }`,
  { start, server, sent, objectUndo, renderObjectUndo: () => {}, SETTING_CHANGED_SINCE, REFUSED_COPY })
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
  // One that isn't saved, answered after the switch, leaves nothing for Try again either.
  editor.set(place())
  server.problem = ROOM_COPY.notSaved
  await editor.editPlace(UNDO_COPY.placeName, (base) => ({ ...base, name: 'Flat' }))
  assert.equal(editor.unsavedSettings.size, 0)
})

test('a place setting that isn\'t saved waits for Try again, which sends it once more, and a refused one waits unsent', async () => {
  const server: { place: Project; problem?: string } = { place: place(), problem: ROOM_COPY.notSaved }
  const editor = placeEditor(place(), server)
  assert.equal(await editor.editPlace(UNDO_COPY.placeName, (base) => ({ ...base, name: 'Flat' })), ROOM_COPY.notSaved)
  assert.deepEqual([...editor.unsavedSettings.keys()], ['place:the place\'s name'])
  assert.equal(editor.objectUndo.size, 0)
  delete server.problem
  await editor.unsavedSettings.get('place:the place\'s name')!()
  assert.deepEqual([editor.unsavedSettings.size, server.place.name, editor.objectUndo.newest()?.what], [0, 'Flat', UNDO_COPY.placeName])

  server.problem = REFUSED_COPY
  await editor.editPlace(UNDO_COPY.placeAddress, (base) => ({ ...base, address: 'Nowhere' }))
  assert.deepEqual([...editor.unsavedSettings], [['place:the address', null]], 'never sent again, still not saved')
  // A later change of the same setting replaces it.
  delete server.problem
  await editor.editPlace(UNDO_COPY.placeAddress, (base) => ({ ...base, address: '1 High Street' }))
  assert.equal(editor.unsavedSettings.size, 0)
})

/**
 * renameRoom run with a stand-in dialog, on a place whose rooms the stand-in saveAreas changes. With `clock`, what isn't
 * saved is sent again on that clock (./save-retry.ts). `settingRetry` is the editor's.
 */
function roomRenamer(areas: PlaceArea[], clock?: Clock) {
  const objectUndo = new ObjectUndoStack()
  const host: { save?: (name: string) => Promise<string | null>; switchTo?: Project; saved: string[]; problem?: string } = { saved: [] }
  const renamer = run<{ rename: (area: PlaceArea) => void; set: (next: Project) => void; now: () => Project; unsavedSettings: Kept; settingRetry: SaveRetry }>(`
    let currentProject = start
    ${keptSettings(!!clock)}
    async function saveAreas(change, again) {
      if (host.problem) return host.problem
      currentProject = { ...currentProject, areas: change(currentProject.areas ?? []) }
      host.saved.push(currentProject.areas.map((area) => area.name).join())
      if (host.switchTo) currentProject = host.switchTo
      return null
    }
    function askText(options) { host.save = options.save }
    ${topLevel('function renameRoom')}
    return { rename: renameRoom, set: (next) => { currentProject = next }, now: () => currentProject, unsavedSettings, settingRetry }`,
  {
    start: place({ areas }), host, objectUndo, renderObjectUndo: () => {}, ROOM_COPY, UNDO_COPY, SETTING_CHANGED_SINCE, REFUSED_COPY,
    ...(clock ? { createSaveRetry: (send: () => void) => createSaveRetry(send, clock.later, clock.cancel) } : {}),
  })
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

test('a room\'s name that isn\'t saved waits for Try again after its dialog is closed', async () => {
  const den = { areaId: 'a1', name: 'Den' } as PlaceArea
  const rooms = roomRenamer([den])
  rooms.host.problem = ROOM_COPY.notSaved
  rooms.rename(den)
  assert.equal(await rooms.host.save!('Study'), ROOM_COPY.notSaved)
  assert.deepEqual([...rooms.unsavedSettings.keys()], ['room:a1'])
  delete rooms.host.problem
  await rooms.unsavedSettings.get('room:a1')!()
  assert.deepEqual([rooms.unsavedSettings.size, rooms.host.saved, rooms.objectUndo.newest()?.what], [0, ['Study'], UNDO_COPY.roomName])
})

/** A clock of the test's own for the waits of ./save-retry.ts, as save_retry.test.ts has. */
interface Clock {
  later: (run: () => void, ms: number) => unknown
  cancel: (timer: unknown) => void
  wait: () => number | null
  pass: () => void
}
function clock(): Clock {
  let waiting: { run: () => void, ms: number } | null = null
  return {
    later: (run, ms) => (waiting = { run, ms }),
    cancel: (timer) => { if (waiting === timer) waiting = null },
    wait: () => waiting?.ms ?? null,
    pass() {
      const due = waiting
      waiting = null
      due?.run()
    },
  }
}

test('a room\'s name that isn\'t saved is sent again by itself: after a wait and at once when the server is back', async () => {
  const time = clock()
  const den = { areaId: 'a1', name: 'Den' } as PlaceArea
  const rooms = roomRenamer([den], time)
  rooms.host.problem = ROOM_COPY.notSaved
  rooms.rename(den)
  assert.equal(await rooms.host.save!('Study'), ROOM_COPY.notSaved)
  assert.equal(time.wait(), SAVE_RETRY_WAITS_MS[0], 'it waits to be sent again')
  // Still down: sent and kept. The next wait is longer.
  time.pass()
  await settled()
  assert.deepEqual([[...rooms.unsavedSettings.keys()], time.wait()], [['room:a1'], SAVE_RETRY_WAITS_MS[1]])
  // The server is back (the editor's event stream opens): sent at once and saved. Nothing waits.
  delete rooms.host.problem
  rooms.settingRetry.now()
  await settled()
  assert.deepEqual([rooms.unsavedSettings.size, rooms.host.saved, time.wait()], [0, ['Study'], null])
  assert.equal(rooms.objectUndo.newest()?.what, UNDO_COPY.roomName)
})

test('a setting refused for good is not sent again by itself, one is never sent twice at once, nor after a later change saved', async () => {
  const time = clock()
  const den = { areaId: 'a1', name: 'Den' } as PlaceArea
  const rooms = roomRenamer([den], time)
  rooms.host.problem = REFUSED_COPY
  rooms.rename(den)
  await rooms.host.save!('Study')
  assert.deepEqual([[...rooms.unsavedSettings], time.wait()], [[['room:a1', null]], null])

  const sent: string[] = []
  const server: { answer?: () => void } = {}
  const kept = run<{ sendSettingsAgain: () => Promise<void>; unsavedSettings: Kept }>(`
    ${keptSettings()}
    unsavedSettings.set('place:form', () => {
      sent.push('place:form')
      return new Promise((resolve) => { server.answer = () => { unsavedSettings.delete('place:form'); resolve() } })
    })
    return { sendSettingsAgain, unsavedSettings }`, { sent, server })
  const first = kept.sendSettingsAgain()
  const second = kept.sendSettingsAgain()
  await settled()
  assert.deepEqual(sent, ['place:form'], 'sent once, though asked twice')
  server.answer!()
  await Promise.all([first, second])
  assert.equal(kept.unsavedSettings.size, 0)

  // One that a later change saved while the one before it was on its way is not sent: it would put the older words back.
  const older = run<{ sendSettingsAgain: () => Promise<void>; unsavedSettings: Kept }>(`
    ${keptSettings()}
    unsavedSettings.set('place:form', async () => { sent.push('place:form'); unsavedSettings.delete('room:a1') })
    unsavedSettings.set('room:a1', async () => { sent.push('room:a1, the older name') })
    return { sendSettingsAgain, unsavedSettings }`, { sent })
  sent.length = 0
  await older.sendSettingsAgain()
  assert.deepEqual(sent, ['place:form'])
})

test('viewer.ts sends the settings again when the server is back and stops when it opens another Place', () => {
  const opened = between('ws.addEventListener(\'open\', () => {', 'ws.addEventListener(\'close\'')
  assert.match(opened, /saveRetry\.now\(\)\n\s+settingRetry\.now\(\)/)
  assert.match(between('window.addEventListener(\'online\'', '\n})\n'), /settingRetry\.now\(\)/)
  assert.match(topLevel('function initWorldScene('), /\n  unsavedSettings\.clear\(\)\n  settingRetry\.reset\(\)\n/)
})

/** The listener on the scan's room, run with a stand-in putScanInRoom that files the scan as the server would. */
function scanFiler() {
  const objectUndo = new ObjectUndoStack()
  const host: { listener?: (event: unknown) => void; filed: Array<string | null>; switchTo?: Project; problem?: string } = { filed: [] }
  const filer = run<{ world: { scans: Array<{ scanId: string; areaId?: string }> }; set: (next: Project) => void; unsavedSettings: Kept }>(`
    let currentProject = start
    ${keptSettings()}
    const world = { scans: [{ scanId: 's1', areaId: 'den' }] }
    const selectedScanId = 's1'
    const document = { getElementById: () => ({ addEventListener: (type, listener) => { host.listener = listener } }) }
    async function putScanInRoom(scanId, areaId) {
      host.filed.push(areaId)
      if (host.problem) return host.problem
      const scan = world.scans.find((one) => one.scanId === scanId)
      if (areaId) scan.areaId = areaId
      else delete scan.areaId
      if (host.switchTo) currentProject = host.switchTo
      return null
    }
    ${between('document.getElementById(\'scan-room\')!.addEventListener(\'change\'', 'document.getElementById(\'place-kind\')!.addEventListener(\'change\'')}
    return { world, set: (next) => { currentProject = next }, unsavedSettings }`,
  { start: place(), host, objectUndo, renderObjectUndo: () => {}, sayIfNot: () => {}, UNDO_COPY, SETTING_CHANGED_SINCE, REFUSED_COPY })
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

test('a scan that couldn\'t be filed waits for Try again, which files it in the room chosen', async () => {
  const filer = scanFiler()
  filer.host.problem = ROOM_COPY.notSaved
  filer.host.listener!({ target: { value: 'study' } })
  await settled()
  assert.deepEqual([[...filer.unsavedSettings.keys()], filer.objectUndo.size], [['scan-room:s1'], 0])
  delete filer.host.problem
  await filer.unsavedSettings.get('scan-room:s1')!()
  assert.deepEqual([filer.unsavedSettings.size, filer.host.filed, filer.world.scans[0]!.areaId], [0, ['study', 'study'], 'study'])
  // Its Undo files it back where it was before it was chosen.
  assert.equal(await filer.objectUndo.newest()!.back!(), null)
  assert.equal(filer.world.scans[0]!.areaId, 'den')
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
  assert.match(form, /if \(world\?\.shareSlug === slug\) \{\n\s+const saved = outcome\.details\[field\]\n\s+objectUndo\.putBack\(field === 'name' \? UNDO_COPY\.scanName : UNDO_COPY\.scanNotes, \(\) => putScanFieldBack\(slug, scanId, field, before, saved, ownBefore\)\)/)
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

/** sendPlace with a stand-in server answering each write with the next of `statuses` (null: no answer, a Response: a proxy's). */
async function placeSent(statuses: Array<number | null | Response>, hooks: {
  retry?: boolean
  owner?: string | null
  link?: boolean
  current?: () => boolean
  sent?: (init: RequestInit) => void
  read?: () => void
  shown?: () => void
} = {}): Promise<string | null> {
  const send = run<(change: (base: Project) => Project, again: boolean) => Promise<string | null>>(`
    let currentProject = start, panelNow = null
    let knownProjects = []
    const world = null, DESK_ON = false
    ${topLevel('function showSavedPlace')}
    ${topLevel('async function sendPlace')}
    return sendPlace`, {
    start: place(),
    placeWriteScope: { current: hooks.current ?? (() => true), owner: Promise.resolve(hooks.owner === undefined ? 'first' : hooks.owner) },
    accessToken: hooks.link ? 'share' : null,
    placeOwnerHeaders: (owner: string) => ({ 'X-Scan-Owner': owner }),
    fetch: async (_url: string, init: RequestInit) => {
      hooks.sent?.(init)
      const status = statuses.shift()
      if (status === null || status === undefined) throw new TypeError('Failed to fetch')
      if (status instanceof Response) return status
      const body = status === 200 ? place({ name: 'Flat', floors: [] } as Partial<Project>) : { error: 'No.', ...(status === 409 ? { current: place({ updatedAt: 2 }) } : {}) }
      return new Response(JSON.stringify(body), { status })
    },
    withAccessToken: (path: string) => path,
    noQueueHeaders: () => ({ [NO_QUEUE_HEADER]: '1' }),
    isProxyRefusal,
    putPlaceChange,
    readCreatedPlace: async (response: Response) => {
      const result = await readCreatedPlace(response)
      hooks.read?.()
      return result
    },
    refusedForGood,
    REFUSED_COPY,
    ROOM_COPY,
    setText: () => {},
    nameThePage: hooks.shown ?? (() => {}),
    nameLocatedPlaces: () => {},
    renderPlaceMenu: () => {},
    renderProjectHierarchyEditor: () => {},
    redrawHierarchyKeepingTyped: () => {},
    drawHomeLabels: () => {},
    refreshPanel: () => {},
  })
  return send((base) => ({ ...base, name: 'Flat' }), hooks.retry ?? true)
}

test('a delayed editor Place write cannot retry or repaint a namesake after an account change', async () => {
  for (const retry of [false, true]) {
    for (const status of [200, 409]) {
      const calls: Array<string | null> = []
      let active = true
      const result = await placeSent([status, 200], {
        retry,
        current: () => active,
        sent: (init) => {
          calls.push(new Headers(init.headers).get('X-Scan-Owner'))
          if (retry && status === 409) active = false
        },
        read: () => { active = false },
        shown: () => assert.fail('a previous account refreshed this editor'),
      })
      assert.equal(result, REFUSED_COPY, 'a manual retry must not be offered under the next login')
      assert.deepEqual(calls, ['first'])
    }
  }
  const calls: Array<string | null> = []
  assert.equal(await placeSent([409, 200], {
    sent: (init) => { calls.push(new Headers(init.headers).get('X-Scan-Owner')) },
  }), null)
  assert.deepEqual(calls, ['first', 'first'])
})

test('fresh browser editors bind writes to the scene read, preserving accountless share links', async () => {
  assert.match(topLevel('async function loadWorldProject'), /owner: primeDestination\(\)[\s\S]+fetchJson<Project\[\]>\('\/projects'\)[\s\S]+placeWriteScope = writeScope/)
  const calls: Array<string | null> = []
  for (const link of [false, true]) await placeSent([200], {
    owner: null, link, sent: (init) => { calls.push(new Headers(init.headers).get('X-Scan-Owner')) },
  })
  assert.deepEqual(calls, ['none', null])
  assert.equal(await placeSent([200], { current: () => false, sent: () => assert.fail('a changed login sent a write') }), REFUSED_COPY)
})

test('a place setting the server refuses for good says so, and one that may go through later asks for another try', async () => {
  assert.equal(await placeSent([200]), null)
  for (const status of [400, 403, 404]) assert.equal(await placeSent([status]), REFUSED_COPY, String(status))
  assert.equal(await placeSent([500]), ROOM_COPY.notSaved)
  assert.equal(await placeSent([new Response('404 page not found\n', { status: 404 })]), ROOM_COPY.notSaved, 'a Hub\'s proxy, while the Scan app restarts')
  assert.equal(await placeSent([null]), ROOM_COPY.notSaved, 'no answer')
  assert.equal(await placeSent([409, 409]), ROOM_COPY.notSaved, 'changed again while it was made again')
})

test('a place setting that meets a proxy\'s 404 while the Scan app restarts waits for another try', async () => {
  assert.equal(await placeSent([new Response('404 page not found\n', { status: 404 })]), ROOM_COPY.notSaved)
  assert.equal(await placeSent([new Response(null, { status: 405 })]), ROOM_COPY.notSaved)
})

test('the worker is asked to keep no copy of a place setting, which this page sends again itself', async () => {
  const asked: Array<string | null> = []
  const sent = (init: RequestInit): void => { asked.push(new Headers(init.headers).get(NO_QUEUE_HEADER)) }
  for (const retry of [true, false]) await placeSent([null], { retry, sent })
  await placeSent([409, 200], { sent })
  assert.deepEqual(asked, ['1', '1', '1', '1'])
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
async function fileScanAnswered(answer: number | Response | null, switchTo: Project | null): Promise<{ problem: string | null; redrawn: number }> {
  let redrawn = 0
  const send = run<(scanId: string, areaId: string | null) => Promise<string | null>>(`
    let currentProject = start
    async function fetch() {
      if (switchTo) currentProject = switchTo
      if (answer === null) throw new TypeError('Failed to fetch')
      return typeof answer === 'number' ? Response.json({ error: 'No.' }, { status: answer }) : answer
    }
    ${topLevel('async function sendScanToRoom')}
    return sendScanToRoom`, {
    start: place({ areas: [{ areaId: 'study', name: 'Study' } as PlaceArea] }),
    answer,
    switchTo,
    sendUnlessReferencesDiffer,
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
    ASSIGN_NEEDS_CONNECTION,
  })
  return { problem: await send('s1', 'study'), redrawn }
}

test('a scan filed while another place opened says how it went, and redraws nothing of the new place', async () => {
  const office = place({ projectId: 'office', name: 'Office' })
  assert.deepEqual(await fileScanAnswered(200, null), { problem: null, redrawn: 1 })
  assert.deepEqual(await fileScanAnswered(200, office), { problem: null, redrawn: 0 })
  assert.deepEqual(await fileScanAnswered(500, office), { problem: ROOM_COPY.notSaved, redrawn: 0 }, 'a failure is not said to be saved')
  assert.deepEqual(await fileScanAnswered(null, office), { problem: ASSIGN_NEEDS_CONNECTION, redrawn: 0 })
  assert.deepEqual(await fileScanAnswered(new Response('404 page not found', { status: 404 }), null), { problem: ASSIGN_NEEDS_CONNECTION, redrawn: 1 }, 'a proxy answered for the restarting Scan app: it can be sent again')
  assert.deepEqual(await fileScanAnswered(Response.json({ error: 'Scan not found' }, { status: 404 }), null), { problem: REFUSED_COPY, redrawn: 1 }, 'the server\'s own no')
  // Refused for good: its Undo leaves the stack (undoSetting).
  assert.deepEqual(await fileScanAnswered(403, null), { problem: REFUSED_COPY, redrawn: 1 })
})

/** The top bar's save button, drawn with `settings` not saved and `edits` as editSaves has them. */
function topBar(settings: Kept, { edits = { pendingCount: 0, refusedCount: 0, inFlight: false }, settingSaves = 0 } = {}) {
  const button = { hidden: true, title: '' }
  const words = { textContent: '' }
  run(`${topLevel('function drawSave')}\n${topLevel('function settingsWait')}\n${topLevel('function unsavedCopy')}\ndrawSave()`, {
    document: { getElementById: (id: string) => (id === 'btn-save-changes' ? button : words) },
    editSaves: edits,
    savesWaiting: () => edits.pendingCount > edits.refusedCount,
    unsavedSettings: settings,
    settingSaves,
    notSavedCopy: () => 'the edits\' copy',
    ROOM_COPY,
    REFUSED_COPY,
  })
  return button.hidden ? null : { words: words.textContent, title: button.title }
}

test('the top bar says a setting isn\'t saved as it says an edit isn\'t, and offers Try again while it can be sent', () => {
  const again = async (): Promise<void> => {}
  assert.equal(topBar(new Map()), null)
  assert.deepEqual(topBar(new Map([['place:form', again]])), { words: 'Not saved. Try again', title: ROOM_COPY.notSaved })
  assert.deepEqual(topBar(new Map([['room:a1', null]])), { words: 'Not saved', title: REFUSED_COPY }, 'refused: not sent again')
  assert.equal(topBar(new Map([['place:form', again]]), { settingSaves: 1 }), null, 'hidden while one is on its way')
  assert.deepEqual(topBar(new Map([['room:a1', null]]), { edits: { pendingCount: 1, refusedCount: 0, inFlight: false } }), { words: 'Not saved. Try again', title: 'the edits\' copy' })
})

test('Try again sends the settings not saved one after the other, never a refused one, and says how it went', async () => {
  const sent: string[] = []
  const settings: Kept = new Map()
  const waiting = (key: string) => async () => {
    sent.push(key)
    settings.delete(key)
  }
  settings.set('place:form', waiting('place:form'))
  settings.set('room:a1', null)
  settings.set('scan-notes:s1', waiting('scan-notes:s1'))
  const said: unknown[] = []
  let edits = 0
  let press!: () => void
  run(`let settingsSending = null\n${topLevel('function sendSettingsAgain')}\n${between('document.getElementById(\'btn-save-changes\')!.addEventListener(\'click\'', 'document.getElementById(\'job-type\')')}`, {
    document: { getElementById: () => ({ addEventListener: (_type: string, listener: () => void) => { press = listener } }) },
    worldGen: 1,
    editSaves: { pendingCount: 0, refusedCount: 0, save: async () => { edits++; return true } },
    unsavedSettings: settings,
    unsavedCopy: () => (settings.size > 0 ? 'not saved' : ''),
    say: (message: unknown) => said.push(message),
  })
  press()
  await settled()
  await settled()
  assert.deepEqual(sent, ['place:form', 'scan-notes:s1'])
  assert.equal(edits, 0, 'no edit waits, so none is sent')
  assert.deepEqual(said, [{ message: 'not saved', kind: 'err' }], 'the refused one is still not saved')
})

test('a setting not saved counts when leaving a place, and so do a scan\'s words waiting for Use yours or Keep theirs', () => {
  const settings: Kept = new Map([['place:form', async () => {}]])
  const asked: string[] = []
  const selectors: string[] = []
  let asking = 1
  let unreadable = 0
  const leaves = run<() => boolean>(`${topLevel('function unsavedChangeCount')}\n${topLevel('function unsavedSettingCount')}\n${topLevel('function scanQuestionCount')}\n${topLevel('function unreadableCount')}\n${topLevel('function leavesUnsaved')}\nreturn leavesUnsaved`, {
    detailsPanel: { unreadable: () => unreadable },
    fieldsPanel: { unreadable: () => 0 },
    unsavedChanges,
    editSaves: new PendingSaves(() => {}),
    stitch: null,
    unsavedSettings: settings,
    document: { querySelectorAll: (selector: string) => { selectors.push(selector); return Array.from({ length: asking }) }, activeElement: null },
    window: { confirm: (question: string) => { asked.push(question); return false } },
    HTMLElement: class {},
  })
  assert.equal(leaves(), false)
  assert.deepEqual(asked, ['2 changes are not saved. Switch Places anyway?'])
  assert.equal(selectors[0], '.scan-details-form [data-whose]:not([hidden])')
  settings.clear()
  asking = 0
  assert.equal(leaves(), true)
  assert.equal(asked.length, 1, 'nothing to ask about')
  // A thing's field holding what can't be read isn't sent, so it isn't saved either.
  unreadable = 1
  assert.equal(leaves(), false)
  assert.equal(asked.at(-1), '1 change is not saved. Switch Places anyway?')
})

test('Back while a field is being typed in leaves the field first, so what it saves is counted before the question', () => {
  class Field {
    blurred = 0
    blur(): void {
      this.blurred += 1
      // Leaving it saves it: the edit waits for the server from now on.
      saves.pendingCount = 1
    }
  }
  const saves = { pendingCount: 0, has: () => false, hasDraft: () => false }
  const field = new Field()
  const asked: string[] = []
  const leaves = run<() => boolean>(`${topLevel('function unsavedChangeCount')}\n${topLevel('function unsavedSettingCount')}\n${topLevel('function scanQuestionCount')}\n${topLevel('function unreadableCount')}\n${topLevel('function leavesUnsaved')}\nreturn leavesUnsaved`, {
    detailsPanel: { unreadable: () => 0 },
    fieldsPanel: { unreadable: () => 0 },
    unsavedChanges,
    editSaves: saves,
    stitch: null,
    unsavedSettings: new Map(),
    document: { querySelectorAll: () => [], activeElement: field },
    window: { confirm: (question: string) => { asked.push(question); return false } },
    HTMLElement: Field,
  })
  assert.equal(leaves(), false)
  assert.equal(field.blurred, 1)
  assert.deepEqual(asked, ['1 change is not saved. Switch Places anyway?'])
})

// ─── A scan's name and notes, in its form ────────────────────────────────────────────────────────────────────────────

type Details = { scanId: string; filename: string; revision: number; name: string; notes: string | null; own?: boolean }
type Outcome = { status: 'saved'; details: Details; unchanged: boolean } | { status: 'conflict'; current: Details }
  | { status: 'invalid'; reasons: string[] } | { status: 'failed'; reason: string; offline: boolean; httpStatus?: number }

/** A stand-in for one of the form's controls: its value, whether it shows, and the listeners on it. */
function control(hidden = false) {
  const listeners = new Map<string, (event: unknown) => void>()
  return {
    value: '',
    hidden,
    disabled: false,
    textContent: '',
    dataset: {} as Record<string, string>,
    focus() {},
    addEventListener(type: string, listener: (event: unknown) => void) { listeners.set(type, listener) },
    fire(type: string, event: unknown = {}) { listeners.get(type)?.(event) },
  }
}

/**
 * openScanDetailsForm run on a stand-in form, against a stand-in server: `answers` are what the next saves are answered
 * with (the server's own answer once they run out). `held` is the world's scans and patches and the Place's rooms the
 * editor holds, which say whether the scan's name is its own (scanNameAbout). Gives the form's controls, the saves sent
 * and what waits for Try again.
 */
async function scanForm(read: Details, answers: Outcome[] = [], held: { scans?: ScanManifest[]; patches?: EditPatch[]; areas?: PlaceArea[] } = {}) {
  let server = { ...read }
  const sent: Array<{ revision: number; field: string; value: string }> = []
  /** What each Undo the form put on the stack was called with (putScanFieldBack). */
  const putBacks: unknown[][] = []
  const inputs = { name: control(), notes: control() }
  const done = control()
  const status = control()
  const whose = control(true)
  const form = {
    ...control(),
    connected: false,
    get isConnected() { return this.connected },
    remove() { this.connected = false },
    set innerHTML(_markup: string) {},
    querySelector: (selector: string) => ({
      'input[name="name"]': inputs.name, 'textarea[name="notes"]': inputs.notes, 'button[type="submit"]': done,
      '.scan-details-status': status, '[data-whose]': whose,
    } as Record<string, unknown>)[selector] ?? null,
  }
  const item = { querySelector: () => null, appendChild: (child: typeof form) => { child.connected = true } }
  const objectUndo = new ObjectUndoStack()
  const host = run<{ open: (item: unknown, scanId: string) => Promise<void>; unsavedSettings: Kept; count: () => number; world: { shareSlug: string } }>(`
    let settingSaves = 0
    const world = { shareSlug: 'home', scans, editPatches }
    const currentProject = { areas }
    function renderObjectUndo() {}
    function readPlaceHeard() {}
    ${keptSettings()}
    ${topLevel('async function savingSetting')}
    ${topLevel('function scanNameAbout')}
    ${topLevel('async function openScanDetailsForm')}
    return { open: openScanDetailsForm, unsavedSettings, count: () => settingSaves, world }`, {
    document: { createElement: () => form },
    fetchScanDetails: async () => ({ ...server }),
    scanGeoEnv: () => ({}),
    saveScanField: async (_slug: string, _scanId: string, revision: number, field: 'name' | 'notes', value: string): Promise<Outcome> => {
      sent.push({ revision, field, value })
      const next = answers.shift()
      if (next) return next
      if (revision !== server.revision) return { status: 'conflict', current: { ...server } }
      server = { ...server, revision: server.revision + 1, [field]: field === 'notes' && value === '' ? null : value }
      // A server that says whether a name is saved says so of the one just saved.
      if (field === 'name' && server.own !== undefined) server.own = true
      return { status: 'saved', details: { ...server }, unchanged: false }
    },
    objectUndo,
    UNDO_COPY,
    putScanFieldBack: async (...args: unknown[]) => {
      putBacks.push(args)
      return null
    },
    REFUSED_COPY,
    refusedForGood,
    scans: held.scans ?? [],
    editPatches: held.patches ?? [],
    areas: held.areas ?? [],
    aboutScanName,
    ownScanName,
  })
  await host.open(item, read.scanId)
  /** Types `value` into `field` and leaves it, as a person does. */
  const type = async (field: 'name' | 'notes', value: string): Promise<void> => {
    inputs[field].value = value
    inputs[field].fire('change')
    await settled()
    await settled()
  }
  const submit = async (): Promise<void> => {
    form.fire('submit', { preventDefault() {} })
    await settled()
    await settled()
  }
  const answer = async (keep: 'mine' | 'theirs'): Promise<void> => {
    whose.fire('click', { target: { closest: () => ({ dataset: { keep } }) } })
    await settled()
    await settled()
  }
  return {
    inputs, status, whose, form, sent, putBacks, objectUndo, type, submit, answer, ...host,
    server: () => server,
    setServer: (next: Details) => { server = next },
  }
}

const KITCHEN: Details = { scanId: 's1', filename: 's1.glb', revision: 3, name: 'Kitchen', notes: 'New tiles' }

// Photos the phone's upload page sent into Kitchen, stored under the room's name (src/ui/fp/upload-page.ts).
const ROOMS = [{ areaId: 'kitchen', name: 'Kitchen', kind: 'room' }] as PlaceArea[]
const SENT = { scanId: 's2', filename: 'sess-photo-20261228-072957-34473d49.glb', name: 'Kitchen', source: 'photo-ingest', areaId: 'kitchen' } as ScanManifest
const SENT_READ: Details = { scanId: 's2', filename: SENT.filename, revision: 0, name: 'Kitchen', notes: null }

test('Name and notes opens empty on a scan with no name of its own, and Done with it left empty sends only the notes', async () => {
  const sent = await scanForm(SENT_READ, [], { scans: [SENT], areas: ROOMS })
  assert.equal(sent.inputs.name.value, '', 'the room\'s name the phone sent with it is the room\'s')
  for (const [name, source] of [['sess-photo-20261228-072957-34473d49', 'photo-ingest'], ['room-scan-2026-12-28T07-29-20', undefined]] as const) {
    const stored = await scanForm({ ...SENT_READ, name }, [], { scans: [{ ...SENT, name, source }], areas: ROOMS })
    assert.equal(stored.inputs.name.value, '', name)
  }
  // Out of that room the name it was sent with is its own, as is one a person gave it.
  assert.equal((await scanForm(SENT_READ, [], { scans: [{ ...SENT, areaId: null }], areas: ROOMS })).inputs.name.value, 'Kitchen')
  const named = { ...SENT, name: 'Kitchen corner' }
  assert.equal((await scanForm({ ...SENT_READ, name: named.name }, [], { scans: [named], areas: ROOMS })).inputs.name.value, 'Kitchen corner')
  await sent.type('notes', 'By the window')
  await sent.submit()
  assert.deepEqual(sent.sent, [{ revision: 0, field: 'notes', value: 'By the window' }])
  assert.deepEqual([sent.server().name, sent.status.textContent, sent.form.isConnected], ['Kitchen', 'Saved.', false])
})

test('the room\'s name typed into an empty Name is saved as the scan\'s own, once', async () => {
  const sent = await scanForm(SENT_READ, [], { scans: [SENT], areas: ROOMS })
  await sent.type('name', 'Kitchen')
  assert.deepEqual(sent.sent, [{ revision: 0, field: 'name', value: 'Kitchen' }])
  assert.equal(sent.status.textContent, 'Saved.')
  // Done doesn't send it again before the editor has read the world back with the save in it.
  await sent.submit()
  assert.deepEqual([sent.sent.length, sent.inputs.name.value, sent.form.isConnected], [1, 'Kitchen', false])
  assert.equal(sent.objectUndo.newest()?.what, UNDO_COPY.scanName)
})

test('Undo of the first name saved for a scan puts back the name it was stored under as none of its own, Undo of a later one as it was', async () => {
  // The server says no name is saved for these photos, stored under the room's name.
  const sent = await scanForm({ ...SENT_READ, own: false }, [], { scans: [SENT], areas: ROOMS })
  await sent.type('name', 'Big kitchen')
  assert.equal(sent.objectUndo.newest()?.what, UNDO_COPY.scanName)
  await sent.objectUndo.newest()!.back!()
  assert.deepEqual(sent.putBacks.at(-1), ['home', 's2', 'name', 'Kitchen', 'Big kitchen', false])
  // Renamed again, the name it had was one a person saved. Undo puts it back as one, as it does notes.
  await sent.type('name', 'Kitchen corner')
  await sent.objectUndo.newest()!.back!()
  assert.deepEqual(sent.putBacks.at(-1), ['home', 's2', 'name', 'Big kitchen', 'Kitchen corner', true])
  await sent.type('notes', 'By the window')
  await sent.objectUndo.newest()!.back!()
  assert.deepEqual(sent.putBacks.at(-1), ['home', 's2', 'notes', '', 'By the window', true])
})

test('an open Name and notes shows an Undo of the first name as no name of its own: the box is empty again', async () => {
  const sent = await scanForm({ ...SENT_READ, own: false }, [], { scans: [SENT], areas: ROOMS })
  await sent.type('name', 'Big kitchen')
  assert.equal(sent.inputs.name.value, 'Big kitchen')
  // What putScanFieldBack hands the form open on the scan once the server took the Undo.
  sent.form.fire('scan-details', { detail: { ...SENT_READ, revision: 2, name: 'Kitchen', own: false } })
  assert.equal(sent.inputs.name.value, '')
  await sent.submit()
  assert.deepEqual([sent.sent.length, sent.form.isConnected], [1, false], 'Done sends no name over it')
})

test('Undo of a first name tells the server it is no name of its own only where the server says whether one is saved', async () => {
  let server: Details = { scanId: 's2', filename: SENT.filename, revision: 1, name: 'Big kitchen', notes: null, own: true }
  const saves: unknown[][] = []
  const putBack = run<(slug: string, scanId: string, field: 'name' | 'notes', value: string, saved: string | null, own?: boolean) => Promise<string | null>>(
    `${topLevel('async function putScanFieldBack')}\nreturn putScanFieldBack`, {
      fetchScanDetails: async () => server,
      saveScanField: async (_slug: string, _scanId: string, revision: number, field: string, value: string, notOwn?: boolean) => {
        saves.push([revision, field, value, notOwn])
        return { status: 'saved', details: { ...server, revision: revision + 1, name: value }, unchanged: false }
      },
      scanGeoEnv: () => ({}),
      ROOM_COPY,
      SETTING_CHANGED_SINCE,
      REFUSED_COPY,
      refusedForGood,
      document: { querySelectorAll: () => [] },
      CustomEvent: class {},
    })
  assert.equal(await putBack('home', 's2', 'name', 'Kitchen', 'Big kitchen', false), null)
  assert.deepEqual(saves.at(-1), [1, 'name', 'Kitchen', true])
  assert.equal(await putBack('home', 's2', 'name', 'Kitchen corner', 'Big kitchen', true), null)
  assert.deepEqual(saves.at(-1), [1, 'name', 'Kitchen corner', false])
  // A server older than `own` refuses one it doesn't know, so it gets the name alone.
  server = { ...server, own: undefined }
  assert.equal(await putBack('home', 's2', 'name', 'Kitchen', 'Big kitchen', false), null)
  assert.deepEqual(saves.at(-1), [1, 'name', 'Kitchen', false])

  // saveScanField sends it as the route takes it (server/world/scan_details.ts).
  const changes: unknown[] = []
  const saveField = run<(slug: string, scanId: string, revision: number, field: 'name' | 'notes', value: string, notOwn?: boolean) => Promise<unknown>>(
    `${topLevel('async function saveScanField')}\nreturn saveScanField`, {
      savingSetting: (send: () => Promise<unknown>) => send(),
      saveScanDetails: async (_slug: string, _scanId: string, _revision: number, change: unknown) => {
        changes.push(change)
        return { status: 'failed', reason: 'No connection.', offline: true }
      },
      scanGeoEnv: () => ({}),
      world: null,
    })
  await saveField('home', 's2', 2, 'name', 'Kitchen', true)
  await saveField('home', 's2', 2, 'name', 'Kitchen')
  await saveField('home', 's2', 2, 'notes', '')
  assert.deepEqual(changes, [{ name: 'Kitchen', own: false }, { name: 'Kitchen' }, { notes: null }])
})

test('a scan\'s name or notes that didn\'t reach the server wait for Try again, which sends them once more', async () => {
  const scan = await scanForm(KITCHEN, [{ status: 'failed', reason: 'No connection.', offline: true }])
  await scan.type('notes', 'Old tiles')
  assert.deepEqual([[...scan.unsavedSettings.keys()], scan.status.textContent, scan.count()], [['scan-notes:s1'], 'No connection.', 0])
  await scan.unsavedSettings.get('scan-notes:s1')!()
  await settled()
  assert.deepEqual([scan.unsavedSettings.size, scan.server().notes, scan.objectUndo.newest()?.what], [0, 'Old tiles', UNDO_COPY.scanNotes])
})

test('a scan\'s name the server refuses for good isn\'t sent again by Try again, and a new one replaces it', async () => {
  const scan = await scanForm(KITCHEN, [{ status: 'invalid', reasons: ['That name is too long.'] }])
  await scan.type('name', 'Pantry')
  assert.deepEqual([...scan.unsavedSettings], [['scan-name:s1', null]])
  await scan.type('name', 'Larder')
  assert.deepEqual([scan.unsavedSettings.size, scan.server().name], [0, 'Larder'])
})

test('a scan\'s words waiting for Use yours or Keep theirs are not saved until one is pressed', async () => {
  const scan = await scanForm(KITCHEN)
  // Somebody else changed the notes meanwhile.
  scan.setServer({ ...KITCHEN, revision: 4, notes: 'Their notes' })
  await scan.type('notes', 'My notes')
  assert.equal(scan.whose.hidden, false, 'the form asks whose stay')
  assert.equal(scan.inputs.notes.value, 'My notes', 'the words typed stay')
  // Counted while the form asks (unsavedSettingCount), not by Try again, which can't answer it.
  assert.equal(scan.unsavedSettings.size, 0)
  await scan.answer('theirs')
  assert.deepEqual([scan.whose.hidden, scan.inputs.notes.value, scan.server().notes], [true, 'Their notes', 'Their notes'])
})

test('the form saves nothing of a place no longer on screen for Try again', async () => {
  const scan = await scanForm(KITCHEN, [{ status: 'failed', reason: 'No connection.', offline: true }])
  scan.world.shareSlug = 'office'
  await scan.type('notes', 'Old tiles')
  assert.equal(scan.unsavedSettings.size, 0)
})

test('after a conflict, Done doesn\'t send the words that lost until Use yours is pressed', async () => {
  const scan = await scanForm(KITCHEN)
  scan.setServer({ ...KITCHEN, revision: 4, notes: 'Their notes' })
  await scan.type('notes', 'My notes')
  assert.deepEqual([scan.sent.length, scan.whose.hidden], [1, false])
  await scan.submit()
  assert.equal(scan.sent.length, 1, 'Done sends nothing over theirs')
  assert.deepEqual([scan.server().notes, scan.whose.hidden, scan.form.isConnected], ['Their notes', false, true])
  assert.equal(scan.status.textContent, 'Someone else changed the notes while this was open.')
  await scan.answer('mine')
  assert.deepEqual([scan.sent.at(-1), scan.server().notes], [{ revision: 4, field: 'notes', value: 'My notes' }, 'My notes'])
  await scan.submit()
  assert.equal(scan.form.isConnected, false, 'all saved, Done closes it')
})

test('after a conflict, something new typed is sent and answers the question, and Keep theirs sends nothing', async () => {
  const typedOver = await scanForm(KITCHEN)
  typedOver.setServer({ ...KITCHEN, revision: 4, name: 'Pantry' })
  await typedOver.type('name', 'Larder')
  assert.equal(typedOver.status.textContent, 'Someone else changed the name to "Pantry" while this was open.')
  await typedOver.type('name', 'Scullery')
  assert.deepEqual([typedOver.server().name, typedOver.whose.hidden], ['Scullery', true])

  const theirs = await scanForm(KITCHEN)
  theirs.setServer({ ...KITCHEN, revision: 4, notes: 'Their notes' })
  await theirs.type('notes', 'My notes')
  await theirs.answer('theirs')
  await theirs.submit()
  assert.deepEqual([theirs.sent.length, theirs.server().notes, theirs.form.isConnected], [1, 'Their notes', false])
})
