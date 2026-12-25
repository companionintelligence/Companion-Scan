/**
 * The name a browser saves a scan's download under. It saves under the server's `Content-Disposition` name, not the
 * link's `download` attribute, so a route that sends a fixed name (`tagged.glb`) saves every scan under that one name.
 * The editor names these files after the scan, `<name>.tagged.glb`, `.located.glb` and `.geojson` (`showLasDownloads`
 * in src/viewer/viewer.ts). The routes in server/main.ts send the same name. The name is the one the scan goes by
 * (shownScanName, src/world/scan-name.ts): its own, else its room's, else what it is stored under.
 *
 * A header value holds no quote, control or non-ASCII character, so `filename` takes those as `_`, as the LAS route does
 * (server/point_cloud_las.ts). A name that has them also goes whole in `filename*` (RFC 6266, RFC 8187), which browsers
 * read ahead of `filename`.
 *
 * Node-API-free: main.ts cannot be imported without starting the server, so the test reads this module.
 */
import { shownScanName, type ScanNameAbout } from '../src/world/scan-name.ts'
import type { ScanManifest } from '../src/world/types.ts'

/** The `Content-Disposition` value that saves a download as `name`. */
export function attachmentDisposition(name: string): string {
  const plain = name.replace(/[^A-Za-z0-9._ -]/g, '_')
  if (plain === name) return `attachment; filename="${name}"`
  // RFC 8187's attr-char leaves out ' ( ) and *, which encodeURIComponent keeps.
  const exact = encodeURIComponent(name).replace(/['()*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase())
  return `attachment; filename="${plain}"; filename*=UTF-8''${exact}`
}

/**
 * A scan's download name, as the editor gives it: the name it goes by, then the kind of file. `about` holds the room it is
 * in and whether a person saved its name (aboutScanName), so a scan with no name of its own is named after its room.
 */
export function scanDownloadName(scan: Pick<ScanManifest, 'name' | 'source' | 'scanId'>, ending: 'tagged.glb' | 'located.glb' | 'geojson',
  about: ScanNameAbout = {}): string {
  return `${shownScanName(scan, about)}.${ending}`
}
