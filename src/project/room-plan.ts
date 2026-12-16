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
import { onTiles, tilesFromPoints, type RoomTiles } from '../viewer/room-view-model.ts'
import { fetchOptimizationManifest, type OptimizationManifest } from '../viewer/world-rules.ts'
import { identityMatrix } from '../world/geo.ts'
import { multiplyMat4 } from '../world/mat4.ts'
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

/**
 * The floor a scan saw, or null when its model can't be read, is too big to fetch for this or has too few points. It is in
 * the scan's own frame, or in the place's with `placement`, where the scan stands there (Home's plan, ./home-plan.ts).
 */
export async function readRoomTiles(
  filename: string, request: (path: string) => Promise<Response>, placement: readonly number[] | null = null,
): Promise<RoomTiles | null> {
  try {
    const file = planFile(filename, await fetchOptimizationManifest(filename, request))
    if (!file) return null
    const response = await request(`/scans/${encodeURIComponent(file)}`)
    if (!response.ok) return null
    if (Number(response.headers.get('content-length') ?? 0) > ROOM_PLAN_MAX_BYTES) {
      await response.body?.cancel()
      return null
    }
    return tilesFromPoints(modelPoints(new Uint8Array(await response.arrayBuffer()), placement))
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
