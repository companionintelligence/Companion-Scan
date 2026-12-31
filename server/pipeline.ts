/**
 * Scan optimization pipeline — bytes in, bytes out.
 *
 * Takes a raw .glb exported by the mobile app and produces web-optimized
 * artifacts:
 *
 *   optimized  — dedup + prune + KHR_mesh_quantization (+ Draco on triangle
 *                meshes when possible).  Loads in three.js GLTFLoader with a
 *                DRACOLoader attached; quantization needs no decoder at all.
 *   lods[]     — coarse preview variants with the SLAM point cloud voxel-
 *                downsampled (e.g. 12 cm / 30 cm cells).  The viewer loads the
 *                coarsest LOD first, then swaps in the optimized full scan.
 *
 * KTX2 texture compression is intentionally absent: scan GLBs currently carry
 * no textures.  The `stats.textures` count is recorded so a KTX2 stage can be
 * gated on it when textured reconstruction meshes arrive.
 *
 * This module is runtime-agnostic (no Node or browser globals) so the same code runs
 * in the server and under Node for tests (`npm run smoke:pipeline`).
 *
 * ── Provenance invariant: extras live on NODES only ────────────────────────
 *
 * Per-node provenance (`src/shared/provenance.ts` — sessionId, scanId,
 * capturedAt, captureIndex, sourceScanIds) must never be written to a Mesh,
 * Primitive, Accessor, Material or Texture. Those five are exactly
 * `DEDUP_DEFAULTS.propertyTypes` in @gltf-transform/functions@4.4.0, and
 * `keepUniqueNames` defaults to false — so differing names do not prevent a
 * merge. Two walkthroughs of one place plausibly contain byte-identical
 * geometry (every detection box is a BoxGeometry built from the same bbox
 * maths, every floor plane a PlaneGeometry), so anything hung off a mesh
 * would be silently merged across sessions, attributing one session's
 * geometry to the other. `NODE` is absent from that list, which is what makes
 * node extras safe.
 *
 * Two consequences worth knowing before editing the transforms below:
 *
 *  - `prune()` is called with `keepExtras: true`. The default is false, and
 *    `nodeTreeShake()` disposes a node when `isEmpty && !isUsed &&
 *    !needsExtras` — so an extras-bearing node with no mesh and no children
 *    is deleted outright. `Room_*`/`Floor_*` are exactly that shape for an
 *    autosave taken early in a session.
 *  - `quantize()` cannot put a dequantization transform on a node that has
 *    both a mesh and children, so it hoists the mesh into a new unnamed child
 *    with no extras. The labelled node keeps its own extras and stays the
 *    ancestor, so provenance is still reachable — by walking UP from
 *    geometry, never by assuming the mesh-bearing node carries it. That is
 *    the rule `src/viewer/detections.ts` already implements for detections.
 */
import { Accessor, Document, NodeIO, Primitive, type GLTF } from '@gltf-transform/core'
import { KHRDracoMeshCompression, KHRMeshQuantization } from '@gltf-transform/extensions'
import {
  SCAN_GLTF_EXTENSIONS,
  UncarriedSplatExtensionError,
  compressedSplatAccessors,
  isSplatPrimitive,
  uncarriedSplatExtensions,
  withSplatsSetAside,
  writeScanGlb,
} from './layers/khr_gaussian_splatting.ts'
// @gltf-transform/functions is loaded inside optimizeScan, not here: it eagerly
// loads sharp, and the read-only stages that import this module for
// getGltfReadIO (panoptic_lift.ts) should not pay for, or need the permissions
// of, an image library they never call. lingbot_map.ts lazy-loads its GLB
// builder for the same reason.
// @ts-ignore — draco3dgltf ships no type declarations
import draco3d from 'draco3dgltf'

export interface PipelineStageLog {
  name: string
  ok: boolean
  ms: number
  note?: string
}

