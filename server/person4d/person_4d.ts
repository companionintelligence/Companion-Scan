/**
 * 4D person reconstruction driver — the appliance's half.
 *
 * Every other pipeline driver in this repo spawns a local binary. This one does
 * not, and the reason is measured rather than stylistic: 4DAnyone needs **43.3
 * GiB of peak CUDA allocation** and 8–26 minutes per clip. The largest device on
 * this fleet is a 23.98 GiB ROCm card, diffusion inference does not shard across
 * two of them, and the stack is CUDA. So the work happens in
 * `subsystems/4d-capture/` on a machine that can host it, and this module
 * submits, polls, and ingests.
 *
 * The house contract is otherwise unchanged, and is deliberately copied from
 * `server/splat/splat_train.ts`:
 *
 *  - every knob resolves `opts.x ?? process.env.X ?? DEFAULT`, once
 *  - `buildSubmitRequest()` is pure, so it unit-tests without a network
 *  - a `_fetch` injection point for tests
 *  - a manifest is written on **every** path, including skip and error
 *  - an unconfigured or unreachable subsystem is `'skipped'` with a
 *    `remediation` string, never `'error'` — the appliance must not break
 *    because no GPU host is attached, exactly as `BRUSH_BIN` and
 *    `LINGBOT_MAP_*` already behave
 *  - it never throws into the server
 *
 * ## Idempotence is mandatory here
 *
 * `recoverStuckWorldJobs` requeues every in-flight job on boot, whatever its
 * type (ADR 0003), until the server has stopped in it MAX_INTERRUPTED_RUNS
 * times. For a local job that only costs time. For a remote GPU job it costs
 * money, twice. So submission is keyed on `takeId` and re-attaches to an
 * existing remote job rather than starting a second one.
 *
 * See docs/factory/10-4d-person-capture/0005-frame-set-contract-and-job.md.
 */
import type { Person4DManifest } from '../../src/world/manifests.ts'
import { abortReasonOf, budgetFromEnv, describeBudget, intFromEnv, writeRunnerManifest } from '../run_with_deadline.ts'
import * as fs from 'node:fs/promises'

export interface Person4DClip {
  clientId: string | null
  /**
   * URL the subsystem fetches the clip from — reachable on the tailnet. It
   * fetches with `Authorization: Bearer <FDANYONE_TOKEN>` and Range requests,
   * following Content-Range (the clip route sends at most 8 MiB per 206).
   */
  url: string
  mimeType: string
  /** The pose track recorded beside the clip, fetched with the same token. */
  poseTrackUrl: string | null
  /** The member's TakeSync record, passed through verbatim. Never defaulted. */
  sync: unknown
  /**
   * The clip's length in ms, when known. The subsystem prefers the pose track's
   * own `durationMs` and then ffprobe, so this is the last resort, not a claim.
   */
  durationMs?: number | null
  /**
   * The member scan's session-to-Place matrix (`ScanManifest.localToWorld`,
   * column-major), for a member that is in the Place frame. Pose-track poses
   * are in each phone's own session frame; this is what puts N phones in one,
   * so a clip without it cannot be one of a multi-camera take's views.
   */
  localToWorld?: number[] | null
}

export interface Person4DParams {
  host: string
  token: string | null
  viewsPerLayer: number
  timestepFps: number
  pollIntervalMs: number
  /** Hard stop on polling, so a wedged subsystem cannot hold the pump forever. */
  maxWaitMs: number
  /** Per-request budget for every call to the subsystem, so one hung request ends. */
  requestTimeoutMs: number
}

export interface Person4DOptions {
  takeId: string
  clips: Person4DClip[]
  /** Where frame-NNNNN.sog files land, and where the manifest is written. */
  sequenceDir: string
  manifestPath: string
  host?: string
  token?: string | null
  viewsPerLayer?: number
  timestepFps?: number
  pollIntervalMs?: number
  maxWaitMs?: number
  requestTimeoutMs?: number
  syncResidualMs?: number
  provenance?: { sessionId?: string; scanId?: string }
  /** Progress callback. Throttled by the caller, not here. */
  onProgress?: (fraction: number, stage: string) => void
  /** Injected for tests. */
  _fetch?: typeof fetch
  /** Injected for tests, so polling does not actually sleep. */
  _sleep?: (ms: number) => Promise<void>
  /**
   * Stops the run when it fires: the job pump passes its job's signal (F-27).
   * Every request is cut short with it, and polling ends. The remote take keeps
   * running on the subsystem, where a later submit re-attaches to it.
   */
  signal?: AbortSignal
}

