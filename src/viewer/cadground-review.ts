import './cadground-review.css'
import { Box3, Vector3 } from 'three'
import { cadgroundGlb, canCombine, checkSelection, eachVertex, exclusion, placePose, planeDraft, roomGeometry, type RoomSource } from './cadground-mesh.ts'
import { saveFile } from '../shared/save-file.ts'
import { sameMatrix } from '../world/scan-hand-placement.ts'

export async function reviewCadground(doc: Document, sources: () => RoomSource[], signal: AbortSignal) {
  const dialog = doc.createElement('dialog')
  dialog.className = 'cad-review'
  dialog.setAttribute('aria-labelledby', 'cad-title')
  dialog.innerHTML = `
    <h2 id="cad-title">Review for CADground</h2>
    <p>Choose scans to include. Copies contain all measured room surfaces, even when those layers are off.</p>
    <fieldset aria-label="Scans to include"></fieldset>
    <p role="status"></p>
    <canvas width="840" height="280" aria-label="Selected surfaces from above"></canvas>
    <p class="ed-say">These files reveal the layout. Photos, colours, tags and GPS stay out. No upload to CADground.</p>
    <p>Open the GLB as <b>Scan</b> at scale 1. Check a known length in metres before measuring.
      <span hidden>Open the OBJ as a separate <b>Model</b> to edit plane faces. No thickness is assumed.</span></p>
    <footer><button type="button" class="ed-btn is-line" autofocus>Cancel</button>
      <button type="button" class="ed-btn is-line" hidden>Plane OBJ</button>
      <button type="button" class="ed-btn is-fill" disabled>Save GLB</button></footer>`
  const [cancel, draft, save] = dialog.querySelectorAll('button')
  const canvas = dialog.querySelector('canvas')!
  const status = dialog.querySelector<HTMLElement>('[role=status]')!
  const hint = dialog.querySelector('span')!
  const list = dialog.querySelector('fieldset')!
  const rows = sources().map(source => {
    const label = doc.createElement('label')
    const input = doc.createElement('input')
    input.type = 'checkbox'
    label.append(input, source.scan.name || 'Untitled scan')
    list.append(label)
    try {
      const geometry = roomGeometry(source)
      if (geometry.standalone) label.append(' · Alone only, alignment unverified')
      return { input, source, geometry, matrix: placePose(source.scan)!.slice() }
    } catch (error) {
      input.disabled = true
      label.append(' · ', error instanceof Error ? error.message : 'Unavailable')
      return null
    }
  }).filter(row => row !== null)
  const selection = () => rows.filter(row => row.input.checked)
  function preview() {
    const selected = selection()
    draft.hidden = hint.hidden = true
    save.disabled = canvas.hidden = !selected.length
    if (!selected.length) {
      status.textContent = rows.length ? 'Choose a scan to review.' :
        'Show a fully loaded room with a mesh or planes and current sync marks for this Place.'
      return
    }
    try {
      checkSelection(selected.map(row => row.geometry))
    } catch (error) {
      save.disabled = canvas.hidden = true
      status.textContent = error instanceof Error ? error.message : 'Choose another scan.'
      return
    }
    draft.hidden = hint.hidden = !selected.some(row => row.geometry.surfaces.some(s => s.kind === 'plane'))
    const box = new Box3()
    let triangles = 0
    for (const { geometry } of selected) {
      box.union(geometry.bounds)
      triangles += geometry.triangles
    }
    const { x, y, z } = box.getSize(new Vector3())
    status.textContent = [x, z, y].map(n => Number(n.toFixed(3))).join(' × ') + ' m (X, Z, height) · ' + triangles.toLocaleString() + ' triangles'
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const scale = Math.min((canvas.width - 50) / Math.max(x, 0.001), (canvas.height - 50) / Math.max(z, 0.001))
    const middle = box.getCenter(new Vector3())
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.strokeStyle = getComputedStyle(status).color
    ctx.fillStyle = ctx.strokeStyle
    ctx.font = '24px sans-serif'
    ctx.fillText('Top', 18, 38)
    // Fit a readable scale bar into the preview without changing the mesh.
    const metres = 10 ** Math.floor(Math.log10(145 / scale))
    ctx.lineWidth = 3
    ctx.beginPath()
    ctx.moveTo(24, canvas.height - 28)
    ctx.lineTo(24 + metres * scale, canvas.height - 28)
    ctx.stroke()
    ctx.fillText(Number(metres.toPrecision(3)) + ' m', 24, canvas.height - 42)
    ctx.lineWidth = 2.2
    ctx.globalAlpha = 0.75
    for (const { geometry } of selected) for (const surface of geometry.surfaces) {
      // Bound repaint cost on dense meshes. The saved GLB always has the complete surfaces.
      const step = surface.mesh.geometry.index?.count ?? surface.mesh.geometry.getAttribute('position').count
      const stride = 3 * Math.max(1, Math.ceil(step / 30000))
      ctx.beginPath()
      eachVertex(surface, (p, i) => {
        if (i % stride >= 3) return
        const left = canvas.width / 2 + (p.x - middle.x) * scale
        const top = canvas.height / 2 + (p.z - middle.z) * scale
        if (i % 3 === 0) ctx.moveTo(left, top)
        else ctx.lineTo(left, top)
        if (i % 3 === 2) ctx.closePath()
      })
      ctx.stroke()
    }
  }
  list.onchange = preview
  cancel.onclick = () => dialog.close()
  async function download(planes: boolean) {
    const chosen = selection()
    const current = () => {
      if (signal.aborted || !dialog.open || !chosen.length) return false
      const live = sources()
      return chosen.every(row => live.some(src => src.root === row.source.root && src.scan.scanId === row.source.scan.scanId &&
        !exclusion(src) && src.scan.calibrationFrameId === row.geometry.frameId &&
        canCombine(src.scan) !== row.geometry.standalone && sameMatrix(placePose(src.scan), row.matrix)))
    }
    list.disabled = save.disabled = draft.disabled = true
    try {
      const changed = 'The Place or its alignment changed. Close this review and try again.'
      if (!current()) throw Error(changed)
      const geometry = chosen.map(row => row.geometry)
      const blob = planes ? new Blob([planeDraft(geometry)], { type: 'model/obj' })
        : new Blob([await cadgroundGlb(geometry)], { type: 'model/gltf-binary' })
      if (!current()) throw Error(changed)
      const result = await saveFile(doc, planes ? 'room-planes.obj' : 'room-surfaces.glb', blob, signal)
      if (!planes && result !== 'left') dialog.close()
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Could not save the mesh.'
    } finally {
      list.disabled = save.disabled = draft.disabled = false
    }
  }
  save.onclick = () => download(false)
  draft.onclick = () => download(true)
  const close = () => dialog.close()
  signal.addEventListener('abort', close, { once: true })
  doc.body.append(dialog)
  try {
    dialog.showModal()
    preview()
    await new Promise<void>(resolve => dialog.onclose = () => resolve())
  } finally {
    signal.removeEventListener('abort', close)
    dialog.remove()
  }
}
