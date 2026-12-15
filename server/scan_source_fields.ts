/**
 * How a scan was made, from its sidecar to its `ScanManifest` (docs/factory/29-footprint-redesign/0014).
 *
 * `registerSessionScan` in `server/main.ts` writes `source` and `keyframeCount` into the sidecar of a scan made from a
 * video, photos or a tripod and beside them what only the upload knew: `measured` for a tripod capture sent with a
 * distance and `droppedBlurry` for the photos the blur filter left out. The manifest carries them so the phone can tell
 * a room whose shape is known and whose size isn't (src/project/room-model.ts, `shapeOnly`).
 *
 * A module of its own for the reason `calibration_fields.ts` is: `main.ts` can't be imported by a test.
 */
import type { ScanManifest, ScanSource } from '../src/world/types.ts'
import { KNOWN_DISTANCES_FIELD } from './capture/known_distance.ts'

const SOURCES: ReadonlySet<string> = new Set<ScanSource>([
  'video-ingest',
  'photo-ingest',
  'station-dome',
  'person-capture',
  'session-stream',
  'quest-passthrough',
])

/** The sources whose pictures the server was given rather than streamed on a walk: their counts are the scan's line on the phone. */
const UPLOADED: ReadonlySet<ScanSource> = new Set<ScanSource>(['video-ingest', 'photo-ingest', 'station-dome'])

const count = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null)

export type ScanSourceFields = Pick<ScanManifest, 'source' | 'measured' | 'keyframeCount' | 'droppedBlurry'>

/**
 * The manifest's source fields for a sidecar. A key is left off when the sidecar doesn't say, so a world refresh, which
 * lays the manifest over the stored row, never takes away what the row already had.
 *
 * `measured` is read from the distances recorded with the capture too (`KNOWN_DISTANCES_FIELD` in its session record,
 * which `readScanMeta` folds in), so a scan measured before the field existed, or measured later, has it.
 */
export function scanSourceFromMeta(meta: Record<string, unknown>): ScanSourceFields {
  const source = typeof meta['source'] === 'string' && SOURCES.has(meta['source']) ? meta['source'] as ScanSource : null
  if (source === null) return {}
  if (!UPLOADED.has(source)) return { source }
  const distances = meta[KNOWN_DISTANCES_FIELD]
  const measured = meta['measured'] === true || (Array.isArray(distances) && distances.length > 0)
  const keyframeCount = count(meta['keyframeCount'])
  const droppedBlurry = count(meta['droppedBlurry'])
  return {
    source,
    ...(measured ? { measured: true as const } : {}),
    ...(keyframeCount === null ? {} : { keyframeCount }),
    ...(droppedBlurry === null ? {} : { droppedBlurry }),
  }
}

/** Whether the sidecar now gives the stored row a source field it doesn't have, which a world refresh then writes. */
export function scanSourceChanged(row: ScanSourceFields, next: ScanSourceFields): boolean {
  return (['source', 'measured', 'keyframeCount', 'droppedBlurry'] as const).some((key) => next[key] !== undefined && next[key] !== row[key])
}
