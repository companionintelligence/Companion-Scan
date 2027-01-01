import assert from 'node:assert/strict'
import { test } from 'node:test'
import { access, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pointCloudGlb } from '../../fixtures/place-register/point-cloud-glb.ts'
import { reviewPhotos } from '../../../server/photo_review.ts'
import { scanIdFor } from '../../../server/scan_id.ts'
import type { PhotoReport } from '../../../src/viewer/photo-review-types.ts'
import {
  companionSession, defaultWorldTokens, SIGN_IN_ON, startServer, TEST_EMAIL,
  waitForJob, type RunningServer,
} from './server_core_harness.ts'

const guest = 'editor@example.com'
const identities = { ...SIGN_IN_ON, PORTAL_OIDC_ALLOWED_EMAILS: TEST_EMAIL + ',' + guest }

async function ownedScan(server: RunningServer) {
  const auth = { bearer: await companionSession() }
  const session = (await server.post('/sessions', {}, auth)).json<{ sessionId: string }>()
  const data = await pointCloudGlb([0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 1, 1])
  const upload = new FormData()
  upload.append('file', new Blob([new Uint8Array(data)], { type: 'model/gltf-binary' }), 'room.glb')
  upload.append('metadata', JSON.stringify({ sessionId: session.sessionId, pointCount: 4, detections: [] }))
  const reply = await server.request('POST', '/upload-scan', { body: upload, ...auth })
  assert.equal(reply.status, 200, reply.text)
  const { filename, job } = reply.json<{ filename: string; job: string }>()
  assert.equal((await waitForJob(server, 'default', job, auth)).status, 'completed')
  const path = '/worlds/default/scans/' + scanIdFor(filename) + '/photo-review'
  return { auth, path, sidecar: join(server.scansDir, filename.replace(/\.glb$/, '.json')) }
}

function sample() {
  const pixels = Buffer.alloc(256 * 256 * 4)
  let seed = 71
  for (let i = 0; i < pixels.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    pixels.fill(seed >>> 24, i, i + 3)
    pixels[i + 3] = 255
  }
  const image = pixels.toString('base64')
  return { views: [{ frame: 'near', width: 256, height: 256, lens: [165, 165, 128, 128], photo: image, render: image, targets: [] }] }
}

test('Photo review requires an owning session before reading input, and releases its slot after errors', async () => {
  const server = await startServer({ ...identities, SCAN_PHOTO_REVIEW_PYTHON: '/no-such-python' })
  try {
    const { auth, path } = await ownedScan(server)
    const tokens = await defaultWorldTokens(server)
    for (const identity of [{}, { bearer: await companionSession(guest) }, { token: tokens.owner }, { token: auth.bearer }]) {
      const refused = await server.post(path, {}, identity)
      assert.ok([401, 403, 404].includes(refused.status), refused.text)
    }
    assert.equal((await server.request('POST', path, { body: '{}', ...auth })).status, 415)
    for (const invalid of [{}, { views: [] }, { views: Array(5).fill({}) }, { views: [{}], script: 'override' }]) {
      const response = await server.post(path, invalid, auth)
      assert.equal(response.status, 400)
      assert.match(response.headers.get('cache-control') ?? '', /no-store/)
    }
    const failed = await server.post(path, sample(), auth)
    assert.equal(failed.status, 503, failed.text)
    assert.doesNotMatch(failed.text, /no-such-python/)
    assert.equal((await server.post(path, {}, auth)).status, 400)
  } finally {
    await server.stop()
  }
})

test('Photo review rejects declared and chunked input above 20 MiB', async () => {
  const max = 20 * 1024 * 1024
  for (const request of [
    new Request('http://localhost', { method: 'POST', headers: { 'content-length': String(max + 1) } }),
    new Request('http://localhost', { method: 'POST', body: new Uint8Array(max + 1) }),
  ]) {
    const result = await reviewPhotos(request)
    assert.ok('status' in result && result.status === 413)
  }
})

