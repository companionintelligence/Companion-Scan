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
 *  - deleted, not sent, when that agreement is withdrawn, and by "Delete frames this phone sent"; and so is any an
 *    earlier build put in the offline queue, as a page of the app starts.
 * They have a database of their own. A walk's frames would push everything else out of the queue's few places, and
 * the queue reads every row it holds at once, which is too much memory for hundreds of photographs. Here an id says
 * when a row was kept, what it is, which frame or session it is of, in which run of the app and for which server, so
 * counting and choosing read no picture. A finalize holds no picture, so it is neither deleted with the frames nor
 * held back for want of the agreement: it closes its session with the count of those the server has, and names the
 * session's scan, so that deleting the scan takes its frames.
 */
import { MAX_HELD_AGE_MS, SIGN_IN_STATUSES, dropQueuedFrames, forgetQueuedPictures } from '../page-upload-queue.ts'
import { appLaunch } from '../shared/app-launch.ts'
import { isQueuedOffline } from '../shared/offline-queue.ts'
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

/** Why frames wait: a sign-in, a server that gave no answer, or one that answered with something else. */
export type WaitReason = 'sign-in' | 'offline' | 'server'

/** A frame as the streamer hands it over. */
export interface FrameToHold {
  sessionId: string
  index: number
  image: Blob
  /** The same picture as bytes, where the caller has them: all a page being left can store without waiting for anything. */
  imageBytes?: ArrayBuffer
  meta: Record<string, unknown>
  depth?: { blob: Blob, meta: unknown, bytes?: ArrayBuffer }
  /** What stopped it going now. A sign-in, where none is named. */
  why?: WaitReason
  /** The Scan server its session is on. The one in use, where none is named. */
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
export type HeldRecord = { id: string, sessionId: string } & (
  | { index: number, image: ArrayBuffer | Blob, meta: string, depth?: { bytes: ArrayBuffer | Blob, meta: string }, unopened?: true }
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

/** What waits: how many frames, how many of them for the server in use, and the other servers' names. */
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
 * What a record's id says: `<when>|<frame or end>|<tag>|<run>|<server>`. The tag of a frame is `<session>.<index>`, and
 * of a finalize its session.
 */
interface KeyParts { id: string, at: number, kind: 'frame' | 'end', tag: string, run: string, server: string }

function partsOf(id: string): KeyParts {
  const [at, kind, tag = '', run = '', ...server] = id.split('|')
  return { id, at: Number(at), kind: kind === 'end' ? 'end' : 'frame', tag, run, server: server.join('|') }
}

const frameTag = (sessionId: string, index: number): string => `${sessionId}.${index}`

const sessionOfFrame = (key: KeyParts): string => key.tag.slice(0, key.tag.lastIndexOf('.'))

function bySession(frames: readonly KeyParts[]): Record<string, number> {
  const sessions: Record<string, number> = {}
  for (const key of frames) {
    const sessionId = sessionOfFrame(key)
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

  /** The Scan server in use, for a session that is being opened on it. */
  serverNow(): string {
    return this.options.server()
  }

  /** Where the server has a session that began without it, or undefined while it does not (see `HeldFramePort`). */
  openedAs(sessionId: string): string | undefined {
    return this.opened.get(sessionId)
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
      ...(frame.depth ? { depth: { bytes: frame.depth.bytes ?? frame.depth.blob, meta: JSON.stringify(frame.depth.meta) } } : {}),
    }
    return put.call(this.options.store, record)
  }

  /** The finalize of a session, started in this turn as `holdFrameNow` starts a frame. */
  holdFinalizeNow(sessionId: string, body: object, server: string = this.options.server(), when?: number): boolean {
    const run = this.options.runNow?.()
    const put = this.options.store.putNow
    if (!run || !put) return false
    const at = when ?? (this.options.now ?? (() => Date.now()))()
    return put.call(this.options.store, { id: `${at}|end|${sessionId}|${run}|${server}`, sessionId, finalize: JSON.stringify(body) })
  }

  /** Keeps the finalize of a session, to send after its frames. One a session: a later one takes its place. */
  async holdFinalize(sessionId: string, body: object, server: string = this.options.server()): Promise<boolean> {
    const generation = this.generation
    try {
      const id = await this.id('end', sessionId, server)
      if (!await this.keep({ id, sessionId, finalize: JSON.stringify(body) }, generation)) return false
      // Removed after, and by their own ids: a pass that is sending an earlier one deletes that one, not this.
      for (const other of await this.options.store.keys()) {
        const key = partsOf(other)
        if (other !== id && key.kind === 'end' && key.tag === sessionId) await this.options.store.delete(other)
      }
      return true
    } catch (error) {
      console.warn('[held-frames] a finalize could not be kept:', error)
      return false
    }
  }

  /** Deletes a kept frame the server has after all: the upload that was in flight when it was kept went through. */
  async release(sessionId: string, index: number): Promise<void> {
    try {
      const tag = frameTag(sessionId, index)
      for (const id of await this.options.store.keys()) {
        const key = partsOf(id)
        if (key.kind === 'frame' && key.tag === tag) await this.options.store.delete(id)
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
   * Deletes every frame kept, cancels what is being sent, and says how many frames went: a withdrawal, or "Delete
   * frames this phone sent".
   */
  async clear(): Promise<number> {
    this.generation++
    this.again = false
    this.said = false
    this.saidFull = false
    this.toldWhy = null
    this.inflight?.abort()
    let deleted = 0
    for (const id of await this.options.store.keys()) {
      if (partsOf(id).kind !== 'frame') continue
      await this.options.store.delete(id)
      deleted++
    }
    await this.report(false)
    return deleted
  }

  /** How many frames of this run wait on this device, for whichever server. */
  async waitingCount(): Promise<number> {
    try {
      return (await this.frameKeys()).length
    } catch {
      return 0
    }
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
      const frames = await this.frameKeys()
      const elsewhere = frames.filter((key) => key.server !== server)
      // Nothing waited and nothing waits: there is nothing to say, a minute after a minute.
      if (frames.length === 0 && this.toldCount === 0 && !this.progressed) return
      this.progressed = false
      this.toldCount = frames.length
      const why = this.options.consent() === 'granted' ? this.why : 'consent'
      const turned = why === 'sign-in' && this.toldWhy !== 'sign-in' && frames.length > 0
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
      const frames = await this.frameKeys()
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
      if ((await store.keys()).some((id) => partsOf(id).kind === 'frame')) await this.clear()
      // The page where it was withdrawn has deleted them: what was said of them here is out of date.
      else await this.report(false)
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
    // Without this device's yes only a finalize goes, which holds no picture.
    const mine = kept.filter((id) => {
      const key = partsOf(id)
      return key.server === server() && (key.kind === 'end' || consent() === 'granted')
    })

    const generation = this.generation
    const sent: Record<string, number> = {}
    let rejected = 0
    // Every frame before any finalize, so that each finalize counts its session's frames.
    const frames = mine.filter((id) => partsOf(id).kind === 'frame')
    let accepted = 0
    if (frames.length > 0) await this.progress(accepted)
    // Frames that stay behind this pass, for want of a yes to send them under.
    const staying = kept.map(partsOf).filter((key) => key.kind === 'frame' && !frames.includes(key.id))
    /** The walks the server takes nothing of for now (`WALK_ONLY_STATUSES`). */
    const stuck = new Set<string>()
    try {
      for (const id of [...frames, ...mine.filter((id) => partsOf(id).kind === 'end')]) {
        const record = await store.get(id)
        if (!record || stuck.has(record.sessionId)) continue
        // A finalize goes without the yes, but it is what the server counts a session's frames at: one sent ahead of frames
        // that are still here is sent, once, and kept, to go again after them.
        const ahead = 'finalize' in record ? staying.find((key) => key.server === partsOf(id).server && sessionOfFrame(key) === record.sessionId) : undefined
        const behindFrames = ahead !== undefined
        // The server has not been asked for this session yet, so it would answer that it is gone.
        if (ahead && !this.opened.has(record.sessionId)) {
          const waiting = await store.get(ahead.id)
          if (waiting && 'unopened' in waiting && waiting.unopened) continue
        }
        if (behindFrames && this.finalizedBeforeFrames.has(id)) continue
        const { answer, why, walkOnly } = await this.sendRecord(record, partsOf(id).server, generation)
        if (answer === 'wait') {
          if (why) this.why = why
          if (!walkOnly) break
          stuck.add(record.sessionId)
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

  private async sendRecord(record: HeldRecord, server: string, generation: number): Promise<Answered> {
    if ('unopened' in record && record.unopened && !this.opened.has(record.sessionId)) {
      const { answer, why } = await this.open(record.sessionId, server, generation)
      if (answer !== 'sent') return { answer, why }
    }
    const path = `/sessions/${this.opened.get(record.sessionId) ?? record.sessionId}`
    if ('finalize' in record) {
      return this.post(server, `${path}/finalize`, record.finalize, { 'Content-Type': 'application/json' }, generation)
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
    const first = await this.post(server, `${path}/keyframes`, form(true), {}, generation)
    // Too large with its depth map: the colour frame goes alone, as the streamer sends it.
    return first.answer === 'rejected' && record.depth ? this.post(server, `${path}/keyframes`, form(false), {}, generation) : first
  }

  /**
   * Opens a session that began with no server, under the id its frames carry. Asked for one it has, the server answers for
   * that one, so asking twice is harmless. A server too old to take an id opens one of its own, and the frames go there.
   */
  private async open(sessionId: string, server: string, generation: number): Promise<Answered> {
    return this.post(server, '/sessions', JSON.stringify({ sessionId }), { 'Content-Type': 'application/json' }, generation, async (response) => {
      const body = await response.json().catch(() => null) as { sessionId?: unknown } | null
      if (typeof body?.sessionId !== 'string') return false
      this.opened.set(sessionId, body.sessionId)
      return true
    })
  }

  private async post(server: string, path: string, body: BodyInit, headers: Record<string, string>, generation: number, read?: (response: Response) => Promise<boolean>): Promise<Answered> {
    // Asked again before every request: while a pass runs, the answer can change, another server can be set, and the
    // rows can be cleared. A finalize needs no yes to send camera frames.
    const picture = !path.endsWith('/finalize')
    if (generation !== this.generation || (picture && this.options.consent() !== 'granted') || server !== this.options.server()) return { answer: 'wait' }
    const control = new AbortController()
    const timeout = setTimeout(() => control.abort(), SEND_TIMEOUT_MS)
    this.inflight = control
    try {
      const send = this.options.fetch ?? ((input: string, init: RequestInit) => fetch(input, init))
      const response = await send(this.options.url(path), {
        method: 'POST',
        headers: { ...this.options.headers?.(), ...headers },
        body,
        signal: control.signal,
      })
      if (generation !== this.generation) return { answer: 'wait' }
      // The offline queue took it and sends it itself. So a finalize is handed over: kept here as well, a copy of it
      // would be queued at every pass until the queue had no room for anything else. A frame stays: the queue sends none.
      if (isQueuedOffline(response)) return path.endsWith('/finalize') ? { answer: 'sent' } : { answer: 'wait', why: 'offline' }
      const answer = await answerOf(response)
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
