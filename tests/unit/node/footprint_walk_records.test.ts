/**
 * When the phone's own record of a walk goes (src/capture/walk-records.ts; wave 29's 0009): once the server holds every
 * finished save of it, or the person deleted the scan and never while anything in it was not sent.
 *
 * The browser half, with the real stores, is in tests/mock-footprint-finish.spec.ts.
 *
 * Run: npm run test:footprint
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { forgetWalks, type WalkRecords } from '../../../src/capture/walk-records.ts'
import type { FinishedWalk, ScanOutboxRecord, ScanOutboxState } from '../../../src/capture/scan-outbox.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8')

let rowCount = 0

function row(state: ScanOutboxState, walk?: FinishedWalk, autoSaved = false): ScanOutboxRecord {
  rowCount += 1
  return {
    localId: `scan-${rowCount}`,
    filename: 'room-scan.glb',
    createdAt: rowCount,
    updatedAt: rowCount,
    sizeBytes: 16,
    objectIds: [],
    scanKey: 'entry-1',
    autoSaved,
    ...(walk ? { walk } : {}),
    uploadKey: `no-session:scan-${rowCount}`,
    state,
    attempts: 0,
    nextAttemptAt: 0,
    reason: null,
    serverFilename: state === 'synced' ? 'server.glb' : null,
    syncedAt: state === 'synced' ? rowCount : null,
  }
}

const walk = (sessionId: string, arRunId = 'run-1'): FinishedWalk => ({ sessionId, arRunId })

/** The phone's records: each one's things and photos by the AR run that made them (undefined: a build that marked none). */
function phone(records: Record<string, { things?: Array<string | undefined>, photos?: Array<string | undefined> }>, live = 'live') {
  const kept = new Map(Object.entries(records))
  const refuse = new Set<string>()
  const store: WalkRecords = {
    sessionId: live,
    captures: new Map([...kept].flatMap(([sessionId, record]) =>
      (record.photos ?? []).map((arRunId, at) => [`${sessionId}-${at}`, { sessionId, arRunId }] as const))),
    allSessions: async () => [...kept.keys()].map((sessionId) => ({ sessionId })),
    readSession: async (sessionId) => {
      const record = kept.get(sessionId)
      return record ? new Map((record.things ?? []).map((arRunId, at) => [`thing-${at}`, { arRunId }])) : null
    },
    deleteSession: async (sessionId) => {
      if (refuse.has(sessionId)) throw new Error('the database is closing')
      return kept.delete(sessionId)
    },
  }
  return { store, refuse, left: () => [...kept.keys()] }
}

test('a walk the server has goes, with its things and photos; a walk not sent yet stays', async () => {
  const { store, left } = phone({
    sent: { things: ['run-1', 'run-1'], photos: ['run-1'] },
    waiting: { things: ['run-2'] },
    refused: { things: ['run-3'] },
    sending: { things: ['run-4'] },
    offline: { things: ['run-5'] },
  })
  const gone = await forgetWalks([
    row('synced', walk('sent')),
    row('queued', walk('waiting', 'run-2')),
    row('failed', walk('refused', 'run-3')),
    row('uploading', walk('sending', 'run-4')),
    row('local', walk('offline', 'run-5')),
  ], store)
  assert.deepEqual(gone, ['sent'])
  assert.deepEqual(left(), ['waiting', 'refused', 'sending', 'offline'])
})

test('a walk no finished save names stays: only autosaved, saved by an older build, or never saved', async () => {
  const { store, left } = phone({ autosaved: { things: ['run-1'] }, older: { things: ['run-1'] }, never: { things: ['run-1'] } })
  assert.deepEqual(await forgetWalks([row('synced', undefined, true), row('synced')], store), [])
  assert.deepEqual(left(), ['autosaved', 'older', 'never'])
})

test('the record the page is writing to stays, though an earlier save of it was sent', async () => {
  const { store, left } = phone({ resumed: { things: ['run-1'] } }, 'resumed')
  assert.deepEqual(await forgetWalks([row('synced', walk('resumed'))], store), [])
  assert.deepEqual(left(), ['resumed'])
})

test('things or photos of a run no finished save carries keep the record and a build that marked no runs does too', async () => {
  const { store, left } = phone({
    things: { things: ['run-cut-short', 'run-2'] },
    photos: { things: ['run-2'], photos: ['run-cut-short'] },
    unmarked: { things: [undefined, 'run-2'] },
  })
  assert.deepEqual(await forgetWalks(['things', 'photos', 'unmarked'].map((id) => row('synced', walk(id, 'run-2'))), store), [])
  assert.deepEqual(left(), ['things', 'photos', 'unmarked'])
})

