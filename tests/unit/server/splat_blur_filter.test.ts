/**
 * The splat dataset's opt-in sharpness filter (server/splat/splat_frame_selection.ts): the switch,
 * the view grouping that protects coverage, the frame floor, and what reaches the dataset and the
 * trainers' manifests. The images are synthetic JPEGs measured by ingest's own metric.
 */
import { afterEach, beforeEach, test } from 'node:test'
import * as fs from 'node:fs/promises'
import sharp from 'sharp'

import { assert, assertEquals, assertStringIncludes } from './assert.ts'
import { frameSharpness } from '../../../scripts/ingest-quality.mjs'
import { makeTempDir } from '../../../server/fs_util.ts'
import {
  blurFilterSettings,
  keptFrameFloor,
  type MeasuredFrame,
  selectSharpFrames,
  viewBin,
} from '../../../server/splat/splat_frame_selection.ts'
import { buildBrushDataset, poseToMatrix } from '../../../server/splat/splat_train_dataset.ts'
import { runSpirulaTrain } from '../../../server/splat/spirula_train.ts'
import { runSplatTrain } from '../../../server/splat/splat_train.ts'
import { type RunningServer, startServer } from './server_core_harness.ts'

const ENV = ['SPLAT_TRAIN_MIN_SHARPNESS', 'SPLAT_TRAIN_MIN_FRAMES', 'SPLAT_TRAIN_RELATIVE_SHARPNESS']
const saved = new Map(ENV.map((name) => [name, process.env[name]]))
beforeEach(() => {
  for (const name of ENV) delete process.env[name]
})
afterEach(() => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

// ─── Synthetic frames ────────────────────────────────────────────────────────

const WIDTH = 160
const HEIGHT = 120

/** Hard-edged 4-pixel noise blocks: a sharp frame. `blur` is a Gaussian sigma applied to it. */
async function syntheticJpeg(blur = 0): Promise<Buffer> {
  const raw = Buffer.alloc(WIDTH * HEIGHT)
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const block = (x >> 2) * 7919 + (y >> 2) * 104729
      raw[y * WIDTH + x] = (Math.imul(block, 2654435761) >>> 24) & 0xff
    }
  }
  const image = sharp(raw, { raw: { width: WIDTH, height: HEIGHT, channels: 1 } })
  return await (blur > 0 ? image.blur(blur) : image).jpeg({ quality: 90 }).toBuffer()
}

/** A camera turned `yawDeg` about +Y and tilted `pitchDeg` upwards, at `x` metres. */
function pose(yawDeg = 0, pitchDeg = 0, x = 0.5) {
  const [yaw, pitch] = [(yawDeg * Math.PI) / 360, (pitchDeg * Math.PI) / 360]
  // yaw (about Y) applied after pitch (about X).
  return {
    position: { x, y: 1.4, z: 0.5 },
    rotation: {
      x: Math.cos(yaw) * Math.sin(pitch),
      y: Math.sin(yaw) * Math.cos(pitch),
      z: -Math.sin(yaw) * Math.sin(pitch),
      w: Math.cos(yaw) * Math.cos(pitch),
    },
  }
}

interface Shot {
  blur?: number
  yaw?: number
}

const name = (i: number) => `kf-${String(i).padStart(5, '0')}.jpg`

async function makeSession(shots: Shot[], source?: string): Promise<{ tmp: string; sessionDir: string }> {
  const tmp = await makeTempDir({ prefix: 'splat-blur-' })
  const sessionDir = `${tmp}/sess-blur-test`
  await fs.mkdir(sessionDir, { recursive: true })
  const lines: string[] = []
  for (const [i, shot] of shots.entries()) {
    await fs.writeFile(`${sessionDir}/${name(i)}`, await syntheticJpeg(shot.blur))
    lines.push(JSON.stringify({
      index: i,
      file: name(i),
      pose: pose(shot.yaw),
      intrinsics: { width: WIDTH, height: HEIGHT, fovYDeg: 55 },
    }))
  }
  await fs.writeFile(`${sessionDir}/keyframes.jsonl`, lines.join('\n') + '\n')
  await fs.writeFile(`${sessionDir}/session.json`, JSON.stringify({ sessionId: 'sess-blur-test', ...(source ? { source } : {}) }))
  return { tmp, sessionDir }
}

