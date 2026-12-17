import * as THREE from 'three'

/** Only camera visualization nodes, never an ordinary mesh whose subject is a camera. */
export function cameraOverlayLayer(node: THREE.Object3D): 'cameraPath' | 'cameraFrustums' | 'rgbFrames' | null {
  const layer = node.userData['layerType']
  if (layer === 'cameraPath' || layer === 'cameraFrustums' || layer === 'rgbFrames') return layer
  if (node instanceof THREE.CameraHelper || (node instanceof THREE.Line && /frustum/i.test(node.name))) return 'cameraFrustums'
  return null
}

/**
 * Physical extents for framing, inspector dimensions and footprint fallback. Box3.setFromObject
 * also includes hidden children, such as all frame photos and every LOD stand-in at once.
 * Visibility switches should never change the size of a scan.
 */
export function scanGeometryBounds(root: THREE.Object3D, frame: 'world' | 'local' = 'world'): THREE.Box3 {
  root.updateWorldMatrix(true, true)
  const inverse = frame === 'local' ? root.matrixWorld.clone().invert() : null
  const transform = new THREE.Matrix4()
  const bounds = new THREE.Box3()
  const part = new THREE.Box3()
  function visit(node: THREE.Object3D): void {
    const type = node.userData['layerType']
    if (node.userData['visualPreview'] || cameraOverlayLayer(node) || type === 'anchor' || type === 'detections' ||
        node.userData['measureOverlay'] || node instanceof THREE.AxesHelper || node instanceof THREE.BoxHelper) return
    // upgradeSemanticMeshes stores the actual box on the LOD before adding decorative assets.
    const captured = node instanceof THREE.LOD && node.userData['boxExtent']
    if (captured) {
      part.min.copy(captured.min)
      part.max.copy(captured.max)
    } else if (node instanceof THREE.InstancedMesh || node instanceof THREE.SkinnedMesh) {
      if (!node.boundingBox) node.computeBoundingBox()
      if (node.boundingBox) part.copy(node.boundingBox)
      else part.makeEmpty()
    } else if ((node instanceof THREE.Mesh || node instanceof THREE.Line || node instanceof THREE.Points) &&
        node.geometry.getAttribute('position')) {
      if (!node.geometry.boundingBox) node.geometry.computeBoundingBox()
      if (node.geometry.boundingBox) part.copy(node.geometry.boundingBox)
      else part.makeEmpty()
    } else {
      part.makeEmpty()
    }
    if (!part.isEmpty()) {
      bounds.union(part.applyMatrix4(inverse ? transform.multiplyMatrices(inverse, node.matrixWorld) : node.matrixWorld))
    }
    if (!captured) for (const child of node.children) visit(child)
  }
  visit(root)
  return bounds
}
