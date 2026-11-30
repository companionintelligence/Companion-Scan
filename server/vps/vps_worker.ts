/**
 * The private OpenVPS worker, as the Scan server reaches it (ADR 0018 decisions 7 and 8; wave 22 ticket 0001).
 *
 * The worker is subsystems/vps-worker: OpenVPS MapLocalizer and the HLOC build scripts at the pin, patched, behind one
 * small service. This module is its client, and the rules the map jobs and the localize route share (0002, 0003, 0005):
 *
 *  - `vpsWorkerConfig`: VPS_WORKER_URL, resolved once, `opts ?? env`. An http(s) URL, its trailing slashes stripped. One
 *    with a user name or password is refused, and so is one with a query or a fragment, since paths are added to it. There
 *    is no worker token (Q2): the worker answers this server alone because of where it is, on a private Docker network
 *    only this server's container joins (Q6, subsystems/vps-worker/docker/compose.yaml).
 *  - `fetchWorkerHealth`: never throws. Unset, invalid, or not answering `/health` is `skipped` with
 *    VPS_WORKER_REMEDIATION; a 500, or a body that is not VpsWorkerHealth, is an `error`.
 *  - `workerPinProblem`: another commit, a missing patch or the missing profile, in words, or null. A job fails on it.
 *  - `vpsWorkerSkipFields`: what a job that skips commits, so `jobSkip` (src/shared/capture-review.ts) reads it back.
 *  - `createVpsWorkerClient`: `health`, and `removeMap`, the worker's half of a map's deletion (0004).
 *  - the worker's wire shapes, which 0002 and 0003 use.
 *
 * Copied in shape from server/person4d/person_4d.ts (ADR 0001): the setting resolved once, a `_fetch` seam, nothing
 * thrown into the server, and an unset or unreachable worker `skipped` with a remediation. The capability report's
 * `vps-worker` row (server/capabilities.ts) reads the same setting through `vpsWorkerConfig` and prints its origin only.
 */
import { type EnvReader, readEnv } from '../exec_probe.ts'

/** The reason an unset VPS_WORKER_URL gives. */
export const VPS_WORKER_UNSET = 'VPS_WORKER_URL is not set'

/** What fixes an unconfigured worker. The capability report's `vps-worker` row prints the same sentence. */
export const VPS_WORKER_REMEDIATION =
  'Set VPS_WORKER_URL to the private OpenVPS worker (subsystems/vps-worker, on an NVIDIA GPU), on a network that only ' +
  'this server reaches — see subsystems/vps-worker/README.md'

/** The pin, as subsystems/vps-worker/pin.json writes it once (tests/unit/server/vps_worker.test.ts holds the two equal). */
export interface VpsWorkerPin {
  readonly upstream: { readonly openvps: string; readonly hloc: string }
  readonly python: { readonly pycolmap: string; readonly torch: string }
  /** Patch ids, in the order they are applied. */
  readonly patches: readonly string[]
  readonly profiles: ReadonlyArray<{ readonly features: string; readonly matcher: string; readonly retrieval: string; readonly pairs: string }>
  readonly licence: { readonly superpoint: 'non-commercial-research' }
}

export const VPS_WORKER_PIN: VpsWorkerPin = {
  upstream: {
    openvps: 'dd8df87d756e1417a66d4ea76c19c18cb02d8812',
    hloc: 'c13273bd0ecc2917a35910fd843712a1c6243193',
  },
  python: { pycolmap: '3.13', torch: '2.4.1' },
  patches: ['inliers', 'no-anchor-no-geopose', 'reload-on-transform-change', 'retrieval-consistent', 'triangulate-from-prior'],
  profiles: [{ features: 'superpoint_aachen', matcher: 'superpoint+lightglue', retrieval: 'netvlad', pairs: 'from_poses' }],
  licence: { superpoint: 'non-commercial-research' },
}

/** A map id the worker takes as `:rev`: no dot, since MapLocalizer names a map by its folder's stem, which stops at one. */
export const VPS_MAP_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/

/** How long `/health` may take before the worker counts as not answering. A probe, not a stage. Untuned. */
export const VPS_WORKER_HEALTH_TIMEOUT_MS = 10_000
/** How long a removal may take: it stops a running build first, then unloads the map and removes its folder. Untuned. */
export const VPS_WORKER_REMOVE_TIMEOUT_MS = 60_000

// ── The worker's wire shapes ─────────────────────────────────────────────────

export type VpsWorkerConfig = { ok: true; url: string } | { ok: false; skippedReason: string; remediation: string }

