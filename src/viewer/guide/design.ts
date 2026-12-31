export type DesignItem = {
  id: string
  kind: 'dishwasher' | 'fridge' | 'oven' | 'cabinet' | 'island' | 'table' | 'chair' | 'counter'
  x: number
  z: number
  width: number
  depth: number
  height: number
  rotation: 0 | 90 | 180 | 270
  projection: number
  open: boolean
}
export type Layout = { name: string; items: DesignItem[] }
export type Registration = { marks: [Point, Point, Point]; position: Point | null }
export type Design = {
  registration?: Registration | null
  layouts: Layout[]
  selected: number
  decision: 'draft' | 'preferred'
  note: string
  aisle: number | null
  tolerance: number
}
export type DesignRequest =
  | { action: 'design-read'; record: 'a' | 'b' }
  | { action: 'design-save'; scope: string; record: 'a' | 'b'; version: number; design: Design | null }
export type DesignState = {
  scope: string
  version: number
  design: Design | null
  history: { version: number; name: string; decision: 'draft' | 'preferred'; note: string }[]
}

import type { Plan, Point } from './guideChannel.ts'
import type { Guide } from './guideDialogue.ts'
import { insideFloor, validPoint } from './roomStorage.ts'
import { validGuideMarks } from '../guide-ar-room.ts'
import { footprint } from './designFootprint.ts'
export { footprint } from './designFootprint.ts'

export type DesignAPI = (request: DesignRequest) => Promise<DesignState>
export const defaults = {
  dishwasher: [0.6, 0.6, 0.85, 0.6],
  fridge: [0.75, 0.75, 1.9, 0.75],
  oven: [0.6, 0.6, 0.9, 0.5],
  cabinet: [0.6, 0.6, 0.9, 0.5],
  island: [1.5, 0.9, 0.9, 0],
  table: [1.2, 0.8, 0.75, 0],
  chair: [0.45, 0.5, 0.9, 0],
  counter: [1.2, 0.6, 0.9, 0],
}
export function newItem(kind: DesignItem['kind'], [x, z]: Point): DesignItem {
  const [width, depth, height, projection] = defaults[kind]
  return { id: crypto.randomUUID(), kind, x, z, width, depth, height, projection, rotation: 0, open: false }
}
export function newDesign(): Design {
  return {
    layouts: [{ name: 'Option 1', items: [] }],
    selected: 0,
    decision: 'draft',
    note: '',
    aisle: null,
    tolerance: 0,
  }
}

function requireValid(value: unknown): asserts value {
  if (!value) throw Error('Invalid private design')
}
function exact(obj: unknown, keys: string): asserts obj is Record<string, unknown> {
  requireValid(
    obj && typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj).sort().join(' ') === keys,
  )
}
const uuid = (x: unknown) =>
  typeof x === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(x)
