import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import type { FieldObservation, ObservationReceipt, ObservationReference } from '../../src/shared/field-observation.ts'
import type { ScanOwner } from '../scan_owner.ts'
import type { ObservationPreview } from './evidence.ts'
import { FieldWork, workTables } from './work.ts'

const digest = (token: string): string => createHash('sha256').update(token).digest('hex')
export interface ObservationDetail {
  observation: FieldObservation
  receivedAt: number
  shareExpiresAt?: number
}

/** A private inbox. The Place slug and room are descriptive labels only.
 * A device can assign either without delegating its owner's read rights. */
export class ObservationStore {
  private readonly dir: string
  private db?: DatabaseSync
  private expiry?: ReturnType<typeof setInterval>
  private clock = Date.now

  constructor(scansDir: string) {
    this.dir = join(scansDir, '.field-observations')
  }

  private open(): DatabaseSync {
    if (this.db) return this.db
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    const db = new DatabaseSync(join(this.dir, 'observations.sqlite'))
    db.exec(`
      PRAGMA secure_delete = ON;
      PRAGMA busy_timeout = 1000;
      CREATE TABLE IF NOT EXISTS inbox (
        subject TEXT NOT NULL, id TEXT NOT NULL,
        capturedAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, receivedAt INTEGER NOT NULL,
        title TEXT, entry TEXT, grantHash TEXT UNIQUE, expires INTEGER, issuer TEXT, projection TEXT,
        PRIMARY KEY (subject, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS recent ON inbox(subject, updatedAt DESC, id) WHERE entry IS NOT NULL;
      CREATE TABLE IF NOT EXISTS photoPairs (
        subject TEXT NOT NULL, firstId TEXT NOT NULL, secondId TEXT NOT NULL,
        grantHash TEXT UNIQUE NOT NULL, expires INTEGER NOT NULL, issuer TEXT NOT NULL, projection TEXT NOT NULL,
        PRIMARY KEY (subject, firstId, secondId)
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS forgetPairs AFTER UPDATE OF entry ON inbox
      BEGIN
        DELETE FROM photoPairs WHERE subject = OLD.subject AND (firstId = OLD.id OR secondId = OLD.id);
      END;
      ${workTables}
    `)
    this.db = db
    return db
  }

  /** Avoid creating an empty database solely for housekeeping. On restart,
   * sweep a pre-existing inbox even if nobody opens Team tasks again. */
  enableWorkExpiry(clock: () => number) {
    this.clock = clock
    if (existsSync(join(this.dir, 'observations.sqlite'))) this.work()
  }

  work(): FieldWork {
    const work = new FieldWork(this.open())
    if (!this.expiry) {
      const sweep = () => {
        try { work.purge(this.clock()) }
        catch { /* A busy database is retried next minute. Reads still enforce expiry. */ }
      }
      sweep()
      this.expiry = setInterval(sweep, 60_000)
      this.expiry.unref()
    }
    return work
  }

  close(): void {
    clearInterval(this.expiry)
    this.expiry = undefined
    this.db?.close()
    this.db = undefined
  }

  list(owner: ScanOwner) {
    return this.open().prepare(`
      SELECT id, title, updatedAt, receivedAt, capturedAt
      FROM inbox WHERE subject = ? AND entry IS NOT NULL
      ORDER BY updatedAt DESC, id
    `).all(owner.sub)
  }

  read(owner: ScanOwner, id: string, now: number): ObservationDetail | null {
    const row = this.open().prepare(`
      SELECT entry, receivedAt, expires FROM inbox WHERE subject = ? AND id = ? AND entry IS NOT NULL
    `).get(owner.sub, id)
    if (!row) return null
    return {
      observation: JSON.parse(String(row.entry)),
      receivedAt: Number(row.receivedAt),
      ...(Number(row.expires) > now ? { shareExpiresAt: Number(row.expires) } : {}),
    }
  }

