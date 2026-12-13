/**
 * What people did to one scan's tags in the editor, resolved from the world's patch log (TAM-2): for the Memory push
 * (server/memory_push.ts) and the world export (server/world_export.ts), which used to read only what the capture
 * uploaded. A tag renamed, noted, described, given facts or fields of its own, moved, hidden (the editor's Delete) or added
 * by hand is sent and exported as the person left it.
 *
 * The values are resolveEdits' (src/shared/thing_tags.ts), the one reading of a person's edits that the editor, the
 * inventory and the rest use, so all agree: a Thing takes the edits of all its sightings and its own, a hide is its
 * object's own, and a move is replayed with its undos. This module keys them as the exporters key their objects (the node's
 * objectId, or for a scan exported before objectIds were stable, its node's name), lists the objects added by hand, and
 * names the version.
 *
 * The Memory push names the version it sends by `scanRevision`: the last patch to the scan's tags (or to another sighting
 * of a Thing it holds), or to the scan itself (a scope-'scan' patch: a move of the whole scan and its undo, its name and
 * notes, its place on the map), so a scan renamed, noted, moved or put on the map after it was sent reaches Memory as a new
 * event of the same scan (G23). The world export keeps `revision`, the tags' alone: the scan's placement is exported on its
 * own (placementExtras, server/world_export.ts).
 *
 * A move is the patch's `transform` as the editor saved it: the local transform of the node the editor moved, which is
 * not always the tag's own node (src/shared/object-move.ts places the tag from it, with the scan's GLB). A Thing a person
 * put somewhere else (another scan's object, the headset) also gives its place (`position`), in this scan's frame. An object
 * added by hand sits directly under its scan, so its moves are in the scan frame.
 *
 * Node-API-free (ADR 0002).
 */
import { invertAffine } from '../world/anchor-placement.ts'
import { identityMatrix, transformPoint } from '../world/geo.ts'
import { isMatrix16 } from '../world/mat4.ts'
import { patchTargetsScan } from '../world/scan-placement.ts'
import {
  isUserObjectTargetId,
  objectKey,
  patchesForScan,
  resolveEdits,
  type ResolvedObject,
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
  /** A person moved the Thing this is a sighting of, in this scan or another. */
  movedByThing?: boolean
  /** Where they put it, in this scan's frame: absent when the move did not say where. */
  position?: Vec3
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

/** No edit at all: what a scan nobody touched resolves to. */
export function noObjectEdits(): ScanObjectEdits {
  return { byKey: new Map(), added: [], revision: null, scanRevision: null }
}

/** The edits people made to the tags of `scan` in `world`. */
export function scanObjectEdits(
  world: Pick<WorldProject, 'editPatches' | 'things' | 'thingObservations'> & { scans?: WorldProject['scans'] },
  scan: Pick<ScanManifest, 'scanId' | 'filename'> & { localToWorld?: number[] | null },
): ScanObjectEdits {
  const { scanId } = scan
  // The Things' sightings in the Place's other scans are read too: a Thing takes the edits of all of them.
  const scans = world.scans ?? []
  const read = scans.some((candidate) => candidate.scanId === scanId) ? scans : [...scans, scan]
  const resolved = resolveEdits(world, read)

  const placement = read.find((candidate) => candidate.scanId === scanId)?.localToWorld ?? scan.localToWorld
  const toScan = invertAffine(isMatrix16(placement) ? [...placement] : identityMatrix())
  const editOf = (object: ResolvedObject | undefined): ObjectEdit => {
    if (!object) return {}
    const edit: ObjectEdit = { ...object.tag }
    if (object.hidden) edit.hidden = true
    if (object.move) edit.move = object.move
    if (object.thingId && object.moved) edit.movedByThing = true
    if (object.thingId && object.position && toScan) edit.position = transformPoint(toScan, object.position)
    return edit
  }

  const byKey = new Map<string, ObjectEdit>()
  for (const object of resolved.objects.values()) {
    if (object.scanId !== scanId) continue
    // The hand-added objects are below, a name still ending ':lod' is another scan's id, and a whole scan is no tag.
    if (isUserObjectTargetId(object.name, scanId) || object.name.endsWith(':lod') || object.name === scan.filename) continue
    const edit = editOf(object)
    if (Object.keys(edit).length > 0) byKey.set(object.name, edit)
  }

  // A patch that named the scan by its file name is this scan's too (patchesForScan).
  const patches = patchesForScan(world.editPatches ?? [], scan)
  const added: AddedObject[] = []
  for (const spec of userObjectsForScan(patches, scanId)) {
    const edit = editOf(resolved.objects.get(objectKey(scanId, spec.targetId)))
    if (edit.hidden) continue
    // The transform that placed it last: a move that stands, or else its create.
    const placedBy = edit.move ?? patches.find((patch) => patch.patchId === spec.patchId)?.transform
    const position = edit.position ?? movedTo(edit.move) ?? spec.position
    let matrix = isMatrix16(placedBy?.matrix) ? [...placedBy.matrix] : undefined
    if (matrix && edit.position) matrix = [...matrix.slice(0, 12), position.x, position.y, position.z, matrix[15]!]
    added.push({
      objectId: spec.targetId.slice(`${scanId}:user-`.length),
      targetId: spec.targetId,
      label: edit.label ?? spec.label,
      position,
      ...(matrix ? { matrix } : {}),
      ...(spec.placedFrom ? { placedFrom: spec.placedFrom } : {}),
      edit,
    })
  }

  // The version. A Thing takes the object patches of all its sightings, so those of another scan's sighting count too.
  const things = new Set(
    (world.thingObservations ?? []).filter((observation) => observation.scanId === scanId).map((observation) => observation.thingId),
  )
  const sightings = new Set(
    (world.thingObservations ?? []).filter((observation) => things.has(observation.thingId))
      .map((observation) => objectKey(observation.scanId, observation.targetId)),
  )
  let revision: string | null = null
  let scanRevision: string | null = null
  for (const patch of patches) {
    if (patch.scope === 'scan') {
      // The scan itself: matched as the server and the editor match a placement (patchTargetsScan).
      if (patchTargetsScan(patch, scan)) scanRevision = patch.patchId
      continue
    }
    if (patch.scope === 'thing') {
      if (things.has(patch.targetId) || patch.scanId === scanId) revision = scanRevision = patch.patchId
      continue
    }
    if (patch.scope !== 'object') continue
    const own = patch.scanId ? patch.scanId === scanId : patch.targetId.startsWith(`${scanId}:`)
    if (own || (patch.scanId && sightings.has(objectKey(patch.scanId, patch.targetId)))) revision = scanRevision = patch.patchId
  }
  return { byKey, added, revision, scanRevision }
}
