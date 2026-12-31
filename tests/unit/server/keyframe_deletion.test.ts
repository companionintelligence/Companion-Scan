/**
 * Deleting a scan's camera frames (server/session_deletion.ts), against real temporary directories.
 *
 * `DELETE /scans/:filename` used to leave `scans/sessions/<id>/` behind: the keyframe photographs of a room,
 * their poses and every file a job wrote beside them. These tests hold the rules that fix it: which sessions a
 * scan owns (its sidecar's, and every session finalized against it), that a session another scan still names
 * is kept, that only a real directory directly under the sessions folder is ever removed, that a failure
 * reports itself and leaves the scan's link readable, and that doing it twice is a success. And that a job reading a
 * session's frames does not keep them (C-01): it is asked to stop, and the frames go once it has ended, or the deletion is
 * kept for later (202) with the session held as being deleted until it has run.
 *
 * tests/unit/server/keyframe_routes.test.ts runs the same rules through the real server's routes.
 */
import { assert, assertEquals, assertFalse, assertRejects } from './assert.ts'
import { loadSessionIndex } from '../../../server/scan_index.ts'
import {
  collectScanSessionLinks,
  deleteAllSessions,
  deleteScanSessions,
  deleteSessionDirectories,
  deleteSessionWithScans,
  deleteStreamedSession,
  directoryBytes,
  planScanSessionDeletion,
  removeSessionDirectory,
  releaseSessionDeletion,
  PART_WRITE_QUIET_MS,
  scansMadeFromSession,
  scanSessionsToDelete,
  type SessionDeleteReply,
  type SessionDeletionJobs,
  sessionIdsLinkedToScan,
  UNPUBLISHED_UPLOAD_MAX_AGE_MS,
} from '../../../server/session_deletion.ts'
import { deleteScan, releaseScanDeletion, type ScanDeletionDeps } from '../../../server/scan_deletion.ts'
import { jobIsForSessionBeingDeleted, sessionIsBeingDeleted } from '../../../server/scan_job_guard.ts'
import { queueKeyframeWrite } from '../../../server/wp-a-keyframes.ts'
import {
  caseFolderParents,
  holdSessionFrames,
  removeSessionCaseCopies,
  writeCaseSource,
} from '../../../server/physag3d/asset_files.ts'
import { cannotRemoveFromReadOnlyFolder } from './read_only_folders.ts'
import * as fs from 'node:fs/promises'
import { makeTempDir } from '../../../server/fs_util.ts'
import { test } from 'node:test'

/** Root can remove from a read-only folder, so a test that makes its failure that way is ignored there, not passed. */
const CAN_MAKE_A_PERMISSION_FAILURE = await cannotRemoveFromReadOnlyFolder()

interface Tree {
  root: string
  scans: string
  sessions: string
}

const S1 = 'sess-11111111-1111-4111-8111-111111111111'
const S2 = 'sess-22222222-2222-4222-8222-222222222222'
const S3 = 'sess-33333333-3333-4333-8333-333333333333'
const S4 = 'sess-44444444-4444-4444-8444-444444444444'

async function withTree(run: (tree: Tree) => Promise<void>): Promise<void> {
  const root = await makeTempDir({ prefix: 'keyframe-deletion-' })
  const scans = `${root}/scans`
  const sessions = `${scans}/sessions`
  await fs.mkdir(sessions, { recursive: true })
  try {
    await run({ root, scans, sessions })
  } finally {
    // A test that made a directory read-only must not leave the temp folder behind.
    await restoreWritable(root)
    await fs.rm(root, { recursive: true }).catch(() => undefined)
  }
}

