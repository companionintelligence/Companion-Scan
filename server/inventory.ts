/**
 * A Place's physical inventory, for `GET /worlds/:slug/inventory` (wave 25, ticket 0005): one row per thing, with the
 * name and category a person set in the editor (else the scan's), where it is, which scans saw it, and the photos that
 * show it. JSON for Companion Memory and the Agent MCP, CSV for a person.
 *
 * It reads only what the editor's Items list reads, and stores nothing (ADR 0001):
 *
 * - **Rows.** Once thing correspondence has run, a row per Thing, and one per object no Thing holds a sighting of: one a
 *   person added, and what a scan saw that matching has not met (a scan added since the job last ran, a scan outside
 *   the Place frame, which takes no part in matching, and an object whose position the capture only guessed). Those
 *   rows have no `thingId`. Before the job has run, a row per object of every scan. A scan's objects are its sidecar's
 *   detections, under the editor's ids (`thingLikesForScan` in ./thing_match.ts), and the objects people added
 *   (`userObjectsForScan`). The editor's Items list (inventoryItems in src/viewer/viewer.ts) is the rule this started
 *   from, and lists only the Things and the objects people added once the job has run: it is a reader of its own.
 * - **Edits.** What a person did is read by `resolveEdits` (src/shared/thing_tags.ts), as every reader of the patch log
 *   reads it: a Thing takes the object edits of all its sightings, oldest scan first, then its own, a hidden or deleted
 *   object (`visible: false`) is left out, and so is a Thing whose every sighting is.
 * - **Category.** Companion Memory's spelling (`thingCategoryFor`, src/shared/thing-categories.ts): a person's, else the
 *   scan's, else one suggested from the name, and the row says which.
 * - **Photos.** The keyframes that see the thing (`framesSeeing`, src/shared/frame-projection.ts), best view first.
 *
 * Positions are in the Place frame (each scan's `localToWorld`): where a person put the thing, else where the scan
 * recorded it, and a moved row says `moved`. A move saved before the editor recorded where it put an object says only
 * that it moved. An object whose position the capture only guessed (placement 'fallback': nothing was hit, so it was put a
 * set distance along the camera's ray) is a row with no position until a person moves it, and thing matching files no
 * Thing from it (`withoutGuessedSightings` in ./thing_match.ts).
 *
 * The route (server/main.ts) and the Agent MCP's object tools (placeObjects in ./agent_mcp/place_facts.ts) both build
 * their rows here; the MCP passes the Things it matched in memory when the world has none stored (`byThing`).
 *
 * Node-API-free, so a test can import it: server/main.ts reads the files.
 */
import { framesSeeing } from '../src/shared/frame-projection.ts'
import { thingCategoryFor, type ThingCategory } from '../src/shared/thing-categories.ts'
import {
  buildThingObservationIndex,
  latestSighting,
  objectKey,
  patchesForScan,
  resolveEdits,
  userObjectsForScan,
  type ResolvedEdits,
  type ResolvedThing,
  type ResolvedThingTag,
} from '../src/shared/thing_tags.ts'
import { identityMatrix, transformPoint } from '../src/world/geo.ts'
import type {
  EditPatch, FrameObservation, ObjectFactKey, ObjectFacts, ObjectFactSources, ObjectOrigin, ScanManifest, ScanPlacementSource, Thing,
  ThingObservation, Vec3,
} from '../src/world/types.ts'
import { isGuessedPlacement, normalizeThingLabel, thingLikesForScan } from './thing_match.ts'
import type { SidecarDetection } from './world/sidecar_detections.ts'

export const INVENTORY_SCHEMA_VERSION = 1

/** The photos a row lists by default. */
export const INVENTORY_PHOTOS_PER_ROW = 3

/** One scan as the inventory reads it: its manifest, its sidecar's detections and its keyframes. */
export interface InventoryScan {
  scan: Pick<ScanManifest, 'scanId' | 'filename' | 'sessionId' | 'capturedAt' | 'localToWorld' | 'placementSource'>
  detections: readonly SidecarDetection[]
  frames: readonly FrameObservation[]
}

/** The world records the rows come from. */
export interface InventoryWorld {
  projectId?: string | null
  things?: Thing[]
  thingObservations?: ThingObservation[]
  editPatches?: EditPatch[]
}

