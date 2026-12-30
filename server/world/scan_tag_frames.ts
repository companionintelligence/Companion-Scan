/**
 * The frames of a scan's tag nodes in the GLB the editor draws (TAM-2), for the Memory push: a person's move is the local
 * transform of the node the editor moved, and only the GLB says which node that was and where its parent sits
 * (src/shared/object-move.ts). The world export reads the same GLB whole (server/world_export.ts); the push needs only
 * its node tree, so it reads the GLB's JSON chunk and leaves the meshes, which may be Draco-compressed, alone.
 *
 * The GLB is the one the editor loads: the optimizer's output when the scan's manifest names one, else the upload, the
 * rule scanGlbBytesForExport in server/main.ts applies for the export.
 */
import { isObjectId } from '../../src/shared/object-id.ts'
import { composeMat4, isTriangleMode, type TagNodeFrames } from '../../src/shared/object-move.ts'
import { isMatrix16, multiplyMat4 } from '../../src/world/mat4.ts'
import { tagFramesOnWorker } from '../glb_worker.ts'

/** A tag node's frames, and where its parent sits in the scan. */
export interface ScanTagFrames extends TagNodeFrames {
  /** The matrix of the tag node's parent in the scan's frame: its ancestors' local matrices, composed. */
  parent: number[]
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const GLB_MAGIC = 0x46546c67 // 'glTF'
const JSON_CHUNK = 0x4e4f534a // 'JSON'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const numbers = (value: unknown, length: number): number[] | null =>
  Array.isArray(value) && value.length === length && value.every((n) => typeof n === 'number' && Number.isFinite(n)) ? value as number[] : null

/** The JSON chunk of a binary glTF, its bytes as they are in `bytes`, or null when `bytes` is not one. */
export function glbJsonChunk(bytes: Uint8Array): Uint8Array | null {
  if (bytes.byteLength < 20) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(0, true) !== GLB_MAGIC || view.getUint32(4, true) !== 2) return null
  const length = view.getUint32(12, true)
  if (view.getUint32(16, true) !== JSON_CHUNK || 20 + length > bytes.byteLength) return null
  return bytes.subarray(20, 20 + length)
}

/** A GLB JSON chunk, parsed, or null when it is not a JSON object. */
function jsonObjectOf(chunk: Uint8Array): Record<string, unknown> | null {
  try {
    const json: unknown = JSON.parse(new TextDecoder().decode(chunk))
    return isRecord(json) ? json : null
  } catch {
    return null
  }
}

/** The JSON chunk of a binary glTF, parsed, or null when `bytes` is not one. */
export function glbJson(bytes: Uint8Array): Record<string, unknown> | null {
  const chunk = glbJsonChunk(bytes)
  return chunk ? jsonObjectOf(chunk) : null
}

/**
 * tagFramesOf the GLB JSON chunk `chunk`, or none when it is not a JSON object. The parse holds the thread it runs on for
 * as long as it takes, which for a scan's chunk can be seconds: readScanTagFrames runs this on a worker (server/glb_worker.ts).
 */
export function tagFramesOfJsonChunk(chunk: Uint8Array): Map<string, ScanTagFrames> {
  const json = jsonObjectOf(chunk)
  return json ? tagFramesOf(json) : new Map()
}

/** A glTF node's local matrix: its `matrix`, or its translation, rotation and scale composed. */
function localMatrix(node: Record<string, unknown>): number[] {
  const matrix = node['matrix']
  if (isMatrix16(matrix)) return [...matrix]
  return composeMat4(numbers(node['translation'], 3) ?? [0, 0, 0], numbers(node['rotation'], 4) ?? [0, 0, 0, 1], numbers(node['scale'], 3) ?? [1, 1, 1])
}

/**
 * The tag nodes of a glTF's default scene by key, as the export keys them (applyObjectEdits): a node with a label of its
 * own and no labelled ancestor, keyed by its objectId, or its name for a scan exported before objectIds. The first node
 * of a key wins.
 */
