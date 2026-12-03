/**
 * `GET /scans/:filename/capture-review` through the real server: what it reads for a scan, that it writes nothing, and
 * who may ask once sign-in is on. Last, the route mounted in this process as main.ts mounts it, with the marks a
 * session's deletion holds raised here (the real server is another process): a session whose frames are being deleted
 * is not read (C-01).
 */
import { assert, assertEquals } from './assert.ts'
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { Hono } from 'hono'
import type { CaptureReview } from '../../../src/shared/capture-review.ts'
import { registerCaptureReviewRoute } from '../../../server/capture/capture_review_route.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import { markSessionsBeingDeleted, sessionIsBeingDeleted } from '../../../server/scan_job_guard.ts'
import { companionSession, type RunningServer, SIGN_IN_ON, startServer } from './server_core_harness.ts'
import { BAD_COLMAP, BAD_LINGBOT, GOOD_COLMAP, GOOD_LINGBOT, GOOD_SPLAT, GOOD_SUMMARY, splatManifest } from './capture_review_fixtures.ts'

type Reply = CaptureReview & { filename: string; scanId: string }
type Dirs = { root: string; scansDir: string; sessionsDir: string; worldsDir: string }

const json = (path: string, value: unknown) => fs.writeFile(path, JSON.stringify(value))

async function writeSession(dirs: Dirs, sessionId: string, frames: number, files: Record<string, unknown> = {}) {
  const dir = `${dirs.sessionsDir}/${sessionId}`
  await fs.mkdir(dir, { recursive: true })
  await json(`${dir}/session.json`, { sessionId, startedAt: '2026-11-20T10:00:00.000Z', keyframeCount: 0 })
  await fs.writeFile(`${dir}/keyframes.jsonl`, Array.from({ length: frames }, (_, index) => `${JSON.stringify({ index })}\n`).join(''))
  for (const [name, value] of Object.entries(files)) await json(`${dir}/${name}`, value)
}

async function writeScan(dirs: Dirs, base: string, sidecar?: unknown, splat?: unknown) {
  await fs.writeFile(`${dirs.scansDir}/${base}.glb`, 'glb')
  if (sidecar !== undefined) await json(`${dirs.scansDir}/${base}.json`, sidecar)
  if (splat !== undefined) await json(`${dirs.scansDir}/${base}.splat-train.manifest.json`, splat)
}

const world = (slug: string, jobs: unknown[]) => ({
  worldId: `world-${slug}`, name: slug, shareSlug: slug, projectId: null, scans: [], things: [], thingObservations: [],
  members: [{ memberId: 'v', role: 'viewer', token: 'viewer-token-of-the-test', createdAt: '2026-11-20T10:00:00.000Z' }],
  editPatches: [], jobs, createdAt: '2026-11-20T10:00:00.000Z', updatedAt: '2026-11-20T10:00:00.000Z',
})

const skippedJob = (scanId: string) => ({
  jobId: 'job-skip', worldId: 'world-x', type: 'panoptic-scan', status: 'completed', scanId, capabilities: [],
  result: 'Panoptic scan skipped: set PANOPTIC_PYTHON', createdAt: '2026-11-20T10:00:00.000Z', updatedAt: '2026-11-20T10:00:00.000Z',
  artifacts: [{ type: 'panoptic-skip', label: 'Setup required', metadata: { reason: 'no venv at /srv/scan/venv/bin/python', remediation: 'Set PANOPTIC_PYTHON.' } }],
})

