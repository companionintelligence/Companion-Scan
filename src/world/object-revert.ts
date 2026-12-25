/**
 * Undo for an object's edits (TAM-14) and for a Thing's (wave 30's 0009): what POST /worlds/:slug/patches/revert stores
 * when the patch it names has scope 'object' or 'thing', where it only took back scan placements before.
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
 * The earlier text values are read from the whole log before the patch with resolveEdits (src/shared/thing_tags.ts), the
 * one reading the editor and every other reader use, so what a Thing holds counts: its own patches and the edits of its
 * sightings in the other scans. Visibility and moves come from the object's own patches, as the editor replays them.
 *
 * An edit that a later patch changed again is refused (409): undoing it would also take back the later one, which the
 * person did not ask for. They undo the later one first, newest first, as a stack. A later Things-tab relabel of the
 * object counts, and so does a later edit of another sighting of its Thing, since both reach the object through the same
 * fold; a later edit that was itself undone does not.
 *
 * **A Thing's edit** is what the editor saves for an object a Thing claims: the Thing's name, tag, notes, description,
 * facts and own fields reach it in every scan it is in. Its undo is a Thing's patch too and sets back what the Thing held
 * before, which every copy then follows, or clears it, which gives each copy its own scan's value again. A Thing's move is
 * undone with the move of the object it was saved beside (resolveEdits), not by itself.
 *
 * Node-API-free (ADR 0002).
 */
import { objectKey, resolveEdits, type EditedScan, type ResolvedThingTag } from '../shared/thing_tags.ts'
import { OBJECT_FACT_KEYS } from '../shared/object-facts.ts'
import type { TagField, TagFieldsPatch } from '../shared/tag-fields.ts'
import { changedFields } from './patch-revision.ts'
import type { EditPatch, ObjectFactSources, ObjectFactsPatch, TransformPatch, WorldProject } from './types.ts'

export type ObjectRevertPlan =
  | { ok: true; reverted: EditPatch; patch: Omit<EditPatch, 'patchId' | 'actorId' | 'createdAt'> }
  | { ok: false; status: 404 | 409; message: string }

/** Whether `patchId` names an object's or a Thing's patch in `patches`: the requests this module answers. */
export function namesObjectPatch(patches: readonly EditPatch[], patchId: string | null): boolean {
  return patchId !== null && patches.some((patch) => patch.patchId === patchId && (patch.scope === 'object' || patch.scope === 'thing'))
}

const TEXT_FIELDS = ['label', 'category', 'notes', 'description'] as const

function sameTarget(a: EditPatch, b: Pick<EditPatch, 'targetId' | 'scope' | 'scanId'>): boolean {
  return a.targetId === b.targetId && a.scope === b.scope && (!a.scanId || !b.scanId || a.scanId === b.scanId)
}

/**
 * Whether `patch` edits the object `target` edits: the object's own patches, and those resolveEdits folds into its values:
 * a Things-tab patch of a Thing it is a sighting of (or of the object it was made from, when the Thing is gone), and the
 * object edits of that Thing's other sightings.
 */
function reachesObject(
  world: Pick<WorldProject, 'things' | 'thingObservations'>,
  patch: EditPatch,
  target: EditPatch,
): boolean {
  if (target.scope === 'thing') {
    if (patch.scope === 'thing') return patch.targetId === target.targetId
    // An edit of one of its copies (another walk's, say) reaches it too: the Thing's undo sets back a field for every copy,
    // and a `null` there would clear that copy's later value along with the Thing's.
    if (patch.scope !== 'object' || !patch.scanId) return false
    const key = objectKey(patch.scanId, patch.targetId)
    return (world.thingObservations ?? []).some((sighting) => sighting.thingId === target.targetId && objectKey(sighting.scanId, sighting.targetId) === key)
  }
  if (sameTarget(patch, target)) return true
  if (!target.scanId) return false
  const things = new Set((world.things ?? []).map((thing) => thing.thingId))
  if (patch.scope === 'thing' && !things.has(patch.targetId)) {
    return patch.scanId === target.scanId && patch.originTargetId === target.targetId
  }
  const sightings = world.thingObservations ?? []
  const key = objectKey(target.scanId, target.targetId)
  const mine = new Set(sightings.filter((sighting) => things.has(sighting.thingId) && objectKey(sighting.scanId, sighting.targetId) === key)
    .map((sighting) => sighting.thingId))
  if (patch.scope === 'thing') return mine.has(patch.targetId)
  if (patch.scope !== 'object' || !patch.scanId) return false
  const theirs = objectKey(patch.scanId, patch.targetId)
  return sightings.some((sighting) => mine.has(sighting.thingId) && objectKey(sighting.scanId, sighting.targetId) === theirs)
}

/**
 * What `patch` changes on the object `target` edits. A patch of its Thing or of another of its sightings reaches it only
 * through the fold of texts, facts and fields: a move there is not this object's own, and nor is its visibility.
 */
function objectFieldsChanged(patch: EditPatch, target: EditPatch): Set<string> {
  const fields = changedFields(patch)
  if (target.scope === 'thing' || !sameTarget(patch, target)) for (const field of ['transform', 'visible', 'create']) fields.delete(field)
  return fields
}