async function restoreWritable(dir: string): Promise<void> {
  try {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`
      if (entry.isDirectory()) {
        await fs.chmod(path, 0o755).catch(() => undefined)
        await restoreWritable(path)
      }
    }
  } catch { /* gone */ }
}

interface SessionSpec {
  glbFilename?: string | null
  source?: string
  captureKind?: string
  frames?: number
  /** The scan the stream last exported before this session opened, which this session follows. */
  followsGlbFilename?: string
  /** Extra files, by path under the session, as a job would leave them. */
  extra?: Record<string, string>
  /** The account that made it, as a signed-in POST /sessions records it (server/scan_owner.ts). */
  owner?: { sub: string; email: string }
}

/** A session directory as the server writes one: a record, a frame log and the frames. */
async function makeSession(sessions: string, id: string, spec: SessionSpec = {}): Promise<string> {
  const dir = `${sessions}/${id}`
  await fs.mkdir(dir, { recursive: true })
  const frames = spec.frames ?? 3
  const lines: string[] = []
  for (let i = 0; i < frames; i++) {
    const name = `kf-${String(i).padStart(5, '0')}.jpg`
    await fs.writeFile(`${dir}/${name}`, new Uint8Array(1000 + i))
    lines.push(JSON.stringify({ index: i, file: name, bytes: 1000 + i }))
  }
  await fs.writeFile(`${dir}/keyframes.jsonl`, lines.join('\n') + '\n')
  const record: Record<string, unknown> = { sessionId: id, startedAt: '2026-11-01T10:00:00.000Z', keyframeCount: frames }
  if (spec.glbFilename !== undefined) {
    record['finalizedAt'] = '2026-11-01T10:05:00.000Z'
    record['glbFilename'] = spec.glbFilename
  }
  if (spec.source) record['source'] = spec.source
  if (spec.captureKind) record['captureKind'] = spec.captureKind
  if (spec.followsGlbFilename) record['followsGlbFilename'] = spec.followsGlbFilename
  if (spec.owner) record['owner'] = spec.owner
  await fs.writeFile(`${dir}/session.json`, JSON.stringify(record, null, 2))
  for (const [path, text] of Object.entries(spec.extra ?? {})) {
    await fs.mkdir(`${dir}/${path.split('/').slice(0, -1).join('/')}`.replace(/\/$/, ''), { recursive: true })
    await fs.writeFile(`${dir}/${path}`, text)
  }
  return dir
}

/** A scan as an upload stores it: the GLB and its sidecar. */
async function makeScan(scans: string, filename: string, meta: Record<string, unknown> = {}): Promise<void> {
  await fs.writeFile(`${scans}/${filename}`, new Uint8Array(64))
  await fs.writeFile(`${scans}/${filename.replace(/\.glb$/, '.json')}`, JSON.stringify(meta))
}

async function exists(path: string): Promise<boolean> {
  try {
    await fs.lstat(path)
    return true
  } catch {
    return false
  }
}

// ── Which sessions a scan owns ──────────────────────────────────────────────────

test('a scan owns the session its sidecar names and every session finalized against it', async () => {
  await withTree(async ({ sessions }) => {
    await makeSession(sessions, S1, { glbFilename: '100_room.glb' })
    await makeSession(sessions, S2, { glbFilename: '100_room.glb' })
    await makeSession(sessions, S3, { glbFilename: '200_other.glb' })
    await makeSession(sessions, S4)
    const index = await loadSessionIndex(sessions)

    const owned = sessionIdsLinkedToScan(index, '100_room.glb', { sessionId: S4 })
    assertEquals([...owned].sort(), [S1, S2, S4].sort(), 'the sidecar link and both glbFilename links, not the other scan\'s')
    assertEquals(sessionIdsLinkedToScan(index, '100_room.glb', {}).sort(), [S1, S2], 'a sidecar that is gone still leaves the finalize links')
    assertEquals(sessionIdsLinkedToScan(index, '300_none.glb', {}), [])
  })
})

test('a scan that records its account links no session another account made', async () => {
  await withTree(async ({ sessions }) => {
    const a = { sub: 'portal-a', email: 'a@example.com' }
    const b = { sub: 'portal-b', email: 'b@example.com' }
    await makeSession(sessions, S1, { owner: a })
    await makeSession(sessions, S2, { owner: a, glbFilename: '100_room.glb' })
    await makeSession(sessions, S3, { owner: b, followsGlbFilename: '100_room.glb' })
    await makeSession(sessions, S4)
    const index = await loadSessionIndex(sessions)
    // B's upload naming A's walk, a walk of A's finalized against it, a walk of B's that follows it, a walk with no owner.
    assertEquals(sessionIdsLinkedToScan(index, '100_room.glb', { sessionId: S1, owner: b }).sort(), [S3], 'only B\'s own walk')
    assertEquals(sessionIdsLinkedToScan(index, '100_room.glb', { sessionId: S4, owner: b }).sort(), [S3, S4].sort(), 'and one no account made')
    assertEquals(sessionIdsLinkedToScan(index, '100_room.glb', { sessionId: S1, owner: a }).sort(), [S1, S2].sort(), 'A\'s scan, A\'s walks')
    // A scan whose sidecar records no account (a walk's model) is the account's of the walk it was made from: A's walk S1
    // and A's S2, not B's S3 that follows it.
    assertEquals(sessionIdsLinkedToScan(index, '100_room.glb', { sessionId: S1 }).sort(), [S1, S2].sort(), 'a walk\'s model')
    // One no account is found for, as made before accounts were recorded: only the walks that record none either.
    assertEquals(sessionIdsLinkedToScan(index, '100_room.glb', { sessionId: S4 }), [S4], 'a scan from before accounts')
  })
})

test('a walk\'s model with no sidecar of its own is the account\'s of the walk finalized naming it', async () => {
  await withTree(async ({ sessions }) => {
    const a = { sub: 'portal-a', email: 'a@example.com' }
    const b = { sub: 'portal-b', email: 'b@example.com' }
    await makeSession(sessions, S2, { owner: a, glbFilename: '100_room.glb' })
    await makeSession(sessions, S3, { owner: b, followsGlbFilename: '100_room.glb' })
    await makeSession(sessions, S4, { followsGlbFilename: '100_room.glb' })
    const index = await loadSessionIndex(sessions)
    assertEquals(sessionIdsLinkedToScan(index, '100_room.glb', {}).sort(), [S2, S4].sort())
  })
})

test('an id that is not a server session id is never a link', async () => {
  await withTree(async ({ sessions }) => {
    const index = await loadSessionIndex(sessions)
    for (const id of ['local-1234', 'session-1787174216556', '../../etc', 'sess-', 'sess-A', '', 42, null]) {
      assertEquals(sessionIdsLinkedToScan(index, 'a.glb', { sessionId: id }), [], `${String(id)} is not a session`)
    }
  })
})

test('a scan made from an upload owns the session its synthetic filename names', async () => {
  await withTree(async ({ sessions }) => {
    await makeSession(sessions, S1, { source: 'photo-ingest' })
    const index = await loadSessionIndex(sessions)
    assertEquals(sessionIdsLinkedToScan(index, `${S1}.glb`, {}), [S1])
  })
})

test('collectScanSessionLinks reads every GLB scan and every upload scan, and nothing under sessions/', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeSession(sessions, S1, { glbFilename: '100_a.glb' })
    await makeSession(sessions, S2, { source: 'video-ingest' })
    await makeScan(scans, '100_a.glb', { sessionId: S1 })
    await makeScan(scans, '200_b.glb', {})
    // A derived file is not a scan; an upload scan has a sidecar and no GLB.
    await fs.writeFile(`${scans}/100_a.opt.glb`, new Uint8Array(8))
    await fs.writeFile(`${scans}/${S2}.json`, JSON.stringify({ sessionId: S2, source: 'video-ingest' }))
    const links = await collectScanSessionLinks(scans, await loadSessionIndex(sessions))
    assertEquals([...links.keys()].sort(), ['100_a.glb', '200_b.glb', `${S2}.glb`].sort())
    assertEquals(links.get('100_a.glb'), [S1])
    assertEquals(links.get('200_b.glb'), [])
    assertEquals(links.get(`${S2}.glb`), [S2])
  })
})

test('a scan stored under a layer-like name is still a scan to session deletion; a layer beside its scan is not', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeSession(sessions, S1, { glbFilename: '100_old.splat.glb' })
    await makeSession(sessions, S2, { glbFilename: '200_room.glb' })
    // An upload called room.splat.glb, stored under that name before uploads were renamed: no 100_old.glb beside it.
    await makeScan(scans, '100_old.splat.glb', { sessionId: S1 })
    // A scan and its two layers (src/shared/scan-layers.ts).
    await makeScan(scans, '200_room.glb', { sessionId: S2 })
    await fs.writeFile(`${scans}/200_room.splat.glb`, new Uint8Array(8))
    await fs.writeFile(`${scans}/200_room.lidar.glb`, new Uint8Array(8))
    const links = await collectScanSessionLinks(scans, await loadSessionIndex(sessions))
    assertEquals([...links.keys()].sort(), ['100_old.splat.glb', '200_room.glb'])
    assertEquals(links.get('100_old.splat.glb'), [S1])
    assertEquals(await scansMadeFromSession(scans, sessions, S1), { filenames: ['100_old.splat.glb'], arriving: false })
    assertEquals(await scansMadeFromSession(scans, sessions, S2), { filenames: ['200_room.glb'], arriving: false })
  })
})

test('a session another scan still names is kept, with the scans that hold it', () => {
  const links = new Map<string, string[]>([
    ['a.glb', [S1, S2]],
    ['b.glb', [S2, S3]],
    ['c.glb', []],
  ])
  const plan = planScanSessionDeletion([S1, S2], links, 'a.glb')
  assertEquals(plan.delete, [S1])
  assertEquals(plan.retained, [{ sessionId: S2, usedBy: ['b.glb'] }])
  assertEquals(planScanSessionDeletion([S4], links, 'c.glb').delete, [S4], 'a scan with no other user takes everything it names')
  assertEquals(planScanSessionDeletion([S1, S1], links, 'a.glb').delete, [S1], 'an id named twice is planned once')
})

// ── Taking a session away ───────────────────────────────────────────────────────

test('a deleted session is gone with everything a job wrote in it, and the report counts its bytes', async () => {
  await withTree(async ({ sessions }) => {
    const dir = await makeSession(sessions, S1, {
      glbFilename: 'a.glb',
      extra: { 'colmap/images/kf-00000.jpg': 'x'.repeat(500), 'lingbot-map.poses.json': '[]' },
    })
    const before = await directoryBytes(dir)
    const report = await deleteSessionDirectories(sessions, [S1])
    assertEquals(report.deleted, [S1])
    assertEquals(report.failed, [])
    assertEquals(report.missing, [])
    assertEquals(report.bytes, before, 'bytes is what the session held, measured before it went')
    assert(before >= 1000 + 1001 + 1002 + 500 + 2, `at least the frames and the job output: ${before}`)
    assertFalse(await exists(dir))
  })
})

test('deleting a session twice is a success the second time', async () => {
  await withTree(async ({ sessions }) => {
    await makeSession(sessions, S1)
    assertEquals((await deleteSessionDirectories(sessions, [S1])).deleted, [S1])
    const again = await deleteSessionDirectories(sessions, [S1])
    assertEquals(again.deleted, [])
    assertEquals(again.missing, [S1])
    assertEquals(again.failed, [])
  })
})

test('an id that is not a session id touches nothing, however it is spelled', async () => {
  await withTree(async ({ root, sessions }) => {
    await fs.mkdir(`${root}/victim`, { recursive: true })
    await fs.writeFile(`${root}/victim/keep.txt`, 'keep')
    await fs.mkdir(`${sessions}/other`, { recursive: true })
    const report = await deleteSessionDirectories(sessions, ['../victim', '..', '.', 'other', 'sess-/../../victim', 'local-abc', ''])
    assertEquals(report.deleted, [])
    assertEquals(report.failed.length, 7)
    assert(report.failed.every((item) => item.reason === 'InvalidSessionId'))
    assert(await exists(`${root}/victim/keep.txt`))
    assert(await exists(`${sessions}/other`))
  })
})

test('a session id that is a link is refused, and what it points at is left alone', async () => {
  await withTree(async ({ root, sessions }) => {
    await fs.mkdir(`${root}/outside`, { recursive: true })
    await fs.writeFile(`${root}/outside/precious.txt`, 'precious')
    await fs.symlink(`${root}/outside`, `${sessions}/${S1}`, 'junction')
    const report = await deleteSessionDirectories(sessions, [S1])
    assertEquals(report.deleted, [])
    assertEquals(report.failed, [{ sessionId: S1, reason: 'NotADirectory' }])
    assert(await exists(`${root}/outside/precious.txt`), 'the target of the link is untouched')
    assert((await fs.lstat(`${sessions}/${S1}`)).isSymbolicLink(), 'the link is left as it was')
  })
})

test('a link inside a session is removed as a link, and what it points at is left alone', async () => {
  await withTree(async ({ root, sessions }) => {
    await fs.mkdir(`${root}/outside`, { recursive: true })
    await fs.writeFile(`${root}/outside/precious.txt`, 'precious')
    const dir = await makeSession(sessions, S1)
    await fs.symlink(`${root}/outside`, `${dir}/shortcut`, 'junction')
    const report = await deleteSessionDirectories(sessions, [S1])
    assertEquals(report.deleted, [S1])
    assert(await exists(`${root}/outside/precious.txt`), 'removal did not follow the link')
    assertFalse(await exists(dir))
  })
})

test('a failure is reported for that session, the others still go, and the failed one keeps its record', { skip: !CAN_MAKE_A_PERMISSION_FAILURE }, async () => {
  await withTree(async ({ sessions }) => {
    const stuck = await makeSession(sessions, S1, { glbFilename: 'a.glb', extra: { 'work/output.bin': 'data' } })
    await makeSession(sessions, S2, { glbFilename: 'b.glb' })
    await fs.chmod(`${stuck}/work`, 0o555)

    const report = await deleteSessionDirectories(sessions, [S1, S2])
    assertEquals(report.deleted, [S2], 'the other session was removed')
    assertEquals(report.failed.length, 1)
    assertEquals(report.failed[0]!.sessionId, S1)
    assert(report.failed[0]!.reason.length > 0 && !report.failed[0]!.reason.includes(sessions), 'a reason names the error, never a path')
    // The record is what finds the session again, so it is removed last and is still here.
    assert(await exists(`${stuck}/session.json`), 'session.json outlives a removal that stopped half way')
    assertEquals((await loadSessionIndex(sessions)).byGlb.get('a.glb')?.['sessionId'], S1, 'the link still resolves')

    await fs.chmod(`${stuck}/work`, 0o755)
    const retry = await deleteSessionDirectories(sessions, [S1])
    assertEquals(retry.deleted, [S1], 'a second try finishes the job')
    assertFalse(await exists(stuck))
  })
})

test('a frame being written finishes before its session is removed, and is removed with it', async () => {
  await withTree(async ({ sessions }) => {
    const dir = await makeSession(sessions, S1)
    let writeDone = false
    const writing = queueKeyframeWrite(dir, async () => {
      await new Promise((resolve) => setTimeout(resolve, 60))
      await fs.writeFile(`${dir}/kf-00099.jpg`, new Uint8Array(10))
      writeDone = true
    })
    const report = await deleteSessionDirectories(sessions, [S1])
    await writing
    assert(writeDone, 'the write was not interrupted')
    assertEquals(report.deleted, [S1])
    assertEquals(report.failed, [])
    assertFalse(await exists(dir), 'the late frame did not leave the directory behind')
  })
})

// ── Deleting a scan ─────────────────────────────────────────────────────────────

test('deleting a scan removes the sessions only it names, and keeps and reports the one another scan names', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeSession(sessions, S1, { glbFilename: '100_a.glb' })
    await makeSession(sessions, S2, { glbFilename: '100_a.glb' })
    await makeSession(sessions, S3, { glbFilename: '100_a.glb' })
    await makeSession(sessions, S4, { glbFilename: '200_unrelated.glb' })
    await makeScan(scans, '100_a.glb', { sessionId: S1 })
    await makeScan(scans, '200_b.glb', { sessionId: S3 })
    await makeScan(scans, '200_unrelated.glb', { sessionId: S4 })

    const result = await deleteScanSessions({ scansDir: scans, sessionsDir: sessions, filename: '100_a.glb' })
    assertEquals([...result.report.deleted].sort(), [S1, S2].sort())
    assertEquals(result.plan.retained, [{ sessionId: S3, usedBy: ['200_b.glb'] }])
    assertFalse(await exists(`${sessions}/${S1}`))
    assertFalse(await exists(`${sessions}/${S2}`))
    assert(await exists(`${sessions}/${S3}`), 'the session scan b still names is kept')
    assert(await exists(`${sessions}/${S4}`), 'another scan\'s session is not touched')

    // When the last scan that names it goes, so does the session. The first scan's own files are gone by then.
    await fs.rm(`${scans}/100_a.glb`)
    await fs.rm(`${scans}/100_a.json`)
    const last = await deleteScanSessions({ scansDir: scans, sessionsDir: sessions, filename: '200_b.glb' })
    assertEquals(last.report.deleted, [S3])
    assertFalse(await exists(`${sessions}/${S3}`))
  })
})

test('deleting a scan again, after its sidecar is gone, still finds the sessions that name it', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeSession(sessions, S1, { glbFilename: '100_a.glb' })
    await makeScan(scans, '100_a.glb', { sessionId: S1 })
    await fs.rm(`${scans}/100_a.json`)
    await fs.rm(`${scans}/100_a.glb`)
    const result = await deleteScanSessions({ scansDir: scans, sessionsDir: sessions, filename: '100_a.glb' })
    assertEquals(result.report.deleted, [S1], 'the finalize record is the link that is left')
    const again = await deleteScanSessions({ scansDir: scans, sessionsDir: sessions, filename: '100_a.glb' })
    assertEquals(again.report.deleted, [])
    assertEquals(again.report.failed, [])
  })
})

test('deleting a scan made from an upload removes the session that is its data', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeSession(sessions, S1, { source: 'photo-ingest' })
    await fs.writeFile(`${scans}/${S1}.json`, JSON.stringify({ sessionId: S1, source: 'photo-ingest' }))
    const result = await deleteScanSessions({ scansDir: scans, sessionsDir: sessions, filename: `${S1}.glb` })
    assertEquals(result.report.deleted, [S1])
  })
})

test('a scan with no session deletes nothing and fails nothing', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeSession(sessions, S1, { glbFilename: '999_other.glb' })
    await makeScan(scans, '100_a.glb', {})
    const result = await deleteScanSessions({ scansDir: scans, sessionsDir: sessions, filename: '100_a.glb' })
    assertEquals(result.report, { deleted: [], missing: [], failed: [], bytes: 0 })
    assert(await exists(`${sessions}/${S1}`))
  })
})

test('deleting every session removes the session folders and leaves what is not one', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeSession(sessions, S1)
    await makeSession(sessions, S2, { source: 'video-ingest' })
    await fs.mkdir(`${scans}/projects`, { recursive: true })
    await fs.mkdir(`${sessions}/notes`, { recursive: true })
    await fs.writeFile(`${sessions}/readme.txt`, 'not a session')
    const report = await deleteAllSessions(sessions)
    assertEquals([...report.deleted].sort(), [S1, S2].sort())
    assert(await exists(`${sessions}/notes`))
    assert(await exists(`${sessions}/readme.txt`))
    assert(await exists(`${scans}/projects`))
    assertEquals((await deleteAllSessions(`${scans}/no-such-folder`)).deleted, [], 'a missing folder holds no sessions')
  })
})

// ── DELETE /sessions/:id ────────────────────────────────────────────────────────

test('deleting one streamed session: gone with its frames, then 404 the second time', async () => {
  await withTree(async ({ sessions }) => {
    await makeSession(sessions, S1, { glbFilename: 'a.glb' })
    const first = await deleteStreamedSession(sessions, S1)
    assertEquals(first.status, 200)
    assertEquals(first.body['ok'], true)
    assert(typeof first.body['bytes'] === 'number' && first.body['bytes'] > 0)
    assertFalse(await exists(`${sessions}/${S1}`))
    assertEquals((await deleteStreamedSession(sessions, S1)).status, 404, 'already gone reads as done')
  })
})

test('deleting one session refuses a bad id, and the session an upload is made from', async () => {
  await withTree(async ({ sessions }) => {
    assertEquals((await deleteStreamedSession(sessions, '../x')).status, 400)
    assertEquals((await deleteStreamedSession(sessions, 'local-1')).status, 400)
    await makeSession(sessions, S1, { source: 'video-ingest' })
    await makeSession(sessions, S2, { captureKind: 'person' })
    for (const id of [S1, S2]) {
      const reply = await deleteStreamedSession(sessions, id)
      assertEquals(reply.status, 409, `${id} is a scan's own data`)
      assert(await exists(`${sessions}/${id}`), 'nothing was removed')
    }
  })
})

