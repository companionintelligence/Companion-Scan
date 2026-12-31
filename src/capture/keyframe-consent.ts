/**
 * Whether this device has agreed to send camera frames to its Scan server, and the words it agreed to.
 *
 * A keyframe is a photograph, taken while someone walks through a room, with the phone's pose. The scanner
 * streams them (src/capture/keyframes.ts) so that reconstruction jobs can build a 3D model, and decision D15
 * makes that stream default-on once the device has agreed: at first only for a scan in a Place (the prerequisite for
 * server registration), and since 2026-11-29, by the owner's decision, for every scan. A
 * photograph of the inside of a home is personal data, and Apple (5.1.1) and Google Play ask for the person's
 * consent before it is collected, an easy way to withdraw it, and no feature held back for saying no.
 *
 * ## The rules this module holds
 *
 *   - Sending frames needs this device's yes. The only thing that waits on it is sending frames. The scan, the
 *     export, the calibration, the editor and every other feature work the same with consent `unset` or
 *     `withdrawn`. Nothing in the app reads this to unlock or lock anything else (docs/operations/PRIVACY.md).
 *   - Default-on is conditional. A scan streams on its own only when consent is `granted`.
 *     Otherwise nothing starts. A walk on a device with no answer for the server in use asks, once for that server
 *     and those words; after Not now it is the person's tap that asks.
 *   - Stopping never needs consent. The tap that stops a stream, and withdrawal, always work.
 *   - Consent is per device and per browser profile (localStorage, `KEYFRAME_CONSENT_KEY`), and is for the words
 *     it was given for and the Scan server it was given for: the dialog names the server, so a yes to one is not a yes to
 *     another. When the words change in a way that changes what is sent or why (`KEYFRAME_CONSENT_COPY_VERSION`), or the
 *     app is pointed at a different Scan server, an older yes no longer counts and the person is asked again. A
 *     withdrawal stands whatever the version or the server: it is never turned back into a yes by a change.
 *   - A device whose storage is blocked keeps the person's answer for this page only, and asks again on the next.
 *
 * ## Withdrawal, and what happens to the frames already sent
 *
 * Turning it off stops sending at once: no frame waiting in the streamer or kept on the device (./held-frames.ts) is
 * sent, and the upload in flight is cancelled (KeyframeStreamer.abandon). Kept frames are deleted, as are any an earlier
 * build left in the offline queue (dropQueuedKeyframeUploads); a session's finalize, which holds no picture, is still
 * sent. The frames already on the server are not taken back by that, and the copy says so. They stay until the scan is
 * deleted (DELETE /scans/:filename removes its sessions), until the server's retention setting removes them, or
 * until the person taps "Delete frames this phone sent", which names each session this device remembers streaming to
 * this server (`KeyframeSessionLedger`) to DELETE /sessions/:id. The list is the phone's own and is not complete: it keeps
 * the newest sessions, it was not kept by earlier builds, and it is empty on a phone whose storage was cleared. What it
 * cannot name goes with its scan. Deleting is a separate tap, never a side effect of turning the switch off: frames a
 * scan was built from are that scan's data, and a person who only wants sending to stop should not lose the
 * reconstruction of a room they still want.
 *
 * Pure of the DOM, so the state machine and the copy are tested without a browser. The words are here, in one
 * place, so the dialog, the panel row and docs/operations/PRIVACY.md cannot drift apart.
 */
import { KEYFRAME_DEPTH_ENABLED } from './keyframe-depth-feature.ts'
import { MEMORY_KEEPS_COPY } from '../shared/memory-keep.ts'
import { KEYFRAME_ASKED_KEY, KEYFRAME_CONSENT_KEY, KEYFRAME_SESSIONS_KEY } from '../shared/storage-keys.ts'
import { SESSION_ID_RE } from '../shared/session-id.ts'
import { apiBase, apiUrl } from '../shared/api-base.ts'
import { DROP_QUEUED_KEYFRAMES_MESSAGE, dropQueuedKeyframeUploads } from '../shared/offline-queue.ts'
import { loginAsks } from '../ui/server-setting.ts'

/**
 * The version of the consent words. Raise it when the words change in a way that changes what is sent, where it
 * goes or what it is used for, so that a device that agreed to the old words is asked again. Version 1 covers:
 * camera photos with the phone's pose, to the Scan server, to build 3D models. Version 2 adds the depth a phone measured
 * with each photo, and is of the builds that send it (./keyframe-depth-feature.ts): the others send what they did, and
 * ask nobody again. When server registration (WP-15b slice 2) starts to use the frames to line scans up, that is a new
 * use and both go up.
 */