async function fixtures(dirs: Dirs) {
  await writeScan(dirs, '1_clean', { sessionId: 'sess-clean', scaleKind: 'metric', qualitySummary: GOOD_SUMMARY }, GOOD_SPLAT)
  await writeSession(dirs, 'sess-clean', 3, { 'colmap-poses.manifest.json': GOOD_COLMAP, 'lingbot-map.manifest.json': GOOD_LINGBOT })

  await writeScan(dirs, '2_bad', {
    sessionId: 'sess-bad',
    calibration: { scaleKind: 'arbitrary' },
    qualitySummary: { ...GOOD_SUMMARY, status: 'needs-rescan', recommendations: ['Scan again.'], guidanceCodes: ['low-coverage'], frameShifts: 2 },
    frameEpochs: { mixedEpochs: true },
  }, splatManifest(['degenerate-poses']))
  await writeSession(dirs, 'sess-bad', 17, { 'colmap-poses.manifest.json': BAD_COLMAP, 'lingbot-map.manifest.json': BAD_LINGBOT })

  // Nothing but the file.
  await writeScan(dirs, '3_bare')

  // A scan the sidecar does not tie to a session: the session names it instead. Its frames are gone from another.
  await writeScan(dirs, '4_linked', { qualityStatus: 'needs-review', qualityRecommendations: ['Fill the gap.'] })
  await writeSession(dirs, 'sess-linked', 0)
  await json(`${dirs.sessionsDir}/sess-linked/session.json`, { sessionId: 'sess-linked', glbFilename: '4_linked.glb' })
  await writeScan(dirs, '5_purged', { sessionId: 'sess-purged', keyframeCount: 40 })

  await writeScan(dirs, '6_broken', { sessionId: 'sess-broken' })
  await writeSession(dirs, 'sess-broken', 1)
  await fs.writeFile(`${dirs.sessionsDir}/sess-broken/colmap-poses.manifest.json`, '{ not json')
  await json(`${dirs.sessionsDir}/sess-broken/lingbot-map.manifest.json`, { status: 'error', error: 'could not open /srv/scan/scans/sessions/sess-broken/kf-00001.jpg' })

  // A sidecar naming a path is not followed.
  await writeScan(dirs, '7_hostile', { sessionId: '../../elsewhere' })

  // A session-backed scan: no GLB on disk.
  await writeSession(dirs, 'sess-video-1', 5)

  await json(`${dirs.worldsDir}/someplace.json`, world('someplace', [
    skippedJob('scan-2_bad'),
    { ...skippedJob('scan-9_other'), jobId: 'job-other' },
    {
      jobId: 'job-opt', worldId: 'world-x', type: 'optimize-scan', status: 'failed', payload: { filename: '2_bad.glb' }, capabilities: [],
      error: 'out of memory', createdAt: '2026-11-20T10:00:00.000Z', updatedAt: '2026-11-20T10:00:00.000Z',
    },
  ]))
}

async function review(server: RunningServer, filename: string): Promise<Reply> {
  const reply = await server.get(`/scans/${filename}/capture-review`)
  assertEquals(reply.status, 200, `${reply.text}\n${server.log()}`)
  assertEquals(reply.headers.get('cache-control'), 'private, no-store')
  return reply.json<Reply>()
}

const codes = (body: Reply) => body.findings.map((finding) => finding.code)

/** Every file under `dir`, with its content. */
async function tree(dir: string, under = ''): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const entry of await fs.readdir(`${dir}/${under}`, { withFileTypes: true })) {
    const path = under ? `${under}/${entry.name}` : entry.name
    if (entry.isDirectory()) Object.assign(out, { [`${path}/`]: '' }, await tree(dir, path))
    else out[path] = await fs.readFile(`${dir}/${path}`, 'utf8')
  }
  return out
}

