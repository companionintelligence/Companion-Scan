/**
 * What people did to one scan's tags in the editor, resolved from the world's patch log (TAM-2): for the Memory push
 * (server/memory_push.ts) and the world export (server/world_export.ts), which used to read only what the capture
 * uploaded. A tag renamed, noted, described, given facts or fields of its own, moved, hidden (the editor's Delete) or added
 * by hand is sent and exported as the person left it.
 *
 * The rules are the editor's own, so all three agree: text fields, facts and fields fold through
 * resolveThingTagsForScan (src/shared/thing_tags.ts), Things-tab patches included; visibility and moves are the object's
 * own patches replayed in order, as applyStoredPatches in src/viewer/viewer.ts replays them; objects added by hand are
 * userObjectsForScan's. An object is keyed as the exporters key it (src/shared/object-id.ts): its objectId, or for a scan
 * exported before objectIds were stable, its node's name.
 *
 * The Memory push names the version it sends by `scanRevision`: the last patch to the scan's tags, or to the scan itself (a
 * scope-'scan' patch: a move of the whole scan and its undo, its name and notes, its place on the map), so a scan renamed,
 * noted, moved or put on the map after it was sent reaches Memory as a new event of the same scan (G23). The world export
 * keeps `revision`, the tags' alone: the scan's placement is exported on its own (placementExtras, server/world_export.ts).
 *
 * A move is the patch's `transform` as the editor saved it: the local transform of the node the editor moved, which is
 * not always the tag's own node (src/shared/object-move.ts places the tag from it, with the scan's GLB). An undo of a move
 * puts back the move before it, and an undo of an object's first move leaves it where its scan put it: not moved, as the
 * editor shows it (TAM-14). An object added by hand sits directly under its scan, so its moves are in the scan frame.
 *
 * Node-API-free (ADR 0002).
 */
import { objectIdOfTarget } from './object-id.ts'
import { isMatrix16 } from '../world/mat4.ts'
import { patchTargetsScan } from '../world/scan-placement.ts'
import {
  buildThingObservationIndex,
  isUserObjectTargetId,
  resolveThingTagsForScan,
  type ResolvedThingTag,
  userObjectsForScan,
} from './thing_tags.ts'
import type { EditPatchCreate, ScanManifest, TransformPatch, Vec3, WorldProject } from '../world/types.ts'

export interface ObjectEdit extends ResolvedThingTag {
  /** A person hid it, which is the editor's Delete: it is not sent or exported. */
  hidden?: boolean
  /**
   * The person's last move of it that still stands, as the editor saved it (the patch's `transform`): the local transform
   * of the node the editor moved. movedTagMatrix (src/shared/object-move.ts) says where that puts the tag. An object whose
   * moves were all undone has none.
   */
  move?: TransformPatch
}

export interface AddedObject {
  /** The id the editor gave it, after `<scanId>:user-`. */
  objectId: string
  targetId: string
  label: string
  /** Where it is in the scan frame: where it was placed, or where a later move that still stands put it. */
  position: Vec3
  /** Its local matrix in the scan, rotation and scale included, when the patch that put it there saved one. */
  matrix?: number[]
  placedFrom?: EditPatchCreate['placedFrom']
  edit: ObjectEdit
}

