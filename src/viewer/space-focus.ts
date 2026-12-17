import * as THREE from 'three'
import { scanGeometryBounds } from './scan-geometry-bounds.ts'

/**
 * Remove the nearest strips of walls and ceiling while looking from outside. Planes are
 * in the room's local frame, so a rotated or moved scan cuts away the side facing us.
 */
export function pointCutaway(root: THREE.Object3D) {
  const box = scanGeometryBounds(root, 'local')
  const range = box.getSize(new THREE.Vector3())
  const center = box.getCenter(new THREE.Vector3())
  const local = new THREE.Vector3()
  const planes = [new THREE.Plane(), new THREE.Plane(), new THREE.Plane()]
  return (eye: THREE.Vector3) => {
    local.copy(eye)
    root.worldToLocal(local)
    for (const [i, axis] of (['x', 'y', 'z'] as const).entries()) {
      const side = local[axis] > center[axis] ? 1 : -1
      const limit = side > 0 ? box.max[axis] : box.min[axis]
      const plane = planes[i]
      plane.normal.set(0, 0, 0).setComponent(i, -side)
      // Only cut an outside face, with an open floor kept when seen from above.
      const outside = side * (local[axis] - limit) > 0
      const inset = Math.min(range[axis] * 0.12, 0.85)
      plane.constant = outside ? side * limit - inset : 1e6
      plane.applyMatrix4(root.matrixWorld)
    }
    return planes
  }
}

/**
 * A temporary solo view. Keep the person's layer switches intact. Unwind before each normal
 * visibility pass, so late photos, a reload or a new selection cannot overwrite their choices.
 * Walk only the shown branches and their ancestors, leaving anything hidden by an edit alone.
 */
export function isolateLayer(root: THREE.Object3D, targets: THREE.Object3D[], diameter: number) {
  const previous = new Map<THREE.Object3D, boolean>()
  const sizes = new Map<THREE.PointsMaterial, {size: number, attenuate: boolean, planes: THREE.Plane[] | null}>()
  let count = 0
  const set = new Set(targets)
  const ancestors = new Set<THREE.Object3D>()
  for (const target of targets) {
    for (let p = target.parent; p && p !== root; p = p.parent) ancestors.add(p)
  }
  function visit(node: THREE.Object3D) {
    if (node.userData['hidden']) return
    const shown = set.has(node) || ancestors.has(node)
    if (shown !== node.visible) {
      previous.set(node, node.visible)
      node.visible = shown
    }
    if (set.has(node)) {
      node.traverseVisible(child => {
        if (!(child instanceof THREE.Points) || !(child.material instanceof THREE.PointsMaterial)) return
        count += child.geometry.getAttribute('position')?.count ?? 0
        const mat = child.material
        if (!sizes.has(mat)) sizes.set(mat, { size: mat.size, attenuate: mat.sizeAttenuation, planes: mat.clippingPlanes })
        if (mat.sizeAttenuation) {
          mat.sizeAttenuation = false
          mat.needsUpdate = true
        }
        mat.size = diameter
      })
    } else if (shown) {
      for (const child of node.children) visit(child)
    }
  }
  for (const child of root.children) visit(child)
  const clip = count ? pointCutaway(root) : null
  return {
    count,
    cutaway(eye: THREE.Vector3 | null) {
      if (!clip) return
      const planes = eye ? clip(eye) : null
      for (const mat of sizes.keys()) mat.clippingPlanes = planes
    },
    resize(value: number) {
      for (const mat of sizes.keys()) mat.size = value
    },
    restore() {
      for (const [node, visible] of previous) node.visible = visible
      for (const [mat, saved] of sizes) {
        mat.clippingPlanes = saved.planes
        mat.size = saved.size
        mat.sizeAttenuation = saved.attenuate
        if (saved.attenuate) mat.needsUpdate = true
      }
    },
  }
}
