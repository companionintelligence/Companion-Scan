import { gpuButton } from '../../ui/gpu-room.ts'
import '../../ui/gpu-room.css'
import { installTrainedReview } from './trained.ts'
import type { Appearance } from './surface-splats.ts'
import { registerPWA } from '../../pwa.ts'
import { isCapacitorShell } from '../../shared/api-base.ts'
import { saveFile } from '../../shared/save-file.ts'
import { MAX_ROOM_BYTES, readProposal, type Offset, type Proposal } from './model.ts'
import { referenceScale, offsetText } from './reference.ts'
import { makeStage } from './stage.ts'

// Cache only the public app shell. This standalone viewer must never resume Scan uploads.
const standalone = import.meta.env.MODE === 'room-offline'
if (!standalone) registerPWA({ flushQueue: false })

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const button = (id: string) => el<HTMLButtonElement>(id)
let timer = 0
function message(text: string) {
  el('status').textContent = text
  clearTimeout(timer)
  timer = window.setTimeout(() => {
    el('status').textContent = ''
  }, 6000)
}
const file = el<HTMLInputElement>('file')
const piece = el<HTMLSelectElement>('piece')
const appearance = el<HTMLSelectElement>('appearance')
appearance.onchange = () => review?.stage.style(appearance.value as Appearance)
const outline = el<HTMLInputElement>('outline')
outline.onchange = () => review?.stage.outline(outline.checked)
const axes = ['x', 'y', 'z'].map((key) => el<HTMLInputElement>(key))
const save = button('export')
const another = button('another')
const discard = el<HTMLDialogElement>('discard')
const mobile = isCapacitorShell()
save.textContent = mobile ? 'Share copy' : 'Export copy'
const zero = (): Offset => [0, 0, 0]
const moved = (offset: Offset) => offset.some((x) => x !== 0)
interface Review {
  proposal: Proposal
  stage: ReturnType<typeof makeStage>
  offsets: Offset[]
  selected: number
  exported: string
  reference?: { scale: number, metres: number }
}
let review: Review | undefined
let pending: AbortController | undefined
const dirty = () => review && review.exported !== JSON.stringify(review.offsets)

function refresh() {
  if (!review) return
  const { selected, stage, offsets } = review
  stage.update(selected, offsets)
  if (selected === -1) return
  piece.value = String(selected)
  const delta = offsets[selected]
  axes.forEach((axis, i) => {
    axis.value = String(delta[i])
    const output = el('d' + axis.id)
    const text = offsetText(delta[i], review?.reference?.scale)
    output.textContent = text
    output.toggleAttribute('data-estimate', Boolean(review?.reference))
    axis.setAttribute('aria-valuetext', review?.reference ? 'Estimated ' + text : text + ' model units')
  })
  button('reset').disabled = !moved(delta)
  button('reset-all').disabled = !offsets.some(moved)
}

function select(index: number) {
  if (!review || !review.proposal.parts[index]?.editable) return
  review.selected = index
  outline.checked = true
  review.stage.outline(true)
  refresh()
}
piece.onchange = () => select(Number(piece.value))
axes.forEach((axis, i) => {
  axis.oninput = () => {
    if (!review || review.selected < 0 || pending) return
    review.offsets[review.selected][i] = axis.valueAsNumber
    refresh()
  }
})
button('reset').onclick = () => {
  if (!review || review.selected < 0) return
  review.offsets[review.selected] = zero()
  refresh()
}
button('reset-all').onclick = () => {
  if (!review) return
  review.offsets = review.proposal.parts.map(zero)
  refresh()
}
button('camera').onclick = () => review?.stage.fit('camera')
button('fit').onclick = () => review?.stage.fit('fit')
button('top').onclick = () => review?.stage.fit('top')
const vr = button('vr')
vr.onclick = async () => {
  vr.disabled = true
  try {
    await review?.stage.enter()
  } catch {
    message('VR could not start. The room is still available here.')
  } finally {
    vr.disabled = Boolean(draft)
  }
}

