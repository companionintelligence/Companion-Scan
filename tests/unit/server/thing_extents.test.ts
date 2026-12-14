/**
 * Oriented extents of a Thing (`Thing.extents`, src/world/types.ts) and the size-relative match radius that uses them
 * (server/thing_match.ts).
 *
 * What these pin:
 *  1. A detection's `obb` is carried into the Place frame as extents: its size and turn, through the scan's placement, and
 *     left off when it cannot be carried honestly (a mirror, a skew, a position outside its own box).
 *  2. The radius is size-relative only when the Thing and the sighting both have a box, and is the fixed 0.75 m otherwise.
 *  3. Two scans of one room, in metres: a big object seen from two sides is one Thing where the fixed radius made two, and
 *     a small object, or a chair in a row of chairs, is kept apart where the fixed radius merged it.
 *  4. Extents are derived from sightings (a person's over measured over estimated, then the latest scan), re-derived on a
 *     re-run and on a prune, and never replace a person's own. A world without them reads and runs as it always did.
 *  5. The world export carries them, and only for a Thing that has them.
 *  6. The stored job and the agent's pass hand the matcher the sidecar's box.
 */
import { assert, assertAlmostEquals, assertEquals, assertNotEquals } from './assert.ts'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { Document, NodeIO } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'

import {
  matchRadiusM,
  pruneThingsToScans,
  runThingCorrespondence,
  THING_MATCH_RADIUS_M,
  THING_SIZE_MATCH_MAX_M,
  THING_SIZE_MATCH_MIN_M,
  thingCandidates,
  thingExtentsFrom,
  thingLikesForScan,
  type DetectionLike,
} from '../../../server/thing_match.ts'
import { composeWorldExport } from '../../../server/world_export.ts'
import { readSidecarDetections } from '../../../server/world/sidecar_detections.ts'
import { composeYUpTransform, identityMatrix, transformPoint } from '../../../src/world/geo.ts'
import { rotateVectorByQuat } from '../../../src/shared/pose-math.ts'
import { basisRank, extentsInPlaceFrame, footprintSideM } from '../../../src/world/thing-extents.ts'
import type { ObjectBox, ObjectBoxBasis, Quat, Thing, ThingExtents, ThingObservation, Vec3, WorldProject } from '../../../src/world/types.ts'

const T0 = '2026-12-01T10:00:00.000Z'
const T1 = '2026-12-02T10:00:00.000Z'
const T2 = '2026-12-03T10:00:00.000Z'

// ── Builders ────────────────────────────────────────────────────────────────────────────────────

const v = (x: number, y: number, z: number): Vec3 => ({ x, y, z })

/** The rotation about +Y by `deg`, as src/ar/scene-geometry.ts `yawQuat` has it: local +x goes to (cos, 0, -sin). */
function yaw(deg: number): Quat {
  const half = (deg * Math.PI) / 360
  return { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) }
}

/** A detection's oriented box, in the scan's frame, centred where the object was found. */
function obb(center: Vec3, size: Vec3, basis: ObjectBoxBasis = 'bbox-at-distance', yawDeg = 0): ObjectBox {
  return { center, rotation: yaw(yawDeg), size, basis }
}

/** The direction a box's local `axis` points in, after its rotation. */
const axisOf = (q: Quat, axis: Vec3): Vec3 => rotateVectorByQuat(q, axis) as Vec3

function assertVecAlmost(actual: Vec3, expected: Vec3, tolerance = 1e-9, message = ''): void {
  assertAlmostEquals(actual.x, expected.x, tolerance, `${message} x`)
  assertAlmostEquals(actual.y, expected.y, tolerance, `${message} y`)
  assertAlmostEquals(actual.z, expected.z, tolerance, `${message} z`)
}

/** The linear part of a column-major 4x4 matrix applied to a direction. */
function linear(m: readonly number[], d: Vec3): Vec3 {
  return {
    x: m[0]! * d.x + m[4]! * d.y + m[8]! * d.z,
    y: m[1]! * d.x + m[5]! * d.y + m[9]! * d.z,
    z: m[2]! * d.x + m[6]! * d.y + m[10]! * d.z,
  }
}

/** A column-major similarity matrix from a unit quaternion, a scale and a translation. */
function similarity(q: Quat, scale: number, t: Vec3): number[] {
  const { x, y, z, w } = q
  const r = [
    1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w),
    2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w),
    2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y),
  ]
  return [
    r[0]! * scale, r[1]! * scale, r[2]! * scale, 0,
    r[3]! * scale, r[4]! * scale, r[5]! * scale, 0,
    r[6]! * scale, r[7]! * scale, r[8]! * scale, 0,
    t.x, t.y, t.z, 1,
  ]
}

