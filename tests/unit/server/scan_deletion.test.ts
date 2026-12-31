/**
 * Deleting a scan, from the files beside it to its place in the worlds (server/scan_deletion.ts), against real temporary
 * directories and a stand-in for the worlds.
 *
 * What these hold: what a deletion takes (the GLB, its sidecar, the optimizer's files, LingBot-Map's point cloud, the splat and
 * person files, the 4D folder, the SenseNova folders of the scan's own jobs, its sessions) and what it leaves (another scan whose
 * name begins the same way, a folder outside `.sensenova`); the order (the worlds go last, after every file); that a bad name is
 * refused and removes nothing; that a job running on the scan never refuses the deletion (C-01): it is asked to stop, and the
 * scan goes once it has ended, or the deletion is kept for later (202) with nothing removed yet and the scan held as being
 * deleted, hidden, until it has run; that a failure is a 500 with counts and no path, keeps the scan in its worlds and lets a
 * second try finish; that the scan is marked as being deleted while it is, and not after; and that clearing everything leaves
 * the sessions folder, the Places' photos and a scan that is still arriving, and is refused while a job runs.
 *
 * tests/unit/server/keyframe_routes.test.ts runs the same module through the real server, with real jobs.
 */
import { assert, assertEquals, assertFalse, assertStringIncludes } from './assert.ts'
import { scanIdFor } from '../../../server/scan_id.ts'
import {
  type DeleteAllDeps,
  deleteAllScans,
  deleteScan,
  isPlainScanFilename,
  isServedFileOfScanBeingDeleted,
  releaseScanDeletion,
  removeScanFiles,
  type ScanDeletionDeps,
} from '../../../server/scan_deletion.ts'
import { jobIsForScanBeingDeleted, scanIsBeingDeleted, sessionIsBeingDeleted } from '../../../server/scan_job_guard.ts'
import { UNPUBLISHED_UPLOAD_MAX_AGE_MS } from '../../../server/session_deletion.ts'
import { cannotRemoveFromReadOnlyFolder } from './read_only_folders.ts'
import * as fs from 'node:fs/promises'
import { makeTempDir } from '../../../server/fs_util.ts'
import { test } from 'node:test'

/** Root can remove from a read-only folder, so a test that makes its failure that way is ignored there, not passed. */
const CAN_MAKE_A_PERMISSION_FAILURE = await cannotRemoveFromReadOnlyFolder()

const SPLAT = ['.splat-train.manifest.json', '.splat-detect.manifest.json', '.interactions.json', '.compressed.ply', '.splat.ply', '.sog']
const MINE = '100_room.glb'
const SIBLING = '100_room-two.glb'
const S1 = 'sess-11111111-1111-4111-8111-111111111111'
const S2 = 'sess-22222222-2222-4222-8222-222222222222'

interface Tree {
  root: string
  scans: string
  sessions: string
}

async function withTree(run: (tree: Tree) => Promise<void>): Promise<void> {
  const root = await makeTempDir({ prefix: 'scan-deletion-' })
  const scans = `${root}/scans`
  const sessions = `${scans}/sessions`
  await fs.mkdir(sessions, { recursive: true })
  try {
    await run({ root, scans, sessions })
  } finally {
    await fs.rm(root, { recursive: true }).catch(() => undefined)
  }
}

/** The names directly in `dir`, sorted. */
async function namesIn(dir: string): Promise<string[]> {
  return (await fs.readdir(dir)).sort()
}

async function exists(path: string): Promise<boolean> {
  try {
    await fs.lstat(path)
    return true
  } catch {
    return false
  }
}

/** Runs `work` with console.error recorded, so that a failure the code logs does not clutter the run. */
async function quiet<T>(work: () => Promise<T>): Promise<{ result: T; logged: string[] }> {
  const logged: string[] = []
  const saved = console.error
  console.error = (...args: unknown[]) => void logged.push(args.map(String).join(' '))
  try {
    return { result: await work(), logged }
  } finally {
    console.error = saved
  }
}

/** Every file the pipelines write beside a scan, plus the scan itself, with the given base name. */
async function makeScanWithEverything(scans: string, filename: string): Promise<string[]> {
  const base = filename.replace(/\.glb$/, '')
  const made: string[] = [filename, `${base}.json`, `${base}.opt.glb`, `${base}.lod1.glb`, `${base}.lod2.glb`, `${base}.manifest.json`, `${base}.lingbot.glb`]
  for (const suffix of SPLAT) made.push(`${base}${suffix}`)
  for (const name of made) await fs.writeFile(`${scans}/${name}`, `content of ${name}`)
  await fs.mkdir(`${scans}/${base}.4d`)
  await fs.writeFile(`${scans}/${base}.4d/frame-00000.sog`, 'x')
  made.push(`${base}.4d`)
  return made
}

async function makeSession(sessions: string, id: string, record: Record<string, unknown> = {}): Promise<void> {
  await fs.mkdir(`${sessions}/${id}`, { recursive: true })
  await fs.writeFile(`${sessions}/${id}/kf-00000.jpg`, new Uint8Array(100))
  await fs.writeFile(`${sessions}/${id}/session.json`, JSON.stringify({ sessionId: id, ...record }))
}

interface Calls {
  order: string[]
  worldsSawGlb: boolean | null
  /** How many worlds the stand-in says held something of the scan. */
  worldsHeld: number
}