/** The jobs side of a session deletion, as main.ts gives it, over a list of running job ids the test controls. */
function jobsOver(running: { ids: string[] }, overrides: Partial<SessionDeletionJobs> = {}): SessionDeletionJobs & { asked: string[][]; kept: Array<readonly string[]> } {
  const asked: string[][] = []
  const kept: Array<readonly string[]> = []
  return {
    asked,
    kept,
    claimJobs: async () => running.ids.map((jobId) => ({ jobId, type: 'splat-train' })),
    stopJobs: async (jobIds) => {
      asked.push([...jobIds])
      running.ids = []
    },
    finishLater: async (_sessionId, after) => {
      kept.push(after)
    },
    ...overrides,
  }
}

test('a job reading a session\'s frames is asked to stop, and the frames go once it has ended: never a 409', async () => {
  await withTree(async ({ sessions }) => {
    await makeSession(sessions, S1, { glbFilename: 'a.glb' })
    const jobs = jobsOver({ ids: ['job-1'] })
    const reply = await deleteStreamedSession(sessions, S1, { jobs })
    assertEquals(reply.status, 200)
    assertEquals(jobs.asked, [['job-1']])
    assertEquals(jobs.kept, [])
    assertFalse(await exists(`${sessions}/${S1}`))
    assertFalse(sessionIsBeingDeleted(S1), 'nothing is held after a deletion that finished')
  })
})

