/**
 * The numbers beside a thing being moved (wave 30, 0005): how far right, ahead and up it is from where the walk started,
 * which way it is turned and how big it is. They are read and written in its scan's frame, where right is +x and ahead is
 * -z, as the phone says a thing's position (`positionFromStart`, src/ui/fp/view-copy.ts).
 */
import * as THREE from 'three'

export type MoveNumber = 'right' | 'ahead' | 'up' | 'turn' | 'size'
export type MoveNumbers = Record<MoveNumber, number>

/** How far an arrow key moves a thing, in metres. */
export const ARROW_STEP_M = 0.1

const UP = new THREE.Vector3(0, 1, 0)

export type ScreenWay = 'left' | 'right' | 'up' | 'down'

/**
 * Which way along a frame's floor is nearest to one side of the screen, for a camera turned `view`: one step right (+x) or
 * ahead (-z) in the frame turned `frame`, or in the scene's with null.
 */
export function screenWay(view: THREE.Quaternion, frame: THREE.Quaternion | null, way: ScreenWay): { right: number; ahead: number } {
  const across = new THREE.Vector3(1, 0, 0).applyQuaternion(view).setY(0).normalize()
  const wanted = way === 'left' || way === 'right' ? across : new THREE.Vector3().crossVectors(UP, across)
  if (way === 'left' || way === 'down') wanted.negate()
  const ways = [{ right: 1, ahead: 0 }, { right: -1, ahead: 0 }, { right: 0, ahead: 1 }, { right: 0, ahead: -1 }]
  const fit = (one: { right: number; ahead: number }): number => {
    const along = new THREE.Vector3(one.right, 0, -one.ahead)
    return (frame ? along.applyQuaternion(frame) : along).dot(wanted)
  }
  return ways.reduce((best, one) => (fit(one) > fit(best) ? one : best))
}

/** A thing's pose in its scan's frame. */
function inScan(root: THREE.Object3D, node: THREE.Object3D): { position: THREE.Vector3; turn: THREE.Quaternion; scale: THREE.Vector3 } {
  root.updateWorldMatrix(true, false)
  node.updateWorldMatrix(true, false)
  const local = root.matrixWorld.clone().invert().multiply(node.matrixWorld)
  const position = new THREE.Vector3()
  const turn = new THREE.Quaternion()
  const scale = new THREE.Vector3()
  local.decompose(position, turn, scale)
  return { position, turn, scale }
}

/** `anchor` is the point that says where the thing stands and `scale0` the scale it was scanned at. */
export function readMoveNumbers(root: THREE.Object3D, node: THREE.Object3D, anchor: THREE.Vector3, scale0: number): MoveNumbers {
  const at = root.worldToLocal(anchor.clone())
  const { turn, scale } = inScan(root, node)
  const yaw = new THREE.Euler().setFromQuaternion(turn, 'YXZ').y
  return {
    right: at.x, ahead: -at.z, up: at.y,
    turn: THREE.MathUtils.radToDeg(yaw),
    size: scale0 === 0 ? 100 : (scale.x / scale0) * 100,
  }
}

/** Moves the thing's anchor by `step` metres in its scan's frame: right, up and ahead. */
export function stepInScan(root: THREE.Object3D, node: THREE.Object3D, step: { right?: number; ahead?: number; up?: number }): void {
  root.updateWorldMatrix(true, false)
  const by = new THREE.Vector3(step.right ?? 0, step.up ?? 0, -(step.ahead ?? 0)).applyMatrix3(new THREE.Matrix3().setFromMatrix4(root.matrixWorld))
  const to = node.getWorldPosition(new THREE.Vector3()).add(by)
  node.position.copy(node.parent ? node.parent.worldToLocal(to) : to)
  node.updateMatrixWorld(true)
}

/** Sets one of the numbers, about the anchor: a turn or a new size leaves the thing standing where it stands. */
export function writeMoveNumber(root: THREE.Object3D, node: THREE.Object3D, anchorOf: () => THREE.Vector3, scale0: number, which: MoveNumber, value: number): void {
  const now = readMoveNumbers(root, node, anchorOf(), scale0)
  if (which === 'right' || which === 'ahead' || which === 'up') {
    stepInScan(root, node, { [which]: value - now[which] })
    return
  }
  const stood = anchorOf()
  if (which === 'turn') {
    // The scan's vertical, in the frame of what holds the thing.
    const up = UP.clone().transformDirection(root.matrixWorld)
    if (node.parent) up.applyQuaternion(node.parent.getWorldQuaternion(new THREE.Quaternion()).invert())
    node.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(up.normalize(), THREE.MathUtils.degToRad(value - now.turn)))
  } else if (value > 0 && now.size > 0) node.scale.multiplyScalar(value / now.size)
  node.updateMatrixWorld(true)
  const back = stood.sub(anchorOf())
  const to = node.getWorldPosition(new THREE.Vector3()).add(back)
  node.position.copy(node.parent ? node.parent.worldToLocal(to) : to)
  node.updateMatrixWorld(true)
}
