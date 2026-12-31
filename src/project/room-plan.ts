/**
 * The Room page's rough plan (A18, docs/factory/29-footprint-redesign/0011-room-page.md): the floor a walk saw and where
 * its things stand, worked out from the scan's own model. Nothing more is saved with a room. It is the plan the 3D view
 * draws (A21, src/viewer/room-view-model.ts `tilesFromPoints`), in the walk's own frame: up is the way the phone faced
 * when the walk began, as every footprint is drawn.
 *
 * DOM-free, so plain Node can test it.
 */
import type { FootprintRoom } from '../ui/fp/footprint.ts'
import { thingTitle } from '../ui/fp/walk-copy.ts'
import { parseGlb, readAccessor } from '../shared/glb-read.ts'
import { composeMat4 } from '../shared/object-move.ts'
import { pointsLayerOf } from '../viewer/layer-rows.ts'
import { readArtifact } from '../viewer/artifact-read.ts'
import { floorPlanJsonUrl, readFloorPlanManifest } from '../viewer/floor-plan-layer.ts'
import { squareOfPoints, squareOfWalls, squareTurn, standsAsWall, type Squareness } from '../viewer/room-outline.ts'
import { mapOf, onTiles, squareTiles, type PlanSpot, type RoomShape, type RoomTiles } from '../viewer/room-view-model.ts'
import { polygonArea, readFloorPlanFile, type PlanFileData, type PlanPoint } from '../viewer/schematic-map.ts'
import { fetchOptimizationManifest, type OptimizationManifest } from '../viewer/world-rules.ts'
import { identityMatrix, transformPoint } from '../world/geo.ts'
import { multiplyMat4 } from '../world/mat4.ts'
import type { ScanManifest } from '../world/types.ts'
import type { PlanThing } from './room-model.ts'

export type { RoomTiles } from '../viewer/room-view-model.ts'

/** A model bigger than this is not fetched for a plan: a room's is under 1 MB, one with LiDAR depth can be many. */
export const ROOM_PLAN_MAX_BYTES = 6_000_000

interface GlbNode {
  mesh?: number
  children?: number[]
  matrix?: number[]
  translation?: number[]
  rotation?: number[]
  scale?: number[]
  extras?: Record<string, unknown>
}

/**
 * The scan's feature points in its own frame, as x, y, z triples: the 3D view's Points layer. The LiDAR depth and the
 * layers the server makes (`extras.layer`) are left out, as there. With `placement` they come out where that puts the
 * scan, in the place's frame.
 */
export function modelPoints(bytes: Uint8Array, placement: readonly number[] | null = null): number[] {
  const glb = parseGlb(bytes)
  const nodes: GlbNode[] = glb.json.nodes ?? []
  const out: number[] = []
  const visit = (index: number, parent: readonly number[]): void => {
    const node = nodes[index]
    if (!node || node.extras?.['layer']) return
    const own = node.matrix ?? composeMat4(node.translation ?? [0, 0, 0], node.rotation ?? [0, 0, 0, 1], node.scale ?? [1, 1, 1])
    const m = multiplyMat4(parent, own)
    const primitives: Array<{ mode?: number, attributes: Record<string, number> }> = node.mesh === undefined ? [] : glb.json.meshes[node.mesh].primitives
    for (const primitive of primitives) {
      if (primitive.mode !== 0 || pointsLayerOf(node.extras) !== 'points') continue
      for (const [x, y, z] of readAccessor(glb, primitive.attributes['POSITION']!) as Array<[number, number, number]>) {
        out.push(m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, m[1]! * x + m[5]! * y + m[9]! * z + m[13]!, m[2]! * x + m[6]! * y + m[10]! * z + m[14]!)
      }
    }
    for (const child of node.children ?? []) visit(child, m)
  }
  for (const root of glb.json.scenes?.[glb.json.scene ?? 0]?.nodes ?? []) visit(root, placement ?? identityMatrix())
  return out
}

/**
 * Which of a scan's files to read its points from: the optimizer's copy, which keeps every point, or the scan's own until
 * there is one. Past {@link ROOM_PLAN_MAX_BYTES} it is the finest thinned copy under it. Those are the last choice: a
 * thinned cloud gives a stray dot as much say as the floor, so the room comes out bigger than it is.
 */
export function planFile(filename: string, manifest: OptimizationManifest | null): string | null {
  if (!manifest) return filename
  const { optimized, lods } = manifest.artifacts
  return [optimized, ...[...(lods ?? [])].reverse()].find((file) => file.bytes <= ROOM_PLAN_MAX_BYTES)?.filename ?? null
}

/** A room's floor as it was read, which can be stood square with others on one plan. */
export interface RoomFloor extends RoomTiles {
  /** The way its walls run. Null when nothing says. */
  square?: Squareness | null
  /** The same floor on a plan turned this far, in radians. */
  at?(turn: number): RoomTiles
}

/** The floors on one plan, turned together to stand square on the page (./room-outline.ts `squareTurn`). */
export function stoodSquare(floors: readonly RoomFloor[]): RoomTiles[] {
  const turn = squareTurn(floors.map((floor) => floor.square))
  return floors.map((floor) => (turn === 0 ? floor : floor.at?.(turn) ?? floor))
}