test('a record two saves share goes only when the server has both', async () => {
  const { store, left } = phone({ shared: { things: ['run-1', 'run-2'] } })
  const first = row('synced', walk('shared', 'run-1'))
  assert.deepEqual(await forgetWalks([first, row('queued', walk('shared', 'run-2'))], store), [])
  assert.deepEqual(left(), ['shared'])
  assert.deepEqual(await forgetWalks([first, row('synced', walk('shared', 'run-2'))], store), ['shared'])
})

test('a walk with nothing found in it goes too', async () => {
  const { store, left } = phone({ empty: {} })
  assert.deepEqual(await forgetWalks([row('synced', walk('empty'))], store), ['empty'])
  assert.deepEqual(left(), [])
})

test('Delete on Scans on this phone takes the walk\'s record with it, the page\'s own only once the walk is over', async () => {
  const deleted = row('failed', walk('refused'))
  const other = phone({ refused: { things: ['run-1'] }, waiting: { things: ['run-2'] } })
  assert.deepEqual(await forgetWalks([row('queued', walk('waiting', 'run-2'))], other.store, { deleted }), ['refused'])
  assert.deepEqual(other.left(), ['waiting'])

  const live = phone({ refused: { things: ['run-1'] } }, 'refused')
  assert.deepEqual(await forgetWalks([], live.store, { deleted }), [])
  assert.deepEqual(await forgetWalks([], live.store, { deleted, walkEnded: true }), ['refused'])
})

test('a deleted scan leaves the record while another save of the same walk waits', async () => {
  const { store, left } = phone({ shared: { things: ['run-1'] } })
  assert.deepEqual(await forgetWalks([row('queued', walk('shared'))], store, { deleted: row('failed', walk('shared')) }), [])
  assert.deepEqual(left(), ['shared'])
})

test('several scans deleted at once take a record they share', async () => {
  const { store, left } = phone({ shared: { things: ['run-1', 'run-2'] }, other: { things: ['run-1'] } })
  const deleted = [row('queued', walk('shared', 'run-1')), row('failed', walk('shared', 'run-2'))]
  assert.deepEqual(await forgetWalks([row('queued', walk('other'))], store, { deleted }), ['shared'])
  assert.deepEqual(left(), ['other'])
})

test('one record that can\'t be deleted stays and the others still go', async () => {
  const { store, refuse, left } = phone({ stuck: { things: ['run-1'] }, sent: { things: ['run-1'] } })
  refuse.add('stuck')
  assert.deepEqual(await forgetWalks([row('synced', walk('stuck')), row('synced', walk('sent'))], store), ['sent'])
  assert.deepEqual(left(), ['stuck'])
})

test('only the save that ends a walk marks its row and the scanner clears after a resume, a send and a Delete', () => {
  const main = read('src/main.ts')
  assert.equal((main.match(/walk: \{ sessionId: store\.sessionId, arRunId: store\.arRunId \}/g) ?? []).length, 1)
  assert.match(main, /walk: \{ sessionId: store\.sessionId, arRunId: store\.arRunId \} \} : \{\}\) \},\n\s*\{ download: false, upload: !noServer, filenamePrefix: noServer \? keptModelPrefix\(partial\) : 'room-scan', autoSaved: false, hold \}/)
  const resumed = main.indexOf('await store.resumeLatestSession(')
  const cleared = main.indexOf('clearWalks = async (options) =>')
  assert.ok(resumed > 0 && cleared > resumed, 'the walk being gone on with is known before anything goes')
  assert.match(main, /announceScanUploaded\(filename, objectIds\)\n\s*if \(sync\) showToast\(document, syncNews\(sync\)\)\n\s*void clearWalks\(\)/)
  assert.match(main, /clearWalks\(\{ deleted: row, walkEnded: closed !== undefined \}\)/)
})

test('both ways to delete what this phone sent take the scans it has not sent, with their records', () => {
  const main = read('src/main.ts')
  const drop = main.slice(main.indexOf('async function dropUnsentScans('), main.indexOf('\n}\n', main.indexOf('async function dropScansHere(')))
  assert.match(drop, /deletedWalks\?\.postMessage\(sessionIds\)\n\s*return dropScansHere\(sessionIds\)/, 'the tab that keeps the scans is told too')
  assert.match(drop, /scanOutbox\?\.discardSessions\(sessionIds\)/)
  assert.match(drop, /clearWalks\(\{ deleted: dropped \}\)/)
  const settings = main.slice(main.indexOf('openSettingsScreen({'), main.indexOf('\n  })\n', main.indexOf('openSettingsScreen({')))
  assert.match(settings, /\n    dropScans: dropUnsentScans,\n/, 'Settings on Home, where no scanner has mounted')
  const mount = main.slice(main.indexOf('mountKeyframeFrames({'), main.indexOf('\n  })\n', main.indexOf('mountKeyframeFrames({')))
  assert.match(mount, /store\.forgetServerSessions\(sessionIds\)\n\s*return dropUnsentScans\(sessionIds\)/, 'during a walk, which goes on and can be saved')
})