async function datasetFiles(datasetDir: string): Promise<string[]> {
  const transforms = JSON.parse(await fs.readFile(`${datasetDir}/transforms.json`, 'utf8')) as {
    frames: Array<{ file_path: string }>
  }
  return transforms.frames.map((f) => f.file_path.replace('images/', ''))
}

const BLURRED = 6
const SHARP: Shot = {}
const SOFT: Shot = { blur: BLURRED }

test('the synthetic frames fall either side of the ingest default threshold of 60', async () => {
  const tmp = await makeTempDir({ prefix: 'splat-blur-' })
  await fs.writeFile(`${tmp}/sharp.jpg`, await syntheticJpeg())
  await fs.writeFile(`${tmp}/blurred.jpg`, await syntheticJpeg(BLURRED))
  assert((await frameSharpness(`${tmp}/sharp.jpg`)) > 600)
  assert((await frameSharpness(`${tmp}/blurred.jpg`)) < 30)
  await fs.rm(tmp, { recursive: true })
})

// ─── The switch ──────────────────────────────────────────────────────────────

test('the filter is off unless a threshold above zero is given', () => {
  assertEquals(blurFilterSettings(), null)
  for (const value of ['', '0', '-5', 'on']) {
    process.env.SPLAT_TRAIN_MIN_SHARPNESS = value
    assertEquals(blurFilterSettings(), null, `SPLAT_TRAIN_MIN_SHARPNESS=${value}`)
  }
  process.env.SPLAT_TRAIN_MIN_SHARPNESS = '60'
  assertEquals(blurFilterSettings(), { minSharpness: 60, minFrames: 30 })
  process.env.SPLAT_TRAIN_MIN_FRAMES = '12'
  assertEquals(blurFilterSettings(), { minSharpness: 60, minFrames: 12 })
  assertEquals(blurFilterSettings({ minSharpness: 40, minFrames: 5 }), { minSharpness: 40, minFrames: 5 })
  assertEquals(blurFilterSettings({ minSharpness: 0 }), null)
})

test('the frame floor is the larger of the minimum and half the frames, never more than there are', () => {
  assertEquals(keptFrameFloor(10, 30), 10)
  assertEquals(keptFrameFloor(50, 30), 30)
  assertEquals(keptFrameFloor(101, 30), 51)
})

// ─── View groups and selection ───────────────────────────────────────────────

test('viewBin separates headings, elevations and places, and joins neighbouring headings', () => {
  const bin = (yaw: number, pitch = 0, x = 0.5) => viewBin(poseToMatrix(pose(yaw, pitch, x)))
  assertEquals(new Set([0, 90, 180, 270].map((yaw) => bin(yaw))).size, 4)
  assertEquals(bin(-10), bin(10))
  assert(bin(0, 50) !== bin(0))
  assert(bin(0, -50) !== bin(0))
  assert(bin(0, 50) !== bin(0, -50))
  assertEquals(bin(0, 85), bin(180, 85))
  assertEquals(bin(0, -85), bin(90, -85))
  assert(bin(0, 0, 0.5) !== bin(0, 0, 3.5))
})

function measured(sharpness: Array<number | null>, yaws: number[] = []): MeasuredFrame[] {
  return sharpness.map((s, i) => ({ file: name(i), transform: poseToMatrix(pose(yaws[i] ?? 0)), sharpness: s }))
}

test('selectSharpFrames drops blurred frames of a view that has a sharp one', () => {
  const result = selectSharpFrames(measured([500, 10, 500, 20]), { minSharpness: 60, minFrames: 1 })
  assertEquals(result.keep, [true, false, true, false])
  assertEquals(result.dropped, [
    { file: name(1), reason: 'blurred', sharpness: 10 },
    { file: name(3), reason: 'blurred', sharpness: 20 },
  ])
  assertEquals(result.keptBlurred, [])
})

test('selectSharpFrames never drops every view of a direction: the sharpest blurred one stays', () => {
  // Facing north there are sharp frames; facing south only blurred ones.
  const result = selectSharpFrames(
    measured([500, 500, 500, 10, 30, 20], [0, 0, 0, 180, 180, 180]),
    { minSharpness: 60, minFrames: 1 },
  )
  assertEquals(result.keep, [true, true, true, false, true, false])
  assertEquals(result.keptBlurred, [{ file: name(4), reason: 'coverage', sharpness: 30 }])
  assertEquals(result.dropped.map((d) => d.file), [name(3), name(5)])
})

