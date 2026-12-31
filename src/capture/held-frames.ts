/**
 * Camera frames that could not be sent, kept on this device until they can be.
 *
 * The streamer (./keyframes.ts) hands a frame here when the server wants a sign-in or gives no answer, and the finalize
 * of its session with it, or by itself when only that was not taken. They are sent once the server takes them: the frames
 * first, then the finalize, so that the server counts them. A frame sent twice is written once, because the server files
 * it under its index (server/wp-a-keyframes.ts). A walk that began with no server has a session only this device knows, so
 * it is opened there, under the id its frames already carry, before the first of them is sent. The offline queue
 * (public/sw.js, ../page-upload-queue.ts) carries no frame.
 *
 * They are photographs of the inside of a home, so the rules are stricter than that queue's:
 *  - kept for the run of the app that captured them (../shared/app-launch.ts): once the app has been opened again they
 *    are deleted, unsent;
 *  - sent only by an open page of the app;
 *  - at most MAX_HELD_FRAMES of them, and nothing for longer than MAX_HELD_AGE_MS;
 *  - sent only to the Scan server they were taken for, and only while this device still agrees to send frames to it;
 *  - sent only for the account their walk was taken for, as its scan is (./scan-outbox.ts). Kept with no account named (the
 *    server gave no answer as the walk began, or an earlier build kept them), only where the server has no accounts or has
 *    the walk as this account's own: a later sign-in never says whose they are;
 *  - deleted, not sent, when that agreement is withdrawn, and by "Delete frames this phone sent", but for another account's;
 *    and so is any an earlier build put in the offline queue, as a page of the app starts.
 * They have a database of their own. A walk's frames would push everything else out of the queue's few places, and
 * the queue reads every row it holds at once, which is too much memory for hundreds of photographs. Here an id says
 * when a row was kept, what it is, which frame or session it is of, in which run of the app and for which server and
 * account, so counting and choosing read no picture. A finalize holds no picture, so it is neither deleted with the frames nor
 * held back for want of the agreement: it closes its session with the count of those the server has, and names the
 * session's scan, so that deleting the scan takes its frames.
 */
import { MAX_HELD_AGE_MS, SIGN_IN_STATUSES, dropQueuedFrames, forgetQueuedPictures } from '../page-upload-queue.ts'
import { appLaunch } from '../shared/app-launch.ts'
import { apiCredentials, capturePlaceRequest, isNativeShell, sendNativeQueueRequest } from '../shared/api-base.ts'
import { checkReplay } from './frame-receipt.ts'
import { isQueuedOffline } from '../shared/offline-queue.ts'
import { placeOwnerHeaders, sameDestination, type ScanDestination } from '../shared/scan-destination.ts'
import { HELD_FRAMES_DB_NAME } from '../shared/storage-keys.ts'

/**
 * The most frames kept: as many as SplatKit trains on, which is a whole walk begun with no server, at some 100 to 200 MB of
 * clean photos. The streamer thins what it takes once half of them wait (DENSE_KEYFRAMES_HELD, ./keyframes.ts).
 */
export const MAX_HELD_FRAMES = 600
/** How often the page tries what it holds. */
export const HELD_FRAMES_RETRY_MS = 60_000
const SEND_TIMEOUT_MS = 20_000
const STORE_NAME = 'records'

/** Why frames wait: a sign-in, a server that gave no answer, one that answered with something else, or no account to send them for. */
export type WaitReason = 'sign-in' | 'offline' | 'server' | 'account'

/** A frame as the streamer hands it over. */
export interface FrameToHold {
  /** Bind an enrolled walk to its original account, even if a photo was never sent. */
  receiptOwner?: string
  /** Depth or never attempted. A JPEG receipt cannot release it. */
  uploadOnly?: boolean
  sessionId: string
  index: number
  image: Blob
  /** The same picture as bytes, where the caller has them: all a page being left can store without waiting for anything. */
  imageBytes?: ArrayBuffer
  meta: Record<string, unknown>
  depth?: { blob: Blob, meta: unknown, bytes?: ArrayBuffer }
  /** What stopped it going now. A sign-in, where none is named. */
  why?: WaitReason
  /** The Scan server its session is on, with its account (`serverNow`). The one in use and no account, where none is named. */
  server?: string
  /** When it was kept, where the caller writes it more than once (`holdFrameNow`): the same record each time. */
  at?: number
  /** Its session began with no server, so the server may not have it yet: it is opened before this is sent. */
  unopened?: boolean
}

/**
 * A picture is bytes. Written as the Blob it was taken as only where it must be written at once and nothing has read it (a
 * Blob is read when it is stored, which a page that is closing may not outlive): the next page sends either.
 */
export type HeldRecord = { id: string, sessionId: string, receiptOwner?: string } & (
  | { index: number, image: ArrayBuffer | Blob, meta: string, unopened?: true, uploadOnly?: boolean, depth?: { bytes: ArrayBuffer | Blob, meta: string } }
  | { finalize: string }
)

