/** Operator-provided pins only. No paths, identity grants or photo access.
 * The account source must resolve both live sidecars under the same subject. */
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, sep } from 'node:path'
import { z } from 'zod'
import { isPrivateOnWindowsSync } from '../private_file.ts'
import { floorProjection, referenceSurfaces, reviewedPoint, reviewSchema } from './evidence_geometry.ts'
import { applyReviews, projectScan } from './scan_evidence.ts'

const digest = z.string().regex(/^[0-9a-f]{64}$/)
const pin = z.strictObject({
  scan: z.enum(['A', 'B']),
  metadataSha256: digest,
  planSha256: digest,
  ids: z.array(z.string().min(1).max(256)).min(1).max(100),
  review: reviewSchema,
})
const matchId = z.string().min(1).max(256)
const registry = z.strictObject({
  version: z.literal(1),
  scans: z.tuple([pin, pin]),
  matches: z
    .array(z.strictObject({ A: matchId, B: matchId }))
    .max(100)
    .optional(),
})
export type AccountReviews = z.infer<typeof registry>
type Pin = AccountReviews['scans'][number]

/** The registry contains camera tracks. Keep it outside both served data trees
 * and validate the handle we actually read, including when a parent is a symlink. */
export function loadAccountReviews(file: string | undefined, scansDir: string, sessionsDir: string) {
  if (!file) return
  try {
    if (!isAbsolute(file)) throw Error()
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.size > 2 * 1024 * 1024 ||
        (process.platform === 'win32'
          ? !isPrivateOnWindowsSync(file, fd)
          : stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0)
      )
        throw Error()
      const path = realpathSync.native(file)
      for (const root of [scansDir, sessionsDir]) {
        const rel = relative(realpathSync.native(root), path)
        if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)) throw Error()
      }
      const named = lstatSync(path)
      if (stat.dev !== named.dev || stat.ino !== named.ino) throw Error()
      const bytes = Buffer.alloc(stat.size + 1)
      if (readSync(fd, bytes) !== stat.size || fstatSync(fd).ctimeMs !== stat.ctimeMs) throw Error()
      return parseAccountReviews(JSON.parse(bytes.toString('utf8', 0, stat.size)))
    } finally {
      closeSync(fd)
    }
  } catch {
    throw Error('Invalid account review registry')
  }
}

export function parseAccountReviews(data: unknown): AccountReviews {
  try {
    const config = registry.parse(data)
    const [a, b] = config.scans
    const fixed = config.scans.find((p) => p.scan === p.review.reference)
    if (
      !fixed ||
      a.scan === b.scan ||
      a.metadataSha256 === b.metadataSha256 ||
      a.planSha256 === b.planSha256 ||
      Object.keys(fixed.review.transforms).length
    )
      throw Error()
    referenceSurfaces(fixed.review)
    for (const { ids, scan, review } of config.scans) {
      const assigned = review.groups.flatMap((g) => g.objectIds)
      const same = scan === fixed.scan
      if (
        review.reference !== fixed.scan ||
        review.referenceEpoch !== fixed.review.referenceEpoch ||
        (!same && review.surfaces?.length) ||
        new Set(ids).size !== ids.length ||
        assigned.length !== ids.length ||
        new Set(assigned).size !== ids.length ||
        !assigned.every((id) => ids.includes(id))
      )
        throw Error()
      // Validate baseline, single-epoch observations and withheld projections
      // at startup too. Do not propagate schema issues that may contain private data.
      for (const group of review.groups) {
        const { u, v, up } = reviewedPoint(group, review, same)
        if (![u, v, up].every((n) => Math.abs(n) <= 10000)) throw Error()
      }
    }
    // Names alone cannot identify an object across visits. Only an explicit
    // operator match between two unique groups permits a distance comparison.
    const used = new Set<object>()
    for (const match of config.matches ?? []) {
      const left = a.review.groups.find((g) => g.objectIds.includes(match[a.scan]))
      const right = b.review.groups.find((g) => g.objectIds.includes(match[b.scan]))
      if (!left || !right || used.has(left) || used.has(right) || left.landmark !== right.landmark) throw Error()
      used.add(left)
      used.add(right)
    }
    return config
  } catch {
    throw Error('Invalid account review registry')
  }
}

export interface PinnedWalk {
  alias: string
  pin: Pin
  metadata: Record<string, unknown>
  plan: Record<string, unknown>
  tags: Map<string, { id: string; label: string; confidence?: number }>
}

/** Never return registry keys, original tag IDs, the transforms or camera tracks.
 * Reuse the offline geometry checks. Raw account objects keep their own frame. */
export function projectAccountReviews(source: PinnedWalk, peer: PinnedWalk, matches: AccountReviews['matches'] = []) {
  if (source.alias === peer.alias || source.pin.scan === peer.pin.scan) return
  const pair = [source, peer]
  // A review is usable only when both sides still resolve within the public
  // detection limit. Otherwise list_scans and the other walk would disagree.
  if (pair.some(({ pin, tags }) => pin.ids.some((id) => !tags.has(id)))) return
  const reference = pair.find((candidate) => candidate.pin.scan === source.pin.review.reference)
  if (!reference) return
  const [walk, other] = applyReviews(
    pair.map(({ pin, metadata, plan }) => ({
      walk: projectScan(pin.scan, metadata, plan, pin.ids, []),
      ids: pin.ids,
      review: pin.review,
      metadata,
      plan,
    })),
  )
  if (!walk || !other || walk.reference !== other.reference) return
  const landmarks = walk.objects.map((point, index) => {
    const group = source.pin.review.groups[index]!
    const sourceTags = group.objectIds.map((key) => {
      const tag = source.tags.get(key)
      if (!tag || tag.label !== point.label) throw Error('Unavailable reviewed tag')
      return { id: tag.id, confidence: tag.confidence }
    })
    const match = matches.find((row) => group.objectIds.includes(row[source.pin.scan]))
    const peerIndex = match ? peer.pin.review.groups.findIndex((g) => g.objectIds.includes(match[peer.pin.scan])) : -1
    const counterpart = other.objects[peerIndex]
    const precise = (n: number) => Number(n.toFixed(6))
    let comparison
    if (
      counterpart &&
      point.up != null &&
      counterpart.up != null &&
      point.label === counterpart.label &&
      point.landmark === counterpart.landmark
    ) {
      const planar = Math.hypot(point.u - counterpart.u, point.v - counterpart.v)
      const vertical = Math.abs(point.up - counterpart.up)
      comparison = {
        scan: peer.alias,
        planarDistanceM: precise(planar),
        verticalDifferenceM: precise(vertical),
        spatialDistanceM: precise(Math.hypot(planar, vertical)),
      }
    }
    const patch = floorProjection(point.u, point.v, walk.outlines)
    return {
      label: point.label,
      landmark: group.landmark,
      sourceTags,
      u: point.u,
      v: point.v,
      up: point.up,
      aboveFloorM: point.aboveFloorM,
      observations: point.observations,
      insideMappedFloor: patch?.inside ?? null,
      floorPatchOffsetM: patch?.edgeOffsetM,
      nearbySurfaces: point.nearbySurfaces,
      comparison,
    }
  })
  return { frame: reference.alias, landmarks }
}
