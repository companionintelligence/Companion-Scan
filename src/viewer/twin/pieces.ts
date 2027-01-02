/** Illustrative finishes only. The twin's metre boxes, never the trim or
 * shadows, control placement and collisions. No models or maps are fetched. */
import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import type { Kind, Vec } from './types.ts'

function texture(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  draw(canvas.getContext('2d')!)
  const map = new THREE.CanvasTexture(canvas)
  map.colorSpace = THREE.SRGBColorSpace
  map.anisotropy = 2
  return map
}

/** A 25 cm grid, feathered at the edge to keep the view readable when zoomed out. */
export function makeFloor() {
  const map = texture(1024, 1024, c => {
    c.fillStyle = '#eeefeb'
    c.fillRect(0, 0, 1024, 1024)
    c.strokeStyle = '#cdd0ce'
    c.beginPath()
    for (let i = 32; i < 1024; i += 32) {
      c.moveTo(i, 0); c.lineTo(i, 1024)
      c.moveTo(0, i); c.lineTo(1024, i)
    }
    c.stroke()
    const fade = c.createRadialGradient(512, 512, 80, 512, 512, 502)
    fade.addColorStop(0, '#eeefeb00')
    fade.addColorStop(1, '#eeefeb')
    c.fillStyle = fade
    c.fillRect(0, 0, 1024, 1024)
  })
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(8, 8), new THREE.MeshLambertMaterial({ map }))
  ground.rotation.x = -Math.PI / 2
  ground.receiveShadow = true
  return ground
}

function wood() {
  return texture(512, 256, c => {
    c.fillStyle = '#efbf8e'
    c.fillRect(0, 0, 512, 256)
    // Fine, repeatable contours rather than a photographic texture.
    for (let i = 0; i < 256; i++) {
      c.strokeStyle = i % 3 === 0 ? '#90542a24' : '#fff8d61e'
      c.beginPath()
      for (let x = 0; x <= 512; x += 8) {
        const bend = 5 * Math.sin(x / 112 + i / 11) + 1.65 * Math.sin(x / 65 + i / 3) + 1.1 * Math.cos(x / 23 + i / 4)
        c.lineTo(x, i + bend)
      }
      c.stroke()
    }
  })
}

function softContact(kind: Kind, w: number, d: number, legX: number, legZ: number) {
  const map = texture(256, 256, c => {
    const shade = (x: number, z: number, radius: number, density: number) => {
      const g = c.createRadialGradient(x, z, 0, x, z, radius)
      g.addColorStop(0, 'rgba(49,35,26,' + density + ')')
      g.addColorStop(.5, 'rgba(49,35,26,' + density * .46 + ')')
      g.addColorStop(1, 'rgba(49,35,26,0)')
      c.fillStyle = g
      c.fillRect(0, 0, 256, 256)
    }
    if (kind === 'book') {
      c.fillStyle = '#402a2177'
      c.shadowColor = '#392216ac'
      c.shadowBlur = 14
      c.fillRect(53, 53, 150, 150)
    } else {
      shade(128, 128, 128, .2)
      for (const x of [-1, 1]) for (const z of [-1, 1]) {
        const cx = 128 + x * legX * 160, cz = 128 + z * legZ * 160
        shade(cx, cz, 28, .22)
        shade(cx, cz, 10, .58)
      }
    }
  })
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(w * 1.6, d * 1.6),
    new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false }))
  plane.rotation.x = -Math.PI / 2
  return plane
}

