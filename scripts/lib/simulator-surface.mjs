// Metric, per-texel reprojection for a native OpenXR global mesh. Source order and
// vertex positions are preserved. Avoid interpolating camera UVs over long faces.
import { coverOcclusions } from './mesh-inpaint.mjs'
import { Quaternion, Vector3 } from 'three'
import { check } from './simulator-gltf.mjs'

export const minIncidence = 0.48
const obliqueFloor = 0.3
export const side = 3072

export function nativeFaces(mesh, bytes) {
  const { vertices, indices, rotation, origin } = mesh
  check(
    Number.isSafeInteger(vertices) &&
      vertices > 0 &&
      vertices < 500000 &&
      Number.isSafeInteger(indices) &&
      indices > 0 &&
      indices % 3 === 0 &&
      indices <= 1500000 &&
      bytes.byteLength === 12 * vertices + 4 * indices,
    'Bad native mesh length',
  )
  check(
    rotation.length === 4 && origin.length === 3 && [...origin, ...rotation].every(Number.isFinite),
    'Bad native mesh pose',
  )
  const q = new Quaternion(...rotation),
    o = new Vector3(...origin)
  check(Math.abs(q.length() - 1) < 0.01, 'Bad mesh orientation')
  q.normalize()
  const raw = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const points = Array.from({ length: vertices }, (_, i) => {
    const v = new Vector3(...[0, 4, 8].map((k) => raw.getFloat32(12 * i + k, true))).applyQuaternion(q).add(o)
    check(v.length() < 1000, 'Invalid native position')
    return v
  })
  const faces = []
  for (let i = 0; i < indices; i += 3) {
    const ids = [0, 1, 2].map((j) => raw.getUint32(12 * vertices + 4 * (i + j), true))
    check(
      ids.every((j) => j < vertices),
      'Bad mesh index',
    )
    // Rotate each triangle cyclically to put its longest edge along U.
    const len = ids.map((id, k) => points[id].distanceTo(points[ids[(k + 1) % 3]]))
    const start = len.indexOf(Math.max(...len))
    const [a, b, c] = [0, 1, 2].map((j) => points[ids[(start + j) % 3]])
    const du = b.clone().sub(a),
      ca = c.clone().sub(a)
    const normal = du.clone().cross(ca),
      area = 0.5 * normal.length(),
      width = du.length()
    du.normalize()
    const x = ca.dot(du),
      dv = ca.addScaledVector(du, -x),
      height = dv.length()
    faces.push({
      ids,
      a,
      b,
      c,
      du,
      dv: dv.normalize(),
      normal: normal.normalize(),
      area,
      width,
      height,
      x,
      center: a.clone().add(b).add(c).divideScalar(3),
      start,
    })
  }
  return faces
}

// A clipping step matters when a wall or piece of furniture crosses the camera.
export function raster(depth, w, h, a, b, c) {
  const u = b.x - a.x,
    v = b.y - a.y,
    l = c.x - a.x,
    k = c.y - a.y,
    det = u * k - l * v
  if (Math.abs(det) < 1e-7) return
  const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x))),
    x1 = Math.min(w - 1, Math.ceil(Math.max(a.x, b.x, c.x)))
  const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y))),
    y1 = Math.min(h - 1, Math.ceil(Math.max(a.y, b.y, c.y)))
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const i = x + 0.5 - a.x,
        j = y + 0.5 - a.y,
        r = (i * k - j * l) / det,
        s = (j * u - i * v) / det
      if (r < 0 || s < 0 || r + s > 1) continue
      const z = 1 / ((1 - r - s) / a.z + r / b.z + s / c.z)
      const at = y * w + x
      if (depth[at] > z) depth[at] = z
    }
}

