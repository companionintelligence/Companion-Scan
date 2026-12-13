/**
 * A tag edit the phone sends for a scan it uploaded (TAM-5): what POST /scans/:filename/tag-edits stores.
 *
 * The phone's History and side panel edit and delete tags after their scan went up. That used to change only the phone's
 * copy: the scan on the server kept the old label for good, and a tag deleted after End scan never left the phone. The
 * edit now reaches the scan as an object patch in the scan's Place, the same patch the editor writes, so the editor, the
 * Memory push and the world export all see it.
 *
 * The tag is named by its objectId (src/shared/object-id.ts), which the phone's export wrote into the GLB node and the
 * sidecar entry. The patch names the object as the editor does, `<scanId>:<objectId>:lod`, and only a tag the scan's
 * sidecar lists can be edited, so a request cannot write patches for objects the scan does not hold.
 *
 * The body is an object patch's own fields for a tag: `label`, `category`, `notes`, `description`, `facts`, `fields` and
 * `visible` (false is the editor's Delete), checked as the patch route checks them (patchFieldsProblem). A move, an added
 * object or another scope is the editor's to send, and is refused here.
 *
 * No revision check (TAM-7): the phone has not read the world, and its edit is the person's latest word on their tag.
 *
 * A fact the phone cleared is sent as `null`, which in a patch takes back a value a person set: the scan's own value
 * shows again (src/shared/thing_tags.ts). A fact the tag went up with cannot be taken out of the scan that way, or any
 * other way yet. So the answer names such facts (`kept`): the null is stored only when it takes back a value a person
 * set, and an edit that would change nothing else is refused (409, `fact-in-scan`), so the phone never says a removal
 * was saved when it was not (tests/unit/server/scan_tag_edit.test.ts).
 *
 * Each refusal the phone acts on carries a `code` (ScanTagEditCode): it stops sending a tag to a scan only when the scan
 * or the tag is gone, not while the scan waits for its Place.
 */
import { FACT_NAMES, OBJECT_FACT_KEYS } from '../../src/shared/object-facts.ts'
import { isObjectId, objectTargetId } from '../../src/shared/object-id.ts'
import { scanObjectEdits } from '../../src/shared/scan-object-edits.ts'
import { changedFields } from '../../src/world/patch-revision.ts'
import type { EditPatch, ObjectFactKey, ObjectFacts, ScanManifest, WorldProject } from '../../src/world/types.ts'
import { patchFieldsProblem } from './patch_validate.ts'

/**
 * Why a tag edit was refused, where the phone acts on it (sendTagEdit, src/scene/uploaded-tags.ts):
 *   - `scan-not-found`, `tag-not-in-scan`: the scan does not hold the tag, now or later. The phone stops sending it there.
 *   - `scan-not-in-place`: the scan has not joined its Place yet. It may later, so the phone keeps it.
 *   - `fact-in-scan`: the edit only cleared facts the scan went up with, which it keeps (`kept`).
 */
export type ScanTagEditCode = 'scan-not-found' | 'scan-not-in-place' | 'tag-not-in-scan' | 'fact-in-scan'

export type ScanTagEditPlan =
  | { ok: true; patch: Omit<EditPatch, 'patchId' | 'actorId' | 'createdAt'>; kept?: ObjectFactKey[] }
  | { ok: false; status: 400 | 404 | 409; error: string; code?: ScanTagEditCode; kept?: ObjectFactKey[] }

