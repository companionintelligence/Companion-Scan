// Offline projection for static, registered OpenXR rooms. Target images are
// intentionally absent from rendering. They are opened only for scoring.
import assert from 'node:assert/strict'
import { Matrix4 } from 'three'

const world = camera => new Matrix4().set(...camera.transform.flat())
const inRange = z => z >= .12 && z <= 12
const direct = Math.cos(3 * Math.PI / 180) ** 2
const separation = (a, b) => Math.hypot(...a.position.map((p, k) => p - b.position[k]))

/** Stable order in metric stage coordinates, independent of image colour.
 * Prefer the closest camera looking the same way. A 60° turn adds a metre. */
export function neighbours(target, sources) {
  const cost = view => {
    const [x, y, z] = target.position
    const [a, b, c] = view.position
    const d = [0, 1, 2].reduce((n, i) => n + (view.transform[i][2] - target.transform[i][2]) ** 2, 0)
    return (a - x) ** 2 + (b - y) ** 2 + (c - z) ** 2 + d
  }
  return sources.map(view => ({ view, cost: cost(view) })).sort((a, b) => a.cost - b.cost).map(row => row.view)
}

/** Reconstruct a target view from a registered mesh and ordered source photos.
 * Backproject pixel centres, including the two eyes' different principal points.
 * A secondary view may repair a gap, never overwrite the primary measurement. */
export function projectView(target, sources) {
  const { rgb, mask } = render(target, sources, false)
  return { rgb, mask }
}

