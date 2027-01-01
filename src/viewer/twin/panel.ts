import { h } from '../../ui/fp/dom.ts'
import { baseline, infer, move } from './physics.ts'
import { readTwin, reviewTwin } from './transfer.ts'
import type { Kind, Observed, Proposed, Twin, Vec } from './types.ts'
import './twin.css'

type Selection = { key: string; slug: string }
type Mode = 'Observed' | 'Inferred' | 'Proposed'
const labels = { book:'Book', chair:'Chair', table:'Table' }
const kinds = Object.keys(labels) as Kind[]
const format = (p: Vec) => p.map(n => +n.toFixed(3)).join(' · ')

export function privateTwin(panel: HTMLElement, scene: () => Selection | null) {
  const doc = panel.ownerDocument
  const button = (label: string, cls = '') => h(doc,'button',cls,{type:'button'},[label])
  const launch = button('Room twin', 'ed-btn is-line twin-launch')
  launch.hidden = true
  panel.prepend(launch)
  const walks = h(doc,'select','',{'aria-label':'Twin source walk'})
  const close = button('×', 'twin-close')
  close.setAttribute('aria-label','Close room twin')
  const title = h(doc,'h2','',{},['Room twin'])
  const badge = h(doc,'span','twin-badge')
  const content = h(doc,'div','twin-body')
  const dialog = h(doc,'dialog','twin-studio',{'aria-label':'Room twin'},[
    h(doc,'header','',{},[title,badge,close]), walks, content,
  ])
  let pending: AbortController | undefined
  let view: ReturnType<typeof import('./view.ts').createTwinView> | undefined
  function clear() {
    pending?.abort()
    view?.dispose()
    view = undefined
    content.replaceChildren()
    badge.textContent = ''
    title.textContent = 'Room twin'
  }
  function exit() {
    clear()
    dialog.close()
    dialog.remove()
    window.removeEventListener('pagehide', exit)
  }
  close.onclick = exit
  dialog.oncancel = e => { e.preventDefault(); exit() }
  launch.onclick = () => {
    doc.body.append(dialog)
    dialog.showModal()
    window.addEventListener('pagehide', exit)
    void load()
  }
  walks.onchange = () => { void load() }
  async function load() {
    clear()
    const selected = scene()
    const scanId = walks.value
    if (!selected || !scanId) return exit()
    const { signal } = pending = new AbortController()
    const read = () => readTwin(selected.slug,scanId,signal)
    const status = h(doc,'p','twin-notice',{role:'status'},['Checking this saved walk…'])
    content.replaceChildren(status)
    try {
      const {observed, origin} = await read()
      const {createTwinView} = await import('./view.ts')
      if (signal.aborted || scene()?.key !== selected.key) return
      title.textContent = observed.roomName + ' twin'
      badge.textContent = observed.simulated === true ? 'Simulated' : observed.simulated === false ? 'Recorded' : 'Origin unknown'
      const model = infer(observed)
      const layout = baseline(observed,model)
      if ('error' in layout) {
        status.textContent = 'The estimated shapes do not fit this walk. ' + layout.error
        return
      }
      const start = layout.value
      let proposal = start
      let kind: Kind = 'book'
      let mode: Mode = 'Proposed'
      let reviewing = false
      const tabs = h(doc,'div','twin-tabs')
      const modes: Mode[] = ['Observed','Inferred','Proposed']
      const switches = modes.map(m => {
        const b = button(m)
        b.onclick = () => { mode=m; render() }
        tabs.append(b)
        return b
      })
      const stage = h(doc,'div','twin-stage')
      const facts = observations(doc,observed)
      const choices = h(doc,'div','twin-choices')
      const controls = kinds.map(k => {
        const b = button(labels[k], 'piece-' + k)
        b.onclick = () => select(k)
        choices.append(b)
        return b
      })
      const summary = h(doc,'div','twin-summary')
      const hint = h(doc,'div','twin-hint',{role:'status'})
      const actions = h(doc,'div','twin-moves')
      const reset = button('Reset')
      reset.onclick = () => { proposal=start; render() }
      const steps: [string,string,number,number][] = [
        ['←','Move left',-.25,0],['↑','Move back',0,-.25],['↓','Move forward',0,.25],['→','Move right',.25,0],
      ]
      for (const [arrow,label,dx,dz] of steps) {
        const b = button(arrow)
        b.setAttribute('aria-label',label + ' 25 cm')
        b.onclick = () => {
          const [x,,z] = proposal.positionsM[kind]
          place(kind,x+dx,z+dz)
        }
        actions.append(b)
      }
      actions.append(reset)
      const save = button('Review in Memory', 'twin-primary')
      const privacy = h(doc,'p','twin-privacy',{},[origin
        ? 'Share all three layers with Memory for review. No photos or GPS. Save there to keep it.'
        : 'Local preview only. Memory is not connected.'])
      save.onclick = () => {
        if (!origin || reviewing || save.disabled || signal.aborted || scene()?.key !== selected.key) return
        const twin: Twin = {schema:'companion.twin.v1',observed,inferred:model,proposed:proposal}
        reviewing = true
        render('Review and save in the Memory tab.')
        reviewTwin(origin,twin,signal,read,message => {
          reviewing = false
          render(message)
        })
      }
      content.replaceChildren(tabs,stage,facts,choices,summary,hint,actions,save,privacy)
      function select(k: Kind) { kind=k; render() }
      function place(k: Kind,x: number,z: number) {
        if (mode !== 'Proposed' || reviewing) return
        const result = move(observed,model,proposal,k,x,z)
        if ('error' in result) return render(result.error,true)
        proposal = result.value
        render()
      }
      function render(message?: string, warning=false) {
        const editable = mode === 'Proposed'
        const raw = mode === 'Observed'
        const changed = JSON.stringify(proposal) !== JSON.stringify(start)
        switches.forEach((b,i) => b.setAttribute('aria-pressed',String(modes[i] === mode)))
        controls.forEach((b,i) => b.setAttribute('aria-pressed',String(kinds[i] === kind)))
        stage.hidden = choices.hidden = raw
        facts.hidden = !raw
        actions.hidden = save.hidden = privacy.hidden = !editable
        for (const b of actions.querySelectorAll('button')) b.disabled = reviewing
        reset.disabled = reviewing || !changed
        save.disabled = reviewing || !changed || !origin
        const shown: Proposed = editable ? proposal : start
        if (!raw) view?.update({ ...model, positionsM:shown.positionsM },kind)
        const {bookSupport} = editable ? proposal : model
        const support = bookSupport === 'unknown' ? 'Support uncertain' : 'Book on ' + bookSupport
        const [x,y,z] = proposal.positionsM[kind]
        const [u,v,w] = start.positionsM[kind]
        const cm = Math.round(100 * Math.hypot(x-u,y-v,z-w))
        summary.textContent = raw ? 'Local coordinates in metres · X, Y, Z' : editable
          ? labels[kind] + ' · ' + cm + ' cm moved  /  ' + support
          : labels[kind] + ' · ' + model.sizesM[kind].join(' × ') + ' m'
        hint.classList.toggle('twin-warning',warning)
        hint.textContent = message ?? (raw ? 'Only the recorded points are evidence. Sizes and surfaces are estimates.'
          : editable ? 'Drag an object or move it 25 cm. Drag the floor to orbit.'
          : support + ' · Estimated floor Y ' + model.floorY.toFixed(3) + ' m. Shapes use assumed dimensions.')
      }
      try {
        view = createTwinView(stage,select,place)
      } catch {
        stage.textContent = '3D unavailable. Use the buttons below to test positions.'
      }
      render()
    } catch (error) {
      if (signal.aborted) return
      status.textContent = error instanceof Error && error.message === 'account'
        ? 'Sign in with the account that recorded this walk.'
        : 'Choose a verified room walk with one table, one chair and one book. Each needs a calibrated position.'
      content.replaceChildren(status)
    }
  }
  return (options: HTMLOptionElement[]) => {
    if (dialog.open) exit()
    walks.replaceChildren(...options)
    walks.hidden = options.length <= 1
    launch.hidden = !options.length
  }
}

function observations(doc: Document, observed: Observed) {
  const date = new Date(observed.observedAt).toLocaleString()
  const facts = h(doc,'div','twin-facts',{},[h(doc,'p','',{},[date])])
  for (const k of kinds) {
    const point = observed.objects[k]
    facts.append(h(doc,'div','',{},[
      h(doc,'strong','',{},[labels[k]]), h(doc,'span','',{},[format(point.positionM)]),
      h(doc,'small','',{},['± ' + point.accuracyM + ' m']),
    ]))
  }
  return facts
}
