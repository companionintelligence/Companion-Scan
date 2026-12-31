// Adapted from Companion Avatar 3b4575e2. See docs/memory-guides.md.
import { parseVisitSelection, type Comparison } from './spatialVisits.ts'
import { createDialogue, type Dialogue } from './guideChannel.ts'

const prefix = '#spatial-review?'

/** A source names the opener, never an address to fetch or a Memory login. */
export function reviewOrigin(fragment: string): string | null {
  if (!fragment.startsWith(prefix)) return null
  const params = new URLSearchParams(fragment.slice(prefix.length))
  const from = params.get('from')
  if (!from || params.size !== 1) return null
  try {
    const url = new URL(from)
    const loopback = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
    return url.origin === from && (url.protocol === 'https:' || loopback) ? from : null
  } catch {
    return null
  }
}

export interface VisitSelection {
  pair: Comparison
  dialogue?: Dialogue
  focus?: { objectId: string; record: 'a' | 'b'; label: string }
  current(): boolean
}

function selectedPoint(pair: Comparison, value: unknown): VisitSelection['focus'] {
  if (
    !value ||
    typeof value !== 'object' ||
    Object.keys(value).length !== 2 ||
    !('objectId' in value) ||
    !('record' in value) ||
    (value.record !== 'a' && value.record !== 'b')
  ) {
    throw new Error('Invalid selection')
  }
  const first = value.record === 'a' ? pair.before : pair.after
  const point =
    first.objects.find((o) => o.objectId === value.objectId) ??
    pair.changes.find((o) => o.objectId === value.objectId)
  if (!point) throw new Error('Unknown observation')
  return { objectId: point.objectId, record: value.record, label: point.label }
}

/** The opener gets one port, with no global listener or channel back to the user's account. */
export function receiveSelection(
  source: string,
  show: (selection: VisitSelection) => void,
  ended: () => void,
  saved: boolean,
  withRoom = false,
  withDesign = false,
) {
  let port: MessagePort | undefined
  let timer: number | undefined
  let readyTimer: number | undefined
  let deadline = Date.now() + 75_000
  let waitingForUser = true
  let active = true
  let open = false
  let dialogue: ReturnType<typeof createDialogue> | undefined
  const events = new AbortController()
  const { signal } = events

  function stop() {
    if (!active) return
    active = false
    dialogue?.close()
    events.abort()
    window.clearTimeout(readyTimer)
    window.clearTimeout(timer)
    if (port) {
      port.onmessage = port.onmessageerror = null
      port.postMessage('companion.review.closed.v1')
      port.close()
    }
  }
  function close() {
    if (!active) return
    stop()
    ended()
  }
  function current() {
    if (Date.now() >= deadline || (open && document.hidden)) close()
    return active
  }
  function renew() {
    window.clearTimeout(timer)
    deadline = Date.now() + 60_000
    timer = window.setTimeout(close, 60_000)
  }
  function receive({ data, ports }: MessageEvent) {
    if (!current()) return
    if (ports?.length) return close()
    if (open && data === 'companion.review.renew.v1') return renew()
    if (open && dialogue && data?.type === 'companion.dialogue.response.v1') {
      try {
        dialogue.receive(data)
      } catch {
        close()
      }
      return
    }
    if (open || document.hidden || data?.type !== 'companion.review.open.v1') {
      return close()
    }
    try {
      const focused = Object.hasOwn(data, 'selection')
      const optedIn = Object.hasOwn(data, 'dialogue')
      if (saved !== optedIn) return close()
      if (Object.keys(data).length !== (focused ? 3 : 2) + Number(optedIn)) return close()
      const pair = parseVisitSelection(data.pair)
      const focus = focused ? selectedPoint(pair, data.selection) : undefined
      if (optedIn && port) dialogue = createDialogue(data.dialogue, pair, port, current, withRoom, withDesign)
      if (!current()) return
      open = true
      renew()
      show({
        pair,
        focus,
        current,
        ...(dialogue ? { dialogue: dialogue.api } : {}),
      })
    } catch {
      close()
    }
  }

  window.addEventListener('pagehide', close, { signal })
  window.addEventListener('hashchange', close, { signal })
  window.addEventListener('pageshow', current, { signal })
  window.addEventListener('focus', current, { signal })
  document.addEventListener('visibilitychange', waitForForeground, { signal })
  timer = window.setTimeout(close, 75_000)

  // Mobile browsers can briefly hide a new tab. Wait before requesting private
  // data, without extending the initial deadline or delaying an active close.
  function waitForForeground() {
    window.clearTimeout(readyTimer)
    if (current() && !waitingForUser && !port && !document.hidden) readyTimer = window.setTimeout(ready, 450)
  }
  function ready() {
    if (!current() || port || document.hidden) return
    const opener = window.opener
    if (!opener || opener.closed || window.top !== window || source !== reviewOrigin(location.hash))
      return close()
    try {
      history.replaceState(null, '', location.pathname + location.search + '#spatial-review')
      const { port1, port2 } = new MessageChannel()
      port = port1
      port.onmessage = receive
      port.onmessageerror = close
      opener.postMessage('companion.review.ready.v1', source, [port2])
      window.opener = null
    } catch {
      close()
    }
  }
  // Ask for the pair only once the reader has checked the origin. During popup
  // activation and app switching there is no port, grant, or room data to lose.
  function confirm() {
    if (!waitingForUser || !current() || document.hidden) return false
    waitingForUser = false
    waitForForeground()
    return true
  }
  waitForForeground()
  return { close, stop, confirm }
}
