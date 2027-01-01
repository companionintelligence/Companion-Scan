import { surfaceStream, type Appearance } from './surface-splats.ts'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { FROM_ABOVE_DEG, fitPose } from '../camera-glide.ts'
import type { Offset, Proposal } from './model.ts'

/** Draw only the validated local triangles. The model stays in its native coordinates for export. */
export function makeStage(
  host: HTMLElement,
  proposal: Proposal,
  image: HTMLImageElement,
  pick: (i: number) => void,
  status: (message: string) => void,
) {
  const scene = new THREE.Scene()
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio))
  const canvas = renderer.domElement
  canvas.setAttribute('aria-label', 'Local room model. Drag to orbit or select a component below.')
  const camera = new THREE.PerspectiveCamera(54, 1, 0.005, 100)
  const controls = new OrbitControls(camera, canvas)
  controls.minDistance = 0.06
  controls.maxDistance = 40
  const model = new THREE.Group()
  const atlas = new THREE.Texture(image)
  atlas.flipY = false
  atlas.colorSpace = THREE.SRGBColorSpace
  atlas.generateMipmaps = false
  atlas.minFilter = THREE.LinearFilter
  atlas.needsUpdate = true
  const material = new THREE.MeshBasicMaterial({ map: atlas, side: THREE.DoubleSide })
  const meshes = proposal.parts.map((part) => {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(part.vertices, 3))
    geometry.setAttribute('uv', new THREE.BufferAttribute(part.uv, 2))
    const mesh = new THREE.Mesh(geometry, material)
    mesh.position.fromArray(part.position)
    model.add(mesh)
    return mesh
  })
  const box = new THREE.Box3().setFromObject(model)
  const span = box.getSize(new THREE.Vector3()).length()
  if (!Number.isFinite(span) || span < 1e-6) {
    controls.dispose()
    renderer.dispose()
    material.dispose()
    atlas.dispose()
    meshes.forEach((mesh) => mesh.geometry.dispose())
    throw new Error('Empty model')
  }
  // One preview unit spans the diagonal. This is display normalization, never a claim about physical scale.
  model.scale.setScalar(1 / span)
  model.position.copy(box.getCenter(new THREE.Vector3())).multiplyScalar(-1 / span)
  scene.add(model)
  const highlight = new THREE.Box3Helper(new THREE.Box3(), 0xf6ca71)
  highlight.visible = false
  if (!Array.isArray(highlight.material)) highlight.material.depthTest = false
  highlight.renderOrder = 10
  scene.add(highlight)

  let selected = -1
  let closed = false
  let session: XRSession | null = null
  let outline = !proposal.view
  type Preset = 'fit' | 'top' | 'camera'
  let view: Preset | 'free' = proposal.view ? 'camera' : 'fit'
  const draw = () => {
    if (!closed && !session && !renderer.getContext().isContextLost()) renderer.render(scene, camera)
  }
  let style: Appearance = 'mesh'
  const stream = surfaceStream([{ parts: proposal.parts, meshes, texture: atlas }], draw, n => {
    const counter = document.getElementById('detail-count')
    if (counter) counter.textContent = n ? n.toLocaleString() + ' surface splats · preview only' : ''
  })
  const refresh = () => stream.set(style, [0], Boolean(session))
  const mark = () => {
    highlight.visible = outline && selected !== -1
    if (highlight.visible) highlight.box.setFromObject(meshes[selected]).expandByScalar(0.004)
  }
  const fit = (mode: Preset) => {
    if (session) return
    view = mode
    if (mode === 'camera' && proposal.view) {
      const { eye, up, target, fov, aspect } = proposal.view
      camera.position.fromArray(eye).divideScalar(span).add(model.position)
      controls.target.fromArray(target).divideScalar(span).add(model.position)
      camera.up.fromArray(up)
      const zoom = Math.max(1, aspect / camera.aspect)
      camera.fov = Math.min(
        175,
        THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(fov / 2)) * zoom)),
      )
      camera.updateProjectionMatrix()
      controls.update()
      draw()
      return
    }
    camera.fov = 54
    camera.up.set(0, 1, 0)
    camera.updateProjectionMatrix()
    const bounds = new THREE.Box3().setFromObject(model)
    const pose = fitPose(
      { min: bounds.min.toArray(), max: bounds.max.toArray() },
      { fovDeg: camera.fov, aspect: camera.aspect },
      mode === 'top' ? { x: 0, z: -1 } : undefined,
      mode === 'top' ? FROM_ABOVE_DEG : 24,
    )
    camera.position.set(...pose.position)
    controls.target.set(...pose.target)
    controls.update()
    draw()
  }
  const layout = () => {
    if (closed || session || !host.clientWidth || !host.clientHeight) return
    renderer.setSize(host.clientWidth, host.clientHeight, false)
    camera.aspect = host.clientWidth / host.clientHeight
    camera.updateProjectionMatrix()
    if (view === 'free') draw()
    else fit(view)
  }
  const resize = new ResizeObserver(layout)
  resize.observe(host)
  controls.addEventListener('change', () => { stream.interact(); draw() })
  controls.addEventListener('start', () => {
    view = 'free'
  })
  const start = new THREE.Vector2()
  canvas.onpointerdown = (event) => start.set(event.clientX, event.clientY)
  canvas.onpointerup = (event) => {
    if (session || !event.isPrimary || start.distanceTo(new THREE.Vector2(event.clientX, event.clientY)) > 5)
      return
    const rect = canvas.getBoundingClientRect()
    const ray = new THREE.Raycaster()
    ray.setFromCamera(
      new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        1 - ((event.clientY - rect.top) / rect.height) * 2,
      ),
      camera,
    )
    const hit = ray.intersectObjects(meshes, false)[0]
    if (!hit) return
    const index = meshes.indexOf(hit.object as (typeof meshes)[number])
    if (proposal.parts[index]?.editable) pick(index)
    else status('This surface is fixed. Choose a movable component from the list.')
  }
  canvas.addEventListener('webglcontextlost', () =>
    status('3D paused. You can still export the current proposal.'),
  )
  canvas.addEventListener('webglcontextrestored', () => {
    layout()
    status('3D restored.')
  })

  // A tabletop view only. Never request passthrough, camera access or a real-world anchor.
  async function enter() {
    if (!navigator.xr || session || closed) return
    const vr = await navigator.xr.requestSession('immersive-vr')
    if (closed) {
      await vr.end()
      return
    }
    session = vr
    refresh()
    const previous = model.position.clone()
    const center = new THREE.Box3().setFromObject(model).getCenter(new THREE.Vector3())
    model.position.sub(center).add(new THREE.Vector3(0, -0.23, -1.4))
    mark()
    const restore = () => {
      if (session !== vr) return
      session = null
      refresh()
      if (closed) return
      renderer.setAnimationLoop(null)
      renderer.xr.enabled = false
      model.position.copy(previous)
      mark()
      controls.enabled = true
      layout()
    }
    vr.addEventListener('end', () => queueMicrotask(restore), { once: true })
    controls.enabled = false
    renderer.xr.enabled = true
    renderer.xr.setReferenceSpaceType('local')
    try {
      const eyes = new THREE.PerspectiveCamera(60, 1, 0.01, 50)
      await renderer.xr.setSession(vr)
      if (session === vr && !closed) renderer.setAnimationLoop(() => renderer.render(scene, eyes))
    } catch (error) {
      await vr.end().catch(() => {})
      restore()
      throw error
    }
  }
  return {
    span,
    style(next: Appearance) { style = next; refresh() },
    fit,
    enter,
    outline(visible: boolean) {
      outline = visible
      mark()
      draw()
    },
    attach() {
      host.replaceChildren(canvas)
      layout()
    },
    update(index: number, offsets: Offset[]) {
      stream.interact()
      selected = index
      meshes.forEach((mesh, i) =>
        mesh.position.fromArray(proposal.parts[i].position).add(new THREE.Vector3(...offsets[i])),
      )
      mark()
      draw()
    },
    dispose() {
      closed = true
      resize.disconnect()
      renderer.setAnimationLoop(null)
      void session?.end().catch(() => {})
      controls.dispose()
      stream.dispose()
      highlight.dispose()
      material.dispose()
      atlas.dispose()
      meshes.forEach((mesh) => mesh.geometry.dispose())
      renderer.dispose()
      canvas.remove()
    },
  }
}
