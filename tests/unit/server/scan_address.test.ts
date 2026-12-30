/**
 * A scan's street address, named by the server (server/gis/scan_address.ts, wave 32 ticket 0002).
 *
 * The first part drives the module with a world held in memory and a stand-in `fetch`: where a lookup goes, what it
 * sends, how an answer becomes the two address strings, the naming order and the job's outcomes. The last test runs it
 * where it lives: the real server, an upload from a phone that said yes and a stand-in Hub on a local port.
 */
import { assert, assertEquals, assertStringIncludes } from './assert.ts'
import {
  ADDRESS_LOOKUP_TIMEOUT_MS,
  type AddressLookupConfig,
  addressLookupCapability,
  addressLookupFrom,
  type AddressWrite,
  lookUpAddress,
  NEARBY_ADDRESS_RADIUS_M,
  OPENCAGE_URL,
  planScanAddress,
  queueWhenListed,
  runScanAddressJob,
  SCAN_ADDRESS_QUEUE_RETRY_MS,
  SCAN_ADDRESS_ARTIFACT,
  SCAN_ADDRESS_SKIP_ARTIFACT,
  type ScanAddressHost,
  shortAddress,
  toCell,
} from '../../../server/gis/scan_address.ts'
import type { GeoPose, ScanManifest, WorldJob, WorldProject } from '../../../src/world/types.ts'
import { type RunningServer, startServer } from './server_core_harness.ts'
import * as fs from 'node:fs/promises'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'

const HUB: AddressLookupConfig = { via: 'companion-hub', hubUrl: 'http://hub.internal:5002', appKey: 'app-key-1', appUrn: 'urn:ci:app:scan' }
const DIRECT: AddressLookupConfig = { via: 'direct', apiKey: 'oc-key-1' }

/** A Portal answer as the Hub passes it on: OpenCage's result in Google's shape (CI-Portal OpenCageUpstream.ts). */
const PORTAL_OK = {
  results: [{
    query: '48.8695,2.3312',
    status: 'OK',
    cached: false,
    lat: 48.8695,
    lng: 2.3312,
    normalizedAddress: '12 Rue de la Paix, 75002 Paris, France',
    locationType: 'ROOFTOP',
    components: {
      address_components: [
        { long_name: '12', short_name: '12', types: ['street_number'] },
        { long_name: 'Rue de la Paix', short_name: 'Rue de la Paix', types: ['route'] },
        { long_name: 'Paris', short_name: 'Paris', types: ['locality'] },
        { long_name: 'Île-de-France', short_name: 'IDF', types: ['administrative_area_level_1'] },
        { long_name: 'France', short_name: 'FR', types: ['country'] },
        { long_name: '75002', short_name: '75002', types: ['postal_code'] },
      ],
    },
  }],
  stats: { total: 1, unique: 1, cached: 0, fetched: 1 },
}

/** OpenCage's own answer for the same spot. */
const OPENCAGE_OK = {
  results: [{
    formatted: '12 Rue de la Paix, 75002 Paris, France',
    geometry: { lat: 48.86946, lng: 2.33121 },
    components: { house_number: '12', road: 'Rue de la Paix', city: 'Paris', state: 'Île-de-France', postcode: '75002', country: 'France' },
  }],
  status: { code: 200, message: 'OK' },
}

interface Sent { url: string; init: RequestInit | undefined }

function standInFetch(answer: (url: string) => Response): { fetch: typeof fetch; sent: Sent[] } {
  const sent: Sent[] = []
  return {
    sent,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      sent.push({ url, init })
      return answer(url)
    }) as typeof fetch,
  }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

// ── Where a lookup goes ──────────────────────────────────────────────────────

test('Hub and direct keys alone never enable an external address lookup', () => {
  const hub = { HUB_URL: 'http://hub:5002', HUB_APP_KEY: 'k', CI_APP_URN: 'urn:x' }
  for (const settings of [hub, { OPENCAGE_API_KEY: 'oc' }]) {
    for (const value of [undefined, '', '0', 'true']) {
      const vars: Record<string, string | undefined> = { ...settings, SCAN_EXTERNAL_GEOCODING: value }
      assertEquals(addressLookupFrom(name => vars[name]), null)
    }
  }
})

