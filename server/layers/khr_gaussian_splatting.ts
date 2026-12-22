/**
 * KHR_gaussian_splatting, carried through glTF-Transform unchanged.
 *
 * glTF-Transform 4.4.0 has no implementation of the extension, and it drops what it has not registered: the reader
 * warns and skips the primitive's `extensions.KHR_gaussian_splatting` object, the writer then leaves the name out of
 * `extensionsUsed`, and a splat GLB comes out of any read/write pass as a point cloud with odd attributes. The
 * attributes themselves (`KHR_gaussian_splatting:ROTATION` and the rest) are core primitive attributes and survive,
 * so all this extension has to keep is the small JSON object on the primitive (`kernel`, `colorSpace`, `projection`,
 * `sortingMethod`). It keeps that object as it was read and writes it back as it is. An extension nested in that object
 * (SPZ compression, say) is read with it but never written back: see {@link nestedSplatExtensions}.
 *
 * The extension goes in `extensionsUsed` only, never `extensionsRequired` (the spec's rule: a viewer without it draws
 * the COLOR_0 points). glTF-Transform lists every created extension in `extensionsUsed` and none in
 * `extensionsRequired` unless `setRequired(true)`, which nothing here calls.
 *
 * `quantize()` is the other way a splat is lost: it throws on any semantic that is neither core nor `_`-prefixed, and
 * its position quantization moves a dequantization transform onto the mesh's node, which would scale every gaussian
 * (their SCALE is in the node's units). {@link withSplatsSetAside} runs a transform with the splat meshes out of the
 * document's mesh list. Runtime-agnostic, like server/pipeline.ts: no Node or browser globals.
 */
import {
  Extension,
  ExtensionProperty,
  Node,
  PropertyType,
  VertexLayout,
  type Document,
  type GLTF,
  type IProperty,
  type NodeIO,
  type Nullable,
  type Primitive,
  type ReaderContext,
  type WriterContext,
} from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'

export const KHR_GAUSSIAN_SPLATTING = 'KHR_gaussian_splatting'

/** Every splat attribute's semantic starts with this. */
export const SPLAT_ATTRIBUTE_PREFIX = `${KHR_GAUSSIAN_SPLATTING}:`

/**
 * The extensions nested in a splat's KHR_gaussian_splatting object (`extensions.KHR_gaussian_splatting.extensions`),
 * sorted: SPZ or L-GSC compression, another kernel. None is implemented here, and none can be written back as it was
 * read. SPZ's `bufferView` and L-GSC's accessor map point into the file; a write renumbers buffer views and accessors
 * and drops a view no accessor uses, so a verbatim copy would point at other bytes and the compressed payload would be
 * gone, while the splat's own accessors hold no data (khr-spec spz-2 README "Accessors"). So the writer refuses such a
 * splat ({@link UncarriedSplatExtensionError}), and a caller that can do without it looks first
 * ({@link uncarriedSplatExtensions}).
 */
export function nestedSplatExtensions(prim: Primitive): string[] {
  const nested = prim.getExtension<GaussianSplatting>(KHR_GAUSSIAN_SPLATTING)?.getDefinition()['extensions']
  return nested && typeof nested === 'object' && !Array.isArray(nested) ? Object.keys(nested).sort() : []
}

/** Every nested extension ({@link nestedSplatExtensions}) of a document's splats, each named once, sorted. */
export function uncarriedSplatExtensions(doc: Document): string[] {
  const names = new Set<string>()
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) for (const name of nestedSplatExtensions(prim)) names.add(name)
  }
  return [...names].sort()
}

/**
 * The accessors of a compressed splat, read from a GLB's JSON before it is decoded: every attribute of a primitive whose
 * KHR_gaussian_splatting object nests an extension that `extensionsUsed` lists (SPZ compression, say), where the
 * accessor has no buffer view and is not sparse. Such an accessor holds no data of its own: its values are in the
 * compressed stream (khr-spec spz-2 README "Accessors"), which this server cannot decode ({@link nestedSplatExtensions}).
 * glTF-Transform would fill each with `count` zeros, so server/pipeline.ts reads them as empty instead.
 */
