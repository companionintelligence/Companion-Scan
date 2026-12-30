/**
 * server/world/scan_replace.ts: which upload is stored over which scan, what its sidecar keeps from the earlier one, and that
 * the scan is listed at every step, keeps what was made from it, and can be put back. The route as wired is in
 * scan_resave_route.test.ts.
 */
import { assert, assertEquals } from './assert.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import {
  KEPT_RECORD_SUFFIX,
  mergeReplacementSidecar,
  REPLACED_DIR,
  REPLACED_KEEP_MS,
  sameGeometry,
  ScanReplacements,
  scanReplacedByUpload,
  stableDetectionIds,
} from '../../../server/world/scan_replace.ts'
import * as fs from 'node:fs/promises'
import { test, type TestContext } from 'node:test'

const SESSION = 'sess-1764842400000-abcd1234'
const OTHER_SESSION = 'sess-1764842400001-ef567890'

/** What both copies of one capture say of its geometry: the Quest counts its camera poses, and no points (ScanExport). */
const CAPTURE = { poseCount: 3, pointCount: 0 }
/** A tag's objectId as the Quest mints it (TagBook, a Guid in its "D" form), and as an older web build of the phone does. */
const QUEST_ID = '3f2b8c1e-9d4a-4e6b-8c2f-1a5d7e9b0c34'
const PHONE_ID = 'obj-mj3k9x2a-0123456789abcdef01234567'

interface Dirs {
  root: string
  scansDir: string
  sessionsDir: string
}

async function dirs(): Promise<Dirs> {
  const root = await makeTempDir({ prefix: 'scan-replace-' })
  const scansDir = `${root}/scans`
  const sessionsDir = `${scansDir}/sessions`
  await fs.mkdir(sessionsDir, { recursive: true })
  return { root, scansDir, sessionsDir }
}

async function session(d: Dirs, sessionId: string, record: Record<string, unknown>): Promise<void> {
  await fs.mkdir(`${d.sessionsDir}/${sessionId}`, { recursive: true })
  await fs.writeFile(`${d.sessionsDir}/${sessionId}/session.json`, JSON.stringify({ sessionId, ...record }))
}

async function scan(d: Dirs, filename: string, bytes: string, sidecar: Record<string, unknown>): Promise<void> {
  await fs.writeFile(`${d.scansDir}/${filename}`, bytes)
  await fs.writeFile(`${d.scansDir}/${filename.replace(/\.glb$/, '.json')}`, JSON.stringify(sidecar))
}

const query = (
  d: Dirs,
  sidecar: Record<string, unknown> | null,
  beingDeleted: (name: string) => boolean = () => false,
  uploader: { sub: string; email: string } | null = null,
) => ({
  scansDir: d.scansDir,
  sessionsDir: d.sessionsDir,
  sidecar,
  isDerived: (name: string) => /\.(opt|lod\d+|lingbot)\.glb$/.test(name),
  beingDeleted,
  uploader,
})

/** A scan's crops folder as `{ file name: text }`, or null when there is none. */
async function cropsOf(d: Dirs, stem: string): Promise<Record<string, string> | null> {
  const dir = `${d.scansDir}/${stem}.crops`
  const names = await fs.readdir(dir).catch(() => null)
  if (!names) return null
  return Object.fromEntries(await Promise.all(names.sort().map(async (name) => [name, await fs.readFile(`${dir}/${name}`, 'utf8')])))
}

async function writeCropFiles(d: Dirs, stem: string, crops: Record<string, string>): Promise<void> {
  await fs.mkdir(`${d.scansDir}/${stem}.crops`, { recursive: true })
  for (const [name, text] of Object.entries(crops)) await fs.writeFile(`${d.scansDir}/${stem}.crops/${name}`, text)
}

const cropBytes = (crops: Record<string, string>): Map<string, Uint8Array> =>
  new Map(Object.entries(crops).map(([objectId, text]) => [objectId, new TextEncoder().encode(text)]))

test('an upload replaces the scan its session was finalized naming, when that scan names the same session', async () => {
  const d = await dirs()
  try {
    await session(d, SESSION, { finalizedAt: '2026-12-04T10:00:00.000Z', glbFilename: '1_quest.glb' })
    await scan(d, '1_quest.glb', 'first', { sessionId: SESSION, projectId: 'p1', ...CAPTURE, detections: [{ objectId: QUEST_ID, label: 'sofa' }] })
    const found = await scanReplacedByUpload(query(d, { sessionId: SESSION, ...CAPTURE, detections: [{ objectId: QUEST_ID, label: 'couch' }] }))
    assertEquals(found?.filename, '1_quest.glb')
    assertEquals(found?.previous['projectId'], 'p1')

    // No session, another session, a scan on its way out: a scan of its own.
    assertEquals(await scanReplacedByUpload(query(d, null)), null)
    assertEquals(await scanReplacedByUpload(query(d, { ...CAPTURE })), null)
    assertEquals(await scanReplacedByUpload(query(d, { sessionId: '../escape', ...CAPTURE })), null)
    assertEquals(await scanReplacedByUpload(query(d, { sessionId: OTHER_SESSION, ...CAPTURE })), null)
    assertEquals(await scanReplacedByUpload(query(d, { sessionId: SESSION, ...CAPTURE }, (name) => name === '1_quest.glb')), null)
  } finally {
    await fs.rm(d.root, { recursive: true, force: true })
  }
})

