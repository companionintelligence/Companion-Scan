/**
 * Wave 14-0002 (F-29, FN-134, FN-135): the capability report's new rows.
 *
 * splat-finish (node and splat-transform), sensenova-vision, the 4d-capture
 * host, Companion Memory and the inference engine had no probe. The services
 * are rows of kind `service`: `found` means an address is configured, and
 * whether it answered is `reachable`, measured only with versions on, since the
 * browser fetches `?versions=0` and that must stay free of network calls. No
 * token value ever reaches the report.
 *
 * Wave 22 ticket 0001 added the VPS worker's row (`vps-worker`, VPS_WORKER_URL). It takes no token, so its health
 * request carries no Authorization header, and its detail names stub mode or the GPU, and the SuperPoint licence.
 *
 * Run: node --test tests/unit/server/wp-runners-capabilities.test.ts
 */
import { assert, assertEquals, assertFalse, assertStringIncludes } from './assert.ts'
import {
  type CapabilityProbeOptions,
  formatCapabilityReport,
  probeCapabilities,
  serviceOrigin,
  type ToolCapability,
  withoutAddress,
} from '../../../server/capabilities.ts'
import { onnxModelPaths } from '../../../server/lfm-driver-onnx.ts'
import { REPO_ROOT } from '../../../server/repo-root.ts'
import { VPS_WORKER_PIN, VPS_WORKER_REMEDIATION } from '../../../server/vps/vps_worker.ts'
import { join, resolve, sep } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

function probe(env: Record<string, string>, opts: Partial<CapabilityProbeOptions> = {}) {
  return probeCapabilities({
    platform: 'linux',
    arch: 'x86_64',
    nodeVersion: '0.0.0-test',
    home: '/home/t',
    env: (name) => env[name],
    versions: false,
    _isRunnable: () => Promise.resolve(false),
    _isDir: () => Promise.resolve(false),
    _isFile: () => Promise.resolve(false),
    _listDir: () => Promise.resolve([]),
    _whichPath: () => Promise.resolve(null),
    _run: () => Promise.resolve(null),
    ...opts,
  })
}

function row(report: { tools: ToolCapability[] }, id: string): ToolCapability {
  const t = report.tools.find((x) => x.id === id)
  assert(t, `no row for ${id}`)
  return t
}

test('capabilities: splat-finish, sensenova and the three services each have a row and a stage', async () => {
  const report = await probe({})
  for (const id of [
    'splat-finish-node',
    'splat-transform-cli',
    'sensenova-bash',
    'sensenova-dir',
    'sensenova-model',
    'fdanyone-host',
    'companion-memory',
    'inference-engine',
  ]) {
    const t = row(report, id)
    assertEquals(t.found, false, id)
    assert((t.remediation ?? '').length > 20, `${id} has no actionable remediation`)
  }
  for (const stage of ['splat-finish', 'sensenova-vision', 'person-4d-reconstruct', 'memory-push', 'capture-inference']) {
    const p = report.pipelines.find((x) => x.id === stage)
    assert(p, `no stage ${stage}`)
    assertEquals(p.status, 'blocked', stage)
  }
})

test('capabilities: the ingest stage no longer claims /ingest-photos needs ffmpeg', async () => {
  const report = await probe({})
  assertFalse(row(report, 'ffmpeg').usedBy.includes('ingest-photos'))
  assertFalse((report.pipelines.find((p) => p.id === 'ingest-video')?.label ?? '').includes('photos'))
})

test('capabilities: versions off makes no network request, even with every service configured', async () => {
  let fetched = 0
  const report = await probe(
    { FDANYONE_HOST: 'http://gpu.example:9040', FDANYONE_TOKEN: 'secret', CI_SERVER_URL: 'https://mem.example/api', CI_SERVER_TOKEN: 't', OLLAMA_HOST: '127.0.0.1:11434' },
    { _fetch: () => { fetched++; return Promise.reject(new Error('no network in this test')) } },
  )
  assertEquals(fetched, 0)
  assertEquals(row(report, 'fdanyone-host').found, true)
  assertEquals(row(report, 'fdanyone-host').reachable, undefined)
  assertEquals(row(report, 'companion-memory').found, true)
  assertEquals(row(report, 'inference-engine').found, true)
})

