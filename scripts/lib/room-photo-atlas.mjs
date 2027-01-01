// A phone depth mesh has many small, irregular triangles. Assign each a
// private tile. Never copy a rectangular crop of the source into the GLB.
import { distributed } from './room-geometry.mjs'
import { loadDepthFrame } from '../../server/layers/lidar_layer.ts'
import sharp from 'sharp'

const linear = Float32Array.from({ length: 256 }, (_, i) => {
  const x = i / 255
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
})
const encode = (x) => Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055))
const light = (rgb) => 0.2126 * ((rgb >>> 16) & 255) + 0.7152 * ((rgb >>> 8) & 255) + 0.0722 * (rgb & 255)

export function sameLens(c, depth) {
  if (depth?.colour?.kind !== 'registered' || depth.samplesMm?.length !== depth.width * depth.height)
    return false
  if (Math.abs((depth.width * c.h) / (depth.height * c.w) - 1) > 0.02) return false
  return ['fx', 'fy', 'cx', 'cy'].every((key) => {
    const factor = key.endsWith('x') ? c.w / depth.width : c.h / depth.height
    return Math.abs(c[key] - depth[key] * factor) <= 0.5
  })
}

// Match exposure only for shared surface samples that independently pass
// both depth checks. A new part of the room need not have the same light.
export function exposure(samples) {
  if (samples.length < 48) return 1
  samples.sort((a, b) => a - b)
  const offset = samples[samples.length >> 1]
  if (
    Math.abs(offset) > 0.5 ||
    samples.filter((x) => Math.abs(x - offset) < 0.1).length < samples.length * 0.65
  )
    return 1
  return Math.exp(Math.max(-0.22, Math.min(0.22, offset)))
}

function tileGrid(mesh) {
  const { positions, faces } = mesh
  const n = faces.length / 3
  // 4..64 texels along an edge. Work and storage stay bounded even for
  // half a million faces. The linear sampler never needs a neighboring tile.
  const columns = Math.ceil(Math.sqrt(n))
  const tile = Math.min(64, Math.floor(3072 / columns))
  const side = columns * tile
  const uv = new Float32Array(faces.length * 2)
  const vertices = new Float32Array(faces.length * 3)
  const normals = new Float32Array(faces.length)
  for (let i = 0; i < n; i++) {
    const x = (i % columns) * tile + 0.5,
      y = Math.floor(i / columns) * tile + 0.5
    const end = tile - 1
    uv.set([x / side, y / side, (x + end) / side, y / side, x / side, (y + end) / side], i * 6)
    for (let j = 0; j < 3; j++) {
      const start = faces[3 * i + j] * 3
      vertices.set(positions.subarray(start, start + 3), 9 * i + 3 * j)
    }
    const k = i * 9
    const a = vertices[k + 3] - vertices[k],
      b = vertices[k + 4] - vertices[k + 1],
      c = vertices[k + 5] - vertices[k + 2]
    const d = vertices[k + 6] - vertices[k],
      e = vertices[k + 7] - vertices[k + 1],
      f = vertices[k + 8] - vertices[k + 2]
    const nx = b * f - c * e,
      ny = c * d - a * f,
      nz = a * e - b * d
    const len = Math.hypot(nx, ny, nz)
    if (len > 1e-10) normals.set([nx / len, ny / len, nz / len], 3 * i)
  }
  return { side, tile, uv, vertices, normals, columns, n }
}

