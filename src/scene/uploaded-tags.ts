/**
 * A tag edited or deleted on the phone after its scan went up reaches that scan too (TAM-5).
 *
 * Before, an edit in History or the side panel changed only this phone's copy (DetectionStore.updateDetection and
 * removeDetection): the scan on the server kept the old label for good, and a tag deleted after End scan never left the
 * phone. Now each edit is sent to every uploaded scan that holds the tag, as an object patch (POST
 * /scans/:filename/tag-edits, server/world/scan_tag_edit.ts), the patch the editor writes, so the editor, the Memory push
 * and the world export all see it. A scan uploaded after the edit carries it in its own GLB, as before.
 *
 * A tag is named by its objectId (src/shared/object-id.ts): the store mints it once, and every export writes it into the
 * GLB node and the sidecar entry, so one id names the tag in each scan it went up in (a walk's autosaves and its End
 * scan). UploadedTags keeps, for each scan this device uploaded, the ids it holds, in localStorage so a reload keeps
 * them. tagEditOf says what an edit changed.
 *
 * What is not sent:
 *   - a description emptied on the phone: a patch's `null` puts the scan's own description back, which is the text the
 *     person just removed, and '' changes nothing. The next scan the phone uploads has it empty;
 *   - an edit while the server cannot be reached: the scans named stay as they were, and the next upload carries it.
 *     Requests to /scans are not in the service worker's offline queue (public/sw.js).
 *
 * What does not reach the scan: a fact cleared on the phone that the tag went up with. The scan keeps it, the server says
 * so (`kept`, server/world/scan_tag_edit.ts), and the person is told (keptFactsLine) rather than that it was saved.
 *
 * Pure apart from the Storage and the sender it is handed: tests/unit/node runs it.
 */
import { FACT_NAMES, OBJECT_FACT_KEYS } from '../shared/object-facts.ts'
import { isObjectId } from '../shared/object-id.ts'
import type { WorldDetection } from '../spatial/resolver.ts'
import type { ObjectFactKey, ObjectFactsPatch } from '../world/types.ts'

/** What an edit changes on an uploaded tag: the body of a tag edit without the tag's id. */
export interface TagChange {
  label?: string
  description?: string
  facts?: ObjectFactsPatch
  /** false: a person deleted the tag. The editor's Delete hides an object, and so does this. */
  visible?: boolean
}

/** One scan this device uploaded, and the tags it holds. */
export interface UploadedScanTags {
  filename: string
  objectIds: string[]
  /** When it went up, in epoch milliseconds. */
  at: number
}

/** How many uploaded scans are kept. The oldest goes first: an edit to its tags then stays with the newer scans. */
export const MAX_REMEMBERED_SCANS = 30

type TagStorage = Pick<Storage, 'getItem' | 'setItem'>

function readRecords(storage: TagStorage | null, key: string): UploadedScanTags[] {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(key) ?? '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((entry): UploadedScanTags[] => {
      if (!entry || typeof entry !== 'object') return []
      const { filename, objectIds, at } = entry as Record<string, unknown>
      if (typeof filename !== 'string' || filename === '' || !Array.isArray(objectIds)) return []
      return [{ filename, objectIds: objectIds.filter(isObjectId), at: typeof at === 'number' ? at : 0 }]
    })
  } catch {
    // An unreadable record is a list of none: the next upload starts it again.
    return []
  }
}

export class UploadedTags {
  private records: UploadedScanTags[]
  private readonly storage: TagStorage | null
  private readonly key: string

  constructor(storage: TagStorage | null, key: string) {
    this.storage = storage
    this.key = key
    this.records = readRecords(storage, key)
  }

  /** `filename` went up holding the tags `objectIds`. A later upload under the same name replaces the earlier record. */
  record(filename: string, objectIds: readonly string[], at: number = Date.now()): void {
    const ids = [...new Set(objectIds.filter(isObjectId))]
    this.records = this.records.filter((record) => record.filename !== filename)
    if (ids.length > 0) this.records.push({ filename, objectIds: ids, at })
    if (this.records.length > MAX_REMEMBERED_SCANS) this.records.splice(0, this.records.length - MAX_REMEMBERED_SCANS)
    this.save()
  }

  /** The uploaded scans that hold the tag `objectId`, newest first. */
  scansHolding(objectId: string): string[] {
    return this.records.filter((record) => record.objectIds.includes(objectId)).map((record) => record.filename).reverse()
  }

  /** `filename` no longer holds `objectId` as far as the server knows (it answered 404): it is not sent there again. */
  forgetTag(filename: string, objectId: string): void {
    const record = this.records.find((candidate) => candidate.filename === filename)
    if (!record) return
    record.objectIds = record.objectIds.filter((id) => id !== objectId)
    if (record.objectIds.length === 0) this.records = this.records.filter((candidate) => candidate !== record)
    this.save()
  }