test('with external lookups enabled a server uses its Hub, else its OpenCage key, else neither', () => {
  const env = (vars: Record<string, string>) => (name: string) => name === 'SCAN_EXTERNAL_GEOCODING' ? '1' : vars[name]
  assertEquals(addressLookupFrom(env({ HUB_URL: 'http://hub:5002/', HUB_APP_KEY: 'k', CI_APP_URN: 'urn:x' })),
    { via: 'companion-hub', hubUrl: 'http://hub:5002', appKey: 'k', appUrn: 'urn:x' })
  // A Hub's three are all needed: two of them are no Hub, and the operator's key is used.
  assertEquals(addressLookupFrom(env({ HUB_URL: 'http://hub:5002', HUB_APP_KEY: 'k', OPENCAGE_API_KEY: 'oc' })), { via: 'direct', apiKey: 'oc' })
  assertEquals(addressLookupFrom(env({ HUB_URL: 'http://hub:5002', HUB_APP_KEY: 'k', CI_APP_URN: 'urn:x', OPENCAGE_API_KEY: 'oc' }))?.via, 'companion-hub')
  assertEquals(addressLookupFrom(env({ OPENCAGE_API_KEY: '  ' })), null)
  assertEquals(addressLookupFrom(env({})), null)
  assertEquals(addressLookupCapability(HUB), { provider: 'opencage', via: 'companion-hub' })
  assertEquals(addressLookupCapability(DIRECT), { provider: 'opencage', via: 'direct' })
  assertEquals(addressLookupCapability(null), null)
})

test('only the four-decimal cell is sent, rounded as Portal and the Hub round it', () => {
  assertEquals(toCell(48.8694567), 48.8695)
  assertEquals(toCell(2.3312349), 2.3312)
  assertEquals(toCell(-0.00001), 0)
  assert(!Object.is(toCell(-0.00001), -0), 'no negative zero')
  assertEquals(toCell(-33.86882), -33.8688)
})

test('the short address is the phone\'s mailing-style line', () => {
  assertEquals(shortAddress({ houseNumber: '12', road: 'Rue de la Paix', town: 'Paris', region: 'Île-de-France', postcode: '75002' }),
    '12 Rue de la Paix, Paris, Île-de-France 75002')
  assertEquals(shortAddress({ road: 'Main Street', town: 'Springfield' }), 'Main Street, Springfield')
  assertEquals(shortAddress({ houseNumber: '7', postcode: 'D02 X285' }), 'D02 X285')
  assertEquals(shortAddress({}), '')
})

// ── The lookup ───────────────────────────────────────────────────────────────

test('through the Hub: one point, the app key as a bearer and both strings from Portal\'s answer', async () => {
  const hub = standInFetch(() => json(PORTAL_OK))
  const outcome = await lookUpAddress(HUB, 48.8694567, 2.3312349, hub.fetch)
  assertEquals(outcome, { ok: true, found: { address: '12 Rue de la Paix, Paris, Île-de-France 75002', displayAddress: '12 Rue de la Paix, 75002 Paris, France' } })
  assertEquals(hub.sent.length, 1)
  assertEquals(hub.sent[0]!.url, 'http://hub.internal:5002/api/geocode/apps/urn%3Aci%3Aapp%3Ascan/reverse')
  assertEquals(hub.sent[0]!.init?.method, 'POST')
  assertEquals((hub.sent[0]!.init?.headers as Record<string, string>)['authorization'], 'Bearer app-key-1')
  assertEquals(JSON.parse(String(hub.sent[0]!.init?.body)), { points: [{ lat: 48.8695, lng: 2.3312 }] })
})

