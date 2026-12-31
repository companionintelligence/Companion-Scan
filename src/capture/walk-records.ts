/**
 * The phone's own copy of a walk goes once the Scan server has the walk, or once the person deletes it (wave 29's 0009;
 * docs/adr/0019).
 *
 * A walk is kept on this phone twice: as the scan the outbox sends (./scan-outbox.ts), whose bytes go once the server
 * holds them and as the record the scanner writes while the walk runs (src/scene/store.ts), its things and its photos.
 * Nothing on the phone opens that record once the walk has ended.
 *
 * Whether the server has all of a record is read from the outbox's rows, which a finished walk's save marks with the
 * record and the AR run it came from. A save holds one run's things and no others (DetectionStore.currentRunDetections),
 * so a record stays while:
 *
 *  - a finished save of it still waits, or was refused;
 *  - it holds a thing or a photo of a run that no finished save carries: the walk a closed app cut short, which was
 *    resumed and never saved. An autosave doesn't count, since the walk went on after it;
 *  - it is the record the page is writing to now.
 *
 * A record from a build that marked no rows stays too: nothing on the phone says the server has it.
 */
import type { CaptureRecord, StoredDetection } from '../scene/store.ts'
import type { ScanOutboxRecord } from './scan-outbox.ts'

/** The parts of the scanner's store this reads, so a test can pass its own. */
export interface WalkRecords {
  readonly sessionId: string
  readonly captures: ReadonlyMap<string, Pick<CaptureRecord, 'sessionId' | 'arRunId'>>
  allSessions(): Promise<Array<{ sessionId: string }>>
  readSession(sessionId: string): Promise<ReadonlyMap<string, Pick<StoredDetection, 'arRunId'>> | null>
  deleteSession(sessionId: string): Promise<boolean>
}

export interface ForgetOptions {
  /** What the person just deleted from this phone. Each was the only copy, so what it carried is let go as if sent. */
  deleted?: ScanOutboxRecord | readonly ScanOutboxRecord[]
  /** The page's own walk is over (a refused save's Delete, before the page goes back to Home), so its record may go too. */
  walkEnded?: boolean
}

/**
 * Deletes each record whose walk the server holds in full, or the person deleted. Resolves with the ids that went. One
 * that can't go is logged and stays until the next time.
 */
export async function forgetWalks(rows: readonly ScanOutboxRecord[], records: WalkRecords, options: ForgetOptions = {}): Promise<string[]> {
  const done = new Map<string, Set<string>>()
  const waiting = new Set<string>()
  for (const row of rows) {
    if (row.walk && row.state !== 'synced') waiting.add(row.walk.sessionId)
  }
  for (const { walk } of [...rows.filter((row) => row.state === 'synced'), ...[options.deleted ?? []].flat()]) {
    if (walk) done.set(walk.sessionId, (done.get(walk.sessionId) ?? new Set()).add(walk.arRunId))
  }
  if (done.size === 0) return []
  const inUse = (sessionId: string): boolean => sessionId === records.sessionId && !options.walkEnded
  const gone: string[] = []
  for (const { sessionId } of await records.allSessions()) {
    const runs = done.get(sessionId)
    if (!runs || waiting.has(sessionId)) continue
    const things = await records.readSession(sessionId)
    if (!things) continue
    const photos = [...records.captures.values()].filter((capture) => capture.sessionId === sessionId)
    if (![...things.values(), ...photos].every(({ arRunId }) => arRunId !== undefined && runs.has(arRunId))) continue
    if (inUse(sessionId)) continue
    try {
      if (await records.deleteSession(sessionId)) gone.push(sessionId)
    } catch (error) {
      console.warn('[walk-records] a walk this phone no longer needs stays for now:', error)
    }
  }
  return gone
}