test('selectSharpFrames holds back the sharpest blurred frames up to the floor', () => {
  const result = selectSharpFrames(measured([500, 10, 40, 30, 20, 5]), { minSharpness: 60, minFrames: 4 })
  assertEquals(result.keep, [true, false, true, true, true, false])
  assertEquals(result.keptBlurred.map((k) => k.reason), ['min-frames', 'min-frames', 'min-frames'])
})

test('selectSharpFrames keeps half of an all-blurred run, earliest first among equals', () => {
  const result = selectSharpFrames(measured([5, 5, 5, 5, 5, 5]), { minSharpness: 60, minFrames: 1 })
  assertEquals(result.keep, [true, true, true, false, false, false])
  assertEquals(result.keptBlurred.map((k) => k.reason), ['coverage', 'min-frames', 'min-frames'])
})

test('selectSharpFrames keeps a frame it has no measurement for', () => {
  const result = selectSharpFrames(measured([500, null, 10]), { minSharpness: 60, minFrames: 1 })
  assertEquals(result.keep, [true, true, false])
})

test('a frame with no measurement does not cover its view: the sharpest blurred one stays too', () => {
  // Facing south there are two blurred frames and one that could not be decoded.
  const result = selectSharpFrames(
    measured([500, 500, 10, 30, null], [0, 0, 180, 180, 180]),
    { minSharpness: 60, minFrames: 1 },
  )
  assertEquals(result.keep, [true, true, false, true, true])
  assertEquals(result.keptBlurred, [{ file: name(3), reason: 'coverage', sharpness: 30 }])
})

test('frames with no measurement do not count toward the floor', () => {
  const result = selectSharpFrames(measured([500, 40, 30, 20, null, null]), { minSharpness: 60, minFrames: 3 })
  assertEquals(result.keep, [true, true, true, false, true, true])
  assertEquals(result.keptBlurred.map((k) => k.reason), ['min-frames', 'min-frames'])
})

// ─── Dataset build ───────────────────────────────────────────────────────────

test('buildBrushDataset uses every frame, blurred too, when the switch is unset', async () => {
  const { tmp, sessionDir } = await makeSession([SHARP, SOFT, SHARP, SOFT])
  const result = await buildBrushDataset({ sessionDir })
  assertEquals(result.frameCount, 4)
  assertEquals(result.blurFilter, undefined)
  assertEquals(await datasetFiles(result.datasetDir), [0, 1, 2, 3].map(name))
  await fs.rm(tmp, { recursive: true })
})

test('SPLAT_TRAIN_MIN_SHARPNESS leaves blurred frames out, records why, and keeps the session whole', async () => {
  const { tmp, sessionDir } = await makeSession([SHARP, SOFT, SHARP, SOFT])
  // An earlier unfiltered build, so there are images to take back out.
  await buildBrushDataset({ sessionDir })
  process.env.SPLAT_TRAIN_MIN_SHARPNESS = '60'
  process.env.SPLAT_TRAIN_MIN_FRAMES = '1'
  const result = await buildBrushDataset({ sessionDir })

  assertEquals(result.frameCount, 2)
  assertEquals(result.droppedFrames, 0, 'the filter is counted apart from missing or unreadable images')
  assertEquals(result.posedFrames, { fromCapture: 2, fromSolver: 0 })
  assertEquals(await datasetFiles(result.datasetDir), [name(0), name(2)])
  assertEquals((await fs.readdir(result.imagesDir)).sort(), [name(0), name(2)])
  for (let i = 0; i < 4; i++) assert((await fs.stat(`${sessionDir}/${name(i)}`)).size > 0)

  const record = result.blurFilter!
  assertEquals([record.minSharpness, record.minFrames, record.offeredFrames], [60, 2, 4])
  assertEquals(record.droppedFrames.map((d) => [d.file, d.reason]), [[name(1), 'blurred'], [name(3), 'blurred']])
  assert(record.droppedFrames.every((d) => d.sharpness < 60))
  assertEquals(record.keptBlurredFrames, [])
  assertEquals(record.unmeasuredFrames, [])
  assertEquals(record.skippedReason, undefined)
  await fs.rm(tmp, { recursive: true })
})

