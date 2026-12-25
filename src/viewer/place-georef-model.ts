/**
 * "Place on map" (G29): the Place's own location and heading, set on a north-up map at true scale. Pure,
 * so every decision is tested without a browser (tests/unit/node/wp-geo-map-place-georef.test.ts); ./place-georef-map.ts draws it
 * on a Leaflet map and hands it the person's input.
 *
 * It is the TAM-8 editor (./geo-placement-model.ts) turned on the Place. What is edited is the Place's georeference
 * (`ProjectGeoreference`, src/world/types.ts): the WGS84 position of the Place frame's origin (its first marker) and the TRUE
 * bearing of its +Z axis (toward its second marker), with how sure the person is of each. The map shows what that does to the
 * Place's scans, as the server will place them when the world is next read (`applyPlaceGeoreference`,
 * server/world/world_origin.ts):
 *
 *  - a scan in the Place frame that nobody moved turns with the bearing and moves with the origin (`'follows'`): its matrix in the
 *    Place frame under `Ry(180 - bearing)` (`placeFrameToScene`), in the tangent plane at the new origin;
 *  - a scan a person moved by hand keeps its matrix in the scene, so it moves with the origin and does not turn (`'by-hand'`);
 *  - a scan held on Earth, by an anchor a person set on the map or by its own GPS fix and compass, stays where it is (`'stays'`);
 *  - a scan whose place cannot be told here (on the grid, of another frame, or one a cleared location left unstamped) is not
 *    drawn, and is counted.
 *
 * The edits:
 *
 *  - A drag of the origin moves it; a drag of the turn handle turns the Place about its origin; the buttons nudge and turn by a
 *    step. A drag or a turn says the numbers came from the map (`'map-click'`), a typed field that they were typed (`'typed'`):
 *    both have the floors of a map click, 3.5 m and 1 degree (`ACCURACY_FLOORS`). No survey is claimed here, as the Place
 *    location panel claims none.
 *  - The heading is true. The magnetic reading is shown beside it (`headingWords`) and is never what is saved (G31).
 *  - Numbers that are still the saved record's keep what it was made from: its source, declination and seed, as the panel's
 *    `carriedFrom` keeps them (./georeference-form.ts). A moved origin leaves the saved height behind, because a height belongs
 *    to its spot; the editor says so before the save.
 *  - A Place with no record starts from the compass estimate of its scans when the server has one with a location (a compass
 *    seed, saved as one while it is untouched), else from its world's origin, a phone's fix, with the scans as the scene holds
 *    them. That last start is not a location anyone set: it cannot be saved until a person moves or turns it.
 *  - Every change can be undone, a drag as one step, and a save that lost to someone else's keeps the draft one Undo away.
 *
 * Saving is the Place location client's (`saveGeoreference`, src/world/georef-client.ts): `PUT /projects/:id/georeference`, behind
 * the session guard every `/projects` route is behind, a compare-and-swap on the version the editor read. No world patch is
 * written from here: the world follows the Place when the server next reads it.
 */
import {
  ACCURACY_FLOORS,
  BEARING_SIGMA_MAX_DEG,
  buildGeoreference,
  georeferenceHeight,
  heldGeoreferenceAgain,
  MAX_ORIGIN_LATITUDE_DEG,
  ORIGIN_ACCURACY_MAX_M,
  placeFrameToScene,
  sessionToProjectOfPlacement,
  validateGeoreference,
  wrapLongitudeDeg,
} from '../world/georef.ts'
import { hasGeoPose, normaliseBearingDeg } from '../world/geo.ts'
import type { GeoreferenceSaveOutcome, GeoreferenceSeedReply } from '../world/georef-client.ts'
import { isMatrix16, multiplyMat4 } from '../world/mat4.ts'
import {
  bearingBetweenDeg,
  footprintOnEarth,
  groundDistanceM,
  liveEarthAnchor,
  localPointToEarth,
  magneticHeading,
  offsetOnGround,
  placementFromEarthAnchor,
  sceneEarthFrame,
  type FootprintShape,
  type MagneticHeading,
  type SceneEarthFrame,
} from '../world/scan-geo.ts'
import { isHandPlaced } from '../world/scan-hand-placement.ts'
import type { GeoreferenceSource, Project, ProjectGeoreference, WorldProject } from '../world/types.ts'
import { parseLatLngPair, parseNumber } from './geo-placement-model.ts'
import {
  ALREADY_SAVED_MESSAGE,
  CONFIRMED_MESSAGE,
  HEIGHT_LEFT_BEHIND_NOTE,
  SAVED_APPROXIMATE_MESSAGE,
  TYPED_HEADING_ACCURACY_DEFAULT_DEG,
} from './georeference-form.ts'

