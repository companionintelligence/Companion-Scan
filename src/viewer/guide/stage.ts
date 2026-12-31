import { proposalLayer } from './proposalLayer.ts'
import type { Proposal } from './design.ts'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { roomSurface, type Mesh } from './reconstruction-geometry.ts'
import type { Plan, Point } from './guideChannel.ts'
import type { Visit } from './spatialVisits.ts'

/** Floor sketches and surveyed landmarks have independent frames. Never fit them to each other. */
export function stage(canvas: HTMLCanvasElement, root: THREE.Group) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false })
  renderer.setPixelRatio(Math.min(2, devicePixelRatio))
  renderer.outputColorSpace = THREE.SRGBColorSpace
  const camera = new THREE.PerspectiveCamera(43, 1, 0.02, 3000)
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x0d2531)
  const orbit = new OrbitControls(camera, canvas)
  orbit.maxPolarAngle = Math.PI * 0.498
  orbit.enableDamping = true
  orbit.minDistance = 0.45
  const geometry = new THREE.Group()
  const key = new THREE.DirectionalLight(0xfff2df, 2.4)
  key.position.set(2, 4, 4)
  const rim = new THREE.DirectionalLight(0xc7ebff, 1.6)
  rim.position.set(-2, 3, -3)
  scene.add(root, geometry, key, rim, new THREE.HemisphereLight(0xfffdf6, 0x92bbcc, 1.9))
  const resize = new ResizeObserver(() => {
    const w = canvas.clientWidth,
      h = canvas.clientHeight
    if (!w || !h) return
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
  })
  resize.observe(canvas)
  const clear = () => {
    geometry.traverse((node) => {
      if (node instanceof THREE.Line || node instanceof THREE.Mesh || node instanceof THREE.LineSegments) {
        node.geometry.dispose()
        for (const m of [node.material].flat()) m.dispose()
      }
    })
    geometry.clear()
  }
  // A single shadow pass per proposal change. Never project staging light
  // into the headset or onto a reconstruction.
  let planFloor: THREE.MeshStandardMaterial | undefined
  renderer.shadowMap.type = THREE.PCFShadowMap
  key.shadow.mapSize.set(1024, 1024)
  key.shadow.normalBias = 0.012
  key.shadow.bias = -0.0002
  key.shadow.radius = 2.5
  key.shadow.autoUpdate = false
  const proposals = proposalLayer(scene, 'editor')
  function propose(snapshot?: Proposal) {
    const staged = !!snapshot?.furnished && !!planFloor
    planFloor?.color.setHex(staged ? 0xb89c80 : 0x255560)
    key.castShadow = renderer.shadowMap.enabled = staged
    if (staged) {
      const half = Math.min(60, span * 0.65 + 1)
      Object.assign(key.shadow.camera, { left: -half, right: half, bottom: -half, top: half, far: half * 5 })
      key.shadow.camera.updateProjectionMatrix()
      key.position.set(-0.86, 1.55, 1).multiplyScalar(half)
      key.shadow.needsUpdate = true
    } else key.position.set(2, 4, 4)
    proposals.replace(snapshot)
    if (snapshot) proposals.place(new THREE.Matrix4().makeTranslation(-centre.x, 0, -centre.z).elements)
  }
  let span = 4
  const centre = new THREE.Vector3()
  const pins = new THREE.Group()
  scene.add(pins)
  function clearPins() {
    for (const pin of pins.children) {
      if (pin instanceof THREE.Sprite) {
        pin.material.map?.dispose()
        pin.material.dispose()
      }
    }
    pins.clear()
  }
  function resetGuidePosition() {
    root.position.set(-Math.min(1.1, span * 0.19), 0, Math.min(0.7, span * 0.1))
  }
  function mark(marks: Point[], position: Point | null, resetPosition = false) {
    clearPins()
    for (const [index, [x, z]] of marks.entries()) {
      const card = document.createElement('canvas')
      card.width = card.height = 90
      const ctx = card.getContext('2d')!
      ctx.beginPath()
      ctx.arc(45, 45, 40, 0, Math.PI * 2)
      ctx.fillStyle = ['#ffe4a1', '#b1f4fc', '#eac4ff'][index]
      ctx.fill()
      ctx.lineWidth = 5
      ctx.strokeStyle = '#062333'
      ctx.stroke()
      ctx.font = 'bold 50px system-ui'
      ctx.textAlign = 'center'
      ctx.fillStyle = '#062333'
      ctx.fillText(String(index + 1), 45, 62)
      const texture = new THREE.CanvasTexture(card)
      texture.colorSpace = THREE.SRGBColorSpace
      const pin = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: texture,
          depthTest: false,
          depthWrite: false,
          sizeAttenuation: false,
        }),
      )
      pin.scale.setScalar(0.068)
      pin.renderOrder = 900
      pin.position.set(x - centre.x, 0.04, z - centre.z)
      pins.add(pin)
    }
    if (position) root.position.set(position[0] - centre.x, 0, position[1] - centre.z)
    // Clearing a design placement must also clear the previous saved spot in
    // the editor. Ordinary room reviews can still retain a temporary move.
    else if (resetPosition) resetGuidePosition()
  }
  function overhead() {
    orbit.target.set(0, 0, 0)
    const distance = Math.max(2.5, span * 1.52) / Math.max(0.25, Math.min(1, camera.aspect))
    camera.position.set(0, distance, 0.001)
    orbit.update()
    camera.updateMatrixWorld()
  }
  function home() {
    const d = Math.max(3.5, span * 1.42) / Math.min(1, Math.max(0.48, camera.aspect))
    orbit.target.set(0, 0.62, 0)
    camera.position.set(0.46 * d, 0.6 * d, 0.84 * d)
    orbit.update()
  }
  function meet() {
    const feet = root.position
    orbit.target.copy(feet).y += 1.36
    camera.position.copy(feet).add(new THREE.Vector3(0.4, 1.5, 1.6))
    orbit.update()
  }
  function show(visit: Visit, plan: Plan | undefined, focus: string | null, mesh?: Mesh) {
    clearPins()
    clear()
    planFloor = undefined
    const points = visit.objects.filter((o) => o.confirmed && o.positionM)
    const coords = plan
      ? plan.outlines.flat().map(([x, z]) => new THREE.Vector3(x, 0, z))
      : points.map((o) => new THREE.Vector3(...o.positionM!))
    const surface = mesh ? roomSurface(mesh) : undefined
    const box = surface?.geometry.boundingBox ?? new THREE.Box3().setFromPoints(coords)
    box.getCenter(centre)
    if (surface) centre.y = 0
    else if (!plan && !box.isEmpty()) centre.y = box.min.y - 0.4
    span = Math.max(2.25, box.getSize(new THREE.Vector3()).length())
    const grid = new THREE.GridHelper(
      Math.ceil(span + 4),
      Math.min(120, Math.ceil(span + 4) * 2),
      0x36747c,
      0x244557,
    )
    grid.position.y = -0.015
    geometry.add(grid)
    const relative = (x: number, z: number, y = 0) => new THREE.Vector3(x - centre.x, y, z - centre.z)
    function line(pts: THREE.Vector3[], color: number) {
      const wire = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineBasicMaterial({ color }),
      )
      geometry.add(wire)
    }
    if (surface) {
      surface.position.set(-centre.x, 0, -centre.z)
      geometry.add(surface)
    } else if (plan) {
      if (plan.outlines.length)
        planFloor = new THREE.MeshStandardMaterial({
          color: 0x255560,
          side: THREE.DoubleSide,
          roughness: 0.94,
        })
      for (const path of plan.outlines) {
        const outline = path.map(([x, z]) => relative(x, z))
        const shape = new THREE.Shape(outline.map((p) => new THREE.Vector2(p.x, -p.z)))
        const floor = new THREE.Mesh(new THREE.ShapeGeometry(shape), planFloor)
        floor.receiveShadow = true
        floor.rotation.x = -Math.PI / 2
        geometry.add(floor)
        line([...outline, outline[0]], 0x75f9d4)
      }
      for (const [x, z, a, b] of plan.walls) {
        const width = Math.hypot(a - x, b - z)
        if (!width) continue
        const wall = new THREE.Mesh(
          new THREE.BoxGeometry(width, 1.15, 0.035),
          new THREE.MeshStandardMaterial({
            color: 0x85cdd3,
            transparent: true,
            opacity: 0.32,
            depthWrite: false,
          }),
        )
        wall.rotation.y = -Math.atan2(b - z, a - x)
        wall.position.copy(relative((x + a) / 2, (z + b) / 2, 0.575))
        geometry.add(wall)
        line([relative(x, z), relative(x, z, 1.15), relative(a, b, 1.15), relative(a, b)], 0x92c7de)
      }
      for (const [x, z, a, b] of plan.openings) line([relative(x, z, 0.04), relative(a, b, 0.04)], 0xffbc71)
    } else {
      for (const o of points) {
        const p = new THREE.Vector3(...o.positionM!).sub(centre)
        const selected = o.objectId === focus
        const radius = Math.min(0.11, span * 0.021) * (selected ? 1.65 : 1)
        const marker = new THREE.Mesh(
          new THREE.SphereGeometry(radius),
          new THREE.MeshStandardMaterial({ color: selected ? 0xffac52 : 0x58f1cc }),
        )
        marker.position.copy(p)
        geometry.add(marker)
        line([new THREE.Vector3(p.x, 0, p.z), p], selected ? 0xffbc71 : 0x568eab)
      }
    }
    resetGuidePosition()
    home()
  }
  const ray = new THREE.Raycaster()
  const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
  function groundPoint(e: PointerEvent): Point | null {
    const r = canvas.getBoundingClientRect()
    ray.setFromCamera(
      new THREE.Vector2((2 * (e.clientX - r.left)) / r.width - 1, 1 - (2 * (e.clientY - r.top)) / r.height),
      camera,
    )
    const point = ray.ray.intersectPlane(ground, new THREE.Vector3())
    if (!point || point.length() > span + 2) return null
    return [Math.round((point.x + centre.x) * 1000) / 1000, Math.round((point.z + centre.z) * 1000) / 1000]
  }
  function place(e: PointerEvent) {
    const p = groundPoint(e)
    if (p) root.position.set(p[0] - centre.x, 0, p[1] - centre.z)
  }
  return {
    propose,
    home,
    meet,
    show,
    place,
    groundPoint,
    mark,
    overhead,
    frame() {
      orbit.update()
      root.rotation.y = Math.atan2(camera.position.x - root.position.x, camera.position.z - root.position.z)
      renderer.render(scene, camera)
    },
    dispose() {
      clearPins()
      proposals.dispose()
      resize.disconnect()
      orbit.dispose()
      clear()
      key.shadow.dispose()
      renderer.clear()
      renderer.dispose()
      canvas.remove()
    },
  }
}
