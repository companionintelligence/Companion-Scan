/** A room code selects a destination for one other signed-in device. It grants no access to a server. */
import { apiCredentials, apiUrl, appHasNoServer, isNativeShell } from '../shared/api-base.ts'
import { readWhoAmI, type WhoAmI } from '../ui/account-chip.ts'
import { noQueueHeaders } from './frame-sync.ts'
import { canEditPlace } from './place-list.ts'
import type { Project } from '../world/types.ts'

export interface SharedRoom {
  projectId: string
  projectName: string
  areaId: string | null
  areaName: string | null
  sessionLabel: string
}

export interface RoomInvite extends SharedRoom {
  code: string
  expiresAt: string
}

export interface CaptureSetup {
  origin: string
  identity: WhoAmI
  online: boolean
  protocol: boolean
  rooms: boolean
  directionReceipt: boolean
  receipt: boolean
  recognitionPool: boolean | null
  solvePool: boolean | null
  retentionDays: number | null
  keepUntilDeleted: boolean
  console: string | null
}

export const roomProblem = {
  invalid: 'Enter the eight digits shown on the other device.',
  expired: 'This code expired or was used. Start a new room on the first device.',
  // The server forgets a code at its first join, so a used code reads as one it never had (404 'missing').
  missing: 'This code was already used or does not match a room on this server. Check the digits or start a new room on the first device.',
  forbidden: 'Use the same account on both devices and check you can edit this Place.',
  unsupported: 'This server does not support room codes yet. Update Scan or capture separately.',
  'sign-in': 'Sign in on this server to start or join a room.',
  'rate-limit': 'Too many attempts. Wait a moment and try again.',
  offline: 'Could not reach Scan. Check the connection and try again.',
  changed: 'The server or room changed. Check your setup and start again.',
  reply: 'Scan did not confirm this room. Check the server and try again.',
}
export type RoomProblem = keyof typeof roomProblem
export class RoomError extends Error {
  readonly reason: RoomProblem
  constructor(reason: RoomProblem) { super(roomProblem[reason]); this.reason = reason }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 512 && !!value.trim() && !/[\u0000-\u001f\u007f]/u.test(value)
}

export function roomDigits(input: string): string | null {
  const formatted = input.trim()
  return /^\d{4}[ -]?\d{4}$/.test(formatted) ? formatted.replace(/[ -]/, '') : null
}

export function roomOrigin(): string | null {
  if (appHasNoServer()) return null
  try {
    const origin = new URL(apiUrl('/'), globalThis.location?.href)
    if (origin.username || origin.password || !['https:', 'http:'].includes(origin.protocol)) return null
    return origin.origin
  } catch {
    return null
  }
}

/** Never follow an invitation, discovery link or login redirect to a different server. */
export function captureSetup(origin: string, identity: WhoAmI, health: unknown, status: unknown, discovery: unknown): CaptureSetup {
  const h = record(health), protocol = record(h.captureProtocol), effective = record(status)
  const signed = identity !== null && typeof identity === 'object' && effective.signedIn === true
  const compute = signed ? record(effective.compute) : {}
  const retention = signed && effective.retentionValid !== false ? effective.retentionDays : null
  const ready = h.status === 'ok' && protocol.captureRooms === 1
  const consolePath = record(record(discovery).links).console
  return {
    origin, identity, online: h.status === 'ok', protocol: ready,
    rooms: ready && signed && effective.roomInvites === true,
    directionReceipt: protocol.syncPointReceipt === 1,
    receipt: protocol.receipt === 1 && signed && effective.receipt === true,
    recognitionPool: typeof compute.recognitionPool === 'boolean' ? compute.recognitionPool : null,
    solvePool: typeof compute.solvePool === 'boolean' ? compute.solvePool : null,
    keepUntilDeleted: signed && effective.retentionValid === true && effective.retentionDays === null,
    retentionDays: typeof retention === 'number' && Number.isSafeInteger(retention) && retention >= 0 ? retention : null,
    console: signed && (consolePath === '/capture/console' || consolePath === origin + '/capture/console') ? origin + '/capture/console' : null,
  }
}

// Android WebView versions before 116 lack AbortSignal.any.
function bounded(signal: AbortSignal, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms)
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, timeout])
  if (signal.aborted) return signal
  const child = new AbortController()
  signal.addEventListener('abort', () => child.abort(), { once: true, signal: timeout })
  timeout.addEventListener('abort', () => child.abort(), { once: true })
  return child.signal
}

const options = (signal: AbortSignal): RequestInit => ({
  cache: 'no-store', redirect: 'error', signal,
  credentials: isNativeShell() ? 'omit' : apiCredentials(),
})

