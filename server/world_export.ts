/**
 * Whole-Place glTF export: the composer behind the `export-world` WorldJob.
 *
 * One glTF scene, in the Place frame:
 *   - one node per scan that has a GLB, named by the scan's name, whose matrix
 *     is `scan.localToWorld`. The scan's own default scene hangs under it,
 *     unchanged, so every node the scan already carries keeps its provenance.
 *   - one node per Thing, named `<canonicalLabel>-<last six of thingId>`,
 *     translated to `thing.position` (already in the Place frame, see the
 *     thing-correspondence job), with extras
 *     `{ tagId, thingId, label, observationCount, scanIds }`.
 *   - scene extras `{ worldId, frame: 'place', exportedAt, scanCount,
 *     thingCount, missingScans, axes, georeference }`. `georeference` is where
 *     the Place is on Earth (src/world/georef.ts `georeferenceBlock`: the origin,
 *     its height with what it is measured from (`origin.altitudeM` is ellipsoidal
 *     or null; a geoid height is `orthometricHeight`, with its model),
 *     the TRUE bearing of the Place frame's +Z, how sure each is, who set it and
 *     whether a person confirmed it, and the convention in words) or an explicit
 *     `null`: a Place with no georeference says so, and a consumer must not read
 *     its coordinates as geographic. `axes` is what the world declares its scene
 *     axes to be: `z: 'south'` is the right-handed scene of ADR 0015 (scene =
 *     east, up, -north), and `z: 'north'` is an older world whose GPS-placed scans
 *     are mirrored. The matrices above are in these axes, in metres from the
 *     origin, never in latitude and longitude (a glTF position is a float32).
 *   - each scan's tags as people left them in the editor (src/shared/scan-object-edits.ts): a hidden tag is left
 *     out, an edited one carries the person's label, category, notes, description, facts and fields in its extras, a
 *     moved one sits where it was moved, and an object added by hand is a node of its own. The scan node's extras then
 *     name the last patch laid over it (`editRevision`).
 *   - each scan node's extras say how the scan was placed, when the world does
 *     (`placementSource`: `'georeference'` is carried by the Place's georeference and
 *     is as sure as its `placementUncertaintyM`; `'place-frame'` has a place in the
 *     Place and none on Earth; `'gps-compass'` and `'grid'` are not in the Place frame,
 *     and a grid slot is not a position at all), `placementStale` when the Place's
 *     location changed after a person moved the scan, and `placedByHand` when a
 *     person placed it, whatever put it there before. The scene's `georeference`
 *     describes the Place frame: without these a reader cannot tell a scan it carries
 *     from one that stands beside it.
 *   - with `includeGeoPose` (off by default, an export asks for it) the scene
 *     extras also carry `geopose`: the Place's origin and heading as an OGC
 *     GeoPose Basic-Quaternion, with its accuracy and provenance beside it
 *     (`toGeoPoseBasicQuaternion`). `geopose.meta.hSource` is `'ellipsoid'` only
 *     when the record has an ellipsoidal height; otherwise `h` is a nominal 0.
 *
 * A scan whose GLB is not supplied is never dropped silently: its scanId is
 * listed in `missingScans`, written to the scene extras, and warned about.
 *
 * This module does no file I/O. The job runner in server/main.ts reads each
 * scan GLB the way the viewer does and writes the returned bytes, so the
 * composer is testable on its own (tests/unit/server/world_export.test.ts).
 *
 * Merging uses `mergeDocuments` from @gltf-transform/functions. Core only has
 * per-property `copy`/`clone`, which keep references into the source document;
 * `mergeDocuments` is the installed facility that copies a whole document in
 * and leaves the source untouched. pipeline.ts already imports that package.
 *
 * Reuses the existing domain types (ADR 0001): WorldProject, ScanManifest,
 * Thing and ThingObservation from src/world/types.ts. Nothing new is defined
 * here except the result shape.
 */