/** `brand`, `brand and model`, `brand, model and colours`. */
function factList(keys: readonly ObjectFactKey[]): string {
  const names = keys.map((key) => FACT_NAMES[key] ?? key)
  return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`
}

/** The keys a tag edit may carry. */
const TAG_EDIT_KEYS: ReadonlySet<string> = new Set(['objectId', 'label', 'category', 'notes', 'description', 'facts', 'fields', 'visible'])

/**
 * The patch the edit `body` stores for the scan `filename` of `world`, or why it is refused. `objectIds` are the tags the
 * scan's sidecar lists, and `capturedFacts` the facts each went up with (its sidecar entry's), by objectId.
 */
export function planScanTagEdit(
  body: Record<string, unknown>,
  context: {
    world: Pick<WorldProject, 'worldId'>
      & Partial<Pick<WorldProject, 'editPatches' | 'things' | 'thingObservations'>>
      & { scans: ReadonlyArray<Pick<ScanManifest, 'scanId' | 'filename'>> }
    filename: string
    objectIds: ReadonlySet<string>
    capturedFacts?: ReadonlyMap<string, ObjectFacts>
  },
): ScanTagEditPlan {
  const other = Object.keys(body).find((key) => !TAG_EDIT_KEYS.has(key))
  if (other !== undefined) {
    return { ok: false, status: 400, error: `${other} cannot be sent with a tag edit: only a tag's texts, facts, fields and visibility can` }
  }
  const objectId = body['objectId']
  if (!isObjectId(objectId)) return { ok: false, status: 400, error: 'objectId must name a tag of the scan' }
  const scan = context.world.scans.find((candidate) => candidate.filename === context.filename)
  if (!scan) return { ok: false, status: 404, code: 'scan-not-in-place', error: 'This scan is not in a Place yet.' }
  if (!context.objectIds.has(objectId)) return { ok: false, status: 404, code: 'tag-not-in-scan', error: 'That tag is not in this scan.' }

  const label = body['label']
  if (label !== undefined && label !== null && (typeof label !== 'string' || label.trim() === '')) {
    return { ok: false, status: 400, error: 'label must be text, or null to go back to the scan\'s own' }
  }
  const visible = body['visible']
  if (visible !== undefined && typeof visible !== 'boolean') return { ok: false, status: 400, error: 'visible must be true or false' }

  const targetId = objectTargetId(scan.scanId, objectId)
  const checked = patchFieldsProblem(body, { scope: 'object', targetId, scans: context.world.scans })
  if (!checked.ok) return { ok: false, status: 400, error: checked.problem }
  const { fields } = checked

  const patch: Omit<EditPatch, 'patchId' | 'actorId' | 'createdAt'> = {
    worldId: context.world.worldId,
    scanId: scan.scanId,
    targetId,
    scope: 'object',
    ...(label === null ? { label: null } : typeof label === 'string' ? { label: label.trim() } : {}),
    ...(fields.category !== undefined ? { category: fields.category } : {}),
    ...(fields.notes !== undefined ? { notes: fields.notes } : {}),
    ...(fields.description !== undefined ? { description: fields.description } : {}),
    ...(fields.facts ? { facts: fields.facts } : {}),
    ...(fields.fields ? { fields: fields.fields } : {}),
    ...(typeof visible === 'boolean' ? { visible } : {}),
  }

  // A cleared fact the scan went up with stays in it (the header). Its null is kept only when it takes back a value a
  // person set, read with the fold the editor, the Memory push and the export use.
  const captured = context.capturedFacts?.get(objectId)
  const kept: ObjectFactKey[] = []
  if (patch.facts && captured) {
    const world = context.world
    const personal = scanObjectEdits(
      { editPatches: world.editPatches ?? [], things: world.things ?? [], thingObservations: world.thingObservations ?? [] },
      scan,
    ).byKey.get(objectId)?.facts
    const facts: Record<string, unknown> = { ...patch.facts }
    for (const key of OBJECT_FACT_KEYS) {
      if (facts[key] !== null || captured[key] === undefined) continue
      kept.push(key)
      if (personal?.[key] === undefined) delete facts[key]
    }
    if (Object.keys(facts).length > 0) patch.facts = facts as EditPatch['facts']
    else delete patch.facts
  }
  if (changedFields(patch).size === 0) {
    if (kept.length === 0) return { ok: false, status: 400, error: 'The edit changes nothing.' }
    return {
      ok: false,
      status: 409,
      code: 'fact-in-scan',
      kept,
      error: `The uploaded scan keeps the ${factList(kept)} it went up with: a fact cannot be taken out of a scan once it is uploaded.`,
    }
  }
  return { ok: true, patch, ...(kept.length > 0 ? { kept } : {}) }
}
