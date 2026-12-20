/**
 * WebXR emulation hook for automated tests — installs Meta's Immersive Web
 * Emulation Runtime (iwer, the engine behind the immersive-web-emulator
 * browser extension) so `navigator.xr` exists in headless browsers.
 *
 * Activated by src/main.ts when the page is opened with ?mock=webxr.
 * The emulated device is exposed as `window.__iwerDevice` so Playwright can
 * drive head pose / input from the test.
 *
 * `?mockscene=room` also gives the emulated Quest 3 a room: iwer fills `detectedPlanes` and `detectedMeshes`, and
 * answers hit tests, only from an installed Synthetic Environment Module (node_modules/iwer/lib/session/XRSession.js),
 * which is the `@iwer/sem` package this repo does not install. EmulatedRoom below is a stand-in for one, built from
 * iwer's own NativePlane and NativeMesh: a 4 × 5 m room with a floor, a ceiling and four walls as planes, and a couch
 * and a table as labelled meshes (Space Setup's volumes), in the labels iwer's registry uses. Its hit test meets the
 * floor only. Without `?mockscene` nothing changes: no module, so hit-test requests are refused as before.
 *
 * Dev/test-only: loaded via dynamic import, so iwer never lands in the
 * production bundle for normal sessions.
 */
import { NativeMesh, NativePlane, XRDevice, XRRigidTransform, XRSemanticLabels, metaQuest3 } from 'iwer'
import { headsetGuidance } from '../ui/platform-advice.ts'

declare global {
  interface Window {
    __iwerDevice?: InstanceType<typeof XRDevice>
  }
}

type V3 = { x: number; y: number; z: number }
type Q = { x: number; y: number; z: number; w: number }

const S = Math.SQRT1_2
/** Turns that put a plane's normal (its local +Y) where a room's surfaces face. */
const FACING = {
  up: { x: 0, y: 0, z: 0, w: 1 },
  down: { x: 1, y: 0, z: 0, w: 0 },
  plusZ: { x: S, y: 0, z: 0, w: S },
  minusZ: { x: -S, y: 0, z: 0, w: S },
  plusX: { x: 0, y: 0, z: -S, w: S },
  minusX: { x: 0, y: 0, z: S, w: S },
} satisfies Record<string, Q>

/** The emulated room's size: x from -2 to 2, z from -3.5 to 1.5, floor at 0, ceiling at 2.6 m. */
const ROOM = { halfWidth: 2, back: -3.5, front: 1.5, height: 2.6 }

/** A rectangle in a plane's own x, z, as the points iwer hands over. */
function rectangle(halfX: number, halfZ: number): DOMPointReadOnly[] {
  return [[-halfX, -halfZ], [halfX, -halfZ], [halfX, halfZ], [-halfX, halfZ]].map(([x, z]) => new DOMPointReadOnly(x, 0, z, 1))
}

/** A box's 8 corners and 12 triangles, in its own frame. */
function boxGeometry(size: V3): { vertices: Float32Array; indices: Uint32Array } {
  const v: number[] = []
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) v.push((sx * size.x) / 2, (sy * size.y) / 2, (sz * size.z) / 2)
  const quads = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]]
  const indices: number[] = []
  for (const [a, b, c, d] of quads) indices.push(a!, b!, c!, a!, c!, d!)
  return { vertices: new Float32Array(v), indices: new Uint32Array(indices) }
}

/** A stand-in for iwer's Synthetic Environment Module: a fixed room, no rendering, a floor-only hit test. */
class EmulatedRoom {
  readonly version = 'companion-scan-emulated-room-1'
  planesVisible = false
  boundingBoxesVisible = false
  meshesVisible = false
  readonly trackedPlanes = new Set<NativePlane>()
  readonly trackedMeshes = new Set<NativeMesh>()
  private readonly canvas: HTMLCanvasElement

  constructor() {
    this.canvas = document.createElement('canvas')
    const { halfWidth, back, front, height } = ROOM
    const midZ = (back + front) / 2
    const depth = front - back
    this.plane(XRSemanticLabels.Floor, { x: 0, y: 0, z: midZ }, FACING.up, rectangle(halfWidth, depth / 2))
    this.plane(XRSemanticLabels.Ceiling, { x: 0, y: height, z: midZ }, FACING.down, rectangle(halfWidth, depth / 2))
    this.plane(XRSemanticLabels.Wall, { x: 0, y: height / 2, z: back }, FACING.plusZ, rectangle(halfWidth, height / 2))
    this.plane(XRSemanticLabels.Wall, { x: 0, y: height / 2, z: front }, FACING.minusZ, rectangle(halfWidth, height / 2))
    this.plane(XRSemanticLabels.Wall, { x: -halfWidth, y: height / 2, z: midZ }, FACING.plusX, rectangle(height / 2, depth / 2))
    this.plane(XRSemanticLabels.Wall, { x: halfWidth, y: height / 2, z: midZ }, FACING.minusX, rectangle(height / 2, depth / 2))
    this.mesh(XRSemanticLabels.Couch, { x: 0, y: 0.4, z: back + 0.6 }, { x: 2, y: 0.8, z: 0.9 })
    this.mesh(XRSemanticLabels.Table, { x: 1.2, y: 0.375, z: -1.2 }, { x: 1, y: 0.75, z: 0.6 })
  }

  private plane(label: XRSemanticLabels, position: V3, orientation: Q, polygon: DOMPointReadOnly[]): void {
    this.trackedPlanes.add(new NativePlane(new XRRigidTransform(position, orientation), polygon, label))
  }

  private mesh(label: XRSemanticLabels, position: V3, size: V3): void {
    const { vertices, indices } = boxGeometry(size)
    this.trackedMeshes.add(new NativeMesh(new XRRigidTransform(position, FACING.up), vertices, indices, label))
  }

  get environmentCanvas(): HTMLCanvasElement {
    return this.canvas
  }

  render(): void {}
  loadEnvironment(): void {}
  loadDefaultEnvironment(): void {}

  /** Where a hit-test ray (a transform whose -Z is the ray) meets the floor, as one result. */
  computeHitTestResults(ray: ArrayLike<number>): Float32Array[] {
    const o = { x: ray[12]!, y: ray[13]!, z: ray[14]! }
    const d = { x: -ray[8]!, y: -ray[9]!, z: -ray[10]! }
    if (!(d.y < -1e-6)) return []
    const t = -o.y / d.y
    const x = o.x + d.x * t
    const z = o.z + d.z * t
    if (Math.abs(x) > ROOM.halfWidth || z < ROOM.back || z > ROOM.front) return []
    return [new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, z, 1])]
  }

  computeDepthBuffer(): null {
    return null
  }
}

export async function installWebXREmulation(): Promise<void> {
  if (window.__iwerDevice) return
  // IWER replaces navigator.userAgent with a non-configurable value. Retain a
  // headset test browser's identity for advice and camera fallback coverage.
  // This does not change the emulated hardware or the runtime's feature set.
  const device = new XRDevice(headsetGuidance() ? { ...metaQuest3, userAgent: navigator.userAgent } : metaQuest3)
  if (new URLSearchParams(location.search).get('mockscene') === 'room') {
    device.installSEM(EmulatedRoom as unknown as Parameters<XRDevice['installSEM']>[0])
    console.log('[webxr-emulation] emulated room installed (?mockscene=room)')
  }
  device.installRuntime()
  // Mono rendering is closer to handheld AR and cheaper in CI
  device.stereoEnabled = false
  device.ipd = 0
  window.__iwerDevice = device
  console.log('[webxr-emulation] iwer runtime installed (emulated Quest 3)')
}
