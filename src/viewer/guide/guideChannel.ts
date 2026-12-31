import { readDesign, type DesignAPI, type DesignRequest } from './design.ts'
// Adapted from Companion Avatar 3b4575e2. See docs/memory-guides.md.
import type { Comparison, Visit } from './spatialVisits.ts'
import type { Guide, Turn } from './guideDialogue.ts'

import { readRoom, type RoomAPI, type RoomRequest } from './roomStorage.ts'
export type Point = [number, number]
export interface Plan {
  /** Absent for independent drawings. Only the owner can confirm alignment to this visit. */
  frameId?: string
  outlines: Point[][]
  walls: [number, number, number, number][]
  openings: [number, number, number, number][]
}
export type Plans = [Plan, Plan]
export interface DialogueState {
  version: number
  turns: Turn[]
  plans?: Plans
}
export type Action =
  | { action: 'read' }
  | { action: 'append'; version: number; turn: Turn }
  | { action: 'plans'; version: number; plans: Plans }
export interface Dialogue {
  guide: Guide
  design?: DesignAPI
  room?: RoomAPI
  request: (action: Action) => Promise<DialogueState>
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid private conversation')
}
function shape(item: unknown, keys: string): asserts item is Record<string, unknown> {
  check(
    item && typeof item === 'object' && !Array.isArray(item) && Object.keys(item).sort().join(' ') === keys,
  )
}
function list(value: unknown, min: number, max: number): asserts value is unknown[] {
  check(
    Array.isArray(value) &&
      value.length >= min &&
      value.length <= max &&
      Object.keys(value).length === value.length,
  )
  for (let i = 0; i < value.length; i++) check(Object.hasOwn(value, i))
}
function numeric(value: unknown, size: number) {
  list(value, size, size)
  check(value.every((x) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= 500))
}
export function parsePlan(plan: unknown, visit?: Visit): Plan {
  const aligned = !!plan && typeof plan === 'object' && Object.hasOwn(plan, 'frameId')
  shape(plan, aligned ? 'frameId openings outlines walls' : 'openings outlines walls')
  if (aligned) {
    check(visit?.aligned && visit.frameId === plan.frameId &&
      typeof plan.frameId === 'string' && /^[0-9a-f]{32}$/.test(plan.frameId))
  }
  list(plan.outlines, 1, 12)
  for (const path of plan.outlines) {
    list(path, 3, 128)
    path.forEach((p) => numeric(p, 2))
  }
  list(plan.walls, 0, 256)
  list(plan.openings, 0, 128)
  for (const segment of [...plan.walls, ...plan.openings]) numeric(segment, 4)
  return plan as unknown as Plan
}
export function parsePlans(raw: unknown, pair?: Comparison): Plans {
  list(raw, 2, 2)
  return [parsePlan(raw[0], pair?.before), parsePlan(raw[1], pair?.after)]
}
const safeText = (value: unknown, limit: number) =>
  typeof value === 'string' &&
  value.length <= limit &&
  value.trim() &&
  !/[\p{Cc}\u202a-\u202e\u2066-\u2069]|\p{Cs}/u.test(value)
export function isGuide(value: unknown): value is Guide {
  return value === 'oscar' || value === 'june' || value === 'iris'
}

export function readDialogue(state: unknown, pair: Comparison): DialogueState {
  const hasPlans = !!state && typeof state === 'object' && Object.hasOwn(state, 'plans')
  shape(state, hasPlans ? 'plans turns version' : 'turns version')
  check(
    typeof state.version === 'number' &&
      Number.isInteger(state.version) &&
      state.version >= 0 &&
      state.version <= 2147483647,
  )
  list(state.turns, 0, 24)
  const ids = new Set()
  for (const t of state.turns) {
    shape(t, 'answer guide id objectId question record')
    check(
      typeof t.id === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(t.id) &&
        !ids.has(t.id),
    )
    ids.add(t.id)
    check(isGuide(t.guide) && safeText(t.question, 500) && safeText(t.answer, 2000))
    check(
      (t.record === 'a' || t.record === 'b') &&
        (t.objectId === null || pair.changes.some((c) => c.objectId === t.objectId)),
    )
  }
  if (hasPlans) parsePlans(state.plans, pair)
  return {
    version: state.version,
    turns: state.turns as Turn[],
    ...(hasPlans ? { plans: state.plans as Plans } : {}),
  }
}

// Only the opener has a server credential. This side cannot select any account, URL or visit.
export function createDialogue(
  option: unknown,
  pair: Comparison,
  port: MessagePort,
  current: () => boolean,
  withRoom = false,
  withDesign = false,
) {
  shape(option, (withDesign ? 'design ' : '') + (withRoom ? 'guide room' : 'guide'))
  check(!withDesign || option.design === true)
  check(!withRoom || option.room === true)
  const guide = option.guide
  check(isGuide(guide))
  const pending = new Map<string, { ok: (s: unknown) => void; fail: () => void }>()
  function request<T>(action: Action | RoomRequest | DesignRequest, parse: (s: unknown) => T): Promise<T> {
    return new Promise((resolve, reject) => {
      check(current() && pending.size < 4)
      const id = crypto.randomUUID()
      const finish = () => {
        clearTimeout(timer)
        pending.delete(id)
      }
      const fail = () => {
        finish()
        reject(new Error('Refresh the conversation before trying again.'))
      }
      const timer = setTimeout(fail, 16000)
      pending.set(id, {
        ok: (s) => {
          const value = parse(s)
          finish()
          resolve(value)
        },
        fail,
      })
      try {
        port.postMessage({
          type: 'companion.dialogue.request.v1',
          id,
          ...action,
        })
      } catch {
        fail()
      }
    })
  }
  return {
    api: {
      guide,
      request: (action: Action) => {
        if (action.action === 'plans') parsePlans(action.plans, pair)
        return request(action, (s) => readDialogue(s, pair))
      },
      ...(withDesign && {
        design: (action: DesignRequest) => {
          check(withRoom || action.action !== 'design-save' || action.design?.registration === undefined)
          return request(action, (response) => {
            const parsed = readDesign(response)
            check(withRoom || parsed.design?.registration === undefined)
            return parsed
          })
        },
      }),
      ...(withRoom && { room: (action: RoomRequest) => request(action, readRoom) }),
    },
    receive(data: Record<string, unknown>) {
      check(typeof data.id === 'string')
      const sent = pending.get(data.id)
      if (!sent) return // late receipt after timeout
      if (data.error === true) return sent.fail()
      shape(data, 'id state type')
      sent.ok(data.state)
    },
    close() {
      for (const task of pending.values()) task.fail()
    },
  }
}
