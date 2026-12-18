import { apiBase, apiCredentials, isNativeShell, resolveApiUrl, shellSessionToken } from '../shared/api-base.ts'
import { serverReport } from '../shared/server-capabilities.ts'
import { frameDetections } from '../shared/quest-frame-tags.ts'
import type { InferMode } from './router.ts'

interface PhotoPreview {
  blob: Blob
  base: string
  mode: InferMode
  stillCurrent(): boolean
  show(labels: string[]): void
}

/**
 * A single replaceable hint while the full detector works. Never retry, enter the
 * recognition queue, or turn preview boxes into saved objects. The deadline includes
 * discovery, but a timeout here must not cancel the page's shared capability probe.
 */
export function createPhotoPreview(fetchFn: typeof fetch = (...args) => fetch(...args)) {
  let active: AbortController | undefined
  return async ({ blob, base, mode, stillCurrent, show }: PhotoPreview): Promise<void> => {
    active?.abort()
    if (mode !== 'server' || base !== apiBase() || !stillCurrent()) return
    const session = shellSessionToken()
    if (isNativeShell() && (!base || !session)) return

    const controller = new AbortController()
    active = controller
    const { signal } = controller
    const expires = performance.now() + 2_000
    const current = () => !signal.aborted && performance.now() < expires && base === apiBase() &&
      session === shellSessionToken() && stillCurrent()
    const timeout = setTimeout(() => controller.abort(), 2_000)
    const stopped = new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
    const request = async () => {
      const report = await serverReport(base, fetchFn) as { inferencePreview?: unknown } | null
      if (report?.inferencePreview !== 'nanodet' || !current()) return

      const body = new FormData()
      body.append('image', blob, 'capture.jpg')
      body.append('mode', 'preview')
      const response = await fetchFn(resolveApiUrl(base, '/infer'), {
        method: 'POST', body, signal, redirect: 'error', credentials: apiCredentials(),
        ...(session ? { headers: { Authorization: `Bearer ${session}` } } : {}),
      })
      if (!response.ok || !current()) return
      const raw: unknown = await response.json()
      if (!current()) return
      // The same 79 object classes as Quest. No people or free-text labels.
      const labels = frameDetections(raw).map((item) => item.label)
      if (labels.length) show([...new Set(labels)].slice(0, 2))
    }
    try {
      await Promise.race([request(), stopped])
    } catch {
      // A missed preview must never report a capture failure or interfere with saving.
    } finally {
      clearTimeout(timeout)
      if (active === controller) active = undefined
    }
  }
}
