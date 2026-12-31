import * as THREE from 'three'
import type { Proposal } from './design.ts'

/** A disposable, display-only layer in plan metres. The editor and immersive
 * viewer own independent copies. Neither layer joins the measured room. */
export function proposalLayer(scene: THREE.Scene, view: 'editor' | 'passthrough') {
  const proposals = new THREE.Group()
  proposals.name = 'What if · proposed layout'
  proposals.visible = false
  proposals.matrixAutoUpdate = false
  scene.add(proposals)
  function replace(snapshot?: Proposal) {
    proposals.visible = false
    proposals.traverse((node) => {
      if (node instanceof THREE.Mesh || node instanceof THREE.LineSegments) {
        node.geometry.dispose()
        node.material.dispose()
      }
    })
    proposals.clear()
    if (!snapshot) return
    for (const item of snapshot.items) {
      const group = new THREE.Group()
      group.position.set(item.x, 0, item.z)
      group.rotation.y = (item.rotation * Math.PI) / 180
      const color = snapshot.report.conflicts.includes(item.id)
        ? 0xff7547
        : item.id === snapshot.focus
          ? 0x70fbd5
          : 0x69b4ff
      function block(w: number, h: number, d: number, y: number, z: number, tint: number) {
        const shape = new THREE.BoxGeometry(w, h, d)
        const surface = new THREE.Mesh(
          shape,
          new THREE.MeshStandardMaterial({
            color: tint,
            transparent: true,
            // Leave real surfaces visible behind the outlines in passthrough.
            opacity: view === 'passthrough' ? 0.3 : 0.64,
            depthWrite: false,
          }),
        )
        const outline = new THREE.LineSegments(
          new THREE.EdgesGeometry(shape),
          new THREE.LineBasicMaterial({ color: tint }),
        )
        surface.position.set(0, y, z)
        surface.add(outline)
        group.add(surface)
      }
      block(item.width, item.height, item.depth, item.height / 2, 0, color)
      block(item.width * 0.7, 0.016, 0.024, item.height + 0.01, item.depth * 0.4, 0xffffff)
      if (item.open)
        block(
          item.width,
          0.05,
          item.projection,
          Math.min(0.21, item.height / 2),
          (item.depth + item.projection) / 2,
          0xffdb9d,
        )
      proposals.add(group)
    }
  }
  return {
    replace,
    // No guessed camera-relative pose. A null transform removes the overlay
    // immediately, including while the user is checking a restored anchor.
    place(transform: readonly number[] | null) {
      proposals.visible = !!transform && !!proposals.children.length
      if (transform) {
        proposals.matrix.fromArray(transform)
        proposals.matrixWorldNeedsUpdate = true
      }
    },
    dispose() {
      replace()
      proposals.removeFromParent()
    },
  }
}
