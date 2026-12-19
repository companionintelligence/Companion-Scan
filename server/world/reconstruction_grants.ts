/** Separate from fact MCP. One editor-issued, short-lived capability permits
 * exactly one existing scan and operation. No input bytes or file paths leave
 * this API. Restart invalidates grants, not the world's persisted jobs. */
import { Hono, type Context } from 'hono'
import { photoSessionMatches } from '../photo_session.ts'
import { belongsToWorldProject, scanProjectId } from './world_membership.ts'
import { readTextCapped } from '../wp-a-body.ts'
import { randomBytes } from 'node:crypto'
import { activeMemberForToken, worldRequestTokens } from './world_access.ts'
import type { WorldProject, WorldJob, ScanManifest } from '../../src/world/types.ts'

type Operation = 'room-reconstruct' | 'splat-train'
type Grant = {
  slug:string; worldId:string; issuer:string; scanId:string; fingerprint:string
  operation:Operation; expires:number; jobId?:string; owned?:boolean
  submitting?:Promise<WorldJob|null>
}
type Host = {
  get(slug:string):Promise<WorldProject|null|undefined>
  edit(slug:string, mutate:(world:WorldProject)=>Promise<WorldJob|null>):Promise<WorldJob|null>
  fingerprint(scan:ScanManifest, world:WorldProject):Promise<{key:string; frames:number}|null>
  queue(world:WorldProject, type:Operation, scanId:string):{job:WorldJob; created:boolean}
  start(slug:string, jobId:string):Promise<void>
  cancel(slug:string, jobId:string):Promise<void>
  scope:string
  now?:()=>number
}
// A queue delay or a long fit must not consume the client's entire status
// window. Once submitted, a grant can only refer to its persisted job.
const TRACKING_MS = 24 * 60 * 60_000
// During a Place handover the old manifest can outlive the sidecar filing.
// Require a two-way session link before reading the keyframe log.
export async function currentReconstructionSource(world:WorldProject, scan:ScanManifest,
  meta:Record<string,unknown>|null, dir:string) {
  if (!meta || !scan.sessionId || meta.sessionId !== scan.sessionId ||
      !belongsToWorldProject(world.projectId ?? null, scanProjectId(meta))) return false
  return meta.source !== 'quest-passthrough' || await photoSessionMatches(dir, scan, meta)
}

export async function verifyReconstructionInput(scan:ScanManifest, payload:WorldJob['payload'],
  fingerprint:(scan:ScanManifest)=>ReturnType<Host['fingerprint']>) {
  const expected = payload?.['reconstructionFingerprint']
  if (expected === undefined) return // ordinary jobs have no quoted revision
  if (typeof expected !== 'string' || (await fingerprint(scan))?.key !== expected)
    throw Error('The quoted scan changed while waiting for a worker. Request a new quote.')
}