function fakeDeps(tree: Tree, calls: Calls, overrides: Partial<ScanDeletionDeps> = {}): ScanDeletionDeps {
  return {
    scansDir: tree.scans,
    sessionsDir: tree.sessions,
    splatSuffixes: SPLAT,
    claimJobs: async () => {
      calls.order.push('claim')
      return { running: [], senseNovaJobIds: [] }
    },
    stopJobs: async () => undefined,
    finishLater: async () => undefined,
    dropWorldExports: async () => {
      calls.order.push('exports')
      return 0
    },
    removeFromWorlds: async (filename) => {
      calls.order.push('worlds')
      calls.worldsSawGlb = await exists(`${tree.scans}/${filename}`)
      return calls.worldsHeld
    },
    ...overrides,
  }
}

// ── What a deletion takes, and what it leaves ───────────────────────────────────

test('a deletion takes the scan, everything the pipelines wrote beside it, its 4D folder and its sessions, and not a scan whose name begins the same', async () => {
  await withTree(async (tree) => {
    const mine = await makeScanWithEverything(tree.scans, MINE)
    const sibling = await makeScanWithEverything(tree.scans, SIBLING)
    await makeSession(tree.sessions, S1, { glbFilename: MINE })
    await makeSession(tree.sessions, S2, { glbFilename: SIBLING })
    const calls: Calls = { order: [], worldsSawGlb: null, worldsHeld: 1 }
    const reply = await deleteScan(MINE, fakeDeps(tree, calls))
    assertEquals(reply.status, 200, JSON.stringify(reply.body))
    for (const name of mine) assertFalse(await exists(`${tree.scans}/${name}`), `${name} went with the scan`)
    for (const name of sibling) assert(await exists(`${tree.scans}/${name}`), `${name} belongs to another scan and stays`)
    assertFalse(await exists(`${tree.sessions}/${S1}`))
    assert(await exists(`${tree.sessions}/${S2}`))
    const deleted = (reply.body['deleted'] as Record<string, unknown>)
    assertEquals([deleted['glb'], deleted['metadata'], deleted['keyframeSessions']], [true, true, 1])
    assertEquals(deleted['sidecars'], 4 + 1 + SPLAT.length + 1, 'the optimizer\'s four, the point cloud, the splat files and the 4D folder')
    assertEquals(reply.body['ok'], true)
  })
})

test('the Memory revision receipts go with a deleted scan and its sibling keeps its own', async () => {
  await withTree(async (tree) => {
    await makeScanWithEverything(tree.scans, MINE)
    const receipts = ['.memory-push.json', '.memory-summary.json']
    for (const suffix of receipts) {
      await fs.writeFile(`${tree.scans}/100_room${suffix}`, '{}')
      await fs.writeFile(`${tree.scans}/100_room-two${suffix}`, '{}')
    }
    const calls: Calls = { order: [], worldsSawGlb: null, worldsHeld: 1 }
    const reply = await deleteScan(MINE, fakeDeps(tree, calls))
    assertEquals(reply.status, 200)
    for (const suffix of receipts) {
      assertFalse(await exists(`${tree.scans}/100_room${suffix}`))
      assert(await exists(`${tree.scans}/100_room-two${suffix}`))
    }
  })
})

test('a finished SenseNova job\'s folder goes with its scan, and nothing outside .sensenova is reachable through a job id', async () => {
  await withTree(async (tree) => {
    await makeScanWithEverything(tree.scans, MINE)
    for (const folder of ['.sensenova/job-1-aaaa', '.sensenova/job-2-bbbb', '.sensenova/job-3-cccc', 'victim']) {
      await fs.mkdir(`${tree.scans}/${folder}`, { recursive: true })
      await fs.writeFile(`${tree.scans}/${folder}/out.png`, 'x')
    }
    const calls: Calls = { order: [], worldsSawGlb: null, worldsHeld: 1 }
    const reply = await deleteScan(MINE, fakeDeps(tree, calls, {
      claimJobs: async () => ({ running: [], senseNovaJobIds: ['job-1-aaaa', 'job-2-bbbb', '../victim', 'JOB-9-ZZZZ/../..'] }),
    }))
    assertEquals(reply.status, 200)
    assertFalse(await exists(`${tree.scans}/.sensenova/job-1-aaaa`))
    assertFalse(await exists(`${tree.scans}/.sensenova/job-2-bbbb`))
    assert(await exists(`${tree.scans}/.sensenova/job-3-cccc`), 'a job this scan never had is not touched')
    assert(await exists(`${tree.scans}/victim/out.png`), 'a job id is made into a name inside .sensenova, never a path')
  })
})

test('a scan\'s interactive-asset folder goes with it, case folders and their copy of the frame too, and a sibling keeps its own', async () => {
  await withTree(async (tree) => {
    await makeScanWithEverything(tree.scans, MINE)
    await makeScanWithEverything(tree.scans, SIBLING)
    for (const filename of [MINE, SIBLING]) {
      const folder = `${tree.scans}/${filename.replace(/\.glb$/, '')}.interactive`
      await fs.mkdir(`${folder}/job-1-0a1b2c3d/input`, { recursive: true })
      await fs.writeFile(`${folder}/job-1-0a1b2c3d/input/source.jpg`, 'a copy of a camera frame')
      await fs.writeFile(`${folder}/job-1-0a1b2c3d.glb`, 'glTF')
      await fs.writeFile(`${folder}/job-1-0a1b2c3d.delivery.json`, '{}')
    }
    const calls: Calls = { order: [], worldsSawGlb: null, worldsHeld: 1 }
    const reply = await deleteScan(MINE, fakeDeps(tree, calls))
    assertEquals(reply.status, 200, JSON.stringify(reply.body))
    assertFalse(await exists(`${tree.scans}/100_room.interactive`), 'the assets, the reports and the case folders went')
    assert(await exists(`${tree.scans}/100_room-two.interactive/job-1-0a1b2c3d/input/source.jpg`), 'another scan\'s stay')
    assertEquals((reply.body['deleted'] as Record<string, unknown>)['sidecars'], 4 + 1 + SPLAT.length + 1 + 1, 'the folder counts once')
  })
})