export interface Person4DResult {
  status: 'ok' | 'skipped' | 'error'
  manifest: Person4DManifest
  /** Trailing log text, for the job's error field. */
  log: string
}

/**
 * What fixes an unconfigured host. The capability report's `fdanyone-host` row
 * prints the same sentence, so the job's hint and the report agree.
 */
export const FDANYONE_HOST_REMEDIATION =
  'Set FDANYONE_HOST to a 4d-capture subsystem (needs a CUDA GPU with ~44 GiB) — see docs/pipelines/4d-person.md'

const DEFAULT_VIEWS_PER_LAYER = 6
const DEFAULT_TIMESTEP_FPS = 5
const DEFAULT_POLL_MS = 15_000
/** 45 min: comfortably past the slowest documented single-clip run. */
const DEFAULT_MAX_WAIT_MS = 45 * 60 * 1000
/**
 * 2 min per request. Covers one frame download on a tailnet, and a hung call
 * still ends well inside the 45-minute wait above. Untuned.
 */
const DEFAULT_REQUEST_TIMEOUT_MS = 2 * 60 * 1000

/** Resolve every knob in one place, `opts ?? env ?? default`. */
export function resolveParams(opts: Person4DOptions): Person4DParams {
  return {
    host: (opts.host ?? process.env.FDANYONE_HOST ?? '').replace(/\/+$/, ''),
    token: opts.token ?? process.env.FDANYONE_TOKEN ?? null,
    viewsPerLayer: opts.viewsPerLayer ?? intFromEnv('FDANYONE_VIEWS_PER_LAYER', DEFAULT_VIEWS_PER_LAYER),
    timestepFps: opts.timestepFps ?? intFromEnv('FDANYONE_TIMESTEP_FPS', DEFAULT_TIMESTEP_FPS),
    // The poll sleep is a setTimeout, so it takes the same budget rule as the request
    // timeout below: capped at the longest timer, and never zero.
    pollIntervalMs: opts.pollIntervalMs ?? budgetFromEnv('FDANYONE_POLL_MS', DEFAULT_POLL_MS),
    maxWaitMs: opts.maxWaitMs ?? intFromEnv('FDANYONE_MAX_WAIT_MS', DEFAULT_MAX_WAIT_MS),
    // budgetFromEnv caps the value at the longest timer. AbortSignal.timeout is
    // a timer, and an oversized one fires at once, which would abort every request.
    requestTimeoutMs: opts.requestTimeoutMs ?? budgetFromEnv('FDANYONE_REQUEST_TIMEOUT_MS', DEFAULT_REQUEST_TIMEOUT_MS),
  }
}

/**
 * 4DAnyone requires `views_per_layer` to be divisible by 4 or 6. Validated
 * here rather than upstream because a bad value fails deep inside the model,
 * minutes into a run, with an error that does not name the cause.
 */
export function isValidViewsPerLayer(n: number): boolean {
  return Number.isInteger(n) && n > 0 && (n % 4 === 0 || n % 6 === 0)
}

/** The submit payload. Pure, so it is testable without a subsystem. */
export function buildSubmitRequest(opts: Person4DOptions, params: Person4DParams) {
  return {
    takeId: opts.takeId,
    clips: opts.clips.map(c => ({
      clientId: c.clientId,
      url: c.url,
      mimeType: c.mimeType,
      poseTrackUrl: c.poseTrackUrl,
      // Passed through exactly as recorded. A take whose members never measured
      // each other must not arrive looking synchronised.
      sync: c.sync ?? null,
      // Null, never a guess: a length of 0 plans no timesteps, and an identity
      // matrix would claim every phone stood at the Place origin.
      durationMs: typeof c.durationMs === 'number' && Number.isFinite(c.durationMs) && c.durationMs > 0 ? c.durationMs : null,
      localToWorld: isMatrix16(c.localToWorld) ? c.localToWorld : null,
    })),
    params: {
      viewsPerLayer: params.viewsPerLayer,
      timestepFps: params.timestepFps,
    },
  }
}

