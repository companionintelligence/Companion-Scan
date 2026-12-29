/** Display-only guard. Expose a verdict, never a pose. The only inputs to the
 * session's registration and saved placement are physical taps and room data. */
import type { AnchorCapability, AnchorHandle } from '../ar/anchors.ts'
import { composeYUpTransform, transformPoint } from '../world/geo.ts'
import type { Vec3 } from '../world/types.ts'

const gap = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)

/** Provisional tolerances in metres. They bound disagreement, not true accuracy. */
export function guideAnchorCheck(anchors: AnchorCapability, handle: AnchorHandle, marks: Vec3[]) {
  let baseline: Vec3[] | undefined
  let latest: number[] | undefined
  const relative = (p: Vec3) => ({ x: p.x - marks[0].x, y: 0, z: p.z - marks[0].z })
  const agrees = (room: Vec3, spot: Vec3) => !!latest && gap(transformPoint(latest, relative(room)), spot) <= 0.12
  function check(floor: number) {
    latest = undefined
    const pose = anchors.anchorPose(handle)
    if (!pose) return 'missing'
    const { x, y, z, w } = pose.rotation
    if (
      ![pose.position.x, pose.position.y, pose.position.z, floor].every(Number.isFinite) ||
      Math.abs(pose.position.y - floor) > 0.1 ||
      !(Math.abs(Math.hypot(x, y, z, w) - 1) < 0.002 && Math.hypot(x, z) < 0.025)
    )
      return 'changed'
    const estimate = composeYUpTransform(pose.position, (2 * Math.atan2(y, w) * 180) / Math.PI)
    const points = marks.map((m) => transformPoint(estimate, relative(m)))
    const first = (baseline ??= points)
    if (points.some((p, i) => gap(first[i], p) > 0.1)) return 'changed'
    latest = estimate
    return 'tracked'
  }
  return { check, agrees }
}
