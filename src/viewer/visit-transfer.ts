import { apiCredentials, apiUrl } from '../shared/api-base.ts'
import { noQueueHeaders } from '../project/frame-sync.ts'
import { h } from '../ui/fp/dom.ts'
import { reviewReplay, type Pair } from './replay-model.ts'

type Selection = { slug: string; token: string | null; earlierScan: string; laterScan: string; revision: string }

/** The receiver and its login stay in Memory. Only an explicitly configured, exact origin gets a message. */
export function trustedMemoryOrigin(value: string | undefined) {
  try {
    const url = new URL(value ?? '')
    const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    return (url.protocol === 'https:' || local) && !url.username && !url.password &&
      url.pathname === '/' && !url.search && !url.hash ? url.origin : null
  } catch { return null }
}

export function transferControl(doc: Document, selection: Selection, signal: AbortSignal) {
  const { slug, token, ...query } = selection
  const location = h(doc, 'input', '', { type: 'checkbox' })
  const button = (text: string) => h(doc, 'button', 'ed-btn is-line', { type: 'button' }, [text])
  const prepare = button('Review for Memory')
  const output = h(doc, 'div', 'visit-review')
  const status = h(doc, 'p', 'ed-say', { role: 'status' })
  const control = h(doc, 'div', 'visit-transfer', {}, [
    h(doc, 'label', '', {}, [location, 'Include available Earth coordinates']),
    prepare, output, status,
  ])
  let stop = () => {}
  const active = () => control.isConnected && !signal.aborted
  const clear = () => { stop(); output.replaceChildren(); status.textContent = '' }
  signal.addEventListener('abort', clear, { once: true })
  location.onchange = clear
  const load = async () => {
    const res = await fetch(apiUrl('/worlds/' + encodeURIComponent(slug) + '/visit-transfer'), {
      method: 'POST', credentials: apiCredentials(), signal, redirect: 'error', cache: 'no-store',
      referrerPolicy: 'no-referrer', headers: { 'Content-Type': 'application/json', ...noQueueHeaders(),
        ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify({ ...query, includeEarth: location.checked }),
    })
    if (res.status === 422) throw new Error('capture-time')
    if (!res.ok) throw new Error(res.status === 403 || res.status === 401 ? 'owner' : 'stale')
    const data = await res.json() as Pair
    if (data.schema !== 'companion.visits.v1' || data.visits.length !== 2) throw new Error('unsupported')
    const configured = import.meta.env.VITE_MEMORY_WEB_ORIGIN
    // Only the same-origin Scan server can supply an installation default. A pinned build always wins.
    const local = new URL(res.url).origin === window.location.origin
    const origin = trustedMemoryOrigin(configured || (local ? res.headers.get('X-Companion-Memory-Origin') ?? undefined : undefined))
    return { pair: data, origin }
  }
  prepare.onclick = async () => {
    clear()
    prepare.disabled = location.disabled = true
    status.textContent = 'Checking the saved visits…'
    try {
      const { pair, origin } = await load()
      if (!active()) return
      const { note, rows, transferable } = reviewReplay(pair)
      if (!rows.length) {
        status.textContent = note
        return
      }
      const json = JSON.stringify(pair)
      const confirmed = h(doc, 'input', '', { type: 'checkbox' })
      const download = button('Download private visit file')
      const send = origin ? button('Open Memory at ' + origin) : null
      const review = pair.visits.map(v => h(doc, 'p', 'ed-say', {}, [
        v.roomName + ' · ' + new Date(v.observedAt).toLocaleString() + ' · ' + v.objects.length + ' measured',
        h(doc, 'br'), v.objects.map(o => o.label).join(', '),
      ]))
      const objects = pair.visits.flatMap(v => v.objects)
      status.textContent = ''
      const differences = h(doc, 'section', 'visit-differences', { 'aria-label': 'Position comparison' }, [
        h(doc, 'strong', '', {}, ['Position comparison']),
        h(doc, 'p', 'ed-say', {}, [note]),
        h(doc, 'ul', '', {}, rows.map(row => h(doc, 'li', '', { 'data-state': row.status }, [
          h(doc, 'b', '', {}, [row.label]), ' · ' + row.summary,
        ]))),
      ])
      output.replaceChildren(...review, differences)
      const enable = () => {
        download.disabled = !transferable || !confirmed.checked
        if (send) send.disabled = download.disabled
      }
      confirmed.onchange = () => { stop(); enable() }
      enable()
      // Recheck the owner and the complete pair, including revisions, immediately before disclosure.
      const check = async (exporting = true) => {
        try {
          const fresh = await load()
          if (active() && differences.isConnected && (!exporting || (transferable && confirmed.checked)) &&
            fresh.origin === origin && JSON.stringify(fresh.pair) === json) return true
        } catch { /* fail closed */ }
        if (active() && differences.isConnected) {
          clear()
          status.textContent = 'Access or evidence changed. Review the visits again.'
        }
        return false
      }
      const preview = button('Explore in 3D')
      preview.onclick = async () => {
        preview.disabled = true
        try {
          const { openReplay } = await import('./room-replay.ts')
          if (!await check(false)) return
          if (!openReplay(pair, signal)) status.textContent = 'Choose aligned visits with recorded positions.'
        } catch {
          if (active() && preview.isConnected) status.textContent = 'Unable to open the 3D view. Review the measurements here.'
        } finally { preview.disabled = false }
      }
      output.append(preview)
      if (!transferable) {
        status.textContent = 'Local preview only. Verify a shared frame and confirm all matches before transferring.'
        return
      }
      output.append(h(doc, 'p', 'ed-say', {}, [
        'Includes dates, names, measured positions and evidence IDs. ' +
        objects.filter(o => o.earth).length + ' Earth positions. No photos or models. ' +
        (objects.some(o => o.accuracyM === null) ? 'Missing accuracy may prevent a movement estimate. ' : '') +
        'Check the room, dates and object matches first. Memory keeps its own copy. Changing a room assignment ' +
        'or capture time can block updates. Import from Places in Memory and keep the file private.',
      ]), h(doc, 'label', '', {}, [confirmed, 'I checked the matches and approve these two visits.']), download)
      if (send) output.append(send)
      download.onclick = async () => {
        if (!await check()) return
        const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
        const link = h(doc, 'a', '', { download: 'companion-visits.json', href: url })
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 60000)
        status.textContent = 'Download requested. Save both visits in Memory to finish.'
      }
      if (send && origin) send.onclick = () => {
        stop()
        const popup = window.open(origin + '/memory/places#receive-visits?from=' + encodeURIComponent(window.location.origin), '_blank')
        if (!popup) { status.textContent = 'Use the file if this device blocks a new window.'; return }
        const attempt = new AbortController()
        const timer = setTimeout(() => {
          attempt.abort()
          if (active()) status.textContent = 'Memory did not confirm both visits. Check Places or retry.'
        }, 120000)
        stop = () => { clearTimeout(timer); attempt.abort() }
        let sent = false
        status.textContent = 'Sign in and review both visits in Memory.'
        const ready = async (event: MessageEvent) => {
          if (event.origin !== origin || event.source !== popup || !active() || sent) return
          if (event.data !== 'companion.visits.ready.v1') return
          sent = true
          if (!await check() || attempt.signal.aborted) return
          const channel = new MessageChannel()
          attempt.signal.addEventListener('abort', () => channel.port1.close(), { once: true })
          channel.port1.onmessage = e => {
            const receipts = e.data?.visits
            if (active() && Array.isArray(receipts) && receipts.length === 2 && pair.visits.every((v,i) =>
              receipts[i]?.visitId === v.visitId && receipts[i]?.revision === v.revision)) {
              stop()
              status.textContent = 'Both visits saved in Memory.'
            }
          }
          popup.postMessage(pair, origin, [channel.port2])
        }
        window.addEventListener('message', ready, { signal: attempt.signal })
      }
    } catch (error) {
      if (!active()) return
      const reason = error instanceof Error ? error.message : ''
      status.textContent = reason === 'owner' ? 'Only the Place owner can transfer visits.'
        : reason === 'capture-time' ? 'Choose two scans whose capture times match the original records. Upload and export dates cannot establish visit order.'
          : 'Check the shared frame, measured objects and current visit selection.'
    } finally { prepare.disabled = location.disabled = false }
  }
  return control
}
