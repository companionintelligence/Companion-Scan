import { auditDoors, replaySwing, type SweepBox } from '../../src/shared/door-swing.ts'
import type { Room, SpatialFrame } from './spatial_map.ts'
import { distance, edges, inside, pointSegmentDistance } from './spatial_geometry.ts'

export interface DoorTest {
  doorId: string
  hinge: 'start' | 'end'
  side: 'left' | 'right' | 'slide'
  travel: number
  at: { x: number; z: number }
  toleranceM: number
}

/** Only called after planSpace has validated scale, registration, obstacle coverage and room geometry. */
export function checkDoorProposal(
  f: SpatialFrame,
  room: Room,
  item: { widthM: number; lengthM: number; heightM: number },
  test: DoorTest,
) {
  const unknown = (note: string) => ({ outcome: 'unknown' as const, doorId: test.doorId, note })
  const d = f.boundaries.find((b) => b.id === test.doorId && b.scan === room.scan && b.kind === 'door')
  if (
    !d ||
    d.basis !== 'measured' ||
    d.height == null ||
    room.floorY === null ||
    f.units !== 'm' ||
    d.floorOffset == null ||
    Math.abs(d.floorOffset) > 0.05 ||
    !edges(room.polygon).some((edge) => d.edge.every((p) => pointSegmentDistance(p, edge) <= 0.1))
  )
    return unknown('Choose a measured door on this room with a known floor and height.')
  const width = distance(...d.edge)
  if (width < 0.1 || width > 6 || d.height < 0.1 || d.height > 6)
    return unknown('Check the opening dimensions.')
  const { x, z } = test.at
  if (!inside([x, z], room.polygon)) return unknown('Proposed centre is outside this room.')
  if (test.side === 'slide')
    return {
      outcome: 'no-swing' as const,
      doorId: d.id,
      note: 'No hinged swing. Pocket and track clearance are untested.',
    }
  const common = { kind: 'cabinet' as const, rotation: 0 as const, open: false, projection: 0 }
  const items: SweepBox[] = [
    { ...common, id: 'proposed', x, z, width: item.lengthM, depth: item.widthM, height: item.heightM },
  ]
  const ids = new Map<string, string>()
  for (const o of f.objects) {
    if (!o.box || o.box.bottom > room.floorY + d.height || o.box.top < room.floorY) continue
    const xx = o.box.polygon.map((p) => p[0]),
      zz = o.box.polygon.map((p) => p[1])
    const loX = Math.min(...xx),
      hiX = Math.max(...xx),
      loZ = Math.min(...zz),
      hiZ = Math.max(...zz)
    const id = 'obstacle-' + items.length
    ids.set(id, o.object.id)
    items.push({
      ...common,
      id,
      x: (loX + hiX) / 2,
      z: (loZ + hiZ) / 2,
      width: hiX - loX,
      depth: hiZ - loZ,
      height: o.box.top - o.box.bottom,
    })
  }
  const sweep = auditDoors(
    {
      name: 'Proposal',
      items,
      doors: [
        {
          opening: 0,
          width,
          height: d.height,
          source: 'plan',
          side: test.side,
          hinge: test.hinge,
          travel: test.travel,
        },
      ],
    },
    {
      outlines: [room.polygon],
      openings: [[...d.edge[0], ...d.edge[1]]],
      walls: f.boundaries
        .filter((b) => b.scan === room.scan && b.kind === 'wall')
        .map((b) => [...b.edge[0], ...b.edge[1]]),
    },
    test.toleranceM,
  ).swings[0]
  if (!sweep) return unknown('Review this door before estimating its swing.')
  const hit = replaySwing(sweep, test.travel)?.contact
  const base = {
    doorId: d.id,
    scan: room.scan,
    note: 'Hypothetical swing only. Conservative boxes can overstate contact. This does not check a route, handles or the proposed footprint against other obstacles.',
  }
  if (!hit) return { ...base, outcome: 'no-modeled-contact' as const }
  return {
    ...base,
    outcome: hit.uncertain ? ('remeasure' as const) : ('possible-contact' as const),
    angleDegrees: Math.round(hit.angle * 10) / 10,
    blocker:
      hit.itemId === 'proposed'
        ? ('proposed-item' as const)
        : hit.itemId
          ? ('observed-box' as const)
          : ('wall' as const),
    ...(hit.itemId && ids.has(hit.itemId) ? { objectId: ids.get(hit.itemId) } : {}),
  }
}