test('an upload replaces nothing while its session streams, or when the scan it names is gone or another session\'s', async () => {
  const d = await dirs()
  try {
    // Still streaming: the phone's autosave uploads under a session that is finalized only after the upload.
    await session(d, SESSION, { glbFilename: null })
    await scan(d, '1_phone.glb', 'first', { sessionId: SESSION, ...CAPTURE })
    assertEquals(await scanReplacedByUpload(query(d, { sessionId: SESSION, ...CAPTURE })), null)

    await session(d, SESSION, { finalizedAt: '2026-12-04T10:00:00.000Z', glbFilename: '2_gone.glb' })
    assertEquals(await scanReplacedByUpload(query(d, { sessionId: SESSION, ...CAPTURE })), null, 'the scan it names is gone')

    await session(d, SESSION, { finalizedAt: '2026-12-04T10:00:00.000Z', glbFilename: '1_phone.glb' })
    await scan(d, '1_phone.glb', 'first', { sessionId: OTHER_SESSION, ...CAPTURE })
    assertEquals(await scanReplacedByUpload(query(d, { sessionId: SESSION, ...CAPTURE })), null, 'the scan names another session')

    await session(d, SESSION, { finalizedAt: '2026-12-04T10:00:00.000Z', glbFilename: '1_phone.opt.glb' })
    await scan(d, '1_phone.opt.glb', 'derived', { sessionId: SESSION, ...CAPTURE })
    assertEquals(await scanReplacedByUpload(query(d, { sessionId: SESSION, ...CAPTURE })), null, 'a derived file is not a scan')
  } finally {
    await fs.rm(d.root, { recursive: true, force: true })
  }
})

test('a phone that goes on naming a finalized session sends more of the room: a scan of its own, not a resave', async () => {
  const d = await dirs()
  try {
    // keyframes.rotate finalized the session naming the first autosave, and could not open the next one: every later
    // autosave still names it, and carries the room captured since.
    await session(d, SESSION, { finalizedAt: '2026-12-04T10:00:00.000Z', glbFilename: '1_autosave.glb' })
    await scan(d, '1_autosave.glb', 'first', { sessionId: SESSION, poseCount: 40, pointCount: 12000, detections: [] })
    assertEquals(await scanReplacedByUpload(query(d, { sessionId: SESSION, poseCount: 85, pointCount: 26000, detections: [] })), null)
    assertEquals(await scanReplacedByUpload(query(d, { sessionId: SESSION, poseCount: 40, pointCount: 26000, detections: [] })), null)
    assertEquals(await scanReplacedByUpload(query(d, { sessionId: SESSION, detections: [] })), null, 'no counts: no telling it is the same capture')
    assertEquals(
      (await scanReplacedByUpload(query(d, { sessionId: SESSION, poseCount: 40, pointCount: 12000, detections: [] })))?.filename,
      '1_autosave.glb',
      'the same geometry sent again is the same capture',
    )
  } finally {
    await fs.rm(d.root, { recursive: true, force: true })
  }
})

test('a resave whose tags are numbered by their place among the boxes is a scan of its own, since the patches would move', async () => {
  const d = await dirs()
  try {
    // A Quest built before stable ids numbers the boxes it lists: deleting chair_001 makes the old chair_002 the new chair_001.
    await session(d, SESSION, { finalizedAt: '2026-12-04T10:00:00.000Z', glbFilename: '1_quest.glb' })
    const numbered = [{ objectId: 'chair_001', label: 'chair' }, { objectId: 'chair_002', label: 'chair' }]
    await scan(d, '1_quest.glb', 'first', { sessionId: SESSION, ...CAPTURE, detections: numbered })
    assertEquals(await scanReplacedByUpload(query(d, { sessionId: SESSION, ...CAPTURE, detections: [{ objectId: 'chair_001', label: 'chair' }] })), null)

    // Minted ids on both copies: stored over the scan. One numbered id on either copy: not.
    await scan(d, '1_quest.glb', 'first', { sessionId: SESSION, ...CAPTURE, detections: [{ objectId: QUEST_ID, label: 'chair' }] })
    assertEquals((await scanReplacedByUpload(query(d, { sessionId: SESSION, ...CAPTURE, detections: [] })))?.filename, '1_quest.glb')
    assertEquals(
      await scanReplacedByUpload(query(d, { sessionId: SESSION, ...CAPTURE, detections: [{ objectId: QUEST_ID, label: 'chair' }, { objectId: 'lamp_002', label: 'lamp' }] })),
      null,
    )
  } finally {
    await fs.rm(d.root, { recursive: true, force: true })
  }
})

test('same geometry and stable ids, as the checks read them', () => {
  assertEquals(sameGeometry(CAPTURE, { ...CAPTURE }), true)
  assertEquals(sameGeometry(CAPTURE, { ...CAPTURE, poseCount: 4 }), false)
  assertEquals(sameGeometry(CAPTURE, { poseCount: 3 }), false)
  assertEquals(sameGeometry({ poseCount: 3.5, pointCount: 0 }, { poseCount: 3.5, pointCount: 0 }), false, 'a count is a whole number')
  assertEquals(sameGeometry({ poseCount: '3', pointCount: 0 }, { poseCount: '3', pointCount: 0 }), false)
  assertEquals(stableDetectionIds({}), true, 'no tags')
  assertEquals(stableDetectionIds({ detections: [] }), true)
  assertEquals(stableDetectionIds({ detections: [{ objectId: QUEST_ID }, { objectId: QUEST_ID.toUpperCase() }, { objectId: PHONE_ID }] }), true)
  assertEquals(stableDetectionIds({ detections: [{ objectId: 'sofa_001' }] }), false)
  assertEquals(stableDetectionIds({ detections: [{ label: 'sofa' }] }), false, 'no objectId: keyed by its node name')
  assertEquals(stableDetectionIds({ detections: 'sofa' }), false)
})

