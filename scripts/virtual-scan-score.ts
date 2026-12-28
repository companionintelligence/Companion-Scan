import { COLLINEAR_SPREAD_RATIO, matMul3, matVec3, transpose3, umeyamaSimilarity } from '../server/splat/splat_align.ts'
import { openCvW2cToC2w } from '../server/splat/splat_train_dataset.ts'
import { readPlyCentres } from '../server/splat/splat_ply_stats.ts'
import type { V3 } from '../tests/unit/server/toy_sfm_scene.ts'
import type { VirtualTruth } from './virtual-scan-paths.ts'

interface Solved {
  frames: { file: string; cameraToWorld: unknown }[]
  camera?: { fx: number; fy: number }
}

/** Unsigned distance to the nearest closed box face. A sparse point close to a
 * hidden face counts here too. This is a geometry residual, not completeness. */
function nearestSurface(p: V3, geometry: VirtualTruth['geometry']) {
  let nearest = Infinity
  for (const { min, max } of geometry) {
    let inside = Infinity, outside2 = 0
    for (let k = 0; k < 3; k++) {
      const edge = Math.min(p[k] - min[k], max[k] - p[k])
      inside = Math.min(inside, edge)
      if (edge < 0) outside2 += edge * edge
    }
    nearest = Math.min(nearest, outside2 > 0 ? Math.sqrt(outside2) : inside)
  }
  return nearest
}

const rms = (values: number[]) => Math.sqrt(values.reduce((sum, v) => sum + v * v, 0) / values.length)

/** The similarity is fitted on even capture instants only. The errors reported
 * here use odd capture instants. All images still participate in the SfM solve. */
export function scoreVirtualScan(truth: VirtualTruth, solved: Solved, cloud?: Uint8Array) {
  const known = new Map(truth.frames.map(f => [f.file, f]))
  const matches = solved.frames.map(({ file, cameraToWorld }) => {
    const frame = known.get(file)
    const camera = openCvW2cToC2w(cameraToWorld)
    if (!frame) throw Error('Invalid or duplicate camera correspondence')
    if (!camera) throw Error('Invalid camera rotation or transform')
    known.delete(file)
    const rotation = camera.slice(0, 3).map(r => r.slice(0, 3))
    const identity = matMul3(rotation, transpose3(rotation))
    const [a, b, c] = rotation
    const det = a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])
    if (Math.abs(det - 1) > 1e-4 || identity.some((row, i) => row.some((v, j) => Math.abs(v - Number(i === j)) > 1e-4))) {
      throw Error('Invalid camera rotation')
    }
    return { frame, center: camera.slice(0, 3).map(r => r[3]) as V3, rotation }
  })
  const anchors = matches.filter(m => m.frame.sample % 2 === 0)
  const test = matches.filter(m => m.frame.sample % 2 === 1)
  const fit = umeyamaSimilarity(anchors.map(m => m.center), anchors.map(m => m.frame.position))
  const baselineM = Math.max(0, ...matches.flatMap(({ frame: a }) =>
    matches.map(({ frame: b }) => Math.hypot(...a.position.map((v, i) => v - b.position[i])))))
  const counts = { expected: truth.frames.length, registered: matches.length, anchors: anchors.length, evaluated: test.length, baselineM }
  if (anchors.length < 3 || !test.length || baselineM < 1e-6 || fit.degenerate ||
      fit.spreadRatio < COLLINEAR_SPREAD_RATIO || !(fit.scale > 0)) {
    return { ...counts, degenerate: true as const }
  }
  const apply = (p: V3) => matVec3(fit.rotation, p).map((v, i) => v * fit.scale + fit.translation[i]) as V3
  const errors = test.map(({ frame, center }) => 1000 * Math.hypot(...apply(center).map((v, i) => v - frame.position[i])))
  const angles = test.map(({ frame, rotation }) => {
    const delta = matMul3(matMul3(fit.rotation, rotation), transpose3(frame.rotation))
    const cos = (delta[0][0] + delta[1][1] + delta[2][2] - 1) / 2
    return 180 / Math.PI * Math.acos(Math.min(1, Math.max(-1, cos)))
  })
  const lens = solved.camera
  const focalErrorPct = lens && [lens.fx, lens.fy].every(v => Number.isFinite(v) && v > 0)
    ? 100 * Math.max(Math.abs(lens.fx / truth.focalPx - 1), Math.abs(lens.fy / truth.focalPx - 1)) : null

  let surfaces
  if (cloud) {
    const points = readPlyCentres(cloud)
    if (!points?.declaredCount || points.declaredCount * 3 !== points.xyz.length || !points.xyz.every(Number.isFinite)) {
      throw Error('Expected a complete sparse PLY')
    }
    const distances: number[] = []
    for (let i = 0; i < points.xyz.length; i += 3) {
      const p = apply([points.xyz[i], points.xyz[i + 1], points.xyz[i + 2]])
      distances.push(1000 * nearestSurface(p, truth.geometry))
    }
    distances.sort((a, b) => a - b)
    const quantile = (q: number) => distances[Math.ceil(q * distances.length) - 1]
    surfaces = { points: points.declaredCount, medianMm: quantile(0.5), p95Mm: quantile(0.95) }
  }
  return { ...counts, degenerate: false as const, centerRmsMm: rms(errors), centerMaxMm: Math.max(...errors),
    orientationRmsDeg: rms(angles), focalErrorPct, surfaces }
}