/** A keyframe that shows a row's thing, and where in it. */
export interface InventoryPhoto {
  frameId: string
  scanId: string
  /** The keyframe JPEG, as the frames route names it (`GET /sessions/:id/keyframes/:file`). */
  url: string
  /** The thing's pixel in the photo, from its top-left corner. */
  u: number
  v: number
  width: number
  height: number
  /** How far in front of the camera the thing was, metres. */
  depthM: number
}

export type InventoryCategorySource = 'person' | 'scan' | 'suggested'

export interface InventoryRow {
  /** The id the editor's patches name: a Thing's id, `<scanId>:<node>:lod`, or `<scanId>:user-<id>`. */
  id: string
  thingId: string | null
  /** The name a person sees: theirs, else the scan's. */
  label: string
  labelSource: 'person' | 'scan'
  /** The scan's own name for it, when a person renamed it. */
  aiLabel: string | null
  /**
   * What kind of thing it is, as thing matching files it (normalizeThingLabel of the scan's label: "couch" is a sofa). A
   * person's rename does not change it, so "Gran's chair" still seats one.
   */
  kind: string
  /** One of Companion Memory's ThingType values, or null. */
  category: ThingCategory | null
  categorySource: InventoryCategorySource | null
  /** The category text as it is stored, when it is not exactly Memory's spelling (`electronics`, `lighting`). */
  categoryAsWritten?: string
  /** The editor's semantic tag (EditPatch.category). */
  tag: string | null
  notes: string | null
  description: string | null
  /** The description a person wrote, in the editor or on the phone. Absent for none and for the vision model's. */
  said?: string
  origin: ObjectOrigin
  /** The scan the row's position and fields come from. */
  scanId: string
  /** Every scan that saw it. */
  scanIds: string[]
  /** In the Place frame, metres, to the millimetre. Null for an object the capture could only guess the position of. */
  position: Vec3 | null
  /** How the scan was placed in the Place (its calibration, GPS and compass, or the default grid). */
  placement: ScanPlacementSource | null
  /** A person moved it: `position` is where they put it, or where the scan did when the move did not record that. */
  moved: boolean
  confidence: number | null
  /** How many sightings this row stands for (a Thing's observations that are still shown), at least 1. */
  sightings: number
  /** Its facts (colours, materials, sizes, the vision model's name): the scan's, with any a person set over them. */
  facts: ObjectFacts | null
  /** Where each of `facts` came from: the scan's sources, and `user` for one a person set. */
  factSources: ObjectFactSources | null
  photos: InventoryPhoto[]
}

/** One object of one scan, before the patch log. */
interface ScanObject {
  targetId: string
  scanId: string
  label: string
  aiLabel?: string
  facts?: ObjectFacts
  factSources?: ObjectFactSources
  description?: string
  /** A person typed `description` on the phone. */
  described?: boolean
  confidence: number | null
  origin: ObjectOrigin
  /** Placed by a person (origin 'user', placement 'manual'): in the editor, or as a tag in the scanner. */
  manual: boolean
  /** The capture only guessed where it stands (`isGuessedPlacement`): `placePos` is a bearing, not a place. */
  guessed: boolean
  /** In the scan's own frame: the frame its keyframes are in. */
  scanPos: Vec3
  placePos: Vec3
}

/** One scan and its objects, its detections and those added by hand. */
interface ReadScan {
  input: InventoryScan
  objects: Map<string, ScanObject>
}

const round = (value: number): number => Math.round(value * 1000) / 1000
const roundVec = (v: Vec3): Vec3 => ({ x: round(v.x), y: round(v.y), z: round(v.z) })

function readScan(input: InventoryScan, world: InventoryWorld): ReadScan {
  const { scan } = input
  const matrix = scan.localToWorld && scan.localToWorld.length === 16 ? scan.localToWorld : identityMatrix()
  const objects = new Map<string, ScanObject>()
  const likes = thingLikesForScan({ ...scan, capturedAt: scan.capturedAt ?? null }, input.detections)
  input.detections.forEach((detection, index) => {
    const like = likes[index]!
    objects.set(like.targetId, {
      targetId: like.targetId,
      scanId: scan.scanId,
      label: detection.label,
      ...(detection.aiLabel ? { aiLabel: detection.aiLabel } : {}),
      ...(detection.facts ? { facts: detection.facts } : {}),
      ...(detection.factSources ? { factSources: detection.factSources } : {}),
      ...(detection.description ? { description: detection.description, described: detection.descriptionSource === 'user' } : {}),
      confidence: detection.confidence,
      origin: detection.origin ?? 'vision',
      manual: detection.origin === 'user' && detection.placement === 'manual',
      guessed: isGuessedPlacement(detection.placement),
      scanPos: detection.worldPos,
      placePos: like.worldPos,
    })
  })
  for (const added of userObjectsForScan(patchesForScan(world.editPatches ?? [], scan), scan.scanId)) {
    if (objects.has(added.targetId)) continue
    objects.set(added.targetId, {
      targetId: added.targetId,
      scanId: scan.scanId,
      label: added.label,
      confidence: null,
      origin: 'user',
      manual: true,
      guessed: false,
      scanPos: added.position,
      placePos: transformPoint(matrix, added.position),
    })
  }
  return { input, objects }
}