export function compressedSplatAccessors(json: GLTF.IGLTF): Set<number> {
  const accessors = new Set<number>()
  const used: unknown[] = Array.isArray(json.extensionsUsed) ? json.extensionsUsed : []
  if (!used.includes(KHR_GAUSSIAN_SPLATTING)) return accessors
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      const splat = prim.extensions?.[KHR_GAUSSIAN_SPLATTING] as { extensions?: unknown } | undefined
      const nested = splat && typeof splat === 'object' ? splat.extensions : undefined
      if (!nested || typeof nested !== 'object' || Array.isArray(nested)) continue
      if (!Object.keys(nested).some((name) => used.includes(name))) continue
      for (const index of Object.values(prim.attributes ?? {})) {
        const accessor = json.accessors?.[index]
        if (accessor && accessor.bufferView === undefined && !accessor.sparse) accessors.add(index)
      }
    }
  }
  return accessors
}

/** A write, or a pass that would end in one, of a splat whose nested extensions this server cannot carry. */
export class UncarriedSplatExtensionError extends Error {
  readonly extensions: string[]

  /** `consequence` is a sentence on what the caller does instead, for the message a person reads. */
  constructor(extensions: string[], consequence?: string) {
    super(`The Gaussian splat uses ${extensions.join(' and ')}, which this server does not implement and cannot write back.`
      + (consequence ? ` ${consequence}` : ''))
    this.name = 'UncarriedSplatExtensionError'
    this.extensions = extensions
  }
}

interface IGaussianSplatting extends IProperty {
  definition: Record<string, unknown>
}

/** The extension object of one splat primitive, kept verbatim. */
export class GaussianSplatting extends ExtensionProperty<IGaussianSplatting> {
  static EXTENSION_NAME = KHR_GAUSSIAN_SPLATTING
  declare extensionName: typeof KHR_GAUSSIAN_SPLATTING
  declare propertyType: 'GaussianSplatting'
  declare parentTypes: [PropertyType.PRIMITIVE]

  protected init(): void {
    this.extensionName = KHR_GAUSSIAN_SPLATTING
    this.propertyType = 'GaussianSplatting'
    this.parentTypes = [PropertyType.PRIMITIVE]
  }

  protected getDefaults(): Nullable<IGaussianSplatting> {
    return Object.assign(super.getDefaults(), { definition: {} })
  }

  /** The primitive's `extensions.KHR_gaussian_splatting` object: `kernel`, `colorSpace` and the rest. */
  getDefinition(): Record<string, unknown> {
    return this.get('definition')
  }

  setDefinition(definition: Record<string, unknown>): this {
    return this.set('definition', definition)
  }
}

export class KHRGaussianSplatting extends Extension {
  static readonly EXTENSION_NAME = KHR_GAUSSIAN_SPLATTING
  readonly extensionName = KHR_GAUSSIAN_SPLATTING

  createGaussianSplatting(): GaussianSplatting {
    return new GaussianSplatting(this.document.getGraph())
  }

  read(context: ReaderContext): this {
    const meshDefs = context.jsonDoc.json.meshes ?? []
    meshDefs.forEach((meshDef, meshIndex) => {
      const prims = context.meshes[meshIndex]?.listPrimitives() ?? []
      ;(meshDef.primitives ?? []).forEach((primDef, primIndex) => {
        const definition = (primDef.extensions as Record<string, unknown> | undefined)?.[KHR_GAUSSIAN_SPLATTING]
        const prim = prims[primIndex]
        if (!prim || !definition || typeof definition !== 'object' || Array.isArray(definition)) return
        prim.setExtension(KHR_GAUSSIAN_SPLATTING, this.createGaussianSplatting().setDefinition(structuredClone(definition as Record<string, unknown>)))
      })
    })
    return this
  }

  write(context: WriterContext): this {
    const meshDefs = context.jsonDoc.json.meshes ?? []
    for (const mesh of this.document.getRoot().listMeshes()) {
      const meshIndex = context.meshIndexMap.get(mesh)
      if (meshIndex === undefined) continue
      mesh.listPrimitives().forEach((prim, primIndex) => {
        const splat = prim.getExtension<GaussianSplatting>(KHR_GAUSSIAN_SPLATTING)
        const primDef = meshDefs[meshIndex]?.primitives[primIndex]
        if (!splat || !primDef) return
        // Written verbatim, a nested extension would point at bytes this write has renumbered or dropped.
        const nested = nestedSplatExtensions(prim)
        if (nested.length > 0) throw new UncarriedSplatExtensionError(nested)
        primDef.extensions = { ...(primDef.extensions ?? {}), [KHR_GAUSSIAN_SPLATTING]: structuredClone(splat.getDefinition()) }
      })
    }
    return this
  }
}

/**
 * Every extension a scan GLB may carry: glTF-Transform's own and this one. Register this, not ALL_EXTENSIONS, on any
 * IO that reads or writes a scan or a layer, or a splat in it is dropped on the way through.
 */