test('through the Hub: nothing found is not a failure, a refusal and an upstream error are', async () => {
  const zero = await lookUpAddress(HUB, 0, 0, standInFetch(() => json({ results: [{ query: '0.0000,0.0000', status: 'ZERO_RESULTS', cached: false }], stats: {} })).fetch)
  assertEquals(zero, { ok: true, found: null })

  const capped = await lookUpAddress(HUB, 1, 1, standInFetch(() =>
    json({ error: { code: 'daily_limit', message: 'This app has used its 100 lookups for today.' } }, 429)).fetch)
  assert(!capped.ok)
  assertEquals(capped.reason, 'The Hub refused the address lookup (HTTP 429, daily_limit): This app has used its 100 lookups for today.')

  const unpaired = await lookUpAddress(HUB, 1, 1, standInFetch(() => new Response('', { status: 503 })).fetch)
  assert(!unpaired.ok)
  assertEquals(unpaired.reason, 'The Hub refused the address lookup (HTTP 503).')

  const spent = await lookUpAddress(HUB, 1, 1, standInFetch(() =>
    json({ results: [{ query: '1.0000,1.0000', status: 'OVER_QUERY_LIMIT', cached: false, errorMessage: 'budget' }], stats: {} })).fetch)
  assert(!spent.ok)
  assertEquals(spent.reason, 'Companion Portal could not look up the address (OVER_QUERY_LIMIT): budget')

  const empty = await lookUpAddress(HUB, 1, 1, standInFetch(() => json({ results: [], stats: {} })).fetch)
  assert(!empty.ok)
  assertStringIncludes(empty.reason, 'no result')
})

test('straight to OpenCage: the cell, the key, address_only and no_record, and both strings from its answer', async () => {
  const opencage = standInFetch(() => json(OPENCAGE_OK))
  const outcome = await lookUpAddress(DIRECT, 48.8694567, 2.3312349, opencage.fetch)
  assertEquals(outcome, { ok: true, found: { address: '12 Rue de la Paix, Paris, Île-de-France 75002', displayAddress: '12 Rue de la Paix, 75002 Paris, France' } })
  const url = new URL(opencage.sent[0]!.url)
  assertEquals(`${url.origin}${url.pathname}`, OPENCAGE_URL)
  assertEquals(Object.fromEntries(url.searchParams), {
    q: '48.8695,2.3312', key: 'oc-key-1', address_only: '1', language: 'en', limit: '1', no_annotations: '1', no_record: '1',
  })
  assertEquals(opencage.sent[0]!.init?.method, undefined, 'a GET')
})

test('straight to OpenCage: an empty list is nothing found, a refused key or spent quota is a failure', async () => {
  assertEquals(await lookUpAddress(DIRECT, 0, 0, standInFetch(() => json({ results: [], status: { code: 200 } })).fetch), { ok: true, found: null })
  for (const [status, words] of [[401, 'the key was refused'], [402, 'quota is spent'], [429, 'too many'], [500, 'did not answer']] as const) {
    const outcome = await lookUpAddress(DIRECT, 1, 1, standInFetch(() => new Response('{}', { status })).fetch)
    assert(!outcome.ok, String(status))
    assertStringIncludes(outcome.reason, `HTTP ${status}`)
    assertStringIncludes(outcome.reason, words)
  }
})

test('a street-less answer falls back to the first parts of the whole line, as the phone does', async () => {
  const answer = { results: [{ formatted: 'Hyde Park, London, Greater London, England, United Kingdom', components: { _category: 'natural/water' } }] }
  const outcome = await lookUpAddress(DIRECT, 51.5, -0.16, standInFetch(() => json(answer)).fetch)
  assertEquals(outcome, { ok: true, found: { address: 'Hyde Park, London, Greater London', displayAddress: 'Hyde Park, London, Greater London, England, United Kingdom' } })
})

test('a lookup that cannot reach the Hub fails with words, and the job\'s own stop is not swallowed', async () => {
  const down = await lookUpAddress(HUB, 1, 1, (async () => { throw new TypeError('fetch failed') }) as typeof fetch)
  assertEquals(down, { ok: false, reason: 'The address lookup could not reach the Hub.' })
  const slow = await lookUpAddress(HUB, 1, 1, (async () => { throw new DOMException('timed out', 'TimeoutError') }) as typeof fetch)
  assertEquals(slow, { ok: false, reason: `The address lookup took longer than ${ADDRESS_LOOKUP_TIMEOUT_MS / 1000} s.` })
  const stop = new AbortController()
  stop.abort()
  let threw = false
  try {
    await lookUpAddress(HUB, 1, 1, (async () => { throw new DOMException('aborted', 'AbortError') }) as typeof fetch, stop.signal)
  } catch {
    threw = true
  }
  assert(threw, 'a stopped job stops')
})

