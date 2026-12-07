/**
 * The map placement editor's state (TAM-8 and the geo-map package of the 2026-12-04 review): where a person is putting one scan
 * on Earth, before it is saved. Pure, so everything the editor decides is tested without a browser
 * (tests/unit/node/wp-geo-map-editor.test.ts); src/viewer/geo-placement-map.ts draws it on a Leaflet map and sends its input here.
 *
 * What is edited is the scan's anchor (`ScanEarthAnchor`, src/world/types.ts): the WGS84 position of the scan's origin (its
 * local (0, 0, 0)), a height with its datum or none, the TRUE heading of its forward axis (local -Z), and how sure the person is
 * of each. The map shows what that anchor does to the scan: the placement the server will solve from it
 * (`placementFromEarthAnchor`, the same function the server runs) and the scan's footprint through that placement, at true
 * scale, since every point goes through the exact ENU maths of src/world/enu.ts.
 *
 *  - A drag of the footprint's middle moves the origin by the same ground offset (`groundOffsetM`, `offsetOnGround`).
 *  - A drag of the turn handle turns the scan about the footprint's middle (`turnAbout`): the origin swings round it and the
 *    heading grows by the same angle, so the footprint turns in place.
 *  - A typed field sets that number. A drag or a turn says the position came from the map (`'map-click'`), a typed field that
 *    it was typed (`'typed'`), unless the person said it was surveyed. The source sets the floor of the accuracies
 *    (`ACCURACY_FLOORS`, src/world/georef.ts): a click on a map cannot claim better than 3.5 m and 1 degree.
 *  - The heading is true. The magnetic heading a compass would read there is shown beside it (`magneticHeading`, WMM2025) and is
 *    never what is saved.
 *  - A height is taken only in the datum of the Place floor's height, the one datum the scene can place a scan by
 *    (`anchorHeightProblem`, src/world/scan-geo.ts): no other is offered, and one typed where the floor has none is refused
 *    with the reason, as the server refuses it.
 *  - Every change can be undone, a drag as one step. A save that lost to someone else's keeps the person's draft one Undo away.
 *
 * Saving is the client's (`saveScanGeoPose`, src/world/scan-geo-client.ts), a compare-and-swap on the revision this state was
 * read at; `saveDraft` sends the draft and takes the outcome (`afterSave`).
 */
import { ACCURACY_FLOORS, BEARING_SIGMA_MAX_DEG, MAX_ORIGIN_LATITUDE_DEG, ORIGIN_ACCURACY_MAX_M, wrapLongitudeDeg } from '../world/georef.ts'
import { normaliseBearingDeg } from '../world/geo.ts'
import {
  anchorHeightProblem,
  bearingBetweenDeg,
  footprintCentre,
  footprintOnEarth,
  groundDistanceM,
  groundOffsetM,
  localPointToEarth,
  magneticHeading,
  offsetOnGround,
  placementFromEarthAnchor,
  placementHeadingDeg,
  sceneToEarth,
  turnAbout,
  validateScanEarthAnchor,
  type FootprintShape,
  type MagneticHeading,
  type ScanGeoPoseReply,
  type SceneEarthFrame,
} from '../world/scan-geo.ts'
import type { ScanGeoSaveOutcome } from '../world/scan-geo-client.ts'
import type { ScanEarthAnchor, ScanEarthHeight } from '../world/types.ts'

type LatLng = { lat: number; lng: number }

/** The anchor being edited: every field of `ScanEarthAnchor` but its datum, which is always WGS84. */
export interface GeoPlacementDraft {
  lat: number
  lng: number
  height: ScanEarthHeight | null
  headingDeg: number
  accuracyM: number
  headingAccuracyDeg: number
  source: ScanEarthAnchor['source']
}

export type GeoPlacementField = 'lat' | 'lng' | 'height' | 'heading' | 'accuracy' | 'headingAccuracy'

/** The geoid model a height above sea level is taken against, when a person types one. The one the georeference form names. */
export const DEFAULT_GEOID_MODEL = 'EGM2008'

/** The scene's frame on Earth as the server reported it. The georeference itself is not needed for the maths. */
export function frameOfReply(reply: Pick<ScanGeoPoseReply, 'frame'>): SceneEarthFrame | null {
  if (!reply.frame) return null
  return { origin: reply.frame.origin, originHeight: reply.frame.originHeight, georeference: null }
}

