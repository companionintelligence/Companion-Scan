/** One short-lived selection, never an authentication or membership grant.
 * Keep only a digest in memory. Restarting Scan invalidates outstanding codes. */
import { createHash, randomInt } from 'node:crypto'
import type { Context, Hono } from 'hono'
import type { Project } from '../src/world/types.ts'
import { isJsonContentType, readTextCapped } from './wp-a-body.ts'
import type { ScanOwner } from './scan_owner.ts'
import { FRAME_RECEIPTS_ENABLED } from './wp-a-keyframes.ts'

export const captureProtocol = {
  syncPointReceipt: 1,
  questRoom: 'companion-scan-room-v1',
  captureRooms: 1,
  receipt: 1,
  ...(FRAME_RECEIPTS_ENABLED ? { frameReceipt: 1 } : {}),
  discovery: '/api/scan/v1',
} as const

type Ticket = {
  user: string
  projectId: string
  areaId: string | null
  revision: number
  label: string
  until: number
}
type RoomDeps = {
  owner(c: Context): Promise<ScanOwner | null>
  projects(): Promise<Project[]>
  now?(): number
}
const key = (code: string) => createHash('sha256').update(code).digest('hex')
const clean = (s: unknown, limit: number) =>
  typeof s === 'string' && s.trim() && s.length <= limit && !/[\u0000-\u001f\u007f]/u.test(s) ? s.trim() : null

export function registerCaptureRooms(app: Hono, deps: RoomDeps) {
  const entries = new Map<string, Ticket>()
  const attempts = new Map<string, { count: number; until: number }>()
  const fail = (c: Context, code: string, error: string, status: 400 | 401 | 404 | 410 | 413 | 415 | 429) =>
    c.json({ code, error }, status)
  const clock = deps.now ?? Date.now

  async function handle(c: Context, joining: boolean) {
    c.header('Cache-Control', 'private, no-store')
    const owner = await deps.owner(c)
    if (!owner) return fail(c, 'sign-in', 'Sign in on both devices.', 401)
    if (!isJsonContentType(c.req.header('Content-Type'))) return fail(c, 'invalid', 'Send JSON.', 415)
    const text = await readTextCapped(c.req.raw, 2048).catch(() => '')
    if (text === null) return fail(c, 'invalid', 'Request too large.', 413)
    let body: Record<string, unknown>
    try {
      body = JSON.parse(text)
    } catch {
      body = {}
    }
    if (!body || Array.isArray(body) || typeof body !== 'object') return fail(c, 'invalid', 'Check the request.', 400)
    const now = clock()
    for (const [id, entry] of attempts) if (entry.until <= now) attempts.delete(id)
    for (const [id, entry] of entries) if (entry.until + 60_000 <= now) entries.delete(id)
    const burst = attempts.get(owner.sub) ?? { count: 0, until: now + 60_000 }
    if (++burst.count > 24 || (attempts.size >= 4096 && !attempts.has(owner.sub))) {
      c.header('Retry-After', String(Math.max(1, Math.ceil((burst.until - now) / 1000))))
      return fail(c, 'rate-limit', 'Wait a minute before trying again.', 429)
    }
    attempts.set(owner.sub, burst)
    let ticket: Ticket | undefined
    if (joining) {
      if (typeof body.code !== 'string' || !/^[0-9]{8}$/.test(body.code))
        return fail(c, 'invalid', 'Enter eight digits.', 400)
      const hash = key(body.code)
      ticket = entries.get(hash)
      if (!ticket || ticket.user !== owner.sub) return fail(c, 'missing', 'Check the code, server and account.', 404)
      // Consume before the first asynchronous lookup. Concurrent joins cannot both succeed.
      entries.delete(hash)
      if (ticket.until <= now) return fail(c, 'expired', 'Create a new room code.', 410)
    }
    const projectId = ticket?.projectId ?? clean(body.projectId, 128)
    const areaId = ticket ? ticket.areaId : clean(body.areaId, 128)
    const requested = ticket ? ticket.label : clean(body.sessionLabel, 80)
    if (!projectId || (!ticket && ((body.areaId != null && !areaId) || (body.sessionLabel != null && !requested)))) {
      return fail(c, 'invalid', 'Choose a Place and a valid room.', 400)
    }
    // The same signed-in server account can read the Place list. Re-read it on join,
    // so neither a deleted area nor a replacement reference frame can be selected.
    const project = (await deps.projects()).find((p) => p.projectId === projectId)
    const area = areaId ? project?.areas?.find((a) => a.areaId === areaId) : null
    if (!project || (areaId && !area)) return fail(c, 'missing', 'The selected Place or area no longer exists.', 404)
    const revision = project.spatialFrameRevision ?? 0
    const sessionLabel = requested ?? area?.name ?? project.name
    const selection = { projectId, areaId, projectName: project.name, areaName: area?.name ?? null, sessionLabel }
    if (ticket) {
      if (ticket.until <= clock() || ticket.revision !== revision)
        return fail(c, 'expired', 'The room changed. Make a new code.', 410)
      return c.json(selection)
    }
    if (entries.size >= 2048) return fail(c, 'rate-limit', 'Try again later.', 429)
    let code: string
    do {
      code = String(randomInt(100_000_000)).padStart(8, '0')
    } while (entries.has(key(code)))
    const until = clock() + 600_000
    entries.set(key(code), { user: owner.sub, projectId, areaId, label: sessionLabel, revision, until })
    return c.json({ ...selection, code, expiresAt: new Date(until).toISOString() }, 201)
  }
  app.post('/capture/rooms', (c) => handle(c, false))
  app.post('/capture/rooms/join', (c) => handle(c, true))
}