import { Document, type mat4, type Node as GltfNode, NodeIO, type Scene } from '@gltf-transform/core'
import { ALL_EXTENSIONS, KHRDracoMeshCompression } from '@gltf-transform/extensions'
import { mergeDocuments, prune, unpartition } from '@gltf-transform/functions'
import { getGltfReadIO } from './pipeline.ts'
import { georeferenceBlock, placeGeorefVersion, toGeoPoseBasicQuaternion } from '../src/world/georef.ts'
import { isHandPlaced } from '../src/world/scan-hand-placement.ts'
import { isObjectId } from '../src/shared/object-id.ts'
import { type ObjectEdit, type ScanObjectEdits, scanObjectEdits } from '../src/shared/scan-object-edits.ts'
import { resolveThingEditsForWorld } from '../src/shared/thing_tags.ts'
import { applyFactsPatch, isFactsEmpty } from '../src/shared/object-facts.ts'
import { applyTagFieldsPatch, readTagFields } from '../src/shared/tag-fields.ts'
import { isTriangleMode, movedTagMatrix, type TagNodeFrames } from '../src/shared/object-move.ts'
import type { EditPatch, ScanManifest, Thing, ThingObservation, Vec3, WorldProject } from '../src/world/types.ts'

export interface WorldExportResult {
  /** The `.world.glb` file contents. */
  bytes: Uint8Array
  /** Scans whose GLB was supplied, and so is in the file. */
  scanCount: number
  /** Thing nodes written. */
  thingCount: number
  /** scanIds of scans with no GLB supplied, in world order. */
  missingScans: string[]
  /** Human-readable notes for the job result: missing scans, empty output, unusable data. */
  warnings: string[]
}

export interface ComposeWorldExportOptions {
  /** The one timestamp shared by the whole export. Defaults to now. */
  exportedAt?: string
  /**
   * Also write the Place's georeference as an OGC GeoPose (Basic-Quaternion) in the scene extras. Off unless asked: an export job
   * asks with `payload.includeGeoPose`. Ignored for a Place with no georeference, which has no pose to give.
   */
  includeGeoPose?: boolean
}

const IDENTITY_MATRIX: mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

/** What a scan node says of how it was placed: only what the world knows, so a world from before placements were recorded writes none of it. */
function placementExtras(scan: ScanManifest, patches: readonly EditPatch[]): Record<string, unknown> {
  const extras: Record<string, unknown> = {}
  if (scan.placementSource !== undefined) {
    extras['placementSource'] = scan.placementSource
    extras['placementUncertaintyM'] = scan.placementUncertaintyM ?? null
  }
  if (scan.placementStale === true) extras['placementStale'] = true
  if (isHandPlaced(patches, scan)) extras['placedByHand'] = true
  return extras
}

/**
 * Reads one scan GLB as it is stored on disk.
 *
 * The optimizer's output is quantized and Draco-compressed (pipeline.ts), so
 * the decoder must be registered, and so must every extension: glTF-Transform
 * silently drops an extension the IO has not registered, at read time. The
 * IO is the one read-only setup every stage shares (getGltfReadIO,
 * server/pipeline.ts), as panoptic_lift.ts uses it.
 */
export function readScanGlb(bytes: Uint8Array): Promise<Document> {
  return getGltfReadIO().then((io) => io.readBinary(bytes))
}

/**
 * Builds the whole-Place glTF for `world`. `scanGlbs` maps each scanId to its
 * already-read GLB document; a scan absent from the map is reported missing.
 * The source documents are not modified.
 */