/**
 * Memory's category for a row, and which record gave it: a person's, else the scan's, else one suggested from the first
 * name that has one (the person's name, then the scan's: "Gran's chair" and "chair" both suggest Furniture).
 */
function categoryOf(
  person: unknown,
  scan: unknown,
  names: readonly string[],
): Pick<InventoryRow, 'category' | 'categorySource' | 'categoryAsWritten'> {
  for (const [text, source] of [[person, 'person'], [scan, 'scan']] as const) {
    if (typeof text !== 'string' || !text.trim()) continue
    const category = thingCategoryFor(text)
    const written = text.trim()
    return { category, categorySource: source, ...(category !== written ? { categoryAsWritten: written } : {}) }
  }
  const suggested = names.map((name) => thingCategoryFor(name)).find((category) => category !== null) ?? null
  return suggested ? { category: suggested, categorySource: 'suggested' } : { category: null, categorySource: null }
}

/** The best `limit` photos of a thing across the scans that saw it (each sighting a scan object). */
function photosOf(sightings: ReadonlyArray<{ read: ReadScan; object: ScanObject }>, limit: number): InventoryPhoto[] {
  const all = sightings.flatMap(({ read, object }) => framesSeeing(read.input.frames, object.scanPos, { limit }))
  all.sort((a, b) => a.score - b.score)
  return all.slice(0, limit).map(({ frame, pixel }) => ({
    frameId: frame.frameId,
    scanId: frame.scanId,
    url: frame.rgbUrl,
    u: Math.round(pixel.u),
    v: Math.round(pixel.v),
    width: frame.intrinsics.width,
    height: frame.intrinsics.height,
    depthM: round(pixel.depthM),
  }))
}

/** The scan's facts with a person's over them; null when there are none. */
function resolvedFacts(scan: ObjectFacts | undefined, person: ObjectFacts | undefined): ObjectFacts | null {
  const facts: ObjectFacts = { ...scan, ...person }
  return Object.keys(facts).length > 0 ? facts : null
}

/**
 * The sources of resolvedFacts' facts: the scan's, with `user` for each fact a person set, or `vision` for one they kept
 * from the vision model (`kept`, ResolvedThingTag.factSources).
 */
function resolvedFactSources(scan: ObjectFactSources | undefined, person: ObjectFacts | undefined, kept?: ObjectFactSources): ObjectFactSources | null {
  const sources: ObjectFactSources = { ...scan }
  for (const key of Object.keys(person ?? {}) as ObjectFactKey[]) sources[key] = kept?.[key] ?? 'user'
  return Object.keys(sources).length > 0 ? sources : null
}

/**
 * The category a person set and the scan's, as categoryOf takes them. One a person kept from the vision model (Fill with
 * AI's Keep them, `tag.factSources`) is the model's, as the scan's own is, so the row does not call it the person's.
 */
function taggedCategory(tag: ResolvedThingTag, scan: string | undefined): { person: string | undefined; scan: string | undefined } {
  return tag.factSources?.category === 'vision' ? { person: undefined, scan: tag.facts?.category } : { person: tag.facts?.category, scan }
}

/** What a person wrote of it: in the editor, else on the phone in its latest scan that has any. */
function saidOf(tag: ResolvedThingTag, objects: ReadonlyArray<ScanObject | undefined>): { said?: string } {
  const said = tag.description ? (tag.descriptionSource === 'vision' ? '' : tag.description)
    : objects.findLast((object) => object?.described)?.description
  return said ? { said } : {}
}

