/**
 * Wave 22 ticket 0001: the Scan server's half of the private OpenVPS worker (server/vps/vps_worker.ts).
 *
 * VPS_WORKER_URL is an http(s) URL with its trailing slashes stripped, and one with a user name or password is refused;
 * unset, refused or not answering is a skip with the remediation, and a 500 or a malformed `/health` an error, without
 * a throw. `workerPinProblem` names another commit, a missing patch and a missing profile, and `VPS_WORKER_PIN` is
 * subsystems/vps-worker/pin.json. `removeMap` is the deletion's half, and a skipping job's fields read back through
 * `jobSkip`. The worker's own `scrubPaths` (it carries only its subsystem into its image) is held to the server's.
 *
 * Run: node --test tests/unit/server/vps_worker.test.ts
 */
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { test } from 'node:test'
import { assert, assertEquals, assertFalse, assertMatch, assertRejects, assertStringIncludes } from './assert.ts'
import {
  createVpsWorkerClient,
  describeWorkerHealth,
  fetchWorkerHealth,
  MAP_FILE_NAMES,
  parseVpsWorkerHealth,
  type VpsWorkerHealth,
  VPS_WORKER_PIN,
  VPS_WORKER_REMEDIATION,
  vpsWorkerConfig,
  vpsWorkerSkipFields,
  workerPinProblem,
} from '../../../server/vps/vps_worker.ts'
import { scrubPaths } from '../../../server/register/sfm_workspace.ts'
import { jobSkip } from '../../../src/shared/capture-review.ts'
import { MAP_FILE_NAMES as WORKER_MAP_FILE_NAMES, scrubPaths as workerScrubPaths } from '../../../subsystems/vps-worker/server/build.mjs'

const env = (values: Record<string, string>) => (name: string) => values[name]

/** A `/health` answer from a worker at the pin. */
function healthy(overrides: Partial<VpsWorkerHealth> = {}): VpsWorkerHealth {
  return {
    status: 'ok',
    service: 'vps-worker',
    stub: false,
    upstream: { ...VPS_WORKER_PIN.upstream },
    patches: [...VPS_WORKER_PIN.patches],
    profiles: [{ features: 'superpoint_aachen', matcher: 'superpoint+lightglue', retrieval: 'netvlad' }],
    licence: { superpoint: 'non-commercial-research' },
    localizer: { ready: true, loadedMaps: 1, maxLoadedMaps: 3 },
    gpu: { cuda: true, name: 'NVIDIA GeForce RTX 4080 Laptop GPU' },
    ...overrides,
  }
}

/** A port on the loopback address that nothing listens on. */
async function closedPort(): Promise<number> {
  return await new Promise((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const address = probe.address()
      const port = typeof address === 'object' && address ? address.port : 0
      probe.close(() => resolve(port))
    })
  })
}

test('vpsWorkerConfig: unset is a skip with the remediation', () => {
  for (const values of [{}, { VPS_WORKER_URL: '' }, { VPS_WORKER_URL: '   ' }] as Array<Record<string, string>>) {
    const config = vpsWorkerConfig({ env: env(values) })
    assert(!config.ok)
    assertEquals(config.skippedReason, 'VPS_WORKER_URL is not set')
    assertEquals(config.remediation, VPS_WORKER_REMEDIATION)
  }
})

test('vpsWorkerConfig: a URL that is not http(s) is refused with the remediation', () => {
  for (const url of ['vps-worker:9050', 'ftp://vps-worker/maps', 'file:///etc/passwd', 'not a url', '//vps-worker:9050']) {
    const config = vpsWorkerConfig({ env: env({ VPS_WORKER_URL: url }) })
    assert(!config.ok, url)
    assertStringIncludes(config.skippedReason, 'http(s)', url)
    assertEquals(config.remediation, VPS_WORKER_REMEDIATION)
  }
})

test('vpsWorkerConfig: a URL with a user name or password is refused, and the refusal does not repeat it', () => {
  for (const url of ['http://user:the-password@vps-worker:9050', 'https://user@vps-worker:9050/', 'http://:the-password@vps-worker:9050']) {
    const config = vpsWorkerConfig({ env: env({ VPS_WORKER_URL: url }) })
    assert(!config.ok, url)
    assertStringIncludes(config.skippedReason, 'user name or password')
    assertEquals(config.remediation, VPS_WORKER_REMEDIATION)
    assertFalse(JSON.stringify(config).includes('the-password'))
    assertFalse(JSON.stringify(config).includes('user@'))
  }
  const query = vpsWorkerConfig({ url: 'http://vps-worker:9050/?token=x' })
  assert(!query.ok)
  assertStringIncludes(query.skippedReason, 'query')
})