function originOfMatrix(m: readonly number[]): { x: number; y: number; z: number } {
  return { x: m[12]!, y: m[13]!, z: m[14]! }
}

/**
 * Where the editor starts: the anchor that holds the scan, if one does; else the pose the server read; else where the scan's
 * placement puts it in the scene's frame (a scan on the grid has a position in the scene even with no reading on Earth, and
 * the person drags it from there). The accuracies start at the floor of a map click, the best a map can claim.
 */
export function initialDraft(reply: ScanGeoPoseReply): { ok: true; draft: GeoPlacementDraft } | { ok: false; message: string } {
  const frame = frameOfReply(reply)
  if (!frame) return { ok: false, message: reply.frameProblem?.message ?? 'This Place has no location yet: set one in Place location first.' }
  const floor = ACCURACY_FLOORS['map-click']
  if (reply.anchor && reply.anchorHeld !== false) {
    const { lat, lng, height, headingDeg, accuracyM, headingAccuracyDeg, source } = reply.anchor
    return { ok: true, draft: { lat, lng, height, headingDeg, accuracyM, headingAccuracyDeg, source } }
  }
  const heading = reply.pose?.headingDeg ?? placementHeadingDeg(frame, reply.placement)
  if (heading === null) return { ok: false, message: 'This scan points straight up or down, so it has no heading to put on a map.' }
  const at = reply.pose ?? sceneToEarth(frame, originOfMatrix(reply.placement))
  return {
    ok: true,
    draft: {
      lat: at.lat,
      lng: at.lng,
      // No height: the scan keeps its height in the scene until a person gives one.
      height: null,
      headingDeg: heading,
      accuracyM: Math.max(reply.pose?.accuracyM ?? floor.originM, floor.originM),
      headingAccuracyDeg: Math.max(reply.pose?.headingAccuracyDeg ?? floor.bearingDeg, floor.bearingDeg),
      source: 'map-click',
    },
  }
}

/** The anchor a draft saves. */
export function anchorOfDraft(draft: GeoPlacementDraft): ScanEarthAnchor {
  return { datum: 'WGS84', ...draft, height: draft.height ? { ...draft.height } : null }
}

function sameDraft(a: GeoPlacementDraft, b: GeoPlacementDraft): boolean {
  return JSON.stringify(anchorOfDraft(a)) === JSON.stringify(anchorOfDraft(b))
}

/** A source's floors applied to a draft, as the server applies them (`validateScanEarthAnchor`). */
function withFloors(draft: GeoPlacementDraft): GeoPlacementDraft {
  const floor = ACCURACY_FLOORS[draft.source]
  return { ...draft, accuracyM: Math.max(draft.accuracyM, floor.originM), headingAccuracyDeg: Math.max(draft.headingAccuracyDeg, floor.bearingDeg) }
}

// ─── Reading what a person types ─────────────────────────────────────────────

/** A number as a person types it: a dot or a comma for the decimal point, and a trailing unit (°, deg, m) left off. */
export function parseNumber(text: string): number | null {
  const trimmed = text.trim().replace(/\s*(°|deg|degrees|m|metres|meters)$/i, '').replace(',', '.')
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(trimmed)) return null
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : null
}

/**
 * "51.50071, -0.12462" (a pair as maps copy it) as a position, or null when it is not one. Two numbers parted by a space or a
 * semicolon, with or without a comma before the space, may each have a decimal comma ("51,50071 -0,12462"); two parted by a
 * bare comma must have decimal points ("51.50071,-0.12462"), since a comma between digits is a decimal comma as
 * `parseNumber` reads one: "48,85" is the latitude 48.85, never 48 and 85.
 */
