import { checkReviewPlan, type ReviewPlan } from '../../shared/floor-plan-review.ts'
import {
  parsePlan,
  type Plan,
  type Plans,
  type Point,
  type DialogueState,
  type Dialogue,
} from './guideChannel.ts'
import type { Visit } from './spatialVisits.ts'

export const PLAN_LIMIT = 2 * 1024 * 1024

// The saved plan is a minimal copy. A file cannot confer a frame ID or carry private scan metadata.
export function readScanPlan(text: string): Plan {
  const raw: ReviewPlan = JSON.parse(text)
  if (
    !Array.isArray(raw?.rooms) ||
    !Array.isArray(raw.walls) ||
    (raw.openings !== undefined && !Array.isArray(raw.openings))
  )
    throw Error('Invalid floor plan')
  checkReviewPlan(raw)
  const negative = (n: number) => (n === 0 ? 0 : -n)
  function segment({
    x1,
    y1,
    x2,
    y2,
  }: ReviewPlan['walls'][number] | NonNullable<ReviewPlan['openings']>[number]) {
    return [x1, negative(y1), x2, negative(y2)]
  }
  return parsePlan({
    // FloorPlanFile is (x, -z) in a Y-up scan. The Memory review plane uses (x, z).
    outlines: raw.rooms.map(({ polygon }) => polygon.map(([x, y]): Point => [x, negative(y)])),
    walls: raw.walls.map(segment),
    openings: (raw.openings ?? []).filter((opening) => opening.kind === 'door').map(segment),
  })
}

export function attachFrame(plan: Plan, visit: Visit, confirmed: boolean): Plan {
  const { outlines, walls, openings } = plan
  return parsePlan({ outlines, walls, openings, ...(confirmed && { frameId: visit.frameId }) }, visit)
}

function equalPlan(a: Plan, b: Plan) {
  const fields = (p: Plan) => [p.frameId, p.outlines, p.walls, p.openings]
  return JSON.stringify(fields(a)) === JSON.stringify(fields(b))
}

export function samePlans(a?: Plans, b?: Plans) {
  return !a || !b ? a === b : a.every((plan, i) => equalPlan(plan, b[i]))
}

// Read only the dependencies of changed drawings. Memory also performs its own checks at commit.
export async function replacementIssue(api: Dialogue, current: Plans, next: Plans) {
  if (samePlans(current, next)) return 'Choose a corrected file or change the alignment first.'
  if (!api.room) return 'Reopen with room access to check existing anchors before replacing plans.'
  for (const [i, record] of (['a', 'b'] as const).entries()) {
    if (equalPlan(current[i], next[i])) continue
    const name = 'record ' + record.toUpperCase()
    const { room } = await api.room({ action: 'room-read', record })
    if (room && !room.mesh) {
      return (
        'Keep the existing plan or detach anchors for ' +
        name +
        ' first. In Room, review the saved placement before choosing Clear saved room.'
      )
    }
    if (api.design && (await api.design({ action: 'design-read', record })).design) {
      return (
        'A saved layout uses ' +
        name +
        '. Keep the plan, or review the layout in What if and remove it before replacing the plan.'
      )
    }
  }
}

// An acknowledgement must reflect both ordered plans, even when the server reorders object keys.
export function savedPlans(receipt: DialogueState, version: number, expected: Plans) {
  return receipt.version === version + 1 && samePlans(receipt.plans, expected)
}
