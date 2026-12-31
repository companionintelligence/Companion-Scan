/** Original illustrative parts in plan metres. Furniture has its own pivots.
 * Nothing here is evidence of a surface, finish or object in the source scan. */
import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import type { DesignItem } from './design.ts'

const finishes = {
  Oak: [0xb38355, 0.52, 0],
  Walnut: [0x593623, 0.46, 0],
  Clearance: [0xffc14d, 0.57, 0.1],
  Brass: [0xe3ad5e, 0.31, 0.6],
  Porcelain: [0xf5eee2, 0.34, 0.02],
  Graphite: [0x2e373d, 0.38, 0.31],
  Glass: [0x182329, 0.18, 0.2],
  Steel: [0xbac2c4, 0.36, 0.54],
  Linen: [0xd7954f, 0.92, 0],
  Sage: [0x66877b, 0.54, 0.02],
  Black: [0x12191b, 0.65, 0],
} as const
type Finish = keyof typeof finishes

export function furniture(item: DesignItem, ordinal: number, detail: 'editable' | 'preview' = 'editable') {
  const group = new THREE.Group()
  group.name = item.kind + '-' + (ordinal + 1)
  group.position.set(item.x, 0, item.z)
  group.rotation.y = (item.rotation * Math.PI) / 180
  const { width: w, depth: d, height: h, kind } = item
  const materials = new Map<Finish, THREE.MeshStandardMaterial>()
  function surface(name: Finish) {
    let material = materials.get(name)
    if (!material) {
      const [color, roughness, metalness] = finishes[name]
      material = new THREE.MeshStandardMaterial({ color, roughness, metalness })
      material.name = name
      materials.set(name, material)
    }
    return material
  }
  function part(name: string, finish: Finish, shape: THREE.BufferGeometry, x: number, y: number, z: number) {
    const mesh = new THREE.Mesh(shape, surface(finish))
    mesh.name = group.name + '-' + name
    mesh.position.set(x * w, y * h, z * d)
    group.add(mesh)
    return mesh
  }
  function box(
    name: string,
    finish: Finish,
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    depth: number,
    radius = 0.005,
  ) {
    const a = w * width,
      b = h * height,
      c = d * depth
    if (detail === 'preview' && name === 'reed')
      return part(name, finish, new THREE.BoxGeometry(a, b, c), x, y, z)
    const bevel = Math.min(radius, Math.min(a, b, c) * 0.42)
    return part(name, finish, new RoundedBoxGeometry(a, b, c, 1, bevel), x, y, z)
  }
  function pull(x: number, y: number, length: number, finish: Finish = 'Brass') {
    for (const side of [-1, 1]) box('mount', finish, x + side * length * 0.39, y, 0.464, 0.015, 0.018, 0.05)
    box('pull', finish, x, y, 0.488, length, 0.02, 0.024, 0.008)
  }
  if (item.open && item.projection > 0) {
    const y = Math.min(0.21, h / 2)
    // The projected panel remains an envelope, not an inferred hinge path.
    const panel = part(
      'open-clearance',
      'Clearance',
      new THREE.BoxGeometry(w, Math.min(0.05, h), item.projection),
      0,
      y / h,
      0.5 + item.projection / (2 * d),
    )
    panel.userData = { role: 'proposed clearance envelope' }
  }
  if (kind === 'chair' || kind === 'table') {
    const chair = kind === 'chair'
    const top = chair ? 0.52 : 1
    for (const x of [-1, 1])
      for (const z of [-1, 1]) {
        const size = Math.min(w, d) * (chair ? 0.045 : 0.047)
        part(
          'leg',
          'Walnut',
          new THREE.CylinderGeometry(size, size * 0.69, h * (top - 0.04), 12),
          x * 0.39,
          (top - 0.04) / 2,
          z * 0.37,
        )
        if (chair && z < 0) box('upright', 'Walnut', x * 0.39, 0.7, -0.41, 0.063, 0.53, 0.073, 0.01)
      }
    if (chair) {
      box('rail', 'Walnut', 0, 0.429, 0, 0.93, 0.058, 0.9, 0.02)
      box('seat', 'Linen', 0, 0.487, 0.036, 1, 0.078, 0.928, 0.039)
      box('back', 'Walnut', 0, 0.874, -0.444, 1, 0.252, 0.112, 0.034)
      box('back-pad', 'Linen', 0, 0.867, -0.388, 0.929, 0.224, 0.089, 0.032)
    } else {
      box('apron', 'Walnut', 0, 0.896, 0, 0.86, 0.114, 0.82)
      box('top', 'Oak', 0, 0.966, 0, 1, 0.068, 1, 0.025)
    }
    return group
  }
  const fridge = kind === 'fridge'
  const oven = kind === 'oven'
  const wash = kind === 'dishwasher'
  const island = kind === 'island'
  const appliance = fridge || oven || wash
  const base = fridge ? 0.032 : 0.095
  const cap = fridge ? 1 : 0.954
  const front = appliance ? 'Steel' : island ? 'Oak' : 'Sage'
  box('plinth', island ? 'Walnut' : 'Graphite', 0, base / 2, -0.04, 0.94, base, 0.86)
  box(
    'carcass',
    appliance ? 'Graphite' : island ? 'Oak' : 'Sage',
    0,
    (cap + base) / 2,
    -0.045,
    fridge ? 1 : 0.993,
    cap - base,
    0.91,
  )
  if (!fridge) box('worktop', oven ? 'Glass' : 'Porcelain', 0, 0.977, 0, 1, 0.046, 1, 0.009)
  if (fridge) {
    for (const side of [-1, 1]) {
      box('door', 'Steel', 0.25 * side, 0.661, 0.427, 0.493, 0.678, 0.056, 0.014)
      box('grip', 'Graphite', 0.053 * side, 0.605, 0.477, 0.022, 0.237, 0.046)
    }
    box('freezer', 'Steel', 0, 0.175, 0.427, 0.993, 0.282, 0.056, 0.014)
    pull(0, 0.28, 0.68, 'Graphite')
  } else if (oven || wash) {
    box('control', 'Graphite', 0, 0.882, 0.428, 0.986, 0.135, 0.06)
    box('display', 'Glass', 0, 0.888, 0.46, 0.37, 0.068, 0.01)
    for (const sign of [-1, 1]) {
      const dial = part('dial', 'Steel', new THREE.CylinderGeometry(1, 1, 1, 24), sign * 0.365, 0.883, 0.475)
      const r = Math.min(w, h) * (oven ? 0.038 : 0.016)
      dial.scale.set(r, 0.033 * d, r)
      dial.rotation.x = Math.PI / 2
      if (oven)
        for (const side of [-1, 1]) {
          const ring = part(
            'induction',
            'Steel',
            new THREE.RingGeometry(0.96, 1, 40),
            side * 0.238,
            1,
            sign * 0.232,
          )
          ring.scale.setScalar(Math.min(w, d) * (sign === side ? 0.177 : 0.127))
          ring.rotation.x = -Math.PI / 2
          const mat = ring.material
          mat.polygonOffset = true
          mat.polygonOffsetFactor = -1
          mat.polygonOffsetUnits = -1
        }
    }
    if (!item.open) {
      box('panel', oven ? 'Glass' : front, 0, 0.454, 0.425, 0.986, 0.706, 0.052)
      if (oven) box('window', 'Black', 0, 0.398, 0.454, 0.813, 0.41, 0.012)
      pull(0, 0.737, 0.77, 'Steel')
    } else {
      box('interior', 'Black', 0, 0.452, 0.418, 0.92, 0.675, 0.018)
      for (let i = 0; i < 3; i++) box('rack', 'Steel', 0, 0.239 + i * 0.184, 0.45, 0.845, 0.014, 0.058)
    }
  } else {
    // Two banks per metre, bounded even on a large user-defined cabinet.
    const count = Math.max(1, Math.min(6, Math.round(w / 0.59)))
    for (let i = 0; i < count; i++) {
      const x = (i + 0.5) / count - 0.5
      if (island) {
        box('panel', 'Oak', x, 0.526, 0.43, 0.995 / count, 0.84, 0.058)
        for (let j = 0; j < 10; j++)
          box('reed', 'Oak', x + (j - 4.5) / (10 * count), 0.526, 0.475, 0.075 / count, 0.84, 0.034, 0.009)
      } else {
        box('drawer', front, x, 0.841, 0.427, 0.988 / count, 0.207, 0.054)
        box('door', front, x, 0.417, 0.427, 0.988 / count, 0.627, 0.054)
        pull(x, 0.837, 0.37 / count)
        pull(x, 0.666, 0.37 / count)
      }
    }
  }
  return group
}

export function releaseFurniture(group: THREE.Object3D) {
  const materials = new Set<THREE.Material>()
  group.traverse((object) => {
    if (object instanceof THREE.Mesh || object instanceof THREE.LineSegments) {
      object.geometry.dispose()
      materials.add(object.material)
    }
  })
  materials.forEach((material) => material.dispose())
}