export function parseLatLngPair(text: string): LatLng | null {
  const trimmed = text.trim()
  const spaced = /^([+-]?\d+(?:[.,]\d+)?)\s*(?:;|,?\s)\s*([+-]?\d+(?:[.,]\d+)?)$/.exec(trimmed)
  const match = spaced ?? /^([+-]?\d+(?:\.\d+)?),([+-]?\d+(?:\.\d+)?)$/.exec(trimmed)
  if (!match || /^[+-]?\d+,\d+$/.test(trimmed)) return null
  const lat = Number(match[1]!.replace(',', '.'))
  const lng = Number(match[2]!.replace(',', '.'))
  if (!(Math.abs(lat) <= MAX_ORIGIN_LATITUDE_DEG) || !(Math.abs(lng) <= 180)) return null
  return { lat, lng }
}

/** How a field shows its number: 7 decimals of a degree is about a centimetre. */
export function formatField(field: GeoPlacementField, draft: GeoPlacementDraft): string {
  switch (field) {
    case 'lat': return draft.lat.toFixed(7)
    case 'lng': return draft.lng.toFixed(7)
    case 'height': return draft.height ? draft.height.heightM.toFixed(2) : ''
    case 'heading': return draft.headingDeg.toFixed(1)
    case 'accuracy': return draft.accuracyM.toFixed(2)
    case 'headingAccuracy': return draft.headingAccuracyDeg.toFixed(1)
  }
}

export type HeightDatumChoice = 'scene' | 'ellipsoid' | 'orthometric'

/** One choice of what a height is measured from, as the editor offers it. */
export interface HeightDatumOption {
  value: HeightDatumChoice
  label: string
  /** False for a datum the Place floor's height is not in: offered only because the anchor being edited has it. */
  usable: boolean
}

function heightDatumLabel(height: ScanEarthHeight): string {
  return height.datum === 'ellipsoid' ? 'The WGS84 ellipsoid' : `Sea level (${height.geoidModel})`
}

// ─── The editor ──────────────────────────────────────────────────────────────

export class GeoPlacementEditor {
  reply: ScanGeoPoseReply
  frame: SceneEarthFrame
  draft: GeoPlacementDraft
  /** What the server holds, as a draft: what "unsaved" is measured against. */
  saved: GeoPlacementDraft
  private readonly shapes: readonly FootprintShape[]
  private readonly past: GeoPlacementDraft[] = []
  private future: GeoPlacementDraft[] = []
  private gestureStart: GeoPlacementDraft | null = null
  private readonly now: () => Date

  private constructor(reply: ScanGeoPoseReply, frame: SceneEarthFrame, draft: GeoPlacementDraft, shapes: readonly FootprintShape[], now: () => Date) {
    this.reply = reply
    this.frame = frame
    this.draft = draft
    this.saved = draft
    this.shapes = shapes
    this.now = now
  }

  /** An editor for the scan the reply is about, or why it cannot be put on a map. `shapes` is its footprint in its own frame. */
  static open(reply: ScanGeoPoseReply, shapes: readonly FootprintShape[], now: () => Date = () => new Date()):
    { ok: true; editor: GeoPlacementEditor } | { ok: false; message: string } {
    const frame = frameOfReply(reply)
    const start = initialDraft(reply)
    if (!frame || !start.ok) return { ok: false, message: start.ok ? 'This Place has no location yet.' : start.message }
    return { ok: true, editor: new GeoPlacementEditor(reply, frame, start.draft, shapes, now) }
  }

  /** The placement the draft gives the scan: what the server will solve from it. The current one when it cannot be solved. */
  matrix(): number[] {
    return placementFromEarthAnchor(this.frame, this.reply.placement, this.draft) ?? [...this.reply.placement]
  }

  /** The footprint on the map, at true scale. */
  footprint(): Array<{ kind: FootprintShape['kind']; points: LatLng[] }> {
    return footprintOnEarth(this.frame, this.matrix(), this.shapes)
  }

  /** The middle of the footprint on Earth: the move handle, and what a turn turns about. The scan's origin for no footprint. */
  centre(): LatLng {
    const at = localPointToEarth(this.frame, this.matrix(), footprintCentre(this.shapes))
    return { lat: at.lat, lng: at.lng }
  }

  /** Where the turn handle sits: `distanceM` from the middle, in the direction the scan faces. */
  turnHandle(distanceM: number): LatLng {
    const h = this.draft.headingDeg * (Math.PI / 180)
    return offsetOnGround(this.centre(), distanceM * Math.sin(h), distanceM * Math.cos(h))
  }

