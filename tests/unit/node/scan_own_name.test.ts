/**
 * A scan with a name a person gave it goes by that name everywhere it is named: the editor's Scans row (scanRowWords), the
 * title of its page and Delete scan's question (scanTitle in viewer.ts) and the phone's room page. A walk's file name
 * ("room-scan-2026-12-16T08-44-33") is not a name of its own, nor the session id a scan sent with no name is named by:
 * those scans go by when they were made.
 *
 * viewer.ts runs its DOM code when imported, so node cannot load it. scanTitle is taken from the source and run with what
 * it calls, as picked_panel_wiring.test.ts does.
 *
 * Run: node --no-warnings --test tests/unit/node/scan_own_name.test.ts
 */
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import * as roomModels from '../../../src/project/room-model.ts'
import { readServerStages } from '../../../src/shared/server-capabilities.ts'
import { createBackStack } from '../../../src/ui/fp/back-stack.ts'
import { scanWhen } from '../../../src/ui/fp/room-copy.ts'
import { openRoomPage, type RoomPageHandlers, type RoomPageView } from '../../../src/ui/fp/room-page.ts'
import { scanRowWords } from '../../../src/viewer/picked-panel-model.ts'
import type { Project, ScanManifest, WorldProject } from '../../../src/world/types.ts'
import { asDocument, FakeDocument, FakeHistory } from '../../support/fake-dom.ts'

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

const scanTitle = new Function('ownScanName', 'scanWhen', 'Date', `${viewerFunction('scanTitle')}\nreturn scanTitle`)(
  (roomModels as Record<string, unknown>)['ownScanName'], scanWhen, { parse: Date.parse, now: () => NOW },
) as (scan: Partial<ScanManifest>) => string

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

const PLACE = {
  projectId: 'home', name: 'Test flat', floors: [], createdAt: 1, updatedAt: 1,
  areas: [{ areaId: 'living', name: 'Living room', kind: 'room' }],
} as unknown as Project

function roomOf(scans: ScanManifest[]) {
  const world = { worldId: 'w', projectId: 'home', scans, things: [], jobs: [], editPatches: [], comments: [] } as unknown as WorldProject
  return roomModels.roomModel({ place: PLACE, world, roomId: 'living', inventory: [], stages: readServerStages({ pipelines: [] }) })!
}

const opened: Array<{ close(): void }> = []
afterEach(() => { for (const page of opened.splice(0)) page.close() })

async function scanRows(scans: ScanManifest[]): Promise<Array<{ title: string, line: string }>> {
  const fakeDoc = new FakeDocument()
  const handlers = new Proxy({} as RoomPageHandlers, { get: (target, key) => key in target ? target[key as keyof RoomPageHandlers] : async () => null })
  const view: RoomPageView = { placeName: 'Test flat', serverName: '127.0.0.1', offline: false, thingsLoading: false, canEdit: true, photosOn: false, now: NOW, model: roomOf(scans) }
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