/** A small deterministic generator, so a property test draws the same cases on every run. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface Seen {
  label: string
  at: Vec3
  size?: Vec3
  basis?: ObjectBoxBasis
  yawDeg?: number
  confidence?: number
}

/** One scan's sightings as the stored job files them: through `thingLikesForScan`, with each box as the sidecar's `obb`. */
function scanOf(scanId: string, capturedAt: string, seen: readonly Seen[], localToWorld: number[] | null = null): DetectionLike[] {
  return thingLikesForScan(
    { scanId, sessionId: null, capturedAt, localToWorld },
    seen.map((s, index) => ({
      label: s.label,
      confidence: s.confidence ?? 0.9,
      worldPos: s.at,
      objectId: `${s.label}-${index + 1}`,
      ...(s.size ? { obb: obb(s.at, s.size, s.basis ?? 'bbox-at-distance', s.yawDeg ?? 0) } : {}),
    })),
  )
}

/** The same sightings with their boxes taken off: what the matcher was given before this field. */
function withoutBoxes(seen: readonly Seen[]): Seen[] {
  return seen.map(({ size: _size, basis: _basis, yawDeg: _yaw, ...rest }) => rest)
}

const emptyWorld = { worldId: 'world-test', things: [] as Thing[], thingObservations: [] as ThingObservation[] }

function twoScans(first: readonly Seen[], second: readonly Seen[], keepBoxes = true) {
  const a = keepBoxes ? first : withoutBoxes(first)
  const b = keepBoxes ? second : withoutBoxes(second)
  return runThingCorrespondence(emptyWorld, [...scanOf('scan-a', T0, a), ...scanOf('scan-b', T1, b)], T2)
}

/** A matcher result as the world it is stored in. */
const worldOf = (result: { things: Thing[]; observations: ThingObservation[] }): Pick<WorldProject, 'things' | 'thingObservations'> =>
  ({ things: result.things, thingObservations: result.observations })

const SOFA = v(2.0, 0.85, 0.9)
const CHAIR = v(0.5, 0.9, 0.5)

// ── 1. Carrying a box into the Place frame ──────────────────────────────────────────────────────

test('a box in the scan frame becomes the Thing\'s extents: its size and turn, with no centre of its own', () => {
  const box = obb(v(1, 0.43, 2), SOFA, 'scene-volume', 30)
  const extents = extentsInPlaceFrame(identityMatrix(), box.center, box)!
  assertEquals(extents.size, SOFA)
  assertEquals(extents.basis, 'scene-volume')
  assert(!('center' in extents), 'the centre is the Thing\'s position')
  assertVecAlmost(axisOf(extents.rotation, v(1, 0, 0)), axisOf(box.rotation, v(1, 0, 0)))
})

test('the scan\'s placement turns and scales the box, and the centre stays where the sighting is', () => {
  const placement = composeYUpTransform(v(10, 0, -4), 90, 2)
  const box = obb(v(1, 0.43, 2), SOFA, 'bbox-at-distance', 30)
  const extents = extentsInPlaceFrame(placement, box.center, box)!
  // Twice the size, and the box's own x axis is where the placement's linear part takes it.
  assertEquals(extents.size, v(4.0, 1.7, 1.8))
  const along = linear(placement, axisOf(box.rotation, v(1, 0, 0)))
  assertVecAlmost(axisOf(extents.rotation, v(1, 0, 0)), v(along.x / 2, along.y / 2, along.z / 2))
  assertVecAlmost(axisOf(extents.rotation, v(0, 1, 0)), v(0, 1, 0))
  assertEquals(extentsInPlaceFrame(placement, v(1, 0.43, 2), box)?.basis, 'bbox-at-distance')
})

