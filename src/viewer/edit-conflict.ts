/**
 * A save the server refused because someone else changed the same field of the same object first (TAM-7,
 * src/world/patch-revision.ts): reading the refusal, and what the person is told.
 *
 * The patches route answers such a save 409 with `{ error, conflicts, revision, world }`: the patches stored after the
 * revision the editor sent that changed a field the save changes, and the world as it is now. postEditPatch in
 * viewer.ts (takeEditRefusal) draws that world, drops the refused fields from what it holds unsaved
 * (PendingObjectFields.drop) and the refused move with them, and says whose change won with conflictCopy. A 409 without
 * `conflicts` (a stale placement, server/register/place_register.ts; "Undo the later change first") stays an ordinary
 * refusal.
 *
 * DOM-free: tests/unit/node/edit_conflict.test.ts runs it in node.
 */
import { FACT_NAMES, OBJECT_FACT_KEYS } from '../shared/object-facts.ts'
import { changedFields } from '../world/patch-revision.ts'
import type { EditPatch, ObjectFactKey, WorldProject } from '../world/types.ts'

/** A 409 body from the patches route, as far as the editor reads it. */
export interface RefusalReply {
  /** The server's own sentence, or null. */
  error: string | null
  /** The newer patches the save would have written over: empty for a 409 that is not a conflict. */
  conflicts: EditPatch[]
  /** The world as the server holds it now, when the answer carries it. */
  world: WorldProject | null
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Reads a 409's body. Text that is not a JSON object reads as no sentence, no conflicts and no world. */
export function readRefusalReply(text: string): RefusalReply {
  let parsed: unknown = null
  try {
    parsed = JSON.parse(text)
  } catch { /* a refusal with no body to read */ }
  if (!isRecord(parsed)) return { error: null, conflicts: [], world: null }
  const conflicts = Array.isArray(parsed['conflicts'])
    ? parsed['conflicts'].filter((patch): patch is EditPatch => isRecord(patch) && typeof patch['targetId'] === 'string')
    : []
  return {
    error: typeof parsed['error'] === 'string' ? parsed['error'] : null,
    conflicts,
    world: isRecord(parsed['world']) ? parsed['world'] as unknown as WorldProject : null,
  }
}

/** At most this many characters of the other person's value are quoted. */
const QUOTE_CHARS = 60

/** `value` in quotes, cut to QUOTE_CHARS; null when it is not words (a number, a measurement) and is better seen than read. */
function quoted(value: unknown): string | null {
  const words = typeof value === 'string'
    ? value
    : Array.isArray(value) && value.every((item) => typeof item === 'string') ? value.join(', ') : null
  if (words === null || words.trim() === '') return null
  const shown = words.length > QUOTE_CHARS ? `${words.slice(0, QUOTE_CHARS - 1).trimEnd()}…` : words
  return `“${shown}”`
}

/** The newest of `conflicts` that changed `field`: whose value the screen shows now. */
function newestChanging(conflicts: readonly EditPatch[], field: string): EditPatch | undefined {
  let newest: EditPatch | undefined
  for (const patch of conflicts) {
    if (!changedFields(patch).has(field)) continue
    if (!newest || (patch.revision ?? 0) >= (newest.revision ?? 0)) newest = patch
  }
  return newest
}

/** What the other person did to one field, as a clause after "Someone else". */
function clause(field: string, patch: EditPatch | undefined): string {
  const text = (value: unknown, changed: string, cleared: string): string => {
    if (value === null) return cleared
    const words = quoted(value)
    return words ? `${changed} to ${words}` : changed
  }
  switch (field) {
    case 'label': return text(patch?.label, 'renamed it', 'put its name back to the scan\'s')
    case 'category': return text(patch?.category, 'changed its tag', 'put its tag back to the scan\'s')
    case 'notes': return text(patch?.notes, 'changed its notes', 'cleared its notes')
    case 'description': return text(patch?.description, 'changed its description', 'put its description back to the scan\'s')
    case 'visible': return patch?.visible === false ? 'hid it' : 'showed it'
    case 'transform': return 'moved it'
    case 'create': return 'added it'
  }
  if (field.startsWith('facts.')) {
    const key = field.slice('facts.'.length) as ObjectFactKey
    const name = FACT_NAMES[key] ?? key
    return text((patch?.facts as Record<string, unknown> | undefined)?.[key], `changed its ${name}`, `put its ${name} back to the scan's`)
  }
  if (field.startsWith('fields.')) {
    // A person's own field (TAM-6), named as the other person spelled it: changedFields gives the key in lower case.
    const lower = field.slice('fields.'.length)
    const [key, entry] = Object.entries(patch?.fields ?? {}).find(([name]) => name.toLowerCase() === lower) ?? [lower, undefined]
    return text(entry === null ? null : entry?.type === 'string' ? entry.value : undefined, `changed its ${key}`, `cleared its ${key}`)
  }
  return `changed its ${field}`
}

/** The order the clauses are said in: the name first, then the other words, the facts in the form's order, then the rest. */
function rank(field: string): number {
  const fixed = ['label', 'category', 'notes', 'description']
  if (fixed.includes(field)) return fixed.indexOf(field)
  if (field.startsWith('facts.')) return 10 + OBJECT_FACT_KEYS.indexOf(field.slice('facts.'.length) as ObjectFactKey)
  if (field.startsWith('fields.')) return 50
  return 60 + ['visible', 'transform', 'create'].indexOf(field)
}

/**
 * The changes a reload of the Place dropped before they were saved: "✕ 1 change was not saved before the Place reloaded."
 * With `mayLand`, a save was on its way and can still reach the server, so it says they may not have been saved.
 */
export function droppedOnReload(count: number, mayLand = false): string {
  if (mayLand) {
    return count === 1
      ? '✕ 1 change may not have been saved before the Place reloaded. If it\'s missing, make it again.'
      : `✕ ${count} changes may not have been saved before the Place reloaded. If they're missing, make them again.`
  }
  return `✕ ${count} ${count === 1 ? 'change was' : 'changes were'} not saved before the Place reloaded.`
}

/** The tail every conflict line ends with: what the screen shows, and what the person can do. */
export const CONFLICT_ADVICE = 'Their change is shown; make yours again if it still stands.'

/**
 * What the person is told when their save of `fields` (conflictingFields' names) was refused for `conflicts`: who won,
 * with the other person's value where it is words, and what to do. For example "Someone else renamed it to “Couch” first.
 * Their change is shown; make yours again if it still stands." With no fields named, the server's own sentence, if any.
 */
export function conflictCopy(fields: readonly string[], conflicts: readonly EditPatch[], serverSentence: string | null = null): string {
  if (fields.length === 0) return serverSentence ?? `Someone else changed this first. ${CONFLICT_ADVICE}`
  const clauses = [...fields].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).map((field) => clause(field, newestChanging(conflicts, field)))
  const said = clauses.length === 1 ? clauses[0]! : `${clauses.slice(0, -1).join(', ')} and ${clauses.at(-1)!}`
  return `Someone else ${said} first. ${CONFLICT_ADVICE}`
}
