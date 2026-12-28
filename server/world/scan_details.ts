/**
 * A scan's name and notes (TAM-9): `GET` and `PUT /worlds/:slug/scans/:scanId/details`, and the fold that puts them on the row.
 *
 * A scan was named once, from its upload (`scanName` in the sidecar, or the file name), and nothing could change it: the editor's
 * rename of a scan root was switched off and the server had no route. Now a person can give it a name and notes, as a scope-'scan'
 * patch with no matrix that carries them (`EditPatch.scanDetails`). The patch log is the record, as it is for a placement:
 *
 *  - the row's `name` and `notes` are the details patches folded in log order (`foldScanDetails`), put back on every read
 *    (`settleScanDetails`, called from `refreshWorldScans`), so a row built again from the sidecar takes them, and
 *  - a patch with no matrix travels with the scan when it changes Places (server/world/scan_carry.ts carries every patch that does
 *    not move the scan by a matrix), so the name and notes go with it.
 *
 * A save names the revision it read, the count of the scan's details patches (`scanDetailsRevision`), and one that names another
 * is refused with 409 and what the scan holds now, as the georeference write is (server/world/georef_write.ts). Saving what the
 * scan already holds is not a conflict: a retry is the same save. A first name is the exception. A scan the phone sent into a
 * room is stored under the room's name, which is not its own until a person saves it (ownScanName, src/world/scan-name.ts), so
 * a name saved for a scan with none saved yet is stored even when it reads as the one the scan holds. Undo of that first name
 * sends the name the scan had before with `own: false`: the patch says the name is not one a person gave, so the scan has
 * none saved again (nameSaved), and the reply's `own` says whether it has.
 *
 * A scan whose deletion has been asked for is not found here, as GET /worlds/:slug no longer lists it (C-01,
 * server/scan_job_guard.ts). A stored save takes the world's next patch revision (`stampPatchRevision`) and is handed to
 * `announcePatch` once, after the write, to tell every open editor of the world (TAM-7; tests/unit/server/scan_details.test.ts).
 *
 * Node-API-free (ADR 0004): server/main.ts hands in the world store, its lock and the gate.
 */
import type { Context, Hono } from 'hono'
import { stampPatchRevision } from '../../src/world/patch-revision.ts'
import { nameSaved } from '../../src/world/scan-name.ts'
import { isFrameRevision } from '../../src/world/spatial-frame.ts'
import type { EditPatch, ScanManifest, WorldProject } from '../../src/world/types.ts'

/** The longest name a scan takes, characters: a list row shows about a third of it. */
export const SCAN_NAME_MAX_LENGTH = 120
/** The longest notes a scan takes, characters: a few paragraphs. The world file holds them, and every read parses it. */
export const SCAN_NOTES_MAX_LENGTH = 4000

/** Control characters, which no name may hold (a line break in a list row) and notes may hold only as line breaks and tabs. */
const NAME_CONTROL = /[\u0000-\u001f\u007f]/
const NOTES_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/

export interface ScanDetails {
  name: string
  notes: string | null
}

type ScanKey = Pick<ScanManifest, 'scanId' | 'filename'>

function namesScan(patch: EditPatch, scan: ScanKey): boolean {
  return patch.scanId === scan.scanId || patch.targetId === scan.filename
}

/** A patch the details route wrote: scope 'scan', no matrix, and a `scanDetails` object. */
export function isScanDetailsPatch(patch: EditPatch): boolean {
  return !!patch && typeof patch === 'object' && patch.scope === 'scan' && !Array.isArray(patch.transform?.matrix)
    && !!patch.scanDetails && typeof patch.scanDetails === 'object'
}

/** How many details patches the log holds for a scan: the revision a save names. */
export function scanDetailsRevision(patches: readonly EditPatch[], scan: ScanKey): number {
  return patches.filter((patch) => isScanDetailsPatch(patch) && namesScan(patch, scan)).length
}

/**
 * A scan's details patches folded in log order over what the row holds: a field a patch leaves out is not changed, a null or empty
 * `notes` clears them. A value of the wrong kind (a world file edited by hand) is skipped, never stored on the row.
 */
export function foldScanDetails(patches: readonly EditPatch[], scan: ScanKey & Pick<ScanManifest, 'name' | 'notes'>): ScanDetails {
  let name = scan.name
  let notes: string | null = typeof scan.notes === 'string' && scan.notes.length > 0 ? scan.notes : null
  for (const patch of patches) {
    if (!isScanDetailsPatch(patch) || !namesScan(patch, scan)) continue
    const details = patch.scanDetails!
    if (typeof details.name === 'string' && details.name.length > 0) name = details.name
    if (details.notes === null || details.notes === '') notes = null
    else if (typeof details.notes === 'string') notes = details.notes
  }
  return { name, notes }
}