/** Where records are kept. Each call is its own transaction. */
export interface HeldStore {
  put(record: HeldRecord): Promise<void>
  get(id: string): Promise<HeldRecord | undefined>
  keys(): Promise<string[]>
  delete(id: string): Promise<void>
  /**
   * Starts writing a record in this turn, and says whether it could: for a page that is being left, where nothing that
   * waits for anything is certain to run. The write finishes if the browser lets it.
   */
  putNow?(record: HeldRecord): boolean
  /** Gets ready for `putNow`, which needs a connection already open. */
  warm?(): void
}

/**
 * What waits: how many frames, how many of them for the server in use, and the other servers' names. Frames that wait on the
 * server in use for another account than the one signed in are left out, as another account's scans are.
 */
export interface HeldSummary {
  count: number
  here: number
  elsewhere: string[]
  /** True when a wait begins, and when it turns into one for a sign-in, so it is said once and not for every frame. */
  added: boolean
  /** Why those for the server in use wait, or 'consent' where this device does not agree to send to it. */
  why: WaitReason | 'consent'
  /** How many wait of each session. */
  sessions: Readonly<Record<string, number>>
}

export interface HeldFramesOptions {
  store: HeldStore
  /** Whether this device agrees to send camera frames to the server in use. */
  consent: () => 'granted' | 'withdrawn' | 'unset'
  /** The origin of the Scan server in use. */
  server: () => string
  /** Whose photos these are (../shared/scan-destination.ts). Null where nobody can say. */
  account: {
    /** The account the walk is taken for: the one its scan is bound to. */
    walk: () => Promise<ScanDestination | null>
    /** The account signed in now, asked of the server. */
    now: () => Promise<ScanDestination | null>
    /** What it last answered, while nothing on this page has changed since. */
    last: () => ScanDestination | null
  }
  /** What this phone sent, by its walks' ids: where the id a server chose for one is kept, past this page. */
  ledger?: { add(sessionId: string, of: string): void, filedAs(sessionId: string): string | undefined }
  /** The run of the app there is now (`appLaunch().run()`). A frame kept in another was captured before it. */
  run: () => Promise<string>
  /** The same, at once, or null when it is not known yet: for a page that is being left (`appLaunchNow()`). */
  runNow?: () => string | null
  /** The address of a path on it (`apiUrl`). */
  url: (path: string) => string
  fetch?: (input: string, init: RequestInit) => Promise<Response>
  /** Headers for every send, such as the one that keeps the offline queue out of it. */
  headers?: () => Record<string, string>
  now?: () => number
  onChange?: (held: HeldSummary) => void
  /**
   * What still waits, while a pass is sending, and how many the server has taken in it so far: said of the count alone,
   * until the pass ends.
   */
  onProgress?: (held: Pick<HeldSummary, 'here' | 'sessions'> & { accepted: number }) => void
  /** The frames kept that have now been sent, counted by the session each was taken in. */
  onSent?: (bySession: Readonly<Record<string, number>>) => void
  /** No more frames are kept. Said once, until some are sent. */
  onFull?: () => void
  /** Frames given up: the app was closed, they waited too long, or the server will never take them. */
  onDropped?: (count: number, why: 'closed' | 'expired' | 'rejected') => void
}

/** 'sent' and 'gone' are finished with; 'rejected' is given up; 'wait' keeps everything for a later pass. */
type Answer = 'sent' | 'gone' | 'rejected' | 'wait'
/** ...and why a wait, where a request was made and says, and whether it is that walk's alone. */
interface Answered { answer: Answer, why?: WaitReason, walkOnly?: boolean }
/** The answers that are about one walk: it is another account's, or its record on the server is damaged. The others are still sent. */
const WALK_ONLY_STATUSES = [403, 500, 503]

/**
 * What a record's id says: `<when>|<frame or end>|<tag>|<run>|<server>|<account>`. The tag of a frame is `<session>.<index>`,
 * and of a finalize its session. The account and its bar are left out where the server has none, and by earlier builds. Such a
 * build takes an account for a part of the server's name, so it sends none that has one.
 */
interface KeyParts { id: string, at: number, kind: 'frame' | 'end', tag: string, run: string, server: string, owner: string }

function partsOf(id: string): KeyParts {
  const [at, kind, tag = '', run = '', server = '', owner = ''] = id.split('|')
  return { id, at: Number(at), kind: kind === 'end' ? 'end' : 'frame', tag, run, server, owner }
}

/** An account in an id: its subject and, behind a Hub, its login on this device. Empty on a server with no accounts. */
function ownerTag({ subject, hubScope }: ScanDestination): string {
  return subject === null && !hubScope ? '' : encodeURIComponent(JSON.stringify([subject, hubScope]))
}

/** In an account's place in an id, where nobody could say whose the walk is. */
const UNKNOWN = '?'

const isUnnamed = (key: KeyParts): boolean => key.owner === '' || key.owner === UNKNOWN

const frameTag = (sessionId: string, index: number): string => `${sessionId}.${index}`

const sessionOf = (key: KeyParts): string => key.kind === 'end' ? key.tag : key.tag.slice(0, key.tag.lastIndexOf('.'))

