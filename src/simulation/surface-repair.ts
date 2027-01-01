import { MAX_SCENE_MESH_VERTICES } from '../export/scene-gltf.ts'

type Grid = { positions: Float32Array; indices: Uint32Array; uv: Float32Array }
export interface SurfaceRepair {
  version: 1
  method: 'radial-edge-split'
  originalVertices: number
  originalTriangles: number
  addedVertices: number
  addedTriangles: number
  colourGuidedEdges: number
  maxStepM: number
  maxStepFraction: number
  placement: 'original'
}
const W = 512,
  H = 256,
  S = W + 1,
  V = S * (H + 1)
const maxStepM = 0.12,
  maxStepFraction = 0.06

// Work on the unaltered panorama, before the viewer's lighting or overlays. The
// depth grid has 3.75 source pixels per interval. Read the pixels just once.
function edgeLocator(image?: HTMLImageElement) {
  if (!image) return null
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx || !canvas.width || !canvas.height) return null
  ctx.drawImage(image, 0, 0)
  const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height)
  return (a: number, b: number) => {
    const dx = (((b % S) - (a % S)) * width) / W,
      dy = ((Math.floor(b / S) - Math.floor(a / S)) * height) / H
    const x = ((a % S) * width) / W,
      y = (Math.floor(a / S) * height) / H
    const offset = (t: number) => {
      const u = Math.min(width - 1, Math.floor(x + t * dx))
      const v = Math.min(height - 1, Math.floor(y + t * dy))
      return 4 * (v * width + u)
    }
    // Only a distinct local contrast can displace the midpoint. Keep the cut
    // between the two samples even when the scene has an unrelated texture.
    let best = 0,
      runnerUp = 0,
      cut = 0.5
    const steps = Math.max(2, Math.round(Math.hypot(dx, dy)))
    let left = offset(0)
    for (let i = 1; i <= steps; i++) {
      const right = offset(i / steps)
      const contrast =
        Math.abs(data[left] - data[right]) +
        Math.abs(data[left + 1] - data[right + 1]) +
        Math.abs(data[left + 2] - data[right + 2])
      if (contrast > best) {
        runnerUp = best
        best = contrast
        cut = (i - 0.5) / steps
      } else runnerUp = Math.max(runnerUp, contrast)
      left = right
    }
    if (best < 72 || best < runnerUp * 1.4) return 0.5
    return Math.max(0.25, Math.min(0.75, cut))
  }
}

/** Extend the two surfaces in a cut cell to their common *image* edge.
 * The near and far sides have different 3D vertices. No triangle spans the
 * jump, and added faces are never evidence for other repairs or tag positions.
 * Only decoded, ordered HDRI grids are accepted. The original buffers stay
 * byte-for-byte prefixes, including UVs, so the change can be undone exactly. */
