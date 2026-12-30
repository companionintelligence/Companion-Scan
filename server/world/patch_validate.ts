/**
 * What the Scan server will take as a placement, and what it does with one it will not.
 *
 * Two routes carry a placement matrix and neither checked it. `POST /worlds/:slug/patches` stored any
 * `transform.matrix` and `applyPatchToWorld` copied it onto the scan, so a NaN made a scan vanish and a
 * skewed matrix smeared it. `POST /upload-scan` wrote the phone's metadata to disk unread, and
 * `matrixFromMeta` accepted any sixteen finite numbers as the scan's calibrated placement.
 *
 * The rules differ by route because the callers do:
 *
 *   - A patch comes from the editor, in a browser that is looking at the answer. A bad matrix is
 *     refused with a 400 and a message the person can read.
 *   - An upload comes from a phone that may be offline. public/sw.js queues the body and, on replay,
 *     deletes it on any 4xx other than 401, 403, 408 and 429 (and says "could not be saved"), so a
 *     4xx here would lose a scan the person was told is safe. The upload is never refused for its
 *     transform: the transform is set aside, the scan is stored and placed by GPS or the grid like
 *     any uncalibrated scan, and the sidecar and manifest say why.
 *
 * This is its own module for the reason server/calibration_fields.ts is: server/main.ts cannot be
 * imported by a test without starting the server. Node-API-free (ADR 0002); the rules themselves live in
 * src/world/scan-placement.ts so the editor applies the same ones before it asks.
 */
import { xrSyncStatus } from './xr_sync.ts'
import { stalePhoneSync } from './phone_sync.ts'
import { cleanFactsPatch, OBJECT_FACT_KEYS } from '../../src/shared/object-facts.ts'
import { cleanTagFieldsPatch, type TagFieldsPatch } from '../../src/shared/tag-fields.ts'
import {
  MAX_CATEGORY_CHARS,
  MAX_DESCRIPTION_CHARS as SHARED_MAX_DESCRIPTION_CHARS,
  MAX_LABEL_CHARS,
  MAX_NOTES_CHARS,
  textLimitProblem,
} from '../../src/shared/tag-limits.ts'
import { checkPlacementMatrix, checkTransformMatrix } from '../../src/world/scan-placement.ts'
import type { EditPatch, EditPatchCreate, ObjectFactKey, ObjectFactSources, ObjectFactsPatch, ScanManifest, TransformPatch } from '../../src/world/types.ts'

export { checkPlacementMatrix, checkTransformMatrix }

/**
 * A request the world cannot honour, thrown from inside an `updateWorld` mutator so the world is
 * not written (ADR 0004: a throwing mutator saves nothing). The route turns it into its status.
 */
export class PlacementRefused extends Error {
  readonly status: 404 | 409

  constructor(status: 404 | 409, message: string) {
    super(message)
    this.name = 'PlacementRefused'
    this.status = status
  }
}

/** The sub-objects of an EditPatch transform and the numbers each one must hold. */
const TRANSFORM_PARTS = [
  ['position', ['x', 'y', 'z']],
  ['rotation', ['x', 'y', 'z', 'w']],
  ['scale', ['x', 'y', 'z']],
  ['scanPosition', ['x', 'y', 'z']],
] as const

/**
 * Why a patch body's `transform` may not be stored, or null when it may. A whole scan's matrix must be a
 * valid placement (checkPlacementMatrix); any other target's must be a sound matrix and may be
 * resized along one axis (checkTransformMatrix). Position, rotation, scale and scanPosition, where present,
 * must be real numbers: JSON has no NaN, so one that was NaN arrives as null and is caught here too.
 *
 * A patch with no `transform` (a label, a note, a visibility change) has nothing to check.
 */
