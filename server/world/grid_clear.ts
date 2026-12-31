/**
 * Stands the scans nothing can place clear of each other.
 *
 * A scan with no calibration and no usable fix stands on a grid with 3 m between slots (`gridMatrix`, ./world_origin.ts),
 * whatever its size, so a room wider than that ran into the next one in every view. Here each goes to the clear spot nearest the
 * middle of the ones before it, so they make a block and not a line. Its spot is then settled, and it never moves by itself again.
 *
 * It is done on the server and not in a view because the editors save a dragged room's position: rooms drawn somewhere other
 * than where the world says they are would be saved in the wrong place.
 *
 * What it leaves alone:
 *  - a scan with a position that means something (a calibration, GPS, a person's move);
 *  - every scan already in a world where a person has placed a scan, moved a thing in the scene's own frame or pinned a note,
 *    the first time this looks at that world: what they did was done against the scans as they stood;
 *  - a scan whose size is not known, because it has no file yet or no points in it. One with no file yet is looked at again.
 *
 * Node-API-free, like ./world_origin.ts (ADR 0004): the caller reads the files.
 */
import { transformPoint } from '../../src/world/geo.ts'
import { liveScanPlacementPatches } from '../../src/world/scan-placement.ts'
import { isHandPlaced } from '../../src/world/scan-hand-placement.ts'
import type { ScanManifest, WorldProject } from '../../src/world/types.ts'
import { carryThings } from './world_origin.ts'

/** A scan's floor in its own frame, metres: `[minX, maxX, minZ, maxZ]`. */
export type FloorSpan = [number, number, number, number]

/** The space left between two rooms, metres. */
export const GRID_CLEAR_GAP_M = 1
/** A world with more scans than this is not laid out again as a whole, and a new scan is only held clear of this many. */
export const GRID_CLEAR_MAX_SCANS = 40

/** The span of `span` in the scene, once `matrix` has placed it: the box round its corners. */
function placedSpan(span: FloorSpan, matrix: readonly number[]): FloorSpan {
  const corners = [[span[0], span[2]], [span[1], span[2]], [span[0], span[3]], [span[1], span[3]]]
    .map(([x, z]) => transformPoint([...matrix], { x: x!, y: 0, z: z! }))
  const xs = corners.map((corner) => corner.x)
  const zs = corners.map((corner) => corner.z)
  return [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)]
}

/** Whether two floors are closer than the gap. A hair of slack, so a room stood exactly the gap away is clear. */
function tooClose(a: FloorSpan, b: FloorSpan, dx: number, dz: number): boolean {
  const gap = GRID_CLEAR_GAP_M - 1e-6
  return a[0] + dx < b[1] + gap && a[1] + dx > b[0] - gap && a[2] + dz < b[3] + gap && a[3] + dz > b[2] - gap
}

const middleOf = (span: FloorSpan): { x: number; z: number } => ({ x: (span[0] + span[1]) / 2, z: (span[2] + span[3]) / 2 })

/**
 * The move that takes `room` clear of every one of `others` and leaves its middle nearest `towards`, or nearest where it is when
 * nothing is named. The spots tried are where it is and against each edge of the others, so one always fits: to the right of them all.
 */
export function clearMove(room: FloorSpan, others: readonly FloorSpan[], towards = middleOf(room)): { x: number; z: number } {
  const middle = middleOf(room)
  const away = (move: { x: number; z: number }): number => Math.hypot(middle.x + move.x - towards.x, middle.z + move.z - towards.z)
  const xs = [0]
  const zs = [0]
  for (const other of others) {
    xs.push(other[1] + GRID_CLEAR_GAP_M - room[0], other[0] - GRID_CLEAR_GAP_M - room[1])
    zs.push(other[3] + GRID_CLEAR_GAP_M - room[2], other[2] - GRID_CLEAR_GAP_M - room[3])
  }
  const moves = xs.flatMap((x) => zs.map((z) => ({ x, z }))).sort((a, b) => away(a) - away(b) || Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))
  return moves.find((move) => !others.some((other) => tooClose(room, other, move.x, move.z)))!
}

/** The middle of these floors, or undefined when there are none. */
function middleOfAll(spans: readonly FloorSpan[]): { x: number; z: number } | undefined {
  if (spans.length === 0) return undefined
  const middles = spans.map(middleOf)
  return { x: middles.reduce((sum, at) => sum + at.x, 0) / spans.length, z: middles.reduce((sum, at) => sum + at.z, 0) / spans.length }
}

