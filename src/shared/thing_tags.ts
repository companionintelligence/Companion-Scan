import type { EditPatch, EditPatchCreate, ObjectFacts, Thing, ThingObservation, Vec3 } from '../world/types.ts'
import { OBJECT_FACT_KEYS } from './object-facts.ts'

/**
 * What the patch log says a person set on one object, field by field. A field that is absent was never set, or was
 * cleared again: the object shows its own value for it (what its scan's GLB says: the vision model's, the runtime's
 * scene, or a phone user's edit made before the upload).
 */
export interface ResolvedThingTag {
  category?: string
  label?: string
  notes?: string
  /** A person's description. */
  description?: string
  /**
   * The facts a person set (EditPatch.facts), one value per key: the latest a patch gave it. A later `null` for a key
   * takes the person's value back out (the Revert of the editor's details form), so the key is absent and the object
   * shows its scan's value again. Values only, never `null`: apply it with applyFactsPatch().
   */
  facts?: ObjectFacts
}

export function buildThingObservationIndex(
  observations: ThingObservation[],
): Map<string, ThingObservation[]> {
  const index = new Map<string, ThingObservation[]>()
  for (const observation of observations) {
    const bucket = index.get(observation.thingId)
    if (bucket) bucket.push(observation)
    else index.set(observation.thingId, [observation])
  }
  return index
}

export function resolveThingTagsForScan(
  patches: EditPatch[],
  things: Thing[],
  observationIndex: Map<string, ThingObservation[]>,
  scanId: string,
): Map<string, ResolvedThingTag> {
  const thingIds = new Set(things.map(thing => thing.thingId))
  const resolved = new Map<string, ResolvedThingTag>()

  for (const patch of patches) {
    if (patch.scope === 'thing') {
      if (thingIds.has(patch.targetId)) {
        for (const observation of observationIndex.get(patch.targetId) ?? []) {
          if (observation.scanId !== scanId) continue
          applyPatch(resolved, observation.targetId, patch)
        }
      } else if (patch.scanId === scanId && patch.originTargetId) {
        applyPatch(resolved, patch.originTargetId, patch)
      }
      continue
    }

    if (patch.scope === 'object') {
      if (patch.scanId && patch.scanId !== scanId) continue
      applyPatch(resolved, patch.targetId, patch)
    }
  }

  return resolved
}

/** The text fields a patch can set or clear. `category` and `notes` are typed as text, but the route keeps a `null`. */
const TEXT_FIELDS = ['category', 'label', 'notes', 'description'] as const

/**
 * Fold one patch into the fields resolved so far for a target. Per text field:
 *
 *   null       clears it, so the target falls back to its own value (its AI label, its scan's description)
 *   a string   sets it, unless the string is empty
 *   undefined  keeps whatever an earlier patch set
 *
 * An empty string is not a clear. It keeps the current value, as it always has.
 *
 * `facts` is folded key by key the same way: a value sets the key, `null` takes an earlier value back out, and a key
 * the patch does not name is left as it was.
 */
function applyPatch(resolved: Map<string, ResolvedThingTag>, targetId: string, patch: EditPatch): void {
  const next: ResolvedThingTag = { ...(resolved.get(targetId) ?? {}) }
  for (const field of TEXT_FIELDS) {
    const value = (patch as { [K in typeof field]?: string | null })[field]
    if (value === null) delete next[field]
    else if (typeof value === 'string' && value) next[field] = value
  }
  const patchFacts = patch.facts
  if (patchFacts && typeof patchFacts === 'object' && !Array.isArray(patchFacts)) {
    const facts: Record<string, unknown> = { ...(next.facts ?? {}) }
    for (const key of OBJECT_FACT_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(patchFacts, key)) continue
      const value = patchFacts[key]
      if (value === null) delete facts[key]
      else if (value !== undefined) facts[key] = Array.isArray(value) ? [...value] : value && typeof value === 'object' ? { ...value } : value
    }
    if (Object.keys(facts).length > 0) next.facts = facts as ObjectFacts
    else delete next.facts
  }
  resolved.set(targetId, next)
}

/** The edits thing-scoped patches make to one Thing: its latest label and the latest position a move set. */
export interface ResolvedThingEdit {
  label?: string
  position?: Vec3
}

/**
 * Resolves the thing-scoped edits in a world, keyed by thingId. Unlike
 * resolveThingTagsForScan, which speaks in one scan's observation ids, this is for
 * a viewer that works on Things themselves (the headset editor). A patch with
 * `label` relabels its Thing; one with `transform.position` moves it, in the same
 * Place frame as Thing.position. Later patches win by array order. Patches for a
 * Thing the world does not hold are skipped.
 */