const CANCELLED = 'Cancelled by the reconstruction client.'
export function reconstructionGrants(host:Host) {
  const grants = new Map<string,Grant>()
  const api = new Hono()
  const now = host.now ?? Date.now
  const bearer = (c:Context) => worldRequestTokens(null,c.req.header('authorization'))[0]
  const editor = (role:string) => role === 'owner' || role === 'editor'
  const scoped = (w:WorldProject, g:Grant) => {
    const member = w.members.find(m => m.memberId === g.issuer)
    return g.expires > now() && w.worldId === g.worldId && w.shareSlug === g.slug && member &&
      editor(member.role) && activeMemberForToken(w,member.token,now()) === member &&
      w.scans.some(s => s.scanId === g.scanId)
  }
  const read = async (c:Context) => {
    const g = grants.get(bearer(c))
    if (!g || g.slug !== c.req.param('slug') || g.expires <= now()) return
    const w = await host.get(g.slug)
    if (w && scoped(w,g)) return {g,w}
  }
  function summary(j:WorldJob) {
    const terminal = j.status === 'completed' || j.status === 'failed'
    return { jobId:j.jobId, operation:j.type, status:j.error === CANCELLED ? 'cancelled' :
      j.outcome === 'skipped' ? 'skipped' : j.status, progress:j.progress, updatedAt:j.updatedAt, terminal }
  }
  api.use('/:slug/compute/*',async(c,next) => {
    c.header('Cache-Control','no-store')
    if (c.req.query('token') != null) return c.json({error:'Use a bearer credential.'},400)
    await next()
  })
  api.post('/:slug/compute/quote',async c => {
    const slug = c.req.param('slug')
    const w = await host.get(slug)
    const m = w && activeMemberForToken(w,bearer(c),now())
    if (!w || !m || !editor(m.role)) return c.json({error:'An active Place editor key is required.'},403)
    const raw = await readTextCapped(c.req.raw, 2048).catch(()=>null)
    if (raw === null) return c.json({error:'Quote request too large.'},413)
    let body
    try { body = JSON.parse(raw) } catch { return c.json({error:'Expected a JSON request.'},400) }
    const operation = body?.operation
    if (!body || !['room-reconstruct','splat-train'].includes(operation) || typeof body.scanId !== 'string' ||
      Object.keys(body).some(k => k !== 'operation' && k !== 'scanId')) return c.json({error:'Choose one scan and operation.'},400)
    const scan = w.scans.find(s=>s.scanId === body.scanId)
    if (!scan || !scan.sessionId) return c.json({error:'Missing scan session.'},404)
    const input = await host.fingerprint(scan,w)
    if (!input || input.frames < 1) return c.json({error:'No saved frames.'},409)
    for (const [k,v] of grants) if (!v.submitting && v.expires <= now()) grants.delete(k)
    if (grants.size >= 256) return c.json({error:'Too many active quotes.'},429)
    const key = 'fit_'+randomBytes(32).toString('base64url')
    const expires = now()+30*60_000
    grants.set(key,{slug, worldId:w.worldId,issuer:m.memberId,scanId:scan.scanId,operation,
      fingerprint:input.key,expires})
    return c.json({capability:key,expires,operation,frames:input.frames, jobs:1, execution:host.scope,
      checkViews:operation === 'splat-train', cost:null, autoFinish:operation === 'splat-train' && process.env.SPLAT_FINISH_AUTO !== '0'})
  })
  async function submit(g:Grant) {
    let created = false
    const job = await host.edit(g.slug,async w => {
      if (!scoped(w,g)) return null
      const scan = w.scans.find(s=>s.scanId === g.scanId)
      if (!scan || (await host.fingerprint(scan,w))?.key !== g.fingerprint || !scoped(w,g)) return null
      const queued = host.queue(w,g.operation,g.scanId)
      created = queued.created
      // Attaching to another revision (or to an ordinary, unbound job)
      // would lose the dispatch-time revision check.
      if (created) queued.job.payload = {...queued.job.payload,reconstructionFingerprint:g.fingerprint}
      else if (queued.job.payload?.['reconstructionFingerprint'] !== g.fingerprint) return null
      return queued.job
    })
    if (!job) return null
    // Commit the binding only after the world write succeeded. A failed
    // write can then be retried with the same unconsumed quote.
    g.jobId = job.jobId
    g.owned = created
    g.expires = now() + TRACKING_MS
    if (created) await host.start(g.slug,job.jobId)
    return job
  }
  api.post('/:slug/compute/submit',async c => {
    const grant = await read(c)
    if (!grant) return c.json({error:'Missing or expired quote.'},403)
    const {g,w} = grant
    const first = !g.jobId && !g.submitting
    if (first) g.submitting = submit(g).finally(()=>{delete g.submitting})
    const job = g.submitting ? await g.submitting :
      w.jobs.find(j=>j.jobId===g.jobId && j.scanId===g.scanId && j.type===g.operation)
    if (!job) return c.json({error:'The input changed or the job expired. Request a new quote.'},409)
    const created = first && g.owned
    return c.json({...summary(job),deduped:!created,cancellable:g.owned && !summary(job).terminal,
      expires:g.expires},created?202:200)
  })
  api.get('/:slug/compute/:action',async c => {
    const grant = await read(c)
    if (!grant) return c.json({error:'Missing or expired quote.'},403)
    const job = grant.w.jobs.find(j=>j.jobId===grant.g.jobId && j.scanId===grant.g.scanId)
    if (!job) return c.json({error:'No submitted job.'},404)
    const state = summary(job)
    if (c.req.param('action') === 'status') return c.json(state)
    if (c.req.param('action') !== 'events') return c.notFound()
    // A finite SSE response reconnects with fresh authorization on every tick.
    if (state.terminal && c.req.header('last-event-id') === job.jobId) return c.body(null,204)
    c.header('Content-Type','text/event-stream')
    return c.body('retry: 1500\n'+(state.terminal?'id: '+job.jobId+'\n':'')+
      'event: '+(state.terminal?'complete':'progress')+'\ndata: '+JSON.stringify(state)+'\n\n')
  })
  api.post('/:slug/compute/cancel',async c => {
    const grant = await read(c)
    if (!grant) return c.json({error:'Missing or expired quote.'},403)
    const {g} = grant
    if (!g.owned || !g.jobId) return c.json({error:'Only the submitting quote may cancel its job.'},409)
    const stopped = await host.edit(g.slug,async w => {
      if (!scoped(w,g)) return null
      const job = w.jobs.find(j=>j.jobId === g.jobId && j.type === g.operation && j.scanId === g.scanId)
      if (!job || summary(job).terminal || job.payload?.reconstructionPublishing === true) return null
      job.status = 'failed'
      job.error = job.result = CANCELLED
      job.updatedAt = new Date(now()).toISOString()
      return job
    })
    if (!stopped) return c.json({error:'No active job.'},409)
    await host.cancel(g.slug,stopped.jobId)
    return c.json(summary(stopped))
  })
  return api
}