  private save(): void {
    try {
      this.storage?.setItem(this.key, JSON.stringify(this.records))
    } catch {
      // A full or blocked storage keeps the list for this page only.
    }
  }
}

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/**
 * What a person's edit of a tag, `before` into `after` (DetectionStore.updateDetection), changes on the scans it went up
 * in, or null when nothing there changes. Read from the two detections, not from the form, so only what the store kept
 * is sent: a label as cleaned, a fact as checked.
 */
export function tagEditOf(
  before: Pick<WorldDetection, 'label' | 'description' | 'facts'>,
  after: Pick<WorldDetection, 'label' | 'description' | 'facts'>,
): TagChange | null {
  const change: TagChange = {}
  if (after.label !== before.label && after.label.trim() !== '') change.label = after.label
  if (after.description !== before.description && typeof after.description === 'string' && after.description.trim() !== '') {
    change.description = after.description
  }
  const facts: Record<string, unknown> = {}
  for (const key of OBJECT_FACT_KEYS) {
    const was = before.facts?.[key]
    const now = after.facts?.[key]
    if (!sameValue(was, now)) facts[key] = now ?? null
  }
  if (Object.keys(facts).length > 0) change.facts = facts as ObjectFactsPatch
  return Object.keys(change).length > 0 ? change : null
}

export interface TagEditSender {
  /** POST `body` (JSON) to POST /scans/:filename/tag-edits and give back the reply. */
  post(filename: string, body: string): Promise<Response>
}

/** The refusals that mean a scan will never hold the tag (ScanTagEditCode in server/world/scan_tag_edit.ts). */
const GONE_CODES: ReadonlySet<string> = new Set(['scan-not-found', 'tag-not-in-scan'])

/** The `code` and `kept` of a tag edit's reply, as far as it has them. */
async function readReply(response: Response): Promise<{ code: string | null; kept: ObjectFactKey[] }> {
  const body: unknown = await response.json().catch(() => null)
  const record = body && typeof body === 'object' ? body as Record<string, unknown> : {}
  const kept = Array.isArray(record['kept'])
    ? record['kept'].filter((key): key is ObjectFactKey => (OBJECT_FACT_KEYS as readonly unknown[]).includes(key))
    : []
  return { code: typeof record['code'] === 'string' ? record['code'] : null, kept }
}

/**
 * The uploaded scans where a tag a merge folded away (`gone`) is a second tag of the object `into` names: those that
 * hold both. A scan that holds only `gone` keeps it, as its one mark of that object.
 */
export function foldedTagScans(tags: UploadedTags, gone: string | undefined, into: string | undefined): string[] {
  if (!isObjectId(gone) || !isObjectId(into)) return []
  const both = new Set(tags.scansHolding(into))
  return tags.scansHolding(gone).filter((filename) => both.has(filename))
}

/**
 * Send `change` for the tag `objectId` to each uploaded scan that holds it (or to `filenames`, when given). Gives the scans that took it, those that did
 * not, and the facts it cleared that a scan went up with and keeps (`kept`). A scan that is gone or does not hold the
 * tag (a 404 with code `scan-not-found` or `tag-not-in-scan`) is not asked again; any other failure, a scan still waiting
 * for its Place among them, leaves the record as it was. A scan that kept every fact the change cleared, and had nothing
 * else to change (409 `fact-in-scan`), was reached: it is neither sent nor failed.
 */
export async function sendTagEdit(
  sender: TagEditSender,
  tags: UploadedTags,
  objectId: string | undefined,
  change: TagChange,
  filenames?: readonly string[],
): Promise<{ sent: string[]; failed: string[]; kept: ObjectFactKey[] }> {
  const sent: string[] = []
  const failed: string[] = []
  const kept = new Set<ObjectFactKey>()
  if (!isObjectId(objectId)) return { sent, failed, kept: [] }
  const body = JSON.stringify({ objectId, ...change })
  for (const filename of filenames ?? tags.scansHolding(objectId)) {
    try {
      const response = await sender.post(filename, body)
      const reply = await readReply(response)
      for (const key of reply.kept) kept.add(key)
      if (response.ok) {
        sent.push(filename)
        continue
      }
      if (response.status === 409 && reply.code === 'fact-in-scan') continue
      if (response.status === 404 && reply.code !== null && GONE_CODES.has(reply.code)) tags.forgetTag(filename, objectId)
      failed.push(filename)
    } catch {
      failed.push(filename)
    }
  }
  return { sent, failed, kept: OBJECT_FACT_KEYS.filter((key) => kept.has(key)) }
}

/**
 * What the person is told when an uploaded scan kept facts they cleared (sendTagEdit's `kept`). `saved`: the rest of the
 * change reached a scan.
 */
export function keptFactsLine(kept: readonly ObjectFactKey[], saved: boolean): string {
  const names = kept.map((key) => FACT_NAMES[key] ?? key)
  const list = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`
  const why = 'a fact cannot be taken out of a scan once it is uploaded.'
  return saved
    ? `Tag change saved to the uploaded scan, which keeps the ${list} it went up with: ${why}`
    : `Tag changed on this phone. The uploaded scan keeps the ${list} it went up with: ${why}`
}
