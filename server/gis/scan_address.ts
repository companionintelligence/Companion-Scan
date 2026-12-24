/**
 * The street address of an uploaded scan, named by this server (wave 32, ticket 0002).
 *
 * A phone that said yes to address lookups marks its upload `geoAddressLookup: true`, and the upload queues a
 * `scan-address` job. The job names the scan from what this server already knows before it asks anyone:
 *
 *  1. The scan has an address already (an older phone looked it up itself). Nothing to do.
 *  2. The scan's Place has a typed address. That is the scan's.
 *  3. Another scan of the same Place within {@link NEARBY_ADDRESS_RADIUS_M} has one. That is the scan's too.
 *  4. Otherwise one lookup of the scan's four-decimal cell (about 11 m), through the Hub this server runs on, which asks
 *     Companion Portal (OpenCage), or straight to OpenCage with the operator's own key. With neither, no lookup.
 *
 * The answer is written to the sidecar fields every reader already uses (`geoAddress`, `geoDisplayAddress`), with
 * `geoAddressSource` saying which step named it. There is no cache of answers: the stored scans are the cache, and a
 * deleted scan takes its address with it.
 *
 * Node-API-free: the world store, its lock, the sidecar and `fetch` are server/main.ts's and are handed in, so a test
 * drives the job with a world held in memory and a stand-in lookup.
 */
import type { GeoPose, ScanManifest, WorldJob, WorldProject } from '../../src/world/types.ts'
import { scansNear } from './place_index.ts'

/** How far another scan of the Place may be for its address to be this one's. GPS indoors is good to 5 to 30 m. */
export const NEARBY_ADDRESS_RADIUS_M = 25

/** How long one lookup may take. The pump runs one job at a time, so a stuck call must not hold it. */
export const ADDRESS_LOOKUP_TIMEOUT_MS = 10_000

/** OpenCage's API. Portal's upstream asks the same (CI-Portal apps/hono-app/src/domains/geocode/services/OpenCageUpstream.ts). */
export const OPENCAGE_URL = 'https://api.opencagedata.com/geocode/v1/json'

/** Which step named a scan. Stored in the sidecar as `geoAddressSource`. */
export type AddressSource = 'place' | 'nearby-scan' | 'opencage'

/** Where a lookup goes, from this server's environment. */
export type AddressLookupConfig =
  | { via: 'companion-hub'; hubUrl: string; appKey: string; appUrn: string }
  | { via: 'direct'; apiKey: string }

/** What `/capabilities` says about lookups, for the phone to word its question (ticket 0003). */
export interface AddressLookupCapability {
  provider: 'opencage'
  via: AddressLookupConfig['via']
}

/** Both strings a sidecar keeps, as the phone has always written them. */
export interface FoundAddress {
  /** Short and mailing-style: "12 Rue de la Paix, Paris, Île-de-France 75002". */
  address: string
  /** The provider's whole line. */
  displayAddress: string
}

export type LookupOutcome =
  | { ok: true; found: FoundAddress | null }
  | { ok: false; reason: string }

type Env = (name: string) => string | undefined

const filled = (value: string | undefined): string | null => {
  const text = value?.trim()
  return text ? text : null
}

/**
 * Where this server's lookups go. A Hub hands an official-store app `HUB_URL`, `HUB_APP_KEY` and `CI_APP_URN`; with all
 * three the lookup goes through the Hub, which holds Portal's device key. Else `OPENCAGE_API_KEY`, an operator's own
 * key. Else none, and only steps 1 to 3 name scans.
 */
export function addressLookupFrom(env: Env): AddressLookupConfig | null {
  // Shared Hub credentials also serve unrelated features. A provider key
  // alone is not permission to send coordinates outside this installation.
  if (env('SCAN_EXTERNAL_GEOCODING') !== '1') return null
  const hubUrl = filled(env('HUB_URL'))
  const appKey = filled(env('HUB_APP_KEY'))
  const appUrn = filled(env('CI_APP_URN'))
  if (hubUrl && appKey && appUrn) return { via: 'companion-hub', hubUrl: hubUrl.replace(/\/+$/, ''), appKey, appUrn }
  const apiKey = filled(env('OPENCAGE_API_KEY'))
  return apiKey ? { via: 'direct', apiKey } : null
}