  /** The heading wedge: from the scan's origin, `lengthM` long, as wide as the heading's uncertainty either side. */
  headingWedge(lengthM: number, steps = 12): LatLng[] {
    const origin = { lat: this.draft.lat, lng: this.draft.lng }
    const half = Math.min(Math.max(this.draft.headingAccuracyDeg, 0.5), 90)
    const points: LatLng[] = [origin]
    for (let i = 0; i <= steps; i++) {
      const b = (this.draft.headingDeg - half + (2 * half * i) / steps) * (Math.PI / 180)
      points.push(offsetOnGround(origin, lengthM * Math.sin(b), lengthM * Math.cos(b)))
    }
    return points
  }

  /** The heading as a compass would read it here today, for showing beside the true one. */
  magnetic(): MagneticHeading {
    return magneticHeading(this.draft.headingDeg, this.draft, this.now())
  }

  /** How far the scan's origin would be from the Place's origin, metres. */
  distanceFromOriginM(): number {
    return groundDistanceM(this.frame.origin, this.draft)
  }

  // ── Changes ──

  private change(next: GeoPlacementDraft, record: boolean): void {
    const floored = withFloors(next)
    if (sameDraft(floored, this.draft)) return
    if (record) {
      this.past.push(this.draft)
      this.future = []
    }
    this.draft = floored
  }

  /** A drag or a turn starts: what it changes is one step to undo. */
  beginGesture(): void {
    this.gestureStart ??= this.draft
  }

  /** The drag or turn ended. */
  endGesture(): void {
    const start = this.gestureStart
    this.gestureStart = null
    if (start && !sameDraft(start, this.draft)) {
      this.past.push(start)
      this.future = []
    }
  }

  private gestureChange(next: GeoPlacementDraft): void {
    // Outside a gesture (a test, a keyboard step) the change is its own step.
    this.change(next, this.gestureStart === null)
  }

  /** The move handle was dragged to `to`: the scan moves by the same ground offset. */
  moveCentreTo(to: LatLng): void {
    const { east, north } = groundOffsetM(this.centre(), to)
    const moved = offsetOnGround(this.draft, east, north)
    this.gestureChange({ ...this.draft, ...moved, source: 'map-click' })
  }

  /** The turn handle was dragged to `to`: the scan turns about its footprint's middle to face that way. */
  turnHandleTo(to: LatLng): void {
    const pivot = this.centre()
    const wanted = bearingBetweenDeg(pivot, to)
    if (wanted === null) return
    const turn = ((wanted - this.draft.headingDeg + 540) % 360) - 180
    const turned = turnAbout({ lat: this.draft.lat, lng: this.draft.lng, headingDeg: this.draft.headingDeg }, pivot, turn)
    this.gestureChange({ ...this.draft, lat: turned.lat, lng: turned.lng, headingDeg: turned.headingDeg, source: 'map-click' })
  }

  /**
   * Moves the scan `east` and `north` metres along the ground: the 3D view's nudge against the map plane
   * (src/viewer/map-plane-model.ts, `MapNudge`). The position then came from a map, as a drag's does. One step to undo.
   */
  moveBy(east: number, north: number): void {
    if (!Number.isFinite(east) || !Number.isFinite(north)) return
    const moved = offsetOnGround(this.draft, east, north)
    this.change({ ...this.draft, ...moved, source: 'map-click' }, true)
  }

  /** Turns the scan by `turnDeg` about its footprint's middle: the keyboard's and the buttons' step. One step to undo. */
  turnBy(turnDeg: number): void {
    const turned = turnAbout({ lat: this.draft.lat, lng: this.draft.lng, headingDeg: this.draft.headingDeg }, this.centre(), turnDeg)
    this.change({ ...this.draft, lat: turned.lat, lng: turned.lng, headingDeg: turned.headingDeg, source: 'map-click' }, true)
  }