test('capabilities: a service row carries an origin only, never a path, a user or a token', async () => {
  const report = await probe({
    FDANYONE_HOST: 'http://user:pw@gpu.example:9040/base/',
    FDANYONE_TOKEN: 'the-secret-token',
    CI_SERVER_URL: 'https://mem.example/api',
    CI_SERVER_TOKEN: 'the-memory-key',
  })
  assertEquals(row(report, 'fdanyone-host').path, 'http://gpu.example:9040')
  assertEquals(row(report, 'companion-memory').path, 'https://mem.example')
  const text = JSON.stringify(report) + formatCapabilityReport(report)
  for (const secret of ['the-secret-token', 'the-memory-key', 'pw@']) assertFalse(text.includes(secret), secret)
})

test('capabilities: with versions on, the 4d-capture host is asked /health with the bearer token', async () => {
  const seen: Array<{ url: string; auth: string | null }> = []
  const report = await probe(
    { FDANYONE_HOST: 'http://gpu.example:9040/', FDANYONE_TOKEN: 'tok', OLLAMA_HOST: 'http://127.0.0.1:11434' },
    {
      versions: true,
      _fetch: (input, init) => {
        const url = String(input)
        seen.push({ url, auth: new Headers(init?.headers).get('authorization') })
        if (url.endsWith('/health')) return Promise.resolve(Response.json({ ok: true, stub: true }))
        return Promise.resolve(new Response('down', { status: 503 }))
      },
    },
  )
  assertEquals(seen.find((s) => s.url === 'http://gpu.example:9040/health')?.auth, 'Bearer tok')
  const fd = row(report, 'fdanyone-host')
  assertEquals(fd.reachable, true)
  assertStringIncludes(fd.detail ?? '', 'stub')
  // A configured Ollama that answers 503 is found (configured) and unreachable, which warns its stage.
  const engine = row(report, 'inference-engine')
  assertEquals([engine.found, engine.reachable], [true, false])
  const stage = report.pipelines.find((p) => p.id === 'capture-inference')!
  assertEquals(stage.status, 'ready')
  assert(stage.warnings.some((w) => w.includes('did not answer')), stage.warnings.join(' | '))
})

test('capabilities: the default Ollama address is not found until something answers there', async () => {
  // An unmeasured default is nobody's statement: a versions=0 report must not call it ok.
  const off = await probe({})
  assertEquals(row(off, 'inference-engine').found, false)
  assertStringIncludes(row(off, 'inference-engine').remediation ?? '', 'not probed')
  const on = await probe({}, {
    versions: true,
    _fetch: () => Promise.resolve(Response.json({ models: [{ name: 'm' }] })),
  })
  const engine = row(on, 'inference-engine')
  assertEquals([engine.found, engine.reachable, engine.via], [true, true, 'fallback'])
})

test('capabilities: an OLLAMA_HOST that is no address is a row that says so, not a report that fails', async () => {
  const report = await probe({ OLLAMA_HOST: 'not a url' })
  const engine = row(report, 'inference-engine')
  assertEquals([engine.found, engine.path, engine.searched], [false, undefined, ['env:OLLAMA_HOST']])
  assertEquals(engine.remediation, 'OLLAMA_HOST is not a usable address. Set it to host:port or a URL.')
  assertStringIncludes(formatCapabilityReport(report), 'OLLAMA_HOST is not a usable address')
})

