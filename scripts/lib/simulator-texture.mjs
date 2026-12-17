// Project simulator colour onto the measured anchor planes. Resolve occlusion in
// image space against available proxies. Unsampled texels stay category coloured.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { check, hash } from './simulator-gltf.mjs'

const SIDE = 1536
function pack(faces) {
  for (let scale = 105; scale >= 4; scale *= 0.85) {
    let x = 2,
      y = 2,
      row = 0
    for (const f of faces.toSorted((a, b) => b.height - a.height)) {
      const w = Math.max(3, Math.ceil(scale * f.width)),
        h = Math.max(3, Math.ceil(scale * f.height))
      if (x + w > SIDE - 2) {
        y += row + 4
        row = 0
        x = 2
      }
      if (y + h > SIDE - 2 || w > SIDE - 4) {
        y = SIDE + 1
        break
      }
      f.tile = { x, y, w, h }
      x += w + 4
      row = Math.max(row, h)
    }
    if (y <= SIDE) return
  }
  throw new Error('Room exceeds atlas capacity')
}
function samples(faces) {
  pack(faces)
  const positions = new Float32Array(SIDE * SIDE * 3),
    normals = new Float32Array(SIDE * SIDE * 3)
  const colour = Buffer.alloc(SIDE * SIDE * 3, 69),
    indices = new Uint32Array(SIDE * SIDE)
  let n = 0
  for (const f of faces) {
    const { x, y, w, h } = f.tile
    f.atlasUV = f.uv.map(([u, v]) => [(x + 0.5 + u * (w - 1)) / SIDE, (y + 0.5 + v * (h - 1)) / SIDE])
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        const u = i / (w - 1),
          v = j / (h - 1)
        const slot = (y + j) * SIDE + x + i
        for (let k = 0; k < 3; k++) colour[slot * 3 + k] = (f.colour >> (16 - 8 * k)) & 255
        // A concave room must not contribute samples outside its outline.
        if (f.uv.length !== 4 || f.nonRectangular) {
          let inside = false
          for (let k = 0, p = f.uv.length - 1; k < f.uv.length; p = k++) {
            const [a, b] = f.uv[k],
              [c, d] = f.uv[p]
            if (b > v !== d > v && u < a + ((v - b) * (c - a)) / (d - b)) inside = !inside
          }
          if (!inside) continue
        }
        indices[n] = slot
        for (let k = 0; k < 3; k++) {
          positions[3 * n + k] = f.origin[k] + u * f.du[k] + v * f.dv[k]
          normals[3 * n + k] = f.normal[k]
        }
        n++
      }
  }
  return { positions, normals, colour, indices, n }
}
function project(s, c, img, best) {
  const m = c.transform,
    [cx, cy, cz] = c.position
  const { positions: p, normals: t, colour, indices, n } = s
  const u = new Int32Array(n),
    z = new Float32Array(n),
    depth = new Float32Array(c.w * c.h).fill(Infinity)
  for (let i = 0; i < n; i++) {
    const j = 3 * i,
      x = p[j] - cx,
      y = p[j + 1] - cy,
      r = p[j + 2] - cz
    const d = -(m[0][2] * x + m[1][2] * y + m[2][2] * r)
    if (d <= 0.08) continue
    const X = Math.floor(c.cx + (c.fx * (m[0][0] * x + m[1][0] * y + m[2][0] * r)) / d)
    const Y = Math.floor(c.cy - (c.fy * (m[0][1] * x + m[1][1] * y + m[2][1] * r)) / d)
    if (X < 2 || Y < 2 || X >= c.w - 2 || Y >= c.h - 2) continue
    const slot = Y * c.w + X
    u[i] = slot
    z[i] = d
    if (depth[slot] > d) depth[slot] = d
  }
  for (let i = 0; i < n; i++) {
    const d = z[i],
      a = u[i]
    if (!d || d > Math.min(depth[a], depth[a + 1], depth[a - 1], depth[a - c.w], depth[a + c.w]) + 0.07) continue
    const j = 3 * i,
      x = cx - p[j],
      y = cy - p[j + 1],
      r = cz - p[j + 2]
    const cosine = (x * t[j] + y * t[j + 1] + r * t[j + 2]) / Math.sqrt(x * x + y * y + r * r)
    if (cosine <= 0) continue
    const score = (cosine * d) / (0.1 + x * x + y * y + r * r)
    if (score <= best[i]) continue
    const k = 3 * indices[i]
    best[i] = score
    colour[k] = img[3 * a]
    colour[k + 1] = img[3 * a + 1]
    colour[k + 2] = img[3 * a + 2]
  }
}
export async function bake(root, faces, cameras) {
  const s = samples(faces),
    best = new Float32Array(s.n)
  for (const c of cameras) {
    const bytes = await readFile(join(root, c.file))
    const digest = hash(bytes)
    check(!c.sha256 || digest === c.sha256, 'Image hash mismatch ' + c.file)
    c.sha256 = digest
    const { data, info } = await sharp(bytes, { limitInputPixels: 8192 ** 2 })
      .removeAlpha()
      .toColourspace('srgb')
      .raw()
      .toBuffer({ resolveWithObject: true })
    check(info.width === c.w && info.height === c.h && info.channels === 3, 'Camera/image mismatch ' + c.file)
    project(s, c, data, best)
  }
  // Extend tile colours by two pixels to reduce seams under linear filtering.
  for (const f of faces) {
    const { x, y, w, h } = f.tile
    for (let j = -2; j < h + 2; j++)
      for (let i = -2; i < w + 2; i++) {
        if (i >= 0 && j >= 0 && i < w && j < h) continue
        const at = 3 * ((y + Math.min(h - 1, Math.max(0, j))) * SIDE + x + Math.min(w - 1, Math.max(0, i)))
        s.colour.copy(s.colour, 3 * ((y + j) * SIDE + x + i), at, at + 3)
      }
  }
  const jpeg = await sharp(s.colour, { raw: { width: SIDE, height: SIDE, channels: 3 } })
    .jpeg({ quality: 91, chromaSubsampling: '4:4:4' })
    .toBuffer()
  return { jpeg, covered: best.reduce((sum, v) => sum + Number(v > 0), 0), texels: s.n }
}