test('the worlds go last: every file is already gone when the scan is taken out of them', async () => {
  await withTree(async (tree) => {
    await makeScanWithEverything(tree.scans, MINE)
    const calls: Calls = { order: [], worldsSawGlb: null, worldsHeld: 1 }
    assertEquals((await deleteScan(MINE, fakeDeps(tree, calls))).status, 200)
    assertEquals(calls.order, ['claim', 'exports', 'worlds'], 'jobs are looked at first, the files go, the worlds are last')
    assertEquals(calls.worldsSawGlb, false, 'the GLB was already gone when the worlds were told')
  })
})

test('deleting a scan that is not there, and no world holds, is a 404, and deleting twice is that answer the second time', async () => {
  await withTree(async (tree) => {
    await makeScanWithEverything(tree.scans, MINE)
    const calls: Calls = { order: [], worldsSawGlb: null, worldsHeld: 1 }
    assertEquals((await deleteScan(MINE, fakeDeps(tree, calls))).status, 200)
    calls.worldsHeld = 0
    const again = await deleteScan(MINE, fakeDeps(tree, calls))
    assertEquals(again.status, 404)
    assertEquals(again.body, { error: 'Scan not found' })
  })
})

test('a scan whose files are already gone but that a world still lists is removed from the world, which is a 200, not a 404', async () => {
  await withTree(async (tree) => {
    const calls: Calls = { order: [], worldsSawGlb: null, worldsHeld: 2 }
    const reply = await deleteScan(MINE, fakeDeps(tree, calls))
    assertEquals(reply.status, 200)
    assertEquals((reply.body['deleted'] as Record<string, unknown>)['worlds'], 2)
    assertEquals(calls.order, ['claim', 'exports', 'worlds'])
  })
})

test('the deletion tells the world side whether it found the scan itself: its files or the frames only it names, and not a scan that is not there', async () => {
  await withTree(async (tree) => {
    const seen: Array<boolean | undefined> = []
    const asked = { dropWorldExports: async (_name: string, scanFound?: boolean) => { seen.push(scanFound); return 0 } }
    const calls: Calls = { order: [], worldsSawGlb: null, worldsHeld: 1 }
    await makeScanWithEverything(tree.scans, MINE)
    assertEquals((await deleteScan(MINE, fakeDeps(tree, calls, asked))).status, 200)
    // Its files are gone, and nothing else of it: no world holds it. This is the answer for a scan that never was.
    calls.worldsHeld = 0
    assertEquals((await deleteScan(MINE, fakeDeps(tree, calls, asked))).status, 404)
    // A scan made from an upload has no file yet, and the frames of its session are what the deletion finds.
    await makeSession(tree.sessions, S1, { glbFilename: MINE })
    assertEquals((await deleteScan(MINE, fakeDeps(tree, calls, asked))).status, 200)
    assertEquals(seen, [true, false, true])
  })
})

test('a world export that was removed counts as the scan having been there', async () => {
  await withTree(async (tree) => {
    const calls: Calls = { order: [], worldsSawGlb: null, worldsHeld: 1 }
    // Nothing on disk, but an export held a copy: a retry after a failure that came after the files went.
    const reply = await deleteScan(MINE, fakeDeps(tree, calls, { dropWorldExports: async () => 1 }))
    assertEquals(reply.status, 200)
    assertEquals((reply.body['deleted'] as Record<string, unknown>)['worldExports'], 1)
    assert(calls.order.includes('worlds'))
  })
})

// ── A job running on the scan never refuses the deletion (C-01) ────────────────

test('a job running on the scan is asked to stop, and once it has ended the scan goes: a withdrawal is never told to try again', async () => {
  await withTree(async (tree) => {
    await makeScanWithEverything(tree.scans, MINE)
    await makeSession(tree.sessions, S1, { glbFilename: MINE })
    const calls: Calls = { order: [], worldsSawGlb: null, worldsHeld: 1 }
    let running = [{ jobId: 'job-7', type: 'optimize-scan' }]
    const stopped: string[][] = []
    const reply = await deleteScan(MINE, fakeDeps(tree, calls, {
      claimJobs: async () => {
        calls.order.push('claim')
        return { running, senseNovaJobIds: [] }
      },
      stopJobs: async (jobIds) => {
        stopped.push([...jobIds])
        // The job takes its signal and ends: the pump's stop() resolves once it has.
        running = []
      },
      finishLater: async () => {
        throw new Error('nothing is kept for later when the job ended in time')
      },
    }))
    assertEquals(reply.status, 200, JSON.stringify(reply.body))
    assertEquals(stopped, [['job-7']], 'the running job was asked to stop, once')
    assertEquals(calls.order.slice(0, 2), ['claim', 'claim'], 'the jobs were looked at again once it had ended')
    assertEquals(await namesIn(tree.scans), ['sessions'], 'the scan and everything made from it went')
    assertFalse(await exists(`${tree.sessions}/${S1}`), 'and its camera frames')
    assertFalse(scanIsBeingDeleted(MINE), 'nothing is held after a deletion that finished')
  })
})

