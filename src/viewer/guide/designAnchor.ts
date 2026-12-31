import { usableGuideMarks, type GuideARRoom } from '../guide-ar-room.ts'
import {
  auditLayout,
  footprint,
  type Design,
  type DesignItem,
  type Registration,
  type designStore,
} from './design.ts'
import type { Plan, Point } from './guideChannel.ts'
import { insideFloor } from './roomStorage.ts'

export function clearSpot(items: DesignItem[], [x, z]: Point) {
  return items.every((item) => {
    const r = footprint(item)
    return Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - z, 0, z - r.bottom)) >= 0.25
  })
}
export function planPoints(plan: Plan, r: Registration) {
  return (
    usableGuideMarks(r.marks) &&
    r.marks.every((p) => insideFloor(null, plan, p)) &&
    (!r.position || insideFloor(null, plan, r.position))
  )
}
/** An overlay must fit the selected visit's original plan, even if the
 * separate room model for this record is in a different coordinate system. */
export function anchorIssue(d: Design, plan: Plan) {
  const items = d.layouts[d.selected].items
  if (!items.length) return 'Add an item to preview this option.'
  if (!d.registration) return 'Set three floor points to align this design.'
  if (!planPoints(plan, d.registration)) return 'Choose three distinct, widely spaced points on this floor.'
  const warning = auditLayout(d, plan).conflicts.length
  if (warning) return 'Resolve the highlighted conflicts before real-world placement.'
  if (d.registration.position && !clearSpot(items, d.registration.position))
    return 'Move the guide spot clear of this layout.'
  return ''
}

type Store = ReturnType<typeof designStore>
type AnchorHost = {
  source: string
  plan: Plan
  record: 'a' | 'b'
  current(): boolean
  store: Store
  focus?: string
  furnished?: boolean
  invalidate(): void
}

/** Mount just one committed option. No device pose, bearer credential, decision note or mesh
 * participates in the physical transform. A second device can change a design without
 * ending this visit grant, so we verify the revision on entry and during placement. */
export function designAnchor(host: AnchorHost) {
  const { store, plan } = host
  const saved = store.state()
  const design = saved?.design
  const registration = design?.registration
  if (
    !saved ||
    !design ||
    !registration ||
    store.value() !== design ||
    !host.current() ||
    store.conflict() ||
    store.dirty() ||
    store.busy() ||
    anchorIssue(design, plan)
  )
    return
  const items = design.layouts[design.selected].items
  let expected = saved
  let generation = 0
  let disposed = false,
    ready = false
  let expiry = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  function dispose() {
    disposed = true
    generation++
    clearTimeout(timer)
  }
  function invalidate() {
    dispose()
    host.invalidate()
  }
  const current = () => !disposed && host.current() && expected === store.state()
  async function verify() {
    const token = ++generation
    const ok = await store.recheck(expected)
    if (generation !== token || !current()) return
    if (!ok) {
      invalidate()
      return
    }
    confirmed()
  }
  function confirmed() {
    ready = true
    expiry = performance.now() + 30000
    clearTimeout(timer)
    timer = setTimeout(() => void verify(), 10000)
  }
  const room: GuideARRoom = {
    scope: JSON.stringify([host.source, 'what-if-v1', saved.scope, host.record]),
    marks: registration.marks,
    labels: ['Point 1', 'Point 2', 'Point 3'],
    position: registration.position,
    proposal: { items, report: auditLayout(design, plan), focus: host.focus, furnished: host.furnished },
    contains: (p) => insideFloor(null, plan, p),
    canStand: (p) => clearSpot(items, p),
    current() {
      if (!current()) return false
      if (ready && performance.now() >= expiry) {
        invalidate()
        return false
      }
      return true
    },
    ready: () => ready && current(),
    async save(p) {
      if (
        !ready ||
        !room.current() ||
        store.busy() ||
        store.dirty() ||
        !room.contains(p) ||
        !clearSpot(items, p)
      )
        return false
      const next = structuredClone(expected.design!)
      next.registration = { marks: registration.marks, position: p }
      const token = ++generation
      clearTimeout(timer)
      store.edit(next)
      await store.save()
      if (token !== generation || disposed || !host.current()) return false
      const receipt = store.state()
      if (!receipt || receipt === expected || store.dirty() || store.conflict()) {
        invalidate()
        return false
      }
      expected = receipt
      confirmed()
      return true
    },
  }
  void verify()
  return { room, dispose }
}