test('the merged sidecar takes the capture from the new copy and the Place, placement, name and capture time from the earlier one', () => {
  const previous = {
    sessionId: SESSION,
    projectId: 'moved-here',
    floorId: null,
    areaId: 'kitchen',
    projectTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 3, 1],
    calibration: { method: 'two-point' },
    scanName: 'Kitchen',
    capturedAt: '2026-12-04T10:00:00.000Z',
    geoLat: 51.5,
    detections: [{ objectId: 'sofa_001', label: 'sofa' }],
  }
  const next = {
    sessionId: SESSION,
    projectId: 'captured-in',
    floorId: 'f2',
    projectTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 9, 9, 9, 1],
    scanName: 'Quest scan',
    capturedAt: '2026-12-04T10:05:00.000Z',
    geoLat: null,
    detections: [{ objectId: 'sofa_001', label: 'armchair', fields: { colour: { type: 'string', value: 'red' } } }],
    detectionCount: 1,
  }
  const merged = mergeReplacementSidecar(previous, next, '2026-12-04T10:06:00.000Z')
  assertEquals(merged['projectId'], 'moved-here', 'a Place move made on the server is kept')
  assertEquals(merged['floorId'], null, 'a Place field the server cleared stays cleared')
  assertEquals(merged['areaId'], 'kitchen')
  assertEquals(merged['projectTransform'], previous.projectTransform)
  assertEquals(merged['calibration'], previous.calibration)
  assertEquals(merged['scanName'], 'Kitchen')
  assertEquals(merged['capturedAt'], '2026-12-04T10:00:00.000Z')
  assertEquals(merged['geoLat'], 51.5, 'a null in the new copy keeps the earlier value')
  assertEquals(merged['detections'], next.detections, 'the tags are the new copy\'s')
  assertEquals(merged['detectionCount'], 1)
  assertEquals(merged['replacedAt'], '2026-12-04T10:06:00.000Z')
  assertEquals(merged['replacements'], 1)
  assertEquals(mergeReplacementSidecar(merged, next, '2026-12-04T10:07:00.000Z')['replacements'], 2)
})

test('the merged sidecar never takes from the upload what only the server writes: who made the scan, and the replacement count', () => {
  const owner = { sub: 'user-1', email: 'owner@example.com' }
  const forged = { sessionId: SESSION, owner: { sub: 'someone-else', email: 'someone-else@example.com' }, replacedAt: '2030-01-01T00:00:00.000Z', replacements: 99 }
  const kept = mergeReplacementSidecar({ sessionId: SESSION, owner }, forged, '2026-12-04T10:06:00.000Z')
  assertEquals(kept['owner'], owner, 'the earlier copy\'s owner is kept')
  assertEquals(kept['replacedAt'], '2026-12-04T10:06:00.000Z')
  assertEquals(kept['replacements'], 1)
  const none = mergeReplacementSidecar({ sessionId: SESSION }, forged, '2026-12-04T10:06:00.000Z')
  assertEquals(Object.hasOwn(none, 'owner'), false, 'an upload cannot give an ownerless scan an owner: the route sets it')
})

