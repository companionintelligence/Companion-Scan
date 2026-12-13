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

/**
 * How this page may read scans, as it has found out. Once sign-in is on, `/scans/*` asks for a Companion session, so
 * someone who opened a view, comment or edit link was refused there and saw no 3D (EA-02), though the link's token may
 * read each scan's GLB through the Place's own route (server/main.ts, GET /worlds/:slug/scans/:filename).
 */
export interface ScanAccess {
  /** The loaded world's share slug. */
  worldSlug: string
  /** The page was opened with a world token (`?token=`). */
  linkToken: boolean
  /** A `/scans/…` request of this page answered 401: it has no session, and the server asks for one. */
  scansRefused: boolean
}

/** True when this page reads scans through the Place: it holds a link's token and `/scans/*` has refused it. */
export function readsScansThroughWorld(access: ScanAccess): boolean {
  return access.linkToken && access.scansRefused
}

/**
 * A scan's own GLB through the Place that lists it. That route serves the scan's GLB only: not the optimized copy, its
 * previews, splats or plans, which stay behind the session.
 */
export function worldScanGlbPath(worldSlug: string, filename: string): string {
  return `/worlds/${encodeURIComponent(worldSlug)}/scans/${encodeURIComponent(filename)}`
}

/** The GLB to show at full quality: through the Place for a link holder with no session, else {@link fullScanGlbPath}. */
export function scanGlbPath(
  scan: { filename: string; glbUrl: string },
  manifest: OptimizationManifest | null,
  access: ScanAccess,
): string {
  return readsScansThroughWorld(access) ? worldScanGlbPath(access.worldSlug, scan.filename) : fullScanGlbPath(scan, manifest)
}

/**
 * What an editor needs before it loads a scan's GLB: the optimization manifest, whether /scans refused this page, and
 * where the GLB is read from. Both editors load a scan through this, so a refusal is noted and acted on in one place.
 *
 * `request` fetches a served path (the caller's, so it carries the caller's token). `access` is what the page knows of
 * itself, asked after the reply, so a refusal another scan met in the meantime counts for this one too. The answer's
 * `scansRefused` is that one or this scan's own, for the page to remember.
 */
export async function readScanSource(
  scan: { filename: string; glbUrl: string },
  request: (path: string) => Promise<Response>,
  access: () => ScanAccess,
): Promise<{ manifest: OptimizationManifest | null; scansRefused: boolean; readonly glbPath: string }> {
  let refused = false
  const manifest = await fetchOptimizationManifest(scan.filename, async (path) => {
    const response = await request(path)
    if (response.status === 401) refused = true
    return response
  })
  return {
    manifest,
    scansRefused: access().scansRefused || refused,
    // Read when the file is asked for, which in the desktop editor is after the preview has loaded.
    get glbPath() {
      const now = access()
      return scanGlbPath(scan, manifest, { ...now, scansRefused: now.scansRefused || refused })
    },
  }
}

/** A loader's error as words. Three's Draco worker fails with its own message object rather than an Error. */
export function errorWords(error: unknown): string {
  if (error instanceof Error) return error.message
  const inner = (error as { error?: unknown } | null | undefined)?.error
  return typeof inner === 'string' ? inner : String(error)
}

/** A loader's words for a file the server does not have. Only the status counts: a file's name may hold "404" too. */
export function isMissingFile(message: string): boolean {
  return /responded with 404\b/.test(message)
}

/**
 * An error's words with any address taken out. An address may hold brackets and apostrophes, so it runs to the next space
 * or double quote.
 */
function withoutAddresses(message: string): string {
  return message
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"]+/gi, '(address)')
    .replace(/(^|[\s"'(=:])\/[^\s"]+/g, '$1(address)')
    .replace(/\btoken=[^\s"&]+/gi, 'token=…')
}

/**
 * What a failed scan load says. The loader's own message names the whole address, so none is repeated here.
 * The connection is blamed only when no answer came; a file that arrived and could not be read says why.
 */
export function scanLoadFailureText(message: string): string {
  const status = /responded with (\d{3})/.exec(message)?.[1]
  if (status === '401') return 'Sign in to open this scan.'
  if (status === '403') return 'This link is not allowed to open this scan.'
  if (status) return `This scan could not be loaded (the server answered ${status}).`
  // No answer, or one cut off part way, in Chrome's, Safari's and Firefox's words.
  if (/failed to fetch|load failed|network ?error/i.test(message)) return 'This scan could not be loaded. Check the connection, then reload.'
  return `This scan could not be opened: ${withoutAddresses(message)}`
}

/**
 * What a failed splat load says. SparkJS quotes the whole address it asked for, and that address can carry the access
 * key or a signature, so only the server's status is shown, or the words with any address taken out. `what` names the
 * splat: the scan's trained one, or one a person added by its address.
 */
export function splatLoadFailureText(message: string, what = 'trained splat'): string {
  const status = /^Failed to fetch ".*": (\d{3})\b/s.exec(message)?.[1]
  if (status) return `Failed to load ${what}: the server answered ${status}.`
  return `Failed to load ${what}: ${withoutAddresses(message)}`
}

/** The coarsest level of detail, shown while the full GLB loads, or null when the manifest has none. */
export function previewScanGlb(manifest: OptimizationManifest | null): { path: string; bytes: number } | null {
  const preview = manifest?.artifacts.lods?.[0]
  return preview ? { path: `/scans/${encodeURIComponent(preview.filename)}`, bytes: preview.bytes } : null
}
