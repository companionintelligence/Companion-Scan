// Measure the bundled detector separately from the in-memory review of saved tags.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { loadPreviewDetector, previewDetections } from '../../../server/nanodet.ts'
import { NANODET_OBJECT_LABELS, ROOM_OBJECT_LABELS } from '../../../src/shared/quest-frame-tags.ts'
import { keyframePath } from '../../../src/viewer/mac-splat-plan.ts'
import { photoEvidence } from '../../../src/viewer/walk-evidence.ts'
import { reviewInput, visibleTags } from '../../../src/viewer/walk-model.ts'
import labels from './labels.json' with { type: 'json' }

const rooms = labels.calibration.concat(labels.test)
const queries = labels.shared.concat(labels.extra)
assert(labels.shared.every(q => NANODET_OBJECT_LABELS.includes(q)))
assert(labels.extra.every(q => ROOM_OBJECT_LABELS.includes(q)))
const frames = new Map()
const hashes = {}
for (const room of rooms) {
  for (let turn = 0; turn < 8; turn++) {
    const id = room + '-' + turn
    const image = await readFile(join(process.argv[2], id + '.jpg'))
    hashes[id] = createHash('sha256').update(image).digest('hex')
    frames.set(id, image)
  }
}

const first = performance.now()
await loadPreviewDetector()
await previewDetections(frames.values().next().value)
const first_ms = performance.now() - first
const rows = new Map(), ms = []
for (const [id, image] of frames) {
  const start = performance.now()
  rows.set(id, await previewDetections(image))
  ms.push(performance.now() - start)
}

const methods = { all_tags: {}, strong_tags: {} }
const lookup_us = []
for (const room of rooms) {
  const scanId = 'walk-' + room
  const sessionId = 'sess-' + room.replaceAll('_', '-')
  const keyframeIndices = [2, 7, 13, 19, 24, 35, 37, 45]
  const frameTags = keyframeIndices.map((index, i) => ({ index, detections: rows.get(room + '-' + i) }))
  // One synthetic continuous epoch per panorama. The pose flag models tracking eligibility only.
  const { frames: walk } = reviewInput(scanId, sessionId, {
    sessionId, registeredScanId: scanId, glbFilename: sessionId + '.glb', keyframeIndices, frameTags,
  }, keyframeIndices.map((index, turn) => ({
    scanId, rgbUrl: keyframePath(sessionId, index), poseSource: 'device', epoch: 0, posed: true,
    pose: {
      position: { x: 0, y: 1, z: 0 },
      rotation: { x: 0, y: -Math.sin(turn * Math.PI / 8), z: 0, w: Math.cos(turn * Math.PI / 8) },
    },
  })))
  assert.deepEqual(walk.map(f => f.index), keyframeIndices)
  assert(walk.every(f => f.device && f.epochKnown && f.epoch === 0))

  const lookup = photoEvidence(walk)
  const seen = new Map(queries.map(q => [q, []]))
  for (const [turn, frame] of walk.entries()) {
    const id = room + '-' + turn
    const strong = new Set(visibleTags(frame.tags, true, '').map(t => t.labels[0]))
    const any = new Set(frame.tags.map(t => t.label))
    methods.strong_tags[id] = {}
    methods.all_tags[id] = {}
    for (const label of queries) {
      methods.strong_tags[id][label] = Number(strong.has(label))
      methods.all_tags[id][label] = Number(any.has(label))
      const hits = seen.get(label)
      if (strong.has(label)) hits.push(frame.index)
      const start = performance.now()
      const actual = lookup(label, frame)
      lookup_us.push((performance.now() - start) * 1000)
      assert.equal(actual.state === 'supported', hits.length >= 2)
      assert.deepEqual(actual.photos.map(f => f.index), hits.length >= 2 ? hits : [])
    }
  }
}
console.log(JSON.stringify({
  methods, hashes, first_ms, ms, lookup_us, peak_kib: process.resourceUsage().maxRSS,
}))
