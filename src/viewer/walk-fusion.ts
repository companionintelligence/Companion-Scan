import * as THREE from 'three'
import { pointsLayerOf } from './layer-rows.ts'
import type { RoomFit, SyncAnchor } from '../shared/room-sync.ts'

/** Camera-aligned surface points only. Do not silently mix in a sparse reconstruction
 * or a splat in the solver's arbitrary units. Keep the first sample at overlaps. */
export function combinePoints(base: THREE.Object3D, moving: THREE.Object3D, fit: RoomFit, mark?: SyncAnchor) {
  const keySet = new Set<number>(),
    coordinates: number[] = [],
    colours: number[] = []
  const transform = new THREE.Matrix4().makeRotationY(fit.yaw).setPosition(fit.x, fit.y, fit.z)
  const p = new THREE.Vector3()
  function add(root: THREE.Object3D, apply: boolean) {
    let count = 0
    root.updateMatrixWorld(true)
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Points) || pointsLayerOf(obj.userData) === 'depth') return
      const a = obj.geometry.getAttribute('position'),
        b = obj.geometry.getAttribute('color')
      if (!a || !b || a.count !== b.count || a.itemSize !== 3 || b.itemSize < 3 || count + a.count > 300000)
        throw Error('Unsupported samples')
      for (let i = 0; i < a.count; i++) {
        p.fromBufferAttribute(a, i).applyMatrix4(obj.matrixWorld)
        if (apply) p.applyMatrix4(transform)
        const r = b.getX(i),
          g = b.getY(i),
          bl = b.getZ(i)
        if (![p.x, p.y, p.z, r, g, bl].every(Number.isFinite) || p.length() > 500)
          throw Error('Invalid sample')
        // 1.5 cm voxels, signed indices fit in 17 bits per axis.
        const key =
          (Math.round(p.x / 0.015) * 131072 + Math.round(p.y / 0.015)) * 131072 + Math.round(p.z / 0.015)
        if (keySet.has(key)) continue
        keySet.add(key)
        coordinates.push(p.x, p.y, p.z)
        colours.push(r, g, bl)
      }
      count += a.count
    })
    if (!count) throw Error('No measured samples')
  }
  add(base, false)
  const original = keySet.size
  add(moving, true)
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(coordinates, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3))
  const cloud = new THREE.Points(
    geometry,
    new THREE.PointsMaterial({ size: 3, vertexColors: true, sizeAttenuation: false, toneMapped: false }),
  )
  cloud.name = 'Combined surface samples'
  cloud.userData = { units: 'm', source: 'registered walks', fit, original, added: keySet.size - original }
  if (mark) {
    const marker = new THREE.Object3D()
    marker.name = 'Sync point'
    marker.position.copy(mark.position)
    marker.userData = { label: mark.label, forward: mark.forward }
    cloud.add(marker)
  }
  return cloud
}

// Snapshot the visible layers before waiting for the exporter. The reference
// surface occludes points behind walls. Never export hidden depth or cameras.
export function combinedLayers(cloud: THREE.Points, surface?: THREE.Group) {
  const layers = new THREE.Group()
  layers.name = 'Aligned walks'
  layers.add(cloud.clone())
  if (surface) {
    const mesh = surface.clone()
    mesh.name = 'Reference surface'
    mesh.traverse((item) => {
      if (item instanceof THREE.Camera || item instanceof THREE.Points) item.visible = false
    })
    layers.add(mesh)
  }
  return layers
}

export async function exportCombined(cloud: THREE.Points, surface?: THREE.Group) {
  const layers = combinedLayers(cloud, surface)
  const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js')
  const out = await new GLTFExporter().parseAsync(layers, { binary: true, onlyVisible: true })
  if (!(out instanceof ArrayBuffer)) throw Error('Export failed')
  const url = URL.createObjectURL(new Blob([out], { type: 'model/gltf-binary' }))
  const a = document.createElement('a')
  a.href = url
  a.download = 'combined-walks.glb'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