// Each sample lies inside this triangle. The one-texel padding along the
// diagonal clamps to its edge, including for skinny triangles.
function project(grid, camera, image, depths, prior) {
  const {
    w,
    h,
    fx,
    fy,
    cx,
    cy,
    position: [ox, oy, oz],
    transform: t,
  } = camera
  const { pixels, mask } = image
  const { vertices: v, normals, columns, tile, side, n } = grid
  const { width, height, samplesMm } = depths
  const samples = []
  const { rgb, score, reference } = prior
  const step = Math.max(1, Math.ceil(n / 8000))
  score.fill(0)
  for (let i = 0; i < n; i++) {
    const k = 9 * i
    const ax = v[k] - ox,
      ay = v[k + 1] - oy,
      az = v[k + 2] - oz
    const a = v[k + 3] - v[k],
      b = v[k + 4] - v[k + 1],
      c = v[k + 5] - v[k + 2]
    const d = v[k + 6] - v[k],
      e = v[k + 7] - v[k + 1],
      f = v[k + 8] - v[k + 2]
    const incidence = ax * normals[3 * i] + ay * normals[3 * i + 1] + az * normals[3 * i + 2]
    const start = (i % columns) * tile + Math.floor(i / columns) * tile * side
    for (let j = 0; j < tile; j++)
      for (let l = 0; l < Math.min(tile, tile - j + 1); l++) {
        const scale = 1 / Math.max(tile - 1, j + l)
        const x = ax + (a * l + d * j) * scale,
          y = ay + (b * l + e * j) * scale,
          z = az + (c * l + f * j) * scale
        const Z = -(x * t[0][2] + y * t[1][2] + z * t[2][2])
        if (!(Z > 0.1 && Z <= 6)) continue
        const X = cx + (fx * (x * t[0][0] + y * t[1][0] + z * t[2][0])) / Z
        const Y = cy - (fy * (x * t[0][1] + y * t[1][1] + z * t[2][1])) / Z
        if (!(X >= 1 && Y >= 1 && X < w - 1 && Y < h - 1)) continue
        const distance2 = x * x + y * y + z * z
        if (incidence * incidence < 0.16 * distance2) continue
        const u = (X * width) / w - 0.5,
          m = (Y * height) / h - 0.5
        const px = Math.floor(u),
          py = Math.floor(m)
        if (px < 0 || py < 0 || px + 1 >= width || py + 1 >= height) continue
        // Four nearby valid depth samples must agree with this ray. A hole,
        // an occluding foreground edge or a scanner reset cannot donate RGB.
        const at = py * width + px
        const mm = Z * 1000
        if (
          Math.max(
            Math.abs(samplesMm[at] - mm),
            Math.abs(samplesMm[at + 1] - mm),
            Math.abs(samplesMm[at + width] - mm),
            Math.abs(samplesMm[at + width + 1] - mm),
          ) > 55
        )
          continue
        const col = Math.floor(X - 0.5),
          row = Math.floor(Y - 0.5)
        const p = row * w + col
        if (mask && (mask[p] || mask[p + 1] || mask[p + w] || mask[p + w + 1])) continue
        const tx = X - col - 0.5,
          ty = Y - row - 0.5
        let value = 0,
          contrast = 0
        for (let ch = 0; ch < 3; ch++) {
          const m = 3 * p + ch
          const tl = pixels[m],
            tr = pixels[m + 3],
            bl = pixels[m + 3 * w],
            br = pixels[m + 3 * w + 3]
          value = (value << 8) | Math.round((tl + (tr - tl) * tx) * (1 - ty) + (bl + (br - bl) * tx) * ty)
          contrast += Math.abs(tl - tr) + Math.abs(tl - bl)
        }
        const index = start + j * side + l
        const quality =
          ((((incidence * incidence) / distance2) * Math.min(fx, fy)) / Z) *
          (1 + Math.min(0.4, contrast / 180))
        score[index] = Math.sign(incidence) * quality
        rgb[index] = value
        // At most one overlap probe per tile, never across opposite sides.
        if (i % step === 0 && l === tile >> 2 && j === tile >> 2 && prior.best[index] * score[index] > 0) {
          const a = light(reference[index]),
            b = light(value)
          if (Math.min(a, b) > 30 && Math.max(a, b) < 218) samples.push(Math.log(a / b))
        }
      }
  }
  return exposure(samples)
}