export function addressLookupCapability(config: AddressLookupConfig | null): AddressLookupCapability | null {
  return config ? { provider: 'opencage', via: config.via } : null
}

/** One coordinate rounded to four decimals, as Portal and the Hub round it, with no negative zero. */
export function toCell(value: number): number {
  const rounded = Number(value.toFixed(4))
  return rounded === 0 ? 0 : rounded
}

/**
 * The phone's mailing-style line (src/geo/geo-tracker.ts): number and street, town, then region and postcode. Empty when
 * the answer names none of them.
 */
export function shortAddress(parts: {
  houseNumber?: string | null
  road?: string | null
  town?: string | null
  region?: string | null
  postcode?: string | null
}): string {
  const street = parts.houseNumber && parts.road ? `${parts.houseNumber} ${parts.road}` : parts.road
  const region = parts.region && parts.postcode ? `${parts.region} ${parts.postcode}` : parts.region ?? parts.postcode
  return [street, parts.town, region].filter((part): part is string => typeof part === 'string' && part.length > 0).join(', ')
}

/** The first three parts of a whole line, the phone's fallback when the parts name nothing. */
function firstParts(line: string): string {
  return line.split(',').slice(0, 3).map((part) => part.trim()).filter(Boolean).join(', ')
}

function found(short: string, line: string): FoundAddress | null {
  const displayAddress = line.trim()
  const address = short || firstParts(displayAddress)
  return address ? { address, displayAddress: displayAddress || address } : null
}

type GoogleComponent = { long_name?: unknown; types?: unknown }

/** The parts of a Portal answer, which carries Google's `address_components` whatever the upstream was. */
function fromAddressComponents(components: unknown): Parameters<typeof shortAddress>[0] {
  const list = (components as { address_components?: unknown } | null)?.address_components
  const of = (type: string): string | null => {
    if (!Array.isArray(list)) return null
    const hit = (list as GoogleComponent[]).find((part) => Array.isArray(part?.types) && part.types.includes(type))
    return typeof hit?.long_name === 'string' && hit.long_name.length > 0 ? hit.long_name : null
  }
  return {
    houseNumber: of('street_number'),
    road: of('route'),
    town: of('locality'),
    region: of('administrative_area_level_1'),
    postcode: of('postal_code'),
  }
}

/** OpenCage's town keys, in the order Portal reads them. */
const TOWN_KEYS = ['city', 'town', 'township', 'village', 'hamlet', 'municipality'] as const

function fromOpenCageComponents(components: unknown): Parameters<typeof shortAddress>[0] {
  const c = (components && typeof components === 'object' ? components : {}) as Record<string, unknown>
  const text = (key: string): string | null => typeof c[key] === 'string' && (c[key] as string).length > 0 ? c[key] as string : null
  return {
    houseNumber: text('house_number'),
    road: text('road') === 'unnamed road' ? null : text('road'),
    town: TOWN_KEYS.map(text).find((value) => value !== null) ?? null,
    region: text('state') ?? text('county'),
    postcode: text('postcode'),
  }
}

/** The words a Hub refusal carries, `{ error: { code, message } }`, or the status alone. */
async function hubRefusal(response: Response): Promise<string> {
  let code: string | null = null
  let message: string | null = null
  try {
    const body = await response.json() as { error?: { code?: unknown; message?: unknown } } | null
    code = typeof body?.error?.code === 'string' ? body.error.code : null
    message = typeof body?.error?.message === 'string' ? body.error.message : null
  } catch {
    // No body to read: the status says enough.
  }
  return `The Hub refused the address lookup (HTTP ${response.status}${code ? `, ${code}` : ''})${message ? `: ${message}` : '.'}`
}

/** Portal's statuses that mean "nothing is there", as against "could not ask". */
const NOTHING_FOUND = new Set(['ZERO_RESULTS'])

