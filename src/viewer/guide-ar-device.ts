/** Bind each runtime operation to the exact local entry the user selected.
 * A different tab may forget or replace an anchor during a runtime call. */
import {
  type AnchorCapability,
  forgetPersistedAnchor,
  restoreAnchors,
  type PersistedAnchor,
  type PersistentAnchorStore,
} from '../ar/anchors.ts'

const role = 'memory-guide-v1'

async function deviceKey(scope: string, ...controls: unknown[]) {
  const data = new TextEncoder().encode(JSON.stringify([role, scope, ...controls]))
  const hash = await globalThis.crypto.subtle.digest('SHA-256', data)
  return role + '-' + Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
}

export async function roomAnchorKeys(scope: string, marks: number[][], labels: string[]) {
  const [projectId, frameId] = await Promise.all([deviceKey(scope), deviceKey(scope, marks, labels)])
  return { projectId, frameId, role }
}

export function selectedAnchor(store: PersistentAnchorStore, entry: PersistedAnchor, current: () => boolean) {
  const owned = () =>
    current() &&
    store
      .list()
      .some(
        (e) =>
          e.uuid === entry.uuid &&
          e.frameId === entry.frameId &&
          e.projectId === entry.projectId &&
          e.role === entry.role &&
          e.savedAtMs === entry.savedAtMs,
      )
  // The general resolver counts repeated refusals once per XR session and
  // retires old records only after its grace period. Never expose a sibling
  // room, feature or account to its bookkeeping.
  const selected: PersistentAnchorStore = {
    list: () => (owned() ? [entry] : []),
    save: (next) =>
      owned() && next.uuid === entry.uuid ? store.save(next) : { ok: false, reason: 'invalid' },
    remove: (id) => id === entry.uuid && owned() && store.remove(id),
  }
  return {
    owned,
    restore: (anchors: AnchorCapability) => restoreAnchors(anchors, selected),
    forget: (anchors: AnchorCapability) => forgetPersistedAnchor(anchors, selected, entry.uuid),
  }
}
