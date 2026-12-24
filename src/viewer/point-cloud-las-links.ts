/**
 * The LAS downloads in the editor's LingBot-Map section (viewer.html, `#lingbot-map-download-las` and
 * `#live-cloud-download-las`), which is where the selected scan's point clouds are: the LingBot-Map one, and the cloud
 * the phone accumulated while scanning. The server makes each file on request (server/point_cloud_las.ts), and the file
 * itself says what its units are and that it is estimated, not surveyed.
 *
 * No file name is set here: the route's Content-Disposition names the file for the stored scan and the cloud
 * (`<base>.<source>.las`), and a browser takes that over a link's `download` value.
 *
 * Pure apart from the elements it is handed, so a unit test drives it with canned ones.
 */
import type { PointCloudSource, ScanManifest } from '../world/types.ts'

/** The part of an element this reads and writes. */
export interface Hideable {
  /** The DOM's `hidden` can also be `'until-found'`, which is hidden too. */
  hidden: boolean | string
}

export interface LasLinkElement extends Hideable {
  setAttribute(name: string, value: string): void
  removeAttribute(name: string): void
}

export interface LasElements {
  lingbot: LasLinkElement | null
  live: LasLinkElement | null
  /** The line under the links that says what the files are. */
  note: Hideable | null
}

/** URL of a scan's cloud as LAS, on the gated scan routes. */
export function pointCloudLasUrl(scan: ScanManifest, source: PointCloudSource): string {
  return `/scans/${encodeURIComponent(scan.filename)}/point-cloud.las?source=${source}`
}

/**
 * Offer the downloads the selected scan has, and hide the rest. The LingBot-Map one needs a reconstruction that is ready
 * with points (`lingbotPoints`, 0 until the section has loaded one). The live one needs a scan whose upload recorded
 * points from the scanner (`pointCount`): a video or photo ingest has none. `toHref` adds the token the link has to
 * carry, since a followed link sends no header.
 *
 * Both files come only from the gated scan routes. A page they have refused (`scansRefused`: a link's visitor with no
 * session, whose scans load through the Place) would get a 401 for either, so neither is offered, as Download tagged GLB
 * isn't (viewer.ts `showLasDownloads`).
 */
export function showPointCloudLasLinks(
  elements: LasElements,
  scan: ScanManifest | null,
  lingbotPoints: number,
  toHref: (url: string) => string,
  scansRefused: boolean,
): void {
  const offer = (link: LasLinkElement | null, source: PointCloudSource, has: boolean) => {
    if (!link) return
    link.hidden = !(scan && has) || scansRefused
    if (!scan || !has || scansRefused) {
      // The last scan's file must not stay behind a hidden link.
      link.removeAttribute('href')
      return
    }
    link.setAttribute('href', toHref(pointCloudLasUrl(scan, source)))
  }
  const hasLingbot = lingbotPoints > 0
  const hasLive = (scan?.pointCount ?? 0) > 0
  offer(elements.lingbot, 'lingbot-map', hasLingbot)
  offer(elements.live, 'live', hasLive)
  if (elements.note) elements.note.hidden = !(scan && (hasLingbot || hasLive)) || scansRefused
}