/**
 * Look up the street address of one cell. Only the rounded cell is sent. `found: null` is a lookup that worked and
 * found nothing (open water, a field), which is not a failure.
 */
export async function lookUpAddress(
  config: AddressLookupConfig,
  lat: number,
  lng: number,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
): Promise<LookupOutcome> {
  const cell = { lat: toCell(lat), lng: toCell(lng) }
  const timeout = AbortSignal.timeout(ADDRESS_LOOKUP_TIMEOUT_MS)
  const abort = signal ? AbortSignal.any([signal, timeout]) : timeout
  let response: Response
  try {
    response = config.via === 'companion-hub'
      ? await fetchFn(`${config.hubUrl}/api/geocode/apps/${encodeURIComponent(config.appUrn)}/reverse`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${config.appKey}` },
        body: JSON.stringify({ points: [cell] }),
        signal: abort,
      })
      : await fetchFn(`${OPENCAGE_URL}?${new URLSearchParams({
        q: `${cell.lat.toFixed(4)},${cell.lng.toFixed(4)}`,
        key: config.apiKey,
        address_only: '1',
        language: 'en',
        limit: '1',
        no_annotations: '1',
        // Keeps the position out of OpenCage's logs.
        no_record: '1',
      })}`, { signal: abort })
  } catch (err) {
    if (signal?.aborted) throw err
    const name = err instanceof Error ? err.name : ''
    return {
      ok: false,
      reason: name === 'TimeoutError'
        ? `The address lookup took longer than ${ADDRESS_LOOKUP_TIMEOUT_MS / 1000} s.`
        : `The address lookup could not reach ${config.via === 'companion-hub' ? 'the Hub' : 'OpenCage'}.`,
    }
  }

  if (config.via === 'companion-hub') {
    if (!response.ok) return { ok: false, reason: await hubRefusal(response) }
    const body = await response.json().catch(() => null) as { results?: unknown } | null
    const first = Array.isArray(body?.results) ? body.results[0] as Record<string, unknown> | undefined : undefined
    if (!first || typeof first['status'] !== 'string') return { ok: false, reason: 'The Hub answered the address lookup with no result.' }
    if (NOTHING_FOUND.has(first['status'])) return { ok: true, found: null }
    if (first['status'] !== 'OK') {
      const detail = typeof first['errorMessage'] === 'string' ? `: ${first['errorMessage']}` : '.'
      return { ok: false, reason: `Companion Portal could not look up the address (${first['status']})${detail}` }
    }
    const line = typeof first['normalizedAddress'] === 'string' ? first['normalizedAddress'] : ''
    return { ok: true, found: found(shortAddress(fromAddressComponents(first['components'])), line) }
  }

  if (!response.ok) {
    const why = response.status === 401 || response.status === 403
      ? 'the key was refused'
      : response.status === 402
      ? 'the day\'s quota is spent'
      : response.status === 429
      ? 'too many lookups at once'
      : 'it did not answer'
    return { ok: false, reason: `OpenCage did not look up the address (HTTP ${response.status}: ${why}).` }
  }
  const body = await response.json().catch(() => null) as { results?: unknown } | null
  if (!Array.isArray(body?.results)) return { ok: false, reason: 'OpenCage answered the address lookup with no results list.' }
  const first = body.results[0] as { formatted?: unknown; components?: unknown } | undefined
  if (!first || typeof first.formatted !== 'string') return { ok: true, found: null }
  return { ok: true, found: found(shortAddress(fromOpenCageComponents(first.components)), first.formatted) }
}

// ── Queueing on upload ───────────────────────────────────────────────────────

/**
 * How long to wait before each further look for an uploaded scan's row. A read of a world adds at most 12 new scans,
 * newest first, and none while the Place registry cannot be read, so a scan a burst of uploads pushed past the first
 * read is added by a later one. Once the phone looks nothing up itself (ticket 0003), a scan whose job is never queued
 * keeps no address.
 */
export const SCAN_ADDRESS_QUEUE_RETRY_MS: readonly number[] = [1_000, 5_000, 30_000]

/** What one try at queueing found: the job is queued, the scan's row is not in its world yet, or the scan is going. */
export type QueueTry = 'queued' | 'not-listed' | 'gone'

/**
 * Tries to queue an uploaded scan's job, and while its row is not listed tries again after each wait in `retryMs`.
 * Resolves with the last try's answer: `not-listed` once the waits are spent.
 */
export async function queueWhenListed(
  tryQueue: () => Promise<QueueTry>,
  retryMs: readonly number[] = SCAN_ADDRESS_QUEUE_RETRY_MS,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<QueueTry> {
  for (let attempt = 0; ; attempt++) {
    const result = await tryQueue()
    const wait = retryMs[attempt]
    if (result !== 'not-listed' || wait === undefined) return result
    await sleep(wait)
  }
}

// ── The naming order ─────────────────────────────────────────────────────────

export type ScanAddressPlan =
  | { kind: 'named-already' }
  | { kind: 'no-position' }
  | { kind: 'named'; source: 'place' | 'nearby-scan'; found: FoundAddress; fromScanId?: string; distanceM?: number }
  | { kind: 'look-up'; lat: number; lng: number }

function hasPosition(pose: GeoPose | null | undefined): pose is GeoPose & { lat: number; lng: number } {
  return typeof pose?.lat === 'number' && Number.isFinite(pose.lat) && typeof pose?.lng === 'number' && Number.isFinite(pose.lng)
}

/**
 * Steps 1 to 3, and what step 4 would ask. Pure: the world and the Place's typed address are read by the caller.
 * Step 3 reads only scans of the same Place: two flats in one building are two Places with two addresses, and a scan in
 * no Place has no neighbours it can be sure of.
 */
export function planScanAddress(world: WorldProject, scan: ScanManifest, placeAddress: string | null): ScanAddressPlan {
  if (filled(scan.geoPose?.address ?? undefined)) return { kind: 'named-already' }
  if (!hasPosition(scan.geoPose)) return { kind: 'no-position' }
  const typed = filled(placeAddress ?? undefined)
  if (scan.projectId && typed) return { kind: 'named', source: 'place', found: { address: typed, displayAddress: typed } }
  if (scan.projectId) {
    const neighbours = world.scans.filter((other) =>
      other.scanId !== scan.scanId && other.projectId === scan.projectId && filled(other.geoPose?.address ?? undefined))
    const near = scansNear(neighbours, scan.geoPose, NEARBY_ADDRESS_RADIUS_M).find((hit) => hit.withinMeasuredRadius)
    if (near) {
      const address = filled(near.scan.geoPose.address ?? undefined)!
      return {
        kind: 'named',
        source: 'nearby-scan',
        found: { address, displayAddress: filled(near.scan.geoPose.displayAddress ?? undefined) ?? address },
        fromScanId: near.scan.scanId,
        distanceM: near.distanceM,
      }
    }
  }
  return { kind: 'look-up', lat: scan.geoPose.lat, lng: scan.geoPose.lng }
}

// ── The job ──────────────────────────────────────────────────────────────────

/** What the write found when it held the lock: it wrote, or the sidecar no longer wants an address. */
export type AddressWrite = 'written' | 'gone' | 'named-already' | 'not-asked'

export interface ScanAddressHost {
  claim(slug: string, jobId: string): Promise<{ scan: ScanManifest; payload: WorldJob['payload'] } | null>
  loadWorld(slug: string): Promise<WorldProject>
  /** The Place's typed address, or null. */
  placeAddress(projectId: string): Promise<string | null>
  /** The phone's answer in the scan's sidecar: true only for a yes. */
  lookupAllowed(filename: string): Promise<boolean>
  /**
   * Re-read the sidecar under the world's lock and write the address into it and the scan's row, unless the scan is
   * being deleted, has an address by now or no longer says yes.
   */
  write(slug: string, scan: ScanManifest, found: FoundAddress, source: AddressSource): Promise<AddressWrite>
  lookup: AddressLookupConfig | null
  fetch: typeof fetch
  commit<T>(slug: string, jobId: string, mutate: (job: WorldJob, world: WorldProject) => T): Promise<T | null>
  fail(slug: string, jobId: string, reason: string): Promise<void>
  now?: () => string
}

export const SCAN_ADDRESS_ARTIFACT = 'scan-address'
export const SCAN_ADDRESS_SKIP_ARTIFACT = 'scan-address-skip'

export type ScanAddressSkipReason = 'not-asked' | 'named-already' | 'no-position' | 'no-lookup' | 'nothing-found' | 'gone'

const SKIP_WORDS: Record<ScanAddressSkipReason, string> = {
  'not-asked': 'the phone that made this scan did not say yes to address lookups.',
  'named-already': 'the scan has an address already.',
  'no-position': 'the scan has no GPS position.',
  'no-lookup': 'no Place or nearby scan has an address, and this server has no address lookup (check SCAN_EXTERNAL_GEOCODING and the Hub or OPENCAGE_API_KEY settings).',
  'nothing-found': 'the lookup found no street address at this position.',
  'gone': 'the scan was deleted or changed while its address was found.',
}

const VIA_WORDS: Record<AddressLookupConfig['via'], string> = {
  'companion-hub': 'OpenCage, through Companion Hub and Portal',
  'direct': 'OpenCage',
}

export async function runScanAddressJob(host: ScanAddressHost, slug: string, jobId: string, signal?: AbortSignal): Promise<void> {
  try {
    const claimed = await host.claim(slug, jobId)
    if (!claimed) return
    const { scan } = claimed
    const now = host.now ?? (() => new Date().toISOString())

    const finish = async (result: string, artifact: NonNullable<WorldJob['artifacts']>[number]): Promise<void> => {
      await host.commit(slug, jobId, (job) => {
        job.status = 'completed'
        job.progress = 1
        job.result = result
        job.artifacts = [artifact]
        job.updatedAt = now()
      })
    }
    const skip = (reason: ScanAddressSkipReason): Promise<void> => finish(`Address lookup skipped: ${SKIP_WORDS[reason]}`, {
      type: SCAN_ADDRESS_SKIP_ARTIFACT,
      label: `${scan.name} address skipped`,
      metadata: { reason, message: SKIP_WORDS[reason] },
    })
    const name = async (found: FoundAddress, source: AddressSource, detail: Record<string, unknown>, result: string) => {
      const wrote = await host.write(slug, scan, found, source)
      if (wrote === 'written') {
        await finish(result, { type: SCAN_ADDRESS_ARTIFACT, label: `${scan.name} address`, metadata: { source, ...detail } })
      } else {
        await skip(wrote === 'not-asked' ? 'not-asked' : wrote === 'named-already' ? 'named-already' : 'gone')
      }
    }

    if (!(await host.lookupAllowed(scan.filename))) return await skip('not-asked')
    const world = await host.loadWorld(slug)
    const placeAddress = scan.projectId ? await host.placeAddress(scan.projectId) : null
    const plan = planScanAddress(world, scan, placeAddress)
    if (plan.kind === 'named-already' || plan.kind === 'no-position') return await skip(plan.kind)
    if (plan.kind === 'named') {
      return await name(plan.found, plan.source,
        plan.source === 'nearby-scan' ? { fromScanId: plan.fromScanId, distanceM: Math.round(plan.distanceM ?? 0) } : {},
        plan.source === 'place'
          ? 'Address taken from its Place.'
          : `Address taken from a scan of the same Place ${Math.round(plan.distanceM ?? 0)} m away.`)
    }

    if (!host.lookup) return await skip('no-lookup')
    const outcome = await lookUpAddress(host.lookup, plan.lat, plan.lng, host.fetch, signal)
    if (!outcome.ok) return await host.fail(slug, jobId, outcome.reason)
    if (!outcome.found) return await skip('nothing-found')
    await name(outcome.found, 'opencage', { via: host.lookup.via }, `Address looked up from its 11 m square (${VIA_WORDS[host.lookup.via]}).`)
  } catch (err) {
    console.error('[scan-address] job failed:', err)
    await host.fail(slug, jobId, err instanceof Error ? err.message : String(err))
  }
}
