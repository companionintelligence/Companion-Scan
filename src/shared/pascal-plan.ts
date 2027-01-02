import { checkReviewPlan, reviewPlan, type PlanEdit, type ReviewPlan } from './floor-plan-review.ts'

export interface OpeningAdjustment { opening: number; wall: number; kind: 'project' | 'sill'; mm: number }

/** Align only a parallel panel on its assigned host, or trim a small door sill.
 * These are export suggestions. Never select another wall or alter the scan. */
export function preparePascalPlan(plan: ReviewPlan, fit: boolean) {
  checkReviewPlan(plan)
  const draft = structuredClone(plan)
  const adjustments: OpeningAdjustment[] = []
  for (const [i, o] of (draft.openings ?? []).entries()) {
    if (!('wallIndex' in o) || o.wallIndex === undefined || !Number.isInteger(o.wallIndex) ||
        (o.kind !== 'door' && o.kind !== 'window')) continue
    const w = draft.walls[o.wallIndex]
    if (!w) continue
    const base = w.bottomZ ?? draft.floorZ, top = w.topZ ?? draft.ceilingZ
    if (base == null || top == null || ![base,top,o.bottomZ,o.topZ].every(Number.isFinite) ||
        o.topZ > top || o.topZ - Math.max(base, o.bottomZ) < .01) continue
    const sill = base - o.bottomZ
    if (sill > 0 && (o.kind !== 'door' || sill > .030001)) continue
    const len = Math.hypot(w.x2-w.x1, w.y2-w.y1)
    const dx = (w.x2-w.x1)/len, dy = (w.y2-w.y1)/len
    const along = (x: number,y: number) => (x-w.x1)*dx + (y-w.y1)*dy
    const cross = (x: number,y: number) => (x-w.x1)*dy - (y-w.y1)*dx
    const a = along(o.x1,o.y1), b = along(o.x2,o.y2)
    const c = cross(o.x1,o.y1), d = cross(o.x2,o.y2)
    const dist = Math.max(Math.abs(c),Math.abs(d))
    if (Math.min(a,b) < 0 || Math.max(a,b) > len || Math.abs(c-d) > .005 ||
        Math.abs(Math.abs(a-b) - o.widthM) > .005 || dist > .150001) continue
    // Inside the existing 12 cm IFC tolerance the exporter already projects the panel.
    if (dist > .12) {
      adjustments.push({ opening: i+1, wall: o.wallIndex+1, kind:'project', mm:Math.round(dist*1000) })
      if (fit) {
        o.x1 = w.x1 + a*dx; o.y1 = w.y1 + a*dy
        o.x2 = w.x1 + b*dx; o.y2 = w.y1 + b*dy
      }
    }
    if (sill > 0) {
      adjustments.push({ opening: i+1, wall: o.wallIndex+1, kind:'sill', mm:Math.round(sill*1000) })
      if (fit) o.bottomZ = base
    }
  }
  return { draft, adjustments }
}

/** Portable edit history. Loading a file never imports replacement source geometry. */
export function readPlanRevision(input: unknown, revision: string, source: ReviewPlan) {
  const v = input as { format?: string; name?: string; revision?: string; edits?: PlanEdit[] }
  if (v?.format !== 'companion-plan-revision-v1' || !/^[a-f0-9]{64}$/.test(revision) ||
      v.revision !== revision || typeof v.name !== 'string' || !v.name.trim() || v.name.length > 64 ||
      !Array.isArray(v.edits)) throw Error('Choose a revision saved from this exact plan.')
  // Never forward unknown file fields (e.g. annotations) with an export request.
  const edits: PlanEdit[] = v.edits.map(e => {
    switch (e.kind) {
      case 'opening': return { kind:e.kind, index:e.index, wall:e.wall, offset:e.offset, ...(e.width === undefined ? {} : {width:e.width}) }
      case 'insert': return { kind:e.kind, feature:e.feature, wall:e.wall, offset:e.offset, width:e.width }
      case 'remove': return { kind:e.kind, index:e.index }
      case 'wall': return { kind:e.kind, wall:e.wall, length:e.length, shift:e.shift }
      case 'corner': return { kind:e.kind, room:e.room, vertex:e.vertex, x:e.x, y:e.y }
      case 'height': return { kind:e.kind, wall:e.wall, height:e.height }
      default: throw Error('Unknown change in plan revision.')
    }
  })
  const plan = reviewPlan(source, edits)
  return { plan, name: v.name.trim(), edits }
}