export const KEYFRAME_CONSENT_COPY_VERSION = consentCopyVersion(KEYFRAME_DEPTH_ENABLED)

export function consentCopyVersion(depth: boolean): number {
  return depth ? 2 : 1
}

export type KeyframeConsentState = 'unset' | 'granted' | 'withdrawn'

/** What is stored: the answer, when it was given, the version of the words it was given for, and the Scan server it named. */
export interface KeyframeConsentRecord {
  state: 'granted' | 'withdrawn'
  at: string
  copyVersion: number
  /** The origin of the Scan server the dialog named when the person said yes. Absent in a record made before servers were kept: that yes counts for none. */
  server?: string
}

/** The words of this build. */
export const KEYFRAME_CONSENT_COPY = consentCopy(KEYFRAME_DEPTH_ENABLED)

/** The words. Short and plain, and only what the code does. `depth`: the build sends what the phone measured with each photo. */
export function consentCopy(depth: boolean) {
  return {
    title: 'Send camera frames?',
    /** The line under the switch, always on screen: what is sent, where it goes, what for, and that it can stop. */
    line: depth
      ? 'While you scan, sends camera photos, where the phone was and how far away things are to your Scan server, to build 3D models. Turn it off any time.'
      : 'While you scan, sends camera photos and where the phone was to your Scan server, to build 3D models. Turn it off any time.',
    /** The rest of what the dialog says. */
    details: [
      'Photos can show people, screens and papers in the room.',
      'They go only to your Scan server. Turning this off stops sending at once.',
      'Frames already sent stay on your server until deleted.',
    ],
    allow: 'Allow',
    decline: 'Not now',
    /** Said once sending has stopped because of a withdrawal. */
    stopped: 'Stopped. Frames already sent stay on your server until deleted.',
    /** The switch's own label. */
    switchLabel: 'Send camera frames',
    /**
     * The first run's question (Your first room, src/ui/fp/first-run.ts): the same claims as the words above, with the
     * host the photos go to (firstRunWhere) and how to stop. Two Start buttons answer it, the same size and style, so no
     * is as easy as yes. With a yes already given to this server, one line replaces the block.
     */
    firstRun: {
      title: 'Send photos for 3D?',
      body: depth
        ? 'While you walk, your phone sends camera photos, where it stood and how far away things are to your server, which builds the room in 3D from them. Photos can show people, screens and papers.'
        : 'While you walk, your phone sends camera photos and where it stood to your server, which builds the room in 3D from them. Photos can show people, screens and papers.',
      allow: 'Start with photos for 3D',
      decline: 'Start without them',
      /** The same question asked during a walk, by More's Photos for 3D (A14): its yes, beside `decline` (Not now). */
      ask: 'Send photos for 3D',
      given: 'Photos for 3D are on. Change it in Settings.',
    },
  } as const
}

/** Same consent as firstRun.body when the headset supplies images. Tracking alone has no photos to send. */
export const HEADSET_PHOTO_CONSENT = 'If your headset provides camera images, it sends photos and its position to your server to build a 3D model. Photos can show people, screens and papers.'

/** Where the first run's photos go and how to stop them, naming the server's host. */
export function firstRunWhere(host: string, headset = false): string {
  const stop = headset ? 'To stop at any time, open More and choose Stop photos.' : 'To stop at any time, tap Sending on the camera.'
  return `They go only to ${host}. ${stop} Photos already sent stay on your server until you delete them.`
}

/**
 * What the confirm before deleting says. It says which frames: the sessions this phone remembers sending, because the list
 * is the phone's own. A stream that is running is stopped first, and the words say so.
 */
export function confirmDeleteText(input: { sessions: number; streaming: boolean; waiting?: number }): string {
  const sessions = input.sessions === 1 ? '1 scan session' : `${input.sessions} scan sessions`
  const waiting = !input.waiting ? ''
    : input.waiting === 1 ? ' The 1 camera frame still waiting on this phone is deleted too, unsent.'
      : ` The ${input.waiting} camera frames still waiting on this phone are deleted too, unsent.`
  return `Delete the camera frames from the ${sessions} this phone remembers sending to your server? This cannot be undone. Scans made from them keep what they have, but cannot be rebuilt.${waiting}${input.streaming ? ' Sending stops now.' : ''}`
}