function blend(grid, prior, views, id, gain) {
  const { score, rgb, best, reference, support, output } = prior
  const source = views[id]
  const separate = views.map((c) => Math.hypot(...c.position.map((v, k) => v - source.position[k])) >= 0.03)
  for (let k = 0; k < grid.side * grid.side; k++) {
    if (!score[k]) continue
    const other = reference[k]
    const r = Math.min(255, Math.round((rgb[k] >>> 16) * gain))
    const g = Math.min(255, Math.round(((rgb[k] >>> 8) & 255) * gain))
    const b = Math.min(255, Math.round((rgb[k] & 255) * gain))
    const quality = Math.abs(score[k])
    const previous = Math.abs(best[k])
    if (score[k] * best[k] > 0 && separate[other >>> 24] && quality + previous > support[k]) {
      const R = (other >>> 16) & 255,
        G = (other >>> 8) & 255,
        B = other & 255
      const diff = Math.max(Math.abs(R - r), Math.abs(G - g), Math.abs(B - b))
      if (diff <= 40) {
        // Blend in linear light and fade the weaker camera out at edges.
        const alpha = Math.min(1, (40 - diff) / 22)
        const t = (alpha * quality) / (quality + previous) + (quality > previous ? 1 - alpha : 0)
        output[3 * k] = encode(linear[R] * (1 - t) + linear[r] * t)
        output[3 * k + 1] = encode(linear[G] * (1 - t) + linear[g] * t)
        output[3 * k + 2] = encode(linear[B] * (1 - t) + linear[b] * t)
        support[k] = quality + previous
      }
    }
    if (quality > previous) {
      best[k] = score[k]
      reference[k] = (id << 24) | (r << 16) | (g << 8) | b
    }
  }
}

export async function bakePhoneAtlas(mesh, cameras, load) {
  if (cameras.length < 2 || !mesh.faces.length || mesh.faces.length > 1_500_000) return
  const views = distributed(cameras, 24)
  const grid = tileGrid(mesh)
  const { side, columns, tile, n } = grid
  const size = side * side
  const prior = {
    score: new Float32Array(size),
    rgb: new Uint32Array(size),
    best: new Float32Array(size),
    reference: new Uint32Array(size),
    support: new Float32Array(size),
    output: Buffer.alloc(3 * size),
  }
  let adjusted = 0,
    usable = 0
  for (const [i, c] of views.entries()) {
    const image = await load(c)
    if (
      !image ||
      !sameLens(c, image.depth) ||
      image.pixels.length !== 3 * c.w * c.h ||
      (image.mask && image.mask.length !== c.w * c.h)
    )
      continue
    const gain = project(grid, c, image, image.depth, prior)
    if (Math.abs(gain - 1) > 0.01) adjusted++
    blend(grid, prior, views, i, gain)
    usable++
  }
  let paired = 0
  for (let i = 0; i < n; i++) {
    const start = (i % columns) * tile + Math.floor(i / columns) * tile * side
    const a = mesh.faces[i * 3] * 3,
      b = mesh.faces[i * 3 + 1] * 3,
      c = mesh.faces[i * 3 + 2] * 3
    for (let y = 0; y < tile; y++)
      for (let x = 0; x < Math.min(tile, tile - y + 1); x++) {
        const k = start + y * side + x
        if (prior.support[k]) {
          if (x + y < tile) paired++
          continue
        }
        // Keep the original interpolated vertex colour wherever the second
        // photo is absent. No propagation across disconnected surfaces.
        const scale = 1 / Math.max(tile - 1, x + y)
        for (let ch = 0; ch < 3; ch++) {
          const v = mesh.colors[a + ch]
          prior.output[k * 3 + ch] = encode(
            v + ((mesh.colors[b + ch] - v) * x + (mesh.colors[c + ch] - v) * y) * scale,
          )
        }
      }
  }
  if (!paired) return
  const image = await sharp(prior.output, { raw: { width: side, height: side, channels: 3 } })
    .png()
    .toBuffer()
  return {
    positions: grid.vertices,
    uv: grid.uv,
    image,
    stats: { views: usable, adjusted, paired, texels: (n * tile * (tile + 1)) / 2 },
  }
}

export async function phoneAtlas(mesh, session, records, cameras, readImage) {
  const map = new Map(
    records
      .filter((row) => row.depth?.registration === 'color-frame' && row.depth?.kind !== 'z')
      .map((row) => [row.file, row]),
  )
  return bakePhoneAtlas(
    mesh,
    cameras.filter((c) => map.has(c.file)),
    async (c) => {
      const depth = await loadDepthFrame(session, map.get(c.file), () => {})
      if (!sameLens(c, depth)) return null
      const image = await readImage(c)
      return image ? { ...image, depth } : null
    },
  )
}
