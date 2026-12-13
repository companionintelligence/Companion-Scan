/**
 * The photographs a waiting scan upload carries, and taking them out.
 *
 * A scan upload is one multipart body: the GLB, its details, and one small photo of each object it names, each a part
 * `crop:<objectId>` (src/shared/scan-crops.ts). They are crops of the camera's pictures of a home. An upload that has to wait
 * (the network is down, or the server wants a sign-in) is stored whole and may be sent days later, by a worker, with no page
 * open, so a photo in it would outlive the run of the app that took it (src/shared/app-launch.ts). The camera frames the app
 * keeps are deleted, unsent, once the app is opened again; these must not be kept either. So the parts are taken out when
 * the upload is stored: the scan, its objects and their positions are all there, and the server accepts it without the photos
 * and drops the references to them (server/scan_crops.ts). The scan is never deleted to get there.
 *
 * public/sw.js is a classic script and keeps its own copy of this, `withoutObjectPhotos`; the tests hold the two to the same
 * answers. Kept free of the DOM so Node loads it as the browser does.
 */
import { CROP_FIELD_PREFIX } from './scan-crops.ts'

/**
 * The body of `/upload-scan` without its object photos, the Content-Type that names its boundary, and how many photos were
 * taken out. With none to take out the body and type come back as they were, byte for byte. Null when the body cannot be read
 * as the multipart form it says it is: the row is then left as it is, never half changed, and not marked as clean.
 */
export async function withoutObjectPhotos(
  body: ArrayBuffer,
  contentType: string | null,
): Promise<{ body: ArrayBuffer, contentType: string, removed: number } | null> {
  if (!contentType || !/^multipart\/form-data\b/i.test(contentType)) return null
  try {
    const form = await new Response(body, { headers: { 'Content-Type': contentType } }).formData()
    const photos = new Set([...form.keys()].filter((name) => name.startsWith(CROP_FIELD_PREFIX)))
    if (photos.size === 0) return { body, contentType, removed: 0 }
    let removed = 0
    for (const name of photos) {
      removed += form.getAll(name).length
      form.delete(name)
    }
    const out = new Response(form)
    const next = out.headers.get('Content-Type')
    if (!next) return null
    return { body: await out.arrayBuffer(), contentType: next, removed }
  } catch {
    return null
  }
}
