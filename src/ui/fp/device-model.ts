/**
 * The AI model that names things on this device, as Settings > Where things get named shows it (wave 29's 0005).
 *
 * A browser that can name things itself still needs the model, 2.2 GB that it downloads once
 * (src/inference/model-provisioning.ts). The scan sheet's Settings tab held its Download and Remove until the scan sheet
 * went. Nothing here downloads by itself: choosing On this device says what is missing and Download it starts it.
 */
import type { ProvisioningStatus } from '../../inference/model-provisioning.ts'

/** What Settings draws of the model. */
export interface DeviceModel {
  state: 'absent' | 'partial' | 'downloading' | 'ready' | 'no-room' | 'failed'
  /** The bytes this browser holds. */
  have: number
  /** The whole model's size, or null until the server has said. */
  total: number | null
  /** The browser said it may delete the model when space runs low. */
  mayGo: boolean
}

export interface DeviceModelDeps {
  /** What this browser holds. `probe` asks the server for the size of what it doesn't. */
  status(opts: { probe: boolean }): Promise<ProvisioningStatus>
  /** Downloads what is missing, carrying on from what is here. `pct` is 0 to 1 of the whole model. */
  provision(onProgress: (stage: string, pct: number) => void): Promise<ProvisioningStatus>
  remove(): Promise<void>
}

export interface DeviceModelSource {
  /** Null until the browser's store has been read. */
  readonly now: DeviceModel | null
  /** Reads the store and, the first time, the server's sizes. */
  read(): Promise<void>
  download(): Promise<void>
  remove(): Promise<void>
  /** Called at each change; returns its own removal. */
  onChange(listener: () => void): () => void
}

export function readDeviceModel(status: ProvisioningStatus): DeviceModel {
  const state = status.state === 'error'
    ? (status.error === 'insufficient-storage' ? 'no-room' : 'failed')
    : status.state
  return { state, have: status.bytesReady, total: status.bytesTotal, mayGo: status.persisted === false }
}

export function deviceModelSource(deps: DeviceModelDeps): DeviceModelSource {
  let now: DeviceModel | null = null
  const listeners = new Set<() => void>()
  const set = (next: DeviceModel): void => {
    now = next
    for (const listener of listeners) listener()
  }
  const busy = (): boolean => now?.state === 'downloading'
  const readStore = async (): Promise<void> => {
    const status = await deps.status({ probe: true }).catch(() => null)
    if (status && !busy()) set(readDeviceModel(status))
  }
  return {
    get now() {
      return now
    },
    // A download in this page knows better than the store, which is behind it by a few megabytes.
    read: async () => { if (!busy()) await readStore() },
    download: async () => {
      if (busy()) return
      const from = now
      set({ state: 'downloading', have: from?.have ?? 0, total: from?.total ?? null, mayGo: from?.mayGo ?? false })
      try {
        const done = await deps.provision((_stage, pct) => {
          if (!now || !busy() || now.total === null) return
          // It never goes back: the first reports are 0 while the sizes are checked, whatever is already here.
          set({ ...now, have: Math.max(now.have, Math.round(now.total * pct)) })
        })
        set(readDeviceModel(done))
      } catch {
        set({ state: 'failed', have: now?.have ?? 0, total: now?.total ?? null, mayGo: now?.mayGo ?? false })
      }
    },
    remove: async () => {
      if (busy()) return
      await deps.remove().catch(() => undefined)
      await readStore()
    },
    onChange: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
