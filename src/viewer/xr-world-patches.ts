/**
 * The headset world editor's saves (src/viewer/xr-world.ts) with the revision check the desktop editor's saves make
 * (TAM-7, src/world/patch-revision.ts), and the page's view of the patches other editors store. xr-world.ts owns the
 * scene and the controllers; this file owns the order saves go out in, what a refused save does, and when the world is
 * read again. The page hands in fetch and the socket, so tests/unit/node/xr_world_patches.test.ts runs it in node.
 *
 * Saves go out one at a time, in the order the person made them, each with `baseRevision`: the revision of the world's
 * patch log the page had drawn when the person made the change (save), as the desktop editor stages its edits
 * (./edit-bases.ts). The page's own patches answered while a save waits move it on, but only while no other editor's
 * patch lies between (advancedBase): the server does not tell the page's own patch from another's, and a change made
 * before someone else's was drawn was not made on top of it. The page draws every patch of the world it holds: a save
 * answered with a world that holds another editor's patch the page has not drawn draws that world (`redraw`), with what
 * saves not answered yet change on top, and one that holds no such patch is held without drawing (`keep`), because the
 * screen shows the change already.
 *
 * A 409 that names conflicts means someone else changed the same field of the same Thing (its label, or where it is)
 * after that revision. The page takes the world the server answered with, or reads it again when the answer has none,
 * draws it, and says the Thing was changed elsewhere and reloaded (conflictCopy, ./edit-conflict.ts, says whose change
 * won). Saves still waiting that would write a refused field of the same Thing are dropped with it, because their value
 * was chosen on top of the refused one. Any other refusal or failure reverts the change, as before.
 *
 * The page follows `/events?world=<slug>` for `world-patched` (EVENT.WORLD_PATCHED). A patch another editor stored
 * reads the world again and draws it; what this page's saves change and have not had answered stays on top
 * (`unsaved`). An event heard while a save is out waits for its answer, so this page's own patch is not read back.
 * With sign-in on, /events needs a Companion session, which the world's link does not give: a browser without one is
 * refused the socket, and sees other editors' changes when a save of its own is answered or refused, or when the page
 * is opened again.
 */
import { EVENT } from '../shared/events.ts'
import { changedFields, conflictingFields, currentPatchRevision } from '../world/patch-revision.ts'
import type { EditPatch, WorldProject } from '../world/types.ts'
import { advancedBase } from './edit-bases.ts'
import { conflictCopy, readRefusalReply, type RefusalReply } from './edit-conflict.ts'

/** One change the page saves: the patch body, and how to take the change back off the screen. */
export interface HeadsetSave {
  /** The patches route's body, without `baseRevision`: save() adds the revision the change was made on. */
  body: Partial<EditPatch> & Pick<EditPatch, 'scope' | 'targetId'>
  /** Puts the screen back as it was before the change, when the save fails. */
  revert: () => void
  /** Said once it is saved. */
  doneText: string
  /**
   * The revision the page had drawn when the change began (revision()), for one made over a while: a grip, during which
   * a redraw leaves the gripped marker where the hand has it. Left out, the change is made on the revision drawn now.
   */
  base?: number | null
}

/** What the page lends the saver: its world, the server, and its screen. */
export interface HeadsetPatchHost {
  /** The world the page holds, or null before it is loaded. */
  world(): WorldProject | null
  /** POSTs a patch body (JSON text) to the patch route of the world `slug`. */
  post(slug: string, body: string): Promise<Response>
  /** Reads the world `slug` again. */
  load(slug: string): Promise<WorldProject>
  /** Opens a socket to the server path `path`. */
  connect(path: string): Promise<WebSocket>
  /** The scene's overlays changed on another device. */
  sceneChanged?(world: WorldProject, revision: number): void
  /**
   * Holds a world a save was answered with, without drawing it: the screen shows the change already, and the world holds
   * no other editor's patch the page has not drawn.
   */
  keep(world: WorldProject): void
  /** Holds and draws `world`, keeping on top what `unsaved` names. */
  redraw(world: WorldProject): void
  /** Says something on the page's status line. */
  status(text: string, tone?: 'info' | 'error'): void
  /** Runs `run` after `ms`; setTimeout when not given. */
  later?(run: () => void, ms: number): void
}

/** A save waiting or out, with the revision the page had drawn when its change was made (null: no world was held). */
type QueuedSave = HeadsetSave & { base: number | null }

/** How long the page waits before it opens the event socket again: the first wait, doubling up to the longest. */
export const RECONNECT_MS = { first: 3_000, longest: 30_000 } as const

/** How many of its own patches the page remembers, to know their events as its own. */
const OWN_PATCHES_KEPT = 64

/**
 * How many times one reload reads the world while each read comes back older than the world the page holds. A patch
 * heard of while it reads always reads once more.
 */
const RELOAD_TRIES = 3

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function errorMessage(error: unknown): string {
  if (typeof DOMException !== 'undefined' && error instanceof DOMException) return `${error.name}: ${error.message}`
  return error instanceof Error ? error.message : String(error)
}