export interface PipelineArtifact {
  bytes: Uint8Array
  /** Point count after downsampling (LOD artifacts only) */
  points?: number
  /** Voxel cell size used for downsampling (LOD artifacts only) */
  voxelM?: number
  draco: boolean
  quantized: boolean
}

export interface PipelineStats {
  sourceBytes: number
  /** POINTS primitives that are not Gaussian splats. */
  points: number
  /** Gaussians in KHR_gaussian_splatting primitives, which are POINTS too but never downsampled or quantized. */
  splats: number
  triangles: number
  meshes: number
  nodes: number
  textures: number
}

export interface PipelineResult {
  optimized: PipelineArtifact
  /** Ordered coarsest-first: lods[0] is the fastest preview */
  lods: PipelineArtifact[]
  stats: PipelineStats
  stages: PipelineStageLog[]
  /**
   * Why nothing was optimized, when the file is one the optimizer must not touch (a Gaussian splat and nothing else). `optimized.bytes`
   * is then the input itself, with no previews, and a caller has no output to write.
   */
  skipped?: string
}

export interface PipelineOptions {
  /** Voxel sizes (metres) for point-cloud LODs, coarsest first. Default [0.30, 0.12]. */
  lodVoxelsM?: number[]
  /** Skip LOD generation when the cloud has fewer points than this. Default 5000. */
  lodMinPoints?: number
  /**
   * Server-side provenance stamped onto every node before the transforms run.
   *
   * `scanId` is the one provenance field the client cannot know — it is
   * derived from the stored filename, which the server chooses, so the
   * exporter writes `sessionId` + `capturedAt` and this fills the gap. Omit it
   * for callers with no scan context (the smoke script, fixtures); nothing is
   * stamped then, rather than `undefined` being written.
   */
  provenance?: { scanId: string }
}

const DEFAULT_LOD_VOXELS_M = [0.3, 0.12]
const DEFAULT_LOD_MIN_POINTS = 5000

// glTF custom attributes may be categorical. The generic quantizer infers
// continuous data when every value is in [0,1], turning a uint16 _SCAN_TAG
// of 1 into normalized 65535. That can affect just a preview if it happens
// to contain only the first object. Keep all custom attributes exact.
const QUANTIZE_STANDARD = { pattern: /^(?!_)/, quantizePosition: 14, quantizeColor: 8 }

/**
 * The most bytes a GLB's accessors may decode to for each byte of the file, the ones Draco fills and the ones a
 * compressed splat leaves empty aside.
 *
 * glTF-Transform gives an accessor with no buffer view `count` zeros. It sizes an interleaved accessor or the base of a
 * sparse one from `count` too. So a 268-byte GLB that declares 400,000,000 points reads as 4.8 GB, which the optimizer
 * then walks byte by byte until the server is killed. The phone's exporter (three.js GLTFExporter,
 * src/export/gltf.ts) writes every accessor into the binary chunk, uncompressed, so a real scan decodes to no more than
 * the file's own size. Four times that leaves room for accessors that share a buffer view or a zero-filled morph target.
 * It still holds an upload at the default 300 MB limit (UPLOAD_MAX_SCAN_BYTES) to 1.2 GB.
 *
 * Draco is the one compression that legitimately decodes to many times its size: this pipeline's own .opt.glb
 * meshes measured 11 to 44 times. Its accessors are left out of the sum, because the Draco decoder sizes them from
 * the compressed stream, not from `count`. EXT_meshopt_compression is never decoded here: no decoder is registered.
 *
 * A splat compressed as KHR_gaussian_splatting_compression_spz_2 declares 4 to 10 times its file too, at 14 to 40 bytes
 * a gaussian in the stream. Its accessors hold no data of their own and this server has no SPZ decoder, so ScanGlbIO
 * reads them as empty (compressedSplatAccessors): they ask for no memory and count for nothing here. Such a splat is
 * skipped or refused by name further on, as before (gaussianSplatting, UncarriedSplatExtensionError).
 */
