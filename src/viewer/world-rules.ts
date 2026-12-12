/**
 * The rules the desktop world editor (./viewer.ts) and the headset editor (./xr-world.ts) share (F-41, FN-083).
 *
 * Each editor used to keep its own copy of three of them: which world a page opens, how a scan is placed in the
 * scene, and which GLB is a scan's. A copy that drifts opens a different world, puts a scan somewhere else, or
 * loads a different file in one editor than in the other, so each rule lives here once and both import it, as they
 * do how a moved object is stood where it was put.
 *
 * Every request goes through a URL builder the caller passes, so the access token rides on it the way the caller's
 * other requests carry it (src/shared/access-token.ts).
 */
import * as THREE from 'three'

/**
 * The world a page opens: `?world=` if given, else the Place's own world for `?project=`, else `default`.
 *
 * `?project=` has to pick the world, not just filter within one. The `default` world carries projectId null, and a
 * scan captured with a Place selected is never in it, so landing on `default` and filtering would always show
 * nothing. A Place's world slug is `project-<projectId>` (`GET /projects/:id/world`).
 */
export function worldSlugFrom(search: string): string {
  const query = new URLSearchParams(search)
  const project = query.get('project')
  return query.get('world') || (project ? `project-${project}` : 'default')
}

/**
 * The Place holding the newest scan (`GET /project-locations`), or null when none has one. The desktop editor opens
 * there when its link names no world, which is how the Mac app starts: without it, a walk filed under a Place, or
 * under "Unassigned" as the scanner files it, was not in the `default` world the editor landed on.
 */
export function newestPlace(places: ReadonlyArray<{ projectId: string; scanCount: number; capturedAt: string | null }>): string | null {
  let best: string | null = null
  let bestAt = -Infinity
  for (const place of places) {
    const at = place.scanCount > 0 && place.capturedAt ? Date.parse(place.capturedAt) : NaN
    if (at > bestAt) {
      best = place.projectId
      bestAt = at
    }
  }
  return best
}

/**
 * Which of the two worlds that hold "Unassigned" scans an editor should read: the Unassigned Place's own, where the
 * scanner files them (`projectId: 'proj-default'`), or `default`, which holds those uploaded with no Place at all.
 * The one with the newer scan; the Place's own on a tie.
 */
export function unassignedWorldWithNewestScan(
  placeScans: ReadonlyArray<{ capturedAt?: string | null }>,
  looseScans: ReadonlyArray<{ capturedAt?: string | null }>,
): 'project-proj-default' | 'default' {
  const newest = (scans: ReadonlyArray<{ capturedAt?: string | null }>): number =>
    scans.reduce((at, scan) => Math.max(at, Date.parse(scan.capturedAt ?? '') || 0), scans.length ? 0 : -1)
  return newest(placeScans) >= newest(looseScans) ? 'project-proj-default' : 'default'
}

/**
 * Translates `node` so that `anchor`, a point of it in the scene's frame (the Place frame), lands on `place`: where a
 * person put the object (resolveEdits, src/shared/thing_tags.ts). Its parents' world matrices must be current.
 */
export function standAt(node: THREE.Object3D, anchor: THREE.Vector3, place: { x: number; y: number; z: number }): void {
  const parent = node.parent
  if (!parent) return
  const to = parent.worldToLocal(new THREE.Vector3(place.x, place.y, place.z))
  node.position.add(to.sub(parent.worldToLocal(anchor.clone())))
  node.updateWorldMatrix(false, true)
}

/**
 * Place a scan root by its `localToWorld`: a column-major 4x4, written into the object's position, rotation and
 * scale. Anything that is not 16 numbers leaves the object where it is.
 */
export function applyLocalToWorld(obj: THREE.Object3D, localToWorld: readonly number[] | null | undefined): void {
  if (!localToWorld || localToWorld.length !== 16) return
  new THREE.Matrix4().fromArray(localToWorld as number[]).decompose(obj.position, obj.quaternion, obj.scale)
  obj.updateMatrixWorld(true)
}

/** The optimization manifest the server's optimize-scan job writes beside a scan (`GET /scans/:filename/manifest`). */
export interface OptimizationManifest {
  artifacts: {
    optimized: { filename: string; bytes: number; draco: boolean; quantized: boolean }
    /** Coarsest first: lods[0] is the instant preview. */
    lods: Array<{ filename: string; bytes: number; points: number; voxelM: number }>
  }
}

/** The served path of a scan's optimization manifest. */
export function optimizationManifestPath(filename: string): string {
  return `/scans/${encodeURIComponent(filename)}/manifest`
}

/**
 * A scan's optimization manifest, or null when there is none to use: no manifest, an unreadable one, or one with
 * no optimized artifact. `request` fetches a served path (the caller's, so it carries the caller's token).
 */
export async function fetchOptimizationManifest(
  filename: string,
  request: (path: string) => Promise<Response>,
): Promise<OptimizationManifest | null> {
  try {
    const response = await request(optimizationManifestPath(filename))
    if (!response.ok) return null
    const manifest = await response.json() as Partial<OptimizationManifest> | null
    return manifest?.artifacts?.optimized ? manifest as OptimizationManifest : null
  } catch {
    return null
  }
}

/** The GLB a scan is shown with: its optimized artifact when the manifest has one, else the scan's own GLB. */
export function fullScanGlbPath(scan: { glbUrl: string }, manifest: OptimizationManifest | null): string {
  const optimized = manifest?.artifacts.optimized
  return optimized ? `/scans/${encodeURIComponent(optimized.filename)}` : scan.glbUrl
}

/** The coarsest level of detail, shown while the full GLB loads, or null when the manifest has none. */
export function previewScanGlb(manifest: OptimizationManifest | null): { path: string; bytes: number } | null {
  const preview = manifest?.artifacts.lods?.[0]
  return preview ? { path: `/scans/${encodeURIComponent(preview.filename)}`, bytes: preview.bytes } : null
}
