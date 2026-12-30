import { wallPoint, wallProfile, wallSource } from '../shared/field-position.ts'
import { wallElevation } from '../shared/wall-elevation.ts'
import type { WallPin } from '../shared/field-work.ts'
import type { ReviewPlan } from '../shared/floor-plan-review.ts'
import {
  bindObservationScope,
  observationScope,
  privateRequest,
  type ObservationScope,
} from '../ui/fp/observation-store.ts'

interface Capture {
  id: string
  updatedAt: number
  title: string
  capturedAt: number
}
type Point = [number, number]

/** The pin overlay is a private annotation on a specific original plan. It is
 * omitted from all exports, handoffs and draft geometry. */
export function fieldPins(
  dialog: HTMLDialogElement,
  original: ReviewPlan,
  filename: string,
  revision: string,
  current: () => boolean,
  draw: () => void,
) {
  const panel = document.createElement('details')
  panel.className = 'pr-pins'
  panel.innerHTML = `
    <summary>Pin field evidence</summary>
    <p>Choose a synced Quick capture. Tap a point on the original wall or enter distances. Only you see this pin.</p>
    <button type="button" class="pin-load">Load my captures</button>
    <div class="pin-editor" hidden>
      <div>
        <label>Saved capture<select class="pin-capture"></select></label>
        <label>Original wall<select class="pin-wall"></select></label>
        <div class="pr-row">
          <label>From start (m)<input type="number" min="0" step=".001" class="pin-along"></label>
          <label>Above base (m)<input type="number" min="0" step=".001" class="pin-up"></label>
        </div>
        <p class="pin-coords"></p>
        <div class="pr-row"><button type="button" class="pin-save">Save pin</button><button type="button" class="pin-remove">Remove pin</button></div>
      </div>
      <div>
        <div class="pin-wall-view"></div>
        <p>Start is the left edge. This manual point does not verify the camera pose.</p>
        <button class="pin-preview" type="button">View evidence</button>
        <div class="pin-source"></div>
      </div>
    </div>
    <p class="pin-status" role="status"></p>`
  dialog.querySelector('footer')!.before(panel)
  const get = <T extends HTMLElement = HTMLElement>(id: string) => panel.querySelector<T>('.pin-' + id)!
  const load = get<HTMLButtonElement>('load'),
    save = get<HTMLButtonElement>('save'),
    remove = get<HTMLButtonElement>('remove')
  const view = get<HTMLButtonElement>('preview'),
    capture = get<HTMLSelectElement>('capture'),
    wall = get<HTMLSelectElement>('wall')
  const offset = get<HTMLInputElement>('along'),
    up = get<HTMLInputElement>('up')
  const editor = get('editor'),
    state = get('status'),
    image = get('source'),
    coords = get('coords'),
    elevation = get('wall-view')
  let source = '',
    scope: ObservationScope | undefined,
    records: Capture[] = [],
    pins: WallPin[] = []
  let busy = false,
    changed = false,
    processing = false
  let unbind = () => {}
  const active = () => dialog.open && current() && !changed && !!scope?.current()
  const visible = () => panel.open && active() && !editor.hidden
  const selected = () => records[capture.selectedIndex]
  const existing = () => pins.find((p) => p.id === selected()?.id && p.updatedAt === selected()?.updatedAt)
  const next = (): WallPin => ({
    source,
    id: selected()?.id,
    updatedAt: selected()?.updatedAt,
    wall: wall.selectedIndex,
    along: offset.valueAsNumber,
    up: up.valueAsNumber,
  })
  function clear() {
    unbind()
    records = []
    pins = []
    scope = undefined
    editor.hidden = true
    image.replaceChildren()
    capture.replaceChildren()
    state.textContent = ''
    load.hidden = false
  }
  dialog.addEventListener('close', clear, { once: true })
  wall.replaceChildren(
    ...original.walls.map(
      (w, i) => new Option('Wall ' + (i + 1) + ' · ' + Math.hypot(w.x2 - w.x1, w.y2 - w.y1).toFixed(2) + ' m'),
    ),
  )
  function controls() {
    for (const el of [load, view, save, remove, capture, wall, offset, up])
      el.disabled = busy || processing || changed
    save.disabled ||= !selected() || !wallPoint(original, source, next())
    remove.hidden = !existing()
  }
  function preview() {
    if (!visible()) return
    const p = next(),
      xyz = wallPoint(original, source, p),
      profile = wallProfile(original, p.wall)
    coords.textContent = xyz
      ? 'Scan XYZ · ' + [xyz.x, xyz.y, xyz.z].map((v) => v.toFixed(3)).join(', ') + ' m'
      : 'Choose a point within the measured wall.'
    elevation.innerHTML = wallElevation(original, original, p.wall)?.svg ?? ''
    // The first wall rectangle follows the SVG background. Work in its actual
    // rendered coordinates so tap placement survives resizing and orientation.
    const svg = elevation.querySelector('svg')
    const rect = svg?.querySelectorAll('rect')[1]
    if (xyz && profile && rect && svg) {
      const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
      dot.setAttribute('cx', String(rect.x.baseVal.value + (rect.width.baseVal.value * p.along) / profile.length))
      dot.setAttribute('cy', String(rect.y.baseVal.value + rect.height.baseVal.value * (1 - p.up / profile.height)))
      dot.setAttribute('fill', '#ffc46d')
      dot.setAttribute('stroke', '#051d28')
      dot.setAttribute('stroke-width', '2')
      dot.setAttribute('r', '8')
      svg.append(dot)
    }
    controls()
    draw()
  }
  elevation.onclick = (e) => {
    if (!visible() || processing || busy) return
    const profile = wallProfile(original, wall.selectedIndex)
    const r = elevation.querySelectorAll('rect')[1]?.getBoundingClientRect()
    if (
      !profile ||
      !r ||
      !r.width ||
      !r.height ||
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    )
      return
    offset.value = (((e.clientX - r.left) * profile.length) / r.width).toFixed(3)
    up.value = (((r.bottom - e.clientY) * profile.height) / r.height).toFixed(3)
    state.textContent = 'Preview only. Choose Save pin to keep it.'
    preview()
  }
  function selectWall(pin?: WallPin) {
    const profile = wallProfile(original, wall.selectedIndex)
    offset.value = pin ? String(pin.along) : profile ? (profile.length / 2).toFixed(3) : ''
    up.value = pin ? String(pin.up) : profile ? (profile.height / 2).toFixed(3) : ''
    state.textContent = pin ? 'Saved point on this plan.' : 'Preview only. Choose Save pin to keep it.'
    preview()
  }
  function choose() {
    image.replaceChildren()
    const pin = existing()
    wall.selectedIndex = pin?.wall ?? 0
    selectWall(pin)
  }
  capture.onchange = choose
  wall.onchange = () => selectWall()
  up.oninput = offset.oninput = () => {
    state.textContent = 'Unsaved point.'
    preview()
  }
  async function run(fn: () => Promise<void>) {
    if (busy || processing || changed || !current()) return
    processing = true
    controls()
    state.textContent = 'Checking your account…'
    try {
      await fn()
    } catch {
      clear()
      state.textContent = 'Sign in to the Scan server and reload your saved captures.'
    } finally {
      processing = false
      controls()
      draw()
    }
  }
  load.onclick = () =>
    void run(async () => {
      clear()
      const access = await observationScope()
      source = await wallSource(filename, revision)
      if (!source || !access.owner || !access.current() || !dialog.open || !current()) throw Error()
      scope = access
      unbind = bindObservationScope(document, access, () => {
        clear()
        draw()
      })
      const [captures, locations] = await Promise.all([
        privateRequest(access, '', 'GET'),
        privateRequest(access, '/pins/list', 'POST', { source }),
      ])
      if (!captures.ok || !locations.ok) throw Error()
      const rows = await captures.json(),
        data = await locations.json()
      if (!active()) return
      records = rows.observations.filter((r: Capture) => /^[0-9a-f-]{36}$/.test(r.id) && typeof r.title === 'string')
      pins = data.pins.filter((p: WallPin) => !!wallPoint(original, source, p))
      if (!records.length) {
        state.textContent = 'Send a capture to this account first.'
        return
      }
      capture.replaceChildren(
        ...records.map(
          (r) =>
            new Option(
              (pins.some((p) => p.id === r.id) ? 'Pinned · ' : '') +
                r.title +
                ' · ' +
                new Date(r.capturedAt).toLocaleString(),
              r.id,
            ),
        ),
      )
      editor.hidden = false
      load.hidden = true
      choose()
    })
  view.onclick = () =>
    void run(async () => {
      const item = selected()
      if (!visible() || !scope || !item) return
      const result = await privateRequest(scope, '/' + item.id + '/preview', 'GET')
      if (!result.ok) throw Error()
      const { updatedAt, evidence } = await result.json()
      if (!visible() || updatedAt !== item.updatedAt) throw Error()
      image.replaceChildren()
      if (typeof evidence.photo === 'string' && evidence.photo.startsWith('data:image/jpeg;base64,')) {
        const photo = document.createElement('img')
        photo.alt = 'Marked evidence photo'
        photo.src = evidence.photo
        image.append(photo)
      }
      if (evidence.note) {
        const note = document.createElement('p')
        note.textContent = evidence.note
        image.append(note)
      }
      state.textContent = image.childElementCount
        ? 'Showing the saved evidence.'
        : 'No photo or note in this capture.'
    })
  function update(drop: boolean) {
    void run(async () => {
      const p = drop ? existing() : next()
      if (!visible() || !scope || !p || !wallPoint(original, source, p)) throw Error()
      const previous = existing()
      const res =
        previous && !drop
          ? await privateRequest(scope, '/pins/move', 'POST', { pin: p, previous })
          : await privateRequest(scope, drop ? '/pins/remove' : '/pins', 'POST', p)
      if (res.status === 409) {
        clear()
        state.textContent = 'Reload your captures. The pin changed or this capture already has pins on eight plans.'
        return
      }
      if (!res.ok || !(await res.json()).saved) throw Error()
      if (!active()) return
      pins = pins.filter((pin) => pin.id !== p.id)
      if (!drop) pins.push(p)
      const item = selected()
      capture.selectedOptions[0].textContent =
        (drop ? '' : 'Pinned · ') + item.title + ' · ' + new Date(item.capturedAt).toLocaleString()
      state.textContent = drop ? 'Pin removed.' : 'Pin saved on the original plan.'
    })
  }
  save.onclick = () => update(false)
  remove.onclick = () => update(true)
  panel.ontoggle = () => {
    if (!panel.open && !processing) clear()
    draw()
  }
  return {
    refresh(edited: boolean, blocked: boolean) {
      busy = blocked
      if (changed !== edited) {
        clear()
        changed = edited
      }
      panel.hidden = edited || !revision
      controls()
    },
    draw(ctx: CanvasRenderingContext2D, project: (point: Point) => Point) {
      if (!visible()) return
      const xyz = wallPoint(original, source, next())
      if (!xyz) return
      const w = original.walls[wall.selectedIndex]
      const [a, b] = project([w.x1, w.y1])
      const [x, y] = project([xyz.x, -xyz.z])
      ctx.save()
      ctx.strokeStyle = '#ffca7c'
      ctx.lineWidth = 3
      ctx.beginPath()
      ctx.moveTo(a, b)
      ctx.lineTo(x, y)
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(x, y, 8, 0, Math.PI * 2)
      ctx.fillStyle = '#0c2f3a'
      ctx.fill()
      ctx.stroke()
      ctx.restore()
    },
  }
}