test('vpsWorkerConfig: trailing slashes are stripped, and the option wins over the environment', () => {
  assertEquals(vpsWorkerConfig({ env: env({ VPS_WORKER_URL: 'http://vps-worker:9050/' }) }), { ok: true, url: 'http://vps-worker:9050' })
  assertEquals(vpsWorkerConfig({ url: ' https://gpu.example/vps// ' }), { ok: true, url: 'https://gpu.example/vps' })
  assertEquals(
    vpsWorkerConfig({ url: 'http://127.0.0.1:9050', env: env({ VPS_WORKER_URL: 'http://vps-worker:9050' }) }),
    { ok: true, url: 'http://127.0.0.1:9050' },
  )
})

test('fetchWorkerHealth: unset, a refused connection and a fetch that throws are skips with the remediation', async () => {
  const unset = await fetchWorkerHealth(vpsWorkerConfig({ env: env({}) }))
  assertEquals(unset, { status: 'skipped', skippedReason: 'VPS_WORKER_URL is not set', remediation: VPS_WORKER_REMEDIATION })

  // A real refusal, on the loopback address: nothing listens on the port.
  const port = await closedPort()
  const refused = await fetchWorkerHealth(vpsWorkerConfig({ url: `http://127.0.0.1:${port}/` }), { timeoutMs: 5_000 })
  assert(refused.status === 'skipped', JSON.stringify(refused))
  assertEquals(refused.skippedReason, `the VPS worker did not answer at http://127.0.0.1:${port}`)
  assertEquals(refused.remediation, VPS_WORKER_REMEDIATION)

  const config = vpsWorkerConfig({ url: 'http://vps-worker:9050' })
  const rejecting = await fetchWorkerHealth(config, { _fetch: () => Promise.reject(new TypeError('fetch failed')) })
  assertEquals(rejecting.status, 'skipped')
  const throwing = await fetchWorkerHealth(config, { _fetch: () => { throw new Error('boom') } })
  assertEquals(throwing.status, 'skipped')
})

test('fetchWorkerHealth: a 500 or a malformed body is an error, it never throws, and it sends no credential', async () => {
  const config = vpsWorkerConfig({ url: 'http://vps-worker:9050/' })
  const asked: Array<{ url: string; auth: string | null }> = []
  const answering = (response: () => Response): typeof fetch => (input, init) => {
    asked.push({ url: String(input), auth: new Headers(init?.headers).get('authorization') })
    return Promise.resolve(response())
  }

  const failed = await fetchWorkerHealth(config, { _fetch: answering(() => new Response('boom', { status: 500 })) })
  assertEquals(failed, { status: 'error', error: 'the VPS worker answered HTTP 500 to /health' })
  const notJson = await fetchWorkerHealth(config, { _fetch: answering(() => new Response('<html>', { status: 200 })) })
  assert(notJson.status === 'error')
  assertStringIncludes(notJson.error, 'not JSON')
  const wrongShape = await fetchWorkerHealth(config, { _fetch: answering(() => Response.json({ ok: true, stub: true })) })
  assert(wrongShape.status === 'error')
  assertStringIncludes(wrongShape.error, 'malformed')
  const noGpu = await fetchWorkerHealth(config, { _fetch: answering(() => Response.json({ ...healthy(), gpu: { cuda: 'yes' } })) })
  assert(noGpu.status === 'error')
  assertStringIncludes(noGpu.error, 'gpu')

  const ok = await fetchWorkerHealth(config, { _fetch: answering(() => Response.json(healthy())) })
  assertEquals(ok, { status: 'ok', health: healthy() })
  assert(asked.every((a) => a.url === 'http://vps-worker:9050/health' && a.auth === null), JSON.stringify(asked))
})

test('parseVpsWorkerHealth keeps the known fields only, and names the first wrong one', () => {
  const parsed = parseVpsWorkerHealth({ ...healthy(), extra: 'kept out', localizer: { ready: true, loadedMaps: 2, maxLoadedMaps: 3, mapIds: ['x'] } })
  assert(parsed.ok)
  assertFalse('extra' in parsed.health)
  assertEquals(parsed.health.localizer, { ready: true, loadedMaps: 2, maxLoadedMaps: 3 })
  for (const [field, value] of [['licence', { superpoint: 'mit' }], ['patches', 'inliers'], ['upstream', { openvps: 1 }], ['localizer', { ready: true, loadedMaps: -1, maxLoadedMaps: 3 }]] as const) {
    const wrong = parseVpsWorkerHealth({ ...healthy(), [field]: value })
    assert(!wrong.ok, field)
    assertEquals(wrong.problem, field)
  }
})