export const SCAN_GLTF_EXTENSIONS = [...ALL_EXTENSIONS, KHRGaussianSplatting]

/**
 * Whether a primitive is a Gaussian splat. Its attribute names count as well as its extension object, so a splat read
 * by an IO that dropped the object is still kept away from quantize(), which would throw on those names.
 */
export function isSplatPrimitive(prim: Primitive): boolean {
  return prim.getExtension(KHR_GAUSSIAN_SPLATTING) !== null
    || prim.listSemantics().some((semantic) => semantic.startsWith(SPLAT_ATTRIBUTE_PREFIX))
}

export function documentHasSplats(doc: Document): boolean {
  return doc.getRoot().listMeshes().some((mesh) => mesh.listPrimitives().some(isSplatPrimitive))
}

/**
 * Runs `run` (a quantize(), in practice) with every splat out of the document's mesh list, and puts them back as they
 * were, whether `run` succeeded or threw.
 *
 * quantize() walks `root.listMeshes()` and throws on a mesh with no POSITION, so taking only the splat primitives out
 * of a mesh is not enough: a mesh that held nothing but splats is disposed, and rebuilt afterwards under the same
 * name, extras and weights, on the same nodes, around the same primitive objects (their accessors are untouched; a
 * detached primitive still holds them, so quantize's prune keeps them). A mesh that mixes a splat with other
 * primitives first has its splats moved to a mesh of their own on a new child node with no transform: quantize then
 * moves the dequantization transform onto a child of its own for the other primitives (a node with children gets one,
 * see transformMeshParents), and the splat keeps the placement it had.
 */
export async function withSplatsSetAside<T>(doc: Document, run: () => Promise<T>): Promise<T> {
  const root = doc.getRoot()
  for (const mesh of root.listMeshes()) {
    const prims = mesh.listPrimitives()
    const splats = prims.filter(isSplatPrimitive)
    if (splats.length === 0 || splats.length === prims.length) continue
    const splatMesh = doc.createMesh(`${mesh.getName() || 'mesh'}-splat`)
    for (const prim of splats) {
      mesh.removePrimitive(prim)
      splatMesh.addPrimitive(prim)
    }
    for (const parent of mesh.listParents()) {
      if (parent instanceof Node) parent.addChild(doc.createNode(splatMesh.getName()).setMesh(splatMesh))
    }
  }

  const held = root.listMeshes()
    .filter((mesh) => mesh.listPrimitives().length > 0 && mesh.listPrimitives().every(isSplatPrimitive))
    .map((mesh) => {
      const entry = {
        name: mesh.getName(),
        extras: mesh.getExtras(),
        weights: mesh.getWeights(),
        extensions: mesh.listExtensions(),
        prims: mesh.listPrimitives(),
        nodes: mesh.listParents().filter((parent): parent is Node => parent instanceof Node),
      }
      for (const prim of entry.prims) mesh.removePrimitive(prim)
      mesh.dispose()
      return entry
    })

  try {
    return await run()
  } finally {
    for (const entry of held) {
      const mesh = doc.createMesh(entry.name).setExtras(entry.extras).setWeights(entry.weights)
      for (const extension of entry.extensions) mesh.setExtension(extension.extensionName, extension)
      for (const prim of entry.prims) mesh.addPrimitive(prim)
      for (const node of entry.nodes) node.setMesh(mesh)
    }
  }
}

/**
 * Writes a GLB, with one buffer view per attribute when the document holds a splat.
 *
 * Interleaving is valid glTF, but a splat's attributes are wide (SH degree 3 alone is 180 bytes a gaussian), and an
 * interleaved stride past 252 bytes is not; splat-transform and the layer writers lay them out one per view, so this
 * keeps that. The IO's layout is read when writeBinary is called (PlatformIO.writeJSON builds its options before its
 * first await), so the IO is set back to INTERLEAVED, glTF-Transform's default and the layout of every IO that calls
 * this, before the write finishes, and no other write on a shared IO sees the change.
 */
export async function writeScanGlb(io: NodeIO, doc: Document): Promise<Uint8Array> {
  if (!documentHasSplats(doc)) return io.writeBinary(doc)
  io.setVertexLayout(VertexLayout.SEPARATE)
  let pending: Promise<Uint8Array>
  try {
    pending = io.writeBinary(doc)
  } finally {
    io.setVertexLayout(VertexLayout.INTERLEAVED)
  }
  return pending
}
