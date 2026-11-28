/**
 * The assist reads (server/assist/assist_routes.ts) through the real server: off unless `SCAN_ASSIST=1`, a viewer
 * token of the one Place or nothing, no file written, and nothing in a reply that should stay on the server.
 */
import { assert, assertEquals } from './assert.ts'
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { ASSIST_TEXT_MAX, redactForAssist } from '../../../server/assist/assist_redaction.ts'
import { companionSession, type RunningServer, SIGN_IN_ON, startServer } from './server_core_harness.ts'
import {
  assistFixtures, EXPIRED_VIEWER_A, MUST_NOT_LEAK, PROJECT_A, PROJECT_B, PROJECT_UNBUILT, REVOKED_VIEWER_A, SLUG_A, SLUG_B,
  TOKENS_A, TOKENS_B, TOKENS_DEFAULT, tree, VIEWER_OF_A_COPY,
} from './assist_fixtures.ts'

const PLACE = `/worlds/${SLUG_A}/assist`
const SCAN = `${PLACE}/scans/scan-11_bad`
const viewer = { bearer: TOKENS_A.viewer }

type Any = any // eslint-disable-line @typescript-eslint/no-explicit-any

async function read(server: RunningServer, path: string): Promise<{ body: Any; text: string }> {
  const reply = await server.get(path, viewer)
  assertEquals(reply.status, 200, `${reply.text}\n${server.log()}`)
  assertEquals(reply.headers.get('cache-control'), 'private, no-store')
  for (const secret of MUST_NOT_LEAK) assert(!reply.text.includes(secret), `${path} carries ${secret}:\n${reply.text}`)
  return { body: reply.json<Any>(), text: reply.text }
}

test('assist reads are not mounted unless SCAN_ASSIST=1', async () => {
  const unset: Record<string, string>[] = [{}, { SCAN_ASSIST: '0' }, { SCAN_ASSIST: 'true' }]
  for (const env of unset) {
    const server = await startServer(env, assistFixtures)
    try {
      for (const path of [PLACE, SCAN]) {
        const reply = await server.get(path, viewer)
        assertEquals(reply.status, 404, reply.text)
        assert(!reply.text.includes('scan-'), reply.text)
      }
    } finally {
      await server.stop()
    }
  }
})

