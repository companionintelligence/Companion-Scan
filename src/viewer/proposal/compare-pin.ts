// A local comparison is a small display, never a room calibration or a Memory write.
import {
  createPersistentAnchorStore,
  createWebXRAnchors,
  forgetPersistedAnchor,
  MAX_PERSISTENT_ANCHORS,
  restoreAnchors,
  type AnchorCapability,
  type PersistedAnchor,
  type AnchorHandle,
  type PersistentAnchorStore,
  type WebXRAnchors,
} from '../../ar/anchors.ts'
import type { PoseLike } from '../../capture/pose-delta.ts'
import { WALK_ACCOUNT_BOUNDARY_KEY } from '../../shared/storage-keys.ts'
import type { Pair } from './compare-model.ts'

const role = 'comparison-miniature-v1'
export interface PinScope {
  projectId: string
  current: () => boolean
}
export async function pinScope(pairs: Pair[], storage: Pick<Storage, 'getItem'>): Promise<PinScope | null> {
  try {
    const marker = storage.getItem(WALK_ACCOUNT_BOUNDARY_KEY)
    // A browser without an account can remember a device-local placement.
    // A revoked or unreadable account boundary cannot regain that placement.
    if (marker !== null && !/^hub:[0-9a-f-]{36}$/.test(marker)) return null
    const members = pairs
      .map((p) => [p.moving.digest, p.transform])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    const bytes = new TextEncoder().encode(JSON.stringify([role, marker, pairs[0].reference.digest, members]))
    const hash = await crypto.subtle.digest('SHA-256', bytes)
    return {
      projectId: 'model-' + Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, '0')).join(''),
      current: () => {
        try {
          return storage.getItem(WALK_ACCOUNT_BOUNDARY_KEY) === marker
        } catch {
          return false
        }
      },
    }
  } catch {
    return null
  }
}
export function savedPin(scope: PinScope | null, store = createPersistentAnchorStore()) {
  return scope?.current()
    ? store.list().find((row) => row.role === role && row.projectId === scope.projectId)
    : undefined
}

// Refusal counters can change independently. A new record, even if it reuses
// a runtime UUID, must never inherit this review's consent or bookkeeping.
function selectedPin(
  scope: PinScope,
  store: PersistentAnchorStore,
  row: PersistedAnchor,
  active: () => boolean,
) {
  const owned = () => {
    if (!active()) return false
    const actual = savedPin(scope, store)
    return (
      actual?.uuid === row.uuid &&
      actual.savedAtMs === row.savedAtMs &&
      actual.role === row.role &&
      actual.projectId === row.projectId &&
      actual.frameId === row.frameId
    )
  }
  // Limit the shared resolver to the selected row. It counts explicit refusals
  // once per XR session and leaves recent, timed out and unrelated rows alone.
  const selected: PersistentAnchorStore = {
    list: () => (owned() ? [row] : []),
    save: (next) => (owned() && next.uuid === row.uuid ? store.save(next) : { ok: false, reason: 'invalid' }),
    remove: (uuid) => uuid === row.uuid && owned() && store.remove(uuid),
  }
  return { owned, selected }
}

type Runtime = AnchorCapability & Pick<WebXRAnchors, 'onFrame' | 'usable' | 'dispose'>
export type PinController = ReturnType<typeof createPin>
type Intent = 'place' | 'save' | 'restore'