function baseManifest(opts: Person4DOptions, params: Person4DParams): Person4DManifest {
  return {
    schemaVersion: 1,
    tool: '4d-capture',
    status: 'skipped',
    createdAt: new Date().toISOString(),
    takeId: opts.takeId,
    clipCount: opts.clips.length,
    ...(opts.syncResidualMs === undefined ? {} : { syncResidualMs: opts.syncResidualMs }),
    ...(opts.provenance?.sessionId ? { sessionId: opts.provenance.sessionId } : {}),
    ...(opts.provenance?.scanId ? { scanId: opts.provenance.scanId } : {}),
    params: {
      host: params.host || '(unset)',
      viewsPerLayer: params.viewsPerLayer,
      timestepFps: params.timestepFps,
    },
  }
}

async function writeManifest(path: string, manifest: Person4DManifest): Promise<void> {
  // Beside the scan in SCANS_DIR, so creating the directory is safe here.
  await writeRunnerManifest(path, manifest, 'person-4d', { mkdir: true })
}

/**
 * Run a 4D person reconstruction for one take.
 *
 * Never throws. Every failure mode is a `Person4DResult`.
 */
export async function runPerson4D(opts: Person4DOptions): Promise<Person4DResult> {
  const params = resolveParams(opts)
  const manifest = baseManifest(opts, params)
  const doFetch = withJobSignal(opts._fetch ?? fetch, opts.signal)
  const sleep = opts._sleep ?? ((ms: number) => abortableSleep(ms, opts.signal))

  if (opts.clips.length === 0) {
    manifest.status = 'error'
    manifest.error = 'take has no clips'
    await writeManifest(opts.manifestPath, manifest)
    return { status: 'error', manifest, log: 'take has no clips' }
  }

  if (!params.host) {
    manifest.skippedReason = 'FDANYONE_HOST is not set'
    manifest.remediation = FDANYONE_HOST_REMEDIATION
    await writeManifest(opts.manifestPath, manifest)
    return { status: 'skipped', manifest, log: manifest.skippedReason }
  }

  if (!isValidViewsPerLayer(params.viewsPerLayer)) {
    manifest.status = 'error'
    manifest.error = `viewsPerLayer must be divisible by 4 or 6 (got ${params.viewsPerLayer})`
    await writeManifest(opts.manifestPath, manifest)
    return { status: 'error', manifest, log: manifest.error }
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (params.token) headers['Authorization'] = `Bearer ${params.token}`

  // ── Submit (idempotent on takeId) ────────────────────────────────────────
  let attached = false
  try {
    const submit = await withRequestTimeout(params.requestTimeoutMs, async (signal) => {
      const res = await doFetch(`${params.host}/takes`, {
        method: 'POST',
        headers,
        body: JSON.stringify(buildSubmitRequest(opts, params)),
        signal,
      })
      if (!res.ok) return { ok: false as const, status: res.status }
      return { ok: true as const, body: await res.json() as { attached?: boolean } }
    })
    if (!submit.ok) {
      manifest.status = 'error'
      manifest.error = `subsystem rejected the take (HTTP ${submit.status})`
      await writeManifest(opts.manifestPath, manifest)
      return { status: 'error', manifest, log: manifest.error }
    }
    attached = submit.body.attached === true
  } catch (err) {
    if (opts.signal?.aborted) {
      // The job was given up on mid-submit: that is not the host being down.
      manifest.status = 'error'
      manifest.error = `stopped: ${abortReasonOf(opts.signal)}`
      await writeManifest(opts.manifestPath, manifest)
      return { status: 'error', manifest, log: manifest.error }
    }
    // Unreachable is a skip, not an error: the same contract as a missing
    // binary. The appliance keeps working without a GPU host attached.
    manifest.skippedReason = `4d-capture subsystem unreachable at ${params.host}`
    manifest.remediation = `Check FDANYONE_HOST and that the subsystem is running: ${err instanceof Error ? err.message : String(err)}`
    await writeManifest(opts.manifestPath, manifest)
    return { status: 'skipped', manifest, log: manifest.skippedReason }
  }

  opts.onProgress?.(0.1, attached ? 're-attached to a running job' : 'submitted')

  // ── Poll ─────────────────────────────────────────────────────────────────
  const deadline = Date.now() + params.maxWaitMs
  let last: Record<string, unknown> = {}
  while (Date.now() < deadline) {
    await sleep(params.pollIntervalMs)
    if (opts.signal?.aborted) {
      manifest.status = 'error'
      manifest.error = `stopped: ${abortReasonOf(opts.signal)}; the take may still be running on the subsystem, and a new submit re-attaches to it`
      await writeManifest(opts.manifestPath, manifest)
      return { status: 'error', manifest, log: manifest.error }
    }
    let status: Record<string, unknown>
    try {
      const poll = await withRequestTimeout(params.requestTimeoutMs, async (signal) => {
        const res = await doFetch(`${params.host}/takes/${encodeURIComponent(opts.takeId)}`, {
          headers,
          signal,
        })
        if (!res.ok) return { ok: false as const, status: res.status }
        return { ok: true as const, body: await res.json() as Record<string, unknown> }
      })
      if (!poll.ok) {
        manifest.status = 'error'
        manifest.error = `subsystem status check failed (HTTP ${poll.status})`
        await writeManifest(opts.manifestPath, manifest)
        return { status: 'error', manifest, log: manifest.error }
      }
      status = poll.body
    } catch (err) {
      manifest.status = 'error'
      manifest.error = `lost contact with the subsystem mid-run: ${err instanceof Error ? err.message : String(err)}`
      await writeManifest(opts.manifestPath, manifest)
      return { status: 'error', manifest, log: manifest.error }
    }

    last = status
    const state = String(status['status'] ?? '')
    const progress = typeof status['progress'] === 'number' ? status['progress'] : 0
    opts.onProgress?.(0.1 + progress * 0.85, String(status['stage'] ?? state))

    if (state === 'ok') {
      // The subsystem holds the frames on its own disk; nothing is playable
      // until they are pulled back to where this server serves from. Without
      // this the manifest resolves and every frame 404s — which looks like a
      // working reconstruction right up until the viewer tries to play it.
      let landed: number
      try {
        landed = await fetchSequence(params, opts, doFetch, headers)
      } catch (err) {
        manifest.status = 'error'
        manifest.error = `sequence transfer failed: ${err instanceof Error ? err.message : String(err)}`
        await writeManifest(opts.manifestPath, manifest)
        return { status: 'error', manifest, log: manifest.error }
      }

      const claimed = numberOr(status['frameCount']) ?? landed
      manifest.status = 'ok'
      manifest.viewSource = status['viewSource'] === 'multi-camera' ? 'multi-camera' : 'densified'
      manifest.viewCount = numberOr(status['viewCount'])
      // Report what actually landed, not what was promised. A partial transfer
      // that claimed the full count would loop the viewer over frames that are
      // not there.
      manifest.frameCount = landed
      manifest.fps = numberOr(status['fps']) ?? params.timestepFps
      manifest.durationMs = numberOr(status['durationMs'])
      manifest.sequenceDir = opts.sequenceDir
      await writeManifest(opts.manifestPath, manifest)
      const short = landed < claimed ? ` (${claimed - landed} frame(s) did not transfer)` : ''
      return { status: 'ok', manifest, log: `sequence of ${landed} frames${short}` }
    }
    if (state === 'skipped') {
      manifest.skippedReason = String(status['remediation'] ?? 'subsystem skipped the take')
      manifest.remediation = String(status['remediation'] ?? '')
      await writeManifest(opts.manifestPath, manifest)
      return { status: 'skipped', manifest, log: manifest.skippedReason }
    }
    if (state === 'error') {
      manifest.status = 'error'
      manifest.error = String(status['error'] ?? 'subsystem reported an error')
      await writeManifest(opts.manifestPath, manifest)
      return { status: 'error', manifest, log: manifest.error }
    }
  }

  manifest.status = 'error'
  manifest.error = `subsystem did not finish within ${Math.round(params.maxWaitMs / 60000)} min (last stage: ${String(last['stage'] ?? 'unknown')})`
  await writeManifest(opts.manifestPath, manifest)
  return { status: 'error', manifest, log: manifest.error }
}


/**
 * Pull the finished sequence back from the subsystem.
 *
 * Returns how many frames actually landed. Frames are written as
 * `frame-NNNNN.<ext>` into `opts.sequenceDir`, which is the directory the
 * `/scans/:base.4d/:frame` route serves from.
 *
 * A frame that fails to transfer is skipped rather than aborting the whole
 * sequence: a 23-of-24 sequence is still worth playing, and the caller reports
 * the shortfall rather than silently claiming the full count.
 */
async function fetchSequence(
  params: Person4DParams,
  opts: Person4DOptions,
  doFetch: typeof fetch,
  headers: Record<string, string>,
): Promise<number> {
  const body = await withRequestTimeout(params.requestTimeoutMs, async (signal) => {
    const res = await doFetch(`${params.host}/takes/${encodeURIComponent(opts.takeId)}/sequence`, {
      headers,
      signal,
    })
    if (!res.ok) throw new Error(`sequence listing failed (HTTP ${res.status})`)
    return await res.json() as { frames?: unknown }
  })
  const frames = Array.isArray(body.frames) ? body.frames.filter((f): f is string => typeof f === 'string') : []
  if (frames.length === 0) throw new Error('subsystem reported no frames')

  await fs.mkdir(opts.sequenceDir, { recursive: true })
  let landed = 0
  for (const frame of frames) {
    // The names come from another machine, so they are validated rather than
    // trusted — this path is written to disk.
    if (!/^frame-\d{5}\.(sog|ply)$/.test(frame)) {
      console.warn(`[person-4d] skipped frame ${JSON.stringify(frame)}: not a frame name`)
      continue
    }
    try {
      const frameRes = await withRequestTimeout(params.requestTimeoutMs, async (signal) => {
        const fr = await doFetch(`${params.host}/takes/${encodeURIComponent(opts.takeId)}/frames/${frame}`, {
          headers,
          signal,
        })
        if (!fr.ok) return { ok: false as const, status: fr.status }
        return { ok: true as const, bytes: new Uint8Array(await fr.arrayBuffer()) }
      })
      if (!frameRes.ok) {
        console.warn(`[person-4d] skipped ${frame}: subsystem returned HTTP ${frameRes.status}`)
        continue
      }
      await fs.writeFile(`${opts.sequenceDir}/${frame}`, frameRes.bytes)
      landed++
    } catch (err) {
      // Skipped, not fatal: the shortfall is counted in the manifest and the result log.
      console.warn(`[person-4d] skipped ${frame}: ${frameFailureReason(err, params.requestTimeoutMs)}`)
    }
  }
  if (landed === 0) throw new Error('no frames could be transferred')
  return landed
}

/**
 * Run `fn` with an `AbortSignal` that aborts after `ms` using a ref'd timer.
 *
 * `AbortSignal.timeout` uses an unref'd timer in Node.js, which lets the event
 * loop exit while a stubbed `fetch` or stalled body stream is waiting on the
 * signal. Clearing the timer in `finally` prevents fast requests from keeping
 * the loop alive.
 */
async function withRequestTimeout<T>(ms: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
  }, ms)
  try {
    return await fn(controller.signal)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Why one frame transfer failed, in words. The request timeout covers the body
 * read too, so a frame that stalls mid-download is named as a timeout here.
 */
function frameFailureReason(err: unknown, requestTimeoutMs: number): string {
  if (err instanceof DOMException && err.name === 'TimeoutError') {
    return `timed out after ${describeBudget(requestTimeoutMs)}`
  }
  return err instanceof Error ? err.message : String(err)
}

/**
 * `fetch`, with the job's signal joined to each request's own timeout signal,
 * so one abort ends whichever request is in flight.
 */
function withJobSignal(doFetch: typeof fetch, jobSignal: AbortSignal | undefined): typeof fetch {
  if (!jobSignal) return doFetch
  return ((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
    doFetch(input, {
      ...init,
      signal: init?.signal ? AbortSignal.any([init.signal, jobSignal]) : jobSignal,
    })) as typeof fetch
}

/** A poll sleep that ends early when the job's signal fires. */
function abortableSleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve()
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    signal?.addEventListener('abort', done, { once: true })
  })
}

function isMatrix16(m: unknown): m is number[] {
  return Array.isArray(m) && m.length === 16 && m.every((v) => typeof v === 'number' && Number.isFinite(v))
}

function numberOr(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}
