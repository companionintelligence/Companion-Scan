import { apiCredentials, apiUrl, appHasNoServer } from '../shared/api-base.ts'
import { noQueueHeaders } from '../project/frame-sync.ts'
import { briefKind } from '../shared/scene-tasks.ts'
import type { SceneReply, SceneTurn } from './scene-companion.ts'

type Planes = { floors: number; walls: number; ceilings: number }
const bounded = (n: number) => Number.isFinite(n) ? Math.min(100_000, Math.max(0, Math.trunc(n))) : 0

/** Project at send time. A walk's labels, IDs, photos and positions stay on the device. */
export function summarizeWalk<T extends { label: string }>(
  detections: Iterable<T>, unsure: (row: T) => boolean, tracking: boolean, photos: number, planes?: Planes,
) {
  const rows = new Map<string, {kind: string; count: number; uncertain: number}>()
  let truncated = false
  for (const detection of detections) {
    const kind = briefKind(detection.label)
    const row = rows.get(kind) ?? { kind, count: 0, uncertain: 0 }
    if (row.count >= 100_000) { truncated = true; continue }
    row.count++
    if (unsure(detection)) row.uncertain++
    rows.set(kind, row)
  }
  const observations = [...rows.values()].sort((a, b) =>
    Number(a.kind === 'object') - Number(b.kind === 'object') || b.count - a.count).slice(0, 32)
  return { observations, truncated: truncated || rows.size > observations.length, tracking, photos: bounded(photos),
    planes: tracking && planes ? { floors: bounded(planes.floors), walls: bounded(planes.walls), ceilings: bounded(planes.ceilings) } : null }
}

export class SceneRequestError extends Error {}
const actions = { things: 'Show things', more: 'Scan options', guide: 'Guide rescan', plan: 'Show floor plan', photos: 'Review photos' }

type Target = { live: ReturnType<typeof summarizeWalk> } | { slug: string; scanIds: string[] | null; token: string }
/** Keep direct camera commands, including any private names, out of chat history. */
function walkCommand(live: ReturnType<typeof summarizeWalk>, question: string): SceneReply | null {
  const command = question.trim().toLowerCase().replace(/[.!?]+$/, '')
  const result = { local: true, source: 'On this device' }
  if (/^(?:undo|rename|relabel|delete)\b/.test(command)) {
    return { ...result, answer: 'Open Things to review a tag, or save the walk and edit it in the viewer.',
      actions: [{ id: 'things', label: actions.things }] }
  }
  if (/^(?:guide (?:a |my )?rescan|rescan|guide me)$/.test(command)) {
    return { ...result, answer: 'Start the guide to see what needs another view as you move.',
      actions: [{ id: 'guide', label: actions.guide }] }
  }
  const match = /^(?:highlight|rescan|find)\s+(?:(?:all|the|my)\s+)?(.+)$/.exec(command)
  if (!match) return null
  const row = live.observations.find(({ kind }) => kind !== 'object' && (kind === match[1] || kind + 's' === match[1]))
  if (!row) return { ...result, answer: 'I couldn’t match that name in this walk’s summary. Check Things for other tags.',
    actions: [{ id: 'things', label: actions.things }, { id: 'guide', label: actions.guide }] }
  return { ...result, answer: 'Tap Find to highlight the matching tags and try another angle.',
    actions: [{ id: 'find:' + row.kind, label: 'Find ' + row.kind }, { id: 'things', label: actions.things }] }
}

export async function askScene(target: Target, question: string, history: readonly SceneTurn[], signal: AbortSignal): Promise<SceneReply> {
  signal.throwIfAborted()
  if ('live' in target) {
    const local = walkCommand(target.live, question)
    if (local) return local
  }
  if (appHasNoServer()) throw new SceneRequestError('Connect to a Scan server to ask Companion.')
  const live = 'live' in target
  const path = live ? '/capture/ask' : '/worlds/' + encodeURIComponent(target.slug) + '/ask'
  const data = live ? { live: target.live } : !target.scanIds ? {}
    : target.scanIds.length === 1 ? { scanId: target.scanIds[0] } : { scanIds: target.scanIds }
  const response = await fetch(apiUrl(path), {
    method: 'POST', credentials: apiCredentials(), signal, redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
    headers: { 'Content-Type': 'application/json', ...noQueueHeaders(),
      ...(!live && target.token ? { Authorization: 'Bearer ' + target.token } : {}) },
    body: JSON.stringify({ question, history, ...data }),
  })
  if (!response.ok) {
    const messages: Record<number, string> = {
      401: 'Sign in to Scan to ask Companion.',
      403: live ? 'Sign in to Scan to ask Companion.' : 'Open this Place with editor access to ask Companion.',
      409: 'The scene has changed. Reopen it and try again.',
      429: 'The Hub is busy. Try again in a moment.',
      504: 'The Hub took too long. Try asking about one part of the scene.',
    }
    if (response.status === 503 && (await response.json().catch(() => null))?.code === 'unconfigured') {
      throw new SceneRequestError('Connect this Scan server to a Companion Hub model to enable questions.')
    }
    throw new SceneRequestError(messages[response.status] ?? 'Companion couldn’t read the scene. Refresh and try again.')
  }
  const result = await response.json()
  if (typeof result?.answer !== 'string' || !result.answer.trim()) throw new Error('No answer')
  const ids = new Set<string>(Array.isArray(result.actions) ? result.actions.map((a: unknown) =>
    typeof a === 'object' && a && 'id' in a && typeof a.id === 'string' ? a.id : '') : [])
  const allowed = live ? ['guide', 'things', 'more'] as const : ['things', 'plan', 'photos'] as const
  const buttons = allowed.filter(id => ids.has(id)).map(id => ({ id: String(id), label: actions[id] }))
  for (const id of ids) {
    if (!id.startsWith('find:')) continue
    const kind = id.slice(5)
    if (kind === 'object' || briefKind(kind) !== kind) continue
    if (live && !target.live.observations.some(row => row.kind === kind)) continue
    buttons.unshift({ id, label: 'Find ' + kind + (live ? '' : ' in Place') })
  }
  return {
    answer: result.answer,
    source: (live ? 'Live walk' : 'Saved scene') + (result.mode === 'evidence' ? ' · Scan evidence' : ' · Companion Hub'),
    evidence: Array.isArray(result.evidence) ? result.evidence.filter((e: unknown) => typeof e === 'string').slice(0, 8) : [],
    actions: buttons.slice(0, 3),
  }
}
