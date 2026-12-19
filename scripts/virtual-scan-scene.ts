/**
 * CPU pinhole renderer for a furnished kitchen. Ray intersections drive the RGB,
 * metric depth, instance masks and visible boxes together, including occlusion. The
 * textures stay fixed in the room as the camera moves. No files or GPU required.
 */
import { ROOM_MAX, ROOM_MIN, mulberry32, type ToyView, type V3 } from '../tests/unit/server/toy_sfm_scene.ts'

interface Box { name: string; min: V3; max: V3; color: V3 }
const paint: V3 = [64, 109, 102]
const oak: V3 = [176, 117, 65]
const steel: V3 = [166, 177, 187]
const black: V3 = [42, 47, 54]
const cream: V3 = [220, 211, 190]
export const kitchen: Box[] = [
  { name: 'room', min: ROOM_MIN, max: ROOM_MAX, color: cream },
  { name: 'base cabinets', min: [0.94, 0, 0], max: [4.95, 0.85, 0.60], color: paint },
  { name: 'countertop', min: [0.94, 0.85, 0], max: [4.97, 0.91, 0.65], color: oak },
  { name: 'upper cabinets', min: [1.02, 1.53, 0], max: [3.45, 2.24, 0.34], color: paint },
  { name: 'refrigerator', min: [0.05, 0, 0.04], max: [0.92, 2.03, 0.81], color: steel },
  { name: 'handle', min: [0.81, 0.82, 0.81], max: [0.86, 1.72, 0.87], color: black },
  { name: 'oven', min: [3.63, 0.10, 0.60], max: [4.29, 0.84, 0.65], color: steel },
  { name: 'oven door', min: [3.68, 0.21, 0.65], max: [4.24, 0.69, 0.68], color: black },
  { name: 'cooktop', min: [3.58, 0.91, 0.04], max: [4.34, 0.94, 0.61], color: black },
  { name: 'hood', min: [3.51, 1.65, 0], max: [4.41, 1.80, 0.56], color: steel },
  { name: 'hood vent', min: [3.78, 1.8, 0], max: [4.14, 2.6, 0.34], color: steel },
  { name: 'cutting board', min: [2.04, 0.91, 0.11], max: [2.45, 1.28, 0.15], color: oak },
  { name: 'toaster', min: [1.35, 0.91, 0.18], max: [1.70, 1.14, 0.44], color: [201, 74, 38] },
  { name: 'coffee machine', min: [2.89, 0.91, 0.14], max: [3.24, 1.27, 0.48], color: black },
  { name: 'island', min: [1.52, 0, 1.48], max: [3.20, 0.87, 2.10], color: cream },
  { name: 'island top', min: [1.47, 0.87, 1.42], max: [3.26, 0.93, 2.15], color: oak },
  { name: 'fruit crate', min: [2.81, 0.93, 1.57], max: [3.10, 1.07, 1.87], color: [182, 86, 51] },
]

// IDs are stable across views, including when an instance is fully hidden.
// Room is the wall shell. Reserve zero for pixels without a hit.
export const instanceLabels = ['no hit', ...kitchen.map(box => box.name), 'floor', 'ceiling']
if (instanceLabels.length > 256) throw Error('Kitchen instance IDs exceed uint8')

// Seeded, smoothly varying albedo gives SIFT both fine and broad features.
// Repeated cabinet fronts and grout lines also provide ambiguous matches.
const rng = mulberry32(104)
const field = Float32Array.from({ length: 256 * 256 }, () => rng() - 0.5)
function noise(x: number, y: number) {
  const i = Math.floor(x), j = Math.floor(y)
  const a = x - i, b = y - j
  const left = i & 255, right = (i + 1) & 255
  const top = (j & 255) << 8, bottom = ((j + 1) & 255) << 8
  return (1 - b) * ((1 - a) * field[top + left] + a * field[top + right]) +
    b * ((1 - a) * field[bottom + left] + a * field[bottom + right])
}

