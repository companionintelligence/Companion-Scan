/**
 * Session summary exporter — generates a Markdown document for a completed
 * room-scan session.
 *
 * The output includes:
 *  - Session metadata (ID, date, duration, point count, capture count)
 *  - A synthesised natural-language scene description built from the detected objects
 *  - A table of every detected object with label, confidence, world position,
 *    and the VLM-generated description
 *  - Camera path statistics
 *  - Bounding-box / floor-area estimate
 *
 * The summary is:
 *  1. Triggered by the user via the side panel "Export Summary" button
 *  2. Downloaded as a .md file immediately
 *  3. Uploaded to the server's POST /upload-summary endpoint (non-blocking)
 */
import type { DetectionStore } from '../scene/store'
import type { PointCloud } from '../scene/pointcloud'
import type { Pose } from '../ar/provider'
import type { GeoFix } from '../geo/geo-tracker'
import { bearingReferenceOf, bearingWithNorth } from '../geo/compass-heading.ts'
import { osmCreditMarkdown } from '../geo/osm-credit.ts'
import { apiUrl } from '../shared/api-base.ts'
import { pathLengthM as walkedM } from '../shared/pose-math.ts'
import { isServerSessionId } from '../shared/session-id.ts'
import { isQueuedOffline } from '../shared/offline-queue.ts'
import { detectionFactsLine, detectionFoundAt, detectionPositionText, detectionSourceNote } from '../ui/detection-facts.ts'

export interface SummaryData {
  store: DetectionStore
  pointCloud: PointCloud
  poseHistory: Pose[]
  captureCount: number
  geoFix?: GeoFix
}

export async function exportSessionSummary(data: SummaryData): Promise<void> {
  const md = buildMarkdown(data)
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const filename = `scan-summary-${ts}.md`
  triggerDownload(md, filename)
  void uploadSummary(md, filename, data.store)
}

