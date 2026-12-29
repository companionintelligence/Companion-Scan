/**
 * Whole-Place glTF export: the composer behind the `export-world` WorldJob.
 *
 * One glTF scene, in the Place frame:
 *   - one node per scan that has a GLB, named by the scan's name, whose matrix
 *     is `scan.localToWorld`. The scan's own default scene hangs under it, so
 *     every node the scan already carries keeps its provenance, and the objects
 *     added to it by hand are nodes beside them.
 *   - one node per Thing, named `<label>-<last six of thingId>`, translated to
 *     where a person put it, else to `thing.position` (both in the Place frame,
 *     see the thing-correspondence job), with extras
 *     `{ tagId, thingId, label, observationCount, scanIds }`.
 *   - **What a person did is applied**, to the Thing nodes and to the scans' own
 *     nodes, as `resolveEdits` (src/shared/thing_tags.ts) reads it (the scans'
 *     through src/shared/scan-object-edits.ts): a hidden or deleted object is
 *     not in the file, and neither is a Thing whose every sighting is one; a
 *     name (with `labelSource: 'user'`), tag, notes, description, facts and the
 *     person's own fields are in the extras; a moved object stands where it was
 *     put, turned and sized as it was left (`movedByHand`; a move saved before
 *     the editor recorded where it put an object only says so). A scan node a
 *     patch reached names the last one (`editRevision`).
 *   - with `includeLayers` (off by default, an export asks for it) each scan's
 *     layers (`<base>.lidar.glb`, `<base>.splat.glb`, src/shared/scan-layers.ts)
 *     under that scan's node, each layer's node as its file has it, and the
 *     splats of the whole file within one budget; a layer left out is named in
 *     `layersLeftOut` (server/layers/export_layers.ts).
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
 *     Each scan node with a pose on Earth carries its own `geopose` too (G4,
 *     `toScanGeoPose` in src/world/scan-geo.ts): the scan's origin and the whole
 *     of its rotation, its accuracy, what it was read from (`meta.source`: a
 *     person's anchor on the map, the georeference, a phone fix and compass, or
 *     a hand placement in a registered Place) and `meta.registered`, false when
 *     the world's origin is a phone fix and every position is approximate. A scan
 *     with no pose on Earth (the grid, the Place frame of an unregistered Place,
 *     another frame, a mirrored world) carries none.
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
import { addScanTags, markSupportedPoints, withSenseNovaContext, type ScanTags } from './scan_tags.ts'
import { Document, getBounds, type mat4, type Node as GltfNode, NodeIO, type Scene } from '@gltf-transform/core'
import { KHRDracoMeshCompression } from '@gltf-transform/extensions'
import { mergeDocuments, prune, unpartition } from '@gltf-transform/functions'
import { getGltfReadIO } from './pipeline.ts'
import {
  KHR_GAUSSIAN_SPLATTING,
  SCAN_GLTF_EXTENSIONS,
  documentHasSplats,
  nestedSplatExtensions,
  writeScanGlb,
} from './layers/khr_gaussian_splatting.ts'
import {
  EXPORT_SPLAT_BUDGET,
  attachScanLayers,
  settleSplatExtension,
  type ExportLayerSource,
  type ExportSplatBudget,
  type LayerLeftOut,
} from './layers/export_layers.ts'
import { georeferenceBlock, placeGeorefVersion, toGeoPoseBasicQuaternion } from '../src/world/georef.ts'
import { applyFactsPatch } from '../src/shared/object-facts.ts'
import { resolveEdits, type ResolvedThingTag } from '../src/shared/thing_tags.ts'
import { invertAffine } from '../src/world/anchor-placement.ts'
import { transformPoint } from '../src/world/geo.ts'
import { isHandPlaced } from '../src/world/scan-hand-placement.ts'
import { isObjectId } from '../src/shared/object-id.ts'
import { isTriangleMode, movedTagMatrix, type TagNodeFrames } from '../src/shared/object-move.ts'
import { type ObjectEdit, type ScanObjectEdits, scanObjectEdits } from '../src/shared/scan-object-edits.ts'
import { applyTagFieldsPatch, readTagFields } from '../src/shared/tag-fields.ts'
import { scanEarthPose, toScanGeoPose } from '../src/world/scan-geo.ts'
import { objectEarthFrame } from '../src/world/object-earth.ts'
import { reviewedThings } from './scene_graph/reviewed_things.ts'
import { attachSceneGraph } from './scene_graph/integration.ts'
import { aboutScanName, shownScanName } from '../src/world/scan-name.ts'
import type { EditPatch, ObjectFacts, ObjectFactSources, PlaceArea, ScanManifest, Thing, ThingObservation, Vec3, WorldProject } from '../src/world/types.ts'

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
  /** Layer nodes written: 0 unless the export asked for layers (`includeLayers`). */
  layerCount: number
  /** Layers of exported scans that the file does not hold, with why. Empty unless the export asked for layers. */
  layersLeftOut: LayerLeftOut[]
}

