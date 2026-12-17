import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCameraGlide, fitPose, GLIDE_MS, type CameraPose } from '../../../src/viewer/camera-glide.ts'

const LENS = { fovDeg: 60, aspect: 16 / 9 }
type Vec = [number, number, number]

/** Where a corner lands in the view, from -1 to 1 on each axis. */
function projected(pose: CameraPose, corner: Vec, lens: { fovDeg: number, aspect: number }): { x: number, y: number } {
  const minus = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
  const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
  const unit = (a: Vec): Vec => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l] }
  const forward = unit(minus(pose.target, pose.position))
  const right = unit(cross(forward, [0, 1, 0]))
  const up = cross(right, forward)
  const to = minus(corner, pose.position)
  const depth = dot(to, forward)
  assert.ok(depth > 0, 'the corner is in front of the camera')
  const tall = Math.tan(lens.fovDeg * Math.PI / 360) * depth
  return { x: dot(to, right) / (tall * lens.aspect), y: dot(to, up) / tall }
}

const corners = (min: Vec, max: Vec): Vec[] => [0, 1].flatMap((x) => [0, 1].flatMap((y) => [0, 1].map((z): Vec => [x ? max[0] : min[0], y ? max[1] : min[1], z ? max[2] : min[2]])))

test('the whole box is in the view and fills it, whatever its shape, the window and the side it is seen from', () => {
  const boxes: Array<[Vec, Vec]> = [[[-2, 0, -1.5], [2, 2.4, 1.5]], [[-9, 0, -2], [14, 2.4, 3]], [[3, 0, 3], [4, 2.4, 12]]]
  for (const [min, max] of boxes) {
    for (const lens of [LENS, { fovDeg: 60, aspect: 0.5 }]) {
      for (const heading of [{ x: -1, z: -1 }, { x: 0, z: 1 }, { x: 3, z: -0.2 }]) {
        const at = corners(min, max).map((corner) => projected(fitPose({ min, max }, lens, heading), corner, lens))
        const reach = Math.max(...at.map((p) => Math.max(Math.abs(p.x), Math.abs(p.y))))
        assert.ok(reach <= 0.87, `nothing is cut off (${reach.toFixed(2)})`)
        assert.ok(reach >= 0.85, `and it fills the view (${reach.toFixed(2)})`)
      }
    }
  }
})

function view(reducedMotion = false) {
  const point = (x: number, y: number, z: number) => ({ x, y, z, set(a: number, b: number, c: number) { this.x = a; this.y = b; this.z = c } })
  const position = point(0, 0, 0)
  const target = point(0, 0, -1)
  const glide = createCameraGlide({ position: () => position, target: () => target, reducedMotion: () => reducedMotion, now: () => 1000 })
  return { position, target, glide }
}
const THERE: CameraPose = { position: [10, 5, 0], target: [10, 0, 0] }

test('the view turns over 300 ms, quickly at first, and lands on the pose', () => {
  const { position, target, glide } = view()
  glide.to(THERE)
  glide.frame(1000)
  assert.equal(position.x, 0)
  glide.frame(1000 + GLIDE_MS / 2)
  assert.ok(position.x > 5 && position.x < 10)
  glide.frame(1000 + GLIDE_MS)
  assert.deepEqual([position.x, position.y, target.x, target.z, glide.moving], [10, 5, 10, 0, false])
})

test('less motion is a cut, and a hand on the view ends the turn', () => {
  const still = view(true)
  still.glide.to(THERE)
  assert.deepEqual([still.position.x, still.glide.moving], [10, false])
  const held = view()
  held.glide.to(THERE)
  held.glide.frame(1100)
  const x = held.position.x
  held.glide.stop()
  held.glide.frame(1300)
  assert.equal(held.position.x, x)
})
