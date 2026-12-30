import { fieldPins } from './field-pins.ts'
import './floor-plan-review.css'
import { planHandoff } from './plan-handoff.ts'
import { apiCredentials, apiUrl } from '../shared/api-base.ts'
import { cornerRooms, sharedDoor, checkReviewPlan, MAX_PLAN_EDITS, hostOffset, hostWall, reviewPlan, sectionSupport, type ReviewPlan, type PlanEdit } from '../shared/floor-plan-review.ts'
import { saveFile } from '../shared/save-file.ts'
import { failureText } from '../ui/fp/failure-text.ts'
import { DOWNLOAD_COPY } from '../ui/fp/share-copy.ts'

type Point = [number, number]

/** Edit a copy. Holding an immutable source also makes undo, redo and server exports identical. */
export async function reviewFloorPlan(file: Response, filename: string, current: () => boolean) {
  if (!file.ok) throw Error('Could not load the plan. Generate it again.')
  const bytes = await file.arrayBuffer()
  const source: ReviewPlan = JSON.parse(new TextDecoder().decode(bytes))
  checkReviewPlan(source)
  const revision = crypto.subtle
    ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2, '0')).join('') : ''
  if (!current()) return
  const dialog = document.createElement('dialog')
  dialog.className = 'plan-review'
  dialog.setAttribute('aria-label', 'Check floor plan')
  dialog.innerHTML = `
    <header>
      <div><h2>Check floor plan</h2><p class="pr-dim"></p></div>
      <button class="pr-close">Close</button>
    </header>
    <div class="pr-layout">
      <canvas aria-label="Plan with draggable corners. Use the controls to edit by number."></canvas>
      <div class="pr-controls">
        <label class="pr-section"><input type="checkbox" checked><span></span></label>
        <span class="pr-warning" hidden></span>
        <p class="pr-hint">Drag a corner or set its position below. Nearby wall ends move with it.</p>
        <label>Selection<select class="pr-select"></select></label>
        <div class="pr-row pr-position">
          <label>X (m)<input type="number" step=".01" class="pr-x"></label>
          <label>Y (m)<input type="number" step=".01" class="pr-y"></label>
        </div>
        <label class="pr-attach">Host wall<select class="pr-wall"></select></label>
        <label class="pr-attach">Start from wall end (m)<input type="number" step=".01" min="0" class="pr-offset"></label>
        <button class="pr-apply">Move corner</button>
        <div class="pr-row"><button class="pr-undo">Undo</button><button class="pr-redo">Redo</button></div>
        <div role="status" aria-live="polite"></div>
      </div>
    </div>
    <footer>
      <span>Download a copy. Your scan stays unchanged.</span>
      <button data-file="json">JSON</button><button data-file="svg">SVG</button>
      <button data-file="dxf">DXF</button><button data-file="ifc">IFC4</button>
    </footer>`
  const find = <T extends HTMLElement = HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!
  const canvas = find<HTMLCanvasElement>('canvas')
  const ctx = canvas.getContext('2d')!
  const select = find<HTMLSelectElement>('.pr-select'), wall = find<HTMLSelectElement>('.pr-wall')
  const x = find<HTMLInputElement>('.pr-x'), y = find<HTMLInputElement>('.pr-y'), offset = find<HTMLInputElement>('.pr-offset')
  const undo = find<HTMLButtonElement>('.pr-undo'), redo = find<HTMLButtonElement>('.pr-redo')
  const check = find<HTMLInputElement>('.pr-section input'), status = find('[role=status]')
  const files = Array.from(dialog.querySelectorAll<HTMLButtonElement>('[data-file]'))
  let plan = source, busy = false, downloaded = ''
  const edits: PlanEdit[] = [], future: PlanEdit[] = []
  const handoff = planHandoff({
    dialog, source, filename, revision, edits, commit, dirty, active: () => dialog.open && current(),
    saved: () => { downloaded = JSON.stringify(edits) },
    busy: value => { busy = value; refresh() },
    setPlan: (next, commands) => {
      plan = next
      edits.splice(0, edits.length, ...commands)
      future.length = 0
      downloaded = JSON.stringify(edits)
      refresh()
    },
  })
  const pins = fieldPins(dialog, source, filename, revision, current, draw)
  const corners = source.rooms.flatMap(({polygon}, room) => polygon.map((_, vertex) => ({room, vertex})))
  for (const [i, {room, vertex}] of corners.entries()) {
    select.add(new Option('Room ' + (room + 1) + ' · Corner ' + (vertex + 1), String(i)))
  }
  for (const [i, opening] of (source.openings ?? []).entries()) {
    select.add(new Option(opening.kind + ' ' + (i + 1), String(corners.length + i)))
  }
  const selected = () => corners[select.selectedIndex]
  const openingIndex = () => select.selectedIndex - corners.length
  let dragging: { id: number; preview: Point; moved: boolean } | null = null
  let project = ([u,v]: Point): Point => [u,v]
  let fromScreen = project
  const warning = find('.pr-warning')
  let support: number[] = []
  const section = source.section
  find('.pr-section').hidden = !section
  if (section) find('.pr-section span').textContent = (section.source === 'mesh' ? 'Mesh cut · ' : 'Cloud slice · ') + section.height.toFixed(2) + ' m above floor'
  const position = ({room, vertex}: typeof corners[number]) => plan.rooms[room].polygon[vertex]

  function draw() {
    const w = canvas.clientWidth, h = canvas.clientHeight
    if (!w || !h) return
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = w * ratio
    canvas.height = h * ratio
    ctx.scale(ratio, ratio)
    if (!dragging) {
      const points = [...corners.map(position), ...plan.walls.flatMap(t => [[t.x1, t.y1], [t.x2, t.y2]])]
      const us = points.map(p => p[0]), vs = points.map(p => p[1])
      const u = Math.min(...us), v = Math.min(...vs)
      const du = Math.max(...us)-u, dv = Math.max(...vs)-v
      const scale = Math.min((w - 60) / du, (h - 60) / dv)
      const a = (w - scale * du) / 2 - u * scale, b = (h + scale * dv) / 2 + v * scale
      project = ([u,v]) => [a + scale * u, b - scale * v]
      fromScreen = ([x,y]) => [(x - a) / scale, (b - y) / scale]
    }
    for (const room of plan.rooms) {
      ctx.beginPath()
      for (const p of room.polygon) ctx.lineTo(...project(p))
      ctx.closePath()
      ctx.fillStyle = '#0c3640'
      ctx.fill()
      ctx.strokeStyle = '#75d9bf'
      ctx.lineWidth = 1.5
      ctx.stroke()
    }
    if (section && check.checked) {
      ctx.fillStyle = '#64baf4b3'
      for (const p of section.points) {
        const [x, y] = project(p)
        ctx.fillRect(x - 1, y - 1, 2, 2)
      }
    }
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = '600 12px system-ui'
    const labels: Array<{ x: number; y: number; name: string }> = []
    for (const [i, t] of plan.walls.entries()) {
      const a = project([t.x1, t.y1]), b = project([t.x2, t.y2])
      const focused = !selected() && i === wall.selectedIndex
      ctx.beginPath()
      ctx.moveTo(...a)
      ctx.lineTo(...b)
      const sparse = check.checked && support[i] < .5
      ctx.setLineDash(sparse ? [7, 6] : [])
      ctx.strokeStyle = focused ? '#ffe0a5' : sparse ? '#ffac83' : '#a2e9dc'
      ctx.lineWidth = focused ? 5 : 2
      ctx.stroke()
      ctx.setLineDash([])
      if (focused) {
        ctx.fillStyle = '#ffe0a5'
        ctx.fillText('Start', a[0], a[1] < h/2 ? a[1]-16 : a[1]+16)
      }
      if (Math.hypot(a[0]-b[0], a[1]-b[1]) < 87 && !focused) continue
      let x = (a[0]+b[0])/2, y = (a[1]+b[1])/2
      if (plan.openings?.some(o => hostWall(o) === i)) {
        if (Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1])) y += y < h/2 ? 21 : -21
        else x += x < w/2 ? 40 : -40
      }
      if (focused || labels.every(l => Math.abs(l.x - x) > 60 || Math.abs(l.y - y) > 23)) {
        labels.push({x, y, name: selected() ? t.lengthM.toFixed(2) + ' m' : 'Wall ' + (i + 1)})
      }
    }
    for (const [i,o] of (plan.openings ?? []).entries()) {
      ctx.beginPath()
      ctx.moveTo(...project([o.x1, o.y1]))
      ctx.lineTo(...project([o.x2, o.y2]))
      ctx.lineWidth = 8
      ctx.strokeStyle = i === openingIndex() ? '#ffffff' : '#ffbd67'
      ctx.stroke()
    }
    for (const { x, y, name } of labels) {
      ctx.fillStyle = '#051d28'
      ctx.fillRect(x-29, y-10, 58, 20)
      ctx.fillStyle = '#effffe'
      ctx.fillText(name, x, y)
    }
    for (const [i,corner] of corners.entries()) {
      const active = i === select.selectedIndex
      const p = project(active && dragging ? dragging.preview : position(corner))
      ctx.beginPath()
      ctx.arc(...p, active ? 11 : 7, 0, Math.PI * 2)
      ctx.fillStyle = active ? '#fff3ca' : '#0b3742'
      ctx.fill()
      ctx.lineWidth = 2
      ctx.strokeStyle = active ? '#ffa950' : '#a2e9dc'
      ctx.stroke()
      if (active) {
        ctx.fillStyle = '#03212b'
        ctx.fillText(String(corner.vertex + 1), ...p)
      }
    }
    if (!dragging) pins.draw(ctx, project)
  }

  function refresh() {
    const c = selected()
    support = sectionSupport(plan)
    const gaps = support.filter(value => value < .5).length
    warning.hidden = !gaps || !check.checked
    warning.textContent = 'Check dashed walls. Less than half their length has nearby section points. Look for openings or missing data.'
    find('.pr-position').hidden = !c
    for (const el of dialog.querySelectorAll<HTMLElement>('.pr-attach')) el.hidden = !!c
    find('.pr-apply').textContent = c ? 'Move corner' : 'Move opening'
    find('.pr-hint').textContent = c
      ? 'Drag a corner or edit its coordinates. Nearby wall ends move together.'
      : 'Choose a wall and set the distance from Start. Width stays fixed.'
    if (c) {
      ;[x.valueAsNumber, y.valueAsNumber] = position(c)
      const linked = cornerRooms(plan,position(c))
      if (linked.length > 1) find('.pr-hint').textContent =
        'Shared corner. Rooms '+linked.map(n => n+1).join(' and ')+' will change together.'
    } else {
      const adjacent = sharedDoor(plan,openingIndex())
      if (adjacent.length) find('.pr-hint').textContent =
        'Door between rooms '+adjacent.map(n => n+1).join(' and ')+'. Measure from Start.'
      wall.replaceChildren(...plan.walls.map((t,i) => new Option('Wall ' + (i+1) + ' · ' + t.lengthM.toFixed(2) + ' m',String(i))))
      const o = plan.openings![openingIndex()]
      const host = hostWall(o)
      wall.selectedIndex = host !== undefined && plan.walls[host] ? host : 0
      offset.valueAsNumber = Math.max(0, Number(hostOffset(plan.walls[wall.selectedIndex], o).toFixed(3)))
    }
    handoff(plan, busy)
    pins.refresh(edits.length > 0, busy)
    find<HTMLButtonElement>('.pr-apply').disabled = busy
    undo.disabled = !edits.length || busy
    redo.disabled = !future.length || busy
    for (const button of files) button.disabled = !edits.length || busy || (!revision && button.dataset.file !== 'json')
    find('.pr-dim').textContent = plan.areaM2?.toFixed(2) + ' m² · ' + plan.perimeterM?.toFixed(2) + ' m perimeter · ' + edits.length + (edits.length === 1 ? ' edit' : ' edits')
    status.textContent = revision ? '' : 'Use HTTPS for CAD and BIM downloads.'
    draw()
  }
  function commit(edit: PlanEdit, replay = false) {
    if (busy) return
    try {
      if (edits.length >= MAX_PLAN_EDITS) throw Error('This draft has reached the export limit. Undo a change to keep editing.')
      plan = reviewPlan(plan, [edit])
      edits.push(edit)
      if (replay) future.pop()
      else future.length = 0
      refresh()
    } catch (e) {
      draw()
      status.textContent = (e as Error).message
    }
  }
  undo.onclick = () => {
    future.push(edits.pop()!)
    plan = reviewPlan(source, edits)
    refresh()
  }
  redo.onclick = () => commit(future.at(-1)!, true)
  find('.pr-apply').onclick = () => {
    const c = selected()
    if (c) commit({ kind: 'corner', ...c, x: x.valueAsNumber, y: y.valueAsNumber })
    else commit({ kind: 'opening', index: openingIndex(), wall: wall.selectedIndex, offset: offset.valueAsNumber })
  }
  select.onchange = refresh
  wall.onchange = draw
  check.onchange = refresh
  canvas.onpointerdown = e => {
    if (busy || dragging) return
    let best = 22, found = -1
    for (const [i,c] of corners.entries()) {
      const [u,v] = project(position(c))
      const dist = Math.hypot(e.offsetX-u, e.offsetY-v)
      if (dist < best) { best = dist; found = i }
    }
    if (found < 0) return
    select.selectedIndex = found
    canvas.setPointerCapture(e.pointerId)
    dragging = {id: e.pointerId, preview: position(selected()), moved: false}
    refresh()
  }
  canvas.onpointermove = e => {
    if (busy || dragging?.id !== e.pointerId) return
    const [u,v] = fromScreen([e.offsetX, e.offsetY])
    dragging.preview = [Math.round(u*100)/100, Math.round(v*100)/100]
    dragging.moved = true
    x.valueAsNumber = dragging.preview[0]
    y.valueAsNumber = dragging.preview[1]
    draw()
  }
  canvas.onpointerup = e => {
    if (dragging?.id !== e.pointerId) return
    const { preview, moved } = dragging
    dragging = null
    if (moved) commit({kind: 'corner', ...selected(), x: preview[0], y: preview[1]})
  }
  canvas.onlostpointercapture = () => { if (dragging) { dragging = null; refresh() } }

  function dirty() { return edits.length > 0 && downloaded !== JSON.stringify(edits) }
  const before = (event: BeforeUnloadEvent) => { if (dirty()) event.preventDefault() }
  window.addEventListener('beforeunload', before)
  let frame = 0
  const resize = new ResizeObserver(() => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(draw)
  })
  dialog.onclose = () => {
    window.removeEventListener('beforeunload', before)
    resize.disconnect()
    cancelAnimationFrame(frame)
    dialog.remove()
  }
  const close = () => { if (!dirty() || confirm('Discard corrections that have not been downloaded?')) dialog.close() }
  dialog.oncancel = e => { e.preventDefault(); close() }
  find('.pr-close').onclick = close
  for (const button of files) button.onclick = async () => {
    busy = true
    refresh()
    status.textContent = 'Preparing download…'
    let message = 'Download ready.'
    const format = button.dataset.file!
    let blob: Blob | undefined
    /** The server's answer, 0 for none. */
    let answered = 0
    try {
      if (format === 'json') blob = new Blob([JSON.stringify(plan)], { type: 'application/json' })
      else {
        const response = await fetch(apiUrl('/scans/' + encodeURIComponent(filename) + '/floor-plan-review'), {
          method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ format, revision, edits }),
          credentials: apiCredentials(), redirect: 'error',
        })
        answered = response.status
        if (!response.ok) throw Error((await response.json()).error || 'Could not build the download.')
        blob = await response.blob()
      }
      if (!current() || !dialog.open) return
      const saved = await saveFile(document, filename.replace(/\.glb$/, '') + '.reviewed.' + format, blob)
      // A phone app's share sheet says itself what became of the file.
      if (saved !== 'saving') message = ''
      if (saved === 'left') return
      if (format === 'ifc' && plan.openings?.some(o => !('topZ' in o))) {
        message = (saved === 'saving' ? 'IFC downloaded. ' : '') + 'Estimated openings without heights were omitted. Export SVG to include them.'
      } else downloaded = JSON.stringify(edits)
    } catch (error) {
      message = blob ? DOWNLOAD_COPY.notShared
        : await failureText(answered, (error as Error).message)
    } finally {
      busy = false
      refresh()
      status.textContent = message
    }
  }
  document.body.append(dialog)
  dialog.showModal()
  resize.observe(canvas)
  refresh()
}
