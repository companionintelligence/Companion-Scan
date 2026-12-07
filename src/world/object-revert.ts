/**
 * Undo for an object's edits (TAM-14): what POST /worlds/:slug/patches/revert stores when the patch it names is an
 * object's (scope 'object'), where it only took back scan placements before.
 *
 * The undo is recorded as an ordinary object patch naming the one it undoes (EditPatch.revertsPatchId), which sets back
 * what that patch changed, so every reader that replays the log in order (the editor, the Memory push, the export) lands
 * on the state before it without knowing about undo:
 *
 *   - a label, category, notes or description: the value the object had before the patch, or `null`, which clears it
 *     back to the object's own (its scan's) value;
 *   - each fact and each own field the patch named: its earlier value, or `null`;
 *   - a hide or a show (`visible`): the visibility before it, shown when nothing had hidden it. So the editor's Delete,
 *     which is a hide, is undone too;
 *   - an object added by hand (`create`): removed again, `visible: false`, the way the editor deletes one;
 *   - a move: the object's earlier move, or, for its first move, the place it had in its scan, which only the editor
 *     knows (it read the scan's GLB) and sends as `transform`. Without one the first move is not undone (409), as the
 *     first move of a scan whose first placement was not stored is not.
 *
 * The earlier text values are read from the whole log before the patch, the Things' patches included (a Things-tab
 * relabel reaches each scan's object), with the same fold the editor uses (resolveThingTagsForScan). Visibility and
 * moves come from the object's own patches, as the editor replays them.
 *
 * An edit that a later patch changed again is refused (409): undoing it would also take back the later one, which the
 * person did not ask for. They undo the later one first, newest first, as a stack. A later Things-tab relabel of the
 * object counts, since it reaches the object through the same fold; a later edit that was itself undone does not.
 *
 * Node-API-free (ADR 0002).
 */
import { buildThingObservationIndex, resolveThingTagsForScan } from '../shared/thing_tags.ts'
import { OBJECT_FACT_KEYS } from '../shared/object-facts.ts'
import type { TagField, TagFieldsPatch } from '../shared/tag-fields.ts'
import { changedFields } from './patch-revision.ts'
import type { EditPatch, ObjectFactsPatch, TransformPatch, WorldProject } from './types.ts'

export type ObjectRevertPlan =
  | { ok: true; reverted: EditPatch; patch: Omit<EditPatch, 'patchId' | 'actorId' | 'createdAt'> }
  | { ok: false; status: 404 | 409; message: string }

/** Whether `patchId` names an object's patch in `patches`: the requests this module answers. */
export function namesObjectPatch(patches: readonly EditPatch[], patchId: string | null): boolean {
  return patchId !== null && patches.some((patch) => patch.patchId === patchId && patch.scope === 'object')
}

const TEXT_FIELDS = ['label', 'category', 'notes', 'description'] as const

function sameTarget(a: EditPatch, b: Pick<EditPatch, 'targetId' | 'scope' | 'scanId'>): boolean {
  return a.targetId === b.targetId && a.scope === b.scope && (!a.scanId || !b.scanId || a.scanId === b.scanId)
}

/**
 * Whether `patch` edits the object `target` edits: the object's own patches, and a Things-tab patch that reaches it
 * the way resolveThingTagsForScan folds one in (through the Thing's observation of it in its scan, or the object it
 * was made from when the Thing is gone).
 */
function reachesObject(
  world: Pick<WorldProject, 'things' | 'thingObservations'>,
  patch: EditPatch,
  target: EditPatch,
): boolean {
  if (sameTarget(patch, target)) return true
  if (patch.scope !== 'thing' || !target.scanId) return false
  if ((world.things ?? []).some((thing) => thing.thingId === patch.targetId)) {
    return (world.thingObservations ?? []).some((observation) =>
      observation.thingId === patch.targetId && observation.scanId === target.scanId && observation.targetId === target.targetId)
  }
  return patch.scanId === target.scanId && patch.originTargetId === target.targetId
}

/**
 * What `patch` changes on the object. A Things-tab patch reaches it only through the fold of texts, facts and fields:
 * its move is the Thing's, in the Place frame, and it has no visibility of its own.
 */
function objectFieldsChanged(patch: EditPatch): Set<string> {
  const fields = changedFields(patch)
  if (patch.scope === 'thing') for (const field of ['transform', 'visible', 'create']) fields.delete(field)
  return fields
}

function fieldEntry(fields: Record<string, TagField> | undefined, key: string): TagField | undefined {
  if (!fields) return undefined
  const lower = key.toLowerCase()
  const found = Object.keys(fields).find((candidate) => candidate.toLowerCase() === lower)
  return found === undefined ? undefined : fields[found]
}

