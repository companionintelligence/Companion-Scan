/**
 * Which of a world's patches the desktop editor has drawn, and the revision each of its saves is made against (TAM-7,
 * src/world/patch-revision.ts). viewer.ts owns the scene; this file owns the bookkeeping, so
 * tests/unit/node/edit_conflict.test.ts runs it in node.
 *
 * A save carries `baseRevision`, and the server refuses it (409) when a patch stored after that revision changed the
 * same field of the same object. That only protects a change the person never saw when the revision is one the editor
 * has drawn, and the one the edit was made on:
 *
 *   - Drawn. The editor holds the world a save, an undo, a refresh or another editor's event answered with. Before it
 *     counts as drawn, the scans of its patches not drawn yet are drawn again (undrawnScans), other than the patch the
 *     answer stored for this editor's own save, which the screen shows already. The world-patched event reads the world
 *     again only for a patch not drawn (isDrawn), so one that came in with an answer is not read twice.
 *   - Made on. An edit the editor holds before it is saved (object fields, a Hide or Show in the save queue, a move kept
 *     on top of a redraw) is staged under its save key with the revision drawn when it was made (stage). A later edit
 *     under the same key keeps the older revision: the first one was made on that view. The save sends it (baseOf), so a
 *     save that waits behind another, or is sent again after a failure, does not take the revision of patches drawn
 *     after the person made the change, under it. It moves on only past this editor's own patches answered after it,
 *     and only while no other patch lies between (advancedBase): the server does not tell an editor's own patch from
 *     another's, and a second save of the same field would be refused for the first.
 *
 * A save made at once (Save Transform with no move kept under a redraw, a catalogue relabel, a register proposal) is
 * made against `revision`, the revision drawn when it is sent.
 */
import { currentPatchRevision } from '../world/patch-revision.ts'
import type { EditPatch, WorldProject } from '../world/types.ts'

/** A world as far as its patch log goes. */
export type PatchLog = Pick<WorldProject, 'patchRevision' | 'editPatches'>

/** The patch an answer stored for this editor's own save. */
export type OwnPatch = Pick<EditPatch, 'patchId'> & Partial<Pick<EditPatch, 'revision'>>

/**
 * `base` moved past this editor's own patches (`own`: their revisions by patchId) that follow it, in revision order, as
 * long as `log` holds no other patch between: an edit made against `base` was not made on top of another editor's
 * change stored after it, so their patch stops it. A patch of `log` with no revision is older than any revision.
 */
export function advancedBase(base: number, log: readonly Pick<EditPatch, 'patchId' | 'revision'>[], own: ReadonlyMap<string, number>): number {
  const steps: Array<{ revision: number; own: boolean }> = []
  for (const patch of log) {
    if (typeof patch.revision === 'number' && patch.revision > base && !own.has(patch.patchId)) steps.push({ revision: patch.revision, own: false })
  }
  for (const revision of own.values()) if (revision > base) steps.push({ revision, own: true })
  steps.sort((a, b) => a.revision - b.revision)
  let at = base
  for (const step of steps) {
    if (!step.own) break
    at = step.revision
  }
  return at
}

export class EditBases {
  private readonly drawnIds = new Set<string>()
  /** This editor's own patches its saves were answered with, by patchId: their revisions. */
  private readonly own = new Map<string, number>()
  private drawnRevision = 0
  private readonly staged = new Map<string, { revision: number; stamp: number }>()
  private stamps = 0

  /** A world loaded and drawn whole (a Place opened or switched to): every patch in it is drawn, and nothing is staged. */
  loaded(world: PatchLog): void {
    this.drawnIds.clear()
    this.own.clear()
    this.staged.clear()
    for (const patch of world.editPatches ?? []) this.drawnIds.add(patch.patchId)
    this.drawnRevision = currentPatchRevision(world)
  }

  /** The edits not saved were dropped (a Place switch): their revisions go with them. */
  clear(): void {
    this.staged.clear()
  }

  /** The revision of the patch log the editor has drawn: what a save made at once is made against. */
  get revision(): number {
    return this.drawnRevision
  }

  /** Whether the patch `patchId` is drawn: it was in the world loaded, answered this editor's save, or drawn since. */
  isDrawn(patchId: string): boolean {
    return this.drawnIds.has(patchId)
  }

  /**
   * The scans whose patches in `world` are not drawn yet, `own` (the patch the answer stored for this editor) aside.
   * `null` stands for every scan: a patch that names none, and a Thing's, which is drawn in each scan the Thing is in.
   */
  undrawnScans(world: PatchLog, own: OwnPatch | null = null): Array<string | null> {
    const scans = new Set<string | null>()
    for (const patch of world.editPatches ?? []) {
      if (patch.patchId === own?.patchId || this.drawnIds.has(patch.patchId)) continue
      scans.add(patch.scope === 'thing' || !patch.scanId ? null : patch.scanId)
    }
    return [...scans]
  }

  /**
   * Every patch of `world` is drawn now: the scans of those not drawn were drawn again, and `own`, the patch the answer
   * stored for this editor's save, is on screen already. Each staged revision moves past this editor's own patches as
   * advancedBase allows.
   */
  drew(world: PatchLog, own: OwnPatch | null = null): void {
    if (own) {
      this.drawnIds.add(own.patchId)
      if (typeof own.revision === 'number') this.own.set(own.patchId, own.revision)
    }
    for (const patch of world.editPatches ?? []) this.drawnIds.add(patch.patchId)
    this.drawnRevision = Math.max(this.drawnRevision, currentPatchRevision(world))
    let lowest = this.drawnRevision
    for (const entry of this.staged.values()) {
      entry.revision = advancedBase(entry.revision, world.editPatches ?? [], this.own)
      lowest = Math.min(lowest, entry.revision)
    }
    // An own patch no staged revision lies below cannot move one: a revision staged from now on is the drawn one.
    for (const [patchId, revision] of this.own) if (revision <= lowest) this.own.delete(patchId)
  }

  /**
   * An edit staged under `key`: made against the revision drawn now, or against the older one an edit staged under it
   * before still holds. Returns a stamp for forget.
   */
  stage(key: string): number {
    const stamp = ++this.stamps
    this.staged.set(key, { revision: this.staged.get(key)?.revision ?? this.drawnRevision, stamp })
    return stamp
  }

  /** The revision the edit staged under `key` was made against, or undefined when none is staged. */
  baseOf(key: string): number | undefined {
    return this.staged.get(key)?.revision
  }

  /** The edit staged under `key` is saved, or dropped. With `stamp`, only when nothing was staged under it since. */
  forget(key: string, stamp?: number): void {
    if (stamp === undefined || this.staged.get(key)?.stamp === stamp) this.staged.delete(key)
  }
}
