/**
 * What deleting a scan does to a world's patch log (`removeScanFromWorlds` in server/main.ts).
 *
 * The patches that are about the scan go with it: its placement, its notes, every object patch made on it. A Thing's
 * patch (scope 'thing') is different. It is made while one scan is selected, and records that scan as its `scanId`
 * (and the object it was made on there as `originTargetId`), but it is about the Thing, and it applies to the Thing in
 * every scan that sees it (resolveThingTagsForScan in src/shared/thing_tags.ts, docs 0009-tags-follow-things). Deleting
 * the scan it happened to be made in used to delete it too, so a relabel vanished from every other scan of the Thing.
 *
 * Now a Thing's patch stays while the Thing has an observation in another scan the world still holds, with the deleted
 * scan's id and the object id in it taken out: no world file names a scan that is gone, and the patch goes on applying
 * to the Thing through its observations. A Thing seen only in the deleted scan has nothing left to apply to, and its
 * patch goes as before. So does a Thing's patch that names no scan (one an earlier deletion kept, or one made with no
 * scan selected) when the deleted scan was the last that saw its Thing. Deleting a scan leaves its observations in the
 * world file, so an observation of a scan deleted earlier is not a sighting: the caller passes only those of the scan
 * being deleted and of the scans still there. A Thing no scan has observed (one a person placed) is not touched.
 *
 * Node-API-free, so a test can import it.
 */
import type { EditPatch, ThingObservation } from '../../src/world/types.ts'

export interface RemovedScan {
  /** The scan's file name: a patch whose target is the file names the scan. */
  filename: string
  /** Whether an id is the scan's (its id, or the one an older build gave it). */
  isRemovedScanId: (scanId: string | undefined) => boolean
}

/**
 * The patch log once a scan is deleted, and whether anything in it changed (a patch taken out, or a Thing's patch
 * stripped of the scan's id). `observations` are the world's ThingObservations of the scan being deleted and of the
 * scans the world still holds; deleting a scan leaves its observations in the file, and those of a scan deleted before
 * must not be passed, or they keep its Things' patches for ever.
 */
export function patchesAfterScanRemoval(
  patches: readonly EditPatch[],
  observations: ReadonlyArray<Pick<ThingObservation, 'thingId' | 'scanId'>>,
  removed: RemovedScan,
): { patches: EditPatch[]; changed: boolean } {
  const seenHere = new Set<string>()
  const seenElsewhere = new Set<string>()
  for (const observation of observations) {
    if (removed.isRemovedScanId(observation.scanId)) seenHere.add(observation.thingId)
    else seenElsewhere.add(observation.thingId)
  }
  let changed = false
  const kept: EditPatch[] = []
  for (const patch of patches) {
    if (patch.targetId === removed.filename) {
      changed = true
      continue
    }
    if (!removed.isRemovedScanId(patch.scanId)) {
      // A Thing's patch that names no scan goes when this scan was the last to see its Thing.
      if (patch.scope === 'thing' && patch.scanId == null && seenHere.has(patch.targetId) && !seenElsewhere.has(patch.targetId)) {
        changed = true
        continue
      }
      kept.push(patch)
      continue
    }
    changed = true
    if (patch.scope === 'thing' && seenElsewhere.has(patch.targetId)) {
      // The fallback object (`originTargetId`) is the one it was made on in this scan, so it goes with the scan's id.
      const { scanId: _scanId, originTargetId: _originTargetId, ...rest } = patch
      kept.push(rest)
    }
  }
  return { patches: kept, changed }
}