  /**
   * A field as typed. Returns what is wrong with it, or null when it was taken. A latitude field also takes a pasted
   * "lat, lng" pair. A typed number makes the source `'typed'`, unless the person said the numbers are surveyed.
   */
  setField(field: GeoPlacementField, text: string): string | null {
    const typed = this.draft.source === 'survey' ? 'survey' : 'typed'
    if (field === 'lat') {
      const pair = parseLatLngPair(text)
      if (pair) {
        this.change({ ...this.draft, lat: pair.lat, lng: pair.lng, source: typed }, true)
        return null
      }
    }
    const value = parseNumber(text)
    if (field === 'height' && text.trim() === '') {
      this.change({ ...this.draft, height: null }, true)
      return null
    }
    if (value === null) return 'Type a number.'
    switch (field) {
      case 'lat':
        if (Math.abs(value) > MAX_ORIGIN_LATITUDE_DEG) return `A latitude is between -${MAX_ORIGIN_LATITUDE_DEG} and ${MAX_ORIGIN_LATITUDE_DEG} degrees.`
        this.change({ ...this.draft, lat: value, source: typed }, true)
        return null
      case 'lng':
        if (Math.abs(value) > 540) return 'A longitude is in degrees, east positive.'
        this.change({ ...this.draft, lng: wrapLongitudeDeg(value), source: typed }, true)
        return null
      case 'heading':
        this.change({ ...this.draft, headingDeg: normaliseBearingDeg(value), source: typed }, true)
        return null
      case 'height': {
        if (value < -1000 || value > 850_000) return 'A height is between -1000 and 850000 metres.'
        // In the datum already picked, else the Place floor's: the one datum the scene can place a height in.
        const like = this.draft.height ?? this.frame.originHeight
        if (!like) return anchorHeightProblem(this.frame, { datum: 'ellipsoid', heightM: value })
        const height: ScanEarthHeight = like.datum === 'orthometric'
          ? { datum: 'orthometric', heightM: value, geoidModel: like.geoidModel }
          : { datum: 'ellipsoid', heightM: value }
        this.change({ ...this.draft, height }, true)
        return null
      }
      case 'accuracy': {
        if (!(value > 0) || value > ORIGIN_ACCURACY_MAX_M) return `An accuracy is above 0 and at most ${ORIGIN_ACCURACY_MAX_M} metres.`
        const floor = ACCURACY_FLOORS[this.draft.source].originM
        this.change({ ...this.draft, accuracyM: value }, true)
        return value < floor ? `A position from ${sourceWords(this.draft.source)} is no better than ${floor} m, so ${floor} m is kept.` : null
      }
      case 'headingAccuracy': {
        if (!(value > 0) || value > BEARING_SIGMA_MAX_DEG) return `A heading accuracy is above 0 and at most ${BEARING_SIGMA_MAX_DEG} degrees.`
        const floor = ACCURACY_FLOORS[this.draft.source].bearingDeg
        this.change({ ...this.draft, headingAccuracyDeg: value }, true)
        return value < floor ? `A heading from ${sourceWords(this.draft.source)} is no better than ${floor}°, so ${floor}° is kept.` : null
      }
    }
  }

  /**
   * What a height may be measured from here: kept as it is in the scene, or the datum of the Place floor's height, the one
   * the scene can place a height in (`anchorHeightProblem`). A datum the anchor being edited has but the floor does not is
   * listed too, as not usable, so the form shows what the anchor says.
   */
  heightDatumChoices(): HeightDatumOption[] {
    const options: HeightDatumOption[] = [{ value: 'scene', label: 'Keep the scan\'s height in the Place', usable: true }]
    const floor = this.frame.originHeight
    if (floor) options.push({ value: floor.datum, label: `${heightDatumLabel(floor)}, as the Place floor's height is`, usable: true })
    const own = this.draft.height
    if (own && anchorHeightProblem(this.frame, own) !== null && !options.some((option) => option.value === own.datum)) {
      options.push({ value: own.datum, label: `${heightDatumLabel(own)} (not the Place floor's: cannot be used)`, usable: false })
    }
    return options
  }

