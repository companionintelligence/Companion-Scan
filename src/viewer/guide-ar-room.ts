/** Memory owns the room frame, three named floor points and a guide position.
 * XR coordinates and persistent runtime handles are meaningful only on this device. */
import {
  createPersistentAnchorStore,
  forgetPersistedAnchor,
  MAX_PERSISTENT_ANCHORS,
  type AnchorCapability,
  type AnchorHandle,
  type PersistentAnchorStore,
} from '../ar/anchors.ts'
import type { PoseLike } from '../capture/pose-delta.ts'
import { invertAffine } from '../world/anchor-placement.ts'
import { fitRigid2D, verifyFit } from '../world/frame-fit.ts'
import { composeYUpTransform, transformPoint, twoPointHeadingDeg } from '../world/geo.ts'
import type { Vec3 } from '../world/types.ts'
import type { Proposal } from './guide/design.ts'
import { footprint } from './guide/designFootprint.ts'
import { guideAnchorCheck } from './guide-ar-drift.ts'

type XZ = [number, number]
export interface GuideARRoom {
  /** Verified opener origin plus an opaque owner- and revision-scoped id, never a bearer credential. */
  scope: string
  marks: [XZ, XZ, XZ]
  labels: [string, string, string]
  position: XZ | null
  /** A scoped snapshot in the same plan frame as the saved marks. */
  proposal?: Proposal
  ready?(): boolean
  canStand?(position: XZ): boolean
  contains(position: XZ): boolean
  save(position: XZ): Promise<boolean>
  current(): boolean
}

const validPoint = (p: readonly number[]) =>
  Array.isArray(p) &&
  p.length === 2 &&
  Number.isFinite(p[0]) &&
  Number.isFinite(p[1]) &&
  Math.max(Math.abs(p[0]), Math.abs(p[1])) <= 100
const distance = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1])
const metres = ([x, z]: XZ): Vec3 => ({ x, y: 0, z })
const gap = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
const finite = (v: Vec3) => [v.x, v.y, v.z].every(Number.isFinite)
const role = 'memory-guide-v1'

/** A minimum altitude keeps long, nearly collinear triangles out of the fit. */
export function validGuideMarks(marks: readonly (readonly number[])[]) {
  if (!Array.isArray(marks) || marks.length !== 3) return false
  const [a, b, c] = marks
  if (!validPoint(a) || !validPoint(b) || !validPoint(c)) return false
  const sides = [distance(a, b), distance(b, c), distance(c, a)]
  const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
  return Math.min(...sides) >= 0.75 && Math.abs(cross) / Math.max(...sides) >= 0.45
}

type Registration = { toRoom: number[]; toXR: number[] }

/** Rigid, gravity-aligned only. Reject reflection, rescaling and ambiguous point order.
 * A common displacement of all three marks is undetectable from the marks alone. */
export function fitGuideRoom(marks: GuideARRoom['marks'], samples: readonly Vec3[]): Registration | null {
  if (!validGuideMarks(marks) || samples.length !== 3 || !samples.every(finite)) return null
  const result = fitRigid2D(samples, marks.map(metres))
  if (!result.ok || verifyFit(result, { unitsMode: 'metric' }).status !== 'verified') return null
  const { fit } = result
  if (fit.maxResidualM > 0.1 || fit.heightRmsResidualM > 0.05) return null
  const toXR = invertAffine(fit.matrix)
  return toXR ? { toXR, toRoom: fit.matrix } : null
}

// Preflight the shape in the editor, before asking a person to visit it.
export function usableGuideMarks(points: XZ[]) {
  if (!validGuideMarks(points)) return false
  return !!fitGuideRoom([points[0], points[1], points[2]], points.map(metres))
}

/** A returning headset can use two taps when independently checked against
 * the persisted anchor. Translation is measured at the midpoint. No runtime
 * pose contributes to this transform or modifies the recorded scan. */
function fitReturn(marks: GuideARRoom['marks'], samples: Vec3[]): Registration | null {
  const [a, b] = marks.map(metres)
  const [u, v] = samples
  if (Math.abs(gap(a, b) - gap(u, v)) > 0.1) return null
  const midpoint = (p: Vec3, q: Vec3) => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, z: (p.z + q.z) / 2 })
  const toXR = composeYUpTransform({ x: 0, y: 0, z: 0 }, twoPointHeadingDeg(u, v) - twoPointHeadingDeg(a, b))
  const offset = transformPoint(toXR, midpoint(a, b))
  const target = midpoint(u, v)
  toXR[12] = target.x - offset.x
  toXR[13] = target.y
  toXR[14] = target.z - offset.z
  const toRoom = invertAffine(toXR)
  return toRoom ? { toXR, toRoom } : null
}