test('a job that has not stopped within the wait keeps the frames\' deletion for later: 202, nothing removed, the session held until it has run', async () => {
  await withTree(async ({ sessions }) => {
    await makeSession(sessions, S1, { glbFilename: 'a.glb' })
    const jobs = jobsOver({ ids: ['job-1'] }, { stopJobs: () => new Promise<void>(() => {}), stopWaitMs: 10 })
    const reply = await deleteStreamedSession(sessions, S1, { jobs })
    try {
      assertEquals(reply.status, 202)
      assertEquals(reply.body['pending'], true)
      assertEquals(reply.body['running'], [{ jobId: 'job-1', type: 'splat-train' }])
      assertEquals(jobs.kept, [['job-1']])
      assert(await exists(`${sessions}/${S1}/kf-00000.jpg`), 'the frames wait for the job, not removed under it')
      assert(sessionIsBeingDeleted(S1), 'held: not served, and no frame is taken into it')
      const rows = { scans: [{ filename: 'a.glb', scanId: 'scan-a', sessionId: S1 }] } as never
      assert(jobIsForSessionBeingDeleted(rows, { type: 'colmap-poses', scanId: 'scan-a' }), 'and no job that would read the frames starts')
      assertEquals((await deleteStreamedSession(sessions, S1, { jobs })).status, 202, 'asked again while it waits')
    } finally {
      releaseSessionDeletion(S1)
    }
    assertFalse(sessionIsBeingDeleted(S1), 'one release, however often it was asked')
  })
})

test('a session that is not there stops no job: it is a 404, as before', async () => {
  await withTree(async ({ sessions }) => {
    const jobs = jobsOver({ ids: ['job-1'] })
    assertEquals((await deleteStreamedSession(sessions, S1, { jobs })).status, 404)
    assertEquals(jobs.asked, [], 'no job was asked to stop for frames that are not here')
  })
})

test('a session deletion whose jobs cannot be looked at is a 500 that removes nothing and holds nothing', async () => {
  await withTree(async ({ root, sessions }) => {
    await makeSession(sessions, S1, { glbFilename: 'a.glb' })
    const saved = console.error
    const logged: string[] = []
    console.error = (...args: unknown[]) => void logged.push(args.map(String).join(' '))
    try {
      const reply = await deleteStreamedSession(sessions, S1, {
        jobs: jobsOver({ ids: [] }, { claimJobs: () => Promise.reject(Object.assign(new Error(`read '${root}/worlds'`), { code: 'EACCES' })) }),
      })
      assertEquals(reply.status, 500)
      assertFalse(JSON.stringify(reply.body).includes(root))
    } finally {
      console.error = saved
    }
    assertEquals(logged, ['[session delete] stopped on an error (EACCES)'])
    assert(await exists(`${sessions}/${S1}`))
    assertFalse(sessionIsBeingDeleted(S1))
  })
})

test('the sessions a scan\'s deletion would take are the ones only it names, and naming them removes nothing', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeSession(sessions, S1, { glbFilename: 'a.glb' })
    await makeSession(sessions, S2, { glbFilename: 'b.glb' })
    await makeScan(scans, 'a.glb', { sessionId: S2 })
    await makeScan(scans, 'b.glb')
    assertEquals(await scanSessionsToDelete({ scansDir: scans, sessionsDir: sessions, filename: 'a.glb' }), [S1], 'S2 is b.glb\'s too')
    assert(await exists(`${sessions}/${S1}`))
  })
})

// ── The copies of a session's frames in PhysAg3D case folders ──────────────────

/** A thing-interactive-asset case in `parent`, as the job leaves it: the folder with its copy of a frame, the record and the landed files. */
async function makeCase(parent: string, id: string, sessionId: string): Promise<void> {
  await fs.mkdir(`${parent}/${id}/input`, { recursive: true })
  await fs.writeFile(`${parent}/${id}/input/source.jpg`, 'a copy of a camera frame')
  await fs.writeFile(`${parent}/${id}.glb`, 'glTF')
  await writeCaseSource(parent, id, { sessionId, keyframe: 'kf-00000.jpg' })
}

/** What main.ts passes: the case folders beside every scan and in a runs folder. */
function copiesRemover(scans: string, runs: string | null) {
  return async (sessionId: string) => await removeSessionCaseCopies(await caseFolderParents(scans, runs), sessionId)
}

test('deleting one streamed session takes the case folders that copied its frames, wherever they are, and nothing else', async () => {
  await withTree(async ({ root, scans, sessions }) => {
    await makeSession(sessions, S1, { glbFilename: 'a.glb' })
    await makeSession(sessions, S2, { glbFilename: 'b.glb' })
    const runs = `${root}/runs`
    await makeCase(`${scans}/a.interactive`, 'job-1-0a1b2c3d', S1)
    await makeCase(runs, 'job-2-0a1b2c3d', S1)
    await makeCase(`${scans}/b.interactive`, 'job-3-0a1b2c3d', S2)
    const reply = await deleteStreamedSession(sessions, S1, { removeCopies: copiesRemover(scans, runs) })
    assertEquals(reply.status, 200, JSON.stringify(reply.body))
    assertFalse(await exists(`${sessions}/${S1}`))
    assertFalse(await exists(`${scans}/a.interactive/job-1-0a1b2c3d`), 'the copy beside the scan went with the frame')
    assertFalse(await exists(`${runs}/job-2-0a1b2c3d`), 'and the one in the runs folder')
    assertFalse(await exists(`${scans}/a.interactive/job-1-0a1b2c3d.source.json`))
    assert(await exists(`${scans}/a.interactive/job-1-0a1b2c3d.glb`), 'the asset made from it stays, as a splat does')
    assert(await exists(`${sessions}/${S2}`))
    assert(await exists(`${scans}/b.interactive/job-3-0a1b2c3d/input/source.jpg`), 'another session\'s copy stays')
  })
})

