import { apiCredentials, apiUrl } from '../../shared/api-base.ts'
import { noQueueHeaders } from '../../project/frame-sync.ts'
import { trustedMemoryOrigin } from '../visit-transfer.ts'
import type { Observed, Twin } from './types.ts'

export async function readTwin(slug: string, scanId: string, signal: AbortSignal) {
  const response = await fetch(apiUrl('/worlds/' + encodeURIComponent(slug) + '/activity-transfer'), {
    method:'POST', credentials:apiCredentials(), cache:'no-store', redirect:'error', signal,
    referrerPolicy:'no-referrer', headers: { 'Content-Type':'application/json', ...noQueueHeaders() },
    body:JSON.stringify({action:'twin', scanId}),
  })
  if (response.status === 401 || response.status === 403) throw Error('account')
  if (!response.ok) throw Error('walk')
  const same = new URL(response.url).origin === window.location.origin
  const origin = trustedMemoryOrigin(import.meta.env.VITE_MEMORY_WEB_ORIGIN ||
    (same ? response.headers.get('X-Companion-Memory-Origin') ?? undefined : undefined))
  const { twinSource } = await response.json() as { twinSource: Observed }
  return { observed:twinSource, origin }
}

// One outstanding review per dialog. The receiver must still get explicit approval to save.
export function reviewTwin(origin: string, twin: Twin, signal: AbortSignal,
  refresh: () => ReturnType<typeof readTwin>, done: (message: string) => void) {
  let popup: Window | null
  let port: MessagePort | undefined
  let used = false
  let ended = false
  function finish(message?: string) {
    if (ended) return
    ended = true
    clearTimeout(timer)
    clearInterval(watch)
    window.removeEventListener('message', ready)
    signal.removeEventListener('abort', cancel)
    port?.close()
    if (message && !signal.aborted) done(message)
  }
  function cancel() { finish() }
  const timeout = () => finish('Review timed out. Check Memory before trying again.')
  let timer = setTimeout(timeout, 120000)
  const watch = setInterval(() => {
    if (popup?.closed) finish('Review closed. Check Memory for saved changes.')
  }, 1000)
  async function ready(event: MessageEvent) {
    if (used || ended || !popup || event.origin !== origin || event.source !== popup ||
        event.ports.length || event.data !== 'companion.twin.ready.v1') return
    used = true
    try {
      const fresh = await refresh()
      if (ended || signal.aborted) return
      if (fresh.origin !== origin || JSON.stringify(fresh.observed) !== JSON.stringify(twin.observed))
        return finish('The walk or account changed. Reopen the twin.')
      const channel = new MessageChannel()
      port = channel.port1
      port.onmessage = ({ data }) => {
        if (data?.type === 'companion.twin.saved.v1' && Number.isSafeInteger(data.version) &&
            data.version > 0 && Object.keys(data).length === 2) finish('Saved in Memory · Version ' + data.version)
      }
      popup.postMessage(twin, origin, [channel.port2])
      // Memory gives a received preview ten minutes for explicit approval.
      clearTimeout(timer)
      timer = setTimeout(timeout, 610000)
    } catch { finish('Could not verify this walk. Reopen the twin.') }
  }
  signal.addEventListener('abort', cancel, {once:true})
  window.addEventListener('message', ready)
  try { popup = window.open(origin + '/places#twins', '_blank') } catch { popup = null }
  if (!popup) finish('Allow Memory to open in a new tab, then try again.')
}
