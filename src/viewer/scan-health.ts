/**
 * Scan health: what the editor can say about one scan and its objects, from evidence already recorded.
 *
 * Pure functions, no DOM and no three.js. Every check, the server's capture review and the ones made here, is a
 * `CaptureReviewFinding` (src/shared/capture-review.ts), so there is one shape for "something to look at". Nothing here
 * says a scan is complete or accurate: a check passes, asks for a look, names a problem, or is not known. Missing
 * evidence is 'unavailable', never a pass (ADR 0005 rule 3). Nothing computed here is stored.
 */
import { jobSkip, latestSettledJobs, type CaptureReview, type CaptureReviewFinding } from '../shared/capture-review.ts'
import type { EditPatch, ScanManifest, ScanQualitySummary, WorldJob } from '../world/types.ts'
import { isInPlaceFrame } from '../world/frame-generations.ts'
import { isHandPlaced } from '../world/scan-hand-placement.ts'
import { normalizeDetections } from '../inference/prompt.ts'
import { isMissingFile } from './world-rules.ts'

// ─── The scan's own verdict ──────────────────────────────────────────────────

export type HealthState = 'ok' | 'check' | 'problem' | 'unknown'

export interface VerdictChip {
  state: HealthState
  /** Words a person reads, short enough for a scan row. */
  label: string
  /** The reason, and what the numbers behind it do and do not measure. */
  detail: string
}

/**
 * The chip a scan row keeps: the scanner's own capture verdict. It does not say the room is complete: `coverageScore`
 * is point density over the points' own bounding box, so it is named as density. `status` is the scan's own: the server
 * can ask for a rescan there alone (a headset walk too short to solve has no summary), and a rescan asked for is safe
 * to repeat where a 'ready' on the scan would not be.
 */
export function captureVerdict(summary: ScanQualitySummary | undefined | null, status?: ScanManifest['status']): VerdictChip {
  if (status === 'needs-rescan' && summary?.status !== 'needs-rescan') {
    return { state: 'problem', label: 'Scan again', detail: 'Your server asks for this to be scanned again.' }
  }
  if (!summary) return { state: 'unknown', label: 'Not checked', detail: 'This scan came with no capture check.' }
  const density = Number.isFinite(summary.coverageScore)
    ? `Point density ${Math.round(Math.max(0, Math.min(1, summary.coverageScore)) * 100)}%.`
    : ''
  const reason = summary.recommendations?.[0] ?? ''
  const moved = (summary.frameShifts ?? 0) > 0 ? 'Tracking jumped during the scan.' : ''
  // The scanner's own reasons carry no full stop, and would run into the next sentence.
  const sentence = (part: string): string => /[.!?]$/.test(part) ? part : `${part}.`
  const detail = (fallback: string): string => [reason || fallback, moved, density].filter(Boolean).map(sentence).join(' ')
  if (summary.status === 'needs-rescan') return { state: 'problem', label: 'Scan again', detail: detail('The scanner judged this capture unusable.') }
  if (summary.status === 'needs-review') return { state: 'check', label: 'Check scan', detail: detail('The scanner asked for a second look.') }
  if (summary.status !== 'ready') return { state: 'unknown', label: 'Not checked', detail: detail('') }
  // A jump in tracking is evidence against 'ready' that the status may predate.
  if (moved) return { state: 'check', label: 'Check scan', detail: detail('') }
  return { state: 'ok', label: 'Capture looks good', detail: detail('The capture check found nothing to fix.') }
}

/** What the scanner's own summary says that the server's review does not: tracking jumped. */
export function summaryFindings(summary: ScanQualitySummary | null | undefined): CaptureReviewFinding[] {
  const jumps = summary?.frameShifts ?? 0
  if (jumps <= 0) return []
  return [{ code: 'quality-tracking-jumped', severity: 'warning', evidence: { frameShifts: jumps }, suggestion: 'Tracking jumped while this was scanned, so parts of it may not line up. Look it over, or scan it again.' }]
}

// ─── Objects ─────────────────────────────────────────────────────────────────

/** A convex outline on the floor: its corners in order, either way round. */
export type FloorOutline = ReadonlyArray<{ x: number; z: number }>

