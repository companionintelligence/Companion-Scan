/**
 * Draws a scan's solid home (./solid-home.ts) in the editor, and writes it as a .glb. Show > Solid home turns it on
 * (./show-menu.ts); which rooms have one and what it stands in for are viewer.ts's (`drawHomes`).
 *
 * One mesh for each wall, door, window, floor and thing, under the scan's own root, so it moves with the scan. A thing's
 * mesh leads back to the thing it stands for, so a click picks that. Nothing here is saved: it is drawn again from the plan.
 */
import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { kindColour } from './kind-colours.ts'
import { scanGeometryBounds } from './scan-geometry-bounds.ts'
import { WALL_M, type SeenThing, type SolidBox, type SolidHome, type SolidPart } from './solid-home.ts'
import type { Size, Tone } from './solid-things.ts'

export const SOLID_HOME_NAME = 'solid-home'

const TONES: Record<Exclude<Tone, 'main' | 'soft'>, number> = {
  wall: 0xe9e4da, trim: 0xf8f6f1, door: 0xb98a5c, glass: 0x9fd3e6, floor: 0xa9805a, wood: 0x9a7350, dark: 0x3b424b, light: 0xf1efea, leaf: 0x6f9b62,
}
const PALE = new THREE.Color(0xd5d2cb)
/** The tops of the walls, where they are cut: the lines of the plan, seen from above. */
const CUT = new THREE.Color(0x4a5560)

/** The things at `nodes` as a home takes them, where they stand now, in the frame of the scan the home is drawn from. */
export function thingsSeen(nodes: readonly THREE.Object3D[], frame: THREE.Object3D): Array<{ thing: SeenThing; node: THREE.Object3D }> {
  frame.updateWorldMatrix(true, false)
  const toScan = frame.matrixWorld.clone().invert()
  return nodes.flatMap((node) => {
    const data = node.userData as Record<string, unknown>
    node.updateWorldMatrix(true, false)
    const bounds = scanGeometryBounds(node, 'local')
    const matrix = toScan.clone().multiply(node.matrixWorld)
    const at = bounds.isEmpty() ? new THREE.Vector3() : bounds.getCenter(new THREE.Vector3())
    at.applyMatrix4(matrix)
    const basis = data['dimensionsBasis']
    const thing: SeenThing = { key: node.uuid, label: String(data['label']), at: { x: at.x, y: at.y, z: at.z } }
    if (!bounds.isEmpty()) {
      const sides = bounds.getSize(new THREE.Vector3()).multiply(new THREE.Vector3().setFromMatrixScale(matrix))
      const size: Size = [Math.abs(sides.x), Math.abs(sides.y), Math.abs(sides.z)]
      if (basis === 'scene-volume' || basis === 'scene-mesh') {
        const ahead = new THREE.Vector3().setFromMatrixColumn(matrix, 2)
        thing.box = { size, turn: Math.atan2(ahead.x, ahead.z) }
      } else if (basis === 'bbox-at-distance' || basis === 'manual') thing.about = size
    }
    return [{ thing, node }]
  })
}

function toneColour(tone: Tone, part: SolidPart): THREE.Color {
  const colour = new THREE.Color(tone === 'main' || tone === 'soft' ? kindColour(part.name) : TONES[tone])
  if (tone === 'soft') colour.lerp(new THREE.Color(0xffffff), 0.3)
  // A guess is paler than what was measured.
  return part.kind === 'thing' && part.guess ? colour.lerp(PALE, 0.55) : colour
}

function geometryOf(part: SolidPart, boxes: readonly SolidBox[]): THREE.BufferGeometry {
  const pieces = boxes.map((box) => {
    const piece = new THREE.BoxGeometry(box.w, box.h, box.d).deleteAttribute('uv').rotateY(box.turn).translate(box.x, box.y, box.z)
    const colour = toneColour(box.tone, part)
    // BoxGeometry's third face is its top.
    const colours = Array.from({ length: piece.getAttribute('position').count }, (_, i) => (box.tone === 'wall' && i >= 8 && i < 12 ? CUT : colour).toArray())
    return piece.setAttribute('color', new THREE.Float32BufferAttribute(colours.flat(), 3))
  })
  const merged = mergeGeometries(pieces)
  for (const piece of pieces) piece.dispose()
  return merged
}

/** The thing each stand-in stands for. */
const behind = new WeakMap<THREE.Object3D, THREE.Object3D>()
export const thingBehind = (mesh: THREE.Object3D): THREE.Object3D | undefined => behind.get(mesh)

/** The home as meshes, in its scan's frame. */
export function solidHomeGroup(home: SolidHome, nodes: ReadonlyMap<string, THREE.Object3D> = new Map()): THREE.Group {
  const group = new THREE.Group()
  group.name = SOLID_HOME_NAME
  group.position.y = home.floorY
  group.rotation.y = -home.turn
  const solid = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, side: THREE.DoubleSide })
  solid.name = 'Solid'
  const glass = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.1, metalness: 0, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide })
  glass.name = 'Glass'
  for (const part of home.parts) {
    const clear = part.boxes.filter(({ tone }) => tone === 'glass')
    const full = part.boxes.filter(({ tone }) => tone !== 'glass')
    const mesh = new THREE.Mesh(geometryOf(part, full), solid)
    mesh.name = part.name
    if (clear.length > 0) {
      const pane = new THREE.Mesh(geometryOf(part, clear), glass)
      pane.name = `${part.name} glass`
      mesh.add(pane)
    }
    const node = part.key === undefined ? undefined : nodes.get(part.key)
    mesh.userData = { part: part.kind, ...(part.guess ? { guess: part.guess } : {}) }
    if (node) behind.set(mesh, node)
    group.add(mesh)
  }
  group.traverse((node) => {
    // The editor's own colours, and what a scan's size is read from, leave it alone.
    node.userData['overView'] = true
    node.userData['visualPreview'] = true
    node.userData['solidHome'] = true
  })
  return group
}

export function releaseSolidHome(group: THREE.Object3D): void {
  group.removeFromParent()
  const materials = new Set<THREE.Material>()
  group.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return
    node.geometry.dispose()
    materials.add(node.material as THREE.Material)
  })
  for (const material of materials) material.dispose()
}

/**
 * The home as a .glb for another tool: a node for each part, by name, with what it is and what of it is a guess in its
 * extras. It stands at its own origin. No scan id, photo, place or time goes with it.
 */
export async function solidHomeFile(home: SolidHome): Promise<ArrayBuffer> {
  const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js')
  const group = solidHomeGroup(home)
  try {
    const scene = new THREE.Scene()
    scene.name = 'Solid home'
    scene.userData = {
      source: 'Companion Scan, drawn from the measured plan', units: 'metres',
      assumed: `Walls ${WALL_M} m thick, from the floor to the ceiling.${home.heightGuessed ? ' The ceiling height is a guess.' : ''}`,
    }
    group.rotation.y = 0
    group.position.set(0, 0, 0)
    const own = new THREE.Box3().setFromObject(group).getCenter(new THREE.Vector3())
    group.position.set(-own.x, 0, -own.z)
    group.traverse((node) => {
      const { part, guess } = node.userData as { part?: string; guess?: string }
      node.userData = part ? { kind: part, measured: !guess, ...(guess ? { guessed: guess } : {}) } : {}
    })
    scene.add(group)
    const data = await new GLTFExporter().parseAsync(scene, { binary: true })
    if (!(data instanceof ArrayBuffer)) throw new Error('The 3D file could not be written.')
    return data
  } finally {
    releaseSolidHome(group)
  }
}