// ── The naming order ─────────────────────────────────────────────────────────

/** Metres north of (48.8695, 2.3312), as a latitude. */
const north = (metres: number) => 48.8695 + metres / 111_320

function pose(lat: number, extra: Partial<GeoPose> = {}): GeoPose {
  return { lat, lng: 2.3312, altitudeM: null, bearing: null, accuracyM: 5, ...extra }
}

function scanRow(scanId: string, projectId: string | null, geoPose: GeoPose): ScanManifest {
  return { scanId, projectId, filename: `${scanId}.glb`, name: scanId, geoPose } as ScanManifest
}

function worldOf(scans: ScanManifest[]): WorldProject {
  return { worldId: 'w', shareSlug: 'place-p1', scans, jobs: [] } as unknown as WorldProject
}

test('naming order: an address it has, then the Place\'s typed one, then a scan of the Place within 25 m, then a lookup', () => {
  const named = scanRow('named', 'p1', pose(north(0), { address: 'Already, Here' }))
  assertEquals(planScanAddress(worldOf([named]), named, 'Typed Street 1').kind, 'named-already')

  const noFix = scanRow('nofix', 'p1', { lat: null, lng: null, altitudeM: null, bearing: null, accuracyM: null })
  assertEquals(planScanAddress(worldOf([noFix]), noFix, 'Typed Street 1').kind, 'no-position')

  const fresh = scanRow('fresh', 'p1', pose(north(0)))
  assertEquals(planScanAddress(worldOf([fresh]), fresh, '  Typed Street 1 '), {
    kind: 'named', source: 'place', found: { address: 'Typed Street 1', displayAddress: 'Typed Street 1' },
  })

  const beside = scanRow('beside', 'p1', pose(north(10), { address: '12 Rue de la Paix, Paris', displayAddress: '12 Rue de la Paix, 75002 Paris, France' }))
  const plan = planScanAddress(worldOf([fresh, beside]), fresh, null)
  assert(plan.kind === 'named' && plan.source === 'nearby-scan')
  assertEquals(plan.found, { address: '12 Rue de la Paix, Paris', displayAddress: '12 Rue de la Paix, 75002 Paris, France' })
  assertEquals(plan.fromScanId, 'beside')
  assertEquals(Math.round(plan.distanceM ?? 0), 10)

  const far = scanRow('far', 'p1', pose(north(NEARBY_ADDRESS_RADIUS_M + 15), { address: 'Further Along' }))
  assertEquals(planScanAddress(worldOf([fresh, far]), fresh, null), { kind: 'look-up', lat: north(0), lng: 2.3312 })
})

test('a neighbour in another Place, or any for a scan in no Place, names nothing', () => {
  const fresh = scanRow('fresh', 'p1', pose(north(0)))
  const otherFlat = scanRow('flat-b', 'p2', pose(north(3), { address: 'Flat B, 12 Rue de la Paix' }))
  assertEquals(planScanAddress(worldOf([fresh, otherFlat]), fresh, null).kind, 'look-up')

  const loose = scanRow('loose', null, pose(north(0)))
  const looseBeside = scanRow('loose-2', null, pose(north(2), { address: 'Somewhere Close' }))
  assertEquals(planScanAddress(worldOf([loose, looseBeside]), loose, 'Typed Street 1').kind, 'look-up', 'no Place: no typed address, no neighbours')
})

// ── The job ──────────────────────────────────────────────────────────────────

interface JobRun {
  job: WorldJob
  writes: Array<{ address: string; source: string }>
  failed: string | null
}