// A draft only changes the displayed units after Apply. Keep offsets and the
// GLB in model coordinates, including while replacing an existing estimate.
const lengthInput = el<HTMLInputElement>('length')
const ref = el<HTMLFieldSetElement>('reference')
const note = el('ref-note')
let draft: Offset[] | undefined
function drafting() {
  if (!review || !draft) return
  const { stage } = review
  const points = draft
  stage.reference(points, p => {
    if (pending || draft !== points || points.length === 2) return
    if (!p) {
      note.textContent = 'Choose a visible surface that has not moved.'
      return
    }
    if (draft.length && !referenceScale([draft[0], p], 1, stage.span)) {
      note.textContent = 'Choose a second point farther away.'
      return
    }
    draft.push(p)
    drafting()
    if (draft.length === 2) lengthInput.focus()
  })
  if (points.length < 2) lengthInput.value = ''
  button('ref-undo').disabled = !points.length
  lengthInput.disabled = points.length !== 2
  button('ref-apply').disabled = points.length !== 2
  note.textContent = ['Choose the first point.', 'Choose the second point.', 'Enter the distance between the two marks.'][points.length]
}
function referenceUI() {
  if (!review) return
  const editing = Boolean(draft)
  const current = review.reference
  ref.hidden = review.selected === -1
  button('ref-start').hidden = editing
  button('ref-start').textContent = current ? 'Set again' : 'Set length'
  button('ref-clear').hidden = editing || !current
  el('ref-edit').hidden = !editing
  el<HTMLFieldSetElement>('movement').disabled = editing || Boolean(pending)
  vr.disabled = editing
  el('offset-units').textContent = current ? 'Estimated offsets in metres' : 'Offsets in model units'
  lengthInput.value = ''
  if (editing) drafting()
  else {
    review.stage.reference([])
    note.textContent = current ? current.metres + ' m reference · Estimates only. Exports keep model units.' : ''
    refresh()
  }
}
button('ref-start').onclick = () => { draft = []; referenceUI() }
button('ref-undo').onclick = () => {
  draft?.pop()
  drafting()
  el('canvas').querySelector('canvas')?.focus({ preventScroll: true })
}
function finishReference() {
  draft = undefined
  referenceUI()
  button('ref-start').focus()
}
button('ref-cancel').onclick = finishReference
button('ref-clear').onclick = () => {
  if (review) review.reference = undefined
  finishReference()
}
button('ref-apply').onclick = () => {
  if (!review || !draft || !lengthInput.reportValidity()) return
  const metres = lengthInput.valueAsNumber
  const scale = referenceScale(draft, metres, review.stage.span)
  if (scale === undefined) return
  review.reference = { scale, metres }
  finishReference()
}
lengthInput.onkeydown = event => {
  if (event.key !== 'Enter') return
  event.preventDefault()
  button('ref-apply').click()
}
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && draft && !discard.open && !pending) finishReference()
})

function busy(job?: AbortController) {
  pending = job
  save.disabled = Boolean(job)
  if (!standalone) another.disabled = button('open').disabled = Boolean(job)
  ref.disabled = Boolean(job)
  el<HTMLFieldSetElement>('movement').disabled = Boolean(job || draft)
}

async function openRoom(input: File) {
  if (pending) return
  const job = new AbortController()
  busy(job)
  message('Checking the local model…')
  let url: string | undefined
  try {
    if (input.size > MAX_ROOM_BYTES) {
      message('Room files must be 18 MB or smaller.')
      return
    }
    const proposal = readProposal(await input.arrayBuffer())
    if (job.signal.aborted) return
    const image = new Image()
    url = URL.createObjectURL(proposal.texture)
    image.src = url
    await image.decode()
    if (job.signal.aborted) return
    let stage
    try {
      stage = makeStage(el('canvas'), proposal, image, select, message)
    } catch {
      message('Could not draw the room. Check the model and WebGL support.')
      return
    }
    const offsets = proposal.parts.map(zero)
    const selected = proposal.parts.findIndex((part) => part.editable)
    review?.stage.dispose()
    review = { proposal, stage, selected, offsets, exported: JSON.stringify(offsets) }
    piece.replaceChildren()
    proposal.parts.forEach((part, i) => {
      if (part.editable) piece.add(new Option(part.name, String(i)))
    })
    const limit = Math.min(1000, 10 ** Math.floor(Math.log10(stage.span)) * 2)
    for (const axis of axes) {
      axis.min = String(-limit)
      axis.max = String(limit)
      axis.step = String(limit / 200)
    }
    outline.checked = !proposal.view
    button('camera').hidden = !proposal.view
    const count = piece.length
    el('counts').textContent = count + ' movable · ' + (proposal.parts.length - count) + ' fixed'
    el('movement').hidden = selected === -1
    el('fixed').hidden = selected !== -1
    el('intro').hidden = true
    el('workspace').hidden = save.hidden = false
    another.hidden = standalone
    appearance.value = 'mesh'
    el('detail-count').textContent = ''
    stage.attach()
    draft = undefined
    referenceUI()
    message('')
    el('workspace').focus({ preventScroll: true })
    vr.hidden = true
    void navigator.xr
      ?.isSessionSupported('immersive-vr')
      .then((supported) => {
        if (review?.stage === stage) vr.hidden = !supported
      })
      .catch(() => {})
  } catch {
    message('Could not open this file. Use room.glb from the Scan video or photo command.')
  } finally {
    if (url) URL.revokeObjectURL(url)
    if (pending === job) busy()
    file.value = ''
  }
}

save.onclick = async () => {
  if (pending || !review) return
  const current = review
  const job = new AbortController()
  busy(job)
  try {
    const snapshot = JSON.stringify(current.offsets)
    const blob = current.proposal.copy(current.offsets)
    const result = await saveFile(document, 'room-design.glb', blob, job.signal)
    if (!job.signal.aborted && result !== 'left') {
      current.exported = snapshot
      message(result === 'saving' ? 'Download started. Check room-design.glb before closing.' : 'Copy shared.')
    }
  } catch {
    if (!job.signal.aborted) message('Could not export the copy. Your changes are still here.')
  } finally {
    if (pending === job) busy()
  }
}

