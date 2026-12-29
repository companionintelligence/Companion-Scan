// Adapted from Companion Avatar 3b4575e2. See docs/memory-guides.md.
import { analyzeAlignment, type Alignment } from '../visit-alignment.ts'

export interface Observation {
  objectId: string
  label: string
  confirmed: boolean
  positionM: [number, number, number] | null
  accuracyM: number | null
  evidenceId: string | null
}

interface VisitIdentity {
  placeId: string
  placeName: string
  roomId: string
  roomName: string
  visitId: string
  observedAt: string
  revision: number
}

export interface Visit extends VisitIdentity {
  aligned: boolean
  frameId: string | null
  objects: Observation[]
}

interface Change {
  objectId: string
  label: string
  status: 'moved' | 'within_error' | 'unverified' | 'only_before' | 'only_after'
  distanceM: number | null
}

export interface Comparison {
  before: Visit
  after: Visit
  changes: Change[]
}

const id = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v)
// Older Memory records can contain Unicode directional isolates. Drop the
// formatting before display or speech, while preserving the original language.
const plainLabel = (s: string) => s.replace(/[\u2066-\u2069]/gu, '')
const label = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 160 && plainLabel(v).trim().length > 0 && !/[\p{Cc}\u202a-\u202e]/u.test(v)
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const accuracy = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 1e6
const invalid = () => new Error('Memory returned inconsistent visits. Refresh and try again.')

function validIdentity(v: unknown): v is VisitIdentity & Record<string, unknown> {
  return (
    record(v) &&
    id(v.visitId) &&
    id(v.roomId) &&
    id(v.placeId) &&
    label(v.roomName) &&
    label(v.placeName) &&
    typeof v.observedAt === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(v.observedAt) &&
    Number.isFinite(Date.parse(v.observedAt)) &&
    typeof v.revision === 'number' &&
    Number.isSafeInteger(v.revision) &&
    v.revision >= 1
  )
}

function validVisit(v: unknown): v is Visit {
  return (
    validIdentity(v) &&
    typeof v.aligned === 'boolean' &&
    (id(v.frameId) || (!v.aligned && v.frameId === null)) &&
    Array.isArray(v.objects) &&
    v.objects.length <= 200 &&
    v.objects.every(
      (o) =>
        record(o) &&
        id(o.objectId) &&
        label(o.label) &&
        typeof o.confirmed === 'boolean' &&
        (o.positionM === null ||
          (Array.isArray(o.positionM) &&
            o.positionM.length === 3 &&
            [...o.positionM].every((n) => typeof n === 'number' && Math.abs(n) <= 1e6))) &&
        (o.accuracyM === null || accuracy(o.accuracyM)) &&
        (o.evidenceId === null || id(o.evidenceId)),
    ) &&
    new Set(v.objects.map((o) => o.objectId)).size === v.objects.length
  )
}

// Keep only picker fields, even when an older server returns complete visits.
export function earlier(a: VisitIdentity, b: VisitIdentity): boolean {
  return (
    a.placeId === b.placeId &&
    a.roomId === b.roomId &&
    a.visitId !== b.visitId &&
    Date.parse(a.observedAt) < Date.parse(b.observedAt)
  )
}

function measuredChanges(before: Visit, after: Visit): Change[] {
  const a = new Map(before.objects.map((o) => [o.objectId, o]))
  const b = new Map(after.objects.map((o) => [o.objectId, o]))
  const ids = new Set([...a.keys(), ...b.keys()])
  return [...ids].sort().map((objectId): Change => {
    const x = a.get(objectId)
    const y = b.get(objectId)
    let status: Change['status'] = !x ? 'only_after' : !y ? 'only_before' : 'unverified'
    let distanceM: number | null = null
    if ((x && !x.confirmed) || (y && !y.confirmed)) status = 'unverified'
    if (
      x?.confirmed &&
      y?.confirmed &&
      before.aligned &&
      after.aligned &&
      before.frameId === after.frameId &&
      x.positionM &&
      y.positionM &&
      x.accuracyM !== null &&
      y.accuracyM !== null
    ) {
      const [u, v, w] = x.positionM
      const [r, s, t] = y.positionM
      distanceM = Math.hypot(u - r, v - s, w - t)
      status = distanceM >= 0.15 && distanceM > x.accuracyM + y.accuracyM ? 'moved' : 'within_error'
    }
    return { objectId, label: (y ?? x)!.label, status, distanceM }
  })
}

