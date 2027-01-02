import './room-package.css'
import type { DoorReview } from './room-door.ts'
import { buildPackage, packageSource, cameraMap, cameraDiagram, type PackageSplat } from './room-package.ts'
import { supportedBox, type BodyReview } from './room-collision.ts'
import type { Frame } from './walk-model.ts'
import { detectSplatDeviceClass } from './splat-budget.ts'
import { readRoomResponse } from '../explore/room-model.ts'

interface Options {
  parent: HTMLDialogElement
  room: ArrayBuffer
  frames: Frame[]
  epoch: number
  cutHeightM: number
  setHeight: (n: number) => void
  scanId: string
  sessionId: string
  canSplat: boolean
  current: () => boolean
  signal: AbortSignal
  read: (suffix: string) => Promise<Response>
  solver: () => Promise<unknown>
}

export function roomPackagePanel(options: Options) {
  const source = packageSource(options.room, options.epoch)
  const { shell, model } = source
  const height = shell.ceiling - shell.floor
  const cameras = cameraMap(options.frames, options.epoch)
  const panel = document.createElement('dialog')
  panel.className = 'wr-package'
  panel.setAttribute('aria-label', 'Room package')
  panel.innerHTML = `
    <form>
      <h2>Room package</h2>
      <div class="wr-overview">
        <img alt="Top view of the collision boundary with camera path. Green marks the first view.">
        <div>
          <strong></strong>
          <p>Textured room, cutaway, collision shell and camera map. Keep the ZIP private. It contains imagery and positions.</p>
        </div>
      </div>
      <label>Cut height above floor (m) <input type="number" name="height" min="0.1" step="any" required></label>
      <label><input type="checkbox" name="splat"> Include Gaussian splat (PLY)</label>
      <small class="wr-splat-note"></small>
      <label><input type="checkbox" name="simulation"> Prepare a USD physics scene</label>
      <fieldset hidden disabled>
        <legend>Review collisions</legend>
        <p>The outline above encloses a flat floor. Doors stay closed unless you review one opening below. The room alone is static. Only checked objects get movable boxes. Each object mesh shares the entire room texture.</p>
        <div class="wr-bodies"></div>
        <label><input type="checkbox" name="leaf"> Replay one inward door in USD</label>
        <small class="wr-door-note"></small>
        <fieldset class="wr-door" hidden disabled>
          <legend>Measured opening</legend>
          <p>Measure from A toward B on the highlighted wall. The simulation stops at the first modeled contact. Only reviewed boxes and walls are tested. The scan remains unchanged.</p>
          <label>Wall<select name="segment"></select></label>
          <label>Distance from A (m)<input name="start" type="number" step=".001" min=".01" required></label>
          <label>Leaf width (m)<input name="leafWidth" type="number" step=".001" min=".1" max="6" required></label>
          <label>Height (m)<input name="leafHeight" type="number" step=".001" min=".1" max="6" required></label>
          <label>Hinge<select name="hinge"><option value="start">Near A</option><option value="end">Near B</option></select></label>
          <label>Travel (°)<input name="travel" type="number" min="1" max="180" value="90" required></label>
        </fieldset>
        <label><input type="checkbox" name="reviewed" required>I checked the boundary, scale and physical properties</label>
      </fieldset>
      <div role="status" aria-live="polite"></div>
      <div class="wr-actions"><button type="button">Back</button><button type="submit">Download ZIP</button></div>
    </form>`
  const el = <T extends HTMLElement = HTMLElement>(s: string) => panel.querySelector<T>(s)!
  const form = el<HTMLFormElement>('form')
  const input = (name: string) => el<HTMLInputElement>('[name="' + name + '"]')
  const status = el('[role=status]')
  const submit = el<HTMLButtonElement>('[type=submit]')
  let diagram = ''
  const segment = el<HTMLSelectElement>('[name="segment"]')
  const doorPanel = el<HTMLFieldSetElement>('.wr-door')
  for (const [i, start] of shell.polygon.entries()) {
    segment.add(
      new Option(
        'Wall ' +
          (i + 1) +
          ' · ' +
          start.distanceTo(shell.polygon[(i + 1) % shell.polygon.length]).toFixed(2) +
          ' m',
        String(i),
      ),
    )
  }
  function drawDiagram() {
    if (diagram) URL.revokeObjectURL(diagram)
    const selected = input('simulation').checked && input('leaf').checked
    diagram = URL.createObjectURL(
      new Blob([cameraDiagram(shell, cameras, selected ? segment.selectedIndex : undefined)], {
        type: 'image/svg+xml',
      }),
    )
    el<HTMLImageElement>('img').src = diagram
  }
  drawDiagram()
  segment.onchange = drawDiagram
  input('leaf').disabled = model.scale !== 'metric'
  el('.wr-door-note').textContent =
    model.scale !== 'metric'
      ? 'A measured room scale is required for a moving door.'
      : 'Uses your measured dimensions and hinge side.'
  input('leaf').onchange = () => {
    doorPanel.disabled = doorPanel.hidden = !input('leaf').checked
    drawDiagram()
  }
  const reviewedDoor = (): DoorReview | undefined =>
    input('leaf').checked
      ? {
          reviewed: true,
          edge: segment.selectedIndex,
          offset: input('start').valueAsNumber,
          width: input('leafWidth').valueAsNumber,
          height: input('leafHeight').valueAsNumber,
          travel: input('travel').valueAsNumber,
          hinge: el<HTMLSelectElement>('[name="hinge"]').value === 'start' ? 'start' : 'end',
        }
      : undefined
  const scale = model.scale === 'metric' ? 'metric' : 'estimated'
  el('strong').textContent = cameras.length + ' cameras · ' + height.toFixed(2) + ' m high (' + scale + ')'
  input('height').max = String(height - 0.001)
  input('height').value = String(options.cutHeightM)
  input('splat').disabled = !options.canSplat
  el('.wr-splat-note').textContent = options.canSplat
    ? 'Only a trained splat that shares this camera frame can be included.'
    : 'Splat unavailable. The entire walk must share one tracked segment.'
  const field = el<HTMLFieldSetElement>('fieldset')
  input('simulation').onchange = () => {
    field.disabled = field.hidden = !input('simulation').checked
    drawDiagram()
    input('reviewed').checked = false
  }
  const reviews: (() => BodyReview | undefined)[] = []
  const objects = model.anchors.filter((a) => a.role === 'object' && a.boundary === 'box')
  let skipped = 0
  for (const a of objects) {
    try {
      supportedBox(shell, a)
    } catch {
      skipped++
      continue
    }
    const row = document.createElement('div')
    row.innerHTML = `<label><input type="checkbox"><span></span></label>
      <div hidden>
        <label>Mass (kg)<input type="number" min="0.001" max="10000" step="any" required disabled></label>
        <label>Friction<input type="number" min="0" max="2" step="any" required disabled></label>
        <label>Restitution<input type="number" min="0" max="1" step="any" required disabled></label>
      </div>`
    row.querySelector('span')!.textContent =
      a.nodeName + ' · ' + a.size.map((s) => s.toFixed(2)).join(' × ') + ' m'
    const [included, mass, friction, restitution] = row.querySelectorAll('input')
    included.onchange = () => {
      row.querySelector('div')!.hidden = !included.checked
      mass.disabled = friction.disabled = restitution.disabled = !included.checked
    }
    reviews.push(() =>
      included.checked
        ? {
            id: a.id,
            reviewed: true,
            massKg: mass.valueAsNumber,
            friction: friction.valueAsNumber,
            restitution: restitution.valueAsNumber,
          }
        : undefined,
    )
    el('.wr-bodies').append(row)
  }
  if (skipped || !objects.length) {
    const caption = document.createElement('small')
    caption.textContent = skipped
      ? skipped + ' excluded. Only upright boxes resting on the floor are eligible.'
      : 'No measured object boxes. The scene will contain only the static shell.'
    el('.wr-bodies').append(caption)
  }
  const close = () => panel.close()
  options.signal.addEventListener('abort', close, { once: true })
  panel.addEventListener('keydown', (e) => e.stopPropagation())
  panel.addEventListener(
    'close',
    () => {
      options.signal.removeEventListener('abort', close)
      URL.revokeObjectURL(diagram)
      panel.remove()
    },
    { once: true },
  )
  el('[type=button]').onclick = close
  const active = () => options.current() && panel.open
  field.oninput = (e) => {
    if (e.target !== input('reviewed')) input('reviewed').checked = false
  }
  form.oninput = () => {
    status.textContent = ''
  }
  form.onsubmit = async (e) => {
    e.preventDefault()
    if (!active() || submit.disabled) return
    const include = input('splat').checked
    if (input('simulation').checked && !input('reviewed').checked) return
    const simulation = input('simulation').checked
      ? { reviewed: true as const, bodies: reviews.flatMap((read) => read() ?? []), door: reviewedDoor() }
      : undefined
    const cutHeightM = input('height').valueAsNumber
    const previous = Array.from(
      form.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input:enabled,select:enabled'),
    )
    previous.forEach((i) => (i.disabled = true))
    submit.disabled = true
    try {
      let splat: PackageSplat | undefined
      if (include) {
        status.textContent = 'Checking alignment…'
        try {
          const readFit = async () => await (await options.read('.splat-train.manifest.json')).json()
          const info = await readFit()
          if (!active()) return
          if (info?.status !== 'ok' || !info.createdAt) throw Error()
          const solverFrames = info.poseFrame === 'solver' ? await options.solver() : undefined
          if (!active()) return
          const bytes = new Uint8Array(await readRoomResponse(await options.read('.splat.ply')))
          if (!active()) return
          if (JSON.stringify(await readFit()) !== JSON.stringify(info)) throw Error()
          splat = { info, bytes, scanId: options.scanId, sessionId: options.sessionId, solverFrames }
        } catch {
          throw Error('No stable splat available under 96 MB. Uncheck Gaussian splat or wait for training.')
        }
      }
      if (!active()) return
      status.textContent = 'Preparing your download…'
      const maxBytes = (detectSplatDeviceClass() === 'phone' ? 60 : 160) * 1024 ** 2
      const { bytes } = await buildPackage(source, options.frames, {
        cutHeightM,
        simulation,
        splat,
        maxBytes,
      })
      if (!active()) return
      options.setHeight(cutHeightM)
      const link = document.createElement('a')
      link.href = URL.createObjectURL(new Blob([bytes.slice()], { type: 'application/zip' }))
      link.download = 'scan-room.zip'
      panel.append(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(link.href), 60000)
      status.textContent = 'Download requested · ' + (bytes.length / 1024 ** 2).toFixed(1) + ' MB'
    } catch (e) {
      status.textContent = e instanceof Error ? e.message : 'Could not create the package.'
    } finally {
      previous.forEach((i) => (i.disabled = false))
      submit.disabled = false
    }
  }
  options.parent.append(panel)
  panel.showModal()
}
