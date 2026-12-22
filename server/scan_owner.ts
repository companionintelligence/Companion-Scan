/**
 * scan_owner.ts — who made a capture session or a scan (LOGIN-08 of the 2026-12-04 sign-in review).
 *
 * Until now nothing on the server said who made a scan: the allowlist was the only link between a scan and a person.
 * Now a capture session or an uploaded scan made by a signed-in request records its owner, the Companion Account's Portal
 * user id (`sub`) and email, under `owner`: in the session's `session.json` (POST /sessions, /ingest-video,
 * /ingest-photos) and in an uploaded scan's sidecar (`<scan>.json`, POST /upload-scan). The listings return it
 * (GET /sessions, GET /scans), and `?mine=1` asks for the caller's own only. Without `?mine=1` a listing is what it was,
 * one field longer.
 *
 * The owner is who the session guard let in (portal_auth.ts scanSessionFor): a session this server signed, a URL token
 * made from one, or a Portal device token. Its `sub` is the Portal's user id in each case, the same for one person in the
 * browser and on a headset, so `?mine=1` matches on `sub` alone; the email is kept to show. A request with no session
 * (sign-in off, the open install) records no owner, and a record made before this change has none: neither is anyone's.
 *
 * `owner` is the server's to write. A client cannot set it: an upload's own `owner` is dropped from its sidecar, and the
 * session routes never copy a client's fields into the record.
 */
import { promises as fs } from 'node:fs'
import { writeFileAtomically } from './layers/scan_layers.ts'
import type { SessionClaims } from './portal_auth.ts'

/** The key a session record or a scan's sidecar keeps its owner under. */
export const OWNER_KEY = 'owner'

/** The Companion Account that made a session or a scan. */
export interface ScanOwner {
  /** The Portal's user id. */
  sub: string
  email: string
}

/** The owner a signed-in request records, or null for a request with no session. */
export function ownerOf(claims: Pick<SessionClaims, 'sub' | 'email'> | null | undefined): ScanOwner | null {
  return claims ? { sub: claims.sub, email: claims.email } : null
}

/**
 * The owner a session record or a scan's metadata holds, when it holds a well-formed one. It reads a stored sidecar too,
 * such as the earlier copy's when an upload is stored over a scan ({@link withOwner}).
 */
export function ownerFromRecord(record: Record<string, unknown> | null | undefined): ScanOwner | null {
  const owner = record?.[OWNER_KEY]
  if (!owner || typeof owner !== 'object' || Array.isArray(owner)) return null
  const { sub, email } = owner as Record<string, unknown>
  return typeof sub === 'string' && sub !== '' && typeof email === 'string' ? { sub, email } : null
}

/**
 * The sidecar text an upload is stored with. Any `owner` the client sent is dropped, and `owner` is the request's when
 * it was signed in. With nothing to drop or add the text is kept byte for byte, as patch_validate.ts keeps it.
 *
 * A signed-in upload records its owner whatever its metadata. Text that is not a JSON object (metadata that is not JSON,
 * which patch_validate.ts stores as it came) holds nothing any reader of the sidecar reads: main.ts readScanMeta reads it
 * as `{}`, and the jobs that write the sidecar start it afresh. So with an owner it becomes the owner's record alone; with
 * none it is kept as it came. No sidecar and an owner make one of the owner alone.
 *
 * Every write of a scan's sidecar that starts from a client's metadata goes through here, so that only the server writes
 * `owner`. An upload stored over an earlier copy of the same scan keeps that copy's owner, the person who made the scan,
 * and takes the uploader's only when the copy had none: `withOwner(merged, ownerFromRecord(previous) ?? owner)`.
 */
export function withOwner(sidecar: string | null, owner: ScanOwner | null): string | null {
  if (sidecar === null) return owner ? JSON.stringify({ [OWNER_KEY]: owner }) : null
  let parsed: unknown
  try {
    parsed = JSON.parse(sidecar)
  } catch {
    parsed = null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return owner ? JSON.stringify({ [OWNER_KEY]: owner }) : sidecar
  const record = parsed as Record<string, unknown>
  // Parsed, not searched for: JSON can spell the key with escapes (`"\u006fwner"`).
  if (!owner && !Object.hasOwn(record, OWNER_KEY)) return sidecar
  const rest: Record<string, unknown> = { ...record }
  delete rest[OWNER_KEY]
  return JSON.stringify(owner ? { ...rest, [OWNER_KEY]: owner } : rest)
}

/**
 * Writes `owner` into a session's `session.json` once the route that made the session has written it (the ingest scripts
 * write their own). False when there is no record there to write it into.
 */
export async function recordSessionOwner(sessionDir: string, owner: ScanOwner): Promise<boolean> {
  const path = `${sessionDir}/session.json`
  let record: unknown
  try {
    record = JSON.parse(await fs.readFile(path, 'utf8'))
  } catch {
    return false
  }
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false
  const fields = record as Record<string, unknown>
  fields[OWNER_KEY] = owner
  // Whole or not at all: a record read half written names no owner and is every account's (isAnotherAccounts).
  await writeFileAtomically(path, new TextEncoder().encode(JSON.stringify(fields, null, 2)))
  return true
}

/** Whether a listing asked for the caller's own records only: `?mine=1` or `?mine=true`. Anything else lists every record. */
export function wantsOwnOnly(mine: string | undefined): boolean {
  return mine === '1' || mine === 'true'
}

/** Whether a record with this owner is the caller's: the same Portal user id. A record with no owner is nobody's. */
export function isOwnedBy(owner: ScanOwner | null, caller: ScanOwner | null): boolean {
  return owner !== null && caller !== null && owner.sub === caller.sub
}

/**
 * Whether a session record or a scan's metadata is another account's than `account`: it names an owner (`owner`, well
 * formed or not) and that owner is not `account`. A record that names none is not another account's: it is every
 * allowlisted account's. The rule POST /sessions/:id/keyframes and finalize hold a walk to, which main.ts
 * madeByAnotherAccount asks of the caller and session_deletion.ts sessionIdsLinkedToScan of a scan's own owner.
 */
export function isAnotherAccounts(record: Record<string, unknown> | null | undefined, account: ScanOwner | null): boolean {
  return record?.[OWNER_KEY] !== undefined && !isOwnedBy(ownerFromRecord(record), account)
}

/**
 * Whether the walk whose record is `walk` is another account's than the one a scan's own sidecar (`scan`) records, so
 * that the walk is not the scan's, whatever the sidecar or the walk's record says. Such a link was stored before
 * POST /upload-scan and finalize refused it. A sidecar that records no account (a walk's model, an upload made with no
 * session) can be any walk's. Asked of the sidecar as it is stored: main.ts readScanMeta merges in the walk's record,
 * which would lend the scan the walk's owner. readScanMeta and the photos a Place's link opens (main.ts keyframeDenial)
 * keep to it. Deleting a scan (session_deletion.ts sessionIdsLinkedToScan) keeps to a stricter rule: a scan whose sidecar
 * records no account takes no walk that records another account than the walk it was made from.
 */
export function isAnotherAccountsWalk(
  scan: Record<string, unknown> | null | undefined,
  walk: Record<string, unknown> | null | undefined,
): boolean {
  const owner = ownerFromRecord(scan)
  return owner !== null && isAnotherAccounts(walk, owner)
}
