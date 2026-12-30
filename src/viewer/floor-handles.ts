/**
 * Moving a thing or a room along the floor (wave 30, docs/factory/30-editor-redesign/0005): four arrows and a ring round
 * what is being moved, all in one go and a drag of the thing itself. A dashed outline stays where it was.
 *
 * The arrows are the editor's own gizmo, laid flat. The ring is a second one that turns about the vertical, on the same
 * object, which tells the first what it did, so the editor hears of every move from one place.
 */
import * as THREE from 'three'
import type { TransformControls } from 'three/examples/jsm/controls/TransformControls.js'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import type { GizmoControl } from './move-mode.ts'

/** Sage, the redesign's one bright colour and the muted grey of the outline (`--scan-sage`, `--scan-muted`). */
const SAGE = 0xc5e8dc
const OUTLINE = 0xa3babf

export interface FloorHandlesHost {
  gizmo: TransformControls
  ring: TransformControls
  canvas: HTMLElement
  camera: THREE.Camera
  scene(): THREE.Scene | null
  /** What is being moved, for a drag of the thing itself and for the outline of where it was: its box's eight corners in the scene. */
  corners(): THREE.Vector3[] | null
}

export interface FloorHandles {
  /** Puts the handles round what the gizmo holds. */
  show(): void
  hide(): void
  readonly shown: boolean
  /** Whether the thing is being dragged. */
  readonly dragging: boolean
  /** Ends a drag where it started. True when there was one. */
  cancelDrag(): boolean
  /** The arrows, the ring and the thing's own drag as the one control Move mode turns on and off (./move-mode.ts). */
  readonly control: GizmoControl
}

/** The corners of a box under `node`, in the scene. */
export function boxCorners(min: THREE.Vector3Like, max: THREE.Vector3Like, matrix: THREE.Matrix4): THREE.Vector3[] {
  return [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).applyMatrix4(matrix))
}

/** The box's outline on the floor, in order round it. Corners 0, 1, 5 and 4 are its foot (`boxCorners`). */
export function footOf(corners: readonly THREE.Vector3[]): THREE.Vector3[] {
  return [corners[0]!, corners[1]!, corners[5]!, corners[4]!].map((corner) => corner.clone())
}