function shade(id: number, axis: number, u: number, v: number, color: V3) {
  const x = u + 7.7 * id + 3.4 * axis, y = v + 3.4 * id
  const grain = noise(6 * x, 6 * y) * 0.35 + noise(19 * x, 19 * y) * 0.45 + noise(47 * x, 47 * y) * 0.25
  let light = axis === 1 ? 1 : axis === 0 ? 0.68 : 0.91
  if (color === oak) {
    light *= 1 + noise(x * 4, y * 95) * 0.4
    if (id === 0 && (v % 0.22 < 0.007 || (u + Math.floor(v / 0.22) * 0.45) % 1.25 < 0.007)) light *= 0.5
  } else if (color === paint && axis === 2) {
    const along = (u - kitchen[id].min[0]) % 0.60
    if (along < 0.012 || v - kitchen[id].min[1] < 0.08) light *= 0.35
    if (along > 0.22 && along < 0.38 && Math.abs(v - (v > 1 ? 1.60 : 0.74)) < 0.013) light *= 2
  } else if (id === 0 && axis === 2 && v >= 0.91 && v < 1.61) {
    if ((u + Math.floor(v / 0.14) * 0.14) % 0.28 < 0.007 || v % 0.14 < 0.007) light *= 0.55
  }
  return light * (1 + grain * (color === steel ? 0.22 : 1))
}

export interface Visibility { pixels: number; bounds: [number, number, number, number] }

/** Project only the near faces of the boxes and the inside faces of the room.
 * The unnormalised ray has z=-1 in camera space, so hit time is axial depth. */
export function renderKitchen(view: ToyView, width: number, height: number, focalPx: number) {
  const origin = view.position
  const faces: { id: number; axis: number; delta: number; u: number; v: number; first: boolean }[] = []
  for (const [id, { min, max }] of kitchen.entries()) {
    for (let axis = 0; axis < 3; axis++) {
      for (const first of [true, false]) {
        const delta = (first ? min : max)[axis] - origin[axis]
        if (id && (first ? delta <= 0 : delta >= 0)) continue
        faces.push({ id, axis, delta, u: axis === 0 ? 1 : 0, v: axis === 2 ? 1 : 2, first })
      }
    }
  }
  const rgba = new Uint8Array(width * height * 4)
  const depthMm = new Uint16Array(width * height)
  const instanceIds = new Uint8Array(width * height)
  const visible: Record<string, Visibility> = {}
  const dir = [0, 0, 0]
  for (let py = 0; py < height; py++) {
    const y = (height / 2 - py - 0.5) / focalPx
    for (let px = 0; px < width; px++) {
      const x = (px + 0.5 - width / 2) / focalPx
      for (let i = 0; i < 3; i++) {
        const r = view.rotation[i]
        dir[i] = r[0] * x + r[1] * y - r[2]
      }
      let distance = Infinity, u = 0, v = 0
      let hit = faces[0]
      for (const face of faces) {
        const t = face.delta / dir[face.axis]
        if (!(t > 0 && t < distance)) continue
        const box = kitchen[face.id]
        const a = origin[face.u] + t * dir[face.u]
        if (a < box.min[face.u] || a > box.max[face.u]) continue
        const b = origin[face.v] + t * dir[face.v]
        if (b < box.min[face.v] || b > box.max[face.v]) continue
        hit = face
        u = a
        v = b
        distance = t
      }
      const i = py * width + px
      if (!Number.isFinite(distance)) continue
      depthMm[i] = Math.round(distance * 1000)
      const box = kitchen[hit.id]
      const horizontal = hit.id === 0 && hit.axis === 1
      const color = horizontal && hit.first ? oak : box.color
      const id = horizontal ? kitchen.length + (hit.first ? 1 : 2) : hit.id + 1
      instanceIds[i] = id
      const name = instanceLabels[id]
      const vis = visible[name] ??= { pixels: 0, bounds: [width, height, 0, 0] }
      vis.pixels++
      const rect = vis.bounds
      rect[0] = Math.min(rect[0], px)
      rect[1] = Math.min(rect[1], py)
      rect[2] = Math.max(rect[2], px + 1)
      rect[3] = py + 1
      const light = shade(hit.id, hit.axis, u, v, color)
      for (let k = 0; k < 3; k++) rgba[4 * i + k] = Math.min(255, Math.round(color[k] * light))
      rgba[4 * i + 3] = 255
    }
  }
  return { rgba, depthMm, instanceIds, visible }
}
