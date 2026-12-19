// Simulator-only. A held OpenXR pose may advance a stop before its left
// compositor image. Test registered mesh silhouettes against the left image
// alone, without object labels, recognition scores or held-out right views.
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { cameraFor } from './room-geometry.mjs'
import { depthBuffer } from './simulator-surface.mjs'

// Compare only foreground/background boundaries with both sides measured.
// Holes in the mesh and the border of the frame are not object silhouettes.
function silhouettes(faces, camera, w, h) {
  const sx = w / camera.w, sy = h / camera.h
  const z = depthBuffer(faces, { ...camera, w, h, fx: camera.fx * sx, fy: camera.fy * sy,
    cx: camera.cx * sx, cy: camera.cy * sy })
  const edges = []
  const split = (a, b) => a > .1 && b > .1 && a < 10 && b < 10 && Math.abs(a - b) > .1
  for (let y = 3; y < h - 3; ++y) for (let x = 3; x < w - 3; ++x) {
    const i = y * w + x
    if (split(z[i], z[i + 1]) || split(z[i], z[i + w])) edges.push(i)
  }
  return edges
}

// Thin strong Sobel responses along the local gradient. Allow a few pixels
// of geometric error on the reduced image, with greatest credit at the edge.
function evidence(image, w, h) {
  const magnitude = new Uint16Array(image.length), direction = new Int16Array(image.length)
  for (let y = 1; y < h - 1; ++y) for (let x = 1; x < w - 1; ++x) {
    const i = y * w + x
    const a = image[i + w + 1] - image[i - w - 1], b = image[i - w + 1] - image[i + w - 1]
    const dx = a + b + 2 * (image[i + 1] - image[i - 1])
    const dy = a - b + 2 * (image[i + w] - image[i - w])
    magnitude[i] = Math.abs(dx) + Math.abs(dy)
    direction[i] = Math.abs(dx) > 2.414 * Math.abs(dy) ? 1
      : Math.abs(dy) > 2.414 * Math.abs(dx) ? w : dx * dy > 0 ? w + 1 : w - 1
  }
  const score = new Float32Array(image.length)
  for (let y = 3; y < h - 3; ++y) for (let x = 3; x < w - 3; ++x) {
    const i = y * w + x, d = direction[i], m = magnitude[i]
    if (m < 85 || m <= magnitude[i - d] || m < magnitude[i + d]) continue
    for (let v = -3; v <= 3; ++v) for (let u = -3; u <= 3; ++u) {
      const j = i + v * w + u
      score[j] = Math.max(score[j], Math.exp(-(u * u + v * v) / 5))
    }
  }
  return score
}

// Require a strong, discriminating previous-pose vote at both ends and
// throughout most of the run. Bridge at most four weak comparisons. A vote
// for the recorded pose or missing projection immediately breaks the run.
export function lagIntervals(scores) {
  const intervals = []
  let first, last, votes = 0
  function finish() {
    if (votes >= 4 && votes >= .6 * (last - first + 1)) intervals.push({ first, last, votes })
    votes = 0
  }
  for (const [i, { current, previous }] of scores.entries()) {
    if (i === 0 || previous == null || current == null || current >= .45 && current - previous > .12) {
      finish()
      continue
    }
    if (previous < .45 || previous - current <= .12) continue
    if (votes && i - last > 5) finish()
    if (!votes) first = i
    last = i
    ++votes
  }
  finish()
  return intervals
}

export async function inspectPoseLag(rows, faces, photo) {
  const scores = []
  let prior
  for (const row of rows) {
    const bytes = await photo(row)
    const c = cameraFor(row, bytes)
    assert(c && bytes.length === row.bytes)
    const scale = Math.min(1, 220 / Math.max(c.w, c.h))
    const w = Math.round(scale * c.w), h = Math.round(scale * c.h)
    const edges = silhouettes(faces, c, w, h)
    const image = await sharp(bytes, { failOn: 'warning', limitInputPixels: 4096 ** 2 })
      .resize(w, h, { fit: 'fill' }).greyscale().raw().toBuffer()
    const score = evidence(image, w, h)
    const measure = points => points?.length >= 35 ? points.reduce((sum, i) => sum + score[i], 0) / points.length : null
    const lens = [c.w, c.h, c.fx, c.fy, c.cx, c.cy, row.epoch]
    const same = prior && lens.every((v, i) => v === prior.lens[i])
    scores.push({ current: measure(edges), previous: same ? measure(prior.edges) : null })
    prior = { lens, edges }
  }
  return { intervals: lagIntervals(scores), scores }
}

// Never cascade a correction. The photograph immediately before the run
// could be stale too, and its recorded pose now belongs to the next photo.
// Keep it in the source archive but exclude it from depth and sampling.
export function alignedRows(rows, intervals) {
  const aligned = rows.slice()
  for (const { first, last } of intervals) {
    assert(first > 0 && last >= first && last < rows.length)
    aligned[first - 1] = { ...rows[first - 1], poseUnavailable: true }
    for (let i = first; i <= last; i++) {
      aligned[i] = { ...rows[i], simulatorPoseIndex: i - 1, pose: rows[i - 1].pose }
    }
  }
  return aligned
}
