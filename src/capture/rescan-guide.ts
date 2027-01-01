import type { RoomCoverage } from './room-coverage.ts'
import { guideTileState, nextGuideTile, type FootprintSnapshot, type GapDirection, type GuideTile } from './footprint-tiles.ts'
import type { PatchSource, RescanPatch } from './rescan-patches.ts'
import type { CaptureDiagnostic } from '../agents/scene-client.ts'

export type GuideTag = {
  key: string
  /** Stable through merges. A deleted tag's spatial bucket may be reused. */
  identity?: string
  manual?: boolean
  kind: string
  unsure: boolean
  /** A photo ray can show a direction without establishing depth. */
  unplaced?: boolean
  /** Walk-local capture sequence. Native and browser clocks use different time bases. */
  observedIndex: number
}
export type GuideSample = {
  scope: string
  /** Stable only within one walk on one server. A tracking reset changes scope. */
  walkKey?: string
  tracking: boolean
  /** Current tracking frame only. Explicit pointing requires a fresh pose. */
  poseAgeMs?: number | null
  trackingOnly?: boolean
  cameraTimedOut?: boolean
  /** Current XR8 segment only. Omitted for previews and other runtimes. */
  webMapPoints?: number
  captureIndex: number
  planes?: RoomCoverage['counts']
  patches?: PatchSource
  /** Present only during calibrated camera capture. The OS plane map may arrive first. */
  requested?: number
  footprint?: FootprintSnapshot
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
  | { type: 'check'; tag: GuideTag; since: number; retired?: true }
  | { type: 'surface'; surface: Surface; since?: number }
  | { type: 'patch'; patch: RescanPatch }
  | { type: 'tile'; tile: GuideTile }
  | { type: 'practice' }
  | { type: 'check-map'; previous: RescanPatch; nearer: boolean }
  | { type: 'parallax' }
  | { type: 'coverage'; seen: number; checkedPatches: boolean; checkedMap: boolean; directionOnly: boolean }

/** A live focus can outlast a switch between the browser window and immersive UI.
 * Each surface supplies its own instructions for reviewing the same sightings. */
export type GuideTarget = { mode: 'find' | 'check'; kind: string; unplaced: number; keys: readonly string[] }

const surfaces = {
  floors: ['Floor', 'Look along the foot of a wall.'],
  ceilings: ['Ceiling', 'Look up along the ceiling edge.'],
  walls: ['Wall', 'Follow the corner of two walls.'],
} as const

const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1)
const result = (title: string, detail: string, keys: string[] = [], done = false, canSkip = false) =>
  ({ title, detail, keys, done, canSkip, nextTip: false })
export type GuideView = ReturnType<typeof result> & {
  evidence?: 'depth' | 'angles' | 'object' | 'image' | 'map'
  target?: GuideTarget
  patch?: RescanPatch
  tile?: GuideTile
  progress?: Pick<CaptureDiagnostic, 'target' | 'state' | 'repeatedBlock'>
}

function category(label: string) {
  return label === 'floor' || label === 'wall' || label === 'ceiling' ? label : 'object'
}