type LatLng = { lat: number; lng: number }

/** The Place's location and heading being edited. */
export interface PlaceGeorefDraft {
  lat: number
  lng: number
  /** The TRUE bearing of the Place frame's +Z axis: degrees clockwise from true north, in [0, 360). */
  bearingDeg: number
  accuracyM: number
  bearingAccuracyDeg: number
  source: GeoreferenceSource
}

export type PlaceGeorefField = 'lat' | 'lng' | 'bearing' | 'accuracy' | 'bearingAccuracy'

/** Where the editor's first numbers came from: the Place's saved record, the compass estimate of its scans, or its world's origin. */
export type PlaceGeorefStart = 'saved' | 'estimate' | 'fix'

/** The Place as the editor reads it: the record and the version a save names, and the frame a record is made against. */
export type PlaceRecord = Pick<Project, 'projectId' | 'name' | 'georeference' | 'georefVersion' | 'spatialFrame'>

/** The Place's world as the 3D editor holds it: what places the scans the map draws. */
export type PlaceWorld = Pick<WorldProject, 'localFrame' | 'originGeoPose' | 'georeference' | 'editPatches' | 'scans'>

// ─── The words ───────────────────────────────────────────────────────────────

export const PLACE_ON_MAP_LABEL = 'Place on map'
export const PLACE_ON_MAP_HINT = 'Drag the middle handle to move the Place\'s origin, its first marker, and the yellow handle to turn the Place about it. The map is north-up and to scale.'
export const NO_PLACE_TEXT = 'Choose a Place to put it on the map.'
export const NO_START_TEXT = 'This Place has no location to start from. Type its latitude and longitude in Place location and save, then adjust it here.'
/** Why a start from the world's origin cannot be saved as it is. */
export const UNSET_START_TEXT = 'This is where a phone was, with no heading: move or turn the Place to where it is before you save.'
export const LEGACY_WORLD_TEXT = 'This Place was made before the map axes were fixed, so its scans are not drawn here. Saving a location places them again.'
export const COMPASS_START_TEXT = 'Started from the compass estimate of the Place\'s scans: approximate. Indoors a compass can be off by tens of degrees.'
export const FIX_START_TEXT = 'Started from where a phone was, with the scans as the Place holds them. Move and turn it to where it is.'
export const SAVED_START_TEXT = 'This is the saved location. Drag, turn or type to change it.'

/** What the dialog says when it opens, from where its numbers started. */
export function startText(start: PlaceGeorefStart): string {
  return start === 'saved' ? SAVED_START_TEXT : start === 'estimate' ? COMPASS_START_TEXT : FIX_START_TEXT
}
/** The legend under the map: what each kind of outline does when the Place moves. */
export const ROLE_WORDS: Readonly<Record<ScanOnDraftRole, string>> = {
  follows: 'Moves and turns with the Place',
  'by-hand': 'Moved by hand: moves with the origin, does not turn',
  stays: 'Held on the map, or by its own GPS: stays where it is',
}

