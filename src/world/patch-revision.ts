/**
 * Revisions of a world's patch log, and the check that keeps one editor from writing over an edit it never saw (TAM-7).
 *
 * Every patch the server stores gets the next revision of its world (`EditPatch.revision`, `WorldProject.patchRevision`):
 * a number that only grows, also when a scan's patches are dropped with it, so "after revision n" always means the same
 * patches. An editor sends the revision it last saw as `baseRevision` (or `If-Match: "<n>"`, the header form of the same
 * thing, as the georeference and spatial-frame writes compare a version they were given). The write is refused (409)
 * when a patch stored after that revision changed the same field of the same object: the person is shown the newer
 * value instead of silently replacing it. A patch to another object, or to another field of the same one, is no
 * conflict: two people can name a chair and move a lamp at once. A writer that sends no revision is not checked, as
 * before, so an older client and the offline queue keep working.
 *
 * Node-API-free (ADR 0002): the server applies it and the editor can ask the same question.
 */
import { OBJECT_FACT_KEYS } from '../shared/object-facts.ts'
import type { EditPatch, WorldProject } from './types.ts'

/** The revision a world's next patch is stored at: one past the highest it has given, or past the highest a patch holds. */
export function nextPatchRevision(world: Pick<WorldProject, 'patchRevision' | 'editPatches'>): number {
  let highest = typeof world.patchRevision === 'number' && Number.isInteger(world.patchRevision) ? world.patchRevision : 0
  // A world read without a patch list has no patches, as the editor's other readers take it.
  for (const patch of world.editPatches ?? []) {
    if (typeof patch.revision === 'number' && patch.revision > highest) highest = patch.revision
  }
  return highest + 1
}

/** Gives `patch` the world's next revision and records it on the world. Call inside the world's lock, before storing it. */
export function stampPatchRevision(world: Pick<WorldProject, 'patchRevision' | 'editPatches'>, patch: EditPatch): number {
  const revision = nextPatchRevision(world)
  patch.revision = revision
  world.patchRevision = revision
  return revision
}

/** The revision of the world's log as a reader sees it: the last one given, 0 for a world no revised patch was stored in. */
export function currentPatchRevision(world: Pick<WorldProject, 'patchRevision' | 'editPatches'>): number {
  return nextPatchRevision(world) - 1
}

/**
 * What a patch changes on its target, by name: `label`, `category`, `notes`, `description`, `facts.<key>`,
 * `fields.<key>` (case ignored), `visible`, `transform`, `create`. A key a patch leaves out is not changed by it, and
 * neither is a text field it sends as '' (which keeps the current value: applyPatch in src/shared/thing_tags.ts).
 */
export function changedFields(patch: Partial<EditPatch>): Set<string> {
  const out = new Set<string>()
  for (const field of ['label', 'category', 'notes', 'description'] as const) {
    const value = patch[field]
    if (value === null || (typeof value === 'string' && value !== '')) out.add(field)
  }
  if (patch.facts && typeof patch.facts === 'object') {
    for (const key of OBJECT_FACT_KEYS) if (Object.hasOwn(patch.facts, key)) out.add(`facts.${key}`)
  }
  if (patch.fields && typeof patch.fields === 'object') {
    for (const key of Object.keys(patch.fields)) out.add(`fields.${key.toLowerCase()}`)
  }
  if (typeof patch.visible === 'boolean') out.add('visible')
  if (patch.transform) out.add('transform')
  if (patch.create) out.add('create')
  return out
}

/**
 * The patches stored after `baseRevision` that changed a field `incoming` changes, on the same target and scope. A patch
 * stored before revisions existed is older than any revision, so it is never one of them.
 */
export function newerConflicts(
  patches: readonly EditPatch[],
  incoming: Partial<EditPatch> & Pick<EditPatch, 'targetId' | 'scope'>,
  baseRevision: number,
): EditPatch[] {
  const wanted = changedFields(incoming)
  if (wanted.size === 0) return []
  return patches.filter((patch) => {
    if (typeof patch.revision !== 'number' || patch.revision <= baseRevision) return false
    if (patch.targetId !== incoming.targetId || patch.scope !== incoming.scope) return false
    for (const field of changedFields(patch)) if (wanted.has(field)) return true
    return false
  })
}

/**
 * The fields `incoming` changes that one of `conflicts` (newerConflicts' answer) changed too, by changedFields' names,
 * sorted: what a refused write would have written over. The editor drops these from what it still holds unsaved, so the
 * other person's value is the one shown and a later save of the same object does not send the refused value again.
 */
export function conflictingFields(incoming: Partial<EditPatch>, conflicts: readonly Partial<EditPatch>[]): string[] {
  const wanted = changedFields(incoming)
  const out = new Set<string>()
  for (const conflict of conflicts) {
    for (const field of changedFields(conflict)) if (wanted.has(field)) out.add(field)
  }
  return [...out].sort()
}

/**
 * The revision a write says it saw: `baseRevision` in the body, or the `If-Match` header (`"12"`, `W/"12"` or `12`).
 * `undefined` when neither is given (not checked); `null` when one is given but is not a whole number of at least 0.
 */
export function baseRevisionOf(body: Record<string, unknown>, ifMatch: string | null | undefined): number | null | undefined {
  return expectedVersionOf(body['baseRevision'], ifMatch)
}

/**
 * A version a write says it was made on, from a body field's value (`fromBody`, undefined when the body has none) or an
 * `If-Match` header: a whole number of at least 0. `undefined` when neither is given; `null` when one is not such a number.
 * The patch revision above, and a Place's `updatedAt` for PUT /projects/:id.
 */
export function expectedVersionOf(fromBody: unknown, ifMatch: string | null | undefined): number | null | undefined {
  if (fromBody !== undefined) return typeof fromBody === 'number' && Number.isInteger(fromBody) && fromBody >= 0 ? fromBody : null
  if (ifMatch === null || ifMatch === undefined || ifMatch.trim() === '') return undefined
  const match = /^(?:W\/)?"?(\d{1,15})"?$/.exec(ifMatch.trim())
  return match ? Number(match[1]) : null
}

/**
 * The `updatedAt` a Place's write stamps: now, and always later than the one it replaces. PUT /projects/:id takes
 * `updatedAt` as the Place's version, so two writes in the same millisecond must not leave it the same: a writer still
 * holding the first would pass the check and write the second away.
 */
export function nextUpdatedAt(previous: unknown, now: number): number {
  return typeof previous === 'number' && Number.isFinite(previous) && previous >= now ? Math.floor(previous) + 1 : now
}