export function patchTransformProblem(scope: EditPatch['scope'], transform: unknown): string | null {
  if (transform === undefined || transform === null) return null
  if (typeof transform !== 'object' || Array.isArray(transform)) return 'The transform must be an object.'
  const parts = transform as Record<string, unknown>
  if (parts['matrix'] !== undefined) {
    const check = scope === 'scan' ? checkPlacementMatrix(parts['matrix']) : checkTransformMatrix(parts['matrix'])
    if (!check.ok) return check.message
  }
  for (const [key, names] of TRANSFORM_PARTS) {
    const part = parts[key]
    if (part === undefined) continue
    const values = part && typeof part === 'object' ? part as Record<string, unknown> : null
    if (!values || !names.every((name) => typeof values[name] === 'number' && Number.isFinite(values[name]))) {
      return `The ${key} must be ${names.length} real numbers.`
    }
  }
  return null
}

/**
 * Why a patch body may not be stored, or null when it may: its transform is not sound ({@link patchTransformProblem}), or it
 * is not a scan patch and still moves what the editor will resolve to a whole scan ({@link namesAScanRoot}), which would
 * place the scan round the check a scan's own patch gets.
 */
export function patchProblem(
  patch: { scope: EditPatch['scope']; targetId: string; transform: unknown },
  scans: ReadonlyArray<Pick<ScanManifest, 'scanId' | 'filename' | 'name'>>,
): string | null {
  const problem = patchTransformProblem(patch.scope, patch.transform)
  if (problem) return problem
  const matrix = patch.transform && typeof patch.transform === 'object' ? (patch.transform as { matrix?: unknown }).matrix : undefined
  if (patch.scope !== 'scan' && matrix !== undefined && namesAScanRoot(scans, patch.targetId)) {
    return 'A whole scan is moved with a scan patch, not an object patch.'
  }
  return null
}

/** Longest description a person may give an object, in characters (src/shared/tag-limits.ts). */
export const MAX_DESCRIPTION_CHARS = SHARED_MAX_DESCRIPTION_CHARS

/** Where a person may say a hand-made object was placed from (EditPatchCreate.placedFrom). */
const PLACED_FROM: ReadonlySet<string> = new Set(['editor-3d', 'editor-map', 'scanner', 'editor-photo'])

/** The id part of a hand-made object's targetId (`<scanId>:user-<id>`): letters, digits, `_` and `-`, at most 64. */
const USER_OBJECT_ID = /^[A-Za-z0-9_-]{1,64}$/

/** The fields of a patch body that say what an object is, once checked (see patchFieldsProblem). */
export interface CleanPatchFields {
  category?: string | null
  notes?: string | null
  description?: string | null
  descriptionSource?: 'vision'
  facts?: ObjectFactsPatch
  factSources?: ObjectFactSources
  fields?: TagFieldsPatch
  create?: EditPatchCreate
}

