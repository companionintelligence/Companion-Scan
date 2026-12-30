import { button, el } from './dom.ts'
import type { Plan, Point } from './guideChannel.ts'
import { usableGuideMarks, type GuideARRoom } from '../guide-ar-room.ts'
import { createCapture, importRoomAsync, meshQuality, type Mesh } from './reconstruction.ts'
import { insideFloor, roomStorage, validFrame, type Room, type RoomAPI, type VisitKey } from './roomStorage.ts'

type Host = {
  api: RoomAPI
  source: string
  current(): boolean
  record(): VisitKey
  plan(): Plan | undefined
  draw(mode?: 'model' | 'plan'): void
  guideVisible(on: boolean): void
  overhead(): void
  hint(message?: string): void
  capture(c: ReturnType<typeof createCapture>, end: () => void): boolean
}
export function roomTools(host: Host) {
  let record = host.record()
  let epoch = 0
  let session = roomStorage(host.api, record, host.current)
  let pending: Room | null = null
  let picks: Point[] = []
  let mode: 'place' | 'marks' | null = null
  let active = false,
    busy = false,
    xr = false,
    supported = false
  let status = ''
  let planStamp = ''
  const box = el('details', 'sg-room')
  const title = el('summary', '', 'Room & anchors')
  const info = el('div', 'sg-room-note')
  info.setAttribute('role', 'status')
  const row = el('div', 'sg-row')
  const file = el('input')
  file.type = 'file'
  file.accept = '.glb,model/gltf-binary'
  file.hidden = true
  const choose = button('Open room GLB', () => file.click())
  const scan = button('Scan with headset', beginCapture)
  const setup = button('Mark floor', () => startPicking('marks'))
  const position = button('Set guide spot', () => startPicking('place'))
  const cancel = button('Cancel', () => reset('Changes discarded.'))
  const confirm = button('Save to Memory', () => void commit())
  confirm.className = 'sg-fill'
  const refresh = button('Reload room', () => void refreshRoom())
  const clear = button('Clear saved room', () => {
    if (!current() || busy || pending || xr || !stored()) return
    if (
      window.confirm(
        'Clear visit ' +
          record.toUpperCase() +
          '’s 3D room, floor marks and guide spot from Memory? The original scan, plan and conversation stay. This does not erase anchors held by the headset.',
      )
    )
      void save(null)
  })
  const detail = el('p', 'sg-helper')
  const help = el('details', 'sg-instructions')
  help.append(
    el('summary', '', 'How to align the room'),
    el(
      'p',
      '',
      'Open a metric GLB from Scan’s Build room tool, or scan the room with a headset that shares scene geometry. Exit AR to review the model. Dense models may be simplified while keeping the floor fixed. Saving a replacement removes the old marks and spot for this visit.',
    ),
    el(
      'p',
      '',
      'Choose three permanent, widely separated points on the floor, such as door jambs. Remember their order. Use different distances between points. Pick an open place for the guide. In the headset, select the same points in order.',
    ),
    el(
      'p',
      '',
      'The spot is shared by all three guides for this visit. Only geometry, floor marks and the guide spot go to Memory. A supported headset keeps its own local anchor. Other devices need a fresh floor match. To clear a headset anchor, choose Forget anchors and Confirm in AR before removing the saved room.',
    ),
  )
  row.append(choose, scan, setup, position, confirm, cancel, refresh)
  help.append(clear)
  const destination = el('p', 'sg-helper sg-destination', 'Memory · ' + host.source)
  box.append(title, info, detail, destination, row, file, help)
  const current = () => host.current() && host.record() === record
  const state = () => session.state()
  const stored = () => state()?.room ?? null
  const visible = () => pending ?? stored()
  function frame() {
    const value = visible()
    return value && validFrame(value, host.plan()) ? value : null
  }
  const canPoint = (p: Point) => insideFloor(visible()?.mesh ?? null, host.plan(), p)
  function render() {
    const r = visible(),
      value = frame(),
      dirty = !!pending || !!mode
    const loaded = !!state() && !session.stale()
    const label = 'Visit ' + record.toUpperCase()
    const waiting = busy || session.busy() || xr
    const message = !loaded
      ? 'Opening room…'
      : r && !value
        ? 'The plan changed. Reload the room before placing the guide.'
        : value?.position
          ? 'Guide spot saved for all three guides.'
          : value?.marks
            ? 'Floor marks saved. Pick a guide spot.'
            : value?.mesh
              ? 'Mark three floor points to align the room.'
              : 'No saved 3D model. Scan the room or open a measured room GLB.'
    info.textContent = label + ' · ' + (status || message)
    detail.textContent = r?.mesh
      ? (r.mesh.origin === 'headset' ? 'Headset capture · ' : 'Imported · ') + meshQuality(r.mesh).summary
      : host.plan()
        ? 'Plan only. Verify dimensions in the headset.'
        : ''
    detail.hidden = !detail.textContent
    choose.hidden = scan.hidden = dirty || !loaded
    scan.hidden ||= !supported
    setup.hidden = dirty || !loaded || !(r?.mesh || host.plan())
    setup.textContent = value?.marks ? 'Change floor marks' : 'Mark floor'
    position.hidden = dirty || !value?.marks
    clear.hidden = dirty || !stored()
    cancel.hidden = !dirty
    confirm.hidden = !pending || !!mode
    refresh.hidden = dirty || !active
    for (const control of [choose, scan, setup, position, confirm, cancel, refresh, clear])
      control.disabled = waiting
    if (session.stale()) {
      info.textContent = label + ' · Room change not confirmed. Reload before saving again.'
      refresh.hidden = false
      confirm.disabled = true
    }
    host.guideVisible(mode !== 'marks')
    host.hint(
      mode === 'marks'
        ? 'Floor point ' + (picks.length + 1) + ' of 3 · Vary the distances.'
        : mode === 'place'
          ? 'Select the guide spot on the floor.'
          : undefined,
    )
  }
  function display() {
    host.draw(visible()?.mesh ? 'model' : 'plan')
    render()
  }
  function reset(note = '') {
    pending = null
    picks = []
    mode = null
    status = note
    display()
  }
  async function refreshRoom() {
    if (!active || !current() || busy || xr || session.busy()) return
    const ticket = epoch
    status = 'Opening room…'
    pending = null
    mode = null
    picks = []
    const request = session.read()
    render()
    const ok = await request
    if (!current() || ticket !== epoch) return
    reset(ok ? '' : 'Room unavailable. Refresh to try again.')
  }
  function preview(mesh: Mesh) {
    pending = { mesh, marks: null, position: null }
    status = stored()
      ? 'Preview only. Saving replaces this visit’s model, marks and guide spot.'
      : 'Preview only. Check this is the correct visit before saving.'
    box.open = true
    display()
  }
  file.onchange = async () => {
    const selected = file.files?.[0]
    file.value = ''
    if (!selected || !current() || busy || xr || !state() || session.busy() || pending) return
    const ticket = epoch
    busy = true
    status = 'Checking room geometry…'
    render()
    try {
      if (selected.size > 96 * 1024 * 1024 || !selected.size) throw Error()
      const bytes = await selected.arrayBuffer()
      if (!current() || ticket !== epoch) return
      const model = await importRoomAsync(bytes)
      if (current() && ticket === epoch) preview(model)
    } catch {
      if (current() && ticket === epoch)
        status =
          'Cannot use this model. Choose a tracked metric Build room GLB with measured floor and wall surfaces, up to 96 MB. Saved rooms support 20,000 vertices and 30,000 triangles.'
    } finally {
      if (current() && ticket === epoch) {
        busy = false
        render()
      }
    }
  }
  function beginCapture() {
    if (!current() || !supported || xr || busy || !state()) return
    const ticket = epoch
    const capture = createCapture()
    xr = true
    status = 'Look around the room. Exit AR to review its surfaces.'
    render()
    const started = host.capture(capture, () => {
      if (ticket !== epoch || !current()) {
        capture.lost()
        return
      }
      xr = false
      try {
        preview(capture.finish())
      } catch {
        status = 'No usable room. Check scene access and tracking. Include a measured floor and walls.'
        render()
      }
    })
    if (!started) {
      xr = false
      capture.lost()
      status = 'Wait for the guide and AR support, then try again.'
      render()
    }
  }
  function startPicking(next: 'place' | 'marks') {
    if (busy || xr || !state() || !current()) return
    const r = frame()
    if (next === 'place' && !r?.marks) return
    pending = { mesh: r?.mesh ?? null, marks: next === 'place' ? r!.marks : null, position: null }
    picks = []
    status = next === 'marks' ? 'Select three permanent features at floor level.' : 'Select a clear floor area.'
    mode = next
    display()
    host.overhead()
  }
  function pick(p: Point | null) {
    if (!mode || !pending) return false
    if (!p || !canPoint(p)) {
      status = 'Choose a point on the measured floor.'
      render()
      return true
    }
    if (mode === 'marks') {
      if (picks.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 0.75)) {
        status = 'Choose points at least 75 cm apart.'
        render()
        return true
      }
      picks.push(p)
      if (picks.length === 3) {
        if (!usableGuideMarks(picks)) {
          picks.pop()
          status = 'Choose point 3 away from the line. Make each side a different length.'
        } else {
          pending.marks = [picks[0], picks[1], picks[2]]
          mode = 'place'
          status = 'Now choose a clear floor spot for the guides.'
        }
      } else status = 'Point ' + picks.length + ' selected.'
    } else {
      pending.position = p
      mode = null
      status = 'Preview only. Save this guide spot and floor marks for this visit.'
    }
    render()
    return true
  }
  async function save(r: Room | null) {
    if (!current() || (r && !validFrame(r, host.plan())) || busy || session.busy() || !state()) return false
    const ticket = epoch
    busy = true
    status = 'Saving to Memory…'
    render()
    const ok = await session.save(r)
    if (!current() || epoch !== ticket) return false
    busy = false
    if (ok) reset()
    else {
      status = 'Save not confirmed.'
      render()
    }
    return ok
  }
  async function commit() {
    if (!pending || mode || xr) return
    await save(pending)
  }
  function binding(): GuideARRoom | undefined {
    if (!current() || busy || xr || session.busy() || mode || pending || !state()) return
    const r = frame()
    if (!r?.marks) return
    const ticket = epoch
    let bound = state()!
    const scope = bound.scope
    const same = () => ticket === epoch && current() && state() === bound && !pending && !mode
    return {
      scope: JSON.stringify([host.source, scope, record]),
      marks: r.marks,
      position: r.position,
      labels: ['Point 1', 'Point 2', 'Point 3'],
      contains: (p) => insideFloor(r.mesh, host.plan(), p),
      current: same,
      async save(p) {
        if (!same() || !canPoint(p) || session.busy()) return false
        const ok = await save({ ...r, position: p })
        if (!ok || ticket !== epoch || !current() || !state()) return false
        bound = state()!
        return true
      },
    }
  }
  function change() {
    const stamp = JSON.stringify(host.plan() ?? null)
    if (active && record === host.record() && stamp === planStamp) return
    active = true
    planStamp = stamp
    record = host.record()
    const ticket = ++epoch
    session = roomStorage(host.api, record, () => ticket === epoch && current())
    pending = null
    mode = null
    picks = []
    busy = false
    xr = false
    status = ''
    void refreshRoom()
  }
  return {
    box,
    change,
    binding,
    pick,
    frame,
    canEnterAR: () =>
      !!state() && !busy && !session.busy() && !pending && !xr && (!stored()?.marks || !!binding()),
    mesh: () => visible()?.mesh,
    marks: () => (mode === 'marks' ? picks : (frame()?.marks ?? [])),
    locked: () => busy || session.busy() || xr || !!pending || !!mode,
    editing: () => !!pending,
    picking: () => !!mode,
    savedSpot: () => !!frame()?.marks,
    move: () => {
      box.open = true
      startPicking('place')
    },
    setActive: (on: boolean) => {
      xr = on
      render()
    },
    setXR: (on: boolean) => {
      supported = on
      render()
    },
    dispose() {
      epoch++
      file.onchange = null
      file.value = ''
      box.remove()
    },
  }
}
