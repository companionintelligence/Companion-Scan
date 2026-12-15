import { readFile } from 'node:fs/promises'
import type { ScanManifest } from '../src/world/types.ts'
import { ownerFromRecord } from './scan_owner.ts'
import { scanProjectId } from './world/world_membership.ts'

/**
 * Session-backed Quest sidecars written by older versions omitted the owner,
 * even when a signed-in user owned the session. Accept that case only on a
 * two-way link from the server's own registration record. Missing files and
 * conflicting explicit owner IDs, filings or scan bindings fail closed.
 */
export async function photoSessionMatches(sessionDir: string, scan: ScanManifest, meta: Record<string, unknown>): Promise<boolean> {
  const { sessionId, scanId, filename } = scan
  if (!sessionId || meta['source'] !== 'quest-passthrough' || meta['sessionId'] !== sessionId) return false
  try {
    const record = JSON.parse(await readFile(sessionDir + '/session.json', 'utf8')) as Record<string, unknown>
    if (
      record['sessionId'] !== sessionId ||
      (record['source'] && record['source'] !== 'quest-passthrough') ||
      (record['registeredScanId'] && record['registeredScanId'] !== scanId) ||
      (record['glbFilename'] && record['glbFilename'] !== filename) ||
      (scanProjectId(record) && scanProjectId(record) !== scanProjectId(meta))
    )
      return false
    const owner = ownerFromRecord(record)
    const sidecarOwner = ownerFromRecord(meta)
    if ((Object.hasOwn(record, 'owner') && !owner) || (Object.hasOwn(meta, 'owner') && !sidecarOwner)) return false
    if (sidecarOwner?.sub === owner?.sub) return true
    return (
      !!owner &&
      !sidecarOwner &&
      record['registeredScanId'] === scanId &&
      record['glbFilename'] === filename &&
      filename === sessionId + '.glb'
    )
  } catch {
    return false
  }
}