function bySession(frames: readonly KeyParts[]): Record<string, number> {
  const sessions: Record<string, number> = {}
  for (const key of frames) {
    const sessionId = sessionOf(key)
    sessions[sessionId] = (sessions[sessionId] ?? 0) + 1
  }
  return sessions
}

/** What the server made of a frame or of a session's finalize. The streamer (./keyframes.ts) judges its own finalize by it too. */
export async function answerOf(response: Response): Promise<Answer> {
  if (response.ok) return 'sent'
  // Only the route's own reply means the session is gone: a proxy or an older server answers 404 for anything.
  if (response.status === 404) {
    const body = await response.json().catch(() => null) as { error?: unknown } | null
    return body?.error === 'Session not found' ? 'gone' : 'wait'
  }
  // The bytes themselves are refused, and would be again. Everything else, sign-in included, may pass later.
  return [400, 413, 415, 422].includes(response.status) ? 'rejected' : 'wait'
}

export class HeldFrames {
  private readonly options: HeldFramesOptions
  /** Counts clears, so that what was being written or sent when one happened is not written or sent after it. */
  private generation = 0
  private running: Promise<void> | null = null
  private again = false
  private inflight: AbortController | null = null
  private said = false
  private saidFull = false
  private toldCount = 0
  private progressed = false
  private why: WaitReason = 'offline'
  /** The account the last pass was for. */
  private sender: ScanDestination | null = null
  /** How many calls of `clear` are under way. Nothing is sent meanwhile. */
  private clearing = 0
  private toldWhy: HeldSummary['why'] | null = null
  /** Finalizes sent while frames of their session still waited here, and so kept: not sent again until those have gone. */
  private readonly finalizedBeforeFrames = new Set<string>()

  /** The sessions that began with no server and that this page has opened there: the id each was opened under. */
  private readonly opened = new Map<string, string>()

  constructor(options: HeldFramesOptions) {
    this.options = options
    // A write made as the page is left needs a connection that is open already.
    options.store.warm?.()
  }

  /**
   * The Scan server in use and the account the walk is taken for, for a session that is being opened: what is kept of it is
   * for both, whatever server is set or whoever signs in later.
   */
  async serverNow(): Promise<string> {
    const server = this.options.server()
    const walk = await this.options.account.walk()
    const last = this.options.account.last()
    // Somebody else has signed in since the walk began, or another server is set: a session opened now is not the walk's account's.
    const owner = walk && (last ? sameDestination(walk, last) : walk.server === server) ? ownerTag(walk) : UNKNOWN
    return owner ? `${server}|${owner}` : server
  }

  /** Where the server has a session that began without it, or undefined while it does not (see `HeldFramePort`). */
  openedAs(sessionId: string): string | undefined {
    return this.opened.get(sessionId) ?? this.options.ledger?.filedAs(sessionId)
  }

  /** Keeps a frame. 'full' when no more are taken, 'failed' when the device would not store it. */
  async holdFrame(frame: FrameToHold): Promise<'held' | 'full' | 'failed'> {
    const generation = this.generation
    // Read before anything is waited for: a server set meanwhile is not the one this frame was taken for.
    const server = frame.server ?? this.options.server()
    try {
      if ((await this.frameKeys()).length >= MAX_HELD_FRAMES) {
        if (!this.saidFull) this.options.onFull?.()
        this.saidFull = true
        return 'full'
      }
      const record: HeldRecord = {
        id: await this.id('frame', frameTag(frame.sessionId, frame.index), server),
        sessionId: frame.sessionId,
        index: frame.index,
        image: await frame.image.arrayBuffer(),
        meta: JSON.stringify(frame.meta),
        ...(frame.unopened ? { unopened: true } : {}),
        ...(frame.receiptOwner ? { receiptOwner: frame.receiptOwner, uploadOnly: frame.uploadOnly } : {}),
        ...(frame.depth ? { depth: { bytes: await frame.depth.blob.arrayBuffer(), meta: JSON.stringify(frame.depth.meta) } } : {}),
      }
      if (!await this.keep(record, generation)) return 'failed'
    } catch (error) {
      console.warn('[held-frames] a frame could not be kept:', error)
      return 'failed'
    }
    this.why = frame.why ?? 'sign-in'
    const added = !this.said
    this.said = true
    await this.report(added)
    return 'held'
  }

  /**
   * Starts keeping a frame in this turn, for a page that is being left: the frame is handed to the store as its bytes (a
   * Blob where it has none), with no wait for it to be read or for the run to be looked up, and nothing is counted or said (a page that is
   * going cannot say it, and one that stays is told by its next pass). It is not held to MAX_HELD_FRAMES: a few frames
   * over are what the stream had waiting. False where it could not be started, and the frame is left to the ordinary way.
   * A frame the server has after all is let go of by `release`, as for any other kept while it was in flight.
   */
  holdFrameNow(frame: FrameToHold): boolean {
    const run = this.options.runNow?.()
    const put = this.options.store.putNow
    if (!run || !put) return false
    const server = frame.server ?? this.options.server()
    const at = frame.at ?? (this.options.now ?? (() => Date.now()))()
    const record: HeldRecord = {
      id: `${at}|frame|${frameTag(frame.sessionId, frame.index)}|${run}|${server}`,
      sessionId: frame.sessionId,
      index: frame.index,
      image: frame.imageBytes ?? frame.image,
      meta: JSON.stringify(frame.meta),
      ...(frame.unopened ? { unopened: true } : {}),
      ...(frame.receiptOwner ? { receiptOwner: frame.receiptOwner, uploadOnly: frame.uploadOnly } : {}),
      ...(frame.depth ? { depth: { bytes: frame.depth.bytes ?? frame.depth.blob, meta: JSON.stringify(frame.depth.meta) } } : {}),
    }
    return put.call(this.options.store, record)
  }