test('replace stores the upload over the scan, never leaves it unlisted, and keeps what was made from it but the optimizer\'s copies', async () => {
  const d = await dirs()
  const replacements = new ScanReplacements({ scansDir: d.scansDir })
  try {
    await scan(d, '1_quest.glb', 'first', { sessionId: SESSION, detections: [{ label: 'sofa' }] })
    const made = ['.opt.glb', '.lod1.glb', '.lod2.glb', '.manifest.json', '.lingbot.glb', '.splat.ply', '.roomplan.json', '.lidar.glb', '.layers.json']
    for (const suffix of made) await fs.writeFile(`${d.scansDir}/1_quest${suffix}`, suffix)

    const seen: string[] = []
    const outcome = await replacements.replace({
      filename: '1_quest.glb',
      bytes: new TextEncoder().encode('second'),
      sidecar: JSON.stringify({ sessionId: SESSION, detections: [{ label: 'armchair' }] }),
      room: null,
      stillTarget: async () => true,
      observe: async (step) => {
        seen.push(step)
        // The GLB is there between every two steps: a world read now would drop the scan's row and its patches.
        await fs.stat(`${d.scansDir}/1_quest.glb`)
      },
    })
    assert(outcome, 'the upload was stored over the scan')
    assertEquals(seen, ['bytes-written', 'kept-aside', 'sidecar-written', 'published'])
    assertEquals(await fs.readFile(`${d.scansDir}/1_quest.glb`, 'utf8'), 'second')
    assertEquals(JSON.parse(await fs.readFile(`${d.scansDir}/1_quest.json`, 'utf8')).detections[0].label, 'armchair')
    for (const suffix of ['.opt.glb', '.lod1.glb', '.lod2.glb', '.manifest.json']) {
      assertEquals(await fs.stat(`${d.scansDir}/1_quest${suffix}`).then(() => true, () => false), false, `${suffix} copies the old tags, so it goes`)
    }
    for (const suffix of ['.lingbot.glb', '.splat.ply', '.roomplan.json', '.lidar.glb', '.layers.json']) {
      assertEquals(await fs.readFile(`${d.scansDir}/1_quest${suffix}`, 'utf8'), suffix, `${suffix} is kept`)
    }
    const top = await fs.readdir(d.scansDir)
    assertEquals(top.filter((name) => name.endsWith('.part') || name.endsWith('.tmp')), [], 'no temporary file is left')
    assert(replacements.isKept('1_quest.glb'))
    // The record beside the copies says which replacement they belong to and when the window ends: a restart reads it.
    assertEquals((await fs.readdir(`${d.scansDir}/${REPLACED_DIR}`)).sort(), ['1_quest.glb', `1_quest.glb${KEPT_RECORD_SUFFIX}`, '1_quest.json'])
    const record = JSON.parse(await fs.readFile(`${d.scansDir}/${REPLACED_DIR}/1_quest.glb${KEPT_RECORD_SUFFIX}`, 'utf8')) as Record<string, unknown>
    assertEquals([record['filename'], record['replacementId'], record['room']], ['1_quest.glb', outcome.replacementId, 'untouched'])
    assert(typeof record['keptUntil'] === 'number' && record['keptUntil'] > Date.now() && record['keptUntil'] <= Date.now() + REPLACED_KEEP_MS)

    // Taken back: the earlier copy is the scan again, and the copy aside is gone.
    assertEquals(await replacements.restore('1_quest.glb'), 'first'.length, 'it gives the size of the scan put back')
    assertEquals(await fs.readFile(`${d.scansDir}/1_quest.glb`, 'utf8'), 'first')
    assertEquals(JSON.parse(await fs.readFile(`${d.scansDir}/1_quest.json`, 'utf8')).detections[0].label, 'sofa')
    assertEquals(replacements.wasUndone(outcome.replacementId), true)
    assertEquals(await fs.readdir(`${d.scansDir}/${REPLACED_DIR}`), [])
    assertEquals(await replacements.restore('1_quest.glb'), null, 'only once')
  } finally {
    await replacements.forgetAll()
    await fs.rm(d.root, { recursive: true, force: true })
  }
})

test('the take-back window is open before the sidecar that says the scan was sent again can be read', async () => {
  // A world read does not wait for an upload: the optimizer's pump reads the worlds on its own. The sidecar the replace writes
  // says `replacements` > 0, and dropWhatResavesDropped (server/main.ts) takes what Things filed from a tag the new copy no
  // longer lists unless isKept(filename) says the copy aside can still be put back. A read that found the new sidecar before the
  // window was registered dropped the Thing at once, though the take-back it was kept for could still ask for it. Under load the
  // gap was wide enough to hit: tests/unit/server/scan_resave_route.test.ts failed on a CI runner and on a busy Mac.
  const d = await dirs()
  const replacements = new ScanReplacements({ scansDir: d.scansDir })
  try {
    await scan(d, '1_quest.glb', 'first', { sessionId: SESSION, detections: [{ label: 'sofa' }] })
    const kept: Record<string, boolean> = {}
    const sidecarSaysResent: Record<string, boolean> = {}
    const outcome = await replacements.replace({
      filename: '1_quest.glb',
      bytes: new TextEncoder().encode('second'),
      sidecar: JSON.stringify({ sessionId: SESSION, replacements: 1, detections: [{ label: 'armchair' }] }),
      room: null,
      stillTarget: async () => true,
      observe: async (step) => {
        kept[step] = replacements.isKept('1_quest.glb')
        sidecarSaysResent[step] = Number(JSON.parse(await fs.readFile(`${d.scansDir}/1_quest.json`, 'utf8')).replacements) > 0
      },
    })
    assert(outcome, 'the upload was stored over the scan')
    // At every step from which a reader can see the new sidecar, the window is already open.
    for (const step of Object.keys(sidecarSaysResent)) {
      if (sidecarSaysResent[step]) assert(kept[step], `a reader at step "${step}" finds the sidecar saying the scan was sent again and the window closed`)
    }
    assertEquals(kept['sidecar-written'], true, 'the sidecar is written, and the window is open')
    assertEquals(kept['published'], true)
    assert(replacements.isKept('1_quest.glb'))
  } finally {
    await replacements.forgetAll()
    await fs.rm(d.root, { recursive: true, force: true })
  }
})

test('a room the upload carries is put back to none when the replacement is taken back', async () => {
  const d = await dirs()
  const replacements = new ScanReplacements({ scansDir: d.scansDir })
  try {
    await scan(d, '1_quest.glb', 'first', { sessionId: SESSION })
    await replacements.replace({
      filename: '1_quest.glb',
      bytes: new TextEncoder().encode('second'),
      sidecar: '{}',
      room: '{"surfaces":[]}',
      stillTarget: async () => true,
    })
    assertEquals(await fs.readFile(`${d.scansDir}/1_quest.roomplan.json`, 'utf8'), '{"surfaces":[]}')
    await replacements.restore('1_quest.glb')
    assertEquals(await fs.stat(`${d.scansDir}/1_quest.roomplan.json`).then(() => true, () => false), false)
  } finally {
    await replacements.forgetAll()
    await fs.rm(d.root, { recursive: true, force: true })
  }
})

