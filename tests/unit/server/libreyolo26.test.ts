/** node --test tests/unit/server/libreyolo26.test.ts */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { decodeLibreYolo26, letterbox, libreYolo26Dir, openLibreYolo26, parseManifest } from '../../../server/libreyolo26.ts'
import { DescribeUnsupportedError, InferenceEngine } from '../../../server/inference.ts'
import { inferenceModeFrom } from '../../../server/inference_mode.ts'
import { probeCapabilities } from '../../../server/capabilities.ts'

const labels = ['person', 'chair', 'couch', 'tv']
const model = { side: 640, labels }
const manifest = { engine: 'libreyolo26', size: 'm', side: 640, labels, sha256: 'a'.repeat(64) }

/** One row per candidate: its box in input pixels, then a score for each label. */
function outputs(rows: Array<[box: number[], scores: number[]]>): [Float32Array, Float32Array] {
  return [new Float32Array(rows.flatMap(([box]) => box)), new Float32Array(rows.flatMap(([, scores]) => scores))]
}

test('the photo is centred on the square input, and boxes come back as fractions of the photo', () => {
  assert.deepEqual(letterbox(1280, 720, 640), { w: 640, h: 360, x: 0, y: 140 })
  assert.deepEqual(letterbox(720, 1280, 640), { w: 360, h: 640, x: 140, y: 0 })
  const [wide] = decodeLibreYolo26(...outputs([[[160, 230, 480, 410], [0, 0.9, 0, 0]]]), { width: 1280, height: 720 }, model)
  assert.equal(wide!.label, 'chair')
  assert.deepEqual(wide!.bbox, [0.25, 0.25, 0.75, 0.75])
  const [tall] = decodeLibreYolo26(...outputs([[[230, 160, 410, 480], [0, 0.9, 0, 0]]]), { width: 720, height: 1280 }, model)
  assert.deepEqual(tall!.bbox, [0.25, 0.25, 0.75, 0.75])
})

test('repeats of one object go, neighbours and other labels stay, and labels take the names Scan uses', () => {
  const found = decodeLibreYolo26(...outputs([
    [[100, 100, 200, 200], [0, 0.7, 0, 0]],
    [[105, 100, 205, 200], [0, 0.9, 0, 0]],
    [[300, 100, 400, 200], [0, 0.8, 0, 0]],
    [[100, 300, 300, 400], [0, 0, 0.6, 0]],
    [[500, 500, 600, 600], [0, 0.44, 0, 0]],
  ]), { width: 640, height: 640 }, model)
  assert.deepEqual(found.map((d) => [d.label, Math.round(d.confidence * 100)]), [['chair', 90], ['chair', 80], ['sofa', 60]])
})

test('a person is left out and does not take the runner-up label', () => {
  assert.deepEqual(decodeLibreYolo26(...outputs([[[100, 100, 200, 200], [0.9, 0.8, 0, 0]]]), { width: 640, height: 640 }, model), [])
})

test('boxes in the grey border and values that are not numbers are dropped, and a wrong layout is refused', () => {
  assert.deepEqual(decodeLibreYolo26(...outputs([
    [[100, 10, 200, 100], [0, 0.9, 0, 0]],
    [[NaN, 200, 200, 300], [0, 0.9, 0, 0]],
    [[100, 200, 200, 300], [0, NaN, 0, 0]],
    [[100, 200, 200, 300], [0, 1.5, 0, 0]],
  ]), { width: 1280, height: 720 }, model), [])
  assert.throws(() => decodeLibreYolo26(new Float32Array(4), new Float32Array(3), { width: 1, height: 1 }, model), /layout/)
  assert.throws(() => decodeLibreYolo26(new Float32Array(0), new Float32Array(0), { width: 1, height: 1 }, model), /layout/)
})

test('a manifest that is not a LibreYOLO26 detector is refused', () => {
  assert.deepEqual(parseManifest(JSON.stringify(manifest)), manifest)
  for (const change of [
    { engine: 'libreyolo26-seg' }, { size: 'huge' }, { side: 0 }, { side: 640.5 }, { labels: [] }, { labels: [1] }, { sha256: 'x' },
  ]) assert.throws(() => parseManifest(JSON.stringify({ ...manifest, ...change })), /Not a LibreYOLO26/)
  assert.throws(() => parseManifest('null'), /Not a LibreYOLO26/)
})

test('no model, or one that was changed, fails the load and says what to do', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'libreyolo26-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const engine = new InferenceEngine({ env: (name) => ({ INFERENCE_MODE: 'libreyolo26', MODEL_DIR: dir } as Record<string, string>)[name] })
  assert.equal(engine.mode, 'libreyolo26')
  assert.equal(engine.modelId, 'LibreYOLO26/not loaded')
  await assert.rejects(engine.load(), /npm run setup:libreyolo26/)
  await assert.rejects(engine.infer(new Uint8Array(1)), /not loaded/)
  await assert.rejects(engine.infer(new Uint8Array(1), { mode: 'describe' }), DescribeUnsupportedError)
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest))
  await writeFile(join(dir, 'model.onnx'), 'another file')
  await assert.rejects(openLibreYolo26(dir), /not the file its manifest describes/)
})

test('INFERENCE_MODE names the engine, and the capability report says whether its model is there', async () => {
  assert.equal(inferenceModeFrom('libreyolo26'), 'libreyolo26')
  const row = async (present: string[]) => (await probeCapabilities({
    platform: 'linux', arch: 'x86_64', nodeVersion: '0.0.0-test', home: '/home/t', versions: false,
    env: (name) => ({ INFERENCE_MODE: 'libreyolo26', MODEL_DIR: '/models/libre' } as Record<string, string>)[name],
    _isRunnable: () => Promise.resolve(false),
    _isDir: () => Promise.resolve(false),
    _isFile: (path) => Promise.resolve(present.includes(path)),
    _listDir: () => Promise.resolve([]),
    _whichPath: () => Promise.resolve(null),
    _run: () => Promise.resolve(null),
  })).tools.find((tool) => tool.id === 'inference-engine')!
  const files = ['model.onnx', 'manifest.json'].map((name) => join('/models/libre', name))
  assert.equal((await row(files)).found, true)
  for (const present of [[], [files[0]!], [files[1]!]]) {
    const missing = await row(present)
    assert.equal(missing.found, false)
    assert.match(missing.remediation ?? '', /npm run setup:libreyolo26/)
  }
})

test('the installed model finds the objects in a photo', {
  skip: existsSync(join(libreYolo26Dir(() => undefined), 'model.onnx')) ? false : 'needs npm run setup:libreyolo26',
}, async () => {
  const detector = await openLibreYolo26(libreYolo26Dir(() => undefined))
  const photo = (name: string) => readFile(new URL(`../../fixtures/simulation/${name}_4k.jpg`, import.meta.url))
  // Together, to cover the queue as well.
  const [bedroom, church] = await Promise.all([detector.detect(await photo('relax_inn_seaview_suite')), detector.detect(await photo('church_meeting_room'))])
  assert.ok(bedroom!.some((d) => d.label === 'bed'))
  assert.ok(church!.some((d) => d.label === 'bench') && church!.some((d) => d.label === 'clock'))
})