export function depthBuffer(faces, cam) {
  const {
    w,
    h,
    transform: t,
    position: [ox, oy, oz],
  } = cam
  const depth = new Float32Array(w * h).fill(Infinity),
    cache = new Map(),
    near = 0.05
  function local(v) {
    const hit = cache.get(v)
    if (hit) return hit
    const x = v.x - ox,
      y = v.y - oy,
      z = v.z - oz
    const result = new Vector3(
      t[0][0] * x + t[1][0] * y + t[2][0] * z,
      t[0][1] * x + t[1][1] * y + t[2][1] * z,
      -(t[0][2] * x + t[1][2] * y + t[2][2] * z),
    )
    cache.set(v, result)
    return result
  }
  const projected = (v) => ({ x: cam.cx + (cam.fx * v.x) / v.z, y: cam.cy - (cam.fy * v.y) / v.z, z: v.z })
  for (const f of faces) {
    const poly = [local(f.a), local(f.b), local(f.c)]
    if (poly.every((p) => p.z < near)) continue
    const vertices = []
    for (let i = 0; i < 3; i++) {
      const a = poly[i],
        b = poly[(i + 1) % 3]
      if (a.z >= near) vertices.push(projected(a))
      if (a.z >= near !== b.z >= near) vertices.push(projected(a.clone().lerp(b, (near - a.z) / (b.z - a.z))))
    }
    for (let i = 2; i < vertices.length; i++) raster(depth, w, h, vertices[0], vertices[i - 1], vertices[i])
  }
  return depth
}

export function atlas(faces) {
  const ordered = faces.toSorted((a, b) => b.height - a.height)
  for (let scale = 160; scale > 3; scale *= 0.9) {
    let x = 0,
      y = 0,
      row = 0
    for (const f of ordered) {
      const w = Math.max(2, Math.ceil(f.width * scale) + 1),
        h = Math.max(2, Math.ceil(f.height * scale) + 1)
      if (x + w + 4 > side) {
        x = 0
        y += row
        row = 0
      }
      if (w + 4 > side || y + h + 4 > side) {
        y = side + 1
        break
      }
      f.tile = { x: x + 2, y: y + 2, w, h }
      x += w + 4
      row = Math.max(row, h + 4)
    }
    if (y > side) continue
    const pos = new Float32Array(side * side * 3),
      rgb = Buffer.alloc(side * side * 3),
      score = new Float32Array(side * side),
      source = new Uint16Array(side * side)
    for (const f of faces) {
      const { x, y, w, h } = f.tile,
        peak = f.width ? f.x / f.width : 0
      f.uv = [
        [0, 0],
        [1, 0],
        [peak, 1],
      ].map(([u, v]) => [(x + 0.5 + u * (w - 1)) / side, (y + 0.5 + v * (h - 1)) / side])
      const ranges = []
      for (let j = 0; j < h; j++) {
        const v = j / (h - 1),
          left = peak * v,
          right = left + 1 - v
        const lo = Math.max(0, Math.floor(left * (w - 1))),
          hi = Math.min(w - 1, Math.ceil(right * (w - 1)))
        const base = (y + j) * side + x
        ranges.push([base + lo, base + hi])
        for (let i = lo; i <= hi; i++) {
          const d = Math.min(right, Math.max(left, i / (w - 1))) * f.width,
            e = v * f.height,
            p = 3 * (base + i)
          pos[p] = f.a.x + d * f.du.x + e * f.dv.x
          pos[p + 1] = f.a.y + d * f.du.y + e * f.dv.y
          pos[p + 2] = f.a.z + d * f.du.z + e * f.dv.z
        }
      }
      f.rows = ranges
    }
    // Second candidate stores relative score and RGB in one word.
    const runner = new Uint32Array(side * side)
    const runnerSource = new Uint16Array(side * side)
    return { pos, rgb, score, source, runner, runnerSource, scale }
  }
  throw Error('Native mesh exceeds texture capacity')
}

// Bilinear taps live on different rays. On a plane, reciprocal camera depth is
// affine in image coordinates, so each tap can be checked at its actual center.
// A neighboring plane 1 cm in front must not donate a pixel to the back plane.
function supports(actual, inverseDepth) {
  return Math.abs(1 - actual * inverseDepth) < 0.00025 + 0.0015 * inverseDepth
}