/**
 * Puts the folded details on every row whose details patches say something other than the row holds. Rows with no details patch
 * are left alone: their name is the upload's. Returns whether a row changed, so the caller saves the world.
 */
export function settleScanDetails(world: Pick<WorldProject, 'scans' | 'editPatches'>): boolean {
  const patches = world.editPatches ?? []
  if (!patches.some(isScanDetailsPatch)) return false
  let changed = false
  for (const scan of world.scans) {
    if (scanDetailsRevision(patches, scan) === 0) continue
    // The notes are folded from none: the row's are an earlier fold, and a fold over them would keep notes a later patch cleared.
    // A name is never cleared, so the last one a patch gave wins over the row's whatever it is.
    const folded = foldScanDetails(patches, { ...scan, notes: undefined })
    if (scan.name !== folded.name) {
      scan.name = folded.name
      changed = true
    }
    if (folded.notes === null && scan.notes !== undefined) {
      delete scan.notes
      changed = true
    } else if (folded.notes !== null && scan.notes !== folded.notes) {
      scan.notes = folded.notes
      changed = true
    }
  }
  return changed
}

export type ScanDetailsRequest =
  | { ok: true; expectedRevision: number; name?: string; notes?: string | null; own?: boolean }
  | { ok: false; error: string }

/**
 * A save as sent: `expectedRevision`, and a `name` (trimmed, 1 to {@link SCAN_NAME_MAX_LENGTH} characters, on one line), `notes`
 * (up to {@link SCAN_NOTES_MAX_LENGTH} characters, null or empty to clear), or both. A name may come with `own`: false when it is
 * not one a person gave the scan (Undo of its first name). Anything else is a reason in plain words.
 */
export function parseScanDetailsRequest(body: unknown): ScanDetailsRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'Body must be a JSON object' }
  const request = body as Record<string, unknown>
  if (!isFrameRevision(request['expectedRevision'])) return { ok: false, error: 'expectedRevision must be a whole number, 0 or more' }
  for (const key of Object.keys(request)) {
    if (key !== 'expectedRevision' && key !== 'name' && key !== 'notes' && key !== 'own') return { ok: false, error: `${key} is not a detail of a scan` }
  }
  if (request['name'] === undefined && request['notes'] === undefined) return { ok: false, error: 'Send a name, notes, or both.' }
  const out: Extract<ScanDetailsRequest, { ok: true }> = { ok: true, expectedRevision: request['expectedRevision'] }
  if (request['name'] !== undefined) {
    if (typeof request['name'] !== 'string') return { ok: false, error: 'name must be text' }
    const name = request['name'].trim()
    if (name.length === 0) return { ok: false, error: 'A scan needs a name.' }
    if (name.length > SCAN_NAME_MAX_LENGTH) return { ok: false, error: `A name can be at most ${SCAN_NAME_MAX_LENGTH} characters.` }
    if (NAME_CONTROL.test(name)) return { ok: false, error: 'A name must be on one line.' }
    out.name = name
  }
  if (request['own'] !== undefined) {
    if (typeof request['own'] !== 'boolean') return { ok: false, error: 'own must be true or false' }
    if (request['name'] === undefined) return { ok: false, error: 'own goes with a name.' }
    out.own = request['own']
  }
  if (request['notes'] !== undefined) {
    if (request['notes'] !== null && typeof request['notes'] !== 'string') return { ok: false, error: 'notes must be text or null' }
    const notes = typeof request['notes'] === 'string' ? request['notes'].replace(/\s+$/, '') : null
    if (notes !== null && notes.length > SCAN_NOTES_MAX_LENGTH) return { ok: false, error: `Notes can be at most ${SCAN_NOTES_MAX_LENGTH} characters.` }
    if (notes !== null && NOTES_CONTROL.test(notes)) return { ok: false, error: 'Notes can hold text, line breaks and tabs only.' }
    out.notes = notes === '' ? null : notes
  }
  return out
}

export interface ScanDetailsReply extends ScanDetails {
  scanId: string
  filename: string
  revision: number
  /** Whether the name is one a person saved (nameSaved): what an Undo of the first name a person saves puts back. */
  own: boolean
}

function detailsReply(world: WorldProject, scan: ScanManifest): ScanDetailsReply {
  return {
    scanId: scan.scanId,
    filename: scan.filename,
    revision: scanDetailsRevision(world.editPatches ?? [], scan),
    name: scan.name,
    notes: typeof scan.notes === 'string' && scan.notes.length > 0 ? scan.notes : null,
    own: nameSaved(world.editPatches, scan),
  }
}