export const GLB_MAX_DECODED_BYTES_PER_BYTE = 4

/**
 * Throws when a GLB's JSON chunk, `json`, declares more accessor data than a file of `fileBytes` can hold
 * (GLB_MAX_DECODED_BYTES_PER_BYTE). It reads the JSON only, so nothing is decoded first.
 */
function refuseInflatedGlb(json: GLTF.IGLTF, fileBytes: number): void {
  // Filled by the Draco decoder from its stream, but only when the extension is declared: otherwise the reader zero-fills.
  const dracoFilled = new Set<number>()
  if (json.extensionsUsed?.includes(KHRDracoMeshCompression.EXTENSION_NAME)) {
    for (const mesh of json.meshes ?? []) {
      for (const prim of mesh.primitives ?? []) {
        const draco = prim.extensions?.[KHRDracoMeshCompression.EXTENSION_NAME] as { attributes?: Record<string, number> } | undefined
        if (!draco) continue
        for (const semantic of Object.keys(draco.attributes ?? {})) dracoFilled.add(prim.attributes[semantic]!)
        if (prim.indices !== undefined) dracoFilled.add(prim.indices)
      }
    }
  }
  let declared = 0
  for (const [index, accessor] of (json.accessors ?? []).entries()) {
    // Throws on a type glTF does not define, as the reader would.
    const elementBytes = Accessor.getElementSize(accessor.type) * Accessor.getComponentSize(accessor.componentType)
    const sparse = accessor.sparse
    // A sparse accessor is rebuilt from `count` zeros afterwards, whatever filled it.
    if (!dracoFilled.has(index) || sparse) declared += Math.abs(Number(accessor.count)) * elementBytes
    if (sparse) {
      const indexBytes = Accessor.getComponentSize(sparse.indices?.componentType ?? accessor.componentType)
      declared += Math.abs(Number(sparse.count)) * (indexBytes + elementBytes)
    }
  }
  // `!(a <= b)` refuses a count that is not a number too.
  if (!(declared <= GLB_MAX_DECODED_BYTES_PER_BYTE * fileBytes)) {
    throw new Error(
      `The GLB was not opened: its accessors declare ${declared.toLocaleString('en-US')} bytes of data ` +
        `but the whole file is ${fileBytes.toLocaleString('en-US')} bytes.`,
    )
  }
}

/**
 * The IO both getters below make: its readBinary refuses an inflated GLB (refuseInflatedGlb) before glTF-Transform
 * decodes anything, so the optimizer and every stage that reads a stored scan through getGltfReadIO are covered. The
 * LAS export (point_cloud_las.ts) reads through readJSON instead, under its own cap, LIVE_GLB_MAX_ACCESSOR_VALUES.
 */
class ScanGlbIO extends NodeIO {
  async readBinary(glb: Uint8Array): Promise<Document> {
    // What PlatformIO.readBinary does, with the JSON looked at in between. binaryToJSON refuses a file that is not a GLB.
    const jsonDoc = await this.binaryToJSON(glb)
    // A count of none, so the reader gives each an empty array, not `count` zeros.
    for (const index of compressedSplatAccessors(jsonDoc.json)) jsonDoc.json.accessors![index]!.count = 0
    refuseInflatedGlb(jsonDoc.json, glb.byteLength)
    return this.readJSON(jsonDoc)
  }
}

// IO + Draco WASM modules are expensive to initialise — do it once per process.
let ioPromise: Promise<NodeIO> | null = null
let readIoPromise: Promise<NodeIO> | null = null

