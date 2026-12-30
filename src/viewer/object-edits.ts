/**
 * One object's editable fields on its scene node: what its scan says, what the patch log changed, and the edits the
 * right panel makes live before they are saved.
 *
 * ## The node an object's fields live on
 *
 * A detection is one LOD (upgradeSemanticMeshes in viewer.ts), whichever shape its GLB has: in a GLB straight from the
 * phone the LOD replaced the labelled mesh, and in an optimized GLB the labelled node holds a hoisted mesh, so the LOD
 * sits inside it (./detections.ts). A 3D pick resolves to the LOD (SceneEditor.pick), the server's Thing observations
 * name the LOD id, and so does every reader here: `resolveEditTarget` takes any node of an object to its LOD.
 *
 * ## The fields
 *
 * `label`, the semantic `tag` (EditPatch.category), `notes`, `description`, `facts` (with `factSources`) and a person's
 * own typed `fields` (src/shared/tag-fields.ts, TAM-6), which the Quest adds and the right panel's Fields section edits
 * (./object-fields-panel.ts). The first
 * time a node is touched its scan's values are kept under `userData.baseFields`, so a clear (a `null` in a patch, the
 * details form's Revert) puts the scan's value back: the vision model's, the runtime scene's, or an edit a phone user
 * made before the upload. A person's value carries the source 'user' (`labelSource`, `descriptionSource`,
 * `factSources`), and `reviewedByUser` says whether any field came from a person. A person's own `fields` are laid over
 * the scan's key by key with applyTagFieldsPatch, as the replay, the export and the Memory push lay them.
 *
 * The replay (applyStoredPatches in viewer.ts) reads the log with resolveEdits (src/shared/thing_tags.ts), as every
 * reader of it does, each object patch under its object's own id (editTargetPatches), and lays the result over the base
 * with applyResolvedTag; a live edit lays the same kind of change over the current values with applyObjectFields. Both
 * give the same values for the same log. A move is not a field: it is replayed onto the node its patch named, whose own
 * matrix it is, and a Thing that was moved is then stood where it was put in the other scans too (standMovedThings).
 *
 * ## Saving
 *
 * PendingObjectFields keeps, per object, the fields changed and not yet saved. A save posts only those fields (so a tag
 * chip no longer posts the label, the label freeze of scan-tags.md §3), and forgets each one the server took unless it
 * changed again while the post was out.
 *
 * Also here: the marker an object added by hand is drawn with (EditPatch.create), and hiding an object as a whole.
 */
import * as THREE from 'three'
import type { ResolvedThingTag, UserObjectSpec } from '../shared/thing_tags.ts'
import { applyFactsPatch, OBJECT_FACT_KEYS } from '../shared/object-facts.ts'
import { applyTagFieldsPatch, mergeTagFieldsPatches, readTagFields, type TagFields, type TagFieldsPatch } from '../shared/tag-fields.ts'
import { labelDisplayHex } from '../shared/cv-palette.ts'
import type { FactSource, LabelSource, ObjectFactKey, ObjectFacts, ObjectFactSources, ObjectFactsPatch } from '../world/types.ts'
import { hasLabelledAncestor } from './detections.ts'

// ─── Which node holds an object ────────────────────────────────────────────

/**
 * The node an object's edits are written against, from any node of it: an LOD level resolves up to its LOD, and a
 * labelled node that holds an LOD (the optimized-GLB shape) resolves down to it. Anything else is its own target.
 */
export function resolveEditTarget(found: THREE.Object3D): THREE.Object3D {
  if (found.parent instanceof THREE.LOD) return found.parent
  if (!(found instanceof THREE.LOD)) {
    for (const child of found.children) {
      if (child instanceof THREE.LOD && (child.userData as Record<string, unknown>)['label']) return child
    }
  }
  return found
}

/** One node per labelled object under `root` (the nearest labelled node, then resolveEditTarget), in tree order. */
export function objectNodesOf(root: THREE.Object3D): THREE.Object3D[] {
  const found: THREE.Object3D[] = []
  root.traverse((node) => {
    if (node === root) return
    if (!(node.userData as Record<string, unknown>)['label']) return
    if (hasLabelledAncestor(node, root)) return
    found.push(resolveEditTarget(node))
  })
  return found
}

/** Moved to src/shared/thing_tags.ts, where the server's inventory reads a scan's patches through it too. */
export { editTargetPatches } from '../shared/thing_tags.ts'

