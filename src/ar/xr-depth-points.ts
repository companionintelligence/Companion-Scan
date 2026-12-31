/**
 * Calibrated surface samples for one opted-in WebXR walk. The depth is axial,
 * in metres. getDepthInMeters accepts top-left normalized VIEW coordinates,
 * applying normDepthBufferFromNormView and the device unit conversion itself.
 * https://www.w3.org/TR/webxr-depth-sensing-1/#xr-cpu-depth-info
 *
 * Never attach these samples to a colour image. A headset eye and a companion
 * video camera need not share a position, exposure time or field of view.
 */
type Matrix = ArrayLike<number>
type Geometry = { projectionMatrix: Matrix; transform: { matrix: Matrix } }
type Depth = Partial<Geometry> & {
  width: number
  height: number
  rawValueToMeters: number
  normDepthBufferFromNormView: { matrix: Matrix }
  getDepthInMeters(x: number, y: number): number
}
type Point = { x: number; y: number; z: number }
type Frame = { getDepthInformation?(view: XRView): Depth | null }
type Session = { depthUsage?: string; enabledFeatures?: readonly string[] }
type Pose = { views: readonly XRView[]; emulatedPosition: boolean }
type DepthState = 'waiting' | 'unavailable' | 'untracked' | 'uncertain' | 'active'

const columns = 12,
  rows = 9
const intervalMs = 125
const maxBatches = 6
const finiteMatrix = (m?: Matrix): m is Matrix =>
  !!m && m.length === 16 && Array.from(m).every(Number.isFinite)
const near = (x: number, y: number, epsilon = 0.0001) => Math.abs(x - y) <= epsilon
const same = (a: Matrix, b: Matrix) => finiteMatrix(a) && Array.from(a).every((x, i) => near(x, b[i]))

/** Reject scale, shear, reflections and non-affine transforms before treating units as metres. */
function rigid(m: Matrix): boolean {
  if (!finiteMatrix(m) || !near(m[3], 0) || !near(m[7], 0) || !near(m[11], 0) || !near(m[15], 1)) return false
  for (const i of [0, 4, 8])
    for (const j of [0, 4, 8]) {
      if (!near(m[i] * m[j] + m[i + 1] * m[j + 1] + m[i + 2] * m[j + 2], Number(i === j), 0.001)) return false
    }
  return (
    m[0] * (m[5] * m[10] - m[6] * m[9]) -
      m[4] * (m[1] * m[10] - m[2] * m[9]) +
      m[8] * (m[1] * m[6] - m[2] * m[5]) >
    0.998
  )
}

function perspective(p: Matrix): boolean {
  return (
    finiteMatrix(p) &&
    p[0] > 0.05 &&
    p[5] > 0.05 &&
    p[0] < 100 &&
    p[5] < 100 &&
    Math.abs(p[8]) < 1 &&
    Math.abs(p[9]) < 1 &&
    near(p[11], -1) &&
    p[14] < 0 &&
    [1, 2, 3, 4, 6, 7, 12, 13, 15].every((i) => near(p[i], 0))
  )
}

/** Refuse degenerate registration. The browser clamps out-of-range samples
 * to the image edge, so check all five rays before reading a neighborhood. */
function registration(depth: Depth) {
  const { width, height, rawValueToMeters } = depth
  const m = depth.normDepthBufferFromNormView?.matrix
  if (
    ![width, height].every((n) => Number.isInteger(n) && n >= 16 && n <= 8192) ||
    !(Number.isFinite(rawValueToMeters) && rawValueToMeters > 0) ||
    !finiteMatrix(m) ||
    !near(m[3], 0) ||
    !near(m[7], 0) ||
    !near(m[15], 1) ||
    Math.abs(m[0] * m[5] - m[1] * m[4]) < 0.01
  )
    return
  const du = 1.5 / Math.hypot(width * m[0], height * m[1])
  const dv = 1.5 / Math.hypot(width * m[4], height * m[5])
  if (du > 0.1 || dv > 0.1) return
  const borderX = Math.max(Math.abs(m[0] * du), Math.abs(m[4] * dv))
  const borderY = Math.max(Math.abs(m[1] * du), Math.abs(m[5] * dv))
  return {
    du,
    dv,
    inside(u: number, v: number) {
      const x = m[0] * u + m[4] * v + m[12],
        y = m[1] * u + m[5] * v + m[13]
      return (
        u >= du &&
        u <= 1 - du &&
        v >= dv &&
        v <= 1 - dv &&
        x >= borderX &&
        x < 1 - borderX &&
        y >= borderY &&
        y < 1 - borderY
      )
    },
  }
}

