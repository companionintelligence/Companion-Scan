/** Opt-in replay of the five public Mossy Forest views through a disposable Scan server.
 * The hash pin prevents accidentally using a different or private photo set.
 * Stage the model weights locally first. No Hub peer or device is required.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { companionSession, SIGN_IN_ON, startServer, waitForJob } from '../unit/server/server_core_harness.ts'

const assets = process.argv[2]
const python = process.env.GROUNDED_SAM2_PYTHON
assert.ok(assets, 'Pass the assets directory from the offline simulator review')
assert.ok(python && isAbsolute(python), 'Set GROUNDED_SAM2_PYTHON to the worker interpreter')
const hashes = [
  'c2bf697977b356caa2ee1e6b827447dbe218ea153bfddfb7b8bb04fb7b0afade',
  '1b8971154f8898eefd27e0d4e08741534692206828e784069706d8857843de16',
  '58aca076cb73894275049965252c74c5d2f5c2d0256cf85e081834d0ea682166',
  '2a17a5372bd7a7ba5c07f6949b6920fee349107bcaa46f613f84a82f7b52d767',
  'e39e320f979b788dce4a14fa88fb0b66b49f3546f333a69cb725a09c9f9326a5',
]
const photos = await Promise.all(hashes.map(async (expected, index) => {
  const bytes = await readFile(join(assets, 'mossy_forest-' + index + '.jpg'))
  assert.equal(createHash('sha256').update(bytes).digest('hex'), expected)
  return bytes
}))
const server = await startServer({
  ...SIGN_IN_ON,
  GROUNDED_SAM2_PYTHON: python,
  GROUNDED_SAM2_DEVICE: process.env.GROUNDED_SAM2_DEVICE ?? 'auto',
  SCAN_MASK_FOCUS_RECOVERY: '1',
  OMP_NUM_THREADS: '2',
  ...(process.env.HF_HOME ? { HF_HOME: process.env.HF_HOME } : {}),
})
try {
  const auth = { bearer: await companionSession() }
  const session = await server.post('/sessions', {}, auth)
  assert.equal(session.status, 201)
  const path = '/sessions/' + session.json().sessionId
  for (const [index, bytes] of photos.entries()) {
    const form = new FormData()
    form.append('image', new Blob([bytes], { type: 'image/jpeg' }), 'kf-' + String(index).padStart(5, '0') + '.jpg')
    form.append('meta', JSON.stringify({ index, timestamp: (index + 1) * 3000 }))
    assert.equal((await server.request('POST', path + '/keyframes', { ...auth, body: form })).status, 200)
  }
  assert.equal((await server.post(path + '/finalize', { registerScan: true }, auth)).status, 200)
  const { scans } = (await server.get('/worlds/default', auth)).json()
  assert.equal(scans.length, 1)
  const payload = {
    engine: 'grounded-sam2',
    prompt: 'tree trunk, tree stump, rock, branch, forest path, moss, bush, fallen log',
    focusLabels: 'tree trunk, rock',
    maxFrames: photos.length,
    threshold: 0.3,
  }
  const started = performance.now()
  const queued = await server.post('/worlds/default/jobs', {
    type: 'grounded-sam2', scanId: scans[0].scanId, payload,
  }, auth)
  assert.equal(queued.status, 202)
  const job = await waitForJob(server, 'default', queued.json().jobId, { ...auth, timeoutMs: 600_000 })
  assert.equal(job.status, 'completed', job.result)
  const url = path + '/grounded-sam2.json'
  const anonymous = await server.get(url)
  assert.equal(anonymous.status, 401)
  const result = await server.get(url, auth)
  assert.equal(result.status, 200)
  assert.equal(result.headers.get('cache-control'), 'private, no-store')
  const data = result.json()
  assert.deepEqual(data.frames.map(f => f.sha256), hashes)
  assert.deepEqual(data.objects, [], 'Unposed photos must not create 3D objects')
  const views = data.frames.map(f => ({
    sha256: f.sha256,
    masks: f.instances.length,
    evidence: f.instances.filter(i => i.confirmation?.startsWith('crop:')).map(i => {
      assert.equal(i.confirmation, 'crop:' + i.label)
      assert.ok(i.areaPx > 0 && i.maskPng)
      return i.label
    }),
  }))
  assert.ok(views.some(view => view.evidence.includes('tree trunk')), 'Expected a recovered trunk')
  assert.ok(views.some(view => view.evidence.includes('rock')), 'Expected a recovered rock')
  console.log(JSON.stringify({
    device: data.device, elapsedMs: Math.round(performance.now() - started),
    anonymous: anonymous.status, authenticated: result.status, objects: data.objects.length, views,
  }, null, 2))
} finally {
  await server.stop()
}
