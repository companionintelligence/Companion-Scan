import { workspace } from './plan-workspace.ts'
import { fieldPins } from './field-pins.ts'
import './floor-plan-review.css'
import { planHandoff } from './plan-handoff.ts'
import { apiCredentials, apiUrl } from '../shared/api-base.ts'
import {
  cornerRooms,
  sharedDoor,
  checkReviewPlan,
  MAX_PLAN_EDITS,
  hostOffset,
  hostWall,
  reviewPlan,
  sectionSupport,
  type ReviewPlan,
  type PlanEdit,
} from '../shared/floor-plan-review.ts'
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
    ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (n) =>
        n.toString(16).padStart(2, '0'),
      ).join('')
    : ''
  if (!current()) return
  const dialog = document.createElement('dialog')
  dialog.className = 'plan-review'
  dialog.setAttribute('aria-label', 'Check floor plan')
  dialog.innerHTML = workspace()
  const find = <T extends HTMLElement = HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!
  const canvas = find<HTMLCanvasElement>('canvas')
  const ctx = canvas.getContext('2d')!
  const select = find<HTMLSelectElement>('.pr-select'),
    wall = find<HTMLSelectElement>('.pr-wall')
  const x = find<HTMLInputElement>('.pr-x'),
    y = find<HTMLInputElement>('.pr-y'),
    offset = find<HTMLInputElement>('.pr-offset')
  const undo = find<HTMLButtonElement>('.pr-undo'),
    redo = find<HTMLButtonElement>('.pr-redo')
  const check = find<HTMLInputElement>('.pr-section input'),
    status = find('[role=status]')
  const files = Array.from(dialog.querySelectorAll<HTMLButtonElement>('[data-file]'))
  let plan = source,
    busy = false,
    downloaded = ''
  const edits: PlanEdit[] = [],
    future: PlanEdit[] = []
  const handoff = planHandoff({
    dialog,
    source,
    filename,
    revision,
    edits,
    commit,
    dirty,
    active: () => dialog.open && current(),
    saved: () => {
      downloaded = JSON.stringify(edits)
    },
    busy: (value) => {
      busy = value
      refresh()
    },
    setPlan: (next, commands) => {
      plan = next
      edits.splice(0, edits.length, ...commands)
      options()
      future.length = 0
      downloaded = JSON.stringify(edits)
      refresh()
    },
  })
  const pins = fieldPins(dialog, source, filename, revision, current, draw)
  const corners = source.rooms.flatMap(({ polygon }, room) => polygon.map((_, vertex) => ({ room, vertex })))
  const wallBase = corners.length
  const openingBase = wallBase + source.walls.length
  const num = (name: string) => find<HTMLInputElement>('.pr-' + name)
  const span = num('length'),
    shift = num('shift'),
    size = num('width')
  const model = find<HTMLCanvasElement>('.pr-model')
  const tool = (name: string) => find<HTMLButtonElement>('button.pr-' + name)
  let preview: ReturnType<typeof import('./plan-cutaway.ts').cutaway> | undefined
  let original = false,
    orbit = false,
    snap = true,
    pan = false,
    adding: 'door' | 'window' | null = null
  let zoom = 1,
    panX = 0,
    panY = 0,
    ratioM = 1
  const section = source.section
  find('.pr-section').hidden = !section
  if (section)
    find('.pr-section span').textContent =
      (section.source === 'mesh' ? 'Mesh cut · ' : 'Cloud slice · ') +
      section.height.toFixed(2) +
      ' m above floor'
  const position = ({ room, vertex }: (typeof corners)[number], p = plan) => p.rooms[room].polygon[vertex]
  const selected = () => corners[select.selectedIndex]
  const wallIndex = () => select.selectedIndex - wallBase
  const openingIndex = () => select.selectedIndex - openingBase
  const edge = () => plan.walls[wallIndex()]
  const opening = () => plan.openings?.[openingIndex()]
  const m = (n: number) => Math.round(n * 1000) / 1000
  const openingSize = (o: NonNullable<ReturnType<typeof opening>>) => ('width' in o ? o.width : o.widthM)
  const warning = find('.pr-warning')
  function options(pick = select.selectedIndex) {
    select.replaceChildren(
      ...corners.map(({ room, vertex }) => new Option('Room ' + (room + 1) + ' · Corner ' + (vertex + 1))),
      ...plan.walls.map((_, i) => new Option('Wall ' + (i + 1))),
      ...(plan.openings ?? []).map((o, i) => new Option(o.kind + ' ' + (i + 1))),
    )
    for (const [i, o] of Array.from(select.options).entries()) o.value = String(i)
    select.selectedIndex = Math.max(0, Math.min(pick, select.length - 1))
  }
  options()
  const more = find('.pr-more')
  more.append(find('.pr-handoff'))
  const pinPanel = dialog.querySelector('.pr-pins')
  if (pinPanel) more.append(pinPanel)
  const modeHint = find('.pr-mode-hint')
  let project = ([x, y]: Point): Point => [x, y],
    fromScreen = project
  let support: number[] = []
  let dragging: {
    id: number
    start: Point
    origin: Point
    pick: number
    kind: 'pan' | 'move'
    edit?: PlanEdit
    draft?: ReviewPlan
    error?: string
  } | null = null
  const labels: { x: number; y: number; index: number }[] = []
  function draw() {
    if (orbit) {
      preview?.draw()
      return
    }
    const w = canvas.clientWidth,
      h = canvas.clientHeight
    if (!w || !h) return
    const shown = original ? source : (dragging?.draft ?? plan)
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = w * ratio
    canvas.height = h * ratio
    ctx.scale(ratio, ratio)
    if (!dragging || dragging.kind === 'pan') {
      const points = [
        ...corners.map((c) => position(c, original ? source : plan)),
        ...(original ? source : plan).walls.flatMap((t) => [
          [t.x1, t.y1],
          [t.x2, t.y2],
        ]),
      ]
      const us = points.map((p) => p[0]),
        vs = points.map((p) => p[1])
      const u = Math.min(...us),
        v = Math.min(...vs),
        du = Math.max(...us) - u,
        dv = Math.max(...vs) - v
      ratioM = Math.max(0.01, Math.min((w - 90) / Math.max(0.05, du), (h - 105) / Math.max(0.05, dv)) * zoom)
      const a = (w - ratioM * du) / 2 - u * ratioM + panX,
        b = (h + ratioM * dv) / 2 + v * ratioM + panY
      project = ([x, y]) => [a + ratioM * x, b - ratioM * y]
      fromScreen = ([x, y]) => [(x - a) / ratioM, (b - y) / ratioM]
    }
    const step = 10 ** Math.ceil(Math.log10(10 / ratioM))
    const spacing = step * ratioM
    const [gx, gy] = project([0, 0])
    ctx.lineWidth = 1
    ctx.strokeStyle = '#e1e8e7'
    ctx.beginPath()
    for (let x = gx % spacing; x < w; x += spacing) {
      ctx.moveTo(Math.round(x) + 0.5, 0)
      ctx.lineTo(Math.round(x) + 0.5, h)
    }
    for (let y = gy % spacing; y < h; y += spacing) {
      ctx.moveTo(0, Math.round(y) + 0.5)
      ctx.lineTo(w, Math.round(y) + 0.5)
    }
    ctx.stroke()
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    labels.length = 0
    const captions: Point[] = []
    for (const [i, room] of shown.rooms.entries()) {
      const points = room.polygon.map(project)
      ctx.beginPath()
      for (const p of points) ctx.lineTo(...p)
      ctx.closePath()
      ctx.fillStyle = ['#efe7d7', '#d8e9e5', '#e1e8f0', '#f0e2d7'][i % 4]
      ctx.fill()
      ctx.strokeStyle = '#8b9795'
      ctx.lineWidth = 1.5
      ctx.stroke()
      const xx = points.map((p) => p[0]),
        yy = points.map((p) => p[1])
      const midX = (Math.min(...xx) + Math.max(...xx)) / 2,
        midY = (Math.min(...yy) + Math.max(...yy)) / 2
      if (
        Math.max(...xx) - Math.min(...xx) > 80 &&
        Math.max(...yy) - Math.min(...yy) > 64 &&
        ctx.isPointInPath(midX * ratio, midY * ratio)
      ) {
        captions.push([midX, midY])
        ctx.font = '600 13px system-ui'
        ctx.fillStyle = '#293e42'
        ctx.fillText('Room ' + (i + 1), midX, midY - 8)
        ctx.font = '12px system-ui'
        ctx.fillText(room.areaM2.toFixed(2) + ' m²', midX, midY + 10)
      }
    }
    if (section && check.checked) {
      ctx.fillStyle = '#267cc390'
      for (const p of section.points) {
        const [x, y] = project(p)
        ctx.fillRect(x - 1, y - 1, 2, 2)
      }
    }
    const line = (a: Point, b: Point, color: string, width: number) => {
      ctx.beginPath()
      ctx.moveTo(...a)
      ctx.lineTo(...b)
      ctx.lineWidth = width
      ctx.strokeStyle = color
      ctx.stroke()
    }
    for (const [i, t] of shown.walls.entries()) {
      const a = project([t.x1, t.y1]),
        b = project([t.x2, t.y2])
      const focus = !original && (i === wallIndex() || (!!opening() && i === wall.selectedIndex))
      const sparse = check.checked && support[i] < 0.5
      ctx.setLineDash(sparse ? [8, 5] : [])
      line(a, b, focus ? '#008276' : sparse ? '#a95125' : '#344346', focus ? 9 : 6)
      ctx.setLineDash([])
      if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 65 && !focus) continue
      let x = (a[0] + b[0]) / 2,
        y = (a[1] + b[1]) / 2
      if (Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1])) y += y < h / 2 ? -22 : 22
      else x += x < w / 2 ? -30 : 30
      x = Math.max(31, Math.min(w - 31, x))
      y = Math.max(14, Math.min(h - 14, y))
      const free = (u: number, v: number) =>
        u >= 29 &&
        u <= w - 29 &&
        v >= 13 &&
        v <= h - 13 &&
        !(u > w - 225 && v > h - 72) &&
        captions.every(([a, b]) => Math.abs(a - u) > 55 || Math.abs(b - v) > 33) &&
        labels.every((l) => Math.abs(l.x - u) > 57 || Math.abs(l.y - v) > 23)
      const horizontal = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1])
      const candidates: Point[] = horizontal
        ? [
            [x, y],
            [x, y - 39],
            [x, y + 39],
          ]
        : [
            [x, y],
            [x, y - 42],
            [x, y + 42],
          ]
      const chosen = candidates.find(([u, v]) => free(u, v))
      if (chosen) labels.push({ x: chosen[0], y: chosen[1], index: i })
      if (focus) {
        const tx = a[0] + (a[0] < w / 2 ? 23 : -23),
          ty = a[1] + (a[1] < h / 2 ? 19 : -20)
        if (free(tx, ty)) {
          ctx.font = 'bold 11px system-ui'
          ctx.fillStyle = '#00685f'
          ctx.fillText('Start', tx, ty)
        }
      }
    }
    for (const [i, o] of (shown.openings ?? []).entries()) {
      const a = project([o.x1, o.y1]),
        b = project([o.x2, o.y2])
      line(a, b, '#fff', 11)
      line(
        a,
        b,
        i === openingIndex() && !original ? '#dc7029' : o.kind === 'window' ? '#5889b3' : '#9e7244',
        7,
      )
      line(a, b, '#fff', o.kind === 'window' ? 2 : 4)
    }
    ctx.font = '600 12px system-ui'
    for (const { x, y, index } of labels) {
      const focus = index === wallIndex() && !original
      ctx.fillStyle = focus ? '#006d66' : '#ffffffee'
      ctx.beginPath()
      ctx.roundRect(x - 28, y - 11, 56, 22, 5)
      ctx.fill()
      ctx.fillStyle = focus ? '#fff' : '#24373e'
      ctx.fillText(shown.walls[index].lengthM.toFixed(2) + ' m', x, y)
    }
    if (!original)
      for (const [i, corner] of corners.entries()) {
        const active = i === select.selectedIndex
        const p = project(position(corner, shown))
        ctx.beginPath()
        ctx.arc(...p, active ? 10 : 5.5, 0, Math.PI * 2)
        ctx.fillStyle = active ? '#00786e' : '#fff'
        ctx.fill()
        ctx.lineWidth = 2
        ctx.strokeStyle = active ? '#fff' : '#334649'
        ctx.stroke()
        if (active) {
          ctx.fillStyle = '#fff'
          ctx.fillText(String(corner.vertex + 1), ...p)
        }
      }
    if (!dragging && !original) pins.draw(ctx, project)
  }
  function refresh() {
    if (select.length !== openingBase + (plan.openings?.length ?? 0)) options()
    const c = selected(),
      o = opening(),
      t = edge()
    support = sectionSupport(original ? source : plan)
    warning.hidden = !support.some((value) => value < 0.5) || !check.checked
    warning.textContent = 'Dashed walls have sparse scan coverage. Check the measurements.'
    find('.pr-position').hidden = !c
    find('.pr-edge').hidden = !t
    for (const el of dialog.querySelectorAll<HTMLElement>('.pr-attach')) el.hidden = !o
    tool('remove').hidden = !o
    tool('apply').textContent = c ? 'Move corner' : o ? 'Update opening' : 'Update wall'
    const hint = find('.pr-hint')
    if (c) {
      ;[x.valueAsNumber, y.valueAsNumber] = position(c)
      const linked = cornerRooms(plan, position(c))
      hint.textContent =
        linked.length > 1
          ? 'Shared corner. Rooms ' + linked.map((n) => n + 1).join(' and ') + ' will change together.'
          : 'Drag a corner, wall or opening. Tap a dimension to set an exact length.'
    } else if (o) {
      const adjacent = sharedDoor(plan, openingIndex())
      hint.textContent = adjacent.length
        ? 'Door between rooms ' + adjacent.map((n) => n + 1).join(' and ') + '. Measure from Start.'
        : 'Drag along the wall or enter a distance from Start.' +
          ('estimate' in o ? ' Height unknown, omitted from IFC.' : '')
      wall.replaceChildren(
        ...plan.walls.map(
          (t, i) => new Option('Wall ' + (i + 1) + ' · ' + t.lengthM.toFixed(2) + ' m', String(i)),
        ),
      )
      const host = hostWall(o)
      wall.selectedIndex = host !== undefined && plan.walls[host] ? host : 0
      offset.valueAsNumber = Math.max(0, m(hostOffset(plan.walls[wall.selectedIndex], o)))
      size.valueAsNumber = openingSize(o)
    } else if (t) {
      hint.textContent =
        'Drag to shift the wall. Length moves the far end. Positive shift goes left when facing away from Start.'
      span.valueAsNumber = t.lengthM
      shift.valueAsNumber = 0
    }
    if (orbit) hint.textContent = 'Orbit the model or change dimensions here. Return to 2D for drag controls.'
    handoff(plan, busy)
    pins.refresh(edits.length > 0, busy)
    undo.disabled = !edits.length || busy || original
    redo.disabled = !future.length || busy || original
    for (const btn of files)
      btn.disabled = busy || original || (btn.dataset.file !== 'json' && (!edits.length || !revision))
    for (const el of dialog.querySelectorAll<HTMLButtonElement>('.pr-controls button'))
      el.disabled = busy || original
    for (const name of ['edit', 'pan', 'door', 'window', 'snap'])
      tool(name).disabled = busy || orbit || original
    for (const [key, value] of Object.entries({
      edit: !adding && !pan,
      pan,
      snap,
      door: adding === 'door',
      window: adding === 'window',
      plan: !orbit,
      cube: orbit,
      compare: original,
    }))
      tool(key).setAttribute('aria-pressed', String(value))
    find('.pr-inspector').inert = original
    modeHint.textContent = original
      ? 'Original scan · Select Original to return'
      : orbit
        ? 'Drag to orbit · Illustrative heights where unknown'
        : adding
          ? 'Tap the wall to add a ' + adding
          : pan
            ? 'Drag to pan'
            : ''
    canvas.style.cursor = pan ? 'grab' : adding ? 'crosshair' : 'default'
    const summary = original ? source : plan
    find('.pr-dim').textContent = [
      summary.areaM2 != null ? summary.areaM2.toFixed(2) + ' m²' : '',
      summary.perimeterM != null ? summary.perimeterM.toFixed(2) + ' m perimeter' : '',
      original ? 'Original' : edits.length + (edits.length === 1 ? ' edit' : ' edits'),
    ]
      .filter(Boolean)
      .join(' · ')
    status.textContent = revision ? '' : 'Use HTTPS for CAD and BIM downloads.'
    find('output').hidden = orbit
    if (orbit) preview?.update(original ? source : plan)
    draw()
  }
  function commit(edit: PlanEdit, replay = false) {
    if (busy || original) return
    try {
      if (edits.length >= MAX_PLAN_EDITS)
        throw Error('This draft has reached the export limit. Undo a change to keep editing.')
      plan = reviewPlan(plan, [edit])
      edits.push(edit)
      if (replay) future.pop()
      else future.length = 0
      if (edit.kind === 'insert') {
        options(openingBase + plan.openings!.length - 1)
        adding = null
        find('.pr-inspector').scrollTop = 0
      }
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
  tool('apply').onclick = () => {
    const c = selected()
    if (c) commit({ kind: 'corner', ...c, x: x.valueAsNumber, y: y.valueAsNumber })
    else if (edge())
      commit({ kind: 'wall', wall: wallIndex(), shift: shift.valueAsNumber, length: span.valueAsNumber })
    else
      commit({
        kind: 'opening',
        index: openingIndex(),
        wall: wall.selectedIndex,
        offset: offset.valueAsNumber,
        width: size.valueAsNumber,
      })
  }
  tool('remove').onclick = () => commit({ kind: 'remove', index: openingIndex() })
  select.onchange = refresh
  wall.onchange = draw
  check.onchange = refresh
  function changeTool(kind: 'door' | 'window' | 'edit' | 'pan') {
    pan = kind === 'pan'
    adding = kind === 'door' || kind === 'window' ? kind : null
    refresh()
  }
  for (const kind of ['edit', 'pan', 'door', 'window'] as const) tool(kind).onclick = () => changeTool(kind)
  tool('snap').onclick = () => {
    snap = !snap
    refresh()
  }
  tool('compare').onclick = () => {
    original = !original
    adding = null
    pan = false
    refresh()
  }
  tool('plan').onclick = () => {
    orbit = false
    canvas.hidden = false
    model.hidden = true
    refresh()
  }
  tool('cube').onclick = async () => {
    tool('cube').disabled = true
    try {
      const { cutaway } = await import('./plan-cutaway.ts')
      if (!dialog.open || !current()) return
      preview ??= cutaway(model)
      orbit = true
      adding = null
      pan = false
      canvas.hidden = true
      model.hidden = false
      refresh()
    } catch {
      tool('plan').click()
      status.textContent = '3D preview needs WebGL. Your edits are still in the plan.'
    } finally {
      tool('cube').disabled = false
    }
  }
  function scaleBy(factor: number) {
    if (dragging) return
    if (orbit) {
      preview?.zoom(factor)
      return
    }
    const previous = zoom
    zoom = factor ? Math.max(0.45, Math.min(8, zoom * factor)) : 1
    panX = factor ? (panX * zoom) / previous : 0
    panY = factor ? (panY * zoom) / previous : 0
    find('output').textContent = Math.round(zoom * 100) + '%'
    draw()
  }
  tool('minus').onclick = () => scaleBy(0.8)
  tool('plus').onclick = () => scaleBy(1.25)
  tool('fit').onclick = () => scaleBy(0)
  canvas.onwheel = (e) => {
    e.preventDefault()
    scaleBy(e.deltaY > 0 ? 0.9 : 1 / 0.9)
  }
  type Segment = { x1: number; y1: number; x2: number; y2: number }
  function nearSegment([x, y]: Point, s: Segment) {
    const dx = s.x2 - s.x1,
      dy = s.y2 - s.y1
    const k = Math.min(1, Math.max(0, ((x - s.x1) * dx + (y - s.y1) * dy) / (dx * dx + dy * dy)))
    return {
      distance: Math.hypot(x - s.x1 - k * dx, y - s.y1 - k * dy) * ratioM,
      along: k * Math.hypot(dx, dy),
    }
  }
  const pointer = (e: PointerEvent): Point => [e.offsetX, e.offsetY]
  canvas.onpointerdown = (e) => {
    if (busy || original || dragging || e.button !== 0) return
    const p = pointer(e),
      point = fromScreen(p)
    let index = -1,
      best = 19
    const hit = (n: number, d: number) => {
      if (d < best) {
        best = d
        index = n
      }
    }
    if (!pan && !adding) {
      const label = labels.find((l) => Math.abs(l.x - p[0]) < 27 && Math.abs(l.y - p[1]) < 12)
      if (label) {
        select.selectedIndex = wallBase + label.index
        refresh()
        span.focus()
        span.select()
        return
      }
      corners.forEach((c, i) => {
        const q = project(position(c))
        hit(i, Math.hypot(p[0] - q[0], p[1] - q[1]))
      })
      if (index < 0) plan.openings?.forEach((o, i) => hit(openingBase + i, nearSegment(point, o).distance))
    }
    if (index < 0 && !pan) plan.walls.forEach((s, i) => hit(wallBase + i, nearSegment(point, s).distance))
    if (adding) {
      if (index < 0) {
        modeHint.textContent = 'Choose a wall for the ' + adding
        return
      }
      const target = index - wallBase,
        t = plan.walls[target],
        width = adding === 'door' ? 0.9 : 1.2
      const start = Math.max(0, Math.min(t.lengthM - width, nearSegment(point, t).along - width / 2))
      commit({ kind: 'insert', feature: adding, wall: target, width, offset: m(start) })
      return
    }
    if (index >= 0) {
      select.selectedIndex = index
      find('.pr-inspector').scrollTop = 0
    }
    dragging = {
      id: e.pointerId,
      start: p,
      origin: [panX, panY],
      pick: index,
      kind: index < 0 ? 'pan' : 'move',
    }
    canvas.setPointerCapture(e.pointerId)
    refresh()
  }
  canvas.onpointermove = (e) => {
    const d = dragging
    if (busy || !d || d.id !== e.pointerId) return
    const p = pointer(e),
      dx = p[0] - d.start[0],
      dy = p[1] - d.start[1]
    if (d.kind === 'pan') {
      panX = d.origin[0] + dx
      panY = d.origin[1] + dy
      draw()
      return
    }
    if (!d.edit && Math.hypot(dx, dy) < 3) return
    const step = (n: number) => (snap ? Math.round(n * 100) / 100 : m(n))
    const c = selected(),
      t = edge(),
      o = opening()
    if (c) {
      const start = position(c)
      let u = start[0] + dx / ratioM,
        v = start[1] - dy / ratioM
      if (snap) {
        const poly = plan.rooms[c.room].polygon
        for (const j of [-1, 1]) {
          const q = poly[(c.vertex + j + poly.length) % poly.length]
          if (Math.abs(u - q[0]) * ratioM < 8) u = q[0]
          if (Math.abs(v - q[1]) * ratioM < 8) v = q[1]
        }
      }
      d.edit = { kind: 'corner', ...c, x: step(u), y: step(v) }
      x.valueAsNumber = d.edit.x
      y.valueAsNumber = d.edit.y
    } else if (t) {
      const delta =
        (-(t.y2 - t.y1) * dx - (t.x2 - t.x1) * dy) / (ratioM * Math.hypot(t.x2 - t.x1, t.y2 - t.y1))
      d.edit = { kind: 'wall', wall: wallIndex(), shift: step(delta), length: t.lengthM }
      shift.valueAsNumber = d.edit.shift
    } else if (o) {
      const i = wall.selectedIndex,
        s = plan.walls[i]
      const delta =
        ((s.x2 - s.x1) * dx - (s.y2 - s.y1) * dy) / (ratioM * Math.hypot(s.x2 - s.x1, s.y2 - s.y1))
      const start = Math.max(
        0,
        Math.min(Math.hypot(s.x2 - s.x1, s.y2 - s.y1) - openingSize(o), step(hostOffset(s, o) + delta)),
      )
      d.edit = { kind: 'opening', index: openingIndex(), wall: i, offset: start }
      offset.valueAsNumber = m(start)
    }
    if (!d.edit) return
    try {
      d.draft = reviewPlan(plan, [d.edit])
      d.error = undefined
    } catch (error) {
      d.draft = undefined
      d.error = (error as Error).message
    }
    status.textContent = d.error ?? ''
    modeHint.textContent = d.error ?? d.draft?.areaM2?.toFixed(2) + ' m²'
    draw()
  }
  canvas.onpointerup = (e) => {
    const d = dragging
    if (!d || d.id !== e.pointerId) return
    dragging = null
    if (d.edit && d.draft && !d.error && d.pick === select.selectedIndex) commit(d.edit)
    else {
      refresh()
      status.textContent = d.error ?? ''
    }
  }
  canvas.onlostpointercapture = canvas.onpointercancel = () => {
    if (dragging) {
      dragging = null
      refresh()
    }
  }
  dialog.onkeydown = (e) => {
    if ((e.target as HTMLElement).matches('input,textarea,select')) return
    if (e.key === 'Escape' && (adding || pan || original || dragging)) {
      e.preventDefault()
      dragging = null
      original = false
      changeTool('edit')
    }
    if ((e.ctrlKey || e.metaKey) && ['z', 'y'].includes(e.key.toLowerCase())) {
      e.preventDefault()
      if (!dragging) (e.shiftKey || e.key.toLowerCase() === 'y' ? redo : undo).click()
    }
  }

  function dirty() {
    return edits.length > 0 && downloaded !== JSON.stringify(edits)
  }
  const before = (event: BeforeUnloadEvent) => {
    if (dirty()) event.preventDefault()
  }
  window.addEventListener('beforeunload', before)
  let frame = 0
  const resize = new ResizeObserver(() => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(draw)
  })
  dialog.onclose = () => {
    window.removeEventListener('beforeunload', before)
    resize.disconnect()
    preview?.dispose()
    cancelAnimationFrame(frame)
    dialog.remove()
  }
  const close = () => {
    if (!dirty() || confirm('Discard corrections that have not been downloaded?')) dialog.close()
  }
  dialog.oncancel = (e) => {
    e.preventDefault()
    close()
  }
  find('.pr-close').onclick = close
  for (const button of files)
    button.onclick = async () => {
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
          const response = await fetch(
            apiUrl('/scans/' + encodeURIComponent(filename) + '/floor-plan-review'),
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ format, revision, edits }),
              credentials: apiCredentials(),
              redirect: 'error',
            },
          )
          answered = response.status
          if (!response.ok) throw Error((await response.json()).error || 'Could not build the download.')
          blob = await response.blob()
        }
        if (!current() || !dialog.open) return
        const saved = await saveFile(
          document,
          filename.replace(/\.glb$/, '') + (edits.length ? '.reviewed.' : '.floor-plan.') + format,
          blob,
        )
        // A phone app's share sheet says itself what became of the file.
        if (saved !== 'saving') message = ''
        if (saved === 'left') return
        if (format === 'ifc' && plan.openings?.some((o) => !('topZ' in o))) {
          message =
            (saved === 'saving' ? 'IFC downloaded. ' : '') +
            'Estimated openings without heights were omitted. Export SVG to include them.'
        } else downloaded = JSON.stringify(edits)
      } catch (error) {
        message = blob ? DOWNLOAD_COPY.notShared : await failureText(answered, (error as Error).message)
      } finally {
        busy = false
        refresh()
        status.textContent = message
      }
    }
  document.body.append(dialog)
  dialog.showModal()
  resize.observe(canvas)
  resize.observe(model)
  refresh()
}