/**
 * The nodes hidden with an object: its edit target, and in the optimized-GLB shape the labelled node above the LOD too,
 * which also holds the box's wireframe, so a hidden or deleted object leaves no box behind.
 */
export function objectNodeSet(target: THREE.Object3D): THREE.Object3D[] {
  const nodes = [target]
  const parent = target.parent
  if (target instanceof THREE.LOD && parent && (parent.userData as Record<string, unknown>)['label']) nodes.push(parent)
  return nodes
}

/** Hides or shows an object as a whole, and records it as patch state (`userData.hidden`) that no layer switch undoes. */
export function setObjectHidden(target: THREE.Object3D, hidden: boolean): void {
  for (const node of objectNodeSet(target)) {
    node.userData['hidden'] = hidden
    node.visible = !hidden
  }
}

/** True when a patch hid this object (on its node or on any ancestor). */
export function objectHidden(target: THREE.Object3D): boolean {
  for (let node: THREE.Object3D | null = target; node; node = node.parent) {
    if (node.userData['hidden'] === true) return true
  }
  return false
}

// ─── The fields, their base, and how changes apply ──────────────────────────

/** What a save of one object sends: only the fields that changed. `null` clears a field back to its scan's value. */
export interface ObjectFieldsPatch {
  label?: string | null
  /** The semantic tag (EditPatch.category). */
  category?: string | null
  notes?: string | null
  description?: string | null
  /** 'vision' when the `description` set is the vision model's, kept by a person (EditPatch.descriptionSource). */
  descriptionSource?: 'vision'
  facts?: ObjectFactsPatch
  /** The keys `facts` sets to the vision model's values, kept by a person: 'vision' (EditPatch.factSources). */
  factSources?: ObjectFactSources
  /** A person's own typed fields (TAM-6): a field sets its key, `null` takes the person's value of it back. */
  fields?: TagFieldsPatch
}

/** What the scan itself says about an object, kept once on the node under `baseFields`. */
export interface ObjectBase {
  label?: string
  labelSource?: LabelSource
  tag?: string
  notes?: string
  description?: string
  descriptionSource?: FactSource
  facts: ObjectFacts
  factSources: ObjectFactSources
  reviewedByUser: boolean
  /** The typed fields the Quest exported with the tag (TAM-6), read as the server reads them. */
  fields?: TagFields
}

const BASE_KEY = 'baseFields'

const textOf = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined)

function plainFacts(value: unknown): ObjectFacts {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, unknown> = {}
  for (const key of OBJECT_FACT_KEYS) {
    const v = (value as Record<string, unknown>)[key]
    if (v !== undefined && v !== null) out[key] = cloneValue(v)
  }
  return out as ObjectFacts
}

function plainSources(value: unknown, facts: ObjectFacts): ObjectFactSources {
  const out: ObjectFactSources = {}
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  for (const key of OBJECT_FACT_KEYS) {
    if (facts[key] === undefined) continue
    const source = raw[key]
    // A fact the scan carries with no source is the vision model's (the rule mergeFacts uses).
    out[key] = source === 'user' || source === 'measured' || source === 'vision' ? source : 'vision'
  }
  return out
}

function cloneValue<T>(value: T): T {
  if (Array.isArray(value)) return [...value] as T
  if (value && typeof value === 'object') return { ...(value as object) } as T
  return value
}

/** The scan's own values for this node, kept the first time the node is read (before any patch touches it). */
export function baseOf(node: THREE.Object3D): ObjectBase {
  const ud = node.userData as Record<string, unknown>
  const kept = ud[BASE_KEY] as ObjectBase | undefined
  if (kept && typeof kept === 'object') return kept
  const facts = plainFacts(ud['facts'])
  const labelSource = ud['labelSource']
  // The source the GLB gives the description (a phone user's edit is 'user', src/export/gltf.ts); the origin's rule
  // only when it gives none.
  const descriptionSource = ud['descriptionSource']
  const base: ObjectBase = {
    ...(textOf(ud['label']) ? { label: ud['label'] as string } : {}),
    ...(labelSource === 'vision' || labelSource === 'user' || labelSource === 'scene' ? { labelSource } : {}),
    ...(textOf(ud['tag']) ? { tag: ud['tag'] as string } : {}),
    ...(textOf(ud['notes']) ? { notes: ud['notes'] as string } : {}),
    ...(textOf(ud['description'])
      ? {
        description: ud['description'] as string,
        descriptionSource: descriptionSource === 'user' || descriptionSource === 'vision' || descriptionSource === 'measured'
          ? descriptionSource
          : ud['origin'] === 'user' ? 'user' as const : 'vision' as const,
      }
      : {}),
    facts,
    factSources: plainSources(ud['factSources'], facts),
    reviewedByUser: ud['reviewedByUser'] === true,
  }
  const fields = readTagFields(ud['fields'])
  if (fields) base.fields = fields
  ud[BASE_KEY] = base
  return base
}