/** A non-empty text, null for an explicit null (a clear), undefined for anything else: '' and a missing key leave the value as it is. */
function textOrClear(value: unknown): string | null | undefined {
  if (value === null) return null
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/**
 * The fields of a POST /worlds/:slug/patches body that say what an object is: `category`, `notes`, `description`,
 * `facts`, `fields` and `create`, checked, or the problem the route answers 400 with.
 *
 *   - `label`, `category` and `notes` of a tag (scope 'object' or 'thing'): at most MAX_LABEL_CHARS, MAX_CATEGORY_CHARS
 *     and MAX_NOTES_CHARS once trimmed (src/shared/tag-limits.ts). Another scope's label is no tag's: a layer's is the
 *     name of the file it shows (keepSplatInPlace in src/viewer/viewer.ts), as long as that is. The route reads the label.
 *   - `category` and `notes`: text sets it, `null` clears it (as `label` always could), '' or a missing key leaves it.
 *   - `description`: text of at most MAX_DESCRIPTION_CHARS (trimmed), or `null`, which clears it back to the vision
 *     model's. '' leaves it as it is, as for the other texts.
 *   - `facts`: cleanFactsPatch (src/shared/object-facts.ts), the check the editor runs before it sends: a value sets a
 *     fact, `null` clears it, an unknown key is dropped, a bad value is the problem.
 *   - `factSources` and `descriptionSource`: 'vision' for a value of the vision model's a person kept (Fill with AI's
 *     Keep them), so it keeps its AI source. Only 'vision' is taken, only for a fact `facts` sets to a value and a
 *     `description` that is text. A person's own value needs no source: it is 'user'.
 *   - `fields`: cleanTagFieldsPatch (src/shared/tag-fields.ts): a field sets a key of the person's own, `null` removes it.
 *   - `create`: `{kind: 'object', origin: 'user', placedFrom?}` adds an object by hand. It needs `transform.position`
 *     and a non-empty `label`, and is a scope 'object' or 'thing' patch. For scope 'object' the new object is in a scan
 *     of this world, `scanId`, and `targetId` is `<scanId>:user-<id>`; for scope 'thing' `targetId` must not name a
 *     Thing the world already has.
 */
export function patchFieldsProblem(
  body: Record<string, unknown>,
  context: {
    scope: EditPatch['scope']
    targetId: string
    scans: ReadonlyArray<Pick<ScanManifest, 'scanId'>>
    thingIds?: ReadonlySet<string>
  },
): { ok: true; fields: CleanPatchFields } | { ok: false; problem: string } {
  // The lengths every client holds a tag's texts to (TAM-11, src/shared/tag-limits.ts): a longer one is refused, not cut,
  // so a person is told rather than finding their text shortened. A tag's only: see above.
  const tag = context.scope === 'object' || context.scope === 'thing'
  const tooLong = !tag ? null : (textLimitProblem('label', body['label'], MAX_LABEL_CHARS) ??
    textLimitProblem('category', body['category'], MAX_CATEGORY_CHARS) ??
    textLimitProblem('notes', body['notes'], MAX_NOTES_CHARS))
  if (tooLong) return { ok: false, problem: tooLong }

  const fields: CleanPatchFields = {}
  const category = textOrClear(body['category'])
  if (category !== undefined) fields.category = category
  const notes = textOrClear(body['notes'])
  if (notes !== undefined) fields.notes = notes

  const description = body['description']
  if (description === null) {
    fields.description = null
  } else if (description !== undefined) {
    if (typeof description !== 'string') return { ok: false, problem: 'description must be text, or null to clear it' }
    const trimmed = description.trim()
    if (trimmed.length > MAX_DESCRIPTION_CHARS) {
      return { ok: false, problem: `description must be at most ${MAX_DESCRIPTION_CHARS} characters` }
    }
    if (trimmed) fields.description = trimmed
  }

  const facts = cleanFactsPatch(body['facts'])
  if (facts.problem) return { ok: false, problem: facts.problem }
  if (facts.patch) fields.facts = facts.patch

  const sources = body['factSources']
  if (sources !== undefined) {
    if (!sources || typeof sources !== 'object' || Array.isArray(sources)) return { ok: false, problem: 'factSources must be an object' }
    const kept: ObjectFactSources = {}
    for (const [key, source] of Object.entries(sources)) {
      const value = (OBJECT_FACT_KEYS as readonly string[]).includes(key) ? fields.facts?.[key as ObjectFactKey] : undefined
      const set = value !== undefined && value !== null
      if (source !== 'vision' || !set) return { ok: false, problem: 'factSources may only mark a fact this patch sets as "vision"' }
      kept[key as ObjectFactKey] = 'vision'
    }
    if (Object.keys(kept).length > 0) fields.factSources = kept
  }
  const descriptionSource = body['descriptionSource']
  if (descriptionSource !== undefined) {
    if (descriptionSource !== 'vision' || typeof fields.description !== 'string') {
      return { ok: false, problem: 'descriptionSource may only mark a description this patch sets as "vision"' }
    }
    fields.descriptionSource = 'vision'
  }

  const own = cleanTagFieldsPatch(body['fields'])
  if (!own.ok) return { ok: false, problem: own.problem }
  if (own.patch) fields.fields = own.patch

  const create = body['create']
  if (create !== undefined && create !== null) {
    if (typeof create !== 'object' || Array.isArray(create)) return { ok: false, problem: 'create must be an object' }
    const asked = create as Record<string, unknown>
    if (asked['kind'] !== 'object' || asked['origin'] !== 'user') {
      return { ok: false, problem: 'create must be {kind: "object", origin: "user"}' }
    }
    const placedFrom = asked['placedFrom']
    if (placedFrom !== undefined && (typeof placedFrom !== 'string' || !PLACED_FROM.has(placedFrom))) {
      return { ok: false, problem: `create.placedFrom must be one of ${[...PLACED_FROM].join(', ')}` }
    }
    if (context.scope !== 'object' && context.scope !== 'thing') {
      return { ok: false, problem: 'An object is added with a scope object or thing patch' }
    }
    const label = body['label']
    if (typeof label !== 'string' || label.trim() === '') return { ok: false, problem: 'An object added by hand needs a label' }
    const transform = body['transform']
    const position = transform && typeof transform === 'object' ? (transform as Record<string, unknown>)['position'] : undefined
    if (!position || typeof position !== 'object') {
      return { ok: false, problem: 'An object added by hand needs transform.position, where it is' }
    }
    if (context.scope === 'object') {
      const scanId = body['scanId']
      if (typeof scanId !== 'string' || !context.scans.some((scan) => scan.scanId === scanId)) {
        return { ok: false, problem: 'An object added by hand needs the scanId of a scan in this world' }
      }
      const prefix = `${scanId}:user-`
      if (!context.targetId.startsWith(prefix) || !USER_OBJECT_ID.test(context.targetId.slice(prefix.length))) {
        return { ok: false, problem: `An object added by hand has the targetId ${prefix}<id>, the id of letters, digits, _ or -` }
      }
    } else if (context.thingIds?.has(context.targetId)) {
      return { ok: false, problem: 'That Thing already exists: a new one needs a targetId of its own' }
    }
    fields.create = { kind: 'object', origin: 'user', ...(typeof placedFrom === 'string' ? { placedFrom: placedFrom as EditPatchCreate['placedFrom'] } : {}) }
  }
  return { ok: true, fields }
}

/** `text` as a JSON object, or null when it is not JSON or is JSON of another kind (a `null`, a list, a number). */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text)
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  } catch {
    return null
  }
}