/** "2 scans are not drawn: …". */
export function notDrawnText(count: number): string {
  if (count <= 0) return ''
  return `${count} scan${count === 1 ? ' is' : 's are'} not drawn: on the grid, of another alignment, or placed only when a location is saved.`
}

/** Where the numbers came from, as the form shows it. */
export function sourceWords(source: GeoreferenceSource): string {
  switch (source) {
    case 'map-click': return 'This map'
    case 'typed': return 'Typed in'
    case 'gps-compass': return 'The scans\' GPS and compass (approximate)'
    case 'footprint-snap': return 'A building outline'
    case 'course-over-ground': return 'A phone\'s course while walking (approximate)'
    case 'survey': return 'A survey'
  }
}

/** Where the numbers came from, inside a sentence: "a location from a map". */
function fromWords(source: GeoreferenceSource): string {
  switch (source) {
    case 'map-click': return 'a map'
    case 'typed': return 'typed numbers'
    case 'gps-compass': return 'a phone\'s GPS and compass'
    case 'footprint-snap': return 'a building outline'
    case 'course-over-ground': return 'a phone\'s course while walking'
    case 'survey': return 'a survey'
  }
}

// ─── Where the editor starts ─────────────────────────────────────────────────

/**
 * The bearing under which the Place frame is the scene unturned: `Ry(180 - 180)` is the identity. A Place with no heading starts
 * at it, so its scans are drawn as the world holds them.
 */
export const NO_TURN_BEARING_DEG = 180

function draftOfRecord(record: ProjectGeoreference): PlaceGeorefDraft {
  return {
    lat: record.origin.lat,
    lng: record.origin.lng,
    bearingDeg: record.bearingDeg,
    accuracyM: record.origin.accuracyM,
    bearingAccuracyDeg: record.bearingAccuracyDeg,
    source: record.source,
  }
}

/**
 * The draft the editor opens on: the saved record; else the compass estimate, when it has a heading and a location; else the
 * world's origin (a phone's fix) with the scans unturned, or the estimate's heading when it has one. None when there is nowhere to
 * start: the panel's typed numbers are the way in then.
 */
export function startingDraft(input: { place: PlaceRecord; world: PlaceWorld | null; estimate: GeoreferenceSeedReply | null }):
  { ok: true; draft: PlaceGeorefDraft; start: PlaceGeorefStart } | { ok: false; message: string } {
  const saved = input.place.georeference ?? null
  if (saved) return { ok: true, draft: draftOfRecord(saved), start: 'saved' }
  const estimate = input.estimate
  if (estimate?.bearing && estimate.origin) {
    const floor = ACCURACY_FLOORS['gps-compass']
    return {
      ok: true,
      start: 'estimate',
      draft: {
        lat: estimate.origin.lat,
        lng: wrapLongitudeDeg(estimate.origin.lng),
        bearingDeg: normaliseBearingDeg(estimate.bearing.deg),
        accuracyM: Math.min(Math.max(estimate.origin.accuracyM, floor.originM), ORIGIN_ACCURACY_MAX_M),
        bearingAccuracyDeg: Math.min(Math.max(estimate.bearing.sigmaDeg, floor.bearingDeg), BEARING_SIGMA_MAX_DEG),
        source: 'gps-compass',
      },
    }
  }
  const origin = input.world?.originGeoPose
  if (hasGeoPose(origin) && Number.isFinite(origin.lat) && Number.isFinite(origin.lng) && Math.abs(origin.lat) <= MAX_ORIGIN_LATITUDE_DEG) {
    const floor = ACCURACY_FLOORS['map-click']
    const fix = typeof origin.accuracyM === 'number' && Number.isFinite(origin.accuracyM) ? origin.accuracyM : floor.originM
    return {
      ok: true,
      start: 'fix',
      draft: {
        lat: origin.lat,
        lng: wrapLongitudeDeg(origin.lng),
        bearingDeg: estimate?.bearing ? normaliseBearingDeg(estimate.bearing.deg) : NO_TURN_BEARING_DEG,
        accuracyM: Math.min(Math.max(fix, floor.originM), ORIGIN_ACCURACY_MAX_M),
        bearingAccuracyDeg: Math.min(Math.max(estimate?.bearing?.sigmaDeg ?? TYPED_HEADING_ACCURACY_DEFAULT_DEG, floor.bearingDeg), BEARING_SIGMA_MAX_DEG),
        source: 'map-click',
      },
    }
  }
  return { ok: false, message: NO_START_TEXT }
}

