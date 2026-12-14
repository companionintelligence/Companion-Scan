/**
 * Whether the Scan server builds rooms in 3D, from its capability report (`GET /capabilities?versions=0`,
 * server/capabilities.ts). The first run's Your first room (A04, docs/factory/29-footprint-redesign/0003) says what
 * the person will get from this answer.
 *
 * The server builds 3D when one of the report's reconstruction stages is ready, can't when the report lists none ready
 * and the answer is unknown when the request fails or the report is missing. It is read once per server and kept for
 * the page's life (the session): the report does not change while someone reads one screen.
 */
import { apiBase, apiCredentials, resolveApiUrl } from './api-base.ts'

/** The report's stages that turn a walk's photos into a 3D model: LingBot-Map and each splat trainer. */
export const RECONSTRUCTION_STAGES: readonly string[] = [
  'lingbot-map-reconstruct',
  'splat-train',
  'splat-train-splatkit',
  'splat-train-spirula',
]

/** `yes`: a reconstruction stage is ready. `no`: the report lists none ready. `unknown`: no report to read. */
export type Builds3d = 'yes' | 'no' | 'unknown'

/** The capability path the probe asks, without tool versions: the stages' status is all it reads. */
export const CAPABILITIES_PATH = '/capabilities?versions=0'

/** How long the server has to answer. As long as the basemap's settings read of the same route. */
const PROBE_TIMEOUT_MS = 5_000

/** Reads a report: `unknown` for anything that is not one. */
export function readBuilds3d(report: unknown): Builds3d {
  const pipelines = (report as { pipelines?: unknown } | null)?.pipelines
  if (!Array.isArray(pipelines)) return 'unknown'
  const ready = pipelines.some((entry: unknown) => {
    const stage = entry as { id?: unknown, status?: unknown } | null
    return typeof stage?.id === 'string' && RECONSTRUCTION_STAGES.includes(stage.id) && stage.status === 'ready'
  })
  return ready ? 'yes' : 'no'
}

const answers = new Map<string, Promise<Builds3d>>()

/**
 * Asks the server at `origin` (the one in use when empty) whether it builds 3D, once for the page's life. A failed
 * request answers `unknown` and is kept too: the screen it is for reads it once.
 */
export function serverBuilds3d(origin = '', fetchFn: typeof fetch = (...args) => fetch(...args)): Promise<Builds3d> {
  const base = origin || apiBase()
  const kept = answers.get(base)
  if (kept) return kept
  const url = resolveApiUrl(base, CAPABILITIES_PATH)
  const answer = (async (): Promise<Builds3d> => {
    try {
      const res = await fetchFn(url, {
        credentials: apiCredentials(),
        cache: 'no-cache',
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      })
      if (!res.ok) return 'unknown'
      return readBuilds3d(await res.json())
    } catch {
      return 'unknown'
    }
  })()
  answers.set(base, answer)
  return answer
}

/** Forgets every kept answer. For tests. */
export function forgetBuilds3d(): void {
  answers.clear()
}