  /**
   * What the height is measured from: kept as it is in the scene (no height), or the Place floor's datum. Returns what is
   * wrong with the choice, or null when it was taken: a datum the floor's height is not in cannot place the scan.
   */
  setHeightDatum(choice: HeightDatumChoice, geoidModel?: string): string | null {
    if (choice === 'scene') {
      this.change({ ...this.draft, height: null }, true)
      return null
    }
    const current = this.draft.height
    if (current?.datum === choice && geoidModel === undefined && anchorHeightProblem(this.frame, current) === null) return null
    const floor = this.frame.originHeight
    const model = geoidModel ?? (floor?.datum === 'orthometric' ? floor.geoidModel : DEFAULT_GEOID_MODEL)
    // Start from a height in that datum when one is known: the scan's own, then the floor's.
    const known = [this.draft.height, this.reply.pose?.height, floor]
      .find((h): h is ScanEarthHeight => !!h && h.datum === choice && (h.datum === 'ellipsoid' || h.geoidModel === model))
    const heightM = known?.heightM ?? 0
    const height: ScanEarthHeight = choice === 'ellipsoid' ? { datum: 'ellipsoid', heightM } : { datum: 'orthometric', heightM, geoidModel: model }
    const problem = anchorHeightProblem(this.frame, height)
    if (problem) return problem
    this.change({ ...this.draft, height }, true)
    return null
  }

  /** Where the numbers came from: it sets the floor of the accuracies. */
  setSource(source: ScanEarthAnchor['source']): void {
    this.change({ ...this.draft, source }, true)
  }

  canUndo(): boolean { return this.past.length > 0 }
  canRedo(): boolean { return this.future.length > 0 }

  undo(): void {
    const previous = this.past.pop()
    if (!previous) return
    this.future.push(this.draft)
    this.draft = previous
  }

  redo(): void {
    const next = this.future.pop()
    if (!next) return
    this.past.push(this.draft)
    this.draft = next
  }

  /** Whether the draft says something the server does not hold: always, until an anchor of a person's holds the scan. */
  unsaved(): boolean {
    const held = this.reply.anchor !== null && this.reply.anchorHeld !== false
    return !held || !sameDraft(this.saved, this.draft)
  }

  /**
   * Whether the draft differs from what the editor started from: a move waiting to be saved. Unlike `unsaved`, a scan no
   * anchor holds yet has not changed until someone moves it, so the 3D view's nudge offers Save only after a nudge.
   */
  changed(): boolean {
    return !sameDraft(this.saved, this.draft)
  }

  /** Back to what the server holds: the nudge's Revert. One step to undo. */
  revert(): void {
    this.change(this.saved, true)
  }

  /** What is wrong with saving the draft now, in plain words; none when it can be saved. */
  problems(): string[] {
    const checked = validateScanEarthAnchor(anchorOfDraft(this.draft))
    const problems = checked.ok ? [] : [...checked.errors]
    const distance = this.distanceFromOriginM()
    if (distance > this.reply.maxRadiusM) {
      problems.push(`This is ${Math.round(distance)} m from the Place's origin. A scan can be at most ${Math.round(this.reply.maxRadiusM)} m from it.`)
    }
    if (placementFromEarthAnchor(this.frame, this.reply.placement, this.draft) === null) {
      problems.push('This scan points straight up or down, so it has no heading to turn.')
    }
    const height = anchorHeightProblem(this.frame, this.draft.height)
    if (height) problems.push(height)
    return problems
  }

  /**
   * Starts again from what the server answered: after a save, or when someone else saved first. The history goes, except
   * `keep`: the person's draft that lost to another person's save, put on the undo stack so that one Undo brings it back,
   * to save over theirs at the revision just read. Nothing a person made is thrown away by a conflict.
   */
  adopt(reply: ScanGeoPoseReply, keep: GeoPlacementDraft | null = null): boolean {
    const frame = frameOfReply(reply)
    const start = initialDraft(reply)
    if (!frame || !start.ok) return false
    this.reply = reply
    this.frame = frame
    this.draft = start.draft
    this.saved = start.draft
    this.past.length = 0
    this.future = []
    if (keep && !sameDraft(keep, start.draft)) this.past.push(keep)
    this.gestureStart = null
    return true
  }

  /** Takes a save's outcome: the new state on a save or a conflict, and the words to show either way. */
  afterSave(outcome: ScanGeoSaveOutcome): { tone: 'ok' | 'warn' | 'error'; text: string } {
    return afterSaveText(this, outcome)
  }
}

function sourceWords(source: ScanEarthAnchor['source']): string {
  return source === 'survey' ? 'a survey' : source === 'typed' ? 'typed numbers' : 'a map'
}

