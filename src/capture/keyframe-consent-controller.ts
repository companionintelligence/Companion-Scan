/**
 * What the scanner does when a person says yes to sending camera frames, says no, or scans in a Place.
 *
 * The state, the words and the decisions are in ./keyframe-consent.ts. This ties them to the streamer
 * (./keyframes.ts), without touching the page: the dialog and the panel row (src/ui/keyframe-consent-ui.ts) call
 * it, and main.ts hands it the streamer and a few closures, so every rule here runs in a test with a fake streamer.
 *
 *   - A tap on Stream asks first when this device has not agreed (`requestStart`), and starts when it has.
 *   - The switch in the panel is the same answer, kept: on asks and starts; off withdraws and stops (`setSwitch`).
 *   - A scan starts streaming by itself only when this device has agreed (`autoStart`, decision D15). One on a device
 *     with no answer for the server in use asks, once (`askAtStart`): a yes to one server is not a yes to the next, and a
 *     walk that said nothing sent no photos and nobody knew.
 *   - Withdrawal stops at once, from wherever it comes, including another tab (the consent's own subscription) and a
 *     different Scan server saved on the device: the stream is abandoned without a drain, and the service worker's queued
 *     frames are dropped (`halt`). It stops whatever else goes wrong while it does: a payload that cannot be read, a close
 *     that fails.
 *   - "Delete frames this phone sent" is its own tap, after a confirm, and never a side effect of withdrawal. It stops a
 *     stream that is running first, because the session being sent is one of the sessions it deletes.
 *
 * Nothing here reads or sets anything but camera-frame streaming. A device that said no, or was never asked, scans,
 * calibrates, exports and uses the editor exactly as one that said yes.
 */
import type { HeldFramePort, KeyframeStreamer } from './keyframes.ts'
import {
  type DeleteSentFramesResult,
  deleteResultText,
  waitingDeletedText,
  waitingScansDeletedText,
  deleteSentFrames,
  dropQueuedKeyframeUploads,
  type DropScans,
  dropWaitingScans,
  type KeyframeConsent,
  type KeyframeSessionLedger,
  shouldAutoStartStreaming,
} from './keyframe-consent.ts'

/** What the finalize POST that closes a session carries: counts and a filename, never a picture. */
export type FinalizePayload = Parameters<KeyframeStreamer['stop']>[0]

/** The part of the streamer this uses, so a test passes a fake. `KeyframeStreamer` satisfies it. */
export interface StreamerPort {
  readonly active: boolean
  readonly isTransitioning: boolean
  start(): Promise<void>
  abandon(finalize?: FinalizePayload): Promise<void>
  /** Where the streamer puts a frame it could not send (./held-frames.ts). */
  held?: HeldFramePort | null
  /** What the store of those frames tells the streamer: how many wait of each session, and how many it has sent. */
  heldWaiting?(bySession: Readonly<Record<string, number>>): void
  heldSent?(bySession: Readonly<Record<string, number>>): void
  /** A sign-in may have happened, or another server was set. */
  retryNow?(serverChanged?: boolean): void
}

export interface ControllerDeps {
  consent: KeyframeConsent
  ledger: KeyframeSessionLedger
  streamer: StreamerPort
  /** The payload the finalize POST carries, read when a stream is abandoned. */
  finalizePayload: () => FinalizePayload
  /** Shows the consent words. Resolves true for Allow, false for anything else. */
  ask: () => Promise<boolean>
  /**
   * Asks before frames are deleted: how many sessions, whether a stream that is running will be stopped first, and how
   * many frames are still waiting on this device, which go too.
   */
  confirmDelete: (streaming: boolean, sessions: number, waiting: number) => boolean
  /** How many frames wait on this device to be sent. */
  waitingFrames?: () => Promise<number>
  /** True when another tab is the scanner: this page starts nothing. */
  readOnly: boolean
  /** Whether the scanner is running, so a switch turned on mid-scan has something to stream. */
  canStreamNow: () => boolean
  /** Drops the service worker's queued frames. Defaults to the real worker. */
  dropQueued?: () => Promise<number | null>
  /**
   * Deletes the frames kept for a sign-in: on a withdrawal, and by "Delete frames this phone sent". Resolves how many
   * frames that was.
   */
  dropHeld?: () => Promise<unknown>
  /**
   * Asked after `confirmDelete` is accepted: whether the saved scans made from the frames go too. Absent means no, so a
   * caller that does not offer the choice keeps the scans, as before.
   */
  confirmDeleteScans?: () => boolean
  /** Deletes the scans of these sessions that wait on this phone to be sent. Resolves how many. */
  dropScans?: DropScans
  /** Deletes the sessions in the ledger, and their scans when `withScans`. Defaults to the real server. */
  deleteSent?: (withScans: boolean) => Promise<DeleteSentFramesResult>
}

