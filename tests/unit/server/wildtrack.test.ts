import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile, readdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  planTracking,
  prepareTracking,
  readTracking,
  runTracking,
  type TrackingOptions,
} from '../../../server/tracking/wildtrack.ts'

const chair = { label: 'chair', confidence: 0.94, bbox: [0.2, 0.2, 0.8, 0.8] }
const volume = {
  id: 'chair-A',
  semanticLabel: 'chair',
  center: { x: 0, y: 0, z: -3 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
  size: { x: 1, y: 1, z: 1 },
}

async function setup(t: TestContext, count = 4): Promise<TrackingOptions> {
  const workspace = await mkdtemp(join(tmpdir(), 'scan-track-'))
  t.after(() => rm(workspace, { force: true, recursive: true }))
  for (const key of Object.keys(process.env).filter((k) => k.startsWith('WILDTRACK3D_'))) {
    const old = process.env[key]!
    delete process.env[key]
    t.after(() => {
      process.env[key] = old
    })
  }
  const rows = Array.from({ length: count }, (_, index) => ({
    index,
    file: 'kf-' + String(index).padStart(5, '0') + '.jpg',
    capturedAt: 123000 + index * 400,
    epoch: 2,
  }))
  const cameras = rows.map(({ file }) => ({
    file,
    digest: '',
    w: 100,
    h: 100,
    fx: 80,
    fy: 80,
    cx: 50,
    cy: 50,
    position: [0, 0, 0],
    rotation: [0, 0, 0, 1],
  }))
  return {
    workspace,
    rows,
    cameras,
    metadata: {
      scaleKind: 'metric',
      sceneGraph: { volumes: [volume, { ...volume, id: 'behind', center: { x: 0, y: 0, z: 2 } }] },
    },
  }
}
test('projects visible room volumes into normalized JPEG boxes without claiming tracking', async (t) => {
  const options = await setup(t)
  const { summary, masks } = await runTracking(options)
  assert.equal(summary.status, 'off')
  assert.equal(summary.candidates.length, 1)
  const candidate = summary.candidates[0]
  assert.equal(candidate.objectId, 'chair-A')
  assert.equal(candidate.frames, 4)
  assert.deepEqual(candidate.bbox, [0.34, 0.34, 0.66, 0.66])
  assert.equal(candidate.timeMs, 0)
  assert.equal(masks.size, 0)
  assert.deepEqual(summary.tracks, [])
  assert.deepEqual(await readdir(options.workspace), [])
  options.metadata.scaleKind = 'arbitrary'
  assert.equal((await runTracking(options)).summary.status, 'unavailable')
  options.signal = AbortSignal.abort()
  await assert.rejects(runTracking(options), { name: 'AbortError' })
})
test('splits eye, tracking restart, epoch, large lens change, dropped time and rewind', async (t) => {
  const options = await setup(t, 14)
  for (const row of options.rows) {
    const i = row.index!
    if (i >= 2) row.eye = 'right'
    if (i >= 4) row.arRunId = 'new'
    if (i >= 6) row.epoch = 3
    if (i >= 8) options.cameras[i].fx += 9
    if (i === 10 || i === 11) row.capturedAt! += 5000
    row.frameTags = [chair, { ...chair, label: 'person' }, { ...chair, confidence: 0.1 }]
  }
  options.metadata = {}
  const state = planTracking(options)
  assert.equal(state.segments, 7)
  assert.equal(state.clips.length, 7)
  assert.ok(state.clips.every((c) => c.frames.length === 2 && c.prompts.length === 1))
  assert.equal(state.clips[1].prompts[0].timeMs, 800)
  assert.ok(state.clips.every((c) => !c.prompts[0].objectId))
})
test('numeric worker request is restricted to verified camera inputs', async (t) => {
  const options = await setup(t, 2)
  options.sessionDir = options.workspace
  for (const cam of options.cameras) {
    const bytes = Buffer.from(cam.file)
    cam.digest = createHash('sha256').update(bytes).digest('hex')
    await writeFile(join(options.workspace, cam.file), bytes)
  }
  const original = options.cameras[0].digest
  options.cameras[0].digest = 'tampered'
  await assert.rejects(prepareTracking(options), /Changed camera/)
  options.cameras[0].digest = original
  await prepareTracking(options)
  const staged = JSON.parse(await readFile(join(options.workspace, 'wildtrack-input.json'), 'utf8'))
  assert.deepEqual(staged.frames[0], { K: [80, 80, 50, 50, 100, 100], sha256: original, timeMs: 0 })
  assert.deepEqual(Object.keys(staged.clips[0]).sort(), ['boxes', 'frames'])
  assert.ok(!JSON.stringify(staged).includes('chair'))
  assert.deepEqual(staged.clips[0].frames, [0, 1])
})
// Synthetic worker responses exercise coordinate conversion and masking
// separately from the CUDA checkpoint test.
const prediction = (x: number) => ({
  center: [x, -0.5, 2],
  dims: [0.4, 0.5, 0.6],
  R: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  score: 0.95,
  mask: true,
})
async function predictions(options: TrackingOptions, rows: unknown[]) {
  await writeFile(
    join(options.workspace, 'wildtrack-output.json'),
    JSON.stringify({ version: 1, clips: [rows.map((r) => [r])] }),
  )
  return readTracking(planTracking(options))
}
test('compensates camera movement before estimating room motion', async (t) => {
  const options = await setup(t)
  options.cameras.forEach((c, i) => (c.position[0] = 0.05 * i))
  const { summary, masks } = await predictions(
    options,
    options.rows.map((_, i) => prediction(-0.05 * i)),
  )
  assert.equal(summary.tracks[0].motion, 'stationary')
  const last = summary.tracks[0].observations[3]
  assert.deepEqual(last.center, [0, 0.5, -2])
  assert.deepEqual(last.size, [0.6, 0.5, 0.4])
  assert.equal(last.timeMs, 1200)
  assert.equal(masks.size, 0)
})
test('only unpacks masks for confident, coherent motion', async (t) => {
  const options = await setup(t)
  const packed = Buffer.alloc(1250)
  packed[0] = 129
  for (let i = 0; i < 4; i++) await writeFile(join(options.workspace, 'wt-0-' + i + '-0.mask'), packed)
  const { summary, masks } = await predictions(options, [0, 0.2, 0.4, 0.6].map(prediction))
  assert.equal(summary.tracks[0].motion, 'moving')
  assert.equal(summary.maskedFrames, 4)
  assert.deepEqual([...masks.get('kf-00000.jpg')!.slice(0, 9)], [1, 0, 0, 0, 0, 0, 0, 1, 0])
  assert.equal((await predictions(options, [0, 0, 0, 0.6].map(prediction))).masks.size, 0)
})
test('rejects malformed batches and breaks tracks at lost or invalid observations', async (t) => {
  const options = await setup(t, 5)
  await assert.rejects(predictions(options, [prediction(0)]), /Unexpected observation/)
  for (const gap of [
    null,
    { ...prediction(0), score: 0.4 },
    { ...prediction(0), R: [-1, 0, 0, 0, 1, 0, 0, 0, 1] },
  ]) {
    const { summary, masks } = await predictions(options, [
      prediction(0),
      prediction(0.2),
      gap,
      prediction(0.6),
      prediction(0.8),
    ])
    assert.deepEqual(
      summary.tracks.map((tr) => tr.observations.length),
      [2, 2],
    )
    assert.equal(masks.size, 0)
    assert.equal(summary.tracks[1].objectId, undefined)
  }
})

test('accepts minor phone autofocus changes and requires a source of metric scale', async (t) => {
  const options = await setup(t)
  options.cameras[1].fx = 81
  options.cameras[2].cy = 50.5
  assert.equal(planTracking(options).segments, 1)
  delete options.metadata.scaleKind
  assert.equal(planTracking(options).metric, false)
  for (const row of options.rows) row.scaleMode = 'webxr-metric'
  assert.equal(planTracking(options).metric, true)
  options.rows[1].scaleMode = 'responsive-unconfigured'
  assert.equal(planTracking(options).metric, false)
})
test('splits cuts before a close object pass but preserves a continuous walking turn', async (t) => {
  const options = await setup(t, 8)
  options.metadata = { scaleKind: 'metric' }
  for (const row of options.rows) row.frameTags = [chair]
  for (const [i, cam] of options.cameras.entries()) {
    cam.position[0] = i * 0.6 + (i >= 2 ? 3 : 0)
    const radians = ((i * 15 + (i >= 4 ? 90 : 0)) * Math.PI) / 180
    const sign = i % 2 ? -1 : 1
    cam.rotation = [0, sign * Math.sin(radians / 2), 0, sign * Math.cos(radians / 2)]
  }
  const state = planTracking(options)
  assert.equal(state.segments, 3)
  assert.deepEqual(
    state.clips[0].frames.map((f) => f.index),
    [4, 5, 6, 7],
  )
})
test('prefers larger, optically centered prompts among equally long runs', async (t) => {
  const options = await setup(t, 4)
  options.metadata = { scaleKind: 'metric' }
  for (const cam of options.cameras) cam.cx = 65
  options.rows[0].frameTags = [
    { ...chair, label: 'cup', bbox: [0.51, 0.36, 0.79, 0.64] },
    { ...chair, label: 'book', bbox: [0.2, 0.2, 0.8, 0.8] },
    { ...chair, label: 'laptop', bbox: [0.35, 0.2, 0.95, 0.8] },
  ]
  assert.equal(planTracking(options).clips[0].prompts[0].label, 'laptop')
})
test('preserves static pixels during turns, depth drift and camera parallax', async (t) => {
  const options = await setup(t)
  options.metadata = { scaleKind: 'metric' }
  options.rows[0].frameTags = [chair]
  const assertNoExclusion = async (rows: ReturnType<typeof prediction>[]) => {
    // No mask files are staged. Any attempt to exclude a pixel fails here.
    const { summary, masks } = await predictions(options, rows)
    assert.equal(summary.tracks.length, 1)
    assert.equal(summary.tracks[0].motion, 'uncertain')
    assert.equal(masks.size, 0)
  }
  // The camera walks sideways as the estimated distance grows. The first
  // and last rays differ, but almost all apparent motion is camera parallax.
  await assertNoExclusion(
    options.cameras.map((cam, i) => {
      cam.position[0] = 0.3 * i
      return { ...prediction(0), center: [-0.3 * i, -0.5, 2 + 0.3 * i] }
    }),
  )
  // A sparse 20 degree turn per image, as in the Living Room sweep. The
  // model still reports a confident, coherent displacement in world space.
  await assertNoExclusion(
    options.cameras.map((cam, i) => {
      cam.position[0] = 0
      const yaw = (-i * 20 * Math.PI) / 180,
        x = i * 0.45,
        z = -3
      cam.rotation = [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)]
      return {
        ...prediction(0),
        center: [Math.cos(yaw) * x - Math.sin(yaw) * z, -0.5, -Math.sin(yaw) * x - Math.cos(yaw) * z],
      }
    }),
  )
  // At long range the high-ceiling sweep exhibited about 0.3 m of depth
  // and position drift without corroborating angular displacement.
  await assertNoExclusion(
    options.cameras.map((cam, i) => {
      cam.rotation = [0, 0, 0, 1]
      return { ...prediction(0), center: [0.06 * i, -0.5, 4 - 0.11 * i] }
    }),
  )
})
