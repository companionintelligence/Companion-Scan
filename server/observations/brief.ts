import type { ObservationBrief, ObservationReference, ObservationTask } from '../../src/shared/field-observation.ts'
import type { ObservationDetail } from './store.ts'
import { record, validObservationId } from './evidence.ts'

function isRef(value: unknown): value is ObservationReference {
  return record(value) && typeof value.id === 'string' && validObservationId(value.id) &&
    Number.isSafeInteger(value.updatedAt) && (value.receivedAt === undefined || Number.isSafeInteger(value.receivedAt)) &&
    Object.keys(value).every(k => k === 'id' || k === 'updatedAt' || k === 'receivedAt')
}

export function selection(value: unknown): ObservationReference[] | null {
  if (!record(value) || Object.keys(value).length !== 1 || !Array.isArray(value.receipts) ||
      value.receipts.length < 1 || value.receipts.length > 2 || !value.receipts.every(isRef)) return null
  return new Set(value.receipts.map(r => r.id)).size === value.receipts.length ? value.receipts : null
}

const state = { needed: 'Open', attached: 'Documented', verified: 'Approved' }
const safeLine = (value: string) => value.replace(/[\u0000-\u001f\u007f\u2028-\u202e\u2066-\u2069]/g, ' ').trim()

function byLabel(list: ObservationTask[]) {
  const labels = new Map<string, ObservationTask | null>()
  for (const item of list) {
    const key = item.text.trim()
    labels.set(key, labels.has(key) ? null : item)
  }
  return labels
}

/** Deterministic text and machine-readable citations for exactly the receipts
 * selected. Never infer a physical change or a completed job from task state. */
export function buildObservationBrief(records: ObservationDetail[]): ObservationBrief {
  const ordered = [...records].sort((a, b) => a.observation.capturedAt - b.observation.capturedAt)
  const sources = ordered.map<ObservationBrief['sources'][number]>(({ observation: o, receivedAt }, index) => {
    const counts = { open: 0, documented: 0, approved: 0 }
    for (const task of o.checklist) {
      if (task.review === 'verified') counts.approved++
      else if (task.review === 'attached') counts.documented++
      else counts.open++
    }
    return {
      id: o.id, capturedAt: o.capturedAt, receivedAt, updatedAt: o.updatedAt,
      reference: index === 0 ? 'A' : 'B', title: o.title, checklist: o.checklist, counts,
      media: o.media ? o.media.startsWith('data:image/') ? 'photo' : 'video' : 'none',
    }
  })
  const lines = ['Visit brief · Draft', 'Approval records a person’s review of evidence. It does not certify completed work.']
  // Compare original JPEGs before marks are baked into the reviewed previews.
  // Different bytes do not prove a new viewpoint or a change in the room.
  if (ordered.length === 2 && sources[0]!.media === 'photo' &&
      ordered[0]!.observation.media === ordered[1]!.observation.media) {
    lines.push('Same source photo in [A] and [B]. Capture another angle before comparing views.')
  }
  for (const source of sources) {
    const { reference: ref, counts, checklist, media, capturedAt } = source
    const utc = new Date(capturedAt).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC')
    lines.push('', `[${ref}] ${safeLine(source.title)} · ${utc}`)
    lines.push(`${counts.open} open · ${counts.documented} documented · ${counts.approved} approved`)
    if (!checklist.length) lines.push('No checklist recorded.')
    for (const task of checklist) {
      const attachment = task.review === 'needed' ? 'new evidence needed' : media
      lines.push(`• ${state[task.review]} · ${safeLine(task.text)} (${attachment}) [${ref}]`)
    }
    // A task that was open months ago may already be approved today.
    // Only the latest selected visit can suggest a next action.
    if (source !== sources.at(-1)) continue
    const next = checklist.find(t => t.review === 'needed') ?? checklist.find(t => t.review === 'attached')
    if (next) lines.push((next.review === 'needed' ? 'Capture next — ' : 'Review next — ') + safeLine(next.text) + ' [' + ref + ']')
  }
  if (sources.length === 2) {
    const first = byLabel(sources[0]!.checklist)
    const second = byLabel(sources[1]!.checklist)
    const matches = [...first.keys()].filter(key => first.get(key) && second.get(key))
    lines.push('', 'Matching checklist text · [A] and [B]')
    if (!matches.length) lines.push('No unambiguous matching rows.')
    for (const key of matches) {
      lines.push(`• ${safeLine(key)} · ${state[first.get(key)!.review]} [A] → ${state[second.get(key)!.review]} [B]`)
    }
    lines.push('A repeated label can describe different objects. Check both sources before reporting a change.')
  }
  return { draft: lines.join('\n'), sources }
}