function buildMarkdown(data: SummaryData): string {
  const { store, pointCloud, poseHistory, captureCount, geoFix } = data
  // This run's objects only: the positions printed below are measured against this run's cloud and path,
  // and an earlier run's are in another frame (see DetectionStore.currentRunDetections).
  const dets = [...store.currentRunDetections().values()]
  const now = new Date()
  const sessionStart = new Date(store.startedAt)
  const durationMs = now.getTime() - sessionStart.getTime()
  const durationMin = Math.round(durationMs / 60_000)

  // Bounding box
  const bb = pointCloud.count > 0 ? pointCloud.boundingBox() : null
  const roomW = bb ? (bb.max.x - bb.min.x).toFixed(1) : '?'
  const roomD = bb ? (bb.max.z - bb.min.z).toFixed(1) : '?'
  const roomH = bb ? (bb.max.y - bb.min.y).toFixed(1) : '?'
  const areaM2 = bb
    ? ((bb.max.x - bb.min.x) * (bb.max.z - bb.min.z)).toFixed(1)
    : '?'

  // Camera path length: the one walk measure (src/shared/pose-math.ts), which the closure record reads too. A pose
  // whose position is not a number is skipped rather than turning the whole length into NaN.
  const pathLengthM = walkedM(poseHistory)

  // Natural language scene description
  const scene = synthesiseDescription(dets, bb)

  // Format date/time
  const dateStr = sessionStart.toLocaleDateString('en-GB', {
    year: 'numeric', month: 'long', day: 'numeric',
  })
  const timeStr = sessionStart.toLocaleTimeString('en-GB', {
    hour: '2-digit', minute: '2-digit',
  })

  const lines: string[] = []
  lines.push(`# Room Scan Summary`)
  lines.push(``)
  lines.push(`> Generated ${now.toISOString().slice(0, 19).replace('T', ' ')} UTC`)
  lines.push(``)

  // ── Location ────────────────────────────────────────────────────
  if (geoFix) {
    lines.push(`## Location`)
    lines.push(``)
    if (geoFix.address) {
      lines.push(`**Address:** ${geoFix.address}`)
      lines.push(``)
    }
    if (geoFix.displayAddress) {
      lines.push(`**Full address:** ${geoFix.displayAddress}`)
      lines.push(``)
    }
    if (geoFix.address || geoFix.displayAddress) {
      lines.push(osmCreditMarkdown())
      lines.push(``)
    }
    lines.push(`| Field | Value |`)
    lines.push(`|-------|-------|`)
    lines.push(`| Latitude | ${geoFix.lat.toFixed(6)}° |`)
    lines.push(`| Longitude | ${geoFix.lng.toFixed(6)}° |`)
    lines.push(`| Accuracy | ±${Math.round(geoFix.accuracy)} m |`)
    if (geoFix.altitudeM !== null) lines.push(`| Altitude | ${altitudeCell(geoFix.altitudeM)} |`)
    // With the north the fix's bearing counts from (G31): Core Location's heading in the iOS shell is true, the web's compass
    // is magnetic, and a fix that names none is magnetic.
    if (geoFix.bearing !== null) lines.push(`| Compass Bearing | ${bearingWithNorth(geoFix.bearing, bearingReferenceOf(geoFix) ?? 'magnetic')} |`)
    const mapUrl = `https://maps.google.com/maps?q=${geoFix.lat.toFixed(6)},${geoFix.lng.toFixed(6)}`
    lines.push(`| Map | [View on Google Maps](${mapUrl}) |`)
    lines.push(``)
  }

  // ── Scene description ────────────────────────────────────────────────────
  lines.push(`## Scene`)
  lines.push(``)
  lines.push(scene)
  lines.push(``)

  // ── Session metadata ─────────────────────────────────────────────────────
  lines.push(`## Session Details`)
  lines.push(``)
  lines.push(`| Field | Value |`)
  lines.push(`|-------|-------|`)
  lines.push(`| Session ID | \`${store.sessionId}\` |`)
  lines.push(`| Captured | ${dateStr} at ${timeStr} |`)
  lines.push(`| Duration | ~${durationMin} min |`)
  lines.push(`| SLAM Points | ${pointCloud.count.toLocaleString()} |`)
  // Captures are reported with their inference outcome. One whose detection
  // failed carries no labels, so it cannot be a row in the object table below —
  // counting it here is what keeps it from disappearing from the report entirely.
  // This run's captures: the objects above, the cloud and the path are this run's, so a capture an earlier run
  // took (and the failure it may have had) is not part of the scan being described.
  const caps = store.captureCounts('run')
  const capsUnresolved = caps.pending + caps.failed
  lines.push(`| Captures | ${captureCount}${
    capsUnresolved > 0 ? ` (${caps.failed} failed, ${caps.pending} pending)` : ''
  } |`)
  lines.push(`| Objects Detected | ${dets.length} |`)
  lines.push(`| Room Width | ${roomW} m |`)
  lines.push(`| Room Depth | ${roomD} m |`)
  lines.push(`| Room Height | ${roomH} m |`)
  lines.push(`| Estimated Floor Area | ${areaM2} m² |`)
  lines.push(`| Camera Path Length | ${pathLengthM.toFixed(1)} m |`)
  lines.push(``)

  // ── Object table ─────────────────────────────────────────────────────────
  lines.push(`## Detected Objects`)
  lines.push(``)
  if (dets.length === 0) {
    lines.push(`_No objects detected in this session._`)
  } else {
    lines.push(`| # | Object | Confidence | Scan # | Captured At | Position (x, y, z) | Description | Facts |`)
    lines.push(`|---|--------|-----------|--------|-------------|---------------------|-------------|-------|`)
    dets.forEach((d, i) => {
      // A tag placed by hand or an object of the room setup has no model confidence: the cell says where it came from.
      const conf = detectionSourceNote(d) ?? `${Math.round(d.confidence * 100)}%`
      const pos = detectionPositionText(d)
      const captIdx = (d.captureIndex != null) ? `#${d.captureIndex}` : '—'
      // When it was found. A photo's find has the camera's clock in captureTimestamp, which read as a date is in 1970.
      const foundAt = detectionFoundAt(d)
      const ts = foundAt !== null
        ? new Date(foundAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
        : '—'
      const desc = (d.description ?? '').replace(/\|/g, '\\|')
      // Name, size, mass, colours and materials, as far as they are known (src/shared/object-facts.ts formatFactsSummary).
      const facts = detectionFactsLine(d).replace(/\|/g, '\\|') || '—'
      lines.push(`| ${i + 1} | **${d.label}** | ${conf} | ${captIdx} | ${ts} | \`${pos}\` | ${desc} | ${facts} |`)
    })
  }
  if (capsUnresolved > 0) {
    lines.push(``)
    const unusableNote = caps.unusable > 0
      ? ` ${caps.unusable} ${caps.unusable === 1 ? 'frame was' : 'frames were'} too dark or ` +
        `reflective to be worth keeping, so ${caps.unusable === 1 ? 'its image was' : 'their images were'} discarded.`
      : ''
    lines.push(
      `_${capsUnresolved} of ${captureCount} captures produced no detections — ` +
      `${caps.failed} failed, ${caps.pending} still pending; they are counted above but ` +
      `have no row here.${unusableNote} ${caps.retained} of ${captureCount} frames are ` +
      `still held and can be inferred later._`,
    )
  }
  lines.push(``)

  // ── Object groupings ──────────────────────────────────────────────────────
  if (dets.length > 0) {
    const grouped = groupByCategory(dets)
    if (grouped.size > 0) {
      lines.push(`## Object Categories`)
      lines.push(``)
      lines.push(`| Category | Count | Objects |`)
      lines.push(`|----------|-------|---------|`)
      for (const [cat, items] of [...grouped.entries()].sort((a, b) => b[1].length - a[1].length)) {
        lines.push(`| ${cat} | ${items.length} | ${items.map(d => d.label).join(', ')} |`)
      }
      lines.push(``)
    }
  }

  // ── Spatial layout ────────────────────────────────────────────────────────
  if (dets.length >= 2 && bb) {
    lines.push(`## Spatial Layout`)
    lines.push(``)
    lines.push(`Objects sorted by distance from room centre:`)
    lines.push(``)
    const cx = (bb.min.x + bb.max.x) / 2
    const cz = (bb.min.z + bb.max.z) / 2
    const sorted = [...dets].sort((a, b) => {
      const da = Math.hypot(a.worldPos.x - cx, a.worldPos.z - cz)
      const db = Math.hypot(b.worldPos.x - cx, b.worldPos.z - cz)
      return da - db
    })
    sorted.forEach((d) => {
      const dist = Math.hypot(d.worldPos.x - cx, d.worldPos.z - cz)
      lines.push(`- **${d.label}** — ${dist.toFixed(1)} m from centre`)
    })
    lines.push(``)
  }

  lines.push(`---`)
  lines.push(`_Generated by Companion Scan · ${now.toISOString()}_`)

  return lines.join('\n')
}

type DetLike = { label: string; confidence: number }

/** Natural language paragraph describing the room based on detections */
function synthesiseDescription(
  dets: DetLike[],
  bb: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null,
): string {
  if (dets.length === 0) {
    return 'No objects were detected in this scan session. Try moving closer to surfaces and tapping the capture button, or enable auto-capture mode.'
  }

  const names = (dets as DetLike[]).map((d) => d.label)
  const unique = [...new Set(names.map((n: string) => n.toLowerCase()))]

  let area = ''
  if (bb) {
    const w = (bb.max.x - bb.min.x).toFixed(0)
    const d = (bb.max.z - bb.min.z).toFixed(0)
    area = ` spanning approximately ${w} m × ${d} m`
  }

  const listStr = unique.length <= 2
    ? unique.join(' and ')
    : `${unique.slice(0, -1).join(', ')}, and ${unique[unique.length - 1]}`

  const count = dets.length
  const plural = count === 1 ? 'object was' : 'objects were'

  return `This scan captures a room${area} containing ${count} detected ${plural} identified: ${listStr}. ` +
    `The inference model analysed ${count} frame${count === 1 ? '' : 's'} and ` +
    `produced confidence scores ranging from ` +
    `${Math.round(Math.min(...(dets as DetLike[]).map((d) => d.confidence)) * 100)}% ` +
    `to ${Math.round(Math.max(...(dets as DetLike[]).map((d) => d.confidence)) * 100)}%.`
}

/** Group detections by broad semantic category */
function groupByCategory(dets: Array<{ label: string }>): Map<string, typeof dets> {
  const MAP: Record<string, string> = {
    chair: 'Seating', sofa: 'Seating', couch: 'Seating', stool: 'Seating',
    table: 'Tables', desk: 'Tables', counter: 'Tables',
    monitor: 'Electronics', tv: 'Electronics', screen: 'Electronics', laptop: 'Electronics',
    bookcase: 'Storage', shelf: 'Storage', cabinet: 'Storage', wardrobe: 'Storage',
    door: 'Architecture', window: 'Architecture', wall: 'Architecture',
    lamp: 'Lighting',
    plant: 'Plants',
    bed: 'Bedroom',
  }

  const grouped = new Map<string, typeof dets>()
  for (const det of dets) {
    const lower = det.label.toLowerCase()
    let cat = 'Other'
    for (const [keyword, category] of Object.entries(MAP)) {
      if (lower.includes(keyword)) { cat = category; break }
    }
    if (!grouped.has(cat)) grouped.set(cat, [])
    grouped.get(cat)!.push(det)
  }
  return grouped
}

function triggerDownload(content: string, filename: string): void {
  const blob = new Blob([content], { type: 'text/markdown' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/**
 * The altitude as the summary prints it. The platform's number comes with no datum (src/geo/geo-tracker.ts, `GeoFix`):
 * Safari has been recorded giving height above mean sea level and Chrome on Android the WGS-84 ellipsoid's, so the row
 * says which it might be rather than claim "above sea level" (FN-049).
 */
export function altitudeCell(altitudeM: number): string {
  return `${Math.round(altitudeM)} m, datum unknown (sea level or the WGS-84 ellipsoid, by browser)`
}

/**
 * The form `POST /upload-summary` takes: the file, and the scan's session id only when it is one the server minted
 * (`isServerSessionId`, src/shared/session-id.ts). A client-local `local-…` id names no server session, so it is never
 * sent (FN-049); the summary still uploads without it.
 */
export function summaryUploadForm(content: string, filename: string, sessionId: string | null | undefined): FormData {
  const form = new FormData()
  form.append('file', new Blob([content], { type: 'text/markdown' }), filename)
  if (isServerSessionId(sessionId)) form.append('sessionId', sessionId)
  return form
}

async function uploadSummary(content: string, filename: string, store: DetectionStore): Promise<void> {
  try {
    const form = summaryUploadForm(content, filename, store.sessionId)
    const resp = await fetch(apiUrl('/upload-summary'), { method: 'POST', body: form })
    if (isQueuedOffline(resp)) {
      // Stored by the offline queue, not delivered: there is no saved filename to read yet.
      console.log('[summary] Offline: the summary is queued and goes to the server when the connection returns')
    } else if (resp.ok) {
      const body = await resp.json() as { filename: string }
      console.log(`[summary] Uploaded to server: ${body.filename}`)
    } else {
      console.warn(`[summary] Server upload failed: ${resp.status}`)
    }
  } catch (err) {
    console.warn('[summary] Server upload error:', err)
  }
}
