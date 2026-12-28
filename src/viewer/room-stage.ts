import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { Row, View, Point } from './replay-model.ts'

/** A small local scene of evidence markers. Both views keep the same physical scale and centre. */
export function roomStage(host: HTMLElement, rows: Row[], select: (row: Row) => void, advance: () => void) {
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true })
  const canvas = renderer.domElement
  canvas.setAttribute('aria-label', '3D sighting positions. Drag to orbit, pinch or scroll to zoom.')
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio))
  host.prepend(canvas)
  const camera = new THREE.PerspectiveCamera(37, 1, 0.01, 100)
  const scene = new THREE.Scene()
  const controls = new OrbitControls(camera, canvas)
  controls.enablePan = false
  controls.minDistance = 0.7
  controls.maxDistance = 12
  controls.maxPolarAngle = Math.PI * 0.49
  const points = rows.flatMap(r => [r.before, r.after].flatMap(o => o?.positionM ? [new THREE.Vector3(...o.positionM)] : []))
  const bounds = new THREE.Box3().setFromPoints(points)
  const centre = bounds.getCenter(new THREE.Vector3())
  const span = Math.max(1, bounds.getSize(new THREE.Vector3()).length())
  const toScene = (p: Point) => new THREE.Vector3(...p).sub(centre).divideScalar(span)
  const ground = (bounds.min.y - centre.y) / span - 0.085
  const model = new THREE.Group()
  scene.add(model)
  const grid = new THREE.GridHelper(2.4, 24, 0x5a9095, 0x29535a)
  grid.position.y = ground
  model.add(grid)
  scene.add(new THREE.HemisphereLight(0xffffff, 0x438495, 1.95))
  const sun = new THREE.DirectionalLight(0xfff8e2, 2.1)
  sun.position.set(2, 4, 3)
  scene.add(sun)
  const data = new THREE.Group()
  model.add(data)
  const clear = (object: THREE.Object3D) => {
    object.traverse(piece => {
      if (piece instanceof THREE.Mesh || piece instanceof THREE.Line || piece instanceof THREE.Sprite) {
        if (!(piece instanceof THREE.Sprite)) piece.geometry.dispose()
        for (const m of [piece.material].flat()) {
          if (m instanceof THREE.SpriteMaterial) m.map?.dispose()
          m.dispose()
        }
      }
    })
    object.clear()
  }
  const targets: THREE.Object3D[] = []
  const ray = new THREE.Raycaster()
  let closed = false
  let running = false
  const paint = () => { if (!closed && !running) renderer.render(scene, camera) }
  // The WebXR capability probe can switch GPUs. A restored on-demand renderer
  // has a fresh, empty draw buffer even when the viewport has not resized.
  const unavailable = document.createElement('span')
  unavailable.textContent = '3D paused. The recorded positions are still available.'
  const lost = () => {
    canvas.style.visibility = 'hidden'
    host.append(unavailable)
  }
  const refresh = () => {
    if (closed || renderer.getContext().isContextLost()) return
    unavailable.remove()
    canvas.style.visibility = ''
    paint()
  }
  canvas.addEventListener('webglcontextlost', lost)
  canvas.addEventListener('webglcontextrestored', refresh)
  document.addEventListener('visibilitychange', refresh)
  const reset = () => {
    camera.position.set(1.25, 1.1, 2.05)
    controls.target.set(0, -0.06, 0)
    controls.update()
    paint()
  }
  const resize = new ResizeObserver(() => {
    if (running || closed || !host.clientWidth || !host.clientHeight) return
    camera.aspect = host.clientWidth / host.clientHeight
    camera.updateProjectionMatrix()
    renderer.setSize(host.clientWidth, host.clientHeight, false)
    paint()
  })
  resize.observe(host)
  controls.addEventListener('change', paint)
  reset()
  const line = (a: THREE.Vector3, b: THREE.Vector3, color: number, dashed = false) => {
    const m = dashed ? new THREE.LineDashedMaterial({ color, dashSize: 0.028, gapSize: 0.017 }) : new THREE.LineBasicMaterial({ color })
    const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), m)
    l.computeLineDistances()
    data.add(l)
  }
  const title = (point: THREE.Vector3, text: string) => {
    const surface = document.createElement('canvas')
    surface.width = 768
    surface.height = 96
    const ctx = surface.getContext('2d')!
    ctx.fillStyle = '#06262d'
    ctx.beginPath()
    ctx.roundRect(0, 0, 768, 96, 38)
    ctx.fill()
    ctx.fillStyle = '#f5ffff'
    ctx.font = '600 43px sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText(text, 384, 63, 700)
    const map = new THREE.CanvasTexture(surface)
    map.colorSpace = THREE.SRGBColorSpace
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthTest: false }))
    sprite.scale.set(0.84, 0.105, 1)
    sprite.position.copy(point)
    sprite.position.y += 0.2
    sprite.renderOrder = 10
    data.add(sprite)
  }
  const draw = (current: Row, view: View) => {
    clear(data)
    targets.length = 0
    for (const row of rows) {
      const selected = current === row
      const a = row.before?.positionM, b = row.after?.positionM
      const merged = view === 'both' && a && b && !row.moved && toScene(a).distanceTo(toScene(b)) < 0.003
      if (selected && (row.moved || row.status === 'estimated') && view === 'both' && a && b) {
        line(toScene(a), toScene(b), 0xf1eee0, true)
      }
      for (const side of ['before', 'after'] as const) {
        if ((view !== 'both' && view !== side) || (side === 'before' && merged)) continue
        const xyz = row[side]?.positionM
        if (!xyz) continue
        const p = toScene(xyz)
        const color = merged ? 0xd1dadd : side === 'before' ? 0xffb562 : 0x50e4c0
        const size = selected ? 0.044 : 0.026
        const sphere = new THREE.Mesh(new THREE.SphereGeometry(size, 20, 12),
          new THREE.MeshStandardMaterial({ color, roughness: 0.4, emissive: color, emissiveIntensity: selected ? 0.35 : 0.1 }))
        sphere.position.copy(p)
        sphere.userData.row = row
        data.add(sphere)
        targets.push(sphere)
        line(p, new THREE.Vector3(p.x, ground, p.z), selected ? color : 0x597578)
        const ring = new THREE.Mesh(new THREE.RingGeometry(size * 1.65, size * 1.86, 32),
          new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }))
        ring.rotation.x = -Math.PI / 2
        ring.position.set(p.x, ground + 0.002, p.z)
        data.add(ring)
      }
    }
    const anchor = view === 'before' ? current.before : view === 'after' ? current.after : current.after ?? current.before
    if (anchor?.positionM) title(toScene(anchor.positionM), current.label + ' · ' +
      (view === 'both' ? current.summary : view === 'before' ? 'Earlier' : 'Later'))
    else title(new THREE.Vector3(), current.label + ' · No sighting')
    paint()
  }
  const start = new THREE.Vector2()
  canvas.onpointerdown = e => start.set(e.clientX, e.clientY)
  canvas.onpointerup = e => {
    if (running || start.distanceTo(new THREE.Vector2(e.clientX, e.clientY)) > 5) return
    const box = canvas.getBoundingClientRect()
    ray.setFromCamera(new THREE.Vector2((e.clientX - box.left) / box.width * 2 - 1, 1 - (e.clientY - box.top) / box.height * 2), camera)
    const hit = ray.intersectObjects(targets, false)[0]
    if (hit) select(hit.object.userData.row as Row)
  }
  // An immersive tabletop, not a physical room anchor. No camera or microphone access.
  const enter = async () => {
    if (!navigator.xr || running || closed) return
    const session = await navigator.xr.requestSession('immersive-vr')
    if (closed) { await session.end(); return }
    renderer.xr.enabled = true
    renderer.xr.setReferenceSpaceType('local')
    const restore = () => {
      running = false
      if (closed) return
      renderer.setAnimationLoop(null)
      model.position.set(0, 0, 0)
      renderer.xr.enabled = false
      controls.enabled = true
      reset()
    }
    session.addEventListener('end', restore, { once: true })
    session.addEventListener('select', () => { if (!closed) advance() })
    try {
      controls.enabled = false
      model.position.set(0, -0.2, -1.55)
      camera.position.set(0, 0, 0)
      camera.quaternion.identity()
      running = true
      await renderer.xr.setSession(session)
      if (closed) { await session.end(); return }
      renderer.setAnimationLoop(() => renderer.render(scene, camera))
    } catch (e) {
      await session.end().catch(() => {})
      restore()
      throw e
    }
  }
  return { draw, reset, enter, gridM: span / 10, dispose() {
    closed = true
    resize.disconnect()
    canvas.removeEventListener('webglcontextlost', lost)
    canvas.removeEventListener('webglcontextrestored', refresh)
    document.removeEventListener('visibilitychange', refresh)
    unavailable.remove()
    renderer.setAnimationLoop(null)
    void renderer.xr.getSession()?.end().catch(() => {})
    controls.dispose()
    clear(model)
    renderer.dispose()
    canvas.remove()
  } }
}