test('capabilities: with OLLAMA_API_KEY the pool is asked with it, no redirect is followed, and the report holds no key', async () => {
  const seen: Array<{ url: string; auth: string | null; redirect: RequestRedirect | undefined }> = []
  const report = await probe({ OLLAMA_HOST: 'https://hub.example.ts.net/api/inference/pool', OLLAMA_API_KEY: ' pool-key ' }, {
    versions: true,
    _fetch: (input, init) => {
      seen.push({ url: String(input), auth: new Headers(init?.headers).get('authorization'), redirect: init?.redirect })
      return Promise.resolve(new Response('Unauthorized', { status: 401 }))
    },
  })
  assertEquals(seen, [{ url: 'https://hub.example.ts.net/api/inference/pool/api/tags', auth: 'Bearer pool-key', redirect: 'manual' }])
  const engine = row(report, 'inference-engine')
  assertEquals([engine.reachable, engine.detail], [false, 'refused the credentials (HTTP 401)'])
  assertFalse((JSON.stringify(report) + formatCapabilityReport(report)).includes('pool-key'))

  // For a report anyone can read, the pool's address is left out of every line that would name it.
  const open = withoutAddress(report, 'https://hub.example.ts.net/api/inference/pool', 'a Companion Hub')
  assertEquals(row(open, 'inference-engine').path, 'a Companion Hub')
  assertFalse((JSON.stringify(open) + formatCapabilityReport(open)).includes('hub.example.ts.net'))
  assertStringIncludes(JSON.stringify(report), 'hub.example.ts.net')
})

test('capabilities: INFERENCE_MODE=onnx is found when its model directory exists', async () => {
  const missing = await probe({ INFERENCE_MODE: 'onnx', MODEL_DIR: '/models/onnx/' })
  assertEquals(row(missing, 'inference-engine').found, false)
  const present = await probe({ INFERENCE_MODE: 'onnx', MODEL_DIR: '/models/onnx/' }, {
    _isDir: (p) => Promise.resolve(p === '/models/onnx/'),
  })
  assertEquals(row(present, 'inference-engine').found, true)
})

test('onnxModelPaths: an absolute folder is taken as written, any other from the repo root, and both end in a separator', () => {
  const folder = resolve('models', 'lfm') // on Windows it starts with a drive, which as a URL is a scheme
  const repo = fileURLToPath(REPO_ROOT)
  const both = (value?: string) => Object.values(onnxModelPaths((name) => (/^(MODEL|TOKENIZER)_DIR$/.test(name) ? value : undefined)))
  assertEquals(both(folder), [folder + sep, folder + sep])
  assertEquals(both(`${folder}/`), [`${folder}/`, `${folder}/`])
  assertEquals(both('./models/lfm'), [join(repo, 'models', 'lfm', sep), join(repo, 'models', 'lfm', sep)])
  assertEquals(both(`${pathToFileURL(folder)}/`), [folder + sep, folder + sep])
  const model = join(repo, 'public', 'models', 'LiquidAI', 'LFM2.5-VL-1.6B-ONNX', sep)
  assertEquals(both(), [join(model, 'onnx', sep), model])
})

/** A VPS worker's `/health` answer at the pin. */
function workerHealth(stub: boolean) {
  return {
    status: 'ok',
    service: 'vps-worker',
    stub,
    upstream: { ...VPS_WORKER_PIN.upstream },
    patches: [...VPS_WORKER_PIN.patches],
    profiles: [{ features: 'superpoint_aachen', matcher: 'superpoint+lightglue', retrieval: 'netvlad' }],
    licence: { superpoint: 'non-commercial-research' },
    localizer: { ready: true, loadedMaps: 0, maxLoadedMaps: 3 },
    gpu: stub ? { cuda: false, name: null } : { cuda: true, name: 'NVIDIA GeForce RTX 4080 Laptop GPU' },
  }
}

test('capabilities: with VPS_WORKER_URL unset, the vps-worker row is not found and has the remediation', async () => {
  const report = await probe({})
  const row = report.tools.find((t) => t.id === 'vps-worker')
  assert(row, 'no vps-worker row')
  assertEquals([row.kind, row.found, row.envVar, row.path], ['service', false, 'VPS_WORKER_URL', undefined])
  assertEquals(row.remediation, VPS_WORKER_REMEDIATION)
  assertEquals(row.searched, ['env:VPS_WORKER_URL'])
})

