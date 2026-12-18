/**
 * The editor's Undo for object edits (TAM-14): which of this editor's saves it can take back, and the request that takes
 * one back through POST /worlds/:slug/patches/revert. What the server stores for it is in src/world/object-revert.ts: an
 * ordinary patch that names the one it undoes and sets back what that one changed. So a Delete (which hides), a rename,
 * notes, a description, facts, own fields, a move and an object added by hand are all undone the same way.
 *
 * Kept apart from viewer.ts, as patch-revert.ts is, so a test can reach it: viewer.ts runs its DOM code when imported.
 *
 * The rules:
 *   - only this editor's own object saves are on the stack, in the order the server stored them, and Undo takes the
 *     newest, which is what a person means by Undo. Another editor's edits are theirs to undo;
 *   - the stack belongs to the Place on screen: the viewer clears it on a Place switch, and an answer that arrives after
 *     one is dropped (RevertEnvironment.stillCurrent);
 *   - an edit the server will not undo (409: undone already, or changed again since; 404: no longer in the Place) leaves
 *     the stack, because asking again would be refused again. Any other failure keeps it for another try;
 *   - an undo the service worker queued because the network is down runs when the network is back, so it leaves the
 *     stack too, and the person is told it has not run yet;
 *   - a change to a Thing (scope 'thing': the right panel saves an object a Thing claims that way) reaches the Thing in
 *     every scan it is in and is undone in all of them;
 *   - but the Thing's move the editor saves with a moved object's is no edit of its own: it is part of that move's
 *     entry, and undoing the object's patch takes it back (resolveEdits, src/shared/thing_tags.ts);
 *   - what the server keeps no patches of (the Place's name, type, building, floor and address, a scan's room, name and
 *     notes) goes back by saving what was there before (`putBack`).
 */
import { isQueuedOffline } from '../shared/offline-queue.ts'
import { changedFields } from '../world/patch-revision.ts'
import type { EditPatch, TransformPatch, WorldProject } from '../world/types.ts'
import { OFFLINE_UNDO_SENTENCE, type RevertEnvironment } from './patch-revert.ts'

/** What an edit did, in the Undo button's words: "Undo delete". */
export type UndoAction =
  | 'add'
  | 'delete'
  | 'show'
  | 'move'
  | 'rename'
  | 'category'
  | 'notes'
  | 'description'
  | 'details'
  | 'edit'
  | 'setting'

export interface UndoEntry {
  patchId: string
  targetId: string
  scanId: string | null
  action: UndoAction
  /** The edit moved the object: its undo sends where the object sat in its scan, for the case it was the first move. */
  moved: boolean
  /** The edit reached the object's Thing, which its copies in other scans follow: its undo redraws them all. */
  everyScan?: boolean
  /** For a 'setting': what was changed, in words. */
  what?: string
  /** Saves what was there before. Resolves with why it couldn't, or null. */
  back?: () => Promise<string | null>
}

/** What a 'setting' is called in the Undo button: "Undo the place's name". */
export const UNDO_COPY = {
  placeName: 'the place\'s name',
  placeType: 'the kind of place',
  placeAddress: 'the address',
  placePart: 'what the place is part of',
  placeLevel: 'whether it is a building, floor or room',
  roomName: 'the room\'s name',
  scanRoom: 'the scan\'s room',
  scanName: 'the scan\'s name',
  scanNotes: 'the scan\'s notes',
} as const

/** How many of this editor's edits Undo keeps. Older ones can still be put right by hand. */
export const MAX_UNDO_ENTRIES = 50

/** What `patch` did, as one action, read as the server reads what it changed. An edit of several kinds at once is an 'edit'. */
export function undoActionOf(patch: Pick<EditPatch, 'create' | 'visible' | 'transform' | 'label' | 'category' | 'notes' | 'description' | 'facts' | 'fields'>): UndoAction {
  if (patch.create) return 'add'
  const kinds = new Set<UndoAction>()
  for (const field of changedFields(patch)) {
    if (field === 'visible') kinds.add(patch.visible ? 'show' : 'delete')
    else if (field === 'transform') kinds.add('move')
    else if (field === 'label') kinds.add('rename')
    else if (field === 'category' || field === 'notes' || field === 'description') kinds.add(field)
    else kinds.add('details')
  }
  return kinds.size === 1 ? [...kinds][0]! : 'edit'
}