export function tagFramesOf(json: Record<string, unknown>): Map<string, ScanTagFrames> {
  const found = new Map<string, ScanTagFrames>()
  const nodes = Array.isArray(json['nodes']) ? json['nodes'] : []
  const meshes = Array.isArray(json['meshes']) ? json['meshes'] : []
  const scenes = Array.isArray(json['scenes']) ? json['scenes'] : []
  const scene = scenes[typeof json['scene'] === 'number' ? json['scene'] : 0]
  if (!isRecord(scene) || !Array.isArray(scene['nodes'])) return found

  const nodeAt = (index: unknown): Record<string, unknown> | null =>
    typeof index === 'number' && isRecord(nodes[index]) ? nodes[index] as Record<string, unknown> : null
  // A mesh three's GLTFLoader loads as a Mesh: one primitive, of triangles (resolveDetectionMesh only takes those).
  const holdsTriangleMesh = (node: Record<string, unknown>): boolean => {
    const mesh = typeof node['mesh'] === 'number' ? meshes[node['mesh']] : undefined
    const primitives = isRecord(mesh) && Array.isArray(mesh['primitives']) ? mesh['primitives'] : []
    if (primitives.length !== 1 || !isRecord(primitives[0])) return false
    const mode = primitives[0]['mode']
    return isTriangleMode(typeof mode === 'number' ? mode : undefined)
  }
  const childrenOf = (node: Record<string, unknown>): Record<string, unknown>[] =>
    (Array.isArray(node['children']) ? node['children'] : []).map(nodeAt).filter((child) => child !== null)

  const seen = new Set<Record<string, unknown>>()
  const walk = (node: Record<string, unknown>, parent: number[], labelledAbove: boolean): void => {
    // A node listed twice (a malformed file) is walked once, so a cycle cannot loop.
    if (seen.has(node)) return
    seen.add(node)
    const extras = isRecord(node['extras']) ? node['extras'] : {}
    const labelled = Boolean(extras['label'])
    if (labelled && !labelledAbove) {
      const name = typeof node['name'] === 'string' ? node['name'] : ''
      const key = isObjectId(extras['objectId']) ? extras['objectId'] : name
      if (key && !found.has(key)) {
        const geometry = holdsTriangleMesh(node) ? undefined : childrenOf(node).find(holdsTriangleMesh)
        found.set(key, { parent, node: localMatrix(node), geometry: geometry ? localMatrix(geometry) : null })
      }
    }
    const own = multiplyMat4(parent, localMatrix(node))
    for (const child of childrenOf(node)) walk(child, own, labelledAbove || labelled)
  }
  for (const root of scene['nodes'].map(nodeAt)) if (root) walk(root, IDENTITY, false)
  return found
}

/**
 * The tag frames of scan `filename` in `scansDir`, from the GLB the editor loads, read on a worker. Empty when there is no
 * readable GLB: then nobody can say where a move put a tag, and the push sends the place the capture gave it. A worker that
 * fails to answer is not such a GLB. The chunk is then read on this thread, as it was before the worker, so a moved tag is
 * not sent back to where the capture put it.
 */
export async function readScanTagFrames(
  scansDir: string,
  filename: string,
  read: { readFile: (path: string) => Promise<Uint8Array>; readTextFile: (path: string) => Promise<string> },
): Promise<Map<string, ScanTagFrames>> {
  let target = filename
  try {
    const manifest: unknown = JSON.parse(await read.readTextFile(`${scansDir}/${filename.replace(/\.glb$/i, '')}.manifest.json`))
    const optimized = isRecord(manifest) && isRecord(manifest['artifacts']) ? manifest['artifacts']['optimized'] : undefined
    const name = isRecord(optimized) ? optimized['filename'] : undefined
    // A file beside the scan, never a path out of the scans folder.
    if (typeof name === 'string' && name !== '' && !/[\\/]/.test(name) && name !== '.' && name !== '..') target = name
  } catch { /* no manifest: the editor loads the upload */ }
  let chunk: Uint8Array | null
  try {
    chunk = glbJsonChunk(await read.readFile(`${scansDir}/${target}`))
  } catch {
    return new Map()
  }
  if (!chunk) return new Map()
  try {
    return await tagFramesOnWorker(chunk)
  } catch (error) {
    console.warn(`[scan-tag-frames] ${target}: read on this thread, as the worker failed: ${error instanceof Error ? error.message : String(error)}`)
    try {
      return tagFramesOfJsonChunk(chunk)
    } catch {
      return new Map()
    }
  }
}