test('buildBrushDataset keeps one frame of a direction that was only seen blurred', async () => {
  const { tmp, sessionDir } = await makeSession([
    SHARP,
    SHARP,
    SOFT,
    { blur: BLURRED, yaw: 180 },
    { blur: BLURRED, yaw: 180 },
  ])
  const result = await buildBrushDataset({ sessionDir, minSharpness: 60, minFrames: 1 })
  assertEquals(result.frameCount, 3)
  assertEquals(result.blurFilter!.keptBlurredFrames.map((k) => [k.file, k.reason]), [[name(3), 'coverage']])
  assertEquals(result.blurFilter!.droppedFrames.map((d) => d.file), [name(2), name(4)])
  await fs.rm(tmp, { recursive: true })
})

test('buildBrushDataset drops nothing from a session no larger than the default floor', async () => {
  const { tmp, sessionDir } = await makeSession([SHARP, SOFT, SOFT, SOFT])
  const result = await buildBrushDataset({ sessionDir, minSharpness: 60 })
  assertEquals(result.frameCount, 4)
  assertEquals(result.blurFilter!.droppedFrames, [])
  assertEquals(result.blurFilter!.keptBlurredFrames.map((k) => k.reason), ['min-frames', 'min-frames', 'min-frames'])
  await fs.rm(tmp, { recursive: true })
})

test('buildBrushDataset leaves a photo or video ingest session as ingest filtered it', async () => {
  for (const source of ['photo-ingest', 'video-ingest']) {
    const { tmp, sessionDir } = await makeSession([SHARP, SOFT], source)
    const result = await buildBrushDataset({ sessionDir, minSharpness: 60, minFrames: 1 })
    assertEquals(result.frameCount, 2)
    assertEquals(result.blurFilter!.droppedFrames, [])
    assertStringIncludes(result.blurFilter!.skippedReason!, `${source} session`)
    await fs.rm(tmp, { recursive: true })
  }
})

test('a truncated JPEG does not stand in for the views of its direction', async () => {
  const SOUTH_SOFT = { blur: BLURRED, yaw: 180 }
  const { tmp, sessionDir } = await makeSession([SHARP, SHARP, SOUTH_SOFT, SOUTH_SOFT, { yaw: 180 }])
  const whole = await fs.readFile(`${sessionDir}/${name(4)}`)
  await fs.writeFile(`${sessionDir}/${name(4)}`, whole.subarray(0, Math.floor(whole.length / 3)))
  const result = await buildBrushDataset({ sessionDir, minSharpness: 60, minFrames: 1 })
  assertEquals(result.blurFilter!.unmeasuredFrames, [name(4)])
  assertEquals(result.blurFilter!.minFrames, 2, 'half of the four measured frames')
  assertEquals(result.blurFilter!.keptBlurredFrames.map((k) => k.reason), ['coverage'])
  assertEquals(result.blurFilter!.droppedFrames.length, 1)
  assertEquals(result.frameCount, 4)
  await fs.rm(tmp, { recursive: true })
})

test('buildBrushDataset keeps frames it cannot decode, and says nothing was measured', async () => {
  const { tmp, sessionDir } = await makeSession([SHARP, SHARP])
  // A JPEG header with no image data: its size can be read, its pixels cannot.
  const headerOnly = new Uint8Array([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x02, 0x00, 0x02,
    0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9,
  ])
  for (const i of [0, 1]) await fs.writeFile(`${sessionDir}/${name(i)}`, headerOnly)
  const result = await buildBrushDataset({ sessionDir, minSharpness: 60, minFrames: 1 })
  assertEquals(result.frameCount, 2)
  assertEquals(result.blurFilter!.unmeasuredFrames, [name(0), name(1)])
  assertStringIncludes(result.blurFilter!.skippedReason!, 'no frame could be measured')
  await fs.rm(tmp, { recursive: true })
})

// ─── Station captures, through the server's own routes ───────────────────────

/** Two spots of four photos each, the least a station capture accepts. */
const SPOTS = [0, 0, 0, 0, 1, 1, 1, 1]

/** The ingest scripts' pose-less records, and a live capture's, all given one view, then built with a threshold no frame meets. */
async function buildAsAllBlurred(sessionDir: string) {
  const records = (await fs.readFile(`${sessionDir}/keyframes.jsonl`, 'utf8')).split('\n').filter((l) => l.trim())
  await fs.writeFile(
    `${sessionDir}/keyframes.jsonl`,
    records.map((line) => JSON.stringify({ ...JSON.parse(line), pose: pose() })).join('\n') + '\n',
  )
  return await buildBrushDataset({ sessionDir, minSharpness: 1_000_000, minFrames: 1 })
}