export interface VpsWorkerHealth {
  status: 'ok'; service: 'vps-worker'; stub: boolean
  upstream: { openvps: string; hloc: string }                        // full commits, as pin.json
  patches: string[]                                                  // applied ids, in pin.json's order
  profiles: Array<{ features: string; matcher: string; retrieval: string | null }>
  licence: { superpoint: 'non-commercial-research' }
  localizer: { ready: boolean; loadedMaps: number; maxLoadedMaps: number }   // a count, never the map ids
  gpu: { cuda: boolean; name: string | null }
}

export type MapFileName = 'config.yaml' | 'transform.json' | 'build.json' | 'cameras.bin' | 'images.bin'
  | 'points3D.bin' | 'features.h5' | 'global_features.h5'

/** Every MapFileName, in the order `/files` lists them. */
export const MAP_FILE_NAMES: readonly MapFileName[] = [
  'config.yaml', 'transform.json', 'build.json', 'cameras.bin', 'images.bin', 'points3D.bin', 'features.h5', 'global_features.h5',
]

export interface BuildRequest {
  images: Array<{ name: string; sha256: string }>    // '<sessionId>/kf-NNNNN.jpg', as the prior's images.bin names it
  model: Array<{ name: 'cameras.bin' | 'images.bin' | 'points3D.bin'; sha256: string }>
  features: 'superpoint_aachen'; matcher: 'superpoint+lightglue'; retrieval: 'netvlad'; pairs: 'from_poses'
}

export interface MapStatus {
  status: 'receiving' | 'running' | 'ok' | 'error' | 'skipped'; progress: number; error?: string; remediation?: string
  stage: 'prior' | 'features' | 'pairs' | 'matches' | 'model' | 'retrieval' | 'publish' | null
}

export interface MapFiles { files: Array<{ name: MapFileName; bytes: number; sha256: string }> }

export interface WorkerBuildRecord extends Pick<VpsWorkerHealth, 'upstream' | 'patches'> {   // build.json
  features: string; matcher: string; retrieval: string | null; pairs: string; elapsedMs: number
  preprocessing: { features: Record<string, unknown>; retrieval: Record<string, unknown> | null }  // HLOC's own confs
  counts: { images: number; registered: number; points3D: number }
}

export interface LocalizeQuality { inliers: number; reprojectionErrorPx: number; matches: number }  // answer.quality[i]

// ── The setting ──────────────────────────────────────────────────────────────

/**
 * VPS_WORKER_URL, checked. `opts.url` wins over the environment. Unset, or not a URL this module can add paths to, is
 * `ok: false` with the reason and VPS_WORKER_REMEDIATION. The reason never repeats the value, which could hold a password.
 */