/** Every refusal, on an open install and on one with sign-in on. */
for (const [name, env] of [['an open install', {}], ['sign-in on', SIGN_IN_ON]] as const) {
  test(`assist reads take the Place's viewer token and nothing else (${name})`, async (t) => {
    const server = await startServer({ SCAN_ASSIST: '1', ...env }, assistFixtures)
    try {
      const before = await tree(server.root)
      const refused = async (path: string, status: number, opts: { bearer?: string; token?: string } = {}) => {
        const reply = await server.get(path, opts)
        assertEquals(reply.status, status, `${path}: ${reply.text}\n${server.log()}`)
        assertEquals(Object.keys(reply.json<Any>()), ['error'])
        for (const secret of MUST_NOT_LEAK) assert(!reply.text.includes(secret), reply.text)
        return reply.text
      }

      await t.test('the viewer reads', async () => {
        await read(server, PLACE)
        await read(server, SCAN)
      })

      await t.test('no token, and a token in the query string', async () => {
        for (const path of [PLACE, SCAN]) {
          await refused(path, 401)
          await refused(path, 401, { token: TOKENS_A.viewer })
        }
      })

      await t.test('another Place\'s token, whatever its role, and the default world\'s', async () => {
        for (const path of [PLACE, SCAN]) {
          for (const bearer of [TOKENS_B.viewer, TOKENS_B.owner, TOKENS_B.editor, TOKENS_DEFAULT.viewer, VIEWER_OF_A_COPY]) {
            await refused(path, 403, { bearer })
          }
        }
        await refused(`/worlds/${SLUG_B}/assist`, 403, viewer)
      })

      await t.test('every other role of this Place', async () => {
        for (const bearer of [TOKENS_A.owner, TOKENS_A.editor, TOKENS_A.commenter, TOKENS_A.scanner]) {
          await refused(PLACE, 403, { bearer })
          await refused(SCAN, 403, { bearer })
        }
      })

      await t.test('a revoked or expired viewer token, a Companion session and a made-up one', async () => {
        for (const bearer of [REVOKED_VIEWER_A, EXPIRED_VIEWER_A, await companionSession(), 'viewer-guess']) {
          await refused(PLACE, 403, { bearer })
        }
      })

      await t.test('a world that does not exist is not built, and reads like a wrong token', async () => {
        const wrong = await refused(PLACE, 403, { bearer: 'viewer-guess' })
        for (const slug of [`project-${PROJECT_UNBUILT}`, 'project-nothing', 'nothing', `${SLUG_A}.json`, 'PROJECT-X']) {
          assertEquals(await refused(`/worlds/${slug}/assist`, 403, viewer), wrong)
          assertEquals(await refused(`/worlds/${slug}/assist/scans/scan-10_good`, 403, viewer), wrong)
        }
      })

      await t.test('worlds that are not a Place\'s own', async () => {
        await refused('/worlds/default/assist', 403, { bearer: TOKENS_DEFAULT.viewer })
        await refused('/worlds/copy-of-a/assist', 403, { bearer: VIEWER_OF_A_COPY })
      })

      await t.test('a scan of another Place, or one moved there', async () => {
        for (const scanId of ['scan-20_other', 'scan-12_moved', 'scan-nothing', '..%2F..%2Fdefault']) {
          await refused(`${PLACE}/scans/${scanId}`, 404, viewer)
        }
      })

      await t.test('there is nothing to write with', async () => {
        for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
          for (const path of [PLACE, SCAN]) {
            assertEquals((await server.request(method, path, viewer)).status, 404, `${method} ${path}`)
          }
        }
      })

      await t.test('and nothing was written', async () => {
        assertEquals(await tree(server.root), before)
      })
    } finally {
      await server.stop()
    }
  })
}