function sameDraft(a: PlaceGeorefDraft, b: PlaceGeorefDraft): boolean {
  return a.lat === b.lat && a.lng === b.lng && a.bearingDeg === b.bearingDeg && a.accuracyM === b.accuracyM
    && a.bearingAccuracyDeg === b.bearingAccuracyDeg && a.source === b.source
}

/** A source's floors applied to a draft, as the validator applies them. */
function withFloors(draft: PlaceGeorefDraft): PlaceGeorefDraft {
  const floor = ACCURACY_FLOORS[draft.source]
  return { ...draft, accuracyM: Math.max(draft.accuracyM, floor.originM), bearingAccuracyDeg: Math.max(draft.bearingAccuracyDeg, floor.bearingDeg) }
}

// ─── The Place's scans under a draft ─────────────────────────────────────────

/** What a scan does when the Place's location changes: see the module comment. */
export type ScanOnDraftRole = 'follows' | 'by-hand' | 'stays'

export interface ScanOnDraft {
  scanId: string
  name: string
  role: ScanOnDraftRole
  /** The scan's origin on Earth: drawn when it has no footprint (a scan not loaded in the 3D view). */
  origin: LatLng
  shapes: Array<{ kind: FootprintShape['kind']; points: LatLng[] }>
}

export interface ScansOnDraft {
  scans: ScanOnDraft[]
  /** The scans whose place under the draft cannot be told here. */
  notDrawn: number
  /** The world is from before the map axes were fixed: none of its scans can be drawn. */
  legacy: boolean
}

/**
 * Where the Place's scans would be on Earth under a draft, as the server would place them (see the module comment). `shapesOf` is a
 * scan's footprint in its own frame (`scanFootprint` in src/viewer/viewer.ts); an empty one leaves the scan's origin only.
 */
export function scansOnDraft(
  world: PlaceWorld | null,
  draft: Pick<PlaceGeorefDraft, 'lat' | 'lng' | 'bearingDeg'>,
  shapesOf: (scanId: string) => readonly FootprintShape[],
): ScansOnDraft {
  if (!world) return { scans: [], notDrawn: 0, legacy: false }
  if (world.localFrame?.axes?.z !== 'south') return { scans: [], notDrawn: world.scans.length, legacy: true }
  const draftFrame: SceneEarthFrame = { origin: { lat: draft.lat, lng: draft.lng }, originHeight: null, georeference: null }
  const framed = sceneEarthFrame(world)
  const current = framed.ok ? framed.frame : null
  const turn = placeFrameToScene({ bearingDeg: draft.bearingDeg })
  // The turn the world's placements were made under: taken off to read a scan's matrix in the Place frame.
  const madeUnder = world.georeference ? placeFrameToScene(world.georeference) : null
  const patches = world.editPatches ?? []
  const scans: ScanOnDraft[] = []
  let notDrawn = 0
  for (const scan of world.scans) {
    const matrix = scan.localToWorld
    if (!isMatrix16(matrix)) {
      notDrawn++
      continue
    }
    let role: ScanOnDraftRole
    let placed: number[] | null
    let frame: SceneEarthFrame | null = draftFrame
    const handPlaced = isHandPlaced(patches, scan)
    const anchored = handPlaced ? liveEarthAnchor(patches, scan) : null
    if (anchored) {
      // Solved again from its anchor under the new origin (`resolveEarthAnchored`): it stays where the person put it on the map.
      role = 'stays'
      placed = placementFromEarthAnchor(draftFrame, matrix, anchored.anchor)
    } else if (handPlaced) {
      role = 'by-hand'
      placed = [...matrix]
    } else if (scan.placementSource === 'georeference' && madeUnder) {
      role = 'follows'
      placed = multiplyMat4(turn, sessionToProjectOfPlacement(matrix, madeUnder))
    } else if (scan.placementSource === 'place-frame' && !world.georeference) {
      role = 'follows'
      placed = multiplyMat4(turn, matrix)
    } else if (scan.placementSource === 'gps-compass' && current) {
      // Placed by its own fix, which is on Earth whatever the origin: drawn where it is now.
      role = 'stays'
      placed = [...matrix]
      frame = current
    } else {
      notDrawn++
      continue
    }
    if (!placed || !isMatrix16(placed) || !frame) {
      notDrawn++
      continue
    }
    const at = localPointToEarth(frame, placed, { x: 0, z: 0 })
    scans.push({
      scanId: scan.scanId,
      name: scan.name || scan.filename,
      role,
      origin: { lat: at.lat, lng: at.lng },
      shapes: footprintOnEarth(frame, placed, shapesOf(scan.scanId)),
    })
  }
  return { scans, notDrawn, legacy: false }
}