/** The offset cycles between cells' inner quarters to avoid resampling the
 * same rays at rest. Reject isolated returns, holes and mixed-depth edges. */
export function depthPoints(view: Geometry, depth: Depth, phase: number): Point[] {
  const p = view.projectionMatrix,
    m = view.transform.matrix
  if (!perspective(p) || !rigid(m)) return []
  // matchDepthView is requested. Older implementations expose no separate
  // sensor geometry. If exposed, it must be complete and match this eye.
  if (depth.projectionMatrix !== undefined || depth.transform !== undefined) {
    if (
      !depth.projectionMatrix ||
      !depth.transform ||
      !same(depth.projectionMatrix, p) ||
      !same(depth.transform.matrix, m)
    )
      return []
  }
  const grid = registration(depth)
  if (!grid) return []
  const points: Point[] = []
  const { du, dv } = grid
  const offsets = [
    [0, 0],
    [-du, 0],
    [du, 0],
    [0, -dv],
    [0, dv],
  ]
  for (let i = 0; i < rows * columns; i++) {
    const u = ((i % columns) + 0.25 + (phase % 3) * 0.25) / columns
    const v = (Math.floor(i / columns) + 0.25 + (Math.floor(phase / 3) % 3) * 0.25) / rows
    if (!grid.inside(u, v)) continue
    let min = Infinity,
      max = 0,
      d = 0
    for (let j = 0; j < offsets.length; j++) {
      const z = depth.getDepthInMeters(u + offsets[j][0], v + offsets[j][1])
      if (j === 0) d = z
      min = Math.min(min, z)
      max = Math.max(max, z)
    }
    if (!(min >= 0.12 && max <= 12 && max - min <= Math.max(0.04, min * 0.025))) continue
    // OpenGL off-centre projection, -Z forward. Do not normalize this ray.
    const x = ((2 * u - 1 + p[8]) * d) / p[0],
      y = ((1 - 2 * v + p[9]) * d) / p[5]
    const world = {
      x: m[0] * x + m[4] * y - m[8] * d + m[12],
      y: m[1] * x + m[5] * y - m[9] * d + m[13],
      z: m[2] * x + m[6] * y - m[10] * d + m[14],
    }
    if (Object.values(world).every((n) => Number.isFinite(n) && Math.abs(n) < 10000)) points.push(world)
  }
  // A few scattered values cannot establish a useful patch.
  return points.length >= 6 ? points : []
}

/** Lives only for this session. No buffers, measurements or timestamps go
 * into storage. Only the vetted points enter the walk's ordinary cloud. */
export class WebXRDepth {
  private pending: Point[] = []
  private last = -Infinity
  private phase = 0
  state: DepthState = 'waiting'
  private readonly enabled: boolean

  constructor(session: Session) {
    try {
      this.enabled =
        session.depthUsage === 'cpu-optimized' &&
        (!session.enabledFeatures || session.enabledFeatures.includes('depth-sensing'))
    } catch {
      this.enabled = false
    }
    if (!this.enabled) this.state = 'unavailable'
  }

  reset() {
    this.pending = []
    this.last = -Infinity
    this.phase = 0
    this.state = this.enabled ? 'untracked' : 'unavailable'
  }

  onFrame(frame: XRFrame, pose: Pose | null | undefined, time: number) {
    if (!this.enabled) return
    if (!pose?.views.length || pose.emulatedPosition || !Number.isFinite(time) || time < this.last) {
      this.reset()
      return
    }
    if (time - this.last < intervalMs) return
    if (time - this.last > 1000) this.pending = []
    this.last = time
    try {
      const source = frame as Frame
      if (!source.getDepthInformation) {
        this.state = 'unavailable'
        return
      }
      // One eye per sample. Never reuse a depth result for a second eye.
      const view = pose.views[0]
      const depth = source.getDepthInformation(view)
      const batch = depth ? depthPoints(view, depth, this.phase++ % 9) : []
      this.state = batch.length ? 'active' : 'uncertain'
      if (batch.length) {
        this.pending.push(...batch)
        const excess = this.pending.length - rows * columns * maxBatches
        if (excess > 0) this.pending.splice(0, excess)
      }
    } catch {
      // No partially sampled frame can escape if the GPU/runtime loses access.
      this.state = 'uncertain'
    }
  }

  drain() {
    const points = this.pending
    this.pending = []
    return points
  }
}