test('a session whose frames a run is using is kept with its copies, and the answer is one a phone retries', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeSession(sessions, S1, { glbFilename: 'a.glb' })
    await makeCase(`${scans}/a.interactive`, 'job-1-0a1b2c3d', S1)
    const release = holdSessionFrames(S1)
    const reply = await deleteStreamedSession(sessions, S1, { removeCopies: copiesRemover(scans, null) }).finally(release)
    // Not a 409: the phone drops a session it gets a 409 for, and keeps one it gets a 500 for (keyframe-consent.ts).
    assertEquals(reply.status, 500)
    assertEquals(reply.body['reason'], 'SessionFramesInUseError')
    assert(String(reply.body['error']).includes('Try again'), String(reply.body['error']))
    assert(await exists(`${sessions}/${S1}/kf-00000.jpg`), 'the frames were kept')
    assert(await exists(`${scans}/a.interactive/job-1-0a1b2c3d/input/source.jpg`), 'and so was the copy')
    assertEquals((await deleteStreamedSession(sessions, S1, { removeCopies: copiesRemover(scans, null) })).status, 200, 'after the run, it goes')
    assertFalse(await exists(`${scans}/a.interactive/job-1-0a1b2c3d`))
  })
})

test('a session already gone still has its copies removed, and answers 404 as before', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeCase(`${scans}/a.interactive`, 'job-1-0a1b2c3d', S1)
    const reply = await deleteStreamedSession(sessions, S1, { removeCopies: copiesRemover(scans, null) })
    assertEquals(reply.status, 404)
    assertFalse(await exists(`${scans}/a.interactive/job-1-0a1b2c3d`), 'a copy a first deletion left is taken by the next')
  })
})

test('deleting a scan and clearing everything take the copies in the runs folder too', async () => {
  await withTree(async ({ root, scans, sessions }) => {
    await makeScan(scans, 'a.glb')
    await makeSession(sessions, S1, { glbFilename: 'a.glb' })
    await makeSession(sessions, S2, { glbFilename: 'b.glb' })
    const runs = `${root}/runs`
    await makeCase(runs, 'job-1-0a1b2c3d', S1)
    await makeCase(runs, 'job-2-0a1b2c3d', S2)
    const scan = await deleteScanSessions({ scansDir: scans, sessionsDir: sessions, filename: 'a.glb', removeCopies: copiesRemover(scans, runs) })
    assertEquals(scan.report.deleted, [S1])
    assertFalse(await exists(`${runs}/job-1-0a1b2c3d`))
    assert(await exists(`${runs}/job-2-0a1b2c3d`), 'a session the scan does not own keeps its copy')
    const all = await deleteAllSessions(sessions, { removeCopies: copiesRemover(scans, runs) })
    assertEquals(all.deleted, [S2])
    assertFalse(await exists(`${runs}/job-2-0a1b2c3d`))
  })
})

// ── A file that arrives while a session is being removed ────────────────────────

test('a file written after the last listing is taken with the folder, not left in a folder nothing points to', async () => {
  await withTree(async ({ sessions }) => {
    const dir = await makeSession(sessions, S1, { glbFilename: 'a.glb' })
    let wrote = false
    // A reconstruction job writing beside the frames, after the removal has looked and found only the record left.
    const removed = await removeSessionDirectory(dir, {
      afterPass: async (folder, { quiet }) => {
        if (!quiet || wrote) return
        wrote = true
        await fs.writeFile(`${folder}/lingbot-map.poses.json`, '[]')
        await fs.mkdir(`${folder}/colmap`)
        await fs.writeFile(`${folder}/colmap/points.bin`, 'x')
      },
    })
    assert(wrote, 'the late writer ran')
    assertEquals(removed, true)
    assertFalse(await exists(dir), 'the folder is gone with what arrived late, so no unlinked folder is left')
    assertEquals((await loadSessionIndex(sessions)).bySessionId.size, 0)
  })
})

test('while files keep arriving, the record is removed last: a failure on a late file leaves the session findable', { skip: !CAN_MAKE_A_PERMISSION_FAILURE }, async () => {
  await withTree(async ({ sessions }) => {
    const dir = await makeSession(sessions, S1, { glbFilename: 'a.glb' })
    let stuck = ''
    try {
      await assertRejects(() =>
        removeSessionDirectory(dir, {
          afterPass: async (folder, { pass, quiet }) => {
            if (pass !== 0 || quiet) return
            // A folder that cannot be emptied, written after the first listing: the next listing finds it and fails on it.
            stuck = `${folder}/late`
            await fs.mkdir(stuck)
            await fs.writeFile(`${stuck}/out.bin`, 'x')
            await fs.chmod(stuck, 0o555)
          },
        })
      )
      assert(await exists(`${dir}/session.json`), 'session.json outlives a removal that stopped on a late file')
      assertEquals((await loadSessionIndex(sessions)).byGlb.get('a.glb')?.['sessionId'], S1, 'the link still resolves, so the scan can be deleted again')
    } finally {
      if (stuck) await fs.chmod(stuck, 0o755).catch(() => undefined)
    }
  })
})

// ── A scan that is still arriving ───────────────────────────────────────────────

test('a scan being written right now is a user of the sessions its sidecar names, so another scan\'s deletion does not take them', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeSession(sessions, S1, { glbFilename: 'A.glb' })
    await makeScan(scans, 'A.glb', { sessionId: S1 })
    // B is mid-upload: its sidecar is in place and its bytes are in a `.part`, not yet renamed to .glb (server/world/scan_store.ts).
    await fs.writeFile(`${scans}/B.glb.part`, new Uint8Array(64))
    await fs.writeFile(`${scans}/B.json`, JSON.stringify({ sessionId: S1 }))

    const links = await collectScanSessionLinks(scans, await loadSessionIndex(sessions))
    assertEquals(links.get('B.glb'), [S1], 'the scan that is arriving names the session')
    const result = await deleteScanSessions({ scansDir: scans, sessionsDir: sessions, filename: 'A.glb' })
    assertEquals(result.report.deleted, [], 'the session is kept for the scan about to be published')
    assertEquals(result.plan.retained, [{ sessionId: S1, usedBy: ['B.glb'] }])
    assert(await exists(`${sessions}/${S1}`))

    // Once B is published it is an ordinary scan, and deleting it takes the session as the last user.
    await fs.rename(`${scans}/B.glb.part`, `${scans}/B.glb`)
    const last = await deleteScanSessions({ scansDir: scans, sessionsDir: sessions, filename: 'B.glb' })
    assertEquals(last.plan.retained, [{ sessionId: S1, usedBy: ['A.glb'] }], 'A is still here and still names it')
  })
})

test('an upload that was cut short long ago names no one\'s sessions, so it cannot keep a session alive for good', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeSession(sessions, S1, { glbFilename: 'A.glb' })
    await makeScan(scans, 'A.glb', { sessionId: S1 })
    await fs.writeFile(`${scans}/B.glb.part`, new Uint8Array(64))
    await fs.writeFile(`${scans}/B.json`, JSON.stringify({ sessionId: S1 }))
    const now = Date.now()
    const old = new Date(now - UNPUBLISHED_UPLOAD_MAX_AGE_MS - 1000)
    await fs.utimes(`${scans}/B.glb.part`, old, old)

    const links = await collectScanSessionLinks(scans, await loadSessionIndex(sessions), now)
    assertEquals(links.has('B.glb'), false, 'a stale .part is not a scan on its way')
    const result = await deleteScanSessions({ scansDir: scans, sessionsDir: sessions, filename: 'A.glb' })
    assertEquals(result.report.deleted, [S1])

    // Just inside the limit it still counts.
    await makeSession(sessions, S2, { glbFilename: 'C.glb' })
    await makeScan(scans, 'C.glb', { sessionId: S2 })
    await fs.writeFile(`${scans}/D.glb.part`, new Uint8Array(64))
    await fs.writeFile(`${scans}/D.json`, JSON.stringify({ sessionId: S2 }))
    const justInside = new Date(now - UNPUBLISHED_UPLOAD_MAX_AGE_MS + 5000)
    await fs.utimes(`${scans}/D.glb.part`, justInside, justInside)
    assertEquals((await collectScanSessionLinks(scans, await loadSessionIndex(sessions), now)).get('D.glb'), [S2])
  })
})