/** How far the turn handle stands from the origin, metres: past the farthest point of a scan that turns with the Place. */
export function turnRadiusM(origin: LatLng, scans: readonly ScanOnDraft[]): number {
  let far = 0
  for (const scan of scans) {
    if (scan.role !== 'follows') continue
    far = Math.max(far, groundDistanceM(origin, scan.origin))
    for (const shape of scan.shapes) for (const p of shape.points) far = Math.max(far, groundDistanceM(origin, p))
  }
  return Math.min(Math.max(8, far + 3), 2000)
}

// ─── The editor ──────────────────────────────────────────────────────────────

export type PlaceGeorefBuild = { ok: true; georeference: ProjectGeoreference } | { ok: false; reasons: string[] }

export class PlaceGeorefEditor {
  place: PlaceRecord
  estimate: GeoreferenceSeedReply | null
  start: PlaceGeorefStart
  draft: PlaceGeorefDraft
  /** What the editor started from: what "changed" is measured against. */
  saved: PlaceGeorefDraft
  private past: PlaceGeorefDraft[] = []
  private future: PlaceGeorefDraft[] = []
  private gestureStart: PlaceGeorefDraft | null = null
  private readonly now: () => Date

  private constructor(place: PlaceRecord, estimate: GeoreferenceSeedReply | null, start: PlaceGeorefStart, draft: PlaceGeorefDraft, now: () => Date) {
    this.place = place
    this.estimate = estimate
    this.start = start
    this.draft = draft
    this.saved = draft
    this.now = now
  }

  /** An editor for the Place, or why it cannot be put on a map. */
  static open(input: { place: PlaceRecord; world: PlaceWorld | null; estimate: GeoreferenceSeedReply | null }, now: () => Date = () => new Date()):
    { ok: true; editor: PlaceGeorefEditor } | { ok: false; message: string } {
    const start = startingDraft(input)
    if (!start.ok) return start
    return { ok: true, editor: new PlaceGeorefEditor(input.place, input.estimate, start.start, start.draft, now) }
  }

  /** Whether the draft differs from what the editor started from. */
  changed(): boolean {
    return !sameDraft(this.saved, this.draft)
  }

  /** Where the turn handle sits: `distanceM` from the origin, along the Place's +Z axis. */
  turnHandle(distanceM: number): LatLng {
    const b = this.draft.bearingDeg * (Math.PI / 180)
    return offsetOnGround(this.draft, distanceM * Math.sin(b), distanceM * Math.cos(b))
  }

