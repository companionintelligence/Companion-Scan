import type { FloorPlanManifest, ScanManifest } from '../world/types.ts'
import { floorPlanDownloadName } from './floor-plan-layer.ts'
import { scanArtifactBase } from './splat-layer.ts'

interface DownloadLink {
  hidden: boolean | string
  setAttribute(name: string, value: string): void
  removeAttribute(name: string): void
}

/**
 * Use the same validated manifest as the panel. A second fetch could fail independently,
 * or race a newer plan. Only the viewer applies results, after its scan and Place checks.
 */
export function showFloorPlanDxfLink(
  link: DownloadLink | null,
  plan: { scan: ScanManifest; version: string; manifest: FloorPlanManifest } | null,
  authorize: (path: string) => string,
): void {
  if (!link) return
  if (plan?.manifest.status !== 'ok' || typeof plan.manifest.dxfPath !== 'string' || !plan.manifest.dxfPath.trim()) {
    link.hidden = true
    link.removeAttribute('href')
    link.removeAttribute('download')
    return
  }

  // The manifest signals availability. Only sign the known sibling of the selected scan.
  const file = encodeURIComponent(`${scanArtifactBase(plan.scan)}.floor-plan.dxf`)
  link.setAttribute('href', authorize(`/scans/${file}?v=${encodeURIComponent(plan.version)}`))
  link.setAttribute('download', floorPlanDownloadName(plan.scan, 'dxf'))
  link.hidden = false
}
