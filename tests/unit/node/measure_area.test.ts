/**
 * The geometry, units and wording of the editor's area and angle tool (src/viewer/measure-area.ts).
 *
 * Run: npm run test:measure-area
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  areaView,
  classifyPointScale,
  fitPlane,
  floorPlanRoomsView,
  formatArea,
  formatLength,
  measurePolygon,
  measureUnitFor,
  NON_PLANAR_FRACTION,
  pathLength,
  segmentsMeet,
  signedArea2,
  sourceNotes,
  type Point3,
  type PointScale,
  type PointSource,
} from '../../../src/viewer/measure-area.ts'
import { measureWords } from '../../../src/ui/fp/view-copy.ts'

const close = (actual: number, expected: number, tolerance = 1e-6, what = ''): void => {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${what} expected ${expected}, got ${actual}`)
}
const closeAll = (actual: readonly number[] | null, expected: readonly number[], tolerance = 1e-6): void => {
  assert.ok(actual, 'there are numbers')
  assert.equal(actual.length, expected.length)
  expected.forEach((value, i) => close(actual[i]!, value, tolerance, `item ${i}:`))
}

/** A point on the floor (the editor's world is Y-up). */
const floor = (x: number, z: number): Point3 => ({ x, y: 0, z })

const SQUARE = [floor(0, 0), floor(2, 0), floor(2, 2), floor(0, 2)]
/** An L-shaped room: 4 x 4 with a 2 x 2 corner cut out. Concave at its fourth point. */
const L_ROOM = [floor(0, 0), floor(4, 0), floor(4, 2), floor(2, 2), floor(2, 4), floor(0, 4)]

/** Rotate about an arbitrary axis and move, so no answer can depend on the shape lying along the world's axes. */
function tilted(points: readonly Point3[]): Point3[] {
  const axis = { x: 1 / Math.sqrt(14), y: 2 / Math.sqrt(14), z: 3 / Math.sqrt(14) }
  const angle = 1.1
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  return points.map((p) => {
    const d = axis.x * p.x + axis.y * p.y + axis.z * p.z
    return {
      x: p.x * c + (axis.y * p.z - axis.z * p.y) * s + axis.x * d * (1 - c) + 100,
      y: p.y * c + (axis.z * p.x - axis.x * p.z) * s + axis.y * d * (1 - c) - 40,
      z: p.z * c + (axis.x * p.y - axis.y * p.x) * s + axis.z * d * (1 - c) + 7,
    }
  })
}

test('a square: area, perimeter, edges and four right angles, on the floor or at any tilt and place', () => {
  for (const points of [SQUARE, tilted(SQUARE)]) {
    const m = measurePolygon(points)
    close(m.area!, 4)
    close(m.perimeter, 8)
    closeAll(m.edgeLengths, [2, 2, 2, 2])
    closeAll(m.anglesDeg, [90, 90, 90, 90])
    close(m.plane!.maxDeviation, 0)
    assert.equal(m.nonPlanar, false)
    assert.deepEqual(m.crossings, [])
  }
})

test('the fitted plane of a floor outline points up, and its axes are an orthonormal right-handed frame', () => {
  const plane = fitPlane(SQUARE)!
  close(plane.normal.y, 1)
  const { u, v, normal } = plane
  const dot = (a: Point3, b: Point3): number => a.x * b.x + a.y * b.y + a.z * b.z
  for (const axis of [u, v, normal]) close(dot(axis, axis), 1)
  close(dot(u, v), 0)
  close(dot(u, normal), 0)
  close(u.y * v.z - u.z * v.y, normal.x)
  close(u.z * v.x - u.x * v.z, normal.y)
  close(u.x * v.y - u.y * v.x, normal.z)
})

test('a concave outline: the notch is not counted and its corner reads as reflex, whichever way round it is picked', () => {
  for (const points of [L_ROOM, tilted(L_ROOM)]) {
    const m = measurePolygon(points)
    close(m.area!, 12)
    close(m.perimeter, 16)
    closeAll(m.anglesDeg, [90, 90, 90, 270, 90, 90])
    close(m.anglesDeg!.reduce((sum, a) => sum + a, 0), (points.length - 2) * 180)
  }
  const backwards = measurePolygon([...L_ROOM].reverse())
  close(backwards.area!, 12)
  closeAll(backwards.anglesDeg, [90, 90, 270, 90, 90, 90])
})

