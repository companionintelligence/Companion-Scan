/**
 * The check a keyframe's depth map passes before the server keeps it (server/keyframe_depth.ts). The route that uses it
 * is tested on the wired server in keyframe_routes.test.ts.
 */
import { assert, assertEquals, assertStringIncludes } from './assert.ts'
import {
  checkKeyframeDepth,
  KEYFRAME_DEPTH_FILE_RE,
  KEYFRAME_UPLOAD_FILE_RE,
  keyframeDepthFileName,
  readPngHeader,
} from '../../../server/keyframe_depth.ts'
import { depthDescriptor, png16 } from './png16.ts'
import { test } from 'node:test'

const PNG = png16(4, 3, (x, y) => 1000 + 10 * x + y)

function problemOf(descriptor: unknown, png: Uint8Array = PNG): string {
  const checked = checkKeyframeDepth(descriptor, png)
  assert(!checked.ok, 'expected the depth map to be refused')
  return checked.problem
}

test('a depth map is named after its frame, and the budget counts both', () => {
  assertEquals(keyframeDepthFileName(7), 'kf-00007.sensor-depth.png')
  assert(KEYFRAME_DEPTH_FILE_RE.test('kf-00007.sensor-depth.png'))
  assert(!KEYFRAME_DEPTH_FILE_RE.test('kf-00007.depth.png'), "the lined-up depth depth-reconstruct writes is not the sensor's")
  assert(!KEYFRAME_DEPTH_FILE_RE.test('../kf-00007.sensor-depth.png'))
  assert(KEYFRAME_UPLOAD_FILE_RE.test('kf-00007.jpg') && KEYFRAME_UPLOAD_FILE_RE.test('kf-00007.sensor-depth.png'))
  assert(!KEYFRAME_UPLOAD_FILE_RE.test('keyframes.jsonl') && !KEYFRAME_UPLOAD_FILE_RE.test('kf-00007.depth.png'))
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
  const checked = checkKeyframeDepth({ ...depthDescriptor(), extra: 'not part of the contract', farM: 5 }, PNG)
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
  const checked = checkKeyframeDepth(depthDescriptor({ timestampNs: -1, nearM: 0, farM: 'far' }), PNG)
  assert(checked.ok)
  assertEquals('timestampNs' in checked.record, false)
  assertEquals('nearM' in checked.record, false)
  assertEquals('farM' in checked.record, false)
  const inverted = checkKeyframeDepth(depthDescriptor({ nearM: 2, farM: 1 }), PNG)
  assert(inverted.ok)
  assertEquals(inverted.record.farM, undefined, 'a far plane in front of the near one is not kept')
})
