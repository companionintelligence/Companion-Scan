/**
 * Run with Node 26 from a checkout with dependencies installed.
 * Bounded, loopback-only HTTP load. Real session storage, JPEG upload, GLB
 * and finalize routes. No user scenes, device connections or model workers.
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { emptyGlb } from '../tests/unit/server/georef_server_support.ts'
import { companionSession, SIGN_IN_ON, startServer } from '../tests/unit/server/server_core_harness.ts'

const [clients = 4, frames = 25] = process.argv.slice(2).map(Number)
assert(process.argv.length <= 4 && Number.isInteger(clients) && clients >= 1 && clients <= 12 &&
  Number.isInteger(frames) && frames >= 1 && frames <= 100, 'Usage: node scripts/bench-capture-save.mjs [clients 1–12] [frames 1–100]')
const width = 640
const height = 480
const bytes = Buffer.alloc(width * height)
for (let i = 0; i < bytes.length; i++) bytes[i] = (Math.imul(i, 2654435761) >>> 24) & 255
const jpeg = new Blob([await sharp(bytes, { raw: { width, height, channels: 1 } }).jpeg({ quality: 75 }).toBuffer()], { type: 'image/jpeg' })
const glb = new Blob([emptyGlb()], { type: 'model/gltf-binary' })
const timings = new Map()
const server = await startServer({ ...SIGN_IN_ON, LISTEN_HOST: '127.0.0.1', SCAN_MASK_AUTO: '0' })
async function measure(operation, send, expected) {
  const start = performance.now()
  const response = await send()
  if (!timings.has(operation)) timings.set(operation, [])
  timings.get(operation).push(performance.now() - start)
  assert.ok(expected.includes(response.status), operation + ' got HTTP ' + response.status)
  return response
}
async function walk(client) {
  const auth = { bearer: await companionSession() }
  const opened = await measure('open', () => server.post('/sessions', {}, auth), [201])
  const { sessionId } = opened.json()
  const route = '/sessions/' + sessionId
  for (let index = 0; index < frames; index++) {
    const form = new FormData()
    form.set('image', jpeg, 'frame.jpg')
    form.set('meta', JSON.stringify({ index, intrinsics: { width, height, fovYDeg: 55 } }))
    await measure('frame', () => server.request('POST', route + '/keyframes', { body: form, ...auth }), [200, 201, 202])
  }
  const upload = () => {
    const body = new FormData()
    body.set('file', glb, 'room.glb')
    body.set('metadata', JSON.stringify({ sessionId, poseCount: frames, pointCount: 0, revision: 0 }))
    return server.request('POST', '/upload-scan', { body, ...auth, headers: { 'Idempotency-Key': 'bench-walk-' + client } })
  }
  const { filename } = (await measure('upload', upload, [200])).json()
  assert.equal((await measure('retry', upload, [200])).json().filename, filename, 'Duplicate upload after retry')
  await measure('finalize', () => server.post(route + '/finalize', { glbFilename: filename }, auth), [200])
  const folder = join(server.sessionsDir, sessionId)
  const stored = (await readFile(join(folder, 'keyframes.jsonl'), 'utf8')).trim().split('\n').map(s => JSON.parse(s))
  assert.equal(stored.length, frames)
  assert.equal(new Set(stored.map(f => f.file)).size, frames)
  assert.deepEqual(stored.map(f => f.index), Array.from({ length: frames }, (_, i) => i))
  assert.equal((await readFile(join(server.scansDir, filename))).length, glb.size)
  return filename
}
try {
  const start = performance.now()
  const runs = await Promise.allSettled(Array.from({ length: clients }, (_, i) => walk(i)))
  const seconds = (performance.now() - start) / 1000
  const failed = runs.filter(r => r.status === 'rejected')
  const filenames = new Set(runs.filter(r => r.status === 'fulfilled').map(r => r.value))
  const stages = {}
  for (const [stage, values] of timings) {
    values.sort((a, b) => a - b)
    const percentile = p => Math.round(values[Math.ceil(values.length * p) - 1] * 10) / 10
    stages[stage] = { count: values.length, p50ms: percentile(.5), p95ms: percentile(.95), maxMs: percentile(1) }
  }
  console.log(JSON.stringify({ clients, framesPerClient: frames, frameBytes: jpeg.size, seconds, verifiedScans: filenames.size,
    failedWalks: failed.length, verifiedFramesPerSecond: Math.round(10 * filenames.size * frames / seconds) / 10, stages }, null, 2))
  if (failed.length) throw failed[0].reason
  assert.equal(filenames.size, clients, 'Different walks resolved to the same saved scan')
} finally {
  await server.stop()
}
