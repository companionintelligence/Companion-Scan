/**
 * Another editor's change to the open Place shows without a reload (CI-Engineering#700). The editor reads the Place again
 * when the server says on /events that it was saved (`place-changed`) or that one of its scans was filed in another room
 * (`scan-filed`). A scan filed in another Place is taken off. A type the editor doesn't know changes nothing, which is
 * what lets a server send new types to an editor built before them. The messages are written as they go on the wire, so
 * the same tests run against an editor built before these types show it ignores them.
 *
 * viewer.ts touches the DOM when it loads, so connectServerEvents is read from its source and run with stand-ins, as
 * editor_refusal_words.test.ts does. So are placeChanged and readPlaceHeard, which it calls for `place-changed`.
 *
 * Run: node --no-warnings --test tests/unit/node/editor_live_place_events.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { EVENT } from '../../../src/shared/events.ts'
import { unsavedChanges } from '../../../src/viewer/editor.ts'

const VIEWER = readFileSync(new URL('../../../src/viewer/viewer.ts', import.meta.url), 'utf8')

/** A top-level function of viewer.ts with its types stripped, from its `function` line to the brace at column 0. */
function viewerFunction(name: string): string {
  const from = VIEWER.search(new RegExp(`\\n(async )?function ${name}\\(`))
  assert.notEqual(from, -1, `viewer.ts declares ${name}`)
  return stripTypeScriptTypes(VIEWER.slice(from + 1, VIEWER.indexOf('\n}\n', from) + 3))
}

/** A socket that keeps its listeners, so a test can send it a message. */
class FakeSocket {
  static last: FakeSocket | null = null
  readonly listeners = new Map<string, Array<(event: { data?: unknown }) => void>>()
  readonly url: string
  constructor(url: string) {
    this.url = url
    FakeSocket.last = this
  }
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }
  message(body: Record<string, unknown>): void {
    for (const listener of this.listeners.get('message') ?? []) listener({ data: JSON.stringify(body) })
  }
}

interface Calls {
  refreshes: number
  reloads: number
}

/** What a test does to the editor besides sending it messages: a settings save of its own going out or answered, its Place drawn. */
interface Saves {
  out(): void
  answered(updatedAt: number): void
  /** The Place's first read lands (loadWorldProject), with the version it read. Only for an editor made `loading`. */
  drawn(updatedAt: number, scanIds: string[]): void
}

/**
 * The editor's event handler with the Place `proj-flat` open at version 5, holding the scan `scan-living`. `loading`: the
 * Place is not drawn yet (`world` null), as from the page's start until its first read lands.
 */
async function editor(loading = false): Promise<{ socket: FakeSocket; calls: Calls; saves: Saves }> {
  const calls: Calls = { refreshes: 0, reloads: 0 }
  const made = new Function(
    'WebSocket', 'signedWsUrl', 'EVENT', 'scheduleWorldRefresh', 'scheduleWorldReload', 'loading',
    `let activeProjectId = 'proj-flat'
    let currentProject = loading ? null : { projectId: 'proj-flat', updatedAt: 5 }
    let world = loading ? null : { worldId: 'world-project-proj-flat', scans: [{ scanId: 'scan-living' }] }
    let settingSaves = 0
    let placeHeard = null
    const filedWhileLoading = new Map()
    ${['placeChanged', 'readPlaceHeard', 'scanFiled', 'readEventsHeardWhileLoading', 'connectServerEvents'].map(viewerFunction).join('')}
    return {
      connectServerEvents,
      saves: {
        out: () => { settingSaves += 1 },
        // As savingSetting's finally does once sendPlace has shown the answer.
        answered: (updatedAt) => {
          currentProject = { ...currentProject, updatedAt }
          settingSaves -= 1
          if (settingSaves === 0) readPlaceHeard()
        },
        // As loadWorldProject does once the world and the Place it read are drawn.
        drawn: (updatedAt, scanIds) => {
          currentProject = { projectId: 'proj-flat', updatedAt }
          world = { worldId: 'world-project-proj-flat', scans: scanIds.map((scanId) => ({ scanId })) }
          readEventsHeardWhileLoading()
        },
      },
    }`,
  )(
    FakeSocket, async (path: string) => path, EVENT,
    () => { calls.refreshes += 1 },
    () => { calls.reloads += 1 },
    loading,
  ) as { connectServerEvents: () => Promise<void>; saves: Saves }
  await made.connectServerEvents()
  assert.ok(FakeSocket.last, 'the editor opens /events')
  return { socket: FakeSocket.last, calls, saves: made.saves }
}