function matchesRaster(camera, depth, mask) {
  const pixels = camera.w * camera.h
  return (depth == null || depth.length === pixels) && (mask == null || mask.length === pixels)
}

// Gather colour evidence from the same visible, unmasked pixels used for
// projection. Re-read one verified photo at a time instead of retaining the
// decoded sequence. Four bytes per atlas texel cost 36 MiB at 3072².
export async function projectViews(faces, s, views, load) {
  const reference = s && views.length >= 4 ? new Uint32Array(s.source.length) : null
  // Opt-in for registered surfaces. Reserve the high byte for a camera
  // index (1..254), or 255 when two different origins agree on an estimate.
  if (reference && s.checkPairs && views.length <= 254) {
    s.pairs = new Uint32Array(s.source.length)
    s.views = views
  }
  const cameras = []
  for (const gather of reference ? [true, false] : [false]) {
    for (const [i, c] of views.entries()) {
      const image = await load(c, i)
      // An incomplete raster would otherwise make missing mask values
      // read as clear. Exclude it from reference, texture and field fitting.
      if (!image || !matchesRaster(c, image.depth, image.mask)) continue
      if (s)
        project(
          faces,
          s,
          c,
          image.pixels,
          gather ? i : cameras.length,
          image.depth,
          image.mask,
          reference,
          gather,
        )
      if (!gather) cameras.push(c)
    }
  }
  return cameras
}

// The high byte records the viewing side and count. A two-sided observation
// makes the reference ambiguous, so leave the geometric ranking unchanged.
function gatherColour(reference, k, back, red, green, blue) {
  const word = reference[k]
  const count = (word >>> 24) & 127
  if (count && word >>> 31 !== back) {
    reference[k] = 127 << 24
    return
  }
  if (count >= 126) return
  const next = count + 1
  reference[k] =
    (back << 31) |
    (next << 24) |
    (Math.round((((word >>> 16) & 255) * count + red) / next) << 16) |
    (Math.round((((word >>> 8) & 255) * count + green) / next) << 8) |
    Math.round(((word & 255) * count + blue) / next)
}

