/** A coordinator uses an operator-enrolled roster only. No discovery, redirects,
 * forwarded Hub credentials, public addresses, or user-selected destinations. */
import * as fs from 'node:fs/promises'
import { request } from 'node:https'
import { checkServerIdentity } from 'node:tls'
import { X509Certificate } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { isIP } from 'node:net'
import { join } from 'node:path'
import { budgetFromEnv } from '../run_with_deadline.ts'
import { preparePacket, receivePacket, type Source, type Stage } from './transfer.ts'

import { StageWindow } from '../stage_metrics.ts'

const stages = { colmap:new StageWindow(), brush:new StageWindow(), masks:new StageWindow() }
export async function computeStatus() {
  const root=process.env.SCAN_COMPUTE_DIR
  const summary={ colmap:stages.colmap.stats(), brush:stages.brush.stats(), maskTransfers:stages.masks.stats() }
  if (!root) return { configured:false, roster:'off', workers:[], ...summary }
  try {
    const peers=readRoster(await fs.readFile(join(root,'pool.json'),'utf8'))
    const workers=peers.map((p,i)=>({
      slot:i+1, stages:p.stages, state:busy.has(p.name)?'busy':(retry.get(p.name)??0)>Date.now()?'cooldown':'idle',
    }))
    return {configured:true, roster:'loaded', workers, ...summary}
  } catch { return { configured:true, roster:'unavailable', workers:[], ...summary } }
}

interface Peer { name: string; ip: string; stages: Stage[] }
export function readRoster(text: string): Peer[] {
  const rows = JSON.parse(text)
  const names = new Set<string>()
  const ips = new Set<string>()
  if (!Array.isArray(rows) || rows.length > 32) throw Error('Invalid pool')
  for (const row of rows) {
    const { name, ip, stages } = row
    if (typeof name !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(name) || names.has(name) ||
      typeof ip !== 'string' || isIP(ip) !== 4 || !/^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip) ||
      ips.has(ip) || !Array.isArray(stages) ||
      !stages.every((stage) => stage === 'colmap' || stage === 'brush' || stage === 'masks')) throw Error('Invalid worker')
    names.add(name)
    ips.add(ip)
  }
  return rows
}

const busy = new Set<string>()
const retry = new Map<string, number>()
let cursor = 0
async function connect(root: string, peer: Peer) {
  const [ca, cert, key] = await Promise.all([peer.name + '.crt', 'tls/peer.crt', 'tls/peer.key']
    .map((p) => fs.readFile(join(root, p))))
  const expected = new X509Certificate(ca).raw
  return {
    host: peer.ip, port: 18761, servername: peer.name + '.scan.internal',
    agent: false as const, ca, cert, key, minVersion: 'TLSv1.3' as const, rejectUnauthorized: true,
    checkServerIdentity: (name: string, leaf: Parameters<typeof checkServerIdentity>[1]) =>
      leaf.raw?.equals(expected) ? checkServerIdentity(name, leaf) : Error('Unrecognized worker'),
  }
}

async function ready(options: Awaited<ReturnType<typeof connect>>, stage: Stage, signal: AbortSignal) {
  return new Promise<boolean>((resolve, reject) => {
    const req = request({ ...options, signal, method: 'GET', path: '/ready', headers: { 'X-Scan-Stage': stage } }, (res) => {
      res.resume()
      resolve(res.statusCode === 204)
    })
    req.on('error', reject)
    req.end()
  })
}

async function submit(options: Awaited<ReturnType<typeof connect>>, stage: Stage, dest: string,
  body: Awaited<ReturnType<typeof preparePacket>>, signal: AbortSignal) {
  const req = request({
    ...options, signal, method: 'POST', path: '/' + stage,
    headers: { 'Content-Length': body.length, 'Content-Type': 'application/octet-stream' },
  })
  try {
    const response = new Promise<IncomingMessage>((resolve, reject) => {
      req.once('response', resolve)
      req.on('error', reject)
    })
    const [res] = await Promise.all([response, body.send(req, signal)])
    if (res.statusCode !== 200) { res.destroy(); throw Error('Worker failed') }
    return await receivePacket(res, dest, stage, 'outputs', signal)
  } finally {
    req.destroy()
  }
}