export interface ComposeWorldExportOptions {
  /** Build only the edited observation nodes for the graph reader. */
  graphInputOnly?: boolean
  /** Prepared from the same scan and session by the server. Applied to copies before the edit log. */
  tags?: ReadonlyMap<string, ScanTags>
  /** Export just this scan in its own frame. Resolve edits against the complete Place first. */
  onlyScanId?: string
  /** The one timestamp shared by the whole export. Defaults to now. */
  exportedAt?: string
  /** The Place's areas, so a scan's node is named as the scan goes by (shownScanName): one with no name of its own by its room. */
  areas?: readonly PlaceArea[] | null
  /**
   * Also write the Place's georeference as an OGC GeoPose (Basic-Quaternion) in the scene extras, and each scan's pose on Earth in
   * its node's extras. Off unless asked: an export job asks with `payload.includeGeoPose`. The scene's is left out for a Place with
   * no georeference, and a scan's for a scan with no pose on Earth: neither has a pose to give.
   */
  includeGeoPose?: boolean
  /**
   * Also put each scan's layers under the scan's node, from `scanLayers` (server/layers/export_layers.ts). Off unless asked:
   * an export job asks with `payload.includeLayers`.
   */
  includeLayers?: boolean
  /** Each scan's layers by scanId, for `includeLayers`. A layer is read only if the export takes it. */
  scanLayers?: ReadonlyMap<string, readonly ExportLayerSource[]>
  /** The most splat the export holds, the scans' own splats included. `EXPORT_SPLAT_BUDGET` when left out. */
  splatBudget?: ExportSplatBudget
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

/** A scan's pose on Earth as an OGC GeoPose (G4), when the world gives it one: what `includeGeoPose` adds to a scan node. */
function scanGeoPoseExtras(world: WorldProject, scan: ScanManifest): Record<string, unknown> {
  // A world with no frame on Earth (no origin, or an older mirrored one) gives no pose: scanEarthPose says so.
  const read = scanEarthPose(world, scan)
  if (!read.ok) return {}
  const geopose = toScanGeoPose(scan.localToWorld, read.pose)
  return geopose ? { geopose } : {}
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
  const { doc, ...counts } = await composeWorldDocument(world, scanGlbs, options)
  // Blender 5.0 treats a normalized byte as an integer custom field, then
  // refuses its decoded float values. It also skips unsigned-short fields.
  // Expand just these scalar attributes on the export copy. The capture files
  // stay compact, and even a shared accessor retains its original other uses.
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      for (const semantic of ['_CONFIDENCE', '_KEYFRAME']) {
        const field = primitive.getAttribute(semantic)
        if (!field || field.getType() !== 'SCALAR') continue
        const array = field.getArray()
        if (!(array instanceof Uint8Array || array instanceof Uint16Array)) continue
        const values = new Float32Array(field.getCount())
        for (let i = 0; i < values.length; i++) values[i] = field.getScalar(i)
        primitive.setAttribute(semantic, field.clone().setArray(values).setNormalized(false))
      }
    }
  }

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
  // Used and never required, and not listed once no splat is left (server/layers/export_layers.ts).
  settleSplatExtension(doc)
  // SCAN_GLTF_EXTENSIONS, so a scan that carries a Gaussian splat keeps it in the export (the read IO registers it too).
  const bytes = await writeScanGlb(new NodeIO().registerExtensions(SCAN_GLTF_EXTENSIONS), doc)
  return { bytes, ...counts }
}