// Steep views can agree on a colour without resolving surface detail.
// Never let one win a direct observation, seed a point or bridge a thin
// wall. Preserve one real pixel rather than averaging a shifted texture.
function pairColour(s, k, id, f, red, green, blue) {
  const value = s.pairs[k]
  const first = value >>> 24
  if (!first) {
    s.pairs[k] = ((id + 1) << 24) | (red << 16) | (green << 8) | blue
    return
  }
  if (first === 255 || first === id + 1) return
  const a = s.views[first - 1].position,
    b = s.views[id].position
  if ((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2 < 0.12 ** 2) return
  const side = (p) =>
    (p[0] - f.center.x) * f.normal.x + (p[1] - f.center.y) * f.normal.y + (p[2] - f.center.z) * f.normal.z
  if (side(a) * side(b) <= 0) return
  if (
    Math.max(
      Math.abs(((value >>> 16) & 255) - red),
      Math.abs(((value >>> 8) & 255) - green),
      Math.abs((value & 255) - blue),
    ) <= 22
  )
    s.pairs[k] = value | 0xff000000
}

/**
 * @param {Float32Array|null|undefined} visibility
 * @param {Uint8Array|null|undefined} mask
 * @param {Uint32Array|null|undefined} reference
 */
export function project(
  faces,
  s,
  cam,
  img,
  id,
  visibility = null,
  mask = null,
  reference = null,
  gather = false,
) {
  const {
    w,
    h,
    fx,
    fy,
    position: [ox, oy, oz],
    transform: t,
  } = cam
  const { pos, rgb, score, source, runner, runnerSource } = s
  if (!matchesRaster(cam, visibility, mask)) return
  const depth = visibility ?? depthBuffer(faces, cam)
  const axis = new Vector3(t[0][2], t[1][2], t[2][2]).negate(),
    eye = new Vector3(ox, oy, oz),
    delta = new Vector3(),
    plane = new Vector3()
  const cutoff = gather && s.pairs ? obliqueFloor : minIncidence
  const margin = Math.max(1, Math.min(w, h) * 0.075)
  for (const f of faces) {
    delta.subVectors(f.center, eye)
    const d = delta.dot(axis),
      dist = delta.length(),
      normalDistance = Math.abs(delta.dot(f.normal))
    if (d + f.width < 0.05 || normalDistance < cutoff * (dist - f.width)) continue
    plane.crossVectors(f.du, f.dv)
    const offset = plane.dot(delta)
    if (Math.abs(offset) < 1e-8) continue
    const dx = (plane.x * t[0][0] + plane.y * t[1][0] + plane.z * t[2][0]) / (offset * fx)
    const dy = -(plane.x * t[0][1] + plane.y * t[1][1] + plane.z * t[2][1]) / (offset * fy)
    // In camera coordinates the rows of the local projection Jacobian are
    // fx (1, 0, -u) / Z and fy (0, 1, -v) / Z, restricted to the face.
    // Their components along the normal do not contribute to the footprint.
    const nx = dx * offset * fx
    const ny = -dy * offset * fy
    const nz = plane.dot(axis)
    for (const [lo, hi] of f.rows)
      for (let k = lo; k <= hi; k++) {
        const j = k * 3,
          x = pos[j] - ox,
          y = pos[j + 1] - oy,
          z = pos[j + 2] - oz
        const Z = x * axis.x + y * axis.y + z * axis.z
        if (Z <= 0.055) continue
        const X = cam.cx + (fx * (x * t[0][0] + y * t[1][0] + z * t[2][0])) / Z
        if (X < 2 || X >= w - 2) continue
        const Y = cam.cy - (fy * (x * t[0][1] + y * t[1][1] + z * t[2][1])) / Z
        if (Y < 2 || Y >= h - 2) continue
        const length = Math.sqrt(x * x + y * y + z * z)
        const incidence = Math.abs(f.normal.x * x + f.normal.y * y + f.normal.z * z) / length
        if (incidence < cutoff) continue

        // Prefer frontal, high-resolution crops. Fade the sensor border so
        // tiny pose changes don't cause a hard camera switch there.
        const border = Math.min(1, Math.min(X, w - X, Y, h - Y) / margin)
        const optical = Z / length
        // With the same lens, a camera twice as far away contributes
        // roughly one quarter as many pixels to a patch. Bound that gain
        // for close-ups so a moving foreground edge cannot dominate.
        let value = (incidence * incidence * optical * optical * border) / Math.max(0.4, length * length)
        if (value * 1.04 < score[k] * 0.72) continue
        // The incidence angle alone misses off-axis shear and unequal focal
        // lengths. Prefer views with a round pixel footprint on the surface
        // and enough source samples along its less resolved axis. Keep the
        // only visible view if a better one was never captured.
        const rx = (X - cam.cx) / fx
        const ry = (cam.cy - Y) / fy
        const trace =
          fx * fx * (1 + rx * rx - (nx - nz * rx) ** 2) + fy * fy * (1 + ry * ry - (ny - nz * ry) ** 2)
        const area = (fx * fy * incidence) / optical
        const major = 0.5 * (trace + Math.sqrt(Math.max(0, trace * trace - 4 * area * area)))
        const roundness = Math.min(1, area / major)
        const density = Math.sqrt(area * roundness) / Z
        if (incidence < minIncidence && (roundness < 0.34 || density < 18 || optical < 0.62 || border < 0.75))
          continue
        value *= roundness * roundness * Math.min(1, density / (s.scale || 1))
        if (value * 1.04 < score[k] * 0.72) continue
        const ix = Math.floor(X - 0.5),
          iy = Math.floor(Y - 0.5),
          u = X - 0.5 - ix,
          v = Y - 0.5 - iy,
          pixel = iy * w + ix
        // A masked tap can leak a moving object into the baked texture.
        if (mask && (mask[pixel] || mask[pixel + 1] || mask[pixel + w] || mask[pixel + w + 1])) continue
        const inv = 1 / Z - u * dx - v * dy
        const a = supports(depth[pixel], inv) ? (1 - u) * (1 - v) : 0
        const b = supports(depth[pixel + 1], inv + dx) ? u * (1 - v) : 0
        const c = supports(depth[pixel + w], inv + dy) ? (1 - u) * v : 0
        const e = supports(depth[pixel + w + 1], inv + dx + dy) ? u * v : 0
        const support = a + b + c + e
        if (support < 0.35) continue
        const p = pixel * 3,
          q = p + 3 * w
        // A small sharpness tie-break only for complete, depth-consistent crops.
        // A contrast edge at an occluder should never win the view selection.
        const detail =
          support > 0.999
            ? Math.min(32, Math.abs(img[p + 1] - img[p + 4]) + Math.abs(img[p + 1] - img[q + 1]))
            : 0
        value *= support * support * (1 + detail / 800)
        const best = score[k]
        if (value <= best && (!runner || value < best * 0.75 || value * 255 <= (runner[k] >>> 24) * best))
          continue
        const red = Math.round((a * img[p] + b * img[p + 3] + c * img[q] + e * img[q + 3]) / support)
        const green = Math.round(
          (a * img[p + 1] + b * img[p + 4] + c * img[q + 1] + e * img[q + 4]) / support,
        )
        const blue = Math.round((a * img[p + 2] + b * img[p + 5] + c * img[q + 2] + e * img[q + 5]) / support)
        if (reference) {
          const back = offset < 0 ? 1 : 0
          if (gather) {
            if (incidence < minIncidence) {
              if (support >= 0.98) pairColour(s, k, id, f, red, green, blue)
            } else if (support >= 0.8) gatherColour(reference, k, back, red, green, blue)
            continue
          }
          const word = reference[k]
          const count = (word >>> 24) & 127
          if (count >= 4 && count < 127 && word >>> 31 === back) {
            // A nearby reflection or a foreground object missing from the
            // mesh can otherwise win on resolution alone. The mean only
            // ranks source pixels. It is never painted onto the surface.
            const residual =
              (Math.abs(((word >>> 16) & 255) - red) +
                Math.abs(((word >>> 8) & 255) - green) +
                Math.abs((word & 255) - blue)) /
              3
            value /= 1 + Math.min(8, (residual / 25) ** 2)
            if (value <= best && (!runner || value < best * 0.75 || value * 255 <= (runner[k] >>> 24) * best))
              continue
          }
        }
        if (value <= best) {
          runner[k] = (Math.round((255 * value) / best) << 24) | (red << 16) | (green << 8) | blue
          runnerSource[k] = id + 1
          continue
        }
        if (runner && best > 0) {
          runner[k] =
            (Math.round((255 * best) / value) << 24) | (rgb[j] << 16) | (rgb[j + 1] << 8) | rgb[j + 2]
          runnerSource[k] = source[k]
        }
        score[k] = value
        source[k] = id + 1
        rgb[j] = red
        rgb[j + 1] = green
        rgb[j + 2] = blue
      }
  }
}

// Cross-fade close, compatible observations. Never average across a strong
// color discontinuity or across the two sides of a thin sheet.
function reconcile(f, s, cameras, counts) {
  if (!s.runner) return 0
  const sides = cameras.map((c) =>
    Math.sign(
      (c.position[0] - f.center.x) * f.normal.x +
        (c.position[1] - f.center.y) * f.normal.y +
        (c.position[2] - f.center.z) * f.normal.z,
    ),
  )
  let blended = 0
  for (const [lo, hi] of f.rows)
    for (let k = lo; k <= hi; k++) {
      const candidate = s.runner[k],
        ratio = (candidate >>> 24) / 255
      if (ratio <= 0.75) continue
      const primary = s.source[k] - 1,
        other = s.runnerSource[k] - 1
      if (sides[primary] !== sides[other]) continue
      const j = 3 * k,
        rgb = s.rgb
      const dr = ((candidate >>> 16) & 255) - rgb[j]
      const dg = ((candidate >>> 8) & 255) - rgb[j + 1]
      const db = (candidate & 255) - rgb[j + 2]
      const error = Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db))
      if (error > 36) {
        // Avoid ghosting on disagreeing near-ties. Prefer the camera supported
        // by the rest of this face rather than a one-pixel island.
        if (ratio < 0.94 || counts[other] <= 3 * counts[primary]) continue
        rgb[j] += dr
        rgb[j + 1] += dg
        rgb[j + 2] += db
        s.source[k] = other + 1
      } else {
        const t = (ratio - 0.75) * 4
        const alpha = 0.5 * t * t * (3 - 2 * t)
        rgb[j] = Math.round(rgb[j] + alpha * dr)
        rgb[j + 1] = Math.round(rgb[j + 1] + alpha * dg)
        rgb[j + 2] = Math.round(rgb[j + 2] + alpha * db)
        blended++
      }
    }
  return blended
}
// A per-face winner can flip one triangle in an otherwise continuous wall,
// exposing a hole to a single-sided viewer. Vote over smooth connected patches
// only. Never propagate across a crease, a non-manifold edge or a second shell.
export function orientPatches(faces) {
  const edges = new Map(),
    links = new Map()
  for (const f of faces) {
    if (!f.ids) continue
    links.set(f, [])
    for (let i = 0; i < 3; i++) {
      const a = f.ids[i],
        b = f.ids[(i + 1) % 3]
      const key = Math.min(a, b) * 500000 + Math.max(a, b)
      if (!edges.has(key)) edges.set(key, [])
      edges.get(key).push(f)
    }
  }
  for (const pair of edges.values()) {
    if (pair.length !== 2) continue
    const [a, b] = pair
    if (Math.abs(a.normal.dot(b.normal)) < 0.98) continue
    links.get(a).push(b)
    links.get(b).push(a)
  }
  const seen = new Set()
  let corrected = 0
  for (const seed of faces) {
    if (!links.get(seed)?.length || seen.has(seed)) continue
    const group = [seed]
    seen.add(seed)
    let vote = 0
    for (const f of group) {
      const sign = f.normal.dot(seed.normal) < 0 ? -1 : 1
      vote += sign * (f.reverse ? -1 : 1) * f.area * (0.1 + f.coverage)
      for (const next of links.get(f)) {
        if (seen.has(next) || Math.abs(seed.normal.dot(next.normal)) < 0.95) continue
        seen.add(next)
        group.push(next)
      }
    }
    if (Math.abs(vote) < 1e-10) continue
    for (const f of group) {
      const reverse = vote * f.normal.dot(seed.normal) < 0
      if (f.reverse !== reverse) corrected++
      f.reverse = reverse
    }
  }
  return corrected
}