test('assist reads: what the Place reply and the scan reply hold', async (t) => {
  const server = await startServer({ SCAN_ASSIST: '1' }, assistFixtures)
  try {
    const before = await tree(server.root)

    await t.test('the Place: its own scans, with each scale as recorded', async () => {
      const { body } = await read(server, PLACE)
      // No Place name: the scanner saves it with the street address in front.
      assertEquals(Object.keys(body.place), ['projectId', 'worldSlug', 'worldUpdatedAt'])
      assertEquals([body.place.projectId, body.place.worldSlug], [PROJECT_A, SLUG_A])
      assertEquals(body.scans.map((scan: Any) => scan.name), ['[address]-Flat scan', '[address]-Attic, [address]'])
      assertEquals(body.scans.map((scan: Any) => [scan.scanId, scan.scaleKind, scan.captureKind]), [
        ['scan-10_good', 'metric', 'room'],
        ['scan-11_bad', 'arbitrary', 'room'],
      ])
      assertEquals(body.detections, [
        { scanId: 'scan-10_good', labels: [{ label: 'chair', count: 2, maxConfidence: 0.9 }] },
        { scanId: 'scan-11_bad', labels: null },
      ])
    })

    await t.test('Things: relabels and clears applied, every length with its scale', async () => {
      const { body } = await read(server, PLACE)
      assertEquals(body.things.map((thing: Any) => [thing.thingId, thing.label, thing.labelSource, thing.position.scaleKind, thing.position.frame]), [
        ['thing-chair', 'armchair', 'user', 'metric', 'place'],
        ['thing-mixed', 'table', 'detector', 'unknown', 'place'],
        ['thing-cleared', 'lamp', 'detector', 'metric', 'place'],
      ])
      assertEquals(body.things[0].position.x, 1.235)
      assertEquals([body.things[1].scanIds, body.things[1].observationCount, body.things[1].maxConfidence], [['scan-10_good', 'scan-11_bad'], 2, 0.7])
    })

    await t.test('jobs: a skip and a placeholder are not successes, and only this Place\'s are listed', async () => {
      const { body } = await read(server, PLACE)
      const byId = Object.fromEntries(body.jobs.map((job: Any) => [job.jobId, job]))
      assertEquals(Object.keys(byId).sort(), ['job-done', 'job-fail', 'job-noop', 'job-opt', 'job-skip', 'job-world'])
      assertEquals([byId['job-skip'].status, byId['job-skip'].outcome, byId['job-skip'].skipReason], ['completed', 'skipped', 'no venv at python'])
      assertEquals([byId['job-noop'].status, byId['job-noop'].outcome], ['completed', 'no-op'])
      assertEquals([byId['job-done'].outcome, byId['job-fail'].outcome, byId['job-opt'].scanId], ['completed', 'failed', 'scan-11_bad'])
      assert(byId['job-fail'].message.includes('[url]') && byId['job-fail'].message.includes('[redacted]'), byId['job-fail'].message)
      assertEquals(byId['job-skip'].artifactTypes, ['panoptic-skip'])
      assertEquals([body.jobsTruncated, body.thingsTruncated, body.jobHistoryComplete], [false, false, true])
    })

    await t.test('a scan: the capture review, and proposals that name a job type or a rescan', async () => {
      const { body } = await read(server, SCAN)
      assertEquals([body.scan.scanId, body.review.scale, body.review.keyframeCount], ['scan-11_bad', 'arbitrary', 0])
      const codes = body.review.findings.map((finding: Any) => finding.code)
      for (const code of ['quality-needs-rescan', 'scale-arbitrary', 'keyframes-none', 'colmap-low-registration', 'lingbot-too-few-points', 'job-skipped', 'job-failed']) {
        assert(codes.includes(code), `${code} in ${codes}`)
      }
      assertEquals(body.next.proposalsOnly, true)
      assertEquals(body.next.suggestions.map((item: Any) => [item.action, item.jobType ?? null, item.sendsDataOffServer]), [
        ['rescan', null, 'if-configured'],
        ['queue-job', 'memory-push', 'yes'],
        ['queue-job', 'optimize-scan', 'no'],
        ['queue-job', 'panoptic-scan', 'no'],
        ['queue-job', 'splat-train', 'no'],
      ])
      const train = body.next.suggestions.find((item: Any) => item.jobType === 'splat-train')
      assertEquals(train.unmetPreconditions.map((unmet: Any) => unmet.code), ['no-keyframes', 'camera-positions-unusable'])
    })

    await t.test('and nothing was written, no job queued', async () => {
      assertEquals(await tree(server.root), before)
    })
  } finally {
    await server.stop()
  }
})

/** Video, photo and person ingest make scans with a session and a sidecar and no GLB (registerSessionScan, server/main.ts). */
test('assist reads: a scan that has no GLB, filed under the Place by its sidecar, and a clip of a person', async () => {
  const server = await startServer({ SCAN_ASSIST: '1' }, async (dirs) => {
    await assistFixtures(dirs)
    const path = `${dirs.worldsDir}/${SLUG_A}.json`
    const world = JSON.parse(await fs.readFile(path, 'utf8'))
    const add = async (sessionId: string, sidecar: Record<string, unknown>) => {
      await fs.mkdir(`${dirs.sessionsDir}/${sessionId}`)
      await fs.writeFile(`${dirs.sessionsDir}/${sessionId}/session.json`, JSON.stringify({ sessionId, captureKind: sidecar['source'] === 'person-capture' ? 'person' : undefined }))
      await fs.writeFile(`${dirs.scansDir}/${sessionId}.json`, JSON.stringify({ sessionId, ...sidecar }))
      world.scans.push({ ...world.scans[0], scanId: `scan-${sessionId}`, filename: `${sessionId}.glb`, name: sessionId, sessionId, scaleKind: undefined, status: 'processing' })
    }
    await add('sess-person', { projectId: PROJECT_A, source: 'person-capture' })
    // A row whose sidecar names no Place is not taken on the row's word.
    await add('sess-unfiled', { source: 'video-ingest' })
    await fs.writeFile(path, JSON.stringify(world))
  })
  try {
    const before = await tree(server.root)
    const { body } = await read(server, PLACE)
    assertEquals(body.scans.map((scan: Any) => scan.scanId), ['scan-10_good', 'scan-11_bad', 'scan-sess-person'])
    const person = body.scans.at(-1)
    assertEquals([person.captureKind, person.scaleKind], ['person', 'unknown'])
    const one = await read(server, `${PLACE}/scans/scan-sess-person`)
    assertEquals(one.body.next.suggestions.map((item: Any) => [item.jobType, item.sendsDataOffServer]), [['person-4d-reconstruct', 'yes']])
    assertEquals((await server.get(`${PLACE}/scans/scan-sess-unfiled`, viewer)).status, 404)
    assertEquals(await tree(server.root), before)
  } finally {
    await server.stop()
  }
})