const only = (value: object, fields: string[]) =>
  Object.keys(value).length === fields.length && fields.every((key) => Object.hasOwn(value, key))

// Match Memory's strict export schema. Discard map coordinates before retaining any file data.
function fileVisit(value: unknown): Visit {
  if (
    !validVisit(value) ||
    !only(value, [
      'visitId',
      'revision',
      'placeId',
      'placeName',
      'roomId',
      'roomName',
      'observedAt',
      'aligned',
      'frameId',
      'objects',
    ])
  )
    throw invalid()
  const { observedAt, revision, placeName, roomName } = value
  if (
    revision > 2147483647 ||
    observedAt.startsWith('0000') ||
    new Date(observedAt).toISOString().slice(0, 19) !== observedAt.slice(0, 19)
  )
    throw invalid()
  for (const name of [placeName, roomName, ...value.objects.map((o) => o.label)]) {
    if (plainLabel(name).trim() !== plainLabel(name) || /[\p{Cs}]/u.test(name)) throw invalid()
  }
  const objects = value.objects.map((o) => {
    if (
      !only(o, ['objectId', 'label', 'confirmed', 'positionM', 'accuracyM', 'earth', 'evidenceId']) ||
      !('earth' in o)
    )
      throw invalid()
    const { earth, ...sighting } = o
    if (earth !== null || o.evidenceId !== null || (o.positionM && Object.keys(o.positionM).length !== 3))
      throw invalid()
    return { ...sighting, label: plainLabel(sighting.label) }
  })
  if (Object.keys(value.objects).length !== objects.length) throw invalid()
  return { ...value, roomName: plainLabel(roomName), placeName: plainLabel(placeName), objects }
}

/** Only the two redacted records are accepted on a temporary review port. */
export function parseVisitSelection(raw: unknown): Comparison {
  // MessagePort also supports sparse arrays and extra properties on arrays.
  // Validate structure and all array bounds before measuring serialized size.
  const result = parsePair(raw)
  if (new Blob([JSON.stringify(raw)]).size > 1024 * 1024) throw invalid()
  return result
}

function parsePair(raw: unknown): Comparison {
  if (
    !record(raw) ||
    !only(raw, ['schema', 'visits']) ||
    raw.schema !== 'companion.visits.v1' ||
    !Array.isArray(raw.visits) ||
    raw.visits.length !== 2 ||
    Object.keys(raw.visits).length !== 2
  )
    throw invalid()
  const before = fileVisit(raw.visits[0])
  const after = fileVisit(raw.visits[1])
  if (!earlier(before, after)) throw invalid()
  return { before, after, changes: measuredChanges(before, after) }
}

// Scan v1 encodes upload dates in the exact suffix on each record independently.
const uploadMarker = ' · upload times'
export const isUploadTime = (visit: Pick<Visit, 'roomName'>) => visit.roomName.endsWith(uploadMarker)
export const usesUploadTimes = ({ before, after }: Comparison) => isUploadTime(before) || isUploadTime(after)
export const uploadNotice = 'Upload times can’t tell us when or in what order the scans were taken.'
export const roomLabel = (visit: Pick<Visit, 'roomName'>) =>
  isUploadTime(visit) ? visit.roomName.slice(0, -uploadMarker.length) : visit.roomName

// Render the local analysis alongside the original, validated v1 verdict.
// An automatically fitted frame can never upgrade a verdict to "moved".
export function distanceText(metres: number) {
  if (metres < 0.0005) return metres === 0 ? '0 cm' : 'less than 0.1 cm'
  return metres < 1 ? (metres * 100).toFixed(1) + ' cm' : metres.toFixed(2) + ' m'
}