test('a take-back keeps a move of the scan made while the replacement was in: where the scan is is the scan\'s', async () => {
  const d = await dirs()
  const replacements = new ScanReplacements({ scansDir: d.scansDir })
  try {
    const earlier = { sessionId: SESSION, projectId: 'p1', floorId: 'f1', areaId: 'a1', scanName: 'Front room', detections: [{ label: 'sofa' }] }
    await scan(d, '1_quest.glb', 'first', earlier)
    const merged = mergeReplacementSidecar(earlier, { sessionId: SESSION, detections: [{ label: 'armchair' }] }, '2026-12-04T10:06:00.000Z')
    await replacements.replace({
      filename: '1_quest.glb',
      bytes: new TextEncoder().encode('second'),
      sidecar: JSON.stringify(merged, null, 2),
      room: null,
      stillTarget: async () => true,
    })
    // Moved to another Place inside the window, as PATCH /projects/:id/scans/:scanId does it (rewriteScanProject in
    // server/main.ts): all four Place fields written into the scan's sidecar, without the replacement's lock.
    const sidecarPath = `${d.scansDir}/1_quest.json`
    const moved = JSON.parse(await fs.readFile(sidecarPath, 'utf8')) as Record<string, unknown>
    Object.assign(moved, { projectId: 'p2', floorId: null, roomId: null, areaId: 'a2' })
    await fs.writeFile(sidecarPath, JSON.stringify(moved, null, 2))

    assertEquals(await replacements.restore('1_quest.glb'), 'first'.length)
    const restored = JSON.parse(await fs.readFile(sidecarPath, 'utf8')) as Record<string, unknown>
    assertEquals([restored['projectId'], restored['floorId'], restored['roomId'], restored['areaId']], ['p2', null, null, 'a2'], 'the move stands')
    assertEquals(Object.hasOwn(restored, 'roomId'), true, 'a Place field the move set to none is none, not the copy\'s')
    assertEquals((restored['detections'] as Array<{ label: string }>)[0]?.label, 'sofa', 'the capture is the earlier copy\'s')
    assertEquals(restored['scanName'], 'Front room')
    assertEquals(Object.hasOwn(restored, 'replacedAt'), false, 'and nothing else of the replacement')
    assertEquals(await fs.readdir(`${d.scansDir}/${REPLACED_DIR}`), [], 'the copy aside is gone')
    const top = await fs.readdir(d.scansDir)
    assertEquals(top.filter((name) => name.endsWith('.tmp')), [], 'no temporary file is left')
  } finally {
    await replacements.forgetAll()
    await fs.rm(d.root, { recursive: true, force: true })
  }
})

test('a take-back with no move since puts the earlier sidecar back byte for byte', async () => {
  const d = await dirs()
  const replacements = new ScanReplacements({ scansDir: d.scansDir })
  try {
    const earlier = { sessionId: SESSION, projectId: 'p1', areaId: 'a1', detections: [{ label: 'sofa' }] }
    await scan(d, '1_quest.glb', 'first', earlier)
    const before = await fs.readFile(`${d.scansDir}/1_quest.json`, 'utf8')
    const merged = mergeReplacementSidecar(earlier, { sessionId: SESSION, detections: [{ label: 'armchair' }] }, '2026-12-04T10:06:00.000Z')
    await replacements.replace({
      filename: '1_quest.glb',
      bytes: new TextEncoder().encode('second'),
      sidecar: JSON.stringify(merged, null, 2),
      room: null,
      stillTarget: async () => true,
    })
    await replacements.restore('1_quest.glb')
    assertEquals(await fs.readFile(`${d.scansDir}/1_quest.json`, 'utf8'), before)
  } finally {
    await replacements.forgetAll()
    await fs.rm(d.root, { recursive: true, force: true })
  }
})

test('a replacement that fails half way leaves the earlier copy as it was, and one whose scan went meanwhile stores nothing', async () => {
  const d = await dirs()
  const replacements = new ScanReplacements({ scansDir: d.scansDir })
  try {
    await scan(d, '1_quest.glb', 'first', { sessionId: SESSION, projectId: 'p1' })
    let failed = false
    try {
      await replacements.replace({
        filename: '1_quest.glb',
        bytes: new TextEncoder().encode('second'),
        sidecar: '{"projectId":"p2"}',
        room: null,
        stillTarget: async () => true,
        observe: (step) => {
          if (step === 'sidecar-written') throw new Error('disk full')
        },
      })
    } catch {
      failed = true
    }
    assert(failed)
    assertEquals(await fs.readFile(`${d.scansDir}/1_quest.glb`, 'utf8'), 'first')
    assertEquals(JSON.parse(await fs.readFile(`${d.scansDir}/1_quest.json`, 'utf8')).projectId, 'p1')
    assertEquals(replacements.isKept('1_quest.glb'), false)
    assertEquals((await fs.readdir(d.scansDir)).filter((name) => name.endsWith('.part')), [])
    assertEquals(await fs.readdir(`${d.scansDir}/${REPLACED_DIR}`), [], 'no copy and no record of an upload that did not land')

    const skipped = await replacements.replace({
      filename: '1_quest.glb',
      bytes: new TextEncoder().encode('second'),
      sidecar: '{}',
      room: null,
      stillTarget: async () => false,
    })
    assertEquals(skipped, null)
    assertEquals(await fs.readFile(`${d.scansDir}/1_quest.glb`, 'utf8'), 'first')
  } finally {
    await replacements.forgetAll()
    await fs.rm(d.root, { recursive: true, force: true })
  }
})