async function runJob(scan: ScanManifest, opts: {
  world?: ScanManifest[]
  placeAddress?: string | null
  allowed?: boolean
  lookup?: AddressLookupConfig | null
  fetch?: typeof fetch
  write?: AddressWrite
}): Promise<JobRun> {
  const job = { jobId: 'job-1', type: 'scan-address', status: 'processing', scanId: scan.scanId } as WorldJob
  const world = worldOf(opts.world ?? [scan])
  const run: JobRun = { job, writes: [], failed: null }
  const host: ScanAddressHost = {
    claim: async () => ({ scan, payload: {} }),
    loadWorld: async () => world,
    placeAddress: async () => opts.placeAddress ?? null,
    lookupAllowed: async () => opts.allowed ?? true,
    write: async (_slug, _scan, found, source) => {
      if ((opts.write ?? 'written') === 'written') run.writes.push({ address: found.address, source })
      return opts.write ?? 'written'
    },
    lookup: opts.lookup === undefined ? HUB : opts.lookup,
    fetch: opts.fetch ?? (async () => { throw new Error('no lookup expected') }) as typeof fetch,
    commit: async (_slug, _jobId, mutate) => mutate(job, world),
    fail: async (_slug, _jobId, reason) => { run.failed = reason },
    now: () => '2026-12-24T12:00:00.000Z',
  }
  await runScanAddressJob(host, 'place-p1', 'job-1')
  return run
}

test('the job: a phone that did not say yes gets nothing looked up or written', async () => {
  const run = await runJob(scanRow('s', 'p1', pose(north(0))), { allowed: false, placeAddress: 'Typed Street 1' })
  assertEquals(run.writes, [])
  assertEquals(run.job.status, 'completed')
  assertEquals(run.job.artifacts?.[0]?.type, SCAN_ADDRESS_SKIP_ARTIFACT)
  assertEquals(run.job.artifacts?.[0]?.metadata?.['reason'], 'not-asked')
  assertStringIncludes(run.job.result ?? '', 'Address lookup skipped')
})

test('the job: named from the Place, then from a neighbour, with no lookup', async () => {
  const place = await runJob(scanRow('s', 'p1', pose(north(0))), { placeAddress: 'Typed Street 1' })
  assertEquals(place.writes, [{ address: 'Typed Street 1', source: 'place' }])
  assertEquals(place.job.artifacts?.[0]?.type, SCAN_ADDRESS_ARTIFACT)
  assertEquals(place.job.result, 'Address taken from its Place.')

  const fresh = scanRow('s', 'p1', pose(north(0)))
  const beside = scanRow('beside', 'p1', pose(north(8), { address: 'Next Door 2' }))
  const nearby = await runJob(fresh, { world: [fresh, beside] })
  assertEquals(nearby.writes, [{ address: 'Next Door 2', source: 'nearby-scan' }])
  assertEquals(nearby.job.artifacts?.[0]?.metadata, { source: 'nearby-scan', fromScanId: 'beside', distanceM: 8 })
  assertEquals(nearby.job.result, 'Address taken from a scan of the same Place 8 m away.')
})

test('the job: one lookup when nothing nearby has an address', async () => {
  const hub = standInFetch(() => json(PORTAL_OK))
  const run = await runJob(scanRow('s', 'p1', pose(48.8694567)), { fetch: hub.fetch })
  assertEquals(hub.sent.length, 1)
  assertEquals(run.writes, [{ address: '12 Rue de la Paix, Paris, Île-de-France 75002', source: 'opencage' }])
  assertEquals(run.job.artifacts?.[0]?.metadata, { source: 'opencage', via: 'companion-hub' })
  assertEquals(run.job.result, 'Address looked up from its 11 m square (OpenCage, through Companion Hub and Portal).')
})

test('the job: a failed lookup fails the job with the reason and writes nothing', async () => {
  const run = await runJob(scanRow('s', 'p1', pose(north(0))), {
    fetch: standInFetch(() => json({ error: { code: 'hub_not_paired', message: 'Pair this Hub first.' } }, 503)).fetch,
  })
  assertEquals(run.writes, [])
  assertEquals(run.failed, 'The Hub refused the address lookup (HTTP 503, hub_not_paired): Pair this Hub first.')
})