/** An axis-aligned box in the Place's scene frame, metres: x east, y up, z south. */
export interface Aabb {
  min: { x: number; y: number; z: number }
  max: { x: number; y: number; z: number }
  /** The floor the object itself covers, when it may stand turned to these axes. Its sides, when not given. */
  outline?: FloorOutline
}

/** What the checks read about one listed object. The editor's inventory row satisfies it. */
export interface HealthObject {
  /** The row's own id: unique in the list being checked. */
  key: string
  label: string
  scanId: string
  position: { x: number; y: number; z: number }
  /** The vision model's own estimate, 0 to 1, or null when it gave none. */
  confidence: number | null
  /** The box, when one was measured (never a placeholder box). */
  box?: Aabb | null
  /** The position was guessed (the capture had no depth under it) and nobody has moved it since. */
  guessed?: boolean
  /** A person named or confirmed it: it is not raised again. */
  reviewed?: boolean
  /** Whether its scan is placed in the Place frame, so positions from two scans can be compared. */
  inPlaceFrame?: boolean
}

/** Below this the model itself was unsure. The capture already drops anything under 0.45. */
export const LOW_CONFIDENCE = 0.6
/** Footprint and height overlap (of the smaller box) that two measured boxes of one kind must share. */
export const DUPLICATE_OVERLAP = 0.3
/** Two different names need much more of one footprint before they read as one object. */
export const DUPLICATE_TWO_NAMES_OVERLAP = 0.6
/** Within one scan, two records of one kind closer than this are one object: the capture merges at 0.4 m. */
export const DUPLICATE_SAME_SCAN_M = 0.5
/** Across scans, alignment error adds to the gap: the Thing matcher's radius (THING_MATCH_RADIUS_M). */
export const DUPLICATE_CROSS_SCAN_M = 0.75

/** Names one object is often given by two different captures. */
export const CONFUSABLE_NAMES: readonly (readonly string[])[] = [
  ['sofa', 'couch'],
  ['table', 'desk'],
  ['tv', 'monitor', 'screen'],
  ['chair', 'armchair', 'stool'],
  ['shelf', 'bookshelf', 'bookcase', 'cabinet'],
]

/** The capture's own label canon (`office chair` and `couch` land where the model's detections do). */
export function canonicalName(label: string): string {
  const lead = (label.split(',')[0] ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
  if (!lead) return 'object'
  const [kept] = normalizeDetections([{ label: lead, bbox: [0, 0, 1, 1], confidence: 1, description: '' }])
  return kept?.label || lead
}

function confusable(a: string, b: string): boolean {
  return CONFUSABLE_NAMES.some((group) => group.includes(a) && group.includes(b))
}

function overlap1d(aMin: number, aMax: number, bMin: number, bMax: number): number {
  return Math.max(0, Math.min(aMax, bMax) - Math.max(aMin, bMin))
}

function outlineOf(box: Aabb): FloorOutline {
  return box.outline ?? [
    { x: box.min.x, z: box.min.z }, { x: box.max.x, z: box.min.z },
    { x: box.max.x, z: box.max.z }, { x: box.min.x, z: box.max.z },
  ]
}

/** An outline's area, with the sign that says which way round its corners go. */
function signedArea(outline: FloorOutline): number {
  let twice = 0
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i]!
    const b = outline[(i + 1) % outline.length]!
    twice += a.x * b.z - b.x * a.z
  }
  return twice / 2
}

/** What two convex outlines share: the part of one that lies inside every side of the other (Sutherland-Hodgman). */
function sharedOutline(outline: FloorOutline, within: FloorOutline): FloorOutline {
  const turn = Math.sign(signedArea(within))
  let kept = [...outline]
  for (let i = 0; i < within.length && kept.length > 0; i++) {
    const a = within[i]!
    const b = within[(i + 1) % within.length]!
    const side = (p: { x: number; z: number }): number => turn * ((b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x))
    const next: Array<{ x: number; z: number }> = []
    for (let k = 0; k < kept.length; k++) {
      const p = kept[k]!
      const q = kept[(k + 1) % kept.length]!
      const from = side(p)
      const to = side(q)
      if (from >= 0) next.push(p)
      if ((from > 0 && to < 0) || (from < 0 && to > 0)) {
        const at = from / (from - to)
        next.push({ x: p.x + at * (q.x - p.x), z: p.z + at * (q.z - p.z) })
      }
    }
    kept = next
  }
  return kept
}