/** The values the object or the Thing of `target` had after `before`: what a person had set on it, as resolveEdits reads it. */
function tagBefore(
  world: Pick<WorldProject, 'things' | 'thingObservations'> & { scans?: readonly EditedScan[] },
  before: readonly EditPatch[],
  target: EditPatch,
  own: readonly EditPatch[],
): ResolvedThingTag {
  // A patch that names no scan (an older client's) is read from the object's own patches alone: without a scan, no Thing's
  // patch can be told to reach it.
  const scanId = target.scanId ?? ''
  const whole = target.scope === 'thing' || scanId !== ''
  const scans = whole ? [...(world.scans ?? [])] : []
  if (!scans.some((scan) => scan.scanId === scanId)) scans.push({ scanId, filename: scanId })
  const read = whole ? { ...world, editPatches: before } : { editPatches: own.map((patch) => ({ ...patch, scanId: undefined })) }
  // Hides are left out: a hidden sighting gives nothing, and it is the values that are asked for, not what shows.
  const editPatches = read.editPatches.map(({ visible: _visible, ...patch }) => patch)
  const edits = resolveEdits({ ...read, editPatches }, scans)
  return (target.scope === 'thing' ? edits.things.get(target.targetId) : edits.objects.get(objectKey(scanId, target.targetId)))?.tag ?? {}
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
  world: Pick<WorldProject, 'worldId' | 'editPatches' | 'things' | 'thingObservations'> & { scans?: readonly EditedScan[] },
  request: { patchId: string; transform?: TransformPatch | null },
): ObjectRevertPlan {
  const index = world.editPatches.findIndex((patch) => patch.patchId === request.patchId)
  const target = index >= 0 ? world.editPatches[index]! : null
  if (!target || (target.scope !== 'object' && target.scope !== 'thing')) return { ok: false, status: 404, message: 'That edit is not in this Place.' }
  const ofThing = target.scope === 'thing'
  // Its copies' edits are set aside when a Thing goes, so there is nothing of it to put back.
  if (ofThing && !(world.things ?? []).some((thing) => thing.thingId === target.targetId)) return { ok: false, status: 404, message: 'That thing is no longer in this Place.' }

  const changed = objectFieldsChanged(target, target)
  const later = world.editPatches.slice(index + 1).filter((patch) => reachesObject(world, patch, target))
  if (later.some((patch) => patch.revertsPatchId === target.patchId)) {
    return { ok: false, status: 409, message: 'That edit was already undone.' }
  }
  // A later edit that was undone in turn cancels out with its undo: after a rename and its undo, the add before them
  // can be undone too, which is what Undo pressed twice means.
  const laterIds = new Set(later.map((patch) => patch.patchId))
  const undoneLater = new Set(later.flatMap((patch) => (patch.revertsPatchId && laterIds.has(patch.revertsPatchId) ? [patch.revertsPatchId] : [])))
  const standing = later.filter((patch) => !undoneLater.has(patch.patchId) && !(patch.revertsPatchId && laterIds.has(patch.revertsPatchId)))
  if (standing.some((patch) => [...objectFieldsChanged(patch, target)].some((field) => changed.has(field)))) {
    return { ok: false, status: 409, message: 'This object was changed again after that edit. Undo the later change first.' }
  }

  const before = world.editPatches.slice(0, index)
  const own = before.filter((patch) => sameTarget(patch, target))
  const prior = tagBefore(world, before, target, own)

  const patch: Omit<EditPatch, 'patchId' | 'actorId' | 'createdAt'> = {
    worldId: world.worldId,
    ...(target.scanId ? { scanId: target.scanId } : {}),
    targetId: target.targetId,
    scope: target.scope,
    ...(ofThing && target.originTargetId ? { originTargetId: target.originTargetId } : {}),
    revertsPatchId: target.patchId,
  }

  if (target.create && !ofThing) {
    // An object added by hand goes again, as the editor deletes one. Its other fields go with it.
    patch.visible = false
    return { ok: true, reverted: target, patch }
  }

  for (const field of TEXT_FIELDS) {
    // A field the patch did not change (left out, or sent as '') is not set back: a later patch may have changed it.
    if (!changed.has(field)) continue
    patch[field] = prior[field] ?? null
  }
  // A value set back keeps the source it had: the vision model's, when a person had kept it.
  if (typeof patch.description === 'string' && prior.descriptionSource) patch.descriptionSource = prior.descriptionSource
  if (target.facts && typeof target.facts === 'object') {
    const facts: Record<string, unknown> = {}
    const sources: ObjectFactSources = {}
    const earlier = (prior.facts ?? {}) as Record<string, unknown>
    for (const key of OBJECT_FACT_KEYS) {
      if (!Object.hasOwn(target.facts, key)) continue
      facts[key] = earlier[key] ?? null
      const source = prior.factSources?.[key]
      if (source && earlier[key] !== undefined) sources[key] = source
    }
    if (Object.keys(facts).length > 0) patch.facts = facts as ObjectFactsPatch
    if (Object.keys(sources).length > 0) patch.factSources = sources
  }
  if (target.fields && typeof target.fields === 'object') {
    const fields: TagFieldsPatch = {}
    for (const key of Object.keys(target.fields)) fields[key] = fieldEntry(prior.fields, key) ?? null
    if (Object.keys(fields).length > 0) patch.fields = fields
  }
  if (typeof target.visible === 'boolean' && !ofThing) {
    let visible = true
    for (const earlier of own) if (typeof earlier.visible === 'boolean') visible = earlier.visible
    patch.visible = visible
  }
  if (target.transform && !ofThing) {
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