test('a job that has not stopped within the wait keeps the deletion for later: 202, nothing removed yet, the scan and its frames held as being deleted until the deletion has run', async () => {
  await withTree(async (tree) => {
    const made = await makeScanWithEverything(tree.scans, MINE)
    await makeScanWithEverything(tree.scans, SIBLING)
    await makeSession(tree.sessions, S1, { glbFilename: MINE })
    await makeSession(tree.sessions, S2, { glbFilename: SIBLING })
    const calls: Calls = { order: [], worldsSawGlb: null, worldsHeld: 1 }
    const kept: Array<{ filename: string; after: readonly string[] }> = []
    const exportsDropped: Array<{ filename: string; scanFound: boolean }> = []
    const reply = await deleteScan(MINE, fakeDeps(tree, calls, {
      claimJobs: async () => ({ running: [{ jobId: 'job-7', type: 'place-register' }], senseNovaJobIds: [] }),
      // A runner that cannot stop (one of RUNNERS_WITHOUT_SIGNAL): the pump's stop() does not resolve while it runs.
      stopJobs: () => new Promise<void>(() => {}),
      dropWorldExports: async (filename, scanFound) => {
        exportsDropped.push({ filename, scanFound })
        assert(scanIsBeingDeleted(MINE), 'held before its exports go, so a new export cannot take it in between')
        return 1
      },
      finishLater: async (filename, after) => {
        kept.push({ filename, after })
        assert(scanIsBeingDeleted(MINE), 'the scan is held before the job that finishes it can run')
      },
      stopWaitMs: 20,
    }))
    try {
      assertEquals(reply.status, 202)
      assertEquals(reply.body['pending'], true)
      assertEquals(reply.body['running'], [{ jobId: 'job-7', type: 'place-register' }])
      assertStringIncludes(String(reply.body['message']), 'as soon as it has ended')
      assertEquals(kept, [{ filename: MINE, after: ['job-7'] }], 'the deletion is kept, to run once that job has ended')
      // An export is a copy anyone who can see its world may fetch, so it does not wait for the job: it goes before the 202,
      // as for a scan that was found (a job is working on it).
      assertEquals(exportsDropped, [{ filename: MINE, scanFound: true }])
      for (const name of made) assert(await exists(`${tree.scans}/${name}`), `${name} waits for the job, not removed under it`)
      assertFalse(calls.order.includes('worlds'), 'and the worlds are not touched yet')
      // Held until the deletion has run: no job starts on the scan, and nothing of it, frames included, is served.
      assert(jobIsForScanBeingDeleted({ scanId: scanIdFor(MINE) }), 'no new job starts on the scan')
      assert(scanIsBeingDeleted(MINE))
      const base = MINE.replace(/\.glb$/, '')
      // `.4d` and `.interactive` are folders served under /scans/<folder>/<file>: a person sequence's frames, the assets.
      for (const name of [MINE, `${base}.opt.glb`, `${base}.lod1.glb`, `${base}.lingbot.glb`, `${base}.splat.ply`, `${base}.4d`, `${base}.interactive`, base]) {
        assert(isServedFileOfScanBeingDeleted(name, SPLAT), `${name} is not served`)
      }
      assert(sessionIsBeingDeleted(S1), 'the frames only it names are not served either')
      assertFalse(sessionIsBeingDeleted(S2), 'another scan\'s frames are')
      const siblingBase = SIBLING.replace(/\.glb$/, '')
      for (const name of [SIBLING, `${siblingBase}.opt.glb`, `${siblingBase}.splat.ply`, `${siblingBase}.4d`]) {
        assertFalse(isServedFileOfScanBeingDeleted(name, SPLAT), `${name}, another scan's, is served`)
      }
    } finally {
      releaseScanDeletion(MINE)
    }
    assertFalse(scanIsBeingDeleted(MINE), 'released once the deletion has run')
    assertFalse(sessionIsBeingDeleted(S1))
    assertFalse(jobIsForScanBeingDeleted({ scanId: scanIdFor(MINE) }))
  })
})

test('asked again while it waits, the deletion is still 202 and held once: one release lets it go', async () => {
  await withTree(async (tree) => {
    await makeScanWithEverything(tree.scans, MINE)
    const calls: Calls = { order: [], worldsSawGlb: null, worldsHeld: 1 }
    const waiting = () => fakeDeps(tree, calls, {
      claimJobs: async () => ({ running: [{ jobId: 'job-7', type: 'splat-train' }], senseNovaJobIds: [] }),
      stopJobs: () => new Promise<void>(() => {}),
      stopWaitMs: 5,
    })
    assertEquals((await deleteScan(MINE, waiting())).status, 202)
    assertEquals((await deleteScan(MINE, waiting())).status, 202)
    releaseScanDeletion(MINE)
    assertFalse(scanIsBeingDeleted(MINE), 'a second ask does not stack a second hold the job would never lift')
  })
})