  save(owner: ScanOwner, observation: FieldObservation, now: number, baseUpdatedAt?: number): ObservationReceipt | null {
    const { id, capturedAt, updatedAt, title } = observation
    // Editing invalidates the snapshot. A duplicate retry must leave its link
    // alone, even if the acknowledgement was lost just before sharing.
    const db = this.open()
    const entry = JSON.stringify(observation)
    const result = baseUpdatedAt === undefined ? db.prepare(`
      INSERT INTO inbox (subject, id, capturedAt, updatedAt, receivedAt, title, entry)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (subject, id) DO NOTHING
    `).run(owner.sub, id, capturedAt, updatedAt, now, title, entry) : db.prepare(`
      UPDATE inbox SET updatedAt = ?, receivedAt = ?, title = ?, entry = ?,
        grantHash = NULL, expires = NULL, issuer = NULL, projection = NULL
      WHERE subject = ? AND id = ? AND entry IS NOT NULL AND capturedAt = ? AND updatedAt = ? AND updatedAt < ?
    `).run(updatedAt, now, title, entry, owner.sub, id, capturedAt, baseUpdatedAt, updatedAt)
    if (result.changes) return { id, updatedAt, receivedAt: now }
    const previous = this.read(owner, id, now)
    if (!previous || !isDeepStrictEqual(previous.observation, observation)) return null
    return { id, updatedAt, receivedAt: previous.receivedAt }
  }

  forget(owner: ScanOwner, id: string, updatedAt: number): boolean {
    // Keep only an id reservation to prevent a delayed replay from restoring a
    // deleted photo. All private content and the recipient copy disappear together.
    return !!this.open().prepare(`
      UPDATE inbox SET title = NULL, entry = NULL, grantHash = NULL, expires = NULL,
        capturedAt = 0, updatedAt = 0, receivedAt = 0, issuer = NULL, projection = NULL
      WHERE subject = ? AND id = ? AND updatedAt = ? AND entry IS NOT NULL
    `).run(owner.sub, id, updatedAt).changes
  }

  issue(owner: ScanOwner, id: string, updatedAt: number, preview: ObservationPreview, expires: number): string | null {
    // Guard the revision again because image processing is asynchronous.
    const secret = randomBytes(32).toString('base64url')
    const changed = this.open().prepare(`
      UPDATE inbox SET grantHash = ?, expires = ?, issuer = ?, projection = ?
      WHERE subject = ? AND id = ? AND updatedAt = ? AND entry IS NOT NULL
    `).run(digest(secret), expires, owner.email, JSON.stringify(preview), owner.sub, id, updatedAt)
    return changed.changes ? secret : null
  }

  revoke(owner: ScanOwner, id: string): boolean {
    return !!this.open().prepare(`
      UPDATE inbox SET grantHash = NULL, expires = NULL, issuer = NULL, projection = NULL
      WHERE subject = ? AND id = ? AND entry IS NOT NULL
    `).run(owner.sub, id).changes
  }

  issuePair(owner: ScanOwner, refs: ObservationReference[], photos: string[], now: number): string | null {
    if (refs.length !== 2 || photos.length !== 2) return null
    const [a, b] = [...refs].sort((x, y) => x.id.localeCompare(y.id))
    if (!a || !b || a.id === b.id) return null
    const secret = randomBytes(32).toString('base64url')
    const db = this.open()
    db.prepare('DELETE FROM photoPairs WHERE expires <= ?').run(now)
    // Sort only the lookup key. Photos stay in the reviewed A/B order.
    // Recheck both source revisions in the write after asynchronous rendering.
    const changed = db.prepare(`
      INSERT OR REPLACE INTO photoPairs
      SELECT ?, ?, ?, ?, ?, ?, ?
      WHERE EXISTS (SELECT 1 FROM inbox WHERE subject = ? AND id = ? AND updatedAt = ? AND entry IS NOT NULL)
        AND EXISTS (SELECT 1 FROM inbox WHERE subject = ? AND id = ? AND updatedAt = ? AND entry IS NOT NULL)
    `).run(owner.sub, a.id, b.id, digest(secret), now + 3600000, owner.email, JSON.stringify({ photos }),
      owner.sub, a.id, a.updatedAt, owner.sub, b.id, b.updatedAt)
    return changed.changes ? secret : null
  }

  revokePair(owner: ScanOwner, refs: ObservationReference[]): void {
    const [a, b] = refs.map(r => r.id).sort()
    if (a && b) this.open().prepare('DELETE FROM photoPairs WHERE subject = ? AND firstId = ? AND secondId = ?')
      .run(owner.sub, a, b)
  }

  resolve(secret: string, now: number, allowed: (email: string) => boolean): ObservationPreview | { photos: string[] } | null {
    // Never load the source entry for a recipient. Do not send a private id,
    // owner address, server grant, room label, task or recording.
    const row = this.open().prepare(`
      SELECT issuer, projection FROM inbox WHERE grantHash = ? AND expires > ?
      UNION ALL SELECT issuer, projection FROM photoPairs WHERE grantHash = ? AND expires > ?
    `).get(digest(secret), now, digest(secret), now)
    if (!row || !row.issuer || !allowed(String(row.issuer))) return null
    return JSON.parse(String(row.projection))
  }
}