test('workerPinProblem names another commit, a missing patch and a missing profile; the pin itself is null', () => {
  assertEquals(workerPinProblem(healthy()), null)

  const otherCommit = 'abb252080282f2b3a4ad8ea2bbaf0b5e13a1b3d1'
  const commit = workerPinProblem(healthy({ upstream: { openvps: VPS_WORKER_PIN.upstream.openvps, hloc: otherCommit } }))
  assert(commit)
  assertStringIncludes(commit, `HLOC at ${otherCommit}`)
  assertStringIncludes(commit, VPS_WORKER_PIN.upstream.hloc)

  const patch = workerPinProblem(healthy({ patches: VPS_WORKER_PIN.patches.filter((id) => id !== 'triangulate-from-prior') }))
  assert(patch)
  assertStringIncludes(patch, 'lacks the patch triangulate-from-prior')

  const profile = workerPinProblem(healthy({ profiles: [{ features: 'superpoint_aachen', matcher: 'superglue', retrieval: 'netvlad' }] }))
  assert(profile)
  assertStringIncludes(profile, 'does not build superpoint_aachen + superpoint+lightglue + netvlad')

  const all = workerPinProblem(healthy({
    upstream: { openvps: '', hloc: VPS_WORKER_PIN.upstream.hloc },
    patches: ['inliers', 'transform-keeps-scale'],
    profiles: [],
  }))
  assert(all)
  for (const part of ['names no OpenVPS commit', 'no-anchor-no-geopose', 'transform-keeps-scale', 'does not build']) assertStringIncludes(all, part)

  const reordered = workerPinProblem(healthy({ patches: [...VPS_WORKER_PIN.patches].reverse() }))
  assert(reordered)
  assertStringIncludes(reordered, 'another order')
})

test('VPS_WORKER_PIN is subsystems/vps-worker/pin.json', () => {
  const pin = JSON.parse(readFileSync(new URL('../../../subsystems/vps-worker/pin.json', import.meta.url), 'utf8')) as {
    upstream: unknown; python: unknown; patches: Array<{ id: string }>; profiles: unknown; licence: unknown
  }
  assertEquals(VPS_WORKER_PIN.upstream, pin.upstream)
  assertEquals(VPS_WORKER_PIN.python, pin.python)
  assertEquals([...VPS_WORKER_PIN.patches], pin.patches.map((patch) => patch.id))
  assertEquals(VPS_WORKER_PIN.profiles, pin.profiles)
  assertEquals(VPS_WORKER_PIN.licence, pin.licence)
  assertEquals([...MAP_FILE_NAMES], [...WORKER_MAP_FILE_NAMES])
})

test('removeMap: unset is unconfigured and asks nothing; a held map is removed, another absent, and a refusal throws', async () => {
  let asked = 0
  const unset = createVpsWorkerClient(vpsWorkerConfig({ env: env({}) }), { _fetch: () => { asked++; return Promise.reject(new Error('no')) } })
  assertEquals(await unset.removeMap('vpsrev-1'), 'unconfigured')
  assertEquals(asked, 0)

  const seen: Array<{ method: string; url: string; auth: string | null }> = []
  const answers: Array<() => Response> = [
    () => Response.json({ removed: true }),
    () => Response.json({ removed: false }),
    () => new Response('down', { status: 502 }),
    () => Response.json({}),
  ]
  const client = createVpsWorkerClient(vpsWorkerConfig({ url: 'http://vps-worker:9050/' }), {
    _fetch: (input, init) => {
      seen.push({ method: init?.method ?? 'GET', url: String(input), auth: new Headers(init?.headers).get('authorization') })
      return Promise.resolve(answers.shift()!())
    },
  })
  assertEquals(await client.removeMap('vpsrev-job-1'), 'removed')
  assertEquals(await client.removeMap('vpsrev-job-2'), 'absent')
  await assertRejects(() => client.removeMap('vpsrev-job-3'), Error, 'HTTP 502')
  await assertRejects(() => client.removeMap('vpsrev-job-4'), Error, 'whether it held the map')
  assertEquals(seen.map((s) => [s.method, s.url, s.auth]), [
    ['DELETE', 'http://vps-worker:9050/maps/vpsrev-job-1', null],
    ['DELETE', 'http://vps-worker:9050/maps/vpsrev-job-2', null],
    ['DELETE', 'http://vps-worker:9050/maps/vpsrev-job-3', null],
    ['DELETE', 'http://vps-worker:9050/maps/vpsrev-job-4', null],
  ])
  await assertRejects(() => client.removeMap('../x'), Error, 'not a map id')
  await assertRejects(() => client.removeMap('vpsrev.1'), Error, 'not a map id')
  assertEquals(seen.length, 4, 'a bad id asks nothing')

  const unreachable = createVpsWorkerClient(vpsWorkerConfig({ url: `http://127.0.0.1:${await closedPort()}` }))
  await assertRejects(() => unreachable.removeMap('vpsrev-1'))
})