/** A row for one object of one scan, with what a person set on it. */
function objectRow(read: ReadScan, object: ScanObject, edits: ResolvedEdits, photoLimit: number): InventoryRow {
  const edit = edits.objects.get(objectKey(object.scanId, object.targetId))
  const tag: ResolvedThingTag = edit?.tag ?? {}
  const label = tag.label ?? object.label
  // A guess is no position (a capture that hit nothing puts an object 2 m along its ray, at the camera's height), and
  // where a person put the object is one.
  const position = edit?.position ?? (object.guessed ? null : object.placePos)
  const category = taggedCategory(tag, object.facts?.category)
  return {
    id: object.targetId,
    thingId: null,
    label,
    labelSource: tag.label ? 'person' : 'scan',
    aiLabel: tag.label && tag.label !== object.label ? object.label : object.aiLabel ?? null,
    kind: normalizeThingLabel(object.aiLabel || object.label) || object.label,
    ...categoryOf(category.person, category.scan, [label, object.label]),
    tag: tag.category ?? null,
    notes: tag.notes ?? null,
    description: tag.description ?? object.description ?? null,
    ...saidOf(tag, [object]),
    origin: object.origin,
    scanId: object.scanId,
    scanIds: [object.scanId],
    position: position ? roundVec(position) : null,
    placement: read.input.scan.placementSource ?? null,
    moved: edit?.moved ?? false,
    confidence: object.confidence,
    sightings: 1,
    facts: resolvedFacts(object.facts, tag.facts),
    factSources: resolvedFactSources(object.factSources, tag.facts, tag.factSources),
    photos: photosOf([{ read, object }], photoLimit),
  }
}

/**
 * A row for one Thing: what a person set on any of its sightings and on it, and the rest from its latest sighting that
 * still shows, as the editor's Things rows are.
 */
function thingRow(resolved: ResolvedThing, reads: Map<string, ReadScan>, photoLimit: number): InventoryRow {
  const { thing, sightings: seen, tag } = resolved
  const latest = latestSighting(seen) ?? null
  const read = latest ? reads.get(latest.scanId) : undefined
  const object = latest ? read?.objects.get(latest.targetId) : undefined
  const label = tag.label ?? thing.canonicalLabel
  const sightings = seen.flatMap((observation) => {
    const at = reads.get(observation.scanId)
    const scanObject = at?.objects.get(observation.targetId)
    return at && scanObject ? [{ read: at, object: scanObject }] : []
  })
  const confidences = seen.map((observation) => observation.confidence).filter((value): value is number => typeof value === 'number')
  const position = resolved.position ?? thing.position
  const category = taggedCategory(tag, thing.facts?.category ?? object?.facts?.category)
  return {
    id: thing.thingId,
    thingId: thing.thingId,
    label,
    labelSource: tag.label ? 'person' : 'scan',
    aiLabel: tag.label && tag.label !== (latest?.label ?? thing.canonicalLabel) ? latest?.label ?? thing.canonicalLabel : null,
    kind: thing.canonicalLabel,
    ...categoryOf(category.person, category.scan, [label, thing.canonicalLabel]),
    tag: tag.category ?? null,
    notes: tag.notes ?? null,
    description: tag.description ?? thing.description ?? null,
    ...saidOf(tag, [...seen].sort((a, b) => (a.observedAt ?? '').localeCompare(b.observedAt ?? '')).map((one) => reads.get(one.scanId)?.objects.get(one.targetId))),
    origin: thing.origin === 'user' ? 'user' : object?.origin ?? 'vision',
    scanId: latest?.scanId ?? thing.lastSeenScanId,
    scanIds: [...new Set(seen.map((observation) => observation.scanId))],
    position: position ? roundVec(position) : null,
    placement: read?.input.scan.placementSource ?? null,
    moved: resolved.moved,
    confidence: confidences.length > 0 ? Math.max(...confidences) : null,
    sightings: Math.max(1, seen.length),
    facts: resolvedFacts(thing.facts ?? object?.facts, tag.facts),
    factSources: resolvedFactSources(thing.facts ? thing.factSources : object?.factSources, tag.facts, tag.factSources),
    photos: photosOf(sightings, photoLimit),
  }
}

/** Rows sort by category (none last), then name, then scan, so a printed list reads by kind of thing. */
function compareRows(a: InventoryRow, b: InventoryRow): number {
  if ((a.category === null) !== (b.category === null)) return a.category === null ? 1 : -1
  return (a.category ?? '').localeCompare(b.category ?? '')
    || a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })
    || a.scanId.localeCompare(b.scanId)
    || a.id.localeCompare(b.id)
}

