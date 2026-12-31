/**
 * Whether the Scan server builds rooms in 3D, from its capability report (`GET /capabilities?versions=0`,
 * server/capabilities.ts). The first run's Your first room (A04, docs/factory/29-footprint-redesign/0003) says what
 * the person will get from this answer.
 *
 * The server builds 3D when one of the report's reconstruction stages is ready, can't when the report lists none ready
 * and the answer is unknown when the request fails or the report is missing. A report the server gave is read once per
 * server and kept for the page's life (the session): the report does not change while someone reads one screen. A failed
 * request is not kept, so a server that was down when the page opened is read by the next screen that asks.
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

/**
 * What Settings > Your server says the server makes (docs/factory/29-footprint-redesign/0005), by the report's stages
 * that are ready: naming things, LingBot-Map's 3D models, floor plans, a splat trainer's photo-real 3D and the deeper
 * analysis of a splat or a panoptic scan.
 */
export interface ServerStages {
  things: boolean
  models: boolean
  floorPlans: boolean
  photoReal: boolean
  deeper: boolean
  /** The job deeper analysis is queued as: panoptic-scan where the server runs it, else splat-detect; null with neither. */
  deeperJob: 'panoptic-scan' | 'splat-detect' | null
  /** Minutes after the last scanning before a walk's 3D model and photo-real 3D are made unasked (server/auto_build.ts). Null: never. */
  buildsAfterMin?: number | null
  /** Rooms from a tripod's spots: a tripod capture is queued as colmap-poses (0014). */
  tripods: boolean
}

/** Reads a report's ready stages: null for anything that is not a report. */
export function readServerStages(report: unknown): ServerStages | null {
  const pipelines = (report as { pipelines?: unknown } | null)?.pipelines
  if (!Array.isArray(pipelines)) return null
  const ready = new Set<string>()
  for (const entry of pipelines as unknown[]) {
    const stage = entry as { id?: unknown, status?: unknown } | null
    if (typeof stage?.id === 'string' && stage.status === 'ready') ready.add(stage.id)
  }
  const after = (report as { buildsAfterMin?: unknown }).buildsAfterMin
  return {
    ...(typeof after === 'number' ? { buildsAfterMin: after } : {}),
    things: ready.has('capture-inference'),
    models: ready.has('lingbot-map-reconstruct'),
    floorPlans: ready.has('floor-plan'),
    photoReal: ['splat-train', 'splat-train-splatkit', 'splat-train-spirula'].some((id) => ready.has(id)),
    deeper: ready.has('splat-detect') || ready.has('panoptic-scan'),
    deeperJob: ready.has('panoptic-scan') ? 'panoptic-scan' : ready.has('splat-detect') ? 'splat-detect' : null,
    tripods: ready.has('colmap-poses'),
  }
}

/**
 * Whether the server can write a floor plan as IFC4: its scan-tags interpreter was found. Without it
 * server/floor_plan_ifc.ts answers 503 and a browser saves nothing. null when the report doesn't say.
 */
export function readIfcExport(report: unknown): boolean | null {
  const tools = (report as { tools?: unknown } | null)?.tools
  if (!Array.isArray(tools)) return null
  const tool = (tools as unknown[]).find((entry) => (entry as { id?: unknown } | null)?.id === 'scan-tags-python')
  const found = (tool as { found?: unknown } | undefined)?.found
  return typeof found === 'boolean' ? found : null
}

const reports = new Map<string, Promise<unknown>>()

/**
 * The report from the server at `base`, once for the page's life; null when the request failed. Callers that ask while
 * a request is out share it. A failed one is forgotten once it ends, so the next caller asks again.
 */
export function serverReport(base: string, fetchFn: typeof fetch = (...args) => fetch(...args)): Promise<unknown> {
  const kept = reports.get(base)
  if (kept) return kept
  const url = resolveApiUrl(base, CAPABILITIES_PATH)
  const report = (async (): Promise<unknown> => {
    try {
      const res = await fetchFn(url, {
        credentials: apiCredentials(),
        cache: 'no-cache',
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      })
      if (!res.ok) return null
      return await res.json()
    } catch {
      return null
    }
  })()
  reports.set(base, report)
  void report.then((answer) => {
    if (answer === null && reports.get(base) === report) reports.delete(base)
  })
  return report
}

/**
 * Asks the server at `origin` (the one in use when empty) whether it builds 3D, once for the page's life. A failed
 * request answers `unknown` and the next call asks again.
 */
export async function serverBuilds3d(origin = '', fetchFn: typeof fetch = (...args) => fetch(...args)): Promise<Builds3d> {
  const report = await serverReport(origin || apiBase(), fetchFn)
  return report === null ? 'unknown' : readBuilds3d(report)
}

/** What the server at `origin` (the one in use when empty) makes, from the same report; null without one. */
export async function serverStages(origin = '', fetchFn: typeof fetch = (...args) => fetch(...args)): Promise<ServerStages | null> {
  return readServerStages(await serverReport(origin || apiBase(), fetchFn))
}

/**
 * Where the server's address lookups go (`addressLookup` in its report, server/gis/scan_address.ts): OpenCage through the
 * Hub it runs on, or OpenCage directly with its own key. The phone's address question names it (src/geo/geocode-consent.ts).
 */
export interface AddressLookup {
  provider: 'opencage'
  via: 'companion-hub' | 'direct'
}

/** Reads a report's `addressLookup`: null when the server has none, a report from before wave 32, or no report. */
export function readAddressLookup(report: unknown): AddressLookup | null {
  const value = (report as { addressLookup?: unknown } | null)?.addressLookup as { provider?: unknown; via?: unknown } | null | undefined
  if (value?.provider !== 'opencage') return null
  return value.via === 'companion-hub' || value.via === 'direct' ? { provider: 'opencage', via: value.via } : null
}

/** The server's address lookup, or null when it has none or did not answer. */
export async function serverAddressLookup(origin = '', fetchFn: typeof fetch = (...args) => fetch(...args)): Promise<AddressLookup | null> {
  return readAddressLookup(await serverReport(origin || apiBase(), fetchFn))
}

/** Optional per-client limit for photo recognition. Older and unavailable servers keep the serial path. */
export async function serverInferenceConcurrency(origin = '', fetchFn: typeof fetch = (...args) => fetch(...args)): Promise<number> {
  const report = await serverReport(origin || apiBase(), fetchFn) as { inferenceConcurrency?: unknown } | null
  return typeof report?.inferenceConcurrency === 'number' ? report.inferenceConcurrency : 1
}

/** Forgets every kept answer. For tests. */
export function forgetBuilds3d(): void {
  reports.clear()
}