/** What is said once the frames that were waiting on this phone have been deleted unsent; '' when there were none. */
export function waitingDeletedText(count: number): string {
  if (count === 0) return ''
  return count === 1 ? '1 camera frame still waiting on this phone was deleted, unsent.'
    : `${count} camera frames still waiting on this phone were deleted, unsent.`
}

/** The same for the scans made from the frames that were waiting on this phone. */
export function waitingScansDeletedText(count: number): string {
  if (count === 0) return ''
  return count === 1 ? '1 scan still waiting on this phone was deleted, unsent.'
    : `${count} scans still waiting on this phone were deleted, unsent.`
}

/**
 * The second question, asked once the person has agreed to delete the frames: whether the scans made from them go too.
 * Withdrawing a photo upload means the saved scan and its object crops go as well, which only the person can choose.
 */
export const CONFIRM_DELETE_SCANS_TEXT =
  `Also delete the scans made from these frames, with their object photos? Those still waiting on this phone go too. This cannot be undone. Choose Cancel to keep the scans. ${MEMORY_KEEPS_COPY}`

/** "Server: scan.example.ts.net": where the frames go, in the dialog, so the person can check it. */
export function serverLine(host: string): string {
  return `Server: ${host}`
}

/**
 * The origin of the Scan server the frames would go to: the address saved on this device in a native app, the build's, or
 * the page's own. Empty only where there is no page (a test). A consent and a list of sessions are for one of these.
 */
export function scanServerOrigin(): string {
  try {
    return apiBase() || globalThis.location?.origin || ''
  } catch {
    return ''
  }
}

/** The host of `origin`, as the person would recognise it. Falls back to the page's own host. */
export function serverHost(origin: string = scanServerOrigin()): string {
  try {
    return new URL(origin).host
  } catch {
    return globalThis.location?.host ?? ''
  }
}

// ── Persistence ─────────────────────────────────────────────────────────────

/** The part of localStorage this module uses, so a test can pass a stand-in. */
export interface ConsentStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

/** The page's localStorage, or null when the browser refuses it (a private window, blocked site data). */
export function deviceStorage(): ConsentStorage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

function parseRecord(raw: string | null): KeyframeConsentRecord | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<KeyframeConsentRecord> | null
    if (!parsed || (parsed.state !== 'granted' && parsed.state !== 'withdrawn')) return null
    if (typeof parsed.at !== 'string' || typeof parsed.copyVersion !== 'number') return null
    return {
      state: parsed.state,
      at: parsed.at,
      copyVersion: parsed.copyVersion,
      ...(typeof parsed.server === 'string' ? { server: parsed.server } : {}),
    }
  } catch {
    return null
  }
}

export interface KeyframeConsentOptions {
  storage?: ConsentStorage | null
  now?: () => Date
  /** The version of the words in force. Tests pass another to see an old yes stop counting. */
  copyVersion?: number
  /** The Scan server the frames would go to now. Defaults to the page's. A yes counts for the server it was given to only. */
  server?: () => string
}

type Listener = (state: KeyframeConsentState) => void

/** This device's answer. Read once, kept in step with other tabs through `refresh()`, and written on every change. */
export class KeyframeConsent {
  private readonly storage: ConsentStorage | null
  private readonly now: () => Date
  private readonly copyVersion: number
  private readonly server: () => string
  private record: KeyframeConsentRecord | null
  /** The state listeners were last told, so that a change of server, which changes no record, is still announced once. */
  private told: KeyframeConsentState
  /** The same as KEYFRAME_ASKED_KEY, for a device whose storage is blocked. */
  private askedHere: string | null = null
  private readonly listeners = new Set<Listener>()

  constructor(opts: KeyframeConsentOptions = {}) {
    this.storage = opts.storage === undefined ? deviceStorage() : opts.storage
    this.now = opts.now ?? (() => new Date())
    this.copyVersion = opts.copyVersion ?? KEYFRAME_CONSENT_COPY_VERSION
    this.server = opts.server ?? scanServerOrigin
    this.record = this.read()
    this.told = this.state
  }

  private read(): KeyframeConsentRecord | null {
    try {
      return parseRecord(this.storage?.getItem(KEYFRAME_CONSENT_KEY) ?? null)
    } catch {
      return null
    }
  }

  /**
   * `granted` only for a yes given to the words in force, for the Scan server in use. An older yes, or a yes given for
   * another server, reads as unset, so the person is asked again.
   */
  get state(): KeyframeConsentState {
    if (!this.record) return 'unset'
    if (this.record.state === 'withdrawn') return 'withdrawn'
    return this.record.copyVersion === this.copyVersion && this.record.server === this.server() ? 'granted' : 'unset'
  }

