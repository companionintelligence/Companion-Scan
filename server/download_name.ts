/**
 * The name a browser saves a scan's download under. It saves under the server's `Content-Disposition` name, not the
 * link's `download` attribute, so a route that sends a fixed name (`tagged.glb`) saves every scan under that one name.
 * The editor names these files after the scan, `<scan name or id>.tagged.glb`, `.located.glb` and `.geojson`
 * (`showLasDownloads` in src/viewer/viewer.ts), and the routes in server/main.ts send the same name.
 *
 * A header value holds no quote, control or non-ASCII character, so `filename` takes those as `_`, as the LAS route does
 * (server/point_cloud_las.ts). A name that has them also goes whole in `filename*` (RFC 6266, RFC 8187), which browsers
 * read ahead of `filename`.
 *
 * Node-API-free: main.ts cannot be imported without starting the server, so the test reads this module.
 */

/** The `Content-Disposition` value that saves a download as `name`. */
export function attachmentDisposition(name: string): string {
  const plain = name.replace(/[^A-Za-z0-9._ -]/g, '_')
  if (plain === name) return `attachment; filename="${name}"`
  // RFC 8187's attr-char leaves out ' ( ) and *, which encodeURIComponent keeps.
  const exact = encodeURIComponent(name).replace(/['()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase())
  return `attachment; filename="${plain}"; filename*=UTF-8''${exact}`
}

/**
 * A scan's download name, as the editor gives it: the scan's name, or its id when it has none, then the kind of file. That is
 * the name a person saved once there is one. A scan with no name of its own keeps what it is stored under (a walk's file name,
 * a session id), not its room's, so two walks of one room save as two files.
 */
export function scanDownloadName(scan: { name?: string; scanId: string }, ending: 'tagged.glb' | 'located.glb' | 'geojson'): string {
  return `${scan.name || scan.scanId}.${ending}`
}