export async function composeWorldExport(
  world: WorldProject,
  scanGlbs: ReadonlyMap<string, Document>,
  options: ComposeWorldExportOptions = {},
): Promise<WorldExportResult> {
  const exportedAt = options.exportedAt ?? new Date().toISOString()
  const warnings: string[] = []
  const missingScans: string[] = []

  const doc = new Document()
  const scene = doc.createScene(world.name)
  doc.getRoot().setDefaultScene(scene)

  let scanCount = 0
  for (const scan of world.scans) {
    const label = scanLabel(scan)
    const source = scanGlbs.get(scan.scanId)
    if (!source) {
      missingScans.push(scan.scanId)
      warnings.push(`No GLB for scan "${label}" (${scan.scanId}); it is listed in missingScans and is not in this export.`)
      continue
    }
    scanCount += 1
    const root = doc.createNode(label)
      .setMatrix(scanMatrix(scan, label, warnings))
      .setExtras({
        scanId: scan.scanId,
        sessionId: scan.sessionId,
        filename: scan.filename,
        capturedAt: scan.capturedAt,
        ...placementExtras(scan, world.editPatches ?? []),
      })
    scene.addChild(root)
    attachScanGeometry(doc, root, source, label, warnings)
    // What people did to the scan's tags in the editor is what the file holds (TAM-2). The source document is untouched:
    // only the copy under `root` is changed.
    const edits = scanObjectEdits(world, scan)
    if (edits.revision) {
      applyObjectEdits(doc, root, edits)
      root.setExtras({ ...root.getExtras(), editRevision: edits.revision })
    }
  }

  const observationsByThing = groupObservations(world.thingObservations)
  // A Thing relabelled or moved in the Things tab is exported as it was left (resolveThingEditsForWorld, TAM-2).
  const thingEdits = resolveThingEditsForWorld(world.editPatches ?? [], world.things)
  let thingCount = 0
  for (const thing of world.things) {
    const edit = thingEdits.get(thing.thingId)
    const position = edit?.position ?? thing.position
    const thingLabel = edit?.label ?? thing.canonicalLabel
    if (!isFinitePoint(position)) {
      warnings.push(`Thing ${thing.thingId} has no finite position; it is not in this export.`)
      continue
    }
    const { observationCount, scanIds } = thingProvenance(thing, observationsByThing.get(thing.thingId) ?? [])
    const node = doc.createNode(`${thingLabel}-${thing.thingId.slice(-6)}`)
      .setTranslation([position.x, position.y, position.z])
      .setExtras({
        tagId: thing.thingId,
        thingId: thing.thingId,
        label: thingLabel,
        observationCount,
        scanIds,
        // What its observations say it is (server/thing_match.ts merges them): Companion Memory's names and units, with
        // where each fact came from. A person's own edits to the objects it was seen as are on those objects' nodes.
        ...(thing.description ? { description: thing.description } : {}),
        ...(thing.facts ? { facts: thing.facts, factSources: thing.factSources ?? {} } : {}),
      })
    scene.addChild(node)
    thingCount += 1
  }

  if (scanCount === 0) {
    warnings.push(world.scans.length === 0
      ? 'This world has no scans, so the export holds only its Things.'
      : 'No scan GLB was available, so the export holds only its Things.')
  }

  // glTF does not allow an empty scene node list, and glTF-Transform writes one
  // as `nodes: []`. A Place with no scan GLBs and no Things gets one bare node,
  // named for the Place, so the file stays valid. It is never added otherwise.
  if (scene.listChildren().length === 0) {
    scene.addChild(doc.createNode(world.name).setExtras({ worldId: world.worldId, placeholder: true }))
  }

  scene.setExtras({
    worldId: world.worldId,
    frame: 'place',
    exportedAt,
    scanCount,
    thingCount,
    missingScans,
    axes: world.localFrame?.axes ?? null,
    georeference: georeferenceBlock(world.georeference, placeGeorefVersion(world)),
    ...(options.includeGeoPose && world.georeference ? { geopose: toGeoPoseBasicQuaternion(world.georeference) } : {}),
  })

  // mergeDocuments copies every node of a source, including any that no scene
  // draws, and dropped scenes leave their nodes behind too. Only nodes that
  // hang off this scene's graph are kept. Each kept node has the Scene or a
  // parent node as its parent, so it survives; keepLeaves stops prune from
  // trimming childless nodes, which Things and empty scan roots are.
  // GLB allows at most one buffer, and each merged scan brought its own.
  await doc.transform(
    prune({ keepAttributes: true, keepLeaves: true, keepExtras: false, keepSolidTextures: true }),
    unpartition(),
  )
  // mergeDocuments lists each scan's Draco extension on `doc`, but the geometry
  // was decoded on read, so there is nothing left for it to describe. A writer
  // that finds it listed refuses to run without a Draco encoder. Dropping it
  // here, on the target, writes the decoded geometry and leaves the sources alone.
  for (const extension of doc.getRoot().listExtensionsUsed()) {
    if (extension.extensionName === KHRDracoMeshCompression.EXTENSION_NAME) extension.dispose()
  }
  const bytes = await new NodeIO().registerExtensions(ALL_EXTENSIONS).writeBinary(doc)
  return { bytes, scanCount, thingCount, missingScans, warnings }
}