/**
 * The whole-Place scene as composeWorldExport writes it, before it is written: the scans where they stand, what a person
 * did to their objects applied, and the Things. The agent server builds its own, smaller file from it
 * (server/agent_mcp/model_export.ts), so both read a person's edits the same way.
 */
export async function composeWorldDocument(
  world: WorldProject,
  scanGlbs: ReadonlyMap<string, Document>,
  options: ComposeWorldExportOptions = {},
): Promise<Omit<WorldExportResult, 'bytes'> & { doc: Document }> {
  const exportedAt = options.exportedAt ?? new Date().toISOString()
  const warnings: string[] = []
  const missingScans: string[] = []

  const doc = new Document()
  const scene = doc.createScene(world.name)
  doc.getRoot().setDefaultScene(scene)

  const groups = reviewedThings(options.onlyScanId ? undefined : world.sceneGraph, {
    things: world.things, observations: world.thingObservations,
  })
  const edits = resolveEdits({ ...world, things: [...groups.things], thingObservations: [...groups.observations] }, world.scans)
  const locations = new Map<string, NonNullable<ReturnType<typeof objectEarthFrame>>>()
  let scanCount = 0
  for (const scan of world.scans) {
    if (options.onlyScanId && scan.scanId !== options.onlyScanId) continue
    const label = exportScanName(scan, world, options.areas)
    const source = scanGlbs.get(scan.scanId)
    if (!source) {
      missingScans.push(scan.scanId)
      warnings.push(`No GLB for scan "${label}" (${scan.scanId}); it is listed in missingScans and is not in this export.`)
      continue
    }
    scanCount += 1
    const root = doc.createNode(label)
      .setMatrix(options.onlyScanId ? IDENTITY_MATRIX : scanMatrix(scan, label, warnings))
      .setExtras({
        scanId: scan.scanId,
        sessionId: scan.sessionId,
        filename: scan.filename,
        capturedAt: scan.capturedAt,
        ...placementExtras(scan, world.editPatches ?? []),
        ...(options.includeGeoPose ? scanGeoPoseExtras(world, scan) : {}),
      })
    scene.addChild(root)
    attachScanGeometry(doc, root, source, label, warnings)
    const tags = options.tags?.get(scan.scanId)
    const objectEdits = scanObjectEdits(world, scan)
    const protectedIds = new Set(objectEdits.byKey.keys())
    for (const separate of world.sceneGraph?.separated ?? []) {
      if (separate.scanId === scan.scanId) protectedIds.add(separate.objectId)
    }
    for (const binding of world.sceneGraph?.bindings ?? []) {
      if (binding.scanId === scan.scanId) protectedIds.add(binding.objectId)
    }
    for (const sighting of world.thingObservations) {
      if (sighting.scanId === scan.scanId && sighting.targetId.startsWith(scan.scanId + ':') && sighting.targetId.endsWith(':lod'))
        protectedIds.add(sighting.targetId.slice(scan.scanId.length + 1, -4))
    }
    const support = tags && addScanTags(doc, root, scan, withSenseNovaContext(tags, scan.scanId, world.jobs ?? []), protectedIds)
    if (tags) warnings.push(...tags.warnings.map(w => label + ': ' + w))
    // What people did to the scan's objects in the editor is what the file holds (TAM-2). The source document is untouched:
    // only the copy under `root` is changed.
    applyObjectEdits(root, objectEdits)
    addHandAddedObjects(doc, root, objectEdits.added)
    const earth = options.includeGeoPose ? objectEarthFrame(world, scan) : null
    if (earth) locations.set(scan.scanId, earth)
    if (tags || options.includeGeoPose) finishTags(root, scan, world, Boolean(options.onlyScanId), earth)
    if (support && !options.graphInputOnly) markSupportedPoints(doc, root, support)
    if (objectEdits.revision) root.setExtras({ ...root.getExtras(), editRevision: objectEdits.revision })
  }

  // Each scan's layers under its node, when the export asks for them (G16). The scene holds only the scan nodes yet.
  const layers = options.includeLayers
    ? await attachScanLayers(doc, scene.listChildren(), options.scanLayers ?? new Map(), options.splatBudget ?? EXPORT_SPLAT_BUDGET, warnings)
    : { layerCount: 0, layersLeftOut: [] }

  const observationsByThing = groupObservations([...groups.observations])
  let thingCount = 0
  for (const thing of options.onlyScanId ? [] : groups.things) {
    const edit = edits.things.get(thing.thingId)!
    // A person hid or deleted every sighting of it.
    if (edit.gone) continue
    const position = edit.position ?? thing.position
    if (!isFinitePoint(position)) {
      warnings.push(`Thing ${thing.thingId} has no finite position; it is not in this export.`)
      continue
    }
    const label = edit.tag.label ?? thing.canonicalLabel
    const rows = (observationsByThing.get(thing.thingId) ?? []).filter((row) => !edit.hidden.includes(row))
    const { observationCount, scanIds } = thingProvenance(thing, rows)
    // A fused Thing already lives in scene space. All its contributing scans must be located.
    const observations = scanIds.flatMap(id => locations.get(id)?.atScene(position) ?? [])
    const located = observations.length === scanIds.length && observations.length > 0
    const accuracy = observations.map(p => p.placementAccuracyM)
    const node = doc.createNode(`${label}-${thing.thingId.slice(-6)}`)
      .setTranslation([position.x, position.y, position.z])
      .setExtras({
        tagId: thing.thingId,
        thingId: thing.thingId,
        observationCount,
        scanIds,
        ...(located ? { earthPosition: {
          ...observations[0], placementSource: 'place-observations',
          placementAccuracyM: accuracy.every((v): v is number => v !== null) ? Math.max(...accuracy) : null,
          approximate: observations.some(p => p.approximate),
        } } : {}),
        // What its observations say it is (server/thing_match.ts merges them), Companion Memory's names and units with
        // where each fact came from, and over that what a person said.
        ...editedExtras({ description: thing.description, facts: thing.facts, factSources: thing.factSources }, edit.tag, edit.moved),
        label,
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

  scene.setExtras(options.onlyScanId ? {
    frame: 'scan', scanId: options.onlyScanId, exportedAt, upAxis: 'y',
  } : {
    worldId: world.worldId,
    frame: 'place',
    exportedAt,
    scanCount,
    thingCount,
    missingScans,
    axes: world.localFrame?.axes ?? null,
    georeference: georeferenceBlock(world.georeference, placeGeorefVersion(world)),
    ...(options.includeGeoPose && world.georeference ? { geopose: toGeoPoseBasicQuaternion(world.georeference) } : {}),
    ...(options.includeLayers ? { layerCount: layers.layerCount, layersLeftOut: layers.layersLeftOut } : {}),
  })

  if (world.sceneGraph && !options.graphInputOnly) attachSceneGraph(doc, world)
  return { doc, scanCount, thingCount, missingScans, warnings, ...layers }
}

/**
 * What the export calls a scan, in its node's name and the warnings: the name it goes by (shownScanName), so one sent into a
 * room with no name of its own is called by the room, not by its session id. One with no name and no room, by its file.
 */
export function exportScanName(scan: ScanManifest, world: Pick<WorldProject, 'editPatches'>, areas: readonly PlaceArea[] | null | undefined): string {
  return shownScanName(scan, aboutScanName(scan, world.editPatches, areas), scan.name ? null : scan.filename)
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
  // Reserved output field. A re-imported GLB can have stale coordinates or extra scenes.
  for (const input of sourceRoot.listNodes()) {
    const { earthPosition, sceneGraph, sceneNodeId, sceneState, sceneAnnotations, sceneRelations, ...fields } = input.getExtras()
    if ([earthPosition, sceneGraph, sceneNodeId, sceneState, sceneAnnotations, sceneRelations].some(v => v !== undefined))
      copies.get(input)?.setExtras(fields)
  }

  // A splat that carries an extension of its own (SPZ compression, say) cannot be written back
  // (server/layers/khr_gaussian_splatting.ts), and the write would refuse the whole Place for it. Its copy is left out,
  // with a warning, and the rest of the scan is exported; prune drops the mesh it leaves empty.
  const uncarried = new Set<string>()
  for (const mesh of sourceRoot.listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const nested = nestedSplatExtensions(prim)
      if (nested.length === 0) continue
      for (const name of nested) uncarried.add(name)
      copies.get(prim)?.dispose()
    }
  }
  if (uncarried.size > 0) {
    warnings.push(`Scan "${label}" has a Gaussian splat that uses ${[...uncarried].sort().join(' and ')}, which this server cannot write back; the splat is not in this export.`)
    // The merge listed the extension as used. With no splat left in the export it would say one is there; a later
    // scan's merge lists it again.
    if (!documentHasSplats(doc)) doc.disposeExtension(KHR_GAUSSIAN_SPLATTING)
  }

  if (!sourceDefault) {
    warnings.push(`Scan "${label}" GLB has no scene, so its geometry is empty in this export.`)
  }
  for (const sourceScene of sourceScenes) {
    const copy = copies.get(sourceScene) as Scene | undefined
    if (!copy) continue
    if (sourceScene === sourceDefault) {
      // Preserve capture context without transferring raw GPS, addresses, or arbitrary scene-level payloads.
      const fields = sourceScene.getExtras()
      const context = Object.fromEntries(['generator', 'version', 'scanName', 'roomName', 'floorName', 'areaId',
        'pointCount', 'poseCount', 'detectionCount', 'floorY', 'boundingBox', 'lidarPointCount',
        'frameEpochs', 'qualitySummary'].filter(k => fields[k] != null).map(k => [k, fields[k]]))
      if (Object.keys(context).length) root.setExtras({ ...root.getExtras(), capture: context })
      for (const child of copy.listChildren()) root.addChild(child)
    }
    copy.dispose()
  }
  if (sourceScenes.length > 1) {
    warnings.push(`Scan "${label}" GLB has ${sourceScenes.length} scenes; only its default scene is exported, as the viewer draws it.`)
  }
}

/** Record the final drawn centre in explicit frames. Keep the capture evidence separate from an edited pose. */
function finishTags(root: GltfNode, scan: ScanManifest, world: WorldProject, single: boolean, earth: ReturnType<typeof objectEarthFrame>) {
  const placement = root.getMatrix()
  if (!invertAffine([...placement])) return
  // Compute local bounds once in the same frame on every route. An asymmetric mesh's axis-aligned
  // centre can change when rotated, which would otherwise invalidate saved state on export.
  if (!single) root.setMatrix(IDENTITY_MATRIX)
  const identities = new Map(world.thingObservations.filter(t => t.scanId === scan.scanId).map(t => [t.targetId, t.thingId]))
  const detached = new Set(world.sceneGraph?.separated?.filter(t => t.scanId === scan.scanId).map(t => t.objectId))
  let count = 0
  root.traverse(node => {
    const e = node.getExtras()
    if (typeof e.label !== 'string') return
    const key = isObjectId(e.objectId) ? e.objectId : node.getName()
    const targetId = key.startsWith(scan.scanId + ':') ? key : scan.scanId + ':' + key + ':lod'
    const thingId = detached.has(key) ? undefined : identities.get(targetId)
    // The tag may hold a dequantized mesh child. Its transform alone need not be the box centre.
    const { min, max } = getBounds(node)
    const [x, y, z] = node.getWorldTranslation()
    const scanPosition = min.every(Number.isFinite) && max.every(Number.isFinite)
      ? { x: (min[0]+max[0])/2, y: (min[1]+max[1])/2, z: (min[2]+max[2])/2 } : { x, y, z }
    if (!isFinitePoint(scanPosition)) return
    const scenePos = transformPoint(placement, scanPosition)
    const { worldPos, obb, thingId: _importedId, ...rest } = e
    const moved = e.movedByHand === true
    node.setExtras({
      ...rest, objectId: key, targetId, scanId: scan.scanId, sourceScanIds: [scan.scanId],
      sessionId: scan.sessionId, ...(thingId ? { thingId } : {}),
      ...(moved && worldPos ? { captureWorldPos: worldPos } : {}),
      ...(obb ? (moved ? { captureObb: obb } : { obb }) : {}),
      worldPos: moved || !worldPos ? scanPosition : worldPos, positionFrame: 'scan', scanPosition,
      ...(!single ? { placePosition: scenePos } : {}),
      ...(earth ? {earthPosition:earth.atScan(scanPosition)} : {}),
      ...(moved || e.labelSource === 'user' || e.addedByHand ? { reviewedByUser: true, reviewRequired: false } : {}),
    })
    count++
  })
  if (!single) root.setMatrix(placement)
  root.setExtras({ ...root.getExtras(), tagCount: count, scaleKind: scan.scaleKind ?? 'unknown' })
}

/** An object's extras with what a person set over what the scan says of it, as the editor shows it. */
function editedExtras(scanned: Record<string, unknown>, tag: ResolvedThingTag, moved: boolean): Record<string, unknown> {
  const { label, facts: personFacts, factSources: keptSources, descriptionSource, fields: personFields, ...texts } = tag
  const { facts, factSources, fields: scannedFields, ...rest } = scanned
  const merged = applyFactsPatch({ facts: (facts ?? {}) as ObjectFacts, sources: (factSources ?? {}) as ObjectFactSources }, personFacts ?? {}, keptSources)
  // A person's own fields go over the scan's key by key, as the editor shows them (src/viewer/object-edits.ts) and the
  // Memory push sends them: the scan's other keys stay (TAM-6).
  const fields = personFields ? applyTagFieldsPatch(readTagFields(scannedFields), personFields) : scannedFields
  return {
    ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)),
    ...texts,
    // A description set in the editor is the person's, or the vision model's they kept.
    ...(texts.description ? { descriptionSource: descriptionSource ?? 'user' } : {}),
    ...(label ? { label, labelSource: 'user' } : {}),
    ...(Object.keys(merged.facts).length > 0 ? { facts: merged.facts, factSources: merged.sources } : {}),
    ...(fields !== undefined ? { fields } : {}),
    ...(moved ? { movedByHand: true } : {}),
  }
}

