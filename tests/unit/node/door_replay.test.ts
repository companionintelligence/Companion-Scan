import test from 'node:test'
import assert from 'node:assert/strict'
import RAPIER from '@dimforge/rapier3d-compat'
import { checkBodies, collisionShell } from '../../../src/viewer/room-collision.ts'
import { cutDoor } from '../../../src/viewer/room-door.ts'
import type { Anchor } from '../../../src/explore/model.ts'

// Exercise the requested motion independently of Scan's collision prediction.
// Advance the full command in a disposable world. The analytical stop angle
// must agree with the first real contact, not just the last recorded pose.
test('mirrored door commands agree with stepped 3D contacts and a clear control', async () => {
  await RAPIER.init()
  const source = collisionShell({
    floorZ: 0,
    ceilingZ: 3,
    rooms: [
      {
        polygon: [
          [0, 0],
          [4, 0],
          [4, 4],
          [0, 4],
        ],
      },
    ],
    walls: [],
  })
  for (const hinge of ['start', 'end'] as const)
    for (const blocked of [true, false]) {
      const chair: Anchor = {
        role: 'object',
        id: 'seat',
        tag: 'chair',
        boundary: 'box',
        nodeName: 'seat',
        rotation: [0, 0, 0, 1],
        size: [0.32, 0.8, 0.32],
        center: [hinge === 'start' ? 1.79 : 2.21, 0.4, blocked ? -0.58 : -1.8],
      }
      const [body] = checkBodies(
        source,
        [chair],
        [{ id: 'seat', massKg: 4, friction: 0.4, restitution: 0, reviewed: true }],
      )
      const { shell, replay: r } = cutDoor(source, [body], {
        reviewed: true,
        edge: 0,
        offset: 1.55,
        width: 0.9,
        height: 2,
        hinge,
        travel: 90,
      })
      const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
      try {
        world.timestep = 1 / r.rateHz
        world.createCollider(
          RAPIER.ColliderDesc.trimesh(
            shell.xyz,
            Uint32Array.from({ length: shell.xyz.length / 3 }, (_, i) => i),
          ),
        )
        const seat = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(...chair.center))
        const object = world.createCollider(
          RAPIER.ColliderDesc.cuboid(0.16, 0.4, 0.16)
            .setMass(body.review.massKg)
            .setFriction(body.review.friction)
            .setRestitution(body.review.restitution),
          seat,
        )
        const rotation = (degrees: number) => {
          const half = ((r.rotationY + r.rotationSign * degrees) * Math.PI) / 360
          return { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) }
        }
        const leaf = world.createRigidBody(
          RAPIER.RigidBodyDesc.kinematicPositionBased()
            .setTranslation(r.pivot[0], r.pivot[1], r.pivot[2])
            .setRotation(rotation(0)),
        )
        const panel = world.createCollider(
          RAPIER.ColliderDesc.cuboid((r.width - 0.01) / 2, (r.height - 0.01) / 2, 0.005).setTranslation(
            r.width / 2,
            r.height / 2,
            0,
          ),
          leaf,
        )
        let first: number | undefined
        for (let i = 0; i <= r.ticks; i++) {
          const cmd = (r.requestedDegrees * i) / r.ticks
          leaf.setNextKinematicRotation(rotation(cmd))
          world.step()
          world.contactPair(panel, object, (manifold) => {
            if (manifold.numSolverContacts() > 0) first ??= cmd
          })
          if (first !== undefined) break
        }
        const { x, y, z } = seat.translation()
        assert.ok(Math.hypot(x - chair.center[0], y - chair.center[1], z - chair.center[2]) < 0.02)
        if (blocked) {
          assert.equal(r.hit?.proxy, 'Body_0')
          assert.ok(
            first !== undefined && Math.abs(first - r.finalDegrees) < 2,
            'contact at ' + first + '°, expected ' + r.finalDegrees + '°',
          )
        } else {
          assert.equal(first, undefined)
          assert.equal(r.hit, null)
          assert.equal(r.finalDegrees, r.requestedDegrees)
        }
      } finally {
        world.free()
      }
    }
})
