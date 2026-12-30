/** Bounded CPU renderer for a single registered camera. Project the three principal
 * axes of every anisotropic Gaussian into pixel space, then composite front to back. */
import { parentPort, workerData } from 'node:worker_threads'
import { createHash } from 'node:crypto'
import { parsePlyHeader, plyShDegree, SPLAT_PLY_PROPERTIES } from '../splat/splat_ply_stats.ts'
import type { CameraJob, Snapshot } from './splat_camera.ts'

const width = 1280,
  height = 720,
  rad = Math.PI / 180
function mul([x, y, z, w]: number[], [i, j, k, l]: number[]) {
  return [
    w * i + x * l + y * k - z * j,
    w * j - x * k + y * l + z * i,
    w * k + x * j - y * i + z * l,
    w * l - x * i - y * j - z * k,
  ]
}
// Column vectors of the local-to-world rotation.
function basis(x: number, y: number, z: number, w: number) {
  const s = 2 / (x * x + y * y + z * z + w * w)
  return [
    1 - s * (y * y + z * z),
    s * (x * y + z * w),
    s * (x * z - y * w),
    s * (x * y - z * w),
    1 - s * (x * x + z * z),
    s * (y * z + x * w),
    s * (x * z + y * w),
    s * (y * z - x * w),
    1 - s * (x * x + y * y),
  ]
}
function sh(x: number, y: number, z: number) {
  return [
    -0.488603 * y,
    0.488603 * z,
    -0.488603 * x,
    1.092548 * x * y,
    -1.092548 * y * z,
    0.315392 * (3 * z * z - 1),
    -1.092548 * x * z,
    0.546274 * (x * x - y * y),
    -0.590044 * y * (3 * x * x - y * y),
    2.890611 * x * y * z,
    -0.457046 * y * (5 * z * z - 1),
    0.373176 * z * (5 * z * z - 3),
    -0.457046 * x * (5 * z * z - 1),
    1.445306 * z * (x * x - y * y),
    -0.590044 * x * (x * x - 3 * y * y),
  ]
}
export async function raster({ bytes, bundle, view }: CameraJob): Promise<Snapshot | null> {
  const h = parsePlyHeader(bytes)
  const start = bundle.cameras.find((c) => c.frame === view.frame)
  if (
    !h ||
    !start ||
    h.format !== 'binary_little_endian' ||
    h.elements.length !== 1 ||
    h.vertexCount < 1 ||
    h.vertexCount > 500000 ||
    h.dataOffset + h.vertexCount * h.stride !== bytes.length ||
    h.propertyTypes.some((t) => t !== 'float' && t !== 'float32')
  )
    return null
  const names = h.propertyNames,
    degree = plyShDegree(h)
  if (degree === null || new Set(names).size !== names.length || SPLAT_PLY_PROPERTIES.some((n) => !names.includes(n)))
    return null
  const rests = (degree + 1) ** 2 - 1
  const cols = [...SPLAT_PLY_PROPERTIES, ...Array.from({ length: 3 * rests }, (_, i) => 'f_rest_' + i)]
  const at: Record<string, number> = {}
  for (const name of cols) {
    const idx = names.indexOf(name)
    if (idx < 0) return null
    at[name] = idx * 4
  }
  const a = (-view.yaw * rad) / 2,
    b = (view.pitch * rad) / 2
  const [qx, qy, qz, qw] = mul(mul([0, Math.sin(a), 0, Math.cos(a)], start.rotation), [Math.sin(b), 0, 0, Math.cos(b)])
  const cam = basis(qx, qy, qz, qw)
  // Transform camera basis into the supplied PLY frame once. Image Y points down.
  const flip = bundle.axes === 'splatkit-z180' ? -1 : 1
  for (let i = 0; i < 9; i++) cam[i] *= (i < 3 ? 1 : -1) * (i % 3 === 2 ? 1 : flip)
  const [ox, oy, oz] = start.position
  const f = width / 2 / Math.tan((view.fov * rad) / 2)
  const floats = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const order: number[] = [],
    data = new Float32Array(h.vertexCount * 12)
  const colors = [at.f_dc_0, at.f_dc_1, at.f_dc_2]
  const rest = Array.from({ length: 3 * rests }, (_, i) => at['f_rest_' + i])
  const scales = [at.scale_0, at.scale_1, at.scale_2]
  for (let i = 0; i < h.vertexCount; i++) {
    const off = h.dataOffset + i * h.stride
    const get = (p: number) => floats.getFloat32(off + p, true)
    const x = get(at.x) - ox * flip,
      y = get(at.y) - oy * flip,
      z = get(at.z) - oz
    const depth = x * cam[6] + y * cam[7] + z * cam[8]
    if (!(depth > 0.025 && depth < 800)) continue
    const u = (x * cam[0] + y * cam[1] + z * cam[2]) / depth,
      v = (x * cam[3] + y * cam[4] + z * cam[5]) / depth
    const cx = u * f + width / 2,
      cy = v * f + height / 2
    if (cx < -240 || cx > width + 240 || cy < -240 || cy > height + 240) continue
    const alpha = 1 / (1 + Math.exp(-get(at.opacity)))
    if (!(alpha > 0.003)) continue
    const r = basis(get(at.rot_1), get(at.rot_2), get(at.rot_3), get(at.rot_0))
    let xx = 0.3,
      yy = 0.3,
      xy = 0
    // J R diag(scale) is 2 by 3. Its product with its transpose is the screen covariance.
    for (let j = 0; j < 3; j++) {
      const m = j * 3,
        k = (Math.exp(get(scales[j])) * f) / depth
      const dz = cam[6] * r[m] + cam[7] * r[m + 1] + cam[8] * r[m + 2]
      const dx = (cam[0] * r[m] + cam[1] * r[m + 1] + cam[2] * r[m + 2] - u * dz) * k
      const dy = (cam[3] * r[m] + cam[4] * r[m + 1] + cam[5] * r[m + 2] - v * dz) * k
      xx += dx * dx
      xy += dx * dy
      yy += dy * dy
    }
    const det = xx * yy - xy * xy
    if (!(det > 0 && Number.isFinite(det))) continue
    const t = i * 12
    data[t] = depth
    data[t + 1] = cx
    data[t + 2] = cy
    data[t + 3] = alpha
    data[t + 4] = (-0.5 * yy) / det
    data[t + 5] = xy / det
    data[t + 6] = (-0.5 * xx) / det
    data[t + 7] = Math.min(240, 3 * Math.sqrt(xx))
    data[t + 8] = Math.min(240, 3 * Math.sqrt(yy))
    const norm = Math.hypot(x, y, z),
      weights = sh(x / norm, y / norm, z / norm)
    for (let ch = 0; ch < 3; ch++) {
      let color = 0.5 + 0.2820947918 * get(colors[ch])
      for (let n = 0; n < rests; n++) color += weights[n] * get(rest[ch * rests + n])
      if (!Number.isFinite(color)) return null
      data[t + 9 + ch] = Math.max(0, Math.min(1, color))
    }
    order.push(t)
  }
  order.sort((i, j) => data[i] - data[j])
  const image = new Float32Array(width * height * 4)
  let budget = 350_000_000
  for (const t of order) {
    const x = data[t + 1],
      y = data[t + 2],
      rx = data[t + 7],
      ry = data[t + 8]
    const l = Math.max(0, Math.floor(x - rx)),
      r = Math.min(width, Math.ceil(x + rx))
    const top = Math.max(0, Math.floor(y - ry)),
      bottom = Math.min(height, Math.ceil(y + ry))
    if (l >= r || top >= bottom) continue
    budget -= (r - l) * (bottom - top)
    if (budget < 0) return null
    for (let j = top; j < bottom; j++) {
      const dy = j + 0.5 - y
      for (let k = l; k < r; k++) {
        const p = (j * width + k) * 4
        if (image[p + 3] > 0.997) continue
        const dx = k + 0.5 - x
        const e = dx * dx * data[t + 4] + dy * dx * data[t + 5] + dy * dy * data[t + 6]
        if (e < -4.5) continue
        const w = (1 - image[p + 3]) * data[t + 3] * Math.exp(e)
        image[p] += data[t + 9] * w
        image[p + 1] += data[t + 10] * w
        image[p + 2] += data[t + 11] * w
        image[p + 3] += w
      }
    }
  }
  let covered = 0
  const rgb = Buffer.alloc(width * height * 3)
  for (let i = 0; i < width * height; i++) {
    if (image[i * 4 + 3] > 0.2) covered++
    for (let k = 0; k < 3; k++) rgb[i * 3 + k] = Math.round(255 * Math.min(1, image[i * 4 + k]))
  }
  if (covered < width * height * 0.01) return null
  const { default: sharp } = await import('sharp')
  for (const quality of [91, 76, 56]) {
    const encoded = await sharp(rgb, { raw: { width, height, channels: 3 } })
      .jpeg({ quality })
      .toBuffer()
    if (encoded.length < 490000)
      return {
        jpeg: encoded.toString('base64'),
        width,
        height,
        gaussians: h.vertexCount,
        sha256: createHash('sha256').update(encoded).digest('hex'),
      }
  }
  return null
}
if (parentPort && workerData?.bundle)
  raster(workerData)
    .then((v) => parentPort?.postMessage(v))
    .catch(() => parentPort?.postMessage(null))
