import { Matrix4, BufferGeometry, Float32BufferAttribute, Group, Mesh, MeshBasicMaterial, Points, PointsMaterial, RingGeometry, Vector3, type Camera, type Object3D, type Scene } from 'three'
import type { FitReport, FitSample, FitStats, FitSurface } from '../shared/surface-fit.ts'
import { h, iconEl } from '../ui/fp/dom.ts'
import { fitSource, type FitScan } from './fit-source.ts'
import { designNormal, designSurfaces, draftObj, offsetDesign, DESIGN_BYTE_LIMIT } from './fit-design.ts'
import './fit-panel.css'

const colours = { within: '#56e5c0', deviation: '#ff796b', unsupported: '#c68bff' }
const mm = (m: number | null) => m === null ? '—' : Math.round(m * 1000).toLocaleString() + ' mm'

/** The overlay is a sibling of the world, never selectable, measurable or part of a saved scan. */
function overlay(report: FitReport, issuesOnly: boolean, direction: string, selected?: FitSurface) {
  const group = new Group()
  group.name = 'Surface check'
  group.matrixAutoUpdate = false
  for (const state of Object.keys(colours) as FitSample['state'][]) {
    if (state === 'within' && issuesOnly) continue
    const locations = report.samples.filter(s => s.state === state && (direction === 'both' || direction === s.direction))
    if (!locations.length) continue
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new Float32BufferAttribute(locations.flatMap(s => s.point), 3))
    const ok = state === 'within'
    const cloud = new Points(geometry, new PointsMaterial({
      color: colours[state], size: ok ? 2.5 : 5, sizeAttenuation: false, transparent: true,
      opacity: ok ? .65 : .95, depthWrite: false, depthTest: false,
    }))
    cloud.renderOrder = ok ? 20 : 21
    cloud.raycast = () => {}
    group.add(cloud)
  }
  if (selected && direction !== 'observation' && !issuesOnly) {
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new Float32BufferAttribute(selected.triangles.flat(2), 3))
    const wire = new Mesh(geometry, new MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: .85, wireframe: true, depthTest: false, depthWrite: false,
    }))
    wire.raycast = () => {}
    wire.renderOrder = 22
    group.add(wire)
  }
  const ring = new Mesh(new RingGeometry(.115, .133, 48), new MeshBasicMaterial({
    color: 0xffffff, transparent: true, depthTest: false, depthWrite: false,
  }))
  ring.raycast = () => {}
  ring.visible = false
  ring.renderOrder = 23
  group.add(ring)
  return {
    group, ring,
    dispose() {
      group.removeFromParent()
      for (const piece of group.children as (Points | typeof ring)[]) {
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
  const group = h(doc, 'select', 'ci-select', { 'aria-label': 'Design group' })
  const shift = h(doc, 'input', 'ci-input', {
    type: 'number', min: '-1000', max: '1000', step: '1', value: '0', 'aria-label': 'Offset in millimetres',
  })
  const preview = h(doc, 'button', 'ed-btn is-fill', { type: 'button' }, ['Preview'])
  const undo = h(doc, 'button', 'ed-btn is-line', { type: 'button' }, ['Reset'])
  const save = h(doc, 'button', 'ed-btn is-line', { type: 'button' }, ['Save OBJ'])
  const info = h(doc, 'div', 'ed-say', { role: 'status' })
  const edit = h(doc, 'div', 'fit-guide', {}, [
    h(doc, 'strong', '', {}, ['Adjust one design plane']),
    h(doc, 'div', 'fit-controls', {}, [
      h(doc, 'label', '', {}, ['Group', group]), h(doc, 'label', '', {}, ['Offset (mm)', shift]),
    ]), info, h(doc, 'div', 'fit-actions', {}, [preview, undo, save]),
  ])
  let original: FitSurface[] | undefined
  let applied = 0
  let draft: FitSurface[] | undefined
  let draftPose: string | undefined
  let request = 0
  function clearDesign() {
    request++
    draft = original = undefined
    applied = 0
    group.replaceChildren()
    shift.value = '0'
    draftPose = undefined
    file.value = ''
    basis.value = ''
    message.textContent = ''
    design.open = false
  }
  function draftControls() {
    const surface = original?.[group.selectedIndex]
    const axis = surface && designNormal(surface)
    const valid = shift.value !== '' && shift.validity.valid
    shift.disabled = !axis
    preview.disabled = !axis || !valid || shift.valueAsNumber === applied
    undo.disabled = !applied && shift.value === '0'
    save.disabled = !applied || shift.valueAsNumber !== applied || !axis
    if (!axis) info.textContent = 'Choose a flat group with consistent face directions.'
    else if (!valid) info.textContent = 'Enter whole millimetres from −1000 to 1000.'
    else info.textContent = 'Positive direction in scan XYZ · ' + axis.toArray().map(n => Number(n.toFixed(3))).join(', ') +
      '. Changing groups resets the preview. Edges can separate.'
  }
  function resetOffset() {
    const rerun = applied !== 0
    applied = 0
    shift.value = '0'
    draft = original
    draftControls()
    if (rerun) run()
    else redraw()
  }
  group.onchange = undo.onclick = resetOffset
  shift.oninput = draftControls
  preview.onclick = () => {
    if (!original || preview.disabled) return
    try {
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
      draft = original = designSurfaces(text, matrix)
      group.replaceChildren(...draft.map((_, i) => h(doc, 'option', '', { value: String(i + 1) }, [String(i + 1)])))
      draftControls()
      draftPose = pose ? JSON.stringify(pose) : undefined
      run()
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
    layer = overlay(report, issues.checked, direction.value, draft?.[group.selectedIndex])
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
        status.textContent = draft ? 'Design · ' + draft.length + (draft.length === 1 ? ' surface' : ' surfaces') + ' · ' + input.source +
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
          guide.append(h(doc, 'strong', '', {}, ['Check the ' + data.next.label]),
            h(doc, 'div', 'ed-say', {}, [data.next.guidance]), h(doc, 'div', 'fit-actions', {}, [focus, overview]))
        } else guide.textContent = 'All samples are within tolerance.'
        direction.options[2]!.textContent = draft ? 'Design' : 'Room planes'
        body.append(key, results, filters)
        if (draft) body.append(edit)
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
  return {
    close,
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
