export interface Observation {
  frame: number
  timeMs: number
  center: number[]
  size: number[]
  rotation: number[]
  score: number
}
export interface Track {
  id: string
  label: string
  objectId?: string
  epoch: number
  motion: 'moving' | 'stationary' | 'uncertain'
  observations: Observation[]
}
interface Candidate {
  frame: number
  timeMs: number
  label: string
  objectId?: string
  bbox: number[]
}
export interface Tracking {
  status: 'off' | 'failed' | 'no-prompts' | 'unavailable' | 'completed'
  note: string
  tracks: Track[]
  candidates: Candidate[]
}

function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}
const name = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 128) : undefined)
const valid = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
const index = (v: unknown): v is number => valid(v) && Number.isSafeInteger(v)
const vector = (v: unknown, n: number): v is number[] =>
  Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Math.abs(x) < 1e6)

function observation(v: unknown): v is Observation {
  return (
    record(v) &&
    index(v.frame) &&
    valid(v.timeMs) &&
    v.timeMs < Number.MAX_SAFE_INTEGER &&
    vector(v.center, 3) &&
    vector(v.size, 3) &&
    v.size.every((x) => x > 0) &&
    vector(v.rotation, 4) &&
    Math.abs(Math.hypot(...v.rotation) - 1) < 0.02 &&
    valid(v.score) &&
    v.score <= 1
  )
}

// File imports can contain arbitrary extras. Never convert an image prompt into
// geometry, bridge a broken sequence or display tracks from another origin.
export function readTracking(input: unknown, origin?: unknown): Tracking | undefined {
  if (!record(input) || input.version !== 1 || input.source !== 'WildTrack3D') return
  const { status } = input
  if (
    status !== 'completed' &&
    status !== 'failed' &&
    status !== 'off' &&
    status !== 'no-prompts' &&
    status !== 'unavailable'
  )
    return
  const result: Tracking = { status, note: name(input.note) ?? '', tracks: [], candidates: [] }
  if (Array.isArray(input.candidates)) {
    for (const item of input.candidates.slice(0, 4096)) {
      if (!record(item) || !valid(item.timeMs) || !index(item.frame) || !vector(item.bbox, 4)) continue
      const [x, y, x2, y2] = item.bbox
      if (x < 0 || y < 0 || x >= x2 || y >= y2 || x2 > 1 || y2 > 1) continue
      result.candidates.push({
        frame: item.frame,
        timeMs: item.timeMs,
        bbox: item.bbox,
        label: name(item.label) ?? 'Object',
        objectId: name(item.objectId),
      })
    }
  }
  if (status !== 'completed' || !Array.isArray(input.tracks)) return result
  let epoch = origin,
    remaining = 100_000
  const ids = new Set<string>()
  for (const track of input.tracks.slice(0, 1024)) {
    if (!record(track) || !index(track.epoch) || (epoch !== undefined && epoch !== track.epoch)) continue
    const { motion, observations } = track,
      id = name(track.id)
    if (
      !id ||
      ids.has(id) ||
      !Array.isArray(observations) ||
      !observations.length ||
      observations.length > remaining ||
      !observations.every(observation) ||
      (motion !== 'moving' && motion !== 'stationary' && motion !== 'uncertain')
    )
      continue
    if (
      observations.some(
        (o, i) => i > 0 && (o.frame <= observations[i - 1].frame || o.timeMs < observations[i - 1].timeMs),
      )
    )
      continue
    remaining -= observations.length
    epoch = track.epoch
    ids.add(id)
    result.tracks.push({
      id,
      epoch: track.epoch,
      motion,
      label: name(track.label) ?? 'Object',
      objectId: name(track.objectId),
      observations,
    })
  }
  return result
}
