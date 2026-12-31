import type { ScenePlane } from '../world/types.ts'

/** Plane counts describe the runtime's map, not how many walls form a closed room.
 * A head tilt is useful photo guidance but never contributes to these counts. */
export interface RoomCoverage {
  /** Absent while tracking or semantic labels are unavailable. */
  counts?: { floors: number, walls: number, ceilings: number }
  summary: string
  next: string
  photos: string
  /** Optional live prompt, separate from the map and from the saved verdict. */
  revisit?: string
}

interface CoverageInput {
  planes: readonly ScenePlane[] | undefined
  epoch: number
  tracking: boolean
  trackingOnly: boolean
  photosSent: number
  setupAvailable: boolean
  framingHint?: string
  revisit?: string
}

export function roomCoverage(input: CoverageInput): RoomCoverage {
  const photos = input.trackingOnly
    ? 'Preview only. Camera images unavailable.'
    : input.photosSent === 1 ? '1 photo sent for 3D.' : `${input.photosSent} photos sent for 3D.`
  if (!input.tracking) return {
    photos, summary: 'Waiting for tracking', next: 'Hold still until the room is back in view.',
  }
  const live = input.revisit && !input.trackingOnly ? { revisit:input.revisit } : {}
  if (!input.planes) return {
    ...live,
    photos, summary: 'Your path so far',
    next: input.trackingOnly ? 'Leave AR to import photos or video.' : 'Use the map to check your path. Walls can\'t be counted here.',
  }

  let floors = 0, walls = 0, ceilings = 0, openings = 0
  for (const p of input.planes) {
    if ((p.epoch ?? 0) !== input.epoch || !Number.isFinite(p.areaM2) || p.areaM2 <= 0 || p.outline.length < 3) continue
    if (p.orientation === 'horizontal') {
      if (p.semanticLabel === 'floor') floors++
      if (p.semanticLabel === 'ceiling') ceilings++
    } else if (p.orientation === 'vertical') {
      if (p.semanticLabel === 'wall') walls++
      if (p.semanticLabel === 'door' || p.semanticLabel === 'window') openings++
    }
  }
  const summary = `Planes · Floor ${floors} · Walls ${walls} · Ceiling ${ceilings}`
  const next = !floors && !walls && !ceilings && input.setupAvailable ? 'Choose Set up room to map the surfaces.'
    : !floors ? 'Missing floor. Look along the base of each wall.'
    : !ceilings ? 'Missing ceiling. Look up along the wall edges.'
    : !walls ? 'Missing walls. Follow the corners around the room.'
    : !input.trackingOnly && input.framingHint ? input.framingHint
    : `${openings} ${openings === 1 ? 'opening' : 'openings'} detected. Check every corner. A plane may cover only part of a surface.`
  return { ...live, counts: { floors, walls, ceilings }, summary, next, photos }
}
