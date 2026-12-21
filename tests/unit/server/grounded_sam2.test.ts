import { test } from 'node:test'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, assertEquals, assertFalse } from './assert.ts'
import { companionSession, SIGN_IN_ON, startServer, waitForJob } from './server_core_harness.ts'
import { dedupeKeyFor, parseJobRequest } from '../../../server/world/job_request.ts'
import { isOnnxEngine, isCocoEngine, MASK_ENGINES } from '../../../src/shared/mask-engines.ts'
import { MASK_PRESETS } from '../../../src/shared/mask-presets.ts'
import { DEFAULT_PROMPT, medianMaskFrameMs, maskEngineName, maskKeyframes, maskRequestProblem } from '../../../server/grounded_sam2.ts'

const type = 'grounded-sam2'
const prompt = 'monitor, keyboard, mouse, chair, bottle, cup, desk, plant'
const options = { prompt, maxFrames: 7, threshold: 0.3 }

test('Workshop keeps saved tool prompts valid and rehearses the actual wide preset', async () => {
  const previous = {
    prompt: 'work glove, saw, shelf, fluorescent light, bag, screwdriver, cable, workbench, hammer, drill, wrench, vise',
    focusLabels: 'saw',
  }
  const preset = MASK_PRESETS.find(p => p.id === 'workshop-wide')!
  const current = { prompt: preset.prompt, focusLabels: preset.focusLabels.join(', ') }
  for (const payload of [previous, current, { ...current, focusLabels: previous.focusLabels }]) {
    assert(parseJobRequest({ type, scanId: 'scan-a', payload }).ok)
  }
  const labels = current.prompt.split(', ')
  for (const tool of previous.prompt.split(', ')) assert(labels.includes(tool))
  const fixture = new URL('../../fixtures/hdri-rehearsals.json', import.meta.url)
  const { workshop } = JSON.parse(await fs.readFile(fixture, 'utf8'))
  assertEquals(workshop.prompt, current.prompt)
  assertEquals(workshop.focus, [...preset.focusLabels])
  assertEquals(workshop.focus, ['shelving unit'])
})

test('Grounded SAM 2 accepts bounded requests and deduplicates only matching prompts and settings', () => {
  assert(parseJobRequest({ type, scanId: 'scan-a', payload: options }).ok)
  assertEquals(maskRequestProblem({ prompt: DEFAULT_PROMPT }), null)
  const labels = DEFAULT_PROMPT.split(', ')
  for (const name of ['dresser', 'shelf', 'cabinet', 'lamp', 'monitor', 'coat rack']) assert(labels.includes(name))
  assertFalse(labels.includes('television')) // Competes with monitor in the seven-photo desk replay.
  assert(maskRequestProblem({ engine: 'room-crosscheck', prompt: 'cup' }))
  assert(maskRequestProblem({ engine: 'room-crosscheck', preferForward: true }))
  assert(maskRequestProblem({ engine: 'room-crosscheck', rfEvidence: '../another-file' }))
  const wildlife = { engine: 'megadetector-sam2', bioclip: true }
  assert(parseJobRequest({ type, scanId: 'scan-a', payload: wildlife }).ok)
  assertFalse(parseJobRequest({ type, scanId: 'scan-a', payload: { ...wildlife, prompt: 'vehicle' } }).ok)
  for (const payload of [{ maxFrames: 17 }, { maxFrames: 1.5 }, { maxFrames: 0 }, { threshold: '0.5' },
    { threshold: -1 }, { prompt: ' ' }, { prompt: 'chair, '.repeat(17) }, { prompt: 'x\ny' },
    { engine: 'unknown' }, { bioclip: 'false' }, { model: 'untrusted' }, { frame: '../other.jpg' }]) {
    assertFalse(parseJobRequest({ type, payload }).ok)
  }
  const key = (payload: Record<string, unknown>) => dedupeKeyFor({ type, scanId: 'scan-a', payload })
  assert(parseJobRequest({ type, scanId: 'scan-a', payload: { preferForward: true, maxFrames: 16 } }).ok)
  assertEquals(key({ preferForward: false }), key({}))
  assert(key(options) !== key({ ...options, preferForward: true }))
  for (const payload of [{ preferForward: 'true' }, { ...wildlife, preferForward: true }, { engine: 'rf-detr-seg-nano', preferForward: true }]) {
    assertFalse(parseJobRequest({ type, scanId: 'scan-a', payload }).ok)
  }
  assert(key(wildlife) !== key({ bioclip: true }))
  for (const diff of [{ maxFrames: 1 }, { threshold: 0.5 }, { prompt: 'chair' }, { bioclip: true }, { engine: 'rf-detr-seg-nano' }]) {
    assert(key(options) !== key({ ...options, ...diff }))
  }
})

