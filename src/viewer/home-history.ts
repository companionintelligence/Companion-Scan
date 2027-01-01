import { h } from '../ui/fp/dom.ts'
import { apiCredentials, apiUrl } from '../shared/api-base.ts'
import { noQueueHeaders } from '../project/frame-sync.ts'

interface Scene {
  key: string
  slug: string
  token: string | null
  scans: { scanId: string }[]
}
interface Selection {
  earlierScan: string
  laterScan: string
  revision: string
}
interface Pair extends Selection {
  approval: string
  earlier: string
  later: string
  shared: number
}
interface History {
  groups: {
    room: string
    simulated: boolean
    visits: number
    recurring: { label: string; visits: number }[]
    pairs: Pair[]
  }[]
  stale: string[]
  nextOffset: number | null
}

const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const range = (p: Pick<Pair, 'earlier' | 'later'>) =>
  date.format(new Date(p.earlier)) + ' → ' + date.format(new Date(p.later))

/** Nothing is loaded until requested. Never store the response or reuse an
 * approval after the selection changes. Compare rechecks the exact revision. */
export function homeHistoryControls(doc: Document, scene: () => Scene | null, open: (pair: Selection) => void) {
  const button = (label: string, run: () => void) => {
    const element = h(doc, 'button', 'ed-btn is-line', { type: 'button' }, [label])
    element.onclick = run
    return element
  }
  const note = (text: string) => h(doc, 'p', 'ed-say', {}, [text])
  const out = h(doc, 'div', 'home-history', { 'aria-live': 'polite' })
  let active: AbortController | undefined
  function clear() {
    active?.abort()
    active = undefined
    out.replaceChildren()
  }
  async function send<T>(body: object, done: (data: T) => void) {
    clear()
    const current = scene()
    if (!current) return
    const controller = (active = new AbortController())
    const signal = controller.signal
    const live = () => !signal.aborted && current.key === scene()?.key
    doc.addEventListener(
      'visibilitychange',
      () => {
        if (doc.hidden) clear()
      },
      { signal },
    )
    doc.defaultView?.addEventListener('pagehide', clear, { signal })
    out.replaceChildren(note('Checking private history…'))
    out.scrollIntoView({ block: 'nearest' })
    try {
      const response = await fetch(
        apiUrl('/worlds/' + encodeURIComponent(current.slug) + '/visit-comparison/history'),
        {
          method: 'POST',
          signal,
          credentials: apiCredentials(),
          cache: 'no-store',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          headers: {
            'Content-Type': 'application/json',
            ...noQueueHeaders(),
            ...(current.token ? { Authorization: 'Bearer ' + current.token } : {}),
          },
          body: JSON.stringify(body),
        },
      )
      if (!live()) return
      if (!response.ok) {
        const text =
          response.status === 401 || response.status === 403
            ? 'Sign in with the account that captured both visits.'
            : response.status === 409
              ? 'Check ownership, room alignment and the saved matches. Compare the pair again.'
              : 'Private history is unavailable on this Scan server.'
        out.replaceChildren(note(text))
        return
      }
      const result: T = await response.json()
      if (live()) done(result)
    } catch {
      if (live()) out.replaceChildren(note('Could not confirm the result. Reopen private history to check.'))
    }
  }
  function remove(approval: string) {
    out.replaceChildren(
      note('Remove this link from private history? Both scans and all Memory copies stay in place.'),
      button('Remove link', () => void send({ action: 'unlink', approval }, () => list())),
      button('Cancel', () => list()),
    )
  }
  function list(offset = 0) {
    const scans = scene()?.scans.map((s) => s.scanId)
    if (!scans) return
    if (scans.length > 256) {
      clear()
      out.append(note('Select a smaller set of scans to browse history.'))
      return
    }
    void send<History>({ action: 'list', scans, offset }, (data) => {
      out.replaceChildren(
        note('Private Scan history for the selected visits. A missing sighting cannot establish a change.'),
      )
      if (!data.groups.length && !data.stale.length)
        out.append(note('No links here yet. Compare two visits to review a link.'))
      for (const group of data.groups) {
        out.append(
          h(doc, 'strong', '', {}, [
            (group.simulated ? 'Simulated · ' : '') + group.room + ' · ' + group.visits + ' linked visits',
          ]),
        )
        if (group.recurring.length)
          out.append(note(group.recurring.map((t) => t.label + ' in ' + t.visits + ' visits').join(' · ')))
        for (const pair of group.pairs)
          out.append(
            note(range(pair)),
            h(doc, 'div', 'visits-pair', {}, [
              button('Compare pair', () => open(pair)),
              button('Unlink', () => remove(pair.approval)),
            ]),
          )
      }
      for (const key of data.stale)
        out.append(
          note('Source or permission changed. Review these visits again.'),
          button('Unlink unavailable pair', () => remove(key)),
        )
      if (offset) out.append(button('Previous links', () => list(Math.max(0, offset - 12))))
      if (data.nextOffset !== null) out.append(button('More links', () => list(data.nextOffset!)))
      out.append(button('Close history', clear))
    })
  }
  function link(selection: Selection) {
    return button('Review private link', () => {
      void send<Pair & { linked: boolean; room: string; simulated: boolean }>(
        { action: 'review', ...selection },
        (review) => {
          if (review.linked) {
            list()
            return
          }
          out.replaceChildren(
            note((review.simulated ? 'Simulated · ' : '') + review.room + ' · ' + range(review)),
            note(
              'Link these visits with ' +
                review.shared +
                ' shared matches for your account on this Scan server? Nothing is sent to Memory.',
            ),
            button(
              'Link these visits',
              () => void send({ action: 'link', ...selection, approval: review.approval }, () => list()),
            ),
            button('Cancel', clear),
          )
        },
      )
    })
  }
  return { browse: button('Private visit history', () => list()), out, link, clear }
}