export type RevertRequest =
  | { ok: true; scanId: string | null; patchId: string | null }
  | { ok: false; message: string }

/**
 * The undo route's request. It has to be a JSON object; `scanId` (which scan to undo) and `patchId` (the move the person
 * saw as the last one, so a stale view cannot undo a different one) are each a non-empty text when they are there.
 * Anything else is refused and not read as "not given": an empty body, half a body or a number where a text belongs would
 * otherwise undo the newest move in the whole world with the stale-view guard switched off. An empty object is still
 * the way to ask for that, on purpose.
 */
export function parseRevertRequest(text: string): RevertRequest {
  const body = parseJsonObject(text)
  if (!body) return { ok: false, message: 'The undo request must be a JSON object.' }
  const ids: Array<string | null> = []
  for (const key of ['scanId', 'patchId'] as const) {
    const value = body[key]
    if (value !== undefined && (typeof value !== 'string' || value.length === 0)) {
      return { ok: false, message: `${key} must be text when it is given.` }
    }
    ids.push(typeof value === 'string' ? value : null)
  }
  return { ok: true, scanId: ids[0]!, patchId: ids[1]! }
}

/**
 * The transform a patch stores: only what an EditPatch transform is made of (a matrix, a position, a rotation, a
 * size, where a move put the object), and in each of those only the numbers it is made of. Call it on a transform that
 * {@link patchTransformProblem} found nothing wrong with. Anything else the request carried is left out, so a patch
 * stays the size of its matrix however much a request sent, and every reader of the world file only ever finds the
 * parts it knows.
 */
export function cleanTransform(transform: unknown): TransformPatch | undefined {
  if (transform === undefined || transform === null || typeof transform !== 'object' || Array.isArray(transform)) return undefined
  const parts = transform as Record<string, unknown>
  const out: TransformPatch = {}
  if (Array.isArray(parts['matrix'])) out.matrix = [...parts['matrix'] as number[]]
  for (const [key, names] of TRANSFORM_PARTS) {
    const part = parts[key]
    if (part === undefined || typeof part !== 'object' || part === null) continue
    const values = part as Record<string, number>
    const copy: Record<string, number> = {}
    for (const name of names) copy[name] = values[name]!
    ;(out as Record<string, unknown>)[key] = copy
  }
  return out
}

