import { cross, dot, isUsablePose, normalize, rotate, UP } from '../ar/scene-geometry.ts'
import type { CaptureRecord } from '../scene/store.ts'
import { framePinhole } from '../shared/frame-projection.ts'
import { conjugateQuat } from '../shared/pose-math.ts'
import type { Vec3 } from '../world/types.ts'
import type { DetailMap, DetailSample } from './photo-detail.ts'
import { usableLens } from './view-arc.ts'

export type PassRow = Pick<CaptureRecord, 'arRunId' | 'captureIndex' | 'checkpoint' | 'pose' | 'blob'>
export interface PassPlan {
  retained: number
  training: number
  /** Each return starts after the recommended training pass. null while still building that pass. */
  checks: number | null
  /** Row-major direction bins. 0 = missing, 1 = partial, 2 = overlapping. */
  cells: number[]
  advice: string
}

const GOAL = 30
const RETURN = 10
const forward = { x: 0, y: 0, z: -1 }
const names = ['upper left', 'ceiling edge', 'upper right', 'middle left', 'center', 'middle right',
  'lower left', 'floor edge', 'lower right']

export function passLabel(p: PassPlan): string {
  if (p.checks !== null) return 'Return ' + p.checks + '/10'
  return p.training < GOAL ? p.training + '/30 views' : p.training + ' views'
}

interface Detail {
  index: number
  fingerprint: number
  mask: number
  glare: boolean
  pair?: number
}

// A coarse 90° square, level with the first usable forward view. Fixed for
// this segment so turning the camera cannot move holes out of the grid.
// The trainer fits cameras separately and selects its own opening viewpoint.
function directions(ray: Vec3) {
  const level = normalize({ x: ray.x, y: 0, z: ray.z })!
  const right = cross(level, UP)
  const rays: Vec3[] = []
  for (let y = 0; y < 18; y++) for (let x = 0; x < 18; x++) {
    const t = (x + .5) / 9 - 1
    rays.push({ x: level.x + t * right.x, y: 1 - (y + .5) / 9, z: level.z + t * right.z })
  }
  return rays
}

// Use the actual retained crop and discard low-detail regions of that image.
// This estimates framing only. Rotation says nothing about depth or occlusion.
function addDirections(row: PassRow, mask: number, rays: Vec3[], hits: Uint8Array) {
  const lens = row.checkpoint?.lens
  if (!lens || !usableLens(lens)) return
  const k = framePinhole({ pose: row.pose, intrinsics: lens })
  if (!k) return
  const inverse = conjugateQuat(row.pose.rotation)
  for (let i = 0; i < rays.length; i++) {
    if (hits[i] >= 2) continue
    const { x, y, z } = rotate(inverse, rays[i])
    if (z >= 0) continue
    const col = Math.floor(4 * (k.cx - k.fx * x / z) / k.width)
    const line = Math.floor(3 * (k.cy + k.fy * y / z) / k.height)
    if (col >= 0 && col < 4 && line >= 0 && line < 3 && (mask & (1 << (line * 4 + col)))) hits[i]++
  }
}

function cellsFor(hits: Uint8Array) {
  const areas = new Uint8Array(9)
  for (let i = 0; i < hits.length; i++) {
    if (hits[i] >= 2) areas[Math.floor(i / 108) * 3 + Math.floor((i % 18) / 6)]++
  }
  return Array.from(areas, n => n >= 33 ? 2 : n ? 1 : 0)
}

/** Only summaries keyed by the original JPEG. No extra stored image or
 * pose history. Recalculate from the exportable rows, including evictions. */
export class RoomPass {
  private details = new WeakMap<Blob, Detail>()

  reset() { this.details = new WeakMap() }

  note(jpeg: Blob, sample: DetailSample, map: DetailMap, previous?: DetailSample) {
    const index = sample.view.requested
    if (!index || !jpeg.size || sample.luma.length !== 128 * 96) return
    // Detect identical downsampled photos even if pose jitter suggests motion.
    let fingerprint = 2166136261
    for (const value of sample.luma) fingerprint = Math.imul(fingerprint ^ value, 16777619)
    let mask = 0, count = 0
    map.tiles.forEach((t, i) => {
      if (t === 'detail' || t === 'overlap') { mask |= 1 << i; count++ }
    })
    if (count >= 3) this.details.set(jpeg, {
      index, fingerprint, mask, glare: map.tiles.includes('glare'), pair: map.pairs ? previous?.view.requested : undefined,
    })
  }

