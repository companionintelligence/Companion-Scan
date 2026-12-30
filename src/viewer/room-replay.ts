import { localReader, makeOrb } from '../agents/scene-orb.ts'
import { h } from '../ui/fp/dom.ts'
import { metres, reviewReplay, type Pair, type View } from './replay-model.ts'
import { roomStage } from './room-stage.ts'
import '../agents/scene-companion.css'
import './room-replay.css'

const when = (s: string) => new Intl.DateTimeFormat(undefined, {
  day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit',
}).format(Date.parse(s))

export function openReplay(pair: Pair, signal: AbortSignal) {
  const { rows, mode, note } = reviewReplay(pair)
  if (signal.aborted || !rows.length) return false
  const doc = document
  const [before, after] = pair.visits
  const btn = (text: string, click: () => void) => {
    const b = h(doc, 'button', '', { type: 'button' }, [text])
    b.onclick = click
    return b
  }
  let selected = rows[0]!
  let view: View = 'both'
  const dialog = h(doc, 'dialog', 'room-replay', { 'aria-label': 'Room replay' })
  const stage = h(doc, 'div', 'rr-scene')
  const objects = h(doc, 'div', 'rr-objects', { 'aria-label': 'Objects', role: 'group' })
  const orb = makeOrb()
  const voice = localReader(orb)
  const answer = h(doc, 'div', 'rr-answer', { 'aria-live': 'polite' })
  const evidence = h(doc, 'div', 'rr-evidence')
  const views = h(doc, 'div', 'rr-tabs', { 'aria-label': 'Visit', role: 'group' })
  const legend = h(doc, 'span', 'rr-scale')
  const reset = btn('Reset view', () => model?.reset())
  const feedback = h(doc, 'div', 'rr-hint', { role: 'status' })
  const xr = btn('View in VR', () => {
    if (!model) return
    voice.stop()
    void model.enter().catch(() => { feedback.textContent = 'Couldn’t start a headset session. You can still explore here.' })
  })
  xr.hidden = true
  const legendItem = (label: string, side: string) => h(doc, 'span', 'rr-key ' + side, {}, [label])
  const head = h(doc, 'header', '', {}, [
    h(doc, 'div', '', {}, [
      h(doc, 'p', 'rr-eyebrow', {}, ['Companion Scan  /  Private room replay']),
      h(doc, 'h2', '', {}, [before.roomName]),
    ]),
    btn('Close', () => dialog.close()),
  ])
  const grid = h(doc, 'div', 'rr-grid', {}, [
    h(doc, 'section', 'rr-left', {}, [
      views, h(doc, 'p', 'rr-hint', {}, [note]), stage,
      h(doc, 'div', 'rr-controls', {}, [legendItem('Earlier', 'rr-first'), legendItem('Later', 'rr-last'), legend, reset, xr]),
      feedback,
    ]),
    h(doc, 'section', 'rr-side', {}, [
      h(doc, 'div', 'rr-agent', {}, [orb, answer]),
      h(doc, 'h3', '', {}, ['Recorded objects · ' + rows.length]), objects, evidence,
    ]),
  ])
  dialog.append(head, grid)
  doc.body.append(dialog)
  dialog.showModal()
  let model: ReturnType<typeof roomStage> | null = null
  const change = (next: View) => {
    voice.stop()
    view = next
    draw()
  }
  for (const [mode, name] of [['both', 'Compare'], ['before', 'Earlier'], ['after', 'Later']] as const) {
    const b = btn(name, () => change(mode))
    b.dataset.view = mode
    if (mode !== 'both') b.append(h(doc, 'span', '', {}, [when(mode === 'before' ? before.observedAt : after.observedAt)]))
    views.append(b)
  }
  function draw() {
    for (const b of views.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.view === view))
    for (const [i, b] of Array.from(objects.querySelectorAll('button')).entries()) b.setAttribute('aria-pressed', String(rows[i] === selected))
    const speech = selected.answer
    answer.replaceChildren(h(doc, 'strong', '', {}, ['Companion']), h(doc, 'p', '', {}, [speech]))
    voice.attach(answer, speech)
    evidence.replaceChildren(h(doc, 'h3', '', {}, [
      mode === 'automatic' ? 'Estimated alignment in earlier frame' : 'Recorded positions',
    ]))
    for (const side of ['before', 'after'] as const) {
      const v = side === 'before' ? before : after
      const obj = selected[side]
      const pos = obj?.positionM
      const s = pos ? pos.map(n => Number(n.toFixed(3))).join(' / ') + ' m' : 'Not observed'
      evidence.append(h(doc, 'div', '', {}, [
        legendItem(when(v.observedAt), side === 'before' ? 'rr-first' : 'rr-last'),
        h(doc, 'p', '', {}, [s + (mode === 'automatic' && side === 'after' && pos ? ' · estimate'
          : obj?.accuracyM != null ? ' · ±' + metres(obj.accuracyM) : '')]),
      ]))
    }
    model?.draw(selected, view)
  }
  const select = (r: typeof selected) => {
    voice.stop()
    selected = r
    draw()
  }
  rows.forEach((row, i) => {
    const button = btn('', () => select(row))
    button.append(h(doc, 'b', '', {}, [String(i+1).padStart(2, '0')]), h(doc, 'strong', '', {}, [row.label]),
      h(doc, 'span', '', {}, [row.summary]))
    objects.append(button)
  })
  try {
    model = roomStage(stage, rows, select, () => change(view === 'before' ? 'after' : view === 'after' ? 'both' : 'before'))
    legend.textContent = 'Grid ' + metres(model.gridM)
    feedback.textContent = 'Drag to orbit or select a marker. The line shows separation if the identities match. White markers overlap. Sizes are symbolic.'
    void navigator.xr?.isSessionSupported('immersive-vr').then(ok => {
      if (ok && dialog.open) {
        xr.hidden = false
        feedback.textContent += ' In VR, select to step through visits.'
      }
    }).catch(() => {})
  } catch {
    reset.hidden = true
    stage.textContent = '3D is unavailable on this device. Explore the recorded positions below.'
  }
  draw()
  const close = () => {
    voice.stop()
    model?.dispose()
    model = null
    dialog.remove()
    doc.removeEventListener('visibilitychange', quiet)
    window.removeEventListener('pagehide', close)
    signal.removeEventListener('abort', close)
  }
  const quiet = () => { if (doc.hidden) voice.stop() }
  doc.addEventListener('visibilitychange', quiet)
  window.addEventListener('pagehide', close)
  signal.addEventListener('abort', close, {once:true})
  dialog.addEventListener('close', close, {once:true})
  return true
}
