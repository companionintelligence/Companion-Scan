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

const ENV = ['SPLAT_TRAIN_MIN_SHARPNESS', 'SPLAT_TRAIN_MIN_FRAMES']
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