function scanLabel(scan: ScanManifest): string {
  return scan.name || scan.filename
}

/**
 * The scan's matrix in the Place frame. Anything that is not 16 finite numbers
 * is not a placement. The viewer leaves such a root at identity (`applyMatrix`
 * in viewer.ts returns early for a wrong length), and so does this, with a
 * warning.
 */
function scanMatrix(scan: ScanManifest, label: string, warnings: string[]): mat4 {
  const m = scan.localToWorld
  if (m.length === 16 && m.every(Number.isFinite)) return m as mat4
  warnings.push(`Scan "${label}" has no usable localToWorld; it is placed at the Place origin.`)
  return IDENTITY_MATRIX
}

/**
 * Moves the scan's default scene under its root node. `mergeDocuments` copies
 * the source's scenes into `doc`; `addChild` takes each child out of the copied
 * scene, which is then disposed, so `doc` ends up with one scene graph for the
 * whole Place.
 *
 * Only the default scene is drawn, matching the viewer, which takes
 * `gltf.scene`. Any other scene in the source is left out and warned about.
 */
function attachScanGeometry(
  doc: Document,
  root: GltfNode,
  source: Document,
  label: string,
  warnings: string[],
): void {
  const sourceRoot = source.getRoot()
  const sourceScenes = sourceRoot.listScenes()
  const sourceDefault = sourceRoot.getDefaultScene() ?? sourceScenes[0] ?? null
  const copies = mergeDocuments(doc, source)

  if (!sourceDefault) {
    warnings.push(`Scan "${label}" GLB has no scene, so its geometry is empty in this export.`)
  }
  for (const sourceScene of sourceScenes) {
    const copy = copies.get(sourceScene) as Scene | undefined
    if (!copy) continue
    if (sourceScene === sourceDefault) {
      for (const child of copy.listChildren()) root.addChild(child)
    }
    copy.dispose()
  }
  if (sourceScenes.length > 1) {
    warnings.push(`Scan "${label}" GLB has ${sourceScenes.length} scenes; only its default scene is exported, as the viewer draws it.`)
  }
}

/** A tag or detection node: one with a label of its own and no labelled ancestor below the scan root (collectDetections). */
function tagNodesUnder(root: GltfNode): GltfNode[] {
  const found: GltfNode[] = []
  const walk = (node: GltfNode, labelledAbove: boolean): void => {
    const labelled = Boolean((node.getExtras() as Record<string, unknown>)['label'])
    if (labelled && !labelledAbove) found.push(node)
    for (const child of node.listChildren()) walk(child, labelledAbove || labelled)
  }
  for (const child of root.listChildren()) walk(child, false)
  return found
}

/** A tag node's extras with a person's edit laid over them, as the editor shows it. `moved`: their move was applied. */
function editedExtras(extras: Record<string, unknown>, edit: ObjectEdit, moved = false): Record<string, unknown> {
  const next: Record<string, unknown> = { ...extras }
  if (edit.label) {
    next['label'] = edit.label
    next['labelSource'] = 'user'
  }
  if (edit.category) next['category'] = edit.category
  if (edit.notes) next['notes'] = edit.notes
  if (edit.description) next['description'] = edit.description
  if (edit.facts) {
    const base = { facts: (extras['facts'] ?? {}) as Record<string, never>, sources: (extras['factSources'] ?? {}) as Record<string, never> }
    const applied = applyFactsPatch(base, edit.facts)
    if (isFactsEmpty(applied.facts)) {
      delete next['facts']
      delete next['factSources']
    } else {
      next['facts'] = applied.facts
      next['factSources'] = applied.sources
    }
  }
  if (edit.fields) {
    // Over the scan's own fields key by key, as the editor shows them (src/viewer/object-edits.ts) and the Memory push
    // sends them: the scan's other keys stay (TAM-6).
    const fields = applyTagFieldsPatch(readTagFields(extras['fields']), edit.fields)
    if (fields) next['fields'] = fields
    else delete next['fields']
  }
  if (moved) next['movedByHand'] = true
  return next
}