/**
 * The facts (by key) and the description of `node` that are values of the vision model's a person kept (Fill with AI's
 * Keep them), not its scan's own: a patch set them, so a Revert takes them back as it takes back a person's own value.
 */
export function keptVisionValues(node: THREE.Object3D): Set<ObjectFactKey | 'description'> {
  const kept = new Set<ObjectFactKey | 'description'>()
  const ud = node.userData as Record<string, unknown>
  const base = ud[BASE_KEY] as ObjectBase | undefined
  // A node no patch touched has kept nothing.
  if (!base || typeof base !== 'object') return kept
  const { facts, sources } = nodeFacts(node)
  for (const key of OBJECT_FACT_KEYS) {
    if (sources[key] === 'vision' && facts[key] !== undefined && !sameValue(facts[key], base.facts[key])) kept.add(key)
  }
  if (ud['descriptionSource'] === 'vision' && textOf(ud['description']) && ud['description'] !== base.description) kept.add('description')
  return kept
}

/** The facts and their sources an object shows now. */
export function nodeFacts(node: THREE.Object3D): { facts: ObjectFacts; sources: ObjectFactSources } {
  const ud = node.userData as Record<string, unknown>
  const facts = plainFacts(ud['facts'])
  return { facts, sources: plainSources(ud['factSources'], facts) }
}

function setOrDelete(target: Record<string, unknown>, key: string, value: unknown): void {
  if (value === undefined) delete target[key]
  else target[key] = cloneValue(value)
}

/** null clears; a non-empty string sets (trimmed); anything else changes nothing. */
function fieldChange(value: unknown): { set: string } | { clear: true } | null {
  if (value === null) return { clear: true }
  if (typeof value === 'string' && value.trim()) return { set: value.trim() }
  return null
}

function hasUserField(ud: Record<string, unknown>): boolean {
  if (ud['labelSource'] === 'user' || ud['descriptionSource'] === 'user') return true
  const sources = ud['factSources']
  return !!sources && typeof sources === 'object' && Object.values(sources as Record<string, unknown>).includes('user')
}

/**
 * Lays a change over the object's current fields: a value sets the field as the person's (or as the vision model's,
 * where `descriptionSource` and `factSources` say so), `null` puts the scan's value back. Fields the change does not name
 * are left as they are. Used for a live edit and by the replay.
 */
export function applyObjectFields(node: THREE.Object3D, fields: ObjectFieldsPatch): void {
  const base = baseOf(node)
  const ud = node.userData as Record<string, unknown>

  const label = fieldChange(fields.label)
  if (label && 'set' in label) {
    ud['label'] = label.set
    ud['labelSource'] = 'user'
  } else if (label) {
    setOrDelete(ud, 'label', base.label)
    setOrDelete(ud, 'labelSource', base.labelSource)
  }

  const category = fieldChange(fields.category)
  if (category) setOrDelete(ud, 'tag', 'set' in category ? category.set : base.tag)

  const notes = fieldChange(fields.notes)
  if (notes) setOrDelete(ud, 'notes', 'set' in notes ? notes.set : base.notes)

  const description = fieldChange(fields.description)
  if (description && 'set' in description) {
    ud['description'] = description.set
    ud['descriptionSource'] = fields.descriptionSource ?? 'user'
  } else if (description) {
    setOrDelete(ud, 'description', base.description)
    setOrDelete(ud, 'descriptionSource', base.descriptionSource)
  }

  if (fields.facts && typeof fields.facts === 'object') {
    // A person's values go through the shared rule (source 'user'); a null takes the key back to the scan's value.
    const sets: Record<string, unknown> = {}
    const clears: ObjectFactKey[] = []
    for (const key of OBJECT_FACT_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(fields.facts, key)) continue
      const value = fields.facts[key]
      if (value === null) clears.push(key)
      else if (value !== undefined) sets[key] = value
    }
    const { facts, sources } = applyFactsPatch(nodeFacts(node), sets as ObjectFactsPatch, fields.factSources)
    for (const key of clears) {
      setOrDelete(facts as Record<string, unknown>, key, base.facts[key])
      setOrDelete(sources as Record<string, unknown>, key, base.facts[key] === undefined ? undefined : base.factSources[key])
    }
    ud['facts'] = facts
    ud['factSources'] = sources
  }

  if (fields.fields && typeof fields.fields === 'object') setOrDelete(ud, 'fields', applyOwnFieldsPatch(readTagFields(ud['fields']), base.fields, fields.fields))

  ud['reviewedByUser'] = base.reviewedByUser || hasUserField(ud)
}

