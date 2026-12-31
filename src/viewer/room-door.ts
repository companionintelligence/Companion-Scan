import type { Body, Shell } from './room-collision.ts'
import { auditDoors, replaySwing } from './guide/designSwing.ts'
import type { Layout } from './guide/design.ts'
import type { Plan, Point } from './guide/guideChannel.ts'

/** User-measured, inward door in the package's capture frame, independent of
 * any other visit, guide grants, or inferred labels. Metres from edge A. */
export interface DoorReview {
  reviewed: true
  edge: number
  offset: number
  width: number
  height: number
  hinge: 'start' | 'end'
  travel: number
}

export function cutDoor(shell: Shell, bodies: Body[], review: DoorReview) {
  const { edge, offset, width, height, hinge, travel } = review
  const { polygon, floor, ceiling } = shell
  const a = polygon[edge],
    b = polygon[(edge + 1) % polygon.length]
  if (
    review.reviewed !== true ||
    !Number.isInteger(edge) ||
    !a ||
    !b ||
    ![width, height, travel, offset].every(Number.isFinite) ||
    !(
      width >= 0.1 &&
      width <= 6 &&
      height >= 0.1 &&
      height <= 6 &&
      height <= ceiling - floor - 0.01 &&
      offset >= 0.01 &&
      offset + width <= a.distanceTo(b) - 0.01 &&
      travel >= 1 &&
      travel <= 180
    ) ||
    (hinge !== 'start' && hinge !== 'end')
  )
    throw Error('Check the door measurements. Leave at least 1 cm at each side and above the doorway.')
  const u = a.clone().lerp(b, offset / a.distanceTo(b)),
    v = a.clone().lerp(b, (offset + width) / a.distanceTo(b))
  // collisionShell emits floor and ceiling first, then two triangles per
  // perimeter edge. Replace precisely the reviewed pair, keeping the lintel.
  const i = shell.xyz.length - 18 * polygon.length + edge * 18
  const xyz: number[] = []
  const span = (p: typeof a, q: typeof a, y: number) => {
    xyz.push(p.x, y, p.y, p.x, ceiling, p.y, q.x, y, q.y, q.x, y, q.y, p.x, ceiling, p.y, q.x, ceiling, q.y)
  }
  span(a, u, floor)
  span(u, v, floor + height)
  span(v, b, floor)
  const cut = {
    ...shell,
    xyz: Float32Array.from([...shell.xyz.slice(0, i), ...xyz, ...shell.xyz.slice(i + 18)]),
  }
  const outline = polygon.map((p) => [p.x, p.y] as Point)
  const plan: Plan = {
    outlines: [outline],
    walls: outline.map((p, i) => [...p, ...outline[(i + 1) % outline.length]]),
    openings: [[u.x, u.y, v.x, v.y]],
  }
  // Clockwise polygons in the XZ plane put the inside on the left in the
  // top view. Use conservative body extents for rotated collision proxies.
  const layout: Layout = {
    name: 'Review',
    items: bodies.map(({ min, max }, index) => ({
      id: 'Body_' + index,
      kind: 'cabinet',
      x: (min.x + max.x) / 2,
      z: (min.z + max.z) / 2,
      width: max.x - min.x,
      depth: max.z - min.z,
      height: max.y - min.y,
      open: false,
      projection: 0,
      rotation: 0,
    })),
    doors: [{ opening: 0, side: 'left', source: 'tape', travel, width, height, hinge }],
  }
  const sweep = auditDoors(layout, plan, 0).swings[0]
  if (!sweep) throw Error('Check the measured opening.')
  const command = replaySwing(sweep, travel)!
  const contact = command.contact
  const replay = {
    schema: 'companion.door.v1',
    parent: '/Room',
    frame: 'capture',
    units: 'm',
    axis: 'Y',
    ticks: 120,
    rateHz: 60,
    initialDegrees: 0,
    requestedDegrees: travel,
    finalDegrees: command.angle,
    pivot: [sweep.pivot[0], floor, sweep.pivot[1]],
    rotationY: (-sweep.heading * 180) / Math.PI,
    rotationSign: -sweep.sign,
    width,
    height,
    edge,
    offset,
    hinge,
    hit: contact ? { proxy: contact.itemId ?? contact.label, atXZ: contact.at } : null,
  }
  return { shell: cut, replay }
}
export type DoorReplay = ReturnType<typeof cutDoor>['replay']

/** World-space pivot and local leaf. Only generated numeric operands are
 * permitted in the stage. Kinematic playback is a proposal, not an observed pose. */
export function doorUsd(r: DoorReplay) {
  if (![...r.pivot, r.width, r.height, r.rotationY, r.finalDegrees, r.rotationSign].every(Number.isFinite))
    throw Error('Invalid door motion.')
  return `    def Xform "ReviewedDoor" (
        prepend apiSchemas = ["PhysicsRigidBodyAPI"]
    )
    {
        bool physics:kinematicEnabled = true
        bool physics:rigidBodyEnabled = true
        double3 xformOp:translate = (${r.pivot.join(', ')})
        double xformOp:rotateY.timeSamples = {
            0: ${r.rotationY},
            120: ${r.rotationY + r.rotationSign * r.finalDegrees},
        }
        uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:rotateY"]
        def Cube "Leaf" (
            prepend apiSchemas = ["PhysicsCollisionAPI"]
        )
        {
            double size = 1
            double3 xformOp:translate = (${r.width / 2}, ${r.height / 2}, 0)
            float3 xformOp:scale = (${r.width - 0.01}, ${r.height - 0.01}, 0.01)
            uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:scale"]
            bool physics:collisionEnabled = true
        }
    }`
}