test('a scan is kept while another scan\'s sidecar cannot be read: it may be of the same walk, whose photos would go for good', async () => {
  await withTree(async ({ scans, sessions }) => {
    // Two scans of one walk. The walk's record names the later one, so only its own sidecar says that the earlier one uses the photos.
    await makeSession(sessions, S1, { glbFilename: '200_later.glb' })
    await makeScan(scans, '100_earlier.glb', { sessionId: S1 })
    await makeScan(scans, '200_later.glb', { sessionId: S1 })
    const json = `${scans}/100_earlier.json`
    const whole = await fs.readFile(json, 'utf8')
    // A folder in its place: a read of it fails on every system, as a read of a locked file does.
    await fs.rm(json)
    await fs.mkdir(json)
    const refused = await deleteScan('200_later.glb', scanDeletion(scans, sessions))
    assertEquals([refused.status, refused.body['error']], [500, 'Could not delete the scan. Nothing was reported as removed that was not.'])
    assert(await exists(`${sessions}/${S1}/kf-00000.jpg`), 'the photos are kept')
    assert(await exists(`${scans}/200_later.glb`), 'and so is the scan')
    await fs.rm(json, { recursive: true })
    await fs.writeFile(json, whole)
    assertEquals((await deleteScan('200_later.glb', scanDeletion(scans, sessions))).status, 200)
    assert(await exists(`${sessions}/${S1}/kf-00000.jpg`), 'read again, it is a scan of this walk')

    // Its own sidecar is no reason to keep a scan that is to go.
    await fs.rm(json)
    await fs.mkdir(json)
    await makeSession(sessions, S1, { glbFilename: '100_earlier.glb' })
    const index = await loadSessionIndex(sessions)
    assertEquals((await collectScanSessionLinks(scans, index, Date.now(), '100_earlier.glb')).get('100_earlier.glb'), [S1])
  })
})

test('a sidecar that cannot be read keeps no scan whose walks are all gone: no photos are left for it to keep', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeSession(sessions, S1, { glbFilename: 'A.glb' })
    await makeScan(scans, 'A.glb', { sessionId: S1 })
    await makeScan(scans, 'B.glb', { sessionId: S2 })
    // A folder in its place: a read of it fails on every system, as a read of a locked file does.
    await fs.rm(`${scans}/B.json`)
    await fs.mkdir(`${scans}/B.json`)
    const kept = await deleteScan('A.glb', scanDeletion(scans, sessions))
    assertEquals(kept.status, 500, 'B may be of the same walk while its photos are here')
    assert(await exists(`${scans}/A.glb`))

    await fs.rm(`${sessions}/${S1}`, { recursive: true })
    const gone = await deleteScan('A.glb', scanDeletion(scans, sessions))
    assertEquals(gone.status, 200, JSON.stringify(gone.body))
    assertFalse(await exists(`${scans}/A.glb`))
    assert(await exists(`${scans}/B.glb`), 'the other scan stays')
  })
})

test('a damaged sidecar keeps no other scan from being deleted: it never mends by itself', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeSession(sessions, S1, { glbFilename: 'A.glb' })
    await makeScan(scans, 'A.glb', { sessionId: S1 })
    await makeScan(scans, 'B.glb')
    await fs.writeFile(`${scans}/B.json`, '{"sessionId":"se')
    assertEquals((await collectScanSessionLinks(scans, await loadSessionIndex(sessions))).get('B.glb'), [])
    assertEquals((await deleteScan('A.glb', scanDeletion(scans, sessions))).status, 200)
    assertFalse(await exists(`${sessions}/${S1}`))
  })
})

// ── The frames a walk streamed after its last export ────────────────────────────

test('a session that follows a scan is the scan\'s too: it goes with it, and another scan\'s followers do not', async () => {
  await withTree(async ({ scans, sessions }) => {
    // The scanner exported `a.glb` (S1, finalized against it), kept walking, and the page ended (S2, no scan of its own).
    await makeSession(sessions, S1, { glbFilename: 'a.glb' })
    await makeSession(sessions, S2, { glbFilename: null as unknown as string, followsGlbFilename: 'a.glb' })
    await makeSession(sessions, S3, { followsGlbFilename: 'b.glb' })
    await makeSession(sessions, S4)
    await makeScan(scans, 'a.glb', { sessionId: S1 })
    await makeScan(scans, 'b.glb', {})
    const index = await loadSessionIndex(sessions)
    assertEquals(sessionIdsLinkedToScan(index, 'a.glb', { sessionId: S1 }).sort(), [S1, S2].sort())
    assertEquals(sessionIdsLinkedToScan(index, 'b.glb', {}), [S3])

    const result = await deleteScanSessions({ scansDir: scans, sessionsDir: sessions, filename: 'a.glb' })
    assertEquals([...result.report.deleted].sort(), [S1, S2].sort())
    assertFalse(await exists(`${sessions}/${S2}`), 'the trailing frames of the walk went with the scan')
    assert(await exists(`${sessions}/${S3}`) && await exists(`${sessions}/${S4}`), 'a session that follows another scan, or none, stays')
  })
})

test('a following session another scan still names is kept for it, and a follow link does not stand in for glbFilename', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeSession(sessions, S1, { followsGlbFilename: 'a.glb' })
    await makeScan(scans, 'a.glb', {})
    // Scan b names the same session in its own sidecar.
    await makeScan(scans, 'b.glb', { sessionId: S1 })
    const result = await deleteScanSessions({ scansDir: scans, sessionsDir: sessions, filename: 'a.glb' })
    assertEquals(result.report.deleted, [])
    assertEquals(result.plan.retained, [{ sessionId: S1, usedBy: ['b.glb'] }])
    // The scan listing resolves a scan through glbFilename alone: a follower must not become any scan's session record there.
    assertEquals((await loadSessionIndex(sessions)).byGlb.has('a.glb'), false)
  })
})

// ── DELETE /sessions/:id?withScans=1: the frames and the scans made from them ──

test('the scans made from a session are the ones whose sidecar names it and the one its record names, not one it follows', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeSession(sessions, S1, { glbFilename: 'finalized.glb' })
    await makeSession(sessions, S2, { followsGlbFilename: 'a.glb' })
    await makeScan(scans, 'a.glb', { sessionId: S1 })
    await makeScan(scans, 'b.glb', { sessionId: S2 })
    await makeScan(scans, 'c.glb', {})
    // What the optimizer and LingBot-Map write beside a scan are not scans, whatever their sidecar says.
    await makeScan(scans, 'a.opt.glb', { sessionId: S1 })
    assertEquals(await scansMadeFromSession(scans, sessions, S1), { filenames: ['a.glb', 'finalized.glb'], arriving: false })
    assertEquals(await scansMadeFromSession(scans, sessions, S2), { filenames: ['b.glb'], arriving: false }, 'a.glb, which S2 follows, was made from S1')
    assertEquals(await scansMadeFromSession(scans, sessions, S3), { filenames: [], arriving: false }, 'a session that is gone still finds none')
    assertEquals(await scansMadeFromSession(scans, sessions, '../x'), { filenames: [], arriving: false })
  })
})

test('a session an upload is made from finds no scan: its deletion is refused, and the scan is deleted by its own name', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeSession(sessions, S1, { source: 'video-ingest', glbFilename: `${S1}.glb` })
    await makeScan(scans, `${S1}.glb`, { sessionId: S1 })
    assertEquals(await scansMadeFromSession(scans, sessions, S1), { filenames: [], arriving: false })
  })
})