test('vpsWorkerSkipFields: the result matches SKIP_RESULT_RE, and jobSkip reads the reason and the remediation back', () => {
  const skip = { skippedReason: 'VPS_WORKER_URL is not set', remediation: VPS_WORKER_REMEDIATION }
  const fields = vpsWorkerSkipFields('VPS map build', 'vps-map-build-skip', skip)
  assertEquals(fields.status, 'completed')
  assertEquals(fields.result, `VPS map build skipped: VPS_WORKER_URL is not set — ${VPS_WORKER_REMEDIATION}`)
  assertEquals(fields.artifacts[0]!.type, 'vps-map-build-skip')
  const read = jobSkip({
    jobId: 'job-1',
    type: 'optimize-scan',
    status: fields.status,
    result: fields.result,
    artifacts: fields.artifacts,
    createdAt: '2026-11-30T00:00:00.000Z',
  })
  assertEquals(read, { reason: 'VPS_WORKER_URL is not set', remediation: VPS_WORKER_REMEDIATION })
  // The worded result alone, as a job that keeps no artifact would leave it, is a skip too.
  const worded = jobSkip({ jobId: 'job-2', type: 'optimize-scan', status: 'completed', result: fields.result, createdAt: '2026-11-30T00:00:00.000Z' })
  assert(worded)
  assertMatch(worded.reason ?? '', /^VPS_WORKER_URL is not set/)
})

test('describeWorkerHealth names stub mode or the GPU, the licence, and a pin problem', () => {
  const stub = describeWorkerHealth(healthy({ stub: true, gpu: { cuda: false, name: null } }))
  assertStringIncludes(stub, 'stub mode')
  assertStringIncludes(stub, 'non-commercial-research')
  const gpu = describeWorkerHealth(healthy())
  assertStringIncludes(gpu, 'NVIDIA GeForce RTX 4080 Laptop GPU')
  assertStringIncludes(gpu, 'non-commercial-research')
  assertStringIncludes(describeWorkerHealth(healthy({ localizer: { ready: false, loadedMaps: 0, maxLoadedMaps: 3 } })), 'starting')
  assertStringIncludes(describeWorkerHealth(healthy({ gpu: { cuda: false, name: null } })), 'no CUDA GPU')
  assertStringIncludes(describeWorkerHealth(healthy({ patches: ['inliers'] })), 'not the pinned one')
  assertStringIncludes(describeWorkerHealth({ ok: true }), 'not as the VPS worker does')
})

test("the worker's scrubPaths is the server's: the same rules on every case", () => {
  const cases = [
    'E1 could not read /home/someone/scans/sessions/sess-abc/kf-00003.jpg: bad file',
    'failed (exit 1): mapper | no model in "/var/lib/scan/projects/proj-1/register-work/job-9/sparse"',
    'image sess-abc/kf-00012.jpg has no features',
    'kf-00001.jpg and kf-00002.jpg',
    'C:\\Users\\someone\\scans\\kf-00001.jpg could not be read',
    '--database_path=/data/scans/projects/proj-1/db.db was locked',
    '12 of 14 photographs were placed (86%)',
    'E could not open /srv/Jane Doe Home/scans/sessions/sess-abc/kf-00003.jpg: No such file',
    'E database error: unable to open database file (C:\\Users\\Jane Doe\\scans\\projects\\proj-1\\db.db)',
    'E file:///srv/Jane Doe Home/scans/projects/proj-1/register-work/job-1/db.db could not be locked',
    'E could not read ~/scans/sessions/sess-abc/kf-00003.jpg',
    'E can\'t read \'/srv/My House/db.db\'',
    'FileNotFoundError: [Errno 2] No such file or directory: \'/app/vps-worker/work/maps/vpsrev-1/input/images/sess-a/kf-00001.jpg\'',
    '',
  ]
  const roots = ['/srv/Jane Doe Home/scans/sessions', 'C:\\Users\\Jane Doe\\scans', 'python3']
  for (const text of cases) {
    assertEquals(workerScrubPaths(text), scrubPaths(text), text)
    assertEquals(workerScrubPaths(text, roots), scrubPaths(text, roots), text)
  }
})