export interface ScanDetailsRouteDeps {
  findWorld: (slug: string) => Promise<WorldProject | null>
  access: (c: Context, world: WorldProject, role: 'viewer' | 'editor') => Promise<{ denied: Response | null; actorId: string }>
  updateWorld: <T>(slug: string, mutate: (world: WorldProject) => T) => Promise<{ world: WorldProject; value: T }>
  readTextCapped: (request: Request, maxBytes: number) => Promise<string | null>
  maxBodyBytes: number
  now?: () => string
  newPatchId?: () => string
  /** Whether the scan with this file name is being deleted (`scanIsBeingDeleted`, server/scan_job_guard.ts): then it is not found. */
  scanIsBeingDeleted?: (filename: string) => boolean
  /** Tells every open editor of the world that a patch was stored in it (server/main.ts's `announcePatch`): once per stored save. */
  announcePatch?: (world: WorldProject, patch: EditPatch) => void
}

/** The scan a route names, by id or file name, unless its deletion has been asked for (C-01). */
function findScan(world: WorldProject, scanId: string, beingDeleted: (filename: string) => boolean): ScanManifest | undefined {
  const scan = world.scans.find((row) => row.scanId === scanId || row.filename === scanId)
  return scan && !beingDeleted(scan.filename) ? scan : undefined
}

type DetailsOutcome =
  | { kind: 'saved'; patch: EditPatch; reply: ScanDetailsReply }
  | { kind: 'unchanged'; reply: ScanDetailsReply }
  | { kind: 'conflict'; current: ScanDetailsReply }
  | { kind: 'missing' }

export function registerScanDetailsRoutes(app: Hono, deps: ScanDetailsRouteDeps): void {
  const now = deps.now ?? (() => new Date().toISOString())
  const newPatchId = deps.newPatchId ?? (() => `patch-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`)
  const beingDeleted = deps.scanIsBeingDeleted ?? (() => false)

  app.get('/worlds/:slug/scans/:scanId/details', async (c) => {
    const world = await deps.findWorld(c.req.param('slug'))
    if (!world) return c.json({ error: 'World not found' }, 404)
    const { denied } = await deps.access(c, world, 'viewer')
    if (denied) return denied
    const scan = findScan(world, c.req.param('scanId'), beingDeleted)
    if (!scan) return c.json({ error: 'Scan not found in this Place.' }, 404)
    return c.json(detailsReply(world, scan))
  })

  app.put('/worlds/:slug/scans/:scanId/details', async (c) => {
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
    const request = parseScanDetailsRequest(body)
    if (!request.ok) return c.json({ error: request.error }, 400)

    let outcome: DetailsOutcome
    let written: WorldProject
    try {
      ({ world: written, value: outcome } = await deps.updateWorld<DetailsOutcome>(slug, (world) => {
        // Asked under the lock, so a deletion asked for while this save waited for it gets nothing written.
        const scan = findScan(world, scanId, beingDeleted)
        if (!scan) return { kind: 'missing' }
        const current = detailsReply(world, scan)
        const wantName = request.name ?? current.name
        const wantNotes = request.notes === undefined ? current.notes : request.notes
        // A person's first name for the scan makes it the scan's own, also in the words it already holds, and an Undo of it
        // (`own: false`) makes it no longer so.
        const wantOwn = request.name === undefined ? current.own : request.own !== false
        if (wantName === current.name && wantNotes === current.notes && wantOwn === current.own) return { kind: 'unchanged', reply: current }
        if (request.expectedRevision !== current.revision) return { kind: 'conflict', current }
        const scanDetails: NonNullable<EditPatch['scanDetails']> = {}
        if (request.name !== undefined) scanDetails.name = request.name
        if (request.name !== undefined && !wantOwn) scanDetails.own = false
        if (request.notes !== undefined) scanDetails.notes = request.notes
        const patch: EditPatch = {
          patchId: newPatchId(),
          worldId: world.worldId,
          scanId: scan.scanId,
          targetId: scan.filename,
          scope: 'scan',
          actorId,
          scanDetails,
          createdAt: now(),
        }
        // The world's next patch revision, as every stored patch carries one (TAM-7).
        stampPatchRevision(world, patch)
        world.editPatches.push(patch)
        settleScanDetails(world)
        return { kind: 'saved', patch, reply: detailsReply(world, scan) }
      }))
    } catch (error) {
      if (error instanceof Error && error.name === 'WorldNotFoundError') return c.json({ error: 'World not found' }, 404)
      throw error
    }
    switch (outcome.kind) {
      case 'missing':
        return c.json({ error: 'Scan not found in this Place.' }, 404)
      case 'saved':
        // After the write, as the patches route announces: an editor that reads the world on this event finds the patch.
        deps.announcePatch?.(written, outcome.patch)
        return c.json({ ok: true, patch: outcome.patch, ...outcome.reply })
      case 'unchanged':
        return c.json({ ok: true, unchanged: true, ...outcome.reply })
      case 'conflict':
        return c.json({ error: 'Someone else changed this scan\'s name or notes first. Theirs are shown.', current: outcome.current }, 409)
    }
  })
}
