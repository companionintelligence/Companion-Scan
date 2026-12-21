/**
 * A measured depth map's check (server/keyframe_sensor_depth.ts), and how the keyframe writer
 * (server/wp-a-keyframes.ts) keeps one by the same rules as the phone's grid. The route is tested on the wired server in
 * keyframe_routes.test.ts.
 */
import { assert, assertEquals, assertFalse, assertStringIncludes } from './assert.ts'
import { checkSensorDepth, readPngHeader, SENSOR_DEPTH_FILE_RE, sensorDepthFileName } from '../../../server/keyframe_sensor_depth.ts'
import { KEYFRAME_FILE_RE, writeKeyframe, type KeyframeDepthOutcome, type KeyframeDepthUpload } from '../../../server/wp-a-keyframes.ts'
import { depthDescriptor, png16 } from './png16.ts'
import { makeTempDir } from '../../../server/fs_util.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'

const PNG = png16(4, 3, (x, y) => 1000 + 10 * x + y)

function problemOf(descriptor: unknown, png: Uint8Array = PNG): string {
  const checked = checkSensorDepth(descriptor, png)
  assert(!checked.ok, 'expected the depth map to be refused')
  return checked.problem
}

test('a depth map is named after its frame, and no other name is a measured one', () => {
  assertEquals(sensorDepthFileName('kf-00007.jpg'), 'kf-00007.sensor-depth.png')
  assert(SENSOR_DEPTH_FILE_RE.test('kf-00007.sensor-depth.png'))
  assert(!SENSOR_DEPTH_FILE_RE.test('kf-00007.depth.png'), "the lined-up depth depth-reconstruct writes is not the sensor's")
  assert(!SENSOR_DEPTH_FILE_RE.test('kf-00007.depth'), "the phone's grid is not a measured PNG")
  assert(!SENSOR_DEPTH_FILE_RE.test('../kf-00007.sensor-depth.png'))
})

test("a PNG's header is read from its IHDR chunk, and anything else is not a PNG", () => {
  assertEquals(readPngHeader(PNG), { width: 4, height: 3, bitDepth: 16, colorType: 0, interlace: 0 })
  assertEquals(readPngHeader(new Uint8Array(40)), null)
  assertEquals(readPngHeader(PNG.slice(0, 20)), null, 'cut short')
  const jpeg = new Uint8Array(40)
  jpeg.set([0xff, 0xd8, 0xff, 0xe0])
  assertEquals(readPngHeader(jpeg), null)
})