test('capabilities: a VPS_WORKER_URL that is not http(s), or holds a user name or password, is refused, and the row says why', async () => {
  const bare = row(await probe({ VPS_WORKER_URL: 'vps-worker:9050' }), 'vps-worker')
  assertEquals(bare.found, false)
  assertStringIncludes(bare.remediation ?? '', 'http(s)')
  assertStringIncludes(bare.remediation ?? '', VPS_WORKER_REMEDIATION)
  const report = await probe({ VPS_WORKER_URL: 'http://user:the-password@vps-worker:9050' })
  const credentialed = row(report, 'vps-worker')
  assertEquals(credentialed.found, false)
  assertStringIncludes(credentialed.remediation ?? '', 'user name or password')
  const text = JSON.stringify(report) + formatCapabilityReport(report)
  for (const secret of ['the-password', 'user:', 'user@']) assertFalse(text.includes(secret), secret)
})

test('capabilities: versions off asks the VPS worker nothing, and the row prints an origin only', async () => {
  let fetched = 0
  const report = await probe(
    { VPS_WORKER_URL: 'http://vps-worker:9050/base/' },
    { _fetch: () => { fetched++; return Promise.reject(new Error('no network in this test')) } },
  )
  assertEquals(fetched, 0)
  const worker = row(report, 'vps-worker')
  assertEquals([worker.found, worker.path, worker.via, worker.reachable], [true, 'http://vps-worker:9050', 'env', undefined])
  assertFalse(JSON.stringify(report).includes('/base'))
})

test('capabilities: with versions on, the VPS worker is asked <url>/health with no Authorization header, and names stub mode or the GPU, and the licence', async () => {
  for (const stub of [true, false]) {
    const seen: Array<{ url: string; auth: string | null }> = []
    const report = await probe(
      { VPS_WORKER_URL: 'http://vps-worker:9050/', FDANYONE_TOKEN: 'not-for-the-worker' },
      {
        versions: true,
        _fetch: (input, init) => {
          seen.push({ url: String(input), auth: new Headers(init?.headers).get('authorization') })
          return Promise.resolve(Response.json(workerHealth(stub)))
        },
      },
    )
    const asked = seen.filter((s) => s.url.startsWith('http://vps-worker:9050'))
    assertEquals(asked, [{ url: 'http://vps-worker:9050/health', auth: null }])
    const worker = row(report, 'vps-worker')
    assertEquals([worker.found, worker.reachable], [true, true])
    assertStringIncludes(worker.detail ?? '', stub ? 'stub mode' : 'NVIDIA GeForce RTX 4080 Laptop GPU')
    assertStringIncludes(worker.detail ?? '', 'non-commercial-research')
  }
})

test('capabilities: a VPS worker that answers 500 is configured and unreachable; one at another pin says so', async () => {
  const down = await probe({ VPS_WORKER_URL: 'http://vps-worker:9050' }, {
    versions: true,
    _fetch: () => Promise.resolve(new Response('down', { status: 500 })),
  })
  assertEquals([row(down, 'vps-worker').found, row(down, 'vps-worker').reachable, row(down, 'vps-worker').detail], [true, false, 'answered HTTP 500'])
  const other = await probe({ VPS_WORKER_URL: 'http://vps-worker:9050' }, {
    versions: true,
    _fetch: () => Promise.resolve(Response.json({ ...workerHealth(false), patches: ['inliers'] })),
  })
  assertStringIncludes(row(other, 'vps-worker').detail ?? '', 'not the pinned one')
})

test('serviceOrigin: only http(s) URLs have an origin', () => {
  assertEquals(serviceOrigin('https://a.example:1/x?y'), 'https://a.example:1')
  assertEquals(serviceOrigin('gpu.example:9040'), null)
  assertEquals(serviceOrigin('file:///etc/passwd'), null)
})