/**
 * The inventory of a world: its rows, sorted. `byThing` makes the rows the Things' even when there are none: a caller
 * that matched the scans in memory (the Agent MCP) passes what it matched, and an empty match is no objects, not a row per
 * sighting. It also leaves out the objects no Thing holds (apart from those a person placed), which that caller
 * reports in its own words.
 */
export function buildInventory(
  world: InventoryWorld,
  scans: readonly InventoryScan[],
  options: { photosPerRow?: number; byThing?: boolean } = {},
): InventoryRow[] {
  const photoLimit = Math.max(0, Math.floor(options.photosPerRow ?? INVENTORY_PHOTOS_PER_ROW))
  const inWorld = new Set(scans.map(({ scan }) => scan.scanId))
  const observations = (world.thingObservations ?? []).filter((observation) => inWorld.has(observation.scanId))
  const observationIndex = buildThingObservationIndex(observations)
  const edits = resolveEdits(world, scans.map(({ scan }) => scan))
  const reads = new Map(scans.map((input) => [input.scan.scanId, readScan(input, world)]))
  const visibleObjects = (only: (object: ScanObject) => boolean) =>
    [...reads.values()].flatMap((read) => [...read.objects.values()]
      .filter((object) => !edits.objects.get(objectKey(object.scanId, object.targetId))?.hidden && only(object))
      .map((object) => objectRow(read, object, edits, photoLimit)))

  const things = world.things ?? []
  if (things.length === 0 && !options.byThing) return visibleObjects(() => true).sort(compareRows)

  const claimed = new Set(observations.map((observation) => objectKey(observation.scanId, observation.targetId)))
  const rows: InventoryRow[] = []
  for (const thing of things) {
    if (thing.projectId && world.projectId && thing.projectId !== world.projectId) continue
    const resolved = edits.things.get(thing.thingId)!
    // A sighting a person hid or deleted no longer counts; a Thing whose every sighting is gone is gone.
    if (resolved.gone) continue
    // A Thing no scan of this world still sees is gone from it, unless a person made it.
    if ((observationIndex.get(thing.thingId) ?? []).length === 0 && thing.origin !== 'user') continue
    rows.push(thingRow(resolved, reads, photoLimit))
  }
  // An object no Thing holds a sighting of is a row of its own. One placed by hand always is (the editor's Items list, isUserObject).
  // What a scan saw that matching has not met is too, unless the caller counts Things (`byThing`: the Agent MCP matched the
  // scans itself, and says what it left out): a scan added since the job last ran, a scan outside the Place frame, and an
  // object whose position the capture only guessed. A Place with Things must not hide them: their scans' objects were all
  // listed until the first Thing was made.
  rows.push(...visibleObjects((object) =>
    !claimed.has(objectKey(object.scanId, object.targetId)) && (object.manual || !options.byThing)))
  return rows.sort(compareRows)
}

// ─── CSV ────────────────────────────────────────────────────────────────────

const CSV_COLUMNS = [
  'label', 'category', 'category_source', 'tag', 'notes', 'description', 'scan_id', 'x', 'y', 'z', 'placement',
  'photo_url', 'photo_u', 'photo_v', 'confidence', 'id',
] as const

/**
 * One CSV field (RFC 4180). Text a scan or a person wrote that a spreadsheet would read as a formula (`=`, `+`, `-`,
 * `@`, a tab or a return first) is opened with an apostrophe, so it stays text. Numbers are written as numbers.
 */
function csvField(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/**
 * The rows as a spreadsheet: one line per row, its best photo only. UTF-8 with a byte-order mark, so a spreadsheet
 * opens accented names correctly, and CRLF line ends. `photoBase`, when given, makes each photo URL absolute.
 */
export function inventoryCsv(rows: readonly InventoryRow[], photoBase = ''): string {
  const lines = [CSV_COLUMNS.join(',')]
  for (const row of rows) {
    const photo = row.photos[0]
    lines.push([
      row.label, row.category ?? row.categoryAsWritten ?? null, row.categorySource, row.tag, row.notes, row.description,
      row.scanId, row.position?.x ?? null, row.position?.y ?? null, row.position?.z ?? null, row.placement,
      photo ? `${photoBase}${photo.url}` : null, photo?.u ?? null, photo?.v ?? null, row.confidence, row.id,
    ].map(csvField).join(','))
  }
  return `﻿${lines.join('\r\n')}\r\n`
}