export function vpsWorkerConfig(opts: { url?: string | null; env?: EnvReader } = {}): VpsWorkerConfig {
  const raw = (opts.url ?? (opts.env ?? readEnv)('VPS_WORKER_URL') ?? '').trim()
  const refused = (skippedReason: string): VpsWorkerConfig => ({ ok: false, skippedReason, remediation: VPS_WORKER_REMEDIATION })
  if (!raw) return refused(VPS_WORKER_UNSET)
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return refused('VPS_WORKER_URL is not an http(s) URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return refused('VPS_WORKER_URL is not an http(s) URL')
  if (url.username || url.password) {
    return refused('VPS_WORKER_URL holds a user name or password, and is refused: the worker takes no credential')
  }
  if (url.search || url.hash) return refused('VPS_WORKER_URL has a query or a fragment; it is the worker\'s base address only')
  return { ok: true, url: `${url.origin}${url.pathname.replace(/\/+$/, '')}` }
}

// ── Health ───────────────────────────────────────────────────────────────────

export type VpsWorkerHealthResult =
  | { status: 'ok'; health: VpsWorkerHealth }
  | { status: 'skipped'; skippedReason: string; remediation: string }
  | { status: 'error'; error: string }

/**
 * Asks the worker's `/health`. Never throws. Unset or invalid (`config.ok` false) and no answer (refused, unreachable,
 * timed out) are `skipped` with VPS_WORKER_REMEDIATION, as a missing GPU tool is; an answer that is not ok, not JSON or not
 * VpsWorkerHealth is an `error`. It sends no credential. The pin is checked apart, with `workerPinProblem`.
 */
export async function fetchWorkerHealth(
  config: VpsWorkerConfig,
  opts: { _fetch?: typeof fetch; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<VpsWorkerHealthResult> {
  if (!config.ok) return { status: 'skipped', skippedReason: config.skippedReason, remediation: config.remediation }
  const doFetch = opts._fetch ?? fetch
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? VPS_WORKER_HEALTH_TIMEOUT_MS)
  let res: Response
  try {
    res = await doFetch(`${config.url}/health`, { signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout })
  } catch {
    if (opts.signal?.aborted) return { status: 'error', error: 'stopped before the VPS worker answered' }
    return {
      status: 'skipped',
      skippedReason: `the VPS worker did not answer at ${new URL(config.url).origin}`,
      remediation: VPS_WORKER_REMEDIATION,
    }
  }
  try {
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      return { status: 'error', error: `the VPS worker answered HTTP ${res.status} to /health` }
    }
    let body: unknown
    try {
      body = await res.json()
    } catch {
      return { status: 'error', error: 'the VPS worker\'s /health answer is not JSON' }
    }
    const parsed = parseVpsWorkerHealth(body)
    return parsed.ok
      ? { status: 'ok', health: parsed.health }
      : { status: 'error', error: `the VPS worker's /health answer is malformed (${parsed.problem})` }
  } catch (err) {
    return { status: 'error', error: `the VPS worker's /health answer could not be read: ${err instanceof Error ? err.message : String(err)}` }
  }
}

/** A `/health` body, checked field by field and copied, or the first field that is wrong. */
export function parseVpsWorkerHealth(body: unknown): { ok: true; health: VpsWorkerHealth } | { ok: false; problem: string } {
  const bad = (problem: string) => ({ ok: false as const, problem })
  if (!isRecord(body)) return bad('not an object')
  if (body['status'] !== 'ok' || body['service'] !== 'vps-worker') return bad('not the VPS worker\'s status')
  const { stub, upstream, patches, profiles, licence, localizer, gpu } = body
  if (typeof stub !== 'boolean') return bad('stub')
  if (!isRecord(upstream) || typeof upstream['openvps'] !== 'string' || typeof upstream['hloc'] !== 'string') return bad('upstream')
  if (!Array.isArray(patches) || !patches.every((id) => typeof id === 'string')) return bad('patches')
  if (!Array.isArray(profiles) || !profiles.every((p) => isRecord(p) && typeof p['features'] === 'string'
    && typeof p['matcher'] === 'string' && (typeof p['retrieval'] === 'string' || p['retrieval'] === null))) return bad('profiles')
  if (!isRecord(licence) || licence['superpoint'] !== 'non-commercial-research') return bad('licence')
  if (!isRecord(localizer) || typeof localizer['ready'] !== 'boolean' || !isCount(localizer['loadedMaps'])
    || !isCount(localizer['maxLoadedMaps'])) return bad('localizer')
  if (!isRecord(gpu) || typeof gpu['cuda'] !== 'boolean' || !(typeof gpu['name'] === 'string' || gpu['name'] === null)) return bad('gpu')
  return {
    ok: true,
    health: {
      status: 'ok',
      service: 'vps-worker',
      stub,
      upstream: { openvps: upstream['openvps'] as string, hloc: upstream['hloc'] as string },
      patches: [...patches] as string[],
      profiles: (profiles as Array<Record<string, unknown>>).map((p) => ({
        features: p['features'] as string,
        matcher: p['matcher'] as string,
        retrieval: p['retrieval'] as string | null,
      })),
      licence: { superpoint: 'non-commercial-research' },
      localizer: {
        ready: localizer['ready'] as boolean,
        loadedMaps: localizer['loadedMaps'] as number,
        maxLoadedMaps: localizer['maxLoadedMaps'] as number,
      },
      gpu: { cuda: gpu['cuda'] as boolean, name: gpu['name'] as string | null },
    },
  }
}

/**
 * Whether the worker is the pinned one, in words: every commit it runs that is not the pin's, every patch it lacks or
 * carries besides them, patches in another order, and the profile it does not offer. Null when it is the pin.
 */
export function workerPinProblem(
  health: Pick<VpsWorkerHealth, 'upstream' | 'patches' | 'profiles'>,
  pin: VpsWorkerPin = VPS_WORKER_PIN,
): string | null {
  const problems: string[] = []
  for (const [key, name] of [['openvps', 'OpenVPS'], ['hloc', 'HLOC']] as const) {
    const runs = health.upstream[key]
    if (runs !== pin.upstream[key]) {
      problems.push(runs ? `it runs ${name} at ${runs}, not the pinned ${pin.upstream[key]}` : `it names no ${name} commit`)
    }
  }
  const missing = pin.patches.filter((id) => !health.patches.includes(id))
  if (missing.length > 0) problems.push(`it lacks the patch${missing.length === 1 ? '' : 'es'} ${missing.join(', ')}`)
  const extra = health.patches.filter((id) => !pin.patches.includes(id))
  if (extra.length > 0) problems.push(`it carries ${extra.join(', ')}, which the pin does not name`)
  if (missing.length === 0 && extra.length === 0 && health.patches.join('\n') !== pin.patches.join('\n')) {
    problems.push('it applies the patches in another order than the pin')
  }
  for (const want of pin.profiles) {
    const offered = health.profiles.some((p) => p.features === want.features && p.matcher === want.matcher && p.retrieval === want.retrieval)
    if (!offered) problems.push(`it does not build ${want.features} + ${want.matcher} + ${want.retrieval}`)
  }
  return problems.length > 0 ? `The VPS worker is not the pinned one: ${problems.join('; ')}.` : null
}

/**
 * What the capability report's `vps-worker` row says of an answer: stub mode, or the GPU MapLocalizer computes on; the
 * SuperPoint licence; and the pin problem, if any.
 */
export function describeWorkerHealth(body: unknown): string {
  const parsed = parseVpsWorkerHealth(body)
  if (!parsed.ok) return `answered, but not as the VPS worker does (${parsed.problem})`
  const { stub, gpu, localizer, licence } = parsed.health
  const where = stub
    ? 'answered (stub mode: no GPU, placeholder maps)'
    : !localizer.ready
      ? 'answered, MapLocalizer still starting'
      : gpu.cuda
        ? `answered on ${gpu.name ?? 'a CUDA GPU'}, ${localizer.loadedMaps} of ${localizer.maxLoadedMaps} maps loaded`
        : 'answered, but MapLocalizer sees no CUDA GPU'
  const problem = workerPinProblem(parsed.health)
  return `${where}; SuperPoint weights: ${licence.superpoint} licence${problem ? `. ${problem}` : ''}`
}

// ── The skip contract ────────────────────────────────────────────────────────

/**
 * What a job commits when the worker is not there: status `completed`, a `<type>-skip` artifact with `skippedReason` and
 * `remediation`, and a result `<what> skipped: <reason> — <remediation>`, which `SKIP_RESULT_RE` and `jobSkip`
 * (src/shared/capture-review.ts) read back. `what` names the job in a few words, with no colon.
 */
export function vpsWorkerSkipFields(
  what: string,
  artifactType: `${string}-skip`,
  skip: { skippedReason: string; remediation: string },
): {
  status: 'completed'
  progress: number
  result: string
  artifacts: Array<{ type: string; label: string; metadata: Record<string, unknown> }>
} {
  return {
    status: 'completed',
    progress: 1,
    result: `${what} skipped: ${skip.skippedReason} — ${skip.remediation}`,
    artifacts: [{
      type: artifactType,
      label: 'VPS worker setup required',
      metadata: { skippedReason: skip.skippedReason, remediation: skip.remediation },
    }],
  }
}

// ── The client ───────────────────────────────────────────────────────────────

export interface VpsWorkerClient {
  readonly config: VpsWorkerConfig
  health(signal?: AbortSignal): Promise<VpsWorkerHealthResult>
  /**
   * `DELETE /maps/:rev`: the worker stops the map's build, unloads it and removes its folder. Resolves `removed` when the
   * worker held it, `absent` when it did not and `unconfigured` when no worker is set; throws when the worker could not be
   * asked, refused or timed out, so a deletion is never reported done when it is not (0004's `VpsWorkerMaps`).
   */
  removeMap(mapId: string): Promise<'removed' | 'absent' | 'unconfigured'>
}

/** The worker's client. It sends no credential: the network is the access control (Q2). */
export function createVpsWorkerClient(
  config: VpsWorkerConfig = vpsWorkerConfig(),
  opts: { _fetch?: typeof fetch; timeoutMs?: number } = {},
): VpsWorkerClient {
  // server/main.ts hands this client to the map deletion (`vpsMapDeletion.worker`, ticket 0004's VpsWorkerMaps).
  const doFetch = opts._fetch ?? fetch
  return {
    config,
    health: (signal) => fetchWorkerHealth(config, { _fetch: doFetch, ...(signal ? { signal } : {}) }),
    async removeMap(mapId) {
      if (!config.ok) return 'unconfigured'
      if (!VPS_MAP_ID_RE.test(mapId)) throw new Error('not a map id the VPS worker takes')
      const res = await doFetch(`${config.url}/maps/${encodeURIComponent(mapId)}`, {
        method: 'DELETE',
        signal: AbortSignal.timeout(opts.timeoutMs ?? VPS_WORKER_REMOVE_TIMEOUT_MS),
      })
      if (!res.ok) {
        await res.body?.cancel().catch(() => {})
        throw new Error(`the VPS worker did not remove the map (HTTP ${res.status})`)
      }
      const body: unknown = await res.json().catch(() => null)
      const removed = isRecord(body) ? body['removed'] : undefined
      if (typeof removed !== 'boolean') throw new Error('the VPS worker answered a removal without saying whether it held the map')
      return removed ? 'removed' : 'absent'
    },
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}
