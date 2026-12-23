/** Opt-in integration test. Use trusted simulator fixtures only. The harness always
 * creates a new local server with disposable directories and no existing users.
 * Exercise Quest upload semantics with a synthetic calibrated stereo triplet.
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { startServer } from '../unit/server/server_core_harness.ts'

const [session, roomFile] = process.argv.slice(2)
assert.ok(
  session && roomFile,
  'Pass the generated WebXR session directory and corresponding simulator room.json',
)
const {
  SCAN_MAPANYTHING_PYTHON: python,
  SCAN_MAPANYTHING_WEIGHTS: weights,
  SCAN_MAPANYTHING_DEVICE: device = 'cpu',
} = process.env
assert.ok(
  python && isAbsolute(python) && weights && isAbsolute(weights),
  'Set absolute worker and checkpoint paths',
)
assert.ok(['cpu', 'mps', 'cuda'].includes(device))
const rows = (await readFile(join(session, 'keyframes.jsonl'), 'utf8'))
  .trim()
  .split('\n')
  .slice(0, 3)
  .map((line) => JSON.parse(line))
assert.deepEqual(
  rows.map((r) => r.index),
  [60, 72, 84],
)
const room = JSON.parse(await readFile(roomFile, 'utf8'))
const server = await startServer({
  SCAN_MAPANYTHING: '1',
  SCAN_MAPANYTHING_DEVICE: device,
  SCAN_MAPANYTHING_PYTHON: python,
  SCAN_MAPANYTHING_WEIGHTS: weights,
  OMP_NUM_THREADS: '2',
})
try {
  const id = (await server.post('/sessions', {})).json().sessionId
  const base = '/sessions/' + id
  for (const [i, row] of rows.entries()) {
    const { file, intrinsics, ...meta } = row
    assert.equal(file, 'kf-' + String(row.index).padStart(5, '0') + '.jpg')
    assert.equal(row.epoch, room.epoch)
    const form = new FormData()
    const photo = await readFile(join(session, file))
    form.set('image', new Blob([photo], { type: 'image/jpeg' }), 'photo.jpg')
    const { width, height, fy } = intrinsics
    form.set(
      'meta',
      JSON.stringify({
        ...meta,
        index: i,
        scaleMode: 'native-metric',
        capturedAt: 1797330600000 + row.timestamp,
        intrinsics: {
          ...intrinsics,
          fovYDeg: (2 * Math.atan(height / (2 * fy)) * 180) / Math.PI,
          aspect: width / height,
          sourceWidth: width,
          sourceHeight: height,
        },
      }),
    )
    const sent = await server.request('POST', base + '/keyframes', { body: form })
    assert.equal(sent.status, 200, 'Keyframe not accepted')
  }
  const saved = await server.post(base + '/finalize', {
    registerScan: true,
    source: 'quest-passthrough',
    room,
  })
  assert.equal(saved.status, 200)
  assert.equal(saved.json().roomPlaneStatus, 'saved')
  assert.equal(saved.json().roomMeshStatus, 'saved')
  const jobs = async () => (await server.get('/worlds/default/jobs')).json()
  const scanId = (await jobs()).find((j) => j.type === 'floor-plan')?.scanId
  assert.ok(scanId)
  const queued = await server.post('/worlds/default/jobs', { type: 'room-reconstruct', scanId, payload: { mapAnything: true } })
  assert.equal(queued.status, 202)
  const end = Date.now() + 11 * 60_000
  let job
  do {
    await sleep(350)
    job = (await jobs()).find((j) => j.type === 'room-reconstruct' && j.scanId === scanId)
  } while (Date.now() < end && (!job || ['queued', 'processing'].includes(job.status)))
  assert.equal(job?.status, 'completed')
  const estimate = job.artifacts.find((a) => a.type === 'room-estimate')
  const roomModel = job.artifacts.find((a) => a.type === 'room-model')
  assert.equal(roomModel?.metadata?.source, 'mesh')
  assert.equal(
    estimate?.metadata?.measured,
    false,
    'Expected the optional MapAnything worker to produce a separate estimate',
  )
  assert.equal(estimate.metadata.frames, 3)
  assert.ok(estimate.metadata.points > 0)
  assert.notEqual(estimate.url, roomModel.url)
  const metrics = {}
  for (const item of [roomModel, estimate]) {
    const response = await server.get(item.url)
    assert.equal(response.status, 200)
    const body = Buffer.from(response.body)
    assert.equal(body.toString('ascii', 0, 4), 'glTF')
    assert.equal(body.readUInt32LE(8), body.length)
    metrics[item.type] = { points: item.metadata.points, bytes: body.length }
  }
  const result = await server.request('DELETE', base + '?withScans=1')
  assert.equal(result.status, 200)
  for (const item of [roomModel, estimate]) assert.equal((await server.get(item.url)).status, 404)
  console.log(
    JSON.stringify({ input: 'simulator', planes: 'saved', mesh: 'saved', ...metrics, withdrawn: true }),
  )
} finally {
  await server.stop()
}