/** Whether `node` holds a mesh three's GLTFLoader loads as a Mesh: one primitive, of triangles. */
function holdsTriangleMesh(node: GltfNode): boolean {
  const primitives = node.getMesh()?.listPrimitives() ?? []
  return primitives.length === 1 && isTriangleMode(primitives[0]!.getMode())
}

/**
 * The local matrices an object's move is read against (src/shared/object-move.ts): its node's own, and the child holding
 * its mesh when it holds none (an optimized GLB), found as the editor finds it (resolveDetectionMesh, src/viewer/detections.ts).
 */
function tagNodeFrames(node: GltfNode): TagNodeFrames {
  const geometry = holdsTriangleMesh(node) ? undefined : node.listChildren().find(holdsTriangleMesh)
  return { node: [...node.getMatrix()], geometry: geometry ? [...geometry.getMatrix()] : null }
}

/** The objects a person added to this scan, as nodes under its root: the GLB holds only what the scan itself recorded. */
function addHandAddedObjects(doc: Document, root: GltfNode, added: ScanObjectEdits['added']): void {
  for (const object of added) {
    const node = doc.createNode(object.label)
    // Its own matrix keeps the turn and scale it was placed with (the editor's marker sits directly under its scan).
    if (object.matrix) node.setMatrix(object.matrix as mat4)
    else node.setTranslation([object.position.x, object.position.y, object.position.z])
    const { hidden: _hidden, move, position: _position, movedByThing, label: _label, ...tag } = object.edit
    node.setExtras(editedExtras({
      objectId: object.targetId,
      objectType: 'detection',
      label: object.label,
      origin: 'user',
      labelSource: 'user',
      addedByHand: true,
      ...(object.placedFrom ? { placedFrom: object.placedFrom } : {}),
    }, tag, Boolean(move?.matrix || move?.scanPosition || movedByThing)))
    root.addChild(node)
  }
}

