import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { Plan } from './guideChannel.ts'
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
      if (node instanceof THREE.Line || node instanceof THREE.Mesh) {
        node.geometry.dispose()
        for (const m of [node.material].flat()) m.dispose()
      }
    })
    geometry.clear()
  }
  let span = 4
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
  function show(visit: Visit, plan: Plan | undefined, focus: string | null) {
    clear()
    const points = visit.objects.filter((o) => o.confirmed && o.positionM)
    const coords = plan
      ? plan.outlines.flat().map(([x, z]) => new THREE.Vector3(x, 0, z))
      : points.map((o) => new THREE.Vector3(...o.positionM!))
    const box = new THREE.Box3().setFromPoints(coords)
    const centre = box.getCenter(new THREE.Vector3())
    if (!plan && !box.isEmpty()) centre.y = box.min.y - 0.4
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
    if (plan) {
      for (const path of plan.outlines) {
        const outline = path.map(([x, z]) => relative(x, z))
        const shape = new THREE.Shape(outline.map((p) => new THREE.Vector2(p.x, -p.z)))
        const floor = new THREE.Mesh(
          new THREE.ShapeGeometry(shape),
          new THREE.MeshStandardMaterial({ color: 0x255560, side: THREE.DoubleSide, roughness: 0.94 }),
        )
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
    root.position.set(-Math.min(1.1, span * 0.19), 0, Math.min(0.7, span * 0.1))
    home()
  }
  const ray = new THREE.Raycaster()
  const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
  function place(e: PointerEvent) {
    const r = canvas.getBoundingClientRect()
    ray.setFromCamera(
      new THREE.Vector2((2 * (e.clientX - r.left)) / r.width - 1, 1 - (2 * (e.clientY - r.top)) / r.height),
      camera,
    )
    const point = ray.ray.intersectPlane(ground, new THREE.Vector3())
    if (point && point.length() <= span + 2) root.position.copy(point)
  }
  return {
    home,
    meet,
    show,
    place,
    frame() {
      orbit.update()
      root.rotation.y = Math.atan2(camera.position.x - root.position.x, camera.position.z - root.position.z)
      renderer.render(scene, camera)
    },
    dispose() {
      resize.disconnect()
      orbit.dispose()
      clear()
      renderer.clear()
      renderer.dispose()
      canvas.remove()
    },
  }
}
