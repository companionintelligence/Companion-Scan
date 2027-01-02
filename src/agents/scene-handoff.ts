/** Signed-in editor only. Server actions come from direct button presses.
 * No checkpoint, review state or agent handoff becomes conversational history. */
import { placeOwnerHeaders, type ScanDestination } from '../shared/scan-destination.ts'
import { apiCredentials, apiUrl } from '../shared/api-base.ts'
import { noQueueHeaders } from '../project/frame-sync.ts'
import { h, iconEl } from '../ui/fp/dom.ts'
import { renderSighting, sightingCards, type EvidenceView, type SightingCard } from './scene-evidence.ts'
import './scene-handoff.css'

const goals = {
  identify: ['Identify this item', 'Compare a distinctive mark with the original view.'],
  compare: ['Compare visits', 'Review the same item in a later walk.'],
  handoff: ['Check a handoff', 'Show the item and its destination together. Ask the recipient to confirm.'],
} as const
type Goal = keyof typeof goals
type Command = { action: 'list' } | { action: 'save'; reference: string; intent: Goal } |
  { action: 'confirm' | 'reopen' | 'remove'; id: string; version: string }
type Scope = { key: string; checkOwner?: Promise<ScanDestination | null>; slug?: string; scanIds?: string[] | null; allowModels?: boolean }
interface Host {
  scope(): Scope | null
  enabled(): boolean
  log: HTMLElement
  reveal(entry: HTMLElement): void
  inspect(entry: HTMLElement, citation: SightingCard, view: EvidenceView): void
}
function text(tag: 'p' | 'span' | 'strong' | 'summary', s: string) {
  return h(document, tag, '', {}, [s])
}
function button(label: string, run: () => void) {
  const el = h(document, 'button', '', { type: 'button' }, [label])
  el.onclick = run
  return el
}
const isKey = (x: unknown): x is string => typeof x === 'string' && /^[a-f0-9]{32}$/.test(x)
function isGoal(value: unknown): value is Goal {
  return typeof value === 'string' && Object.hasOwn(goals, value)
}
export const asksForChecks = (q: string) =>
  /^(?:show|open|resume|review)(?: me)?(?: my| the)? (?:saved |scene )?(?:checks|follow[ -]?ups)[.?!]?$/i.test(q.trim())