  /** The heading wedge: from the origin, `lengthM` long, as wide as the heading's uncertainty either side. */
  headingWedge(lengthM: number, steps = 12): LatLng[] {
    const origin = { lat: this.draft.lat, lng: this.draft.lng }
    const half = Math.min(Math.max(this.draft.bearingAccuracyDeg, 0.5), 90)
    const points: LatLng[] = [origin]
    for (let i = 0; i <= steps; i++) {
      const b = (this.draft.bearingDeg - half + (2 * half * i) / steps) * (Math.PI / 180)
      points.push(offsetOnGround(origin, lengthM * Math.sin(b), lengthM * Math.cos(b)))
    }
    return points
  }

  /** The heading as a compass would read it here today, for showing beside the true one. */
  magnetic(): MagneticHeading {
    return magneticHeading(this.draft.bearingDeg, this.draft, this.now())
  }

  /** The saved record when the draft's origin is still its origin: a height belongs to its spot. */
  private sameSpot(): ProjectGeoreference | null {
    const saved = this.place.georeference ?? null
    return saved && this.draft.lat === saved.origin.lat && this.draft.lng === saved.origin.lng ? saved : null
  }

  /** The line under the numbers about the saved height: empty unless the origin moved away from a record that has one. */
  heightNote(): string {
    const saved = this.place.georeference ?? null
    if (!saved || !georeferenceHeight(saved)) return ''
    return this.sameSpot() ? '' : HEIGHT_LEFT_BEHIND_NOTE
  }

  // ── Changes ──

  private change(next: PlaceGeorefDraft, record: boolean): void {
    const floored = withFloors(next)
    if (sameDraft(floored, this.draft)) return
    if (record) {
      this.past.push(this.draft)
      this.future = []
    }
    this.draft = floored
  }

  /** A drag starts: what it changes is one step to undo. */
  beginGesture(): void {
    this.gestureStart ??= this.draft
  }

  endGesture(): void {
    const start = this.gestureStart
    this.gestureStart = null
    if (start && !sameDraft(start, this.draft)) {
      this.past.push(start)
      this.future = []
    }
  }

  private gestureChange(next: PlaceGeorefDraft): void {
    this.change(next, this.gestureStart === null)
  }

  /** The origin handle was dragged to `to`. */
  moveOriginTo(to: LatLng): void {
    if (!Number.isFinite(to.lat) || !Number.isFinite(to.lng) || Math.abs(to.lat) > MAX_ORIGIN_LATITUDE_DEG) return
    this.gestureChange({ ...this.draft, lat: to.lat, lng: wrapLongitudeDeg(to.lng), source: 'map-click' })
  }

  /** The turn handle was dragged to `to`: the Place turns about its origin to face that way. */
  turnHandleTo(to: LatLng): void {
    const wanted = bearingBetweenDeg(this.draft, to)
    if (wanted === null) return
    this.gestureChange({ ...this.draft, bearingDeg: wanted, source: 'map-click' })
  }

  /** Moves the origin `east` and `north` metres along the ground: a nudge. One step to undo. */
  moveBy(east: number, north: number): void {
    if (!Number.isFinite(east) || !Number.isFinite(north)) return
    const moved = offsetOnGround(this.draft, east, north)
    this.change({ ...this.draft, ...moved, source: 'map-click' }, true)
  }

  /** Turns the Place by `turnDeg` (clockwise seen from above) about its origin. One step to undo. */
  turnBy(turnDeg: number): void {
    if (!Number.isFinite(turnDeg)) return
    this.change({ ...this.draft, bearingDeg: normaliseBearingDeg(this.draft.bearingDeg + turnDeg), source: 'map-click' }, true)
  }

