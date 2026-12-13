/**
 * The files of a scan, served under the Place that lists it: `GET /worlds/:slug/scans/:filename` (the scan's GLB, the
 * optimizer's copies of it, its layers and the files beside it that the editor reads), `.../:filename/manifest`,
 * `.../:filename/layers` and `.../:folder/:frame` (a person's 4D sequence).
 *
 * `/scans/<file>` serves the same files and asks for a Companion session once sign-in is on. A person who opened the Place
 * by a share link holds a world token and no session, so these routes are where the editors read them (src/shared/place-scan-files.ts
 * has the names and the editors' rule). The access is the Place's: a viewer's token or better, or a signed-in account, as for
 * the Place's other reads. Only a scan the Place lists and files under its own Place is served, with the files made from it; a
 * scan whose deletion has been asked for is not served; and a name that holds a path, or that no listed scan accounts for, is
 * answered as a scan that is not there.
 *
 * Node-API-free (ADR 0004): server/main.ts hands in the world store, the gate and the handlers that read the files, which the
 * `/scans` routes use too, so a file is the same bytes by either.
 */
import type { Context, Hono } from 'hono'
import type { WorldProject } from '../../src/world/types.ts'
import { PLACE_SEQUENCE_FRAME_RE, placeScanFileOwner, placeSequenceOwner } from '../../src/shared/place-scan-files.ts'

export interface PlaceScanFileDeps {
  findWorld: (slug: string) => Promise<WorldProject | null>
  /** The body of the answer for a world that is not there. */
  worldNotFound: unknown
  /** The world gate for a route a viewer may use: the refusal to send, or null. */
  viewerDenial: (c: Context, world: WorldProject) => Promise<Response | null>
  /** `raw` as a plain file name, or null when it holds a path, a leading dot or a control character. */
  safeName: (raw: string) => string | null
  /** Whether the scan with this file name is filed under the world's own Place (for a world that is no Place's, under none). */
  filedUnderPlace: (world: WorldProject, scanFile: string) => Promise<boolean>
  /** Whether the scan with this file name is being deleted (`scanIsBeingDeleted`, server/scan_job_guard.ts, C-01). */
  scanIsBeingDeleted: (scanFile: string) => boolean
  /** One GLB of the scans folder, or null when it is not there. */
  glb: (name: string, origin: string | undefined) => Promise<Response | null>
  /** One of the files beside a scan that `/scans/<file>` serves by suffix (the splat's forms, the manifests, the floor plan). */
  artifact: (c: Context, name: string) => Promise<Response>
  /** The optimizer's manifest of a scan's GLB. */
  optimizationManifest: (c: Context, scanFile: string) => Promise<Response>
  /** The list of a scan's layers. */
  layers: (c: Context, scanFile: string) => Promise<Response>
  /** One frame of the 4D sequence in `folder` (`<base>.4d`). */
  sequenceFrame: (c: Context, folder: string, frame: string) => Promise<Response>
}

const SCAN_NOT_FOUND = { error: 'Scan not found' }

export function registerPlaceScanFileRoutes(app: Hono, deps: PlaceScanFileDeps): void {
  /**
   * The gate every route here passes, then `find`: the scan's file name that the Place serves for it, or the answer to send.
   * Nothing is read from the scans folder before the access is checked, and nothing is served for a scan that is being deleted
   * or is not this Place's.
   */
  async function served(
    c: Context,
    find: (scanFiles: ReadonlySet<string>) => string | null,
  ): Promise<{ world: WorldProject; scanFile: string } | { answer: Response }> {
    const world = await deps.findWorld(c.req.param('slug') ?? '')
    if (!world) return { answer: c.json(deps.worldNotFound, 404) }
    const denied = await deps.viewerDenial(c, world)
    if (denied) return { answer: denied }
    const scanFile = find(new Set(world.scans.map((scan) => scan.filename)))
    if (!scanFile || deps.scanIsBeingDeleted(scanFile) || !(await deps.filedUnderPlace(world, scanFile))) {
      return { answer: c.json(SCAN_NOT_FOUND, 404) }
    }
    return { world, scanFile }
  }

  /** A name of the URL as a file name the Place may serve, or null. */
  const nameOf = (c: Context, param: string): string | null => deps.safeName(c.req.param(param) ?? '')

  app.get('/worlds/:slug/scans/:filename', async (c) => {
    const name = nameOf(c, 'filename')
    const found = await served(c, (scanFiles) => (name ? placeScanFileOwner(name, scanFiles) : null))
    if ('answer' in found) return found.answer
    if (!name) return c.json(SCAN_NOT_FOUND, 404)
    if (name.endsWith('.glb')) return await deps.glb(name, c.req.header('origin')) ?? c.json(SCAN_NOT_FOUND, 404)
    return await deps.artifact(c, name)
  })

  // A scan's own GLB only: the manifest and the layer list are of a scan, not of a file made from one.
  for (const [part, read] of [['manifest', deps.optimizationManifest], ['layers', deps.layers]] as const) {
    app.get(`/worlds/:slug/scans/:filename/${part}`, async (c) => {
      const name = nameOf(c, 'filename')
      const found = await served(c, (scanFiles) => (name && name.endsWith('.glb') && scanFiles.has(name) ? name : null))
      if ('answer' in found) return found.answer
      return await read(c, found.scanFile)
    })
  }

  // After the two above, and passing on a name that is not a sequence's, so the placement and details routes of a scan
  // (`:scanId/geo-pose`, `:scanId/details`) are reached as they were.
  app.get('/worlds/:slug/scans/:folder/:frame', async (c, next) => {
    const folder = nameOf(c, 'folder')
    const frame = nameOf(c, 'frame')
    if (!folder || !frame || !PLACE_SEQUENCE_FRAME_RE.test(frame)) return next()
    const found = await served(c, (scanFiles) => placeSequenceOwner(folder, scanFiles))
    if ('answer' in found) return found.answer
    return await deps.sequenceFrame(c, folder, frame)
  })
}
