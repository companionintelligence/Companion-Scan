import type { Pose } from '../ar/provider.ts'
import { frameDetections, NANODET_MIN_SCORE, PREVIEW_HINT_MIN_SCORE, type FrameDetection } from '../shared/quest-frame-tags.ts'

/** Local only. No camera identifiers, poses or track IDs go in a preview request. */
export interface PreviewFrame {
  camera: object
  session: string
  run: string
  epoch: number
  index: number
  timeMs: number
  width: number
  height: number
  pose: Pose
}

interface Track extends FrameDetection {
  trackId: number
}

// AutoCapture normally spaces photos 2.5 s apart. Skip a frame, pan to a
// different part of the room or lose tracking and image overlap is unreliable.
function adjacent(a: PreviewFrame, b: PreviewFrame): boolean {
  const p = a.pose.position, q = b.pose.position
  const u = a.pose.rotation, v = b.pose.rotation
  const dot = u.x * v.x + u.y * v.y + u.z * v.z + u.w * v.w
  return a.camera === b.camera && a.session === b.session && a.run === b.run && a.epoch === b.epoch &&
    a.width === b.width && a.height === b.height && a.index + 1 === b.index &&
    b.timeMs > a.timeMs && b.timeMs - a.timeMs <= 4_000 &&
    Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z) <= 0.75 &&
    Math.abs(dot) >= Math.cos(Math.PI / 12) // unit quaternions, 30° turn
}

function iou({ bbox: a }: FrameDetection, { bbox: b }: FrameDetection): number {
  const width = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]))
  const height = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]))
  const union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - width * height
  return union > 0 ? width * height / union : 0
}

// NanoDet suppresses duplicates per class. For different classes require
// nearly identical bounds so nested things (e.g. fruit in a bowl) survive.
const SAME_BOX_IOU = 0.9

// A box cut by the edge of the image can have high IoU just because
// NanoDet clamps it there. Give the 416px detector one pixel of clearance.
function interior({ bbox: [x, y, right, bottom] }: FrameDetection): boolean {
  return Math.min(x, y, 1 - right, 1 - bottom) > 1 / 416
}

/** Exact one-to-one assignment, maximizing pair count then total overlap.
 * frameDetections caps both sides at eight, so at most 256 subsets per box. */
function assign(tracks: Track[], boxes: FrameDetection[], minIoU: number): (Track | undefined)[] {
  const scores = boxes.map(box => tracks.map(track => box.label === track.label ? iou(track, box) : 0))
  type Match = { score: number; pairs: (Track | undefined)[] }
  const memo = boxes.map(() => new Map<number, Match>())
  function best(row: number, used: number): Match {
    if (row === boxes.length) return { score: 0, pairs: [] }
    const cached = memo[row].get(used)
    if (cached) return cached
    const skip = best(row + 1, used)
    let choice: Match = { score: skip.score, pairs: [undefined, ...skip.pairs] }
    for (let j = 0; j < tracks.length; j++) {
      const overlap = scores[row][j]
      if ((used & (1 << j)) || overlap < minIoU) continue
      const rest = best(row + 1, used | (1 << j))
      const score = rest.score + boxes.length + overlap
      if (score > choice.score) choice = { score, pairs: [tracks[j], ...rest.pairs] }
    }
    memo[row].set(used, choice)
    return choice
  }
  return best(0, 0).pairs
}

/**
 * ByteTrack-style two-pass association (https://github.com/FoundationVision/ByteTrack).
 * Sparse shutter frames, so no velocity extrapolation or lost-track prediction.
 * Every hint needs a current box. A weak match can bridge a single dip only.
 */
export class PreviewTracker {
  private nextId = 1
  private last?: PreviewFrame
  private tracks: Track[] = []

  reset(): void {
    this.last = undefined
    this.tracks = []
  }

  update(raw: unknown, frame?: PreviewFrame): Track[] {
    const previous = frame && this.last && adjacent(this.last, frame) ? this.tracks : []
    const strong: FrameDetection[] = [], weak: FrameDetection[] = []
    for (const box of frameDetections(raw).sort((a, b) => b.confidence - a.confidence)) {
      if (Math.fround(box.confidence) <= NANODET_MIN_SCORE) continue
      const confident = box.confidence >= PREVIEW_HINT_MIN_SCORE
      if (strong.some(other => {
        const overlap = iou(box, other)
        return !confident || other.label === box.label ? overlap > 0.5 : overlap >= SAME_BOX_IOU
      })) continue
      if (confident) strong.push(box)
      else if (interior(box) && !weak.some(other => other.label === box.label && iou(box, other) > 0.5)) weak.push(box)
    }
    const matches = assign(previous, strong, 0.3)
    const visible = strong.map((box, i) => ({ ...box, trackId: matches[i]?.trackId ?? this.nextId++ }))
    // Retain established label order when detector scores trade places. Strong
    // evidence always gets the limited hint space before a recovered guess.
    visible.sort((a, b) => a.trackId - b.trackId)
    const remaining = previous.filter(t => t.confidence >= PREVIEW_HINT_MIN_SCORE && interior(t) && !matches.includes(t))
    assign(remaining, weak, 0.55).forEach((match, i) => {
      // Compare recovered labels only after assignment. A weak guess with
      // no matching track cannot suppress a lower-scoring supported one.
      if (match && !visible.some(other => iou(weak[i], other) >= SAME_BOX_IOU)) {
        visible.push({ ...weak[i], trackId: match.trackId })
      }
    })
    this.last = frame
    this.tracks = frame ? visible : []
    return visible
  }
}
