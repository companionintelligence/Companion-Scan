/**
 * Plan: the 3D view from straight above, with the ceilings cut away and the walls, doors and windows drawn on the floor
 * (wave 30, docs/factory/30-editor-redesign/0006). It is a way to look at the same scene, so what works in the view works on
 * the plan too: picking, measuring, moving and adding a thing.
 *
 * Here are the cut and the lines. The turn to look down and what a drag does meanwhile, are viewer.ts's (`setPlan`).
 */
import * as THREE from 'three'
import type { PlanPoint, ScanPlan } from './schematic-map.ts'
import { setSplatCut } from './splat-viewer.ts'
import { cutView } from './view-ray.ts'

/** How far above the floor the view is cut: over the furniture and a door's handle, under a ceiling. */
export const PLAN_CUT_M = 2
/**
 * Plan's lens, in degrees: a long one from far off. Through the view's own 60 degrees a wall seen from above leans out by half
 * its height, over the next room.
 */
export const PLAN_FOV_DEG = 12
/** How wide a wall is drawn, in metres. */
const WALL_M = 0.06
/** The plan's lines lie this far over the floor. */
const OVER_FLOOR_M = 0.01
// The design's sage for walls and its control edge for what is open in them.
const WALL_COLOUR = 0xc5e8dc
const OPENING_COLOUR = 0x4c9aa3

/** A scan in the scene and the plan it has. */
export interface PlanScan {
  root: THREE.Object3D
  plan: ScanPlan
  /** Floor height in the scan's frame. */
  floorY: number
}

/** The segments as flat strips on a floor at `y`, in one geometry. */
export function stripGeometry(segments: ReadonlyArray<readonly [PlanPoint, PlanPoint]>, y: number, width = WALL_M): THREE.BufferGeometry {
  const positions: number[] = []
  for (const [a, b] of segments) {
    const length = Math.hypot(b.u - a.u, b.v - a.v)
    if (length === 0) continue
    // Half a wall's width along it, so two walls meet in a full corner and half across it.
    const along = { u: (b.u - a.u) / length * width / 2, v: (b.v - a.v) / length * width / 2 }
    const corner = (p: PlanPoint, end: number, side: number): [number, number, number] =>
      [p.u + along.u * end - along.v * side, y, -(p.v + along.v * end + along.u * side)]
    const [p, q, r, s] = [corner(a, -1, -1), corner(b, 1, -1), corner(b, 1, 1), corner(a, -1, 1)]
    positions.push(...p, ...q, ...r, ...p, ...r, ...s)
  }
  return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
}

export interface PlanView {
  /** Draws these scans' walls in `scene` and cuts the view over their floors. `nearer` is how many times farther off the lens is. */
  show(scene: THREE.Scene, scans: readonly PlanScan[], nearer: number): void
  /** The walls follow a scan that is being moved. Each frame. */
  frame(): void
  hide(): void
}

export function createPlanView(view: { camera: () => THREE.Camera; renderer: () => Pick<THREE.WebGLRenderer, 'clippingPlanes'> }): PlanView {
  let drawn: Array<{ root: THREE.Object3D; lines: THREE.Group }> = []
  let activeScene: THREE.Scene | null = null
  /** The dots given a size in metres, with that size: the renderer draws those smaller the farther the lens stands. */
  const dots = new Map<THREE.PointsMaterial, number>()
  const clear = (): void => {
    for (const { lines } of drawn) {
      lines.removeFromParent()
      for (const mesh of lines.children as THREE.Mesh[]) {
        mesh.geometry.dispose()
        ;(mesh.material as THREE.Material).dispose()
      }
    }
    drawn = []
  }
  const linesOf = ({ plan, floorY }: PlanScan): THREE.Group => {
    const group = new THREE.Group()
    group.name = 'plan-lines'
    group.matrixAutoUpdate = false
    for (const [segments, colour] of [[plan.walls, WALL_COLOUR], [plan.openings.map(({ a, b }) => [a, b] as const), OPENING_COLOUR]] as const) {
      if (segments.length === 0) continue
      const mesh = new THREE.Mesh(stripGeometry(segments, floorY + OVER_FLOOR_M), new THREE.MeshBasicMaterial({ color: colour, side: THREE.DoubleSide, depthTest: false }))
      mesh.renderOrder = 5
      mesh.userData['overView'] = true
      // A drawing over the scan: a pick and a measured point go through it.
      mesh.raycast = () => {}
      group.add(mesh)
    }
    return group
  }
  const frame = (): void => {
    for (const { root, lines } of drawn) {
      lines.matrix.copy(root.matrixWorld)
      lines.matrixWorldNeedsUpdate = true
    }
  }
  return {
    show(scene, scans, nearer) {
      clear()
      if (activeScene && activeScene !== scene) setSplatCut(activeScene, null)
      activeScene = scene
      scene.traverse((node) => {
        const material = (node as THREE.Points).isPoints ? (node as THREE.Points).material : null
        if (!(material instanceof THREE.PointsMaterial) || !material.sizeAttenuation || dots.has(material)) return
        dots.set(material, material.size)
        material.size *= nearer
      })
      for (const scan of scans) {
        const lines = linesOf(scan)
        scene.add(lines)
        drawn.push({ root: scan.root, lines })
      }
      frame()
      // Over the highest of the floors drawn: scans of one floor stand a little up or down from each other.
      const floors = scans.map(({ root, floorY }) => root.localToWorld(new THREE.Vector3(0, floorY, 0)).y)
      const cut = floors.length > 0 ? Math.max(...floors) + PLAN_CUT_M : null
      view.renderer().clippingPlanes = cut === null ? [] : [new THREE.Plane(new THREE.Vector3(0, -1, 0), cut)]
      setSplatCut(scene, cut)
      cutView(view.camera(), cut)
    },
    frame,
    hide() {
      clear()
      if (activeScene) setSplatCut(activeScene, null)
      activeScene = null
      for (const [material, size] of dots) material.size = size
      dots.clear()
      view.renderer().clippingPlanes = []
      cutView(view.camera(), null)
    },
  }
}