test('capture review: reads each scan\'s evidence and writes nothing', async (t) => {
  const server = await startServer({}, fixtures)
  try {
    const before = await tree(server.root)

    await t.test('a clean scan', async () => {
      const body = await review(server, '1_clean.glb')
      assertEquals([body.filename, body.scanId, body.scale, body.keyframeCount, body.keyframeConsent], ['1_clean.glb', 'scan-1_clean', 'metric', 3, 'unknown'])
      // The one thing no server knows.
      assertEquals(codes(body), ['keyframe-consent-unavailable'])
    })

    await t.test('every failure verdict, and the jobs of this scan only', async () => {
      const body = await review(server, '2_bad.glb')
      assertEquals(codes(body), [
        'quality-needs-rescan',
        'scale-arbitrary',
        'keyframe-consent-unavailable',
        'colmap-low-registration',
        'colmap-too-few-points',
        'lingbot-too-few-points',
        'lingbot-collapsed-extent',
        'splat-degenerate-poses',
        'job-failed',
        'job-skipped',
      ])
      const quality = body.findings[0]!.evidence
      assertEquals([quality['guidanceCodes'], quality['frameShifts'], quality['mixedEpochs']], [['low-coverage'], 2, true])
      const skip = body.findings.at(-1)!
      assertEquals(skip.evidence['jobId'], 'job-skip')
      assertEquals(skip.evidence['reason'], 'no venv at python', 'server paths are cut to the file name')
    })

    await t.test('missing data is unavailable', async () => {
      const body = await review(server, '3_bare.glb')
      assertEquals([body.scale, body.keyframeCount], ['unknown', null])
      assertEquals(codes(body), [
        'quality-summary-unavailable',
        'scale-unknown',
        'keyframes-unavailable',
        'keyframe-consent-unavailable',
        'colmap-verdict-unavailable',
        'lingbot-verdict-unavailable',
        'splat-verdict-unavailable',
      ])
      assert(body.findings.every((finding) => finding.severity === 'unavailable'))
    })

    await t.test('a session that names the scan, flat quality keys, and frames that are gone', async () => {
      const linked = await review(server, '4_linked.glb')
      assertEquals(linked.keyframeCount, 0)
      assert(codes(linked).includes('quality-needs-review') && codes(linked).includes('keyframes-none'), codes(linked).join(' '))
      const purged = await review(server, '5_purged.glb')
      assertEquals(purged.keyframeCount, null)
      const gone = purged.findings.find((finding) => finding.code === 'keyframes-session-missing')
      assertEquals(gone?.evidence, { sessionId: 'sess-purged', recordedCount: 40 })
    })

    await t.test('an unreadable manifest, and a recorded error without its server path', async () => {
      const body = await review(server, '6_broken.glb')
      const colmap = body.findings.find((finding) => finding.code === 'colmap-verdict-unavailable')
      assertEquals(colmap?.evidence['reason'], 'unreadable')
      const lingbot = body.findings.find((finding) => finding.code === 'lingbot-failed')
      assertEquals(lingbot?.evidence['error'], 'could not open kf-00001.jpg')
    })

    await t.test('a sidecar naming a path names no session', async () => {
      const body = await review(server, '7_hostile.glb')
      assert(codes(body).includes('keyframes-unavailable'))
      assert(!JSON.stringify(body).includes('elsewhere'))
    })

    await t.test('a session-backed scan with no GLB yet', async () => {
      assertEquals((await review(server, 'sess-video-1.glb')).keyframeCount, 5)
    })

    await t.test('names it does not serve', async () => {
      assertEquals((await server.get('/scans/none.glb/capture-review')).status, 404)
      assertEquals((await server.get('/scans/sess-never.glb/capture-review')).status, 404)
      assertEquals((await server.get(`/scans/${'a'.repeat(400)}.glb/capture-review`)).status, 404, 'a name no file can have')
      assertEquals((await server.get('/scans/1_clean.json/capture-review')).status, 400)
      assertEquals((await server.get('/scans/1_clean.lingbot.glb/capture-review')).status, 400)
      assertEquals((await server.get('/scans/.hidden.glb/capture-review')).status, 400)
    })

    // No default world, no project world, no member token, no healed file: the tree is what it was.
    assertEquals(await tree(server.root), before)
  } finally {
    await server.stop()
  }
})

test('capture review: a world file that cannot be read makes the job history unavailable', async () => {
  const server = await startServer({}, async (dirs) => {
    await writeScan(dirs, '1_scan')
    await fs.writeFile(`${dirs.worldsDir}/torn.json`, '{ not json')
  })
  try {
    assertEquals(codes(await review(server, '1_scan.glb')).at(-1), 'job-history-unavailable')
  } finally {
    await server.stop()
  }
})