test('field passes are bounded, opt-in and cannot widen the original prompt or leak into a different job', () => {
  const base = { engine: 'grounded-sam2', prompt: 'Tree trunk, rock, moss' }
  const focus = { ...base, focusLabels: 'Tree trunk, rock' }
  const accepted = (payload: Record<string, unknown>) => parseJobRequest({ type, scanId: 'scan-a', payload }).ok
  const key = (payload: Record<string, unknown>) => dedupeKeyFor({ type, scanId: 'scan-a', payload })
  assert(accepted(focus))
  assert(accepted({ ...focus, bioclip: true, species: true }))
  assert(accepted({ engine: 'yolo26-seg', bioclip: true, species: true }))
  for (const diff of [
    { engine: 'rf-detr-seg-nano' }, { engine: 'yolo11-seg' }, { prompt: 'rock' },
    { focusLabels: 'rock, ROCK' }, { focusLabels: 'moss,rock,tree trunk' }, { focusLabels: ['rock'] },
    { focusLabels: 'tree' }, { focusLabels: '' }, { focusLabels: 'rock,' }, { focusLabels: 'rock\n' },
    { focusLabels: 'tree trunk;rock' }, { species: 'true', bioclip: true }, { species: true },
  ]) assertFalse(accepted({ ...focus, ...diff }))
  assertEquals(key(focus), key({ ...focus, focusLabels: 'tree  trunk,ROCK' }))
  assert(key(base) !== key(focus))
  assert(key(focus) !== key({ ...focus, focusLabels: 'rock, tree trunk' }))
  assert(key({ ...focus, bioclip: true }) !== key({ ...focus, bioclip: true, species: true }))
})

test('indoor masks prefer forward views in capture order and fill spare slots without touching the session', async t => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'indoor-mask-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const log = join(dir, 'keyframes.jsonl')
  // Pitch around X. The asymmetric window keeps -35 degrees but rejects +35.
  const rows = [-80, -35, 0, 35, 5, 80, -10, -70].map((pitch, index) => {
    const a = pitch * Math.PI / 360
    const pose = { position: { x: index, y: 1, z: 0 }, rotation: { x: Math.sin(a), y: 0, z: 0, w: Math.cos(a) } }
    return { file: 'kf-' + String(index).padStart(5, '0') + '.jpg', pose }
  })
  const files = rows.map(row => row.file)
  const pick = (...indices: number[]) => indices.map(i => files[i])
  await Promise.all(files.map(name => fs.writeFile(join(dir, name), 'jpeg')))
  const standard = { frames: pick(0, 4, 7), sampling: 'even' }
  assertEquals(await maskKeyframes(dir, 3, true), standard) // No metadata.
  const lines = rows.map(row => JSON.stringify(row)).reverse()
  const original = lines.join('\n')
  await fs.writeFile(log, original)
  assertEquals(await maskKeyframes(dir, 3, false), standard)
  assertEquals(await maskKeyframes(dir, 3, true), { frames: pick(1, 4, 6), sampling: 'forward' })
  assertEquals((await maskKeyframes(dir, 1, true)).frames, pick(2))
  assertEquals((await maskKeyframes(dir, 6, true)).frames, pick(0, 1, 2, 4, 6, 7))
  assertEquals((await maskKeyframes(dir, 16, true)).frames, files)
  assertEquals(await fs.readFile(log, 'utf8'), original)
  const row = rows[0]!
  const invalid = [
    '', '{', lines[0], JSON.stringify({ ...row, file: '../other.jpg' }),
    JSON.stringify({ file: row.file }),
    JSON.stringify({ ...row, pose: { ...row.pose, position: {} } }),
    ...[0, '1', null, 5].map(w => JSON.stringify({ ...row, pose: { ...row.pose, rotation: { x: 0, y: 0, z: 0, w } } })),
  ]
  for (const replacement of invalid) {
    await fs.writeFile(log, [...lines.slice(0, -1), replacement].join('\n'))
    assertEquals(await maskKeyframes(dir, 3, true), standard)
  }
})