function confirmDiscard(next: () => void) {
  if (!dirty()) return next()
  discard.returnValue = 'stay'
  discard.onclose = () => {
    if (discard.returnValue === 'leave') next()
  }
  discard.showModal()
}
// The regular web build has no route into the packaged model, even if a
// document supplies a matching element. A hosted copy never auto-opens.
if (standalone) {
  file.disabled = true
  const load = async () => {
    const intro = el('intro')
    if (location.protocol !== 'file:') {
      intro.textContent = 'Save this private HTML file and open it locally.'
      return
    }
    try {
      const encoded = el('embedded-room').textContent ?? ''
      if (encoded.length > 4 * Math.ceil(MAX_ROOM_BYTES / 3)) throw new Error()
      const decoded = atob(encoded)
      if (decoded.length > MAX_ROOM_BYTES) throw new Error()
      const bytes = new Uint8Array(decoded.length)
      for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i)
      await openRoom(new File([bytes], 'room.glb', { type: 'model/gltf-binary' }))
    } catch {
      message('Could not read the embedded room.')
    }
    if (!review) intro.textContent = 'Cannot open this room. Check the file and WebGL support.'
  }
  void load()
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) void load()
  })
} else {
  installTrainedReview()
  const gpu = gpuButton(document)
  if (gpu) button('trained-open').after(gpu)
  const source = el<HTMLSelectElement>('source')
  const command = el('command')
  const finish = el<HTMLSelectElement>('finish')
  const glass = el<HTMLSelectElement>('glass')
  const glassTip = el('glass-tip')
  const defaultTip = glassTip.textContent
  finish.disabled = source.disabled = button('open').disabled = button('copy').disabled = false
  const updateCommand = (event?: Event) => {
    if (source.value === 'archive') {
      if (event?.target === finish && finish.value !== 'trained') source.value = 'video'
      else finish.value = 'trained'
    }
    const trained = finish.value === 'trained'
    el('glass-options').hidden = !trained
    if (!trained || event?.target === source) glass.value = 'standard'
    el('trained-tip').hidden = el('trained-output').hidden = !trained
    el('mesh-tip').hidden = el('mesh-output').hidden = trained
    if (trained) {
      const input = source.value === 'archive' ? 'walk.zip OUTPUTDIR --archive'
        : source.value === 'photos' ? 'DIRECTORY OUTPUTDIR --frames' : 'VIDEO OUTPUTDIR'
      const pick = glass.value === 'pick'
      const layered = glass.value === 'train'
      glassTip.textContent = pick
        ? 'Open windows.html locally. Mark the same four inside corners in two photos for each pane. Download panes.json before closing. The HTML contains private photos.'
        : layered
          ? 'Use the original input and its panes.json. Keep both output files private. The background stores distant color without depth.'
          : defaultTip
      el('trained-output').hidden = pick
      command.textContent = 'python -m scripts.video_room.train_splat ' +
        (pick ? input.replace('OUTPUTDIR', 'windows.html') + ' --pick-panes'
          : layered ? input + ' --panes panes.json' : input)
      return
    }
    const mode = finish.value === 'photo' ? ' --dense --photo-detail' : ''
    const input = source.value === 'photos' ? ' --frames DIRECTORY' : ' VIDEO'
    command.textContent = 'python3 scripts/video-room.py' + mode + input + ' OUTPUTDIR'
  }
  glass.onchange = source.onchange = finish.onchange = updateCommand
  updateCommand()
  button('copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(command.textContent ?? '')
      message('Command copied. Run it in a terminal on your computer.')
    } catch {
      message('Select the example command and copy it manually.')
    }
  }
  button('open').onclick = () => file.click()
  another.onclick = () => file.click()
  file.onchange = () => {
    const input = file.files?.[0]
    file.value = ''
    if (input) confirmDiscard(() => void openRoom(input))
  }
  el('back').onclick = (event) => {
    if (!dirty()) return
    event.preventDefault()
    confirmDiscard(() => {
      if (review) review.exported = JSON.stringify(review.offsets)
      location.assign('/viewer.html')
    })
  }
}
window.addEventListener('beforeunload', (event) => {
  if (dirty()) {
    event.preventDefault()
    event.returnValue = true
  }
})
window.addEventListener('pagehide', () => {
  pending?.abort()
  busy()
  review?.stage.dispose()
  review = undefined
  draft = undefined
  lengthInput.value = ''
  note.textContent = ''
  file.value = ''
  piece.replaceChildren()
  el('workspace').hidden = another.hidden = save.hidden = true
  el('intro').hidden = false
  discard.onclose = null
  discard.close()
  message('')
})
