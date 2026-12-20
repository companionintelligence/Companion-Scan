import type { RoomCoverage } from './room-coverage.ts'
import type { GapDirection } from './footprint-tiles.ts'

export type GuideTag = {
  key: string
  kind: string
  unsure: boolean
  /** Walk-local capture sequence. Native and browser clocks use different time bases. */
  observedIndex: number
}
export type GuideSample = {
  scope: string
  tracking: boolean
  captureIndex: number
  planes?: RoomCoverage['counts']
  tags: GuideTag[]
  /** Focused tag IDs in the last drawn dots or groups, after HUD clipping. */
  visibleFocus?: ReadonlySet<string>
  /** A camera-relative hint, only when the current pose supports one. */
  focusDirection?: string
  gap: GapDirection | null
  seen: number
}
type Surface = keyof NonNullable<RoomCoverage['counts']>
type Goal =
  | { type: 'find'; kind: string; count: number }
  | { type: 'check'; tag: GuideTag; since: number }
  | { type: 'surface'; surface: Surface }
  | { type: 'coverage'; seen: number }

const surfaces = {
  floors: ['Floor', 'Look along the foot of a wall.'],
  ceilings: ['Ceiling', 'Look up along the ceiling edge.'],
  walls: ['Wall', 'Follow the corner of two walls.'],
} as const

const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1)
const result = (title: string, detail: string, keys: string[] = [], done = false, canSkip = false) =>
  ({ title, detail, keys, done, canSkip })

function missingRing(sample: GuideSample, kind: string, keys: string[]) {
  if (!keys.length || keys.some(key => sample.visibleFocus?.has(key))) return
  // The tag may also be under a control or outside the projection range.
  // Don't claim a physical object is behind the phone based on absence alone.
  return result(capital(kind) + ' · ' + (sample.focusDirection ?? 'No ring in view'),
    'Open List to review the matching tags.', keys)
}

/** Freeze the request, not the scene. Only one locally chosen goal per explicit tap.
 * No captures, chat turns, writes to the scene, or changes to the Finish verdict. */
export class RescanGuide {
  private goal?: Goal
  private readonly checked = new Set<string>()
  // A high ceiling or occluded surface can be out of reach. Defer only this
  // guide's prompt. Nothing is added to the walk, map, or Finish verdict.
  private readonly deferred = new Set<Surface>()
  readonly scope: string
  private readonly find?: string

  constructor(scope: string, find?: string) {
    this.scope = scope
    this.find = find
  }

  private choose(sample: GuideSample): Goal {
    if (this.find) return { type: 'find', kind: this.find, count: sample.tags.filter(t => t.kind === this.find).length }
    if (sample.planes) {
      for (const surface of ['floors', 'ceilings', 'walls'] as const) {
        if (sample.planes[surface] === 0 && !this.deferred.has(surface)) return { type: 'surface', surface }
      }
    }
    const tag = sample.tags.find(t => t.unsure && !this.checked.has(t.key))
    if (tag) return { type: 'check', tag, since: Math.max(sample.captureIndex, tag.observedIndex) }
    return { type: 'coverage', seen: sample.seen }
  }

  /** Move to another target even when the fresh view was still inconclusive. */
  next(skipSurface = false) {
    if (skipSurface && this.goal?.type === 'surface') this.deferred.add(this.goal.surface)
    if (this.goal?.type === 'check') this.checked.add(this.goal.tag.key)
    this.goal = undefined
  }

  update(sample: GuideSample) {
    if (sample.scope !== this.scope) return null
    if (!sample.tracking) return result('Guide paused', 'Wait for tracking to return.')
    const goal = this.goal ??= this.choose(sample)
    switch (goal.type) {
      case 'surface': {
        const [name, hint] = surfaces[goal.surface]
        const count = sample.planes?.[goal.surface]
        if (count === undefined) return result('Guide paused', 'Waiting for room surfaces.', [], false, true)
        if (!count) return result(hint, name + ' not detected yet.', [], false, true)
        return result(name + ' detected', name + ' planes · 0 → ' + count, [], true)
      }
      case 'find': {
        const keys = sample.tags.filter(t => t.kind === goal.kind).map(t => t.key)
        return missingRing(sample, goal.kind, keys) ?? result(capital(goal.kind) + (keys.length ? ' · Follow the rings' : ' · No matches now'),
          'Tags · ' + goal.count + ' → ' + keys.length, keys)
      }
      case 'check': {
        const tag = sample.tags.find(t => t.key === goal.tag.key && t.kind === goal.tag.kind)
        if (!tag) return result('Tag changed', 'Choose another target.', [], true)
        const fresh = tag.observedIndex > goal.since
        const name = capital(tag.kind)
        if (!fresh && !tag.unsure) return result(name + ' updated', 'No new sighting.', [tag.key], true)
        if (!fresh) {
          const hint = missingRing(sample, tag.kind, [tag.key])
          if (hint) return hint
        }
        return result(fresh ? name + ' seen again' : 'Try another angle on the ' + tag.kind + '.',
          'Unsure → ' + (fresh ? tag.unsure ? 'still unsure' : 'clearer' : 'waiting for a new view'), [tag.key], fresh)
      }
      case 'coverage': {
        const gained = sample.seen > goal.seen
        const side = sample.gap === 'left' || sample.gap === 'right' ? ' on the ' + sample.gap : ''
        return result(gained ? 'More area in view' : 'Scan an outlined tile' + side + '.',
          'Tiles seen · ' + goal.seen + ' → ' + sample.seen, [], gained)
      }
    }
  }
}