  get granted(): boolean {
    return this.state === 'granted'
  }

  /** What is stored, for a test or the privacy note's "when did I agree": null when nothing is. */
  get stored(): KeyframeConsentRecord | null {
    return this.record
  }

  private set(state: 'granted' | 'withdrawn'): boolean {
    this.record = { state, at: this.now().toISOString(), copyVersion: this.copyVersion, server: this.server() }
    let saved = true
    try {
      if (!this.storage) saved = false
      else this.storage.setItem(KEYFRAME_CONSENT_KEY, JSON.stringify(this.record))
    } catch {
      saved = false
    }
    this.announce()
    return saved
  }

  /**
   * Records a yes to the words in force, for the Scan server in use. Resolves false when this device would not keep it:
   * the yes then holds for this page only, and the person is asked again next time.
   */
  grant(): boolean {
    return this.set('granted')
  }

  /** Records a no. A device that cannot store it still stops: the answer holds for this page. */
  withdraw(): void {
    this.set('withdrawn')
  }

  /** What a walk that asked is remembered by: the words it asked with and the server it asked for. */
  private askedMark(): string {
    return `${this.copyVersion}|${this.server()}`
  }

  /**
   * Whether a walk may ask by itself: no answer for the server in use, and no walk was told Not now for it. A withdrawal
   * is an answer.
   */
  get mayAskAtStart(): boolean {
    if (this.state !== 'unset') return false
    if (this.askedHere === this.askedMark()) return false
    try {
      return this.storage?.getItem(KEYFRAME_ASKED_KEY) !== this.askedMark()
    } catch {
      return true
    }
  }

  /** A walk asked and was not told yes. Not an answer: nothing else reads it. */
  noteNotNow(): void {
    this.askedHere = this.askedMark()
    try {
      this.storage?.setItem(KEYFRAME_ASKED_KEY, this.askedHere)
    } catch {
      // Held for this page only: the next one asks again.
    }
  }

  /**
   * Reads the stored answer again and looks at the Scan server again, for a change made in another tab (the `storage`
   * event) or a different server saved on this device. Notifies when the state moved.
   */
  refresh(): void {
    this.record = this.read()
    this.announce()
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Tells listeners the state if it is not the one they were last told. */
  private announce(): void {
    const now = this.state
    if (now === this.told) return
    this.told = now
    for (const listener of [...this.listeners]) {
      try {
        listener(now)
      } catch (error) {
        console.warn('[keyframe-consent] listener threw:', error)
      }
    }
  }
}

// ── What a tap or a scan start does ─────────────────────────────────────────

export type StreamTapAction = 'ask-consent' | 'start' | 'stop' | 'ignore'

/**
 * What a tap on Stream does. A stream in progress is stopped, always: stopping needs no consent. A tap while the
 * streamer is opening or closing a session is ignored. Otherwise a tap starts it when this device has agreed, and
 * asks first when it has not.
 */
export function streamTapAction(input: { consent: KeyframeConsentState; streaming: boolean; transitioning: boolean }): StreamTapAction {
  if (input.transitioning) return 'ignore'
  if (input.streaming) return 'stop'
  return input.consent === 'granted' ? 'start' : 'ask-consent'
}

/**
 * Whether a scan starts streaming without a tap (D15): only on a device that has agreed, in a Place or not, never on
 * a read-only page (another tab is the scanner), and never over a session that is already opening or open. Anything
 * else starts nothing. Nothing else in the scanner reads this.
 */
export function shouldAutoStartStreaming(input: {
  consent: KeyframeConsentState
  readOnly: boolean
  streaming: boolean
  transitioning: boolean
}): boolean {
  return input.consent === 'granted' && !input.readOnly && !input.streaming && !input.transitioning
}

// ── The sessions this device streamed to ────────────────────────────────────

/**
 * The newest sessions kept. A phone that streams twenty sessions a room and scans every day fills this in a month.
 * Adopted, not measured (ADR 0005 rule 5): it bounds a localStorage value, and a session beyond it can still be
 * deleted with its scan. How many were let go is counted, so the person is told that the list is not the whole story.
 */
export const KEYFRAME_LEDGER_LIMIT = 500

interface LedgerEntry {
  id: string
  /** The origin of the Scan server the session was opened on, or '' for one noted before servers were kept. */
  server: string
  /** The id this phone gave the session, where a server too old to be told one filed it under `id` (./held-frames.ts). */
  of?: string
}

interface LedgerRecord {
  entries: LedgerEntry[]
  /** How many older sessions the limit has let go of, which this phone can no longer name. */
  forgotten: number
}

/**
 * The capture sessions this device streamed frames to, and which Scan server each was on, so that "Delete frames this phone
 * sent" can name them to the server that holds them. Device-local, like the consent: nothing about which phone sent
 * which session is kept on the server. A session is deleted from the server it was sent to only: asking another server
 * to delete it would hear "not found" and say it was done. A phone whose storage was cleared cannot name what it sent,
 * and neither can one that streamed before this list was kept; those go with their scans, with the retention setting
 * or through the server's own tools.
 */
export class KeyframeSessionLedger {
  private readonly storage: ConsentStorage | null
  private readonly limit: number
  private readonly server: () => string