// Fill only very small holes in a continuous chart. A source of zero stays
// zero: neither field estimates nor earlier fills can seed further propagation.
export function fillPatch(f, s, k) {
  const { pos, source, rgb } = s
  const row = Math.floor(k / side) - f.tile.y
  const radius = Math.min(16, Math.ceil(s.scale * 0.08))
  const p = k * 3
  let red = 0,
    green = 0,
    blue = 0,
    weight = 0,
    count = 0,
    nearest = Infinity
  let directions = 0
  for (let direction = 0; direction < 8; direction++) {
    const dx = [1, -1, 0, 0, 1, -1, 1, -1][direction]
    const dy = [0, 0, 1, -1, 1, -1, -1, 1][direction]
    for (let distance = 1; distance <= radius; distance++) {
      const line = f.rows[row + dy * distance]
      const i = k + distance * (dx + side * dy)
      if (!line || i < line[0] || i > line[1]) break
      if (!source[i]) continue
      const q = i * 3
      const d2 = (pos[q] - pos[p]) ** 2 + (pos[q + 1] - pos[p + 1]) ** 2 + (pos[q + 2] - pos[p + 2]) ** 2
      if (d2 > 0.08 ** 2) break
      const w = 1 / (d2 + 0.00001)
      if (
        count &&
        Math.max(
          Math.abs(red / weight - rgb[q]),
          Math.abs(green / weight - rgb[q + 1]),
          Math.abs(blue / weight - rgb[q + 2]),
        ) > 48
      )
        return false
      red += w * rgb[q]
      green += w * rgb[q + 1]
      blue += w * rgb[q + 2]
      weight += w
      count++
      directions |= 1 << direction
      nearest = Math.min(nearest, d2)
      break
    }
  }
  // Require observations on opposite sides, or close multi-ray support at
  // the triangle edge. Reject conflicting colours and open-ended extrapolation.
  if (!(directions & (directions >>> 1) & 0x55) && !(count >= 3 && nearest <= 0.03 ** 2)) return false
  rgb[p] = Math.round(red / weight)
  rgb[p + 1] = Math.round(green / weight)
  rgb[p + 2] = Math.round(blue / weight)
  return true
}