test('capture review: an unreadable sidecar hides nothing as absent', async () => {
  const server = await startServer({}, async (dirs) => {
    // Torn: it named sess-torn, which holds frames and a failing verdict, but nothing can say so now.
    await writeScan(dirs, '1_torn')
    await fs.writeFile(`${dirs.scansDir}/1_torn.json`, '{"sessionId":"sess-torn","scaleK')
    await writeSession(dirs, 'sess-torn', 9, { 'colmap-poses.manifest.json': BAD_COLMAP })
    // JSON that is no record is as unreadable.
    await writeScan(dirs, '2_null', null)
    // The session names this one, so its evidence is found; the sidecar's scale is still unknown.
    await writeScan(dirs, '3_linked')
    await fs.writeFile(`${dirs.scansDir}/3_linked.json`, '{ not json')
    await writeSession(dirs, 'sess-linked', 4, { 'colmap-poses.manifest.json': BAD_COLMAP })
    await json(`${dirs.sessionsDir}/sess-linked/session.json`, { sessionId: 'sess-linked', glbFilename: '3_linked.glb' })
  })
  try {
    for (const filename of ['1_torn.glb', '2_null.glb']) {
      const body = await review(server, filename)
      const finding = (code: string) => body.findings.find((entry) => entry.code === code)
      assertEquals(body.keyframeCount, null)
      for (const code of ['keyframes-unavailable', 'colmap-verdict-unavailable', 'lingbot-verdict-unavailable']) {
        assertEquals([finding(code)?.evidence['reason'], finding(code)?.evidence['file']], ['unreadable', 'sidecar'], `${filename} ${code}`)
        assert(!finding(code)!.suggestion.includes('names no capture session'))
      }
      assertEquals(finding('scale-unknown')?.evidence['reason'], 'unreadable', filename)
      assertEquals(finding('quality-summary-unavailable')?.evidence['reason'], 'unreadable', filename)
    }
    const linked = await review(server, '3_linked.glb')
    assertEquals(linked.keyframeCount, 4)
    assert(codes(linked).includes('colmap-low-registration'), codes(linked).join(' '))
    assertEquals(linked.findings.find((entry) => entry.code === 'scale-unknown')?.evidence['reason'], 'unreadable')
  } finally {
    await server.stop()
  }
})

test('capture review: a clip of a person with no preview frames is not told to turn on camera frames', async () => {
  const server = await startServer({}, async (dirs) => {
    // As /ingest-video records a person clip whose thumbnail extraction failed: no keyframes.jsonl.
    await fs.mkdir(`${dirs.sessionsDir}/sess-person`)
    await json(`${dirs.sessionsDir}/sess-person/session.json`, {
      sessionId: 'sess-person', startedAt: '2026-11-20T10:00:00.000Z', keyframeCount: 0,
      captureKind: 'person', thumbnailsUnavailable: true, clipFile: 'clip.mp4',
    })
  })
  try {
    const finding = (await review(server, 'sess-person.glb')).findings.find((entry) => entry.code === 'keyframes-none')
    assertEquals(finding?.severity, 'info')
    assertEquals(finding?.evidence, { sessionId: 'sess-person', count: 0, captureKind: 'person', thumbnailsUnavailable: true })
    assert(!finding!.suggestion.includes('Send camera frames'))
  } finally {
    await server.stop()
  }
})

test('capture review: with sign-in on, only a Companion session may read it', async () => {
  const server = await startServer({ ...SIGN_IN_ON, FDANYONE_TOKEN: 'off-box-test-token' }, fixtures)
  const path = '/scans/2_bad.glb/capture-review'
  try {
    for (const [who, options] of [
      ['nobody', {}],
      ['a forged token', { bearer: 'not-a-session' }],
      ['a world viewer token', { token: 'viewer-token-of-the-test' }],
      ['the off-box 4D service', { bearer: 'off-box-test-token' }],
      ['an account that is not allowed', { bearer: await companionSession('someone-else@example.com') }],
    ] as const) {
      const reply = await server.get(path, options)
      assertEquals(reply.status, 401, who)
      assert(!reply.text.includes('findings'), who)
    }
    // An unknown scan is refused the same way, so a stranger cannot tell which scans exist.
    assertEquals((await server.get('/scans/none.glb/capture-review')).status, 401)

    const session = await companionSession()
    assertEquals((await server.get(path, { bearer: session })).status, 200)
    assertEquals((await server.get(path, { cookie: `cs_session=${session}` })).status, 200)
  } finally {
    await server.stop()
  }
})

