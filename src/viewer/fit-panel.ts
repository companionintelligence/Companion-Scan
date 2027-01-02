import { Matrix4, BufferGeometry, EdgesGeometry, LineSegments, LineBasicMaterial, DoubleSide, Float32BufferAttribute, Group, Mesh, MeshBasicMaterial, Points, PointsMaterial, RingGeometry, Vector3, type Camera, type Object3D, type Scene } from 'three'
import { recheckFit, type FitReport, type FitSample, type FitStats, type FitSurface } from '../shared/surface-fit.ts'
import { h, iconEl } from '../ui/fp/dom.ts'
import { fitSource, type FitScan } from './fit-source.ts'
import { designNormal, designSurfaces, draftObj, offsetDesign, DESIGN_BYTE_LIMIT } from './fit-design.ts'
import type { SceneReply } from '../agents/scene-companion.ts'
import { roomDraft, roomSurfaces, type RoomDraft } from './room-draft.ts'
import { DraftHistory } from './draft-history.ts'
import { compareDesign, designCommand, designEvidence } from './design-command.ts'
import './fit-panel.css'

const colours = { within: '#56e5c0', deviation: '#ff796b', unsupported: '#c68bff' }
const mm = (m: number | null) => m === null ? '—' : Math.round(m * 1000).toLocaleString() + ' mm'

/** The overlay is a sibling of the world, never selectable, measurable or part of a saved scan. */
function overlay(report: FitReport, issuesOnly: boolean, direction: string, selected?: FitSurface, joined?: FitSurface[]) {
  const group = new Group()
  group.name = 'Surface check'
  group.matrixAutoUpdate = false
  const quiet = !!joined && !issuesOnly && direction === 'both'
  for (const state of Object.keys(colours) as FitSample['state'][]) {
    if (state === 'within' && issuesOnly) continue
    const locations = report.samples.filter(s => s.state === state && (direction === 'both' || direction === s.direction))
    if (!locations.length) continue
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new Float32BufferAttribute(locations.flatMap(s => s.point), 3))
    const ok = state === 'within'
    const cloud = new Points(geometry, new PointsMaterial({
      color: colours[state], size: quiet ? 2 : ok ? 2.5 : 5, sizeAttenuation: false, transparent: true,
      opacity: quiet ? .58 : ok ? .65 : .95, depthWrite: false, depthTest: false,
    }))
    cloud.renderOrder = ok ? 20 : 21
    cloud.raycast = () => {}
    group.add(cloud)
  }
  if (selected && direction !== 'observation' && !issuesOnly) {
    const edges = (surfaces: FitSurface[], current: boolean) => {
      const geometry = new BufferGeometry()
      geometry.setAttribute('position', new Float32BufferAttribute(surfaces.flatMap(s => s.triangles.flat(2)), 3))
      const wire = new LineSegments(new EdgesGeometry(geometry), new LineBasicMaterial({
        color: current ? 0xffffff : 0x8fead9, transparent: true, opacity: current ? 1 : .75,
        depthTest: false, depthWrite: false,
      }))
      wire.raycast = () => {}
      wire.renderOrder = current ? 23 : 21
      group.add(wire)
      if (!current) return geometry.dispose()
      const fill = new Mesh(geometry, new MeshBasicMaterial({
        color: 0xffcc61, transparent: true, opacity: .18, depthTest: false, depthWrite: false, side: DoubleSide,
      }))
      fill.raycast = () => {}
      fill.renderOrder = 22
      group.add(fill)
    }
    if (joined) edges(joined.filter(s => s !== selected), false)
    edges([selected], true)
  }
  const ring = new Mesh(new RingGeometry(.115, .133, 48), new MeshBasicMaterial({
    color: 0xffffff, transparent: true, depthTest: false, depthWrite: false,
  }))
  ring.raycast = () => {}
  ring.visible = false
  ring.renderOrder = 24
  group.add(ring)
  return {
    group, ring,
    dispose() {
      group.removeFromParent()
      for (const piece of group.children as (Points | LineSegments | typeof ring)[]) {
        piece.geometry.dispose()
        for (const material of [piece.material].flat()) material.dispose()
      }
    },
  }
}