// Pixels around each triangle duplicate its edge only in the gutter. Inside,
// retain a diagnostic matte wherever there is no reliable source observation.
export function finish(faces, s, cameras, estimate, preserveWinding = false, complete = false) {
  const missing = complete && estimate ? new Uint8Array(s.source.length) : null
  const { source, rgb } = s
  const counts = new Uint32Array(cameras.length),
    eye = new Vector3(),
    middle = new Vector3()
  for (const c of cameras) middle.add(new Vector3(...c.position))
  middle.divideScalar(cameras.length)
  let blended = 0,
    pairArea = 0,
    interpolated = 0,
    interpolatedArea = 0,
    estimated = 0,
    estimatedArea = 0,
    area = 0,
    seenArea = 0,
    texels = 0,
    observed = 0
  for (const f of faces) {
    let n = 0,
      valid = 0,
      pairs = 0,
      patched = 0,
      filled = 0,
      primary = -1
    counts.fill(0)
    if (s.runner) {
      for (const [lo, hi] of f.rows) for (let i = lo; i <= hi; i++) if (source[i]) counts[source[i] - 1]++
      blended += reconcile(f, s, cameras, counts)
      counts.fill(0)
    }
    for (const [lo, hi] of f.rows)
      for (let i = lo; i <= hi; i++) {
        const id = source[i] - 1
        n++
        if (id >= 0) {
          valid++
          counts[id]++
          if (primary < 0 || counts[id] > counts[primary]) primary = id
        } else if (estimate && fillPatch(f, s, i)) {
          patched++
          filled++
        } else if (s.pairs && s.pairs[i] >>> 24 === 255) {
          const word = s.pairs[i]
          rgb[3 * i] = (word >>> 16) & 255
          rgb[3 * i + 1] = (word >>> 8) & 255
          rgb[3 * i + 2] = word & 255
          pairs++
          filled++
        } else if (estimate?.(s.pos, 3 * i, rgb, f.normal)) {
          filled++
        } else {
          if (missing) missing[i] = 1
          rgb[3 * i] = 107
          rgb[3 * i + 1] = 127
          rgb[3 * i + 2] = 130
        }
      }
    f.reverse =
      !preserveWinding &&
      (primary < 0 ? eye.copy(middle) : eye.fromArray(cameras[primary].position))
        .sub(f.center)
        .dot(f.normal) < 0
    f.primary = primary
    f.coverage = valid / n
    f.interpolated = patched / n
    interpolated += patched
    interpolatedArea += f.area * f.interpolated
    pairArea += (f.area * pairs) / n
    f.estimated = filled / n
    estimated += filled
    estimatedArea += (f.area * filled) / n
    area += f.area
    seenArea += f.area * f.coverage
    texels += n
    observed += valid
  }
  const stabilizedWinding = preserveWinding ? 0 : orientPatches(faces)
  const completion = missing ? coverOcclusions(faces, s, missing) : { total: 0, area: 0 }
  estimatedArea += completion.area
  estimated += completion.total
  for (const f of faces) {
    const { x, y, w, h } = f.tile
    for (let j = -2; j < h + 2; j++) {
      const [lo, hi] = f.rows[Math.min(h - 1, Math.max(0, j))]
      for (let i = -2; i < w + 2; i++) {
        const dst = (y + j) * side + x + i
        if (dst >= lo && dst <= hi) continue
        const src = Math.max(lo, Math.min(hi, (y + Math.min(h - 1, Math.max(0, j))) * side + x + i))
        rgb.copy(rgb, 3 * dst, 3 * src, 3 * src + 3)
      }
    }
  }
  return {
    stabilizedWinding,
    continued: completion.total,
    continuedAreaFraction: completion.area / area,
    texels,
    observed,
    blended,
    estimated,
    interpolated,
    interpolatedAreaFraction: interpolatedArea / area,
    estimatedArea,
    pairArea,
    estimatedAreaFraction: estimatedArea / area,
    area,
    estimatedObservedArea: seenArea,
    projectedAreaFraction: seenArea / area,
  }
}