/**
 * `patch` over the own fields an object shows now (`current`), its scan's being `base`: a field sets its key, and a
 * `null` takes the person's value back, so the scan's own value of the key shows again, or the key goes when the scan
 * has none. The replay gives the same fields for the same log: applyTagFieldsPatch, key by key.
 */
export function applyOwnFieldsPatch(current: TagFields | undefined, base: TagFields | undefined, patch: TagFieldsPatch): TagFields | undefined {
  const live: TagFieldsPatch = {}
  for (const [key, entry] of Object.entries(patch)) {
    const baseKey = entry === null ? Object.keys(base ?? {}).find((candidate) => candidate.toLowerCase() === key.toLowerCase()) : undefined
    if (baseKey !== undefined) live[baseKey] = base![baseKey]!
    else live[key] = entry
  }
  return applyTagFieldsPatch(current, live)
}

/** Puts every field back to what the scan says. */
export function resetObjectFields(node: THREE.Object3D): void {
  const base = baseOf(node)
  const ud = node.userData as Record<string, unknown>
  setOrDelete(ud, 'label', base.label)
  setOrDelete(ud, 'labelSource', base.labelSource)
  setOrDelete(ud, 'tag', base.tag)
  setOrDelete(ud, 'notes', base.notes)
  setOrDelete(ud, 'description', base.description)
  setOrDelete(ud, 'descriptionSource', base.descriptionSource)
  // Value by value, so no list or composition is shared with the kept base.
  ud['facts'] = plainFacts(base.facts)
  ud['factSources'] = { ...base.factSources }
  ud['reviewedByUser'] = base.reviewedByUser
  setOrDelete(ud, 'fields', base.fields)
}

/**
 * The replay: the scan's values with what the patch log resolved to for this object laid over them. The facts are the
 * scan's with the person's applied by applyFactsPatch (src/shared/object-facts.ts), the rule the server shares.
 */
export function applyResolvedTag(node: THREE.Object3D, tag: ResolvedThingTag | undefined): void {
  resetObjectFields(node)
  if (!tag) return
  const fields: ObjectFieldsPatch = {}
  if (tag.label) fields.label = tag.label
  if (tag.category) fields.category = tag.category
  if (tag.notes) fields.notes = tag.notes
  if (tag.description) fields.description = tag.description
  if (tag.description && tag.descriptionSource) fields.descriptionSource = tag.descriptionSource
  applyObjectFields(node, fields)
  if (tag.facts && Object.keys(tag.facts).length > 0) {
    const base = baseOf(node)
    const ud = node.userData as Record<string, unknown>
    const { facts, sources } = applyFactsPatch({ facts: base.facts, sources: base.factSources }, tag.facts, tag.factSources)
    ud['facts'] = facts
    ud['factSources'] = sources
    ud['reviewedByUser'] = base.reviewedByUser || hasUserField(ud)
  }
  // A person's own fields over the Quest's, key by key, as the Memory push and the export lay them (TAM-6).
  if (tag.fields) setOrDelete(node.userData as Record<string, unknown>, 'fields', applyTagFieldsPatch(baseOf(node).fields, tag.fields))
}

// ─── Saving only what changed ───────────────────────────────────────────────