const number = (x: unknown, min: number, max: number) => typeof x === 'number' && x >= min && x <= max
const version = (x: unknown) => number(x, 0, 2147483647) && Number.isInteger(x)
const text = (v: unknown, max: number) =>
  typeof v === 'string' && v === v.trim() && v.length <= max && !/[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(v)
const decision = (v: unknown) => v === 'preferred' || v === 'draft'
function list(x: unknown, max: number): asserts x is unknown[] {
  requireValid(Array.isArray(x) && x.length <= max && Object.keys(x).length === x.length)
}
export function validateDraft(d: unknown): asserts d is Design {
  const registered = d && typeof d === 'object' && Object.hasOwn(d, 'registration')
  exact(
    d,
    registered
      ? 'aisle decision layouts note registration selected tolerance'
      : 'aisle decision layouts note selected tolerance',
  )
  if (registered && d.registration !== null) {
    exact(d.registration, 'marks position')
    const { marks, position } = d.registration
    list(marks, 3)
    requireValid(marks.length === 3 && marks.every(validPoint) && validGuideMarks(marks))
    requireValid(position === null || validPoint(position))
  }
  list(d.layouts, 3)
  requireValid(
    version(d.selected) && Number(d.selected) < d.layouts.length && decision(d.decision) && text(d.note, 300),
  )
  requireValid((d.aisle === null || number(d.aisle, 0.05, 10)) && number(d.tolerance, 0, 1))
  for (const layout of d.layouts) {
    exact(layout, 'items name')
    requireValid(layout.name && text(layout.name, 48))
    list(layout.items, 24)
    const ids = new Set()
    for (const item of layout.items) {
      exact(item, 'depth height id kind open projection rotation width x z')
      requireValid(
        uuid(item.id) &&
          !ids.has(String(item.id).toLowerCase()) &&
          typeof item.kind === 'string' &&
          Object.hasOwn(defaults, item.kind),
      )
      ids.add(String(item.id).toLowerCase())
      requireValid(
        number(item.x, -500, 500) &&
          number(item.z, -500, 500) &&
          [item.width, item.depth, item.height].every((n) => number(n, 0.05, 6)),
      )
      requireValid(
        typeof item.rotation === 'number' &&
          [0, 90, 180, 270].includes(item.rotation) &&
          number(item.projection, 0, 3) &&
          typeof item.open === 'boolean' &&
          (!item.open || Number(item.projection) > 0),
      )
    }
  }
}
export function readDesign(state: unknown): DesignState {
  exact(state, 'design history scope version')
  requireValid(uuid(state.scope) && version(state.version))
  const { design: d, history } = state
  list(history, 12)
  for (const h of history) {
    exact(h, 'decision name note version')
    requireValid(
      version(h.version) && h.name && text(h.name, 48) && text(h.note, 300) && decision(h.decision),
    )
  }
  requireValid(
    history.every(
      (h, i) =>
        (h as { version: number }).version === Number(state.version) - history.length + i + 1 &&
        Number(state.version) >= history.length,
    ),
  )
  if (d === null) requireValid(!history.length)
  if (d !== null) validateDraft(d)
  const parsed = state as DesignState
  if (parsed.design) {
    const last = parsed.history.at(-1)
    requireValid(
      last &&
        last.name === parsed.design.layouts[parsed.design.selected].name &&
        last.note === parsed.design.note &&
        last.decision === parsed.design.decision,
    )
  }
  return parsed
}

type Rect = ReturnType<typeof footprint>
const eps = 1e-7
// Clip a segment to the rectangle's strict interior, including a wall wholly inside.
function crosses(r: Rect, [x, z]: Point, [a, b]: Point) {
  let start = 0,
    end = 1
  for (const [p, q, lo, hi] of [
    [x, a, r.left, r.right],
    [z, b, r.top, r.bottom],
  ]) {
    if (p === q) {
      if (p <= lo + eps || p >= hi - eps) return false
      continue
    }
    const u = (lo + eps - p) / (q - p),
      v = (hi - eps - p) / (q - p)
    start = Math.max(start, Math.min(u, v))
    end = Math.min(end, Math.max(u, v))
  }
  return start < end
}
function contained(r: Rect, plan: Plan) {
  const corners: Point[] = [
    [r.left, r.top],
    [r.right, r.top],
    [r.left, r.bottom],
    [r.right, r.bottom],
  ]
  return plan.outlines.some(
    (path) =>
      corners.every((p) => insideFloor(null, { ...plan, outlines: [path] }, p)) &&
      !path.some((p, i) => crosses(r, p, path[(i + 1) % path.length])),
  )
}
// Nearest facing obstruction in the editable option, independently of the
// user-supplied aisle. Never infer clearance from an absence of draft boxes.
function nearestFront(item: DesignItem, items: DesignItem[]) {
  const r = footprint(item)
  let best = Infinity
  for (const other of items) {
    if (other.id === item.id) continue
    const s = footprint(other)
    const horizontal = item.rotation === 90 || item.rotation === 270
    const side = horizontal
      ? Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top)
      : Math.min(r.right, s.right) - Math.max(r.left, s.left)
    if (side <= eps) continue
    const far =
      item.rotation === 90
        ? s.right - r.right
        : item.rotation === 270
          ? r.left - s.left
          : item.rotation === 180
            ? r.top - s.top
            : s.bottom - r.bottom
    if (far <= eps) continue
    const gap =
      item.rotation === 90
        ? s.left - r.right
        : item.rotation === 270
          ? r.left - s.right
          : item.rotation === 180
            ? r.top - s.bottom
            : s.top - r.bottom
    best = Math.min(best, Math.max(0, gap))
  }
  return Number.isFinite(best) ? best : null
}
const cm = (m: number) => Math.round(m * 1000) / 10
export function auditLayout(design: Design, plan: Plan, index = design.selected) {
  const items = design.layouts[index].items
  const bounds = items.map(footprint)
  const conflicts = new Set<string>()
  const warnings = new Set<string>()
  const flag = (i: number, reason: string) => {
    conflicts.add(items[i].id)
    warnings.add(items[i].kind + ' ' + (i + 1) + ' ' + reason)
  }
  bounds.forEach((r, i) => {
    if (!contained(r, plan)) flag(i, 'extends outside the outline')
    if (plan.walls.some(([x, z, a, b]) => crosses(r, [x, z], [a, b]))) flag(i, 'crosses a wall')
    if (
      plan.openings.some(([x, z, a, b]) =>
        crosses(
          { left: r.left - 0.001, right: r.right + 0.001, top: r.top - 0.001, bottom: r.bottom + 0.001 },
          [x, z],
          [a, b],
        ),
      )
    )
      flag(i, 'touches an opening')
    for (let j = 0; j < i; j++) {
      const s = bounds[j]
      if (
        Math.min(r.right, s.right) - Math.max(r.left, s.left) > eps &&
        Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top) > eps
      ) {
        conflicts.add(items[j].id)
        flag(i, 'overlaps ' + items[j].kind + ' ' + (j + 1))
      }
    }
  })
  // Only a single door can be subtracted from one supplied cross-section.
  // Two open appliances may be opposite each other or at different positions.
  const doors = items.filter((i) => i.open)
  let gap: string | null = null
  if (design.aisle !== null && doors.length <= 1 && items.length) {
    const remaining = design.aisle - (doors[0]?.projection ?? 0)
    const lower = cm(remaining - design.tolerance),
      upper = cm(remaining + design.tolerance)
    gap = (lower === upper ? String(lower) : lower + '–' + upper) + ' cm'
    if (lower <= 0) warnings.add('The stated aisle may be fully blocked')
  }
  const reference =
    doors.length === 1
      ? doors[0]
      : items.filter((i) => i.projection > 0).length === 1
        ? items.find((i) => i.projection > 0)
        : undefined
  const space = reference ? nearestFront(reference, items) : null
  if (
    space !== null &&
    design.aisle !== null &&
    space + eps < design.aisle - (doors[0]?.projection ?? 0) - design.tolerance
  )
    warnings.add('A draft item leaves less room than the stated aisle')
  return {
    conflicts: [...conflicts],
    warnings: [...warnings],
    gap,
    front: space === null ? null : cm(space) + ' cm',
  }
}

