/**
 * The stable id of a tag or a detected object (TAM-4): what the editor's patches, the server and Companion Memory key an
 * object by, from one export of a capture to the next.
 *
 * The exporters name each tag's or detection's GLB node by its label and its place among the boxes (`Sofa_003`), and wrote
 * that same name as the node's `objectId` (in its extras and in the sidecar's detection entry). A place among the boxes is
 * not an identity: deleting the first tag renumbers every one after it, and the edits saved against `Sofa_003` land on
 * another sofa. So a detection now carries an `objectId` minted once, when it is first seen, and kept with it on the
 * device, and the exporters write that as the node's `objectId`. The node keeps its label-and-number name for people
 * reading the file.
 *
 * Every reader keys an object by its `objectId` when it has one and by its node's name when it has none. Scans exported
 * before this wrote `objectId` equal to the node's name, so their keys are what they were, and so are the patches made
 * against them. The Quest exporter writes its objectId under the same name in the node extras and the sidecar.
 *
 * Node-API-free (ADR 0002): the browser, the server and the tests import it.
 */

/** What an objectId may hold: the characters the editor's target ids and the sidecar reader accept, at most 128. */
export const OBJECT_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/

export function isObjectId(value: unknown): value is string {
  return typeof value === 'string' && OBJECT_ID_RE.test(value)
}

/** A UUID as `crypto.randomUUID` and the Quest's `Guid.ToString("D")` write it (TagBook in the Unity perception package). */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** newObjectId's id on an old webview without `randomUUID`: `obj-`, the time in base 36, and 12 random bytes in hex. */
const MINTED_RE = /^obj-[0-9a-z]+-[0-9a-f]{24}$/

/**
 * Whether `value` is an objectId minted for its object (newObjectId, the Quest's TagBook), which names the same object in
 * the next export of the capture. A label and a place among the boxes (legacyObjectName, `Sofa_003`, or the Quest's
 * `Sofa_003_2` for a second one) names whatever box comes third the next time.
 */
export function isStableObjectId(value: unknown): value is string {
  return typeof value === 'string' && (UUID_RE.test(value) || MINTED_RE.test(value))
}

/** The member of `Crypto` this file uses, so a test can hand in a stand-in for an old webview's. */
export type ObjectIdRandomSource = Partial<Pick<Crypto, 'randomUUID' | 'getRandomValues'>>

/**
 * A fresh objectId: a UUID, or on an old webview without `randomUUID` the time and random bytes, as src/shared/ar-run-id.ts
 * does. Only ever compared for equality.
 */
export function newObjectId(
  source: ObjectIdRandomSource | undefined = typeof crypto === 'undefined' ? undefined : crypto,
): string {
  if (typeof source?.randomUUID === 'function') return source.randomUUID()
  const bytes = new Uint8Array(12)
  if (typeof source?.getRandomValues === 'function') source.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  return `obj-${Date.now().toString(36)}-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

/**
 * The name the exporters give a tag's node: the label made safe, an underscore and its 1-based place among the boxes, three
 * digits (src/export/gltf.ts, the Quest's ScanExport.ObjectId). The key of an object exported without an objectId.
 */
export function legacyObjectName(label: string, index: number): string {
  const safeName = label.replace(/[^a-zA-Z0-9]/g, '_').replace(/^_+/, '') || 'Object'
  return `${safeName}_${String(index).padStart(3, '0')}`
}

/** The editor's id for the tag or detection node `objectId` of scan `scanId` (src/viewer/viewer.ts upgradeSemanticMeshes). */
export function objectTargetId(scanId: string, objectId: string): string {
  return `${scanId}:${objectId}:lod`
}

/** The objectId part of an editor target id of scan `scanId`, or null when it names no tag or detection of that scan. */
export function objectIdOfTarget(scanId: string, targetId: string): string | null {
  const prefix = `${scanId}:`
  if (!targetId.startsWith(prefix) || !targetId.endsWith(':lod')) return null
  const id = targetId.slice(prefix.length, -':lod'.length)
  return id.length > 0 ? id : null
}