/** A sidecar is what a client uploaded: the session it names is read only when nothing ties it to another Place. */
test('assist reads: a capture session tied to another Place is not read', async () => {
  const theirs = ['THEIR-COLMAP-ERROR', 'THEIR-OBJECT', 'sess-other', 'sess-claimed']
  const server = await startServer({ SCAN_ASSIST: '1' }, async (dirs) => {
    await assistFixtures(dirs)
    const path = `${dirs.worldsDir}/${SLUG_A}.json`
    const world = JSON.parse(await fs.readFile(path, 'utf8'))
    const session = async (sessionId: string, record: Record<string, unknown>) => {
      const dir = `${dirs.sessionsDir}/${sessionId}`
      await fs.mkdir(dir)
      await fs.writeFile(`${dir}/session.json`, JSON.stringify({
        sessionId, keyframeCount: 2, pointCount: 777, detections: [{ label: 'THEIR-OBJECT' }],
        qualitySummary: { status: 'needs-rescan', coverageScore: 0.1 }, ...record,
      }))
      await fs.writeFile(`${dir}/keyframes.jsonl`, '{}\n{}\n')
      await fs.writeFile(`${dir}/colmap-poses.manifest.json`, JSON.stringify({ status: 'error', error: 'THEIR-COLMAP-ERROR' }))
    }
    const scan = async (base: string, sidecar: Record<string, unknown>) => {
      await fs.writeFile(`${dirs.scansDir}/${base}.json`, JSON.stringify({ projectId: PROJECT_A, ...sidecar }))
      // The row as the world would have built it from the merged record.
      world.scans.push({ ...world.scans[0], scanId: `scan-${base}`, filename: `${base}.glb`, name: base, status: 'needs-rescan', pointCount: 777, qualitySummary: { status: 'needs-rescan' } })
    }
    // One whose own record names Place B, one that a scan of Place B names too, and an id that is no session id.
    await session('sess-other', { projectId: PROJECT_B })
    await session('sess-claimed', {})
    await fs.writeFile(`${dirs.scansDir}/21_theirs.json`, JSON.stringify({ projectId: PROJECT_B, sessionId: 'sess-claimed' }))
    await scan('13_record', { sessionId: 'sess-other' })
    await scan('14_claimed', { sessionId: 'sess-claimed' })
    await scan('15_odd', { sessionId: 'sess-bad/../sess-claimed' })
    await fs.writeFile(path, JSON.stringify(world))
  })
  try {
    const place = await read(server, PLACE)
    for (const text of theirs) assert(!place.text.includes(text), place.text)
    for (const base of ['13_record', '14_claimed', '15_odd']) {
      const listed = place.body.scans.find((scan: Any) => scan.scanId === `scan-${base}`)
      assertEquals([listed.qualityStatus, listed.pointCount, listed.status], ['unknown', null, 'unknown'])
      assertEquals(place.body.detections.find((entry: Any) => entry.scanId === `scan-${base}`).labels, null)
      const one = await read(server, `${PLACE}/scans/scan-${base}`)
      for (const text of theirs) assert(!one.text.includes(text), one.text)
      assertEquals(one.body.review.keyframeCount, null)
      const colmap = one.body.review.findings.find((finding: Any) => finding.code === 'colmap-verdict-unavailable')
      assertEquals([colmap.evidence.reason, colmap.evidence.file], ['unreadable', 'other-place'])
      // A session that was not read is not a reason to run anything on it.
      assertEquals(one.body.next.suggestions.filter((item: Any) => item.jobType === 'colmap-poses'), [])
    }
    // The Place's own scans are read as before.
    assertEquals((await read(server, `${PLACE}/scans/scan-10_good`)).body.review.keyframeCount, 3)
  } finally {
    await server.stop()
  }
})