for (const mode of ['missing', 'room', 'wildlife', 'room-crosscheck', ...MASK_ENGINES.filter(m => m.kind === 'coco' || m.kind === 'onnx').map(m => m.id)]) {
  const cross = mode === 'room-crosscheck'
  const onnx = isOnnxEngine(mode)
  const fixed = isCocoEngine(mode) || onnx
  const real = mode !== 'missing'
  const wildlife = mode === 'wildlife'
  const sample = cross ? process.env.SCAN_MASK_TEST_FRAMES && process.env.GROUNDED_SAM2_TEST_FRAMES
    : onnx ? process.env.SCAN_YOLO_TEST_FRAMES : fixed ? process.env.SCAN_MASK_TEST_FRAMES : wildlife ? process.env.MEGADETECTOR_TEST_FRAMES : process.env.GROUNDED_SAM2_TEST_FRAMES
  test(fixed || cross ? maskEngineName(mode) + ' on the TUM desk through the authenticated mask queue'
    : wildlife ? 'MegaDetector on four camera trap frames through the HTTP job queue'
    : real ? 'Grounded SAM 2 on seven TUM Freiburg 1 Desk frames through the HTTP job queue'
    : 'Grounded SAM 2 reports missing tools and leaves previous results and panoptic data alone', {
    skip: real && !sample && (cross ? 'Set both SCAN_MASK_TEST_FRAMES and GROUNDED_SAM2_TEST_FRAMES' : onnx ? 'Set SCAN_YOLO_TEST_FRAMES with three staged COCO exports' : fixed ? 'Set SCAN_MASK_TEST_FRAMES with all five models staged' : wildlife ? 'Set MEGADETECTOR_TEST_FRAMES to the prepared squirrel validation frames'
      : 'Set GROUNDED_SAM2_TEST_FRAMES to the prepared TUM sample directory'),
  }, async () => {
    const server = await startServer({
      ...SIGN_IN_ON, OMP_NUM_THREADS: '4',
      ...((fixed || cross) && process.env.SCAN_TAGS_PYTHON ? { SCAN_TAGS_PYTHON: process.env.SCAN_TAGS_PYTHON } : {}),
      GROUNDED_SAM2_PYTHON: real ? process.env.GROUNDED_SAM2_PYTHON ?? '' : '/no/grounded-sam2/python',
      ...(real && process.env.HF_HOME ? { HF_HOME: process.env.HF_HOME } : {}),
    })
    try {
      const auth = { bearer: await companionSession() }
      const opened = await server.post('/sessions', {}, auth)
      assertEquals(opened.status, 201, opened.text)
      const { sessionId } = opened.json<{ sessionId: string }>()
      const dir = join(server.sessionsDir, sessionId)
      for (let index = 0; index < (wildlife ? 4 : real ? 7 : 1); index++) {
        const file = 'kf-' + String(index).padStart(5, '0') + '.jpg'
        const bytes = real ? await fs.readFile(join(sample!, file)) : new Uint8Array(600)
        const form = new FormData()
        form.append('image', new Blob([bytes], { type: 'image/jpeg' }), file)
        form.append('meta', JSON.stringify({ index, timestamp: index * 3000 }))
        const sent = await server.request('POST', '/sessions/' + sessionId + '/keyframes', { ...auth, body: form })
        assertEquals(sent.status, 200, sent.text)
      }
      const finalized = await server.post('/sessions/' + sessionId + '/finalize', { registerScan: true }, auth)
      assertEquals(finalized.status, 200, finalized.text)
      const rows = (await server.get('/worlds/default', auth)).json<{ scans: { scanId: string }[] }>().scans
      const scanId = rows[0]!.scanId
      const path = '/sessions/' + sessionId + (wildlife ? '/megadetector-sam2.json' : '/grounded-sam2.json')
      assertEquals((await server.get(path, auth)).status, 404)
      await fs.writeFile(join(dir, 'panoptic.segments.json'), '{"previous":true}')
      if (!real || wildlife) await fs.writeFile(join(dir, 'grounded-sam2.json'), '{"previous":true}')
      const payload = fixed || cross ? { engine: mode, maxFrames: 7 } : wildlife ? { engine: 'megadetector-sam2', bioclip: true } : options
      const queued = await server.post('/worlds/default/jobs', { type, scanId, payload }, auth)
      assertEquals(queued.status, 202, queued.text)
      const job = await waitForJob(server, 'default', queued.json<{ jobId: string }>().jobId, { ...auth, timeoutMs: real ? 600_000 : 30_000 })
      assertEquals(job.status, 'completed', JSON.stringify(job) + server.log())
      assertEquals((await server.get(path)).status, 401)
      assertEquals((await server.get(path, { token: 'a-place-link' })).status, 401)
      const result = await server.get(path, auth)
      assertEquals(result.status, 200)
      assertEquals(result.headers.get('cache-control'), 'private, no-store')
      assertEquals(await fs.readFile(join(dir, 'panoptic.segments.json'), 'utf8'), '{"previous":true}')
      if (!real) {
        assertEquals(job.artifacts?.[0]?.type, 'grounded-sam2-skip', JSON.stringify(job))
        assertEquals(result.text, '{"previous":true}')
        return
      }
      assertEquals(job.artifacts?.[0]?.url, path, JSON.stringify(job))
      if (wildlife) {
        const data = result.json<{ engine: string; objects: unknown[]; frames: { instances: {
          label: string; biologySkipped: string; review: string[]; maskPng: string
        }[] }[] }>()
        assertEquals(data.engine, 'megadetector-sam2')
        assertEquals(data.frames.length, 4)
        assertEquals(data.objects, [])
        assertEquals(await fs.readFile(join(dir, 'grounded-sam2.json'), 'utf8'), '{"previous":true}')
        for (const frame of data.frames) {
          assertEquals(frame.instances.length, 1)
          const item = frame.instances[0]!
          assertEquals(item.label, 'animal')
          assertEquals(item.review, ['no-depth'])
          assertEquals(item.biologySkipped, 'small-crop')
          assert(item.maskPng.startsWith('iVBORw0KGgo'))
        }
        if (process.env.MEGADETECTOR_TEST_RESULT) await fs.writeFile(process.env.MEGADETECTOR_TEST_RESULT, result.body, { flag: 'wx' })
        return
      }
      const data = result.json<{ frames: { width: number; height: number; instances: { label: string; maskPng: string }[] }[] }>()
      assertEquals(data.frames.length, 7)
      const masks = data.frames.flatMap(f => f.instances)
      if (cross) {
        const evidence = result.json<{ models: Record<string, string>; objects: unknown[] }>()
        assertEquals(Object.keys(evidence.models).length, 3)
        assertEquals(evidence.objects, []) // no measured depth uploaded
        assertFalse((await fs.readdir(dir)).some(name => name.endsWith('.tmp.rf')))
      }
      if (onnx) {
        const data = result.json<{ models: Record<string, string>; objects: unknown[] }>()
        assert(/^[a-f0-9]{64}$/.test(data.models[mode]!))
        assert(/^[a-f0-9]{64}$/.test(data.models[mode + '/labels']!))
        assertEquals(data.objects, [])
      }
      if (fixed || cross) {
        const meta = job.artifacts?.[0]?.metadata as { engine?: string; medianFrameMs?: number; device?: string }
        assertEquals(meta.engine, mode)
        assert(Number.isFinite(meta.medianFrameMs) && !!meta.device)
      }
      assert(masks.some(m => m.label === (fixed ? 'tv' : 'monitor')) && masks.some(m => m.label === 'keyboard'))
      for (const frame of data.frames) for (const mask of frame.instances) {
        const png = Buffer.from(mask.maskPng, 'base64')
        assertEquals(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
        assertEquals([png.readUInt32BE(16), png.readUInt32BE(20)], [frame.width, frame.height])
      }
      console.log(JSON.stringify(job.artifacts?.[0]?.metadata))
      if (!fixed && !cross && process.env.GROUNDED_SAM2_TEST_RESULT) {
        await fs.writeFile(process.env.GROUNDED_SAM2_TEST_RESULT, result.body, { flag: 'wx' })
      }
    } finally {
      await server.stop()
    }
  })
}

const fieldFrames = process.env.SCAN_FIELD_TEST_FRAMES
test('forest preset through the private queue preserves photo identity and keeps species unconfirmed', {
  skip: !fieldFrames && 'Set SCAN_FIELD_TEST_FRAMES to the projected forest_slope directory with BioCLIP staged',
}, async t => {
  const server = await startServer({
    ...SIGN_IN_ON, OMP_NUM_THREADS: '4', GROUNDED_SAM2_PYTHON: process.env.GROUNDED_SAM2_PYTHON ?? '',
    ...(process.env.HF_HOME ? { HF_HOME: process.env.HF_HOME } : {}),
  })
  t.after(() => server.stop())
  const auth = { bearer: await companionSession() }
  const opened = await server.post('/sessions', {}, auth)
  assertEquals(opened.status, 201, opened.text)
  const path = '/sessions/' + opened.json<{ sessionId: string }>().sessionId
  const file = 'kf-00001.jpg'
  const bytes = await fs.readFile(join(fieldFrames!, file))
  const hash = createHash('sha256').update(bytes).digest('hex')
  assertEquals(hash, 'ce90adb30156cdeb3f811f83316ad164088c8d922095c8a78de1a50e9211ad45')
  const form = new FormData()
  form.append('image', new Blob([bytes], { type: 'image/jpeg' }), file)
  form.append('meta', JSON.stringify({ index: 1, timestamp: 3000 }))
  assertEquals((await server.request('POST', path + '/keyframes', { ...auth, body: form })).status, 200)
  assertEquals((await server.post(path + '/finalize', { registerScan: true }, auth)).status, 200)
  const { scans } = (await server.get('/worlds/default', auth)).json<{ scans: { scanId: string }[] }>()
  const preset = MASK_PRESETS.find(p => p.id === 'forest-wide')!
  const payload = { prompt: preset.prompt, focusLabels: preset.focusLabels.join(', '), bioclip: true, species: true }
  const queued = await server.post('/worlds/default/jobs', { type, scanId: scans[0]!.scanId, payload }, auth)
  assertEquals(queued.status, 202, queued.text)
  const job = await waitForJob(server, 'default', queued.json<{ jobId: string }>().jobId, { ...auth, timeoutMs: 240_000 })
  assertEquals(job.status, 'completed', JSON.stringify(job))
  const url = path + '/grounded-sam2.json'
  assertEquals((await server.get(url)).status, 401)
  const result = await server.get(url, auth)
  assertEquals(result.status, 200, JSON.stringify(job))
  assertEquals(result.headers.get('cache-control'), 'private, no-store')
  type Mask = { focusLabel?: string; species?: { status: string }; speciesSkipped?: string }
  const data = result.json<{ objects: unknown[]; focusLabels: string[]; frames: { sha256: string; instances: Mask[] }[] }>()
  assertEquals(data.objects, [])
  assertEquals(data.frames.map(frame => frame.sha256), [hash])
  assertEquals(data.focusLabels, [...preset.focusLabels])
  const masks = data.frames[0]!.instances
  assert(masks.some(m => m.focusLabel === 'tree trunk'))
  assert(masks.every(m => m.species?.status === 'unconfirmed' || !!m.speciesSkipped))
  const focused = masks.filter(m => m.focusLabel).length
  const species = masks.filter(m => m.species).length
  assertEquals(job.artifacts?.[0]?.metadata?.focused, focused)
  assertEquals(job.artifacts?.[0]?.metadata?.speciesShortlists, species)
  assert(job.result?.includes(`Focused passes added ${focused} masks`))
  assert(job.result?.includes(`Unconfirmed species suggestions for ${species} masks`))
})

test('all catalog engines select distinct jobs without allowing a client to override the worker or device', () => {
  const ids = MASK_ENGINES.map(e => e.id)
  assertEquals(new Set(ids).size, ids.length)
  assertEquals(ids.filter(isCocoEngine), ['rf-detr-seg-nano', 'rf-detr-seg-small', 'rf-detr-seg-medium', 'rf-detr-seg-large', 'eomt-small-coco'])
  const keys = new Set()
  for (const { id: engine, label, kind } of MASK_ENGINES) {
    const payload = { engine, threshold: 0.3 }
    assert(parseJobRequest({ type, scanId: 'scan-a', payload }).ok)
    keys.add(dedupeKeyFor({ type, scanId: 'scan-a', payload }))
    assertEquals(maskEngineName(engine), label)
    if (kind === 'coco' || kind === 'onnx') assert(maskRequestProblem({ ...payload, preferForward: true }))
    for (const extra of [{ device: 'cuda' }, { model: 'outside' }, { engine: '../example' }]) {
      assert(maskRequestProblem({ ...payload, ...extra }))
    }
  }
  assertEquals(keys.size, ids.length)
})

test('mask speed uses the median of all measured frames and omits incomplete timing', () => {
  const median = (...ms: unknown[]) => medianMaskFrameMs(ms.map(elapsedMs => ({ elapsedMs })))
  assertEquals(median(72, 4000, 70, 71), 71.5)
  assertEquals(median(0, 2, 90), 2)
  for (const v of [undefined, '10', NaN, -1]) assertEquals(median(1, v), undefined)
  assertEquals(median(), undefined)
})