/** Lets the promises a message started settle. */
const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

test('a newer version of the open Place is read again; the version shown, an older one and another Place are not', async () => {
  const { socket, calls } = await editor()
  socket.message({ type: 'place-changed', projectId: 'proj-flat', updatedAt: 6 })
  await settled()
  assert.deepEqual(calls, { refreshes: 1, reloads: 0 }, 'another editor\'s save is read')
  socket.message({ type: 'place-changed', projectId: 'proj-flat', updatedAt: 5 })
  socket.message({ type: 'place-changed', projectId: 'proj-flat', updatedAt: 4 })
  socket.message({ type: 'place-changed', projectId: 'proj-office', updatedAt: 9 })
  await settled()
  assert.deepEqual(calls, { refreshes: 1, reloads: 0 })
})

test('the event of the editor\'s own save, which comes before its answer, is not read again', async () => {
  const { socket, calls, saves } = await editor()
  saves.out()
  socket.message({ type: 'place-changed', projectId: 'proj-flat', updatedAt: 6 })
  await settled()
  assert.deepEqual(calls, { refreshes: 0, reloads: 0 }, 'nothing is read while the save is out')
  saves.answered(6)
  assert.deepEqual(calls, { refreshes: 0, reloads: 0 }, 'the answer showed this version')
})

test('another editor\'s save heard while the editor\'s own is out is read once that is answered', async () => {
  const { socket, calls, saves } = await editor()
  saves.out()
  socket.message({ type: 'place-changed', projectId: 'proj-flat', updatedAt: 6 })
  socket.message({ type: 'place-changed', projectId: 'proj-flat', updatedAt: 7 })
  await settled()
  assert.deepEqual(calls, { refreshes: 0, reloads: 0 })
  saves.answered(6)
  assert.deepEqual(calls, { refreshes: 1, reloads: 0 }, 'version 7 came after the one the save made')
})

test('a scan filed in another room of the open Place is read again with it; one filed in another Place is taken off', async () => {
  const { socket, calls } = await editor()
  socket.message({ type: 'scan-filed', scanId: 'scan-living', scanIds: ['scan-living'], projectId: 'proj-flat' })
  await settled()
  assert.deepEqual(calls, { refreshes: 1, reloads: 0 }, 'moved between this Place\'s rooms, or filed in it from elsewhere')
  socket.message({ type: 'scan-filed', scanId: 'scan-living', scanIds: ['scan-living'], projectId: 'proj-office' })
  await settled()
  assert.deepEqual(calls, { refreshes: 1, reloads: 1 }, 'it left this Place: the Place is opened again without it')
  // A move named by the capture session: the scans it moved are named by their own ids.
  socket.message({ type: 'scan-filed', scanId: 'session-living', scanIds: ['scan-living'], projectId: 'proj-office' })
  await settled()
  assert.deepEqual(calls, { refreshes: 1, reloads: 2 }, 'a move named by its session takes the scan off too')
  // A scan this Place doesn't hold, filed between two other Places.
  socket.message({ type: 'scan-filed', scanId: 'scan-attic', scanIds: ['scan-attic'], projectId: 'proj-office' })
  await settled()
  assert.deepEqual(calls, { refreshes: 1, reloads: 2 })
})

test('a save or a move heard while the Place is still loading is looked at once it is drawn', async () => {
  const { socket, calls, saves } = await editor(true)
  socket.message({ type: 'place-changed', projectId: 'proj-flat', updatedAt: 6 })
  socket.message({ type: 'scan-filed', scanId: 'scan-living', scanIds: ['scan-living'], projectId: 'proj-office' })
  await settled()
  assert.deepEqual(calls, { refreshes: 0, reloads: 0 }, 'nothing is drawn yet to read again')
  // The read left before both: it has version 5 and the scan that has gone since.
  saves.drawn(5, ['scan-living'])
  assert.deepEqual(calls, { refreshes: 1, reloads: 1 })
})