export function makePiece(kind: Kind, [w, h, d]: Vec) {
  const group = new THREE.Group()
  const solids = new THREE.Group()
  group.add(solids)
  const finish = (color: number, roughness = .62) => new THREE.MeshStandardMaterial({ color, roughness })
  const brass = finish(0xf7c35f, .32)
  brass.metalness = .28
  const part = (shape: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number) => {
    const mesh = new THREE.Mesh(shape, material)
    mesh.castShadow = mesh.receiveShadow = true
    mesh.position.set(x * w, (y - .5) * h, z * d)
    mesh.userData.kind = kind
    solids.add(mesh)
    return mesh
  }
  // The larger footprint radius and narrower edge bevel are independent.
  function slab(material: THREE.Material, x: number, y: number, z: number,
    width: number, height: number, depth: number, radius: number) {
    const size = Math.max(height * h, 2.5 * radius)
    const shape = new RoundedBoxGeometry(width * w, size, depth * d, 2, radius)
    shape.scale(1, height * h / size, 1)
    return part(shape, material, x, y, z)
  }
  const chair = kind === 'chair'
  const footX = chair ? .416 : .405, footZ = chair ? .414 : .385
  if (kind === 'book') {
    const binding = finish(0xd34a23)
    const pages = finish(0xffebc9)
    for (const y of [.07, .93]) slab(binding, 0, y, 0, 1, .14, 1, .009)
    slab(pages, 0, .5, -.006, .955, .74, .94, .005)
    // Bound along the long edge, with two raised gilded bands and a gilt cover stamp.
    slab(binding, 0, .5, .442, 1, .98, .116, .012)
    for (const x of [-.38, .38]) slab(brass, x, .51, .444, .022, .98, .118, .003)
    slab(brass, 0, 1, -.02, .45, .024, .037, .002)
    slab(brass, 0, 1, .062, .25, .024, .02, .002)
    part(new THREE.CylinderGeometry(d * .082, d * .082, .0009, 24), brass, 0, 1, -.209)
  } else {
    const stock = finish(chair ? 0x80523b : 0xad734d)
    const teal = finish(0x147377, .86)
    const seat = chair ? .437 : .928
    for (const x of [-1, 1]) for (const z of [-1, 1]) {
      const radius = Math.min(w, d) * .048
      const top = new THREE.Vector3(x * w * .356, seat * h, z * d * .332)
      const foot = new THREE.Vector3(x * w * footX, 0, z * d * footZ)
      const axis = top.clone().sub(foot)
      const leg = part(new THREE.CylinderGeometry(radius, radius * .64, axis.length(), 16), stock, 0, 0, 0)
      leg.position.add(foot).addScaledVector(axis, .5)
      leg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis.normalize())
      const cap = part(new THREE.CylinderGeometry(radius * .68, radius * .66, .028, 16),
        brass, x * footX, 0, z * footZ)
      cap.position.addScaledVector(axis, .014)
      cap.quaternion.copy(leg.quaternion)
    }
    if (chair) {
      slab(stock, 0, .436, .036, .904, .067, .862, .074)
      slab(teal, 0, .49, .034, 1, .086, .932, .082)
      for (const x of [-.362, .362]) {
        const strut = slab(stock, x, .655, -.396, .076, .48, .084, .01)
        strut.rotation.x = -.095
      }
      // Bend the backrest towards both shoulders, preserving the declared depth.
      const back = new RoundedBoxGeometry(w, h * .275, d * .24, 4, .064)
      back.scale(1, 1, .49)
      const points = back.attributes.position
      for (let i = 0; i < points.count; i++) {
        const curve = (points.getX(i) / w) ** 2 * d * .51
        points.setZ(i, points.getZ(i) + curve)
      }
      back.computeVertexNormals()
      part(back, teal, 0, .8625, -.432)
    } else {
      slab(stock, 0, .903, 0, .8, .11, .757, .018)
      const top = finish(0xffffff)
      top.map = wood()
      slab(top, 0, .961, 0, 1, .078, 1, .067)
    }
  }
  const contact = softContact(kind, w, d, footX, footZ)
  contact.position.y = -.5 * h + .001
  group.add(contact)
  return { group, solids, contact, dimensions: [w, h, d] }
}

export function release(root: THREE.Object3D) {
  const materials = new Set<THREE.Material>()
  root.traverse(node => {
    if (node instanceof THREE.Mesh) {
      node.geometry.dispose()
      materials.add(node.material)
    }
  })
  for (const material of materials) {
    if ('map' in material && material.map instanceof THREE.Texture) material.map.dispose()
    material.dispose()
  }
  root.clear()
}
