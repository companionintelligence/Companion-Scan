import test from 'node:test'
import assert from 'node:assert/strict'
import {
  visibleTags,
  matchesRoom,
  roomFrames,
  canReviewWalk,
  reviewInput,
  readWalkSplat,
  pathDiagram,
  solvedViews,
  walkLenses,
  groupedTags,
  openingFrame,
} from '../../../src/viewer/walk-model.ts'
import { keyframePath } from '../../../src/viewer/mac-splat-plan.ts'

const sessionId = 'sess-abc'
const scanId = 'scan-kitchen'
const tag = {
  label: 'chair',
  confidence: 0.67,
  bbox: [0.1, 0.15, 0.6, 0.75] as [number, number, number, number],
}
const other = { ...tag, label: 'dog', confidence: 0.56 }
const record = {
  sessionId,
  registeredScanId: scanId,
  glbFilename: sessionId + '.glb',
  keyframeIndices: [0, 1, 4, 9],
  frameTags: [
    { index: 0, detections: [tag, other] },
    { index: 1, detections: [tag, tag] },
    { index: 3, detections: [tag] },
  ],
}
const frame = (index: number, epoch = 0) => ({
  scanId,
  rgbUrl: keyframePath(sessionId, index),
  epoch,
  posed: true,
  poseSource: 'device',
  pose: { position: { x: index, y: 1.6, z: -0.5 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
})
const raw = {
  frames: [frame(1), frame(3), frame(0), frame(0), frame(4, 1), { ...frame(9), poseSource: 'estimated' }],
}

test('only the matching server walk may claim photos', () => {
  assert.ok(canReviewWalk({ sessionId, filename: record.glbFilename }))
  assert.ok(!canReviewWalk({ sessionId, filename: 'sess-other.glb' }))
  assert.ok(!canReviewWalk({ sessionId: '../other', filename: '../other.glb' }))
  for (const fields of [
    { sessionId: 'sess-z' },
    { registeredScanId: 'other' },
    { glbFilename: 'other.glb' },
  ]) {
    assert.throws(() => reviewInput(scanId, sessionId, { ...record, ...fields }, raw))
  }
  assert.throws(() =>
    reviewInput(scanId, sessionId, record, [
      { ...frame(1), scanId: 'other' },
      { ...frame(0), rgbUrl: 'https://example.invalid/kf-00000.jpg' },
    ]),
  )
})
test('join by retained index and count unique photos per tag without losing detections', () => {
  const walk = reviewInput(scanId, sessionId, record, raw)
  assert.deepEqual(
    walk.frames.map((f) => f.index),
    [0, 1, 4, 9],
  )
  assert.equal(walk.total, 4)
  assert.equal(walk.counts.get('chair'), 2)
  assert.equal(walk.counts.get('dog'), 1)
  assert.equal(openingFrame(walk.frames).index, 1)
  assert.deepEqual(
    groupedTags(walk.frames[0]!.tags).map((g) => g.labels),
    [['chair', 'dog']],
  )
  assert.deepEqual(
    groupedTags([tag, { ...other, bbox: [0.7, 0.1, 0.9, 0.4] }]).map((g) => g.labels),
    [['chair'], ['dog']],
  )
  assert.equal(walk.frames[0]!.tags.length, 2)
})
test('path excludes estimated views and never connects two epochs or hallucinates a stationary path', () => {
  const { frames, tracked } = reviewInput(scanId, sessionId, record, raw)
  assert.deepEqual(
    tracked.map((f) => f.index),
    [0, 1],
  )
  assert.match(pathDiagram(tracked)!, /2 recorded positions/)
  assert.equal(pathDiagram(frames.slice(0, 3)), null)
  assert.equal(pathDiagram([tracked[0]!, tracked[0]!]), null)
  assert.equal(pathDiagram([tracked[0]!, frames[3]!]), null)
})
test('walk review keeps same-size zooms tied to their own files, including downscaled photos', () => {
  const wide = { width: 640, height: 480, fy: 481 }
  const zoom = { ...wide, fy: 506 }
  const frames = [0, 1, 2, 3].map(index => ({ index, intrinsics: { width: 320, height: 240 } }))
  const source = {
    camera: wide, otherCameras: [zoom], frames: [
      { file: 'kf-00001.jpg', cameraIndex: 1 },
      { file: 'kf-00000.jpg', cameraIndex: 0 },
      { file: 'kf-00002.jpg', cameraIndex: '0' },
      { file: '../kf-00003.jpg', cameraIndex: 0 },
    ],
  }
  const result = walkLenses(source, frames)
  assert.equal(result.get(0)?.fy, 481)
  assert.equal(result.get(1)?.fy, 506)
  assert.equal(result.size, 2)
  assert.equal(walkLenses({ ...source, otherCameras: [null, zoom] }, frames).has(1), false)
  assert.equal(walkLenses({ ...source, camera: { ...wide, fy: Infinity } }, frames).has(0), false)
  assert.equal(walkLenses({ camera: wide }, frames).size, 4)
  // A server that could not validate an indexed JPEG can leave dimensions absent.
  // Never restore that lens in the review. Legacy single-camera files still work.
  const unknown = [{ index: 0, intrinsics: {} }]
  assert.equal(walkLenses(source, unknown).size, 0)
  assert.equal(walkLenses(source, [{ index: 0, intrinsics: { width: 640 } }]).size, 0)
  assert.equal(walkLenses({ camera: wide }, unknown).size, 1)
  assert.equal(walkLenses({ camera: wide, otherCameras: [{ ...wide, width: 480, height: 640 }] }, frames).size, 4)
  assert.equal(walkLenses({ ...source, frames: [] }, frames).size, 0)
  assert.equal(walkLenses({ ...source, frames: [source.frames[0], source.frames[0]] }, frames).size, 0)
  assert.equal(walkLenses({ camera: wide, frames: [{ file: 'kf-00000.jpg', cameraIndex: -1 }] }, frames).has(0), false)
  assert.equal(walkLenses({ camera: wide, frames: [
    { file: 'kf-00000.jpg', cameraIndex: 0 }, { file: 'kf-00001.jpg' },
  ] }, frames).size, 1)
  assert.equal(walkLenses({ camera: wide, frames: [
    { file: 'kf-00000.jpg' }, { file: 'kf-00000.jpg', cameraIndex: 0 },
  ] }, frames).size, 0)
})

test('only solved views matched by filename enter the point cloud. Invert COLMAP world-to-camera and change axes', () => {
  const { frames } = reviewInput(scanId, sessionId, record, raw)
  const pose = {
    file: 'kf-00004.jpg',
    cameraToWorld: [
      [1, 0, 0, 2],
      [0, 1, 0, 4],
      [0, 0, 1, -1],
    ],
  }
  const solved = solvedViews(
    [
      null,
      pose,
      { ...pose, file: 'kf-00002.jpg' },
      { ...pose, file: 'kf-00001.jpg', cameraToWorld: [[Infinity]] },
    ],
    frames,
  )
  assert.equal(solved.size, 1)
  const matrix = solved.get(4)!
  assert.deepEqual(
    [0, 5, 10, 3, 7, 11].map((i) => matrix[i]),
    [1, -1, -1, -2, -4, 1],
  )
})

test('measured surface requires a matching tracking segment and capture coordinates', () => {
  const walk = reviewInput(scanId, sessionId, record, raw)
  const room = { epoch: 0, source: 'planes', poseSource: 'capture', scale: 'metric' }
  assert.ok(matchesRoom(walk, room))
  for (const fields of [
    { epoch: 2 },
    { poseSource: 'colmap' },
    { source: 'points' },
    { scale: 'relative' },
  ]) {
    assert.ok(!matchesRoom(walk, { ...room, ...fields }))
  }
})

test('the room model can use a shorter, explicit segment without moving the photo or splat tracks', () => {
  const indices = Array.from({ length: 55 }, (_, i) => i)
  const photos = indices.map((i) => frame(i, i < 24 ? 0 : i < 35 ? 1 : 2))
  const walk = reviewInput(scanId, sessionId, { ...record, keyframeIndices: indices }, photos)
  const room = { epoch: 2, source: 'planes', poseSource: 'capture', scale: 'metric' }
  assert.ok(matchesRoom(walk, room))
  assert.deepEqual(roomFrames(walk, room).map((f) => f.index), indices.slice(35))
  assert.equal(walk.tracked.length, 24)
  assert.equal(walk.tracked[0]!.epoch, 0)
  assert.equal(walk.frames.length, 55)
  const missing = reviewInput(scanId, sessionId, record, [
    { ...frame(0), epoch: undefined },
    { ...frame(1), epoch: -1 },
    { ...frame(4), poseSource: 'estimated' },
  ])
  assert.equal(matchesRoom(missing, { ...room, epoch: 0 }), false)
})

test('the stronger matches view drops conflicting and low-scoring labels, explicit label filters preserve evidence', () => {
  assert.equal(visibleTags([tag, other], true, '').length, 0)
  assert.equal(visibleTags([other], true, '').length, 0)
  assert.equal(visibleTags([tag], true, '').length, 1)
  assert.equal(visibleTags([other], false, '').length, 1)
  assert.deepEqual(visibleTags([tag, other], true, 'dog')[0]?.labels, ['chair', 'dog'])
})

test('a finalized direct upload links photos to its exact filename, session and scan', () => {
  const filename = '1797600123456_room-scan-2026-12-18T15-04-44.glb'
  const upload = {
    ...record,
    glbFilename: filename,
    registeredScanId: undefined,
    finalizedAt: '2026-12-18T15:04:45Z',
  }
  const review = (change = {}, photos: unknown = raw) =>
    reviewInput(scanId, sessionId, { ...upload, ...change }, photos, filename)
  assert.equal(review().tracked.length, 2)
  for (const patch of [
    { glbFilename: record.glbFilename },
    { registeredScanId: 'other' },
    { sessionId: 'sess-other' },
    { finalizedAt: null },
    { followsGlbFilename: filename },
  ])
    assert.throws(() => review(patch))
  assert.throws(() => review({}, [{ ...frame(0), scanId: 'other' }]))
  assert.throws(() => review({}, [{ ...frame(0), rgbUrl: keyframePath('sess-other', 0) }]))
  assert.throws(() => reviewInput(scanId, sessionId, { ...record, registeredScanId: undefined }, raw))
  assert.ok(canReviewWalk({ sessionId, filename: filename.replace('.glb', '-32acdf00.glb') }))
  for (const name of ['../' + filename, filename + '/room.glb', filename.replace('.glb', '.opt.glb')])
    assert.ok(!canReviewWalk({ sessionId, filename: name }))
})

test('splat preview checks scan, session, tracking and budget before downloading',async()=>{
  const walk = reviewInput(scanId, sessionId, record, [frame(0), frame(1)])
  const fit = {scanId,sessionId,status:'ok',poseFrame:'capture',createdAt:'2026-12-01T12:00:00Z',gaussianCount:2}
  let downloads = 0
  for (const patch of [{scanId:'elsewhere'}, {sessionId:'sess-other'}, {sessionId:undefined}, {otherEpochFrames:1},
    {poseFrame:'solver'}, {quality:{degenerate:true}}, {gaussianCount:3}, {createdAt:undefined}]) {
    await assert.rejects(readWalkSplat(walk,scanId,sessionId,2,async()=>({...fit,...patch}),
      async()=>{downloads++; return new ArrayBuffer(0)}),/No matching/)
  }
  assert.equal(downloads,0)
  await assert.rejects(readWalkSplat(reviewInput(scanId,sessionId,record,raw),scanId,sessionId,2,
    async()=>fit,async()=>assert.fail('mixed tracking')),/No matching/)
})

test('splat preview rejects torn publication and checks the manifest again on cached layer selection',async()=>{
  const walk = reviewInput(scanId, sessionId, record, [frame(0), frame(1)])
  const fit = {scanId,sessionId,status:'ok',poseFrame:'capture',createdAt:'2026-12-01T12:00:00Z',gaussianCount:2}
  const bytes = new TextEncoder().encode('ply\nelement vertex 2\nend_header\n').buffer
  const revised = {...fit,createdAt:'2026-12-02T12:00:00Z'}
  let reads = 0
  await assert.rejects(readWalkSplat(walk,scanId,sessionId,2,async()=>reads++ ? revised : fit,async()=>bytes),/changed/)
  await assert.rejects(readWalkSplat(walk,scanId,sessionId,2,async()=>({...fit,gaussianCount:1}),async()=>bytes),/changed/)
  const shown = await readWalkSplat(walk,scanId,sessionId,2,async()=>fit,async()=>bytes)
  assert.ok(shown)
  assert.equal(await readWalkSplat(walk,scanId,sessionId,2,async()=>fit,async()=>assert.fail('cached'),shown.revision),undefined)
  const next = await readWalkSplat(walk,scanId,sessionId,2,async()=>revised,async()=>bytes,shown.revision)
  assert.ok(next && next.revision !== shown.revision)
})
