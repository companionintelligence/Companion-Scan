import * as THREE from 'three'
import { replaySwing, tip } from './designSwing.ts'
import { furniture, releaseFurniture } from './furniture.ts'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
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
    releaseFurniture(proposals)
    proposals.clear()
    if (!snapshot) return
    for (const swing of snapshot.report.swings ?? []) {
      const frame = replaySwing(swing, swing.door.travel)
      if (!frame) continue
      const points: number[] = []
      const add = ([x, z]: number[]) => points.push(x, 0.045, z)
      const steps = Math.ceil(swing.door.travel / 3)
      for (let i = 0; i < steps; i++) {
        add(tip(swing, (swing.door.travel * i) / steps))
        add(tip(swing, (swing.door.travel * (i + 1)) / steps))
      }
      add(swing.pivot)
      add(frame.tip)
      const path = new THREE.BufferGeometry()
      path.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
      proposals.add(new THREE.LineSegments(path, new THREE.LineBasicMaterial({ color: 0xffdb9d })))
      if (frame.contact) {
        const dot = new THREE.Mesh(
          new THREE.SphereGeometry(0.04, 10, 8),
          new THREE.MeshBasicMaterial({ color: 0xff7547 }),
        )
        dot.position.set(frame.contact.at[0], 0.08, frame.contact.at[1])
        proposals.add(dot)
      }
    }
    for (const [i, item] of snapshot.items.entries()) {
      const group = new THREE.Group()
      group.position.set(item.x, 0, item.z)
      group.rotation.y = (item.rotation * Math.PI) / 180
      const color = snapshot.report.conflicts.includes(item.id)
        ? 0xff7547
        : item.id === snapshot.focus
          ? 0x70fbd5
          : 0x69b4ff
      if (snapshot.furnished) {
        const model = furniture(item, i, 'preview')
        // One draw per finish per object. Keep pivots local, and keep real
        // surfaces visible even with the detailed view enabled in passthrough.
        const batches = new Map<THREE.MeshStandardMaterial, THREE.BufferGeometry[]>()
        for (const child of model.children) {
          if (!(child instanceof THREE.Mesh)) continue
          const geometry = child.geometry.index ? child.geometry.toNonIndexed() : child.geometry
          if (geometry !== child.geometry) child.geometry.dispose()
          child.updateMatrix()
          geometry.applyMatrix4(child.matrix)
          const list = batches.get(child.material) ?? []
          list.push(geometry)
          batches.set(child.material, list)
        }
        for (const [material, parts] of batches) {
          if (view === 'passthrough') {
            material.transparent = true
            material.opacity = 0.3
            material.depthWrite = false
            material.side = THREE.FrontSide
          }
          const geometry = mergeGeometries(parts)
          parts.forEach((g) => g.dispose())
          if (geometry) {
            const mesh = new THREE.Mesh(geometry, material)
            mesh.castShadow = mesh.receiveShadow = view === 'editor' && material.name !== 'Clearance'
            group.add(mesh)
          } else material.dispose()
        }
        if (snapshot.report.conflicts.includes(item.id) || item.id === snapshot.focus) {
          const volume = new THREE.BoxGeometry(item.width, item.height, item.depth)
          const outline = new THREE.LineSegments(
            new THREE.EdgesGeometry(volume),
            new THREE.LineBasicMaterial({ color }),
          )
          volume.dispose()
          outline.position.y = item.height / 2
          group.add(outline)
        }
        proposals.add(group)
        continue
      }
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