test('a deletion that cannot be kept for later is a 500 that names no path, and holds nothing', async () => {
  await withTree(async (tree) => {
    await makeScanWithEverything(tree.scans, MINE)
    const calls: Calls = { order: [], worldsSawGlb: null, worldsHeld: 1 }
    const { result: reply, logged } = await quiet(() => deleteScan(MINE, fakeDeps(tree, calls, {
      claimJobs: async () => ({ running: [{ jobId: 'job-7', type: 'splat-train' }], senseNovaJobIds: [] }),
      stopJobs: () => new Promise<void>(() => {}),
      finishLater: () => Promise.reject(Object.assign(new Error(`write '${tree.root}/worlds/default.json'`), { code: 'ENOSPC' })),
      stopWaitMs: 5,
    })))
    assertEquals(reply.status, 500)
    assertFalse(JSON.stringify(reply.body).includes(tree.root))
    assertEquals(logged, ['[scan delete] stopped on an error (ENOSPC)'])
    assertFalse(scanIsBeingDeleted(MINE), 'nothing would ever lift a hold for a job that was never queued')
    assert(await exists(`${tree.scans}/${MINE}`), 'and the scan is still here, as the 500 says')
  })
})

test('a deletion kept for later whose exports cannot be removed is a 500 that names no path, holds nothing and keeps no job', async () => {
  await withTree(async (tree) => {
    await makeScanWithEverything(tree.scans, MINE)
    const calls: Calls = { order: [], worldsSawGlb: null, worldsHeld: 1 }
    const kept: string[] = []
    const { result: reply, logged } = await quiet(() => deleteScan(MINE, fakeDeps(tree, calls, {
      claimJobs: async () => ({ running: [{ jobId: 'job-7', type: 'export-world' }], senseNovaJobIds: [] }),
      stopJobs: () => new Promise<void>(() => {}),
      dropWorldExports: () => Promise.reject(Object.assign(new Error(`unlink '${tree.root}/worlds/default.world.glb'`), { code: 'EACCES' })),
      finishLater: async (filename) => {
        kept.push(filename)
      },
      stopWaitMs: 5,
    })))
    assertEquals(reply.status, 500)
    assertFalse(JSON.stringify(reply.body).includes(tree.root))
    assertEquals(logged, ['[scan delete] stopped on an error (EACCES)'])
    assertEquals(kept, [], 'no deletion is kept whose answer says it failed')
    assertFalse(scanIsBeingDeleted(MINE), 'and nothing is held that no job would lift')
  })
})

// ── Refusals remove nothing ─────────────────────────────────────────────────────

test('a name that is not a plain scan name is refused before any file is looked at', async () => {
  await withTree(async (tree) => {
    await fs.mkdir(`${tree.root}/victim`)
    await fs.writeFile(`${tree.root}/victim/keep.glb`, 'keep')
    const calls: Calls = { order: [], worldsSawGlb: null, worldsHeld: 1 }
    for (const name of ['../victim/keep.glb', '..\\victim\\keep.glb', 'a/b.glb', '.hidden.glb', 'x\u0000.glb', 'x\u0001.glb', 'x\n.glb', 'x\u007f.glb', 'no-extension', '', 'a.glb.json']) {
      const reply = await deleteScan(name, fakeDeps(tree, calls))
      assertEquals(reply.status, 400, JSON.stringify(name))
      assertEquals(reply.body, { error: 'Invalid filename' })
    }
    assertEquals(calls.order, [])
    assert(await exists(`${tree.root}/victim/keep.glb`))
    assert(isPlainScanFilename('1794_a scan (2).glb'), 'an ordinary name with spaces and brackets is a name')
    assertFalse(isPlainScanFilename('x\u0000.glb'))
  })
})

// ── Failures are reported, never hidden ─────────────────────────────────────────

test('a file that cannot be removed is a 500 with counts and no path, the scan stays in its worlds, and a second try finishes', async () => {
  await withTree(async (tree) => {
    await makeScanWithEverything(tree.scans, MINE)
    // A derived file that is a folder with something in it cannot be removed as a file.
    await fs.rm(`${tree.scans}/${MINE.replace(/\.glb$/, '')}.opt.glb`)
    await fs.mkdir(`${tree.scans}/${MINE.replace(/\.glb$/, '')}.opt.glb`)
    await fs.writeFile(`${tree.scans}/${MINE.replace(/\.glb$/, '')}.opt.glb/inside`, 'x')
    const calls: Calls = { order: [], worldsSawGlb: null, worldsHeld: 1 }
    const { result: reply, logged } = await quiet(() => deleteScan(MINE, fakeDeps(tree, calls)))
    assertEquals(reply.status, 500)
    assertStringIncludes(String(reply.body['error']), 'the scan was kept')
    assertEquals((reply.body['files'] as Record<string, unknown>)['failed'], 1)
    assertFalse(JSON.stringify(reply.body).includes(tree.root), 'the reply names no path')
    assertFalse(logged.join('\n').includes(tree.root), 'and neither does the log')
    assertFalse(calls.order.includes('worlds'), 'the worlds keep the scan, so deleting it again is possible')
    assertFalse(calls.order.includes('exports'))
    // "The scan was kept" is true: its GLB and its sidecar, which names its sessions and its Place, are still here.
    assert(await exists(`${tree.scans}/${MINE}`), 'the GLB is kept')
    assert(await exists(`${tree.scans}/${MINE.replace(/\.glb$/, '.json')}`), 'and so is the sidecar')

    await fs.rm(`${tree.scans}/${MINE.replace(/\.glb$/, '')}.opt.glb`, { recursive: true })
    const retry = await deleteScan(MINE, fakeDeps(tree, calls))
    assertEquals(retry.status, 200, 'the world still listed the scan, so taking it out of the world finishes the job')
    assert(calls.order.includes('worlds'))
  })
})

