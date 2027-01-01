// The receiver is a user-selected computer, never a Scan API destination.
// No credential, URL or private job goes into navigation, logs or the save queue.
import type { CaptureRecord } from '../scene/store.ts'
import { roomArchive } from './room-archive.ts'
import { readTrainedRoom } from '../viewer/proposal/trained-report.ts'

export function pairAddress(value: string) {
  const match = /^(https?:\/\/[a-z0-9.-]+(?::[1-9]\d{0,4})?)#([\w-]{43})$/.exec(value.trim())
  if (!match) return null
  try {
    const url = new URL(match[1])
    if (url.origin !== match[1] || url.hostname.split('.').some(s =>
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s))) return null
    if (url.protocol !== 'https:' && !['localhost','127.0.0.1'].includes(url.hostname)) return null
    return { origin: url.origin, key: match[2] }
  } catch { return null }
}

export function roomSegments(all: CaptureRecord[]) {
  const tracks = new Map<string, number>()
  const segments = new Map<string, CaptureRecord[]>()
  for (const row of [...all].sort((a, b) => a.captureIndex - b.captureIndex)) {
    const c = row.checkpoint
    if (!row.blob || !row.arRunId || !c?.wholeHome) continue
    const track = JSON.stringify([row.arRunId, c.epoch])
    if (!tracks.has(track)) tracks.set(track, tracks.size + 1)
    const key = 'Room ' + c.room + ' · Track ' + tracks.get(track)
    const group = segments.get(key) ?? []
    group.push(row)
    segments.set(key, group)
  }
  return [...segments].map(([label, rows]) => {
    const bytes = rows.reduce((n, r) => n + r.blob!.size, 0)
    return {
      label: label + ' · ' + rows.length + (rows.length === 1 ? ' photo' : ' photos'), rows, bytes,
      usable: rows.length >= 18 && rows.length <= 480 && bytes <= 64 * 1024 * 1024,
    }
  })
}

type Pair = NonNullable<ReturnType<typeof pairAddress>>
export type RoomSource = { rows: CaptureRecord[], available: () => Promise<boolean> }
export class ReceiverError extends Error {}

const stages = {
  idle: 'Ready to receive one room',
  queued: 'Photos received. Preparing the room…',
  solving: 'Finding camera positions…',
  training: 'Training 30,000 steps on your GPU…',
  checking: 'Comparing the model with the last ten photos…',
  ready: 'Loading the checked model…',
  review: 'Loading the model for review…',
  failed: 'Training stopped. Check the computer and use a new pairing code for another pass.',
}

async function bounded(response: Response, limit: number) {
  const size = Number(response.headers.get('Content-Length'))
  const reader = response.body?.getReader()
  if (!reader || size > limit) {
    await reader?.cancel()
    throw new ReceiverError('Unexpected result size.')
  }
  const chunks: BlobPart[] = []
  let bytes = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > limit) {
      await reader.cancel()
      throw new ReceiverError('Unexpected result size.')
    }
    chunks.push(value as Uint8Array<ArrayBuffer>)
  }
  return new Blob(chunks)
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const stop = () => { clearTimeout(timer); reject(signal.reason) }
    const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve() }, ms)
    signal.addEventListener('abort', stop, { once: true })
  })
}

/** A digest of the exact ZIP makes the same deliberate retry safe,
 * even if the first response was lost. Never repeat a POST on a timer. */
export async function runPhoneRoom(pair: Pair, source: RoomSource | undefined,
  signal: AbortSignal, current: () => boolean, update: (text: string) => void) {
  const check = () => {
    signal.throwIfAborted()
    if (!current()) throw new ReceiverError('The active room or account changed. Reopen the walk.')
  }
  let hash = ''
  let sent = false
  async function request(path: string, limit: number, body?: Blob) {
    check()
    const controller = new AbortController()
    const cancel = () => controller.abort()
    signal.addEventListener('abort', cancel, { once: true })
    const timeout = setTimeout(cancel, path || body ? 180_000 : 15_000)
    try {
      const headers = new Headers({ Authorization: 'Bearer ' + pair.key })
      if (body) {
        headers.set('Content-Type', 'application/zip')
        headers.set('X-Scan-SHA256', hash)
      }
      const response = await fetch(pair.origin + '/v1/room' + path, {
        method: body ? 'POST' : 'GET', headers, body, signal: controller.signal,
        credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
      })
      check()
      if (!response.ok) {
        if (response.status === 409) throw new ReceiverError('This code already belongs to a different room.')
        if (response.status < 500) throw new ReceiverError('Computer refused this request. Check the code and the room on your computer.')
        throw Error()
      }
      const payload = await bounded(response, limit)
      check()
      return payload
    } finally {
      clearTimeout(timeout)
      signal.removeEventListener('abort', cancel)
    }
  }
  async function status(body?: Blob) {
    const data = await request('', 16384, body)
    let result
    try { result = JSON.parse(await data.text()) } catch { throw new ReceiverError('Invalid receiver status.') }
    check()
    if (typeof result?.state !== 'string' || !Object.hasOwn(stages, result.state))
      throw new ReceiverError('Unrecognized receiver status.')
    const state = result.state as keyof typeof stages
    if (state !== 'idle') {
      if (typeof result.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(result.sha256) || (hash && hash !== result.sha256))
        throw new ReceiverError('This code belongs to a different room. Start a new receiver.')
      hash = result.sha256
    }
    return state
  }
  update('Checking your GPU computer…')
  let archive: Blob | undefined
  if (source) {
    if (!await source.available()) throw new ReceiverError('Reopen the saved walk to check its photos.')
    check()
    archive = await roomArchive(source.rows, () => !signal.aborted && current())
    hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await archive.arrayBuffer())),
      b => b.toString(16).padStart(2, '0')).join('')
  }
  let state = await status()
  if (state === 'idle' && source && archive) {
    if (!await source.available()) throw new ReceiverError('The saved photos changed. Reopen the walk.')
    check()
    update('Sending the selected photos directly to your computer…')
    sent = true
    try { state = await status(archive) } catch (error) {
      check()
      if (error instanceof ReceiverError) throw error
      // A failed response may have left a running job. Only read its status.
      state = await status()
    }
  }
  archive = undefined
  let attempts = 0
  for (;;) {
    check()
    if (state === 'idle') throw new ReceiverError(sent
      ? 'Receipt was not confirmed. Check the computer before trying again.'
      : 'Waiting for photos. On the capture phone, choose Train on my GPU in the room map or History.')
    if (state === 'failed') throw new ReceiverError(stages.failed)
    update(stages[state])
    if (state === 'ready' || state === 'review') break
    do {
      await wait(Math.min(20000, 3000 * 2 ** attempts), signal)
      try {
        state = await status()
        attempts = 0
      } catch (error) {
        check()
        if (error instanceof ReceiverError || ++attempts > 5) throw error
        update('Connection interrupted. Checking again without sending any more photos…')
      }
    } while (attempts)
  }
  const report = await request('/quality.json', 256 * 1024)
  const model = await request('/room.ply', 128 * 1024 * 1024)
  const room = await readTrainedRoom([new File([report], 'quality.json'), new File([model], 'room.ply')])
  check()
  if (room.quality.passed !== (state === 'ready')) throw new ReceiverError('The model and report disagree.')
  return room
}