/**
 * The undo of the object patch `patchId`, or why there is none. `transform` is the place the object has in its scan, from
 * the editor, used when the patch was the object's first move.
 */
export function planObjectRevert(
  world: Pick<WorldProject, 'worldId' | 'editPatches' | 'things' | 'thingObservations'>,
  request: { patchId: string; transform?: TransformPatch | null },
): ObjectRevertPlan {
  const index = world.editPatches.findIndex((patch) => patch.patchId === request.patchId)
  const target = index >= 0 ? world.editPatches[index]! : null
  if (!target || target.scope !== 'object') return { ok: false, status: 404, message: 'That edit is not in this Place.' }

  const changed = changedFields(target)
  const later = world.editPatches.slice(index + 1).filter((patch) => reachesObject(world, patch, target))
  if (later.some((patch) => patch.revertsPatchId === target.patchId)) {
    return { ok: false, status: 409, message: 'That edit was already undone.' }
  }
  // A later edit that was undone in turn cancels out with its undo: after a rename and its undo, the add before them
  // can be undone too, which is what Undo pressed twice means.
  const laterIds = new Set(later.map((patch) => patch.patchId))
  const undoneLater = new Set(later.flatMap((patch) => (patch.revertsPatchId && laterIds.has(patch.revertsPatchId) ? [patch.revertsPatchId] : [])))
  const standing = later.filter((patch) => !undoneLater.has(patch.patchId) && !(patch.revertsPatchId && laterIds.has(patch.revertsPatchId)))
  if (standing.some((patch) => [...objectFieldsChanged(patch)].some((field) => changed.has(field)))) {
    return { ok: false, status: 409, message: 'This object was changed again after that edit. Undo the later change first.' }
  }

  const before = world.editPatches.slice(0, index)
  const own = before.filter((patch) => sameTarget(patch, target))
  // The values before the patch, folded as the editor folds them. A patch that names no scan (an older client's) is
  // folded from the object's own patches alone: without a scan, no Thing's patch can be told to reach it.
  const prior = (target.scanId
    ? resolveThingTagsForScan(before, world.things ?? [], buildThingObservationIndex(world.thingObservations ?? []), target.scanId)
    : resolveThingTagsForScan(own.map((patch) => ({ ...patch, scanId: undefined })), [], new Map(), '')
  ).get(target.targetId) ?? {}

  const patch: Omit<EditPatch, 'patchId' | 'actorId' | 'createdAt'> = {
    worldId: world.worldId,
    ...(target.scanId ? { scanId: target.scanId } : {}),
    targetId: target.targetId,
    scope: 'object',
    revertsPatchId: target.patchId,
  }

  if (target.create) {
    // An object added by hand goes again, as the editor deletes one. Its other fields go with it.
    patch.visible = false
    return { ok: true, reverted: target, patch }
  }

  for (const field of TEXT_FIELDS) {
    // A field the patch did not change (left out, or sent as '') is not set back: a later patch may have changed it.
    if (!changed.has(field)) continue
    patch[field] = prior[field] ?? null
  }
  if (target.facts && typeof target.facts === 'object') {
    const facts: Record<string, unknown> = {}
    const earlier = (prior.facts ?? {}) as Record<string, unknown>
    for (const key of OBJECT_FACT_KEYS) {
      if (!Object.hasOwn(target.facts, key)) continue
      facts[key] = earlier[key] ?? null
    }
    if (Object.keys(facts).length > 0) patch.facts = facts as ObjectFactsPatch
  }
  if (target.fields && typeof target.fields === 'object') {
    const fields: TagFieldsPatch = {}
    for (const key of Object.keys(target.fields)) fields[key] = fieldEntry(prior.fields, key) ?? null
    if (Object.keys(fields).length > 0) patch.fields = fields
  }
  if (typeof target.visible === 'boolean') {
    let visible = true
    for (const earlier of own) if (typeof earlier.visible === 'boolean') visible = earlier.visible
    patch.visible = visible
  }
  if (target.transform) {
    let earlier: TransformPatch | undefined
    for (const candidate of own) if (candidate.transform) earlier = candidate.transform
    // A place with neither a matrix nor a position puts the object nowhere: it is no place at all.
    const sent = request.transform?.matrix || request.transform?.position ? request.transform : undefined
    const restored = earlier ?? sent
    if (!restored) {
      return {
        ok: false,
        status: 409,
        message: 'This was the object\'s first move, and the place it had in its scan was not sent, so the move cannot be undone.',
      }
    }
    patch.transform = restored
  }
  if (changedFields(patch).size === 0) return { ok: false, status: 409, message: 'That edit changed nothing that can be undone.' }
  return { ok: true, reverted: target, patch }
}
