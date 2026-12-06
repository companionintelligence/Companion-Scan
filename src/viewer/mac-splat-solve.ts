/**
 * "Solve on this Mac", in the macOS desktop app only: fetches a scan's camera frames from the connected Scan server
 * with its existing routes, hands them to the app through a few narrow commands (desktop/src-tauri/src/splat_solve.rs),
 * which run the bundled solver (mobile/ios/SplatKit, scan-splat-solve), and returns the splat. The splat stays on this
 * Mac unless the person sends it to the server as the scan's splat layer (./device-splat-send.ts, from the panel).
 *
 * The page never names a file or a program: it passes numbers and bytes, and the app builds every path.
 */
import { isDesktopShell } from '../shared/api-base.ts'
import { keyframePath, MacSolveRefusal, MAC_SOLVE_MIN_FRAMES, planMacSolve, SESSION_MAX_FRAMES } from './mac-splat-plan.ts'

/** The part of Tauri's global API this uses (tauri.conf.json sets withGlobalTauri). */
export interface TauriCore {
  invoke(command: string, args?: unknown, options?: { headers: Record<string, string> }): Promise<unknown>
  Channel: new () => { onmessage: (message: unknown) => void }
}

/** Tauri's core API, or null outside the desktop app. */
export function tauriCore(): TauriCore | null {
  const core = (globalThis as { __TAURI__?: { core?: Partial<TauriCore> } }).__TAURI__?.core
  return typeof core?.invoke === 'function' && typeof core.Channel === 'function' ? core as TauriCore : null
}

/** True in the desktop app on a Mac. WKWebView says Macintosh on Apple silicon and Intel alike. */
export function isMacDesktopShell(userAgent: string = globalThis.navigator?.userAgent ?? ''): boolean {
  return isDesktopShell() && /Macintosh|Mac OS X/.test(userAgent)
}

export interface MacSolveAvailability {
  available: boolean
  /** Why not, when this Mac cannot solve. */
  reason?: string
}

/** Whether this app can solve here, or null where the panel should not be drawn at all. */
export async function macSolveAvailability(core: TauriCore | null, mac = isMacDesktopShell()): Promise<MacSolveAvailability | null> {
  if (!core || !mac) return null
  try {
    const answer = await core.invoke('splat_solve_status') as { available?: unknown, reason?: unknown }
    return answer.available === true
      ? { available: true }
      : { available: false, reason: typeof answer.reason === 'string' ? answer.reason.slice(0, 300) : undefined }
  } catch {
    // An app built without the solver has no such command.
    return null
  }
}

export type MacSolveProgress =
  | { phase: 'frames', done: number, total: number }
  | { phase: 'solving', stage: string, label: string, fraction: number }

export interface MacSolveSummary {
  /** Rows in the PLY, the background shell's included. */
  gaussians: number
  /** Rows at the end of the PLY that are the background shell: the server's layer leaves them out. */
  background: number
  frames: number
  iterations: number
  seconds: number
}

export interface MacSolveResult extends MacSolveSummary {
  /** The app's handle on the finished splat, for saving and discarding it. */
  job: string
  /** The splat without its background shell, as SPZ, for showing in the editor. */
  view: ArrayBuffer
}

export class MacSolveCancelled extends Error {
  override name = 'MacSolveCancelled'
  constructor() { super('The solve was cancelled.') }
}

export interface MacSolveOptions {
  core: TauriCore
  sessionId: string
  /** The server path of this scan's frames: /worlds/<slug>/frames/<scanId>. */
  framesPath: string
  /** A request to the Scan server for a server path, with the page's credentials. */
  serverFetch: (path: string, signal: AbortSignal) => Promise<Response>
  signal: AbortSignal
  onProgress?: (progress: MacSolveProgress) => void
  onWarning?: (message: string) => void
}

/** Bytes of one frame, of all the frames and of the frames list read at most (the server's own caps are lower). */
export const MAX_FRAME_BYTES = 16 * 1024 * 1024
export const MAX_SESSION_BYTES = 2 * 1024 * 1024 * 1024
export const MAX_FRAMES_JSON_BYTES = 20 * 1024 * 1024
/** Frames downloaded at once. */
const DOWNLOADS = 4

/** A server's or the app's message, kept to a sentence's length: neither is trusted to keep it short. */
function short(value: unknown): string {
  const text = value instanceof Error ? value.message
    : typeof value === 'object' && value !== null && 'message' in value ? String((value as { message: unknown }).message)
      : String(value)
  return text.length > 400 ? `${text.slice(0, 400)}…` : text
}

/** Reads a response body, refusing one longer than `limit` bytes without holding more than that. */
export async function readCapped(response: Response, limit: number, what: string): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length') ?? '')
  const tooLong = () => new MacSolveRefusal(`${what} is larger than the app accepts.`)
  if (declared > limit) throw tooLong()
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength > limit) throw tooLong()
    return bytes
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      throw tooLong()
    }
    chunks.push(value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.byteLength
  }
  return out
}

function httpProblem(status: number, what: string): MacSolveRefusal {
  if (status === 401 || status === 403) return new MacSolveRefusal(`The Scan server refused ${what}. Sign in, or open the Place with its share link.`)
  return new MacSolveRefusal(`The Scan server answered ${status} for ${what}.`)
}