test('Busy, cancelled and stale reviews never hand a private report to the caller', { skip: process.platform === 'win32' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'photo-review-'))
  const python = join(dir, 'python.cjs')
  const marker = join(dir, 'started')
  const finish = join(dir, 'finish')
  // An operator-configured test interpreter lets us change ownership while the worker holds the images.
  await writeFile(python, `#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
if (process.argv[2] !== '-B' || !process.argv[3].endsWith('/scripts/photo_review/review.py') || process.env.SESSION_SECRET) process.exit(1)
const { views } = JSON.parse(fs.readFileSync(0))
console.error('PRIVATE_WORKER_DIAGNOSTIC')
const report = JSON.stringify({ revision: 'a'.repeat(64), views, issues: [] })
if (views[0].frame === 'overflow') {
  process.stdout.write(report.padEnd(7 * 1024 * 1024 + 1))
} else {
  fs.writeFileSync(path.join(__dirname, 'started'), '')
  const wait = setInterval(() => {
    if (!fs.existsSync(path.join(__dirname, 'finish'))) return
    clearInterval(wait)
    console.log(report)
  }, 10)
}
`, { mode: 0o700 })
  const server = await startServer({ ...identities, SCAN_PHOTO_REVIEW_PYTHON: python })
  try {
    const { auth, path, sidecar } = await ownedScan(server)
    const started = async () => {
      for (let i = 0; i < 300 && !(await access(marker).then(() => true, () => false)); i++) await delay(20)
      await access(marker)
      await unlink(marker)
    }
    const controller = new AbortController()
    const interrupted = fetch('http://127.0.0.1:' + server.port + path, {
      method: 'POST', signal: controller.signal, body: JSON.stringify(sample()),
      headers: { Authorization: 'Bearer ' + auth.bearer, 'Content-Type': 'application/json' },
    })
    await started()
    const busy = await server.post(path, {}, auth)
    assert.equal(busy.status, 503)
    assert.equal(busy.headers.get('retry-after'), '15')
    controller.abort()
    await assert.rejects(interrupted, { name: 'AbortError' })
    for (let i = 0; i < 50 && (await server.post(path, {}, auth)).status === 503; i++) await delay(30)
    assert.equal((await server.post(path, {}, auth)).status, 400, 'disconnect releases the worker slot')
    const pending = server.post(path, sample(), auth)
    await started()
    const original = await readFile(sidecar, 'utf8')
    const metadata = JSON.parse(original)
    metadata.owner = { sub: 'sub-' + guest, email: guest }
    await writeFile(sidecar, JSON.stringify(metadata))
    await writeFile(finish, '')
    const stale = await pending
    assert.equal(stale.status, 409)
    assert.deepEqual(stale.json(), { error: 'Scan changed' })
    await writeFile(sidecar, original)
    const oversized = sample()
    oversized.views[0].frame = 'overflow'
    assert.equal((await server.post(path, oversized, auth)).status, 503)
    assert.doesNotMatch(server.log(), /PRIVATE_WORKER_DIAGNOSTIC/)
  } finally {
    await writeFile(finish, '')
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})

const python = process.env.SCAN_PHOTO_REVIEW_TEST_PYTHON
test('Owning session receives the direct report from OpenCV without altering the scan', {
  skip: !python && 'Set SCAN_PHOTO_REVIEW_TEST_PYTHON to an interpreter with NumPy and OpenCV',
}, async () => {
  const server = await startServer({ ...identities, SCAN_PHOTO_REVIEW_PYTHON: python! })
  try {
    const { auth, path, sidecar } = await ownedScan(server)
    const before = await readFile(sidecar, 'utf8')
    const payload = sample()
    const result = await server.post(path, payload, auth)
    assert.equal(result.status, 200, result.text.slice(0, 200))
    assert.match(result.headers.get('cache-control') ?? '', /private, no-store/)
    const report = result.json<PhotoReport>()
    assert.match(report.revision, /^[a-f0-9]{64}$/)
    assert.equal(report.views[0].camera.mode, 'rotation')
    assert.equal(report.views[0].camera.translation, null)
    assert.match(report.views[0].render, /^data:image\/jpeg;base64,/)
    assert.deepEqual(report.issues, [])
    payload.views[0].photo = 'not an image'
    assert.equal((await server.post(path, payload, auth)).status, 400)
    assert.equal(await readFile(sidecar, 'utf8'), before)
  } finally {
    await server.stop()
  }
})
