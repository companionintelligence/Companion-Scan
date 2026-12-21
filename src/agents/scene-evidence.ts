/** Editor-only sighting cards. No URL, selector or action supplied by an answer is executed. */
import { apiCredentials, apiUrl } from '../shared/api-base.ts'
import { noQueueHeaders } from '../project/frame-sync.ts'
import { briefKind } from '../shared/scene-tasks.ts'
import { h, iconEl } from '../ui/fp/dom.ts'

export interface SightingCard {
  reference: string
  kind: string
  capturedAt: string
  area?: string
  device?: string
  confidence: 'low' | 'medium' | 'high'
  measured: boolean
  needsReview: boolean
  distanceM?: number
  from?: string
}

const referenceKey = /^[a-f0-9]{32}$/
const name = (s: unknown) => typeof s === 'string' && s.length <= 120 ? s.replace(/[\x00-\x1f]/g, ' ').trim() : undefined

export function sightingCards(value: unknown): SightingCard[] {
  if (!Array.isArray(value)) return []
  return value.slice(0, 6).flatMap(item => {
    if (!item || typeof item !== 'object') return []
    const { reference, kind, capturedAt, confidence, measured, needsReview, distanceM, from } = item
    if (typeof reference !== 'string' || !referenceKey.test(reference) || kind === 'object' || briefKind(kind) !== kind ||
        typeof capturedAt !== 'string' || capturedAt.length > 32 || !Number.isFinite(Date.parse(capturedAt)) ||
        !['low', 'medium', 'high'].includes(confidence) || typeof measured !== 'boolean' || typeof needsReview !== 'boolean') return []
    const distance = measured && !needsReview && Number.isFinite(distanceM) && distanceM >= 0 &&
      (from === 'first sighting' || (from !== 'object' && from === briefKind(from)))
    return [{ reference, kind, capturedAt, confidence, measured, needsReview,
      area: name(item.area), device: name(item.device), ...(distance ? { distanceM, from } : {}) }]
  })
}

export async function resolveSighting(scene: { slug: string; scanIds: string[] | null; token: string },
  reference: string, signal: AbortSignal) {
  if (!referenceKey.test(reference)) return
  const response = await fetch(apiUrl('/worlds/' + encodeURIComponent(scene.slug) + '/ask-evidence'), {
    method: 'POST', credentials: apiCredentials(), signal, redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
    headers: { 'Content-Type': 'application/json', ...noQueueHeaders(),
      ...(scene.token ? { Authorization: 'Bearer ' + scene.token } : {}) },
    body: JSON.stringify({ reference, ...(scene.scanIds ? { scanIds: scene.scanIds } : {}) }),
  })
  if (!response.ok) return
  const data: unknown = await response.json()
  if (!data || typeof data !== 'object' || !('reference' in data) || data.reference !== reference ||
      !('scanId' in data) || typeof data.scanId !== 'string' || !data.scanId ||
      (scene.scanIds && !scene.scanIds.includes(data.scanId)) ||
      !('targetId' in data) || typeof data.targetId !== 'string' || !data.targetId || data.targetId.length > 512) return
  return { scanId: data.scanId, targetId: data.targetId }
}

export type EvidenceView = 'object' | 'photos'
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })
export function renderSighting(doc: Document, item: SightingCard, onPick: (view: EvidenceView) => void) {
  const when = date.format(Date.parse(item.capturedAt)) + ' UTC'
  const fact = item.needsReview ? 'Check match' : !item.measured ? 'Position unverified'
    : item.distanceM === undefined ? 'Measured point'
    : (item.distanceM < 0.01 ? 'Under 0.01' : Number(item.distanceM.toFixed(2))) + ' m from ' + item.from
  const controls = h(doc, 'div', 'sc-sighting-actions')
  for (const view of ['object', 'photos'] as const) {
    const photo = view === 'photos'
    const label = photo ? 'Check photos' : 'Show in 3D'
    const button = h(doc, 'button', '', { type: 'button', 'aria-label': [label, item.kind, when].join(' · ') },
      [iconEl(doc, photo ? 'images' : 'locate-fixed', 16), label])
    button.onclick = () => onPick(view)
    controls.append(button)
  }
  return h(doc, 'div', 'sc-sighting', {}, [
    h(doc, 'strong', '', {}, [[item.kind, item.area, item.device].filter(Boolean).join(' · ')]),
    h(doc, 'time', '', { datetime: item.capturedAt }, [when]),
    h(doc, 'span', '', {}, [fact + ' · ' + item.confidence + ' confidence']), controls,
  ])
}
