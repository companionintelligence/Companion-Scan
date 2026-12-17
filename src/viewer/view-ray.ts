/**
 * The ray under a point of the 3D view, for everything that picks or measures in it.
 *
 * Plan looks down on the rooms with their ceilings cut away (`renderer.clippingPlanes`, viewer.ts). A raycast knows nothing of
 * that cut, so a click would land on a ceiling nobody sees. The height of the cut is kept on the camera, which every pick is
 * made through and the ray starts under it.
 */
import * as THREE from 'three'

const CUT_KEY = 'viewCutY'

/** Cuts the view across at a height of the scene, in metres, or puts it back whole with null. */
export function cutView(camera: THREE.Camera, height: number | null): void {
  if (height === null) delete camera.userData[CUT_KEY]
  else camera.userData[CUT_KEY] = height
}

/** Aims `raycaster` at normalised device coordinates (-1 to 1, top +1), from under the cut while there is one. */
export function aimRay(raycaster: THREE.Raycaster, ndx: number, ndy: number, camera: THREE.Camera): THREE.Ray {
  raycaster.near = 0
  raycaster.setFromCamera(new THREE.Vector2(ndx, ndy), camera)
  const cut: unknown = camera.userData[CUT_KEY]
  const { origin, direction } = raycaster.ray
  if (typeof cut === 'number' && origin.y > cut && direction.y < 0) raycaster.near = (cut - origin.y) / direction.y
  return raycaster.ray
}