// Probe pixels can be 15 original pixels apart. Do not use adjacent samples
// on that coarse grid to test local colour support. Only a full rendering
// can supply output colours, and it always applies the patch check.
function render(target, sources, probe) {
  const { w, h, depth } = target
  const rgb = Buffer.alloc(w * h * 3)
  const mask = new Uint8Array(w * h)
  const toWorld = world(target)
  assert.equal(depth.length, w * h)
  const votes = !probe && sources.length >= 3 ? new Uint16Array(w * h) : null
  const tentative = new Uint8Array(w * h)
  // The primary image is immutable. A later camera may replace a fallback
  // only with a nearer-axis direct ray. Single-image probes still need the
  // measured angle for source selection.
  const parallax = probe || sources.length >= 3 ? new Float32Array(w * h) : null
  assert(sources.length <= 255)
  for (const [index, source] of sources.entries()) {
    const { w: sw, h: sh, rgb: bytes } = source
    assert.equal(source.depth.length, sw * sh)
    assert.equal(bytes.length, sw * sh * 3)
    const independent = sources.map(other => separation(source, other) >= .12)
    const m = world(source).invert().multiply(toWorld).elements
    for (let y = 0; y < h; ++y) {
      const ry = (target.cy - y - .5) / target.fy
      for (let x = 0; x < w; ++x) {
        const i = y * w + x, d = depth[i]
        if ((mask[i] && !parallax?.[i]) || !inRange(d)) continue
        // Camera space is +Y up, -Z forward. Depth is optical-axis Z.
        const u = (x + .5 - target.cx) * d / target.fx, v = ry * d
        const a = m[0] * u + m[4] * v - m[8] * d
        const b = m[1] * u + m[5] * v - m[9] * d
        const c = m[2] * u + m[6] * v - m[10] * d
        const X = a + m[12], Y = b + m[13], Z = -c - m[14]
        if (!inRange(Z)) continue
        // Opposite sides of a thin sheet can share exactly the same depth.
        // Refuse large view changes rather than painting its back onto its face.
        const dot = X * a + Y * b - Z * c
        const lengths = (X * X + Y * Y + Z * Z) * (u * u + v * v + d * d)
        if (dot <= 0 || dot * dot < .5 * lengths) continue
        const slanted = dot * dot < direct * lengths
        const angle = Math.max(0, 1 - dot * dot / lengths)
        if (mask[i] && (slanted || angle >= parallax[i])) continue
        const px = source.cx + source.fx * X / Z - .5
        const py = source.cy - source.fy * Y / Z - .5
        if (px < -.5 || px >= sw - .5 || py < -.5 || py >= sh - .5) continue
        const ix = Math.floor(px), iy = Math.floor(py), dx = px - ix, dy = py - iy
        let r = 0, g = 0, blue = 0, sum = 0
        // Check each bilinear tap against its own depth. Never sample across a
        // silhouette, extrapolate a missing triangle or wrap at an image edge.
        for (let t = 0; t < 4; ++t) {
          const col = ix + (t & 1), row = iy + (t >> 1)
          if (col < 0 || row < 0 || col >= sw || row >= sh) continue
          const j = col + sw * row
          if (!inRange(source.depth[j]) || Math.abs(source.depth[j] - Z) > .004 + .008 * Z) continue
          const k = (t & 1 ? dx : 1 - dx) * (t & 2 ? dy : 1 - dy)
          sum += k
          r += k * bytes[j * 3]
          g += k * bytes[j * 3 + 1]
          blue += k * bytes[j * 3 + 2]
        }
        if (sum < .5) continue
        // A rough mesh can hide an occluder. For a fallback more than 3°
        // off the target ray, ask another camera at least 12 cm away to
        // corroborate the colour. Keep the sharper first sample, no blending.
        if (index && slanted) {
          if (tentative[i]) {
            if (independent[tentative[i]] &&
              Math.abs(rgb[3 * i] - r / sum) + Math.abs(rgb[3 * i + 1] - g / sum) +
              Math.abs(rgb[3 * i + 2] - blue / sum) <= 3 * 12) {
              mask[i] = 1
              if (votes) votes[i] = tentative[i] * 256 + index
            }
            continue
          }
          tentative[i] = index
        } else {
          mask[i] = 1
          // A direct replacement no longer belongs to an oblique patch.
          if (votes) votes[i] = 0
        }
        if (parallax) parallax[i] = index || sources.length === 1 ? angle : 0
        rgb[3 * i] = Math.round(r / sum)
        rgb[3 * i + 1] = Math.round(g / sum)
        rgb[3 * i + 2] = Math.round(blue / sum)
      }
    }
  }
  for (let i = 0; i < mask.length; ++i) {
    // Slivers of accidental agreement can paint an occluder onto a wall.
    // Require a small patch with the same camera pair and continuous depth.
    // Use the unfiltered votes to avoid eroding along the traversal order.
    if (votes?.[i]) {
      const pair = votes[i], z = depth[i], step = .01 + .03 * z, x = i % w
      let support = 0
      if (x && votes[i - 1] === pair && Math.abs(depth[i - 1] - z) <= step) ++support
      if (x + 1 < w && votes[i + 1] === pair && Math.abs(depth[i + 1] - z) <= step) ++support
      if (votes[i - w] === pair && Math.abs(depth[i - w] - z) <= step) ++support
      if (votes[i + w] === pair && Math.abs(depth[i + w] - z) <= step) ++support
      if (support < 2) mask[i] = 0
    }
    if (tentative[i] && !mask[i]) rgb.fill(0, 3 * i, 3 * i + 3)
  }
  return { rgb, mask, parallax }
}

/** A nearby camera can have exactly the same blind spot. Prefer sources
 * that see the missing part of the mesh, then seek additional positions
 * for corroboration. Use only mesh visibility, ray angles and agreement between sources. */
