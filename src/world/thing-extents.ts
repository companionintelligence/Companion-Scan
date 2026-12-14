/**
 * The oriented extents of a Thing (`ThingExtents`, ./types.ts): a detection's box carried into the Place frame, the rank of
 * where a box came from, and the size a match is read against. The matcher that uses them is server/thing_match.ts.
 *
 * Reuses the detection's own box (`ObjectBox`, the sidecar's `obb`) and the matrix and quaternion maths already here
 * (./mat4.ts, ../shared/object-move.ts, ../shared/pose-math.ts): nothing new is defined but the three functions below.
 * Pure and Node-API-free (ADR 0002), so the editor can ask the same questions as the server.
 */
import { multiplyQuat } from '../shared/object-move.ts'
import { conjugateQuat, rotateVectorByQuat } from '../shared/pose-math.ts'
import { decomposeMat4, isMatrix16 } from './mat4.ts'
import type { ObjectBox, ObjectBoxBasis, Quat, ThingExtents, Vec3 } from './types.ts'

/**
 * How far outside its own box a sighting's position may stand while the box still describes the thing found there, metres.
 * A position on the object's surface or a little off a measured volume is inside; one that is not was not measured for this
 * box, and carrying the box would put a size where the object is not.
 */
export const EXTENTS_POSITION_MARGIN_M = 0.1

/** How far apart the three axis scales of a placement may be, as a fraction of the first, and still be one scale. */
const SCALE_TOLERANCE = 1e-3

/**
 * Where a box came from, ranked as facts rank their sources ('user' over 'measured' over 'vision', mergeFacts in
 * src/shared/object-facts.ts): a person's box over one the runtime measured over one estimated from a 2D box.
 */
const BASIS_RANK: Readonly<Record<ObjectBoxBasis, number>> = {
  'manual': 2,
  'scene-volume': 1,
  'scene-mesh': 1,
  'bbox-at-distance': 0,
}

export function basisRank(basis: ObjectBoxBasis): number {
  return BASIS_RANK[basis]
}

const finite = (value: number): boolean => Number.isFinite(value)

function unit(q: Quat): Quat | undefined {
  const n = Math.hypot(q.x, q.y, q.z, q.w)
  return n > 1e-9 && finite(n) ? { x: q.x / n, y: q.y / n, z: q.z / n, w: q.w / n } : undefined
}

/**
 * A sighting's box as the Thing it joins holds it: in the Place frame, about the sighting's position. `matrix` is the scan's
 * `localToWorld` (column-major), `position` the sighting's own position in the scan frame, and `box` its `obb` there.
 *
 * Undefined, and the sighting then matched by the fixed radius as it always was, when the box cannot be carried honestly:
 *  - the placement is not a rotation with one positive scale: a mirror, a skew or a different scale on each axis turns a box
 *    into something that is not one;
 *  - the sighting's position is not inside its own box (grown by EXTENTS_POSITION_MARGIN_M);
 *  - a number came out that is not finite, or the box's rotation is not one.
 */
export function extentsInPlaceFrame(matrix: readonly number[], position: Vec3, box: ObjectBox): ThingExtents | undefined {
  if (!isMatrix16(matrix)) return undefined
  const { rotation: placement, scale } = decomposeMat4(matrix)
  const s = scale.x
  if (!(s > 0) || Math.abs(scale.y - s) > SCALE_TOLERANCE * s || Math.abs(scale.z - s) > SCALE_TOLERANCE * s) return undefined
  const own = unit(box.rotation)
  const turn = unit(placement)
  if (!own || !turn) return undefined

  const offset = rotateVectorByQuat(conjugateQuat(own), {
    x: position.x - box.center.x, y: position.y - box.center.y, z: position.z - box.center.z,
  })
  const reach = (side: number): number => side / 2 + EXTENTS_POSITION_MARGIN_M
  if (!(Math.abs(offset.x) <= reach(box.size.x) && Math.abs(offset.y) <= reach(box.size.y) && Math.abs(offset.z) <= reach(box.size.z))) return undefined

  const rotation = unit(multiplyQuat(turn, own))
  const size: Vec3 = { x: box.size.x * s, y: box.size.y * s, z: box.size.z * s }
  if (!rotation || ![size.x, size.y, size.z].every((side) => finite(side) && side > 0)) return undefined
  return { size, rotation, basis: box.basis }
}

/**
 * The longest horizontal side of a box, metres: the longer of the two box axes that are not the most vertical one (the one
 * whose turned direction has the largest component along +Y). A floor lamp is as wide as its base and a door as wide as its
 * leaf, whatever their height, and a box that leans a little is still read by its sides.
 */
export function footprintSideM(extents: Pick<ThingExtents, 'size' | 'rotation'>): number {
  const q = unit(extents.rotation) ?? { x: 0, y: 0, z: 0, w: 1 }
  // The +Y component of each of the box's axes after the turn: row 1 of the rotation matrix.
  const up = [
    2 * (q.x * q.y + q.z * q.w),
    1 - 2 * (q.x * q.x + q.z * q.z),
    2 * (q.y * q.z - q.x * q.w),
  ].map(Math.abs)
  const sides = [extents.size.x, extents.size.y, extents.size.z]
  const vertical = up[0]! > up[1]! && up[0]! >= up[2]! ? 0 : up[1]! >= up[2]! ? 1 : 2
  return Math.max(...sides.filter((_, axis) => axis !== vertical))
}
