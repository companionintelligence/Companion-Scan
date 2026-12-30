import { briefKind } from '../shared/scene-tasks.ts'
import type { Anchor, Space } from './model.ts'

export type Stop = { anchor: Anchor; title: string }
export type Tour = { stops: Stop[]; seconds: number }
export type TourFrame = { from?: Anchor; to?: Anchor; blend: number; progress: number; active: number }

export function stopsFor(anchors: Anchor[]): Stop[] {
  const stops: Stop[] = []
  for (const anchor of anchors) {
    if (anchor.center.length !== 3 || !anchor.center.every(Number.isFinite)) continue
    if (anchor.role !== 'object' && !/^(door|doorway|window|wall|wall_face)$/i.test(anchor.tag)) continue
    const title = anchor.nodeName.trim().slice(0, 64) || anchor.tag.slice(0, 64)
    if (title) stops.push({ anchor, title })
  }
  return stops
}

// Only accept a proposal for this saved walk. No positions, URLs, scripts,
// filenames or captions come from the agent. Each stop resolves locally.
export function resolveTour(raw: string, space: Pick<Space, 'scanId' | 'slug' | 'source' | 'anchors'>): Tour {
  if (!space.source || raw.length > 4096) throw Error('Paste a plan for this saved walk.')
  let plan
  try { plan = JSON.parse(raw) } catch { throw Error('Paste the tour JSON from scene_brief.') }
  if (!plan || plan.version !== 1 || Object.keys(plan).sort().join() !== 'kinds,place,scan,seconds,version'
      || !Number.isInteger(plan.seconds) || plan.seconds < 8 || plan.seconds > 60
      || !Array.isArray(plan.kinds) || !plan.kinds.length || plan.kinds.length > 6
      || new Set(plan.kinds).size !== plan.kinds.length) throw Error('Check the tour format, stops and duration.')
  if (plan.scan !== space.scanId || plan.place !== space.slug) throw Error('This plan belongs to a different walk.')
  const choices = stopsFor(space.anchors)
  const stops = plan.kinds.map((kind: unknown) => {
    if (typeof kind !== 'string' || kind.length > 64 || kind === 'object' || briefKind(kind) !== kind)
      throw Error('Use known object categories only.')
    const match = choices.find(({ anchor }) => {
      const tag = /^wall_face$/i.test(anchor.tag) ? 'wall' : anchor.tag.replaceAll('_', ' ')
      return briefKind(tag) === kind
    })
    if (!match) throw Error('No 3D position for ' + kind + ' in this walk. Choose another stop.')
    return match
  })
  return { stops, seconds: plan.seconds }
}

// Begin and end on the same wide shot. Dwell on each highlight for
// the last third of its interval. Orbit continuously between keyframes.
export function frameAt(stops: Stop[], progress: number): TourFrame {
  const p = Math.max(0, Math.min(1, progress))
  const step = p * (stops.length + 1)
  const i = Math.min(stops.length, Math.floor(step))
  const t = Math.min(1, (step - i) * 1.5)
  return {
    from: stops[i - 1]?.anchor, to: stops[i]?.anchor, blend: t * t * (3 - 2 * t),
    active: t < .5 ? i - 1 : i, progress: p,
  }
}