test('a save heard while the Place is loading is not read again when the read already has it', async () => {
  const { socket, calls, saves } = await editor(true)
  socket.message({ type: 'place-changed', projectId: 'proj-flat', updatedAt: 6 })
  socket.message({ type: 'scan-filed', scanId: 'scan-living', scanIds: ['scan-living'], projectId: 'proj-office' })
  await settled()
  saves.drawn(6, [])
  assert.deepEqual(calls, { refreshes: 0, reloads: 0 })
})

test('an event type the editor does not know changes nothing', async () => {
  const { socket, calls } = await editor()
  socket.message({ type: 'something-added-later', projectId: 'proj-flat', scanId: 'scan-living', scanIds: ['scan-living'] })
  await settled()
  assert.deepEqual(calls, { refreshes: 0, reloads: 0 })
})

/** Run the real reload timer one tick at a time, including the editor's save and draft checks. */
function reloadEditor() {
  const timers: Array<() => void> = []
  const state = {
    reloads: 0, draft: false, moved: false, focused: false, settings: 0, unreadable: 0,
    editSaves: { inFlight: false, pendingCount: 0, refusedCount: 0 },
    moveMode: { active: false }, roomView: { isMoving: false, isPlacing: false },
  }
  const editor = new Function('state', 'setTimeout', 'unsavedChanges', `
    let worldReloadTimer = null, worldReloadGen = -1, worldGen = 1
    let doing = null, settingSaves = 0, objectUndoBusy = false, movesSaving = 0
    const { moveMode, roomView, editSaves } = state
    editSaves.has = () => false
    editSaves.hasDraft = () => state.draft
    const stitch = { unsaved: () => state.moved ? [{ uuid: 'chair' }] : [] }
    const unsavedSettingCount = () => state.settings
    const unreadableCount = () => state.unreadable
    const document = { activeElement: { closest: () => state.focused } }
    const loadWorldProject = () => { state.reloads++ }
    ${['undoWaits', 'unsavedChangeCount', 'scheduleWorldReload'].map(viewerFunction).join('')}
    return { scheduleWorldReload, switchPlace: () => { worldGen++ } }
  `)(state, (callback: () => void) => timers.push(callback), unsavedChanges) as {
    scheduleWorldReload(): void; switchPlace(): void
  }
  function tick(): void {
    assert.equal(timers.length, 1, 'the move events share one pending reload')
    timers.shift()!()
  }
  return { ...editor, state, tick, timers }
}

test('a scan leaving waits for typing, drafts and saves, even when work starts after the event', () => {
  const { scheduleWorldReload, state, tick, timers } = reloadEditor()
  scheduleWorldReload()
  state.focused = true
  tick()
  state.focused = false
  state.unreadable = 1
  tick()
  state.unreadable = 0
  state.draft = true
  scheduleWorldReload()
  tick()
  state.draft = false
  state.editSaves.inFlight = true
  tick()
  state.editSaves.inFlight = false
  state.editSaves.pendingCount = state.editSaves.refusedCount = 1
  tick()
  state.editSaves.pendingCount = state.editSaves.refusedCount = 0
  assert.equal(state.reloads, 0)
  tick()
  assert.equal(state.reloads, 1, 'the retry succeeded, so the Place can open again')
  assert.equal(timers.length, 0)
})

test('a scan leaving waits for an active move and for the unsaved move left behind until discarded', () => {
  const { scheduleWorldReload, state, tick } = reloadEditor()
  scheduleWorldReload()
  state.moveMode.active = true
  tick()
  state.moveMode.active = false
  state.roomView.isMoving = true
  tick()
  state.roomView.isMoving = false
  state.roomView.isPlacing = true
  tick()
  state.roomView.isPlacing = false
  state.moved = true
  tick()
  assert.equal(state.reloads, 0)
  state.moved = false
  tick()
  assert.equal(state.reloads, 1)
})

test('a deferred reload cannot reopen a different Place or swallow its own scan move', () => {
  const { scheduleWorldReload, state, switchPlace, tick, timers } = reloadEditor()
  state.settings = 1
  scheduleWorldReload()
  tick()
  state.settings = 0
  switchPlace()
  tick()
  assert.equal(state.reloads, 0)
  assert.equal(timers.length, 0)
  scheduleWorldReload()
  switchPlace()
  scheduleWorldReload()
  tick()
  assert.equal(state.reloads, 1)
})
