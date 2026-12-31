/**
 * Notes written in the editor while the server can't be reached. The service worker holds such a note and answers its
 * POST itself, with a 202 that is no note: it has no text and no time (public/sw.js `networkOrQueue`). The editor keeps
 * what was written under the worker's queue id. The Notes tab shows it at once, marked as not sent yet, until the
 * worker says the server has it (`offline-flushed`) or refused it for good (`offline-rejected`), or that the full queue
 * let go of it (`offline-dropped`). A note that nothing sends any more is not taken from the person: its words go back in
 * the box, or stay in the list marked as not added.
 *
 * The editor used to add the worker's reply to the list as if it were the note: an empty row, or, next to a note of the
 * server's, a sort that threw, so the new note never showed.
 *
 * Browser-safe and free of the DOM, so tests/unit/node/notes_not_sent.test.ts runs it under Node.
 */
import { isQueuedOffline } from '../shared/offline-queue.ts'

/** What the Notes tab says under a note the worker still holds, where a note the server has says when it was written. */
export const NOT_SENT_YET = 'Not sent yet'
/** ...and under one that nothing sends any more: the server refused it, or the full queue let go of it. */
export const NOT_ADDED = 'Not added'

/** A note the worker holds, as it was written. */
export interface NoteNotSent {
  /** The worker's id for the held request, which its messages name. */
  readonly queueId: string
  /** The share slug of the place it was written in. */
  readonly place: string
  readonly body: string
  readonly scanId?: string
  readonly areaId?: string
  /** What the Notes tab says under it in place of NOT_SENT_YET: NOT_ADDED, once nothing sends it any more. */
  readonly says?: string
}

/**
 * The worker's id for a note it held instead of sending, from its reply, or null for a reply from the server. Every worker
 * since the queue began names the request in its reply (public/sw.js). One that did not would give ''.
 */
export async function heldNoteId(response: Response): Promise<string | null> {
  if (!isQueuedOffline(response)) return null
  const reply = await response.json().catch(() => null) as { queueId?: unknown } | null
  return typeof reply?.queueId === 'string' ? reply.queueId : ''
}

/** The notes the worker holds, newest first, as the Notes tab lists notes. */
export class NotesNotSent {
  private readonly held: NoteNotSent[] = []

  add(note: NoteNotSent): void {
    this.held.unshift(note)
  }

  /** Keeps the words of a note that nothing sends any more in the list, marked as not added, until the page is left. */
  addLost(note: NoteNotSent): void {
    this.add({ ...note, queueId: '', says: NOT_ADDED })
  }

  /** The notes still held for the place with this share slug. */
  of(place: string): NoteNotSent[] {
    return this.held.filter((note) => note.place === place)
  }

  /** Takes out the note held under `queueId`, which the server now has or has refused, or null for another request. */
  take(queueId: string): NoteNotSent | null {
    const at = this.held.findIndex((note) => note.queueId === queueId)
    return at < 0 ? null : this.held.splice(at, 1)[0]!
  }
}