/** Whether something in the world was put where it is against the scans as they stand. */
function arrangedByHand(world: WorldProject): boolean {
  const patches = world.editPatches ?? []
  return world.scans.some((scan) => liveScanPlacementPatches(patches, scan).length > 0)
    || patches.some((patch) => patch.scope === 'thing' && patch.transform?.position && !patch.transform.scanPosition)
    || (world.sceneGraph?.annotations.length ?? 0) > 0
}

/** What the caller knows of a world's files. */
export interface GridClearHost {
  /** Whether nobody can have seen the scan where it stands: it joined the world on this read, or it has no file yet. */
  unseen(scan: ScanManifest): boolean
  /** A scan's floor: null when its file has no points, undefined when it has no file yet. */
  spanOf(scan: ScanManifest): Promise<FloorSpan | null | undefined>
}

/** Forgets the scans the world no longer holds, which a deletion must not leave named in the file. Returns whether there were any. */
export function forgetGoneScans(world: WorldProject): boolean {
  const layout = world.gridLayout
  if (!layout) return false
  const here = new Set(world.scans.map((scan) => scan.filename))
  const gone = Object.keys(layout.spans).filter((filename) => !here.has(filename))
  for (const filename of gone) delete layout.spans[filename]
  const settled = layout.settled.filter((filename) => here.has(filename))
  const changed = gone.length > 0 || settled.length !== layout.settled.length
  layout.settled = settled
  return changed
}

/**
 * Stands `world`'s scans on the grid clear of each other and of the rest, as the file's header says. Each scan's floor is read once
 * and kept in the world. Returns whether anything changed.
 */
export async function standGridScansClear(world: WorldProject, host: GridClearHost): Promise<boolean> {
  let changed = forgetGoneScans(world)
  const onGrid = world.scans.filter((scan) => scan.placementSource === 'grid')
  if (onGrid.length === 0) return changed
  if (!world.gridLayout) {
    const keep = world.scans.length > GRID_CLEAR_MAX_SCANS || arrangedByHand(world)
    world.gridLayout = { spans: {}, settled: keep ? onGrid.filter((scan) => !host.unseen(scan)).map((scan) => scan.filename) : [] }
    changed = true
  }
  const { spans, settled } = world.gridLayout
  const read = async (scan: ScanManifest): Promise<FloorSpan | null | undefined> => {
    if (Object.hasOwn(spans, scan.filename)) return spans[scan.filename]
    const span = await host.spanOf(scan)
    if (span !== undefined) {
      spans[scan.filename] = span
      changed = true
    }
    return span
  }

  const moves = new Map<string, { from: number[]; to: number[] }>()
  for (const scan of onGrid) {
    if (settled.includes(scan.filename)) continue
    const span = await read(scan)
    if (span === undefined) continue
    settled.push(scan.filename)
    changed = true
    if (span === null || isHandPlaced(world.editPatches ?? [], scan)) continue

    const room = placedSpan(span, scan.localToWorld)
    const others: Array<{ scan: ScanManifest; span: FloorSpan }> = []
    const nearest = world.scans
      .filter((other) => other !== scan && (other.placementSource !== 'grid' || settled.includes(other.filename)))
      .map((other) => ({ other, away: Math.hypot(other.localToWorld[12]! - scan.localToWorld[12]!, other.localToWorld[14]! - scan.localToWorld[14]!) }))
      .sort((a, b) => a.away - b.away)
      .slice(0, GRID_CLEAR_MAX_SCANS)
    for (const { other } of nearest) {
      const its = await read(other)
      if (its) others.push({ scan: other, span: placedSpan(its, other.localToWorld) })
    }
    // Another scan of the same room stands with the first: two scans of one kitchen are one room, not two side by side.
    const twin = scan.areaId ? others.find((other) => other.scan.areaId === scan.areaId && other.scan.placementSource === 'grid') : undefined
    const move = twin
      ? { x: (twin.span[0] + twin.span[1] - room[0] - room[1]) / 2, z: (twin.span[2] + twin.span[3] - room[2] - room[3]) / 2 }
      : clearMove(room, others.map((other) => other.span), middleOfAll(others.filter((other) => other.scan.placementSource === 'grid').map((other) => other.span)))
    if (move.x === 0 && move.z === 0) continue
    const to = [...scan.localToWorld]
    to[12]! += move.x
    to[14]! += move.z
    moves.set(scan.scanId, { from: scan.localToWorld, to })
    scan.localToWorld = to
    // The spot it was first given, which "Reset to calibrated" goes back to: the grid slot was never a measurement.
    if (scan.calibratedLocalToWorld) scan.calibratedLocalToWorld = [...to]
  }
  carryThings(world, moves)
  return changed
}