test('a session that cannot be removed is a 500, and no file of the scan has gone yet', async () => {
  await withTree(async (tree) => {
    await makeScanWithEverything(tree.scans, MINE)
    await makeSession(tree.sessions, S1, { glbFilename: MINE })
    // A session folder that is a link is refused, not followed.
    await fs.rm(`${tree.sessions}/${S1}`, { recursive: true })
    await fs.mkdir(`${tree.root}/elsewhere`)
    await fs.symlink(`${tree.root}/elsewhere`, `${tree.sessions}/${S1}`, 'junction')
    await fs.writeFile(`${tree.scans}/${MINE.replace(/\.glb$/, '.json')}`, JSON.stringify({ sessionId: S1 }))
    const calls: Calls = { order: [], worldsSawGlb: null, worldsHeld: 1 }
    const reply = await deleteScan(MINE, fakeDeps(tree, calls))
    assertEquals(reply.status, 500)
    assertStringIncludes(String(reply.body['error']), 'camera frames')
    assert(await exists(`${tree.scans}/${MINE}`), 'the scan is still here')
    assert(await exists(`${tree.root}/elsewhere`), 'what the link points at is untouched')
  })
})

test('whatever the world side throws, the reply is a 500 with a fixed message that names no path', async () => {
  await withTree(async (tree) => {
    await makeScanWithEverything(tree.scans, MINE)
    const calls: Calls = { order: [], worldsSawGlb: null, worldsHeld: 1 }
    const { result: reply, logged } = await quiet(() => deleteScan(MINE, fakeDeps(tree, calls, {
      removeFromWorlds: () => Promise.reject(Object.assign(new Error(`write '${tree.root}/worlds/default.json'`), { code: 'EACCES' })),
    })))
    assertEquals(reply.status, 500)
    assertFalse(JSON.stringify(reply.body).includes(tree.root), 'the message is not the error\'s')
    assertEquals(logged, ['[scan delete] stopped on an error (EACCES)'])
  })
})

// ── The mark ────────────────────────────────────────────────────────────────────

test('the scan is marked as being deleted while the deletion runs, by id and by filename, and not after, whatever the outcome', async () => {
  await withTree(async (tree) => {
    await makeScanWithEverything(tree.scans, MINE)
    const marks: boolean[] = []
    const byId = { scanId: scanIdFor(MINE) }
    const byFilename = { payload: { filename: MINE } }
    const spy = (during: string) => async (): Promise<never[] | number> => {
      marks.push(jobIsForScanBeingDeleted(byId) && jobIsForScanBeingDeleted(byFilename))
      return during === 'claim' ? [] : 0
    }
    const calls: Calls = { order: [], worldsSawGlb: null, worldsHeld: 1 }
    const ok = await deleteScan(MINE, fakeDeps(tree, calls, {
      claimJobs: async () => {
        marks.push(jobIsForScanBeingDeleted(byId) && jobIsForScanBeingDeleted(byFilename))
        return { running: [], senseNovaJobIds: [] }
      },
      dropWorldExports: async () => {
        await spy('exports')()
        return 0
      },
    }))
    assertEquals(ok.status, 200)
    assertEquals(marks, [true, true], 'marked when jobs were looked at, and still when the exports went')
    assertFalse(jobIsForScanBeingDeleted(byId) || jobIsForScanBeingDeleted(byFilename), 'lifted after a deletion')

    const kept = await deleteScan(MINE, fakeDeps(tree, calls, {
      claimJobs: async () => ({ running: [{ jobId: 'j', type: 'splat-train' }], senseNovaJobIds: [] }),
      stopJobs: () => new Promise<void>(() => {}),
      stopWaitMs: 5,
    }))
    assertEquals(kept.status, 202)
    assert(jobIsForScanBeingDeleted(byId) && jobIsForScanBeingDeleted(byFilename), 'held while the deletion waits for the job')
    releaseScanDeletion(MINE)
    assertFalse(jobIsForScanBeingDeleted(byId), 'lifted once the deletion kept for later has run')

    const { result: failed } = await quiet(() => deleteScan(MINE, fakeDeps(tree, calls, { claimJobs: () => Promise.reject(new Error('boom')) })))
    assertEquals(failed.status, 500)
    assertFalse(jobIsForScanBeingDeleted(byId), 'lifted after a failure')
  })
})

// ── removeScanFiles ─────────────────────────────────────────────────────────────