// A local field-colour estimate is useful on occluded or steep faces. This
// never moves a vertex or contributes a sample to the measured coverage count.
// Reject off-plane points and require local support for distant estimates.
export function colourFromPoints(xyz, rgba) {
  const step = 0.14
  check(
    xyz instanceof Float32Array &&
      rgba instanceof Uint8Array &&
      xyz.length * 4 === rgba.length * 3 &&
      xyz.length > 0,
    'Invalid field attributes',
  )
  const cells = new Map()
  const code = (x, y, z) => x * 32768 * 32768 + y * 32768 + z
  const curve = Array.from({ length: 256 }, (_, i) => {
    const q = i / 255
    return 255 * (q <= 0.0031308 ? q * 12.92 : 1.055 * q ** (1 / 2.4) - 0.055)
  })
  for (let i = 0; i < xyz.length; i += 3) {
    const x = xyz[i],
      y = xyz[i + 1],
      z = xyz[i + 2]
    check(Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) < 1000, 'Invalid field position')
    const id = code(Math.floor(x / step), Math.floor(y / step), Math.floor(z / step))
    let bucket = cells.get(id)
    if (!bucket) {
      bucket = []
      cells.set(id, bucket)
    }
    bucket.push(i)
  }
  return (p, j, rgb, normal) => {
    const x = p[j],
      y = p[j + 1],
      z = p[j + 2],
      ix = Math.floor(x / step),
      iy = Math.floor(y / step),
      iz = Math.floor(z / step)
    let r = 0,
      g = 0,
      b = 0,
      total = 0,
      nearest = Infinity,
      support = 0
    for (let u = -1; u <= 1; u++)
      for (let v = -1; v <= 1; v++)
        for (let w = -1; w <= 1; w++) {
          const bucket = cells.get(code(ix + u, iy + v, iz + w))
          if (!bucket) continue
          for (const k of bucket) {
            const dx = x - xyz[k],
              dy = y - xyz[k + 1],
              dz = z - xyz[k + 2]
            const d2 = dx * dx + dy * dy + dz * dz
            if (d2 >= step * step) continue
            const offset = dx * normal.x + dy * normal.y + dz * normal.z
            if (Math.abs(offset) > 0.045) continue
            support++
            nearest = Math.min(nearest, d2)
            const weight = ((1 - d2 / (step * step)) / (0.0008 + d2 + offset * offset * 3)) ** 2
            const at = (k / 3) * 4
            r += weight * curve[rgba[at]]
            g += weight * curve[rgba[at + 1]]
            b += weight * curve[rgba[at + 2]]
            total += weight
          }
        }
    if (total === 0 || (nearest > 0.045 ** 2 && support < 3)) return false
    rgb[j] = Math.round(r / total)
    rgb[j + 1] = Math.round(g / total)
    rgb[j + 2] = Math.round(b / total)
    return true
  }
}