export function alignmentSummary(alignment: Alignment) {
  switch (alignment.mode) {
    case 'shared':
      return 'Both visits use the same room coordinates.'
    case 'automatic':
      return (
        'I aligned the scans using ' +
        alignment.inliers +
        ' of ' +
        alignment.matched +
        ' matched landmarks. Their root mean square error was ' +
        distanceText(alignment.rmsM!) +
        '. This assumes those landmarks stayed fixed.'
      )
    case 'insufficient':
      return 'I need at least four well-spaced matching landmarks to align these scans.'
    case 'ambiguous':
      return 'The landmarks don’t agree on a reliable alignment. I can’t compare positions.'
  }
}

export function changeText(change: Change, neutral = false, alignment?: Alignment): string {
  if (neutral && (change.status === 'only_before' || change.status === 'only_after')) {
    return (
      change.label +
      ' · Confirmed only in record ' +
      (change.status === 'only_before' ? 'A' : 'B') +
      '. A missed sighting does not prove removal.'
    )
  }
  switch (change.status) {
    case 'moved':
      return change.label + ' moved ' + change.distanceM!.toFixed(2) + ' m between sightings.'
    case 'within_error':
      return (
        change.label +
        ' · Recorded positions differ by ' +
        distanceText(change.distanceM!) +
        '. No movement beyond the measurement threshold.'
      )
    case 'only_before':
      return change.label + ' · Confirmed only on the earlier visit. It may have been missed or unconfirmed later.'
    case 'only_after':
      return change.label + ' · Confirmed only on the later visit. It may have been missed or unconfirmed earlier.'
    case 'unverified': {
      const point = alignment?.points.find((p) => p.objectId === change.objectId)
      if (point?.distanceM == null) return change.label + ' · The match or placement could not be verified.'
      const gap = distanceText(point.distanceM)
      if (point.status === 'estimated')
        return (
          change.label +
          ' · Possible movement of ' +
          gap +
          ' after automatic alignment. Check both sightings to confirm.'
        )
      const positions =
        alignment?.mode === 'automatic' ? 'After automatic alignment, positions' : 'Recorded positions'
      return (
        change.label +
        ' · ' +
        positions +
        ' differ by ' +
        gap +
        '. ' +
        (point.uncertaintyM === null ? 'Measurement accuracy is unknown. ' : '') +
        'I can’t confirm movement.'
      )
    }
  }
}

export function describeComparison(
  result: Comparison,
  alignment = analyzeAlignment(result.before, result.after),
): string {
  const { before, changes } = result
  const byId = new Map(changes.map((c) => [c.objectId, c]))
  const points = alignment.points.filter((p) => byId.has(p.objectId) && p.distanceM !== null)
  const moved = changes.filter((c) => c.status === 'moved')
  const estimates = points.filter((p) => p.status === 'estimated')
  const review = (estimates.length ? estimates : points)
    .sort((a, b) => b.distanceM! - a.distanceM!)
    .slice(0, 3)
    .map((p) => byId.get(p.objectId)!.label + ' ' + distanceText(p.distanceM!))
    .join(', ')
  const summary = ['I compared two visits to ' + roomLabel(before) + '.']
  if (usesUploadTimes(result)) summary.push(uploadNotice)
  if (moved.length) {
    summary.push(...moved.slice(0, 3).map((c) => changeText(c)))
    if (moved.length > 3) summary.push('See the list for ' + (moved.length - 3) + ' more.')
  } else {
    summary.push('I can’t confirm any movement between these visits.')
    if (changes.length) summary.push(alignmentSummary(alignment))
    if (review) {
      summary.push(
        (estimates.length ? 'Possible movement to check — ' : 'Recorded position differences — ') + review + '.',
      )
      if (points.some((p) => p.uncertaintyM === null)) summary.push('Some measurements have unknown accuracy.')
    }
  }
  const oneSided = changes.find(c => c.status === 'only_before' || c.status === 'only_after')
  if (oneSided) summary.push(changeText(oneSided, usesUploadTimes(result)))
  if (points.length < changes.length) summary.push('Some sightings cannot be compared.')
  return summary.join(' ')
}