test('carrying a box agrees with moving its eight corners (random boxes and placements)', () => {
  const next = mulberry32(7)
  const between = (lo: number, hi: number): number => lo + (hi - lo) * next()
  for (let trial = 0; trial < 200; trial++) {
    const own = (() => {
      const half = between(0, Math.PI)
      return { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) } as Quat
    })()
    const box: ObjectBox = { center: v(between(-5, 5), between(0, 2), between(-5, 5)), rotation: own, size: v(between(0.1, 3), between(0.1, 2), between(0.1, 3)), basis: 'bbox-at-distance' }
    // A full 3D rotation, not only a turn about +Y: the maths must not lean on the placement being upright.
    const axis = [between(-1, 1), between(-1, 1), between(-1, 1)]
    const norm = Math.hypot(axis[0]!, axis[1]!, axis[2]!)
    const angle = between(0, 2 * Math.PI)
    const s = Math.sin(angle / 2) / norm
    const q: Quat = { x: axis[0]! * s, y: axis[1]! * s, z: axis[2]! * s, w: Math.cos(angle / 2) }
    const scale = between(0.5, 2)
    const matrix = similarity(q, scale, v(between(-20, 20), between(-3, 3), between(-20, 20)))

    const extents = extentsInPlaceFrame(matrix, box.center, box)
    assert(extents, `trial ${trial}: a similarity placement carries the box`)
    const centre = transformPoint(matrix, box.center)
    for (const sx of [-0.5, 0.5]) for (const sy of [-0.5, 0.5]) for (const sz of [-0.5, 0.5]) {
      const local = v(sx * box.size.x, sy * box.size.y, sz * box.size.z)
      const moved = transformPoint(matrix, {
        x: box.center.x + axisOf(box.rotation, v(local.x, local.y, local.z)).x,
        y: box.center.y + axisOf(box.rotation, v(local.x, local.y, local.z)).y,
        z: box.center.z + axisOf(box.rotation, v(local.x, local.y, local.z)).z,
      })
      const turned = axisOf(extents.rotation, v(sx * extents.size.x, sy * extents.size.y, sz * extents.size.z))
      assertVecAlmost(v(centre.x + turned.x, centre.y + turned.y, centre.z + turned.z), moved, 1e-9, `trial ${trial} corner`)
    }
  }
})