const WINDOW_MS = 30

async function checkExpiry(t: TestContext, replacements: ScanReplacements): Promise<void> {
  // The timer queues forget() without awaiting the file removals. Join that
  // scan's queue after each tick so we also catch an early or missing timer.
  const filename = '1_quest.glb'
  const drain = () => replacements.exclusive(filename, async () => {})
  t.mock.timers.tick(WINDOW_MS - 1)
  await drain()
  assertEquals(replacements.isKept(filename), true)
  t.mock.timers.tick(1)
  await drain()
  assertEquals(replacements.isKept(filename), false)
}

test('the copy aside is removed when its window ends and when the scan is deleted, and a deletion waits for a replacement', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_800_000_000_000 })
  const d = await dirs()
  const replacements = new ScanReplacements({ scansDir: d.scansDir, keepMs: WINDOW_MS })
  try {
    await scan(d, '1_quest.glb', 'first', { sessionId: SESSION })
    await replacements.replace({ filename: '1_quest.glb', bytes: new Uint8Array([1]), sidecar: '{}', room: null, stillTarget: async () => true })
    assertEquals((await fs.readdir(`${d.scansDir}/${REPLACED_DIR}`)).sort(), ['1_quest.glb', `1_quest.glb${KEPT_RECORD_SUFFIX}`, '1_quest.json'])
    await checkExpiry(t, replacements)
    assertEquals(await fs.readdir(`${d.scansDir}/${REPLACED_DIR}`), [], 'the window ended')

    await replacements.replace({ filename: '1_quest.glb', bytes: new Uint8Array([2]), sidecar: '{}', room: null, stillTarget: async () => true })
    await replacements.forget('1_quest.glb')
    assertEquals(await fs.readdir(`${d.scansDir}/${REPLACED_DIR}`), [], 'deleted for real')

    // A deletion that starts while a replacement writes runs after it, and so sees the scan as the replacement left it.
    const order: string[] = []
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const writing = replacements.replace({
      filename: '1_quest.glb',
      bytes: new Uint8Array([3]),
      sidecar: '{}',
      room: null,
      stillTarget: async () => true,
      observe: async (step) => {
        if (step === 'bytes-written') await held
        order.push(step)
      },
    })
    const deleting = replacements.exclusive('1_quest.glb', async () => {
      order.push('delete')
    })
    release()
    await Promise.all([writing, deleting])
    assertEquals(order, ['bytes-written', 'kept-aside', 'sidecar-written', 'published', 'delete'])
  } finally {
    await replacements.forgetAll()
    await fs.rm(d.root, { recursive: true, force: true })
  }
})

test('a restart inside the window takes the copy aside up again, so the take-back still puts the earlier copy back', async () => {
  const d = await dirs()
  const before = new ScanReplacements({ scansDir: d.scansDir })
  const after = new ScanReplacements({ scansDir: d.scansDir })
  try {
    await scan(d, '1_quest.glb', 'first', { sessionId: SESSION, detections: [{ label: 'sofa' }] })
    const outcome = await before.replace({
      filename: '1_quest.glb',
      bytes: new TextEncoder().encode('second'),
      sidecar: JSON.stringify({ sessionId: SESSION, detections: [{ label: 'armchair' }] }),
      room: '{"surfaces":[]}',
      stillTarget: async () => true,
    })
    assert(outcome)
    // The process stops: nothing of `before` is asked again. The next one starts on the same folder.
    const resumed = await after.resume()
    assertEquals(resumed, { resumed: ['1_quest.glb'], removed: [] })
    assertEquals(after.isKept('1_quest.glb'), true)
    assertEquals(await after.restore('1_quest.glb'), 'first'.length)
    assertEquals(await fs.readFile(`${d.scansDir}/1_quest.glb`, 'utf8'), 'first')
    assertEquals(JSON.parse(await fs.readFile(`${d.scansDir}/1_quest.json`, 'utf8')).detections[0].label, 'sofa')
    assertEquals(await fs.stat(`${d.scansDir}/1_quest.roomplan.json`).then(() => true, () => false), false, 'the room the upload brought goes')
    assertEquals(after.wasUndone(outcome.replacementId), true)
    assertEquals(await fs.readdir(`${d.scansDir}/${REPLACED_DIR}`), [], 'the copies and their record are gone')
  } finally {
    await before.forgetAll()
    await after.forgetAll()
    await fs.rm(d.root, { recursive: true, force: true })
  }
})