export function supportingViews(target, ranked, first) {
  if (!ranked.length) return []
  // Odd stride keeps probe centres exactly on original target pixel centres.
  const stride = Math.min(target.w, target.h) >= 100 ? 15 : 1
  const w = Math.floor(target.w / stride), h = Math.floor(target.h / stride)
  const depth = new Float32Array(w * h)
  const probe = { ...target, depth, w, h, cx: target.cx / stride, cy: target.cy / stride,
    fx: target.fx / stride, fy: target.fy / stride }
  for (let i = 0; i < depth.length; ++i) {
    const x = Math.floor((i % w + .5) * stride)
    const y = Math.floor((Math.floor(i / w) + .5) * stride)
    const at = x + y * target.w
    if (!first.mask[at]) depth[i] = target.depth[at]
  }
  const all = ranked.slice(1).map(view => {
    const { mask, parallax } = render(probe, [view], true)
    return { view, mask, parallax }
  })
  const choose = penalty => {
    const options = all.slice()
    const selected = [ranked[0]]
    const weights = new Float32Array(depth.length).fill(1)
    while (selected.length < 8 && options.length) {
      let best = -1, gain = 0
      for (const [index, { view, mask, parallax }] of options.entries()) {
        let benefit = 0
        for (let i = 0; i < weights.length; ++i) benefit += weights[i] * mask[i] / (1 + penalty * parallax[i])
        // Diverse camera centres reduce the chance that one unmodelled
        // foreground object supplies both votes at almost the same angle.
        benefit /= 1 + separation(target, view) ** 2
        if (selected.slice(1).some(other => separation(view, other) < .12)) benefit *= .1
        if (benefit > gain) { best = index; gain = benefit }
      }
      if (best === -1) break
      const [{ view, mask }] = options.splice(best, 1)
      selected.push(view)
      for (let i = 0; i < weights.length; ++i) if (mask[i]) weights[i] *= .35
    }
    return selected
  }
  const broad = choose(0)
  // Depth noise displaces a projected edge most when the rays disagree.
  // A 7° change halves this alternative’s weight. Still compare against
  // the broad set so a small nearby crop cannot starve wider coverage.
  const close = choose(1 / Math.sin(7 * Math.PI / 180) ** 2)
  if (broad.every((v, i) => v === close[i])) return broad
  // Rank by corroborated rays in the holes, penalizing parallax.
  const score = views => {
    const { mask, parallax } = render(probe, views, true)
    let utility = 0
    for (let i = 0; i < mask.length; ++i) {
      if (mask[i]) utility += 1 / (1 + 8 * parallax[i])
    }
    return utility
  }
  const selected = score(close) >= score(broad) ? close : broad
  // A final independent view may confirm an oblique sample that the
  // winning set could not verify or supply a closer direct fallback.
  for (const view of selected === broad ? close : broad) {
    if (!selected.includes(view)) return [...selected, view]
  }
  return selected
}

// Store integer sums, so a room or suite can be pooled without averaging
// percentages from different denominators. Black is a valid observed colour.
export function comparePixels(target, before, after, heldOut) {
  assert.equal(heldOut.length, target.depth.length * 3)
  const m = { pixels: target.depth.length, rays: 0, before: 0, after: 0, common: 0, added: 0, lost: 0,
    beforeError: 0, afterError: 0, commonBefore: 0, commonAfter: 0, addedError: 0, addedBad: 0 }
  const error = (bytes, j) => Math.abs(bytes[j] - heldOut[j]) + Math.abs(bytes[j + 1] - heldOut[j + 1]) +
    Math.abs(bytes[j + 2] - heldOut[j + 2])
  for (let i = 0; i < target.depth.length; ++i) {
    if (!inRange(target.depth[i])) continue
    ++m.rays
    const a = before.mask[i], b = after.mask[i]
    const e = a ? error(before.rgb, i * 3) : 0, f = b ? error(after.rgb, i * 3) : 0
    m.before += a
    m.after += b
    m.beforeError += e
    m.afterError += f
    if (a && b) {
      ++m.common
      m.commonBefore += e
      m.commonAfter += f
    } else if (a) ++m.lost
    else if (b) {
      ++m.added
      m.addedError += f
      if (f > 3 * 24) ++m.addedBad
    }
  }
  return m
}

// Use the full camera orientation. A deliberately rolled view also counts
// as a change. Unit quaternions q and -q describe the same orientation.
export function distinctView(a, b) {
  const rotation = a.rotation.reduce((sum, value, i) => sum + b.rotation[i] * value, 0)
  return Math.abs(rotation) <= Math.cos(Math.PI / 30) ||
    Math.hypot(...a.position.map((v, i) => v - b.position[i])) >= .2
}