/** Shared floor area over the smaller footprint, 0 to 1. */
export function footprintOverlap(a: Aabb, b: Aabb): number {
  // Most pairs are nowhere near each other: their bounds settle those without clipping.
  if (!overlap1d(a.min.x, a.max.x, b.min.x, b.max.x) || !overlap1d(a.min.z, a.max.z, b.min.z, b.max.z)) return 0
  const first = outlineOf(a)
  const second = outlineOf(b)
  const smaller = Math.min(Math.abs(signedArea(first)), Math.abs(signedArea(second)))
  return smaller > 0 ? Math.min(1, Math.abs(signedArea(sharedOutline(first, second))) / smaller) : 0
}

/** Shared height over the shorter box, 0 to 1. */
export function heightOverlap(a: Aabb, b: Aabb): number {
  const shared = overlap1d(a.min.y, a.max.y, b.min.y, b.max.y)
  const shorter = Math.min(a.max.y - a.min.y, b.max.y - b.min.y)
  return shorter > 0 ? Math.min(1, shared / shorter) : 0
}

export interface DuplicatePair {
  a: string
  b: string
  /** 'overlap': the boxes share their space. 'near': one kind, close together. 'two-names': two names, one footprint. */
  why: 'overlap' | 'near' | 'two-names'
  /** Higher is likelier, 0 to 1. */
  score: number
}

export interface DuplicateReport {
  pairs: DuplicatePair[]
  /** Scans whose objects were not compared with other scans, because they are not placed in the Place frame. */
  unplacedScans: string[]
}

/**
 * Pairs that look like one object listed twice. A suggestion for a person, never an action: two chairs of a set can sit
 * close together. A pair a person has already named or confirmed is left alone.
 */
export function findLikelyDuplicates(objects: readonly HealthObject[]): DuplicateReport {
  const canon = new Map(objects.map((object) => [object.key, canonicalName(object.label)]))
  const pairs: DuplicatePair[] = []
  const unplaced = new Set<string>()
  const scans = new Set(objects.map((object) => object.scanId))
  if (scans.size > 1) {
    for (const object of objects) if (object.inPlaceFrame === false) unplaced.add(object.scanId)
  }
  for (let i = 0; i < objects.length; i++) {
    for (let j = i + 1; j < objects.length; j++) {
      const a = objects[i]!
      const b = objects[j]!
      if (a.reviewed && b.reviewed) continue
      const acrossScans = a.scanId !== b.scanId
      // Two scans that are not both placed stand wherever the grid put them: their positions say nothing.
      if (acrossScans && (a.inPlaceFrame === false || b.inPlaceFrame === false)) continue
      const nameA = canon.get(a.key)!
      const nameB = canon.get(b.key)!
      const sameKind = nameA === nameB
      if (a.box && b.box) {
        const floor = footprintOverlap(a.box, b.box)
        const height = heightOverlap(a.box, b.box)
        if (sameKind && floor >= DUPLICATE_OVERLAP && height >= DUPLICATE_OVERLAP) {
          pairs.push({ a: a.key, b: b.key, why: 'overlap', score: Math.min(floor, height) })
          continue
        }
        if (!sameKind && confusable(nameA, nameB) && floor >= DUPLICATE_TWO_NAMES_OVERLAP && height >= DUPLICATE_OVERLAP) {
          pairs.push({ a: a.key, b: b.key, why: 'two-names', score: floor * 0.8 })
          continue
        }
      }
      if (!sameKind || a.guessed || b.guessed) continue
      // Boxes that were measured and do not share their space are two objects, however near their middles are.
      if (a.box && b.box) continue
      const limit = acrossScans ? DUPLICATE_CROSS_SCAN_M : DUPLICATE_SAME_SCAN_M
      const flat = Math.hypot(a.position.x - b.position.x, a.position.z - b.position.z)
      if (flat <= limit && Math.abs(a.position.y - b.position.y) <= 1) {
        pairs.push({ a: a.key, b: b.key, why: 'near', score: Math.max(0, 1 - flat / limit) * 0.7 })
      }
    }
  }
  pairs.sort((x, y) => y.score - x.score || x.a.localeCompare(y.a) || x.b.localeCompare(y.b))
  return { pairs, unplacedScans: [...unplaced].sort() }
}