export function tally(count: number, noun: 'item' | 'warning') {
  return count + ' ' + noun + (count === 1 ? '' : 's')
}

export function designReply(d: Design, plan: Plan, guide: Guide, question: string) {
  let layout = d.layouts[d.selected]
  const requested = layout.items.filter(
    (item) => item.projection && question.toLowerCase().includes(item.kind),
  )
  const target = requested.length === 1 ? requested[0] : undefined
  let simulated = ''
  if (target && /\b(open|opened|close|closed|shut)\b/i.test(question)) {
    const open = !/\b(close|closed|shut)\b/i.test(question)
    if (target.open !== open) {
      d = structuredClone(d)
      layout = d.layouts[d.selected]
      layout.items.find((item) => item.id === target.id)!.open = open
      simulated = 'If the ' + target.kind + ' were ' + (open ? 'open' : 'closed') + ', '
    }
  }
  const report = auditLayout(d, plan)
  const first = 'Proposal ' + layout.name + ' · '
  const doors = layout.items.filter((i) => i.open)
  const gap = report.gap
    ? 'The stated aisle leaves ' +
      report.gap +
      (doors.length ? ' with the ' + doors[0].kind + ' open.' : ' with panels closed.')
    : doors.length > 1
      ? 'Check each open panel separately and measure between opposing doors.'
      : 'Measure the finished aisle and enter the open projection to estimate the gap.'
  const itemGap = report.front ? ' The nearest proposed item in front is ' + report.front + ' away.' : ''
  const issue = report.warnings[0]
  const checks = issue
    ? 'Check this first. ' + issue + '.'
    : 'The outline is partial. Verify obstacles and doorways on site.'
  if (/\b(moved|installed|bought|purchased|actually changed)\b/i.test(question))
    return (
      first +
      'This is a design choice. It cannot establish what moved or was installed. Use Reviewed points for observed changes.'
    )
  if (/\b(price|cost|budget|buy)\b/i.test(question))
    return (
      first +
      'There are no verified prices or purchases in this design. Check the exact model and dimensions before comparing offers.'
    )
  if (/\b(decide|decided|prefer|preferred|chose|chosen|note|decision)\b/i.test(question))
    return (
      first +
      (d.decision === 'preferred' ? 'You marked this option preferred.' : 'This option is a draft.') +
      (d.note ? ' Your note says “' + d.note + '”.' : ' No decision note yet.')
    )
  if (
    /\b(anchors?|anchoring|anchored|align|alignment|recenter|floor (marks?|points?)|place (?:this|it|my layout))\b/i.test(
      question,
    )
  ) {
    if (!d.registration)
      return (
        first +
        'Open this visit with both design and room access. Select Set floor points, pick three fixed features on the plan, then save your design.'
      )
    return (
      first +
      (guide === 'june'
        ? 'Check the same floor features in the numbered order. If anything shifts, restart the points before comparing layouts.'
        : guide === 'iris'
          ? 'The floor points belong to this visit. All its options share them. Check the layout against the actual room each time you open it.'
          : 'Check the three numbered points in your kitchen. A returning headset can use two checks if its local anchor agrees. This is a proposed layout.')
    )
  }
  if (/\b(where|how far)\b/i.test(question) && !simulated) {
    const mentioned = layout.items.filter((item) => question.toLowerCase().includes(item.kind))
    if (mentioned.length > 1)
      return first + 'There is more than one of those items. Select one in the plan to see its position.'
    if (mentioned.length === 1) {
      const item = mentioned[0]
      if (!d.registration)
        return (
          first +
          'The ' +
          item.kind +
          ' is positioned on this plan. Set floor points before comparing it with the real room.'
        )
      const distances = d.registration.marks.map(([x, z]) =>
        Math.round(100 * Math.hypot(x - item.x, z - item.z)),
      )
      return (
        first +
        'The proposed ' +
        item.kind +
        ' center is ' +
        distances[0] +
        ' cm from point 1 and ' +
        distances[1] +
        ' cm from point 2 on the plan. Verify the position in the room.'
      )
    }
  }
  const alternatives = d.layouts
    .map((l, i) => {
      const a = auditLayout(d, plan, i)
      return (
        l.name +
        ' has ' +
        tally(l.items.length, 'item') +
        ', ' +
        tally(a.warnings.length, 'warning') +
        (a.gap ? ', gap ' + a.gap : '')
      )
    })
    .join('. ')
  if (/\b(compare|alternatives?|options?|layouts?)\b/i.test(question) && d.layouts.length > 1)
    return first + alternatives + '. These are draft estimates. Check dimensions and the actual path.'
  const next =
    guide === 'oscar'
      ? 'The gap alone cannot confirm a route through the doorway.'
      : guide === 'june'
        ? 'Duplicate the layout and move one item to compare clearances.'
        : d.decision === 'preferred'
          ? 'You marked this option preferred. Verify the actual model before ordering.'
          : 'Save a decision note when you choose an option.'
  return (
    first +
    (simulated ? simulated + gap[0].toLowerCase() + gap.slice(1) : gap) +
    itemGap +
    ' ' +
    checks +
    ' ' +
    next
  )
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  )
}
export function designStore(api: DesignAPI, current: () => boolean, changed: () => void) {
  let epoch = 0,
    record: 'a' | 'b' = 'a',
    state: DesignState | undefined,
    draft: Design | undefined
  let busy = false,
    dirty = false,
    conflict = false,
    message = ''
  function reset() {
    epoch++
    state = undefined
    draft = undefined
    busy = dirty = conflict = false
    message = ''
  }
  async function load(next: 'a' | 'b') {
    reset()
    const ticket = epoch
    record = next
    busy = true
    message = 'Opening designs…'
    changed()
    try {
      const response = await api({ action: 'design-read', record })
      if (ticket !== epoch || !current()) return
      state = response
      draft = response.design ?? newDesign()
      message = response.design ? 'Saved in Memory · v' + response.version : 'New draft · only in this tab'
    } catch {
      if (ticket === epoch) message = 'Design unavailable. Check the plan and Memory permission, then reload.'
    } finally {
      if (ticket === epoch && current()) {
        busy = false
        changed()
      }
    }
  }
  function edit(value: Design) {
    if (!state || busy || !current()) return
    draft = value
    dirty = true
    if (!conflict) message = 'Unsaved changes · save before leaving'
    changed()
  }
  // A room-granted editor clears its points with explicit null. Memory
  // omits the field on a cleared design, including on recovery reads.
  async function save(remove = false) {
    if (!state || !draft || busy || conflict || !current()) return
    const { scope, version } = state,
      ticket = epoch
    const design = remove ? null : structuredClone(draft)
    if (design) validateDraft(design)
    busy = true
    message = 'Saving…'
    changed()
    try {
      let result: DesignState
      try {
        result = await api({ action: 'design-save', record, version, scope, design })
      } catch {
        if (ticket !== epoch || !current()) return
        result = await api({ action: 'design-read', record })
      }
      if (ticket !== epoch || !current()) return
      if (
        result.scope !== scope ||
        result.version !== version + 1 ||
        canonical(result.design) !==
          canonical(design?.registration === null ? { ...design, registration: undefined } : design)
      )
        throw Error('Unconfirmed')
      state = result
      draft = result.design ?? newDesign()
      dirty = false
      message = remove ? 'Design and history deleted' : 'Saved in Memory · v' + result.version
    } catch {
      if (ticket !== epoch || !current()) return
      conflict = true
      message = 'Save unconfirmed. Your copy is still here. Check your changes before reloading Memory.'
    } finally {
      if (ticket === epoch && current()) {
        busy = false
        changed()
      }
    }
  }
  return {
    reset,
    load,
    edit,
    save,
    async recheck(expected: DesignState) {
      const ticket = epoch
      try {
        const result = await api({ action: 'design-read', record })
        return (
          ticket === epoch && current() && expected === state && canonical(result) === canonical(expected)
        )
      } catch {
        return false
      }
    },
    value: () => draft,
    dirty: () => dirty,
    busy: () => busy,
    conflict: () => conflict,
    message: () => message,
    state: () => state,
  }
}
export type Proposal = {
  furnished?: boolean
  items: DesignItem[]
  focus?: string
  report: ReturnType<typeof auditLayout>
}
