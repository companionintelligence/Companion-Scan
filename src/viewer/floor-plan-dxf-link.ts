/**
 * The Floor plan section's DXF download (viewer.html, `#floor-plan-download-dxf`).
 *
 * viewer.ts decides which scan's plan the section shows, and writes that plan's versioned, token-carrying URL on the
 * JSON download. This module follows that link: when it is shown, it reads the manifest beside the same plan and offers
 * the DXF only when the manifest names one (`dxfPath`). A plan drawn before the worker wrote a DXF, or by a run that
 * wrote none, has none, and gets no link to a file that is not there. When the JSON download is hidden (no plan, another
 * scan being read), so is this.
 *
 * It starts itself in a page: ./floor-plan-layer.ts, which viewer.ts imports, imports it for that. Outside a page it
 * does nothing, and the follower is pure apart from the two elements and the `fetcher` it is handed, so a unit test
 * drives it with canned ones.
 */
import type { FloorPlanManifest } from '../world/types.ts'
import { readArtifact } from './artifact-read.ts'

/** The part of an `<a>` the follower reads and writes. */
export interface DownloadLink {
  /** The DOM's `hidden` can also be `'until-found'`, which is hidden too. */
  hidden: boolean | string
  getAttribute(name: string): string | null
  setAttribute(name: string, value: string): void
}

/** The plan JSON's name at the end of a URL's path, before any query. */
const PLAN_JSON = /\.floor-plan\.json(?=\?|$)/

/** The DXF and the manifest beside the plan JSON at `jsonHref`, its query kept. Null when it is not a plan's URL. */
export function floorPlanSiblings(jsonHref: string): { dxf: string; manifest: string } | null {
  if (!PLAN_JSON.test(jsonHref)) return null
  return {
    dxf: jsonHref.replace(PLAN_JSON, '.floor-plan.dxf'),
    manifest: jsonHref.replace(PLAN_JSON, '.floor-plan.manifest.json'),
  }
}

/** The call that brings `dxfLink` into line with `jsonLink`. Safe to make again at any time; the latest one wins. */
export function floorPlanDxfFollower(
  jsonLink: DownloadLink,
  dxfLink: DownloadLink,
  fetcher: (url: string) => Promise<Response>,
): () => Promise<void> {
  let reads = 0
  return async () => {
    const readNumber = ++reads
    const href = jsonLink.hidden ? null : jsonLink.getAttribute('href')
    const files = href ? floorPlanSiblings(href) : null
    // Nothing until this plan's manifest says it has a DXF: the last plan's link must not stand under this one.
    dxfLink.hidden = true
    if (!files) return
    const read = await readArtifact<FloorPlanManifest>(files.manifest, fetcher)
    // A later change to the JSON download has superseded this one.
    if (readNumber !== reads) return
    if (read.state !== 'found' || read.value?.status !== 'ok' || !read.value.dxfPath) return
    dxfLink.setAttribute('href', files.dxf)
    const name = jsonLink.getAttribute('download') ?? ''
    dxfLink.setAttribute('download', name.replace(/\.json$/, '.dxf'))
    dxfLink.hidden = false
  }
}

if (typeof document !== 'undefined') {
  const jsonLink = document.getElementById('floor-plan-download-json') as HTMLAnchorElement | null
  const dxfLink = document.getElementById('floor-plan-download-dxf') as HTMLAnchorElement | null
  if (jsonLink && dxfLink) {
    // Revalidated, as viewer.ts reads the same manifest: the route lets a browser keep a copy for five minutes.
    const follow = floorPlanDxfFollower(jsonLink, dxfLink, (url) => fetch(url, { cache: 'no-cache' }))
    new MutationObserver(() => void follow()).observe(jsonLink, { attributes: true, attributeFilter: ['hidden', 'href', 'download'] })
    void follow()
  }
}