/**
 * Applies what a person did to the objects of one scan to its nodes (src/shared/scan-object-edits.ts): a hidden one is
 * left out, a moved one sits where they put it, and the others carry their values in their extras. A node is an object's
 * by the id in its extras (the scanner names a detection's node by its label, the optimizer keeps that name over the
 * mesh), or by its name when it has none.
 */
function applyObjectEdits(root: GltfNode, edits: ScanObjectEdits): void {
  const scanMatrix = [...root.getMatrix()]
  const visit = (node: GltfNode): void => {
    const extras = node.getExtras() as Record<string, unknown>
    const key = isObjectId(extras['objectId']) ? extras['objectId'] : node.getName()
    const edit: ObjectEdit | undefined = key ? edits.byKey.get(key) : undefined
    if (!edit) {
      for (const child of node.listChildren()) visit(child)
      return
    }
    if (edit.hidden) {
      const subtree: GltfNode[] = []
      node.traverse((part) => subtree.push(part))
      for (const part of subtree) part.dispose()
      return
    }
    const { hidden: _hidden, move, position, movedByThing, ...tag } = edit
    // The whole of its own move, its turn and scale too, in the tag node's own frame (movedTagMatrix).
    const matrix = move ? movedTagMatrix(tagNodeFrames(node), move) : null
    if (matrix) node.setMatrix(matrix as mat4)
    const moved = matrix !== null || movedByThing === true
    // A node nobody said anything about is left as the scan wrote it.
    if (moved || Object.keys(tag).length > 0) node.setExtras(editedExtras(extras, tag, moved))
    // Where a person put its Thing, from whichever scan or editor they moved it.
    if (position) moveBoxTo(node, transformPoint(scanMatrix, position))
  }
  for (const child of root.listChildren()) visit(child)
}

/**
 * Translates `node` so that the middle of its box (its own origin when it draws nothing, as an object added by hand
 * does) stands at `position` in the scene. Its parent's placement is undone, so this works in any scan's frame.
 */
function moveBoxTo(node: GltfNode, position: Vec3): void {
  const { min, max } = getBounds(node)
  const centre = min.every(Number.isFinite) && max.every(Number.isFinite)
    ? { x: (min[0] + max[0]) / 2, y: (min[1] + max[1]) / 2, z: (min[2] + max[2]) / 2 }
    : { x: node.getWorldTranslation()[0], y: node.getWorldTranslation()[1], z: node.getWorldTranslation()[2] }
  const toParent = invertAffine([...(node.getParentNode()?.getWorldMatrix() ?? IDENTITY_MATRIX)])
  if (!toParent) return
  const from = transformPoint(toParent, centre)
  const to = transformPoint(toParent, position)
  const [x, y, z] = node.getTranslation()
  node.setTranslation([x + to.x - from.x, y + to.y - from.y, z + to.z - from.z])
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