export function sceneHandoff(host: Host) {
  let request: AbortController | undefined
  let board: HTMLElement | undefined
  function cancel() { request?.abort(); request = undefined }
  function scope() {
    const current = host.scope()
    return current?.allowModels && current.checkOwner && current.slug ? { ...current, slug: current.slug } : null
  }
  async function run(command: Command) {
    const scene = scope()
    if (!scene || !host.enabled()) return
    cancel()
    const work = new AbortController()
    request = work
    board?.remove()
    const entry = board = h(document, 'article', 'sc-checks')
    const title = text('strong', 'My follow-ups')
    const status = text('p', 'Checking saved sightings…')
    status.setAttribute('role', 'status')
    entry.append(title, status)
    host.log.append(entry)
    host.reveal(entry)
    const current = () => !work.signal.aborted && board === entry && host.log.contains(entry) && scope()?.key === scene.key
    const retry = button('Refresh', () => void run({ action: 'list' }))
    const timer = setTimeout(() => work.abort(), 20_000)
    try {
      const owner = await scene.checkOwner
      if (!current()) return
      if (!owner?.subject) throw Error()
      const response = await fetch(apiUrl('/worlds/' + encodeURIComponent(scene.slug) + '/scene-checks'), {
        method: 'POST', credentials: apiCredentials(), cache: 'no-store', signal: work.signal, redirect: 'error', referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': 'application/json', ...noQueueHeaders(), ...placeOwnerHeaders(owner) },
        body: JSON.stringify({ command, scanIds: scene.scanIds ?? undefined }),
      })
      if (!current()) return
      if (!response.ok) {
        status.textContent = response.status === 409 ? 'Your selection changed. Refresh before making another change.'
          : response.status === 422 ? 'You have 12 checks. Remove one to make room.'
          : 'Check your sign-in and editor access, then refresh.'
        entry.append(retry)
        return
      }
      const data: unknown = await response.json()
      if (!current()) return
      if (!data || typeof data !== 'object' || !('checks' in data) || !Array.isArray(data.checks) || data.checks.length > 12) throw Error()
      const walks = 'walks' in data ? data.walks : undefined
      if (scene.scanIds && (!Array.isArray(walks) || walks.length !== scene.scanIds.length || !walks.every(isKey))) throw Error()
      status.textContent = data.checks.length ? (scene.scanIds ? 'Selected walks only. Include both visits to compare.' : 'Private to this account.')
        : 'No checks in this selection. Ask where an item was last seen, then choose Follow up under its sighting.'
      const list = document.createDocumentFragment()
      for (const item of data.checks) {
        if (!item || !isKey(item.id) || !isKey(item.version)) throw Error()
        const { id, version } = item
        const act = (action: 'confirm' | 'reopen' | 'remove') => {
          if (current()) void run({ action, id, version })
        }
        const box = h(document, 'section', 'sc-check')
        const remove = button('Remove', () => {
          remove.replaceWith(button('Remove this check?', () => act('remove')),
            button('Cancel', () => void run({ action: 'list' })))
        })
        if (item.unavailable === true) {
          box.append(text('p', 'Original sighting unavailable.'), remove)
          list.append(box)
          continue
        }
        const { checkpoint, intent, review, confirmedAt } = item
        if (!isKey(checkpoint) || !isGoal(intent) || !review || !['pending','compare'].includes(review.state) ||
          typeof review.next !== 'string' || review.next.length > 350 ||
          (confirmedAt !== null && (typeof confirmedAt !== 'string' || !Number.isFinite(Date.parse(confirmedAt))))) throw Error()
        const cards = sightingCards([review.start, review.later])
        if (cards.length !== (review.state === 'compare' ? 2 : 1) || !cards[0] ||
          (cards[1] && (cards[1].fromReference !== cards[0].reference || cards[0].kind !== cards[1].kind))) throw Error()
        const copy = button('Copy agent request', async () => {
          if (!current() || !host.enabled()) return
          try {
            const args = JSON.stringify({ place: scene.slug, checkpoint, ...(scene.scanIds && { walks }) })
            await navigator.clipboard.writeText('Call the read-only Scan tool resume_check with ' + args +
              '. My goal is to ' + goals[intent][0].toLowerCase() + '. Explain the evidence and ask me for one next check.')
            copy.textContent = 'Request copied'
          } catch { copy.textContent = 'Clipboard blocked' }
        })
        const details = h(document, 'details', 'sc-check-agent', {}, [text('summary', 'Use another agent'),
          text('p', 'Copies the goal and evidence references. The agent needs its own spatial key. Your review status stays private.'), copy])
        const mark = button(confirmedAt ? 'Reopen' : 'I checked it', () => act(confirmedAt ? 'reopen' : 'confirm'))
        const label = confirmedAt ? 'You checked this · ' + new Date(confirmedAt).toLocaleString()
          : cards[1] ? 'Two views to review' : 'Needs a closer look'
        box.append(text('strong', goals[intent][0] + ' · ' + cards[0].kind), text('span', label))
        box.append(text('p', (confirmedAt ? 'Personal review only. '
          : (cards[1] && intent === 'compare' ? '' : goals[intent][1] + ' ')) + review.next))
        const photos = h(document, 'details', 'sc-sightings', {}, [text('summary', cards[1] ? 'Compare two sightings' : 'Original sighting')])
        photos.ontoggle = () => { if (photos.open && current()) host.reveal(box) }
        for (const card of cards) photos.append(renderSighting(document, card, view => host.inspect(entry, card, view)))
        box.append(photos, h(document, 'div', 'sc-sighting-actions', {}, [mark, remove]))
        if ('agentAvailable' in data && data.agentAvailable === true) box.append(details)
        list.append(box)
      }
      entry.append(list, retry)
      host.reveal(entry)
    } catch {
      if (request !== work || !host.log.contains(entry) || scope()?.key !== scene.key) return
      status.textContent = 'Couldn’t load these checks. Refresh to see what was saved.'
      entry.append(retry)
    } finally {
      clearTimeout(timer)
      if (request === work) request = undefined
    }
  }
  function add(card: HTMLElement, reference: string) {
    if (!scope()) return
    const menu = h(document, 'details', 'sc-follow', {}, [text('summary', 'Follow up')])
    for (const intent of Object.keys(goals) as Goal[]) {
      menu.append(button(goals[intent][0], () => {
        if (!host.log.contains(card)) return
        menu.open = false
        void run({ action: 'save', reference, intent })
      }))
    }
    card.append(menu)
  }
  function open() { void run({ action: 'list' }) }
  function shortcut() {
    if (!scope()) return null
    const el = button('My follow-ups', open)
    el.prepend(iconEl(document, 'grid-2x2-check', 16))
    return el
  }
  return { add, open, shortcut, available: () => !!scope(), reset() { cancel(); board?.remove(); board = undefined } }
}