function afterSaveText(editor: GeoPlacementEditor, outcome: ScanGeoSaveOutcome): { tone: 'ok' | 'warn' | 'error'; text: string } {
  switch (outcome.status) {
    case 'saved':
      editor.adopt(outcome.reply)
      return { tone: 'ok', text: outcome.unchanged ? 'Already saved: the scan is where this says.' : 'Saved. The scan is placed on the map.' }
    case 'conflict': {
      const mine = editor.draft
      editor.adopt(outcome.current, mine)
      return {
        tone: 'warn',
        text: editor.canUndo()
          ? 'Someone else moved this scan first. Where it is now is shown: Undo brings yours back, to save over theirs.'
          : 'Someone else moved this scan first, to where you put it. Where it is now is shown.',
      }
    }
    case 'invalid':
      return { tone: 'error', text: outcome.reasons.join(' ') }
    case 'refused':
      return { tone: 'error', text: outcome.message }
    case 'failed':
      return { tone: 'error', text: outcome.reason }
  }
}

/**
 * Sends the editor's draft (`send`: `saveScanGeoPose` with the page's slug and env) and takes the outcome. After a save or a
 * conflict the server holds a placement the 3D view may not show, so `placed` is told it whether or not the editor is still
 * on screen: a dialog closed while its save was on the way still moves the scan where the server put it.
 */
export async function saveDraft(
  editor: GeoPlacementEditor,
  send: (expectedRevision: number, anchor: ScanEarthAnchor) => Promise<ScanGeoSaveOutcome>,
  placed: (placement: number[]) => void,
): Promise<{ outcome: ScanGeoSaveOutcome; words: { tone: 'ok' | 'warn' | 'error'; text: string } }> {
  const outcome = await send(editor.reply.revision, anchorOfDraft(editor.draft))
  const words = editor.afterSave(outcome)
  if (outcome.status === 'saved' || outcome.status === 'conflict') placed([...editor.reply.placement])
  return { outcome, words }
}

// ─── The plain map: a grid when there are no tiles ───────────────────────────

/** The step of a ground grid near `metres`: 1, 2 or 5 times a power of ten. */
export function niceStepM(metres: number): number {
  if (!(metres > 0) || !Number.isFinite(metres)) return 1
  const power = 10 ** Math.floor(Math.log10(metres))
  const scaled = metres / power
  return (scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10) * power
}

/**
 * The lines of a ground grid, `stepM` apart, about `centre` and out to `halfWidthM` east and west and `halfHeightM` north and
 * south: what the editor draws when there is no basemap, so the map still shows true distances and which way north is. Lines
 * run true north-south and east-west through the centre.
 */
export function groundGrid(centre: LatLng, halfWidthM: number, halfHeightM: number, stepM: number): Array<[LatLng, LatLng]> {
  const lines: Array<[LatLng, LatLng]> = []
  if (!(stepM > 0)) return lines
  const across = Math.min(Math.ceil(halfWidthM / stepM), 200)
  const along = Math.min(Math.ceil(halfHeightM / stepM), 200)
  for (let i = -across; i <= across; i++) {
    lines.push([offsetOnGround(centre, i * stepM, -along * stepM), offsetOnGround(centre, i * stepM, along * stepM)])
  }
  for (let j = -along; j <= along; j++) {
    lines.push([offsetOnGround(centre, -across * stepM, j * stepM), offsetOnGround(centre, across * stepM, j * stepM)])
  }
  return lines
}

/** The words for a heading with its magnetic reading: "Heading 72.4° true · 71.1° magnetic (declination 1.3° E, WMM2025)". */
export function headingWords(trueDeg: number, magnetic: MagneticHeading): string {
  const base = `Heading ${trueDeg.toFixed(1)}° true`
  if (!magnetic.ok) return `${base} · no magnetic reading here`
  const d = magnetic.declinationDeg
  const side = d >= 0 ? 'E' : 'W'
  const caution = magnetic.status === 'caution' ? ', near a magnetic pole: approximate' : ''
  return `${base} · ${magnetic.magneticDeg.toFixed(1)}° magnetic (declination ${Math.abs(d).toFixed(1)}° ${side}, WMM2025${caution})`
}
