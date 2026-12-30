import { identityMatrix, transformPoint } from '../world/geo.ts'
import type { EditPatch, EditPatchCreate, ObjectFacts, ObjectFactSources, Thing, ThingObservation, TransformPatch, Vec3 } from '../world/types.ts'
import { OBJECT_FACT_KEYS } from './object-facts.ts'
import { applyTagFieldsPatch, type TagFields } from './tag-fields.ts'

/**
 * What a person did to a Place's things and objects, read from the patch log. `resolveEdits` is the one reading of it:
 * the inventory and its CSV, the agent server, the world export, the assist list, the headset editor and the Spatial
 * Editor's lists and 3D view all call it, so a name, a move or a deletion means the same in each.
 */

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
  /** 'vision' when `description` is the vision model's, kept by a person (EditPatch.descriptionSource). */
  descriptionSource?: 'vision'
  /**
   * The facts a person set (EditPatch.facts), one value per key: the latest a patch gave it. A later `null` for a key
   * takes the person's value back out (the Revert of the editor's details form), so the key is absent and the object
   * shows its scan's value again. Values only, never `null`: apply it with applyFactsPatch().
   */
  facts?: ObjectFacts
  /**
   * The keys of `facts` whose value is the vision model's, kept by a person (EditPatch.factSources): 'vision'. A key of
   * `facts` not named here is the person's own. Pass it to applyFactsPatch() with `facts`.
   */
  factSources?: ObjectFactSources
  /** The person's own fields (EditPatch.fields), as the patches left them: a later `null` removes a key. */
  fields?: TagFields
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

/** The text fields a patch can set or clear. `category` and `notes` are typed as text, but the route keeps a `null`. */
const TEXT_FIELDS = ['category', 'label', 'notes', 'description'] as const

/**
 * The fields resolved so far with one patch folded in. Per text field:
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
function foldTag(resolved: ResolvedThingTag, patch: EditPatch): ResolvedThingTag {
  const next: ResolvedThingTag = { ...resolved }
  for (const field of TEXT_FIELDS) {
    const value = (patch as { [K in typeof field]?: string | null })[field]
    if (value === null) delete next[field]
    else if (typeof value === 'string' && value) next[field] = value
    // The description's source goes with it: the vision model's when the patch says so, else the person's.
    if (field === 'description' && (value === null || (typeof value === 'string' && value))) {
      if (value && patch.descriptionSource === 'vision') next.descriptionSource = 'vision'
      else delete next.descriptionSource
    }
  }
  const patchFacts = patch.facts
  if (patchFacts && typeof patchFacts === 'object' && !Array.isArray(patchFacts)) {
    const facts: Record<string, unknown> = { ...(next.facts ?? {}) }
    const sources: ObjectFactSources = { ...(next.factSources ?? {}) }
    for (const key of OBJECT_FACT_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(patchFacts, key)) continue
      const value = patchFacts[key]
      if (value === undefined) continue
      if (value === null) delete facts[key]
      else facts[key] = Array.isArray(value) ? [...value] : value && typeof value === 'object' ? { ...value } : value
      if (value !== null && patch.factSources?.[key] === 'vision') sources[key] = 'vision'
      else delete sources[key]
    }
    if (Object.keys(facts).length > 0) next.facts = facts as ObjectFacts
    else delete next.facts
    if (Object.keys(sources).length > 0) next.factSources = sources
    else delete next.factSources
  }
  const patchFields = patch.fields
  if (patchFields && typeof patchFields === 'object' && !Array.isArray(patchFields)) {
    const fields = applyTagFieldsPatch(next.fields, patchFields)
    if (fields) next.fields = fields
    else delete next.fields
  }
  return next
}

// ─── A Thing's sightings, in order ──────────────────────────────────────────

/** When a sighting was made, as a number; a sighting with no usable time is older than any that has one. */
function sightingTime(sighting: Pick<ThingObservation, 'observedAt'>): number {
  const time = Date.parse(sighting.observedAt ?? '')
  return Number.isNaN(time) ? -Infinity : time
}

/** The sighting made last: by the time its scan was captured, and of equal times the one filed first. */
export function latestSighting<T extends Pick<ThingObservation, 'observedAt'>>(sightings: readonly T[]): T | undefined {
  let latest: T | undefined
  for (const sighting of sightings) {
    if (!latest || sightingTime(sighting) > sightingTime(latest)) latest = sighting
  }
  return latest
}