  /**
   * A field as typed. Returns what is wrong with it, or null when it was taken. The latitude field also takes a pasted
   * "lat, lng" pair. A typed latitude, longitude or heading makes the numbers typed; an accuracy is the claim, not a number.
   */
  setField(field: PlaceGeorefField, text: string): string | null {
    if (field === 'lat') {
      const pair = parseLatLngPair(text)
      if (pair) {
        this.change({ ...this.draft, lat: pair.lat, lng: wrapLongitudeDeg(pair.lng), source: 'typed' }, true)
        return null
      }
    }
    const value = parseNumber(text)
    if (value === null) return 'Type a number.'
    switch (field) {
      case 'lat':
        if (Math.abs(value) > MAX_ORIGIN_LATITUDE_DEG) return `A latitude is between -${MAX_ORIGIN_LATITUDE_DEG} and ${MAX_ORIGIN_LATITUDE_DEG} degrees.`
        this.change({ ...this.draft, lat: value, source: 'typed' }, true)
        return null
      case 'lng':
        if (Math.abs(value) > 540) return 'A longitude is in degrees, east positive.'
        this.change({ ...this.draft, lng: wrapLongitudeDeg(value), source: 'typed' }, true)
        return null
      case 'bearing':
        this.change({ ...this.draft, bearingDeg: normaliseBearingDeg(value), source: 'typed' }, true)
        return null
      case 'accuracy': {
        if (!(value > 0) || value > ORIGIN_ACCURACY_MAX_M) return `An accuracy is above 0 and at most ${ORIGIN_ACCURACY_MAX_M} metres.`
        const floor = ACCURACY_FLOORS[this.draft.source].originM
        this.change({ ...this.draft, accuracyM: value }, true)
        return value < floor ? `A location from ${fromWords(this.draft.source)} is no better than ${floor} m, so ${floor} m is kept.` : null
      }
      case 'bearingAccuracy': {
        if (!(value > 0) || value > BEARING_SIGMA_MAX_DEG) return `A heading accuracy is above 0 and at most ${BEARING_SIGMA_MAX_DEG} degrees.`
        const floor = ACCURACY_FLOORS[this.draft.source].bearingDeg
        this.change({ ...this.draft, bearingAccuracyDeg: value }, true)
        return value < floor ? `A heading from ${fromWords(this.draft.source)} is no better than ${floor}°, so ${floor}° is kept.` : null
      }
    }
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

  /**
   * The record the draft makes, or why it cannot be one: what a save sends. `confirmed` is whether the person pressed Confirm. The
   * record is the one `validateGeoreference` takes, made against the Place frame the Place holds now (`anchorRef`).
   */
  buildRecord(confirmed: boolean, now: Date = this.now()): PlaceGeorefBuild {
    if (this.start === 'fix' && !this.changed()) return { ok: false, reasons: [UNSET_START_TEXT] }
    const d = this.draft
    const spot = this.sameSpot()
    // Numbers that are still the saved record's keep what it was made from (`carriedFrom`, ./georeference-form.ts).
    const carried = spot && d.bearingDeg === spot.bearingDeg ? spot : null
    const source = carried ? carried.source : d.source
    const floor = ACCURACY_FLOORS[source]
    const reasons: string[] = []
    if (d.accuracyM < floor.originM) reasons.push(`Location accuracy cannot be better than ${floor.originM} m for a location from ${fromWords(source)}.`)
    if (d.bearingAccuracyDeg < floor.bearingDeg) reasons.push(`Heading accuracy cannot be better than ${floor.bearingDeg} degrees for a heading from ${fromWords(source)}.`)
    if (reasons.length > 0) return { ok: false, reasons }
    const height = spot ? georeferenceHeight(spot) : null
    const estimate = this.start === 'estimate' ? this.estimate : null
    const frame = this.place.spatialFrame as { frameId?: unknown } | undefined
    const record = buildGeoreference({
      lat: d.lat,
      lng: d.lng,
      altitudeM: height?.datum === 'ellipsoid' ? height.heightM : null,
      orthometricHeight: height?.datum === 'orthometric' ? { heightM: height.heightM, geoidModel: height.geoidModel } : null,
      originAccuracyM: d.accuracyM,
      bearingDeg: d.bearingDeg,
      bearingAccuracyDeg: d.bearingAccuracyDeg,
      source,
      ...(carried?.declination
        ? { declination: carried.declination }
        : source === 'gps-compass' && estimate?.declination ? { declination: estimate.declination } : {}),
      ...(carried?.seed
        ? { seed: carried.seed }
        : estimate?.bearing
          ? {
            seed: {
              scans: estimate.bearing.scans,
              spreadDeg: Number(estimate.bearing.spreadDeg.toFixed(2)),
              lowConfidence: estimate.bearing.lowConfidence,
              fromSeed: source === 'gps-compass',
            },
          }
          : {}),
      anchorRef: typeof frame?.frameId === 'string' ? frame.frameId : null,
      now,
      confirmed,
    })
    // The location the Place holds, saved again: sent as it is, so the server says it is already saved.
    const check = validateGeoreference(heldGeoreferenceAgain(record, this.place.georeference, now.getTime()) ?? record, { now: now.getTime() })
    return check.ok ? { ok: true, georeference: check.georeference } : { ok: false, reasons: check.errors }
  }

  /** What is wrong with saving the draft now, in plain words; none when it can be saved. */
  problems(): string[] {
    const built = this.buildRecord(false)
    return built.ok ? [] : built.reasons
  }

  /**
   * Starts again from a Place record the server answered: after a save, a clear, a revert or someone else's save. The history goes,
   * except `keep`: the person's draft that lost to another save, put on the undo stack so that one Undo brings it back.
   */
  adopt(place: PlaceRecord, world: PlaceWorld | null, keep: PlaceGeorefDraft | null = null): boolean {
    const start = startingDraft({ place, world, estimate: this.estimate })
    if (!start.ok) return false
    this.place = place
    this.start = start.start
    this.draft = start.draft
    this.saved = start.draft
    this.past.length = 0
    this.future = []
    this.gestureStart = null
    if (keep && !sameDraft(keep, start.draft)) this.past.push(keep)
    return true
  }

  /**
   * Takes a save's outcome, given the Place copy the client's `adoptGeoreferenceOutcome` has brought up to date: the new start on
   * a save or a conflict, and the words to show either way.
   */
  afterSave(outcome: GeoreferenceSaveOutcome, confirmed: boolean, place: PlaceRecord, world: PlaceWorld | null): { tone: 'ok' | 'warn' | 'error'; text: string } {
    switch (outcome.status) {
      case 'saved':
        this.adopt(place, world)
        return { tone: 'ok', text: outcome.unchanged ? ALREADY_SAVED_MESSAGE : confirmed ? CONFIRMED_MESSAGE : SAVED_APPROXIMATE_MESSAGE }
      case 'conflict': {
        const mine = this.draft
        this.adopt(place, world, mine)
        return {
          tone: 'warn',
          text: this.canUndo()
            ? 'Someone else changed this Place\'s location first. Theirs is shown: Undo brings yours back, to save over it.'
            : 'Someone else changed this Place\'s location first, to where you put it. It is shown.',
        }
      }
      case 'invalid':
        return { tone: 'error', text: `The server did not accept this location. ${outcome.reasons.join(' ')}` }
      case 'failed':
        return { tone: 'error', text: outcome.reason }
    }
  }
}

/** How a field shows its number: 7 decimals of a degree is about a centimetre. */
export function formatPlaceField(field: PlaceGeorefField, draft: PlaceGeorefDraft): string {
  switch (field) {
    case 'lat': return draft.lat.toFixed(7)
    case 'lng': return draft.lng.toFixed(7)
    case 'bearing': return draft.bearingDeg.toFixed(1)
    case 'accuracy': return draft.accuracyM.toFixed(2)
    case 'bearingAccuracy': return draft.bearingAccuracyDeg.toFixed(1)
  }
}
