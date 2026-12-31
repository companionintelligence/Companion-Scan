/** Recover delivery of a held JPEG only. A receipt supplies no depth or live guidance evidence. */
import { apiCredentials, isNativeShell } from '../shared/api-base.ts'
import { isQueuedOffline } from '../shared/offline-queue.ts'
import { isServerSessionId } from '../shared/session-id.ts'
import type { HeldRecord } from './held-frames.ts'

async function digest(value: string | ArrayBuffer): Promise<string> {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : value
  const result = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(result), x => x.toString(16).padStart(2, '0')).join('')
}

/** A local comparison value for one session. Never queue or send the subject or a credential. */
export async function frameOwnerStamp(server: string | undefined, sessionId: string, subject: unknown): Promise<string | undefined> {
  if (!server || !isServerSessionId(sessionId) || typeof subject !== 'string' || !subject.trim()) return
  return digest(JSON.stringify([server, sessionId, subject])).catch(() => undefined)
}

interface Recovery {
  server: string
  current(): boolean
  url(path: string): string
  send(url: string, init: RequestInit): Promise<Response>
  signal: AbortSignal
}

export async function checkReplay(frame: HeldRecord, env: Recovery): Promise<'sent' | 'retry' | 'wait' | 'sign-in'> {
  if (!frame.receiptOwner) return 'retry'
  const { sessionId } = frame
  if (!isServerSessionId(sessionId)) return 'wait'
  const get = async (path: string) => {
    if (!env.current()) throw new Error('Capture changed')
    const url = env.url(path)
    if (new URL(url, globalThis.location?.origin ?? env.server).origin !== env.server) throw new Error('Server changed')
    const response = await env.send(url, {
      method: 'GET', cache: 'no-store', redirect: 'error', signal: env.signal,
      credentials: isNativeShell() ? 'omit' : apiCredentials(),
    })
    if (!env.current() || response.redirected || isQueuedOffline(response)) throw new Error('Receipt unavailable')
    return response
  }

  // Never put the session ID in a request under a different sign-in.
  const account = await get('/authenticate/whoami')
  if (account.status !== 200) return 'sign-in'
  const owner = await frameOwnerStamp(env.server, sessionId, (await account.json())?.sub)
  if (owner !== frame.receiptOwner) return 'sign-in'

  // A queued close, a depth upload or a picture never attempted belongs to
  // this owner too. None can be discharged by a JPEG-only receipt.
  if ('finalize' in frame || frame.depth || frame.uploadOnly) return 'retry'
  const { index } = frame
  if (!Number.isSafeInteger(index) || index < 0) return 'wait'
  const protocol = await get('/api/scan/v1')
  if (protocol.status === 404) return 'retry'
  if (protocol.status !== 200) return 'wait'
  if ((await protocol.json())?.captureProtocol?.frameReceipt !== 1) return 'retry'

  const meta = JSON.parse(frame.meta)
  if (meta?.index !== index || !Number.isSafeInteger(meta.epoch) || meta.epoch < 0 ||
      typeof meta.arRunId !== 'string' || !meta.arRunId) return 'retry'
  const base = '/capture/receipts/' + sessionId
  const response = await get(base + '?frameIndex=' + index)
  if (response.status === 404) {
    // Missing photo and wrong account both look like 404. Confirm the owner
    // can still read this walk before falling back to an ordinary upload.
    const walk = await get(base)
    return walk.status === 200 && (await walk.json())?.id === sessionId ? 'retry' : 'wait'
  }
  if (response.status !== 200) return 'wait'
  const receipt = await response.json()
  const accepted = receipt?.acceptedFrame
  // A different frame already occupies this index. Never overwrite it on the
  // strength of a stale queue entry or use it to advance the sent count.
  if (receipt?.id !== sessionId || accepted?.index !== index || accepted.epoch !== meta.epoch ||
      accepted.arRunSha256 !== await digest(meta.arRunId)) return 'wait'
  const bytes = frame.image instanceof Blob ? await frame.image.arrayBuffer() : frame.image
  return env.current() && accepted.imageSha256 === await digest(bytes) ? 'sent' : 'wait'
}