/** The most points a floor is read from. A whole home has millions and its plan needs no more than this. */
const FLOOR_POINTS_MAX = 200_000

/** A room's floor from its points (x, y, z triples), with what the phone measured of it. Null for a scan with no points. */
export function roomFloorOf(points: ArrayLike<number>, shape: RoomShape | null = null): RoomFloor | null {
  let kept = points
  const step = Math.ceil(points.length / 3 / FLOOR_POINTS_MAX)
  if (step > 1) {
    const thinned = new Float32Array(Math.ceil(points.length / 3 / step) * 3)
    for (let to = 0; to < thinned.length; to++) thinned[to] = points[Math.floor(to / 3) * step * 3 + (to % 3)]!
    kept = thinned
  }
  const tiles = squareTiles(kept, 0, shape)
  return tiles && {
    ...tiles,
    square: (shape && squareOfWalls(shape.walls)) ?? squareOfPoints(kept),
    at: (turn) => squareTiles(kept, turn, shape) ?? tiles,
  }
}

/** Smaller than this, in square metres, a measured object is a thing on a table and not furniture on the floor. */
const FURNITURE_MIN_M2 = 0.12

/** A floor plan file's walls, doors, windows and furniture, where `placement` puts the scan. Null for one that can't go over it. */
export function roomShapeOf(file: PlanFileData, placement: readonly number[] | null): RoomShape | null {
  if (file.frame !== 'scan' || (file.units !== 'm' && file.units !== 'm-estimated')) return null
  const spot = ({ u, v }: PlanPoint): PlanSpot => {
    const at = placement ? transformPoint(placement as number[], { x: u, y: file.floorY ?? 0, z: -v }) : { x: u, z: -v }
    return [at.x, at.z]
  }
  // RoomPlan measures one room. A walk through more has their floors too, and only the walk says how far those go.
  const measured = file.closed.length > 0 && file.closed.length === file.rooms.length && file.walls.length >= 3
  return {
    walls: file.walls.filter((_, i) => standsAsWall(file.wallHeights?.[i], file.floorY, file.ceilingY))
      .map(([a, b]) => [...spot(a), ...spot(b)] as const),
    openings: file.openings.map(({ a, b, kind }) => ({ kind, line: [...spot(a), ...spot(b)] as const })),
    floor: measured ? file.closed.map((loop) => loop.map(spot)) : null,
    furniture: file.footprints.filter((loop) => polygonArea(loop) >= FURNITURE_MIN_M2).map((loop) => loop.map(spot)),
    areaM2: measured && file.units === 'm' ? file.areaM2 : null,
  }
}

/** What the phone measured of the room, from the floor plan the server draws as a scan comes in. Null when it drew none. */
async function readShape(filename: string, request: (path: string) => Promise<Response>, placement: readonly number[] | null): Promise<RoomShape | null> {
  const scan = { filename } as ScanManifest
  const manifest = await readFloorPlanManifest(scan, request)
  if (manifest.state !== 'found' || manifest.value.status !== 'ok') return null
  const plan = await readArtifact<unknown>(floorPlanJsonUrl(scan, manifest.value.createdAt || 'ok'), request)
  const file = plan.state === 'found' ? readFloorPlanFile(plan.value) : null
  return file && roomShapeOf(file, placement)
}

/**
 * The floor a scan saw, or null when its model can't be read, is too big to fetch for this or has too few points. It is in
 * the scan's own frame, or in the place's with `placement`, where the scan stands there (Home's plan, ./home-plan.ts).
 */
export async function readRoomTiles(
  filename: string, request: (path: string) => Promise<Response>, placement: readonly number[] | null = null,
): Promise<RoomFloor | null> {
  try {
    const file = planFile(filename, await fetchOptimizationManifest(filename, request))
    if (!file) return null
    const response = await request(`/scans/${encodeURIComponent(file)}`)
    if (!response.ok) return null
    if (Number(response.headers.get('content-length') ?? 0) > ROOM_PLAN_MAX_BYTES) {
      await response.body?.cancel()
      return null
    }
    const points = modelPoints(new Uint8Array(await response.arrayBuffer()), placement)
    const shape = await readShape(filename, request, placement).catch(() => null)
    return roomFloorOf(points, shape)
  } catch {
    return null
  }
}

/** The room as the plan draws it: its floor with the things that stand on it. */
export function planRoom(name: string, tiles: RoomTiles, things: readonly PlanThing[]): FootprintRoom {
  return {
    name,
    cols: tiles.cols,
    rows: tiles.rows,
    tiles: tiles.tiles,
    ...mapOf(tiles),
    things: things
      .map((thing) => ({
        id: thing.id,
        name: thingTitle(thing.label),
        ...onTiles(tiles, thing.x, thing.z),
        size: thing.size,
        ...(thing.confidence === null ? {} : { confidence: thing.confidence }),
        unsure: thing.unsure,
      }))
      .filter((thing) => thing.x >= 0 && thing.y >= 0 && thing.x <= tiles.cols && thing.y <= tiles.rows),
  }
}