/**
 * A read-only glTF IO for a scan as it is stored on disk: the Draco decoder and
 * every extension registered (SCAN_GLTF_EXTENSIONS, KHR_gaussian_splatting
 * included), nothing else. The optimizer's output is quantized
 * and Draco-compressed, and glTF-Transform silently drops any extension the IO
 * has not registered at read time, so a reader that registered less would lose
 * KHR_mesh_quantization on the very accessor it reads.
 *
 * One per process, shared by the stages that only read a scan GLB
 * (panoptic_lift.ts, world_export.ts). The
 * optimizer itself uses the encoder-and-decoder IO below. Both refuse a GLB that
 * declares more data than it holds (GLB_MAX_DECODED_BYTES_PER_BYTE) in readBinary.
 */
export function getGltfReadIO(): Promise<NodeIO> {
  readIoPromise ??= (async () => {
    const decoder = await draco3d.createDecoderModule({})
    return new ScanGlbIO()
      .registerExtensions(SCAN_GLTF_EXTENSIONS)
      .registerDependencies({ 'draco3d.decoder': decoder })
  })()
  return readIoPromise
}

function getIO(): Promise<NodeIO> {
  ioPromise ??= (async () => {
    const [encoder, decoder] = await Promise.all([
      draco3d.createEncoderModule({}),
      draco3d.createDecoderModule({}),
    ])
    // ALL_EXTENSIONS, not just the two this pipeline writes: glTF-Transform
    // discards any extension the IO has not registered, silently, at read time.
    // Registering only Draco and mesh-quantization meant every other extension
    // in a scan was dropped on the way through — KHR_materials_unlit sat on 10
    // of 19 materials in a real capture (the floor plane and every detection
    // wireframe) and was absent from the optimized file's extensionsUsed, so
    // those surfaces silently switched from flat to lit shading. Draco and
    // quantization are both in ALL_EXTENSIONS, so this is a superset. The same
    // holds for KHR_gaussian_splatting, which glTF-Transform does not implement:
    // SCAN_GLTF_EXTENSIONS adds a pass-through for it (server/layers/khr_gaussian_splatting.ts).
    return new ScanGlbIO()
      .registerExtensions(SCAN_GLTF_EXTENSIONS)
      .registerDependencies({ 'draco3d.encoder': encoder, 'draco3d.decoder': decoder })
  })()
  return ioPromise
}

