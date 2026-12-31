import { briefKind } from '../shared/scene-tasks.ts'
import { sameDestination, type ScanDestination } from '../shared/scan-destination.ts'
import type { Draft, ObservationScope } from '../ui/fp/observation-store.ts'
import { h, iconEl } from '../ui/fp/dom.ts'

type Row = { kind: string, count: number, uncertain: number }
export type Shot = { kind: string, text: string }
export type SaveShot = (shot: Shot, current: () => boolean) => Promise<boolean>

/** Reconstruct exact Scan evidence rows from this walk's bounded counts.
 * Never copy a model's free text, arbitrary OCR or an old Place into a draft. */
export function requestedShots(rows: readonly Row[], evidence?: string): Shot[] {
  const lines = evidence?.split('\n', 8)
  if (lines && lines[0] !== 'Checklist from this walk') return []
  const matches = new Map<string, Shot>()
  for (const { kind, count, uncertain } of rows) {
    if (kind === 'object' || briefKind(kind) !== kind || !Number.isSafeInteger(count) || count < 1 || count > 100_000 ||
        !Number.isSafeInteger(uncertain) || uncertain < 0 || uncertain > count) continue
    const text = 'Verify ' + kind + ' · ' + count + (count === 1 ? ' sighting' : ' sightings') + ' · ' + uncertain + ' to check'
    if (lines ? lines.includes('□ ' + text) : uncertain > 0) {
      matches.set(kind, { kind, text })
    }
  }
  return [...matches.values()].slice(0, 6)
}

/** Insert only, scoped to the original walk. Never open another camera or enqueue a send. */
export async function keepRequestedShot(
  shot: Shot, expected: ScanDestination | null, scope: Pick<ObservationScope, 'current' | 'key' | 'owner'>,
  current: () => boolean, insert: (key: string, id: string, previous: undefined, row: Draft) => Promise<boolean>,
): Promise<boolean> {
  if (!current() || !scope.current()) return false
  if (expected?.subject ? !scope.owner || !sameDestination(expected, scope.owner) : !!scope.owner) return false
  const now = Date.now()
  const id = crypto.randomUUID()
  return insert(scope.key, id, undefined, {
    data: {
      id, title: 'Another angle · ' + shot.kind, capturedAt: now, updatedAt: now,
      note: 'Show the ' + shot.kind + ' from another angle. Check for duplicate sightings before counting.',
      checklist: [{ id: crypto.randomUUID(), text: shot.text, review: 'needed' }],
    },
  })
}

export function shotControls(doc: Document, shots: Shot[], current: () => boolean, save: SaveShot) {
  const group = h(doc, 'details', 'sc-shot-list', {}, [
    h(doc, 'summary', '', {}, [iconEl(doc, 'chevron-down', 16), 'Save a photo request']),
    h(doc, 'p', '', {}, ['Choose a detail to keep on this device. Add the photo after this walk.']),
  ])
  const notice = h(doc, 'p', '', { role: 'status' })
  for (const shot of shots) {
    const button = h(doc, 'button', 'sc-proof', { type: 'button' }, ['Save request · ' + shot.kind])
    button.addEventListener('click', async () => {
      if (button.disabled || !current()) return
      button.disabled = true
      const saved = await save(shot, current).catch(() => false)
      if (saved) button.textContent = 'Saved · ' + shot.kind
      else button.disabled = false
      notice.textContent = saved ? 'Find it in Home → More ways to scan → Quick capture → Inbox.' : 'Request not saved. Check your account and free space.'
    })
    group.append(button)
  }
  group.append(notice)
  return group
}
