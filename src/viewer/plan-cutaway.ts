/** Local metric preview. Rebuild on revision change. Keep the underlying scan and its renderer untouched. */
import * as THREE from 'three'
import { hostOffset, hostWall, type ReviewPlan } from '../shared/floor-plan-review.ts'

export function cutaway(canvas: HTMLCanvasElement) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true })
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
  const scene = new THREE.Scene()
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100000)
  scene.add(new THREE.HemisphereLight(0xfffbf6, 0xb5bfc8, 1.95))
  const light = new THREE.DirectionalLight(0xfff7de, 2.1)
  light.position.set(-4, 8, 5)
  scene.add(light)
  const group = new THREE.Group()
  scene.add(group)
  const materials = [0xe9dfcd, 0xf8faf8, 0x98ccc9, 0xb3d4ea].map(
    (color) => new THREE.MeshStandardMaterial({ color, side: THREE.DoubleSide }),
  )
  const trim = new THREE.LineBasicMaterial({ color: 0x82918f, transparent: true, opacity: 0.5 })
  const center = new THREE.Vector3()
  let size = 1,
    yaw = 0.55,
    pitch = 0.87,
    scale = 1
  function clear() {
    for (const obj of group.children)
      if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) obj.geometry.dispose()
    group.clear()
  }
  function add(g: THREE.BufferGeometry, index: number) {
    group.add(new THREE.Mesh(g, materials[index]), new THREE.LineSegments(new THREE.EdgesGeometry(g), trim))
  }
  function draw() {
    if (!canvas.clientWidth || !canvas.clientHeight) return
    const w = canvas.clientWidth,
      h = canvas.clientHeight
    renderer.setSize(w, h, false)
    const k = size / Math.min(w, h) / scale
    Object.assign(camera, { left: -w * k, right: w * k, bottom: -h * k, top: h * k })
    camera.position
      .set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch))
      .multiplyScalar(size * 4)
      .add(center)
    camera.lookAt(center)
    camera.updateProjectionMatrix()
    renderer.render(scene, camera)
  }
  function update(plan: ReviewPlan) {
    clear()
    for (const [i, room] of plan.rooms.entries()) {
      const outline = new THREE.Shape(room.polygon.map(([x, y]) => new THREE.Vector2(x, y)))
      add(new THREE.ShapeGeometry(outline).rotateX(-Math.PI / 2), i % 2 ? 2 : 0)
    }
    const base = plan.floorZ ?? 0
    for (const [i, w] of plan.walls.entries()) {
      const dx = w.x2 - w.x1,
        dy = w.y2 - w.y1,
        len = Math.hypot(dx, dy)
      const top = (w.topZ ?? plan.ceilingZ ?? base + 2.5) - base,
        bottom = (w.bottomZ ?? base) - base
      const piece = (start: number, end: number, b: number, t: number, mat = 1) => {
        if (end - start < 0.001 || t - b < 0.001) return
        const mid = (start + end) / (2 * len)
        const g = new THREE.BoxGeometry(end - start, t - b, mat === 3 ? 0.025 : 0.09)
        g.rotateY(Math.atan2(dy, dx)).translate(w.x1 + dx * mid, (t + b) / 2, -w.y1 - dy * mid)
        add(g, mat)
      }
      const openings = (plan.openings ?? [])
        .filter((o) => hostWall(o) === i)
        .map((o) => {
          const start = hostOffset(w, o)
          const end = start + ('width' in o ? o.width : o.widthM)
          const sill = 'bottomZ' in o ? o.bottomZ - base : o.kind === 'window' ? 0.9 : 0
          const lintel = 'topZ' in o ? o.topZ - base : 2.1
          return {
            start: Math.max(0, start),
            end: Math.min(len, end),
            lo: Math.max(bottom, sill),
            hi: Math.min(top, lintel),
            glass: o.kind === 'window',
          }
        })
        .filter((o) => o.start < o.end && o.lo < o.hi)
      const cuts = [0, len, ...openings.flatMap((o) => [o.start, o.end])].sort((a, b) => a - b)
      for (let j = 1; j < cuts.length; j++) {
        const a = cuts[j - 1],
          b = cuts[j]
        let level = bottom
        for (const o of openings.filter((o) => o.start < b && o.end > a).sort((a, b) => a.lo - b.lo)) {
          piece(a, b, level, o.lo)
          if (o.glass) piece(a, b, o.lo, o.hi, 3)
          level = Math.max(o.hi, level)
        }
        piece(a, b, level, top)
      }
    }
    const bounds = new THREE.Box3().setFromObject(group)
    size = bounds.getBoundingSphere(new THREE.Sphere()).radius * 1.08
    bounds.getCenter(center)
    draw()
  }
  let origin: { id: number; x: number; y: number } | null = null
  canvas.onpointerdown = (e) => {
    canvas.setPointerCapture(e.pointerId)
    origin = { id: e.pointerId, x: e.clientX, y: e.clientY }
  }
  canvas.onpointermove = (e) => {
    if (e.pointerId !== origin?.id) return
    yaw -= (e.clientX - origin.x) * 0.012
    pitch = Math.min(1.56, Math.max(0.12, pitch + (e.clientY - origin.y) * 0.01))
    origin.x = e.clientX
    origin.y = e.clientY
    draw()
  }
  canvas.onlostpointercapture = () => {
    origin = null
  }
  return {
    update,
    draw,
    zoom(factor: number) {
      if (!factor) {
        scale = 1
        yaw = 0.55
        pitch = 0.87
      } else scale = Math.min(5, Math.max(0.35, scale * factor))
      draw()
    },
    dispose() {
      clear()
      for (const m of [...materials, trim]) m.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
    },
  }
}