/** The sighting made first: by the time its scan was captured, and of equal times the one filed first. */
export function earliestSighting<T extends Pick<ThingObservation, 'observedAt'>>(sightings: readonly T[]): T | undefined {
  let earliest: T | undefined
  for (const sighting of sightings) {
    if (!earliest || sightingTime(sighting) < sightingTime(earliest)) earliest = sighting
  }
  return earliest
}

/** Oldest first, and of equal times the one filed first at the end, so it has the last word, as `latestSighting` picks it. */
function oldestFirst<T extends Pick<ThingObservation, 'observedAt'>>(sightings: readonly T[]): T[] {
  return sightings.map((sighting, filed) => ({ sighting, filed }))
    // Two sightings with no time differ by NaN, which `||` passes over.
    .sort((a, b) => (sightingTime(a.sighting) - sightingTime(b.sighting)) || (b.filed - a.filed))
    .map(({ sighting }) => sighting)
}

// ─── The one reading of a person's edits ────────────────────────────────────

/** A scan as the edits are read against it: its patches (by id or file name) and where it stands in the Place. */
export interface EditedScan {
  scanId: string
  filename: string
  localToWorld?: readonly number[] | null
}

/** The world records the edits are read from. */
export interface EditedWorld {
  things?: readonly Thing[]
  thingObservations?: readonly ThingObservation[]
  editPatches?: readonly EditPatch[]
}

export interface ResolvedEdit {
  /** The fields a person set; one they cleared is absent. */
  tag: ResolvedThingTag
  /** A person moved it. */
  moved: boolean
  /** Where they put it, in the Place frame: absent when nobody moved it, or the move was saved without saying where. */
  position?: Vec3
}

/** One object of one scan. */
export interface ResolvedObject extends ResolvedEdit {
  scanId: string
  /** Its node's name in the scan's GLB (the editor calls it `<scanId>:<name>:lod`), or a hand-added object's whole id. */
  name: string
  hidden: boolean
  /** The Thing this object is a sighting of: `tag`, `moved` and `position` are then the Thing's. */
  thingId?: string
  /**
   * The object's own last move that still stands, as the editor saved it (the patch's `transform`): the local transform of
   * the node the editor moved, which the Memory push and the world export place the tag from (src/shared/object-move.ts).
   * From its own patches only, also for a Thing's object. A hand-added object's create is not a move.
   */
  move?: TransformPatch
}

export interface ResolvedThing extends ResolvedEdit {
  thing: Thing
  /** Its sightings in these scans that still show, in the order they are filed (`latestSighting` picks the newest). */
  sightings: ThingObservation[]
  /** Its sightings in these scans that a person hid or deleted. */
  hidden: ThingObservation[]
  /** A person hid or deleted every sighting of it that these scans hold. */
  gone: boolean
}

export interface ResolvedEdits {
  /** By thingId. */
  things: Map<string, ResolvedThing>
  /** By `objectKey`: every object that a patch or a sighting names. */
  objects: Map<string, ResolvedObject>
}

/** An object's name from any id it goes by: an older patch named the GLB node (`chair_001`), a newer one its LOD. */
function objectName(scanId: string, targetId: string): string {
  const prefix = `${scanId}:`
  return targetId.startsWith(prefix) && targetId.endsWith(':lod') ? targetId.slice(prefix.length, -':lod'.length) : targetId
}

/** The key of one object of one scan in `ResolvedEdits.objects`, from its node name or any id a patch gives it. */
export function objectKey(scanId: string, targetId: string): string {
  return `${scanId}\n${objectName(scanId, targetId)}`
}

/**
 * The Things' moves whose object's move was undone. A moved object that is a sighting of a Thing is saved as two patches,
 * its own and the Thing's at the same spot in the scan (moveThingWith, src/viewer/viewer.ts), and an undo names the
 * object's alone (src/world/object-revert.ts). An undo that was itself undone takes nothing back.
 */
function undoneThingMoves(patches: readonly EditPatch[]): ReadonlySet<string> {
  const undone = new Set<string>()
  for (let i = patches.length - 1; i >= 0; i--) {
    const patch = patches[i]!
    if (patch.revertsPatchId !== undefined && !undone.has(patch.patchId)) undone.add(patch.revertsPatchId)
  }
  const out = new Set<string>()
  if (undone.size === 0) return out
  // Each object's latest move up to here in the log.
  const moves = new Map<string, EditPatch>()
  for (const patch of patches) {
    const at = patch.transform?.scanPosition
    if (!at || patch.revertsPatchId !== undefined) continue
    if (patch.scope === 'object') {
      moves.set(objectKey(patch.scanId ?? '', patch.targetId), patch)
    } else if (patch.scope === 'thing' && patch.originTargetId) {
      const move = moves.get(objectKey(patch.scanId ?? '', patch.originTargetId))
      const put = move?.transform?.scanPosition
      if (move && put && undone.has(move.patchId) && put.x === at.x && put.y === at.y && put.z === at.z) out.add(patch.patchId)
    }
  }
  return out
}

