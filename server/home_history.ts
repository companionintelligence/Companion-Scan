/** Explicit approvals in a private Place. Rebuild every displayed fact from
 * current sources under the world lock. No media or Memory delivery here. */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { roomReviewRequest, type RoomVisit, type VisitSelection } from './room_replay.ts'
import type { WorldProject } from '../src/world/types.ts'

const id = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const selection = roomReviewRequest.pick({ earlierScan: true, laterScan: true, revision: true })
export const homeRequest = z.discriminatedUnion('action', [
  selection.extend({ action: z.literal('review') }).strict(),
  selection.extend({ action: z.literal('link'), approval: digest }).strict(),
  z
    .object({
      action: z.literal('list'),
      scans: z.array(z.string().min(1).max(256)).min(2).max(256),
      offset: z.number().int().min(0).max(128).default(0),
    })
    .strict(),
  z.object({ action: z.literal('unlink'), approval: digest }).strict(),
])

type Review = { earlier: RoomVisit; later: RoomVisit; homeRevision: string; check(): Promise<void> }
type Stored = NonNullable<WorldProject['homeLinks']>[number]

function summary(scope: string, review: Review) {
  const { earlier: a, later: b } = review
  const roomKey = id([scope, a.areaId, a.frame, a.simulated])
  const labels = new Map(a.objects.map((o) => [o.thingId, o.label]))
  const repeated = b.objects.flatMap((o) =>
    labels.get(o.thingId) === o.label ? [{ key: id([roomKey, o.thingId]), label: o.label }] : [],
  )
  return { roomKey, room: a.room, simulated: a.simulated, earlier: a.capturedAt, later: b.capturedAt, repeated }
}

function timeline(links: (Stored & { info: ReturnType<typeof summary> })[]) {
  // Only an explicitly linked common visit can join two pairs. Equal room
  // names or equal object labels never connect otherwise unrelated walks.
  const groups: (typeof links)[] = []
  for (const l of links) {
    const matches = groups.filter((group) =>
      group.some(
        (p) =>
          p.info.roomKey === l.info.roomKey &&
          [p.earlierScan, p.laterScan].some((v) => v === l.earlierScan || v === l.laterScan),
      ),
    )
    for (const g of matches) groups.splice(groups.indexOf(g), 1)
    groups.push([l, ...matches.flat()])
  }
  return groups.map((group) => {
    const { room, roomKey, simulated } = group[0].info
    const scans = new Set<string>()
    const things = new Map<string, { label: string; scans: Set<string> }>()
    const pairs = group
      .map(({ info, approval, earlierScan, laterScan, revision }) => {
        scans.add(earlierScan)
        scans.add(laterScan)
        for (const { key, label } of info.repeated) {
          const thing = things.get(key) ?? { label, scans: new Set<string>() }
          thing.scans.add(earlierScan)
          thing.scans.add(laterScan)
          things.set(key, thing)
        }
        return {
          approval,
          earlierScan,
          laterScan,
          revision,
          earlier: info.earlier,
          later: info.later,
          shared: info.repeated.length,
        }
      })
      .sort((a, b) => a.later.localeCompare(b.later))
    const recurring = [...things]
      .map(([key, t]) => ({ key, label: t.label, visits: t.scans.size }))
      .sort((a, b) => b.visits - a.visits || a.label.localeCompare(b.label))
      .slice(0, 6)
    return { roomKey, room, simulated, visits: scans.size, recurring, pairs }
  })
}

/** Caller owns both scan records. An editor token alone grants no access.
 * Only the enclosing world writer can commit a result. */
export async function homeHistory(
  world: WorldProject,
  subject: string,
  query: z.infer<typeof homeRequest>,
  inspect: (selection: VisitSelection) => Promise<Review | null>,
) {
  const scope = id(['scan-home-v1', subject, world.worldId, world.projectId])
  const links = world.homeLinks ?? []
  const mine = links.filter((l) => l.scope === scope)
  const approval = (r: Review, s: VisitSelection) =>
    id([scope, s.earlierScan, s.laterScan, s.revision, r.homeRevision])
  if (query.action === 'unlink') {
    const entry = mine.find((l) => l.approval === query.approval)
    if (!entry) return null
    world.homeLinks = links.filter((l) => l !== entry)
    return { write: true, data: { unlinked: true } }
  }
  if (query.action === 'list') {
    const visible = new Set(query.scans)
    const allowed = mine.filter((l) => visible.has(l.earlierScan) && visible.has(l.laterScan))
    const rows = allowed.slice(query.offset, query.offset + 12)
    const fresh: (Stored & { info: ReturnType<typeof summary> })[] = []
    const stale: string[] = []
    const checks: Review[] = []
    for (const link of rows) {
      const r = await inspect(link)
      if (!r || approval(r, link) !== link.approval) {
        stale.push(link.approval)
        continue
      }
      fresh.push({ ...link, info: summary(scope, r) })
      checks.push(r)
    }
    for (const item of checks) await item.check()
    const offset = query.offset + rows.length
    return {
      write: false,
      data: { groups: timeline(fresh), stale, nextOffset: offset < allowed.length ? offset : null },
    }
  }
  const r = await inspect(query)
  if (!r) return null
  const current = approval(r, query)
  const info = summary(scope, r)
  if (!info.repeated.length) return null
  await r.check()
  const prior = mine.find((l) => l.earlierScan === query.earlierScan && l.laterScan === query.laterScan)
  if (query.action === 'review') {
    return {
      write: false,
      data: {
        approval: current,
        room: info.room,
        earlier: info.earlier,
        later: info.later,
        simulated: info.simulated,
        shared: info.repeated.length,
        linked: prior?.approval === current,
      },
    }
  }
  if (query.approval !== current || (!prior && (mine.length >= 128 || links.length >= 1024))) return null
  if (prior?.approval === current) return { write: false, data: { linked: true } }
  world.homeLinks = [
    ...links.filter((l) => l !== prior),
    {
      scope,
      approval: current,
      earlierScan: query.earlierScan,
      laterScan: query.laterScan,
      revision: query.revision,
    },
  ]
  return { write: true, data: { linked: true } }
}