function asAnchor({ toXR }: Registration, origin: XZ): PoseLike {
  const half = Math.atan2(toXR[8], toXR[0]) / 2
  return {
    position: transformPoint(toXR, metres(origin)),
    rotation: { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) },
  }
}

async function deviceKey(scope: string, ...controls: unknown[]) {
  const data = new TextEncoder().encode(JSON.stringify([role, scope, ...controls]))
  const hash = await globalThis.crypto.subtle.digest('SHA-256', data)
  return role + '-' + Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
}

export type RoomPrompt = { marks: GuideARRoom['marks']; index: number }

/** A restored WebXR anchor checks two physical measurements before
 * drawing anything at a saved position. A fresh headset measures all three. */
export function guideRoomSession(
  room: GuideARRoom,
  anchors: AnchorCapability | null,
  store: PersistentAnchorStore = createPersistentAnchorStore(),
) {
  if (
    !room.scope ||
    !usableGuideMarks(room.marks) ||
    !room.marks.every((m) => room.contains(m)) ||
    room.labels.length !== 3 ||
    !room.labels.every((s) => typeof s === 'string' && !!s.trim()) ||
    (room.position !== null && (!validPoint(room.position) || !room.contains(room.position)))
  )
    throw new Error('Invalid room controls.')
  const { scope, proposal } = room
  const ready = () => room.ready?.() ?? true
  // A small yaw error at the marks can become a large displacement at the farthest
  // cabinet or panel. Check the full horizontal envelope against the device anchor.
  const checkpoints = room.marks.map(metres)
  if (proposal) {
    if (!proposal.items.length || proposal.items.length > 24 || proposal.report.conflicts.length)
      throw new Error('Invalid layout.')
    for (const item of proposal.items) {
      const { left, right, top, bottom } = footprint(item)
      if (
        !(left < right && top < bottom) ||
        ![item.width, item.height, item.depth].every((n) => n >= 0.05 && n <= 6) ||
        ![0, 90, 180, 270].includes(item.rotation) ||
        (item.open && !(item.projection > 0 && item.projection <= 3))
      )
        throw new Error('Invalid furniture dimensions.')
      for (const x of [left, right]) {
        for (const z of [top, bottom]) {
          const p: XZ = [x, z]
          if (!validPoint(p) || !room.contains(p)) throw new Error('Invalid furniture footprint.')
          checkpoints.push(metres(p))
        }
      }
    }
  }
  const marks = structuredClone(room.marks)
  const labels = [...room.labels] as GuideARRoom['labels']
  const samples: Vec3[] = []
  let position = room.position?.slice() as XZ | undefined
  if (position && room.canStand && !room.canStand(position)) position = undefined
  let frame: Registration | null = null
  let diagnostic: ReturnType<typeof guideAnchorCheck> | undefined
  let handle: AnchorHandle | undefined
  let projectId: string | undefined
  let frameId: string | undefined
  let hasEntries = false,
    forgetting = false,
    suppressPersistence = false
  let confirmUntil = 0
  let floor: number | undefined
  let restoring = false,
    locating = false,
    checked = false,
    moving = false,
    saving = false
  let epoch = 0,
    disposed = false,
    unconfirmed = false
  let message = ''
  let until = 0
  const current = () =>
    !disposed &&
    room.current() &&
    room.scope === scope &&
    room.proposal === proposal &&
    room.marks.length === 3 &&
    marks.every(
      (p, i) => room.labels[i] === labels[i] && room.marks[i]?.[0] === p[0] && room.marks[i]?.[1] === p[1],
    )
  const active = (id: number) => id === epoch && current() && ready()
  function proposalTransform(): readonly number[] | null {
    return proposal && current() && ready() && checked && frame ? frame.toXR : null
  }
  function feet(): Vec3 | null {
    return current() && ready() && checked && position && frame
      ? transformPoint(frame.toXR, metres(position))
      : null
  }

  function reset(reason: string) {
    epoch++
    confirmUntil = 0
    if (handle) anchors?.release(handle)
    handle = undefined
    diagnostic = undefined
    frame = null
    samples.length = 0
    floor = undefined
    restoring = locating = checked = moving = false
    message = reason
  }

  // Only this opener, owner and visit. Older control sets can be forgotten
  // together, but may never be used to accelerate today's registration.
  const entries = () => store.list().filter((e) => e.role === role && e.projectId === projectId)
  const confirming = () => performance.now() < confirmUntil
  const canForget = () => hasEntries && !restoring && !saving && !forgetting
  async function forget() {
    if (!current() || !anchors?.supportsPersistence || !canForget()) return
    if (!confirming()) {
      confirmUntil = performance.now() + 10000
      return
    }
    const selected = entries()
    forgetting = suppressPersistence = true
    reset('')
    let complete = true
    try {
      for (const item of selected) {
        if (!current()) return
        if (!entries().some((e) => e.uuid === item.uuid)) continue
        const deleted = await forgetPersistedAnchor(anchors, store, item.uuid)
        if (!deleted.runtime || !deleted.store) complete = false
      }
    } catch {
      complete = false
    } finally {
      forgetting = false
      if (current()) {
        hasEntries = entries().length > 0
        message =
          complete && !hasEntries
            ? 'Headset anchors cleared. Memory is unchanged.'
            : 'Could not confirm removal. Check site data or retry.'
      }
    }
  }

  async function restore() {
    if (!anchors?.supportsPersistence) return
    const id = epoch
    restoring = true
    try {
      ;[projectId, frameId] = await Promise.all([deviceKey(scope), deviceKey(scope, marks, labels)])
      if (!active(id)) return
      const mine = entries()
      hasEntries = mine.length > 0
      const entry = mine.find((e) => e.frameId === frameId)
      if (!entry) return
      const result = await anchors.restorePersistentAnchor(entry.uuid)
      if (result.status !== 'restored') return
      if (!active(id)) {
        anchors.release(result.handle)
        return
      }
      handle = result.handle
      diagnostic = guideAnchorCheck(anchors, handle, checkpoints)
      locating = true
      until = performance.now() + 2000
    } catch {
      // No device storage or anchor API. Re-measure with the same Memory marks.
    } finally {
      if (id === epoch) restoring = false
    }
  }

  async function persist(h: AnchorHandle) {
    if (!anchors?.supportsPersistence || !projectId || !frameId || suppressPersistence || !current()) return
    const id = epoch
    const matching = () => entries().some((e) => e.frameId === frameId)
    // Never erase another room or spend a new slot because a restore was refused.
    if (matching() || store.list().length >= MAX_PERSISTENT_ANCHORS) return
    const uuid = await anchors.requestPersistentHandle(h)
    if (!uuid) return
    const list = store.list()
    if (list.some((e) => e.uuid === uuid)) return
    if (
      active(id) &&
      !matching() &&
      store.save({ uuid, projectId, frameId, role, savedAtMs: Date.now() }).ok
    ) {
      hasEntries = true
      return
    }
    // A newly created runtime record without a matching local entry has no owner.
    if (handle === h) {
      handle = undefined
      diagnostic = undefined
    }
    await anchors.deletePersistentAnchor(uuid)
  }

  async function pin(fit: Registration) {
    if (!anchors || !current()) return
    const id = epoch
    const fresh = await anchors.createAnchor(asAnchor(fit, marks[0]))
    if (!fresh) return
    if (!active(id)) {
      anchors.release(fresh)
      return
    }
    handle = fresh
    diagnostic = guideAnchorCheck(anchors, handle, checkpoints)
    locating = true
    until = performance.now() + 2000
  }

  function agrees(fit: Registration) {
    // Check the actual guide position as well. A small heading disagreement
    // over nearby marks can become a large offset across the room.
    const matches = (m: Vec3) => diagnostic?.agrees(m, transformPoint(fit.toXR, m))
    return checkpoints.every(matches) && (!position || matches(metres(position)))
  }

  let started = false
  function track(height: number | undefined) {
    if (!current()) return false
    if (!ready()) {
      if (started) reset('')
      started = false
      return false
    }
    if (!started) {
      started = true
      void restore()
    }
    if (
      height === undefined ||
      !Number.isFinite(height) ||
      (floor !== undefined && Math.abs(height - floor) > 0.08)
    ) {
      if (floor !== undefined || checked || samples.length) reset('Tracking changed. Mark the room again.')
      return false
    }
    floor ??= height
    if (!handle || !anchors || !diagnostic) return true
    const verdict = diagnostic.check(height)
    if (verdict === 'missing' && locating && performance.now() < until) return true
    if (verdict === 'missing' && locating && checked) {
      // The just-created anchor was never located. The manual fit still applies.
      anchors.release(handle)
      handle = undefined
      locating = false
      diagnostic = undefined
      return true
    }
    if (verdict !== 'tracked' || (frame && !agrees(frame))) {
      reset('Anchor lost or shifted. Mark the room again.')
      return false
    }
    const created = locating && checked
    locating = false
    if (created) void persist(handle).catch(() => {})
    return true
  }

  function prompt(): RoomPrompt | undefined {
    if (
      !ready() ||
      confirming() ||
      forgetting ||
      restoring ||
      floor === undefined ||
      checked ||
      locating ||
      unconfirmed
    )
      return
    return { marks, index: samples.length }
  }
  function needsPoint() {
    return (
      ready() &&
      !saving &&
      !unconfirmed &&
      !confirming() &&
      !forgetting &&
      (!!prompt() || (checked && moving))
    )
  }
  function hint() {
    if (!ready()) return 'Checking saved design…'
    if (confirming()) return 'Forget this visit’s anchors?'
    if (forgetting) return 'Forgetting headset anchors…'
    if (unconfirmed) return 'Save not confirmed · exit AR'
    if (floor === undefined) return 'Waiting for tracked floor'
    if (saving) return 'Saving guide in Memory…'
    if (restoring || (locating && !frame)) return 'Locating this headset’s anchor…'
    if (!checked)
      return (
        (diagnostic ? 'Check ' : 'Mark ') +
        (samples.length + 1) +
        (diagnostic ? '/2 · ' : '/3 · ') +
        labels[samples.length]
      )
    if (moving) return 'Select open floor to save in Memory'
    return 'Guide in Memory · room points checked'
  }
  function detail() {
    if (!ready()) return 'Waiting for Memory.'
    if (confirming() || forgetting)
      return 'Only on this headset. Memory keeps the model, floor points and guide spot.'
    if (message) return message
    if (!checked) return 'Look down at the same floor point, 1–5 m away. Select the ring.'
    return handle && !locating ? 'Tracking on this headset.' : 'Recheck floor points on return.'
  }

  async function moveTo(spot: Vec3) {
    if (!frame || !checked || saving || !moving || !current()) return
    const p = transformPoint(frame.toRoom, spot)
    const next: XZ = [p.x, p.z]
    if (!validPoint(next) || !room.contains(next)) {
      message = 'Outside this room. Select another point.'
      return
    }
    if (room.canStand && !room.canStand(next)) {
      message = 'Select a spot clear of the proposed items.'
      return
    }
    if (diagnostic && !locating && !diagnostic.agrees(metres(next), spot)) {
      reset('The guide spot is uncertain. Mark all three points again.')
      return
    }
    const id = epoch
    saving = true
    let ok = false
    try {
      ok = await room.save(next)
    } catch {
      /* Already sent. Never replay an unconfirmed save. */
    }
    saving = false
    if (!current()) return
    if (!ok || !active(id)) {
      unconfirmed = true
      moving = false
      message = 'Save not confirmed. Exit AR and refresh Memory.'
      return
    }
    position = next
    moving = false
    message = ''
  }

  function select(spot: Vec3) {
    if (!current() || !needsPoint() || !finite(spot) || floor === undefined || Math.abs(spot.y - floor) > 0.1)
      return
    const point = { x: spot.x, y: floor, z: spot.z }
    if (checked) {
      void moveTo(point)
      return
    }
    message = ''
    if (diagnostic && !diagnostic.agrees(metres(marks[samples.length]), point)) {
      reset('Anchor disagrees. Check the room and mark all three points.')
      return
    }
    samples.push(point)
    if (diagnostic && samples.length === 2) {
      frame = fitReturn(marks, samples)
      if (!frame || !agrees(frame)) {
        reset('Points do not match the anchor. Mark all three again.')
        return
      }
      checked = true
    } else if (samples.length === 3) {
      frame = fitGuideRoom(marks, samples)
      if (!frame) {
        reset('Points did not match. Check the room and order.')
        return
      }
      checked = true
      void pin(frame).catch(() => {})
    }
    if (checked) moving = !position
  }
  function move() {
    if (confirming()) {
      confirmUntil = 0
      return
    }
    if (!current() || !ready() || saving || unconfirmed || forgetting) return
    if (!checked) {
      reset('Select the same three points in order.')
      return
    }
    moving = !moving || !position
    message = ''
  }
  return {
    proposalTransform,
    current,
    track,
    feet,
    select,
    move,
    needsPoint,
    prompt,
    hint,
    detail,
    forget,
    forgetLabel: () => (canForget() ? (confirming() ? 'Confirm' : 'Forget anchors') : undefined),
    moveLabel: () =>
      confirming()
        ? 'Cancel'
        : !checked
          ? 'Restart points'
          : moving && position
            ? 'Cancel move'
            : 'Move guide',
    lost() {
      reset('Tracking changed. Mark the room again.')
    },
    dispose() {
      disposed = true
      reset('')
    },
  }
}
