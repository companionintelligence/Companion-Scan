/** Compare photo masks with oriented splat detections in one metric capture.
 * A mask samples the near surface, so the box centre may be several cells
 * further away. Comparing centres alone also confuses adjacent thin items.
 */
import { conjugateQuat, rotateVectorByQuat } from '../../src/shared/pose-math.ts'
import type { Quat, Vec3 } from '../../src/world/types.ts'
import type { ScanTags } from '../scan_tags.ts'

type Candidate = ScanTags['candidates'][number]
interface Link {
  maskId: string
  insideCells: number
  supportedCells: number
}

const CELL_M = 0.05
// Keep hits on the half-cell boundary stable across equivalent box rotations.
// A fixed picometre covers indoor floating-point roundoff without growing
// the acceptance region as a function of the scan origin.
const BOUNDARY_ROUNDOFF_M = 1e-12
// No partial matching at the work limit. A later box could make an earlier match ambiguous.
const MAX_CELL_TESTS = 2_000_000
const MIN_CELLS = 6
// Allow a millimetre of depth rounding to link. Keep near misses within a
// centimetre as competing explanations to tolerate alignment noise.
const LINK_TOLERANCE_M = 0.001
const CONFLICT_TOLERANCE_M = 0.01

/** Two thin surfaces can occupy the same 5 cm cell. Use the measured
 * (unquantized) extent to find a separating axis in the box frame. */
function separationM(centre: Vec3, extent: Vec3, box: Vec3, size: Vec3, inverse: Quat): number {
  const local = rotateVectorByQuat(inverse, { x: centre.x - box.x, y: centre.y - box.y, z: centre.z - box.z })
  // The projected extent is the sum of the absolute projected edge lengths.
  const x = rotateVectorByQuat(inverse, { x: extent.x, y: 0, z: 0 })
  const y = rotateVectorByQuat(inverse, { x: 0, y: extent.y, z: 0 })
  const z = rotateVectorByQuat(inverse, { x: 0, y: 0, z: extent.z })
  let gap = 0
  for (const axis of ['x', 'y', 'z'] as const) {
    const span = Math.abs(x[axis]) + Math.abs(y[axis]) + Math.abs(z[axis])
    gap = Math.max(gap, Math.abs(local[axis]) - (size[axis] + span) / 2)
  }
  return gap
}

/** Both directions must name just one plausible partner. A smaller patch
 * (at least three cells and 35% of a mask) may veto a merge, but is never
 * enough to establish one. Single-view cells are only used for vetoes. */
export function splatMaskLinks(candidates: readonly Candidate[]): Map<string, Link> {
  const boxes = candidates.filter(c => c.evidence.source === 'splat-detect' && c.rotation && c.size)
  const links = new Map<string, Link>()
  if (!boxes.length) return links
  const collisions = new Map<string, number>()
  let remaining = MAX_CELL_TESTS
  for (const mask of candidates) {
    if (mask.evidence.basis !== 'visible-depth' || mask.evidence.temporalScope === 'sighting' ||
        !mask.size || !Array.isArray(mask.cells5cm) || !mask.cells5cm.length) continue
    const possible = boxes.filter(b => b.label.toLowerCase() === mask.label.toLowerCase())
    if (!possible.length) continue
    remaining -= mask.cells5cm.length * possible.length
    if (remaining < 0) return new Map()
    const views = mask.evidence.viewCount
    // The depth worker retains at most 2048 points per observed image.
    if (typeof views !== 'number' || !Number.isSafeInteger(views) ||
        mask.cells5cm.length > views * 2048) return new Map()
    const keys = new Set<string>()
    const points = []
    for (const cell of mask.cells5cm) {
      if (!Array.isArray(cell) || cell.length !== 4 || !cell.every(Number.isSafeInteger)) return new Map()
      const [x, y, z, votes] = cell
      const key = x + ',' + y + ',' + z
      if (votes < 1 || votes > views || keys.has(key)) return new Map()
      keys.add(key)
      points.push({ x: (x + 0.5) * CELL_M, y: (y + 0.5) * CELL_M, z: (z + 0.5) * CELL_M, votes })
    }
    const supportedCells = points.reduce((n, p) => n + Number(p.votes >= 2), 0)
    for (const box of possible) {
      const { x, y, z } = box.worldPos
      const size = box.size!
      const inverse = conjugateQuat(box.rotation!)
      // Half a cell accounts for quantizing a surface hit to its voxel centre.
      const halfX = (size.x + CELL_M) / 2 + BOUNDARY_ROUNDOFF_M
      const halfY = (size.y + CELL_M) / 2 + BOUNDARY_ROUNDOFF_M
      const halfZ = (size.z + CELL_M) / 2 + BOUNDARY_ROUNDOFF_M
      let inside = 0, insideCells = 0
      for (const p of points) {
        const local = rotateVectorByQuat(inverse, { x: p.x - x, y: p.y - y, z: p.z - z })
        if (Math.abs(local.x) > halfX || Math.abs(local.y) > halfY || Math.abs(local.z) > halfZ) continue
        inside++
        if (p.votes >= 2) insideCells++
      }
      if (inside < 3 || inside < points.length * 0.35) continue
      // A quantized hit can straddle two disjoint thin objects. Only strong
      // multiview evidence in the capture frame can dismiss such a conflict.
      const supported = box.canLinkMask && mask.canLinkMask && insideCells >= MIN_CELLS &&
        insideCells >= supportedCells * 0.8 && inside >= points.length * 0.6
      const gap = supported ? separationM(mask.worldPos, mask.size, box.worldPos, size, inverse) : 0
      if (gap > CONFLICT_TOLERANCE_M + BOUNDARY_ROUNDOFF_M) continue
      for (const id of [box.objectId, mask.objectId]) collisions.set(id, (collisions.get(id) ?? 0) + 1)
      if (!supported || gap > LINK_TOLERANCE_M + BOUNDARY_ROUNDOFF_M) continue
      // Do not identify an entire room-sized box from a small patch inside it.
      const visible = Math.hypot(mask.size.x, mask.size.y, mask.size.z)
      const diagonal = Math.hypot(size.x, size.y, size.z)
      if (diagonal > 2 * visible + CELL_M || visible > 1.5 * diagonal + CELL_M ||
          Math.hypot(mask.worldPos.x - x, mask.worldPos.y - y, mask.worldPos.z - z) > diagonal / 2 + CELL_M) continue
      links.set(box.objectId, { maskId: mask.objectId, insideCells, supportedCells })
    }
  }
  for (const [id, link] of links) {
    if (collisions.get(id) !== 1 || collisions.get(link.maskId) !== 1) links.delete(id)
  }
  return links
}