export async function optimizeScan(
  glb: Uint8Array,
  opts: PipelineOptions = {},
): Promise<PipelineResult> {
  const { cloneDocument, dedup, prune, quantize, draco } = await import('@gltf-transform/functions')
  const lodVoxelsM = opts.lodVoxelsM ?? DEFAULT_LOD_VOXELS_M
  const lodMinPoints = opts.lodMinPoints ?? DEFAULT_LOD_MIN_POINTS
  const stages: PipelineStageLog[] = []
  const io = await getIO()

  const doc = await stage(stages, 'parse', () => io.readBinary(glb))
  const stats: PipelineStats = { ...collectStats(doc), sourceBytes: glb.byteLength }

  // A Gaussian splat stored as a GLB is points whose rotation, scale and opacity are vertex attributes of their own.
  // quantize() throws on a semantic it does not know, and a quantized or thinned splat is a different splat, so a file
  // that is a splat and nothing else is returned as it came, and the caller is told why.
  const splat = gaussianSplatting(glb, doc)
  if (splat && stats.points === 0 && stats.triangles === 0) {
    stages.push({ name: 'gaussian-splat', ok: true, ms: 0, note: `skipped — ${splat} left as uploaded` })
    return {
      optimized: { bytes: glb, draco: false, quantized: false },
      lods: [],
      stats,
      stages,
      skipped: `this GLB is a Gaussian splat (${splat}). Optimizing it would flatten it to plain points, so it was left as uploaded. The editor draws it as points, and importing a splat GLB is not supported yet`,
    }
  }

  // A scan with a splat placed in it is optimized around the splat, which is set aside unchanged (withSplatsSetAside).
  // One whose splat carries an extension of its own (SPZ compression, say) cannot be written back
  // (server/layers/khr_gaussian_splatting.ts): refused before any work, so the job says why, no .opt.glb or LOD
  // is written, and the scan as it was uploaded stays the file that is served.
  await stage(stages, 'splat-extensions', () => {
    const uncarried = uncarriedSplatExtensions(doc)
    if (uncarried.length > 0) throw new UncarriedSplatExtensionError(uncarried, 'The scan is not optimized, and is served as it was uploaded.')
  })

  // Stamped before any transform, not after the write, so it is subject to the
  // same preservation guarantees as everything the exporter wrote — and so the
  // tests exercise the real path rather than a post-write patch.
  if (opts.provenance) stampScanId(doc, opts.provenance.scanId)

  // ── Clean-up passes (shared by all artifacts) ──────────────────────────────
  await stage(stages, 'dedup+prune', async () => {
    await doc.transform(dedup(), prune({ keepExtras: true }))
  })

  // ── Point-cloud LODs — built BEFORE quantization while positions are still
  //    plain float32 in node-local space ──────────────────────────────────────
  const lods: PipelineArtifact[] = []
  if (stats.points >= lodMinPoints) {
    for (const voxelM of lodVoxelsM) {
      try {
        const t0 = Date.now()
        const lodDoc = cloneDocument(doc)
        const remaining = downsamplePointPrimitives(lodDoc, voxelM)
        await lodDoc.transform(prune({ keepExtras: true }))
        await withSplatsSetAside(lodDoc, () => lodDoc.transform(quantize(QUANTIZE_STANDARD)))
        const bytes = await writeScanGlb(io, lodDoc)
        lods.push({ bytes, points: remaining, voxelM, draco: false, quantized: true })
        stages.push({ name: `lod@${voxelM}m`, ok: true, ms: Date.now() - t0, note: `${remaining} pts` })
      } catch (e) {
        stages.push({ name: `lod@${voxelM}m`, ok: false, ms: 0, note: errMsg(e) })
      }
    }
  } else {
    stages.push({
      name: 'lods', ok: true, ms: 0,
      note: `skipped — ${stats.points} pts < ${lodMinPoints} threshold`,
    })
  }

  // ── Quantize the full-quality document ─────────────────────────────────────
  //    A Gaussian splat is set aside: quantize() throws on its attribute names,
  //    and its position quantization would scale every gaussian through the
  //    node it moves onto (server/layers/khr_gaussian_splatting.ts).
  await stage(stages, 'quantize', async () => {
    await withSplatsSetAside(doc, () => doc.transform(quantize({ ...QUANTIZE_STANDARD, quantizeNormal: 8 })))
  })
  let optimizedBytes = await writeScanGlb(io, doc)
  let usedDraco = false

  // ── Draco — only meaningful when triangle meshes exist.  The KHR extension
  //    is defined for triangles, so point primitives are never compressed.
  //    Guarded: any encoder failure falls back to the quantized-only bytes. ──
  if (stats.triangles > 0) {
    try {
      const t0 = Date.now()
      const dracoDoc = cloneDocument(doc)
      await dracoDoc.transform(draco({ method: 'edgebreaker' }))
      const bytes = await writeScanGlb(io, dracoDoc)
      if (bytes.byteLength < optimizedBytes.byteLength) {
        optimizedBytes = bytes
        usedDraco = true
      }
      stages.push({
        name: 'draco', ok: true, ms: Date.now() - t0,
        note: usedDraco ? `${bytes.byteLength} bytes` : 'kept quantized-only (smaller)',
      })
    } catch (e) {
      stages.push({ name: 'draco', ok: false, ms: 0, note: errMsg(e) })
    }
  }

  // An extension the IO cannot round-trip disappears without raising anything,
  // and the symptom (surfaces shading differently) never points back here. Say
  // so instead — a vendor extension outside ALL_EXTENSIONS still drops.
  const keptExtensions = declaredExtensions(optimizedBytes)
  const lostExtensions = declaredExtensions(glb).filter((ext) => !keptExtensions.includes(ext))
  if (lostExtensions.length > 0) {
    stages.push({ name: 'extensions', ok: false, ms: 0, note: `dropped ${lostExtensions.join(', ')}` })
    console.warn(`[pipeline] optimization dropped glTF extension(s): ${lostExtensions.join(', ')}`)
  }

  return {
    optimized: { bytes: optimizedBytes, draco: usedDraco, quantized: true },
    lods,
    stats,
    stages,
  }
}