const sessionRecord = async (server: RunningServer, sessionId: string) =>
  JSON.parse(await fs.readFile(`${server.sessionsDir}/${sessionId}/session.json`, 'utf8')) as Record<string, unknown>

test('a station capture uploaded as photos is not filtered a second time', async () => {
  const server = await startServer()
  try {
    const form = new FormData()
    const jpeg = new Uint8Array(await syntheticJpeg())
    for (const i of SPOTS.keys()) form.append('files', new Blob([jpeg], { type: 'image/jpeg' }), `photo-${i}.jpg`)
    form.set('stations', JSON.stringify(SPOTS))
    const reply = await server.request('POST', '/ingest-photos', { body: form })
    assertEquals(reply.status, 202, reply.text)
    const { sessionId } = reply.json<{ sessionId: string }>()
    assertEquals((await sessionRecord(server, sessionId)).source, 'station-dome', 'the finalize overwrote photo-ingest')

    const result = await buildAsAllBlurred(`${server.sessionsDir}/${sessionId}`)
    assertEquals(result.frameCount, SPOTS.length)
    assertEquals(result.blurFilter!.droppedFrames, [])
    assertStringIncludes(result.blurFilter!.skippedReason!, 'station-dome session of ingested frames')
  } finally {
    await server.stop()
  }
})

test('a station capture of live keyframes is filtered', async () => {
  const server = await startServer()
  try {
    const opened = await server.post('/sessions', {})
    assertEquals(opened.status, 201, opened.text)
    const { sessionId } = opened.json<{ sessionId: string }>()
    const jpeg = new Uint8Array(await syntheticJpeg())
    for (const [index, station] of SPOTS.entries()) {
      const form = new FormData()
      form.set('image', new Blob([jpeg], { type: 'image/jpeg' }), name(index))
      form.set('meta', JSON.stringify({ index, station, intrinsics: { width: WIDTH, height: HEIGHT, fovYDeg: 55 } }))
      const sent = await server.request('POST', `/sessions/${sessionId}/keyframes`, { body: form })
      assert(sent.status < 300, sent.text)
    }
    const finished = await server.post(`/sessions/${sessionId}/station-capture`, {})
    assertEquals(finished.status, 202, finished.text)
    assertEquals((await sessionRecord(server, sessionId)).source, 'station-dome')

    const result = await buildAsAllBlurred(`${server.sessionsDir}/${sessionId}`)
    assertEquals(result.blurFilter!.skippedReason, undefined)
    assertEquals(result.frameCount, SPOTS.length / 2)
    assertEquals(result.blurFilter!.droppedFrames.length, SPOTS.length / 2)
  } finally {
    await server.stop()
  }
})

test('a session carrying what video ingest writes is left whole whatever its source now says', async () => {
  const { tmp, sessionDir } = await makeSession([SHARP, SOFT])
  await fs.writeFile(
    `${sessionDir}/session.json`,
    JSON.stringify({ sessionId: 'sess-blur-test', source: 'station-dome', droppedBlurry: 0, minSharpness: 60 }),
  )
  const result = await buildBrushDataset({ sessionDir, minSharpness: 60, minFrames: 1 })
  assertEquals(result.frameCount, 2)
  assertStringIncludes(result.blurFilter!.skippedReason!, 'station-dome session of ingested frames')
  await fs.rm(tmp, { recursive: true })
})

// ─── With refined poses ──────────────────────────────────────────────────────