test('at start, a window that ended, a record that does not hold and a copy without a record are removed', async () => {
  const d = await dirs()
  const before = new ScanReplacements({ scansDir: d.scansDir })
  const after = new ScanReplacements({ scansDir: d.scansDir })
  try {
    await scan(d, '1_quest.glb', 'first', { sessionId: SESSION })
    await scan(d, '2_quest.glb', 'first', { sessionId: OTHER_SESSION })
    for (const filename of ['1_quest.glb', '2_quest.glb']) {
      await before.replace({ filename, bytes: new Uint8Array([2]), sidecar: '{}', room: null, stillTarget: async () => true })
    }
    const aside = `${d.scansDir}/${REPLACED_DIR}`
    // 2_quest's scan went while the server was down; a copy kept by nothing, a record of nothing, a half-written record.
    await fs.rm(`${d.scansDir}/2_quest.glb`)
    await fs.writeFile(`${aside}/3_orphan.glb`, 'orphan')
    await fs.writeFile(`${aside}/4_bad.glb${KEPT_RECORD_SUFFIX}`, JSON.stringify({ filename: '1_quest.glb', replacementId: 'x', room: 'untouched', keptUntil: Date.now() + 60_000 }))
    await fs.writeFile(`${aside}/1_quest.glb${KEPT_RECORD_SUFFIX}.0b1c.tmp`, '{"filen')

    // Past the window: nothing is taken up, and nothing is left.
    const late = await after.resume(Date.now() + REPLACED_KEEP_MS + 1)
    assertEquals(late.resumed, [])
    assertEquals(after.isKept('1_quest.glb'), false)
    assertEquals(await fs.readdir(aside), [])
    assertEquals(late.removed.sort(), [
      '1_quest.glb',
      `1_quest.glb${KEPT_RECORD_SUFFIX}`,
      `1_quest.glb${KEPT_RECORD_SUFFIX}.0b1c.tmp`,
      '1_quest.json',
      '2_quest.glb',
      `2_quest.glb${KEPT_RECORD_SUFFIX}`,
      '2_quest.json',
      '3_orphan.glb',
      `4_bad.glb${KEPT_RECORD_SUFFIX}`,
    ])
    assertEquals(await fs.readFile(`${d.scansDir}/1_quest.glb`), Buffer.from([2]), 'the scan itself is not touched')
    assertEquals(await after.restore('1_quest.glb'), null, 'and a delete now deletes it')
    assertEquals(await new ScanReplacements({ scansDir: `${d.root}/none` }).resume(), { resumed: [], removed: [] }, 'no folder: nothing to do')
  } finally {
    await before.forgetAll()
    await after.forgetAll()
    await fs.rm(d.root, { recursive: true, force: true })
  }
})

test('a window taken up after a restart ends on time, and never later than one window from the restart', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_800_000_000_000 })
  const d = await dirs()
  const after = new ScanReplacements({ scansDir: d.scansDir, keepMs: WINDOW_MS })
  try {
    await scan(d, '1_quest.glb', 'second', { sessionId: SESSION })
    const aside = `${d.scansDir}/${REPLACED_DIR}`
    await fs.mkdir(aside, { recursive: true })
    await fs.writeFile(`${aside}/1_quest.glb`, 'first')
    // A clock set back since the record was written: its window would end ten days from now.
    const record = { filename: '1_quest.glb', replacementId: 'r-1', room: 'untouched', keptUntil: Date.now() + 10 * 86_400_000 }
    await fs.writeFile(`${aside}/1_quest.glb${KEPT_RECORD_SUFFIX}`, JSON.stringify(record))
    assertEquals((await after.resume()).resumed, ['1_quest.glb'])
    assertEquals(after.isKept('1_quest.glb'), true)
    await checkExpiry(t, after)
    assertEquals(await fs.readdir(aside), [], 'the window ended')
    assertEquals(await fs.readFile(`${d.scansDir}/1_quest.glb`, 'utf8'), 'second')
  } finally {
    await after.forgetAll()
    await fs.rm(d.root, { recursive: true, force: true })
  }
})

// ── The tags' photo crops ────────────────────────────────────────────────────

test('replace puts the upload\'s photo crops in the scan\'s folder, keeps the earlier ones aside, and a take-back puts them back', async () => {
  const d = await dirs()
  const replacements = new ScanReplacements({ scansDir: d.scansDir })
  try {
    await scan(d, '1_quest.glb', 'first', { sessionId: SESSION })
    const earlier = { 'chair_001.jpg': 'chair, first', 'lamp_002.jpg': 'lamp, first' }
    await writeCropFiles(d, '1_quest', earlier)

    const outcome = await replacements.replace({
      filename: '1_quest.glb',
      bytes: new TextEncoder().encode('second'),
      sidecar: '{}',
      room: null,
      crops: cropBytes({ chair_001: 'chair, second', desk_003: 'desk, second' }),
      stillTarget: async () => true,
    })
    assert(outcome)
    assertEquals(await cropsOf(d, '1_quest'), { 'chair_001.jpg': 'chair, second', 'desk_003.jpg': 'desk, second' }, 'the new copy\'s pictures, and only those')
    assertEquals((await fs.readdir(`${d.scansDir}/${REPLACED_DIR}`)).sort(), ['1_quest.crops', '1_quest.glb', `1_quest.glb${KEPT_RECORD_SUFFIX}`, '1_quest.json'])
    const record = JSON.parse(await fs.readFile(`${d.scansDir}/${REPLACED_DIR}/1_quest.glb${KEPT_RECORD_SUFFIX}`, 'utf8')) as Record<string, unknown>
    assertEquals(record['crops'], 'kept')

    await replacements.restore('1_quest.glb')
    assertEquals(await cropsOf(d, '1_quest'), earlier, 'the take-back brings the earlier pictures back')
    assertEquals(await fs.readdir(`${d.scansDir}/${REPLACED_DIR}`), [])

    // An upload that carries none has none: the earlier pictures wait aside, and come back with the take-back.
    await replacements.replace({ filename: '1_quest.glb', bytes: new Uint8Array([3]), sidecar: '{}', room: null, crops: new Map(), stillTarget: async () => true })
    assertEquals(await cropsOf(d, '1_quest'), null)
    await replacements.restore('1_quest.glb')
    assertEquals(await cropsOf(d, '1_quest'), earlier)

    // Where there was none, a take-back leaves none.
    await fs.rm(`${d.scansDir}/1_quest.crops`, { recursive: true })
    await replacements.replace({ filename: '1_quest.glb', bytes: new Uint8Array([4]), sidecar: '{}', room: null, crops: cropBytes({ sofa_001: 'sofa' }), stillTarget: async () => true })
    assertEquals(await cropsOf(d, '1_quest'), { 'sofa_001.jpg': 'sofa' })
    await replacements.restore('1_quest.glb')
    assertEquals(await cropsOf(d, '1_quest'), null)
  } finally {
    await replacements.forgetAll()
    await fs.rm(d.root, { recursive: true, force: true })
  }
})

