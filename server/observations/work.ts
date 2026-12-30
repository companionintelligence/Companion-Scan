import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { ScanOwner } from '../scan_owner.ts'
import type { TeamWork, WallPin } from '../../src/shared/field-work.ts'
import { record, validObservationId } from './evidence.ts'

const digest = (s: string) => createHash('sha256').update(s).digest('hex')

export const workTables = `
  CREATE TABLE IF NOT EXISTS wallPins (
    subject TEXT NOT NULL, id TEXT NOT NULL, updatedAt INTEGER NOT NULL, source TEXT NOT NULL,
    wall INTEGER NOT NULL, along REAL NOT NULL, up REAL NOT NULL,
    PRIMARY KEY (subject,id,source)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS receiveCodes (
    recipient TEXT PRIMARY KEY, digest TEXT UNIQUE NOT NULL, email TEXT NOT NULL, expires INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS tasks (
    ticket TEXT PRIMARY KEY, subject TEXT NOT NULL, issuer TEXT NOT NULL,
    id TEXT NOT NULL, updatedAt INTEGER NOT NULL, taskId TEXT NOT NULL,
    recipient TEXT NOT NULL, text TEXT NOT NULL, expires INTEGER NOT NULL,
    reported INTEGER NOT NULL DEFAULT 0, UNIQUE(subject,id,taskId)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS pinSource ON wallPins(subject,source);
  CREATE INDEX IF NOT EXISTS taskExpiry ON tasks(expires);
  CREATE INDEX IF NOT EXISTS codeExpiry ON receiveCodes(expires);
  CREATE INDEX IF NOT EXISTS taskInbox ON tasks(recipient,expires);
  CREATE TRIGGER IF NOT EXISTS forgetWork AFTER UPDATE OF entry ON inbox
  BEGIN
    DELETE FROM wallPins WHERE subject = OLD.subject AND id = OLD.id;
    DELETE FROM tasks WHERE subject = OLD.subject AND id = OLD.id;
  END;
`

export function validPin(data: unknown): data is WallPin {
  return (
    record(data) &&
    Object.keys(data).length === 6 &&
    typeof data.id === 'string' &&
    validObservationId(data.id) &&
    Number.isSafeInteger(data.updatedAt) &&
    typeof data.source === 'string' &&
    /^[0-9a-f]{64}$/.test(data.source) &&
    typeof data.wall === 'number' &&
    Number.isInteger(data.wall) &&
    data.wall >= 0 &&
    data.wall < 512 &&
    [data.along, data.up].every((x) => typeof x === 'number' && x >= 0 && x < 10000)
  )
}

/** Only called behind the owner and session middleware. Pins never authorise a
 * read of a scan. Work tickets grant just a task sentence and a self-report. */
export class FieldWork {
  private readonly db: DatabaseSync
  constructor(db: DatabaseSync) {
    this.db = db
  }

  purge(now: number): void {
    this.db.prepare('DELETE FROM tasks WHERE expires<=?').run(now)
    this.db.prepare('DELETE FROM receiveCodes WHERE expires<=?').run(now)
  }

  activeCode(owner: ScanOwner, code: string, now: number) {
    return !!this.db
      .prepare('SELECT 1 FROM receiveCodes WHERE recipient=? AND digest=? AND expires>?')
      .get(owner.sub, digest(code), now)
  }

  pins(owner: ScanOwner, source: string) {
    return this.db
      .prepare('SELECT id, updatedAt, source, wall, along, up FROM wallPins WHERE subject=? AND source=?')
      .all(owner.sub, source)
  }

  move(owner: ScanOwner, p: WallPin, previous: WallPin) {
    if (previous.id !== p.id || previous.updatedAt !== p.updatedAt || previous.source !== p.source) return false
    return !!this.db
      .prepare(
        `UPDATE wallPins SET wall=?, along=?, up=?
      WHERE subject=? AND id=? AND updatedAt=? AND source=? AND wall=? AND along=? AND up=?`,
      )
      .run(p.wall, p.along, p.up, owner.sub, p.id, p.updatedAt, p.source, previous.wall, previous.along, previous.up)
      .changes
  }

