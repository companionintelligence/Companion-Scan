/**
 * GET /scans/<base>.glb/bundle.glb: the scan's scene and each of its layers in one GLB, made on request.
 *
 * The scan file is read as stored and every layer listed in `<base>.layers.json` whose file is on disk is merged in:
 * its one node goes into the scan's default scene, at the scene root, because a layer's coordinates are the scan
 * frame (src/shared/scan-layers.ts) and the scan's scene root is that frame. The node keeps its name and its
 * `extras.layer`, so a reader finds each layer in the bundle as it would in the layer's own file. A splat brings
 * KHR_gaussian_splatting with it, in `extensionsUsed` only.
 *
 * Nothing is written to disk: the bundle is a view of files that each have one owner. Making one holds the scan and
 * every layer in memory several times over (about 1 GB for a 1M-gaussian splat layer), so the route makes them through
 * {@link layerBundleOnce}: one at a time per scan, shared by the requests that ask meanwhile, and
 * {@link BUNDLE_BUILDS_AT_ONCE} at a time in all.
 *
 * A splat that carries an extension of its own (SPZ compression, say) cannot be written back
 * (./khr_gaussian_splatting.ts): a layer holding one is left out and named, and a scan holding one has no bundle.
 */
import { NodeIO, VertexLayout, type Node } from '@gltf-transform/core'
import { KHRDracoMeshCompression } from '@gltf-transform/extensions'
import { getGltfReadIO } from '../pipeline.ts'
import { readBytes } from '../fs_util.ts'
import { SCAN_GLTF_EXTENSIONS, UncarriedSplatExtensionError, uncarriedSplatExtensions } from './khr_gaussian_splatting.ts'
import { presentScanLayers } from './scan_layers.ts'
import type { ScanLayerRecord } from '../../src/shared/scan-layers.ts'

export interface LayerBundle {
  bytes: Uint8Array<ArrayBuffer>
  /** The layers the bundle holds, in index order. */
  layers: ScanLayerRecord[]
  /** Layers in the index that could not be read or carried, with why. They are left out, and the bundle is still made. */
  skipped: Array<{ id: string; reason: string }>
}

export async function composeLayerBundle(scansDir: string, scanFile: string): Promise<LayerBundle> {
  // Lazy: @gltf-transform/functions loads sharp, which the read-only callers of this server never need until here.
  const { mergeDocuments, unpartition } = await import('@gltf-transform/functions')
  const io = await getGltfReadIO()
  const doc = await io.readBinary(await readBytes(`${scansDir}/${scanFile}`))
  // Checked before any layer is read: the write at the end would refuse it anyway, after all the work.
  const uncarried = uncarriedSplatExtensions(doc)
  if (uncarried.length > 0) throw new UncarriedSplatExtensionError(uncarried, 'Download the scan and its layers one by one instead.')
  const root = doc.getRoot()
  const scene = root.getDefaultScene() ?? root.listScenes()[0] ?? doc.createScene('scan')
  root.setDefaultScene(scene)

  const index = await presentScanLayers(scansDir, scanFile)
  const layers: ScanLayerRecord[] = []
  const skipped: LayerBundle['skipped'] = []
  for (const record of index.layers) {
    try {
      const layerDoc = await io.readBinary(await readBytes(`${scansDir}/${record.file}`))
      // Merged in, it would make the whole write refuse; left out, the scan and the other layers are still served.
      const layerUncarried = uncarriedSplatExtensions(layerDoc)
      if (layerUncarried.length > 0) throw new UncarriedSplatExtensionError(layerUncarried)
      const layerNode = layerDoc.getRoot().listNodes().find((node) => node.getName() === record.node)
      if (!layerNode) throw new Error(`no node named ${record.node}`)
      const map = mergeDocuments(doc, layerDoc)
      const merged = map.get(layerNode) as Node
      // The layer's own scenes came along as scenes of their own; the node moves to the scan's, and they go.
      for (const layerScene of layerDoc.getRoot().listScenes()) map.get(layerScene)?.dispose()
      merged.getParentNode()?.removeChild(merged)
      scene.addChild(merged)
      layers.push(record)
    } catch (err) {
      skipped.push({ id: record.id, reason: err instanceof Error ? err.message : String(err) })
    }
  }

  // One buffer, as a GLB must have.
  await doc.transform(unpartition())
  // A Draco-compressed scan was decoded on read; with no encoder here, writing it compressed again is not possible, and
  // the decoded geometry is what the bundle carries (server/world_export.ts does the same).
  for (const extension of root.listExtensionsUsed()) {
    if (extension.extensionName === KHRDracoMeshCompression.EXTENSION_NAME) extension.dispose()
  }
  const bytes = await new NodeIO().registerExtensions(SCAN_GLTF_EXTENSIONS).setVertexLayout(VertexLayout.SEPARATE).writeBinary(doc)
  // writeBinary allocates the GLB in an ArrayBuffer of its own, which is what a Response body takes.
  return { bytes: bytes as Uint8Array<ArrayBuffer>, layers, skipped }
}

/**
 * How many bundles are made at once, of all scans together. One build of a scan with a 1M-gaussian splat layer peaked
 * near 1.1 GB, each build alongside it added about 170 MB, and the work is mostly synchronous (measured in review
 * finding gltf-layers-bundle-unbounded-memory), on the appliance that also runs the job pump.
 */
export const BUNDLE_BUILDS_AT_ONCE = 1
/** The Retry-After, in seconds, of a request refused because {@link BUNDLE_BUILDS_AT_ONCE} bundles are being made. */
export const BUNDLE_RETRY_AFTER_S = 5

/** A bundle asked for while {@link BUNDLE_BUILDS_AT_ONCE} bundles of other scans are being made. */
export class BundleBusyError extends Error {
  readonly retryAfterSeconds = BUNDLE_RETRY_AFTER_S

  constructor() {
    super(`The server is making as many layered GLBs as it makes at once (${BUNDLE_BUILDS_AT_ONCE}). Try again in ${BUNDLE_RETRY_AFTER_S} seconds.`)
    this.name = 'BundleBusyError'
  }
}

/** The bundles being made, by scan path, each until it settles. */
const building = new Map<string, Promise<LayerBundle>>()

/**
 * {@link composeLayerBundle}, made once for every request that asks for the same scan while it is being made: they all
 * get the one result, success or failure. A request for another scan while {@link BUNDLE_BUILDS_AT_ONCE} are being made
 * is refused with {@link BundleBusyError}, which the route answers 503 with Retry-After. Nothing is kept once a build
 * settles, so the next request makes it afresh from the files as they are then. `compose` is for tests.
 */
export function layerBundleOnce(
  scansDir: string,
  scanFile: string,
  compose: (scansDir: string, scanFile: string) => Promise<LayerBundle> = composeLayerBundle,
): Promise<LayerBundle> {
  const key = `${scansDir}/${scanFile}`
  const pending = building.get(key)
  if (pending) return pending
  if (building.size >= BUNDLE_BUILDS_AT_ONCE) return Promise.reject(new BundleBusyError())
  const made = compose(scansDir, scanFile).finally(() => building.delete(key))
  building.set(key, made)
  return made
}