/**
 * Whether `targetId` is a name the editor resolves to a whole scan: its id, its filename, or its name, which is what
 * the scan's root node is called. A patch with any other scope that moves a node of that name would be replayed onto
 * the scan root, round the check a scan's own patch gets, so the route refuses it.
 */
export function namesAScanRoot(scans: ReadonlyArray<Pick<ScanManifest, 'scanId' | 'filename' | 'name'>>, targetId: string): boolean {
  return scans.some((scan) => scan.scanId === targetId || scan.filename === targetId || (scan.name !== '' && scan.name === targetId))
}

/** What the sidecar and the manifest say when an upload's transform was set aside. */
export interface SanitisedUpload {
  /** Report only an explicitly supplied native phone mark. Never infer one from a label or a placement. */
  syncPointStatus?: 'saved' | 'rejected'
  /** The text to write as the scan's sidecar: the phone's own text, unless its transform was set aside. */
  metadata: string
  /** Why the transform was set aside, in plain words, or null when it was not. */
  rejected: string | null
}

/** Most characters of one refused value kept in the sidecar, so a hostile upload cannot grow its own sidecar. Adopted, not measured (ADR 0005 rule 5). */
const MAX_KEPT_ORIGINAL_CHARS = 20_000

/**
 * Most characters of upload metadata that are read at all. Real sidecars are a few tens of kilobytes. Parsing is
 * synchronous, and the server has one thread: a parse of metadata as large as an upload may be (the scan itself
 * is capped at 300 MB) would hold every other request until it finished. Adopted, not measured (ADR 0005 rule 5).
 * The same bound, in bytes, keeps server/scan_crops.ts from parsing an uploaded GLB's JSON chunk that is longer.
 */
export const MAX_CHECKED_METADATA_CHARS = 8_000_000

/** `value` as it is, or a note of how long it was when it is too long to keep. */
function kept(value: unknown): unknown {
  const text = JSON.stringify(value ?? null)
  return text.length <= MAX_KEPT_ORIGINAL_CHARS ? value ?? null : { omitted: true, characters: text.length }
}

/** The sidecar of metadata of `characters` that is not kept: it only says the scan's placement was not used. */
function tooLongToCheck(characters: number): SanitisedUpload {
  const message = 'The notes sent with this scan were too long to check, so its saved placement was not used.'
  const only = {
    projectTransform: null,
    calibrationMethod: null,
    calibrationStatus: 'uncalibrated',
    calibration: null,
    projectTransformRejected: { reason: 'too-large', message, original: { omitted: true, characters } },
  }
  return { metadata: JSON.stringify(only, null, 2), rejected: message }
}

/**
 * `meta`, read from `raw`, printed as the sidecar to store. Printed without an indent: an indent grows with the nesting,
 * so a few megabytes of nested lists would print as hundreds, stored on disk and parsed whole by every later read of the
 * scan. Without one the print is at most a few times as long as `raw` (a number may print longer than it was written),
 * and a print longer than {@link MAX_CHECKED_METADATA_CHARS} is not kept either.
 */
function printed(meta: Record<string, unknown>, raw: string, rest: Omit<SanitisedUpload, 'metadata'>): SanitisedUpload {
  const metadata = JSON.stringify(meta)
  return metadata.length > MAX_CHECKED_METADATA_CHARS ? tooLongToCheck(raw.length) : { ...rest, metadata }
}