/** What to look at on one object. A person's name or confirmation clears the doubts about it. */
export function objectFindings(
  object: HealthObject,
  context: { duplicate?: boolean; unlinked?: boolean },
): CaptureReviewFinding[] {
  const findings: CaptureReviewFinding[] = []
  if (!object.reviewed && context.duplicate) {
    findings.push({ code: 'object-duplicate', severity: 'warning', evidence: { label: object.label }, suggestion: 'It looks like another entry. If both are the same thing, remove one.' })
  }
  if (object.guessed) {
    findings.push({ code: 'object-position-guessed', severity: 'warning', evidence: { label: object.label }, suggestion: 'Its place was guessed. Move it to where it stands, or scan that spot again.' })
  }
  if (!object.reviewed && object.confidence !== null && object.confidence < LOW_CONFIDENCE) {
    findings.push({ code: 'object-unsure', severity: 'warning', evidence: { confidence: object.confidence }, suggestion: 'The model was unsure. Keep it, rename it or remove it.' })
  }
  if (context.unlinked) {
    findings.push({ code: 'object-not-linked', severity: 'info', evidence: { label: object.label }, suggestion: 'It is not linked across scans yet. Run Understand to link it.' })
  }
  return findings
}

/** What one kind of object doubt says for one object, and for several. */
const OBJECT_LINES: ReadonlyArray<readonly [code: string, one: string, many: (count: number) => string]> = [
  ['object-duplicate', '1 entry looks listed twice. Keep one, or both.', (n) => `${n} entries look listed twice. Keep one of each pair, or both.`],
  ['object-position-guessed', 'The place of 1 object was guessed. Move it, or scan that spot again.', (n) => `The places of ${n} objects were guessed. Move them, or scan those spots again.`],
  ['object-unsure', 'The model was unsure of 1 object. Keep it, rename it or hide it.', (n) => `The model was unsure of ${n} objects. Keep, rename or hide them.`],
  ['object-not-linked', '1 object is not linked across scans yet.', (n) => `${n} objects are not linked across scans yet.`],
]

/** The objects row in sentences: how many are listed, then each kind of doubt once with its count. */
export function objectLines(findings: readonly CaptureReviewFinding[]): string[] {
  const lines = findings.filter((finding) => finding.code === 'object-listed' || finding.code === 'object-none' || finding.code === 'object-loading').map((finding) => finding.suggestion)
  for (const [code, one, many] of OBJECT_LINES) {
    const count = findings.filter((finding) => finding.code === code).length
    if (count > 0) lines.push(count === 1 ? one : many(count))
  }
  return lines
}

// ─── What the editor itself sees ─────────────────────────────────────────────

/** One entry of the editor's object list, as far as the checks read it. */
export interface ListedObject {
  id: string
  scanId: string
  label: string
  /** What a person renamed it to, or null. */
  userLabel: string | null
  position: { x: number; y: number; z: number }
  confidence: number | null
  /** Set when a person, or the device's room setup, made it rather than the vision model. */
  origin?: 'user' | 'scene'
  /** A person moved it, so where it stands is no longer a guess. */
  moved?: boolean
}

/**
 * Whether a node's box is one the runtime measured (dimensionsBasis, src/export/gltf.ts). The overlap of a placeholder
 * cube, of an estimate or of a hand-placed marker says nothing about whether two entries are one object.
 */
export function hasMeasuredBox(data: Readonly<Record<string, unknown>>): boolean {
  return data['dimensionsBasis'] === 'scene-volume' || data['dimensionsBasis'] === 'scene-mesh'
}

/**
 * A listed object as the checks read it. `placement` is what its node in the loaded scan says of how it was placed, and
 * `box` that node's extent when it was measured (hasMeasuredBox). `scan` is its scan: one that is not in the Place
 * frame, or that the world no longer lists, has positions that say nothing about another scan's objects.
 */