  plan(photos: PassRow[], run: string, room: number, epoch: number): PassPlan {
    const rows = photos.filter(r => r.arRunId === run && r.checkpoint?.wholeHome &&
      r.checkpoint.room === room && r.checkpoint.epoch === epoch && r.blob?.size)
      .sort((a, b) => a.captureIndex - b.captureIndex)
    const retained = rows.length
    const seen = new Set<number>()
    const viewpoints = new Set<string>()
    const included = new Set<number>()
    const angles: Vec3[] = []
    const hits = new Uint8Array(324)
    let rays: Vec3[] = []
    let cells = cellsFor(hits)
    let paired = false
    let training = 0
    let checks: number | null = null
    const status = (advice: string): PassPlan => ({ retained, training, checks, cells, advice })
    if (!retained) return status('Hold level. Frame a fixed edge on the far wall.')
    if (retained > 480) return status('This pass spans parts. Start a new room for one continuous pass.')
    const first = rows[0].checkpoint!.lens
    if (first && rows.some(({ checkpoint }) => checkpoint?.lens &&
      (checkpoint.lens.width !== first.width || checkpoint.lens.height !== first.height)))
      return status('Photo size changed. Start a new room and keep one orientation.')

    let glareRun = 0
    let recent = false
    let retry = false
    for (const [i, row] of rows.entries()) {
      const detail = this.details.get(row.blob!)
      const valid = detail && detail.index === row.captureIndex && !seen.has(detail.fingerprint) &&
        isUsablePose(row.pose) && !included.has(row.captureIndex)
      if (detail) seen.add(detail.fingerprint)
      let ray = valid ? rotate(row.pose.rotation, forward) : undefined
      // Changed exposure or roll at a fixed viewpoint is not a new angle.
      // Keep arbitrary-scale positions in the runtime's own units.
      if (ray) {
        const { x, y, z } = row.pose.position
        const key = [x, y, z, ray.x, ray.y, ray.z].map(v => Math.round(v * 10000)).join(',')
        if (viewpoints.has(key)) ray = undefined
        else viewpoints.add(key)
      }
      recent = !!ray
      if (checks !== null) {
        // All of the final ten are checked, including blurry or repeated
        // photos. They cannot become training support for their own test.
        if (ray && angles.some(a => dot(a, ray) >= .9)) checks++
        else { checks = 0; retry = true }
        continue
      }
      // Repeated glare needs a translated pass, not just a change of heading.
      // Never substitute that cue for a lost pose or a return instruction.
      glareRun = ray && detail?.glare ? glareRun + 1 : 0
      if (!ray || !detail) continue
      if (detail.pair && included.has(detail.pair)) paired = true
      included.add(row.captureIndex)
      angles.push(ray)
      training++
      if (!rays.length && Math.abs(ray.y) < .5) {
        rays = directions(ray)
        for (const past of rows.slice(0, i)) if (included.has(past.captureIndex))
          addDirections(past, this.details.get(past.blob!)!.mask, rays, hits)
      }
      addDirections(row, detail.mask, rays, hits)
      // Keep any extras ahead of the trailing ten in the training pool.
      if (i >= retained - RETURN - 1 && training >= GOAL && paired) {
        cells = cellsFor(hits)
        if (cells.every(c => c === 2)) checks = 0
      }
    }
    cells = cellsFor(hits)
    if (checks !== null) {
      if (checks === RETURN) return status('Return captured. Pause photos and review the room map.')
      if (retry) return status('Return gap. Take fresh views of the same edges.')
      return status('Return at a different height. Revisit the same edges.')
    }
    if (!recent) return status('Try a new view. Hold steady on a textured edge.')
    if (!rays.length) return status('Hold level. Keep a wall edge near the center.')
    if (!paired && training >= 3) return status('If clear, shift slightly sideways. Keep an edge in view.')
    if (!first || !usableLens(first)) return status('Angles unavailable. Overlap high, middle and low views.')
    if (training === 1) return status('If clear, shift sideways. Keep the same edge in view.')
    const gap = [4, 3, 5, 2, 1, 0, 6, 7, 8].find(i => cells[i] < 2)
    if (glareRun >= 2 && paired) {
      const area = gap === undefined ? 'Glare' : 'Revisit the ' + names[gap]
      return status(area + '. If clear, step sideways. Frame the same edge from high and low.')
    }
    if (gap !== undefined) return status('Revisit the ' + names[gap] + '. Keep an edge in view.')
    return status('Keep a fixed edge in view as you move sideways.')
  }
}