/**
 * The sidecar to store for an upload's metadata, never an error.
 *
 * Metadata that is not JSON, or has no `projectTransform`, is stored exactly as it arrived, which is what the
 * route did before. So is metadata whose transform passes {@link checkPlacementMatrix}: byte for byte, so every
 * sidecar already on disk and every one a current phone writes is unchanged. JSON that is not an object (a
 * `null`, a number, a list) says nothing about the scan and is stored as `{}`: a `null` kept as it came makes
 * every reader of the sidecar throw, and with it every read of every world.
 *
 * A transform that fails is set aside, not refused. The sidecar keeps the scan's other facts and
 * says: `projectTransform` null (so the placement falls to GPS or the grid), the calibration
 * summary 'uncalibrated' with no method (so the editor draws no anchor ring at a point the
 * placement does not use), and the phone's own calibration record null. The refused values are kept
 * under `projectTransformRejected.original`, with the reason, so a later repair can put them back: the
 * refused transform always, and the calibration record unless it is too long to keep.
 *
 * Metadata too long to read ({@link MAX_CHECKED_METADATA_CHARS}) is not read: the scan is stored with a sidecar that
 * only says its placement was not used, and the phone's own text is not kept. So is metadata that was read but would
 * print longer than that, changed or not: text kept as sent is printed again by the server's later writes.
 *
 * `projectTransformRejected` is the server's key. One the phone sends is removed, so an upload
 * cannot flag itself.
 */
export function sanitiseUploadMetadata(raw: string): SanitisedUpload {
  if (raw.length > MAX_CHECKED_METADATA_CHARS) return tooLongToCheck(raw.length)

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { metadata: raw, rejected: null }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { metadata: '{}', rejected: null }

  const meta = parsed as Record<string, unknown>
  const graph = meta.sceneGraph as Record<string, unknown> | null
  const xr = xrSyncStatus(meta)
  const marked = xr !== undefined || (graph?.source === 'arkit' || graph?.source === 'arcore') && Object.hasOwn(graph, 'syncAnchor')
  const stale = xr === 'rejected' || stalePhoneSync(meta)
  const receipt: Pick<SanitisedUpload, 'syncPointStatus'> = marked ? { syncPointStatus: stale ? 'rejected' : 'saved' } : {}
  if (stale && graph) {
    delete graph.syncAnchor
    if (xr === 'rejected') delete graph.syncTarget
  }
  // Only a server-side replacement can establish a receipt. Ignore client-supplied proofs even on the first upload.
  const claimedFlag = 'projectTransformRejected' in meta || 'syncPointStatus' in meta || 'replacementProofs' in meta
  delete meta['replacementProofs']
  delete meta['syncPointStatus']
  if (stale && marked) meta.syncPointStatus = 'rejected'
  delete meta['projectTransformRejected']
  // Printed even when the text is kept as sent: the server prints it again on later writes (withOwner, a move to a Place),
  // so text that would print past the bound is not kept either.
  const unchanged = (): SanitisedUpload => {
    const print = printed(meta, raw, { ...receipt, rejected: null })
    return claimedFlag || stale || print.rejected !== null ? print : { ...receipt, metadata: raw, rejected: null }
  }

  const candidate = meta['projectTransform']
  if (candidate === undefined || candidate === null) return unchanged()
  const check = checkPlacementMatrix(candidate)
  if (check.ok) return unchanged()

  const original = { projectTransform: kept(candidate), calibration: kept(meta['calibration']) }
  meta['projectTransform'] = null
  meta['calibrationMethod'] = null
  meta['calibrationStatus'] = 'uncalibrated'
  meta['calibration'] = null
  meta['projectTransformRejected'] = { reason: check.reason, message: check.message, original }
  return printed(meta, raw, { ...receipt, rejected: check.message })
}

/** The reason a sidecar's transform was set aside, in plain words, or undefined when it was not. */
export function rejectedTransformMessage(meta: Record<string, unknown>): string | undefined {
  const flag = meta['projectTransformRejected']
  if (!flag || typeof flag !== 'object') return undefined
  const message = (flag as { message?: unknown }).message
  return typeof message === 'string' && message.length > 0 ? message : 'The saved transform could not be used.'
}

/**
 * The manifest field for a sidecar, always present as a key: the reason when its transform was set aside, undefined when
 * not. The key is always there because refreshWorldScans lays this over the stored row (`{ ...scan, ...next }`): a key that
 * is absent would leave a reason the sidecar no longer gives standing on the row for good, and one that is undefined clears it
 * (and is dropped when the world is written, so a row without a reason stores nothing).
 */
export function rejectedTransformField(meta: Record<string, unknown>): { projectTransformRejected: string | undefined } {
  return { projectTransformRejected: rejectedTransformMessage(meta) }
}