  constructor(opts: { storage?: ConsentStorage | null; limit?: number; server?: () => string } = {}) {
    this.storage = opts.storage === undefined ? deviceStorage() : opts.storage
    this.limit = opts.limit ?? KEYFRAME_LEDGER_LIMIT
    this.server = opts.server ?? scanServerOrigin
  }

  /** What is stored. Anything that is not a session id is dropped; the first build wrote `{ v: 1, ids }`, with no server. */
  private read(): LedgerRecord {
    try {
      const parsed = JSON.parse(this.storage?.getItem(KEYFRAME_SESSIONS_KEY) ?? 'null') as {
        ids?: unknown
        entries?: unknown
        forgotten?: unknown
      } | null
      const raw: unknown[] = Array.isArray(parsed?.entries) ? parsed.entries : Array.isArray(parsed?.ids) ? parsed.ids.map((id) => ({ id, server: '' })) : []
      const byId = new Map<string, LedgerEntry>()
      for (const item of raw) {
        const entry = item as Partial<LedgerEntry> | null
        if (!entry || typeof entry.id !== 'string' || !SESSION_ID_RE.test(entry.id)) continue
        byId.delete(entry.id)
        const of = typeof entry.of === 'string' && SESSION_ID_RE.test(entry.of) ? { of: entry.of } : {}
        byId.set(entry.id, { id: entry.id, server: typeof entry.server === 'string' ? entry.server : '', ...of })
      }
      const forgotten = typeof parsed?.forgotten === 'number' && Number.isFinite(parsed.forgotten) && parsed.forgotten > 0 ? Math.floor(parsed.forgotten) : 0
      return { entries: [...byId.values()], forgotten }
    } catch {
      return { entries: [], forgotten: 0 }
    }
  }

  private write(record: LedgerRecord): void {
    try {
      if (record.entries.length === 0 && record.forgotten === 0) this.storage?.removeItem(KEYFRAME_SESSIONS_KEY)
      else this.storage?.setItem(KEYFRAME_SESSIONS_KEY, JSON.stringify({ v: 2, entries: record.entries, forgotten: record.forgotten }))
    } catch { /* a blocked store keeps nothing: the frames can still be deleted with their scan */ }
  }

  /** Whether a session noted on `entryServer` is one this server holds. One noted before servers were kept is taken to be. */
  private isHere(entry: LedgerEntry): boolean {
    return entry.server === '' || entry.server === this.server()
  }

  /** The ids of the sessions on the Scan server in use, oldest first. */
  ids(): string[] {
    return this.read().entries.filter((entry) => this.isHere(entry)).map((entry) => entry.id)
  }

  /** How many remembered sessions were sent to another Scan server, which this phone cannot delete from here. */
  get elsewhere(): number {
    return this.read().entries.filter((entry) => !this.isHere(entry)).length
  }

  /** How many older sessions the limit let go of: sent from this phone, but no longer named by it. */
  get forgotten(): number {
    return this.read().forgotten
  }

  /**
   * Notes a session this device has opened on the Scan server in use, with the walk it is `of` where that server gave it an id
   * of its own. Not a session id: ignored. Beyond the limit the oldest are let go and counted.
   */
  add(sessionId: string, of?: string): void {
    if (!SESSION_ID_RE.test(sessionId)) return
    const record = this.read()
    const entries = record.entries.filter((entry) => entry.id !== sessionId)
    entries.push({ id: sessionId, server: this.server(), ...(of ? { of } : {}) })
    const letGo = Math.max(0, entries.length - this.limit)
    this.write({ entries: entries.slice(letGo), forgotten: record.forgotten + letGo })
  }