test('a capture finalize registered as a scan goes with its scans on a withdrawal, and keeps its frames while the scan waits for a job', async () => {
  await withTree(async ({ scans, sessions }) => {
    // As `finalize` leaves it for `registerScan`: `source` on the record, and a sidecar for `<sessionId>.glb` with no GLB.
    await makeSession(sessions, S1, { source: 'quest-passthrough', glbFilename: `${S1}.glb` })
    await fs.writeFile(`${scans}/${S1}.json`, JSON.stringify({ sessionId: S1, source: 'quest-passthrough' }))
    assertEquals(await scansMadeFromSession(scans, sessions, S1), { filenames: [`${S1}.glb`], arriving: false, registeredCapture: true })
    assertEquals((await deleteStreamedSession(sessions, S1)).status, 409, 'on its own it is refused')

    let reading = [{ jobId: 'job-1', type: 'lingbot-map-reconstruct' }]
    const withdraw = () => deleteSessionWithScans(S1, {
      scansDir: scans,
      sessionsDir: sessions,
      refusal: async () => null,
      deleteSession: () => deleteStreamedSession(sessions, S1),
      deleteScan: (filename) => deleteScan(filename, {
        ...scanDeletion(scans, sessions),
        claimJobs: async () => ({ running: reading, senseNovaJobIds: [] }),
        stopJobs: () => new Promise<void>(() => {}),
        stopWaitMs: 10,
      }),
    })
    try {
      const waiting = await withdraw()
      assertEquals(waiting.status, 202)
      assert(await exists(`${sessions}/${S1}/kf-00000.jpg`), 'the frames wait for the job with their scan')
      assert(sessionIsBeingDeleted(S1), 'held: not served, and no frame is taken into it')
      assertEquals((await withdraw()).status, 202, 'asked again while it waits')
    } finally {
      releaseScanDeletion(`${S1}.glb`)
    }
    reading = []
    const done = await withdraw()
    assertEquals(done.status, 200)
    assertEquals(done.body['scans'], [{ filename: `${S1}.glb`, status: 200 }])
    assertFalse(await exists(`${sessions}/${S1}`))
    assertFalse(await exists(`${scans}/${S1}.json`))
    assertEquals((await withdraw()).status, 404)

    // A person clip is an upload whatever else its record says.
    await makeSession(sessions, S2, { source: 'session-stream', captureKind: 'person' })
    assertEquals((await scansMadeFromSession(scans, sessions, S2)).filenames, [])
  })
})

test('a registered capture whose deletion fails after its frames is finished when it is asked again, not answered as gone', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeSession(sessions, S1, { source: 'quest-passthrough', glbFilename: `${S1}.glb` })
    await fs.writeFile(`${scans}/${S1}.json`, JSON.stringify({ sessionId: S1, source: 'quest-passthrough' }))
    // A directory where a derived file belongs stands in for any file the deletion cannot remove.
    await fs.mkdir(`${scans}/${S1}.lingbot.glb`)
    let listed = true
    let worldsFail = false
    const withdraw = () => deleteSessionWithScans(S1, {
      scansDir: scans,
      sessionsDir: sessions,
      refusal: async () => null,
      deleteSession: () => deleteStreamedSession(sessions, S1),
      deleteScan: (filename) => deleteScan(filename, {
        ...scanDeletion(scans, sessions),
        removeFromWorlds: async () => {
          if (worldsFail) throw new Error('the world could not be written')
          const held = listed
          listed = false
          return held ? 1 : 0
        },
      }),
    })
    assertEquals((await withdraw()).status, 500)
    assertFalse(await exists(`${sessions}/${S1}`), 'the frames went first, and the record with them')
    const again = await withdraw()
    assertEquals(again.status, 500)
    assertEquals(again.body['scans'], [{ filename: `${S1}.glb`, status: 500 }])

    // Then every file goes and the world cannot be written: only the world's row still names the scan.
    await fs.rmdir(`${scans}/${S1}.lingbot.glb`)
    worldsFail = true
    assertEquals((await withdraw()).status, 500)
    assertFalse(await exists(`${scans}/${S1}.json`))
    worldsFail = false
    const done = await withdraw()
    assertEquals(done.status, 200)
    assertEquals(done.body['scans'], [{ filename: `${S1}.glb`, status: 200 }])
    assertFalse(listed)
    assertEquals(await withdraw(), { status: 404, body: { error: 'Session not found' } })
  })
})

test('a scan still being written may be one made from the session: one whose sidecar names it, or that has none yet, and not one cut off long ago', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeSession(sessions, S1)
    const now = Date.now()
    await fs.writeFile(`${scans}/200_other.glb.part`, new Uint8Array(8))
    await fs.writeFile(`${scans}/200_other.json`, JSON.stringify({ sessionId: S2 }))
    assertEquals((await scansMadeFromSession(scans, sessions, S1, now)).arriving, false, 'another session\'s scan')

    await fs.writeFile(`${scans}/300_mine.glb.part`, new Uint8Array(8))
    await fs.writeFile(`${scans}/300_mine.json`, JSON.stringify({ sessionId: S1 }))
    assertEquals((await scansMadeFromSession(scans, sessions, S1, now)).arriving, true, 'its sidecar names the session')
    await fs.rm(`${scans}/300_mine.glb.part`)
    await fs.rm(`${scans}/300_mine.json`)

    await fs.writeFile(`${scans}/400_bytes.glb.part`, new Uint8Array(8))
    assertEquals((await scansMadeFromSession(scans, sessions, S1, now)).arriving, true, 'its bytes are still being written: it may be')
    const old = new Date(now - PART_WRITE_QUIET_MS - 1000)
    await fs.utimes(`${scans}/400_bytes.glb.part`, old, old)
    assertEquals((await scansMadeFromSession(scans, sessions, S1, now)).arriving, false, 'one untouched for longer was cut off')
  })
})

/** A scan's deletion over a tree with no worlds and no jobs: server/scan_deletion.ts's own, as the route runs it. */
function scanDeletion(scans: string, sessions: string): ScanDeletionDeps {
  return {
    scansDir: scans,
    sessionsDir: sessions,
    splatSuffixes: [],
    claimJobs: async () => ({ running: [], senseNovaJobIds: [] }),
    stopJobs: async () => undefined,
    finishLater: async () => undefined,
    dropWorldExports: async () => 0,
    removeFromWorlds: async () => 0,
  }
}

test('a withdrawal with its scans takes the frames and a scan whose upload reply never came back, and is a 404 the second time', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeSession(sessions, S1)
    // The upload was stored and its reply lost: the phone never learnt the name, and the session was never finalized against it.
    await makeScan(scans, '1764670530000_ios-scan.glb', { sessionId: S1, pointCount: 10 })
    await makeScan(scans, '1764670531000_another.glb', { sessionId: S2 })
    const withScans = () => deleteSessionWithScans(S1, {
      scansDir: scans,
      sessionsDir: sessions,
      refusal: async () => null,
      deleteSession: () => deleteStreamedSession(sessions, S1),
      deleteScan: (filename) => deleteScan(filename, scanDeletion(scans, sessions)),
    })
    const first = await withScans()
    assertEquals(first.status, 200)
    assertEquals(first.body['scans'], [{ filename: '1764670530000_ios-scan.glb', status: 200 }])
    for (const gone of [`${sessions}/${S1}`, `${scans}/1764670530000_ios-scan.glb`, `${scans}/1764670530000_ios-scan.json`]) {
      assertFalse(await exists(gone), `${gone.slice(scans.length)} is gone`)
    }
    assert(await exists(`${scans}/1764670531000_another.glb`), 'another session\'s scan stays')
    assertEquals((await withScans()).status, 404, 'nothing of it is left: done')
  })
})

test('a withdrawal with its scans deletes the frames and the scans it may, then keeps and lists a scan the caller may not delete', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeSession(sessions, S1)
    await makeScan(scans, 'a.glb', { sessionId: S1 })
    await makeScan(scans, 'b.glb', { sessionId: S1 })
    const asked: string[] = []
    let refused = new Set(['a.glb', 'b.glb'])
    const withScans = (id = S1) => deleteSessionWithScans(id, {
      scansDir: scans,
      sessionsDir: sessions,
      refusal: async (filename) => {
        asked.push(filename)
        return refused.has(filename) ? { status: 401, error: 'A editor token is required' } : null
      },
      deleteSession: () => deleteStreamedSession(sessions, id),
      deleteScan: (filename) => deleteScan(filename, scanDeletion(scans, sessions)),
    })
    // Neither scan may be deleted. The frames go all the same, as DELETE /sessions/:id takes them. The answer says so.
    const first = await withScans()
    assertEquals(first.status, 422)
    assertEquals(asked, ['a.glb', 'b.glb'], 'each scan is asked about once')
    assertEquals(first.body['frames'], 'deleted')
    assertEquals(first.body['scans'], [])
    assertEquals(first.body['kept'], [
      { filename: 'a.glb', status: 401, error: 'A editor token is required' },
      { filename: 'b.glb', status: 401, error: 'A editor token is required' },
    ])
    assertFalse('ok' in first.body, 'not an answer that says it is done')
    assertEquals(first.body['error'], 'The camera frames are deleted, but 2 scans made from them are kept: deleting a scan needs an editor of its Place.')
    assertFalse(await exists(`${sessions}/${S1}`), 'the frames are gone')
    for (const kept of ['a.glb', 'a.json', 'b.glb', 'b.json']) assert(await exists(`${scans}/${kept}`), `${kept} is kept`)

    // Asked again with the frames gone: still 422, with the frames said to be gone, not deleted now.
    refused = new Set(['b.glb'])
    const again = await withScans()
    assertEquals(again.status, 422)
    assertEquals(again.body['frames'], 'gone')
    assertEquals(again.body['scans'], [{ filename: 'a.glb', status: 200 }], 'the scan the caller may delete goes')
    assertEquals((again.body['kept'] as Array<{ filename: string }>).map((scan) => scan.filename), ['b.glb'])
    assertFalse(await exists(`${scans}/a.glb`))
    assert(await exists(`${scans}/b.glb`))

    refused = new Set()
    assertEquals((await withScans()).status, 200, 'an editor takes the last one')
    asked.length = 0
    assertEquals((await withScans()).status, 404, 'nothing is left: the session is gone')
    assertEquals(asked, [], 'not asked when no scan is left')
  })
})

