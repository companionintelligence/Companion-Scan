/**
 * A whole-Place export's layers (G16): each scan's layer files (src/shared/scan-layers.ts) under that scan's node in the
 * export (server/world_export.ts), when the export asks for them with `includeLayers`.
 *
 * A layer's coordinates are its scan's frame, and the scan's node in the export carries that frame into the Place (its
 * matrix is the scan's `localToWorld`), so the layer's one node goes under the scan's node as it is: its own transform,
 * its name and its `extras.layer`, so a reader finds each layer as it would in the layer's own file or in the scan's
 * bundle (./layer_bundle.ts). A splat brings KHR_gaussian_splatting with it, used and never required
 * ({@link settleSplatExtension}).
 *
 * The splats of one export are held to one budget, {@link EXPORT_SPLAT_BUDGET}, because the export is one file that a
 * person downloads and opens whole. A splat layer is weighed before it is read, by its record's count and its file's
 * size, and again once read, by what its node holds. One that does not fit is left out and named, and the export is made
 * without it. The scans' own splats are weighed first and are never left out: they are the scans.
 *
 * A layer that cannot be read, has no node of the name its record gives, or holds a splat that nests an extension this
 * server cannot write back (./khr_gaussian_splatting.ts) is left out and named in the same way.
 */
import type { Document, Node } from '@gltf-transform/core'
import { mergeDocuments } from '@gltf-transform/functions'
import {
  KHR_GAUSSIAN_SPLATTING,
  documentHasSplats,
  isSplatPrimitive,
  uncarriedSplatExtensions,
} from './khr_gaussian_splatting.ts'
import type { ScanLayerRecord } from '../../src/shared/scan-layers.ts'

/** One layer of a scan as the export job offers it: its record, its size, and a way to read it that runs only if it is taken. */
export interface ExportLayerSource {
  record: ScanLayerRecord
  /** The layer file's size on disk, in bytes: near enough what it adds to the export, known before it is read. */
  bytes: number
  /** Reads the layer file. Called only for a layer the export takes, so a layer over the budget is never read. */
  read(): Promise<Document>
}

export interface ExportSplatBudget {
  /** The most bytes of splat data, all the splats of the export together. */
  maxBytes: number
  /** The most gaussians, all the splats of the export together. */
  maxSplats: number
}

/**
 * The desktop's splat budget (src/viewer/splat-budget.ts `SPLAT_BUDGETS.desktop`, provisional and not measured there
 * either): the most a desktop is asked to download and hold for one splat artifact. A whole-Place export is one
 * artifact, so the budget is for all its splats together. Repeated here because server code cannot import that module,
 * whose types reach the viewer's renderer; tests/unit/node/export_splat_budget.test.ts holds the two equal.
 */
export const EXPORT_SPLAT_BUDGET: Readonly<ExportSplatBudget> = { maxBytes: 1024 * 1024 * 1024, maxSplats: 8_000_000 }

/** A layer of an exported scan that the export does not hold, and why. */
export interface LayerLeftOut {
  scanId: string
  /** The layer's id (src/shared/scan-layers.ts LAYER_NODE_NAMES). */
  id: string
  reason: string
}

export interface ExportLayers {
  /** Layer nodes the export holds. */
  layerCount: number
  layersLeftOut: LayerLeftOut[]
}

/** How much splat a set of nodes draws: gaussians, and the bytes of their accessors, each mesh and accessor counted once. */
export interface SplatWeight {
  splats: number
  bytes: number
}

/** The splats under `nodes`, their children included. */
export function splatWeight(nodes: Iterable<Node>): SplatWeight {
  const meshes = new Set<NonNullable<ReturnType<Node['getMesh']>>>()
  const visit = (node: Node): void => {
    const mesh = node.getMesh()
    if (mesh) meshes.add(mesh)
    for (const child of node.listChildren()) visit(child)
  }
  for (const node of nodes) visit(node)
  const weight: SplatWeight = { splats: 0, bytes: 0 }
  const counted = new Set<object>()
  for (const mesh of meshes) {
    for (const prim of mesh.listPrimitives()) {
      if (!isSplatPrimitive(prim)) continue
      weight.splats += prim.getAttribute('POSITION')?.getCount() ?? 0
      for (const accessor of [...prim.listAttributes(), prim.getIndices()]) {
        if (!accessor || counted.has(accessor)) continue
        counted.add(accessor)
        weight.bytes += accessor.getByteLength()
      }
    }
  }
  return weight
}