test('the job: no lookup configured, nothing found, or a scan gone by the write, each a skip with its reason', async () => {
  const none = await runJob(scanRow('s', 'p1', pose(north(0))), { lookup: null })
  assertEquals(none.job.artifacts?.[0]?.metadata?.['reason'], 'no-lookup')
  assertStringIncludes(none.job.result ?? '', 'OPENCAGE_API_KEY')

  const nothing = await runJob(scanRow('s', 'p1', pose(north(0))), {
    fetch: standInFetch(() => json({ results: [{ query: 'x', status: 'ZERO_RESULTS', cached: true }], stats: {} })).fetch,
  })
  assertEquals(nothing.job.artifacts?.[0]?.metadata?.['reason'], 'nothing-found')
  assertEquals(nothing.writes, [])

  const gone = await runJob(scanRow('s', 'p1', pose(north(0))), { placeAddress: 'Typed Street 1', write: 'gone' })
  assertEquals(gone.job.artifacts?.[0]?.metadata?.['reason'], 'gone')
  const namedMeanwhile = await runJob(scanRow('s', 'p1', pose(north(0))), { placeAddress: 'Typed Street 1', write: 'named-already' })
  assertEquals(namedMeanwhile.job.artifacts?.[0]?.metadata?.['reason'], 'named-already')
})

// ── On the real server ───────────────────────────────────────────────────────

interface HubRequest { url: string; authorization: string | undefined; body: unknown }

async function standInHub(): Promise<{ url: string; requests: HubRequest[]; close(): Promise<void> }> {
  const requests: HubRequest[] = []
  const read = async (req: IncomingMessage) => {
    let text = ''
    for await (const chunk of req) text += chunk
    return text
  }
  const server = createServer(async (req, res) => {
    requests.push({ url: req.url ?? '', authorization: req.headers.authorization, body: JSON.parse(await read(req) || 'null') })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(PORTAL_OK))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  }
}

function glb(): Uint8Array<ArrayBuffer> {
  const text = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' } }))
  const padded = new Uint8Array(text.length + ((4 - (text.length % 4)) % 4)).fill(0x20)
  padded.set(text)
  const bytes = new Uint8Array(20 + padded.length)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, 0x46546C67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, bytes.length, true)
  view.setUint32(12, padded.length, true)
  view.setUint32(16, 0x4E4F534A, true)
  bytes.set(padded, 20)
  return bytes
}

async function upload(server: RunningServer, name: string, sidecar: Record<string, unknown>): Promise<string> {
  const form = new FormData()
  form.append('file', new Blob([glb()], { type: 'model/gltf-binary' }), name)
  form.append('metadata', JSON.stringify(sidecar))
  const reply = await server.request('POST', '/upload-scan', { body: form })
  assertEquals(reply.status, 200, reply.text)
  return reply.json<{ filename: string }>().filename
}