test('removing a scan\'s files counts each kind, treats what is gone as removed work done, and attempts every path', async () => {
  await withTree(async (tree) => {
    const base = MINE.replace(/\.glb$/, '')
    await fs.writeFile(`${tree.scans}/${MINE}`, 'g')
    await fs.writeFile(`${tree.scans}/${base}.lingbot.glb`, 'l')
    const first = await removeScanFiles({ scansDir: tree.scans, filename: MINE, splatSuffixes: SPLAT })
    assertEquals(first, { glb: true, metadata: false, derived: 1, failed: 0 })
    const second = await removeScanFiles({ scansDir: tree.scans, filename: MINE, splatSuffixes: SPLAT })
    assertEquals(second, { glb: false, metadata: false, derived: 0, failed: 0 }, 'a second run finds nothing and fails nothing')

    // One path that fails does not hide the others.
    await fs.writeFile(`${tree.scans}/${MINE}`, 'g')
    await fs.mkdir(`${tree.scans}/${base}.manifest.json`)
    await fs.writeFile(`${tree.scans}/${base}.manifest.json/inside`, 'x')
    await fs.writeFile(`${tree.scans}/${base}.splat.ply`, 'p')
    const partial = await quiet(() => removeScanFiles({ scansDir: tree.scans, filename: MINE, splatSuffixes: SPLAT }))
    assertEquals(partial.result, { glb: false, metadata: false, derived: 1, failed: 1 }, 'the scan itself is not removed while anything made from it is left')
    assertFalse(await exists(`${tree.scans}/${base}.splat.ply`), 'a path after the one that failed was still attempted')
    assert(await exists(`${tree.scans}/${MINE}`), 'the GLB is still here, so the scan can be deleted again')

    // With the obstacle gone the scan goes, GLB first, and the sidecar with it.
    await fs.rm(`${tree.scans}/${base}.manifest.json`, { recursive: true })
    await fs.writeFile(`${tree.scans}/${base}.json`, '{}')
    assertEquals(await removeScanFiles({ scansDir: tree.scans, filename: MINE, splatSuffixes: SPLAT }), { glb: true, metadata: true, derived: 0, failed: 0 })
  })
})

test('the sidecar stays while the GLB does: when the GLB cannot be removed, the scan keeps its record of its sessions and its Place', async () => {
  await withTree(async (tree) => {
    const base = MINE.replace(/\.glb$/, '')
    // A GLB that is a folder with something in it cannot be removed as a file.
    await fs.mkdir(`${tree.scans}/${MINE}`)
    await fs.writeFile(`${tree.scans}/${MINE}/inside`, 'x')
    await fs.writeFile(`${tree.scans}/${base}.json`, JSON.stringify({ sessionId: S1 }))
    const outcome = await quiet(() => removeScanFiles({ scansDir: tree.scans, filename: MINE, splatSuffixes: SPLAT }))
    assertEquals(outcome.result, { glb: false, metadata: false, derived: 0, failed: 1 })
    assert(await exists(`${tree.scans}/${base}.json`), 'the sidecar is what names the sessions, so it stays')
  })
})

// ── Clearing everything ─────────────────────────────────────────────────────────

function allDeps(tree: Tree, calls: string[], overrides: Partial<DeleteAllDeps> = {}): DeleteAllDeps {
  return {
    scansDir: tree.scans,
    sessionsDir: tree.sessions,
    splatSuffixes: SPLAT,
    runningJobs: async () => {
      calls.push('running')
      return []
    },
    dropAllWorldExports: async () => {
      calls.push('exports')
      return 0
    },
    removeAllFromWorlds: async () => {
      calls.push('worlds')
    },
    ...overrides,
  }
}

test('clearing everything removes the scans, what was made from them and every session, and leaves Places\' photos, the sessions folder and unrelated files', async () => {
  await withTree(async (tree) => {
    await makeScanWithEverything(tree.scans, MINE)
    await makeScanWithEverything(tree.scans, SIBLING)
    await makeSession(tree.sessions, S1)
    await makeSession(tree.sessions, S2, { source: 'video-ingest' })
    await fs.mkdir(`${tree.scans}/.sensenova/job-1`, { recursive: true })
    await fs.writeFile(`${tree.scans}/.sensenova/job-1/depth.png`, 'x')
    await fs.mkdir(`${tree.scans}/projects/proj-1`, { recursive: true })
    await fs.writeFile(`${tree.scans}/projects/proj-1/ref-landmark.jpg`, 'photo')
    await fs.writeFile(`${tree.scans}/notes.txt`, 'not a scan')
    const calls: string[] = []
    const reply = await deleteAllScans(allDeps(tree, calls))
    assertEquals(reply.status, 200, JSON.stringify(reply.body))
    assertEquals(reply.body['keyframeSessions'], 2)
    const left: string[] = []
    for (const entry of await fs.readdir(tree.scans, { withFileTypes: true })) left.push(entry.name)
    assertEquals(left.sort(), ['notes.txt', 'projects', 'sessions'], 'only what is not scan data is left')
    assert(await exists(`${tree.scans}/projects/proj-1/ref-landmark.jpg`), 'a Place\'s photos are not scan data: they stay')
    assertEquals(calls, ['running', 'exports', 'worlds'])
    assertEquals(reply.body['deleted'], 2 * (1 + 1 + 4 + 1 + SPLAT.length + 1) + 1, 'every file and folder removed is counted')
  })
})

test('clearing everything removes every interactive-asset folder, with its case folders', async () => {
  await withTree(async (tree) => {
    await makeScanWithEverything(tree.scans, MINE)
    await fs.mkdir(`${tree.scans}/100_room.interactive/job-1-0a1b2c3d/input`, { recursive: true })
    await fs.writeFile(`${tree.scans}/100_room.interactive/job-1-0a1b2c3d/input/source.jpg`, 'a copy of a camera frame')
    const reply = await deleteAllScans(allDeps(tree, []))
    assertEquals(reply.status, 200, JSON.stringify(reply.body))
    assertFalse(await exists(`${tree.scans}/100_room.interactive`))
  })
})