test('the earlier crops survive a failed replacement and a restart, and go with the scan or at the end of the window', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_800_000_000_000 })
  const d = await dirs()
  const before = new ScanReplacements({ scansDir: d.scansDir })
  const after = new ScanReplacements({ scansDir: d.scansDir, keepMs: WINDOW_MS })
  try {
    await scan(d, '1_quest.glb', 'first', { sessionId: SESSION })
    const earlier = { 'chair_001.jpg': 'chair, first' }
    await writeCropFiles(d, '1_quest', earlier)
    const replaceWith = (replacements: ScanReplacements, observe?: (step: string) => void) =>
      replacements.replace({
        filename: '1_quest.glb',
        bytes: new TextEncoder().encode('second'),
        sidecar: '{}',
        room: null,
        crops: cropBytes({ chair_001: 'chair, second' }),
        stillTarget: async () => true,
        ...(observe ? { observe } : {}),
      })

    for (const failAt of ['kept-aside', 'sidecar-written']) {
      await replaceWith(before, (step) => {
        if (step === failAt) throw new Error('disk full')
      }).then(() => assert(false, 'it failed'), () => undefined)
      assertEquals(await cropsOf(d, '1_quest'), earlier, `failed at ${failAt}`)
      assertEquals(await fs.readdir(`${d.scansDir}/${REPLACED_DIR}`), [], 'nothing left aside')
    }

    await replaceWith(before)
    // The process stops; the next one takes the copies up again, the crops among them.
    assertEquals((await after.resume()).resumed, ['1_quest.glb'])
    assertEquals((await fs.readdir(`${d.scansDir}/${REPLACED_DIR}`)).includes('1_quest.crops'), true)
    await after.restore('1_quest.glb')
    assertEquals(await cropsOf(d, '1_quest'), earlier)

    // Deleted for real, or the window over: no earlier picture stays behind.
    await replaceWith(after)
    await after.forget('1_quest.glb')
    assertEquals(await fs.readdir(`${d.scansDir}/${REPLACED_DIR}`), [], 'deleted for real')
    await replaceWith(after)
    await checkExpiry(t, after)
    assertEquals(await fs.readdir(`${d.scansDir}/${REPLACED_DIR}`), [], 'the window ended')
    assertEquals(await cropsOf(d, '1_quest'), { 'chair_001.jpg': 'chair, second' }, 'the scan keeps the copy it has')
  } finally {
    await before.forgetAll()
    await after.forgetAll()
    await fs.rm(d.root, { recursive: true, force: true })
  }
})

// ── Whose scan ───────────────────────────────────────────────────────────────

test('an upload replaces nothing over a scan or a session that belongs to another account (LOGIN-08)', async () => {
  const d = await dirs()
  const owner = { sub: 'portal-user-1', email: 'owner@example.com' }
  const other = { sub: 'portal-user-2', email: 'other@example.com' }
  const asking = (uploader: { sub: string; email: string } | null) =>
    scanReplacedByUpload(query(d, { sessionId: SESSION, ...CAPTURE, detections: [{ objectId: QUEST_ID, label: 'couch' }] }, undefined, uploader))
  const stored = async (sessionOwner: unknown, scanOwner: unknown): Promise<void> => {
    await session(d, SESSION, { finalizedAt: '2026-12-04T10:00:00.000Z', glbFilename: '1_quest.glb', ...(sessionOwner ? { owner: sessionOwner } : {}) })
    await scan(d, '1_quest.glb', 'first', { sessionId: SESSION, ...CAPTURE, detections: [{ objectId: QUEST_ID, label: 'sofa' }], ...(scanOwner ? { owner: scanOwner } : {}) })
  }
  try {
    await stored(owner, owner)
    assertEquals((await asking(owner))?.filename, '1_quest.glb', 'the person who made it')
    assertEquals((await asking({ ...owner, email: 'changed@example.com' }))?.filename, '1_quest.glb', 'the same account after an email change')
    assertEquals(await asking(other), null, 'another account')
    assertEquals(await asking(null), null, 'an unsigned upload')

    // Either record saying it is someone else's is enough.
    await stored(owner, null)
    assertEquals(await asking(other), null, 'the session is another account\'s')
    await stored(null, owner)
    assertEquals(await asking(other), null, 'the scan is another account\'s')
    await stored(owner, other)
    assertEquals(await asking(owner), null, 'the two disagree')

    // A record from before owners, or from an open install, is replaced by anyone who may upload.
    await stored(null, null)
    assertEquals((await asking(other))?.filename, '1_quest.glb')
    assertEquals((await asking(null))?.filename, '1_quest.glb')
  } finally {
    await fs.rm(d.root, { recursive: true, force: true })
  }
})