test('assist reads: nothing is answered when the stored addresses cannot be read', async () => {
  let registry = ''
  const server = await startServer({ SCAN_ASSIST: '1' }, async (dirs) => {
    await assistFixtures(dirs)
    registry = dirs.projectsFile
  })
  try {
    await fs.writeFile(registry, 'not json')
    for (const path of [PLACE, SCAN]) {
      const reply = await server.get(path, viewer)
      assertEquals(reply.status, 503, reply.text)
      assertEquals(Object.keys(reply.json<Any>()), ['error'])
    }
  } finally {
    await server.stop()
  }
})

test('redaction cuts IPv6 addresses, quoted and lower-case settings, Basic credentials and stored addresses', () => {
  const cut = (text: string) => redactForAssist({ text }, []).text
  assertEquals(cut('to fd7a:115c:a1e0::1 and [fd7a:115c:a1e0::1]:8000'), 'to [host] and [host]')
  assertEquals(cut('fe80::1%en0, ::1 and ::ffff:10.1.2.3'), '[host], [host] and [host]')
  assertEquals(cut('2001:db8:0:0:0:0:2:1.'), '[host].')
  assertEquals(cut('at 2026-11-20T10:00:00.000Z, std::vector, ratio 16:9:1'), 'at 2026-11-20T10:00:00.000Z, std::vector, ratio 16:9:1')
  assertEquals(cut('FDANYONE_TOKEN="abc def" refused'), 'FDANYONE_TOKEN=[redacted] refused')
  assertEquals(cut('token=abc123 password: hunter2'), 'token=[redacted] password: [redacted]')
  assertEquals(cut('{"api_key": "abc123", "n": 1}'), '{"api_key": [redacted], "n": 1}')
  assertEquals(cut('Authorization: Basic dXNlcjpwYXNz'), 'Authorization: Basic [redacted]')
  assertEquals(cut('Basic settings apply'), 'Basic settings apply')
  assertEquals(cut('<frozen /usr/lib/python3/a.py> and </srv/scan/a.py>'), '<frozen a.py> and <a.py>')
  assertEquals(
    redactForAssist({ text: 'Scanned 1 Some St. (rear)-Den; 1 SOME ST. (REAR); 1 Some Sta' }, [], [' 1 Some St. (rear) ', 'ab']).text,
    'Scanned [address]-Den; [address]; 1 Some Sta',
  )
})

test('redaction cuts credentials, hosts and paths, and bounds a long string', () => {
  const cut = (text: string) => redactForAssist({ text }, ['s3cret-of-some-world']).text
  assertEquals(cut('see /srv/scan/scans/a.glb'), 'see a.glb')
  assertEquals(cut('file:///srv/scan/a.glb'), '[url]')
  assertEquals(cut('GET http://box:8000/a/b?token=1 failed'), 'GET [url] failed')
  assertEquals(cut('?token=abc123'), '?token=[redacted]')
  assertEquals(cut('PHYSAG3D_API_KEY=abc123 rejected'), 'PHYSAG3D_API_KEY=[redacted] rejected')
  assertEquals(cut('eyJhbGciOi.eyJzdWIiOi.c2ln'), '[redacted]')
  assertEquals(cut('gpu-box.tail1234.ts.net:8123 and 192.168.0.4'), '[host] and [host]')
  assertEquals(cut('with s3cret-of-some-world in it'), 'with [redacted] in it')
  assertEquals(cut(TOKENS_B.owner), '[redacted]')
  assertEquals(cut('x'.repeat(ASSIST_TEXT_MAX + 50)).length, ASSIST_TEXT_MAX + 1)
  assertEquals(cut('scan-11_bad is a viewer-level read'), 'scan-11_bad is a viewer-level read')
})