test('a deeply concave outline (an arrow head) keeps its angle sum', () => {
  const m = measurePolygon([floor(0, 0), floor(4, 2), floor(0, 4), floor(1, 2)])
  close(m.area!, 6)
  close(m.anglesDeg!.reduce((sum, a) => sum + a, 0), 360)
  assert.ok(m.anglesDeg![3]! > 180, 'the notch is reflex')
})

test('a point in the middle of a side reads 180 degrees and changes neither area nor perimeter', () => {
  const m = measurePolygon([floor(0, 0), floor(1, 0), floor(2, 0), floor(2, 2), floor(0, 2)])
  close(m.area!, 4)
  close(m.perimeter, 8)
  closeAll(m.anglesDeg, [90, 180, 90, 90, 90])
  assert.deepEqual(m.crossings, [])
  assert.equal(m.collinear, false)
})

test('points on one line enclose nothing: no plane, no area, no angles, and it says so', () => {
  for (const points of [[floor(0, 0), floor(1, 0), floor(3, 0)], tilted([floor(0, 0), floor(1, 0), floor(3, 0), floor(2, 0)])]) {
    const m = measurePolygon(points)
    assert.equal(m.collinear, true)
    assert.equal(m.plane, null)
    assert.equal(m.area, null)
    assert.equal(m.anglesDeg, null)
    close(m.perimeter, 6)
    const view = areaView(points, [], true)
    assert.ok(view.warnings.some((w) => /on one line/.test(w)))
    assert.ok(!view.rows.some((r) => r.startsWith('Area') || r.startsWith('Angle')))
  }
})

test('an outline that crosses itself names the crossing edges and gives no area or angles', () => {
  const bowTie = [floor(0, 0), floor(2, 2), floor(2, 0), floor(0, 2)]
  for (const points of [bowTie, tilted(bowTie)]) {
    const m = measurePolygon(points)
    assert.deepEqual(m.crossings, [[0, 2]])
    assert.equal(m.area, null)
    assert.equal(m.anglesDeg, null)
    close(m.perimeter, 4 + 4 * Math.SQRT2)
  }
  const view = areaView(bowTie, [], true)
  assert.ok(view.warnings.some((w) => w.includes('edges 1-2 and 3-4')), view.warnings.join('|'))
  assert.ok(!view.rows.some((r) => r.startsWith('Area') || r.startsWith('Angle')))
  assert.ok(view.rows.some((r) => r.startsWith('Perimeter')))
})

test('a corner touching another side, and a side doubling back on itself, are not simple outlines', () => {
  // The fourth point lands on the first edge.
  const touching = measurePolygon([floor(0, 0), floor(4, 0), floor(4, 4), floor(2, 0), floor(0, 4)])
  assert.equal(touching.area, null)
  assert.ok(touching.crossings.length > 0)
  // The third point goes back along the first edge.
  const spike = measurePolygon([floor(0, 0), floor(4, 0), floor(2, 0), floor(2, 3)])
  assert.equal(spike.area, null)
  assert.ok(spike.crossings.some(([i, j]) => i === 0 && j === 1), JSON.stringify(spike.crossings))
  // The same across the closing edge.
  const wrap = measurePolygon([floor(0, 0), floor(2, 3), floor(4, 0), floor(-2, 0)])
  assert.ok(wrap.crossings.length > 0)
  assert.equal(wrap.area, null)
})

test('segments that only come near each other do not meet', () => {
  assert.equal(segmentsMeet([0, 0], [1, 0], [0, 0.01], [1, 0.01], 1e-9), false)
  assert.equal(segmentsMeet([0, 0], [1, 0], [2, 0], [3, 0], 1e-9), false)
  assert.equal(segmentsMeet([0, 0], [2, 0], [1, 0], [3, 0], 1e-9), true)
  assert.equal(segmentsMeet([0, 0], [2, 2], [0, 2], [2, 0], 1e-9), true)
  assert.equal(signedArea2([[0, 0], [1, 0], [1, 1], [0, 1]]), 1)
  assert.equal(signedArea2([[0, 0], [0, 1], [1, 1], [1, 0]]), -1)
})