type Host = {
  current(): FitScan | null
  placeMatrix(): number[] | null
  scene(): Scene | null
  focus(point: Vector3): void
  overview(root: Object3D): void
  reveal(): void
}

export function mountFitPanel(panel: HTMLDetailsElement, host: Host) {
  const doc = panel.ownerDocument
  const body = panel.querySelector<HTMLElement>('.ed-fold-body')!
  const status = h(doc, 'div', 'ed-say', { role: 'status' })
  const tolerance = h(doc, 'select', 'ci-select', { 'aria-label': 'Distance tolerance' },
    [5, 10, 20, 30, 50, 75, 100, 150, 250].map(n => h(doc, 'option', '', { value: String(n) }, [n + ' mm'])))
  tolerance.value = '30'
  const direction = h(doc, 'select', 'ci-select', { 'aria-label': 'Heatmap layer' }, [
    h(doc, 'option', '', { value: 'both' }, ['Both layers']),
    h(doc, 'option', '', { value: 'observation' }, ['Scan points']),
    h(doc, 'option', '', { value: 'model' }, ['Room planes']),
  ])
  const issues = h(doc, 'input', '', { type: 'checkbox' })
  const controls = h(doc, 'div', 'fit-controls', {}, [
    h(doc, 'label', '', {}, ['Tolerance', tolerance]), h(doc, 'label', '', {}, ['Heatmap', direction]),
  ])
  const results = h(doc, 'div', 'fit-results')
  const filters = h(doc, 'label', 'fit-filter', {}, [issues, 'Show only issues'])
  const guide = h(doc, 'div', 'fit-guide')
  const focus = h(doc, 'button', 'ed-btn is-fill', { type: 'button' }, [iconEl(doc, 'scan-line', 18), 'Show target'])
  const overview = h(doc, 'button', 'ed-btn is-line', { type: 'button' }, ['Whole scan'])
  const note = h(doc, 'div', 'ed-say', {}, ['Furniture can cause offsets. Gaps can mean occlusion or sparse sampling. Tolerance is a comparison setting.'])
  let worker: Worker | undefined
  let timer: number | undefined
  let layer: ReturnType<typeof overlay> | undefined
  let report: FitReport | undefined
  let root: Object3D | undefined

  const basis = h(doc, 'select', 'ci-select', { 'aria-label': 'Design coordinates' }, [
    h(doc, 'option', '', { value: '' }, ['Choose the coordinate frame']),
    h(doc, 'option', '', { value: 'place' }, ['Place coordinates']),
    h(doc, 'option', '', { value: 'scan' }, ['Scan coordinates']),
  ])
  const file = h(doc, 'input', '', { type:'file', accept:'.obj', 'aria-label':'Design OBJ' })
  const revert = h(doc, 'button', 'ed-btn is-line', { type:'button' }, ['Use room planes'])
  const message = h(doc, 'div', 'ed-say', { role:'status' })
  const design = h(doc, 'details', 'fit-design', {}, [
    h(doc, 'summary', '', {}, ['Compare a design']),
    h(doc, 'p', 'ed-say', {}, ['Triangulated OBJ · metres · Y up. Use Place for the CADground draft. Confirm the same origin and axes. The file stays on this device.']),
    basis, file, message,
  ])
  const build = h(doc, 'button', 'ed-btn is-line', { type:'button' }, ['Create room draft'])
  const connected = h(doc, 'div', 'fit-guide', {}, [
    h(doc, 'strong', '', {}, ['Connected room']),
    h(doc, 'div', 'ed-say', {}, ['Extend the floor outline up to the ceiling. This draft assumes upright walls and fills openings.']),
    build,
  ])
  const group = h(doc, 'select', 'ci-select', { 'aria-label': 'Design group' })
  const shift = h(doc, 'input', 'ci-input', {
    type: 'number', min: '-1000', max: '1000', step: '1', value: '0', 'aria-label': 'Offset in millimetres',
  })
  const preview = h(doc, 'button', 'ed-btn is-fill', { type: 'button' }, ['Preview'])
  const resetButton = h(doc, 'button', 'ed-btn is-line', { type: 'button' }, ['Reset'])
  const undo = h(doc, 'button', 'ed-btn is-line', {type:'button'}, ['Undo'])
  const redo = h(doc, 'button', 'ed-btn is-line', {type:'button'}, ['Redo'])
  const discard = h(doc, 'button', 'ed-btn is-line', {type:'button'}, ['Discard offset'])
  const historyBar = h(doc, 'div', 'fit-actions fit-history', {}, [undo, redo, discard])
  const changes = h(doc, 'div', 'ed-say fit-changes', {role:'status'})
  const help = h(doc, 'details', 'fit-design', {}, [h(doc, 'summary', '', {}, ['Ask about this draft'])])
  const save = h(doc, 'button', 'ed-btn is-line', { type: 'button' }, ['Save OBJ'])
  const info = h(doc, 'div', 'ed-say', { role: 'status' })
  const title = h(doc, 'strong')
  const hint = h(doc, 'div', 'ed-say')
  const delta = h(doc, 'div', 'ed-say', { role:'status' })
  const edit = h(doc, 'div', 'fit-guide', {}, [
    title,
    h(doc, 'div', 'fit-controls', {}, [
      h(doc, 'label', '', {}, ['Group', group]), h(doc, 'label', '', {}, ['Offset (mm)', shift]),
    ]), info, h(doc, 'div', 'fit-actions', {}, [preview, resetButton, save]), historyBar, changes, delta, help,
  ])
  help.append(hint)
  let history: DraftHistory | undefined
  let revision = 0
  let shape: RoomDraft | undefined
  let baseline: FitReport | undefined
  // A draft action is one-use and tied to a particular visible check.
  let pending: { id: string, apply: () => void } | undefined
  let original: FitSurface[] | undefined
  let applied = 0
  let draft: FitSurface[] | undefined
  let draftPose: string | undefined
  let request = 0
  function clearDesign() {
    request++
    draft = original = undefined
    baseline = shape = pending = history = undefined
    help.open = false
    delta.textContent = ''
    applied = 0
    group.replaceChildren()
    shift.value = '0'
    draftPose = undefined
    file.value = ''
    basis.value = ''
    message.textContent = ''
    design.open = false
  }
  function loadDraft(surfaces: FitSurface[], pose?: number[] | null) {
    request++
    history = shape ? new DraftHistory(shape) : undefined
    draft = original = history?.current.surfaces ?? surfaces
    applied = 0
    shift.value = '0'
    file.value = ''
    message.textContent = ''
    draftPose = pose ? JSON.stringify(pose) : undefined
    baseline = undefined
    title.textContent = shape ? 'Adjust connected room' : 'Adjust one design plane'
    historyBar.hidden = !history
    hint.textContent = shape ? 'Try “Move wall 1 out by 5 cm”, “Undo draft change” or “Verify my draft”. ' +
      'These stay local. “Ask Hub to review my draft” shares rounded fit percentages, tolerance, edit count and gap type with the Hub.' :
      'Ask Companion “Move design group 1 by 50 mm” or “Verify my draft”.'
    group.replaceChildren(...surfaces.map((surface, i) =>
      h(doc, 'option', '', { value: String(i + 1) }, [shape ? surface.label : String(i + 1)])))
    direction.value = 'both'
    issues.checked = false
    draftControls()
    run()
  }
  build.onclick = () => {
    if (!shape || draft || !report || !panel.open || root !== host.current()?.root) return
    loadDraft(roomSurfaces(shape), host.placeMatrix())
  }
  const hasEdits = () => !!(history?.changed ?? applied)
  function changeList() {
    return history?.current.offsets.flatMap((v,i)=>v ?
      [history!.current.surfaces[i]!.label + ' ' + (v>0?'+':'') + v + ' mm'] : []) ?? []
  }
  function draftControls() {
    revision++
    pending = undefined
    const surface = draft?.[group.selectedIndex]
    const axis = surface && designNormal(surface)
    const valid = shift.value !== '' && shift.validity.valid
    const staged = shift.valueAsNumber !== applied
    shift.disabled = !axis
    preview.disabled = !axis || !valid || !staged
    resetButton.disabled = !hasEdits() && !staged
    discard.hidden = !history || !staged
    undo.disabled = !history?.canUndo || staged
    redo.disabled = !history?.canRedo || staged
    save.disabled = (!applied && !history) || staged || !axis
    const summary = changeList()
    changes.textContent = summary.length ? summary.join(' · ') : ''
    if (!axis) info.textContent = 'Choose a flat group with consistent face directions.'
    else if (!valid) info.textContent = 'Enter whole millimetres from −1000 to 1000.'
    else if (history) {
      const direction = surface?.label === 'floor' ? 'down' : surface?.label === 'ceiling' ? 'up' : 'outward'
      info.textContent = 'Total from original · positive moves ' + direction + '. OBJ uses ' +
        (draftPose ? 'Place' : 'scan') + ' coordinates.'
    }
    else info.textContent = 'Positive direction in scan XYZ · ' + axis.toArray().map(n => Number(n.toFixed(3))).join(', ') +
      '. Changing groups resets the preview. Edges can separate.'
  }
  function displaySnapshot() {
    if (!history) return
    const state = history.current
    draft = state.surfaces
    group.selectedIndex = state.focus
    applied = state.offsets[state.focus]!
    shift.value = String(applied)
    draftControls()
    run()
  }
  function resetOffset() {
    if (history) {
      history.reset()
      return displaySnapshot()
    }
    const rerun = applied !== 0
    applied = 0
    shift.value = '0'
    draft = original
    draftControls()
    if (rerun) run()
    else redraw()
  }
  group.onchange = () => {
    if (!history) return resetOffset()
    applied = history.current.offsets[group.selectedIndex]!
    shift.value = String(applied)
    draftControls()
    redraw()
  }
  discard.onclick = () => {
    shift.value = String(applied)
    draftControls()
    shift.focus()
  }
  resetButton.onclick = resetOffset
  undo.onclick = () => { if (history && !undo.disabled) { history.undo(); displaySnapshot() } }
  redo.onclick = () => { if (history && !redo.disabled) { history.redo(); displaySnapshot() } }
  shift.oninput = draftControls
  preview.onclick = () => {
    if (!original || preview.disabled) return
    try {
      if (history) {
        history.preview(group.selectedIndex, shift.valueAsNumber)
        return displaySnapshot()
      }
      draft = offsetDesign(original, group.selectedIndex, shift.valueAsNumber)
      applied = shift.valueAsNumber
      draftControls()
      run()
    } catch (error) { info.textContent = error instanceof Error ? error.message : 'Could not preview this offset.' }
  }
  save.onclick = () => {
    if (!draft || !report || save.disabled || !panel.open || root !== host.current()?.root) return
    const pose = draftPose && host.placeMatrix()
    if (draftPose && draftPose !== JSON.stringify(pose)) return close()
    try {
      const text = draftObj(draft, pose ? new Matrix4().fromArray(pose) : new Matrix4())
      const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
      const link = h(doc, 'a', '', { href: url, download: pose ? 'draft-place.obj' : 'draft-scan.obj' })
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 30000)
    } catch { info.textContent = 'Could not save the draft. Check the coordinate frame.' }
  }
  basis.onchange = () => { request++; file.value = ''; message.textContent = '' }
  file.onchange = async () => {
    const selected = file.files?.[0]
    const scan = root
    const id = ++request
    if (!selected || !scan) return
    try {
      if (!basis.value) throw Error('Choose the frame used by your model first.')
      if (selected.size > DESIGN_BYTE_LIMIT) throw Error('Choose a design under 2 MB.')
      const text = await selected.text()
      if (id !== request || !panel.open || host.current()?.root !== scan) return
      const matrix = new Matrix4()
      const pose = basis.value === 'place' ? host.placeMatrix() : null
      if (basis.value === 'place' && !pose) throw Error('Check Place alignment and save changes first.')
      if (pose) matrix.fromArray(pose).invert()
      const imported = designSurfaces(text, matrix)
      shape = undefined
      loadDraft(imported, pose)
    } catch (err) {
      if (id === request) message.textContent = err instanceof Error ? err.message : 'Could not read the model.'
    } finally { if (id === request) file.value = '' }
  }
  revert.onclick = () => { clearDesign(); run() }
  const stop = () => {
    worker?.terminate()
    worker = undefined
    clearTimeout(timer)
  }
  function reset() {
    stop()
    pending = undefined
    layer?.dispose()
    layer = undefined
    report = undefined
    root = undefined
    body.replaceChildren()
    guide.replaceChildren()
    results.replaceChildren()
  }
  function close() {
    clearDesign()
    panel.open = false
    reset()
  }
  function redraw() {
    if (!report || !root || !panel.open || root !== host.current()?.root) return
    layer?.dispose()
    layer = overlay(report, issues.checked, direction.value, draft?.[group.selectedIndex], shape ? draft : undefined)
    host.scene()?.add(layer.group)
  }
  function row(title: string, stats: FitStats, issue: 'deviation' | 'unsupported', label: string) {
    const passing = stats.within / stats.count
    const bar = h(doc, 'div', 'fit-bar', { 'aria-hidden': 'true' }, [h(doc, 'span')])
    bar.style.setProperty('--issue', colours[issue])
    bar.style.setProperty('--pass', (passing * 100) + '%')
    const percent = (100 * passing).toLocaleString(undefined, { maximumFractionDigits: 1 })
    return h(doc, 'div', 'fit-row', {}, [
      h(doc, 'div', 'fit-title', {}, [h(doc, 'strong', '', {}, [title]), percent + '% within']),
      bar,
      h(doc, 'div', 'ed-say', {}, [
        (stats.count - stats.within).toLocaleString() + ' ' + label + ' of ' + stats.count.toLocaleString(),
        h(doc, 'br'), 'Median ' + mm(stats.medianM) + ' · P95 ' + mm(stats.p95M),
      ]),
    ])
  }
  function run() {
    reset()
    const scan = host.current()
    if (!scan || !panel.open) return
    root = scan.root
    body.replaceChildren(status)
    // A depth-only walk can still be compared to a separate design. Keep
    // the same scale and tracking checks when there is no native floor map.
    const hasPlanes = !!scan.layerNodes.get('floor')?.size
    const input = fitSource(scan, draft || !hasPlanes ? 'observations' : 'both')
    if ('reason' in input) {
      status.textContent = input.reason
      return
    }
    revert.textContent = hasPlanes ? 'Use room planes' : 'Remove design'
    if (!draft && !hasPlanes) {
      status.textContent = input.source + ' · No room planes. Choose a design to compare.'
      body.append(design)
      return
    }
    if (!draft) {
      shape = undefined
      try {
        const proposed = roomDraft(input.surfaces)
        roomSurfaces(proposed) // only offer drafts whose caps triangulate
        shape = proposed
      } catch { /* Uncertain boundaries can still be inspected without a draft. */ }
    }
    const surfaces = draft ?? input.surfaces
    const toleranceM = Number(tolerance.value) / 1000
    body.prepend(controls)
    status.textContent = 'Checking room surfaces…'
    const failed = () => {
      stop()
      status.textContent = 'Could not compare these layers. Reopen Surface check to retry.'
      if (draft) body.append(revert)
    }
    try {
      const active = worker = new Worker(new URL('./fit.worker.ts', import.meta.url), { type: 'module' })
      timer = window.setTimeout(failed, 30000)
      active.onerror = active.onmessageerror = () => { if (worker === active) failed() }
      active.onmessage = ({ data }: MessageEvent<FitReport | null>) => {
        if (worker !== active) return
        stop()
        if (!panel.open || root !== host.current()?.root) return close()
        if (!data) return failed()
        report = data
        if (draft && !hasEdits()) baseline = data
        else if (baseline && original) baseline = recheckFit(baseline,original,data.toleranceM)
        delta.textContent = hasEdits() && baseline ? compareDesign(baseline,data) : ''
        status.textContent = history ? 'Draft · ' + history.current.room.outline.length + ' walls · ' +
          (history.current.room.top - history.current.room.bottom).toFixed(3) + ' m high · ' +
          (history.changed ? history.changed + (history.changed===1 ? ' change' : ' changes') : 'Original') :
          draft ? 'Design · ' + draft.length + (draft.length === 1 ? ' surface' : ' surfaces') + ' · ' + input.source +
          (applied ? ' · Group ' + group.value + ' ' + (applied > 0 ? '+' : '') + applied + ' mm' : ' · Original') :
          input.source + ' · ' + input.surfaces.length + (input.surfaces.length === 1 ? ' plane' : ' planes') + ' · sampled in 3D'
        const key = h(doc, 'div', 'fit-key')
        for (const [state, label] of [['within', 'Within'], ['deviation', 'Offset'], ['unsupported', 'Gap']] as const) {
          const item = h(doc, 'span', '', {}, [label])
          item.style.setProperty('--swatch', colours[state])
          key.append(item)
        }
        results.replaceChildren(row(draft ? 'Scan → design' : 'Scan → planes', data.observation, 'deviation', 'offset'),
          row(draft ? 'Design → scan' : 'Planes → scan', data.model, 'unsupported', 'unsupported'))
        if (data.next) {
          guide.append(h(doc, 'strong', '', {}, [(shape && draft && data.next.label.startsWith('wall ') ? 'Check ' : 'Check the ') + data.next.label]),
            h(doc, 'div', 'ed-say', {}, [data.next.guidance]), h(doc, 'div', 'fit-actions', {}, [focus, overview]))
        } else guide.textContent = 'All samples are within tolerance.'
        direction.options[2]!.textContent = draft ? 'Design' : 'Room planes'
        body.append(key, results, filters)
        if (draft) body.append(edit)
        else if (shape) body.append(connected)
        body.append(guide, note, draft ? revert : design)
        redraw()
      }
      active.postMessage({ surfaces, points: input.points, toleranceM })
    } catch { failed() }
  }
  direction.onchange = issues.onchange = redraw
  tolerance.onchange = run
  panel.ontoggle = () => {
    clearDesign()
    if (!panel.open) return reset()
    issues.checked = false
    direction.value = 'both'
    run()
  }
  focus.onclick = () => {
    if (!report?.next || !root || root !== host.current()?.root) return
    direction.value = report.next.state === 'unsupported' ? 'model' : 'observation'
    redraw()
    if (!layer) return
    layer.ring.position.fromArray(report.next.point)
    layer.ring.visible = true
    host.focus(root.localToWorld(layer.ring.position.clone()))
  }
  overview.onclick = () => {
    if (!root || root !== host.current()?.root) return
    if (layer) layer.ring.visible = false
    host.overview(root)
  }
  // Bind an opt-in Hub review to the checked preview. Never apply remote text
  // as an edit or choose a camera target supplied by a model.
  function reviewContext() {
    pending = undefined
    const checked = report, checkedRoot = root, checkedDraft = draft
    const epoch = revision
    const current = () => epoch === revision && !!checked && checked === report &&
      !!checkedRoot && root === checkedRoot && checkedRoot === host.current()?.root &&
      draft === checkedDraft && panel.open && !panel.hidden && shift.valueAsNumber === applied &&
      (!draftPose || draftPose === JSON.stringify(host.placeMatrix()))
    if (!history || !baseline || !checked || !current()) return null
    return {report: checked, baseline, edits: history.changed, current,
      inspect: () => { if (current() && checked.next) { host.reveal(); focus.click() } }}
  }
  function command(text:string): SceneReply | null {
    pending = undefined
    const intent = designCommand(text, !!draft)
    if (!intent) return null
    const respond = (answer:string):SceneReply => ({answer,local:true,source:'Design review · On this device'})
    if (!panel.open || !root || root !== host.current()?.root || panel.hidden)
      return respond('Select one scan and open Surface check first. You can create a room draft or import a design there.')
    if (!report) return respond('Wait for the surface comparison to finish, then ask again.')
    const offer = (message:string,label:string,apply:()=>void):SceneReply => {
      const id = 'draft:' + crypto.getRandomValues(new Uint32Array(4)).join('-')
      pending = {id,apply}
      return {...respond(message),actions:[{id,label,icon:'scan-line'}]}
    }
    if (!draft && intent.kind !== 'start' && intent.kind !== 'offset')
      return respond('There is no active draft. Choose Create room draft if available, or import a design under Compare a design.')
    if (!draft) return shape
      ? offer('I can use the floor outline and ceiling height to draft ' + shape.outline.length +
        ' connected walls. Openings will be filled. This leaves the scan unchanged.', 'Review room draft', () => build.click())
      : respond('A connected draft needs one closed, level floor and a level ceiling. Use Compare a design to check an OBJ instead.')
    const name = shape ? draft[group.selectedIndex]!.label : 'group ' + group.value
    const help = shape ? 'Try “Move wall 1 out by 5 cm” or “Move the ceiling up 10 mm”.' :
      'Try “Move design group 1 by 50 mm”. Positive follows the group normal.'
    if (shift.valueAsNumber !== applied && ['undo','redo','verify','offset'].includes(intent.kind))
      return respond('Your offset is still pending. Choose Preview or ' + (history ? 'Discard offset.' : 'Reset.'))
    if (intent.kind === 'undo' || intent.kind === 'redo') {
      if (!history) return respond('Undo and redo are available on a connected room draft. Use Reset for a single imported plane.')
      const back = intent.kind === 'undo', button = back ? undo : redo
      if (button.disabled) return respond('No draft change to ' + intent.kind + '.')
      return offer((back ? 'Undo' : 'Redo') + ' one step in this local draft? The scan stays unchanged.',
        (back ? 'Undo' : 'Redo') + ' draft change', ()=>button.click())
    }
    if (intent.kind === 'verify') {
      if (!hasEdits() || !baseline) return respond('The original design is active. Preview an offset to compare the change. ' + help)
      const summary = changeList()
      const edits = history ? summary.slice(0,4).join(', ') + (summary.length > 4 ? ' and ' + (summary.length-4) + ' more' : '') :
        name + ' (' + applied + ' mm)'
      const answer = 'I compared the preview of ' + edits + ' with the original draft. ' +
        compareDesign(baseline,report) + ' Occlusion and clutter can affect both estimates. Check real clearances separately.'
      const next = report.next
      const reply = next ? offer(answer, 'Inspect ' + next.label, ()=>focus.click()) : respond(answer)
      return {...reply, evidence:designEvidence(baseline,report)}
    }
    if (intent.kind === 'reset') return resetButton.disabled ? respond('The original draft is active.') :
      offer('Restore the original draft? This clears all offsets and leaves the scan alone.', 'Reset draft', ()=>resetButton.click())
    if (intent.kind === 'save' && save.disabled) return respond('Choose Preview in Surface check before saving an offset.')
    if (intent.kind === 'save') return respond('Review the shape in Surface check. Choose Save OBJ there to download the geometry to this device.')
    if (intent.kind === 'help') return respond('Choose a surface and a whole number of millimetres up to 1000. ' + help)
    if (intent.kind !== 'offset') return respond((shape ? 'The draft uses the recorded floor perimeter and a level ceiling. Moving a wall extends or shortens its two neighbours. Openings are filled in.' :
      'Each group moves independently in this OBJ. Neighbouring edges can separate.') + ' ' + help + ' Then ask “Verify my draft”.')
    if (!history && applied) return respond('Reset the current design offset before proposing another change.')
    const index = shape ? draft.findIndex(s=>s.label === (intent.part === 'wall' ? 'wall ' + intent.number : intent.part)) :
      intent.part === 'group' ? intent.number - 1 : -1
    const part = draft[index]
    if (!part || !designNormal(part)) return respond('I need a flat surface listed in this draft. ' + help)
    const total = (history?.current.offsets[index] ?? 0) + intent.mm
    if (history) {
      try { history.propose(index,total) }
      catch (error) { return respond(error instanceof Error ? error.message : 'Choose a smaller offset.') }
    }
    const label = shape ? part.label : 'group ' + (index + 1)
    const movement = shape ? (intent.mm > 0 ? ' outward' : ' inward') : ' along the group normal'
    const vertical = label === 'ceiling' || label === 'floor'
    const arrow = vertical ? ((label === 'ceiling') === (intent.mm > 0) ? ' ↑ up' : ' ↓ down') : ''
    const amount = shape ? Math.abs(intent.mm) : intent.mm
    return offer('Proposed change to ' + label + ' · ' + amount + ' mm' + movement + arrow +
      (shape ? ' (total ' + total + ' mm). Walls, floor and ceiling stay joined.' : '. Check adjoining edges for gaps.') +
      ' Review the offset and choose Preview to compare it with the scan.', 'Review offset', () => {
        group.selectedIndex = index
        applied = history?.current.offsets[index] ?? 0
        shift.value = String(total)
        draftControls()
        redraw()
      })
  }
  return {
    close, command, reviewContext,
    act(id:string) {
      const proposal = pending
      if (id !== proposal?.id) return false
      pending = undefined
      if (!panel.open || panel.hidden || !report || root !== host.current()?.root ||
          (draftPose && draftPose !== JSON.stringify(host.placeMatrix()))) return false
      proposal.apply()
      host.reveal()
      requestAnimationFrame(()=> (edit.isConnected ? edit : panel).scrollIntoView({block:'center'}))
      return true
    },
    select(visible: boolean) {
      const scan = visible ? host.current() : null
      if (root && (root !== scan?.root || (draftPose && draftPose !== JSON.stringify(host.placeMatrix())))) close()
      panel.hidden = !scan || scan.manifest.source === 'person-capture' ||
        !(scan.layerNodes.get('floor')?.size || scan.layerNodes.get('depth')?.size ||
          scan.layerNodes.get('mesh')?.size || scan.points.some(o => o.userData.source === 'registered depth' ||
            o.userData.type === 'slam_feature_points'))
    },
    frame(plan: boolean, camera: Camera) {
      if (!root) return
      if (!panel.open || root !== host.current()?.root) return close()
      if (!layer) return
      layer.group.visible = !plan && root.visible
      root.updateWorldMatrix(true, false)
      layer.group.matrix.copy(root.matrixWorld)
      layer.group.matrixWorldNeedsUpdate = true
      if (layer.ring.visible) {
        root.getWorldQuaternion(layer.ring.quaternion).invert().multiply(camera.quaternion)
      }
    },
  }
}
