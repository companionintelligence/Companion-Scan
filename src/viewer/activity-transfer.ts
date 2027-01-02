import { apiCredentials, apiUrl } from '../shared/api-base.ts'
import { noQueueHeaders } from '../project/frame-sync.ts'
import { h, iconEl } from '../ui/fp/dom.ts'
import { trustedMemoryOrigin } from './visit-transfer.ts'

type Selection = { key: string; slug: string }
interface Choice { label: string; reference: string; targetId: string; canLocate: boolean }
interface Review {
  placeName: string; roomName: string; observedAt: string; simulated: boolean | null; choices: Choice[]
}
interface Packet {
  schema: 'companion.activity.v1'
  visit: Omit<Review, 'choices'> & {
    visitId: string; revision: number; aligned: boolean; frameId: string | null
    objects: { label: string; confirmed: boolean; earth: null; evidenceId: null; positionM: number[] | null; accuracyM: number | null }[]
  }
}

/** Independent of Compare. No second capture, shared Memory key or background upload required. */
export function rememberSighting(panel: HTMLElement, scene: () => Selection | null,
  highlight: (scanId: string, targetId: string) => boolean) {
  const doc = panel.ownerDocument
  const button = (text: string) => h(doc, 'button', 'ed-btn is-line', { type:'button' }, [text])
  const visits = h(doc, 'select', 'ci-select', { 'aria-label':'Saved walk' })
  const review = button('Review sightings')
  const output = h(doc, 'div', 'visits-results')
  const status = h(doc, 'p', 'ed-say', {role:'status'})
  const fold = h(doc, 'details', 'ed-fold remember-sighting', { hidden:'' }, [
    h(doc, 'summary', '', {}, [iconEl(doc, 'clock', 18), 'Remember one thing', iconEl(doc, 'chevron-down', 18)]),
    h(doc, 'div', 'ed-fold-body', {}, [
      h(doc, 'label', '', {}, ['Saved walk', visits]), review, output, status,
    ]),
  ])
  panel.prepend(fold)
  let pending: AbortController | undefined
  let cancel = () => {}
  function reset() {
    cancel()
    pending?.abort()
    review.disabled = false
    output.replaceChildren()
    status.textContent = ''
  }
  visits.onchange = reset
  fold.ontoggle = () => { if (!fold.open) reset() }
  review.onclick = async () => {
    reset()
    const selected = scene()
    const scanId = visits.value
    if (!selected || !scanId) return
    const controller = pending = new AbortController()
    const current = () => !controller.signal.aborted && fold.open && selected.key === scene()?.key && visits.value === scanId
    async function request<T>(body: Record<string, unknown>) {
      const response = await fetch(apiUrl('/worlds/' + encodeURIComponent(selected!.slug) + '/activity-transfer'), {
        method:'POST', credentials:apiCredentials(), signal: controller.signal, cache:'no-store', redirect:'error',
        referrerPolicy:'no-referrer', headers: { 'Content-Type':'application/json', ...noQueueHeaders() },
        body:JSON.stringify({ ...body, scanId }),
      })
      if (response.status === 401 || response.status === 403) throw Error('account')
      if (!response.ok) throw Error('stale')
      const same = new URL(response.url).origin === window.location.origin
      const origin = trustedMemoryOrigin(import.meta.env.VITE_MEMORY_WEB_ORIGIN ||
        (same ? response.headers.get('X-Companion-Memory-Origin') ?? undefined : undefined))
      return { value:await response.json() as T, origin }
    }
    review.disabled = true
    status.textContent = 'Checking your saved walk…'
    try {
      const { value: data, origin } = await request<Review>({action:'list'})
      if (!current()) return
      const item = h(doc, 'select', 'ci-select', {'aria-label':'Thing to remember'})
      const locate = h(doc, 'input', '', {type:'checkbox'})
      const accept = h(doc, 'input', '', {type:'checkbox'})
      const inspect = button('Check in 3D')
      const send = origin ? button('Open Memory at ' + origin) : null
      const download = button('Download private sighting')
      const counts = new Map<string, number>()
      for (const row of data.choices) counts.set(row.label, 1 + (counts.get(row.label) ?? 0))
      data.choices.forEach((row, i) => item.add(new Option(
        row.label + (counts.get(row.label)! > 1 ? ' · sighting ' + (i + 1) : ''), String(i))))
      const pick = () => data.choices[item.selectedIndex]!
      const position = h(doc, 'label', 'visits-location', {}, [locate, 'Include measured room position and accuracy'])
      const approval = h(doc, 'label', 'visits-location', {}, [accept, 'I checked this sighting and approve it for Memory.'])
      const enable = () => {
        cancel()
        if (send) send.disabled = !accept.checked
        download.disabled = !accept.checked
      }
      function change() {
        locate.checked = accept.checked = false
        position.hidden = !pick().canLocate
        accept.disabled = counts.get(pick().label)! > 1
        status.textContent = accept.disabled ? 'Several sightings share this label. Check this one in 3D first.' : ''
        enable()
      }
      item.onchange = change
      locate.onchange = () => { accept.checked = false; enable() }
      accept.onchange = enable
      inspect.onclick = () => {
        const shown = highlight(scanId, pick().targetId)
        if (shown) accept.disabled = false
        status.textContent = shown ? 'Check the selected item before you approve.' : 'Open this walk in 3D to check the item.'
      }
      const originNote = data.simulated === true ? 'Simulated walk. ' : data.simulated === null ? 'Origin unknown. ' : ''
      output.replaceChildren(h(doc, 'p', 'ed-say', {}, [
        originNote + data.placeName + ' · ' + data.roomName + ' · ' + new Date(data.observedAt).toLocaleString(),
      ]), h(doc, 'label', '', {}, ['Thing to remember', item]), inspect,
      h(doc, 'div', 'visits-export', {}, [
        h(doc, 'p', 'ed-say', {}, ['Only this label, place and room names, date, origin and reference IDs. No photos, GPS, model or chat. Memory keeps its own copy.']),
        position, approval, send,
        h(doc, 'p', 'ed-say', {}, ['Private file for import in Memory. Anyone with it can read this sighting.']), download,
      ]))
      change()
      function start(popup?: Window) {
        cancel()
        if (!current() || !accept.checked || accept.disabled) return
        const attempt = new AbortController()
        const timer = setTimeout(() => {
          if (current()) status.textContent = 'Save unconfirmed. Check Activities in Memory before retrying.'
          cancel()
        }, 120000)
        cancel = () => { clearTimeout(timer); attempt.abort() }
        const choice = pick()
        const includePosition = locate.checked && choice.canLocate
        const active = () => current() && !attempt.signal.aborted && accept.checked && choice === pick()
        async function prepare() {
          try {
            const result = await request<Packet>({action:'confirm', reference:choice.reference, confirmed:true, includePosition})
            if (!active()) return
            const { schema, visit } = result.value
            const object = visit.objects[0]
            if (origin !== result.origin || schema !== 'companion.activity.v1' || visit.objects.length !== 1 ||
              !object?.confirmed || object.earth !== null || object.evidenceId !== null || object.label !== choice.label ||
              visit.observedAt !== data.observedAt || visit.simulated !== data.simulated ||
              visit.roomName !== data.roomName || visit.placeName !== data.placeName ||
              visit.aligned !== includePosition || (includePosition ? !visit.frameId || !object.positionM || object.accuracyM == null :
              visit.frameId !== null || object.positionM !== null || object.accuracyM !== null)) throw Error('changed')
            if (popup && origin) {
              const channel = new MessageChannel()
              attempt.signal.addEventListener('abort', () => channel.port1.close(), {once:true})
              channel.port1.onmessage = e => {
                if (active() && e.data?.visitId === visit.visitId && e.data?.revision === visit.revision) {
                  cancel()
                  status.textContent = 'Sighting saved in Memory.'
                }
              }
              popup.postMessage(result.value, origin, [channel.port2])
              status.textContent = 'Check your account and approve this sighting in Memory.'
            } else {
              const url = URL.createObjectURL(new Blob([JSON.stringify(result.value)], {type:'application/json'}))
              h(doc, 'a', '', {download:'companion-activity.json', href:url}).click()
              setTimeout(() => URL.revokeObjectURL(url), 60000)
              cancel()
              status.textContent = 'Download requested. Open Activities in Memory to review and save.'
            }
          } catch {
            if (active()) {
              reset()
              status.textContent = 'Access or evidence changed. Review your walk again.'
            }
          }
        }
        if (!popup) { void prepare(); return }
        status.textContent = 'Waiting for Memory. Sign in there to continue.'
        let sent = false
        window.addEventListener('message', e => {
          if (sent || e.origin !== origin || e.source !== popup || e.data !== 'companion.activity.ready.v1' || !active()) return
          sent = true
          void prepare()
        }, {signal:attempt.signal})
      }
      download.onclick = () => start()
      if (send && origin) send.onclick = () => {
        const popup = window.open(origin + '/places#activities', '_blank')
        if (popup) start(popup)
        else status.textContent = 'Allow this window or use the private file.'
      }
    } catch (e) {
      if (current()) status.textContent = e instanceof Error && e.message === 'account'
        ? 'Sign in to Scan with the account that recorded this walk.'
        : 'Choose your own dated walk in a saved room. Check the sightings and run Understand if needed.'
    } finally { if (current()) review.disabled = false }
  }
  return (options: HTMLOptionElement[]) => {
    reset()
    fold.open = false
    visits.replaceChildren(...options)
    fold.hidden = !visits.length
  }
}