// Rehearsal steps are advanced by the wearer. No pose counts as a photo or a measured surface.
const practice = [
  'Look along the floor at a corner.',
  'Tilt up to the ceiling edge.',
  'Follow each wall back to that corner.',
] as const
const measured = (s: GuideSample) => !!(s.planes?.floors || s.planes?.walls || s.planes?.ceilings)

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
  private retryWall?: { patch: RescanPatch; afterCheck: boolean }
  private mayRetryWall = false
  private tip = 0
  private skipMap = false
  private readonly checked = new Set<string>()
  private readonly visitedPatches = new Set<string>()
  private readonly skippedTiles = new Set<string>()
  // A high ceiling or occluded surface can be out of reach. Defer only this
  // guide's prompt. Nothing is added to the walk, map, or Finish verdict.
  private readonly deferred = new Set<Surface>()
  private scope: string
  private readonly walkKey?: string
  private readonly find?: string
  private pinned = false
  private revision = 0
  get step() { return this.revision }

  constructor(scope: string, find?: string, walkKey?: string) {
    this.scope = scope
    this.walkKey = walkKey
    this.find = find
  }

  /** Resolve a request once, before the wearer turns or the next photo arrives. */
  static pin(sample: GuideSample, subject: GuideTag | RescanPatch) {
    const guide = new RescanGuide(sample.scope, undefined, sample.walkKey)
    guide.pinned = true
    guide.goal = 'observedIndex' in subject
      ? { type: 'check', tag: { ...subject }, since: Math.max(sample.captureIndex, subject.observedIndex) }
      : { type: 'patch', patch: subject }
    return guide
  }

  /**
   * What to tell the person when this guide has just closed itself because tracking started over in the same walk: a
   * rescan of one target, or a search for one kind, belongs to the view it began in, and `update` ends it there (#969).
   * Undefined for any other end: a general guide carries on as "Tracking changed", and another walk says nothing.
   */
  endedBy(sample: GuideSample): string | undefined {
    if (!this.pinned && !this.find) return
    if (!this.walkKey || this.walkKey !== sample.walkKey || sample.scope === this.scope) return
    const what = this.find ? 'search for the ' + this.find : 'rescan of the ' + (this.subject() ?? 'spot')
    return 'Tracking started over, so the ' + what + ' stopped. Start it again when you’re ready.'
  }

  subject() {
    const goal = this.goal
    if (goal?.type === 'check') return goal.tag.kind
    if (goal?.type === 'patch') return goal.patch.label
    if (goal?.type === 'check-map') return goal.previous.label
    if (goal?.type === 'surface') return surfaces[goal.surface][0].toLowerCase()
  }

  // The reticle disappears on success, but the named spot stays pinned for
  // status and retry. Never use the new centre ray as the retry target.
  markedSpot() { return this.goal?.type === 'patch' ? this.goal.patch : undefined }

  /** Why a pinned rescan ends as tracking starts over in its walk. Its target belongs to the old view, so only the person can pick it again. */
  startedOver(sample: GuideSample) {
    if (!this.pinned || !this.walkKey || this.walkKey !== sample.walkKey || this.scope === sample.scope) return
    const spot = this.markedSpot()
    return 'Tracking started over. ' + (spot ? 'Point at the ' + spot.label + ' and ask again.' : 'Open Things to rescan it.')
  }

  retry(sample: GuideSample) {
    if (this.scope !== sample.scope || this.walkKey !== sample.walkKey ||
        sample.trackingOnly || sample.cameraTimedOut) return
    if (this.goal?.type === 'check') {
      const { tag, retired, since } = this.goal
      const match = sample.tags.find(t => t.key === tag.key && t.identity === tag.identity && t.kind === tag.kind)
      if (!retired && match && !match.manual && Math.max(sample.captureIndex, match.observedIndex) >= since)
        return RescanGuide.pin(sample, match)
    }
    const patch = this.markedSpot()
    const since = sample.requested
    if (!patch || since === undefined || !Number.isSafeInteger(since) || since < patch.since ||
        !sample.patches || sample.patches.check(patch).changed) return
    // Keep the original viewpoint for a discrepancy. Retrying must still
    // require parallax relative to the observation that triggered the review.
    if (patch.fitReview) return RescanGuide.pin(sample, { ...patch, since, need: 'angle' })
    // Require new evidence from this exposure window. Drop any old parallax
    // partner while retaining the exact world point and depth focus key.
    return RescanGuide.pin(sample, { ...patch, since, need: 'frame', aimed: true, origin: undefined })
  }

  private missingSurface(sample: GuideSample): Surface | undefined {
    if (!sample.planes || (sample.trackingOnly && !measured(sample))) return
    for (const surface of ['floors', 'ceilings', 'walls'] as const) {
      if (sample.planes[surface] === 0 && !this.deferred.has(surface)) return surface
    }
    return
  }

  private choose(sample: GuideSample): Goal {
    if (this.find) return { type: 'find', kind: this.find, count: sample.tags.filter(t => t.kind === this.find).length }
    if (!this.skipMap && sample.webMapPoints === 0 && !sample.trackingOnly) return { type: 'parallax' }
    const surface = this.missingSurface(sample)
    if (surface) return { type: 'surface', surface, since: sample.requested }
    if (sample.trackingOnly) return { type: 'practice' }
    const tag = sample.tags.find(t => (t.unsure || t.unplaced) && !this.checked.has(t.key))
    if (tag) return { type: 'check', tag, since: Math.max(sample.captureIndex, tag.observedIndex) }
    const patch = sample.patches?.choose(this.visitedPatches)
    if (patch) return { type: 'patch', patch }
    const tile = sample.footprint && nextGuideTile(sample.footprint, this.skippedTiles)
    if (tile) return { type: 'tile', tile }
    return { type: 'coverage', seen: sample.seen, checkedPatches: !!sample.patches, checkedMap: !!sample.footprint,
      directionOnly: sample.gap !== null }
  }

  /** Move to another target even when the fresh view was still inconclusive. */
  next(skipSurface = false) {
    this.revision++
    this.pinned = false
    if (this.goal?.type === 'practice') this.tip = Math.min(this.tip + 1, practice.length - 1)
    if (skipSurface && this.goal?.type === 'parallax') this.skipMap = true
    if (skipSurface && this.goal?.type === 'surface') this.deferred.add(this.goal.surface)
    if (this.goal?.type === 'check') this.checked.add(this.goal.tag.key)
    if (this.goal?.type === 'patch') {
      this.visitedPatches.add(this.goal.patch.key)
      if (skipSurface && this.mayRetryWall) this.retryWall = { patch: this.goal.patch, afterCheck: false }
    }
    // After a map check, a pan over a clear corner may have exposed a
    // candidate. Offer it only on Skip and never loop on another warning.
    if (skipSurface && this.goal?.type === 'check-map') {
      this.retryWall = { patch: this.goal.previous, afterCheck: true }
    }
    this.mayRetryWall = false
    if (skipSurface && this.goal?.type === 'tile') this.skippedTiles.add(this.goal.tile.col + ',' + this.goal.tile.row)
    this.goal = undefined
  }

  update(sample: GuideSample): GuideView | null {
    const retry = this.retryWall
    this.retryWall = undefined
    this.mayRetryWall = false
    if (sample.scope !== this.scope) {
      if (this.pinned || this.find || !this.walkKey || this.walkKey !== sample.walkKey) return null
      // Keep only the request for guidance. No IDs, counts, skipped planes
      // or highlights from the old coordinate frame remain valid.
      this.scope = sample.scope
      this.goal = undefined
      this.tip = 0
      this.skipMap = false
      this.checked.clear()
      this.visitedPatches.clear()
      this.skippedTiles.clear()
      this.deferred.clear()
      return result('Tracking changed', 'Checking the new view.')
    }
    if (!sample.tracking) return result('Guide paused', 'Wait for tracking to return.')
    if (this.pinned && (sample.trackingOnly || sample.cameraTimedOut)) {
      return result('Guide paused', 'Camera photos are unavailable. Start a new guide when ready.')
    }
    if (sample.cameraTimedOut && !this.find) {
      this.goal = undefined
      return result('Camera timed out', 'Save this walk, then restart to try the camera again.')
    }
    if (this.goal?.type === 'parallax' && (sample.trackingOnly || sample.webMapPoints === undefined)) this.goal = undefined
    if (sample.trackingOnly && this.goal && ['check', 'coverage', 'patch', 'tile', 'check-map'].includes(this.goal.type)) this.goal = undefined
    if (this.goal?.type === 'coverage' && ((!this.goal.checkedPatches && sample.patches) ||
        (!this.goal.checkedMap && sample.footprint))) this.goal = undefined
    if (sample.trackingOnly && this.goal?.type === 'surface' && !measured(sample)) this.goal = undefined
    if (this.goal?.type === 'practice' && (!sample.trackingOnly || this.missingSurface(sample))) this.goal = undefined
    if (retry && !sample.trackingOnly && !this.goal) {
      const nearby = sample.patches?.nearby?.(retry.patch, this.visitedPatches)
      if (nearby === 'check-map' || nearby === 'nearer-depth') {
        if (!retry.afterCheck) this.goal = { type: 'check-map', previous: retry.patch, nearer: nearby === 'nearer-depth' }
      } else if (nearby) this.goal = { type: 'patch', patch: nearby }
    }
    const goal = this.goal ??= this.choose(sample)
    switch (goal.type) {
      case 'check-map':
        return { ...result(goal.nearer ? 'Tilt up at a bare corner, then tap Skip.' : 'Check the room map at a bare corner.',
          goal.nearer ? 'Skipped · Depth stops short of the wall' : 'Skipped · No clear wall view', [], false, true),
          progress:{target:'wall',state:'pending'} }
      case 'parallax': {
        const points = sample.webMapPoints ?? 0
        return points > 0
          ? result('Map points found', 'Current view · 0 → ' + points, [], true)
          : result('Move the camera sideways.', 'Keep a detailed corner in view. No map points yet.', [], false, true)
      }
      case 'practice': {
        const step = this.tip + 1
        return { ...result(practice[this.tip]!, 'Practice ' + step + ' of ' + practice.length + ' · No camera images'),
          nextTip: step < practice.length }
      }
      case 'surface': {
        const [name, hint] = surfaces[goal.surface]
        const count = sample.planes?.[goal.surface]
        if (count === undefined) return result('Guide paused', 'Waiting for room surfaces.', [], false, true)
        const target = category(name.toLowerCase())
        if (!count) return { ...result(hint, name + ' not detected yet.', [], false, true),
          progress: { target, state: 'pending' } }
        if (goal.since !== undefined && !sample.trackingOnly) {
          const patch = sample.patches?.locate?.(name.toLowerCase(), goal.since)
          if (!patch) return { ...result(name + ' detected', 'Waiting for a mapped spot and a photo.', [], false, true),
            progress: { target, state: 'pending' } }
          this.goal = { type: 'patch', patch }
          return this.update(sample)
        }
        return { ...result(name + ' detected', name + ' planes · 0 → ' + count, [], true), evidence: 'map' }
      }
      case 'find': {
        const matches = sample.tags.filter(t => t.kind === goal.kind)
        const keys = matches.map(t => t.key)
        const unplaced = matches.filter(t => t.unplaced).length
        const hint = missingRing(sample, goal.kind, keys)
        const view = unplaced
          ? result(hint?.title ?? capital(goal.kind) + ' · Try a side view',
            'Depth unknown for ' + unplaced + ' of ' + keys.length + '. Open List for photos.', keys)
          : hint ?? result(capital(goal.kind) + (keys.length ? ' · Follow the rings' : ' · No matches now'),
            'Tags · ' + goal.count + ' → ' + keys.length, keys)
        return { ...view, target: { mode: 'find', kind: goal.kind, unplaced, keys } }
      }
      case 'check': {
        const tag = sample.tags.find(t => t.key === goal.tag.key && t.identity === goal.tag.identity && t.kind === goal.tag.kind)
        if (!tag || goal.retired || tag.manual !== goal.tag.manual) {
          if (this.pinned || goal.tag.identity) goal.retired = true
          return result('Tag changed', 'Choose another target.', [], false, true)
        }
        const fresh = tag.observedIndex > goal.since
        const name = capital(tag.kind)
        if (tag.unplaced) {
          const view = result('Try a side view of the ' + tag.kind + '.',
            fresh ? 'Seen again. Depth still unknown.' : 'Photo only. Depth unknown.', [tag.key], false, true)
          return { ...view, target: { mode: 'check', kind: tag.kind, unplaced: 1, keys: view.keys } }
        }
        const describe = (view: GuideView): GuideView =>
          ({ ...view, target: { mode: 'check', kind: tag.kind, unplaced: 0, keys: view.keys } })
        if (!fresh && !tag.unsure && !this.pinned) return describe(result(name + ' updated', 'No new sighting.', [tag.key], false, true))
        if (!fresh) {
          const hint = missingRing(sample, tag.kind, [tag.key])
          if (hint) return describe(hint)
        }
        if (this.pinned) {
          const done = fresh && !tag.unsure
          const detail = fresh ? tag.unsure ? 'Still unsure. Hold steady.' : 'New sighting · Size unverified.'
            : 'Keep the ring in view. Waiting for a new sighting.'
          const view = result(done ? name + ' seen again' : 'Try another angle on the ' + tag.kind + '.', detail,
            [tag.key], done, !done)
          return describe({ ...view, evidence: done ? 'object' : undefined })
        }
        if (fresh && !tag.unsure && goal.tag.unplaced)
          return describe({ ...result(name + ' placed', 'Depth now available from a new view.', [tag.key], true), evidence: 'object' })
        const checked = result(fresh ? name + ' seen again' : 'Try another angle on the ' + tag.kind + '.',
          'Unsure → ' + (fresh ? tag.unsure ? 'still unsure' : 'clearer' : 'waiting for a new view'),
          [tag.key], fresh && !tag.unsure, fresh && tag.unsure)
        return describe(checked.done ? { ...checked, evidence: 'object' } : checked)
      }
      case 'patch': {
        const view = sample.patches?.check(goal.patch)
        if (!view) return result('Guide paused', 'Waiting for room photos.', [], false, true)
        this.mayRetryWall = !!view.canRetarget
        const label = goal.patch.nearby && !view.changed && !view.canRetarget
          ? (goal.patch.otherWall ? 'Different wall · ' : 'New wall spot · ') + (view.done ? 'Depth verified' : 'Needs fresh depth')
          : capital(view.detail)
        const detail = label + (view.photo === undefined ? '' : ' · Photo ' + view.photo)
        return {
          ...result(view.title, detail, [], !!view.done, !view.done),
          evidence: view.evidence,
          patch: view.done || view.changed ? undefined : goal.patch,
          progress: { target: category(goal.patch.label), ...(view.repeatedBlock ? { repeatedBlock: true } : {}), state: view.changed ? 'changed'
            : view.evidence === 'depth' ? 'support' : view.evidence === 'angles' ? 'angles' : 'pending' },
        }
      }
      case 'tile': {
        const state = sample.footprint && guideTileState(sample.footprint, goal.tile)
        if (!state) return result('Map changed', 'Skip to pick a new tile.', [], false, true)
        if (state === 'seen') return result('Tile seen', 'Map coverage only.', [], true)
        return { ...result('Aim at the circled tile.', state === 'little'
          ? 'Hold steady for more points.' : 'Check the gold circle on the map.', [], false, true), tile: goal.tile }
      }
      case 'coverage': {
        // Without an identified tile a count can show general progress,
        // but it cannot confirm the directional gap was covered.
        const gained = !goal.directionOnly && sample.seen > goal.seen
        const side = sample.gap === 'left' || sample.gap === 'right' ? ' on the ' + sample.gap : ''
        return result(gained ? 'More area in view' : 'Scan an outlined tile' + side + '.',
          'Tiles seen · ' + goal.seen + ' → ' + sample.seen, [], gained, goal.directionOnly)
      }
    }
  }
}
