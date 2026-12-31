/**
 * Repeated scan uploads (POST /upload-scan). A phone retries an upload that got no answer: companion-unity retries on no
 * response, a 5xx, 408 and 429. When the body arrived and only the reply was lost, the retry used to be stored a second
 * time, with a second optimize job and the other jobs that follow a new scan.
 *
 * A client that names its upload with an `Idempotency-Key` header gets the first upload's reply for a repeat of it, and
 * nothing is stored or queued again. A repeat comes from the same account, with the same key, GLB, metadata, room and
 * accepted crops, or with none of the crops: once the Scan app has been opened again, it sends a scan that waited without
 * them (src/capture/scan-outbox.ts). Any other changed payload is a new upload. It must come within
 * UPLOAD_REPLAY_WINDOW_MS of the first reply. A repeat that arrives while the first is still being stored waits for it.
 * An upload that failed is forgotten, so its retry stores it, and so is one whose scan was deleted since. A request
 * without the header is stored as before.
 *
 * The private restart cache contains only digests and completed replies. One server owns its data directory. The
 * bounded window covers a lost response after commit, not a crash between writing the GLB and recording its job.
 */
import { createHash, randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'

/** The header a client names an upload with. companion-unity sends `<session id>:<SHA-256 of the GLB, hex>`. */
export const UPLOAD_KEY_HEADER = 'Idempotency-Key'
/** Set on the reply to a repeat, which is the first upload's reply. */
export const UPLOAD_REPLAYED_HEADER = 'Idempotent-Replayed'
/** How long a stored upload's reply answers a repeat: longer than a client's whole retry run (3 tries of 180 s). */
export const UPLOAD_REPLAY_WINDOW_MS = 15 * 60_000
/** Most keys kept at once. The oldest goes first. An upload with photos has two, its own and the one without them. */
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

/** How much uploadReplayKeyInSlices hashes before it lets other requests run. */
export const REPLAY_HASH_SLICE = 1024 * 1024

/**
 * What a replay key hashes, in order, or null when the header names no key. Length-frame arbitrary bytes so an edit
 * cannot move a boundary between parts. Never persist the raw key or owner.
 */
function replayKeyParts(
  header: string | null | undefined,
  file: Uint8Array,
  metadata: string | null,
  roomPlan: string | null,
  owner: string | null,
  crops: ReadonlyMap<string, Uint8Array>,
  invalidRoomPart: boolean,
): (string | Uint8Array)[] | null {
  const key = header?.trim()
  if (!key || key.length > UPLOAD_KEY_MAX_CHARS || !/^[\x21-\x7e]+$/.test(key)) return null
  const parts: (string | Uint8Array)[] = [JSON.stringify([owner, key, file.length, invalidRoomPart]), file]
  for (const text of [metadata, roomPlan]) {
    if (text === null) parts.push('-:')
    else parts.push(Buffer.byteLength(text) + ':', text)
  }
  for (const id of [...crops.keys()].sort()) {
    const crop = crops.get(id)!
    parts.push(JSON.stringify([id, crop.length]), crop)
  }
  return parts
}

export function uploadReplayKey(
  header: string | null | undefined,
  file: Uint8Array,
  metadata: string | null,
  roomPlan: string | null = null,
  owner: string | null = null,
  crops: ReadonlyMap<string, Uint8Array> = new Map(),
  invalidRoomPart = false,
): string | null {
  const parts = replayKeyParts(header, file, metadata, roomPlan, owner, crops, invalidRoomPart)
  if (!parts) return null
  const hash = createHash('sha256')
  for (const part of parts) hash.update(part)
  return hash.digest('hex')
}

/** True when cutting `text` at `at` would part a surrogate pair, whose halves UTF-8 would each turn into U+FFFD. */
function partsPair(text: string, at: number): boolean {
  if (at <= 0 || at >= text.length) return false
  const before = text.charCodeAt(at - 1)
  const after = text.charCodeAt(at)
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
}

/**
 * uploadReplayKey's digest, hashed `sliceSize` at a time with other requests let in between. A 240 MB upload hashed
 * in one go held the server's one thread for about half a second. SHA-256 reads the same bytes in the same order, so
 * the digest is the same. A retry still matches a key recorded before a restart.
 */
export async function uploadReplayKeyInSlices(
  header: string | null | undefined,
  file: Uint8Array,
  metadata: string | null,
  roomPlan: string | null = null,
  owner: string | null = null,
  crops: ReadonlyMap<string, Uint8Array> = new Map(),
  invalidRoomPart = false,
  sliceSize = REPLAY_HASH_SLICE,
): Promise<string | null> {
  const parts = replayKeyParts(header, file, metadata, roomPlan, owner, crops, invalidRoomPart)
  if (!parts) return null
  const hash = createHash('sha256')
  let sinceBreak = 0
  for (const part of parts) {
    let at = 0
    while (at < part.length) {
      if (sinceBreak >= sliceSize) {
        await new Promise<void>(resolve => setImmediate(resolve))
        sinceBreak = 0
      }
      let end = Math.min(part.length, at + sliceSize - sinceBreak)
      if (typeof part === 'string' && partsPair(part, end)) end = end - 1 > at ? end - 1 : end + 1
      hash.update(typeof part === 'string' ? part.slice(at, end) : part.subarray(at, end))
      sinceBreak += end - at
      at = end
    }
  }
  return hash.digest('hex')
}

// Undo restores the previous sidecar with its previous proofs. A counter alone can be reused after undo.
// Keep only opaque proofs for keyed edits, never request digests, user data or raw replacement IDs.
// A later accepted edit keeps its predecessors eligible until the bounded replay window expires.
const proofOf = (id: string) => createHash('sha256').update(id).digest('base64url')

export function recordReplacementProof(metadata: Record<string, unknown>, id: string): void {
  const previous = metadata['replacementProofs']
  const proofs = Array.isArray(previous)
    ? previous.slice(1 - UPLOAD_REPLAY_MAX_KEYS).filter(v => typeof v === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(v))
    : []
  metadata['replacementProofs'] = [...proofs, proofOf(id)]
}

export function hasReplacementProof(metadata: Record<string, unknown> | null, id: string): boolean {
  const proofs = metadata?.['replacementProofs']
  return Array.isArray(proofs) && proofs.length <= UPLOAD_REPLAY_MAX_KEYS && proofs.includes(proofOf(id))
}

interface Saved {
  key: string
  at: number
  reply: ScanUploadReply
  /** The sidecar counter, separate from the public response. A restore can precede journal invalidation. */
  replacementCount?: number
}

// Only server-issued scan names can be resolved against the scans directory, even after a damaged cache.
function isSaved(row: Saved): boolean {
  if (!row || !Number.isSafeInteger(row.at) || typeof row.key !== 'string' || !/^[a-f0-9]{64}$/.test(row.key)) return false
  const r = row.reply
  if (!r || typeof r.filename !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*\.glb$/.test(r.filename) ||
      r.filename.length > 255 || !Number.isSafeInteger(r.size) || r.size < 0 ||
      typeof r.job !== 'string' || !/^job-[a-zA-Z0-9-]+$/.test(r.job)) return false
  if (r.roomPlan !== undefined && r.roomPlan !== r.filename.replace(/\.glb$/, '.roomplan.json')) return false
  if (Boolean(r.replacementId) !== Boolean(r.replaced)) return false
  if (r.replaced ? !Number.isSafeInteger(row.replacementCount) || !(row.replacementCount! > 0) : row.replacementCount !== undefined) return false
  return Object.entries(r).every(([k, v]) => {
    if (k === 'size') return true
    if (k === 'replaced') return v === true
    if (k === 'syncPointStatus') return v === 'saved' || v === 'rejected'
    return ['filename', 'job', 'replacementId', 'roomPlan', 'projectTransformRejected', 'roomPlanRejected'].includes(k) &&
      typeof v === 'string' && v.length <= 1024
  })
}

interface Entry {
  saved?: Saved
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
  stored(reply: ScanUploadReply, replacementCount?: number): void | Promise<void>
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

  private cache?: string
  private writes = Promise.resolve()
  private expiry?: ReturnType<typeof setTimeout>

  /** Call once before listening. Never trust more than a bounded file of recent completed uploads. */
  async resume(scansDir: string) {
    const path = this.cache = scansDir + '/.upload-replays'
    try {
      const stat = await fs.lstat(path)
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return
      const file = await fs.open(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
      let rows: unknown
      try {
        const opened = await file.stat()
        if (!opened.isFile() || opened.ino !== stat.ino || opened.dev !== stat.dev || opened.size !== stat.size) return
        const bytes = Buffer.alloc(stat.size)
        if ((await file.read(bytes)).bytesRead !== bytes.length) return
        rows = JSON.parse(bytes.toString('utf8'))
      } finally {
        await file.close()
      }
      if (!Array.isArray(rows) || rows.length > this.maxKeys) return
      const now = this.now()
      const seen = new Set<string>()
      for (const saved of rows) {
        if (!isSaved(saved) || saved.at > now || now - saved.at > this.windowMs) continue
        // Distinct replies under one digest are ambiguous. Never pick one based on file order.
        if (seen.has(saved.key)) {
          this.entries.delete(saved.key)
          continue
        }
        seen.add(saved.key)
        this.entries.set(saved.key, { at: saved.at, done: Promise.resolve(saved.reply), saved })
      }
      if (rows.length !== this.entries.size) await this.persist()
      else this.scheduleExpiry()
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[scan] Could not recover recent upload replies')
    }
  }

  /** Invalidate a withdrawn edit or deleted scan even when the operator restarts immediately afterwards. */
  async forget(filename?: string, withdrawn?: (replacementId: string) => boolean) {
    let changed = false
    for (const [key, entry] of this.entries) {
      const reply = entry.saved?.reply
      if (reply && (!filename || filename === reply.filename) && (!withdrawn || (reply.replacementId && withdrawn(reply.replacementId)))) {
        this.entries.delete(key)
        changed = true
      }
    }
    if (changed) await this.persist(true)
  }

  private scheduleExpiry() {
    clearTimeout(this.expiry)
    let first = Infinity
    for (const { at } of this.entries.values()) if (at !== null) first = Math.min(first, at)
    if (first !== Infinity) this.expiry = setTimeout(() => {
      this.forgetExpired()
      void this.persist()
    }, Math.max(1, first + this.windowMs + 1 - this.now())).unref()
  }

  private persist(invalidate = false) {
    const path = this.cache
    if (!path) return
    this.scheduleExpiry()
    // Serialize snapshots across keys. An older write must never erase a later receipt or revive a withdrawn edit.
    this.writes = this.writes.then(async () => {
      const rows = [...this.entries.values()].flatMap((entry) => entry.saved ? [entry.saved] : [])
      if (!rows.length) return fs.rm(path, { force: true })
      const next = path + '.' + randomUUID()
      try {
        await fs.writeFile(next, JSON.stringify(rows), { flag: 'wx', mode: 0o600 })
        await fs.rename(next, path)
      } finally {
        await fs.rm(next, { force: true })
      }
    }).catch(async () => {
      // Never leave a withdrawn receipt behind just because a full disk prevented the filtered rewrite.
      // Keep this inside the writer queue so an older failure cannot unlink a newer successful snapshot.
      if (invalidate) await fs.rm(path, { force: true }).catch(() => {
        console.warn('[scan] Could not remove stale upload replies')
      })
      // The scan and job already exist. Do not tell a client to submit them again because the cache is unavailable.
      console.warn('[scan] Recent upload replies available in memory only')
    })
    return this.writes
  }

  /** Keys kept, the ones being stored included. */
  get size(): number {
    return this.entries.size
  }

  /**
   * Gives a repeat of a stored upload that upload's reply (`replay`). Any other request with a key holds the key until
   * it calls `stored` or `release`, and a repeat that comes meanwhile waits. `stillStored` is asked before a reply is
   * given again: when it says no, the upload is stored anew. A request with no key (null) holds nothing. `withoutCrops` is
   * the key this upload would have without its photos: a repeat that has it is one of this upload too.
   */
  async claim(
    key: string | null,
    stillStored: (reply: ScanUploadReply, replacementCount?: number) => Promise<boolean>,
    withoutCrops: string | null = null,
  ): Promise<UploadClaim> {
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
      if (reply && await stillStored(reply, earlier.saved?.replacementCount) && this.entries.get(key) === earlier) return nothingToRecord(reply)
      if (this.entries.get(key) === earlier) this.entries.delete(key)
      earlier = this.entries.get(key)
    }

    let settle!: (reply: ScanUploadReply | null) => void
    const done = new Promise<ScanUploadReply | null>((resolve) => { settle = resolve })
    const keys = withoutCrops === null || this.entries.has(withoutCrops) ? [key] : [withoutCrops, key]
    const held = new Map(keys.map((name): [string, Entry] => [name, { at: null, done }]))
    for (const [name, entry] of held) this.entries.set(name, entry)
    let settled = false
    return {
      replay: null,
      stored: async (reply, replacementCount) => {
        if (settled) return
        settled = true
        const at = this.now()
        for (const [name, entry] of held) {
          entry.at = at
          entry.saved = { key: name, at, reply, replacementCount }
          // Order by completion, not arrival. Never evict a pending upload to make space.
          this.entries.delete(name)
          this.entries.set(name, entry)
        }
        this.keepAtMost(this.maxKeys)
        try {
          await this.persist()
        } finally {
          settle(reply)
        }
      },
      release: () => {
        if (settled) return
        settled = true
        for (const [name, entry] of held) if (this.entries.get(name) === entry) this.entries.delete(name)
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
    if (this.entries.size <= max) return
    const complete = [...this.entries].filter(([, entry]) => entry.at !== null)
    for (const [key] of complete.slice(0, Math.max(0, complete.length - max))) this.entries.delete(key)
  }
}