export function resolveThingEditsForWorld(
  patches: EditPatch[],
  things: Thing[],
): Map<string, ResolvedThingEdit> {
  const thingIds = new Set(things.map(thing => thing.thingId))
  const resolved = new Map<string, ResolvedThingEdit>()

  for (const patch of patches) {
    if (patch.scope !== 'thing' || !thingIds.has(patch.targetId)) continue
    const position = patch.transform?.position
    if (!patch.label && !position) continue
    resolved.set(patch.targetId, {
      ...resolved.get(patch.targetId),
      ...(patch.label ? { label: patch.label } : {}),
      ...(position ? { position: { x: position.x, y: position.y, z: position.z } } : {}),
    })
  }

  return resolved
}

// ─── One scan's patches ─────────────────────────────────────────────────────

/**
 * The world's patches as one scan replays them: a patch that named the scan by its file name is this scan's too, so
 * resolveThingTagsForScan (which compares scan ids) reads it as one. The editor and the server's inventory both read a
 * scan's patches through this.
 */
export function patchesForScan(patches: readonly EditPatch[], scan: { scanId: string; filename: string }): EditPatch[] {
  return patches.map((patch) => (patch.scanId === scan.filename ? { ...patch, scanId: scan.scanId } : patch))
}

/**
 * The patches with every object patch of scan `scanId` under its object's own id. `editTargetIdOf` takes the id a patch
 * names to the id of that object's edit target (in the editor, resolveEditTarget of the node with that id), or gives
 * null when the scan has no object with the id. An old patch named the labelled node of an optimized GLB, and a newer
 * one names its LOD: under one id, the replay (resolveThingTagsForScan) folds them in log order, so a later clear takes
 * out an earlier value whichever id set it.
 */
export function editTargetPatches(
  patches: readonly EditPatch[],
  scanId: string,
  editTargetIdOf: (targetId: string) => string | null,
): EditPatch[] {
  return patches.map((patch) => {
    if (patch.scope !== 'object' || (patch.scanId && patch.scanId !== scanId)) return patch
    const id = editTargetIdOf(patch.targetId)
    return id && id !== patch.targetId ? { ...patch, targetId: id } : patch
  })
}

// ─── Objects a person added by hand (EditPatch.create) ──────────────────────

/**
 * The id of an object a person adds to one scan: the scan id, `:user-`, and an id of the editor's own (a UUID). The
 * server checks the shape for a scope 'object' create, so a create can only add to the scan it names.
 */
export function userObjectTargetId(scanId: string, id: string): string {
  return `${scanId}:user-${id}`
}

/** True when `targetId` is an object a person added to `scanId` (see userObjectTargetId). */
export function isUserObjectTargetId(targetId: string, scanId: string): boolean {
  const prefix = `${scanId}:user-`
  return targetId.startsWith(prefix) && targetId.length > prefix.length
}

/** One object a create patch added to a scan, as the editor draws it before any later patch edits it. */
export interface UserObjectSpec {
  targetId: string
  scanId: string
  /** The name it was created with. A later label patch renames it like any object. */
  label: string
  /** Where it was placed, in the scan frame. */
  position: Vec3
  placedFrom?: EditPatchCreate['placedFrom']
  patchId: string
  createdAt: string
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/**
 * The objects people added to one scan by hand: each scope 'object' patch with `create` whose target is one of this
 * scan's user ids, with a name and a finite position, in log order. A second create for the same target is ignored (the
 * first one made it). Thing-scoped creates are not drawn per scan: they have no scan-frame position.
 */
export function userObjectsForScan(patches: readonly EditPatch[], scanId: string): UserObjectSpec[] {
  const found = new Map<string, UserObjectSpec>()
  for (const patch of patches) {
    if (!patch || patch.scope !== 'object' || !patch.create || patch.create.kind !== 'object') continue
    if (patch.scanId && patch.scanId !== scanId) continue
    if (typeof patch.targetId !== 'string' || !isUserObjectTargetId(patch.targetId, scanId)) continue
    if (found.has(patch.targetId)) continue
    const label = typeof patch.label === 'string' ? patch.label.trim() : ''
    const position = patch.transform?.position
    if (!label || !position || !finite(position.x) || !finite(position.y) || !finite(position.z)) continue
    found.set(patch.targetId, {
      targetId: patch.targetId,
      scanId,
      label,
      position: { x: position.x, y: position.y, z: position.z },
      ...(patch.create.placedFrom ? { placedFrom: patch.create.placedFrom } : {}),
      patchId: patch.patchId,
      createdAt: patch.createdAt,
    })
  }
  return [...found.values()]
}