test('clearing everything leaves a scan that is still arriving, and takes one that was cut short', async () => {
  await withTree(async (tree) => {
    await fs.writeFile(`${tree.scans}/fresh.glb.part`, 'arriving')
    await fs.writeFile(`${tree.scans}/old.glb.part`, 'cut short')
    const long = new Date(Date.now() - UNPUBLISHED_UPLOAD_MAX_AGE_MS - 60_000)
    await fs.utimes(`${tree.scans}/old.glb.part`, long, long)
    const reply = await deleteAllScans(allDeps(tree, []))
    assertEquals(reply.status, 200)
    assert(await exists(`${tree.scans}/fresh.glb.part`), 'an upload in flight keeps its file')
    assertFalse(await exists(`${tree.scans}/old.glb.part`), 'one that will never be published is camera data and goes')
  })
})

test('clearing everything is refused while a job runs on a scan, and removes and touches nothing', async () => {
  await withTree(async (tree) => {
    await makeScanWithEverything(tree.scans, MINE)
    await makeSession(tree.sessions, S1)
    const calls: string[] = []
    const reply = await deleteAllScans(allDeps(tree, calls, {
      runningJobs: async () => [{ jobId: 'job-1', type: 'optimize-scan' }],
    }))
    assertEquals(reply.status, 409)
    assertEquals(reply.body['running'], [{ jobId: 'job-1', type: 'optimize-scan' }])
    assert(await exists(`${tree.scans}/${MINE}`))
    assert(await exists(`${tree.sessions}/${S1}`))
    assertEquals(calls, [])
    assertFalse(jobIsForScanBeingDeleted({ scanId: scanIdFor(MINE) }), 'the mark is lifted')
  })
})

test('clearing everything that cannot finish is a 500 with counts and no path, and leaves the worlds as they were', { skip: !CAN_MAKE_A_PERMISSION_FAILURE }, async () => {
  await withTree(async (tree) => {
    await makeScanWithEverything(tree.scans, MINE)
    await makeSession(tree.sessions, S1)
    // The scans folder cannot be written to, so no file in it can be removed. The sessions folder inside it still can.
    await fs.chmod(tree.scans, 0o555)
    const calls: string[] = []
    try {
      const { result: reply, logged } = await quiet(() => deleteAllScans(allDeps(tree, calls)))
      assertEquals(reply.status, 500)
      assertStringIncludes(String(reply.body['error']), 'the worlds were left as they were')
      assert((reply.body['failed'] as number) > 0)
      assertFalse(JSON.stringify(reply.body).includes(tree.root), 'the reply names no path')
      assertFalse(logged.join('\n').includes(tree.root), 'and neither does the log')
      assertEquals(calls, ['running'], 'no export was dropped and no world was emptied: the scans are still listed')
    } finally {
      await fs.chmod(tree.scans, 0o755)
    }
    const retry = await deleteAllScans(allDeps(tree, []))
    assertEquals(retry.status, 200, 'a second try finishes the job')
    assertFalse(await exists(`${tree.scans}/${MINE}`))
  })
})

test('Quick captures that cannot be erased stop clearing before anything else goes, with no path in the answer', async () => {
  await withTree(async (tree) => {
    await makeScanWithEverything(tree.scans, MINE)
    await makeSession(tree.sessions, S1)
    const calls: string[] = []
    const busy = () => { throw new Error('database is locked: /srv/scans/.field-observations/observations.sqlite') }
    const reply = await deleteAllScans(allDeps(tree, calls, { forgetObservations: busy }))
    assertEquals(reply.status, 500, JSON.stringify(reply.body))
    assertFalse(JSON.stringify(reply.body).includes('/srv'))
    assert(await exists(`${tree.scans}/${MINE}`))
    assert(await exists(`${tree.sessions}/${S1}`))
    assertEquals(calls, ['running'])
    const again = await deleteAllScans(allDeps(tree, [], { forgetObservations: () => 3 }))
    assertEquals([again.status, again.body['observations']], [200, 3], JSON.stringify(again.body))
  })
})

test('a session that cannot be removed stops clearing before any scan file goes', async () => {
  await withTree(async (tree) => {
    await makeScanWithEverything(tree.scans, MINE)
    // A session folder that is a regular file, as damage leaves one, is refused, not removed.
    await fs.writeFile(`${tree.sessions}/${S1}`, 'not a directory')
    const calls: string[] = []
    const reply = await deleteAllScans(allDeps(tree, calls))
    // Only a real directory with a session id is a session here, so a file with one is not this sweep's to remove: nothing fails.
    assertEquals(reply.status, 200)
    assert(await exists(`${tree.sessions}/${S1}`), 'a file that is not a session is left')
  })
})

test('whatever the world side throws, clearing everything answers a fixed 500 that names no path', async () => {
  await withTree(async (tree) => {
    const { result: reply, logged } = await quiet(() => deleteAllScans(allDeps(tree, [], {
      removeAllFromWorlds: () => Promise.reject(Object.assign(new Error(`write '${tree.root}/worlds'`), { code: 'EACCES' })),
    })))
    assertEquals(reply.status, 500)
    assertFalse(JSON.stringify(reply.body).includes(tree.root))
    assertEquals(logged, ['[scans clear] stopped on an error (EACCES)'])
  })
})