export class KeyframeConsentController {
  private readonly deps: ControllerDeps
  /** The stop the consent's own subscription started most recently, so a withdrawal that caused it can wait for it. */
  private subscribedHalt: Promise<number> | null = null

  constructor(deps: ControllerDeps) {
    this.deps = deps
    // Consent that stops being a yes stops the stream, wherever the change came from: this page's switch, another
    // tab's (the storage event calls consent.refresh()), or a different Scan server saved on the device.
    deps.consent.subscribe((state) => {
      if (state !== 'granted') this.subscribedHalt = this.halt()
    })
  }

  /**
   * A tap on Stream that would start sending. Asks first when this device has not agreed, and records the yes. Resolves
   * true when `start` ran, false when the person said no. A tap that stops a stream never comes here: stopping needs
   * no consent.
   */
  async requestStart(start: () => Promise<void>): Promise<boolean> {
    if (!this.deps.consent.granted) {
      if (!(await this.deps.ask())) return false
      this.deps.consent.grant()
    }
    await start()
    return true
  }

  /**
   * The switch in the panel. On records a yes (asking first) and, when the scanner is running and not already sending,
   * starts sending. Off records a no and stops at once, and `deleted` is told how many waiting frames went with it.
   * Resolves the state the switch ends in.
   */
  async setSwitch(on: boolean, deleted?: (frames: number) => void): Promise<'on' | 'off'> {
    if (!on) {
      // The withdrawal announces itself, and the subscription above stops the stream in that same call when the state
      // changed; when it did not (a device that was never asked), nothing has been stopped yet and this does it.
      this.subscribedHalt = null
      this.deps.consent.withdraw()
      const frames = await (this.subscribedHalt ?? this.halt())
      deleted?.(frames)
      return 'off'
    }
    if (!this.deps.consent.granted) {
      if (!(await this.deps.ask())) return 'off'
      this.deps.consent.grant()
    }
    if (!this.deps.readOnly && this.deps.canStreamNow() && !this.deps.streamer.active && !this.deps.streamer.isTransitioning) {
      await this.deps.streamer.start().catch((error) => console.warn('[keyframes] start after consent failed:', error))
    }
    return 'on'
  }

  /**
   * A scan has begun: stream by default (D15), but only on a device that has agreed. Resolves whether it started. A
   * device that has not agreed, or said no, starts nothing here (`askAtStart` is what asks).
   */
  autoStart(): boolean {
    const { consent, streamer, readOnly } = this.deps
    if (!shouldAutoStartStreaming({
      consent: consent.state,
      readOnly,
      streaming: streamer.active,
      transitioning: streamer.isTransitioning,
    })) return false
    void streamer.start().catch((error) => console.warn('[keyframes] automatic start failed:', error))
    return true
  }

  /**
   * A scan has begun on a device with no answer for the server in use: asks, and starts on a yes. Not now is remembered
   * for that server, so the next walk does not ask. Never on a read-only page, and never where a no was given. Resolves
   * whether it started.
   */
  async askAtStart(): Promise<boolean> {
    const { consent, streamer, readOnly, canStreamNow } = this.deps
    const free = () => !readOnly && canStreamNow() && !streamer.active && !streamer.isTransitioning
    if (!consent.mayAskAtStart || !free()) return false
    if (!(await this.deps.ask())) {
      consent.noteNotNow()
      return false
    }
    consent.grant()
    // The walk may have ended while the question was up.
    if (!free()) return false
    await streamer.start().catch((error) => console.warn('[keyframes] start after consent failed:', error))
    return streamer.active
  }

  /** Notes a session this device has opened, so its frames can be named for deletion later. */
  noteSession(sessionId: string): void {
    this.deps.ledger.add(sessionId)
  }

