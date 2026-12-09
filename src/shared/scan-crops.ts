/**
 * How a detection's photo crop is named and referenced (wave 25, ticket 0008), for the three places that need to
 * agree: the scanner's export, which sends each crop and writes its reference (src/export/gltf.ts); the server, which
 * stores it beside the scan and rewrites the reference to the stored name (server/scan_crops.ts); and the editor, which
 * fetches it (src/viewer/viewer.ts `objectPicture`).
 *
 *   scans/<stem>.glb                   the scan
 *   scans/<stem>.crops/<objectId>.jpg  a crop, referenced from its node's extras as `thumbnailUrl`:
 *                                      `<stem>.crops/<objectId>.jpg`, relative to the GLB as glTF resolves a URI
 *
 * Kept free of DOM and Node APIs so the browser and the server both load it.
 */

/** The multipart field a crop travels in, on the `/upload-scan` body: `crop:<objectId>`. */
export const CROP_FIELD_PREFIX = 'crop:'

/** The folder of a scan's crops: `<stem>.crops`, beside `<stem>.glb`. */
export const CROPS_DIR_SUFFIX = '.crops'

/** An objectId a crop may be named by: the exporter's `<safe label>_<NNN>`, and nothing that could leave the folder. */
export const CROP_ID = /^[A-Za-z0-9_-]{1,96}$/

/** A crop reference: `<stem>.crops/<objectId>.jpg`, whatever the stem. */
const CROP_REFERENCE = /^[A-Za-z0-9_][A-Za-z0-9._-]*\.crops\/([A-Za-z0-9_-]{1,96})\.jpg$/

/** The folder of a stored scan's crops, by the scan's file name (`<stem>.glb` → `<stem>.crops`). */
export function cropsDirOf(scanFilename: string): string {
  return `${scanFilename.replace(/\.glb$/, '')}${CROPS_DIR_SUFFIX}`
}

/** A crop's reference, under a scan's file name: `<stem>.crops/<objectId>.jpg`, the stem made safe as the server makes it. */
export function cropReference(scanFilename: string, objectId: string): string {
  return `${cropsDirOf(scanFilename.replace(/[^A-Za-z0-9._-]/g, '_'))}/${objectId}.jpg`
}

/** The objectId a crop reference names, or null when `reference` is not one. */
export function cropReferenceId(reference: unknown): string | null {
  if (typeof reference !== 'string') return null
  return CROP_REFERENCE.exec(reference)?.[1] ?? null
}

/**
 * The server path of the crop a node's `thumbnailUrl` references: a scan's GLBs are all served from `/scans/`, so
 * relative to any of them it is `/scans/<reference>`. Null for anything that is not a crop reference (an absolute URL,
 * a path that climbs out of `/scans/`), which is never fetched.
 */
export function cropPathOf(reference: unknown): string | null {
  return cropReferenceId(reference) === null ? null : `/scans/${reference as string}`
}

/** Whether `name` is a crop's file name a crops folder serves: `<objectId>.jpg`. */
export function isCropFileName(name: string): boolean {
  return name.endsWith('.jpg') && CROP_ID.test(name.slice(0, -'.jpg'.length))
}