  /** The finalize of a session, started in this turn as `holdFrameNow` starts a frame. */
  holdFinalizeNow(sessionId: string, body: object, server: string = this.options.server(), when?: number, receiptOwner?: string): boolean {
    const run = this.options.runNow?.()
    const put = this.options.store.putNow
    if (!run || !put) return false
    const at = when ?? (this.options.now ?? (() => Date.now()))()
    return put.call(this.options.store, { id: `${at}|end|${sessionId}|${run}|${server}`, sessionId, finalize: JSON.stringify(body), ...(receiptOwner ? { receiptOwner } : {}) })
  }

  /** Keeps the finalize of a session, to send after its frames. One a session: a later one takes its place. */
  async holdFinalize(sessionId: string, body: object, server: string = this.options.server(), receiptOwner?: string): Promise<boolean> {
    const generation = this.generation
    try {
      const id = await this.id('end', sessionId, server)
      if (!await this.keep({ id, sessionId, finalize: JSON.stringify(body), ...(receiptOwner ? { receiptOwner } : {}) }, generation)) return false
      // Removed after, and by their own ids: a pass that is sending an earlier one deletes that one, not this.
      for (const other of await this.options.store.keys()) {
        const key = partsOf(other)
        if (other !== id && key.kind === 'end' && key.server === server && key.tag === sessionId) await this.options.store.delete(other)
      }
      return true
    } catch (error) {
      console.warn('[held-frames] a finalize could not be kept:', error)
      return false
    }
  }

  /** Deletes a kept frame the server has after all: the upload that was in flight when it was kept went through. */
  async release(sessionId: string, index: number, server = this.options.server()): Promise<void> {
    try {
      const tag = frameTag(sessionId, index)
      for (const id of await this.options.store.keys()) {
        const key = partsOf(id)
        if (key.kind === 'frame' && (key.owner ? `${key.server}|${key.owner}` : key.server) === server && key.tag === tag) await this.options.store.delete(id)
      }
      await this.report(false)
    } catch (error) {
      console.warn('[held-frames] a kept frame could not be let go of:', error)
    }
  }

  /**
   * Sends what waits for the server in use, where this device still agrees to that. One pass at a time: a call made
   * while one runs has another follow it, because what stopped the first may have passed.
   */
  send(): Promise<void> {
    if (this.running) {
      this.again = true
      return this.running
    }
    this.running = (async () => {
      do {
        this.again = false
        await this.pass()
      } while (this.again)
    })()
      .catch((error: unknown) => console.warn('[held-frames] could not send what is kept:', error))
      .finally(() => { this.running = null })
    return this.running
  }

  /**
   * Deletes the frames kept, cancels what is being sent, and says how many frames went: a withdrawal, or "Delete frames this
   * phone sent". Those of another account than the one signed in are not its to delete, and stay.
   */
  async clear(): Promise<number> {
    this.halt()
    this.clearing++
    try {
      const { now, last } = this.options.account
      // What waits now. A frame kept after a new yes, while the server is still being asked, is not part of this.
      const waiting = new Set(await this.options.store.keys())
      const drop = (account: ScanDestination | null): Promise<number> => this.drop((key) => waiting.has(key.id) && !this.isAnothers(key, account))
      // An app's sign-in changes on this page alone, so its last answer holds, and nothing is waited for: a page that is left
      // while a server gives no answer would leave the frames here, to be sent after a later yes.
      const known = last()
      const deleted = known && isNativeShell() ? await drop(known) : 0
      const named = (await this.options.store.keys()).some((id) => waiting.has(id) && !isUnnamed(partsOf(id)))
      // A browser's sign-in can have changed in another tab, so the server is asked. With no answer, its last one holds.
      return deleted + await drop(named ? await now() ?? last() : null)
    } finally {
      this.clearing--
    }
  }

  private halt(): void {
    this.generation++
    this.again = false
    this.said = false
    this.saidFull = false
    this.toldWhy = null
    this.inflight?.abort()
  }

  private async drop(which: (key: KeyParts) => boolean): Promise<number> {
    let deleted = 0
    for (const id of await this.options.store.keys()) {
      const key = partsOf(id)
      if (key.kind !== 'frame' || !which(key)) continue
      await this.options.store.delete(id)
      deleted++
    }
    await this.report(false)
    return deleted
  }

