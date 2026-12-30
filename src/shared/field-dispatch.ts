import { isCapacitorShell } from './api-base.ts'

interface DeliveryPlugin {
  stage(options: { origin: string, grant: string, id: string, expires: number, body: string, generation?: string }): Promise<void>
  cancelAll(): Promise<void>
  cancelOne(options: { origin: string, id: string }): Promise<void>
  generation?(): Promise<{ generation: string }>
  state?(options: { origin: string, id: string }): Promise<{ pending: boolean }>
}

export function nativeDelivery(): DeliveryPlugin | undefined {
  const plugin = (globalThis as { Capacitor?: { Plugins?: { ScanDelivery?: DeliveryPlugin } } }).Capacitor?.Plugins?.ScanDelivery
  return isCapacitorShell() && typeof plugin?.stage === 'function' ? plugin : undefined
}

let stopping: Promise<boolean> | undefined

/** Account boundary notifications run synchronously inside signOut. Let the caller
 * wait on the same cancellation even when no draft watcher is installed. A broken
 * bridge must never prevent local credential removal. */
export function stopNativeDeliveries(): Promise<boolean> | undefined {
  if (stopping) return stopping
  const plugin = nativeDelivery()
  if (!plugin) return
  let timer: ReturnType<typeof setTimeout>
  stopping = new Promise<boolean>(resolve => {
    timer = setTimeout(() => resolve(false), 5000)
    plugin.cancelAll().then(() => resolve(true), () => resolve(false))
  }).catch(() => false).finally(() => {
    clearTimeout(timer)
    stopping = undefined
  })
  return stopping
}