/** What the person is told when their save lost to someone else's change and the world was read again. */
export function changedElsewhereCopy(fields: readonly string[], conflicts: readonly EditPatch[], serverSentence: string | null): string {
  return `Not saved: changed elsewhere, reloaded. ${conflictCopy(fields, conflicts, serverSentence)}`
}

export class HeadsetPatches {
  private readonly host: HeadsetPatchHost
  private readonly waiting: QueuedSave[] = []
  private sending: QueuedSave | null = null
  private running = false
  private draining: Promise<void> = Promise.resolve()
  /** The patchIds of this page's last saves, oldest first. */
  private readonly own: string[] = []
  /** The revisions of those of them the answer gave one, by patchId. */
  private readonly ownRevisions = new Map<string, number>()
  /** Patches heard of on the socket and not drawn yet. */
  private readonly heard = new Set<string>()
  private reloading: Promise<void> | null = null
  private reloadAgain = false
  private slug: string | null = null
  private opened = false
  private reconnectMs: number = RECONNECT_MS.first

  constructor(host: HeadsetPatchHost) {
    this.host = host
  }

  /**
   * Saves `save` after every save made before it, against the revision of the world the page holds now: the page has
   * drawn all of it (see the header), so that is the world the person made the change on.
   */
  save(save: HeadsetSave): void {
    const world = this.host.world()
    const drawn = world ? currentPatchRevision(world) : null
    // A change begun earlier moves on past the page's own patches answered since, as a waiting save does.
    const base = world && typeof save.base === 'number' ? advancedBase(save.base, world.editPatches ?? [], this.ownRevisions) : drawn
    this.waiting.push({ ...save, base })
    if (!this.running) this.draining = this.drain()
  }

  /** The revision of the world the page holds, which it has drawn (see the header), or null before it holds one. */
  revision(): number | null {
    const world = this.host.world()
    return world ? currentPatchRevision(world) : null
  }

  /** Settles once every save made so far is answered (and the reads that follow from it have started). */
  idle(): Promise<void> {
    return this.draining
  }

  /** Settles once the world read again for other editors' patches is drawn, or at once when none is being read. */
  reloaded(): Promise<void> {
    return this.reloading ?? Promise.resolve()
  }

  /**
   * The fields of `targetId` (changedFields' names: `label`, `transform`, ...) that saves not answered yet change. A
   * redraw keeps them as the person left them.
   */
  unsaved(targetId: string): Set<string> {
    const out = new Set<string>()
    for (const save of this.sending ? [this.sending, ...this.waiting] : this.waiting) {
      if (save.body.targetId === targetId) for (const field of changedFields(save.body)) out.add(field)
    }
    return out
  }

  /** Follows the world `slug`'s patches: one another editor stores reads the world again, and draws it. */
  follow(slug: string): void {
    if (this.slug !== null) return
    this.slug = slug
    void this.connect()
  }

  private async drain(): Promise<void> {
    this.running = true
    try {
      for (let next = this.waiting.shift(); next; next = this.waiting.shift()) {
        this.sending = next
        await this.send(next)
        this.sending = null
      }
    } finally {
      this.sending = null
      this.running = false
    }
    this.settle()
  }

  private async send(save: QueuedSave): Promise<void> {
    const world = this.host.world()
    const slug = world?.shareSlug ?? ''
    try {
      // The revision the page had drawn when the change was made (TAM-7), moved on by its own answered patches only.
      const body = save.base === null ? save.body : { ...save.body, baseRevision: save.base }
      const response = await this.host.post(slug, JSON.stringify(body))
      if (response.status === 409) {
        const reply = readRefusalReply(await response.text())
        if (reply.conflicts.length > 0) {
          await this.lostTo(save, slug, reply)
          return
        }
      }
      if (!response.ok) throw new Error(`the Scan server answered ${response.status}`)
      const payload = await response.json() as { patch?: EditPatch; world: WorldProject }
      this.remember(payload.patch)
      // A world read again for another editor's patch can be newer than this answer: the newer one is kept.
      const held = this.host.world()
      const newer = !held || currentPatchRevision(payload.world) >= currentPatchRevision(held)
      const log = (held && !newer ? held : payload.world).editPatches ?? []
      for (const waiting of this.waiting) if (waiting.base !== null) waiting.base = advancedBase(waiting.base, log, this.ownRevisions)
      if (newer) {
        // Another editor's patch the page has not drawn came with the answer: drawn now, or a change made next would be
        // made on top of a world the person never saw. Saves not answered yet stay on top (unsaved).
        if (held && this.undrawn(payload.world, held)) this.draw(payload.world)
        else this.host.keep(payload.world)
      }
      this.host.status(save.doneText)
    } catch (error) {
      save.revert()
      this.host.status(`Not saved, so the change was reverted: ${errorMessage(error)}.`, 'error')
    }
  }