  /** How many frames of this run `clear` would delete, for whichever server. */
  async waitingCount(): Promise<number> {
    try {
      return (await this.frameKeys()).filter((key) => !this.isAnothers(key, this.known())).length
    } catch {
      return 0
    }
  }

  /** Who is signed in, for what is said: while the server is being asked, whoever the last pass was for. */
  private known(): ScanDestination | null {
    return this.options.account.last() ?? this.sender
  }

  /** The frames that are spoken of: another account's on the server in use are not. */
  private async shownKeys(): Promise<KeyParts[]> {
    return (await this.frameKeys()).filter((key) => !this.isAnothers(key, this.known()))
  }

  /**
   * Whether a record is known to have been kept for somebody other than `account`, the one signed in: another account on the
   * server in use. Null where nobody is known to be. On another server, and after a new sign-in behind a Hub, which names no
   * account, it may be the same person's: it is spoken of and can be deleted, and is not sent.
   */
  private isAnothers(key: KeyParts, account: ScanDestination | null): boolean {
    return account !== null && account.subject !== null && !isUnnamed(key) && key.server === this.options.server() && key.owner !== ownerTag(account)
  }

  /** Whether nobody can say whose a frame for the server in use is: none was named, or an earlier sign-in behind a Hub was. */
  private isUnknown(key: KeyParts): boolean {
    const known = this.known()
    return key.owner === UNKNOWN || (!isUnnamed(key) && known?.subject === null && key.owner !== ownerTag(known))
  }

  /** The frames of this run of the app, by their ids: any from an earlier one are only waiting to be deleted. */
  private async frameKeys(): Promise<KeyParts[]> {
    const run = await this.options.run()
    return (await this.options.store.keys()).map(partsOf).filter((key) => key.kind === 'frame' && key.run === run)
  }

  private async id(kind: KeyParts['kind'], tag: string, server: string): Promise<string> {
    const now = this.options.now ?? (() => Date.now())
    return `${now()}|${kind}|${tag}|${await this.options.run()}|${server}`
  }

  /** Writes a record. A frame is not, where the frames were cleared meanwhile. */
  private async keep(record: HeldRecord, generation: number): Promise<boolean> {
    const cleared = (): boolean => !('finalize' in record) && generation !== this.generation
    if (cleared()) return false
    await this.options.store.put(record)
    if (!cleared()) return true
    await this.options.store.delete(record.id)
    return false
  }