test('refined poses move the kept frames and never change which frames are kept', async () => {
  // Both switches on. The two blurred frames' refined poses would put them in views of their own, which
  // would hold them back for coverage if the filter grouped by the refined poses.
  const { tmp, sessionDir } = await makeSession([SHARP, SOFT, SHARP, SOFT])
  const at = (x: number) => poseToMatrix(pose(0, 0, x))
  const refinedPoses = { poses: new Map([[name(0), at(0.6)], [name(1), at(10.5)], [name(3), at(20.5)]]), camera: null, seedCloudPath: null }
  const options = { sessionDir, minSharpness: 60, minFrames: 1 }
  const blurOnly = await buildBrushDataset({ ...options, datasetDir: `${tmp}/blur` })
  const both = await buildBrushDataset({ ...options, datasetDir: `${tmp}/both`, refinedPoses })

  assertEquals(await datasetFiles(both.datasetDir), [name(0), name(2)])
  assertEquals(both.blurFilter, blurOnly.blurFilter)
  assertEquals(both.blurFilter!.droppedFrames.map((d) => d.file), [name(1), name(3)])
  assertEquals((await fs.readdir(both.imagesDir)).sort(), [name(0), name(2)])
  const { frames } = JSON.parse(await fs.readFile(both.transformsPath, 'utf8')) as { frames: Array<{ transform_matrix: number[][] }> }
  assertEquals(frames.map((f) => f.transform_matrix), [at(0.6), poseToMatrix(pose())])
  // Counted over the dataset: the dropped frames' refined poses are not in it.
  assertEquals([both.refinedFrames, both.frameCount, both.posedFrames], [1, 2, { fromCapture: 2, fromSolver: 0 }])
  await fs.rm(tmp, { recursive: true })
})

// ─── Trainer manifests ───────────────────────────────────────────────────────

interface Manifest {
  status: string
  frameCount?: number
  blurFilter?: { droppedFrames: Array<{ file: string; reason: string }> }
}

const readManifest = async (path: string) => JSON.parse(await fs.readFile(path, 'utf8')) as Manifest

const PLY = 'ply\nformat binary_little_endian 1.0\nelement vertex 3\nproperty float x\nend_header\n'

test('the Brush manifest records the dropped frames, on success and on a trainer failure', async () => {
  const { tmp, sessionDir } = await makeSession([SHARP, SOFT, SHARP])
  process.env.SPLAT_TRAIN_MIN_SHARPNESS = '60'
  process.env.SPLAT_TRAIN_MIN_FRAMES = '1'
  const run = (code: number) =>
    runSplatTrain({
      sessionDir,
      outputPlyPath: `${tmp}/scan.splat.ply`,
      manifestPath: `${tmp}/scan.splat-train.manifest.json`,
      brushBin: process.execPath,
      _spawn: async (_bin, args) => {
        if (code === 0) await fs.writeFile(`${args[args.indexOf('--export-path') + 1]}/splat_15000.ply`, PLY)
        return { code, stderr: code === 0 ? '' : 'boom' }
      },
    })
  for (const [code, status] of [[0, 'ok'], [1, 'error']] as const) {
    await run(code)
    const manifest = await readManifest(`${tmp}/scan.splat-train.manifest.json`)
    assertEquals(manifest.status, status)
    assertEquals(manifest.frameCount, 2)
    assertEquals(manifest.blurFilter!.droppedFrames.map((d) => [d.file, d.reason]), [[name(1), 'blurred']])
  }
  await fs.rm(tmp, { recursive: true })
})

test('the Spirula manifest records them too, and neither field appears with the switch unset', async () => {
  const { tmp, sessionDir } = await makeSession([SHARP, SOFT, SHARP])
  const manifestPath = `${tmp}/scan.splat-train.manifest.json`
  const run = () =>
    runSpirulaTrain({
      sessionDir,
      outputPlyPath: `${tmp}/scan.splat.ply`,
      manifestPath,
      spirulaBin: process.execPath,
      _spawn: async (_bin, args) => {
        const checkpoint = `${args[args.indexOf('--output-dir-prefix') + 1]}/run/step-000000100.ckpt`
        await fs.mkdir(checkpoint, { recursive: true })
        await fs.writeFile(`${checkpoint}/splat.ply`, PLY)
        return { code: 0, stderr: '' }
      },
    })

  await run()
  const unfiltered = await readManifest(manifestPath)
  assertEquals([unfiltered.status, unfiltered.frameCount, 'blurFilter' in unfiltered], ['ok', 3, false])

  process.env.SPLAT_TRAIN_MIN_SHARPNESS = '60'
  process.env.SPLAT_TRAIN_MIN_FRAMES = '1'
  await run()
  const filtered = await readManifest(manifestPath)
  assertEquals([filtered.status, filtered.frameCount], ['ok', 2])
  assertEquals(filtered.blurFilter!.droppedFrames.map((d) => d.file), [name(1)])
  await fs.rm(tmp, { recursive: true })
})