// Place a floating preview in the direction of the headset, keeping the model upright.
function preview(view: XRRigidTransform): PoseLike | null {
  const { position: p, orientation: q } = view
  if (
    ![p.x, p.y, p.z, q.x, q.y, q.z, q.w].every(Number.isFinite) ||
    Math.abs(Math.hypot(q.x, q.y, q.z, q.w) - 1) > 0.005
  )
    return null
  const x = -2 * (q.x * q.z + q.w * q.y),
    y = 2 * (q.w * q.x - q.y * q.z),
    z = 2 * (q.x * q.x + q.y * q.y) - 1
  if (Math.hypot(x, z) < 0.35) return null
  const half = Math.atan2(-x, -z) / 2
  return {
    position: { x: p.x + 1.35 * x, y: p.y + 1.35 * y - 0.12, z: p.z + 1.35 * z },
    rotation: { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) },
  }
}
export function createPin(
  intent: Intent,
  scope: PinScope | null,
  report: (message: string) => void,
  store: PersistentAnchorStore = createPersistentAnchorStore(),
  factory: (s: XRSession) => Runtime | null = createWebXRAnchors,
) {
  let session: XRSession | undefined
  let anchors: Runtime | null = null
  let handle: AnchorHandle | null = null
  let sample: PoseLike | null = null
  let phase: 'waiting' | 'preview' | 'busy' | 'tracked' | 'failed' = 'waiting'
  let status = ''
  let closed = false
  let tracked = false
  // Bind before requestSession opens the headset's permission UI.
  const requested = intent === 'restore' ? savedPin(scope, store) : undefined
  let saved: ReturnType<typeof selectedPin> | undefined
  let last = 0
  let began = 0
  const current = () => !closed && (!scope || scope.current())
  const say = (s: string) => {
    if (status !== s && !closed) {
      status = s
      report(s)
    }
  }
  function fail(reason: string) {
    phase = 'failed'
    sample = null
    tracked = false
    say(reason)
  }
  async function restore(api: Runtime, target: ReturnType<typeof selectedPin>) {
    const result = await restoreAnchors(api, target.selected)
    const restored = result.restored[0]
    if (!restored) {
      fail(
        result.forgotten.length
          ? 'Old pin expired. Exit AR to place again.'
          : 'Pin unavailable. Exit AR and retry.',
      )
      return
    }
    if (!target.owned()) {
      api.release(restored.handle)
      fail('Pin changed. Exit AR and reopen.')
      return
    }
    handle = restored.handle
    saved = target
    phase = 'tracked'
  }
  function start(xr: XRSession) {
    if (closed || session) return
    session = xr
    const api = (anchors = factory(xr))
    if (!api || !current()) {
      fail('Anchors unavailable. Exit AR.')
      return
    }
    if (intent === 'restore') {
      const target = scope && requested && selectedPin(scope, store, requested, current)
      if (!api.supportsPersistence || !target?.owned()) {
        fail('Cannot restore this pin. Exit AR.')
        return
      }
      say('Looking for your saved pin…')
      void restore(api, target).catch(() => fail('Restore failed. Exit AR and retry.'))
    } else phase = 'preview'
  }
  async function keep(api: Runtime, h: AnchorHandle, owner: PinScope) {
    const fallback = 'Pinned for this session only'
    if (
      !current() ||
      !api.supportsPersistence ||
      store.list().length >= MAX_PERSISTENT_ANCHORS ||
      savedPin(owner, store)
    ) {
      say(fallback)
      return
    }
    const uuid = await api.requestPersistentHandle(h)
    if (!uuid) {
      say(fallback)
      return
    }
    // Never replace another comparison's mapping, even on a broken runtime.
    if (store.list().some((r) => r.uuid === uuid)) {
      say(fallback)
      return
    }
    const entry = { uuid, role, projectId: owner.projectId, savedAtMs: Date.now() }
    const target = selectedPin(owner, store, entry, current)
    if (current() && tracked && api.anchorPose(h) && !savedPin(owner, store)) {
      if (store.save(entry).ok && target.owned()) {
        saved = target
        say('Pin saved on this headset')
        return
      }
    }
    if (store.list().some((r) => r.uuid === uuid) && !target.owned()) {
      fail('Pin changed. Exit AR and reopen.')
      return
    }
    const removed = await api.deletePersistentAnchor(uuid)
    if (removed) target.selected.remove(uuid)
    fail(removed ? 'Pin could not be saved. Exit AR.' : 'Check saved anchors in headset settings.')
  }
  let saving = false
  let attempted = false
  async function place(api: Runtime, pose: PoseLike) {
    const h = await api.createAnchor(pose)
    if (!h) {
      fail('Pin failed. Exit AR and retry.')
      return
    }
    if (!current()) {
      api.release(h)
      return
    }
    handle = h
    phase = 'tracked'
  }
  function select() {
    if (!current() || session?.visibilityState !== 'visible') return false
    if (phase === 'tracked') return tracked && (!saved || saved.owned())
    if (phase === 'preview' && sample && anchors && performance.now() - last < 350) {
      phase = 'busy'
      say('Pinning miniature…')
      void place(anchors, sample).catch(() => fail('Pin failed. Exit AR and retry.'))
    }
    return false
  }
  function frame(frame: XRFrame, space: XRReferenceSpace, time: number): PoseLike | null {
    const api = anchors
    sample = null
    tracked = false
    if (!current()) {
      if (!closed) {
        fail('Account changed. Closing AR.')
        void session?.end().catch(() => {})
      }
      return null
    }
    if (!api || phase === 'failed') return null
    if (saved && !saved.owned()) {
      if (handle) api.release(handle)
      handle = null
      fail('Pin changed. Exit AR and reopen.')
      return null
    }
    if (session?.visibilityState !== 'visible') return null
    api.onFrame(frame, space, time)
    if (!api.usable) {
      fail('Headset anchors unavailable. Exit AR.')
      return null
    }
    const view = frame.getViewerPose(space)
    if (!view || view.emulatedPosition) {
      say('Tracking paused')
      return null
    }
    if (phase === 'preview') {
      sample = preview(view.transform)
      last = performance.now()
      say(sample ? 'Look at a spot and select to pin' : 'Look forward to place')
      return sample
    }
    if (phase !== 'tracked' || !handle) return null
    const pose = api.anchorPose(handle)
    if (!pose) {
      if (!began) began = time
      say(time - began > 8000 ? 'Pin lost. Exit AR and retry.' : 'Locating pin…')
      return null
    }
    began = 0
    tracked = true
    if (intent === 'save' && scope && !attempted) {
      attempted = saving = true
      say('Saving pin…')
      void keep(api, handle, scope)
        .catch(() => fail('Save failed. Check headset settings.'))
        .finally(() => {
          saving = false
        })
    } else if (saved) say('Saved pin · Select to switch')
    else if (!saving) say('Session only · Select to switch')
    return pose
  }
  return {
    start,
    select,
    frame,
    caption: () => status,
    dispose() {
      if (closed) return
      closed = true
      if (anchors && handle) anchors.release(handle)
      anchors?.dispose()
    },
  }
}

export async function forgetPin(
  scope: PinScope,
  row: PersistedAnchor,
  store = createPersistentAnchorStore(),
  xr: Pick<XRSystem, 'requestSession'> | undefined = navigator.xr,
) {
  const target = selectedPin(scope, store, row, scope.current)
  if (!xr || !target.owned()) return false
  const session = await xr.requestSession('immersive-ar', { requiredFeatures: ['anchors'] })
  const api = createWebXRAnchors(session)
  try {
    if (session.environmentBlendMode === 'opaque' || !api?.supportsPersistence || !target.owned())
      return false
    const removed = await forgetPersistedAnchor(api, target.selected, row.uuid)
    return removed.runtime && removed.store
  } finally {
    api?.dispose()
    await session.end().catch(() => {})
  }
}
