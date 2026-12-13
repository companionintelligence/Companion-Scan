/**
 * A scan's pose on Earth, registered onto the server's app: `GET` and `PUT /worlds/:slug/scans/:scanId/geo-pose` (TAM-8: the
 * editor's map placement editor reads and saves through these).
 *
 * Node-API-free like the rest of server/world/ (ADR 0004): the world store, its lock and the world gate are server/main.ts's and
 * are handed in, so a test drives the routes on a Hono app of its own with a world held in memory.
 *
 *  - `GET` answers where the scan is on Earth (`scanEarthPose`, src/world/scan-geo.ts) and what that is read from: the scene's
 *    frame (the world's origin, its height and whether the Place's georeference registers it), the anchor that holds the scan if
 *    a person put it on the map, the scan's placement now, and the revision a save names. A scan with no position on Earth still
 *    answers 200, with the reason, so the editor can say why and offer the map.
 *  - `PUT` saves a pose on Earth for the scan, `{ expectedRevision, anchor }`, the way `PUT /projects/:id/georeference` saves a
 *    Place's (server/world/georef_write.ts): only when `expectedRevision` is the scan's revision now (the count of its placement
 *    records in the patch log, `scanPlacementRevision`), else 409 `{ current }` and nothing changes. The server solves the matrix
 *    from the anchor under the world's origin (`placementFromEarthAnchor`), checks it as every placement is checked
 *    (`checkPlacementMatrix`), and records it as an ordinary scope-'scan' patch that also carries the anchor
 *    (`EditPatch.geoAnchor`), so every reader that replays the log lands on the same placement, an undo takes it back as any move,
 *    and a later change of the Place's georeference places the scan again from the anchor (`applyPlaceGeoreference`,
 *    ./world_origin.ts). Saving the anchor the scan already holds is not a conflict whatever revision it names: a retry after a
 *    reply that never arrived is the same save.
 *  - A scan whose deletion has been asked for is not found by either route, also while its deletion waits for a job (C-01,
 *    server/scan_job_guard.ts): GET /worlds/:slug no longer lists it, so nothing of it is served or written here either.
 *  - A stored save is handed to `announcePatch` once, after the write (tests/unit/server/scan_geo_routes.test.ts), to tell every
 *    open editor of the world, as the patches route tells them of a move, so an editor that still shows the old placement reads
 *    the world again before it drags the scan back (TAM-7). server/main.ts gives it one from the W4 integration round, with
 *    tag-crud's event; this tree has none. The patch is built whole before it is stored, so the world's patch revision
 *    (tag-crud's `stampPatchRevision`) can be put on it just before the push.
 *
 * The answers of the PUT:
 *
 *     200 { ok, patch, ...reply }      saved, and `reply.revision` went up by one
 *     200 { ok, unchanged, ...reply }  the scan is already held by exactly this anchor: nothing changed
 *     400 { error, errors? }           the body is not a save, or the anchor is not one (`validateScanEarthAnchor`)
 *     404 { error }                    no such world, or no such scan in it
 *     409 { error, current }           the scan was moved since it was read: here is where it is now
 *     413 { error }                    the body is over the cap
 *     422 { error, reason }            the world cannot place a scan on Earth (a mirrored world, no origin), the anchor is
 *                                      farther from the origin than a scan may be, its height is not one the Place floor's
 *                                      can be compared with ('height-datum': the floor has no height, or one in another
 *                                      datum), or the placement it makes is not one
 */
import type { Context, Hono } from 'hono'
import { isFrameRevision } from '../../src/world/spatial-frame.ts'
import { checkPlacementMatrix, placementTransform } from '../../src/world/scan-placement.ts'
import { sameMatrix } from '../../src/world/scan-hand-placement.ts'
import { placeGeorefVersion } from '../../src/world/georef.ts'
import { stampPatchRevision } from '../../src/world/patch-revision.ts'
import {
  anchorHeightProblem,
  liveEarthAnchor,
  placementFromEarthAnchor,
  sceneDistanceM,
  sceneEarthFrame,
  scanEarthPose,
  scanPlacementRevision,
  validateScanEarthAnchor,
  type ScanGeoPoseReply,
  type SceneEarthFrame,
} from '../../src/world/scan-geo.ts'
import type { EditPatch, ScanEarthAnchor, ScanManifest, WorldProject } from '../../src/world/types.ts'