test('relative comparison is opt-in, bounded and respects an explicit off switch', () => {
  for (const value of ['0', '-.5', '0.51', 'Infinity']) {
    process.env.SPLAT_TRAIN_RELATIVE_SHARPNESS = value
    assertEquals(blurFilterSettings(), null)
  }
  process.env.SPLAT_TRAIN_RELATIVE_SHARPNESS = '.25'
  assertEquals(blurFilterSettings(), { minSharpness: 0, minFrames: 30, relativeSharpness: 0.25 })
  assertEquals(blurFilterSettings({ minSharpness: 0 }), null)
})

test('only a retained, similar and close view can replace a softer one', () => {
  const signature = Float32Array.from({ length: 64 }, (_, i) => 3 * i)
  const settings = { minSharpness: 0, minFrames: 1, relativeSharpness: .25 }
  const pair = measured([400, 20]).map((f) => ({ ...f, signature }))
  const selection = (second: MeasuredFrame) => selectSharpFrames([pair[0], second], settings).keep
  assertEquals(selection(pair[1]), [true, false])
  for (const change of [
    { signature: undefined }, { signature: Float32Array.from(signature).reverse() },
    { signature: new Float32Array(64).fill(64) }, { transform: poseToMatrix(pose(12)) },
    { transform: poseToMatrix(pose(0, 0, .68)) }, { sharpness: 100 }, { sharpness: null },
  ]) assertEquals(selection({ ...pair[1], ...change }), [true, true])
  const chain = measured([800, 180, 30], [0, 7, 14]).map((f) => ({ ...f, signature }))
  assertEquals(selectSharpFrames(chain, settings).keep, [true, false, true])
})

