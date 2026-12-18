import * as THREE from 'three'

const MAX_POINTS = 500_000
const INITIAL_CAPACITY = 50_000

function attribute(capacity: number) {
  const channel = new THREE.BufferAttribute(new Float32Array(capacity * 3), 3)
  channel.setUsage(THREE.DynamicDrawUsage)
  // Three clears ranges after partial writes but keeps them after the initial
  // bufferData. Both paths consumed the pending tail.
  channel.onUpload(() => channel.clearUpdateRanges())
  return channel
}

function geometry(capacity: number) {
  const result = new THREE.BufferGeometry()
  result.setAttribute('position', attribute(capacity))
  result.setAttribute('color', attribute(capacity))
  result.boundingSphere = new THREE.Sphere()
  result.setDrawRange(0, 0)
  return result
}

/** One contiguous dirty range per channel even if many deltas arrive between paints. */
function appendRange(channel: THREE.BufferAttribute, first: number, end: number) {
  const start = channel.updateRanges[0]?.start ?? first * 3
  channel.clearUpdateRanges()
  channel.addUpdateRange(start, end * 3 - start)
  channel.needsUpdate = true
}

/** Append-only phone preview. Kept samples never move between deltas. */
export class LivePoints extends THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial> {
  constructor() {
    super(geometry(INITIAL_CAPACITY), new THREE.PointsMaterial({ vertexColors: true, size: 0.03 }))
    this.name = 'live-points'
    this.frustumCulled = false
  }

  reset(): void {
    this.geometry.setDrawRange(0, 0)
    this.geometry.boundingSphere!.makeEmpty()
    for (const channel of Object.values(this.geometry.attributes)) {
      if (channel instanceof THREE.BufferAttribute) channel.clearUpdateRanges()
    }
  }

  append(flat: unknown): void {
    if (!Array.isArray(flat) || flat.length < 3) return
    const first = this.geometry.drawRange.count
    const target = Math.min(MAX_POINTS, first + Math.floor(flat.length / 3))
    if (target === first) return

    let capacity = this.geometry.getAttribute('position').count
    if (target > capacity) {
      while (capacity < target) capacity *= 2
      const next = geometry(Math.min(MAX_POINTS, capacity))
      for (const key of ['position', 'color']) {
        next.getAttribute(key).array.set(this.geometry.getAttribute(key).array.subarray(0, first * 3))
      }
      next.boundingSphere!.copy(this.geometry.boundingSphere!)
      next.setDrawRange(0, first)
      this.geometry.dispose()
      this.geometry = next
    }

    const positions = this.geometry.getAttribute('position') as THREE.BufferAttribute
    const colors = this.geometry.getAttribute('color') as THREE.BufferAttribute
    const sample = new THREE.Vector3()
    let count = first
    for (let i = 0; i < (target - first) * 3; i += 3) {
      const x = flat[i], y = flat[i + 1], z = flat[i + 2]
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
      sample.set(Math.fround(x), Math.fround(y), Math.fround(z))
      if (!Number.isFinite(sample.lengthSq())) continue
      positions.setXYZ(count, sample.x, sample.y, sample.z)
      // Preserve the fixed -1m to 2.5m height heatmap.
      const t = Math.max(0, Math.min(1, (y + 1) / 3.5))
      colors.setXYZ(count, t, 1 - Math.abs(t * 2 - 1), 1 - t)
      // Three needs a sphere to sort even when frustumCulled is off.
      this.geometry.boundingSphere!.expandByPoint(sample)
      count++
    }
    if (count === first) return
    appendRange(positions, first, count)
    appendRange(colors, first, count)
    this.geometry.setDrawRange(0, count)
  }
}

/** Accept the phone's complete pose or a legacy position-only metadata packet. */
export function setLivePose(camera: THREE.Object3D, position: unknown, rotation?: unknown): boolean {
  if (!position || typeof position !== 'object') return false
  const p = position as Record<string, unknown>
  const [x, y, z] = Array.isArray(position) ? position : [p.x, p.y, p.z]
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false
  if (rotation !== undefined) {
    if (!Array.isArray(rotation) || rotation.length !== 4 || !rotation.every(Number.isFinite)) return false
    const q = new THREE.Quaternion().fromArray(rotation)
    if (!Number.isFinite(q.lengthSq()) || !q.lengthSq()) return false
    camera.quaternion.copy(q.normalize())
  }
  camera.position.set(x, y, z)
  return true
}
