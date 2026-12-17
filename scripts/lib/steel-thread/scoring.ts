/**
 * Scoring what the server built from a scan, with the room evaluation harness's own readers and definitions
 * (scripts/lib/eval-rooms, docs/testing/EVALUATION_ROOMS.md). Three things are scored against the synthetic truth:
 *
 *  - the server's reconstruction: the Things of the Place's world file, read by the harness's scan-world adapter;
 *  - the client's sightings: the uploaded sidecars, read by the harness's scan-sidecar adapter (the server's own reader);
 *  - the ceiling is the exact oriented truth. Each synthetic upload supplies the oriented
 *    box of each sighting. Current saved Things retain a representative box.
 *
 * Identity is counted from the server's own grouping (its thing observations), with the harness's definitions of a true
 * pair, a predicted pair and a correct pair (metrics.ts identityCounts). Nothing here calls the matcher itself.
 */
import { adaptPredictions } from '../eval-rooms/adapters.ts'
import type { PredictionSet, TruthRoom } from '../eval-rooms/format.ts'
import { distance3, type Box3, type SizedBox, type Vec3 } from '../eval-rooms/geometry.ts'
import { depicts } from '../eval-rooms/metrics.ts'

/** Exact independent reference. Never derive the control from what the server returned. */
export function thingCeiling(truth: TruthRoom): PredictionSet {
  const boxes: Box3[] = truth.boxes.map(({ id, label, center, size, yaw }) => ({
    id, label, center: [...center] as Vec3, size: [...size] as Vec3, yaw,
  }))
  return { roomId: truth.roomId, scanId: 'ceiling', pipeline: 'oriented ground truth', boxes, planes: [], points: {}, measurements: [], notes: [] }
}

/** The Place's world file as the harness reads it: one box per Thing. */
export function serverReconstruction(world: unknown, roomId: string): PredictionSet {
  return adaptPredictions(world, 'the Place world', { roomId, scanId: 'place' })
}

/** One uploaded sidecar as the harness reads it, with the server's reader for its detections. */
export function sidecarSightings(sidecar: unknown, roomId: string, scanId: string): PredictionSet {
  return adaptPredictions(sidecar, `the sidecar of ${scanId}`, { roomId, scanId })
}

/** The first distance the truth measured between two named points: the pair the synthetic calibration measures. */
export function calibrationPair(truth: TruthRoom): { a: string; b: string; distanceM: number } {
  const pair = truth.scale[0]
  if (!pair) throw new Error(`${truth.roomId}: the truth gives no distance to calibrate against`)
  return { a: pair.a, b: pair.b, distanceM: pair.distanceM }
}

/** The distance a scan gives between the two points of a calibration pair, metres. */
export function measuredSeparation(set: PredictionSet, pair: { a: string; b: string }): number {
  const a = set.points[pair.a]
  const b = set.points[pair.b]
  if (!a || !b) throw new Error(`${set.scanId}: the scan has no point ${a ? pair.b : pair.a}`)
  return distance3(a, b)
}

/** One observation the server's matcher filed: which Thing, which scan, and the sighting's target id (`<scanId>:<objectId>:lod`). */
export interface ServerObservation {
  thingId: string
  scanId: string
  targetId: string
}

/** A scan the server knows by its own id, with the sightings the client uploaded for it (their ids are the objectIds). */
export interface ServerScan {
  serverScanId: string
  sightings: PredictionSet
}

export interface IdentityTally {
  scans: number
  sightings: number
  /** Sightings that depict a truth object. */
  attributed: number
  truePairs: number
  predictedPairs: number
  correctPairs: number
  things: number
  precision: number | null
  recall: number | null
  f1: number | null
}

/** Pairs of items from different groups, given each item's group. */
function crossGroupPairs(groups: readonly string[]): number {
  const sizes = new Map<string, number>()
  for (const group of groups) sizes.set(group, (sizes.get(group) ?? 0) + 1)
  let squares = 0
  for (const size of sizes.values()) squares += size * size
  return (groups.length * groups.length - squares) / 2
}

function pairsWithinTruthObjects(members: ReadonlyArray<{ scanId: string; truthId: string | null }>): number {
  const byTruth = new Map<string, string[]>()
  for (const member of members) if (member.truthId !== null) byTruth.set(member.truthId, [...(byTruth.get(member.truthId) ?? []), member.scanId])
  let pairs = 0
  for (const scanIds of byTruth.values()) pairs += crossGroupPairs(scanIds)
  return pairs
}

const ratio = (numerator: number, denominator: number): number | null => (denominator > 0 ? numerator / denominator : null)

/**
 * Identity across the scans of a room, from the server's grouping. A sighting depicts the truth object its box overlaps most
 * at `identityIou` or more (metrics.ts depicts). A true pair is two sightings from different scans that depict one truth
 * object; a predicted pair is two from different scans the server filed under one Thing; a correct pair is both.
 */
export function identityFromServer(input: {
  truth: TruthRoom
  scans: ServerScan[]
  observations: ServerObservation[]
  identityIou: number
}): IdentityTally {
  const boxOf = new Map<string, SizedBox | Box3>()
  for (const scan of input.scans) for (const box of scan.sightings.boxes) boxOf.set(`${scan.serverScanId}\u0000${box.id}`, box)
  const sightings = input.observations.map((observation) => {
    const prefix = `${observation.scanId}:`
    const suffix = ':lod'
    const objectId = observation.targetId.startsWith(prefix) && observation.targetId.endsWith(suffix)
      ? observation.targetId.slice(prefix.length, observation.targetId.length - suffix.length)
      : null
    const box = objectId === null ? undefined : boxOf.get(`${observation.scanId}\u0000${objectId}`)
    const truthId = box ? depicts(input.truth.boxes, box, input.identityIou) : null
    return { thingId: observation.thingId, scanId: observation.scanId, truthId }
  })
  const members = new Map<string, Array<{ scanId: string; truthId: string | null }>>()
  for (const sighting of sightings) members.set(sighting.thingId, [...(members.get(sighting.thingId) ?? []), sighting])
  let predictedPairs = 0
  let correctPairs = 0
  for (const group of members.values()) {
    predictedPairs += crossGroupPairs(group.map((member) => member.scanId))
    correctPairs += pairsWithinTruthObjects(group)
  }
  const truePairs = pairsWithinTruthObjects(sightings)
  const precision = ratio(correctPairs, predictedPairs)
  const recall = ratio(correctPairs, truePairs)
  return {
    scans: input.scans.length,
    sightings: sightings.length,
    attributed: sightings.filter((sighting) => sighting.truthId !== null).length,
    truePairs,
    predictedPairs,
    correctPairs,
    things: members.size,
    precision,
    recall,
    f1: ratio(2 * correctPairs, predictedPairs + truePairs),
  }
}