  remove(sessionIds: readonly string[]): void {
    const gone = new Set(sessionIds)
    const record = this.read()
    this.write({ entries: record.entries.filter((entry) => !gone.has(entry.id)), forgotten: record.forgotten })
  }

  /** The id a server too old to be told one gave this phone's session `sessionId`, or undefined for one it has under that id. */
  filedAs(sessionId: string): string | undefined {
    return this.read().entries.find((entry) => entry.of === sessionId)?.id
  }

  /** How many sessions on the Scan server in use this phone remembers. One with two ids is one. */
  get count(): number {
    return new Set(this.read().entries.filter((entry) => this.isHere(entry)).map((entry) => entry.of ?? entry.id)).size
  }
}

/**
 * Longest one DELETE of a session may take before it counts as unreachable, in ms. Adopted, not measured (ADR 0005
 * rule 5): removing a session of a few hundred JPEGs is a directory removal on the server, and a link that does not
 * answer in this long is not going to.
 */
const DELETE_TIMEOUT_MS = 15_000

/** What the delete route's own 404 says of a session it does not have (server/session_deletion.ts). */
const SESSION_NOT_FOUND = 'Session not found'

/** The JSON object a reply carries, or null. */
async function replyObject(response: Response): Promise<Record<string, unknown> | null> {
  const body: unknown = await response.json().catch(() => null)
  return typeof body === 'object' && body !== null ? body as Record<string, unknown> : null
}

export interface DeleteSentFramesResult {
  /** Sessions the server removed. */
  deleted: number
  /** Sessions the server no longer had, which is as good as deleted. */
  alreadyGone: number
  /** Of the deleted ones, asked for with their scans, those whose server kept the scans: one from before `?withScans`. */
  scansKept?: number
  /**
   * Saved scans made from the frames that the server kept because this phone may not delete them (its 422): deleting a scan
   * needs an editor of its Place, which this phone is not where the server asks for one. Asking again changes nothing.
   */
  scansRefused?: number
  /** Scans the server kept because another account owns them. */
  scansOfOthers?: number
  /**
   * Sessions the server has taken on but not yet removed (202): a job was still reading their frames, and they go as soon as
   * it has ended. They stay on the list, so the next press asks again, and are counted as deleted once the server says 404.
   */
  pending: number
  /** Sessions the server refused or could not remove, or whose answer never came. */
  failed: number
  /**
   * True when the server could not be reached: nothing past the first miss was tried. `sign-in` when a login in front of
   * the server turned the request away (`loginAsks`), which it would do to the rest too.
   */
  offline: boolean | 'sign-in'
  /** Sessions this phone sent to another Scan server: not asked about here, and kept on the list. */
  elsewhere: number
  /** Older sessions this phone no longer names. */
  forgotten: number
}

/** Deletes the scans of these sessions that wait on this phone to be sent (scan-outbox.ts discardSessions). Resolves how many. */
export type DropScans = (sessionIds: readonly string[]) => Promise<number>

/**
 * Drops the waiting scans of the sessions `deleteSentFrames` is about to ask for with their scans. When it can't, the rest is
 * still deleted: the server refuses a scan of a walk it deleted with its scans (server/withdrawn_sessions.ts).
 */
export async function dropWaitingScans(ledger: KeyframeSessionLedger, drop: DropScans | undefined): Promise<number> {
  try {
    return await drop?.(ledger.ids()) ?? 0
  } catch (error) {
    console.warn('[keyframes] could not delete the scans waiting on this phone:', error)
    return 0
  }
}

/**
 * Asks the server in use to delete each session this phone sent to it. A session that is gone is done, and only the delete
 * route's own 404 says so: a server from before the route answers every DELETE with a plain 404 and has removed nothing,
 * so its sessions count as failed and stay. One the server has taken on but must finish once a job reading it has ended
 * (202) is not done yet: it stays, and is asked about again on the next press. One the server will not delete because it
 * is a scan's own source (409) is dropped from the ledger and counted as failed: it is not this phone's streamed frames
 * and is deleted with its scan. With its scans, one whose scans the server kept because this phone may not delete them
 * (422, listed in `kept`) is dropped too: its frames are deleted or were gone already. Asking again would only be refused
 * again. A network failure stops the run, so an offline phone does not wait out a timeout per session. So does a login in
 * front of the server that asks for a sign-in. What the server removed or no longer had leaves the ledger; the rest stays
 * for a retry. Sessions sent to another Scan server are not asked about, and stay.
 */
export async function deleteSentFrames(
  ledger: KeyframeSessionLedger,
  fetchFn: typeof fetch = (input, init) => fetch(input, init),
  options: { withScans?: boolean } = {},
): Promise<DeleteSentFramesResult> {
  const result: DeleteSentFramesResult = { deleted: 0, alreadyGone: 0, pending: 0, failed: 0, offline: false, elsewhere: ledger.elsewhere, forgotten: ledger.forgotten }
  const done: string[] = []
  for (const sessionId of ledger.ids()) {
    // Counted under the id the server gave it. Asked for under the phone's own too, which its scan names.
    const counted = ledger.filedAs(sessionId) === undefined ? 1 : 0
    // ?withScans=1 also removes every scan made from the session's frames, and their object crops (server/main.ts).
    const query = options.withScans ? '?withScans=1' : ''
    const silent = AbortSignal.timeout(DELETE_TIMEOUT_MS)
    let response: Response | null = null
    try {
      response = await fetchFn(apiUrl(`/sessions/${encodeURIComponent(sessionId)}${query}`), { method: 'DELETE', signal: silent })
    } catch {
      result.offline = true
    }
    // A login answers at once, so there is none to ask about where nothing did in all that time.
    if (!silent.aborted && await loginAsks(response?.status ?? 0)) result.offline = 'sign-in'
    if (!response || result.offline) break
    if (response.status === 202) {
      // Hidden on the server from now on, and deleted when the job reading it has ended: kept, to be asked about again.
      result.pending += 1
    } else if (response.ok) {
      result.deleted += counted
      done.push(sessionId)
      const scans = options.withScans ? (await replyObject(response))?.['scans'] : undefined
      // A server from before ?withScans ignores it: the frames go, the scans stay, and its reply lists no scans.
      if (options.withScans && !Array.isArray(scans)) result.scansKept = (result.scansKept ?? 0) + 1
      // A scan another account made from the frames stays theirs, listed with a 403: not said to be deleted.
      const others = Array.isArray(scans)
        ? scans.filter((scan: unknown) => (scan as { status?: unknown } | null)?.status === 403).length
        : 0
      if (others > 0) result.scansOfOthers = (result.scansOfOthers ?? 0) + others
    } else if (response.status === 404 && (await replyObject(response))?.['error'] === SESSION_NOT_FOUND) {
      result.alreadyGone += counted
      done.push(sessionId)
    } else if (response.status === 409) {
      result.failed += 1
      done.push(sessionId)
    } else if (response.status === 422 && options.withScans) {
      const body = await replyObject(response)
      const kept = body?.['kept']
      if (Array.isArray(kept) && kept.length > 0) {
        const others = kept.filter((scan: unknown) => (scan as { reason?: unknown } | null)?.reason === 'scan-owner').length
        if (others > 0) result.scansOfOthers = (result.scansOfOthers ?? 0) + others
        if (kept.length > others) result.scansRefused = (result.scansRefused ?? 0) + kept.length - others
        done.push(sessionId)
        if (body?.['frames'] === 'deleted') result.deleted += 1
        else if (body?.['frames'] === 'gone') result.alreadyGone += 1
        else result.failed += 1 // a headset's capture, whose frames stay with its scan
      } else {
        result.failed += 1
      }
    } else {
      result.failed += 1
    }
  }
  ledger.remove(done)
  return result
}

/**
 * What is left out of "Delete frames this phone sent", in words, or '' when nothing is. Always on screen beside the button, and
 * the last words of what it reports: the list is this phone's own, so it is said what it does not hold.
 */
export function ledgerNote(input: { elsewhere: number; forgotten: number }): string {
  const parts: string[] = []
  if (input.elsewhere > 0) parts.push(`${input.elsewhere} sent to another Scan server (delete them there)`)
  if (input.forgotten > 0) parts.push(`${input.forgotten} older than this phone keeps a list of`)
  return parts.length === 0 ? '' : `Not on this list: ${parts.join(', ')}. Frames not on the list go when their scan is deleted.`
}

/** What the person is told after "Delete frames this phone sent". `hadAny` is whether this phone remembered any sessions on this server. */
export function deleteResultText(result: DeleteSentFramesResult, hadAny: boolean, withScans = false): string {
  const note = ledgerNote(result)
  const tail = note ? ` ${note}` : ''
  if (!hadAny) {
    return `This phone does not remember sending frames to this server. Frames sent by another phone, or before this phone kept a list, go when their scan is deleted.${result.elsewhere > 0 ? ` ${ledgerNote({ elsewhere: result.elsewhere, forgotten: 0 })}` : ''}`
  }
  // Not "deleted": the server has only taken these on (202), and says 404 once they are gone.
  const waiting = result.pending > 0 ? ` ${pendingText(result.pending, withScans)}` : ''
  const others = result.scansOfOthers ?? 0
  const kept = (result.scansKept ? ' The saved scans are still on your server, which cannot delete them with their frames.' : '') +
    (result.scansRefused ? ` ${refusedText(result.scansRefused)}` : '') +
    (others === 1 ? ' Another account owns 1 saved scan. It remains on your server.' : '') +
    (others > 1 ? ` Other accounts own ${others} saved scans. They remain on your server.` : '')
  if (result.offline) {
    const why = result.offline === 'sign-in' ? 'Your server asks you to sign in again.' : 'Could not reach your server.'
    return `${why} Nothing more was deleted.${kept}${waiting}${tail}`
  }
  const removed = result.deleted + result.alreadyGone
  if (result.failed > 0) return `Deleted ${removed}. ${result.failed} could not be deleted. Try again.${kept}${waiting}${tail}`
  if (removed === 0 && result.pending > 0) return `${pendingText(result.pending, withScans)}${tail}`
  const what = withScans && !result.scansKept && !result.scansRefused && !others ? 'the frames and saved scans' : 'the frames'
  return (removed === 1 ? `Deleted ${what} from 1 scan session on your server.` : `Deleted ${what} from ${removed} scan sessions on your server.`) + kept + waiting + tail
}

/** What is said of saved scans the server kept because this phone may not delete them (its 422). */
function refusedText(scans: number): string {
  return scans === 1
    ? '1 saved scan made from them is still on your server: deleting it needs an editor of its Place.'
    : `${scans} saved scans made from them are still on your server: deleting them needs an editor of their Place.`
}

/**
 * What is said of sessions the server answered 202 for: hidden now, and deleted when the job reading them has ended. With their
 * scans it can also be a scan of them that a job works on, or one that is still arriving.
 */
function pendingText(pending: number, withScans: boolean): string {
  const sessions = pending === 1 ? '1 scan session' : `${pending} scan sessions`
  if (withScans) return `What is left of ${sessions} is hidden on your server and will be deleted as soon as the server has finished with it. Press again to check.`
  return `The frames from ${sessions} are hidden on your server and will be deleted when the job reading them ends. Press again to check.`
}

// ── The service worker's offline queue ──────────────────────────────────────

export { DROP_QUEUED_KEYFRAMES_MESSAGE, dropQueuedKeyframeUploads }

// ── What the panel row says ─────────────────────────────────────────────────

/** The counters a streamer reports. */
export interface StreamCounts {
  sent: number
  skipped: number
  failed: number
}

/**
 * The line under the switch that says what is happening now. "Skipped" is a frame the phone did not send because
 * uploads were behind: coverage thins when it is not zero, and the person is told. "Failed" is a frame the server
 * did not take.
 */
export function keyframeStatusText(input: {
  state: KeyframeConsentState
  streaming: boolean
  counts: StreamCounts
  offline: boolean
  /** Frames kept on this device to send later (./held-frames.ts). */
  held?: number
  /** Those frames are being sent now. */
  sending?: boolean
  /** The server refused the last frame or start for sign-in. */
  signInNeeded?: boolean
}): string {
  if (input.state !== 'granted') return 'Keyframe sharing is off. Server recognition can still send images when enabled.'
  const held = input.held ?? 0
  const waiting = held > 0 ? ` ${held} ${held === 1 ? 'frame is' : 'frames are'} waiting, deleted unsent the next time you open the app.` : ''
  if (!input.streaming) {
    const idle = input.signInNeeded ? 'On. Not sending: sign in to send camera frames.' : 'On. Not sending right now.'
    return `${input.sending && held > 0 ? 'On. Sending the frames kept on this phone.' : idle}${waiting}`
  }
  const { sent, skipped, failed } = input.counts
  const parts = [`${sent} sent`]
  if (skipped > 0) parts.push(`${skipped} skipped`)
  if (failed > 0) parts.push(`${failed} failed`)
  const lead = input.signInNeeded ? 'Sign in to send frames' : `Sending frames${input.offline ? ' (server not answering)' : ''}`
  return `${lead}. ${parts.join(', ')}.${waiting}`
}