export interface ScanObjectEdits {
  /** The edits to the scan's own tags, by objectId (or node name, for an older scan). */
  byKey: Map<string, ObjectEdit>
  /** The objects people added to the scan by hand that are still there. */
  added: AddedObject[]
  /** The last patch that changed any of this, or null when nothing did. */
  revision: string | null
  /**
   * The last patch that changed any of this or the scan itself (a scope-'scan' patch of it: a move and its undo, a rename,
   * its notes, its place on the map), or null when nothing did: the version the Memory push sends (G23).
   */
  scanRevision: string | null
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** The position a move set: the transform's `position`, or its matrix's translation. */
function movedTo(transform: TransformPatch | undefined): Vec3 | undefined {
  const position = transform?.position
  if (position && finite(position.x) && finite(position.y) && finite(position.z)) return { x: position.x, y: position.y, z: position.z }
  const matrix = transform?.matrix
  if (Array.isArray(matrix) && matrix.length === 16 && finite(matrix[12]) && finite(matrix[13]) && finite(matrix[14])) {
    return { x: matrix[12], y: matrix[13], z: matrix[14] }
  }
  return undefined
}

/** One object's visibility and moves, replayed in log order. */
interface Placement {
  hidden?: boolean
  /** The move that stands now, or none. */
  move?: TransformPatch
  /** The move that stood before each move patch, by patchId: what an undo of that patch puts back. */
  before: Map<string, TransformPatch | undefined>
}

function isEmpty(edit: ObjectEdit): boolean {
  return Object.keys(edit).length === 0
}

/** No edit at all: what a scan nobody touched resolves to. */
export function noObjectEdits(): ScanObjectEdits {
  return { byKey: new Map(), added: [], revision: null, scanRevision: null }
}

/** The edits people made to the tags of `scan` in `world`. */
export function scanObjectEdits(
  world: Pick<WorldProject, 'editPatches' | 'things' | 'thingObservations'>,
  scan: Pick<ScanManifest, 'scanId' | 'filename'>,
): ScanObjectEdits {
  const { scanId } = scan
  // A patch that named the scan by its file name is this scan's too (patchesForScan in src/viewer/viewer.ts).
  const patches = (world.editPatches ?? []).map((patch) => (patch.scanId === scan.filename ? { ...patch, scanId } : patch))
  const observationIndex = buildThingObservationIndex(world.thingObservations ?? [])
  const resolved = resolveThingTagsForScan(patches, world.things ?? [], observationIndex, scanId)

  const placement = new Map<string, Placement>()
  let revision: string | null = null
  let scanRevision: string | null = null
  const thingsOfScan = new Set(
    (world.thingObservations ?? []).filter((observation) => observation.scanId === scanId).map((observation) => observation.thingId),
  )
  for (const patch of patches) {
    if (patch.scope === 'scan') {
      // The scan itself: matched as the server and the editor match a placement (patchTargetsScan).
      if (patchTargetsScan(patch, scan)) scanRevision = patch.patchId
      continue
    }
    if (patch.scope === 'thing') {
      if (thingsOfScan.has(patch.targetId) || patch.scanId === scanId) revision = scanRevision = patch.patchId
      continue
    }
    if (patch.scope !== 'object') continue
    if (patch.scanId ? patch.scanId !== scanId : !patch.targetId.startsWith(`${scanId}:`)) continue
    revision = scanRevision = patch.patchId
    const state: Placement = placement.get(patch.targetId) ?? { before: new Map() }
    if (typeof patch.visible === 'boolean') state.hidden = !patch.visible
    // A create's place is where the object starts (userObjectsForScan), not a move.
    if (!patch.create && patch.transform && movedTo(patch.transform)) {
      // An undo (planObjectRevert, src/world/object-revert.ts) puts back the move that stood before the one it undoes; for
      // an object's first move that is none, though the undo patch carries the place the scan gave it.
      const undone = patch.revertsPatchId !== undefined && state.before.has(patch.revertsPatchId)
      const next = undone ? state.before.get(patch.revertsPatchId!) : patch.transform
      state.before.set(patch.patchId, state.move)
      state.move = next
    }
    placement.set(patch.targetId, state)
  }

  const editOf = (targetId: string): ObjectEdit => {
    const edit: ObjectEdit = { ...(resolved.get(targetId) ?? {}) }
    const state = placement.get(targetId)
    if (state?.hidden) edit.hidden = true
    if (state?.move) edit.move = state.move
    return edit
  }

  const byKey = new Map<string, ObjectEdit>()
  for (const targetId of new Set([...resolved.keys(), ...placement.keys()])) {
    if (isUserObjectTargetId(targetId, scanId)) continue
    const key = objectIdOfTarget(scanId, targetId)
    if (!key) continue
    const edit = editOf(targetId)
    if (!isEmpty(edit)) byKey.set(key, edit)
  }

  const added: AddedObject[] = []
  for (const spec of userObjectsForScan(patches, scanId)) {
    const edit = editOf(spec.targetId)
    if (edit.hidden) continue
    // The transform that placed it last: a move that stands, or else its create.
    const placedBy = edit.move ?? patches.find((patch) => patch.patchId === spec.patchId)?.transform
    const matrix = isMatrix16(placedBy?.matrix) ? [...placedBy.matrix] : undefined
    added.push({
      objectId: spec.targetId.slice(`${scanId}:user-`.length),
      targetId: spec.targetId,
      label: edit.label ?? spec.label,
      position: movedTo(edit.move) ?? spec.position,
      ...(matrix ? { matrix } : {}),
      ...(spec.placedFrom ? { placedFrom: spec.placedFrom } : {}),
      edit,
    })
  }
  return { byKey, added, revision, scanRevision }
}