export function repairSurface(grid: Grid, image?: HTMLImageElement): Grid & { repair: SurfaceRepair } {
  const { positions, indices, uv } = grid
  if (
    positions.length !== 3 * V ||
    uv.length !== 2 * V ||
    !indices.length ||
    indices.length % 3 ||
    indices.length > W * H * 6
  )
    throw Error('Expected a complete simulation depth grid.')
  const radii = new Float64Array(V)
  const supported = new Uint8Array(V)
  const originalVertices = V
  const originalTriangles = indices.length / 3
  const missing: number[] = []
  let cursor = 0
  function inspect(a: number, b: number, c: number, polar: boolean) {
    if (indices[cursor] === a && indices[cursor + 1] === b && indices[cursor + 2] === c) {
      cursor += 3
      supported[a] = supported[b] = supported[c] = 1
    } else if (!polar) missing.push(a, b, c)
  }
  for (let y = 0; y <= H; y++)
    for (let x = 0; x <= W; x++) {
      const i = y * S + x
      radii[i] = Math.hypot(positions[3 * i], positions[3 * i + 1], positions[3 * i + 2])
      if (!(radii[i] > 0 && radii[i] < 33) || uv[2 * i] !== x / W || uv[2 * i + 1] !== 1 - y / H)
        throw Error('Invalid simulation grid sample.')
      if (x === W || y === H) continue
      const polar = y === 0 || y === H - 1
      inspect(i, i + S, i + 1, polar)
      inspect(i + S, i + S + 1, i + 1, polar)
    }
  if (cursor !== indices.length)
    throw Error('Unexpected grid topology. Restore the original before applying again.')
  const locate = edgeLocator(image)
  const extra: number[] = [],
    tex: number[] = [],
    faces: number[] = []
  const splits = new Map<number, number>()
  const cuts = new Map<number, number>()
  let colourGuidedEdges = 0
  const near = (a: number, b: number) =>
    Math.abs(radii[a] - radii[b]) <= Math.min(maxStepM, maxStepFraction * Math.min(radii[a], radii[b]))
  // Two coincident texture coordinates, two distinct depths. Adjacent cut
  // triangles reuse the same endpoint on their own side of the silhouette.
  function vertex(x: number, y: number, z: number, r: number, u: number, v: number) {
    const ratio = r / Math.hypot(x, y, z)
    const index = V + extra.length / 3
    extra.push(x * ratio, y * ratio, z * ratio)
    tex.push(u, v)
    return index
  }
  function edge(i: number, j: number) {
    const a = Math.min(i, j),
      b = Math.max(i, j),
      key = a * V + b
    const side = i * V + j
    const existing = splits.get(side)
    if (existing !== undefined) return existing
    let t = cuts.get(key)
    if (t === undefined) {
      t = locate?.(a, b) ?? 0.5
      if (t !== 0.5) colourGuidedEdges++
      cuts.set(key, t)
    }
    const left = (1 - t) / radii[a],
      right = t / radii[b]
    const index = vertex(
      positions[a * 3] * left + positions[b * 3] * right,
      positions[a * 3 + 1] * left + positions[b * 3 + 1] * right,
      positions[a * 3 + 2] * left + positions[b * 3 + 2] * right,
      radii[i],
      uv[a * 2] * (1 - t) + uv[b * 2] * t,
      uv[a * 2 + 1] * (1 - t) + uv[b * 2 + 1] * t,
    )
    splits.set(side, index)
    return index
  }
  // A junction of three distinct depths often occurs at a thin structure.
  // Limit each side to its own angular sector. No unsupported sample can seed
  // a patch and the three vertices at the junction stay separate in space.
  function junction(a: number, b: number, c: number) {
    if (supported[a] + supported[b] + supported[c] < 2 || V + extra.length / 3 + 9 > MAX_SCENE_MESH_VERTICES)
      return
    const ray = (k: number) =>
      positions[3 * a + k] / radii[a] + positions[3 * b + k] / radii[b] + positions[3 * c + k] / radii[c]
    const u = (uv[2 * a] + uv[2 * b] + uv[2 * c]) / 3,
      v = (uv[2 * a + 1] + uv[2 * b + 1] + uv[2 * c + 1]) / 3
    const x = ray(0),
      y = ray(1),
      z = ray(2)
    function sector(i: number, j: number, k: number) {
      if (!supported[i]) return
      const mid = vertex(x, y, z, radii[i], u, v)
      faces.push(i, edge(i, j), mid, i, mid, edge(i, k))
    }
    sector(a, b, c)
    sector(b, c, a)
    sector(c, a, b)
  }
  function complete(a: number, b: number, c: number) {
    const ab = near(a, b),
      bc = near(b, c),
      ca = near(c, a)
    if (ab && bc && ca) {
      if (supported[a] && supported[b] && supported[c]) faces.push(a, b, c)
      return
    }
    if (!ab && !bc && !ca) return junction(a, b, c)
    // A ramp through a middle sample cannot establish a foreground boundary.
    if (Number(ab) + Number(bc) + Number(ca) !== 1) return
    // Cyclic permutations preserve the winding of both halves of the grid.
    if (bc) [a, b, c] = [b, c, a]
    else if (ca) [a, b, c] = [c, a, b]
    if (supported[a] + supported[b] + supported[c] < 2 || V + extra.length / 3 + 4 > MAX_SCENE_MESH_VERTICES)
      return
    if (supported[a] && supported[b]) {
      const bCut = edge(b, c),
        aCut = edge(a, c)
      faces.push(a, b, bCut, a, bCut, aCut)
    }
    if (supported[c]) faces.push(c, edge(c, a), edge(c, b))
  }
  for (let i = 0; i < missing.length; i += 3) complete(missing[i], missing[i + 1], missing[i + 2])
  const vertices = new Float32Array(positions.length + extra.length)
  vertices.set(positions)
  vertices.set(extra, positions.length)
  const triangles = new Uint32Array(indices.length + faces.length)
  triangles.set(indices)
  triangles.set(faces, indices.length)
  const coords = new Float32Array(uv.length + tex.length)
  coords.set(uv)
  coords.set(tex, uv.length)
  return {
    positions: vertices,
    indices: triangles,
    uv: coords,
    repair: {
      version: 1,
      method: 'radial-edge-split',
      originalVertices,
      originalTriangles,
      addedVertices: extra.length / 3,
      addedTriangles: faces.length / 3,
      colourGuidedEdges,
      maxStepM,
      maxStepFraction,
      placement: 'original',
    },
  }
}

export function originalSurface(grid: Grid, repair: SurfaceRepair): Grid {
  const { originalVertices: v, originalTriangles: t, addedVertices, addedTriangles } = repair
  if (
    repair.version !== 1 ||
    repair.method !== 'radial-edge-split' ||
    v !== V ||
    ![t, addedVertices, addedTriangles].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    !t ||
    grid.positions.length !== 3 * (v + addedVertices) ||
    grid.uv.length !== 2 * (v + addedVertices) ||
    grid.indices.length !== 3 * (t + addedTriangles) ||
    grid.indices.subarray(0, 3 * t).some((i) => i >= v)
  )
    throw Error('Surface revision does not match this mesh.')
  return {
    positions: grid.positions.slice(0, v * 3),
    uv: grid.uv.slice(0, v * 2),
    indices: grid.indices.slice(0, t * 3),
  }
}