/**
 * Reads a person's edits against the given scans; a sighting or an object patch of any other scan is not read.
 *
 * **A Thing** takes the object edits of all its sightings, oldest scan first, then its own (scope 'thing') edits, each in
 * log order. So a name typed on an earlier walk's object holds once a later walk sees the same thing, a later walk's
 * clear (`null`) takes it out, and the Thing's own edit has the last word. A sighting a person hid or deleted gives
 * nothing.
 *
 * **An object** no Thing holds takes its own object edits, and those of a Thing the world no longer holds that were made
 * on it.
 *
 * **A move** is where the latest of those edits says the thing was put: an object's `transform.scanPosition` (or a
 * hand-added object's translation), a Thing's `transform.position`. The desktop editor's Thing patch carries both: its
 * `scanPosition`, in its scan's frame, wins while that scan is read, so the Thing follows the scan's placement. A move
 * saved before objects recorded a position says only that the thing moved. **An undo of a move** (`revertsPatchId`,
 * planObjectRevert in src/world/object-revert.ts) puts back where the object stood before that move: not moved, for its
 * first one, though the undo carries the place its scan gave it. A Thing's move saved with that one (the desktop editor
 * saves both, {@link undoneThingMoves}) goes with it.
 */
export function resolveEdits(world: EditedWorld, scans: readonly EditedScan[]): ResolvedEdits {
  const things = world.things ?? []
  const patches = world.editPatches ?? []
  const thingIds = new Set(things.map((thing) => thing.thingId))

  // Each object's own patches, in log order.
  const own = new Map<string, { scanId: string; name: string; patches: EditPatch[] }>()
  const ownPatches = (scanId: string, targetId: string): EditPatch[] => {
    const key = objectKey(scanId, targetId)
    let entry = own.get(key)
    if (!entry) own.set(key, entry = { scanId, name: objectName(scanId, targetId), patches: [] })
    return entry.patches
  }
  const placements = new Map<string, number[]>()
  // The same matrices under each name a patch gives its scan.
  const frames = new Map<string, number[]>()
  for (const scan of scans) {
    const matrix = scan.localToWorld
    const placement = matrix?.length === 16 && matrix.every(Number.isFinite) ? [...matrix] : identityMatrix()
    placements.set(scan.scanId, placement)
    frames.set(scan.scanId, placement).set(scan.filename, placement)
    for (const patch of patchesForScan(patches, scan)) {
      if (patch.scope === 'object') {
        if ((!patch.scanId || patch.scanId === scan.scanId) && typeof patch.targetId === 'string') ownPatches(scan.scanId, patch.targetId).push(patch)
      } else if (patch.scope === 'thing' && patch.scanId === scan.scanId && patch.originTargetId && !thingIds.has(patch.targetId)) {
        ownPatches(scan.scanId, patch.originTargetId).push(patch)
      }
    }
  }

  /** Where an object stood, as the fold keeps it from before each of its moves, for an undo of that move. */
  type Stand = { moved: boolean; position?: Vec3; move?: TransformPatch }
  type Folding = ResolvedEdit & { hidden: boolean; move?: TransformPatch }

  /**
   * One object patch folded into what is known of an object, or of the Thing it is a sighting of. `stood` holds, by
   * patchId, where `state` stood before each move folded into it.
   */
  const fold = (state: Folding, stood: Map<string, Stand>, patch: EditPatch, scanId: string): void => {
    state.tag = foldTag(state.tag, patch)
    if (patch.scope !== 'object') return
    if (typeof patch.visible === 'boolean') state.hidden = !patch.visible
    const undone = patch.revertsPatchId === undefined ? undefined : stood.get(patch.revertsPatchId)
    // A create's place is where the object starts, not a move of it.
    const move = patch.create ? undefined : patch.transform
    if (!undone && !move?.matrix && !move?.scanPosition && !move?.position) return
    stood.set(patch.patchId, {
      moved: state.moved,
      ...(state.position ? { position: state.position } : {}),
      ...(state.move ? { move: state.move } : {}),
    })
    if (undone) {
      state.moved = undone.moved
      if (undone.position) state.position = undone.position
      else delete state.position
      if (undone.move) state.move = undone.move
      else delete state.move
      return
    }
    state.move = move
    // A bare translation says where a node was saved, not where the object stands: only a hand-added object's is read below.
    if (!move?.matrix && !move?.scanPosition) return
    state.moved = true
    // A hand-added object's node is a child of its scan's root, so its translation is where it stands.
    const at = move.scanPosition ?? (isUserObjectTargetId(patch.targetId, scanId) ? move.position : undefined)
    if (at) state.position = transformPoint(placements.get(scanId)!, at)
  }

  const objects = new Map<string, ResolvedObject>()
  for (const [key, { scanId, name, patches: list }] of own) {
    const object: ResolvedObject = { scanId, name, tag: {}, moved: false, hidden: false }
    const stood = new Map<string, Stand>()
    for (const patch of list) fold(object, stood, patch, scanId)
    objects.set(key, object)
  }

  const sightingsByThing = buildThingObservationIndex((world.thingObservations ?? []).filter((sighting) => placements.has(sighting.scanId)))
  const thingPatches = new Map<string, EditPatch[]>()
  for (const patch of patches) {
    if (patch.scope !== 'thing' || !thingIds.has(patch.targetId)) continue
    const list = thingPatches.get(patch.targetId)
    if (list) list.push(patch)
    else thingPatches.set(patch.targetId, [patch])
  }

  const takenBack = undoneThingMoves(patches)
  const resolvedThings = new Map<string, ResolvedThing>()
  for (const thing of things) {
    const all = sightingsByThing.get(thing.thingId) ?? []
    const hiddenKeys = new Set(all.map((sighting) => objectKey(sighting.scanId, sighting.targetId)).filter((key) => objects.get(key)?.hidden))
    const isHidden = (sighting: ThingObservation): boolean => hiddenKeys.has(objectKey(sighting.scanId, sighting.targetId))
    const shown = all.filter((sighting) => !isHidden(sighting))
    const state: Folding = { tag: {}, moved: false, hidden: false }
    const stood = new Map<string, Stand>()
    for (const sighting of oldestFirst(shown)) {
      for (const patch of own.get(objectKey(sighting.scanId, sighting.targetId))?.patches ?? []) fold(state, stood, patch, sighting.scanId)
    }
    for (const patch of thingPatches.get(thing.thingId) ?? []) {
      state.tag = foldTag(state.tag, patch)
      const local = patch.transform?.scanPosition
      const frame = local && patch.scanId ? frames.get(patch.scanId) : undefined
      const at = local && frame ? transformPoint(frame, local) : patch.transform?.position
      if (!at || takenBack.has(patch.patchId)) continue
      state.moved = true
      state.position = { x: at.x, y: at.y, z: at.z }
    }
    const edit: ResolvedEdit = { tag: state.tag, moved: state.moved, ...(state.position ? { position: state.position } : {}) }
    const hidden = all.filter(isHidden)
    resolvedThings.set(thing.thingId, { ...edit, thing, sightings: shown, hidden, gone: shown.length === 0 && hidden.length > 0 })
    for (const sighting of all) {
      const key = objectKey(sighting.scanId, sighting.targetId)
      const move = objects.get(key)?.move
      objects.set(key, {
        ...edit,
        scanId: sighting.scanId,
        name: objectName(sighting.scanId, sighting.targetId),
        hidden: isHidden(sighting),
        thingId: thing.thingId,
        ...(move ? { move } : {}),
      })
    }
  }

  return { things: resolvedThings, objects }
}

// ─── One scan's patches ─────────────────────────────────────────────────────

/**
 * The world's patches as one scan replays them: a patch that named the scan by its file name is this scan's too, so a
 * reader that compares scan ids reads it as one.
 */
export function patchesForScan(patches: readonly EditPatch[], scan: { scanId: string; filename: string }): EditPatch[] {
  return patches.map((patch) => (patch.scanId === scan.filename ? { ...patch, scanId: scan.scanId } : patch))
}

/**
 * The patches with every object patch of scan `scanId` under its object's own id. `editTargetIdOf` takes the id a patch
 * names to the id of that object's edit target (in the editor, resolveEditTarget of the node with that id), or gives
 * null when the scan has no object with the id. An old patch named the labelled node of an optimized GLB, and a newer
 * one names its LOD: under one id, resolveEdits folds them in log order, so a later clear takes out an earlier value
 * whichever id set it.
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