test('a withdrawal keeps a registered capture and its frames when the caller may not delete its scan; the scan named after a gone session is asked about too', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeSession(sessions, S1, { source: 'quest-passthrough', glbFilename: `${S1}.glb` })
    await fs.writeFile(`${scans}/${S1}.json`, JSON.stringify({ sessionId: S1, source: 'quest-passthrough' }))
    const withScans = (refused: boolean) => deleteSessionWithScans(S1, {
      scansDir: scans,
      sessionsDir: sessions,
      refusal: async () => (refused ? { status: 403, error: 'editor capability required' } : null),
      deleteSession: () => deleteStreamedSession(sessions, S1),
      deleteScan: (filename) => deleteScan(filename, scanDeletion(scans, sessions)),
    })
    // Its frames are the scan's data, which DELETE /sessions/:id does not delete either (409).
    const refusedCapture = await withScans(true)
    assertEquals(refusedCapture.status, 422)
    assertEquals(refusedCapture.body['frames'], 'kept')
    assertEquals(refusedCapture.body['error'], 'The camera frames are kept with the scan made from them: deleting a scan needs an editor of its Place.')
    assert(await exists(`${sessions}/${S1}/session.json`), 'the capture\'s frames stay with it')
    assert(await exists(`${scans}/${S1}.json`))

    // With the record gone, the scan named after the session is asked about while its sidecar is here.
    await fs.rm(`${sessions}/${S1}`, { recursive: true })
    await fs.writeFile(`${scans}/${S1}.json`, JSON.stringify({ sessionId: S2 }))
    const byName = await withScans(true)
    assertEquals(byName.status, 422)
    assertEquals((byName.body['kept'] as Array<{ filename: string }>).map((scan) => scan.filename), [`${S1}.glb`])
    assert(await exists(`${scans}/${S1}.json`), 'kept')
    assertEquals((await withScans(false)).status, 200)
    assertFalse(await exists(`${scans}/${S1}.json`))
  })
})

test('a withdrawal with its scans answers for the worst of its parts, and runs the scans beside the session, not after it', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeSession(sessions, S1)
    await makeScan(scans, 'a.glb', { sessionId: S1 })
    await makeScan(scans, 'b.glb', { sessionId: S1 })
    const reply = (status: SessionDeleteReply['status'], body: Record<string, unknown> = {}): SessionDeleteReply => ({ status, body })
    /** Resolves when `started` has, or fails after two seconds: the parts did not run together. */
    const together = (started: Promise<void>): Promise<void> => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('the session and its scans were not deleted together')), 2000)
      })
      return Promise.race([started, late]).finally(() => clearTimeout(timer))
    }
    const run = async (session: SessionDeleteReply, scanStatuses: Record<string, number>) => {
      let sessionStarted: () => void = () => {}
      let scanStarted: () => void = () => {}
      const sessionStarts = new Promise<void>((resolve) => {
        sessionStarted = resolve
      })
      const scanStarts = new Promise<void>((resolve) => {
        scanStarted = resolve
      })
      const scansAsked: string[] = []
      // Each waits until the other has started, which only parts that run at once can do: a job working on the frames and
      // on a scan made from them is then waited for once, not once for each.
      const result = await deleteSessionWithScans(S1, {
        scansDir: scans,
        sessionsDir: sessions,
        refusal: async () => null,
        deleteSession: async () => {
          sessionStarted()
          await together(scanStarts)
          return session
        },
        deleteScan: async (filename) => {
          scansAsked.push(filename)
          scanStarted()
          await together(sessionStarts)
          return { status: scanStatuses[filename]!, body: {} }
        },
      })
      return { result, scansAsked }
    }
    const done = await run(reply(200, { bytes: 3 }), { 'a.glb': 200, 'b.glb': 404 })
    assertEquals(done.scansAsked, ['a.glb', 'b.glb'])
    assertEquals(done.result.status, 200)
    assertEquals(done.result.body['bytes'], 3)
    assertEquals(done.result.body['scans'], [{ filename: 'a.glb', status: 200 }, { filename: 'b.glb', status: 404 }])
    assertEquals((await run(reply(404), { 'a.glb': 200, 'b.glb': 200 })).result.status, 200, 'the frames went with the scan')
    assertEquals((await run(reply(404), { 'a.glb': 404, 'b.glb': 404 })).result.status, 404, 'nothing was there')
    const waiting = (await run(reply(200), { 'a.glb': 202, 'b.glb': 200 })).result
    assertEquals(waiting.status, 202, 'a job still works on a scan: asked again until it is gone')
    assertEquals(waiting.body['pending'], true)
    assertEquals((await run(reply(202, { pending: true }), { 'a.glb': 200, 'b.glb': 200 })).result.status, 202)
    const failed = (await run(reply(200), { 'a.glb': 500, 'b.glb': 202 })).result
    assertEquals(failed.status, 500, 'a failure is not hidden behind a wait')
    assertEquals(failed.body['scans'], [{ filename: 'a.glb', status: 500 }, { filename: 'b.glb', status: 202 }])
    const sessionFailed = (await run(reply(500, { error: 'A job is making an interactive asset from this session\'s frames, so they were kept. Try again when it has finished.', sessionId: S1 }), { 'a.glb': 200, 'b.glb': 200 })).result
    assertEquals(sessionFailed.status, 500)
    assert(String(sessionFailed.body['error']).startsWith('A job is making an interactive asset'), 'the session\'s own reason is kept')
  })
})

test('a withdrawal with its scans asks again while a scan made from the session is still being written, and keeps a bad id and an upload\'s session as they were', async () => {
  await withTree(async ({ scans, sessions }) => {
    await makeSession(sessions, S1)
    await fs.writeFile(`${scans}/300_mine.glb.part`, new Uint8Array(8))
    await fs.writeFile(`${scans}/300_mine.json`, JSON.stringify({ sessionId: S1 }))
    const deps = (id: string) => ({
      scansDir: scans,
      sessionsDir: sessions,
      refusal: async () => null,
      deleteSession: () => deleteStreamedSession(sessions, id),
      deleteScan: (filename: string) => deleteScan(filename, scanDeletion(scans, sessions)),
    })
    const arriving = await deleteSessionWithScans(S1, deps(S1))
    assertEquals(arriving.status, 202, 'the frames are gone, and the scan is deleted when it is asked again')
    assertFalse(await exists(`${sessions}/${S1}`))
    // It is published: the next ask takes it.
    await fs.rename(`${scans}/300_mine.glb.part`, `${scans}/300_mine.glb`)
    const next = await deleteSessionWithScans(S1, deps(S1))
    assertEquals(next.status, 200)
    assertFalse(await exists(`${scans}/300_mine.glb`))
    assertEquals((await deleteSessionWithScans('../x', deps('../x'))).status, 400)
    await makeSession(sessions, S2, { source: 'video-ingest' })
    assertEquals((await deleteSessionWithScans(S2, deps(S2))).status, 409)
    assert(await exists(`${sessions}/${S2}`))
  })
})