export async function checkCaptureSetup(origin: string, signal: AbortSignal, send: typeof fetch = fetch): Promise<CaptureSetup> {
  if (roomOrigin() !== origin) throw new RoomError('changed')
  const read = async (path: string) => {
    try {
      const res = await send(apiUrl(path), options(bounded(signal, 8000)))
      return { status: res.status, body: res.ok ? await res.json().catch(() => null) : null }
    } catch { return { status: 0, body: null } }
  }
  const [identity, health, discovery] = await Promise.all([
    readWhoAmI((url, init) => send(url, { ...init, redirect: 'error', signal: bounded(signal, 8000) })),
    read('/health'), read('/api/scan/v1'),
  ])
  if (signal.aborted || roomOrigin() !== origin) throw new RoomError('changed')
  const status = identity && typeof identity === 'object' ? await read('/capture/status') : null
  if (signal.aborted || roomOrigin() !== origin) throw new RoomError('changed')
  return captureSetup(origin, status?.status === 401 ? 'signed-out' : identity, health.body, status?.body, discovery.body)
}

export function parseRoomReply(body: unknown): SharedRoom {
  const r = record(body)
  if (!text(r.projectId) || !text(r.projectName) || !text(r.sessionLabel) ||
    !(r.areaId === null && r.areaName === null || text(r.areaId) && text(r.areaName))) throw new RoomError('reply')
  return { projectId: r.projectId, projectName: r.projectName, areaId: r.areaId, areaName: r.areaName, sessionLabel: r.sessionLabel }
}

export function roomDestination(room: SharedRoom, available: readonly Project[]): Project {
  const place = available.find(p => p.projectId === room.projectId)
  if (!place || place.name !== room.projectName || !canEditPlace(place)) throw new RoomError('forbidden')
  if (room.areaId !== null && !place.areas?.some(a => a.areaId === room.areaId && a.kind !== 'site' && a.name === room.areaName)) throw new RoomError('changed')
  return place
}

export type RoomAction =
  | { kind: 'start'; projectId: string; areaId: string | null; sessionLabel?: string }
  | { kind: 'join'; code: string }

export function roomResponseError(status: number, body: unknown): RoomProblem {
  if (status === 401) return 'sign-in'
  if (status === 403) return 'forbidden'
  if (status === 410) return 'expired'
  if (status === 429) return 'rate-limit'
  if (status === 404) return record(body).code === 'missing' ? 'missing' : 'unsupported'
  if (status === 405 || status === 501) return 'unsupported'
  return status === 400 ? 'invalid' : 'reply'
}

export async function requestRoom(
  action: RoomAction, origin: string, signal: AbortSignal, send: typeof fetch = fetch,
): Promise<SharedRoom | RoomInvite> {
  if (roomOrigin() !== origin || signal.aborted) throw new RoomError('changed')
  const join = action.kind === 'join'
  const code = join ? roomDigits(action.code) : null
  if (join && !code) throw new RoomError('invalid')
  if (!join && (!text(action.projectId) || (action.areaId !== null && !text(action.areaId)))) throw new RoomError('changed')
  const body = join ? { code } : {
    projectId: action.projectId, areaId: action.areaId,
    ...(action.sessionLabel?.trim() ? { sessionLabel: action.sessionLabel.trim() } : {}),
  }
  const response = await send(apiUrl(join ? '/capture/rooms/join' : '/capture/rooms'), {
    ...options(bounded(signal, 12000)),
    method: 'POST', headers: { 'Content-Type': 'application/json', ...noQueueHeaders() }, body: JSON.stringify(body),
  }).catch(() => { throw new RoomError('offline') })
  const data = await response.json().catch(() => null)
  if (roomOrigin() !== origin || signal.aborted) throw new RoomError('changed')
  // Starting a room has no code: its 'missing' means the Place or area was removed.
  if (!join && (response.status === 400 || (response.status === 404 && record(data).code === 'missing'))) throw new RoomError('changed')
  if (response.status !== (join ? 200 : 201)) throw new RoomError(roomResponseError(response.status, data))
  const room = parseRoomReply(data)
  if (join) return room
  if (room.projectId !== action.projectId || room.areaId !== action.areaId) throw new RoomError('changed')
  const raw = record(data)
  if (typeof raw.code !== 'string' || !/^\d{8}$/.test(raw.code) || typeof raw.expiresAt !== 'string' || !Number.isFinite(Date.parse(raw.expiresAt))) throw new RoomError('reply')
  if (Date.parse(raw.expiresAt) <= Date.now()) throw new RoomError('expired')
  return { ...room, code: raw.code, expiresAt: raw.expiresAt }
}
