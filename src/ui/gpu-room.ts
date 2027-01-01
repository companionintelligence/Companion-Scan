import { pairAddress, ReceiverError, roomSegments, runPhoneRoom } from '../capture/phone-gpu.ts'
import type { DetectionStore } from '../scene/store.ts'
import { appHasNoServer, staticScanSite, SCAN_SERVER_CHANGE_EVENT, capturePlaceRequest } from '../shared/api-base.ts'
import { PLACE_ACCESS_ENDED } from '../shared/place-access.ts'
import { WALK_ACCOUNT_BOUNDARY_KEY } from '../shared/storage-keys.ts'
import { angleAdvice } from '../viewer/proposal/trained-report.ts'

const local = () => appHasNoServer() || staticScanSite()
type Walk = { store: DetectionStore, id: string }
type Stage = Awaited<ReturnType<typeof import('../viewer/proposal/trained-stage.ts').trainedStage>>

/** Only eligible local walks get a send action. Room proposal can only read. */
export function gpuButton(doc: Document, walk?: Walk) {
  if (walk && (!local() || !roomSegments(walk.store.localRoomPhotos(walk.id)).length)) return
  const button = doc.createElement('button')
  button.type = 'button'
  button.className = 'ci-inline-btn history-action gpu-open'
  button.textContent = walk ? 'Train on my GPU' : 'Open from my GPU'
  button.addEventListener('click', e => {
    e.stopPropagation()
    if (button.isConnected && (!walk || local())) gpuDialog(doc, walk)
  })
  return button
}

