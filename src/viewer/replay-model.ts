import { analyzeAlignment, type Alignment, type AlignedPoint } from './visit-alignment.ts'

/** Reviewed visit metadata only. The editor retains its meshes, pictures and access keys. */
export type Point = [number, number, number]
export interface Reading {
  objectId: string
  label: string
  positionM: Point | null
  accuracyM: number | null
  confirmed: boolean
  evidenceId: string | null
  earth: { lat: number; lng: number; accuracyM: number | null; approximate: boolean } | null
}
export interface Visit {
  visitId: string
  revision: number
  placeId: string
  placeName: string
  roomId: string
  roomName: string
  observedAt: string
  aligned: boolean
  frameId: string | null
  objects: Reading[]
}
export interface Pair {
  schema: 'companion.visits.v1'
  visits: [Visit, Visit]
}
export type View = 'both' | 'before' | 'after'
export const metres = (n: number) => n.toFixed(2) + ' m'

export interface Row {
  id: string
  label: string
  before?: Reading
  after?: Reading
  distance: number | null
  moved: boolean
  status: AlignedPoint['status'] | 'only_before' | 'only_after'
  summary: string
  answer: string
}
interface Review {
  mode: Alignment['mode']
  rows: Row[]
  transferable: boolean
  note: string
}

function describe(row: Pick<Row, 'status' | 'label'>, point?: AlignedPoint) {
  const { status, label } = row
  const apart = point?.distanceM != null ? metres(point.distanceM) + ' apart' : ''
  switch (status) {
    case 'only_before':
    case 'only_after': {
      const first = status === 'only_before'
      return {
        summary: first ? 'Earlier sighting only' : 'Later sighting only',
        answer: 'I saw the ' + label + ' only in the ' + (first ? 'earlier' : 'later') + ' visit. The other scan may have missed it.',
      }
    }
    case 'moved': return {
      summary: apart,
      answer: 'The two recorded positions of the ' + label + ' are ' + apart + '. I can’t tell when it moved or where it is now.',
    }
    case 'estimated': return {
      summary: 'Estimate · ' + apart,
      answer: 'I estimate the two positions of the ' + label + ' are ' + apart +
        ' if the reference objects stayed fixed. Check the alignment before concluding it moved.',
    }
    case 'within_error': return {
      summary: apart + ' · within threshold',
      answer: 'The ' + label + ' showed no change beyond the measurement threshold.',
    }
    case 'unverified': {
      const summary = !point ? 'Check object match' : apart + (point.uncertaintyM === null
        ? ' · accuracy unknown' : ' · unverified')
      return {
        summary,
        answer: 'I cannot verify a change in the ' + label + '’s position. ' + (point
          ? 'The positions are ' + apart + (point.uncertaintyM === null
            ? ', but measurement accuracy is unknown.' : ' in the estimated alignment.')
          : 'Confirm the match in both visits first.'),
      }
    }
  }
}

const identifier = (s: string) => typeof s === 'string' && !!s.trim()
const valid = (o: Reading) => identifier(o.objectId) &&
  typeof o.label === 'string' && typeof o.confirmed === 'boolean' &&
  Array.isArray(o.positionM) && o.positionM.length === 3 &&
  o.positionM.every(n => Number.isFinite(n) && Math.abs(n) <= 1e6) &&
  (o.accuracyM === null || (Number.isFinite(o.accuracyM) && o.accuracyM >= 0))

/** Preserve the original readings. The transform is for local display only, never for sharing or calibration. */
export function reviewReplay(pair: Pair): Review {
  const reject = (note: string, mode: Alignment['mode'] = 'insufficient'): Review =>
    ({ mode, rows: [], transferable: false, note })
  const [a, b] = pair.visits
  if (pair.schema !== 'companion.visits.v1' || pair.visits.length !== 2 ||
    a.visitId === b.visitId || a.roomId !== b.roomId || a.placeId !== b.placeId ||
    !(Date.parse(a.observedAt) < Date.parse(b.observedAt)) ||
    !pair.visits.every(v => [v.placeId, v.roomId, v.visitId].every(identifier) &&
      typeof v.aligned === 'boolean' && (v.frameId === null || identifier(v.frameId)) &&
      typeof v.observedAt === 'string' && /^\d{4}-\d\d-\d\dT/.test(v.observedAt) &&
      v.objects.length > 0 && v.objects.length <= 200 && v.objects.every(valid) &&
      new Set(v.objects.map(o => o.objectId)).size === v.objects.length)) {
    return reject('Choose two dated visits in the same room with distinct object IDs and measured positions.')
  }

  const { mode, matched, points, toA, inliers, rmsM } = analyzeAlignment(a, b)
  if (!toA) return reject(mode === 'ambiguous'
    ? 'More than one alignment fits. Check the landmark matches and verify the room calibration.'
    : 'Match at least four fixed landmarks spread across the room, away from a single line. Check the scale of both scans.', mode)
  const automatic = mode === 'automatic'
  const byId = new Map(points.map(point => [point.objectId, point]))
  const left = new Map(a.objects.map(o => [o.objectId, o]))
  const right = new Map(b.objects.map(o => [o.objectId, o]))
  const ids = new Set([...left.keys(), ...right.keys()])
  const rows: Row[] = []
  for (const id of ids) {
    const before = left.get(id), original = right.get(id)
    const after = original && automatic ? { ...original, positionM: toA(original.positionM!) } : original
    const label = (after ?? before)!.label
    const point = byId.get(id)
    const status = !before ? 'only_after' : !after ? 'only_before' : point?.status ?? 'unverified'
    rows.push({ id, label, before, after, status, moved: status === 'moved',
      distance: status === 'unverified' ? null : point?.distanceM ?? null,
      ...describe({ label, status }, point) })
  }
  const priority = (row: Row) => row.moved || row.status === 'estimated' ? 1 : 0
  rows.sort((x, y) => priority(y) - priority(x) || x.label.localeCompare(y.label))
  const note = automatic
    ? 'Local estimate using ' + inliers + ' of ' + matched + ' matches · ' + metres(rmsM!) +
      ' RMS fit error. Verify the calibration before sharing. The saved visits are unchanged.'
    : matched ? 'Shared frame · ' + matched + ' matched. A change must reach 15 cm and exceed both error bounds combined.'
      : 'No confirmed matches. Check the object identities in both visits.'
  return { mode, rows, transferable: mode === 'shared' && pair.visits.every(v => v.objects.every(o => o.confirmed)), note }
}

export function replayRows(pair: Pair) { return reviewReplay(pair).rows }
