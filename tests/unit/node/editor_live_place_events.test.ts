/**
 * Another editor's change to the open Place shows without a reload (CI-Engineering#700). The editor reads the Place again
 * when the server says on /events that it was saved (`place-changed`) or that one of its scans was filed in another room
 * (`scan-filed`). A scan filed in another Place is taken off. A type the editor doesn't know changes nothing, which is
 * what lets a server send new types to an editor built before them. The messages are written as they go on the wire, so
 * the same tests run against an editor built before these types show it ignores them.
 *
 * viewer.ts touches the DOM when it loads, so connectServerEvents is read from its source and run with stand-ins, as
 * editor_refusal_words.test.ts does.
 *
 * Run: node --no-warnings --test tests/unit/node/editor_live_place_events.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { EVENT } from '../../../src/shared/events.ts'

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
  labels: number
}

/** The editor's event handler with the Place `proj-flat` open at version 5, holding the scan `scan-living`. */
async function editor(): Promise<{ socket: FakeSocket; calls: Calls }> {
  const calls: Calls = { refreshes: 0, reloads: 0, labels: 0 }
  const connect = new Function(
    'WebSocket', 'signedWsUrl', 'EVENT', 'scheduleWorldRefresh', 'refreshWorldScans', 'drawHomeLabels', 'loadWorldProject',
    `let activeProjectId = 'proj-flat'
    let currentProject = { projectId: 'proj-flat', updatedAt: 5 }
    let world = { worldId: 'world-project-proj-flat', scans: [{ scanId: 'scan-living' }] }
    ${viewerFunction('connectServerEvents')}return connectServerEvents`,
  )(
    FakeSocket, async (path: string) => path, EVENT,
    () => { calls.refreshes += 1 },
    async () => { calls.refreshes += 1 },
    () => { calls.labels += 1 },
    async () => { calls.reloads += 1 },
  ) as () => Promise<void>
  await connect()
  assert.ok(FakeSocket.last, 'the editor opens /events')
  return { socket: FakeSocket.last, calls }
}

/** Lets the promises a message started settle. */
const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

test('a newer version of the open Place is read again; the version shown and another Place are not', async () => {
  const { socket, calls } = await editor()
  socket.message({ type: 'place-changed', projectId: 'proj-flat', updatedAt: 6 })
  await settled()
  assert.deepEqual(calls, { refreshes: 1, reloads: 0, labels: 0 }, 'another editor\'s save is read')
  // The editor's own save: its answer showed this version already.
  socket.message({ type: 'place-changed', projectId: 'proj-flat', updatedAt: 5 })
  socket.message({ type: 'place-changed', projectId: 'proj-office', updatedAt: 9 })
  await settled()
  assert.deepEqual(calls, { refreshes: 1, reloads: 0, labels: 0 })
})

test('a scan filed in another room of the open Place is read again with the rooms\' names; one filed in another Place is taken off', async () => {
  const { socket, calls } = await editor()
  socket.message({ type: 'scan-filed', scanId: 'scan-living', projectId: 'proj-flat' })
  await settled()
  assert.deepEqual(calls, { refreshes: 1, reloads: 0, labels: 1 }, 'moved between this Place\'s rooms, or filed in it from elsewhere')
  socket.message({ type: 'scan-filed', scanId: 'scan-living', projectId: 'proj-office' })
  await settled()
  assert.deepEqual(calls, { refreshes: 1, reloads: 1, labels: 1 }, 'it left this Place: the Place is opened again without it')
  // A scan this Place doesn't hold, filed between two other Places.
  socket.message({ type: 'scan-filed', scanId: 'scan-attic', projectId: 'proj-office' })
  await settled()
  assert.deepEqual(calls, { refreshes: 1, reloads: 1, labels: 1 })
})

test('an event type the editor does not know changes nothing and throws nothing', async () => {
  const { socket, calls } = await editor()
  assert.doesNotThrow(() => socket.message({ type: 'something-added-later', projectId: 'proj-flat', scanId: 'scan-living' }))
  await settled()
  assert.deepEqual(calls, { refreshes: 0, reloads: 0, labels: 0 })
})