test('a repeated point is reported, and a repeated closing point too', () => {
  const inside = measurePolygon([floor(0, 0), floor(2, 0), floor(2, 0), floor(0, 2)])
  assert.deepEqual(inside.repeated, [2])
  assert.equal(inside.area, null)
  const atEnd = measurePolygon([floor(0, 0), floor(2, 0), floor(0, 2), floor(0, 0)])
  assert.deepEqual(atEnd.repeated, [0])
  assert.ok(areaView([floor(0, 0), floor(2, 0), floor(2, 0)], [], true).warnings.some((w) => /repeats/.test(w)))
})

test('non-planar picks are reported: the deviation, and the area of the projection onto the best-fit plane', () => {
  // A 2 x 2 square whose corners are alternately 0.2 above and below: the best-fit plane is the floor.
  const saddle: Point3[] = [{ x: 0, y: 0.2, z: 0 }, { x: 2, y: -0.2, z: 0 }, { x: 2, y: 0.2, z: 2 }, { x: 0, y: -0.2, z: 2 }]
  const m = measurePolygon(saddle)
  close(m.plane!.maxDeviation, 0.2)
  close(m.plane!.rmsDeviation, 0.2)
  closeAll(m.plane!.offsets.map(Math.abs), [0.2, 0.2, 0.2, 0.2])
  assert.equal(m.nonPlanar, true)
  close(m.area!, 4)
  // The perimeter is the straight 3D edges, longer than the projected ones.
  close(m.perimeter, 4 * Math.hypot(2, 0.4))
  closeAll(m.anglesDeg, [90, 90, 90, 90])
  const view = areaView(saddle, [], true)
  assert.ok(view.rows.some((r) => r.startsWith('Out of plane: up to 0.20')), view.rows.join('|'))
  assert.ok(view.warnings.some((w) => /not in one plane/.test(w)))
})

test('picking noise under the threshold is listed but not warned about, and three points are always planar', () => {
  const noisy = [{ x: 0, y: 0.005, z: 0 }, floor(2, 0), { x: 2, y: 0.005, z: 2 }, floor(0, 2)]
  const m = measurePolygon(noisy)
  assert.ok(m.plane!.maxDeviation > 0)
  assert.ok(m.plane!.maxDeviation < m.span * NON_PLANAR_FRACTION)
  assert.equal(m.nonPlanar, false)
  const view = areaView(noisy, [], true)
  assert.ok(view.rows.some((r) => r.startsWith('Out of plane')))
  assert.deepEqual(view.warnings, [])

  const triangle = [{ x: 0, y: 0, z: 0 }, { x: 3, y: 1, z: 0 }, { x: 0, y: 5, z: 4 }]
  const t = measurePolygon(triangle)
  close(t.plane!.maxDeviation, 0)
  assert.equal(t.nonPlanar, false)
  assert.ok(!areaView(triangle, [], true).rows.some((r) => r.startsWith('Out of plane')))
})

test('a wall outline (a vertical plane) measures the same as a floor one', () => {
  const wall = [{ x: 1, y: 0, z: 5 }, { x: 4, y: 0, z: 5 }, { x: 4, y: 2.5, z: 5 }, { x: 1, y: 2.5, z: 5 }]
  const m = measurePolygon(wall)
  close(m.area!, 7.5)
  close(m.perimeter, 11)
  closeAll(m.anglesDeg, [90, 90, 90, 90])
  close(Math.abs(m.plane!.normal.z), 1)
})

test('fewer than three points have a path length and no area', () => {
  assert.equal(pathLength([]), 0)
  assert.equal(pathLength([floor(0, 0)]), 0)
  close(pathLength([floor(0, 0), floor(3, 4), floor(3, 6)]), 7)
  const m = measurePolygon([floor(0, 0), floor(1, 0)])
  assert.equal(m.area, null)
  assert.equal(m.plane, null)
  assert.equal(m.collinear, false)
  assert.equal(fitPlane([floor(1, 1), floor(1, 1), floor(1, 1)]), null)
})

// ─── Units ───────────────────────────────────────────────────────────────────

const source = (scale: PointScale, scanId: string | null = 'scan-a', standIn = false): PointSource => ({ scale, scanId, standIn })
const unscaled = { x: 1, y: 1, z: 1 }

