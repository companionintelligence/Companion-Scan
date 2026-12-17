import * as T from 'three'
import { outline, type Space } from './model'

export interface WalkPose {
  y: number
  x: number
  z: number
  yaw: number
  pitch: number
}
export interface Marker {
  x: number
  z: number
  degrees: number
}

function inside(polygon: number[][], x: number, z: number) {
  let accepted = false
  for (let i = 0; i < polygon.length; i++) {
    const [u, v] = polygon[i],
      [w, h] = polygon[(i + 1) % polygon.length]
    if (v > z !== h > z && x < u + ((z - v) * (w - u)) / (h - v)) accepted = !accepted
  }
  return accepted
}

/** Eye-level inspection, constrained to the captured floor outline. The box
 * centre may fall outside an L-shaped room, so sample interior cells and
 * favour a clear spot away from measured furniture and walls. */
function entry(space: Space, polygon: number[][]): WalkPose | undefined {
  if (polygon.length < 3 || polygon.length > 2048 || !space.height) return
  const b = new T.Box2().setFromPoints(polygon.map(([x, z]) => new T.Vector2(x, z)))
  const objects = space.anchors.filter((o) => o.role === 'object')
  let best = 0,
    pose: WalkPose | undefined
  for (let i = 1; i < 12; i++)
    for (let j = 1; j < 12; j++) {
      const x = T.MathUtils.lerp(b.min.x, b.max.x, i / 12),
        z = T.MathUtils.lerp(b.min.y, b.max.y, j / 12)
      if (!inside(polygon, x, z)) continue
      let clearance = Infinity
      for (const [k, [u, v]] of polygon.entries()) {
        const [w, h] = polygon[(k + 1) % polygon.length]
        const dx = w - u,
          dz = h - v
        const t = T.MathUtils.clamp(((x - u) * dx + (z - v) * dz) / (dx * dx + dz * dz || 1), 0, 1)
        clearance = Math.min(clearance, Math.hypot(x - u - dx * t, z - v - dz * t))
      }
      for (const o of objects) {
        const radius = Math.min(o.size[0] || 0, o.size[2] || 0) * 0.5
        clearance = Math.min(clearance, Math.max(0.01, Math.hypot(x - o.center[0], z - o.center[2]) - radius))
      }
      if (clearance > best) {
        best = clearance
        pose = { x, y: space.plan.floorZ + Math.min(1.6, space.height * 0.7), z, yaw: 0, pitch: -0.12 }
      }
    }
  return pose
}

export class Walk {
  readonly camera = new T.PerspectiveCamera(72, 1, 0.025, 500)
  readonly start?: WalkPose
  private polygon: number[][]
  pose?: WalkPose
  constructor(
    space: Space,
    private canvas: HTMLCanvasElement,
    private update: (marker?: Marker) => void,
  ) {
    this.polygon = outline(space)
    this.start = entry(space, this.polygon)
    let drag: { id: number; x: number; y: number } | undefined
    canvas.addEventListener('pointerdown', (e) => {
      if (!this.pose || !e.isPrimary) return
      canvas.focus({ preventScroll: true })
      canvas.setPointerCapture(e.pointerId)
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY }
    })
    canvas.addEventListener('pointermove', (e) => {
      if (!this.pose || !drag || drag.id !== e.pointerId || !canvas.hasPointerCapture(drag.id)) return
      this.move(0, (drag.x - e.clientX) * 0.006, (drag.y - e.clientY) * 0.006)
      drag.x = e.clientX
      drag.y = e.clientY
    })
    canvas.addEventListener('keydown', (e) => {
      if (!this.pose || e.ctrlKey || e.metaKey || e.altKey) return
      switch (e.key.toLowerCase()) {
        case 'w':
        case 'arrowup':
          this.move(0.18)
          break
        case 's':
        case 'arrowdown':
          this.move(-0.18)
          break
        case 'a':
        case 'arrowleft':
          this.move(0, 0.1)
          break
        case 'd':
        case 'arrowright':
          this.move(0, -0.1)
          break
        default:
          return
      }
      e.preventDefault()
    })
  }
  set(pose?: WalkPose) {
    if (pose && !inside(this.polygon, pose.x, pose.z)) pose = this.start
    this.pose = pose
    this.canvas.tabIndex = pose ? 0 : -1
    this.canvas.setAttribute(
      'aria-label',
      pose
        ? 'Drag to look around. Use arrow keys to move and turn.'
        : 'Drag to orbit, scroll to zoom, or select an object',
    )
    if (pose) this.move(0)
    else this.update()
  }
  move(distance: number, turn = 0, tilt = 0) {
    if (!this.pose) return
    const yaw = this.pose.yaw + turn,
      pitch = T.MathUtils.clamp(this.pose.pitch + tilt, -1.5, 1.5)
    let { x, z } = this.pose
    for (let step = 0; step < 8; step++) {
      const nx = x - (Math.sin(yaw) * distance) / 8,
        nz = z - (Math.cos(yaw) * distance) / 8
      if (!inside(this.polygon, nx, nz)) break
      x = nx
      z = nz
    }
    this.pose = { x, y: this.pose.y, z, yaw, pitch }
    this.camera.position.y = this.pose.y
    this.camera.position.x = x
    this.camera.position.z = z
    this.camera.rotation.set(pitch, yaw, 0, 'YXZ')
    this.update({ x, z, degrees: -90 - T.MathUtils.radToDeg(yaw) })
  }
}