/** The name every glTF Gaussian-splat extension starts with, and, with a colon, the attributes a splat's points carry. */
const GAUSSIAN_SPLATTING = 'KHR_gaussian_splatting'

/**
 * The Gaussian-splat extension a GLB uses, as the name its JSON declares, or null for an ordinary scan. A file that
 * does not declare it but whose points carry its attributes is one too: writers differ, and `quantize()` fails on the
 * attributes, not on the declaration.
 */
function gaussianSplatting(glb: Uint8Array, doc: Document): string | null {
  const declared = declaredExtensions(glb).filter((name) => name.startsWith(GAUSSIAN_SPLATTING))
  if (declared.length > 0) return declared.join(', ')
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      if (prim.listSemantics().some((semantic) => semantic.startsWith(`${GAUSSIAN_SPLATTING}:`))) return GAUSSIAN_SPLATTING
    }
  }
  return null
}

/**
 * `extensionsUsed` straight from a GLB's JSON chunk.
 *
 * Deliberately not a glTF parse: this has to report what the *file* declares,
 * including extensions the IO would discard on read — which is the whole point.
 * Returns nothing for a malformed file rather than throwing; this runs on the
 * reporting path, and a parse problem will surface with better context above.
 */
function declaredExtensions(glb: Uint8Array): string[] {
  try {
    const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength)
    const jsonLength = view.getUint32(12, true)
    const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)))
    return Array.isArray(json.extensionsUsed) ? json.extensionsUsed : []
  } catch {
    return []
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function stage<T>(
  log: PipelineStageLog[],
  name: string,
  fn: () => T | Promise<T>,
): Promise<T> {
  const t0 = Date.now()
  try {
    const result = await fn()
    log.push({ name, ok: true, ms: Date.now() - t0 })
    return result
  } catch (e) {
    log.push({ name, ok: false, ms: Date.now() - t0, note: errMsg(e) })
    throw e
  }
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/**
 * Write `scanId` into the extras of every node that already carries
 * provenance, merging rather than replacing.
 *
 * Nodes only — never a Mesh, Primitive, Accessor, Material or Texture; see the
 * dedup invariant in this file's header. Existing extras are preserved: the
 * exporter's `sessionId`/`capturedAt`/`captureIndex`/`sourceScanIds` are on
 * these same nodes and must survive.
 *
 * Every provenance-bearing node is stamped, not only the labelled ones,
 * because `quantize()` will hoist meshes into new unnamed children and a
 * consumer resolving provenance by ancestor walk should find the same answer
 * from anywhere in the tree.
 *
 * Gated on the node already having non-empty extras — i.e. exactly the nodes
 * the exporter's `nodeProvenance` spread already touched. Two node kinds
 * would otherwise be swept up by an unconditional stamp: the wireframe child
 * of a detection mesh, which `src/export/gltf.ts` deliberately leaves bare so
 * a traversal doesn't double-count it as a second logical object; and a
 * genuinely empty structural node with no mesh and no children, which
 * `prune({ keepExtras: true })` is supposed to be free to dispose. Giving
 * either of those a `scanId` — the only key `stampScanId` ever writes — would
 * hand them non-empty extras and made them permanently un-prunable, silently,
 * for the rest of the document's life.
 */
function stampScanId(doc: Document, scanId: string): void {
  for (const node of doc.getRoot().listNodes()) {
    const extras = node.getExtras()
    if (Object.keys(extras).length === 0) continue
    node.setExtras({ ...extras, scanId })
  }
}

function collectStats(doc: Document): Omit<PipelineStats, 'sourceBytes'> {
  const root = doc.getRoot()
  let points = 0
  let splats = 0
  let triangles = 0
  for (const mesh of root.listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const count = prim.getAttribute('POSITION')?.getCount() ?? 0
      if (isSplatPrimitive(prim)) {
        splats += count
      } else if (prim.getMode() === Primitive.Mode.POINTS) {
        points += count
      } else if (prim.getMode() === Primitive.Mode.TRIANGLES) {
        triangles += Math.floor((prim.getIndices()?.getCount() ?? count) / 3)
      }
    }
  }
  return {
    points,
    splats,
    triangles,
    meshes: root.listMeshes().length,
    nodes: root.listNodes().length,
    textures: root.listTextures().length,
  }
}

/**
 * Voxel-downsample every POINTS primitive in the document (first point per
 * cell wins, matching the mobile accumulator).  Positions are assumed to be
 * metres in node-local ≈ world space, which holds for scans produced by the
 * app's exporter (identity node transforms).
 *
 * Returns the total remaining point count across all POINTS primitives.
 *
 * A Gaussian splat is a POINTS primitive too, and is left whole: a gaussian is
 * not a sample of a surface, and thinning one by position alone would leave
 * holes in the picture rather than a coarser one.
 */
function downsamplePointPrimitives(doc: Document, voxelM: number): number {
  let remaining = 0
  const buffer = doc.getRoot().listBuffers()[0] ?? doc.createBuffer()

  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      if (prim.getMode() !== Primitive.Mode.POINTS || isSplatPrimitive(prim)) continue
      const posAcc = prim.getAttribute('POSITION')
      if (!posAcc) continue

      const pos = posAcc.getArray() as Float32Array
      const indices = prim.getIndices()
      const count = indices?.getCount() ?? posAcc.getCount()
      const keep: number[] = []
      const occupied = new Set<string>()
      // Indexed clouds must select representatives in draw order. The
      // compacted preview then stores each surviving point exactly once.
      for (let j = 0; j < count; j++) {
        const i = indices?.getScalar(j) ?? j
        if (indices && (!Number.isSafeInteger(i) || i < 0 || i >= posAcc.getCount())) throw Error('Invalid point index')
        const key =
          `${Math.round(pos[i * 3] / voxelM)},` +
          `${Math.round(pos[i * 3 + 1] / voxelM)},` +
          `${Math.round(pos[i * 3 + 2] / voxelM)}`
        if (occupied.has(key)) continue
        occupied.add(key)
        keep.push(i)
      }

      if (indices) prim.setIndices(null)
      prim.setAttribute('POSITION', subsetAccessor(doc, buffer, posAcc, keep))
      for (const semantic of prim.listSemantics()) {
        if (semantic === 'POSITION') continue
        const acc = prim.getAttribute(semantic)
        if (acc) prim.setAttribute(semantic, subsetAccessor(doc, buffer, acc, keep))
      }
      remaining += keep.length
    }
  }
  return remaining
}

/** Create a new accessor containing only the given element indices. */
function subsetAccessor(
  doc: Document,
  buffer: ReturnType<Document['createBuffer']>,
  acc: Accessor,
  keep: number[],
): Accessor {
  const elementSize = acc.getElementSize()
  const src = acc.getArray()!
  const ArrayCtor = src.constructor as new (len: number) => typeof src
  const dst = new ArrayCtor(keep.length * elementSize)
  for (let k = 0; k < keep.length; k++) {
    const s = keep[k] * elementSize
    for (let c = 0; c < elementSize; c++) dst[k * elementSize + c] = src[s + c]
  }
  return doc
    .createAccessor(acc.getName())
    .setExtras(acc.getExtras())
    .setType(acc.getType())
    .setNormalized(acc.getNormalized())
    .setArray(dst)
    .setBuffer(buffer)
}