function gpuDialog(doc: Document, walk?: Walk) {
  if (doc.querySelector('.gpu-room')) return
  const segments = walk ? roomSegments(walk.store.localRoomPhotos(walk.id)) : []
  const dialog = doc.createElement('dialog')
  dialog.className = 'gpu-room'
  dialog.setAttribute('aria-labelledby', 'gpu-title')
  const add = <T extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: T, text = '') => {
    const node = doc.createElement(tag)
    node.textContent = text
    parent.append(node)
    return node
  }
  const head = add(dialog, 'header')
  add(head, 'h2', walk ? 'Train on my GPU' : 'Open from my GPU').id = 'gpu-title'
  const close = add(head, 'button', 'Close')
  const setup = add(dialog, 'div')
  const select = add(setup, 'select')
  select.setAttribute('aria-label', 'Camera track and room')
  select.hidden = !walk
  for (const [i, group] of segments.entries()) {
    const option = add(select, 'option', group.label)
    option.value = String(i)
    option.disabled = !group.usable
  }
  const eligible = segments.findIndex(g => g.usable)
  select.selectedIndex = eligible < 0 ? 0 : eligible
  const blocked = !!walk && eligible < 0
  const details = add(setup, 'p')
  const label = add(setup, 'label', 'Private pairing code')
  const input = add(label, 'input')
  input.type = 'password'
  input.autocomplete = 'off'
  input.spellcheck = false
  input.maxLength = 350
  input.setAttribute('data-1p-ignore', 'true')
  input.setAttribute('data-lpignore', 'true')
  input.placeholder = 'Paste the code from your computer'
  input.autocapitalize = 'off'
  const destination = add(setup, 'p')
  destination.className = 'gpu-destination'
  destination.setAttribute('aria-live', 'polite')
  const start = add(setup, 'button', walk ? 'Send and train' : 'Connect and open')
  start.className = 'gpu-confirm'
  const help = add(setup, 'details')
  add(help, 'summary', 'How to pair a computer')
  add(help, 'p', 'Start the Scan receiver on your own GPU computer. For a phone or headset, use its private HTTPS address. Copy its one-room code here. Keep the code private.')
  const link = add(help, 'a', 'Receiver setup guide')
  link.href = 'https://github.com/companionintelligence/Companion-Scan/blob/main/docs/pipelines/phone-gpu.md'
  link.target = '_blank'
  link.rel = 'noopener noreferrer'
  const status = add(dialog, 'p')
  status.setAttribute('role', 'status')
  status.className = 'gpu-status'
  const stageHost = add(dialog, 'div')
  stageHost.className = 'gpu-stage'
  const actions = add(dialog, 'div')
  actions.className = 'gpu-tools'
  const reset = add(actions, 'button', 'Reset view')
  const vr = add(actions, 'button', 'View in VR')
  const note = add(dialog, 'p')
  const fine = add(dialog, 'p')
  stageHost.hidden = actions.hidden = vr.hidden = true
  if (blocked) label.hidden = help.hidden = start.hidden = true
  const active = capturePlaceRequest()
  const scope = new AbortController()
  const { signal } = scope
  let stage: Stage | undefined
  let validRows = () => true
  let busy = false
  function current() {
    return !signal.aborted && active() && (!walk || (local() && validRows()))
  }
  function dismiss() {
    if (signal.aborted) return
    scope.abort()
    input.value = ''
    stage?.dispose()
    stage = undefined
    dialog.close()
    dialog.remove()
  }
  close.onclick = dismiss
  dialog.onclose = dismiss
  dialog.oncancel = dismiss
  dialog.addEventListener('keydown', e => {
    e.stopPropagation()
    if (e.key === 'Escape') dismiss()
  })
  for (const event of ['pagehide', PLACE_ACCESS_ENDED, SCAN_SERVER_CHANGE_EVENT])
    window.addEventListener(event, dismiss, { signal })
  window.addEventListener('storage', e => {
    if (e.key === WALK_ACCOUNT_BOUNDARY_KEY || e.key === null) dismiss()
  }, { signal })
  const guard = setInterval(() => { if (!current() || !dialog.isConnected) dismiss() }, 800)
  signal.addEventListener('abort', () => clearInterval(guard))
  function changed() {
    const pair = pairAddress(input.value)
    const g = segments[select.selectedIndex]
    start.disabled = busy || !pair || !!(walk && !g?.usable)
    destination.textContent = pair ? 'Computer · ' + pair.origin : input.value
      ? 'Paste the entire code. Phones need a secure HTTPS address.' : ''
    details.textContent = blocked
      ? 'Keep 18–480 photos in one uninterrupted room track, up to 64 MiB. Finish with ten different return views. Continue this walk or start a fresh pass.'
      : g ? 'Send ' + g.rows.length + ' private photos and camera positions (' + (g.bytes / 1048576).toFixed(1) +
        ' MiB) directly to the computer below. Check its address first. The result stays on that computer.'
      : 'Use the same code as the capture phone to check progress and open the finished room here. No photos will be sent.'
  }
  changed()
  select.onchange = input.oninput = changed
  function unavailable() {
    if (signal.aborted) return
    stage?.dispose()
    stage = undefined
    stageHost.hidden = actions.hidden = true
    fine.textContent = 'This device could not display the model. Use the same code in Room proposal on another device.'
  }
  start.onclick = async () => {
    const pair = pairAddress(input.value)
    if (!pair || busy || start.disabled || !current()) return
    const group = segments[select.selectedIndex]
    if (walk && !group?.usable) return
    busy = true
    start.disabled = true
    input.value = ''
    setup.hidden = true
    const snapshots = group?.rows.map(r => r.blob)
    if (walk) {
      validRows = () => {
        const rows = new Set(walk.store.localRoomPhotos(walk.id))
        return group.rows.every((r, i) => rows.has(r) && r.blob === snapshots[i] &&
          r.sessionId === walk.id && walk.store.getCapture(r.captureId) === r)
      }
    }
    fine.textContent = 'Closing stops this connection. An accepted job continues on the computer. Use the same code in Room proposal to reconnect.'
    try {
      const room = await runPhoneRoom(pair, walk && {
        rows: group.rows, available: () => walk.store.standaloneRoom(walk.id),
      }, signal, current, text => { status.textContent = text })
      if (!current()) return dismiss()
      const q = room.quality
      status.textContent = (q.passed ? 'Photo checks passed' : 'Needs another pass') +
        ' · ' + q.scored + ' of 10 views scored · ' + q.count.toLocaleString() + ' splats'
      status.classList.toggle('gpu-warn', !q.passed)
      note.textContent = (q.passed ? '' : 'Take another slow pass with steady light and more overlap. ') + angleAdvice(room)
      fine.textContent = 'Drag to orbit and pinch to zoom. Scale is estimated. Keep the code private to reopen while the receiver is running.'
      stageHost.hidden = false
      dialog.classList.add('gpu-view')
      try {
        const { trainedStage } = await import('../viewer/proposal/trained-stage.ts')
        if (!current()) return dismiss()
        const opened = await trainedStage(stageHost, room, current, unavailable)
        if (!current()) { opened.dispose(); return dismiss() }
        stage = opened
        await opened.ready
        if (!current() || stage !== opened) return
        reset.onclick = opened.reset
        actions.hidden = false
        if (await navigator.xr?.isSessionSupported('immersive-vr').catch(() => false)) {
          vr.hidden = false
          vr.onclick = async () => {
            vr.disabled = true
            try { await stage?.enter() } catch { fine.textContent = 'End the current XR session before starting VR.' }
            finally { vr.disabled = false }
          }
        }
      } catch { unavailable() }
    } catch (error) {
      if (!current()) return dismiss()
      status.textContent = error instanceof ReceiverError ? error.message :
        'Could not verify the transfer. Check your connection and use the same pairing code to retry.'
      setup.hidden = false
      busy = false
      changed()
      input.focus()
    }
  }
  doc.body.append(dialog)
  dialog.showModal()
}