export function healthObject(item: ListedObject, scan: ScanManifest | undefined, placement: unknown, box: Aabb | null = null): HealthObject {
  return {
    key: `${item.scanId}:${item.id}`,
    label: item.userLabel ?? item.label,
    scanId: item.scanId,
    position: item.position,
    confidence: item.confidence,
    guessed: placement === 'fallback' && item.moved !== true,
    reviewed: item.userLabel !== null || item.origin !== undefined,
    inPlaceFrame: scan ? isInPlaceFrame(scan) : false,
    ...(box ? { box } : {}),
  }
}

/** How the editor's load of one scan's 3D file went. There is none until the load has ended, one way or the other. */
export interface ScanLoad {
  /** Some of it is drawn: the whole file, or a preview that the full file then failed to replace. */
  loaded: boolean
  error?: string
}

/**
 * What the editor itself can say about one scan: where it sits, whether its 3D file arrived, and its objects. `place`
 * is the open world, null before there is one. `doubts` lists the scan's objects, each with what is in doubt about it,
 * and is asked only once the scan has loaded.
 */
export function editorScanFindings(
  scan: ScanManifest,
  place: { scans: readonly ScanManifest[]; editPatches: readonly EditPatch[]; jobs?: readonly WorldJob[] } | null,
  load: ScanLoad | undefined,
  doubts: () => ReadonlyArray<{ findings: readonly CaptureReviewFinding[] }>,
): CaptureReviewFinding[] {
  const findings: CaptureReviewFinding[] = []
  const note = (code: string, severity: CaptureReviewFinding['severity'], suggestion: string): void => {
    findings.push({ code, severity, suggestion, evidence: {} })
  }
  // With no model file there is nothing drawn to sit in the wrong place, or to move.
  const noModel = !load?.loaded && isMissingFile(load?.error ?? '')
  if ((place?.scans.length ?? 0) > 1 && !noModel) {
    if (isHandPlaced(place?.editPatches ?? [], scan)) note('placement-by-hand', 'info', 'Placed by hand.')
    else if (isInPlaceFrame(scan)) note('placement-in-frame', 'info', 'Lined up with the Place.')
    else note('placement-not-in-frame', 'warning', "It is not lined up with the other scans, so it may not sit where it was taken. Move it into place, or scan again from the Place's anchors.")
    if (scan.placementStale) note('placement-stale', 'warning', "It was moved by hand before the Place's location was set. Check where it sits.")
  }
  // This scan's jobs, matched as the server's review matches them: an optimise job carries the file's name, not the scan's id.
  const jobs = (place?.jobs ?? []).filter((job) => job.scanId
    ? job.scanId === scan.scanId || job.scanId === scan.filename
    : job.payload?.['filename'] === scan.filename)
  // The server's review does not read the scan's own status, so a rescan it asks for there is said here, with the
  // reason its camera solve gave when it gave one.
  if (scan.status === 'needs-rescan' && scan.qualitySummary?.status !== 'needs-rescan') {
    const why = latestSettledJobs(jobs).flatMap((job) => job.type === 'colmap-poses' ? jobSkip(job)?.reason ?? [] : [])[0]
    note('quality-server-rescan', 'error', why ? `Your server asks for this to be scanned again: ${why}` : 'Your server asks for this to be scanned again.')
  }
  // The review reads settled jobs only, so work still to be done must not read as processing passed. That none is listed
  // here proves nothing: a Place's world does not hold the optimise job, and old jobs are dropped from the history.
  if (jobs.some((job) => job.status === 'queued' || job.status === 'processing')) note('job-running', 'unavailable', 'Your server is still working on this scan.')
  // A layer that did not arrive is said here: a missing room must not pass for a complete one.
  if (load?.error && scan.status !== 'processing' && !isMissingFile(load.error)) note('job-load-failed', 'error', 'Its 3D file could not be loaded, so what is drawn is not all of it. Reload to try again.')
  if (!load?.loaded) {
    note('object-loading', 'unavailable', 'Its objects are listed once the scan has loaded.')
    return findings
  }
  const listed = doubts()
  if (listed.length === 0) note('object-none', 'unavailable', 'Nothing is listed for this scan. Run Understand, or add objects by hand.')
  else {
    note('object-listed', 'info', `${listed.length} listed.`)
    for (const doubt of listed) findings.push(...doubt.findings)
  }
  return findings
}

// ─── The checklist ───────────────────────────────────────────────────────────