async function fetchPlan(options: MacSolveOptions) {
  const { serverFetch, framesPath, sessionId, signal } = options
  const response = await serverFetch(`${framesPath}?limit=${SESSION_MAX_FRAMES}`, signal)
  if (!response.ok) throw httpProblem(response.status, 'the list of frames')
  const bytes = await readCapped(response, MAX_FRAMES_JSON_BYTES, 'The list of frames')
  let payload: unknown
  try {
    payload = JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    throw new MacSolveRefusal('The Scan server\'s list of frames could not be read.')
  }
  return planMacSolve(payload, sessionId)
}

/** Downloads every planned frame and gives it to the app; answers how many arrived. */
async function sendFrames(options: MacSolveOptions, job: string, indices: number[]): Promise<number> {
  const { core, serverFetch, sessionId, signal, onProgress } = options
  let next = 0, sent = 0, done = 0, bytes = 0
  const worker = async () => {
    while (next < indices.length) {
      signal.throwIfAborted()
      const index = indices[next++]!
      const response = await serverFetch(keyframePath(sessionId, index), signal)
      // A frame the server no longer has (its retention purge, or the session's deletion) is left out.
      if (response.status === 404 || response.status === 410) {
        await response.body?.cancel()
      } else {
        if (!response.ok) throw httpProblem(response.status, 'a camera frame')
        const frame = await readCapped(response, MAX_FRAME_BYTES, 'A camera frame')
        bytes += frame.byteLength
        if (bytes > MAX_SESSION_BYTES) throw new MacSolveRefusal('These frames are larger together than the app accepts.')
        signal.throwIfAborted()
        await core.invoke('splat_solve_frame', frame, { headers: { 'x-solve-job': job, 'x-frame-index': String(index) } })
        sent += 1
      }
      done += 1
      onProgress?.({ phase: 'frames', done, total: indices.length })
    }
  }
  await Promise.all(Array.from({ length: Math.min(DOWNLOADS, indices.length) }, worker))
  return sent
}

const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0

/**
 * Solves one session. Rejects with {@link MacSolveCancelled} when `signal` aborts, with {@link MacSolveRefusal} when
 * the frames cannot be solved, and with an Error saying why otherwise. The app keeps the finished splat until it is
 * discarded or the next solve begins.
 */
export async function runMacSolve(options: MacSolveOptions): Promise<MacSolveResult> {
  const { core, signal, onProgress, onWarning } = options
  let job: string | null = null
  const cancelJob = () => {
    if (job) void core.invoke('splat_solve_cancel', { job }).catch(() => {})
  }
  signal.addEventListener('abort', cancelJob)
  try {
    signal.throwIfAborted()
    const plan = await fetchPlan(options)
    for (const warning of plan.warnings) onWarning?.(warning)
    signal.throwIfAborted()
    job = String(await core.invoke('splat_solve_begin', { frames: plan.frames }))
    signal.throwIfAborted()
    const sent = await sendFrames(options, job, plan.frames.map((frame) => frame.index))
    if (sent < MAC_SOLVE_MIN_FRAMES) {
      throw new MacSolveRefusal(`The server still has only ${sent} of these frames, and at least ${MAC_SOLVE_MIN_FRAMES} are needed.`)
    }
    if (sent < plan.frames.length) onWarning?.(`${plan.frames.length - sent} frames are no longer on the server and are left out.`)
    signal.throwIfAborted()

    const channel = new core.Channel()
    channel.onmessage = (message) => {
      const event = message as { event?: unknown, stage?: unknown, label?: unknown, fraction?: unknown, message?: unknown }
      if (event.event === 'progress') {
        onProgress?.({
          phase: 'solving', stage: short(event.stage ?? ''), label: short(event.label ?? 'Solving'),
          fraction: Math.min(1, count(event.fraction)),
        })
      } else if (event.event === 'warning' && typeof event.message === 'string') {
        onWarning?.(short(event.message))
      }
    }
    const summary = await core.invoke('splat_solve_run', { job, onEvent: channel }) as Partial<MacSolveSummary>
    signal.throwIfAborted()
    const view = await core.invoke('splat_solve_output', { job, format: 'view' }) as ArrayBuffer
    return {
      job,
      view,
      gaussians: count(summary.gaussians),
      background: count(summary.background),
      frames: count(summary.frames),
      iterations: count(summary.iterations),
      seconds: count(summary.seconds),
    }
  } catch (error) {
    // The job goes whatever happened: after an abort its cancel has stopped a running solve, and the discard also
    // removes a splat that finished just as the abort came.
    if (job) void core.invoke('splat_solve_discard', { job }).catch(() => {})
    // Whatever failed after an abort is the cancel.
    if (signal.aborted) throw new MacSolveCancelled()
    if (error instanceof MacSolveRefusal) throw error
    throw new Error(short(error))
  } finally {
    signal.removeEventListener('abort', cancelJob)
  }
}

/** Opens the system's save panel for the finished splat. Answers whether a file was written. */
export async function saveMacSplat(core: TauriCore, job: string, format: 'spz' | 'ply'): Promise<boolean> {
  return await core.invoke('splat_solve_save', { job, format }) === true
}

/** The finished splat's PLY as the solver wrote it, background shell included: what is sent to the server. */
export async function macSplatPly(core: TauriCore, job: string): Promise<ArrayBuffer> {
  return await core.invoke('splat_solve_output', { job, format: 'ply' }) as ArrayBuffer
}

/** Deletes the app's copy of a solve's frames and splat. */
export async function discardMacSplat(core: TauriCore, job: string): Promise<void> {
  await core.invoke('splat_solve_discard', { job })
}