const FIELD_KEYS = ['label', 'category', 'notes', 'description'] as const

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** `b` over `a`: a later value for a field wins, and facts are merged key by key. */
export function mergeObjectFields(a: ObjectFieldsPatch | undefined, b: ObjectFieldsPatch): ObjectFieldsPatch {
  const out: ObjectFieldsPatch = { ...(a ?? {}) }
  for (const key of FIELD_KEYS) {
    if (b[key] !== undefined) out[key] = b[key]
  }
  // A value's source goes with it: a later value without one is the person's.
  if (b.description !== undefined) {
    if (b.descriptionSource) out.descriptionSource = b.descriptionSource
    else delete out.descriptionSource
  }
  if (b.facts) {
    out.facts = { ...(a?.facts ?? {}), ...cloneFactsPatch(b.facts) }
    const sources: ObjectFactSources = { ...(a?.factSources ?? {}) }
    for (const key of Object.keys(b.facts) as ObjectFactKey[]) {
      if (b.factSources?.[key]) sources[key] = b.factSources[key]
      else delete sources[key]
    }
    if (Object.keys(sources).length > 0) out.factSources = sources
    else delete out.factSources
  }
  // Key by key, another spelling of a key and a `null` included (mergeTagFieldsPatches, src/shared/tag-fields.ts).
  if (b.fields) out.fields = mergeTagFieldsPatches(a?.fields, b.fields)
  return out
}

function cloneFactsPatch(patch: ObjectFactsPatch): ObjectFactsPatch {
  const out: Record<string, unknown> = {}
  for (const key of OBJECT_FACT_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue
    const value = patch[key]
    if (value !== undefined) out[key] = value === null ? null : cloneValue(value)
  }
  return out as ObjectFactsPatch
}

export function isEmptyObjectFields(fields: ObjectFieldsPatch | undefined): boolean {
  if (!fields) return true
  return FIELD_KEYS.every((key) => fields[key] === undefined)
    && (!fields.facts || Object.keys(fields.facts).length === 0)
    && (!fields.fields || Object.keys(fields.fields).length === 0)
}

/** The fields of a patch body: only those set, and `facts` only when it names a key. */
export function objectFieldsBody(fields: ObjectFieldsPatch): ObjectFieldsPatch {
  const body: ObjectFieldsPatch = {}
  for (const key of FIELD_KEYS) {
    if (fields[key] !== undefined) body[key] = fields[key]
  }
  if (typeof fields.description === 'string' && fields.descriptionSource) body.descriptionSource = fields.descriptionSource
  if (fields.facts && Object.keys(fields.facts).length > 0) {
    body.facts = cloneFactsPatch(fields.facts)
    const sources: ObjectFactSources = {}
    for (const key of Object.keys(body.facts) as ObjectFactKey[]) {
      const source = fields.factSources?.[key]
      if (source && body.facts[key] !== null) sources[key] = source
    }
    if (Object.keys(sources).length > 0) body.factSources = sources
  }
  if (fields.fields && Object.keys(fields.fields).length > 0) body.fields = mergeTagFieldsPatches(undefined, fields.fields)
  return body
}

/** Forgets the source of each fact no longer staged. */
function keepSourcesOfStaged(fields: ObjectFieldsPatch): void {
  if (!fields.factSources) return
  for (const key of Object.keys(fields.factSources) as ObjectFactKey[]) {
    if (!fields.facts || !Object.hasOwn(fields.facts, key)) delete fields.factSources[key]
  }
  if (Object.keys(fields.factSources).length === 0) delete fields.factSources
}

/**
 * The changed, unsaved fields of each object, under the object's save key. A save posts what is staged; once the
 * server took it, `settle` forgets each field that still has the value that was sent. A field changed again while the
 * post was out stays for the next save (PendingSaves posts it).
 */
export class PendingObjectFields {
  private readonly _byKey = new Map<string, ObjectFieldsPatch>()

  /** Adds a change to what is staged for `key`, and returns everything staged for it now. */
  stage(key: string, fields: ObjectFieldsPatch): ObjectFieldsPatch {
    const next = mergeObjectFields(this._byKey.get(key), fields)
    this._byKey.set(key, next)
    return next
  }

  /** What is staged for `key`, or undefined. */
  get(key: string): ObjectFieldsPatch | undefined {
    return this._byKey.get(key)
  }

  /** Forgets what the server took: each field still staged with the value `sent` carried. */
  settle(key: string, sent: ObjectFieldsPatch): void {
    const current = this._byKey.get(key)
    if (!current) return
    for (const field of FIELD_KEYS) {
      if (sent[field] !== undefined && sameValue(current[field], sent[field])) delete current[field]
    }
    if (current.description === undefined) delete current.descriptionSource
    if (sent.facts && current.facts) {
      for (const factKey of Object.keys(sent.facts) as Array<keyof ObjectFactsPatch>) {
        if (sameValue(current.facts[factKey], sent.facts[factKey])) delete current.facts[factKey]
      }
      if (Object.keys(current.facts).length === 0) delete current.facts
    }
    keepSourcesOfStaged(current)
    if (sent.fields && current.fields) {
      // A key spelled again while the post was out stays, as a value changed again does.
      for (const fieldKey of Object.keys(sent.fields)) {
        if (Object.hasOwn(current.fields, fieldKey) && sameValue(current.fields[fieldKey], sent.fields[fieldKey])) delete current.fields[fieldKey]
      }
      if (Object.keys(current.fields).length === 0) delete current.fields
    }
    if (isEmptyObjectFields(current)) this._byKey.delete(key)
  }