  pin(owner: ScanOwner, p: WallPin, remove: boolean) {
    if (remove)
      return !!this.db
        .prepare(
          `DELETE FROM wallPins WHERE subject=? AND id=? AND updatedAt=?
      AND source=? AND wall=? AND along=? AND up=?`,
        )
        .run(owner.sub, p.id, p.updatedAt, p.source, p.wall, p.along, p.up).changes
    // Creation cannot overwrite a point saved in another editor. Count and
    // insert in one SQLite statement, including when two processes race.
    return !!this.db
      .prepare(
        `INSERT OR IGNORE INTO wallPins
      SELECT subject, id, updatedAt, ?, ?, ?, ? FROM inbox
      WHERE subject=? AND id=? AND updatedAt=? AND entry IS NOT NULL
      AND (SELECT COUNT(*) FROM wallPins WHERE subject=? AND id=?) < 8`,
      )
      .run(p.source, p.wall, p.along, p.up, owner.sub, p.id, p.updatedAt, owner.sub, p.id).changes
  }

  receive(owner: ScanOwner, now: number, cancel: boolean) {
    this.purge(now)
    if (cancel) {
      this.db.prepare('DELETE FROM receiveCodes WHERE recipient=?').run(owner.sub)
      return { cancelled: true }
    }
    const code = randomBytes(12).toString('hex')
    const expires = now + 600000
    this.db
      .prepare('INSERT OR REPLACE INTO receiveCodes VALUES (?,?,?,?)')
      .run(owner.sub, digest(code), owner.email, expires)
    return { code, expires }
  }

  assign(
    owner: ScanOwner,
    now: number,
    allowed: (email: string) => boolean,
    ref: { id: string; updatedAt: number; taskId: string; code: string; text: string },
  ) {
    const db = this.db
    db.exec('BEGIN IMMEDIATE')
    try {
      const recipient = db
        .prepare('SELECT recipient,email FROM receiveCodes WHERE digest=? AND expires>?')
        .get(digest(ref.code), now)
      if (!recipient || recipient.recipient === owner.sub || !allowed(String(recipient.email))) return null
      const ticket = randomUUID(),
        expires = now + 7 * 86400000
      // Assignments never transfer silently. Revoke the previous one first.
      db.prepare('DELETE FROM tasks WHERE expires<=?').run(now)
      const assigned = db
        .prepare(
          `INSERT OR IGNORE INTO tasks(ticket,subject,issuer,id,updatedAt,taskId,recipient,text,expires)
        SELECT ?,subject,?,id,updatedAt,?,?,?,? FROM inbox WHERE subject=? AND id=? AND updatedAt=? AND entry IS NOT NULL`,
        )
        .run(
          ticket,
          owner.email,
          ref.taskId,
          recipient.recipient!,
          ref.text,
          expires,
          owner.sub,
          ref.id,
          ref.updatedAt,
        )
      if (!assigned.changes) return null
      db.prepare('DELETE FROM receiveCodes WHERE recipient=?').run(recipient.recipient!)
      db.exec('COMMIT')
      return { ticket, expires }
    } finally {
      if (db.isTransaction) db.exec('ROLLBACK')
    }
  }

  team(owner: ScanOwner, now: number, allowed: (email: string) => boolean): TeamWork {
    this.purge(now)
    const rows = this.db
      .prepare(`SELECT * FROM tasks WHERE (subject=? OR recipient=?) AND expires>? ORDER BY expires DESC`)
      .all(owner.sub, owner.sub, now)
    const team: TeamWork = { received: [], sent: [] }
    for (const row of rows) {
      const summary = {
        ticket: String(row.ticket),
        text: String(row.text),
        expires: Number(row.expires),
        reported: !!row.reported,
      }
      if (row.subject === owner.sub)
        team.sent.push({
          ...summary,
          id: String(row.id),
          updatedAt: Number(row.updatedAt),
          taskId: String(row.taskId),
        })
      else if (allowed(String(row.issuer))) team.received.push(summary)
    }
    return team
  }

  change(owner: ScanOwner, now: number, allowed: (email: string) => boolean, ticket: string, revoke: boolean) {
    if (revoke)
      return !!this.db.prepare('DELETE FROM tasks WHERE subject=? AND ticket=?').run(owner.sub, ticket).changes
    const row = this.db
      .prepare('SELECT issuer FROM tasks WHERE recipient=? AND ticket=? AND expires>?')
      .get(owner.sub, ticket, now)
    return (
      !!row &&
      allowed(String(row.issuer)) &&
      !!this.db
        .prepare('UPDATE tasks SET reported=1 WHERE recipient=? AND ticket=? AND expires>?')
        .run(owner.sub, ticket, now).changes
    )
  }
}