export interface HealthRow {
  id: 'capture' | 'scale' | 'placement' | 'photos' | 'reconstruction' | 'processing' | 'objects' | 'other'
  title: string
  state: HealthState
  findings: CaptureReviewFinding[]
}

export interface ScanHealth {
  rows: HealthRow[]
  /** Rows that passed, and rows that were judged at all (passed + check + problem). Not known rows count in neither. */
  passed: number
  evaluated: number
  unknown: number
  /** The worst state among judged rows, or 'unknown' when nothing could be judged. */
  state: HealthState
  /** Findings asking for something to be done (errors and warnings). */
  toFix: number
}

const ROW_TITLES: Record<HealthRow['id'], string> = {
  capture: 'Capture',
  scale: 'Measurements',
  placement: 'Position in the Place',
  photos: 'Photos',
  reconstruction: '3D reconstruction',
  processing: 'Processing',
  objects: 'Objects',
  other: 'Other',
}

/** Which row a finding belongs to, from the prefix of its stable code. */
export function rowFor(code: string): HealthRow['id'] {
  const prefix = code.split('-')[0]
  if (prefix === 'quality') return 'capture'
  if (prefix === 'scale') return 'scale'
  if (prefix === 'placement' || prefix === 'calibration') return 'placement'
  if (prefix === 'keyframes' || prefix === 'keyframe') return 'photos'
  if (prefix === 'colmap' || prefix === 'lingbot' || prefix === 'splat') return 'reconstruction'
  if (prefix === 'job') return 'processing'
  if (prefix === 'object') return 'objects'
  return 'other'
}

function stateOf(findings: readonly CaptureReviewFinding[]): HealthState {
  if (findings.some((finding) => finding.severity === 'error')) return 'problem'
  if (findings.some((finding) => finding.severity === 'warning')) return 'check'
  // A note beside missing evidence is not a pass.
  if (findings.some((finding) => finding.severity === 'unavailable')) return 'unknown'
  return 'ok'
}

/**
 * The checklist for one scan. `review` is the server's capture review; null when it could not be read (an older server,
 * a failed request), and then every row it would have filled reads Not known. `local` are the editor's own findings
 * (placement, objects). A row the review covers and recorded nothing against has passed.
 */
export function scanHealth(review: CaptureReview | null, local: readonly CaptureReviewFinding[]): ScanHealth {
  // Rows the server's review reads. With no review, nothing is known about them.
  const reviewed: HealthRow['id'][] = ['capture', 'scale', 'photos', 'reconstruction', 'processing']
  const byRow = new Map<HealthRow['id'], CaptureReviewFinding[]>()
  for (const id of reviewed) byRow.set(id, [])
  const add = (finding: CaptureReviewFinding): void => {
    const id = rowFor(finding.code)
    const list = byRow.get(id)
    if (list) list.push(finding)
    else byRow.set(id, [finding])
  }
  // The server is never told whether a device withdrew consent to send camera frames, and says so on every review.
  // That is no fact about this scan, and would leave Photos "Not known" on every scan there is.
  if (review) review.findings.filter((finding) => finding.code !== 'keyframe-consent-unavailable').forEach(add)
  else for (const id of reviewed) {
    byRow.get(id)!.push({ code: `${id}-not-read`, severity: 'unavailable', evidence: {}, suggestion: 'This server did not send its checks for this scan.' })
  }
  local.forEach(add)

  const order: HealthRow['id'][] = ['capture', 'placement', 'objects', 'scale', 'photos', 'reconstruction', 'processing', 'other']
  const rows: HealthRow[] = order
    .filter((id) => byRow.has(id))
    .map((id) => {
      const findings = byRow.get(id)!
      return { id, title: ROW_TITLES[id], state: stateOf(findings), findings }
    })

  const passed = rows.filter((row) => row.state === 'ok').length
  const evaluated = rows.filter((row) => row.state !== 'unknown').length
  const unknown = rows.length - evaluated
  const state: HealthState = rows.some((row) => row.state === 'problem')
    ? 'problem'
    : rows.some((row) => row.state === 'check')
      ? 'check'
      : evaluated > 0 ? 'ok' : 'unknown'
  const toFix = rows.reduce((count, row) => count + row.findings.filter((f) => f.severity === 'error' || f.severity === 'warning').length, 0)
  return { rows, passed, evaluated, unknown, state, toFix }
}
