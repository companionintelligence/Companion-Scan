/**
 * What an upload is said to give: src/ui/fp/upload-copy.ts before it is sent and src/capture/upload-expectation.ts after.
 *
 * The thing under test is a claim, not a computation: an uploaded video
 * rebuilds the room and places nothing in it (measured — 48/48 frames
 * registered, 12,430 points, 38.5 MB splat, and 0 of 29 candidate objects
 * placed, because video keyframes carry no record of where the camera was).
 * These tests hold the copy to saying that before the upload, in words that do
 * not require knowing what any of the machinery is, and to not recommending a
 * live scan on a device already found unable to run one.
 *
 * Run: npm run test:upload:expectation
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { UPLOAD_RESULT_NOTE } from '../../../src/capture/upload-expectation.ts'
import { ROOM_COPY } from '../../../src/ui/fp/room-copy.ts'
import { buildsLine, UPLOAD_COPY, UPLOAD_KIND_COPY, type UploadKind } from '../../../src/ui/fp/upload-copy.ts'

const KINDS: UploadKind[] = ['video', 'photos']

test('both pages say the upload builds the room AND that it names and places nothing in it', () => {
  // Both halves, always. "Builds the room's shape" alone is what sent someone off to wait for a furniture list that was
  // never coming; "nothing gets named" alone would read as a failure notice for a path that works.
  assert.equal(buildsLine('video', 'beta-red'), "beta-red builds the room's shape from it.")
  assert.equal(buildsLine('photos', 'beta-red'), "beta-red builds the room's shape from them.")
  assert.equal(UPLOAD_COPY.limit, "Nothing in the room gets named or placed and its size isn't measured.")
})

test('a device that can scan is told a walk names the things and that both end up in the same room', () => {
  assert.match(UPLOAD_COPY.walk, /scan the room as you walk/)
  assert.match(UPLOAD_COPY.walk, /same room/)
})

test('a device that cannot scan is not told to scan instead on the Video page', () => {
  // The XREAL Beam Pro case (src/ar/preflight.ts): AR is advertised, no AR service exists behind it and no amount of
  // retrying changes that. Telling that person to walk the room with the phone is advice they cannot take.
  assert.equal(UPLOAD_KIND_COPY.video.noWalk, "This phone can't scan as you walk, so a video is the most it can give.")
  assert.doesNotMatch(UPLOAD_KIND_COPY.video.noWalk, /scan the room/)
})

test('no line prints implementation vocabulary at the person', () => {
  const banned = [
    'pose', 'SfM', 'COLMAP', 'parallax', 'VIO', 'SLAM', 'keyframe', 'segment',
    'pipeline', 'job', 'metric', 'panoptic', 'splat', 'ingest',
  ]
  const all = [
    ...KINDS.flatMap((kind) => [buildsLine(kind, 'beta-red'), ...Object.values(UPLOAD_KIND_COPY[kind])]),
    ...Object.values(UPLOAD_COPY),
    UPLOAD_RESULT_NOTE,
  ].join(' ')
  for (const term of banned) assert.doesNotMatch(all, new RegExp(term, 'i'), `the copy must not say "${term}"`)
})

test("the room's page says why its list of things is empty", () => {
  assert.equal(UPLOAD_RESULT_NOTE, 'Things are named only on a live walk.')
  assert.equal(ROOM_COPY.onlyNamedLive, UPLOAD_RESULT_NOTE)
})