  /**
   * Stops sending now: the stream is abandoned (nothing queued is sent, the upload in flight is cancelled) and the
   * service worker's queue is emptied of frames. Safe to call again while it runs, and when nothing is sending. Resolves
   * how many kept frames a withdrawal deleted.
   *
   * Each call issues the stop itself and does not join one already running: that one may have begun before the person said
   * yes again, and a stream started since is not part of it. `abandon` and the worker's drop are both harmless to repeat
   * (a stream that is already closed is left as it is). The stop does not wait on anything that can fail: the payload the
   * finalize carries is read first, and if it cannot be read the stream is abandoned without one.
   */
  halt(): Promise<number> {
    let payload: FinalizePayload | undefined
    try {
      payload = this.deps.finalizePayload()
    } catch (error) {
      console.warn('[keyframes] could not read what the finalize carries; stopping without it:', error)
    }
    let stopping: Promise<void>
    try {
      stopping = this.deps.streamer.abandon(payload)
    } catch (error) {
      stopping = Promise.reject(error)
    }
    const dropping = (async () => {
      try {
        await (this.deps.dropQueued ?? (() => dropQueuedKeyframeUploads()))()
      } catch (error) {
        console.warn('[keyframes] could not drop queued frames:', error)
      }
    })()
    // Frames waiting for a sign-in go with a withdrawal. A change of server only stops this page sending: they stay
    // for the server that was to have them, and are sent there if the yes to it counts again.
    const forgetting = this.deps.consent.state === 'withdrawn' ? this.forgetHeld() : Promise.resolve(0)
    return Promise.all([
      forgetting,
      stopping.catch((error: unknown) => {
        console.warn('[keyframes] abandon failed:', error)
      }),
      dropping,
    ]).then(([deleted]) => deleted)
  }

  private async forgetHeld(): Promise<number> {
    try {
      const deleted = await this.deps.dropHeld?.()
      return typeof deleted === 'number' ? deleted : 0
    } catch (error) {
      console.warn('[keyframes] could not delete the frames kept for a sign-in:', error)
      return 0
    }
  }

  /**
   * "Delete frames this phone sent". Asks first, then names each session this device remembers sending to this server.
   * Resolves the line the person is told; the empty string when they declined. A stream that is running is stopped first:
   * the session being sent is one of the sessions deleted, and a stream left running would carry on into a session that
   * no longer exists. Deleting is never part of withdrawal: a person who only wants sending to stop keeps the
   * reconstruction of a room they still want.
   */
  async deleteSent(): Promise<string> {
    const { ledger, streamer } = this.deps
    const sessions = ledger.count
    if (sessions === 0) return this.nothingSent()
    const running = () => streamer.active || streamer.isTransitioning
    const waiting = await this.deps.waitingFrames?.() ?? 0
    if (!this.deps.confirmDelete(running(), sessions, waiting)) return ''
    return this.deleteAll(() => this.deps.confirmDeleteScans?.() === true)
  }

  /**
   * Settings' Delete photos this phone sent (docs/factory/29-footprint-redesign/0005): the same delete, with the scans
   * made from the frames, once Settings' own confirm has said yes to both. Resolves what to tell the person.
   */
  async deleteConfirmed(): Promise<string> {
    if (this.deps.ledger.count === 0) return this.nothingSent()
    return this.deleteAll(() => true)
  }

  private nothingSent(): string {
    const { ledger } = this.deps
    return deleteResultText({ deleted: 0, alreadyGone: 0, pending: 0, failed: 0, offline: false, elsewhere: ledger.elsewhere, forgotten: ledger.forgotten }, false)
  }

  /** Stops a stream, drops what waits and deletes what the ledger names. `withScans` is asked once the stream has stopped. */
  private async deleteAll(withScans: () => boolean): Promise<string> {
    const { ledger, streamer } = this.deps
    const running = () => streamer.active || streamer.isTransitioning
    // Frames not yet sent are this phone's frames too: they are not sent after it was asked to delete them. So they go
    // before the stop is waited for, which also cancels a send that is under way, and again after it, for what it kept.
    const halting = running() ? this.halt() : Promise.resolve(0)
    let kept = await this.forgetHeld()
    kept += await halting
    kept += await this.forgetHeld()
    const scans = withScans()
    // Before the server is asked, so that none of them is sent once it has deleted the rest.
    const unsent = scans ? await dropWaitingScans(ledger, this.deps.dropScans) : 0
    const result = await (this.deps.deleteSent ?? ((also: boolean) => deleteSentFrames(ledger, undefined, { withScans: also })))(scans)
    return [deleteResultText(result, true, scans), waitingDeletedText(kept), waitingScansDeletedText(unsent)].filter(Boolean).join(' ')
  }
}