test('a box that cannot be carried honestly is left off', () => {
  const box = obb(v(0, 0.5, 0), v(1, 1, 1))
  assert(extentsInPlaceFrame(identityMatrix(), box.center, box))
  // A mirror, a different scale on each axis, and a matrix that is not 16 finite numbers are not placements of a box.
  const mirror = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  const stretched = [2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  const broken = [...identityMatrix()]
  broken[5] = Number.NaN
  for (const matrix of [mirror, stretched, broken, [1, 0, 0]]) assertEquals(extentsInPlaceFrame(matrix, box.center, box), undefined)
  // A box with no rotation to speak of.
  assertEquals(extentsInPlaceFrame(identityMatrix(), box.center, { ...box, rotation: { x: 0, y: 0, z: 0, w: 0 } }), undefined)
})

test('a sighting whose position is outside its own box gets no extents, whichever way the box is turned', () => {
  const box = obb(v(0, 0.5, 0), v(1, 1, 1))
  assert(extentsInPlaceFrame(identityMatrix(), v(0.55, 0.5, 0), box), 'on the surface, within the margin')
  assertEquals(extentsInPlaceFrame(identityMatrix(), v(0.7, 0.5, 0), box), undefined)
  // Turned 90 degrees, a box 2 m long in its own x is 2 m long in world z (the turn takes local +x toward -z).
  const turned = obb(v(0, 0.5, 0), v(2, 1, 0.5), 'bbox-at-distance', 90)
  assert(extentsInPlaceFrame(identityMatrix(), v(0, 0.5, 0.9), turned), 'inside along its long side')
  assertEquals(extentsInPlaceFrame(identityMatrix(), v(0.9, 0.5, 0), turned), undefined)
})

test('the footprint is the longest side that is not the vertical one', () => {
  assertAlmostEquals(footprintSideM({ size: SOFA, rotation: yaw(0) }), 2.0, 1e-12)
  assertAlmostEquals(footprintSideM({ size: SOFA, rotation: yaw(37) }), 2.0, 1e-12)
  // A floor lamp is as wide as its base, not as tall as it is.
  assertAlmostEquals(footprintSideM({ size: v(0.3, 1.6, 0.3), rotation: yaw(10) }), 0.3, 1e-12)
  // A box whose z axis stands up (a runtime that has +Z up): the vertical axis is found from the rotation, not assumed.
  const zUp: Quat = { x: Math.sin(-Math.PI / 4), y: 0, z: 0, w: Math.cos(-Math.PI / 4) }
  assertVecAlmost(axisOf(zUp, v(0, 0, 1)), v(0, 1, 0), 1e-12)
  assertAlmostEquals(footprintSideM({ size: v(0.9, 0.05, 2.0), rotation: zUp }), 0.9, 1e-12)
})

test('a box from a person ranks over a measured one, and a measured one over an estimate', () => {
  assert(basisRank('manual') > basisRank('scene-volume'))
  assertEquals(basisRank('scene-volume'), basisRank('scene-mesh'))
  assert(basisRank('scene-mesh') > basisRank('bbox-at-distance'))
})

// ── 2. The radius ───────────────────────────────────────────────────────────────────────────────

const ext = (size: Vec3, basis: ObjectBoxBasis = 'bbox-at-distance'): ThingExtents => ({ size, rotation: yaw(0), basis })

test('the radius is the fixed 0.75 m unless both the Thing and the sighting have a box', () => {
  assertEquals(matchRadiusM(undefined, undefined), THING_MATCH_RADIUS_M)
  assertEquals(matchRadiusM(ext(SOFA), undefined), THING_MATCH_RADIUS_M)
  assertEquals(matchRadiusM(undefined, ext(SOFA)), THING_MATCH_RADIUS_M)
  assertEquals(THING_MATCH_RADIUS_M, 0.75)
})

test('the radius is 0.6 of the mean footprint, never under 0.4 m and never over 1.5 m', () => {
  assertAlmostEquals(matchRadiusM(ext(SOFA), ext(SOFA)), 1.2, 1e-12)
  assertAlmostEquals(matchRadiusM(ext(SOFA), ext(v(0.5, 0.9, 0.5))), 0.75, 1e-12, 'a sofa with a chair: 0.6 x 1.25')
  assertEquals(matchRadiusM(ext(CHAIR), ext(CHAIR)), THING_SIZE_MATCH_MIN_M)
  assertEquals(matchRadiusM(ext(v(0.2, 0.35, 0.2)), ext(v(0.3, 1.6, 0.3))), THING_SIZE_MATCH_MIN_M)
  assertEquals(matchRadiusM(ext(v(4, 1, 1)), ext(v(4, 1, 1))), THING_SIZE_MATCH_MAX_M)
  assertEquals([THING_SIZE_MATCH_MIN_M, THING_SIZE_MATCH_MAX_M], [0.4, 1.5])
})

test('the radius is symmetric, bounded, and never shrinks as either box grows (random boxes)', () => {
  const next = mulberry32(11)
  const side = (): number => 0.05 + 4 * next()
  const box = (): ThingExtents => ext(v(side(), side(), side()), 'bbox-at-distance')
  const grown = (e: ThingExtents, by: number): ThingExtents => ({ ...e, size: v(e.size.x + by, e.size.y + by, e.size.z + by) })
  for (let i = 0; i < 300; i++) {
    const a = box()
    const b = box()
    const r = matchRadiusM(a, b)
    assertEquals(r, matchRadiusM(b, a))
    assert(r >= THING_SIZE_MATCH_MIN_M && r <= THING_SIZE_MATCH_MAX_M, `radius ${r} outside its bounds`)
    // Growing every side can only grow the footprint, so the radius does not shrink.
    assert(matchRadiusM(grown(a, 0.3), b) >= r - 1e-12)
    assert(matchRadiusM(a, grown(b, 0.3)) >= r - 1e-12)
  }
})

test('candidates are filtered by the pair\'s own radius, and by the fixed one when the sighting has no box', () => {
  const sofa: Pick<Thing, 'canonicalLabel' | 'position' | 'extents'> = { canonicalLabel: 'sofa', position: v(0, 0.4, 0), extents: ext(SOFA) }
  const bare: Pick<Thing, 'canonicalLabel' | 'position' | 'extents'> = { canonicalLabel: 'sofa', position: v(0, 0.4, 0) }
  // 1.0 m away: inside a sofa-sized radius (1.2 m), outside the fixed one.
  assertEquals(thingCandidates([sofa], 'sofa', v(1.0, 0.4, 0), ext(SOFA)).length, 1)
  assertEquals(thingCandidates([sofa], 'sofa', v(1.0, 0.4, 0)).length, 0, 'the sighting has no box')
  assertEquals(thingCandidates([bare], 'sofa', v(1.0, 0.4, 0), ext(SOFA)).length, 0, 'the Thing has no box')
  assertEquals(thingCandidates([bare], 'sofa', v(0.7, 0.4, 0)).length, 1, 'the fixed radius, as before')
})

// ── 3. Two scans of one room ────────────────────────────────────────────────────────────────────

test('a big object seen from two sides is one Thing, where the fixed radius made two', () => {
  // The sofa's box centre moves 1 m between the scans: each view saw a different part of it.
  const first: Seen[] = [{ label: 'sofa', at: v(2.0, 0.43, 1.0), size: SOFA }]
  const second: Seen[] = [{ label: 'sofa', at: v(3.0, 0.43, 1.1), size: v(1.9, 0.85, 0.9) }]

  const before = twoScans(first, second, false)
  assertEquals(before.things.length, 2, 'the fixed radius splits it: 1.005 m is outside 0.75 m')

  const after = twoScans(first, second)
  assertEquals(after.things.length, 1)
  assertEquals(after.observations.length, 2)
  assertEquals(new Set(after.observations.map((o) => o.thingId)).size, 1)
  // The Thing is as the latest scan saw it.
  assertEquals(after.things[0]!.extents?.size, v(1.9, 0.85, 0.9))
  assertEquals(after.things[0]!.position, v(3.0, 0.43, 1.1))
})

test('a chair in a row of chairs is not merged into its neighbour (a small object stays apart)', () => {
  // The first scan saw two chairs, 0.6 m apart. The second saw only a third, 0.6 m further along: nothing in it is the second
  // chair, though it stands within the fixed radius of it.
  const row: Seen[] = [
    { label: 'chair', at: v(0, 0.45, 0), size: CHAIR },
    { label: 'chair', at: v(0.6, 0.45, 0), size: CHAIR },
  ]
  const third: Seen[] = [{ label: 'chair', at: v(1.2, 0.45, 0), size: CHAIR }]

  assertEquals(twoScans(row, third, false).things.length, 2, 'the fixed radius calls it the second chair, moved')
  const after = twoScans(row, third)
  assertEquals(after.things.length, 3)
  assertEquals(after.things.filter((t) => t.observationIds.length === 2).length, 0, 'no chair is two sightings')
})

test('a small object next to a big one of its kind is not merged into it', () => {
  // A floor lamp, and in the next scan a desk lamp on a table 0.6 m from where the floor lamp stood.
  const floorLamp: Seen[] = [{ label: 'lamp', at: v(0, 0.8, 0), size: v(0.3, 1.6, 0.3) }]
  const deskLamp: Seen[] = [{ label: 'lamp', at: v(0.6, 0.7, 0), size: v(0.2, 0.35, 0.2) }]

  assertEquals(twoScans(floorLamp, deskLamp, false).things.length, 1, 'the fixed radius makes one lamp of them')
  assertEquals(twoScans(floorLamp, deskLamp).things.length, 2)
})

test('with a box on one side only, the fixed radius stays, in either order', () => {
  const boxed: Seen[] = [{ label: 'sofa', at: v(2.0, 0.43, 1.0), size: SOFA }]
  const bare: Seen[] = [{ label: 'sofa', at: v(3.0, 0.43, 1.1) }]
  assertEquals(twoScans(boxed, bare).things.length, 2, 'the sofa is 1.005 m away: outside 0.75 m')
  assertEquals(twoScans(bare, boxed).things.length, 2)
  const nearBoxed: Seen[] = [{ label: 'sofa', at: v(2.0, 0.43, 1.0), size: SOFA }]
  const nearBare: Seen[] = [{ label: 'sofa', at: v(2.6, 0.43, 1.0) }]
  assertEquals(twoScans(nearBoxed, nearBare).things.length, 1, '0.6 m is inside it')
})

test('a scan placed in a turned frame is carried into the Place frame, box and all', () => {
  const placement = composeYUpTransform(v(5, 0, -2), 90)
  // In the scan's own frame the sofa lies along x; the placement turns it a quarter turn.
  const local = scanOf('scan-b', T1, [{ label: 'sofa', at: v(1, 0.43, 2), size: SOFA }], placement)
  const place = transformPoint(placement, v(1, 0.43, 2))
  assertEquals(local[0]!.worldPos, place)
  const result = runThingCorrespondence(emptyWorld, local, T2)
  const extents = result.things[0]!.extents!
  assertEquals(extents.size, SOFA)
  assertVecAlmost(axisOf(extents.rotation, v(1, 0, 0)), linear(placement, v(1, 0, 0)))
  assertEquals(result.observations[0]!.extents, extents)

  // A second scan, in the Place frame already, sees it again 1 m along the sofa's own length: one Thing, by size.
  const along = linear(placement, v(1, 0, 0))
  const again = scanOf('scan-c', T2, [{ label: 'sofa', at: v(place.x + along.x, place.y, place.z + along.z), size: SOFA }])
  assertEquals(runThingCorrespondence(emptyWorld, [...local, ...again], T2).things.length, 1)
})

// ── 4. Where a Thing's extents come from, and when they stay ────────────────────────────────────

function observationWith(id: string, extents: ThingExtents | undefined, observedAt: string | null, confidence: number | null = 0.9): ThingObservation {
  return {
    observationId: id, thingId: 'thing-1', scanId: `scan-${id}`, sessionId: null, targetId: `scan-${id}:sofa:lod`, label: 'sofa', canonicalLabel: 'sofa',
    confidence, worldPos: v(0, 0, 0), observedAt, origin: 'matcher', ...(extents ? { extents } : {}),
  }
}

test('extents come from the highest-ranked sighting, then the latest scan, then the most confident', () => {
  const estimated = ext(v(1, 1, 1), 'bbox-at-distance')
  const measured = ext(v(2, 1, 1), 'scene-volume')
  const mine = ext(v(3, 1, 1), 'manual')
  assertEquals(thingExtentsFrom([]), undefined)
  assertEquals(thingExtentsFrom([observationWith('a', undefined, T0)]), undefined)
  // A measured box from an older scan over an estimate from a newer one; a person's over both.
  assertEquals(thingExtentsFrom([observationWith('a', measured, T0), observationWith('b', estimated, T1)])?.basis, 'scene-volume')
  assertEquals(thingExtentsFrom([observationWith('a', measured, T0), observationWith('b', estimated, T1), observationWith('c', mine, T0)])?.basis, 'manual')
  // At equal rank the latest scan, then the more confident sighting.
  assertEquals(thingExtentsFrom([observationWith('a', ext(v(1, 1, 1)), T0), observationWith('b', ext(v(2, 1, 1)), T1)])?.size.x, 2)
  assertEquals(thingExtentsFrom([observationWith('a', ext(v(1, 1, 1)), T0, 0.9), observationWith('b', ext(v(2, 1, 1)), T0, 0.5)])?.size.x, 1)
  // A scan with no time is older than any that has one.
  assertEquals(thingExtentsFrom([observationWith('a', ext(v(1, 1, 1)), null), observationWith('b', ext(v(2, 1, 1)), T0)])?.size.x, 2)
})

test('the same sightings give the same extents in any order, and the answer is a copy (random sightings)', () => {
  const next = mulberry32(23)
  const bases: ObjectBoxBasis[] = ['bbox-at-distance', 'scene-volume', 'scene-mesh', 'manual']
  const times = [T0, T1, T2, null]
  for (let trial = 0; trial < 200; trial++) {
    const rows = Array.from({ length: 1 + Math.floor(next() * 6) }, (_, i) => observationWith(
      `o${i}`,
      next() < 0.8 ? ext(v(0.1 + 3 * next(), 0.1 + next(), 0.1 + 3 * next()), bases[Math.floor(next() * bases.length)]!) : undefined,
      times[Math.floor(next() * times.length)]!,
      next() < 0.2 ? null : Math.round(next() * 10) / 10,
    ))
    const picked = thingExtentsFrom(rows)
    const shuffled = [...rows].sort(() => next() - 0.5)
    assertEquals(thingExtentsFrom(shuffled), picked, `trial ${trial}`)
    const boxed = rows.filter((row) => row.extents)
    assertEquals(picked === undefined, boxed.length === 0)
    if (picked) {
      assertEquals(basisRank(picked.basis), Math.max(...boxed.map((row) => basisRank(row.extents!.basis))), 'the top rank always wins')
      for (const row of boxed) assert(picked !== row.extents, 'a copy, not the sighting\'s own')
    }
  }
})

test('a re-run over the same sightings keeps every Thing, and its extents', () => {
  const first: Seen[] = [{ label: 'sofa', at: v(2.0, 0.43, 1.0), size: SOFA }, { label: 'chair', at: v(0, 0.45, 0), size: CHAIR }]
  const second: Seen[] = [{ label: 'sofa', at: v(3.0, 0.43, 1.1), size: v(1.9, 0.85, 0.9) }, { label: 'chair', at: v(0.1, 0.45, 0), size: CHAIR }]
  const sightings = [...scanOf('scan-a', T0, first), ...scanOf('scan-b', T1, second)]
  const once = runThingCorrespondence(emptyWorld, sightings, T2)
  const again = runThingCorrespondence({ worldId: 'world-test', things: once.things, thingObservations: once.observations }, sightings, T2)
  assertEquals(again.things.map((t) => t.thingId).sort(), once.things.map((t) => t.thingId).sort())
  assertEquals(again.things.map((t) => t.extents), once.things.map((t) => t.extents))
  assertEquals(again.observations.length, once.observations.length)
  // And it round-trips as JSON, which is how a world is stored.
  assertEquals(JSON.parse(JSON.stringify(again.things)), JSON.parse(JSON.stringify(once.things)))
})

test('a Thing is as big as the sightings that are left of it', () => {
  const small = v(1.8, 0.85, 0.9)
  const first: Seen[] = [{ label: 'sofa', at: v(2.0, 0.43, 1.0), size: SOFA }]
  const second: Seen[] = [{ label: 'sofa', at: v(2.3, 0.43, 1.0), size: small }]
  const result = twoScans(first, second)
  assertEquals(result.things.length, 1)
  assertEquals(result.things[0]!.extents?.size, small)

  // The scan that gave the latest box goes: the Thing is as the other one saw it.
  const pruned = pruneThingsToScans(worldOf(result), new Set(['scan-a']), T2)
  assertEquals(pruned.things[0]!.extents?.size, SOFA)

  // Only a scan with no box is left: nothing says how big it is any more.
  const plain = twoScans(first, withoutBoxes(second))
  assertEquals(plain.things.length, 1)
  assertEquals(plain.things[0]!.extents?.size, SOFA, 'the one sighting that has a box')
  const bare = pruneThingsToScans(worldOf(plain), new Set(['scan-b']), T2)
  assertEquals(bare.things.length, 1)
  assertEquals('extents' in bare.things[0]!, false)
})

test('extents a person set are never replaced by a run or a prune, and a Thing a person made is left as it is', () => {
  const first: Seen[] = [{ label: 'sofa', at: v(2.0, 0.43, 1.0), size: SOFA }]
  const second: Seen[] = [{ label: 'sofa', at: v(2.3, 0.43, 1.0), size: v(1.8, 0.85, 0.9), basis: 'scene-volume' }]
  const sightings = [...scanOf('scan-a', T0, first), ...scanOf('scan-b', T1, second)]
  const made = runThingCorrespondence(emptyWorld, sightings, T2)
  const mine: ThingExtents = { size: v(2.4, 0.9, 1.0), rotation: yaw(15), basis: 'manual' }
  const edited = made.things.map((thing) => ({ ...thing, extents: mine }))

  const again = runThingCorrespondence({ worldId: 'world-test', things: edited, thingObservations: made.observations }, sightings, T2)
  assertEquals(again.things[0]!.extents, mine)
  const pruned = pruneThingsToScans({ things: edited, thingObservations: made.observations }, new Set(['scan-a']), T2)
  assertEquals(pruned.things[0]!.extents, mine)

  // A Thing a person made has no sighting: its extents, like its position, are its own.
  const placed: Thing = {
    thingId: 'thing-by-hand', worldId: 'world-test', canonicalLabel: 'table', representativeTargetId: 'by-hand', position: v(8, 0.4, 8),
    firstSeenScanId: 'scan-a', lastSeenScanId: 'scan-a', observationIds: [], createdAt: T0, updatedAt: T0, origin: 'user', extents: mine,
  }
  const kept = runThingCorrespondence({ worldId: 'world-test', things: [placed], thingObservations: [] }, sightings, T2)
  assertEquals(kept.things.find((t) => t.thingId === 'thing-by-hand'), placed)
})

test('a world and its detections with no boxes are read and matched as they always were: no extents anywhere, no migration', () => {
  const first: Seen[] = [{ label: 'sofa', at: v(2.0, 0.43, 1.0) }, { label: 'chair', at: v(0, 0.45, 0) }]
  const second: Seen[] = [{ label: 'sofa', at: v(2.2, 0.43, 1.0) }, { label: 'chair', at: v(0.1, 0.45, 0) }]
  const once = twoScans(first, second)
  assertEquals(once.things.length, 2)
  for (const thing of once.things) assertEquals('extents' in thing, false)
  for (const observation of once.observations) assertEquals('extents' in observation, false)
  // A stored world from before the field, run again with detections that still carry no box, comes back unchanged.
  const stored = JSON.parse(JSON.stringify({ things: once.things, thingObservations: once.observations })) as Pick<WorldProject, 'things' | 'thingObservations'>
  const sightings = [...scanOf('scan-a', T0, first), ...scanOf('scan-b', T1, second)]
  const rerun = runThingCorrespondence({ worldId: 'world-test', ...stored }, sightings, T2)
  assertEquals(rerun.things.map((t) => t.thingId).sort(), stored.things.map((t) => t.thingId).sort())
  for (const thing of rerun.things) assertEquals('extents' in thing, false)
  assertEquals(pruneThingsToScans(stored, new Set(['scan-a', 'scan-b']), T2).changed, false)
})

test('a world filed before the field takes boxes from the next scan that has them, and its old sightings stay as they were', () => {
  const first: Seen[] = [{ label: 'sofa', at: v(2.0, 0.43, 1.0) }]
  const old = twoScans(first, [])
  const later = scanOf('scan-c', T2, [{ label: 'sofa', at: v(2.1, 0.43, 1.0), size: SOFA }])
  const next = runThingCorrespondence({ worldId: 'world-test', things: old.things, thingObservations: old.observations }, later, T2)
  assertEquals(next.things.length, 1)
  assertEquals(next.things[0]!.thingId, old.things[0]!.thingId)
  assertEquals(next.things[0]!.extents?.size, SOFA)
  assertEquals(next.observations.filter((o) => 'extents' in o).length, 1)
})

// ── What the sidecar's box becomes ──────────────────────────────────────────────────────────────

test('a sidecar entry\'s obb reaches the matcher as extents, and one that is not a box does not', () => {
  const entries = readSidecarDetections([
    { label: 'sofa', worldPos: v(2, 0.43, 1), confidence: 0.9, obb: { center: v(2, 0.43, 1), rotation: yaw(0), size: SOFA, basis: 'scene-volume' } },
    { label: 'chair', worldPos: v(0, 0.45, 0), confidence: 0.8, obb: { center: v(0, 0.45, 0), rotation: yaw(0), size: v(0.5, 0, 0.5), basis: 'scene-volume' } },
    { label: 'lamp', worldPos: v(1, 1, 1), confidence: 0.7 },
  ])
  const likes = thingLikesForScan({ scanId: 'scan-a', sessionId: null, capturedAt: T0 }, entries.map((entry) => ({
    label: entry.label, confidence: entry.confidence, worldPos: entry.worldPos, ...(entry.obb ? { obb: entry.obb } : {}),
  })))
  assertEquals(likes[0]!.extents, { size: SOFA, rotation: yaw(0), basis: 'scene-volume' })
  assertEquals('extents' in likes[1]!, false, 'a box with a side of zero is not read (readObjectBox)')
  assertEquals('extents' in likes[2]!, false)
})

test('the stored job and the agent\'s pass both hand the matcher the sidecar\'s box', () => {
  const main = readFileSync(new URL('../../../server/main.ts', import.meta.url), 'utf8')
  const facts = readFileSync(new URL('../../../server/agent_mcp/place_facts.ts', import.meta.url), 'utf8')
  const body = (source: string, name: string): string => {
    const start = source.indexOf(`function ${name}(`)
    assert(start >= 0, `${name} is not in the source`)
    return source.slice(start, source.indexOf('\n}\n', start))
  }
  assert(body(main, 'detectionsFromMeta').includes('obb: detection.obb'), 'server/main.ts detectionsFromMeta')
  assert(body(facts, 'sightingsOf').includes('obb: d.obb'), 'server/agent_mcp/place_facts.ts sightingsOf')
})

// ── 5. The export ───────────────────────────────────────────────────────────────────────────────

test('the world export gives a Thing\'s extents to its node, and only a Thing that has them', async () => {
  const sofa: Thing = {
    thingId: 'thing-0000-aaaaaa', worldId: 'world-test', canonicalLabel: 'sofa', representativeTargetId: 'scan-a:sofa-1:lod', position: v(3, 0.43, 1.1),
    firstSeenScanId: 'scan-a', lastSeenScanId: 'scan-b', observationIds: [], createdAt: T0, updatedAt: T1, origin: 'matcher',
    extents: { size: v(1.9, 0.85, 0.9), rotation: yaw(20), basis: 'scene-volume' },
  }
  const lamp: Thing = {
    thingId: 'thing-0001-bbbbbb', worldId: 'world-test', canonicalLabel: 'lamp', representativeTargetId: 'scan-a:lamp-1:lod', position: v(0, 0.8, 0),
    firstSeenScanId: 'scan-a', lastSeenScanId: 'scan-a', observationIds: [], createdAt: T0, updatedAt: T0, origin: 'matcher',
  }
  const world: WorldProject = {
    worldId: 'world-test', name: 'Test Place', shareSlug: 'test-place', projectId: 'project-test',
    originGeoPose: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null },
    localFrame: { type: 'ENU_Y_UP', origin: { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null }, units: 'meters', axes: { x: 'east', y: 'up', z: 'north' } },
    scans: [], things: [sofa, lamp], thingObservations: [], members: [], jobs: [], editPatches: [], createdAt: T0, updatedAt: T1,
  }
  const exported = await composeWorldExport(world, new Map<string, Document>(), { exportedAt: T2 })
  assertEquals(exported.thingCount, 2)
  const doc = await new NodeIO().registerExtensions(ALL_EXTENSIONS).readBinary(exported.bytes)
  const nodes = doc.getRoot().listNodes()
  const sofaNode = nodes.find((node) => node.getName() === 'sofa-aaaaaa')!
  const lampNode = nodes.find((node) => node.getName() === 'lamp-bbbbbb')!
  assertEquals(sofaNode.getExtras()['extents'], sofa.extents)
  assertEquals(sofaNode.getTranslation(), [3, 0.43, 1.1])
  assertEquals('extents' in lampNode.getExtras(), false)
  assertNotEquals(sofaNode.getExtras()['thingId'], lampNode.getExtras()['thingId'])
})