export function createFloorHandles(host: FloorHandlesHost): FloorHandles {
  const { gizmo, ring, canvas } = host
  let shown = false
  let outline: THREE.LineLoop | null = null
  let drag: { pointer: number; from: THREE.Vector3; at: THREE.Vector3; floor: THREE.Plane } | null = null
  const ray = new THREE.Raycaster()

  ring.setMode('rotate')
  ring.showX = false
  ring.showZ = false
  ring.enabled = false
  for (const control of [gizmo, ring]) control.setColors(SAGE, SAGE, SAGE, 0xffffff)
  // The turn handle is drawn as the half of a ring that faces the camera. Here it lies round the thing, so it is whole.
  ring.getHelper().traverse((node) => {
    const mesh = node as THREE.Mesh
    if (mesh.name !== 'Y' || !(mesh.geometry instanceof THREE.BufferGeometry) || mesh.geometry.type !== 'TorusGeometry') return
    const whole = mergeGeometries([mesh.geometry, mesh.geometry.clone().rotateY(Math.PI)])
    if (whole) mesh.geometry = whole
  })

  const tell = (): void => { gizmo.dispatchEvent({ type: 'objectChange' }) }
  const dragging = (value: boolean): void => { gizmo.dispatchEvent({ type: 'dragging-changed', value }) }
  ring.addEventListener('objectChange', tell)
  ring.addEventListener('dragging-changed', (event) => {
    gizmo.enabled = !event.value
    // A turn snaps as the arrows do now. Snap dragging to sets the arrows, which can change while the handles are shown.
    if (event.value) ring.setRotationSnap(gizmo.rotationSnap)
    dragging(event.value as boolean)
  })
  // Where an arrow crosses the ring both are under the pointer: the arrow has it.
  gizmo.addEventListener('dragging-changed', (event) => {
    if (shown && !ring.dragging) ring.enabled = !event.value
  })

  const aim = (event: PointerEvent): THREE.Ray => {
    const box = canvas.getBoundingClientRect()
    ray.setFromCamera(new THREE.Vector2(((event.clientX - box.left) / box.width) * 2 - 1, -((event.clientY - box.top) / box.height) * 2 + 1), host.camera)
    return ray.ray
  }
  const place = (at: THREE.Vector3): void => {
    const object = gizmo.object
    if (!object) return
    object.position.copy(object.parent ? object.parent.worldToLocal(at) : at)
    object.updateMatrixWorld(true)
    tell()
  }
  canvas.addEventListener('pointerdown', (event) => {
    // A handle under the pointer has the press (both gizmos read it before this listener).
    if (!shown || !gizmo.enabled || drag || event.button !== 0 || !event.isPrimary || gizmo.axis !== null || ring.axis !== null || !gizmo.object) return
    const corners = host.corners()
    const hit = corners && aim(event).intersectBox(new THREE.Box3().setFromPoints(corners), new THREE.Vector3())
    if (!hit) return
    drag = { pointer: event.pointerId, from: gizmo.object.getWorldPosition(new THREE.Vector3()), at: hit.clone(), floor: new THREE.Plane(new THREE.Vector3(0, 1, 0), -hit.y) }
    dragging(true)
  })
  canvas.addEventListener('pointermove', (event) => {
    if (drag?.pointer !== event.pointerId) return
    const to = aim(event).intersectPlane(drag.floor, new THREE.Vector3())
    if (to) place(drag.from.clone().add(to).sub(drag.at))
  })
  const end = (event: PointerEvent): void => {
    if (drag?.pointer !== event.pointerId) return
    drag = null
    dragging(false)
  }
  canvas.addEventListener('pointerup', end)
  canvas.addEventListener('pointercancel', end)

  const drawOutline = (): void => {
    const corners = host.corners()
    if (!corners) return
    outline = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(footOf(corners)),
      new THREE.LineDashedMaterial({ color: OUTLINE, dashSize: 0.1, gapSize: 0.07, depthTest: false, transparent: true }),
    )
    outline.computeLineDistances()
    outline.renderOrder = 998
    host.scene()?.add(outline)
  }

  const isDragging = (): boolean => drag !== null || gizmo.dragging || ring.dragging
  const cancelDrag = (): boolean => {
    if (drag) {
      place(drag.from)
      drag = null
      dragging(false)
      return true
    }
    for (const control of [gizmo, ring]) {
      if (!control.dragging) continue
      control.enabled = true
      control.reset()
      control.pointerUp(null)
      return true
    }
    return false
  }

  return {
    get shown() { return shown },
    get dragging() { return isDragging() },
    control: {
      get enabled() { return gizmo.enabled },
      set enabled(on) {
        gizmo.enabled = on && !ring.dragging
        ring.enabled = on && shown && !gizmo.dragging
      },
      get dragging() { return isDragging() },
      get object() { return gizmo.object },
      get axis() { return gizmo.axis ?? ring.axis },
      set axis(value) {
        ;(gizmo as { axis: string | null }).axis = value
        ;(ring as { axis: string | null }).axis = value
      },
      reset: () => { cancelDrag() },
      // `reset` has ended the drag already.
      pointerUp: () => {},
      getHelper: () => ({
        get visible() { return gizmo.getHelper().visible },
        set visible(on) {
          gizmo.getHelper().visible = on
          ring.getHelper().visible = on
        },
      }),
      setSize(size) {
        gizmo.setSize(size)
        ring.setSize(size)
        return gizmo
      },
    },
    show() {
      const object = gizmo.object
      if (shown || !object) return
      shown = true
      gizmo.setMode('translate')
      gizmo.showY = false
      gizmo.showXZ = false
      ring.enabled = true
      ring.setRotationSnap(gizmo.rotationSnap)
      ring.attach(object)
      host.scene()?.add(ring.getHelper())
      drawOutline()
    },
    hide() {
      if (!shown) return
      // A drag under way ends where it is. A ring let go of mid-turn hears no release and can't be put back. The editor
      // keeps the camera and the picking off until it hears that the drag ended.
      if (ring.dragging) ring.pointerUp(null)
      const dragged = drag !== null
      shown = false
      drag = null
      gizmo.showY = true
      gizmo.showXZ = true
      ring.enabled = false
      ring.detach()
      ring.getHelper().removeFromParent()
      outline?.removeFromParent()
      outline?.geometry.dispose()
      ;(outline?.material as THREE.Material | undefined)?.dispose()
      outline = null
      if (dragged) dragging(false)
    },
    cancelDrag,
  }
}