async function settledJobs(server: RunningServer, until: (jobs: WorldJob[]) => boolean): Promise<WorldJob[]> {
  const deadline = Date.now() + 40_000
  while (Date.now() < deadline) {
    const reply = await server.get('/worlds/default/jobs')
    assertEquals(reply.status, 200, reply.text)
    const jobs = reply.json<WorldJob[]>()
    if (until(jobs) && jobs.every((job) => job.status === 'completed' || job.status === 'failed')) return jobs
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error(`the jobs did not settle\n${server.log()}`)
}

test('a Hub install with no operator opt-in does not send an opted-in phone location', async () => {
  const hub = await standInHub()
  const server = await startServer({ HUB_URL: hub.url, HUB_APP_KEY: 'app-key-1', CI_APP_URN: 'urn:ci:app:scan', FLOORPLAN_AUTO: '0' })
  try {
    const capabilities = (await server.get('/capabilities?versions=0')).json<{ addressLookup: unknown }>()
    assertEquals(capabilities.addressLookup, null)
    await upload(server, 'private.glb', {
      sessionId: 'sess-private', geoLat: 48.8694567, geoLng: 2.3312349, geoAccuracy: 6,
      geoFixedAt: '2026-12-24T11:59:00.000Z', geoAddress: null, geoAddressLookup: true,
    })
    await settledJobs(server, all => all.some(job => job.type === 'scan-address'))
    assertEquals(hub.requests.length, 0)
  } finally {
    await server.stop()
    await hub.close()
  }
})

test('on the server: an upload from a phone that said yes is named through the Hub, one that did not is left alone', async () => {
  const hub = await standInHub()
  const server = await startServer({ SCAN_EXTERNAL_GEOCODING: '1', HUB_URL: hub.url, HUB_APP_KEY: 'app-key-1', CI_APP_URN: 'urn:ci:app:scan', FLOORPLAN_AUTO: '0' })
  try {
    const capabilities = (await server.get('/capabilities?versions=0')).json<{ addressLookup: unknown }>()
    assertEquals(capabilities.addressLookup, { provider: 'opencage', via: 'companion-hub' })

    const fix = { geoLat: 48.8694567, geoLng: 2.3312349, geoAccuracy: 6, geoFixedAt: '2026-12-24T11:59:00.000Z' }
    const yes = await upload(server, 'yes.glb', { sessionId: 'sess-yes', ...fix, geoAddress: null, geoAddressLookup: true })
    const no = await upload(server, 'no.glb', { sessionId: 'sess-no', ...fix, geoAddress: null, geoAddressLookup: false })

    const jobs = await settledJobs(server, (all) => all.some((job) => job.type === 'scan-address'))
    const named = jobs.filter((job) => job.type === 'scan-address')
    assertEquals(named.length, 1, `one scan-address job, for the scan that said yes\n${JSON.stringify(named)}`)
    assertEquals(named[0]!.status, 'completed', `${named[0]!.error ?? named[0]!.result}\n${server.log()}`)
    assertEquals(named[0]!.artifacts?.[0]?.metadata, { source: 'opencage', via: 'companion-hub' })

    const sidecar = JSON.parse(await fs.readFile(`${server.scansDir}/${yes.replace(/\.glb$/, '.json')}`, 'utf8')) as Record<string, unknown>
    assertEquals(sidecar['geoAddress'], '12 Rue de la Paix, Paris, Île-de-France 75002')
    assertEquals(sidecar['geoDisplayAddress'], '12 Rue de la Paix, 75002 Paris, France')
    assertEquals(sidecar['geoAddressSource'], 'opencage')
    assertEquals(sidecar['geoLat'], 48.8694567, 'the stored position is not rounded: only what is sent is')

    const untouched = JSON.parse(await fs.readFile(`${server.scansDir}/${no.replace(/\.glb$/, '.json')}`, 'utf8')) as Record<string, unknown>
    assertEquals(untouched['geoAddress'], null)
    assertEquals(untouched['geoAddressSource'], undefined)

    assertEquals(hub.requests.length, 1)
    assertEquals(hub.requests[0]!.url, '/api/geocode/apps/urn%3Aci%3Aapp%3Ascan/reverse')
    assertEquals(hub.requests[0]!.authorization, 'Bearer app-key-1')
    assertEquals(hub.requests[0]!.body, { points: [{ lat: 48.8695, lng: 2.3312 }] })

    // The world's row reads the address too, which the map popups and the Memory push read.
    const world = (await server.get('/worlds/default')).json<WorldProject>()
    const row = world.scans.find((scan) => scan.filename === yes)
    assertEquals(row?.geoPose.address, '12 Rue de la Paix, Paris, Île-de-France 75002')
  } finally {
    await server.stop()
    await hub.close()
  }
})

test('an upload whose scan is not in its world yet is looked for again, and given up on once the waits are spent', async () => {
  const slept: number[] = []
  const sleep = async (ms: number): Promise<void> => { slept.push(ms) }
  const answers: Array<'queued' | 'not-listed' | 'gone'> = ['not-listed', 'not-listed', 'queued']
  let tries = 0
  assertEquals(await queueWhenListed(async () => answers[tries++]!, [1, 2, 3], sleep), 'queued')
  assertEquals(tries, 3)
  assertEquals(slept, [1, 2], 'one wait before each further try')

  slept.length = 0
  tries = 0
  assertEquals(await queueWhenListed(async () => { tries++; return 'not-listed' }, [1, 2], sleep), 'not-listed')
  assertEquals(tries, 3, 'the first try and one after each wait')
  assertEquals(slept, [1, 2])

  slept.length = 0
  assertEquals(await queueWhenListed(async () => 'gone', [1, 2], sleep), 'gone')
  assertEquals(slept, [], 'a scan that is going is not waited for')
  assert(SCAN_ADDRESS_QUEUE_RETRY_MS.reduce((sum, ms) => sum + ms, 0) <= 60_000, 'the waits stay within a minute')
})