test('a point\'s unit comes from the recorded kind or mode of its scan, and from nothing else', () => {
  const kind = (scan: Parameters<typeof classifyPointScale>[0]['scan'], rootScale = unscaled): PointScale =>
    classifyPointScale({ reconstruction: false, scan, rootScale })
  assert.equal(kind({ scaleKind: 'metric' }), 'metric')
  assert.equal(kind({ scaleKind: 'estimated-metric' }), 'estimated-metric')
  assert.equal(kind({ scaleKind: 'arbitrary' }), 'arbitrary')
  assert.equal(kind({ scaleMode: 'webxr-metric' }), 'metric')
  assert.equal(kind({ scaleMode: 'responsive-originY:1.4' }), 'arbitrary')
  assert.equal(kind({}), 'unrecorded')
  assert.equal(kind({ scaleKind: 'metres' as never }), 'unrecorded')
  assert.equal(kind(undefined), 'no-scan')
  assert.equal(classifyPointScale({ reconstruction: false, scan: { scaleKind: 'metric' }, rootScale: null }), 'no-scan')
  // LingBot-Map points have no scale of their own, whatever the scan under them recorded.
  assert.equal(classifyPointScale({ reconstruction: true, scan: { scaleKind: 'metric' }, rootScale: unscaled }), 'reconstruction')
  // A scan scaled in the editor is no longer at the captured size.
  assert.equal(kind({ scaleKind: 'metric' }, { x: 1.2, y: 1.2, z: 1.2 }), 'resized')
  assert.equal(kind({ scaleKind: 'metric' }, { x: 1, y: 0.5, z: 1 }), 'resized')
  // Rounding in a rotation, and a mirrored root, are not a resize.
  assert.equal(kind({ scaleKind: 'metric' }, { x: -1, y: 1.0000001, z: 0.9999999 }), 'metric')
  // An object with its own editor transform is not as captured, whatever its scan recorded.
  assert.equal(classifyPointScale({ reconstruction: false, scan: { scaleKind: 'metric' }, rootScale: unscaled, edited: true }), 'edited')
})

test('metres only when every point is on metric geometry; a unit nobody recorded is likely metres; any other point makes the outline unit-less', () => {
  assert.equal(measureUnitFor([source('metric'), source('metric')]), 'm')
  assert.equal(measureUnitFor([source('metric'), source('estimated-metric')]), 'm-estimated')
  for (const scale of ['arbitrary', 'unrecorded', 'reconstruction', 'resized', 'edited', 'no-scan'] as const) {
    const likely = scale === 'unrecorded' || scale === 'no-scan'
    assert.equal(measureUnitFor([source('metric'), source(scale), source('metric')]), likely ? 'm-unconfirmed' : 'units', scale)
    assert.ok(sourceNotes([source(scale)]).some((n) => /^Not (known to be )?metres/.test(n)), `${scale} says why`)
  }
  assert.equal(measureUnitFor([source('unrecorded'), source('arbitrary')]), 'units', 'one point known not to be metres outweighs the rest')
  assert.equal(measureUnitFor([]), 'units')
  assert.deepEqual(sourceNotes([source('metric'), source('metric')]), [])
})

test('formatting writes m and m² only for metric units, and marks an estimate', () => {
  assert.equal(formatLength(3.456, 'm'), '3.46 m')
  assert.equal(formatLength(3.456, 'm-estimated'), '≈ 3.46 m')
  assert.equal(formatLength(3.456, 'units'), '3.46 units')
  assert.equal(formatArea(12, 'm'), '12.00 m²')
  assert.equal(formatArea(12, 'm-estimated'), '≈ 12.00 m²')
  assert.equal(formatArea(12, 'units'), '12.00 units²')
  assert.equal(formatLength(3.456, 'm-unconfirmed'), '≈ 3.46 m · unit not confirmed')
  assert.equal(formatArea(1.92, 'm-unconfirmed'), '≈ 1.92 m² · unit not confirmed')
  // The strip and the pill read an area as a distance reads.
  assert.equal(measureWords(formatArea(1.92, 'm-unconfirmed')), 'About 1.9 m², unit not checked')
  assert.equal(measureWords(formatLength(3.1, 'm-unconfirmed')), 'About 3.1 m, unit not checked')
})