/** Why adding `more` to `used` would go over `budget`, or null when it fits. */
function overBudget(used: SplatWeight, more: SplatWeight, budget: ExportSplatBudget): string | null {
  if (used.splats + more.splats > budget.maxSplats) {
    return `its ${more.splats} gaussians would take the export's splats past ${budget.maxSplats} (${used.splats} already in it)`
  }
  if (used.bytes + more.bytes > budget.maxBytes) {
    return `its ${more.bytes} bytes of splat would take the export's splats past ${budget.maxBytes} bytes (${used.bytes} already in it)`
  }
  return null
}

/**
 * Puts each scan's layers under its node. `roots` are the scene's children; a scan's node is the one whose extras carry
 * its `scanId` (server/world_export.ts writes it), and any other node is passed over. A scan's node keeps its name, the
 * scan's label, which the warnings use. Layers go in the order the scans and each index list them, so the budget takes
 * the first that fit.
 */
export async function attachScanLayers(
  doc: Document,
  roots: readonly Node[],
  layersByScan: ReadonlyMap<string, readonly ExportLayerSource[]>,
  budget: ExportSplatBudget,
  warnings: string[],
): Promise<ExportLayers> {
  const scanRoots = roots.filter((root) => typeof root.getExtras()['scanId'] === 'string')
  const used = splatWeight(scanRoots)
  const result: ExportLayers = { layerCount: 0, layersLeftOut: [] }
  for (const root of scanRoots) {
    const scanId = root.getExtras()['scanId'] as string
    for (const source of layersByScan.get(scanId) ?? []) {
      const { record } = source
      const leaveOut = (reason: string): void => {
        result.layersLeftOut.push({ scanId, id: record.id, reason })
        warnings.push(`The ${record.id} layer of scan "${root.getName()}" is not in this export: ${reason}.`)
      }
      // Weighed before it is read: a layer that cannot fit is never loaded into memory.
      if (record.type === 'gaussian-splat') {
        const over = overBudget(used, { splats: record.count, bytes: source.bytes }, budget)
        if (over) {
          leaveOut(over)
          continue
        }
      }
      let layerDoc: Document
      try {
        layerDoc = await source.read()
      } catch (err) {
        leaveOut(`its file could not be read (${err instanceof Error ? err.message : String(err)})`)
        continue
      }
      // Merged in, it would make the whole write refuse; left out, the scan and its other layers are still exported.
      const uncarried = uncarriedSplatExtensions(layerDoc)
      if (uncarried.length > 0) {
        leaveOut(`its splat uses ${uncarried.join(' and ')}, which this server cannot write back`)
        continue
      }
      const layerNode = layerDoc.getRoot().listNodes().find((node) => node.getName() === record.node)
      if (!layerNode) {
        leaveOut(`its file has no node named ${record.node}`)
        continue
      }
      // Weighed again by what the file holds: the record is only what the file says of itself.
      const weight = splatWeight([layerNode])
      if (weight.splats > 0) {
        const over = overBudget(used, weight, budget)
        if (over) {
          leaveOut(over)
          continue
        }
      }
      const map = mergeDocuments(doc, layerDoc)
      const merged = map.get(layerNode) as Node
      // The layer's own scenes came along as scenes of their own; its node moves under the scan's, and they go.
      for (const layerScene of layerDoc.getRoot().listScenes()) map.get(layerScene)?.dispose()
      merged.getParentNode()?.removeChild(merged)
      root.addChild(merged)
      used.splats += weight.splats
      used.bytes += weight.bytes
      result.layerCount += 1
    }
  }
  return result
}

/**
 * KHR_gaussian_splatting as an export lists it: used and never required, as every splat file this server writes lists it
 * (a reader without the extension draws each splat's COLOR_0 points), so a scan uploaded with it required is exported
 * with it used only. When no splat is left (one left out, or dropped with a scene the export does not draw), it is not
 * listed at all. Call it after the export's prune.
 */
export function settleSplatExtension(doc: Document): void {
  const extension = doc.getRoot().listExtensionsUsed().find((candidate) => candidate.extensionName === KHR_GAUSSIAN_SPLATTING)
  if (!extension) return
  if (documentHasSplats(doc)) extension.setRequired(false)
  else extension.dispose()
}
