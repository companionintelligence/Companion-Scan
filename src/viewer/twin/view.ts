import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { makeFloor, makePiece, release } from './pieces.ts'
import type { Kind, Scene, Triple } from './types.ts'

const kinds: Kind[] = ['book', 'chair', 'table']
const clamp = THREE.MathUtils.clamp

function selection() {
  const group = new THREE.Group()
  const ring = (inner: number, outer: number, color: number) => {
    const band = new THREE.Mesh(new THREE.RingGeometry(inner, outer, 80),
      new THREE.MeshBasicMaterial({ color, depthWrite: false, transparent: true }))
    band.renderOrder = 2 + group.children.length
    band.rotation.x = -Math.PI / 2
    group.add(band)
  }
  ring(.92, 1.01, 0xfffdf9)
  ring(.942, .992, 0x078879)
  return group
}

/** A local illustration in Scan's Y-up frame. Only the caller updates the model.
 * Keep the first framing throughout a move, including when the table moves. */
export function createTwinView(host: HTMLElement, select: (kind: Kind) => void,
  move?: (kind: Kind, x: number, z: number) => void) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'low-power' })
  const canvas = renderer.domElement
  canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;cursor:grab'
  canvas.setAttribute('aria-label', '3D layout. Tap to select. Drag the background to orbit. Pinch or scroll to zoom.')
  host.append(canvas)
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0xedece6)
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .1, 40)
  const controls = new OrbitControls(camera, canvas)
  controls.enablePan = false
  controls.minZoom = .35
  controls.maxZoom = 4
  controls.minPolarAngle = .12
  controls.maxPolarAngle = Math.PI * .424

  const sun = new THREE.DirectionalLight(0xfff6e8, 1.94)
  sun.position.set(-3, 7, 4)
  sun.castShadow = true
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap
  sun.shadow.autoUpdate = false
  sun.shadow.mapSize.set(768, 768)
  sun.shadow.normalBias = .003
  sun.shadow.bias = -.00022
  sun.shadow.radius = 2.65
  sun.shadow.intensity = .56
  const fill = new THREE.DirectionalLight(0xe0edff, .82)
  fill.position.set(3, 2, -3)
  const floor = makeFloor()
  const halo = selection()
  scene.add(floor, halo, sun, fill, new THREE.HemisphereLight(0xfffefd, 0xffe2cc, 1.39))

  const pieces = {} as Triple<ReturnType<typeof makePiece>>
  let origin: THREE.Vector3 | undefined
  let initialWidth = 1, initialHeight = 1
  const box = new THREE.Box3(), size = new THREE.Vector3()
  let closed = false
  let pending = 0
  let width = 0, height = 0

  function paint() {
    pending = 0
    if (closed || !origin || document.hidden || renderer.getContext().isContextLost()) return
    const w = canvas.clientWidth, h = canvas.clientHeight
    if (!w || !h) return
    if (w !== width || h !== height) {
      width = w
      height = h
      const ratio = Math.min(devicePixelRatio, 2, Math.sqrt(1_400_000 / (w * h)))
      renderer.setDrawingBufferSize(w, h, ratio)
    }
    // Keep the first target and manual zoom. Widen only when a moved piece
    // would leave the frame. Keep drag projection stable until release.
    if (!drag) {
      camera.updateMatrixWorld()
      let top = Math.max(initialHeight, initialWidth * h / w) * .61
      for (const kind of kinds) {
        const piece = pieces[kind]
        box.setFromCenterAndSize(piece.group.position, size.fromArray(piece.dimensions))
        box.applyMatrix4(camera.matrixWorldInverse)
        top = Math.max(top, Math.max(-box.min.x, box.max.x) * h / w * 1.09, Math.max(-box.min.y, box.max.y) * 1.09)
      }
      camera.top = top
      camera.right = top * w / h
      camera.left = -camera.right
      camera.bottom = -camera.top
      camera.updateProjectionMatrix()
    }
    renderer.render(scene, camera)
  }
  function refresh() {
    if (!pending && !closed) pending = requestAnimationFrame(paint)
  }
  const resize = new ResizeObserver(refresh)
  resize.observe(canvas)
  const events = new AbortController()
  const options = { signal: events.signal }
  controls.addEventListener('change', refresh)
  document.addEventListener('visibilitychange', refresh, options)
  canvas.addEventListener('webglcontextrestored', () => {
    sun.shadow.needsUpdate = true
    refresh()
  }, options)

  function frame(state: Scene) {
    const [x, , z] = state.positionsM.table
    origin = new THREE.Vector3(x, state.floorY, z)
    const direction = new THREE.Vector3(1.05, 1, .76).setLength(9)
    camera.position.copy(direction)
    camera.lookAt(0, 0, 0)
    camera.updateMatrixWorld()
    const image = new THREE.Box3()
    for (const kind of kinds) {
      const centre = new THREE.Vector3(...state.positionsM[kind]).sub(origin)
      box.setFromCenterAndSize(centre, size.fromArray(state.sizesM[kind]))
      image.union(box.applyMatrix4(camera.matrixWorldInverse))
    }
    initialWidth = image.max.x - image.min.x
    initialHeight = image.max.y - image.min.y
    image.getCenter(controls.target).applyMatrix4(camera.matrixWorld)
    camera.position.copy(direction).add(controls.target)
    controls.update()
  }

  function update(state: Scene, selected: Kind) {
    if (closed) return
    if (!origin) frame(state)
    floor.position.y = state.floorY - origin!.y
    for (const kind of kinds) {
      const dimensions = state.sizesM[kind]
      let piece = pieces[kind]
      if (!piece || dimensions.some((n, i) => piece.dimensions[i] !== n)) {
        if (piece) {
          scene.remove(piece.group)
          release(piece.group)
        }
        piece = pieces[kind] = makePiece(kind, dimensions)
        scene.add(piece.group)
      }
      piece.group.position.set(...state.positionsM[kind]).sub(origin!)
      // A raised book has no false contact patch suspended above the floor.
      const y = state.positionsM[kind][1] - dimensions[1] / 2
      const top = state.positionsM.table[1] + state.sizesM.table[1] / 2
      piece.contact.visible = Math.abs(y - state.floorY) < .003 || (kind === 'book' && Math.abs(y - top) < .003)
      if (kind === selected) {
        const [w, h, d] = dimensions
        const margin = kind === 'book' ? .052 : .09
        halo.scale.set(w * .62 + margin, 1, d * .62 + margin)
        halo.position.copy(piece.group.position)
        halo.position.y -= h / 2 - .004
      }
    }
    sun.shadow.needsUpdate = true
    refresh()
  }

  const ray = new THREE.Raycaster()
  const pointer = new THREE.Vector2()
  function point(event: PointerEvent) {
    const rect = canvas.getBoundingClientRect()
    pointer.set((event.clientX - rect.left) * 2 / rect.width - 1, 1 - (event.clientY - rect.top) * 2 / rect.height)
    ray.setFromCamera(pointer, camera)
  }
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
  const ground = new THREE.Vector3()
  let drag: { id: number; kind: Kind; offset: THREE.Vector3; x: number; y: number; started: boolean } | undefined
  // Let OrbitControls own empty space. A pointer on a solid belongs exclusively
  // to the object until released, cancelled or lost to the browser.
  canvas.addEventListener('pointerdown', e => {
    if (!origin || e.button !== 0 || !width) return
    if (drag) { e.stopImmediatePropagation(); return }
    if (!e.isPrimary) return
    point(e)
    const hit = ray.intersectObjects(kinds.map(k => pieces[k].solids), true)[0]
    if (!hit || !ray.ray.intersectPlane(plane, ground)) return
    const kind: Kind = hit.object.userData.kind
    e.stopImmediatePropagation()
    canvas.setPointerCapture(e.pointerId)
    const offset = pieces[kind].group.position.clone().sub(ground)
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, kind, offset, started: false }
    canvas.style.cursor = 'grabbing'
    select(kind)
  }, { ...options, capture: true })
  canvas.addEventListener('pointermove', e => {
    if (!drag || drag.id !== e.pointerId || !move || !origin) return
    if (!drag.started && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return
    drag.started = true
    point(e)
    if (!ray.ray.intersectPlane(plane, ground)) return
    ground.add(drag.offset)
    const [w, , d] = pieces[drag.kind].dimensions
    const x = 2.8 - w / 2, z = 2.8 - d / 2
    move(drag.kind, origin.x + clamp(ground.x, -x, x), origin.z + clamp(ground.z, -z, z))
  }, options)
  function end(e: PointerEvent) {
    if (drag?.id !== e.pointerId) return
    drag = undefined
    canvas.style.cursor = 'grab'
    refresh()
  }
  canvas.addEventListener('pointerup', end, options)
  canvas.addEventListener('pointercancel', end, options)
  canvas.addEventListener('lostpointercapture', end, options)
  function dispose() {
    if (closed) return
    closed = true
    if (pending) cancelAnimationFrame(pending)
    resize.disconnect()
    events.abort()
    controls.removeEventListener('change', refresh)
    controls.dispose()
    release(scene)
    sun.shadow.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
    canvas.remove()
  }
  return { update, dispose }
}
