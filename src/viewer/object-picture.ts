/**
 * Fill with AI's picture of an object when the scanner kept no crop of it (a Unity Quest detection, a room-setup volume,
 * an object added by hand): a render of what was scanned around it, never of what the editor draws there itself.
 *
 * The editor draws an object as its scanned box and, near the camera, a stock proxy in its place (./assets.ts: a cyan
 * capsule or cylinder for a sofa, a generic chair or table), an object added by hand as a cone in its label's colour,
 * and the room's planes and meshes as see-through placeholders. A picture of those is described as them ('cyan',
 * 'plastic', 'capsule'), and the answer lands in the Details form as if it were the object's. So the render leaves out
 * every object's nodes and the room structure, and when nothing scanned is left in its view (a point cloud, a splat, a
 * mesh with the capture's own colours) there is no picture to describe.
 *
 * No DOM: the viewer renders; this module says what to leave out and whether anything is left.
 */
import * as THREE from 'three'
import { objectRenderable } from './editor.ts'
import { objectNodeSet, objectNodesOf } from './object-edits.ts'
import { sceneNodeOf } from './scene-nodes.ts'

/**
 * What a picture of an object leaves out under these scan roots: every object's nodes (objectNodeSet: its LOD with the
 * box and the stock proxies, the labelled node above it, a hand-added object's marker), and the room's planes and meshes.
 */
export function pictureHiddenNodes(roots: readonly THREE.Object3D[]): THREE.Object3D[] {
  const hidden = new Set<THREE.Object3D>()
  for (const root of roots) {
    for (const node of objectNodesOf(root)) for (const part of objectNodeSet(node)) hidden.add(part)
    root.traverse((node) => {
      const structure = sceneNodeOf(node, root)
      if (structure) hidden.add(structure.node)
    })
  }
  return [...hidden]
}

/** True for a mesh that carries the capture's own colours: a texture, or a colour per vertex. */
function capturedColours(mesh: THREE.Mesh): boolean {
  if (mesh.geometry?.getAttribute?.('color')) return true
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
  return materials.some((material) => !!(material as THREE.MeshBasicMaterial | undefined)?.map)
}

/**
 * True when something scanned is drawn in `camera`'s view of `scene`: a point cloud, or a mesh with the capture's own
 * colours, that is drawn (it and every node above it visible) and inside the view, or one of `splats` (the splats around
 * the object: its scan's, and any loaded by hand) that is drawn. Call it with the nodes pictureHiddenNodes gives hidden.
 */
export function scannedInView(scene: THREE.Object3D, camera: THREE.Camera, splats: readonly THREE.Object3D[] = []): boolean {
  scene.updateMatrixWorld(true)
  const frustum = new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
  )
  let found = false
  scene.traverseVisible((node) => {
    if (found) return
    if (node instanceof THREE.Points || (node instanceof THREE.Mesh && capturedColours(node))) {
      if (frustum.intersectsObject(node)) found = true
    }
  })
  // A splat around the object is the room it stands in: drawn at all, it is in the picture.
  return found || splats.some((splat) => objectRenderable(splat))
}