test('the Brush dataset drops repeated soft photos, preserves other directions and enforces its floor', async () => {
  const { tmp, sessionDir } = await makeSession([SHARP, SOFT, SHARP, { ...SOFT, yaw: 90 }])
  try {
    // Leave both coarse structure and fine detail. Flat noise has no unique
    // coarse appearance and is intentionally excluded from relative ranking.
    const pixels = Buffer.alloc(WIDTH * HEIGHT)
    for (let y = 0; y < HEIGHT; y++) {
      for (let x = 0; x < WIDTH; x++) {
        pixels[y * WIDTH + x] = Math.round(x * 150 / WIDTH) + ((x + y) % 4 < 2 ? 100 : 0)
      }
    }
    for (let i = 0; i < 4; i++) {
      const image = sharp(pixels, { raw: { width: WIDTH, height: HEIGHT, channels: 1 } })
      if (i % 2) image.blur(2)
      await image.jpeg().toFile(sessionDir + '/' + name(i))
    }
    process.env.SPLAT_TRAIN_RELATIVE_SHARPNESS = '.25'
    const all = await buildBrushDataset({ sessionDir })
    assertEquals(all.frameCount, 4)
    const result = await buildBrushDataset({ sessionDir, minFrames: 1 })
    assertEquals(result.blurFilter?.relativeSharpness, .25)
    assertEquals(await datasetFiles(result.datasetDir), [0, 2, 3].map(name))
    assertEquals(result.blurFilter?.droppedFrames.map((f) => f.file), [name(1)])
    assert((await fs.stat(sessionDir + '/' + name(1))).size > 0)
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('motion alone cannot drop a frame. A low-motion copy must also be sharp, same-lens and the same view', async () => {
  const { tmp, sessionDir } = await makeSession([SHARP, SOFT, SHARP, SOFT, SOFT, SOFT, SOFT, SOFT])
  try {
    const pixels = Buffer.alloc(WIDTH * HEIGHT)
    for (let y = 0; y < HEIGHT; y++) {
      for (let x = 0; x < WIDTH; x++) {
        pixels[y * WIDTH + x] = Math.round(x * 150 / WIDTH) + ((x + y) % 4 < 2 ? 100 : 0)
      }
    }
    const records = []
    const threshold = Math.max(WIDTH, HEIGHT) * 3 / 1280
    for (let i = 0; i < 8; i++) {
      const image = sharp(pixels, { raw: { width: WIDTH, height: HEIGHT, channels: 1 } })
      if (i !== 0 && i !== 2) image.blur(2)
      if (i === 7) image.flop()
      await image.jpeg().toFile(sessionDir + '/' + name(i))
      records.push({
        file: name(i), index: i, epoch: 2, arRunId: 'one', pose: pose(i === 3 ? 50 : 0),
        motionBlurPx: i === 0 ? threshold : i === 4 ? undefined : threshold * 3,
        intrinsics: { width: WIDTH, height: HEIGHT, fx: i === 5 ? WIDTH * 2 : WIDTH, fy: WIDTH,
          cx: WIDTH / 2, cy: HEIGHT / 2, perFrame: true },
        ...(i === 6 ? { pose: { ...pose(), rotation: {x: 0, y: 0, z: 1, w: 0} } } : {}),
      })
    }
    await fs.writeFile(sessionDir + '/keyframes.jsonl', records.map(r => JSON.stringify(r)).join('\n'))
    assertEquals((await buildBrushDataset({sessionDir})).frameCount, 8, 'minimum population')
    const auto = await buildBrushDataset({sessionDir, minFrames: 1})
    assertEquals(auto.blurFilter?.droppedFrames.map(f => f.file), [name(1)])
    assertEquals(await datasetFiles(auto.datasetDir), [0,2,3,4,5,6,7].map(name))
    assertEquals((await fs.readdir(auto.imagesDir)).sort(), [0,2,3,4,5,6,7].map(name))
    assert((await fs.stat(sessionDir + '/' + name(1))).size > 0)
    assertEquals((await buildBrushDataset({sessionDir, minSharpness: 0, minFrames: 1})).frameCount, 8)
    process.env.SPLAT_TRAIN_RELATIVE_SHARPNESS = '0'
    assertEquals((await buildBrushDataset({sessionDir, minFrames: 1})).frameCount, 8)
    delete process.env.SPLAT_TRAIN_RELATIVE_SHARPNESS
    records[0].motionBlurPx = threshold * 2
    await fs.writeFile(sessionDir + '/keyframes.jsonl', records.map(r => JSON.stringify(r)).join('\n'))
    assertEquals((await buildBrushDataset({sessionDir, minFrames: 1})).frameCount, 8, 'no stable replacement')
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})

test('automatic motion checks keep all 48 view groups, including the 12 without a sharp replacement', async () => {
  const tmp = await makeTempDir({ prefix: 'splat-motion-' })
  try {
    const sessionDir = tmp + '/sess-motion'
    await fs.mkdir(sessionDir)
    const rows = []
    const expected: string[] = []
    const intrinsics = { width: WIDTH, height: HEIGHT, fx: WIDTH, fy: WIDTH, cx: WIDTH / 2, cy: HEIGHT / 2, perFrame: true }
    for (let view = 0; view < 48; view++) {
      const pixels = Buffer.alloc(WIDTH * HEIGHT)
      for (let y = 0; y < HEIGHT; y++) {
        for (let x = 0; x < WIDTH; x++) {
          pixels[y * WIDTH + x] = Math.round(x * 110 / WIDTH) + ((x + y + view) % 8 < 4 ? 80 : 0) +
            ((y + view * 3) % 120 < 60 ? 60 : 0)
        }
      }
      for (const soft of view < 36 ? [false, true] : [true]) {
        const index: number = rows.length, file = name(index)
        const image = sharp(pixels, { raw: { width: WIDTH, height: HEIGHT, channels: 1 } })
        if (soft) image.blur(3)
        await image.jpeg({ quality: 90 }).toFile(sessionDir + '/' + file)
        rows.push({
          file, index, epoch: 0, arRunId: 'fixture', intrinsics, motionBlurPx: soft ? 2 : .1,
          pose: pose((view % 8) * 45 + Number(soft), 0, Math.floor(view / 8) + (soft ? .52 : .50)),
        })
        if (!soft || view >= 36) expected.push(file)
      }
    }
    await fs.writeFile(sessionDir + '/keyframes.jsonl', rows.map(r => JSON.stringify(r)).join('\n'))
    assertEquals((await buildBrushDataset({sessionDir, minSharpness: 0})).frameCount, 84)
    const measured = await buildBrushDataset({sessionDir})
    assertEquals(measured.blurFilter?.droppedFrames.length, 36)
    assertEquals(await datasetFiles(measured.datasetDir), expected)
    const kept = rows.filter(r => expected.includes(r.file))
    assertEquals(new Set(kept.map(r => viewBin(poseToMatrix(r.pose)))).size, 48)
    assertEquals(kept.filter(r => r.motionBlurPx === 2).length, 12)
  } finally {
    await fs.rm(tmp, { recursive: true })
  }
})
