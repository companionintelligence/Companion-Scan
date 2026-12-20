import { questRoomMesh } from '../../server/quest_room.ts'

/** Simulator diagnostic only. Some wall records share exactly the same
 * oversized vertical bounds. Never extrapolate through an opening, move
 * plan coordinates, consult the withheld floor, or change a source file.
 * This only proposes a second input to the unmodified full-room validator. */
export function trimSimulatorPadding(walls, rawMesh, epoch) {
  const mesh = questRoomMesh(rawMesh, epoch)
  if (typeof mesh !== 'object' || walls.length < 5 || walls.length > 96) return null
  let floor = Infinity, ceiling = -Infinity
  for (const i of mesh.indices) {
    const y = mesh.positions[3 * i + 1]
    floor = Math.min(y, floor)
    ceiling = Math.max(y, ceiling)
  }
  if (ceiling - floor < 1.8) return null
  let agreement = 0
  const padded = []
  for (const { label, corners } of walls) {
    if (label !== 'Wall' || corners.length !== 4) return null
    const heights = corners.map(p => p[1])
    const lo = Math.min(...heights), hi = Math.max(...heights)
    if (Math.abs(lo - floor) <= .08 && Math.abs(hi - ceiling) <= .08) ++agreement
    else if (lo < floor - .08 && hi > ceiling + .08) padded.push([lo, hi])
    else return null
  }
  if (agreement < 3 || 2 * agreement < walls.length || padded.length < 2) return null
  for (const end of [0, 1]) {
    const levels = padded.map(y => y[end])
    if (Math.max(...levels) - Math.min(...levels) > .01) return null
  }
  return walls.map(wall => ({
    ...wall,
    corners: wall.corners.map(([x, y, z]) => [x, Math.min(ceiling, Math.max(floor, y)), z]),
  }))
}