  /**
   * Forgets the staged fields `names`, named as changedFields names them (src/world/patch-revision.ts: `label`,
   * `category`, `notes`, `description`, `facts.<key>`, `fields.<key>` in lower case): their save was refused because
   * someone else changed them first (TAM-7), so the other person's value is the one to show, and a later save of the
   * object must not send them again. A typed field is matched by its key with case ignored, as the server compares it.
   * Returns what is still staged for `key`.
   */
  drop(key: string, names: Iterable<string>): ObjectFieldsPatch | undefined {
    const current = this._byKey.get(key)
    if (!current) return undefined
    for (const name of names) {
      const field = FIELD_KEYS.find((candidate) => candidate === name)
      if (field) delete current[field]
      else if (name.startsWith('facts.') && current.facts) delete current.facts[name.slice('facts.'.length) as keyof ObjectFactsPatch]
      else if (name.startsWith('fields.') && current.fields) {
        const lower = name.slice('fields.'.length).toLowerCase()
        for (const fieldKey of Object.keys(current.fields)) if (fieldKey.toLowerCase() === lower) delete current.fields[fieldKey]
      }
    }
    if (current.facts && Object.keys(current.facts).length === 0) delete current.facts
    if (current.fields && Object.keys(current.fields).length === 0) delete current.fields
    if (current.description === undefined) delete current.descriptionSource
    keepSourcesOfStaged(current)
    if (!isEmptyObjectFields(current)) return current
    this._byKey.delete(key)
    return undefined
  }

  /** Forgets everything. Called with the Place switch that drops the unsaved edits (PendingSaves.clear). */
  clear(): void {
    this._byKey.clear()
  }

  get size(): number {
    return this._byKey.size
  }
}

// ─── Objects added by hand ──────────────────────────────────────────────────

/** Height of the marker an object added by hand is drawn with, metres. Its tip is the point it was placed at. */
export const USER_MARKER_HEIGHT_M = 0.22

/**
 * The userData of an object added by hand, in a detection's shape (src/export/gltf.ts), so the Things tab, the Items
 * tree, the labels, the map and the right panel treat it like any object. It has no size: `dimensionsBasis: 'marker'`.
 */
export function userObjectData(spec: UserObjectSpec): Record<string, unknown> {
  return {
    objectId: spec.targetId,
    objectType: 'detection',
    label: spec.label,
    tag: spec.label.toLowerCase().replace(/\s+/g, '_'),
    origin: 'user',
    labelSource: 'user',
    placement: 'manual',
    worldPos: { ...spec.position },
    dimensionsEstimated: false,
    dimensionsBasis: 'marker',
    placeholder: false,
    reviewedByUser: true,
    scanId: spec.scanId,
    createdAt: spec.createdAt,
    ...(spec.placedFrom ? { placedFrom: spec.placedFrom } : {}),
  }
}

/**
 * The marker of an object added by hand: a small cone, tip down on the point it was placed at, in the label's display
 * colour. Its node is the object: no LOD, so a pick resolves to it and its patches target it.
 */
export function createUserObjectMarker(spec: UserObjectSpec): THREE.Mesh {
  const geometry = new THREE.ConeGeometry(0.07, USER_MARKER_HEIGHT_M, 16)
  geometry.rotateX(Math.PI)
  geometry.translate(0, USER_MARKER_HEIGHT_M / 2, 0)
  const material = new THREE.MeshStandardMaterial({ color: labelDisplayHex(spec.label), roughness: 0.55, metalness: 0.05 })
  const marker = new THREE.Mesh(geometry, material)
  marker.name = `user-object ${spec.label}`
  marker.position.set(spec.position.x, spec.position.y, spec.position.z)
  marker.userData = userObjectData(spec)
  return marker
}

/** True for the node of an object a person added by hand. */
export function isUserObject(node: THREE.Object3D): boolean {
  return (node.userData as Record<string, unknown>)['origin'] === 'user' && (node.userData as Record<string, unknown>)['placement'] === 'manual'
}
