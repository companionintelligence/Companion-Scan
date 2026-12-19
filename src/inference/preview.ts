import { bindPhotoUpload } from '../shared/api-base.ts'
import { serverReport } from '../shared/server-capabilities.ts'
import { PreviewTracker, type PreviewFrame } from './preview-tracker.ts'
import type { InferMode } from './router.ts'

interface PhotoPreview {
  blob: Blob
  base: string
  mode: InferMode
  frame?: PreviewFrame
  stillCurrent(): boolean
  show(labels: string[]): void
}

/**
 * A single replaceable hint while the full detector works. Never retry, enter the
 * recognition queue, or turn preview boxes into saved objects. The deadline includes
 * discovery, but a timeout here must not cancel the page's shared capability probe.
 */
export function createPhotoPreview(fetchFn: typeof fetch = (...args) => fetch(...args)) {
  const tracker = new PreviewTracker()
  let sameSession: (() => boolean) | undefined
  let active: AbortController | undefined
  function reset(): void {
    active?.abort()
    sameSession = undefined
    tracker.reset()
  }
  async function preview({ blob, base, mode, frame, stillCurrent, show }: PhotoPreview): Promise<void> {
    active?.abort()
    if (!frame || mode !== 'server' || !sameSession?.()) reset()
    if (mode !== 'server' || !stillCurrent()) return
    const upload = bindPhotoUpload(base, fetchFn)
    if (!upload) return

    const controller = new AbortController()
    active = controller
    const { signal } = controller
    const expires = performance.now() + 2_000
    const current = () => !signal.aborted && performance.now() < expires && upload.current() && stillCurrent()
    const timeout = setTimeout(() => controller.abort(), 2_000)
    const stopped = new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
    const request = async () => {
      const report = await serverReport(base, fetchFn) as { inferencePreview?: unknown } | null
      if (report?.inferencePreview !== 'nanodet' || !current()) return

      const body = new FormData()
      body.append('image', blob, 'capture.jpg')
      body.append('mode', 'preview')
      if (frame) body.append('tracking', 'two-pass')
      const response = await upload.post(body, signal)
      if (!response.ok || !current()) return
      const raw: unknown = await response.json()
      if (!current()) return
      // Association stays in memory on this client. Never pass boxes to the
      // full detector or the scan store, even when the same track repeats.
      sameSession = frame ? upload.current : undefined
      const labels = tracker.update(raw, frame).map((item) => item.label)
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
  return Object.assign(preview, { reset })
}