/** Whether `node` holds a mesh three's GLTFLoader loads as a Mesh: one primitive, of triangles. */
function holdsTriangleMesh(node: GltfNode): boolean {
  const primitives = node.getMesh()?.listPrimitives() ?? []
  return primitives.length === 1 && isTriangleMode(primitives[0]!.getMode())
}

/**
 * The local matrices a tag node's move is read against (src/shared/object-move.ts): its own, and the child holding its
 * mesh when it holds none (an optimized GLB), found as the editor finds it (resolveDetectionMesh, src/viewer/detections.ts).
 */
function tagNodeFrames(node: GltfNode): TagNodeFrames {
  const geometry = holdsTriangleMesh(node) ? undefined : node.listChildren().find(holdsTriangleMesh)
  return { node: [...node.getMatrix()], geometry: geometry ? [...geometry.getMatrix()] : null }
}

/**
 * Lays people's edits over the copy of one scan's tags under `root`: a hidden tag (the editor's Delete) is left out, an
 * edited one carries the person's values in its extras, a moved one sits where they put it, and an object added by hand
 * is a node of its own at its place in the scan, with its label and fields in its extras.
 */
function applyObjectEdits(doc: Document, root: GltfNode, edits: ScanObjectEdits): void {
  for (const node of tagNodesUnder(root)) {
    const extras = node.getExtras() as Record<string, unknown>
    const key = isObjectId(extras['objectId']) ? extras['objectId'] : node.getName()
    const edit = edits.byKey.get(key)
    if (!edit) continue
    if (edit.hidden) {
      node.dispose()
      continue
    }
    // The whole move, its rotation and scale too, in the tag node's own frame (movedTagMatrix).
    const moved = edit.move ? movedTagMatrix(tagNodeFrames(node), edit.move) : null
    if (moved) node.setMatrix(moved as mat4)
    node.setExtras(editedExtras(extras, edit, moved !== null))
  }
  for (const added of edits.added) {
    const node = doc.createNode(added.label)
    if (added.matrix) node.setMatrix(added.matrix as mat4)
    else node.setTranslation([added.position.x, added.position.y, added.position.z])
    node.setExtras(editedExtras({
      objectId: added.targetId,
      objectType: 'detection',
      label: added.label,
      origin: 'user',
      labelSource: 'user',
      addedByHand: true,
      ...(added.placedFrom ? { placedFrom: added.placedFrom } : {}),
    }, { ...added.edit, label: undefined, move: undefined }))
    root.addChild(node)
  }
}

function isFinitePoint(p: Vec3): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)
}

function groupObservations(observations: ThingObservation[]): Map<string, ThingObservation[]> {
  const byThing = new Map<string, ThingObservation[]>()
  for (const observation of observations) {
    const list = byThing.get(observation.thingId)
    if (list) list.push(observation)
    else byThing.set(observation.thingId, [observation])
  }
  return byThing
}

/**
 * Observation count and contributing scans for one Thing. Read from its
 * ThingObservation rows; a Thing with no rows falls back to the two scans the
 * Thing itself records as first and last seen.
 */
function thingProvenance(thing: Thing, rows: ThingObservation[]): { observationCount: number; scanIds: string[] } {
  if (rows.length === 0) {
    return {
      observationCount: 0,
      scanIds: [...new Set([thing.firstSeenScanId, thing.lastSeenScanId])],
    }
  }
  return {
    observationCount: rows.length,
    scanIds: [...new Set(rows.map((row) => row.scanId))],
  }
}
