/** A camera for inspecting the visible scene. No second renderer, layer changes or scene clone.
 * The pad takes gestures so the editing canvas cannot pick a tag or place an object here. */
import { Vector2, type PerspectiveCamera, type Scene, type WebGLRenderer } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { FROM_ABOVE_DEG, fitPose } from './camera-glide.ts'
import type { Box } from './room-view-model.ts'
import { isCapacitorShell } from '../shared/api-base.ts'
import { saveFile } from '../shared/save-file.ts'

interface Preview {
  scene: Scene
  renderer: WebGLRenderer
  camera: PerspectiveCamera
  controls: OrbitControls
  plan: boolean
  framed: Box | null
  bounds(): Box | null
  current(): boolean
  canSave(): boolean
  closed(): void
}

export function openScenePreview(host: Preview) {
  const dialog = document.querySelector<HTMLDialogElement>('#scene-preview')!
  const pad = dialog.querySelector<HTMLElement>('.preview-pad')!
  const status = dialog.querySelector<HTMLElement>('[role=status]')!
  const back = dialog.querySelector<HTMLButtonElement>('#preview-close')!
  const save = dialog.querySelector<HTMLButtonElement>('#preview-save')!
  const fit = dialog.querySelector<HTMLButtonElement>('#preview-fit')!
  const above = dialog.querySelector<HTMLButtonElement>('#preview-above')!
  const { renderer, scene } = host
  const canvas = renderer.domElement
  const parent = canvas.parentNode!
  const following = canvas.nextSibling
  const lifetime = new AbortController()
  const { signal } = lifetime
  const camera = host.camera.clone()
  camera.clearViewOffset()
  const orbit = new OrbitControls(camera, pad)
  orbit.minDistance = host.controls.minDistance
  orbit.maxDistance = host.controls.maxDistance
  orbit.maxPolarAngle = host.controls.maxPolarAngle
  orbit.target.copy(host.controls.target)
  orbit.update()
  const size = new Vector2()
  let framed = host.framed
  let overhead = host.plan
  let busy = false
  const mobile = isCapacitorShell()
  save.textContent = mobile ? 'Share PNG' : 'Save PNG'
  const maySave = host.canSave()
  save.hidden = !maySave
  status.classList.add('preview-help')
  status.textContent = matchMedia('(pointer: coarse)').matches
    ? 'Drag to orbit · Pinch to zoom'
    : 'Drag or use arrows to orbit · Scroll or use + / − to zoom'
  orbit.addEventListener('start', () => {
    framed = null
  })

  function fitBox(box: Box) {
    const pose = fitPose(
      box,
      { fovDeg: camera.fov, aspect: camera.aspect },
      overhead ? { x: 0, z: -1 } : undefined,
      overhead ? FROM_ABOVE_DEG : undefined,
    )
    camera.position.set(...pose.position)
    orbit.target.set(...pose.target)
    orbit.update()
  }
  function frame(top: boolean) {
    framed = host.bounds()
    if (!framed) {
      status.classList.remove('preview-help')
      status.textContent = 'No visible scans to frame.'
      return
    }
    overhead = top
    fitBox(framed)
  }
  function close() {
    if (signal.aborted) return
    lifetime.abort()
    orbit.dispose()
    parent.insertBefore(canvas, following)
    dialog.close()
    dialog.classList.remove('cs-dialog')
    host.closed()
    document.querySelector<HTMLElement>('#show-menu > summary')?.focus({ preventScroll: true })
  }
  function draw() {
    if (
      !dialog.open ||
      !host.current() ||
      (maySave && !host.canSave()) ||
      renderer.getContext().isContextLost()
    ) {
      close()
      return false
    }
    const width = pad.clientWidth
    const height = pad.clientHeight
    if (!width || !height) return false
    if (width !== size.x || height !== size.y) {
      size.set(width, height)
      renderer.setSize(width, height, false)
      camera.aspect = width / height
      camera.updateProjectionMatrix()
      if (framed) fitBox(framed)
    }
    orbit.update()
    renderer.render(scene, camera)
    return true
  }

  // Render again at up to 2× CSS resolution. Limit the temporary buffer on high-DPI phones.
  // toBlob snapshots now, before WebGL clears the drawing buffer. Never read from the DOM or
  // change a layer, a camera mask, the editor’s antialias setting or its steady-state resolution.
  function pngFrame() {
    const ratio = renderer.getPixelRatio()
    const side = Math.min(4096, renderer.capabilities.maxTextureSize)
    const scale = Math.min(2, side / Math.max(size.x, size.y), Math.sqrt(8_000_000 / (size.x * size.y)))
    try {
      if (scale !== ratio) {
        renderer.setDrawingBufferSize(size.x, size.y, scale)
        renderer.render(scene, camera)
      }
      return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    } finally {
      if (scale !== ratio) {
        renderer.setDrawingBufferSize(size.x, size.y, ratio)
        renderer.render(scene, camera)
      }
    }
  }

  // Check the same Place, layer permissions and account after encoding and until hand-off.
  async function capture() {
    if (!maySave || busy || signal.aborted || !host.current() || !host.canSave()) return
    busy = save.disabled = true
    try {
      if (!draw()) return
      status.classList.remove('preview-help')
      status.textContent = 'Preparing PNG…'
      const png = await pngFrame()
      if (!png?.size) throw new Error('Empty image')
      if (
        signal.aborted ||
        !dialog.open ||
        renderer.getContext().isContextLost() ||
        !host.current() ||
        !host.canSave()
      )
        return
      const result = await saveFile(document, 'scan-view.png', png, signal)
      if (!signal.aborted) status.textContent = result === 'saving' ? 'PNG download started.' : ''
    } catch {
      if (!signal.aborted) status.textContent = 'Could not prepare the PNG. Try again.'
    } finally {
      if (!signal.aborted) busy = save.disabled = false
    }
  }

  save.disabled = false
  fit.addEventListener('click', () => frame(false), { signal })
  above.addEventListener('click', () => frame(true), { signal })
  save.addEventListener('click', () => void capture(), { signal })
  back.addEventListener('click', close, { signal })
  dialog.addEventListener(
    'close',
    () => {
      if (!dialog.open) close()
    },
    { signal },
  )
  canvas.addEventListener('webglcontextlost', close, { signal })
  dialog.addEventListener(
    'keydown',
    (event) => {
      event.stopPropagation()
      if (event.ctrlKey || event.metaKey || event.altKey) return
      switch (event.key) {
        case 'Escape':
          event.preventDefault()
          close()
          return
        case 'ArrowLeft':
          orbit.rotateLeft(Math.PI / 24)
          break
        case 'ArrowRight':
          orbit.rotateLeft(-Math.PI / 24)
          break
        case 'ArrowUp':
          orbit.rotateUp(Math.PI / 24)
          break
        case 'ArrowDown':
          orbit.rotateUp(-Math.PI / 24)
          break
        case '+':
        case '=':
          orbit.dollyIn(0.85)
          break
        case '-':
          orbit.dollyOut(0.85)
          break
        default:
          return
      }
      framed = null
      event.preventDefault()
    },
    { signal },
  )
  window.addEventListener('pagehide', close, { signal })
  dialog.showModal()
  // Android Back should dismiss this dialog before navigating away.
  dialog.classList.add('cs-dialog')
  pad.append(canvas)
  return { draw, close }
}