  private async report(added: boolean): Promise<void> {
    try {
      const server = this.options.server()
      const frames = await this.shownKeys()
      const elsewhere = frames.filter((key) => key.server !== server)
      // Nothing waited and nothing waits: there is nothing to say, a minute after a minute.
      if (frames.length === 0 && this.toldCount === 0 && !this.progressed) return
      this.progressed = false
      this.toldCount = frames.length
      // Neither a network nor a sign-in says whose they are.
      const unknown = frames.length > elsewhere.length && frames.every((key) => key.server !== server || this.isUnknown(key))
      const why = this.options.consent() === 'granted' ? unknown ? 'account' : this.why : 'consent'
      const turned = (why === 'sign-in' || why === 'account') && this.toldWhy !== why && frames.length > 0
      this.toldWhy = why
      this.options.onChange?.({
        count: frames.length,
        here: frames.length - elsewhere.length,
        elsewhere: [...new Set(elsewhere.map((key) => key.server.replace(/^[a-z]+:\/\//, '')))],
        added: added || turned,
        why,
        sessions: bySession(frames),
      })
    } catch (error) {
      console.warn('[held-frames] could not say what is kept:', error)
    }
  }

  private async progress(accepted: number): Promise<void> {
    try {
      const frames = await this.shownKeys()
      const server = this.options.server()
      this.progressed = true
      this.options.onProgress?.({ here: frames.filter((key) => key.server === server).length, sessions: bySession(frames), accepted })
    } catch (error) {
      console.warn('[held-frames] could not say what is kept:', error)
    }
  }

  private async pass(): Promise<void> {
    const { store, consent, server } = this.options
    if (consent() === 'withdrawn') {
      // The page where it was withdrawn has deleted that account's, and another's are not that answer's to delete. Those with
      // no account named go here, if they are still there. If not, what was said of them on this page is out of date.
      const unnamed = (key: KeyParts): boolean => key.kind === 'frame' && isUnnamed(key)
      if ((await store.keys()).map(partsOf).some(unnamed)) {
        this.halt()
        await this.drop(unnamed)
      } else await this.report(false)
    }
    const now = (this.options.now ?? (() => Date.now()))()
    const run = await this.options.run()
    const kept: string[] = []
    let closed = 0
    let expired = 0
    for (const id of (await store.keys()).sort()) {
      const key = partsOf(id)
      const earlier = key.kind === 'frame' && key.run !== run
      if (!earlier && now - key.at <= MAX_HELD_AGE_MS) {
        kept.push(id)
        continue
      }
      await store.delete(id)
      if (key.kind !== 'frame') continue
      if (earlier) closed++
      else expired++
    }
    if (closed > 0) this.options.onDropped?.(closed, 'closed')
    if (expired > 0) this.options.onDropped?.(expired, 'expired')
    const generation = this.generation
    // Without this device's yes only a finalize goes, which holds no picture.
    const mine = await this.ownedNow(kept.map(partsOf).filter((key) => key.server === server() && (key.kind === 'end' || consent() === 'granted')))

    const sent: Record<string, number> = {}
    let rejected = 0
    // Every frame before any finalize, so that each finalize counts its session's frames.
    const frames = mine.filter((key) => key.kind === 'frame').map((key) => key.id)
    let accepted = 0
    if (frames.length > 0) await this.progress(accepted)
    // Frames that stay behind this pass, for want of a yes to send them under.
    const staying = kept.map(partsOf).filter((key) => key.kind === 'frame' && !frames.includes(key.id))
    /** The walks the server takes nothing of for now (`WALK_ONLY_STATUSES`). */
    const stuck = new Set<string>()
    try {
      for (const id of [...frames, ...mine.filter((key) => key.kind === 'end').map((key) => key.id)]) {
        const record = await store.get(id)
        if (!record || stuck.has(record.sessionId)) continue
        // A finalize goes without the yes, but it is what the server counts a session's frames at: one sent ahead of frames
        // that are still here is sent, once, and kept, to go again after them.
        const ahead = 'finalize' in record ? staying.find((key) => key.server === partsOf(id).server && sessionOf(key) === record.sessionId) : undefined
        const behindFrames = ahead !== undefined
        // The server has not been asked for this session yet, so it would answer that it is gone.
        if (ahead && !this.openedAs(record.sessionId)) {
          const waiting = await store.get(ahead.id)
          if (waiting && 'unopened' in waiting && waiting.unopened) continue
        }
        if (behindFrames && this.finalizedBeforeFrames.has(id)) continue
        const { answer, why, walkOnly } = await this.sendRecord(record, partsOf(id).server, generation)
        if (answer === 'wait') {
          if (why) this.why = why
          if (!walkOnly) break
          stuck.add(record.sessionId)
          // One that began with no server is opened again at the next pass, which has the server put a damaged record right.
          this.opened.delete(record.sessionId)
          continue
        }
        if (behindFrames && answer === 'sent') {
          this.finalizedBeforeFrames.add(id)
          continue
        }
        this.finalizedBeforeFrames.delete(id)
        await store.delete(id)
        if (answer === 'sent') {
          this.said = false
          this.saidFull = false
        }
        if ('finalize' in record) continue
        if (answer === 'sent') {
          sent[record.sessionId] = (sent[record.sessionId] ?? 0) + 1
          accepted++
        } else if (answer === 'rejected') rejected++
        await this.progress(accepted)
      }
      if (Object.keys(sent).length > 0) this.options.onSent?.(sent)
      if (rejected > 0) this.options.onDropped?.(rejected, 'rejected')
    } finally {
      // What was said while sending is brought up to date, however the pass ends.
      await this.report(false)
    }
  }

  /**
   * What may go under the sign-in there is now: what was kept for that account and, of what was kept with none named, the walks
   * the server has as its own. The rest waits for whoever took it. Also says who the pass sends for (`sender`).
   */
  private async ownedNow(keys: KeyParts[]): Promise<KeyParts[]> {
    const [first] = keys
    if (!first) return []
    this.sender = await this.options.account.now()
    const { sender } = this
    if (!sender) {
      // Nobody it could name. A look at the walk tells a sign-in that is wanted from a server out of reach.
      this.why = (await this.ownerOf(sessionOf(first))).why ?? 'server'
      return []
    }
    const tag = ownerTag(sender)
    const owned = new Map<string, boolean>()
    const mine: KeyParts[] = []
    for (const key of keys) {
      const session = sessionOf(key)
      if (isUnnamed(key) && tag !== '' && !owned.has(session)) {
        const { subject, why, missing } = sender.subject === null ? {} : await this.ownerOf(session)
        owned.set(session, subject !== undefined && subject === sender.subject)
        if (!owned.get(session)) this.why = why ?? 'account'
        // The server never had the walk and its photos went, unsent, as the app was opened: nothing is left to close.
        if (missing && !(await this.frameKeys()).some((frame) => sessionOf(frame) === session)) await this.options.store.delete(key.id)
      }
      if (isUnnamed(key) ? tag === '' || owned.get(session) : key.owner === tag) mine.push(key)
    }
    return mine
  }

  /** The account the server has a walk under: none for a walk made with no account, or one the server does not have (`missing`). */
  private async ownerOf(sessionId: string): Promise<{ subject?: unknown, why?: WaitReason, missing?: boolean }> {
    try {
      const response = await this.request(`/sessions/${this.openedAs(sessionId) ?? sessionId}`, { headers: this.options.headers?.(), cache: 'no-store', signal: AbortSignal.timeout(SEND_TIMEOUT_MS) })
      if (response.ok) return { subject: ((await response.json()) as { owner?: { sub?: unknown } }).owner?.sub }
      return SIGN_IN_STATUSES.includes(response.status) ? { why: 'sign-in' } : { missing: await answerOf(response) === 'gone' }
    } catch {
      return { why: 'offline' }
    }
  }

  private request(path: string, init: RequestInit): Promise<Response> {
    return (this.options.fetch ?? ((input, options) => fetch(input, options)))(this.options.url(path), init)
  }

  private async sendRecord(record: HeldRecord, server: string, generation: number): Promise<Answered> {
    if ('unopened' in record && record.unopened && !this.openedAs(record.sessionId)) {
      const opened = await this.open(record.sessionId, server, generation)
      if (opened.answer !== 'sent') return opened
    }
    const path = `/sessions/${this.openedAs(record.sessionId) ?? record.sessionId}`
    if ('finalize' in record) {
      return this.post(server, `${path}/finalize`, record.finalize, { 'Content-Type': 'application/json' }, generation, record)
    }
    const form = (withDepth: boolean): FormData => {
      const data = new FormData()
      data.append('image', new Blob([record.image], { type: 'image/jpeg' }), `kf-${record.index}.jpg`)
      data.append('meta', record.meta)
      if (withDepth && record.depth) {
        data.append('depth', new Blob([record.depth.bytes]), `kf-${record.index}.depth`)
        data.append('depthMeta', record.depth.meta)
      }
      return data
    }
    const first = await this.post(server, `${path}/keyframes`, form(true), {}, generation, record)
    // Too large with its depth map: the colour frame goes alone, as the streamer sends it.
    return first.answer === 'rejected' && record.depth ? this.post(server, `${path}/keyframes`, form(false), {}, generation, record) : first
  }

  /**
   * Opens a session that began with no server, under the id its frames carry. Asked for one it has, the server answers for
   * that one, so asking twice is harmless. A server too old to take an id opens one of its own, and the frames go there, after
   * a reload too. Whoever opens a walk owns it, so a browser, whose sign-in another tab can change, says whose it is.
   */
  private async open(sessionId: string, server: string, generation: number): Promise<Answered> {
    const owner = this.sender?.subject && !isNativeShell() ? placeOwnerHeaders(this.sender) : {}
    return this.post(server, '/sessions', JSON.stringify({ sessionId }), { 'Content-Type': 'application/json', ...owner }, generation, undefined, async (response) => {
      const body = await response.json().catch(() => null) as { sessionId?: unknown } | null
      if (typeof body?.sessionId !== 'string') return false
      if (body.sessionId !== sessionId) this.options.ledger?.add(body.sessionId, sessionId)
      this.opened.set(sessionId, body.sessionId)
      return true
    })
  }

  private async post(server: string, path: string, body: BodyInit, headers: Record<string, string>, generation: number, record?: HeldRecord, read?: (response: Response) => Promise<boolean>): Promise<Answered> {
    // Asked again before every request: while a pass runs, the answer can change, another server can be set, somebody else can
    // sign in, and the rows can be cleared. A finalize needs no yes to send camera frames.
    const picture = !path.endsWith('/finalize')
    const account = this.options.account.last() ?? await this.options.account.now()
    if (generation !== this.generation || this.clearing > 0 || (picture && this.options.consent() !== 'granted') || server !== this.options.server()
      || !account || !this.sender || !sameDestination(account, this.sender)) return { answer: 'wait' }
    const control = new AbortController()
    const timeout = setTimeout(() => control.abort(), SEND_TIMEOUT_MS)
    this.inflight = control
    try {
      const request = this.options.fetch ?? ((input: string, init: RequestInit) => fetch(input, init))
      let send = request
      let current = () => generation === this.generation
      if (record?.receiptOwner) {
        const access = capturePlaceRequest()
        current = () => !control.signal.aborted && generation === this.generation && access() &&
          (!picture || this.options.consent() === 'granted') && server === this.options.server()
        // Pin each native request to this token before the shell fetch wrapper
        // can await renewal and pick up a different account.
        if (isNativeShell()) {
          send = async (url, init) => {
            if (!current()) throw new Error('Sign-in changed')
            const replay = sendNativeQueueRequest((input, options = {}) => request(String(input), options), url, init, true)
            if (!replay) throw new Error('Sign-in required')
            return replay
          }
        }
        const result = await checkReplay(record, { server, current, send, url: this.options.url, signal: control.signal })
        if (!current()) return { answer: 'wait' }
        if (result === 'sent') return { answer: 'sent' }
        if (result !== 'retry') return { answer: 'wait', why: result === 'sign-in' ? 'sign-in' : 'server' }
      }
      const target = this.options.url(path)
      if (record?.receiptOwner && new URL(target, globalThis.location?.origin ?? server).origin !== server) {
        return { answer: 'wait' }
      }
      const response = await send(target, {
        method: 'POST',
        ...(record?.receiptOwner ? { redirect: 'error' as const, credentials: apiCredentials() } : {}),
        headers: { ...this.options.headers?.(), ...headers },
        body,
        signal: control.signal,
      })
      // A fallback POST may have completed after logout. Keep both the
      // picture and its finalize until the owner can check delivery again.
      if (!current() || (record?.receiptOwner && response.redirected)) return { answer: 'wait' }
      // The offline queue took it and sends it itself. So a finalize is handed over: kept here as well, a copy of it
      // would be queued at every pass until the queue had no room for anything else. A frame stays: the queue sends none.
      if (isQueuedOffline(response)) return path.endsWith('/finalize') ? { answer: 'sent' } : { answer: 'wait', why: 'offline' }
      const answer = await answerOf(response)
      if (!current()) return { answer: 'wait' }
      if (answer === 'sent' && read && !await read(response)) return { answer: 'wait', why: 'server' }
      if (answer !== 'wait') return { answer }
      return { answer, why: SIGN_IN_STATUSES.includes(response.status) ? 'sign-in' : 'server', walkOnly: WALK_ONLY_STATUSES.includes(response.status) }
    } catch {
      return { answer: 'wait', why: 'offline' }
    } finally {
      clearTimeout(timeout)
      if (this.inflight === control) this.inflight = null
    }
  }
}

function settled<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

/**
 * The records in this device's IndexedDB. The connection is kept open once it is opened (and let go of if another page
 * wants to change the database, or the browser closes it), so that `putNow` can start a write in the turn a page is
 * left in: opening one is a wait.
 */
export function indexedDbHeldStore(factory: IDBFactory = indexedDB): HeldStore {
  let connection: IDBDatabase | null = null
  let opening: Promise<IDBDatabase> | null = null
  const open = (): Promise<IDBDatabase> => {
    if (connection) return Promise.resolve(connection)
    if (opening) return opening
    const request = factory.open(HELD_FRAMES_DB_NAME, 1)
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME, { keyPath: 'id' })
      }
      request.onsuccess = () => {
        const db = request.result
        const forget = (): void => { if (connection === db) connection = null }
        db.onversionchange = () => { forget(); db.close() }
        db.onclose = forget
        connection = db
        resolve(db)
      }
      request.onerror = () => reject(request.error)
    })
    const done = (): void => { opening = null }
    opening.then(done, done)
    return opening
  }
  const run = async <T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open()
    const transaction = db.transaction(STORE_NAME, mode)
    const done = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error)
    })
    const [result] = await Promise.all([settled(work(transaction.objectStore(STORE_NAME))), done])
    return result
  }
  return {
    put: async (record) => { await run('readwrite', (store) => store.put(record)) },
    get: (id) => run('readonly', (store) => store.get(id) as IDBRequest<HeldRecord | undefined>),
    keys: async () => (await run('readonly', (store) => store.getAllKeys())).map(String),
    delete: async (id) => { await run('readwrite', (store) => store.delete(id)) },
    putNow: (record) => {
      if (!connection) return false
      try {
        const written = connection.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).put(record)
        // Nothing waits for it: a write that fails is the frame that was not kept, which the ordinary way is then left to do.
        written.onerror = () => console.warn('[held-frames] a frame could not be kept as the page was left:', written.error)
        return true
      } catch {
        return false
      }
    },
    warm: () => { void open().catch(() => undefined) },
  }
}