export interface ScanGeoRouteDeps {
  /** The world as a read sees it (refreshed), or null when there is none. */
  findWorld: (slug: string) => Promise<WorldProject | null>
  /**
   * The world gate (`worldAccess`, server/main.ts) for a route that accepts `role`: the refusal to send, or null, and the id of
   * the caller to record on a patch.
   */
  access: (c: Context, world: WorldProject, role: 'viewer' | 'editor') => Promise<{ denied: Response | null; actorId: string }>
  /** Reads, changes and writes one world under its lock (`updateWorld`, server/main.ts, with `create: false`). */
  updateWorld: <T>(slug: string, mutate: (world: WorldProject) => T) => Promise<{ world: WorldProject; value: T }>
  /** Reads a request body as text, or null when it is longer than `maxBytes`. */
  readTextCapped: (request: Request, maxBytes: number) => Promise<string | null>
  maxBodyBytes: number
  /** The farthest a scan's origin may be put from the world's origin, metres (`WORLD_SCAN_MAX_RADIUS_M`). */
  maxRadiusM: number
  /** An ISO time for the patch: the clock when absent. */
  now?: () => string
  /** A new patch id: the patches route's form when absent. */
  newPatchId?: () => string
  /**
   * Whether the scan with this file name is being deleted (`scanIsBeingDeleted`, server/scan_job_guard.ts, C-01). Such a scan is
   * answered as not found. None is when absent.
   */
  scanIsBeingDeleted?: (filename: string) => boolean
  /**
   * Tells every open editor of the world that a patch was stored in it, once the world is written (tag-crud's `announcePatch`
   * in server/main.ts from the W4 integration round, TAM-7: the WORLD_PATCHED event). Called once for each save that stored a
   * patch; never for a save that changed nothing, was refused or lost a conflict.
   */
  announcePatch?: (world: WorldProject, patch: EditPatch) => void
}

/** What both routes answer about one scan: defined beside the maths, for the editor that reads it too. */
export type { ScanGeoPoseReply }

/** The scan a route names, by id or file name, unless its deletion has been asked for: then it is not there (C-01). */
function findScan(world: WorldProject, scanId: string, beingDeleted: (filename: string) => boolean): ScanManifest | undefined {
  const scan = world.scans.find((row) => row.scanId === scanId || row.filename === scanId)
  return scan && !beingDeleted(scan.filename) ? scan : undefined
}

export function scanGeoPoseReply(world: WorldProject, scan: ScanManifest, maxRadiusM: number): ScanGeoPoseReply {
  const framed = sceneEarthFrame(world)
  const read = scanEarthPose(world, scan)
  return {
    scanId: scan.scanId,
    filename: scan.filename,
    name: scan.name,
    revision: scanPlacementRevision(world.editPatches ?? [], scan),
    frame: framed.ok
      ? {
        origin: framed.frame.origin,
        originHeight: framed.frame.originHeight,
        registered: framed.frame.georeference !== null,
        georefVersion: placeGeorefVersion(world),
      }
      : null,
    frameProblem: framed.ok ? null : { reason: framed.reason, message: framed.message },
    pose: read.ok ? read.pose : null,
    poseProblem: read.ok ? null : { reason: read.reason, message: read.message },
    anchor: read.anchor,
    anchorHeld: read.anchorHeld,
    placement: [...scan.localToWorld],
    calibratedPlacement: scan.calibratedLocalToWorld ? [...scan.calibratedLocalToWorld] : null,
    maxRadiusM,
  }
}

/** Two anchors that say the same thing, field by field. */
function sameAnchor(a: ScanEarthAnchor, b: ScanEarthAnchor): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

type SaveOutcome =
  | { kind: 'saved'; patch: EditPatch; reply: ScanGeoPoseReply }
  | { kind: 'unchanged'; reply: ScanGeoPoseReply }
  | { kind: 'refused'; status: 404 | 422; body: { error: string; reason?: string } }
  | { kind: 'conflict'; current: ScanGeoPoseReply }

function solveIn(frame: SceneEarthFrame, scan: ScanManifest, anchor: ScanEarthAnchor, maxRadiusM: number):
  { ok: true; matrix: number[] } | { ok: false; reason: string; error: string } {
  const matrix = placementFromEarthAnchor(frame, scan.localToWorld, anchor)
  if (!matrix) return { ok: false, reason: 'no-heading', error: 'This scan points straight up or down, so it has no heading to turn.' }
  const distance = sceneDistanceM({ x: matrix[12]!, y: matrix[13]!, z: matrix[14]! })
  if (distance > maxRadiusM) {
    return {
      ok: false,
      reason: 'too-far',
      error: `That is ${Math.round(distance)} m from the Place's origin. A scan can be placed up to ${Math.round(maxRadiusM)} m from it.`,
    }
  }
  const check = checkPlacementMatrix(matrix)
  if (!check.ok) return { ok: false, reason: 'bad-placement', error: check.message }
  return { ok: true, matrix }
}