test('a 16-bit greyscale PNG with a matching record is kept, as the record the contract names', () => {
  const checked = checkSensorDepth({ ...depthDescriptor(), extra: 'not part of the contract', farM: 5 }, PNG)
  assert(checked.ok, JSON.stringify(checked))
  assertEquals(checked.record, {
    width: 4,
    height: 3,
    units: 'mm',
    kind: 'z',
    pose: { position: { x: 0.1, y: 1.6, z: -0.2 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    intrinsics: { fx: 2.1, fy: 2.1, cx: 2, cy: 1.5 },
    source: 'meta-environment-depth',
    timestampNs: 123456789,
    nearM: 0.1,
    farM: 5,
  })
})

test('a depth map that is not 16-bit greyscale, or is interlaced or too big, is refused with the reason', () => {
  assertStringIncludes(problemOf(depthDescriptor(), png16(4, 3, () => 1, { bitDepth: 8 })), 'bit depth 8')
  assertStringIncludes(problemOf(depthDescriptor(), png16(4, 3, () => 1, { colorType: 2 })), 'colour type 2')
  assertStringIncludes(problemOf(depthDescriptor(), png16(4, 3, () => 1, { interlace: 1 })), 'interlaced')
  assertStringIncludes(problemOf(depthDescriptor({ width: 2049, height: 1 }), png16(2049, 1, () => 1)), '1 to 2048')
  assertStringIncludes(problemOf(depthDescriptor(), new Uint8Array([1, 2, 3])), 'not a PNG')
})

test('a size in the record that is not a number is not named back: the reason goes on the frame\'s line', () => {
  const long = 'x'.repeat(100_000)
  for (const descriptor of [depthDescriptor({ width: long }), depthDescriptor({ height: [long] }), depthDescriptor({ width: { long } })]) {
    const problem = problemOf(descriptor)
    assertFalse(problem.includes('xxxxxxxx'), 'none of the string is in the reason')
    assert(problem.length < 200, `a short reason, not ${problem.length} characters`)
    assertStringIncludes(problem, 'the PNG is 4 by 3')
  }
})

test('the record must say which camera measured the depth, in the units and kind the contract fixes', () => {
  assertStringIncludes(problemOf(undefined), 'meta.depth is missing')
  assertStringIncludes(problemOf(depthDescriptor({ width: 3 })), 'the PNG is 4 by 3')
  assertStringIncludes(problemOf(depthDescriptor({ units: 'm' })), "units must be 'mm'")
  assertStringIncludes(problemOf(depthDescriptor({ kind: 'range' })), "kind must be 'z'")
  assertStringIncludes(problemOf(depthDescriptor({ pose: { position: { x: 0, y: 1 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } })), 'meta.depth.pose')
  assertStringIncludes(problemOf(depthDescriptor({ pose: { position: { x: 0, y: 1, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 2 } } })), 'unit quaternion')
  assertStringIncludes(problemOf(depthDescriptor({ intrinsics: { fx: 0, fy: 2, cx: 2, cy: 1.5 } })), 'fx and fy above 0')
  assertStringIncludes(problemOf(depthDescriptor({ intrinsics: undefined })), 'intrinsics is missing')
  assertStringIncludes(problemOf(depthDescriptor({ source: '' })), 'source must name')
  assertStringIncludes(problemOf(depthDescriptor({ source: 'x'.repeat(65) })), 'at most 64')
})

test('optional numbers that mean nothing are left out, never guessed', () => {
  const checked = checkSensorDepth(depthDescriptor({ timestampNs: -1, nearM: 0, farM: 'far' }), PNG)
  assert(checked.ok)
  assertEquals('timestampNs' in checked.record, false)
  assertEquals('nearM' in checked.record, false)
  assertEquals('farM' in checked.record, false)
  const inverted = checkSensorDepth(depthDescriptor({ nearM: 2, farM: 1 }), PNG)
  assert(inverted.ok)
  assertEquals(inverted.record.farM, undefined, 'a far plane in front of the near one is not kept')
})

// ── The writer ──────────────────────────────────────────────────────────────────────────────────────────────────────

const FRAME_BYTES = 600
const GRID_META = {
  schema: 1, width: 2, height: 2, unit: 'millimetre', type: 'uint16le', encoding: 'raw', invalid: 0,
  intrinsics: { fx: 10, fy: 10, cx: 1, cy: 1, width: 2, height: 2 }, registration: 'unverified',
}

const sensorUpload = (png: Uint8Array<ArrayBuffer> = PNG): KeyframeDepthUpload =>
  ({ part: new Blob([png]), meta: null, descriptor: depthDescriptor() })
const gridUpload = (): KeyframeDepthUpload => ({ part: new Blob([new Uint8Array(8)]), meta: JSON.stringify(GRID_META) })

/** Writes frame `index` into `dir` and returns the writer's answer and what it said of the depth. */
async function write(dir: string, index: number, depth: KeyframeDepthUpload | undefined, maxBytes = 1 << 20) {
  let outcome: KeyframeDepthOutcome | undefined
  const result = await writeKeyframe(dir, {
    name: `kf-${String(index).padStart(5, '0')}.jpg`,
    bytes: new Uint8Array(FRAME_BYTES),
    meta: { index, ...(depth?.descriptor ? { depth: depth.descriptor } : {}) },
    maxBytes,
    fileName: KEYFRAME_FILE_RE,
    ...(depth ? { depth } : {}),
    onDepth: (said) => { outcome = said },
  })
  return { result, outcome }
}

const files = async (dir: string) => (await fs.readdir(dir)).filter((name) => name !== 'keyframes.jsonl').sort()
const lines = async (dir: string) => (await fs.readFile(`${dir}/keyframes.jsonl`, 'utf8'))
  .split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)

test('a retry of a frame keeps its line, which follows the last depth sent, in either format', async () => {
  const dir = await makeTempDir({ prefix: 'sensor-depth-' })
  try {
    assertEquals((await write(dir, 0, sensorUpload())).outcome, { depth: 'kf-00000.sensor-depth.png' })
    assertEquals(await files(dir), ['kf-00000.jpg', 'kf-00000.sensor-depth.png'])
    assertEquals((await lines(dir))[0]!['depth'], { ...depthDescriptor(), file: 'kf-00000.sensor-depth.png', bytes: PNG.byteLength })

    // A retry without depth: the earlier map is not this frame's any more.
    assertEquals((await write(dir, 0, undefined)).outcome, undefined)
    assertEquals(await files(dir), ['kf-00000.jpg'])
    assertFalse('depth' in (await lines(dir))[0]!)

    // A retry that sends it again names it again, and one in the phone's format replaces it.
    await write(dir, 0, sensorUpload())
    assertEquals(((await lines(dir))[0]!['depth'] as { file: string }).file, 'kf-00000.sensor-depth.png')
    assertEquals((await write(dir, 0, gridUpload())).outcome, { depth: 'kf-00000.depth' })
    assertEquals(await files(dir), ['kf-00000.depth', 'kf-00000.jpg'])
    assertEquals(((await lines(dir))[0]!['depth'] as { file: string }).file, 'kf-00000.depth')
    assertEquals((await lines(dir)).length, 1)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('a measured depth map that does not fit is dropped and its frame kept, and it counts against later frames', async () => {
  const dir = await makeTempDir({ prefix: 'sensor-depth-budget-' })
  try {
    assertEquals((await write(dir, 0, sensorUpload())).outcome, { depth: 'kf-00000.sensor-depth.png' })
    // Room for what frame 0 left on disk (its frame, its map and its line) and a second frame with its meta, plus one byte
    // short of a second depth map. The `depth` of a meta is the server's to write, so only `index` counts.
    let held = 0
    for (const name of await fs.readdir(dir)) held += (await fs.stat(`${dir}/${name}`)).size
    const budget = held + FRAME_BYTES + Buffer.byteLength(JSON.stringify({ index: 1 })) + PNG.byteLength - 1
    const second = await write(dir, 1, sensorUpload(), budget)
    assertEquals(second, { result: 'written', outcome: { depthDropped: 'over-session-budget' } })
    assertEquals(await files(dir), ['kf-00000.jpg', 'kf-00000.sensor-depth.png', 'kf-00001.jpg'])
    assertEquals((await lines(dir))[1]!['depthDropped'], 'over-session-budget')
    // The first map's bytes count: a third frame does not fit.
    assertEquals((await write(dir, 2, undefined, budget)).result, 'over-budget')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