/** Deletes the frames kept in a run other than `run`, and says how many there were. A finalize stays: no picture. */
export async function dropFramesOfEarlierRuns(store: Pick<HeldStore, 'keys' | 'delete'>, run: string): Promise<number> {
  let dropped = 0
  for (const id of await store.keys()) {
    const key = partsOf(id)
    if (key.kind !== 'frame' || key.run === run) continue
    await store.delete(id)
    dropped++
  }
  return dropped
}

let forgetting: Promise<number> | undefined

/**
 * Deletes what was kept before the app was last opened, here and in the offline queue, and says how many frames that
 * was. As the app is opened, the object photos of the scans waiting in the queue and in the scan outbox are taken out of
 * them as well (the scans are kept). Called as a page of the app starts, before anything that can fail or return: a page that never gets as far as
 * sending, such as a scanner with no AR or one that stops on an error, must not keep them either. Once a page. Never
 * throws.
 */
export function forgetFramesFromBeforeLaunch(): Promise<number> {
  const failed = (error: unknown): number => {
    console.warn('[held-frames] could not delete the frames kept before the app was opened:', error)
    return 0
  }
  return forgetting ??= (async () => {
    const { run, opened } = await appLaunch()
    if (typeof indexedDB === 'undefined') return 0
    // Each place is emptied whether or not the other could be.
    const [kept, queued] = await Promise.all([
      dropFramesOfEarlierRuns(indexedDbHeldStore(), run()).catch(failed),
      dropQueuedFrames().catch(failed),
      // The object photos of scan uploads an earlier build stored whole: the scan stays, its photos go. Not frames, so not
      // counted. Only as the app is opened: a build that stores them clean leaves nothing to find, reading every waiting scan
      // is not free, and the queue takes them out of what it sends in any case.
      opened ? forgetQueuedPictures().catch(failed) : 0,
      // The same for the scans in the outbox, which only the scanner opens. Loaded only then, for the pages that keep no scan.
      opened ? import('./scan-outbox-page.ts').then((outbox) => outbox.forgetOutboxPictures(run())).catch(failed) : 0,
    ])
    return kept + queued
  })().catch(failed)
}