export function registerScanGeoRoutes(app: Hono, deps: ScanGeoRouteDeps): void {
  const now = deps.now ?? (() => new Date().toISOString())
  const newPatchId = deps.newPatchId ?? (() => `patch-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`)
  const beingDeleted = deps.scanIsBeingDeleted ?? (() => false)

  app.get('/worlds/:slug/scans/:scanId/geo-pose', async (c) => {
    const world = await deps.findWorld(c.req.param('slug'))
    if (!world) return c.json({ error: 'World not found' }, 404)
    const { denied } = await deps.access(c, world, 'viewer')
    if (denied) return denied
    const scan = findScan(world, c.req.param('scanId'), beingDeleted)
    if (!scan) return c.json({ error: 'Scan not found in this Place.' }, 404)
    return c.json(scanGeoPoseReply(world, scan, deps.maxRadiusM))
  })

  app.put('/worlds/:slug/scans/:scanId/geo-pose', async (c) => {
    const slug = c.req.param('slug')
    const scanId = c.req.param('scanId')
    const authWorld = await deps.findWorld(slug)
    if (!authWorld) return c.json({ error: 'World not found' }, 404)
    const { denied, actorId } = await deps.access(c, authWorld, 'editor')
    if (denied) return denied
    const raw = await deps.readTextCapped(c.req.raw, deps.maxBodyBytes)
    if (raw === null) return c.json({ error: `The request is over ${deps.maxBodyBytes} bytes.` }, 413)
    let body: unknown = null
    try {
      body = JSON.parse(raw)
    } catch { /* answered below */ }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return c.json({ error: 'Body must be a JSON object' }, 400)
    const request = body as Record<string, unknown>
    if (!isFrameRevision(request['expectedRevision'])) return c.json({ error: 'expectedRevision must be a whole number, 0 or more' }, 400)
    const checked = validateScanEarthAnchor(request['anchor'])
    if (!checked.ok) return c.json({ error: checked.errors[0], errors: checked.errors }, 400)
    const anchor = checked.anchor

    let outcome: SaveOutcome
    let written: WorldProject
    try {
      ({ world: written, value: outcome } = await deps.updateWorld<SaveOutcome>(slug, (world) => {
        // Asked under the lock, so a deletion asked for while this save waited for it gets no placement written.
        const scan = findScan(world, scanId, beingDeleted)
        if (!scan) return { kind: 'refused', status: 404, body: { error: 'Scan not found in this Place.' } }
        const framed = sceneEarthFrame(world)
        if (!framed.ok) return { kind: 'refused', status: 422, body: { error: framed.message, reason: framed.reason } }
        const held = liveEarthAnchor(world.editPatches, scan)
        if (held && sameAnchor(held.anchor, anchor) && sameMatrix(held.patch.transform?.matrix, scan.localToWorld)) {
          return { kind: 'unchanged', reply: scanGeoPoseReply(world, scan, deps.maxRadiusM) }
        }
        const revision = scanPlacementRevision(world.editPatches, scan)
        if (request['expectedRevision'] !== revision) return { kind: 'conflict', current: scanGeoPoseReply(world, scan, deps.maxRadiusM) }
        // A height the scene cannot use would be stored and exported as the scan's while the scan stayed where it was.
        const heightProblem = anchorHeightProblem(framed.frame, anchor.height)
        if (heightProblem) return { kind: 'refused', status: 422, body: { error: heightProblem, reason: 'height-datum' } }
        const solved = solveIn(framed.frame, scan, anchor, deps.maxRadiusM)
        if (!solved.ok) return { kind: 'refused', status: 422, body: { error: solved.error, reason: solved.reason } }
        const patch: EditPatch = {
          patchId: newPatchId(),
          worldId: world.worldId,
          scanId: scan.scanId,
          targetId: scan.filename,
          scope: 'scan',
          transform: placementTransform(solved.matrix),
          actorId,
          geoAnchor: anchor,
          createdAt: now(),
        }
        // The world's next patch revision, as every stored patch carries one (TAM-7): a drag made on a view from before this
        // save is then refused.
        stampPatchRevision(world, patch)
        world.editPatches.push(patch)
        // What the patches route's applyPatchToWorld does with a scan patch, and the scan is no longer an older registration's.
        scan.localToWorld = solved.matrix
        delete scan.placementStale
        return { kind: 'saved', patch, reply: scanGeoPoseReply(world, scan, deps.maxRadiusM) }
      }))
    } catch (error) {
      // The world went away between the gate and the lock (`updateWorld` with `create: false`).
      if (error instanceof Error && error.name === 'WorldNotFoundError') return c.json({ error: 'World not found' }, 404)
      throw error
    }
    switch (outcome.kind) {
      case 'saved':
        // After the write, as the patches route announces: an editor that reads the world on this event finds the patch.
        deps.announcePatch?.(written, outcome.patch)
        return c.json({ ok: true, patch: outcome.patch, ...outcome.reply })
      case 'unchanged':
        return c.json({ ok: true, unchanged: true, ...outcome.reply })
      case 'conflict':
        return c.json({ error: 'This scan was moved since you opened it. Its placement now is shown.', current: outcome.current }, 409)
      case 'refused':
        return c.json(outcome.body, outcome.status)
    }
  })
}
