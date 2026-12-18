import * as THREE from 'three'
import { uprightTagBox } from '../ar/walk-tags.ts'
import type { ObjectBox } from '../world/types.ts'
import { ndcToScreen, type ScreenRect } from './pin-geometry.ts'

/** Same upright geometry as the hand-ray targets. Clip rather than drawing
 * an inverted outline when the camera passes through a bounding volume. */
export function outlinePath(raw: ObjectBox, camera: THREE.Camera, view: ScreenRect): string {
  const box = uprightTagBox(raw)
  if (!box) return ''
  const q = new THREE.Quaternion().copy(box.rotation)
  const v = new THREE.Vector3()
  const points: string[] = []
  for (let i = 0; i < 8; i++) {
    v.set(i & 1 ? 0.5 : -0.5, i & 2 ? 0.5 : -0.5, i & 4 ? 0.5 : -0.5)
      .multiply(box.size)
      .applyQuaternion(q)
      .add(box.center)
      .project(camera)
    if (!Number.isFinite(v.x + v.y + v.z) || v.z < -1 || v.z > 1) return ''
    const p = ndcToScreen(v.x, v.y, view)
    points.push(p.x.toFixed(1) + ',' + p.y.toFixed(1))
  }
  return [0, 1, 2, 3, 4, 5, 6, 7]
    .map((i) =>
      [1, 2, 4]
        .filter((bit) => !(bit & i))
        .map((bit) => 'M' + points[i] + 'L' + points[i | bit])
        .join(''),
    )
    .join('')
}