test('the panel text carries the unit through every number, and notes mixed scans and stand-in models', () => {
  const metric = SQUARE.map(() => source('metric'))
  const view = areaView(SQUARE, metric, true)
  assert.deepEqual(view.rows.slice(0, 3), ['Area: 4.00 m²', 'Perimeter: 8.00 m', 'Edge 1-2: 2.00 m'])
  assert.ok(view.rows.includes('Edge 4-1: 2.00 m'))
  assert.ok(view.rows.includes('Angle at 3: 90.0°'))
  assert.deepEqual(view.notes, [])

  const unrecorded = areaView(SQUARE, SQUARE.map(() => source('unrecorded')), true)
  assert.deepEqual(unrecorded.rows.slice(0, 3), ['Area: ≈ 4.00 m²', 'Perimeter: ≈ 8.00 m', 'Edge 1-2: ≈ 2.00 m'])
  assert.ok(unrecorded.notes.some((n) => /does not record its unit/.test(n)), 'the notes say the metres are not confirmed')
  const unitless = areaView(SQUARE, SQUARE.map(() => source('arbitrary')), true)
  assert.equal(unitless.rows[0], 'Area: 4.00 units²')
  assert.ok(unitless.rows.every((r) => !/\d m\b|m²/.test(r)), unitless.rows.join('|'))

  const mixed = areaView(SQUARE, [source('metric'), source('metric', 'scan-b'), source('metric', 'scan-a', true), source('metric')], true)
  assert.ok(mixed.notes.some((n) => /more than one scan/.test(n)))
  assert.ok(mixed.notes.some((n) => /a model drawn in place of the scan/.test(n)))
})

test('an open outline shows only the path so far', () => {
  assert.deepEqual(areaView([], [], false).rows, [])
  const view = areaView(SQUARE.slice(0, 3), SQUARE.slice(0, 3).map(() => source('metric')), false)
  assert.deepEqual(view.rows, ['Path so far: 4.00 m'])
})

// ─── Floor plan rooms ────────────────────────────────────────────────────────

test('floor plan rooms read in the plan\'s own units', () => {
  const plan = (units?: string) => ({
    units,
    rooms: [{ areaM2: 12.34, method: 'rectilinear' }, { areaM2: 3, method: 'convex-hull' }],
  })
  assert.deepEqual(floorPlanRoomsView(plan('m'))!.rows, [
    'Room 1: 12.3 m² (rectangle fitted to the walls)',
    'Room 2: 3.0 m² (hull around the wall points)',
  ])
  assert.equal(floorPlanRoomsView(plan('m-estimated'))!.rows[0], 'Room 1: ≈ 12.3 m² (rectangle fitted to the walls)')
  for (const units of ['session', 'cloud', undefined]) {
    const view = floorPlanRoomsView(plan(units))!
    assert.equal(view.rows[0], 'Room 1: 12.3 units² (rectangle fitted to the walls)', String(units))
    assert.match(view.note, /not known to be metres/)
    assert.match(view.note, /read only; derived, not surveyed/)
  }
})

test('a plan with no room, a malformed room and a file that is not a plan', () => {
  assert.match(floorPlanRoomsView({ units: 'm', rooms: [] })!.note, /no closed room/)
  assert.deepEqual(floorPlanRoomsView({ units: 'm', rooms: [null, { areaM2: 'big' }, { areaM2: 2, method: 'toString' }] })!.rows, ['Room 3: 2.0 m²'])
  for (const notAPlan of [null, 'x', 4, {}, { rooms: 'none' }]) assert.equal(floorPlanRoomsView(notAPlan), null)
})

test('a shape that is not flat and crosses only in projection gives one account: no area, and no word of one', () => {
  const sources = [source('metric'), source('metric'), source('metric'), source('metric')]
  const points = [{ x: 3, y: 0, z: 0 }, { x: 2, y: 3, z: 0 }, { x: 2, y: 0, z: 2 }, { x: 3, y: 2, z: 4 }]
  const m = measurePolygon(points)
  assert.equal(m.area, null)
  assert.equal(m.nonPlanar, true)
  assert.ok(m.crossings.length > 0)
  const { warnings } = areaView(points, sources, true)
  assert.equal(warnings.length, 2)
  assert.match(warnings[0]!, /^Projected onto the best-fit plane, the outline crosses or touches itself .* need not meet in 3D\.$/)
  assert.equal(warnings[1], 'The points are not in one plane. Perimeter and edges are the straight 3D distances.')
  assert.ok(warnings.every((w) => !/Area and angles are|Pick the corners/.test(w)), warnings.join('|'))
})
