/**
 * Repeated scan uploads (POST /upload-scan). A phone retries an upload that got no answer: companion-unity retries on no
 * response, a 5xx, 408 and 429. When the body arrived and only the reply was lost, the retry used to be stored a second
 * time, with a second optimize job and the other jobs that follow a new scan.
 *
 * A client that names its upload with an `Idempotency-Key` header gets the first upload's reply for a repeat of it, and
 * nothing is stored or queued again. A repeat is the same key with the same bytes: the GLB and the metadata are hashed
 * here, so a key used again for other content is a new upload. It must come within UPLOAD_REPLAY_WINDOW_MS of the first
 * reply. A repeat that arrives while the first is still being stored waits for it. An upload that failed is forgotten,
 * so its retry stores it, and so is one whose scan was deleted since. A request without the header is stored as before.
 *
 * The keys are kept in memory, as the shell's one-time codes are (server/portal_auth.ts). A restart forgets them, and a
 * retry after a restart stores the scan again, as every upload did before.
 */
import { createHash } from 'node:crypto'

/** The header a client names an upload with. companion-unity sends `<session id>:<SHA-256 of the GLB, hex>`. */
export const UPLOAD_KEY_HEADER = 'Idempotency-Key'
/** Set on the reply to a repeat, which is the first upload's reply. */
export const UPLOAD_REPLAYED_HEADER = 'Idempotent-Replayed'
/** How long a stored upload's reply answers a repeat: longer than a client's whole retry run (3 tries of 180 s). */
export const UPLOAD_REPLAY_WINDOW_MS = 15 * 60_000
/** Most keys kept at once. The oldest goes first. */
export const UPLOAD_REPLAY_MAX_KEYS = 256
/** Longest key used. A longer one, or one with a space or a character outside printable ASCII, is ignored. */
export const UPLOAD_KEY_MAX_CHARS = 200

/** The reply of POST /upload-scan. */
export interface ScanUploadReply {
  filename: string
  size: number
  job: string
  projectTransformRejected?: string
  /** Result of validating the submitted phone mark, independent of the overall scan receipt. */
  syncPointStatus?: 'saved' | 'rejected'
  /** The RoomPlan room's file beside the scan, when the upload carried one and it was kept (server/room_plan.ts). */
  roomPlan?: string
  /** Why the room the upload carried was not kept. The scan was stored without it. */
  roomPlanRejected?: string
  /** The upload was stored over the scan its capture session made (server/world/scan_replace.ts): `filename` is that scan's. */
  replaced?: boolean
  /** Which replacement it was, so a repeat is not answered as stored once a delete took it back. */
  replacementId?: string
}

/**
 * What a repeat is known by: the client's key and a hash of the bytes. Null when the request names no usable key. A RoomPlan
 * room (`roomPlan`, server/room_plan.ts) is hashed with them when the upload carried one, so the key of an upload without a
 * room is what it always was.
 */
export function uploadReplayKey(
  header: string | null | undefined,
  file: Uint8Array,
  metadata: string | null,
  roomPlan: string | null = null,
): string | null {
  const key = header?.trim()
  if (!key || key.length > UPLOAD_KEY_MAX_CHARS || !/^[\x21-\x7e]+$/.test(key)) return null
  const hash = createHash('sha256')
    .update(file)
    .update(metadata === null ? 'no metadata' : `metadata:${metadata}`)
  if (roomPlan !== null) hash.update(`roomPlan:${roomPlan}`)
  return `${key}\n${hash.digest('hex')}`
}

interface Entry {
  /** When its reply came back, or null while it is being stored. */
  at: number | null
  /** Its reply, or null for an upload that stopped before it. */
  done: Promise<ScanUploadReply | null>
}

/** What a request is told by `claim`. */
export interface UploadClaim {
  /** The reply of the upload this request repeats. Null when this request is the one to store it. */
  replay: ScanUploadReply | null
  /** Records the reply of the upload this request stored, for its repeats. */
  stored(reply: ScanUploadReply): void
  /** Forgets the key unless `stored` came first: the upload stopped before its reply, so its retry stores it. */
  release(): void
}

/** The claim of a request that names no key, or that repeats one: there is nothing to record. */
function nothingToRecord(replay: ScanUploadReply | null): UploadClaim {
  return { replay, stored: () => {}, release: () => {} }
}

export interface ScanUploadReplayOptions {
  windowMs?: number
  maxKeys?: number
  now?: () => number
}

/** The uploads stored with a key in the window, and the ones being stored now. */
export class ScanUploadReplays {
  private readonly entries = new Map<string, Entry>()
  private readonly windowMs: number
  private readonly maxKeys: number
  private readonly now: () => number

  constructor(options: ScanUploadReplayOptions = {}) {
    this.windowMs = options.windowMs ?? UPLOAD_REPLAY_WINDOW_MS
    this.maxKeys = options.maxKeys ?? UPLOAD_REPLAY_MAX_KEYS
    this.now = options.now ?? Date.now
  }

  /** Keys kept, the ones being stored included. */
  get size(): number {
    return this.entries.size
  }

  /**
   * Gives a repeat of a stored upload that upload's reply (`replay`). Any other request with a key holds the key until
   * it calls `stored` or `release`, and a repeat that comes meanwhile waits. `stillStored` is asked before a reply is
   * given again: when it says no, the upload is stored anew. A request with no key (null) holds nothing.
   */
  async claim(key: string | null, stillStored: (reply: ScanUploadReply) => Promise<boolean>): Promise<UploadClaim> {
    if (key === null) return nothingToRecord(null)
    this.forgetExpired()
    let earlier = this.entries.get(key)
    while (earlier) {
      const reply = await earlier.done
      if (this.entries.get(key) !== earlier) {
        // The upload stopped, or another request took the key over while this one waited: look again.
        earlier = this.entries.get(key)
        continue
      }
      if (reply && await stillStored(reply)) return nothingToRecord(reply)
      if (this.entries.get(key) === earlier) this.entries.delete(key)
      earlier = this.entries.get(key)
    }

    let settle!: (reply: ScanUploadReply | null) => void
    const entry: Entry = { at: null, done: new Promise((resolve) => { settle = resolve }) }
    this.entries.set(key, entry)
    let settled = false
    return {
      replay: null,
      stored: (reply) => {
        if (settled) return
        settled = true
        entry.at = this.now()
        settle(reply)
        this.keepAtMost(this.maxKeys)
      },
      release: () => {
        if (settled) return
        settled = true
        if (this.entries.get(key) === entry) this.entries.delete(key)
        settle(null)
      },
    }
  }

  private forgetExpired(): void {
    const now = this.now()
    for (const [key, entry] of this.entries) {
      if (entry.at !== null && now - entry.at > this.windowMs) this.entries.delete(key)
    }
  }

  /** Drops the oldest stored replies past `max`. Uploads still being stored stay: a repeat may be waiting on them. */
  private keepAtMost(max: number): void {
    for (const [key, entry] of this.entries) {
      if (this.entries.size <= max) return
      if (entry.at !== null) this.entries.delete(key)
    }
  }
}