/** Called with private scratch storage. The caller validates the result before
 * publishing it and discards the scratch tree on any error. A cancelling job
 * must never start a second copy locally. */
export async function dispatch(stage: Stage, options: Record<string, unknown>, sources: Source[],
  dest: string, cancel?: AbortSignal) {
  const root = process.env.SCAN_COMPUTE_DIR
  cancel?.throwIfAborted()
  if (!root) return null
  const roster = readRoster(await fs.readFile(join(root, 'pool.json'), 'utf8')).filter((p) => p.stages.includes(stage))
  const start = cursor++ % Math.max(1, roster.length)
  const timeout = AbortSignal.timeout(5000)
  const preflight = cancel ? AbortSignal.any([timeout, cancel]) : timeout
  const started = Date.now()
  for (let i = 0; i < roster.length && !preflight.aborted; i++) {
    const peer = roster[(start + i) % roster.length]
    if (busy.has(peer.name) || (retry.get(peer.name) ?? 0) > Date.now()) continue
    busy.add(peer.name)
    let sent = false
    try {
      const conn = await connect(root, peer)
      const probe = AbortSignal.any([preflight, AbortSignal.timeout(1500)])
      if (!await ready(conn, stage, probe)) continue
      // Keep the peer reservation bounded while inspecting local files. Never
      // start a POST after cancellation or charge this time to a healthy peer.
      const body = await preparePacket(stage, 'inputs', options, sources, preflight).catch(() => null)
      if (!body || preflight.aborted) {
        cancel?.throwIfAborted()
        return null
      }
      const ceiling = stage === 'masks' ? 90_000 : stage === 'colmap' ? 90 * 60_000 : 3 * 3600_000
      const budget = budgetFromEnv(stage === 'masks' ? 'SCAN_MASK_PEER_TIMEOUT_MS' : stage === 'colmap' ? 'COLMAP_TIMEOUT_MS' : 'BRUSH_TIMEOUT_MS', ceiling)
      const limit = AbortSignal.timeout(Math.min(ceiling, budget))
      const signal = cancel ? AbortSignal.any([limit, cancel]) : limit
      sent = true
      const result = await stages[stage].measure(() => submit(conn, stage, dest, body, signal))
      signal.throwIfAborted()
      // Transfer alone cannot prove which engine produced the accepted geometry.
      return {
        packet: result,
        accepted: () => console.log('[compute]', stage, 'served by', peer.name, 'in', Date.now() - started, 'ms'),
      }
    } catch {
      cancel?.throwIfAborted()
      retry.set(peer.name, Date.now() + 30_000)
      console.warn('[compute]', stage, peer.name, sent ? 'job failed' : 'unavailable')
      // Don't scatter one failed upload across the entire pool.
      if (sent) break
    } finally { busy.delete(peer.name) }
  }
  cancel?.throwIfAborted()
  return null
}

let localTail: Promise<void> = Promise.resolve()
/** Preserve the previous GPU concurrency limit when several remote jobs
 * simultaneously fall back to this coordinator's single Brush device. */
export async function localTrainer<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted()
  if (!process.env.SCAN_COMPUTE_DIR) return run()
  const previous = localTail
  let release!: () => void
  const turn = new Promise<void>((done) => { release = done })
  localTail = previous.then(() => turn)
  let onAbort: (() => void) | undefined
  try {
    if (signal) {
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason)
        signal.addEventListener('abort', onAbort, { once: true })
      })
      await Promise.race([previous, aborted])
    } else {
      await previous
    }
    signal?.throwIfAborted()
    return await run()
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort)
    release()
  }
}