  /**
   * A save someone else's change beat (a 409 naming conflicts): their world is drawn, with the refused field as they
   * left it, and the person is told. Saves still waiting that write a refused field of the same Thing go with it.
   */
  private async lostTo(save: HeadsetSave, slug: string, reply: RefusalReply): Promise<void> {
    this.sending = null
    const fields = conflictingFields(save.body, reply.conflicts)
    const dropped = this.waiting.filter((other) => other.body.targetId === save.body.targetId
      && other.body.scope === save.body.scope
      && [...changedFields(other.body)].some((field) => fields.includes(field)))
    if (dropped.length > 0) this.waiting.splice(0, this.waiting.length, ...this.waiting.filter((other) => !dropped.includes(other)))
    let world = reply.world
    if (!world) {
      try {
        world = await this.host.load(slug)
      } catch (error) {
        for (const other of [...dropped].reverse()) other.revert()
        save.revert()
        this.host.status(`Not saved: changed elsewhere, and reading it again failed (${errorMessage(error)}), so the change was reverted.`, 'error')
        return
      }
    }
    this.draw(world)
    this.host.status(changedElsewhereCopy(fields, reply.conflicts, reply.error), 'error')
  }

  private remember(patch: EditPatch | undefined): void {
    if (!patch?.patchId) return
    this.own.push(patch.patchId)
    if (typeof patch.revision === 'number') this.ownRevisions.set(patch.patchId, patch.revision)
    if (this.own.length > OWN_PATCHES_KEPT) this.ownRevisions.delete(this.own.shift()!)
  }

  /** Whether `answered` holds a patch newer than the world the page holds (`held`, drawn) that is not the page's own. */
  private undrawn(answered: WorldProject, held: WorldProject): boolean {
    const drawn = currentPatchRevision(held)
    return (answered.editPatches ?? []).some((patch) => typeof patch.revision === 'number' && patch.revision > drawn && !this.own.includes(patch.patchId))
  }

  private draw(world: WorldProject): void {
    this.host.redraw(world)
    for (const patch of world.editPatches ?? []) this.heard.delete(patch.patchId)
  }

  private async connect(): Promise<void> {
    if (this.slug === null) return
    let socket: WebSocket
    try {
      socket = await this.host.connect(`/events?world=${encodeURIComponent(this.slug)}`)
    } catch {
      this.reconnectLater()
      return
    }
    socket.addEventListener('open', () => {
      this.reconnectMs = RECONNECT_MS.first
      // Patches stored while the socket was closed were not heard: read the world once.
      if (this.opened) void this.reload()
      this.opened = true
    })
    socket.addEventListener('message', (event) => this.heardEvent(event.data))
    socket.addEventListener('close', () => this.reconnectLater())
  }

  private reconnectLater(): void {
    const wait = this.reconnectMs
    this.reconnectMs = Math.min(wait * 2, RECONNECT_MS.longest)
    const run = (): void => { void this.connect() }
    if (this.host.later) this.host.later(run, wait)
    else setTimeout(run, wait)
  }

  /** A message on the event socket: another editor's patch to this world is read once no save of this page's is out. */
  private heardEvent(data: unknown): void {
    let message: unknown
    try {
      message = JSON.parse(String(data))
    } catch {
      return
    }
    if (!isRecord(message)) return
    const world = this.host.world()
    if (!world || message['worldId'] !== world.worldId) return
    if (message['type'] === EVENT.SCENE_GRAPH_CHANGED && typeof message['revision'] === 'number') {
      this.host.sceneChanged?.(world, message['revision'])
      return
    }
    if (message['type'] !== EVENT.WORLD_PATCHED || typeof message['patchId'] !== 'string') return
    this.heard.add(message['patchId'])
    this.settle()
  }

  /** Reads the world again for the patches heard of that are not this page's own, once no save is out. */
  private settle(): void {
    if (this.running) return
    for (const patchId of this.own) this.heard.delete(patchId)
    if (this.heard.size === 0) return
    this.heard.clear()
    void this.reload()
  }

  /** Reads the world again and draws it. More heard while a read is out reads once more after it. */
  private reload(): Promise<void> {
    if (this.reloading) {
      this.reloadAgain = true
      return this.reloading
    }
    const slug = this.slug ?? this.host.world()?.shareSlug
    if (!slug) return Promise.resolve()
    this.reloading = (async () => {
      try {
        let stale = 0
        do {
          this.reloadAgain = false
          try {
            const world = await this.host.load(slug)
            const held = this.host.world()
            // Revisions only grow: a read that comes back older than the world a save of this page's was answered
            // with was served before that save, so it is read again rather than drawn over the save.
            if (held && currentPatchRevision(world) < currentPatchRevision(held)) {
              if (++stale < RELOAD_TRIES) this.reloadAgain = true
            } else {
              this.draw(world)
            }
          } catch {
            // The next event, or the next refused save, reads it again.
          }
        } while (this.reloadAgain)
      } finally {
        this.reloading = null
      }
    })()
    return this.reloading
  }
}
