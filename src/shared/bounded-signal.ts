/**
 * An abort signal that fires after `ms`, or sooner when `signal` fires: a request that has its own time limit and can
 * also be stopped by the person. Without `signal` it is the time limit alone.
 */
export function boundedSignal(ms: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(ms)
  if (!signal) return timeout
  // Android WebView versions before 116 lack AbortSignal.any.
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, timeout])
  if (signal.aborted) return signal
  const child = new AbortController()
  signal.addEventListener('abort', () => child.abort(), { once: true, signal: timeout })
  timeout.addEventListener('abort', () => child.abort(), { once: true })
  return child.signal
}