/**
 * The stack of this editor's own saved object edits, newest last. A scan's placement has its own Undo (the right panel's
 * placement tools, ./patch-revert.ts), and an undo is not itself undone, so neither is kept here.
 */
export class ObjectUndoStack {
  private entries: UndoEntry[] = []
  private settings = 0

  get size(): number {
    return this.entries.length
  }

  /** Keep `patch`, the server's stored copy of a save this editor made. Gives the entry, or null when it is not kept. */
  record(patch: EditPatch | null | undefined): UndoEntry | null {
    if (!patch || (patch.scope !== 'object' && patch.scope !== 'thing')) return null
    if (typeof patch.patchId !== 'string' || patch.patchId === '') return null
    if (patch.revertsPatchId) return null
    if (this.entries.some((entry) => entry.patchId === patch.patchId)) return null
    const thing = patch.scope === 'thing'
    const last = this.entries.at(-1)
    if (thing && last?.moved && patch.originTargetId === last.targetId && (patch.scanId ?? null) === last.scanId
      && patch.transform?.scanPosition && undoActionOf(patch) === 'move') {
      last.everyScan = true
      return last
    }
    const action = undoActionOf(patch)
    if (thing && action === 'move') return null
    return this.push({
      patchId: patch.patchId,
      // A Thing's change names the object it was made on, when it was, so the button can name that object.
      targetId: thing ? patch.originTargetId ?? patch.targetId : patch.targetId,
      scanId: patch.scanId ?? null,
      action,
      moved: !thing && Boolean(patch.transform) && !patch.create,
      ...(thing ? { everyScan: true } : {}),
    })
  }

  /** Keep a change the server has no patch of. `back` saves what was there before. */
  putBack(what: string, back: () => Promise<string | null>): UndoEntry {
    return this.push({ patchId: `setting-${++this.settings}`, targetId: '', scanId: null, action: 'setting', moved: false, what, back })
  }

  private push(entry: UndoEntry): UndoEntry {
    this.entries.push(entry)
    if (this.entries.length > MAX_UNDO_ENTRIES) this.entries.splice(0, this.entries.length - MAX_UNDO_ENTRIES)
    return entry
  }

  /** The edit Undo takes back next, or null. */
  newest(): UndoEntry | null {
    return this.entries.at(-1) ?? null
  }

  /** A toast stays visible while later edits can land. Tie its Undo to the new
   * object patch alone, even if the user changes Place or presses Undo twice. */
  forToast(
    previous: UndoEntry | null, targetId: string, scanId: string | null, action: 'delete' | 'move',
    undo: () => void, stale: () => void,
  ): (() => void) | null {
    const saved = this.newest()
    if (!saved || saved === previous || saved.action !== action ||
        saved.targetId !== targetId || saved.scanId !== scanId) return null
    return () => this.newest() === saved ? undo() : stale()
  }

  remove(patchId: string): void {
    this.entries = this.entries.filter((entry) => entry.patchId !== patchId)
  }

  clear(): void {
    this.entries = []
  }
}

/**
 * Ask for `entry`'s edit to be taken back. `transform` is where the object sat in its scan when it loaded, sent with the
 * undo of a move: the server uses it when that move was the object's first, and otherwise sets back the move before it.
 */
export async function requestObjectRevert(
  env: RevertEnvironment,
  entry: Pick<UndoEntry, 'patchId'>,
  transform?: TransformPatch | null,
): Promise<void> {
  const response = await env.post(JSON.stringify({ patchId: entry.patchId, ...(transform ? { transform } : {}) }))
  if (!response.ok) throw await env.refused(response)
  if (isQueuedOffline(response)) {
    throw Object.assign(new Error(`${response.status} ${JSON.stringify({ error: OFFLINE_UNDO_SENTENCE })}`), { status: response.status })
  }
  const payload = await response.json() as { world: WorldProject; patch?: EditPatch }
  if (!env.stillCurrent()) return
  env.take(payload.world, payload.patch ?? null)
}

/**
 * Whether a failed undo leaves the stack: the server refused it for good (404, 409), so asking again would be refused
 * again, or the service worker queued it (202), so it runs when the network is back.
 */
export function undoLeavesStack(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status
  return status === 404 || status === 409 || status === 202
}
