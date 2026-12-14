/**
 * The geometry and the assignment under the room evaluation harness (scripts/lib/eval-rooms/geometry.ts and assignment.ts;
 * docs/testing/EVALUATION_ROOMS.md): overlap of yaw-turned boxes, boxes made from a full rotation, and the optimal
 * one-to-one assignment. Every number is computed from the definition; nothing depends on the clock or on a random draw
 * that is not seeded.
 *
 *   node --experimental-strip-types --no-warnings --test tests/unit/node/eval_rooms_geometry.test.ts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { bestOneToOne, minCostAssignment } from '../../../scripts/lib/eval-rooms/assignment.ts'
import {
  TILT_TOLERANCE_DEG, boxFromPose, clipConvex, degToRad, footprint, intersectionVolume, iou3d, labelAwareIou, polygonArea, quatToMatrix, radToDeg,
  rotateY, yawOfDirection, yawQuat, type Quat, type SizedBox, type Vec3,
} from '../../../scripts/lib/eval-rooms/geometry.ts'
import { mulberry32 } from '../../../src/shared/test-homes.ts'

const box = (center: Vec3, size: Vec3, yawDeg = 0, label = 'chair'): SizedBox => ({ id: 'b', label, center, size, yaw: degToRad(yawDeg) })

function near(actual: number, expected: number, tolerance = 1e-9): void {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`)
}

test('identical boxes overlap fully, and boxes that do not touch or only share a face do not overlap', () => {
  const a = box([1, 0.5, 2], [1, 1, 1], 30)
  near(iou3d(a, a), 1)
  assert.equal(iou3d(a, box([5, 0.5, 2], [1, 1, 1], 30)), 0)
  assert.equal(iou3d(box([0, 0, 0], [1, 1, 1]), box([1, 0, 0], [1, 1, 1])), 0, 'faces that touch share no volume')
  assert.equal(iou3d(box([0, 0, 0], [1, 1, 1]), box([0, 1, 0], [1, 1, 1])), 0, 'a box on top of another shares no volume')
})

test('overlap of boxes shifted by half a side is a third, along x and along y', () => {
  const unit = box([0, 0, 0], [1, 1, 1])
  near(iou3d(unit, box([0.5, 0, 0], [1, 1, 1])), 1 / 3)
  near(iou3d(unit, box([0, 0.5, 0], [1, 1, 1])), 1 / 3)
  near(iou3d(unit, box([0, 0, 0.5], [1, 1, 1])), 1 / 3)
})

test('a box inside another overlaps by the ratio of their volumes', () => {
  near(iou3d(box([0, 1, 0], [2, 2, 2]), box([0.2, 0.8, -0.1], [1, 1, 1])), 1 / 8)
})

test('yaw turns the local x axis toward -z: a box 2 long in x with yaw 90 degrees is 2 long in z', () => {
  const corners = footprint(box([0, 0, 0], [2, 1, 1], 90))
  const xs = corners.map(([x]) => x)
  const zs = corners.map(([, z]) => z)
  near(Math.max(...xs) - Math.min(...xs), 1)
  near(Math.max(...zs) - Math.min(...zs), 2)
  const [moved] = [rotateY([1, 0, 0], degToRad(90))]
  near(moved![0], 0)
  near(moved![2], -1)
  near(radToDeg(yawOfDirection(0, -1)), 90)
})

test('a unit square and the same square turned 45 degrees overlap by 2(sqrt 2 - 1) over its complement', () => {
  const octagon = 2 * (Math.SQRT2 - 1)
  near(iou3d(box([0, 0.5, 0], [1, 1, 1]), box([0, 0.5, 0], [1, 1, 1], 45)), octagon / (2 - octagon), 1e-9)
  near(iou3d(box([0, 0.5, 0], [1, 1, 1]), box([0, 0.5, 0], [1, 1, 1], 90)), 1, 1e-9)
})

test('overlap is zero across labels with the label-aware form, and the same with the plain one', () => {
  const sofa = box([0, 0.5, 0], [1, 1, 1], 0, 'sofa')
  const chair = box([0, 0.5, 0], [1, 1, 1], 0, 'chair')
  assert.equal(labelAwareIou(sofa, chair), 0)
  near(iou3d(sofa, chair), 1)
  near(labelAwareIou(sofa, { ...chair, label: 'sofa' }), 1)
})

test('a box with no volume overlaps nothing, and gives 0 and not NaN', () => {
  assert.equal(iou3d(box([0, 0, 0], [0, 1, 1]), box([0, 0, 0], [0, 1, 1])), 0)
})

test('the clipped footprint matches a numeric integration for 40 seeded pairs of turned boxes', () => {
  const rand = mulberry32(2026)
  const pick = (low: number, high: number): number => low + (high - low) * rand()
  for (let pair = 0; pair < 40; pair++) {
    const a = box([pick(-0.3, 0.3), 0.5, pick(-0.3, 0.3)], [pick(0.4, 1.6), 1, pick(0.4, 1.6)], pick(0, 180))
    const b = box([pick(-0.3, 0.3), 0.5, pick(-0.3, 0.3)], [pick(0.4, 1.6), 1, pick(0.4, 1.6)], pick(0, 180))
    const exact = polygonArea(clipConvex(footprint(a), footprint(b)))
    // Numeric: the fraction of a fine grid of points that lie in both rectangles.
    const inside = (box3: SizedBox, x: number, z: number): boolean => {
      const dx = x - box3.center[0]
      const dz = z - box3.center[2]
      const lx = dx * Math.cos(box3.yaw) - dz * Math.sin(box3.yaw)
      const lz = dx * Math.sin(box3.yaw) + dz * Math.cos(box3.yaw)
      return Math.abs(lx) <= box3.size[0] / 2 && Math.abs(lz) <= box3.size[2] / 2
    }
    const steps = 300
    const span = 3
    let hits = 0
    for (let i = 0; i < steps; i++) {
      for (let j = 0; j < steps; j++) {
        const x = -span + ((i + 0.5) * 2 * span) / steps
        const z = -span + ((j + 0.5) * 2 * span) / steps
        if (inside(a, x, z) && inside(b, x, z)) hits++
      }
    }
    const numeric = (hits * (2 * span) ** 2) / (steps * steps)
    near(exact, numeric, 0.03)
  }
})

test('the volume the boxes share is the footprint overlap times the overlap in height', () => {
  const a = box([0, 0.5, 0], [2, 1, 2])
  const b = box([1, 1, 0], [2, 1, 2])
  near(intersectionVolume(a, b), 1 * 2 * 0.5)
})

test('a quaternion that turns the box with its local y up gives the box it started as', () => {
  const made = boxFromPose({ id: 'x', label: 'sofa', center: [1, 0.4, 2], rotation: yawQuat(degToRad(30)), extents: [2, 0.8, 0.9] })
  assert.deepEqual(made.size, [2, 0.8, 0.9])
  near(radToDeg(made.yaw), 30, 1e-9)
  assert.equal(made.tilted, undefined)
  near(made.tiltDeg ?? NaN, 0, 1e-6)
})

test('a box whose local z is up (a Meta scene volume) is read with that axis as its height', () => {
  const half = Math.SQRT1_2
  const made = boxFromPose({ id: 'x', label: 'table', center: [0, 0.4, 0], rotation: [-half, 0, 0, half], extents: [1.2, 0.7, 0.8] })
  near(made.size![0], 1.2)
  near(made.size![1], 0.8, 1e-12)
  near(made.size![2], 0.7, 1e-12)
  near(radToDeg(made.yaw), 0, 1e-9)
})

test('a box that leans more than the tolerance is its axis-aligned bound and is marked tilted', () => {
  const lean = degToRad(45)
  const made = boxFromPose({ id: 'x', label: 'other', center: [0, 1, 0], rotation: [Math.sin(lean / 2), 0, 0, Math.cos(lean / 2)], extents: [1, 1, 1] })
  assert.equal(made.tilted, true)
  assert.ok(made.tiltDeg! > TILT_TOLERANCE_DEG)
  near(made.size![0], 1, 1e-9)
  near(made.size![1], Math.SQRT2, 1e-9)
  near(made.size![2], Math.SQRT2, 1e-9)
  assert.equal(made.yaw, 0)
})

test('a lean within the tolerance is treated as upright, one past it is not', () => {
  const lean = (degrees: number): Quat => [Math.sin(degToRad(degrees) / 2), 0, 0, Math.cos(degToRad(degrees) / 2)]
  assert.equal(boxFromPose({ id: 'x', label: 'a', center: [0, 0, 0], rotation: lean(TILT_TOLERANCE_DEG - 1), extents: [1, 1, 1] }).tilted, undefined)
  assert.equal(boxFromPose({ id: 'x', label: 'a', center: [0, 0, 0], rotation: lean(TILT_TOLERANCE_DEG + 1), extents: [1, 1, 1] }).tilted, true)
})

test('the matrix of a quaternion is a rotation, and a quaternion of zeros is refused', () => {
  const matrix = quatToMatrix([0.1, 0.7, -0.2, 0.5])
  for (let i = 0; i < 3; i++) near(Math.hypot(matrix[0][i]!, matrix[1][i]!, matrix[2][i]!), 1, 1e-12)
  assert.throws(() => quatToMatrix([0, 0, 0, 0]), /not a quaternion/)
})

// ── Assignment ──────────────────────────────────────────────────────────────────────────────────

function bruteForceMinimum(cost: number[][]): number {
  const rows = cost.length
  const columns = cost[0]!.length
  const small = Math.min(rows, columns)
  let best = Infinity
  const used = new Array<boolean>(columns).fill(false)
  const walk = (row: number, total: number, assigned: number): void => {
    if (rows <= columns ? row === rows : assigned === small) {
      best = Math.min(best, total)
      return
    }
    if (row === rows) return
    if (rows > columns) walk(row + 1, total, assigned) // this row stays unassigned
    for (let column = 0; column < columns; column++) {
      if (used[column]) continue
      used[column] = true
      walk(row + 1, total + cost[row]![column]!, assigned + 1)
      used[column] = false
    }
  }
  walk(0, 0, 0)
  return best
}

test('the Hungarian solver finds the minimum cost on 60 seeded matrices of every shape up to 5 by 5', () => {
  const rand = mulberry32(7)
  for (let trial = 0; trial < 60; trial++) {
    const rows = 1 + Math.floor(rand() * 5)
    const columns = 1 + Math.floor(rand() * 5)
    const cost = Array.from({ length: rows }, () => Array.from({ length: columns }, () => Math.round(rand() * 20 - 5)))
    const assignment = minCostAssignment(cost)
    assert.equal(assignment.length, rows)
    const columnsUsed = assignment.filter((column) => column >= 0)
    assert.equal(new Set(columnsUsed).size, columnsUsed.length, 'a column is used once')
    assert.equal(columnsUsed.length, Math.min(rows, columns), 'every row of the smaller side is assigned')
    const total = assignment.reduce((sum, column, row) => (column >= 0 ? sum + cost[row]![column]! : sum), 0)
    assert.equal(total, bruteForceMinimum(cost), `matrix ${JSON.stringify(cost)}`)
  }
})

test('an empty matrix assigns nothing', () => {
  assert.deepEqual(minCostAssignment([]), [])
  assert.deepEqual(minCostAssignment([[], []]), [-1, -1])
  assert.deepEqual(bestOneToOne([], 0.5), [])
})

test('a hand-made case where the greedy choice loses a pair: the best first pair leaves the other row nothing', () => {
  // Greedy takes (0,0) at 0.9 and then row 1 has only 0.0 left. The optimum is (0,1) and (1,0), two pairs at 0.6.
  const pairs = bestOneToOne([[0.9, 0.6], [0.6, 0]], 0.5)
  assert.deepEqual(pairs.map(({ row, column }) => [row, column]).sort(), [[0, 1], [1, 0]])
})

test('the most pairs come first, the largest overlap sum second', () => {
  // At 0.25 the pair with 0.9 alone has a higher sum than the two pairs of 0.25, but the two pairs are more matches.
  const pairs = bestOneToOne([[0.9, 0.25], [0.25, 0]], 0.25)
  assert.equal(pairs.length, 2)
  // Between sets of equal size, the larger sum: rows 0 and 1 each could take either column.
  const equalSize = bestOneToOne([[0.8, 0.6], [0.7, 0.9]], 0.5)
  assert.deepEqual(equalSize.map(({ row, column }) => [row, column]).sort(), [[0, 0], [1, 1]])
})

test('a pair under the threshold is never returned, and an overlap of 0 is never a pair', () => {
  assert.deepEqual(bestOneToOne([[0.49, 0], [0, 0.2]], 0.5), [])
  assert.equal(bestOneToOne([[0.5]], 0.5).length, 1)
  assert.deepEqual(bestOneToOne([[0]], 0), [])
})

test('more truth boxes than predictions leaves the surplus rows unmatched', () => {
  const pairs = bestOneToOne([[0.9], [0.8], [0.7]], 0.5)
  assert.equal(pairs.length, 1)
  assert.equal(pairs[0]!.row, 0)
})