test('capture review: SCAN_REQUIRE_AUTH=1 closes it too', async () => {
  const server = await startServer({ SCAN_REQUIRE_AUTH: '1' }, fixtures)
  try {
    assertEquals((await server.get('/scans/1_clean.glb/capture-review')).status, 401)
  } finally {
    await server.stop()
  }
})

test('capture review: a session whose frames are being deleted is not read, and reads as it will once they are gone (C-01)', async () => {
  const root = await makeTempDir({ prefix: 'capture-review-deleting-' })
  const dirs: Dirs = { root, scansDir: `${root}/scans`, sessionsDir: `${root}/scans/sessions`, worldsDir: `${root}/worlds` }
  await fs.mkdir(dirs.sessionsDir, { recursive: true })
  await fs.mkdir(dirs.worldsDir, { recursive: true })
  await fixtures(dirs)
  const app = new Hono()
  registerCaptureReviewRoute(app, {
    scansDir: dirs.scansDir,
    sessionsDir: dirs.sessionsDir,
    worldsDir: dirs.worldsDir,
    safeScanName: (raw) => raw && !/[\\/]/.test(raw) && !raw.startsWith('.') ? raw : null,
    isDerivedScanFile: (name) => /\.(opt|lod\d+|lingbot)\.glb$/.test(name),
    sessionIsBeingDeleted,
  })
  const ask = async (filename: string) => {
    const reply = await app.request(`/scans/${filename}/capture-review`)
    return { status: reply.status, body: await reply.json() as Reply }
  }
  const scans = ['2_bad.glb', '4_linked.glb', 'sess-video-1.glb']
  try {
    const before = await Promise.all(scans.map(ask))
    assertEquals(before.map(({ status, body }) => [status, body.keyframeCount]), [[200, 17], [200, 0], [200, 5]])

    // What plain DELETE /sessions/:id requests that answered 202 hold until their session-delete jobs have run.
    const lift = markSessionsBeingDeleted(['sess-bad', 'sess-linked', 'sess-video-1'])
    try {
      // The session its sidecar names: no frames counted and no stage read; the scan's own files are read as before.
      const bad = await ask('2_bad.glb')
      assertEquals(bad.status, 200)
      const evidence = Object.fromEntries(bad.body.findings.map((finding) => [finding.code, finding.evidence]))
      assertEquals(bad.body.keyframeCount, null)
      assertEquals(evidence['keyframes-session-missing'], { sessionId: 'sess-bad' })
      assertEquals([evidence['colmap-verdict-unavailable']?.['reason'], evidence['lingbot-verdict-unavailable']?.['reason']], ['not-recorded', 'not-recorded'])
      for (const code of ['quality-needs-rescan', 'scale-arbitrary', 'splat-degenerate-poses', 'job-failed', 'job-skipped']) {
        assert(code in evidence, `${code} in ${Object.keys(evidence).join(' ')}`)
      }
      // A session only its own record ties to the scan is passed over, as it will be once its record is gone.
      const linked = await ask('4_linked.glb')
      assertEquals(linked.body.findings.find((finding) => finding.code === 'keyframes-unavailable')?.evidence, { reason: 'no-session' })
      assert(!JSON.stringify(linked.body).includes('sess-linked'), JSON.stringify(linked.body))
      // A scan that is nothing but its session is not there.
      assertEquals((await ask('sess-video-1.glb')).status, 404)
    } finally {
      lift()
    }
    assertEquals(await Promise.all(scans.map(ask)), before)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
