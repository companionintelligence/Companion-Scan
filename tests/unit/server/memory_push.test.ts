/**
 * memory_push.test.ts — Companion Memory push contract tests.
 * Run: node --test memory_push.test.ts
 *
 * The integration tests run against a stub CI-Server (serveFetch, on a loopback
 * port) implementing POST /files/upload and POST /v1/events, so the multipart
 * shape, the x-api-key header, and the event body are asserted as a real server
 * would see them.
 */
import { Hono } from 'hono'
import {
  configFromEnv,
  memoryScanName,
  memorySourceId,
  probeMemory,
  pushScanToMemory,
  registerMemoryPush,
  type MemoryPushConfig,
} from '../../../server/memory_push.ts'
import type { ScanGeoPoseInput } from '../../../server/memory_geo_pose.ts'
import type { EditPatch, ScanManifest } from '../../../src/world/types.ts'
import { scanObjectEdits } from '../../../src/shared/scan-object-edits.ts'
import { composeMat4 } from '../../../src/shared/object-move.ts'
import { multiplyMat4 } from '../../../src/world/mat4.ts'
import { Document, NodeIO } from '@gltf-transform/core'
import { optimizeScan } from '../../../server/pipeline.ts'
import { modelLeftOut } from '../../../src/project/share-model.ts'
import * as fs from 'node:fs/promises'
import { test } from 'node:test'
import { makeTempDir } from '../../../server/fs_util.ts'
import { serveFetch } from './http_server.ts'
import { assertEquals as assertDeepEquals } from './assert.ts'

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`assertion failed: ${msg}`)
}
function assertEquals<T>(a: T, b: T, msg?: string) {
  if (a !== b) throw new Error(`${msg ?? 'assertEquals'}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`)
}

// ── Config ────────────────────────────────────────────────────────────────────

test('configFromEnv: inert unless BOTH url and token are present', () => {
  const none = configFromEnv(() => undefined)
  assertEquals(none.enabled, false, 'no env = disabled')

  const urlOnly = configFromEnv((k) => (k === 'CI_SERVER_URL' ? 'http://x/api' : undefined))
  assertEquals(urlOnly.enabled, false, 'url without token = disabled')

  const tokenOnly = configFromEnv((k) => (k === 'CI_SERVER_TOKEN' ? 'k' : undefined))
  assertEquals(tokenOnly.enabled, false, 'token without url = disabled')

  const both = configFromEnv((k) => ({
    CI_SERVER_URL: 'http://gateway:8642/api/',
    CI_SERVER_TOKEN: 'secret-key',
  } as Record<string, string>)[k])
  assertEquals(both.enabled, true)
  assertEquals(both.baseUrl, 'http://gateway:8642/api', 'trailing slash stripped')
  assertEquals(both.sourceSystem, 'companion-scan', 'default source system')
})

test('configFromEnv: whitespace-only values do not enable the integration', () => {
  const cfg = configFromEnv((k) => ({ CI_SERVER_URL: '  ', CI_SERVER_TOKEN: ' ' } as Record<string, string>)[k])
  assertEquals(cfg.enabled, false)
})

test('configFromEnv: onHub is set by any name a Companion Hub gives its apps', () => {
  assertEquals(configFromEnv(() => undefined).onHub, false, 'no Hub names = not on a Hub')
  for (const name of ['APP_LOCAL_DOMAIN', 'APP_DOMAIN', 'APP_BASE_HOST', 'HUB_GATEWAY_ALLOWED_HOSTS']) {
    assertEquals(configFromEnv((k) => (k === name ? 'scan.hub.ci.lan' : undefined)).onHub, true, name)
  }
  assertEquals(configFromEnv((k) => (k === 'APP_LOCAL_DOMAIN' ? '  ' : undefined)).onHub, false, 'a blank name does not count')
})

// ── Stub CI-Server ────────────────────────────────────────────────────────────

interface Seen {
  uploadAuth?: string | null
  uploadFilename?: string
  uploadBytes?: number
  uploadSkipDescription?: string | null
  /**
   * Every upload in order, not just the last. The splat pipeline can attach a
   * second file, and "exactly one splat encoding was uploaded" is a claim only
   * the full list can settle — `uploadFilename` alone would show the winner and
   * hide however many attempts came before it.
   */
  uploads: Array<{ name: string; bytes: number }>
  /** The routes hit, in order: `upload`, `events`, then `finish`. */
  order: string[]
  finishAuth?: string | null
  finishBody?: unknown
  eventAuth?: string | null
  eventBody?: {
    events: Array<{
      source_system: string
      source_id: string
      kind: string
      occurred_at: string
      title?: string
      description?: string
      payload: Record<string, unknown>
    }>
  }
}

async function stubServer(opts: {
  uploadStatus?: number
  eventStatus?: number
  finishStatus?: number
  duplicate?: boolean
  rejectReason?: string
} = {}) {
  const seen: Seen = { uploads: [], order: [] }
  let nextFileId = 0
  const server = await serveFetch(async (req) => {
    const u = new URL(req.url)
    // Path is the API base + route: the gateway strips /api before CI-Server,
    // so the stub accepts either shape.
    if (u.pathname.endsWith('/files/upload') && req.method === 'POST') {
      seen.order.push('upload')
      seen.uploadAuth = req.headers.get('x-api-key')
      if (opts.uploadStatus && opts.uploadStatus >= 400) {
        return new Response('nope', { status: opts.uploadStatus })
      }
      const form = await req.formData()
      const f = form.get('files')
      if (f instanceof File) {
        seen.uploadFilename = f.name
        seen.uploadBytes = (await f.arrayBuffer()).byteLength
        seen.uploads.push({ name: f.name, bytes: seen.uploadBytes })
      }
      seen.uploadSkipDescription = form.get('skipDescription') as string | null
      // Distinct ids per upload: the GLB is always first, so `file-uuid-1`
      // still means the mesh in every test written before splats existed.
      return Response.json([{ id: `file-uuid-${++nextFileId}` }])
    }
    if (u.pathname.endsWith('/v1/events') && req.method === 'POST') {
      seen.order.push('events')
      seen.eventAuth = req.headers.get('x-api-key')
      seen.eventBody = await req.json()
      if (opts.eventStatus && opts.eventStatus >= 400) {
        return new Response('bad request', { status: opts.eventStatus })
      }
      if (opts.rejectReason) {
        return Response.json({ ingested: 0, duplicate: 0, rejected: [{ index: 0, reason: opts.rejectReason }] })
      }
      return Response.json(
        opts.duplicate ? { ingested: 0, duplicate: 1, rejected: [] } : { ingested: 1, duplicate: 0, rejected: [] },
      )
    }
    if (u.pathname.endsWith('/v1/ingest/finish') && req.method === 'POST') {
      seen.order.push('finish')
      seen.finishAuth = req.headers.get('x-api-key')
      seen.finishBody = await req.json()
      if (opts.finishStatus && opts.finishStatus >= 400) {
        return new Response('finish failed', { status: opts.finishStatus })
      }
      return Response.json({ ok: true })
    }
    return new Response('not found', { status: 404 })
  })
  return { base: `${server.url}/api`, seen, close: () => server.close() }
}

function cfgFor(base: string): MemoryPushConfig {
  return {
    enabled: true,
    baseUrl: base,
    token: 'secret-key',
    sourceSystem: 'companion-scan',
    timeoutMs: 10_000,
    maxUploadBytes: 1024 * 1024,
  }
}

const SCAN: ScanManifest = {
  scanId: 'scan-session-123',
  sessionId: 'session-123',
  filename: 'room.glb',
  name: 'Living Room',
  glbUrl: '/scans/room.glb',
  metadataUrl: '/scans/room.json',
  geoPose: {
    lat: 35.0046,
    lng: -116.0017,
    altitudeM: null,
    bearing: 81.5,
    accuracyM: null,
    fixedAt: '2026-08-01T10:00:00.000Z',
    address: '220 Sample Street, Exampleville, CA',
    displayAddress: '220 Sample Street, Exampleville, Example County, CA, USA',
  },
  localToWorld: null,
  accuracyM: null,
  capturedAt: '2026-08-01T10:05:00.000Z',
  pointCount: 1303,
  detectionCount: 0,
  layerIndex: [],
  status: 'ready',
} as unknown as ScanManifest

/**
 * Detections sidecar shapes:
 *   'none'   — no sidecar at all (splat-detect never ran)
 *   'legacy' — the label+position-only shape older sidecars carry, and the only
 *              shape this push understood before extents shipped
 *   'full'   — what splat_analyzer actually writes: an oriented 3D box per
 *              object (position/rotation/scale) plus the per-view frames its
 *              clustering voted over
 */
type DetectFixture = 'none' | 'legacy' | 'full'

/** The real run_local.py shape, down to the per-frame `score` the peak comes from. */
const FULL_INTERACTIONS = {
  objects: [
    {
      label: 'sofa',
      position: { x: 1, y: 0, z: 2 },
      rotation: { x: 0, y: 0.7071, z: 0, w: 0.7071 },
      scale: { x: 2.05, y: 0.82, z: 0.94 },
      frames: [
        { frame_idx: 3, box: [0, 0, 100, 100], score: 0.31 },
        { frame_idx: 5, box: [4, 4, 90, 90], score: 0.47 },
        { frame_idx: 9, box: [8, 8, 80, 80], score: 0.22 },
      ],
    },
    {
      label: 'plant',
      position: { x: -1, y: 0, z: 0.5 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      scale: { x: 0.4, y: 1.104, z: 0.4 },
      frames: [{ frame_idx: 2, box: [0, 0, 30, 60], score: 0.18 }],
    },
    // No frames — an object-level score is the only confidence on offer.
    { label: 'sofa', position: { x: 3, y: 0, z: 1 }, scale: { x: 1.8, y: 0.8, z: 0.9 }, score: 0.19 },
  ],
  frame_annotations: {},
}

/** What splat_detect.ts lands beside the sidecar; thresholds left at the analyzer's defaults. */
const DETECT_MANIFEST = {
  schemaVersion: 1,
  tool: 'splat-analyzer',
  status: 'ok',
  createdAt: '2026-08-01T11:00:00.000Z',
  interactionsPath: 'room.interactions.json',
  objectCount: 3,
  prompt: 'sofa, chair, table, tv, lamp, plant',
  params: {
    python: '/home/ci/.venvs/splat-analyzer/bin/python',
    detectDir: '/home/ci/splat_analyzer',
    hipVisibleDevices: '1',
    pointSplatSize: '6',
    quality: 'medium',
    renderer: 'point',
  },
  sessionId: 'session-123',
  scanId: 'scan-session-123',
}

/** A scans dir containing room.glb (+ optionally detection sidecars). */
async function tempScans(
  detections: DetectFixture,
  opts: {
    detectManifest?: boolean
    interactions?: unknown
    /**
     * Extra binary artifacts beside the mesh: filename -> byte length. Sizes
     * matter more than contents here — `discoverSplatArtifacts` stats the file
     * and the upload cap compares against what stat reported.
     */
    files?: Record<string, number>
    /**
     * Extra JSON sidecars: filename -> value, written verbatim. Verbatim so a
     * value like `[]` can be tested: an array is a thing a sidecar can hold and
     * a manifest reader must reject.
     */
    sidecars?: Record<string, unknown>
  } = {},
): Promise<string> {
  const dir = await makeTempDir({ prefix: 'memory-push-test-' })
  await fs.writeFile(`${dir}/room.glb`, new Uint8Array([0x67, 0x6c, 0x54, 0x46, 1, 2, 3, 4]))
  if (opts.interactions !== undefined) {
    await fs.writeFile(`${dir}/room.interactions.json`, JSON.stringify(opts.interactions))
  } else if (detections === 'full') {
    await fs.writeFile(`${dir}/room.interactions.json`, JSON.stringify(FULL_INTERACTIONS))
  } else if (detections === 'legacy') {
    await fs.writeFile(`${dir}/room.interactions.json`, JSON.stringify({
        objects: [
          { label: 'sofa', position: { x: 1, y: 0, z: 2 } },
          { label: 'plant', position: { x: -1, y: 0, z: 0.5 } },
          { label: 'sofa', position: { x: 3, y: 0, z: 1 } },
        ],
      }))
  }
  if (opts.detectManifest) {
    await fs.writeFile(`${dir}/room.splat-detect.manifest.json`, JSON.stringify(DETECT_MANIFEST))
  }
  for (const [name, size] of Object.entries(opts.files ?? {})) {
    await fs.writeFile(`${dir}/${name}`, new Uint8Array(size))
  }
  for (const [name, value] of Object.entries(opts.sidecars ?? {})) {
    await fs.writeFile(`${dir}/${name}`, JSON.stringify(value))
  }
  return dir
}

/** Narrow one wire object out of the event payload. */
function objectsIn(ev: { payload: Record<string, unknown> }): Array<Record<string, unknown>> {
  return ev.payload.objects as Array<Record<string, unknown>>
}

// ── Integration ───────────────────────────────────────────────────────────────

test('push: uploads the GLB then records a capture.scan event with geo + detections', async () => {
  const srv = await stubServer()
  const dir = await tempScans('full', { detectManifest: true })
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })

    // Auth: the brokered API key, on BOTH calls.
    assertEquals(srv.seen.uploadAuth, 'secret-key', 'upload sends x-api-key')
    assertEquals(srv.seen.eventAuth, 'secret-key', 'event sends x-api-key')

    // Upload: multipart field `files`, correct filename + bytes.
    assertEquals(srv.seen.uploadFilename, 'room.glb')
    assertEquals(srv.seen.uploadBytes, 8)
    assertEquals(srv.seen.uploadSkipDescription, 'true', 'mesh needs no vision description')
    assertEquals(result.glbFileId, 'file-uuid-1')

    // Event shape.
    const ev = srv.seen.eventBody!.events[0]
    assertEquals(srv.seen.eventBody!.events.length, 1, 'batch of one')
    assertEquals(ev.source_system, 'companion-scan')
    assertEquals(ev.source_id, 'scan-session-123', 'source_id = scanId for idempotency')
    assertEquals(ev.kind, 'capture.scan')
    assertEquals(ev.occurred_at, '2026-08-01T10:05:00.000Z', 'uses capturedAt')
    assert(ev.title!.includes('Living Room'), 'title names the scan')
    assert(ev.title!.includes('Sample Street'), 'title carries the place')

    // Geo travels in payload (this endpoint has no top-level geo column).
    const loc = ev.payload.location as Record<string, unknown>
    assertEquals(loc.lat, 35.0046)
    assertEquals(loc.lon, -116.0017, 'lng is mapped to lon')
    assertEquals(loc.address, '220 Sample Street, Exampleville, CA')

    assertEquals(ev.payload.glb_file_id, 'file-uuid-1', 'event references the uploaded file')
    assertEquals(ev.payload.point_count, 1303)
    assertEquals(ev.payload.detection_count, 3)
    assertEquals(JSON.stringify(ev.payload.detected_labels), JSON.stringify(['plant', 'sofa']), 'labels deduped + sorted')
    assertEquals((ev.payload.objects as unknown[]).length, 3)

    assertEquals(result.eventIngested, 1)
    assertEquals(result.detectionCount, 3)
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

// ── Object geometry ───────────────────────────────────────────────────────────
//
// The sidecar's oriented boxes are the only real extents in this system.
// src/export/gltf.ts writes no `dimensions` for its detection boxes. It draws
// them as flagged placeholders, sized from a 2D bbox fraction times hard-coded
// constants: plausible-looking, invented, and deliberately not a source here.
// These tests pin the real numbers to the wire.

test('push: each object carries its 3D extent, orientation, confidence and votes', async () => {
  const srv = await stubServer()
  const dir = await tempScans('full', { detectManifest: true })
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    const objects = objectsIn(srv.seen.eventBody!.events[0])
    assertEquals(objects.length, 3)

    const sofa = objects[0]
    assertEquals(sofa.label, 'sofa')
    assertEquals(JSON.stringify(sofa.position), JSON.stringify({ x: 1, y: 0, z: 2 }))
    assertEquals(
      JSON.stringify(sofa.rotation),
      JSON.stringify({ x: 0, y: 0.7071, z: 0, w: 0.7071 }),
      'the box orientation survives the push',
    )
    assertEquals(
      JSON.stringify(sofa.extent_m),
      JSON.stringify({ x: 2.05, y: 0.82, z: 0.94 }),
      'extent is the sidecar scale verbatim, in metres',
    )
    assertEquals(
      JSON.stringify(sofa.extent_mm),
      JSON.stringify({ x: 2050, y: 820, z: 940 }),
      'and in whole millimetres, ready for ci.inventory length_mm/width_mm/height_mm',
    )
    // 0.47 is the best of the three per-view scores, not the first or the mean:
    // it is the value min_peak_score gates on.
    assertEquals(sofa.confidence, 0.47, 'confidence is the peak per-view score')
    assertEquals(sofa.frame_votes, 3, 'frame_votes is what min_votes gates on')

    // 1.104 m rounds to 1104 mm — the mm form is a rounding of the same
    // measurement, never an independent number.
    assertEquals(JSON.stringify(objectsIn(srv.seen.eventBody!.events[0])[1].extent_mm),
      JSON.stringify({ x: 400, y: 1104, z: 400 }))

    // Third object has no frames: the object-level score stands in, and no
    // vote count is invented for it.
    assertEquals(objects[2].confidence, 0.19, 'object-level score is used when there are no frames')
    assertEquals('frame_votes' in objects[2], false, 'no frames means no vote count is invented')

    assertEquals(result.extentCount, 3, 'the result reports how many extents shipped')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: extents travel with their frame of reference and the detector that produced them', async () => {
  const srv = await stubServer()
  const dir = await tempScans('full', { detectManifest: true })
  try {
    await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    const meta = srv.seen.eventBody!.events[0].payload.object_extents as Record<string, unknown>
    assert(meta, 'extents are qualified, never bare numbers')

    assertEquals(meta.units, 'm')
    assertEquals(meta.frame, 'splat_local', 'the splat frame, not the world/ENU frame in `location`')
    assertEquals(meta.world_frame_aligned, false, 'that alignment is unvalidated (SPLAT_DETECT_ROADMAP phase 3)')
    assertEquals(meta.calibrated, false, 'never validated on a furnished room (phase 1)')
    assert(String(meta.caveat).includes('not measured dimensions'), 'the caveat says what these are not')
    assert(String(meta.convention).includes('box centre'), 'the convention says what position means')

    // The detector's own parameters, so a consumer can tell a default-threshold
    // run from a calibrated one.
    const det = meta.detector as Record<string, unknown>
    assertEquals(det.tool, 'splat-analyzer')
    assertEquals(det.prompt, 'sofa, chair, table, tv, lamp, plant')
    assertEquals(det.quality, 'medium')
    assertEquals(det.renderer, 'point')
    assertEquals(det.run_at, '2026-08-01T11:00:00.000Z')
    // Unset thresholds mean "splat_analyzer's own default" — recorded as absent
    // rather than guessed at, since that number belongs to the tool.
    assertEquals(det.score_threshold, null)
    assertEquals(det.min_votes, null)
    assertEquals(det.min_peak_score, null)

    const raw = JSON.stringify(srv.seen.eventBody)
    assert(!raw.includes('/home/ci/'), 'appliance filesystem paths are not forwarded')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: a sidecar with no detect manifest still ships extents, with the detector unknown', async () => {
  const srv = await stubServer()
  const dir = await tempScans('full')
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    const meta = srv.seen.eventBody!.events[0].payload.object_extents as Record<string, unknown>
    assertEquals(result.extentCount, 3, 'the measurements are the point; ship them')
    assertEquals(meta.detector, null, 'but never claim parameters we did not read')
    assertEquals(meta.calibrated, false)
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: a legacy label+position sidecar pushes exactly as it did before', async () => {
  const srv = await stubServer()
  const dir = await tempScans('legacy')
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    const ev = srv.seen.eventBody!.events[0]
    assertEquals(result.detectionCount, 3, 'extent-less objects are still memories')
    assertEquals(result.extentCount, 0)
    assertEquals(objectsIn(ev).length, 3)
    assertEquals('extent_m' in objectsIn(ev)[0], false, 'no extent is invented for them')
    assertEquals('object_extents' in ev.payload, false, 'and nothing is qualified that is not there')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: degenerate and sub-millimetre extents are dropped, not rounded to zero', async () => {
  const srv = await stubServer()
  // ci.inventory CHECKs its SI columns > 0, so a zero axis must not reach it.
  const dir = await tempScans('full', {
    interactions: {
      objects: [
        { label: 'flat', position: { x: 0, y: 0, z: 0 }, scale: { x: 0, y: 1, z: 1 } },
        { label: 'tiny', position: { x: 1, y: 0, z: 0 }, scale: { x: 0.0004, y: 0.5, z: 0.5 } },
        { label: 'mirrored', position: { x: 2, y: 0, z: 0 }, scale: { x: -1.2, y: 0.5, z: 0.5 } },
      ],
    },
  })
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    const objects = objectsIn(srv.seen.eventBody!.events[0])

    assertEquals('extent_m' in objects[0], false, 'a zero-thickness box is not an extent')
    assertEquals('extent_mm' in objects[0], false)

    assertEquals((objects[1].extent_m as Record<string, number>).x, 0.0004, 'the raw metres survive')
    assertEquals('extent_mm' in objects[1], false, 'but 0.4mm must not round to a 0mm column value')

    assertEquals(
      JSON.stringify(objects[2].extent_m),
      JSON.stringify({ x: 1.2, y: 0.5, z: 0.5 }),
      'a negative scale is a mirrored axis, not a negative side length',
    )

    assertEquals(result.detectionCount, 3, 'all three are still recorded as detections')
    assertEquals(result.extentCount, 2, 'only the two usable extents count')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: works with no detections sidecar', async () => {
  const srv = await stubServer()
  const dir = await tempScans('none')
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    assertEquals(result.detectionCount, 0)
    const ev = srv.seen.eventBody!.events[0]
    assertEquals(ev.payload.detection_count, 0)
    assertEquals((ev.payload.detected_labels as unknown[]).length, 0)
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: re-push of the same scan is reported as duplicate, not an error', async () => {
  const srv = await stubServer({ duplicate: true })
  const dir = await tempScans('none')
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    assertEquals(result.eventDuplicate, 1)
    assertEquals(result.eventIngested, 0)
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: a push that brings a 3D file the last one went without is a new event, and one that brings none is a duplicate', async () => {
  const dir = await makeTempDir()
  try {
    await fs.writeFile(`${dir}/room.glb`, 'glb')
    await fs.writeFile(`${dir}/room.sog`, 'splat')
    const refused = new Set(['room.glb', 'room.sog'])
    const known = new Set<string>()
    const push = async (scan = SCAN) => {
      const { eventDuplicate, leftOut } = await pushScanToMemory(cfgFor('http://memory.invalid'), scan, {
        scansDir: dir,
        fetch: async (input, init) => {
          if (String(input).endsWith('/files/upload')) {
            const [file] = (init!.body as FormData).getAll('files') as File[]
            return refused.has(file!.name) ? new Response('too big', { status: 413 }) : Response.json([{ id: file!.name }])
          }
          if (!String(input).endsWith('/v1/events')) return Response.json({})
          const [event] = JSON.parse(String(init?.body)).events as { source_id: string }[]
          const duplicate = known.has(event!.source_id)
          known.add(event!.source_id)
          return Response.json(duplicate ? { ingested: 0, duplicate: 1, rejected: [] } : { ingested: 1, duplicate: 0, rejected: [] })
        },
      })
      return [eventDuplicate === 0 ? 'new' : 'duplicate', ...leftOut]
    }
    assertDeepEquals(await push(), ['new', 'glb', 'splat'])
    assertDeepEquals(await push(), ['duplicate', 'glb', 'splat'])
    refused.delete('room.glb')
    assertDeepEquals(await push(), ['new', 'splat'])
    refused.delete('room.sog')
    assertDeepEquals(await push(), ['new'])
    // What Memory has whole stays whole when a repeat of it is refused.
    refused.add('room.glb')
    assertDeepEquals(await push(), ['duplicate'])
    // A walk that ended with no file of its own has no 3D model to leave out. The one a solve makes later still goes.
    const walk = { ...SCAN, scanId: 'scan-walk', sessionId: 'walk', filename: 'walk.glb' }
    assertDeepEquals([await push(walk), await push(walk)], [['new'], ['duplicate']])
    await fs.writeFile(`${dir}/walk.glb`, 'glb')
    assertDeepEquals([await push(walk), await push(walk)], [['new'], ['duplicate']])
  } finally {
    await fs.rm(dir, { recursive: true })
  }
})

test('automatic retries reuse accepted files and publish only an improved event, whichever model arrived first', async (t) => {
  for (const missing of ['room.sog', 'room.glb']) {
    const dir = await makeTempDir()
    t.after(() => fs.rm(dir, { recursive: true }))
    await fs.writeFile(`${dir}/room.glb`, 'glb')
    await fs.writeFile(`${dir}/room.sog`, 'splat')
    const attempts: string[] = []
    const events: { source_id: string; payload: { file_ids: string[] } }[] = []
    let unavailable = true
    const push = () => pushScanToMemory(cfgFor('http://memory.invalid'), SCAN, {
      scansDir: dir, automatic: true,
      fetch: async (input, init) => {
        if (String(input).endsWith('/files/upload')) {
          const { name } = (init!.body as FormData).get('files') as File
          attempts.push(name)
          if (unavailable && name === missing) return new Response(null, { status: 503 })
          return Response.json([{ id: name }])
        }
        if (String(input).endsWith('/v1/events')) {
          events.push(...JSON.parse(String(init?.body)).events)
          return Response.json({ ingested: 1 })
        }
        return Response.json({})
      },
    })
    assertEquals((await push()).retryFiles, true)
    assertEquals((await push()).retryFiles, true)
    assertEquals(events.length, 1)
    unavailable = false
    const healed = await push()
    assertDeepEquals(healed.leftOut, [])
    assertEquals(healed.retryFiles, false)
    assertDeepEquals(attempts, ['room.glb', 'room.sog', missing, missing])
    assertEquals(events.length, 2)
    assert(events[0]!.source_id !== events[1]!.source_id, 'Memory accepts the improved event')
    assertDeepEquals(events[1]!.payload.file_ids, ['room.glb', 'room.sog'])
  }
})

test('a disconnect acknowledging a recovered file retries the same revision without another file upload', async (t) => {
  const dir = await makeTempDir()
  t.after(() => fs.rm(dir, { recursive: true }))
  await fs.writeFile(`${dir}/room.glb`, 'glb')
  const sent: string[] = []
  let uploads = 0
  const push = () => pushScanToMemory(cfgFor('http://memory.invalid'), SCAN, {
    scansDir: dir, automatic: true,
    fetch: async (input, init) => {
      if (String(input).endsWith('/files/upload')) {
        return ++uploads === 1 ? new Response(null, { status: 503 }) : Response.json([{ id: 'recovered' }])
      }
      if (String(input).endsWith('/v1/events')) {
        sent.push(JSON.parse(String(init?.body)).events[0].source_id)
        if (sent.length === 2) throw new Error('disconnected')
        return Response.json(sent.length === 1 ? { ingested: 1 } : { duplicate: 1 })
      }
      return Response.json({})
    },
  })
  const first = await push()
  assertEquals(first.retryFiles, true)
  assertEquals(await push().catch(error => error.message), 'disconnected')
  const receipt = JSON.parse(await fs.readFile(`${dir}/room.memory-push.json`, 'utf8'))
  assertEquals(receipt.sourceId, first.sourceId)
  assertDeepEquals(receipt.leftOut, ['glb'])
  const recovered = await push()
  assertEquals(recovered.glbFileId, 'recovered')
  assertDeepEquals(recovered.leftOut, [])
  assertEquals(uploads, 2)
  assertDeepEquals(sent, [first.sourceId, recovered.sourceId, recovered.sourceId])
})

test('only transient failures retry automatically, even when a second file failed permanently', async (t) => {
  const dir = await makeTempDir()
  t.after(() => fs.rm(dir, { recursive: true }))
  await fs.writeFile(`${dir}/room.glb`, 'glb')
  await fs.writeFile(`${dir}/room.sog`, 'splat')
  let refused = true
  let glbAttempts = 0
  let splatAttempts = 0
  const push = (automatic = true) => pushScanToMemory(cfgFor('http://memory.invalid'), SCAN, {
    scansDir: dir, automatic,
    fetch: async (input, init) => {
      if (!String(input).endsWith('/files/upload')) return Response.json({ ingested: 1 })
      const { name } = (init!.body as FormData).get('files') as File
      if (name === 'room.glb') {
        glbAttempts++
        if (refused) return new Response(null, { status: 413 })
      } else {
        splatAttempts++
        if (splatAttempts === 1) throw new TypeError('connection reset')
        if (splatAttempts === 2) return new Response(null, { status: 429 })
        if (splatAttempts === 3) return Response.json([{ id: 42 }])
      }
      return Response.json([{ id: name }])
    },
  })
  for (let attempt = 0; attempt < 3; attempt++) assertEquals((await push()).retryFiles, true)
  const partial = await push()
  assertDeepEquals(partial.leftOut, ['glb'])
  assertEquals(partial.retryFiles, false)
  assertEquals(glbAttempts, 1)
  refused = false
  assertDeepEquals((await push(false)).leftOut, [])
  assertEquals(glbAttempts, 2)
  assertEquals(splatAttempts, 4)
})

test('a retry never borrows a file receipt from another key, owner, or different bytes of the same size', async (t) => {
  const dir = await makeTempDir()
  t.after(() => fs.rm(dir, { recursive: true }))
  await fs.writeFile(`${dir}/room.glb`, 'one')
  await fs.writeFile(`${dir}/room.sog`, 'splat')
  let uploads = 0
  const push = (token: string, ownerSub: string) => pushScanToMemory({ ...cfgFor('http://memory.invalid'), token }, SCAN, {
    scansDir: dir, automatic: true, ownerSub,
    fetch: async (input, init) => {
      if (!String(input).endsWith('/files/upload')) return Response.json({ ingested: 1 })
      const { name } = (init!.body as FormData).get('files') as File
      return name === 'room.sog' ? new Response(null, { status: 503 }) : Response.json([{ id: `file-${++uploads}` }])
    },
  })
  assertEquals((await push('secret-key', 'alice')).glbFileId, 'file-1')
  assertEquals((await push('secret-key', 'alice')).glbFileId, 'file-1')
  await fs.writeFile(`${dir}/room.glb`, 'two')
  assertEquals((await push('secret-key', 'alice')).glbFileId, 'file-2')
  assertEquals((await push('rotated-key', 'alice')).glbFileId, 'file-3')
  assertEquals((await push('rotated-key', 'bob')).glbFileId, 'file-4')
  const receipt = await fs.readFile(`${dir}/room.memory-push.json`, 'utf8')
  assert(!receipt.includes('rotated-key') && !receipt.includes('bob'), 'credentials and identity stay out of receipts')
  await fs.writeFile(`${dir}/room.memory-push.json`, receipt.replace('file-4', 'unrelated'))
  assertEquals((await push('rotated-key', 'bob')).glbFileId, 'file-5')
})

test('push: a missing GLB still records the memory, with a skip reason', async () => {
  const srv = await stubServer()
  const dir = await makeTempDir({ prefix: 'memory-push-empty-' })
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    assertEquals(result.glbFileId, null)
    assert(result.glbSkippedReason, 'a skip reason is reported')
    assertEquals(srv.seen.eventBody!.events.length, 1, 'the event is still ingested')
    assert(srv.seen.eventBody!.events[0].payload.glb_skipped_reason, 'skip reason travels in the payload')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: an oversized GLB is skipped but the event still lands', async () => {
  const srv = await stubServer()
  const dir = await tempScans('none')
  try {
    const cfg = { ...cfgFor(srv.base), maxUploadBytes: 4 } // file is 8 bytes
    const result = await pushScanToMemory(cfg, SCAN, { scansDir: dir })
    assertEquals(result.glbFileId, null)
    assert(result.glbSkippedReason!.includes('over the'), `got: ${result.glbSkippedReason}`)
    assertEquals(srv.seen.uploadFilename, undefined, 'no upload attempted')
    assertEquals(result.eventIngested, 1)
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: a GLB over the cap is not read, only its size is looked at', async () => {
  // A scan can be gigabytes. Reading it whole only to find it too big cost the memory and the time of the read.
  const srv = await stubServer()
  const dir = await tempScans('none')
  const read: string[] = []
  try {
    const cfg = { ...cfgFor(srv.base), maxUploadBytes: 4 } // file is 8 bytes
    const result = await pushScanToMemory(cfg, SCAN, {
      scansDir: dir,
      readFile: (path) => {
        read.push(path)
        return fs.readFile(path)
      },
    })
    assertEquals(result.glbSkippedReason, 'glb is 8 bytes, over the 4 limit')
    assert(!read.includes(`${dir}/${SCAN.filename}`), `the GLB was read: ${read.join(', ')}`)
    assertEquals(result.eventIngested, 1)
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: the Share sheet tells each reason the model was left out apart, in the words the push gives it', async () => {
  // src/project/share-model.ts modelLeftOut reads glbSkippedReason from the job's artifact, as main.ts writes it there.
  const leftOut = (result: { glbFileId: string | null; glbSkippedReason?: string }) => modelLeftOut({
    jobId: 'job', status: 'completed',
    artifacts: [{ type: 'memory-event', label: 'Living Room in Companion Memory', metadata: { glbFileId: result.glbFileId, glbSkippedReason: result.glbSkippedReason ?? null } }],
  })
  const cases: Array<[string, { upload?: number; cap?: number; empty?: boolean }, ReturnType<typeof modelLeftOut>]> = [
    ['sent', {}, null],
    ['over the cap', { cap: 4 }, 'too-big'],
    ['not on disk', { empty: true }, 'missing'],
    ['refused by Memory', { upload: 413 }, 'refused'],
  ]
  for (const [what, { upload, cap, empty }, expected] of cases) {
    const srv = await stubServer(upload ? { uploadStatus: upload } : {})
    const dir = empty ? await makeTempDir({ prefix: 'memory-push-empty-' }) : await tempScans('none')
    try {
      const cfg = { ...cfgFor(srv.base), ...(cap ? { maxUploadBytes: cap } : {}) }
      assertEquals(leftOut(await pushScanToMemory(cfg, SCAN, { scansDir: dir })), expected, what)
    } finally {
      await srv.close()
      await fs.rm(dir, { recursive: true })
    }
  }
})

test('push: a failed upload degrades to event-only rather than losing the capture', async () => {
  const srv = await stubServer({ uploadStatus: 500 })
  const dir = await tempScans('none')
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    assertEquals(result.glbFileId, null)
    assert(result.glbSkippedReason!.includes('500'), `got: ${result.glbSkippedReason}`)
    assertEquals(result.eventIngested, 1, 'the memory is still recorded')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: a failed event ingest throws, and the error never leaks the token', async () => {
  const srv = await stubServer({ eventStatus: 401 })
  const dir = await tempScans('none')
  try {
    await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    throw new Error('expected a throw')
  } catch (err) {
    const msg = String(err)
    assert(msg.includes('401'), `expected the status in the error, got: ${msg}`)
    assert(!msg.includes('secret-key'), 'the API key must never appear in an error')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: a per-event rejection surfaces as a failure with its reason', async () => {
  const srv = await stubServer({ rejectReason: 'occurred_at must be ISO8601' })
  const dir = await tempScans('none')
  try {
    await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    throw new Error('expected a throw')
  } catch (err) {
    assert(String(err).includes('ISO8601'), `got: ${err}`)
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

// ── Observation promotion and the source id ───────────────────────────────────
//
// After the event is recorded, the push asks Memory to promote the scan's sightings now. A failure
// there is reported in `observationPromotion` and never thrown: the event is already in Memory.

/** Two Tags, one with a score: the sidecar the promotion and source-id tests push. */
const TAGS_SIDECAR = {
  detections: [
    { label: 'lamp', worldPos: { x: 1, y: 2, z: 3 }, confidence: 0.62 },
    { label: 'chair', worldPos: { x: 0, y: 0, z: 1 } },
  ],
}

/** A fetch that answers every request as the real one does, except the promotion request, which cannot connect. */
function unreachableFinishFetch(): typeof fetch {
  const real = fetch
  const wrapped = (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url.endsWith('/v1/ingest/finish')) return Promise.reject(new Error('socket hang up'))
    return real(input, init)
  }
  return wrapped as typeof fetch
}

test('push: the promotion is requested after the event, with the same key and the one stage', async () => {
  const srv = await stubServer()
  const dir = await tempScans('none', { sidecars: { 'room.json': TAGS_SIDECAR } })
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    assertEquals(srv.seen.order.join(','), 'upload,events,finish', 'the promotion comes last, after the event')
    assertEquals(srv.seen.finishAuth, 'secret-key', 'the promotion sends x-api-key')
    assertEquals(
      JSON.stringify(srv.seen.finishBody),
      JSON.stringify({ stages: ['promote_observation'] }),
      'names only the one stage',
    )
    assertEquals(result.observationPromotion.ok, true)
    assertEquals(result.observationPromotion.reason, undefined)
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: a duplicate event is still promoted, so a retry completes a push whose promotion failed', async () => {
  const srv = await stubServer({ duplicate: true })
  const dir = await tempScans('none', { sidecars: { 'room.json': TAGS_SIDECAR } })
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    assertEquals(result.eventDuplicate, 1)
    assertEquals(srv.seen.order.includes('finish'), true, 'the promotion is requested for a duplicate too')
    assertEquals(result.observationPromotion.ok, true)
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: a failed promotion request does not fail the push, and its reason never carries the token', async () => {
  const srv = await stubServer({ finishStatus: 500 })
  const dir = await tempScans('none', { sidecars: { 'room.json': TAGS_SIDECAR } })
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    assertEquals(result.eventIngested, 1, 'the event is recorded and the push succeeds')
    assertEquals(result.observationPromotion.ok, false)
    const reason = result.observationPromotion.reason ?? ''
    assert(reason.includes('500'), `expected the status in the reason, got: ${reason}`)
    assert(!reason.includes('secret-key'), 'the API key must never appear in the reason')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: a promotion request that cannot connect does not fail the push', async () => {
  const srv = await stubServer()
  const dir = await tempScans('none', { sidecars: { 'room.json': TAGS_SIDECAR } })
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir, fetch: unreachableFinishFetch() })
    assertEquals(result.eventIngested, 1, 'the event is recorded and the push succeeds')
    assertEquals(srv.seen.order.join(','), 'upload,events', 'the promotion never reached the server')
    assertEquals(result.observationPromotion.ok, false)
    assert(
      (result.observationPromotion.reason ?? '').includes('socket hang up'),
      `got: ${result.observationPromotion.reason}`,
    )
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: a scan without Tags keeps its plain scan id', async () => {
  const srv = await stubServer()
  const dir = await tempScans('none')
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    assertEquals(result.sourceId, 'scan-session-123')
    assertEquals(srv.seen.eventBody!.events[0].source_id, 'scan-session-123')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: a scan with Tags carries their revision in its source id, and the event uses it', async () => {
  const srv = await stubServer()
  const dir = await tempScans('none', { sidecars: { 'room.json': TAGS_SIDECAR } })
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    assert(/^scan-session-123:[0-9a-f]{12}$/.test(result.sourceId), `got: ${result.sourceId}`)
    assertEquals(srv.seen.eventBody!.events[0].source_id, result.sourceId)
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: the same Tags keep their source id, and an edited Tag gets a new one', async () => {
  const srv = await stubServer()
  const first = await tempScans('none', { sidecars: { 'room.json': TAGS_SIDECAR } })
  const again = await tempScans('none', { sidecars: { 'room.json': TAGS_SIDECAR } })
  const moved = await tempScans('none', {
    sidecars: {
      'room.json': {
        detections: [
          { label: 'lamp', worldPos: { x: 1, y: 2, z: 3 }, confidence: 0.62 },
          { label: 'chair', worldPos: { x: 0, y: 0, z: 1.5 } },
        ],
      },
    },
  })
  try {
    const a = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: first })
    const b = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: again })
    const c = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: moved })
    assertEquals(b.sourceId, a.sourceId, 'a re-push of unchanged Tags dedupes in Memory')
    assert(c.sourceId !== a.sourceId, 'a moved Tag arrives as its own event, not as a duplicate')
    assert(c.sourceId.startsWith('scan-session-123:'), 'the revision stays namespaced by the scan')
  } finally {
    await srv.close()
    await fs.rm(first, { recursive: true })
    await fs.rm(again, { recursive: true })
    await fs.rm(moved, { recursive: true })
  }
})

test('push: removing every Tag sends an empty mesh_objects under a new source id', async () => {
  const srv = await stubServer()
  const dir = await tempScans('none', { sidecars: { 'room.json': TAGS_SIDECAR } })
  try {
    const first = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    await fs.writeFile(`${dir}/room.json`, JSON.stringify({ detections: [] }))
    const second = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    assert(second.sourceId !== first.sourceId, `the removal is a new revision, got ${second.sourceId}`)
    assertEquals(srv.seen.eventBody!.events[0].source_id, second.sourceId)
    assertEquals(JSON.stringify(payloadOf(srv.seen).mesh_objects), '[]', 'the removal goes out as an empty array')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: Tags removed and then restored are a third revision, not a duplicate of the first push', async () => {
  const srv = await stubServer()
  const dir = await tempScans('none', { sidecars: { 'room.json': TAGS_SIDECAR } })
  try {
    const a = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    await fs.writeFile(`${dir}/room.json`, JSON.stringify({ detections: [] }))
    const b = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    await fs.writeFile(`${dir}/room.json`, JSON.stringify(TAGS_SIDECAR))
    const c = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    assertEquals(
      new Set([a.sourceId, b.sourceId, c.sourceId]).size,
      3,
      `three states, three ids: ${a.sourceId} ${b.sourceId} ${c.sourceId}`,
    )
    const restored = payloadOf(srv.seen).mesh_objects as unknown[]
    assertEquals(restored.length, TAGS_SIDECAR.detections.length, 'the restored Tags are sent again')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: re-pushing unchanged Tags to the same scan keeps the source id', async () => {
  const srv = await stubServer()
  const dir = await tempScans('none', { sidecars: { 'room.json': TAGS_SIDECAR } })
  try {
    const a = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    const b = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    assertEquals(b.sourceId, a.sourceId, 'the same Tags dedupe in Memory')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: an empty sidecar with no earlier Tags sends no mesh_objects and keeps the plain id', async () => {
  const srv = await stubServer()
  const dir = await tempScans('none', { sidecars: { 'room.json': { detections: [] } } })
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    assertEquals(result.sourceId, 'scan-session-123')
    assertEquals(payloadOf(srv.seen).mesh_objects, undefined, 'nothing was removed, so nothing is sent')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test("push: a record another scan left in the folder is ignored", async () => {
  const srv = await stubServer()
  const dir = await tempScans('none', { sidecars: { 'room.json': TAGS_SIDECAR } })
  try {
    await fs.writeFile(
      `${dir}/room.memory-push.json`,
      JSON.stringify({ scanId: 'some-other-scan', sourceId: 'some-other-scan:abc123abc123', meshRevision: 'x', hadTags: true }),
    )
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    assert(/^scan-session-123:[0-9a-f]{12}$/.test(result.sourceId), `got: ${result.sourceId}`)
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: a push record that cannot be written does not fail the push', async () => {
  const srv = await stubServer()
  const dir = await tempScans('none', { sidecars: { 'room.json': TAGS_SIDECAR } })
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, {
      scansDir: dir,
      writeTextFile: async () => {
        throw new Error('disk full')
      },
    })
    assertEquals(result.eventIngested, 1, 'the event is recorded and the push succeeds')
    assertEquals(result.observationPromotion.ok, true)
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: a removal whose event failed is sent again, still as an empty mesh_objects', async () => {
  const srv = await stubServer()
  const down = await stubServer({ eventStatus: 500 })
  const dir = await tempScans('none', { sidecars: { 'room.json': TAGS_SIDECAR } })
  try {
    const first = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    await fs.writeFile(`${dir}/room.json`, JSON.stringify({ detections: [] }))
    let failed = false
    try {
      await pushScanToMemory(cfgFor(down.base), SCAN, { scansDir: dir })
    } catch {
      failed = true
    }
    assert(failed, 'a rejected event fails the push')
    const retry = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    assert(retry.sourceId !== first.sourceId, 'the removal is not recorded under the first id')
    assertEquals(JSON.stringify(payloadOf(srv.seen).mesh_objects), '[]', 'the retry still removes the Tags')
  } finally {
    await srv.close()
    await down.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: refuses to run when the integration is disabled', async () => {
  const cfg: MemoryPushConfig = { ...cfgFor('http://unused'), enabled: false }
  try {
    await pushScanToMemory(cfg, SCAN, { scansDir: '/tmp' })
    throw new Error('expected a throw')
  } catch (err) {
    assert(String(err).includes('not configured'), `got: ${err}`)
  }
})

// ── Splat artifacts, the metric frame, and the capture-time detections ────────
//
// Three populations of new payload, all of them optional, all of them read off
// sidecars this test writes by hand. The shared contract is that none of them
// may change what a scan without them ships — pinned at the bottom of this
// section.

/** What splat_train.ts lands beside the scan when Brush has run. */
const TRAIN_MANIFEST = {
  schemaVersion: 1,
  tool: 'brush',
  status: 'ok',
  createdAt: '2026-08-01T10:40:00.000Z',
  plyPath: 'room.splat.ply',
  gaussianCount: 412_003,
  frameCount: 87,
  // Trained on solved poses, the one kind of splat a fit moves (src/world/splat-frame.ts).
  poseFrame: 'solver',
}

/** And what splat_finish.ts lands after compressing it. */
const FINISH_MANIFEST = {
  schemaVersion: 1,
  tool: 'splat-transform',
  status: 'ok',
  createdAt: '2026-08-01T10:55:00.000Z',
  sogPath: 'room.sog',
  compressedPlyPath: 'room.compressed.ply',
}

/**
 * A splat-align manifest whose fit is inside its own tolerance — the only case
 * that may convert a splat-space length into metres.
 *
 * `projectTransform` is ROW-major (translation at 3/7/11) and is a +90° yaw
 * about Y with a uniform scale of 2 and a translation, i.e. s·R with
 * R·(x,y,z) = (z, y, −x). Chosen so every expected number below is exact in
 * binary and hand-checkable: the sofa at (1,0,2) must land at (7, 0.5, −4).
 */
const ALIGN_MANIFEST = {
  schemaVersion: 1,
  tool: 'umeyama',
  status: 'ok',
  createdAt: '2026-08-01T11:15:00.000Z',
  plyPath: 'room.splat.ply',
  calibrationMethod: 'two-point-ground',
  scaleKind: 'metric',
  projectTransform: [
    0, 0, 2, 3,
    0, 2, 0, 0.5,
    -2, 0, 0, -2,
    0, 0, 0, 1,
  ],
  scale: 2,
  residualM: 0.04,
  correspondenceCount: 12,
  params: { minCorrespondences: 4, maxResidualM: 0.25 },
}

/** The upload sidecar gltf.ts writes: VLM detections resolved to world space. */
const META_SIDECAR = {
  detections: [
    { label: 'lamp', worldPos: { x: 1, y: 2, z: 3 }, confidence: 0.62, dimensions: { x: 9, y: 9, z: 9 } },
    { label: 'chair', worldPos: { x: -0.5, y: 0, z: 1.25 } },
    // Neither of these is a detection: no label, and no position.
    { label: '', worldPos: { x: 0, y: 0, z: 0 } },
    { label: 'ghost' },
  ],
}

function payloadOf(seen: Seen): Record<string, unknown> {
  return seen.eventBody!.events[0].payload
}

test('push: every splat encoding is referenced, exactly one is uploaded', async () => {
  const srv = await stubServer()
  const dir = await tempScans('none', {
    files: { 'room.sog': 12, 'room.compressed.ply': 40, 'room.splat.ply': 900 },
    sidecars: {
      'room.splat-train.manifest.json': TRAIN_MANIFEST,
      'room.splat-finish.manifest.json': FINISH_MANIFEST,
    },
  })
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    const splat = payloadOf(srv.seen).splat as Record<string, unknown>
    const artifacts = splat.artifacts as Array<Record<string, unknown>>

    assertEquals(
      artifacts.map((a) => a.kind).join(','),
      'sog,compressed_ply,splat_ply',
      'delivery-preference order: smallest encoding first',
    )
    assertEquals(artifacts.map((a) => a.filename).join(','), 'room.sog,room.compressed.ply,room.splat.ply')

    // One attachment, not three of the same radiance field.
    assertEquals(artifacts[0].file_id, 'file-uuid-2', 'the sog is attached (the glb took file-uuid-1)')
    assertEquals(artifacts[1].file_id, null, 'the others are references — the appliance serves them from /scans/')
    assertEquals(artifacts[2].file_id, null)
    assertEquals(artifacts[2].bytes, 900, 'with their size, so a consumer can decide whether to fetch')
    assertEquals(
      srv.seen.uploads.map((u) => u.name).join(','),
      'room.glb,room.sog',
      'the 900-byte raw PLY is never sent alongside the sog it duplicates',
    )

    // Counts come off the manifests; nothing here opens a PLY.
    assertEquals(splat.gaussian_count, 412_003)
    assertEquals(splat.frame_count, 87)
    assertEquals(splat.train_tool, 'brush')
    assertEquals(splat.train_status, 'ok')
    assertEquals(splat.finish_status, 'ok')

    assertEquals(
      JSON.stringify(payloadOf(srv.seen).file_ids),
      JSON.stringify(['file-uuid-1', 'file-uuid-2']),
      'one walkable list of every attachment, whichever pipeline produced it',
    )
    assertEquals(result.splatArtifactCount, 3)
    assertEquals(JSON.stringify(result.splatFileIds), JSON.stringify(['file-uuid-2']))
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: a splat manifest that recorded a path is read as its file name, whichever system wrote it', async () => {
  const srv = await stubServer()
  const dir = await tempScans('none', {
    files: { 'walk.splat.ply': 9, 'walk.sog': 5 },
    sidecars: {
      'room.splat-train.manifest.json': { ...TRAIN_MANIFEST, plyPath: 'D:\\scans\\.fit-a1b2c3\\walk.splat.ply' },
      'room.splat-finish.manifest.json': { ...FINISH_MANIFEST, sogPath: '/srv/scans/walk.sog' },
    },
  })
  try {
    await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    const artifacts = (payloadOf(srv.seen).splat as Record<string, unknown>).artifacts as Array<Record<string, unknown>>
    assertEquals(artifacts.map((a) => a.filename).join(','), 'walk.sog,walk.splat.ply')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: an encoding over the cap falls through to the next, and says why', async () => {
  const srv = await stubServer()
  const dir = await tempScans('none', { files: { 'room.sog': 40, 'room.compressed.ply': 3 } })
  try {
    // The glb is exactly 8 bytes, so it still fits a cap of 8.
    const result = await pushScanToMemory({ ...cfgFor(srv.base), maxUploadBytes: 8 }, SCAN, { scansDir: dir })
    const artifacts = (payloadOf(srv.seen).splat as Record<string, unknown>).artifacts as Array<Record<string, unknown>>

    assertEquals(artifacts[0].file_id, null, 'the 40-byte sog does not fit')
    assert(String(artifacts[0].skipped_reason).includes('over the'), `got: ${artifacts[0].skipped_reason}`)
    assertEquals(artifacts[0].bytes, 40, 'it is still named and sized — it exists on the appliance')
    assertEquals(artifacts[1].file_id, 'file-uuid-2', 'and the next encoding down is attached instead')
    assertEquals(srv.seen.uploads.map((u) => u.name).join(','), 'room.glb,room.compressed.ply')
    assertEquals(result.eventIngested, 1, 'the memory lands either way')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: a trustworthy fit ships spatial_frame and carries each box into the project frame', async () => {
  const srv = await stubServer()
  const dir = await tempScans('full', {
    detectManifest: true,
    sidecars: { 'room.splat-align.manifest.json': ALIGN_MANIFEST },
  })
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    const frame = payloadOf(srv.seen).spatial_frame as Record<string, unknown>

    assertEquals(frame.metric, true, 'the fit converged, scaled positively and measured itself in tolerance')
    assertEquals(frame.units, 'm')
    assertEquals(frame.frame, 'project')
    assertEquals(frame.scale, 2)
    assertEquals(frame.residual_m, 0.04)
    assertEquals(frame.max_residual_m, 0.25)
    assertEquals(frame.correspondence_count, 12)
    assertEquals(frame.calibration_method, 'two-point-ground')
    assertEquals(frame.fit_status, 'ok')
    assertEquals((frame.project_transform as number[]).length, 16)
    assert(String(frame.transform_convention).includes('row-major'), 'the convention is stated, not assumed')
    assert(
      String(frame.caveat).includes('not the ENU frame'),
      'and the project frame is explicitly not where `location` lives',
    )
    assertEquals(result.spatialFrameMetric, true)

    const objects = objectsIn(srv.seen.eventBody!.events[0])
    const sofa = objects[0]
    // Unchanged: the splat-frame numbers an older consumer already reads.
    assertEquals(JSON.stringify(sofa.position), JSON.stringify({ x: 1, y: 0, z: 2 }))
    assertEquals(JSON.stringify(sofa.extent_m), JSON.stringify({ x: 2.05, y: 0.82, z: 0.94 }))
    // Added: the same box in the Place's metric frame. s·R applied to (1,0,2)
    // is (2·2+3, 2·0+0.5, −2·1−2) = (7, 0.5, −4).
    assertEquals(JSON.stringify(sofa.position_project), JSON.stringify({ x: 7, y: 0.5, z: -4 }))
    assertEquals(
      JSON.stringify(sofa.extent_metric_m),
      JSON.stringify({ x: 4.1, y: 1.64, z: 1.88 }),
      'side lengths scale by the uniform fit scale, exactly',
    )

    // The orientation makes the SAME trip as the position. The box is a +90°
    // yaw about Y and so is the fit, so the composition is a 180° yaw:
    // (x, y, z, w) = (0, 1, 0, 0). A `position_project` shipped beside the
    // untransformed splat-frame quaternion — the defect this pins — would leave
    // this at (0, 0.7071, 0, 0.7071).
    const rp = sofa.rotation_project as Record<string, number>
    assert(rp, 'a rotated box in a metric fit must carry its project-frame orientation')
    assert(Math.abs(rp.y - 1) < 1e-9, `rotation_project.y ${rp.y}`)
    assert(Math.abs(rp.x) < 1e-9 && Math.abs(rp.z) < 1e-9 && Math.abs(rp.w) < 1e-9, JSON.stringify(rp))
    assert(
      Math.abs(Math.hypot(rp.x, rp.y, rp.z, rp.w) - 1) < 1e-9,
      'and it is a unit quaternion — the sidecar quaternion is normalised before composing',
    )
    assertEquals(
      JSON.stringify(sofa.rotation),
      JSON.stringify({ x: 0, y: 0.7071, z: 0, w: 0.7071 }),
      'while `rotation` stays the splat-frame original, verbatim',
    )

    // An identity-rotation box comes back as the fit's own rotation.
    const plant = objects[1].rotation_project as Record<string, number>
    assert(Math.abs(plant.y - Math.SQRT1_2) < 1e-9 && Math.abs(plant.w - Math.SQRT1_2) < 1e-9, JSON.stringify(plant))

    // The third object carried no rotation at all, so there is no orientation
    // to disagree about and `position_project` alone is unambiguous.
    assertEquals(JSON.stringify(objects[2].position_project), JSON.stringify({ x: 5, y: 0.5, z: -8 }))
    assertEquals('rotation_project' in objects[2], false, 'no orientation is invented for a box that had none')

    const meta = payloadOf(srv.seen).object_extents as Record<string, unknown>
    assertEquals(meta.project_frame_aligned, true)
    const metric = meta.metric as Record<string, unknown>
    assertEquals(metric.scale, 2)
    assertEquals(metric.residual_m, 0.04)
    assertEquals(
      JSON.stringify(metric.applied_to),
      JSON.stringify(['extent_metric_m', 'position_project', 'rotation_project']),
      'the pose fields are all-or-nothing, and the block says which shipped',
    )
    assertEquals(meta.frame, 'splat_local', 'the un-suffixed numbers are still splat-frame')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: a fit that did not determine where the scan sits in the Place sizes its boxes and puts none of them in the Place frame', async () => {
  // A scan the commit left outside the Place's frame (a bypassed floor check) is sized by the fit, but its transform is its own pair's:
  // `position_project` under frame: 'project' would claim the Place's frame for it.
  const srv = await stubServer()
  const dir = await tempScans('full', {
    detectManifest: true,
    sidecars: { 'room.splat-align.manifest.json': { ...ALIGN_MANIFEST, determined: { scale: true, up: true, heading: false, origin: false } } },
  })
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    const frame = payloadOf(srv.seen).spatial_frame as Record<string, unknown>
    assertEquals(frame.metric, true, 'the size is real')
    assertEquals(frame.scale, 2)
    assertEquals(frame.project_transform, null, 'but no transform into the Place is carried')
    const sofa = objectsIn(srv.seen.eventBody!.events[0])[0]
    assertEquals(sofa.position_project, undefined)
    assertEquals(sofa.rotation_project, undefined)
    assertEquals(typeof sofa.extent_metric_m, 'object', 'a length in metres is still given')
    assertEquals(result.spatialFrameMetric, true)
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: rotation_project composes fit-then-box, pinned on two axes that do not commute', async () => {
  // The test above uses a fit and a box that are both yaws about Y, which is
  // symmetric: it cannot tell R_fit·R_box from R_box·R_fit. This one can.
  // R_fit is +90° about X (row-major rows [1,0,0] [0,0,-1] [0,1,0], scale 1,
  // no translation) and the sofa's box is +90° about Y, so the composition
  // R_fit·R_box is [[0,0,1],[1,0,0],[0,1,0]] — a 120° turn about (1,1,1),
  // whose quaternion is (0.5, 0.5, 0.5, 0.5). The reversed order would give
  // z = −0.5, so the sign of z is the whole assertion.
  const srv = await stubServer()
  const dir = await tempScans('full', {
    sidecars: {
      'room.splat-align.manifest.json': {
        ...ALIGN_MANIFEST,
        scale: 1,
        projectTransform: [
          1, 0, 0, 0,
          0, 0, -1, 0,
          0, 1, 0, 0,
          0, 0, 0, 1,
        ],
      },
    },
  })
  try {
    await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    const sofa = objectsIn(srv.seen.eventBody!.events[0])[0]
    const rp = sofa.rotation_project as Record<string, number>
    for (const axis of ['x', 'y', 'z', 'w'] as const) {
      assert(Math.abs(rp[axis] - 0.5) < 1e-9, `rotation_project.${axis} = ${rp[axis]}, expected 0.5`)
    }
    // And the centre took the same transform: (1,0,2) under (x,y,z) -> (x,−z,y).
    assertEquals(JSON.stringify(sofa.position_project), JSON.stringify({ x: 1, y: -2, z: 0 }))
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

/**
 * Rebuild a row-major rotation matrix from an xyzw quaternion.
 *
 * The inverse direction of the extraction under test, written out here rather
 * than imported, so the round-trip below compares two independent statements of
 * the same rotation instead of one implementation agreeing with itself.
 */
function matrixFromQuat(q: Record<string, number>): number[][] {
  const { x, y, z, w } = q
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
    [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
    [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
  ]
}

test('push: the fit rotation survives extraction for every quaternion branch', async () => {
  // Shepperd's method picks one of four branches by which diagonal term is
  // largest, and a transcription slip in any of them ships a plausible wrong
  // orientation. The trace>0 branch is the only one a yaw fixture reaches, so
  // each of the other three gets a rotation that lands in it: a half-turn about
  // X, Y and Z has trace −1 and puts the largest term on a different diagonal
  // each time. The last row is a general rotation with no zeros to hide behind.
  // Rodrigues, row-major. The axis-aligned half-turns that reach the three
  // non-trace branches most obviously are a trap: at exactly 180° the
  // quaternion has a single non-zero component and every off-diagonal term the
  // branches differ in is 0, so a sign slip in one of them round-trips
  // perfectly. These are 150° turns about *tilted* axes instead — past the
  // 120° where the trace goes negative, with nothing zero anywhere.
  const rot = (axis: [number, number, number], deg: number): number[][] => {
    const n = Math.hypot(...axis)
    const [x, y, z] = axis.map((a) => a / n)
    const t = (deg * Math.PI) / 180
    const c = Math.cos(t), si = Math.sin(t), k = 1 - c
    return [
      [c + x * x * k, x * y * k - z * si, x * z * k + y * si],
      [y * x * k + z * si, c + y * y * k, y * z * k - x * si],
      [z * x * k - y * si, z * y * k + x * si, c + z * z * k],
    ]
  }
  const cases: Array<{ what: string; r: number[][] }> = [
    { what: 'trace>0 (+90° about Y)', r: [[0, 0, 1], [0, 1, 0], [-1, 0, 0]] },
    { what: 'trace>0 (+37° about a tilted axis)', r: rot([0.3, 0.5, 0.81], 37) },
    // Which diagonal term is largest follows the dominant axis component, so
    // these three land in the x-, y- and z-dominant branches respectively.
    { what: 'x-dominant (150° about a mostly-X axis)', r: rot([0.9, 0.3, 0.2], 150) },
    { what: 'y-dominant (150° about a mostly-Y axis)', r: rot([0.2, 0.9, 0.35], 150) },
    { what: 'z-dominant (150° about a mostly-Z axis)', r: rot([0.25, 0.15, 0.94], 150) },
    // Exactly 180°, which is the degenerate case the tilted turns above cover
    // for: worth keeping so branch *selection* is pinned at the boundary too.
    { what: 'x-dominant (180° about X)', r: [[1, 0, 0], [0, -1, 0], [0, 0, -1]] },
    { what: 'y-dominant (180° about Y)', r: [[-1, 0, 0], [0, 1, 0], [0, 0, -1]] },
    { what: 'z-dominant (180° about Z)', r: [[-1, 0, 0], [0, -1, 0], [0, 0, 1]] },
    // A 120° turn about (1,1,1)/√3: trace exactly 0, all three diagonals tied,
    // so it pins which way the ties break.
    { what: 'general 120° (all diagonals tied)', r: [[0, 0, 1], [1, 0, 0], [0, 1, 0]] },
  ]

  for (const { what, r } of cases) {
    const srv = await stubServer()
    const dir = await tempScans('full', {
      sidecars: {
        'room.splat-align.manifest.json': {
          ...ALIGN_MANIFEST,
          scale: 1,
          projectTransform: [
            r[0][0], r[0][1], r[0][2], 0,
            r[1][0], r[1][1], r[1][2], 0,
            r[2][0], r[2][1], r[2][2], 0,
            0, 0, 0, 1,
          ],
        },
      },
    })
    try {
      await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
      // The plant's box rotation is the identity, so its rotation_project IS
      // the fit's own rotation and the round-trip is unobscured.
      const plant = objectsIn(srv.seen.eventBody!.events[0])[1]
      const q = plant.rotation_project as Record<string, number>
      assert(q, `${what}: no rotation_project emitted`)
      const back = matrixFromQuat(q)
      for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) {
          assert(
            Math.abs(back[i][j] - r[i][j]) < 1e-9,
            `${what}: R[${i}][${j}] round-tripped to ${back[i][j]}, expected ${r[i][j]}`,
          )
        }
      }
    } finally {
      await srv.close()
      await fs.rm(dir, { recursive: true })
    }
  }
})

test('push: a fit outside its own tolerance ships the frame but no metric numbers', async () => {
  const srv = await stubServer()
  const dir = await tempScans('full', {
    detectManifest: true,
    // The aligner said ok, but the residual it recorded is 0.9 m against its
    // own 0.25 m limit. A fit that converged badly is a wrong answer, not a
    // rounded one, so nothing converts.
    sidecars: { 'room.splat-align.manifest.json': { ...ALIGN_MANIFEST, residualM: 0.9 } },
  })
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    const frame = payloadOf(srv.seen).spatial_frame as Record<string, unknown>

    assertEquals(frame.metric, false, 'this is the field a consumer branches on')
    assertEquals(frame.scale, 2, 'the number is still reported — it is just not usable, and the caveat says so')
    assertEquals(frame.residual_m, 0.9)
    assertEquals(result.spatialFrameMetric, false)

    const sofa = objectsIn(srv.seen.eventBody!.events[0])[0]
    assertEquals('extent_metric_m' in sofa, false, 'no length is converted from a fit that failed')
    assertEquals('position_project' in sofa, false)
    assertEquals('rotation_project' in sofa, false)
    assertEquals(JSON.stringify(sofa.extent_m), JSON.stringify({ x: 2.05, y: 0.82, z: 0.94 }), 'the splat-frame box is untouched')

    const meta = payloadOf(srv.seen).object_extents as Record<string, unknown>
    assertEquals(meta.project_frame_aligned, false)
    assertEquals(meta.metric, null, 'and no metric provenance is claimed')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: a transform that is not a similarity ships no project-frame pose at all', async () => {
  const srv = await stubServer()
  const dir = await tempScans('full', {
    detectManifest: true,
    sidecars: {
      // Non-uniform scale: rows of length 2, 3 and 2. There is no single
      // rotation in that block, so an orientation cannot be carried through it
      // — and a position that travelled while the orientation stayed behind is
      // the mixed-frame pose this refuses to emit.
      'room.splat-align.manifest.json': {
        ...ALIGN_MANIFEST,
        projectTransform: [
          0, 0, 2, 3,
          0, 3, 0, 0.5,
          -2, 0, 0, -2,
          0, 0, 0, 1,
        ],
      },
    },
  })
  try {
    await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    const sofa = objectsIn(srv.seen.eventBody!.events[0])[0]
    assertEquals('position_project' in sofa, false, 'no half-applied pose')
    assertEquals('rotation_project' in sofa, false)
    // The uniform scale factor is still a measured number, so lengths convert.
    assertEquals(JSON.stringify(sofa.extent_metric_m), JSON.stringify({ x: 4.1, y: 1.64, z: 1.88 }))
    const metric = (payloadOf(srv.seen).object_extents as Record<string, unknown>).metric as Record<string, unknown>
    assertEquals(JSON.stringify(metric.applied_to), JSON.stringify(['extent_metric_m']), 'and the block says only that shipped')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: capture-time detections ship with their world positions and their own frame block', async () => {
  const srv = await stubServer()
  const dir = await tempScans('none', { sidecars: { 'room.json': META_SIDECAR } })
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    const mesh = payloadOf(srv.seen).mesh_objects as Array<Record<string, unknown>>

    assertEquals(mesh.length, 2, 'an entry with no label or no position is not a detection')
    assertEquals(mesh[0].label, 'lamp')
    assertEquals(JSON.stringify(mesh[0].world_pos), JSON.stringify({ x: 1, y: 2, z: 3 }))
    assertEquals(mesh[0].confidence, 0.62)
    assertEquals('confidence' in mesh[1], false, 'no score is invented for an entry that carried none')
    assertEquals(result.meshObjectCount, 2)

    // The GLB writes no `dimensions` now: its boxes are flagged placeholders, sized
    // from a 2D bbox fraction times hard-coded constants. The fixture still carries
    // one, and it must not be forwarded: it would pass for splat_analyzer's
    // measured extents.
    assertEquals('dimensions' in mesh[0], false, "gltf.ts's fabricated dimensions are not forwarded")
    assert(!JSON.stringify(mesh).includes('dimensions'), 'not under any name, anywhere in the block')

    const meshFrame = payloadOf(srv.seen).mesh_object_frame as Record<string, unknown>
    assertEquals(meshFrame.frame, 'scan_world', 'a different frame from the splat boxes, and it says so')
    assertEquals(meshFrame.has_extents, false)
    assert(String(meshFrame.convention).includes('points, not volumes'), 'the convention says what these are not')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

/** A 0.2.2 sidecar: a Space Setup table adopted as an object, and a chair a person relabelled and weighed. */
const FACTS_SIDECAR = {
  detections: [
    {
      label: 'table', objectId: 'table_001', worldPos: { x: 1, y: 0.4, z: -2 }, confidence: 0.9, description: 'oak dining table',
      origin: 'scene', labelSource: 'scene', placement: 'scene-volume', sceneObjectId: 'volume-1',
      facts: { name: 'oak table', category: 'furniture', lengthMm: 1600, widthMm: 900, heightMm: 750, colorHex: '#8b5a2b', estimatedValue: 300, currency: 'USD' },
      factSources: { name: 'vision', category: 'measured', lengthMm: 'measured', widthMm: 'measured', heightMm: 'measured', colorHex: 'vision', estimatedValue: 'vision', currency: 'vision' },
      obb: { center: { x: 1, y: 0.375, z: -2 }, rotation: { x: 0, y: 0.7071, z: 0, w: 0.7071 }, size: { x: 1.6, y: 0.75, z: 0.9 }, basis: 'scene-volume' },
    },
    {
      label: "Gran's chair", objectId: 'Gran_s_chair_002', worldPos: { x: 0, y: 0.45, z: -1 }, confidence: 0.7, aiLabel: 'chair',
      labelSource: 'user', origin: 'vision', placement: 'hit-test', facts: { massG: 7000, colors: ['blue'] }, factSources: { massG: 'user', colors: 'vision' },
      // Estimated from the 2D box at the hit distance: never sent as an extent.
      obb: { center: { x: 0, y: 0.45, z: -1 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, size: { x: 0.6, y: 0.9, z: 0.6 }, basis: 'bbox-at-distance' },
    },
  ],
}

test('push: capture-time detections carry their facts in Memory\'s names, who made them, and only a measured box', async () => {
  const srv = await stubServer()
  const dir = await tempScans('none', { sidecars: { 'room.json': FACTS_SIDECAR } })
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    const [table, chair] = payloadOf(srv.seen).mesh_objects as Array<Record<string, unknown>>
    assertEquals(result.meshObjectCount, 2)
    assertDeepEquals(table, {
      label: 'table',
      world_pos: { x: 1, y: 0.4, z: -2 },
      confidence: 0.9,
      object_id: 'table_001',
      description: 'oak dining table',
      // ci.objects column names, canonical units.
      name: 'oak table',
      category: 'furniture',
      color_hex: '#8b5a2b',
      length_mm: 1600,
      width_mm: 900,
      height_mm: 750,
      current_value: 300,
      currency: 'USD',
      facts_source: {
        name: 'vision', category: 'measured', color_hex: 'vision', length_mm: 'measured', width_mm: 'measured', height_mm: 'measured',
        current_value: 'vision', currency: 'vision',
      },
      label_source: 'scene',
      origin: 'scene',
      // The box the AR runtime measured.
      extent_m: { x: 1.6, y: 0.75, z: 0.9 },
      rotation: { x: 0, y: 0.7071, z: 0, w: 0.7071 },
    })
    assertDeepEquals(chair, {
      label: "Gran's chair",
      world_pos: { x: 0, y: 0.45, z: -1 },
      confidence: 0.7,
      object_id: 'Gran_s_chair_002',
      colors: ['blue'],
      mass_g: 7000,
      facts_source: { colors: 'vision', mass_g: 'user' },
      label_source: 'user',
      origin: 'vision',
    }, 'an estimated box ships no extent and no rotation')
    const frame = payloadOf(srv.seen).mesh_object_frame as Record<string, unknown>
    assertEquals(frame.has_extents, true, 'one object has a measured extent, and the frame block says so')
    assert(String(frame.convention).includes('facts_source'), 'the convention says what the facts are')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: a sidecar holding a JSON array reads as absent, not as an empty manifest', async () => {
  const srv = await stubServer()
  const dir = await tempScans('full', {
    // `typeof [] === 'object'`, so an array would otherwise pass the manifest
    // guard and be read as a stage that ran and recorded nothing — a splat
    // block full of nulls for a scan that never trained one, and a
    // spatial_frame for a scan with no fit.
    sidecars: {
      'room.splat-train.manifest.json': [],
      'room.splat-finish.manifest.json': [],
      'room.splat-align.manifest.json': [],
      'room.splat-detect.manifest.json': [],
    },
  })
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir })
    const payload = payloadOf(srv.seen)

    assertEquals('splat' in payload, false, 'an unreadable sidecar is not a splat that trained')
    assertEquals('spatial_frame' in payload, false, 'nor a fit that solved')
    assertEquals(
      (payload.object_extents as Record<string, unknown>).detector,
      null,
      'nor a detector whose every parameter happens to be unset',
    )
    assertEquals(result.splatArtifactCount, 0)
    assertEquals(result.spatialFrameMetric, false)
    assertEquals(result.detectionCount, 3, 'the real sidecar still reads normally')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: the splat/align/mesh fields are additive — the old payload is untouched', async () => {
  // The contract for every consumer that already reads these events: new
  // stages add keys, they never move, rename or reinterpret an existing one.
  // Asserted by pushing the SAME scan twice, once with none of the new
  // sidecars and once with all of them, and diffing the two payloads.
  const bare = await stubServer()
  const rich = await stubServer()
  const bareDir = await tempScans('full', { detectManifest: true })
  const richDir = await tempScans('full', {
    detectManifest: true,
    files: { 'room.sog': 12 },
    sidecars: {
      'room.splat-train.manifest.json': TRAIN_MANIFEST,
      'room.splat-finish.manifest.json': FINISH_MANIFEST,
      'room.splat-align.manifest.json': ALIGN_MANIFEST,
      'room.json': META_SIDECAR,
    },
  })
  try {
    await pushScanToMemory(cfgFor(bare.base), SCAN, { scansDir: bareDir })
    await pushScanToMemory(cfgFor(rich.base), SCAN, { scansDir: richDir })
    const old = payloadOf(bare.seen)
    const now = payloadOf(rich.seen)

    // Spelled out rather than derived from the code, so a key that quietly
    // stops being emitted fails here rather than agreeing with its own bug.
    const PRE_SPLAT_KEYS = [
      'scan_id',
      'session_id',
      'glb_filename',
      'glb_file_id',
      'file_ids',
      'point_count',
      'detection_count',
      'detected_labels',
      'objects',
      'object_extents',
      'location',
    ]
    assertEquals(
      Object.keys(old).sort().join(','),
      [...PRE_SPLAT_KEYS].sort().join(','),
      'a scan with none of the new stages ships the pre-splat shape and nothing else',
    )
    assertEquals(
      Object.keys(now).sort().join(','),
      [...PRE_SPLAT_KEYS, 'splat', 'spatial_frame', 'mesh_objects', 'mesh_object_frame'].sort().join(','),
      'and the new stages add exactly four top-level keys',
    )

    // Every scalar/array key survives the new stages byte-identical. The three
    // exceptions are handled below: they legitimately GAIN entries.
    for (const k of PRE_SPLAT_KEYS) {
      if (k === 'objects' || k === 'object_extents' || k === 'file_ids') continue
      assertEquals(JSON.stringify(now[k]), JSON.stringify(old[k]), `${k} must not change`)
    }
    assertEquals(
      JSON.stringify((now.file_ids as string[]).slice(0, 1)),
      JSON.stringify(old.file_ids),
      'file_ids only ever appends the new attachments',
    )

    // Per object: every key the old payload had, with the same value, plus at
    // most the three project-frame additions.
    const oldObjects = old.objects as Array<Record<string, unknown>>
    const newObjects = now.objects as Array<Record<string, unknown>>
    assertEquals(newObjects.length, oldObjects.length)
    const ADDED = ['extent_metric_m', 'position_project', 'rotation_project']
    oldObjects.forEach((o, i) => {
      for (const [k, v] of Object.entries(o)) {
        assertEquals(JSON.stringify(newObjects[i][k]), JSON.stringify(v), `object ${i} key ${k} must not change`)
      }
      const extra = Object.keys(newObjects[i]).filter((k) => !(k in o))
      assertEquals(extra.every((k) => ADDED.includes(k)), true, `object ${i} gained ${extra.join(',')}`)
    })

    // Same for the qualifying block. `convention`/`caveat` are prose that grew
    // to describe the new fields; the data-bearing keys did not move.
    for (const k of ['source', 'frame', 'units', 'world_frame_aligned', 'calibrated', 'detector']) {
      const a = (old.object_extents as Record<string, unknown>)[k]
      const b = (now.object_extents as Record<string, unknown>)[k]
      assertEquals(JSON.stringify(b), JSON.stringify(a), `object_extents.${k} must not change`)
    }
  } finally {
    await bare.close()
    await rich.close()
    await fs.rm(bareDir, { recursive: true })
    await fs.rm(richDir, { recursive: true })
  }
})

// ── The scan's own calibration tier ───────────────────────────────────────────
//
// `scan.calibrationMethod` is what asCalibrationMethod (server/calibration_fields.ts) lets
// through from the upload sidecar. It used to let through the one-point tier only, so a real
// server served a two-point scan with `calibrationStatus` and `calibrationSeparationM` but no
// method (a sidecar naming `'known-distance'` was dropped the same way), and two things in
// this payload were conditional on the method it did not send:
//   - `spatial_frame` is shipped when there is a splat fit OR the scan names its tier, so a
//     fit-less two-point scan shipped none;
//   - `mesh_object_frame.calibration_method` read null beside a `calibration_status` of
//     'verified'.
// Passing the tier through changes both for those scans, and CI-Server sees it: one new
// top-level key, `spatial_frame`, and a non-null `mesh_object_frame.calibration_method`.
// The tests below pin that delta exactly, so a change to it is a decision rather than a side
// effect. memory_push.ts itself did not change: this is the shape the one-point tier shipped.

/** A real two-point scan as a real server served it before the tier passed through: status and separation, no method. */
const TWO_POINT_BEFORE: ScanManifest = {
  ...SCAN,
  calibrationStatus: 'verified',
  calibrationSeparationM: 2.80178514522438,
}

/** The same scan now: the sidecar's `calibration.method` reaches the manifest. */
const TWO_POINT_NOW: ScanManifest = { ...TWO_POINT_BEFORE, calibrationMethod: 'two-point-ground' }

/** Push `scan` to a stub CI-Server and hand back the event payload it received, and the push result. */
async function pushed(
  scan: ScanManifest,
  detections: DetectFixture = 'none',
  opts: Parameters<typeof tempScans>[1] = {},
) {
  const srv = await stubServer()
  const dir = await tempScans(detections, opts)
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), scan, { scansDir: dir })
    return { payload: payloadOf(srv.seen), result }
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
}

test('push: a two-point scan with no splat fit ships spatial_frame from its own tier, and nothing else changes', async () => {
  const before = await pushed(TWO_POINT_BEFORE)
  const now = await pushed(TWO_POINT_NOW)

  assertEquals('spatial_frame' in before.payload, false, 'with no fit and no tier there is nothing to say about scale')
  assertEquals(before.result.spatialFrameMetric, false)

  // One new top-level key; every key that was there is byte-identical, and none is dropped.
  assertEquals(Object.keys(now.payload).filter((k) => !(k in before.payload)).join(','), 'spatial_frame')
  assertEquals(Object.keys(before.payload).filter((k) => !(k in now.payload)).join(','), '')
  for (const k of Object.keys(before.payload)) {
    assertEquals(JSON.stringify(now.payload[k]), JSON.stringify(before.payload[k]), `${k} must not change`)
  }

  const frame = now.payload.spatial_frame as Record<string, unknown>
  assertEquals(
    Object.keys(frame).sort().join(','),
    [
      'calibration_method',
      'caveat',
      'correspondence_count',
      'fit_at',
      'fit_status',
      'fit_tool',
      'frame',
      'max_residual_m',
      'metric',
      'min_correspondences',
      'project_transform',
      'residual_m',
      'scale',
      'scan_calibration_method',
      'scan_calibration_status',
      'splat_path',
      'transform_convention',
      'units',
    ].join(','),
    'the wire shape, key for key',
  )
  assertEquals(frame.units, 'm')
  assertEquals(frame.frame, 'project')
  assertEquals(frame.metric, false, 'the tier is provenance, not a fit: nothing here converts a length')
  assertEquals(now.result.spatialFrameMetric, false)
  for (
    const k of [
      'scale',
      'residual_m',
      'max_residual_m',
      'correspondence_count',
      'min_correspondences',
      'project_transform',
      'fit_tool',
      'fit_status',
      'fit_at',
      'splat_path',
    ]
  ) {
    assertEquals(frame[k], null, `${k} is null: there is no fit`)
  }
  assertEquals(frame.calibration_method, null, "the FIT's tier, and there is no fit")
  assertEquals(frame.scan_calibration_method, 'two-point-ground', "the SCAN's own tier: the field this change fills")
  assertEquals(frame.scan_calibration_status, 'verified', 'which was already served, and is why the pair read as inconsistent')
  assert(String(frame.caveat).includes('When `metric` is false'), 'and the caveat tells a consumer not to use `scale`')
})

test("push: capture-time detections carry the scan's own tier in mesh_object_frame, where they carried null", async () => {
  const sidecars = { 'room.json': META_SIDECAR }
  const before = await pushed(TWO_POINT_BEFORE, 'none', { sidecars })
  const now = await pushed(TWO_POINT_NOW, 'none', { sidecars })
  const was = before.payload.mesh_object_frame as Record<string, unknown>
  const is = now.payload.mesh_object_frame as Record<string, unknown>

  assertEquals(was.calibration_method, null, 'the method was null …')
  assertEquals(was.calibration_status, 'verified', '… beside a status that said a calibration had been checked')
  assertEquals(is.calibration_method, 'two-point-ground')
  assertEquals(is.calibration_status, 'verified')

  // Nothing else in the block moved, and the detections themselves are untouched.
  assertEquals(Object.keys(is).sort().join(','), Object.keys(was).sort().join(','))
  for (const k of Object.keys(was)) {
    if (k === 'calibration_method') continue
    assertEquals(JSON.stringify(is[k]), JSON.stringify(was[k]), `mesh_object_frame.${k} must not change`)
  }
  assertEquals(JSON.stringify(now.payload.mesh_objects), JSON.stringify(before.payload.mesh_objects))
})

test('push: two-point and known-distance scans ship the spatial_frame shape the one-point tier already shipped', async () => {
  // The claim that this adds no new wire format: the block is identical for every tier but the
  // tier's own name, so a consumer that reads a one-point scan's block reads the others.
  const masked = new Map<string, string>()
  for (const tier of ['ground-tap-compass', 'two-point-ground', 'known-distance'] as const) {
    const { payload } = await pushed({ ...TWO_POINT_BEFORE, calibrationMethod: tier })
    const frame = payload.spatial_frame as Record<string, unknown>
    assertEquals(frame.scan_calibration_method, tier)
    masked.set(tier, JSON.stringify({ ...frame, scan_calibration_method: null }))
  }
  assertEquals(masked.get('two-point-ground'), masked.get('ground-tap-compass'))
  assertEquals(masked.get('known-distance'), masked.get('ground-tap-compass'))
})

test("push: with a splat fit the scan's tier fills scan_calibration_method only, and moves no converted number", async () => {
  // A fit whose own tier differs from the scan's, to show they are two fields and not one:
  // `calibration_method` is the tier the aligner recorded, `scan_calibration_method` the scan's.
  const opts = {
    detectManifest: true,
    sidecars: { 'room.splat-align.manifest.json': { ...ALIGN_MANIFEST, calibrationMethod: 'known-distance' } },
  }
  const before = await pushed(TWO_POINT_BEFORE, 'full', opts)
  const now = await pushed(TWO_POINT_NOW, 'full', opts)

  assertEquals(before.result.spatialFrameMetric, true)
  assertEquals(now.result.spatialFrameMetric, true)

  // Of everything in the payload, only spatial_frame differs, and in one field of it.
  const changed = Object.keys(now.payload).filter((k) => JSON.stringify(now.payload[k]) !== JSON.stringify(before.payload[k]))
  assertEquals(changed.join(','), 'spatial_frame')
  const a = before.payload.spatial_frame as Record<string, unknown>
  const b = now.payload.spatial_frame as Record<string, unknown>
  assertEquals(Object.keys(b).sort().join(','), Object.keys(a).sort().join(','))
  for (const k of Object.keys(a)) {
    if (k === 'scan_calibration_method') continue
    assertEquals(JSON.stringify(b[k]), JSON.stringify(a[k]), `spatial_frame.${k} must not change`)
  }
  assertEquals(a.scan_calibration_method, null)
  assertEquals(b.scan_calibration_method, 'two-point-ground')
  assertEquals(b.calibration_method, 'known-distance', "the aligner's tier, unaffected by the scan's")
  assertEquals(b.metric, true)
  assertEquals(b.scale, 2, 'every number that was converted still is')
})

// ── Status route ──────────────────────────────────────────────────────────────

// ── What the fit may not be applied to ───────────────────────────────────────

/** One push with a fit on disk: the detections' boxes, the frame block and the description, as Memory receives them. */
async function pushedWithFit(
  scan: ScanManifest,
  sidecars: Record<string, unknown>,
  { detectManifest = true }: { detectManifest?: boolean } = {},
) {
  const srv = await stubServer()
  const dir = await tempScans('full', { detectManifest, sidecars })
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), scan, { scansDir: dir })
    const event = srv.seen.eventBody!.events[0]
    return {
      result,
      description: event.description as string,
      frame: event.payload.spatial_frame as Record<string, unknown>,
      sofa: objectsIn(event)[0],
    }
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
}

/** Nothing in the event converts a splat length to metres, and nothing in it says it was done. */
function assertNotMetric(pushed: Awaited<ReturnType<typeof pushedWithFit>>) {
  assertEquals(pushed.result.spatialFrameMetric, false)
  assertEquals(pushed.frame.metric, false)
  assertEquals(pushed.frame.scale, null)
  assertEquals(pushed.frame.project_transform, null)
  assertEquals('scale_kind' in pushed.frame, false)
  assertEquals('extent_metric_m' in pushed.sofa, false)
  assertEquals('position_project' in pushed.sofa, false)
  assertEquals(/metric/i.test(pushed.description), false, pushed.description)
}

test("push: a fit is not applied to a splat trained on the phone's poses", async () => {
  const fit = { 'room.splat-align.manifest.json': ALIGN_MANIFEST }
  for (const train of [{ poseFrame: 'capture' }, { poseFrame: 'mixed' }, { poseFrame: undefined, tool: 'splatkit' }]) {
    assertNotMetric(await pushedWithFit(SCAN, { ...fit, 'room.splat-train.manifest.json': { ...TRAIN_MANIFEST, ...train } }))
  }
  // A train from before the frame was recorded, whose phone posed every picture: an ok camera fit says it had those poses.
  assertNotMetric(await pushedWithFit(SCAN, { ...fit, 'room.splat-train.manifest.json': { ...TRAIN_MANIFEST, poseFrame: undefined } }))
})

test("push: an arbitrary or unrecorded unit is never sent as metres, and an estimated one says so", async () => {
  const train = { 'room.splat-train.manifest.json': TRAIN_MANIFEST }
  // What an older align run wrote: no unit of its own, so the scan's record is asked.
  const { scaleKind: _, ...older } = ALIGN_MANIFEST
  const push = (align: object, scan: ScanManifest = SCAN) =>
    pushedWithFit(scan, { ...train, 'room.splat-align.manifest.json': align })

  assertNotMetric(await push(older, { ...SCAN, scaleMode: 'responsive-unconfigured' }))
  assertNotMetric(await push(older, { ...SCAN, scaleKind: 'arbitrary' }))
  assertNotMetric(await push(older))
  assertNotMetric(await push({ ...ALIGN_MANIFEST, scaleKind: 'arbitrary' }, { ...SCAN, scaleKind: 'metric' }))

  assertEquals((await push(older, { ...SCAN, scaleKind: 'metric' })).frame.scale_kind, 'metric')
  const estimated = await push(older, { ...SCAN, scaleMode: 'absolute-ready' })
  assertEquals(estimated.frame.metric, true)
  assertEquals(estimated.frame.scale_kind, 'estimated-metric')
  assert(estimated.description.includes('Estimated metric scale'), estimated.description)
  // A tape measure sizes a scan whatever its runtime's unit was.
  const taped = await push({ ...older, tool: 'known-distance' }, { ...SCAN, scaleKind: 'arbitrary' })
  assertEquals(taped.frame.scale_kind, 'metric')
})

test("push: nothing from a scan in the AR runtime's own unit is labelled metres or millimetres", async () => {
  const srv = await stubServer()
  const dir = await tempScans('full', {
    detectManifest: true,
    sidecars: { 'room.json': { detections: [{ label: 'sofa', confidence: 0.9, worldPos: { x: 1, y: 0, z: 2 } }] } },
  })
  try {
    const scan: ScanManifest = { ...SCAN, scaleKind: 'arbitrary', calibrationMethod: 'two-point-ground' }
    await pushScanToMemory(cfgFor(srv.base), scan, { scansDir: dir })
    const event = srv.seen.eventBody!.events[0]
    const units = (block: string) => (event.payload[block] as Record<string, unknown>).units
    assertEquals(units('spatial_frame'), 'arbitrary')
    assertEquals(units('object_extents'), 'arbitrary')
    assertEquals(units('mesh_object_frame'), 'arbitrary')
    for (const object of objectsIn(event)) assertEquals('extent_mm' in object, false, 'no millimetres')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test("push: boxes found on LingBot's cloud are in the solver's frame, so the fit carries them", async () => {
  const sidecars = {
    'room.splat-align.manifest.json': ALIGN_MANIFEST,
    'room.splat-train.manifest.json': { ...TRAIN_MANIFEST, poseFrame: 'capture' },
    'room.splat-detect.manifest.json': { ...DETECT_MANIFEST, input: 'lingbot-point-cloud' },
  }
  const onCloud = await pushedWithFit(SCAN, sidecars, { detectManifest: false })
  assertEquals(onCloud.frame.metric, true)
  assert('extent_metric_m' in onCloud.sofa, 'the box is carried into the Place')
})

test('GET /memory/status: reports disabled with actionable guidance', async () => {
  const app = new Hono()
  registerMemoryPush(app, { ...cfgFor('http://x/api'), enabled: false })
  const res = await app.request('http://local/memory/status')
  assertEquals(res.status, 200)
  const body = await res.json()
  assertEquals(body.enabled, false)
  assertEquals(body.hub, false, 'not on a Hub, so the settings are where Memory gets connected')
  assert(String(body.reason).includes('CI_SERVER_URL'), 'names the env var to set')
})

test('GET /memory/status: says when the app runs on a Hub, which connects Memory', async () => {
  const app = new Hono()
  registerMemoryPush(app, { ...cfgFor('http://x/api'), enabled: false, onHub: true })
  const body = await (await app.request('http://local/memory/status')).json()
  assertEquals(body.enabled, false)
  assertEquals(body.hub, true)
  assert(String(body.reason).includes('Hub'), 'names the Hub')
})

test('GET /memory/status: reports enabled without ever exposing the token', async () => {
  const app = new Hono()
  registerMemoryPush(app, cfgFor('http://gateway:8642/api'), { probe: () => Promise.resolve(true) })
  const res = await app.request('http://local/memory/status')
  const raw = await res.text()
  assert(!raw.includes('secret-key'), 'the API key must never be exposed')
  const body = JSON.parse(raw)
  assertEquals(body.enabled, true)
  assertEquals(body.baseUrl, 'http://gateway:8642/api')
  assertEquals(body.reachable, true)
})

test('the Memory probe: only an answer Memory\'s API gives counts, so a wrong address is not Connected', async () => {
  const answers: Record<string, () => Response> = {
    // Memory: the schema refuses an empty batch (at least one event) once the key is taken.
    memory: () => Response.json({ message: 'Validation failed', errors: [{ code: 'too_small', path: ['events'] }] }, { status: 400 }),
    // A web server at the address: its page for every path.
    page: () => new Response('<!doctype html><title>Not found</title><h1>Page not found</h1>', { status: 404, headers: { 'Content-Type': 'text/html' } }),
    // A JSON API without the route, such as Memory's own address without /api.
    route: () => Response.json({ message: 'Cannot POST /v1/events', error: 'Not Found', statusCode: 404 }, { status: 404 }),
    // A site that answers every path with its start page.
    start: () => new Response('<!doctype html><title>App</title>', { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
    key: () => Response.json({ message: 'Unauthorized' }, { status: 401 }),
    broken: () => Response.json({ message: 'Internal server error' }, { status: 500 }),
  }
  const seen: string[] = []
  const stub = await serveFetch(async (req) => {
    const url = new URL(req.url)
    seen.push(`${req.method} ${url.pathname} ${await req.text()}`)
    return answers[url.pathname.split('/')[1]!]!()
  })
  try {
    const probe = (name: string) => probeMemory({ baseUrl: `${stub.url}/${name}`, token: 'secret-key' })
    assertEquals(await probe('memory'), true)
    for (const name of ['page', 'route', 'start', 'key', 'broken']) assertEquals(await probe(name), false, name)
    assertEquals(seen[0], 'POST /memory/v1/events {"events":[]}')
  } finally {
    await stub.close()
  }
  assertEquals(await probeMemory({ baseUrl: stub.url, token: 'secret-key' }), false, 'nothing listens there now')
})

test('main.ts probes Memory with probeMemory', async () => {
  const main = await fs.readFile(new URL('../../../server/main.ts', import.meta.url), 'utf8')
  assert(main.includes('registerMemoryPush(app, memoryPushCfg, { probe: probeMemory })'), 'the status route uses the probe tested above')
})

// ── What people did in the editor (TAM-2) ────────────────────────────────────

/** The table's box in FACTS_SIDECAR: turned a quarter about +Y. */
const TABLE_TURN = [0, 0.7071, 0, 0.7071]

/**
 * room.glb as src/export/gltf.ts writes it for FACTS_SIDECAR: each detection's node is its box (a centred mesh of its
 * size), at the box's centre and turned as the box is, with the wireframe overlay (lines) under it.
 */
async function roomGlb(): Promise<Uint8Array> {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const detections = doc.createNode('Detections')
  const box = (name: string, objectId: string, label: string, centre: number[], turn: number[], size: number[]) => {
    const [hx, hy, hz] = size.map((side) => side / 2)
    const corners = new Float32Array([-hx, -hy, -hz, hx, -hy, -hz, hx, hy, -hz, -hx, hy, -hz, -hx, -hy, hz, hx, -hy, hz, hx, hy, hz, -hx, hy, hz])
    const triangles = new Uint16Array([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0])
    const primitive = (mode: 1 | 4) => doc.createPrimitive().setMode(mode)
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(corners.slice()).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(triangles.slice()).setBuffer(buffer))
    detections.addChild(doc.createNode(name)
      .setMesh(doc.createMesh(name).addPrimitive(primitive(4)))
      .setTranslation(centre as [number, number, number])
      .setRotation(turn as [number, number, number, number])
      .setExtras({ label, objectId, objectType: 'detection' })
      .addChild(doc.createNode().setMesh(doc.createMesh(`${name}-wire`).addPrimitive(primitive(1)))))
  }
  box('table_001', 'table_001', 'table', [1, 0.375, -2], TABLE_TURN, [1.6, 0.75, 0.9])
  box('Gran_s_chair_002', 'Gran_s_chair_002', "Gran's chair", [0, 0.45, -1], [0, 0, 0, 1], [0.6, 0.9, 0.6])
  const cloud = new Float32Array(3000)
  for (let i = 0; i < cloud.length; i++) cloud[i] = (i % 97) / 97
  const points = doc.createNode('point-cloud').setMesh(doc.createMesh('cloud').addPrimitive(
    doc.createPrimitive().setMode(0).setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(cloud).setBuffer(buffer))))
  doc.createScene('room').addChild(points).addChild(detections)
  return new NodeIO().writeBinary(doc)
}

/** The patches an editor leaves on SCAN's tags (FACTS_SIDECAR), as POST /worlds/:slug/patches stores them. */
function editorPatches(): EditPatch[] {
  const at = (n: number) => `2026-12-04T10:0${n}:00.000Z`
  const object = (n: number, targetId: string, over: Partial<EditPatch>): EditPatch => ({
    patchId: `patch-${n}`, worldId: 'world-a', scanId: SCAN.scanId, targetId, scope: 'object', createdAt: at(n), ...over,
  })
  const table = `${SCAN.scanId}:table_001:lod`
  return [
    object(1, table, { label: 'Dining table', category: 'dining', notes: 'Seats six.' }),
    object(2, table, { facts: { brand: 'Ercol' }, fields: { serial: { type: 'string', value: 'SN-9' } } }),
    // The editor's LOD took the table node's place in room.glb (an upload's GLB): its box slid half a metre along x.
    object(3, table, { transform: { matrix: composeMat4([1.5, 0.375, -2], TABLE_TURN, [1, 1, 1]) } }),
    // The editor's Delete of the chair: a hide.
    object(4, `${SCAN.scanId}:Gran_s_chair_002:lod`, { visible: false }),
    object(5, `${SCAN.scanId}:user-plant`, {
      label: 'Fern', create: { kind: 'object', origin: 'user', placedFrom: 'editor-3d' }, transform: { position: { x: 2, y: 0, z: 1 } },
    }),
  ]
}

test('push: what people did in the editor is sent: their label, notes, facts, fields and move, no deleted tag, and added objects', async () => {
  const srv = await stubServer()
  const dir = await tempScans('none', { sidecars: { 'room.json': FACTS_SIDECAR } })
  await fs.writeFile(`${dir}/room.glb`, await roomGlb())
  try {
    const edits = scanObjectEdits({ editPatches: editorPatches(), things: [], thingObservations: [] }, SCAN)
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir, edits })
    const mesh = payloadOf(srv.seen).mesh_objects as Array<Record<string, unknown>>
    assertDeepEquals(mesh.map((object) => object.label), ['Dining table', 'Fern'], 'the chair a person deleted is not sent')
    const [table, fern] = mesh
    assertEquals(table.object_id, 'table_001')
    assertEquals(table.label_source, 'user')
    assertEquals(table.tag_category, 'dining')
    assertEquals(table.notes, 'Seats six.')
    assertEquals(table.brand, 'Ercol')
    assertEquals((table.facts_source as Record<string, unknown>).brand, 'user')
    assertEquals(table.name, 'oak table', 'what the scan said and the person did not change is still sent')
    assertDeepEquals(table.fields, { serial: { type: 'string', value: 'SN-9' } })
    // Half a metre along x from where the capture put it, to within rounding.
    const at = table.world_pos as { x: number; y: number; z: number }
    assert(Math.abs(at.x - 1.5) < 1e-9 && Math.abs(at.y - 0.4) < 1e-9 && Math.abs(at.z + 2) < 1e-9, `world_pos ${JSON.stringify(at)}`)
    assertEquals(table.moved_by_hand, true)
    assertDeepEquals(fern, {
      label: 'Fern',
      world_pos: { x: 2, y: 0, z: 1 },
      object_id: `${SCAN.scanId}:user-plant`,
      label_source: 'user',
      origin: 'user',
      added_by_hand: true,
    })
    assertEquals(result.meshObjectCount, 2)
    // The edited scan is a new event of the same scan: Memory has the unedited one already, and would skip it.
    assertEquals(versionOf(result.sourceId), `${SCAN.scanId}#patch-5`)
    assertEquals(srv.seen.eventBody!.events[0].source_id, result.sourceId)
    assertEquals(payloadOf(srv.seen).edit_revision, 'patch-5')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: a value of the vision model\'s a person kept in the editor is sent as the model\'s, a typed one as theirs', async () => {
  const srv = await stubServer()
  const dir = await tempScans('none', { sidecars: { 'room.json': FACTS_SIDECAR } })
  await fs.writeFile(`${dir}/room.glb`, await roomGlb())
  const table = `${SCAN.scanId}:table_001:lod`
  const patch = (n: number, over: Partial<EditPatch>): EditPatch => ({
    patchId: `patch-${n}`, worldId: 'world-a', scanId: SCAN.scanId, targetId: table, scope: 'object',
    createdAt: `2026-12-04T10:0${n}:00.000Z`, ...over,
  })
  // Fill with AI's Keep them, then the person types a brand.
  const patches = [
    patch(1, { facts: { colors: ['black', 'white'], category: 'lamp' }, factSources: { colors: 'vision', category: 'vision' } }),
    patch(2, { facts: { brand: 'Ercol', category: 'desk lamp' } }),
  ]
  try {
    const edits = scanObjectEdits({ editPatches: patches, things: [], thingObservations: [] }, SCAN)
    await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir, edits })
    const [sent] = payloadOf(srv.seen).mesh_objects as Array<Record<string, unknown>>
    const sources = sent!.facts_source as Record<string, unknown>
    assertDeepEquals(sent!.colors, ['black', 'white'])
    assertEquals(sources.colors, 'vision', 'kept from the vision model: the model\'s, as a value it filled on its own')
    assertEquals(sources.category, 'user', 'typed over afterwards: the person\'s')
    assertEquals(sources.brand, 'user')
    assertEquals(sources.name, 'vision', 'what the scan said and nobody changed keeps its source')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push: a person\'s fields go over the scan\'s key by key, and null brings the scan\'s value back (TAM-6)', async () => {
  // The Quest's own typed fields on the table, as its sidecar carries them.
  const captured = {
    serial: { type: 'string', value: 'SN-1' },
    bought: { type: 'date', value: '2024-05-01' },
  }
  const sidecar = { detections: [{ ...FACTS_SIDECAR.detections[0], fields: captured }, FACTS_SIDECAR.detections[1]] }
  const table = `${SCAN.scanId}:table_001:lod`
  const patch = (n: number, fields: EditPatch['fields']): EditPatch => ({
    patchId: `patch-${n}`, worldId: 'world-a', scanId: SCAN.scanId, targetId: table, scope: 'object',
    createdAt: `2026-12-04T10:0${n}:00.000Z`, fields,
  })
  const pushed = async (patches: EditPatch[]): Promise<Record<string, unknown>> => {
    const srv = await stubServer()
    const dir = await tempScans('none', { sidecars: { 'room.json': sidecar } })
    try {
      const edits = scanObjectEdits({ editPatches: patches, things: [], thingObservations: [] }, SCAN)
      await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir, edits })
      return (payloadOf(srv.seen).mesh_objects as Array<Record<string, unknown>>)[0]!
    } finally {
      await srv.close()
      await fs.rm(dir, { recursive: true })
    }
  }
  const renumbered = [patch(1, { Serial: { type: 'string', value: 'SN-9' }, colour: { type: 'string', value: 'teal' } })]
  assertDeepEquals((await pushed(renumbered)).fields, {
    bought: { type: 'date', value: '2024-05-01' },
    // The person's spelling of the key replaces the scan's, as the editor shows it (applyTagFieldsPatch).
    Serial: { type: 'string', value: 'SN-9' },
    colour: { type: 'string', value: 'teal' },
  }, 'the scan\'s other keys are still sent')
  const takenBack = [...renumbered, patch(2, { Serial: null })]
  assertDeepEquals((await pushed(takenBack)).fields, {
    serial: { type: 'string', value: 'SN-1' },
    bought: { type: 'date', value: '2024-05-01' },
    colour: { type: 'string', value: 'teal' },
  }, 'null takes back the person\'s value: the scan\'s own shows again')
  assertDeepEquals((await pushed([])).fields, captured, 'with no edit the scan\'s fields go as they are')
})

test('push: a moved tag in the optimizer\'s GLB is sent where the editor drew it, turned and stretched; an undone move is not (TAM-2)', async () => {
  // The editor draws the optimizer's GLB (the scan's manifest names it): quantize hoisted the table's box into a child
  // with its dequantization transform, and the editor's LOD took that child's place inside the table node.
  const optimized = (await optimizeScan(await roomGlb())).optimized.bytes
  // Where the LOD sat before the move: the hoisted box's transform, read from the GLB's JSON chunk.
  const jsonLength = new DataView(optimized.buffer, optimized.byteOffset, optimized.byteLength).getUint32(12, true)
  const json = JSON.parse(new TextDecoder().decode(optimized.subarray(20, 20 + jsonLength)))
  const tableNode = json.nodes.find((node: { name?: string }) => node.name === 'table_001')
  const lodNode = json.nodes[tableNode.children.find((index: number) => json.meshes[json.nodes[index].mesh].primitives[0].mode === 4)]
  assert(!('mesh' in tableNode) && lodNode, 'the optimizer hoisted the table\'s box into a child')
  const lod = composeMat4(lodNode.translation ?? [0, 0, 0], lodNode.rotation ?? [0, 0, 0, 1], lodNode.scale ?? [1, 1, 1])
  // The gizmo, in the table node's frame: half a metre along its x, an eighth of a turn about its y, half again as long.
  const c = Math.cos(Math.PI / 4)
  const move = multiplyMat4([c, 0, -c, 0, 0, 1, 0, 0, c, 0, c, 0, 0.5, 0, 0, 1], multiplyMat4(lod, [1.5, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]))
  const table = `${SCAN.scanId}:table_001:lod`
  const patch = (n: number, matrix: number[], revertsPatchId?: string): EditPatch => ({
    patchId: `patch-${n}`, worldId: 'world-a', scanId: SCAN.scanId, targetId: table, scope: 'object',
    createdAt: `2026-12-04T10:0${n}:00.000Z`, transform: { matrix }, ...(revertsPatchId ? { revertsPatchId } : {}),
  })
  const pushed = async (patches: EditPatch[], files: 'optimized' | 'none'): Promise<Record<string, unknown>> => {
    const srv = await stubServer()
    const dir = await tempScans('none', { sidecars: { 'room.json': FACTS_SIDECAR } })
    if (files === 'optimized') {
      await fs.writeFile(`${dir}/room.opt.glb`, optimized)
      await fs.writeFile(`${dir}/room.manifest.json`, JSON.stringify({ artifacts: { optimized: { filename: 'room.opt.glb' } } }))
    }
    try {
      const edits = scanObjectEdits({ editPatches: patches, things: [], thingObservations: [] }, SCAN)
      await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir, edits })
      return (payloadOf(srv.seen).mesh_objects as Array<Record<string, unknown>>)[0]!
    } finally {
      await srv.close()
      await fs.rm(dir, { recursive: true })
    }
  }
  const close = (got: unknown, want: Record<string, number>, what: string) => {
    for (const [axis, value] of Object.entries(want)) {
      const actual = (got as Record<string, number>)[axis]!
      assert(Math.abs(actual - value) < 1e-4, `${what}.${axis} is ${actual}, want ${value}`)
    }
  }

  const moved = await pushed([patch(1, move)], 'optimized')
  // The table's x is the scan's -z (its quarter turn), so its box slid from z -2 to -2.5; the sidecar's point, 2.5 cm
  // above the box's centre, went with it.
  close(moved.world_pos, { x: 1, y: 0.4, z: -2.5 }, 'world_pos')
  assertEquals(moved.moved_by_hand, true)
  // A measured box (a scene volume): its quarter turn and the eighth make three eighths about +Y, and its own x is half
  // again as long.
  close(moved.rotation, { x: 0, y: Math.sin(3 * Math.PI / 8), z: 0, w: Math.cos(3 * Math.PI / 8) }, 'rotation')
  close(moved.extent_m, { x: 2.4, y: 0.75, z: 0.9 }, 'extent_m')

  // Undoing the first move sends the place the scan gave it back: not moved.
  const undone = await pushed([patch(1, move), patch(2, lod, 'patch-1')], 'optimized')
  assertDeepEquals(undone.world_pos, { x: 1, y: 0.4, z: -2 })
  assertEquals('moved_by_hand' in undone, false)
  assertDeepEquals(undone.rotation, { x: 0, y: 0.7071, z: 0, w: 0.7071 })

  // No GLB to read the table's node from: nobody can say where the move put it, so it goes where the capture put it.
  const unread = await pushed([patch(1, move)], 'none')
  assertDeepEquals(unread.world_pos, { x: 1, y: 0.4, z: -2 })
  assertEquals('moved_by_hand' in unread, false)
})

test('push: a Thing a person put somewhere from the headset is sent there, in the scan\'s frame, its measured box as it was (TAM-2)', async () => {
  // The scan sits 10 m along x in the Place, and the headset moved the table's Thing: a place in the Place's frame only.
  const placed = { ...SCAN, localToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1] } as ScanManifest
  const world = {
    things: [{ thingId: 'thing-table' }],
    thingObservations: [{ observationId: 'obs-1', thingId: 'thing-table', scanId: SCAN.scanId, targetId: `${SCAN.scanId}:table_001:lod` }],
    editPatches: [{
      patchId: 'patch-1', worldId: 'world-a', scanId: SCAN.scanId, targetId: 'thing-table', scope: 'thing',
      createdAt: '2026-12-04T10:01:00.000Z', transform: { position: { x: 14, y: 0.4, z: -2 } },
    }],
  } as unknown as Parameters<typeof scanObjectEdits>[0]
  const srv = await stubServer()
  const dir = await tempScans('none', { sidecars: { 'room.json': FACTS_SIDECAR } })
  try {
    const result = await pushScanToMemory(cfgFor(srv.base), placed, { scansDir: dir, edits: scanObjectEdits(world, placed) })
    const [table, chair] = payloadOf(srv.seen).mesh_objects as Array<Record<string, unknown>>
    assertDeepEquals(table!.world_pos, { x: 4, y: 0.4, z: -2 })
    assertEquals(table!.moved_by_hand, true)
    assertDeepEquals(table!.extent_m, { x: 1.6, y: 0.75, z: 0.9 }, 'only its place changed')
    assertDeepEquals(chair!.world_pos, { x: 0, y: 0.45, z: -1 })
    assertEquals('moved_by_hand' in chair!, false)
    assertEquals(versionOf(result.sourceId), `${SCAN.scanId}#patch-1`, 'the move is a new event of the scan')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

/** A `source_id` without the Tags' revision a scan with Tags carries after it: the scan's version (memorySourceId). */
const versionOf = (sourceId: string): string => sourceId.replace(/:[0-9a-f]{12}$/, '')

test('push: a scan nobody edited is named by its scanId and its Tags alone, so a re-push is still a duplicate', async () => {
  assertEquals(memorySourceId('scan-a', 0, null), 'scan-a')
  assertEquals(memorySourceId('scan-a', 2, null), 'scan-a#r2')
  assertEquals(memorySourceId('scan-a', 1, 'patch-9'), 'scan-a#r1#patch-9')
  const srv = await stubServer()
  const dir = await tempScans('none', { sidecars: { 'room.json': FACTS_SIDECAR } })
  try {
    const edits = scanObjectEdits({ editPatches: [], things: [], thingObservations: [] }, SCAN)
    const result = await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir, edits })
    assertEquals(versionOf(result.sourceId), SCAN.scanId)
    assertEquals('edit_revision' in payloadOf(srv.seen), false)
    assertEquals(result.meshObjectCount, 2)
    assertEquals((await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir, edits })).sourceId, result.sourceId)
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

// ── The scan itself, as people left it (G23) ──────────────────────────────────

/**
 * A patch of the scan itself, as the routes store one: scope 'scan', named by the scan's id and its file name. The geo-map
 * package's scan details route (a rename, notes) and map placement route (a matrix and its `geoAnchor`) store theirs this
 * way, and the editor's move of a scan is one with a matrix. `scanDetails` and `geoAnchor` are that package's fields, which
 * this tree's EditPatch does not have yet: the push reads neither, only that the scan's own patches change its version.
 */
function scanPatch(n: number, over: Record<string, unknown>): EditPatch {
  return {
    patchId: `scan-patch-${n}`, worldId: 'world-a', scanId: SCAN.scanId, targetId: SCAN.filename, scope: 'scan',
    createdAt: `2026-12-04T11:0${n}:00.000Z`, ...over,
  } as EditPatch
}

/** What one push of `scan` sends, after `patches`, with `geoPose` when given. */
async function pushedEvent(scan: ScanManifest, patches: EditPatch[], geoPose?: unknown) {
  const srv = await stubServer()
  const dir = await tempScans('none', { sidecars: { 'room.json': FACTS_SIDECAR } })
  try {
    const edits = scanObjectEdits({ editPatches: patches, things: [], thingObservations: [] }, scan)
    const result = await pushScanToMemory(cfgFor(srv.base), scan, {
      scansDir: dir, edits, ...(geoPose !== undefined ? { geoPose: geoPose as ScanGeoPoseInput | null } : {}),
    })
    return { sourceId: result.sourceId, title: srv.seen.eventBody!.events[0].title, payload: payloadOf(srv.seen) }
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
}

/** The title of the event one push of `scan` sends, with what tells its own name from its room's. */
async function pushedTitle(scan: ScanManifest, nameAbout?: { room: string | null, saved: boolean }): Promise<string> {
  const srv = await stubServer()
  const dir = await tempScans('none', { sidecars: { 'room.json': FACTS_SIDECAR } })
  try {
    await pushScanToMemory(cfgFor(srv.base), scan, { scansDir: dir, ...(nameAbout ? { nameAbout } : {}) })
    return srv.seen.eventBody!.events[0].title ?? ''
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
}

test('the event names a scan with no name of its own after its room, or by its id when it is in none', async () => {
  const ADDRESS = '220 Sample Street, Exampleville, CA'
  // A scan sent with no name is stored under its session's id (scanNameFor in server/main.ts).
  const sent = { ...SCAN, name: 'sess-photo-20261225-125459-6e580e31', source: 'photo-ingest' } as ScanManifest
  const inKitchen = { room: 'Kitchen', saved: false }
  assertEquals(await pushedTitle({ ...sent, name: 'Kitchen corner' } as ScanManifest, inKitchen), `Scanned Kitchen corner — ${ADDRESS}`)
  assertEquals(await pushedTitle(sent, inKitchen), `Scanned Kitchen — ${ADDRESS}`)
  assertEquals(await pushedTitle(sent, { room: null, saved: false }), `Scanned sess-photo-20261225-125459-6e580e31 — ${ADDRESS}`)
  // One the upload page sent with the room's name as the scan's is named after the room too, as the room has it.
  assertEquals(await pushedTitle({ ...sent, name: 'kitchen' } as ScanManifest, inKitchen), `Scanned Kitchen — ${ADDRESS}`)
  // A name a person saved goes as it is; and with nothing said about its room, the scan goes by its stored name.
  assertEquals(await pushedTitle({ ...sent, name: 'kitchen' } as ScanManifest, { room: 'Kitchen', saved: true }), `Scanned kitchen — ${ADDRESS}`)
  assertEquals(await pushedTitle(SCAN), `Scanned Living Room — ${ADDRESS}`)
})

test('push G23: a scan renamed and given notes is a new event of the same scan, with its new name and its notes', async () => {
  const before = await pushedEvent(SCAN, [])
  assertEquals(versionOf(before.sourceId), SCAN.scanId)
  assertEquals('notes' in before.payload, false)

  // The details route stores the patch and folds the name and notes onto the row the push reads (geo-map's
  // settleScanDetails): the row is given here as that fold leaves it.
  const details = scanPatch(1, { scanDetails: { name: 'Gran\'s front room', notes: 'Before the new carpet.' } })
  const renamed = { ...SCAN, name: 'Gran\'s front room', notes: 'Before the new carpet.' } as ScanManifest
  const after = await pushedEvent(renamed, [details])
  assertEquals(versionOf(after.sourceId), `${SCAN.scanId}#scan-patch-1`, 'a new source_id, so Memory does not skip it as the event it has')
  assertEquals(after.payload.edit_revision, 'scan-patch-1')
  assertEquals(after.title, 'Scanned Gran\'s front room — 220 Sample Street, Exampleville, CA')
  assertEquals(after.payload.notes, 'Before the new carpet.')

  // Pushed again as it is: the same source_id, a duplicate Memory skips.
  assertEquals((await pushedEvent(renamed, [details])).sourceId, after.sourceId)
  // Notes of only spaces are none.
  assertEquals('notes' in (await pushedEvent({ ...renamed, notes: '   ' } as ScanManifest, [details])).payload, false)
})

// ── The room a walk is filed under ────────────────────────────────────────────
//
// A walk's scan is named after its file ("room-scan-<time>"). That was the name Memory got: two rooms of one Place could
// only be told apart by the minute they were walked. The room the scan is filed under, as ./memory_snapshot.ts reads it from
// the Place, goes in its place and the payload names it. A name a person gave the scan is still the one used.

test('push: a walk filed under a room goes by the room\'s name; a name a person gave it still wins', async () => {
  const walk = { ...SCAN, name: 'room-scan-2026-12-25T01-59-30', geoPose: null } as unknown as ScanManifest
  const sent = async (scan: ScanManifest, room?: { areaId: string; name: string } | null) => {
    const srv = await stubServer()
    const dir = await tempScans('none', { sidecars: { 'room.json': FACTS_SIDECAR } })
    try {
      await pushScanToMemory(cfgFor(srv.base), scan, { scansDir: dir, ...(room !== undefined ? { room } : {}) })
      return { title: srv.seen.eventBody!.events[0].title, payload: payloadOf(srv.seen) }
    } finally {
      await srv.close()
      await fs.rm(dir, { recursive: true })
    }
  }
  const bedroom = { areaId: 'area-bedroom', name: 'Bedroom' }
  const filed = await sent(walk, bedroom)
  assertEquals(filed.title, 'Scanned Bedroom')
  assertDeepEquals(filed.payload.room, { area_id: 'area-bedroom', name: 'Bedroom' })
  assertEquals(memoryScanName(walk, bedroom), 'Bedroom', 'the name the job\'s artifact uses too')
  // An autosave's file name is no name either.
  assertEquals((await sent({ ...walk, name: 'autosave-room-scan-2026-12-25T01-59-30' } as ScanManifest, bedroom)).title, 'Scanned Bedroom')
  // A name a person gave the scan, in its details, is kept and the payload still names its room.
  const named = await sent({ ...walk, name: 'Before the new carpet' } as ScanManifest, bedroom)
  assertEquals(named.title, 'Scanned Before the new carpet')
  assertDeepEquals(named.payload.room, { area_id: 'area-bedroom', name: 'Bedroom' })
  // A walk in no room, or one whose room has no name, is what it was: its own name and no room in the payload.
  for (const none of [undefined, null, { areaId: 'area-x', name: '  ' }]) {
    const unfiled = await sent(walk, none)
    assertEquals(unfiled.title, 'Scanned room-scan-2026-12-25T01-59-30')
    assertEquals('room' in unfiled.payload, false)
  }
  // A room stored with no name is none. The push does not fail on it.
  const nameless = await sent(walk, { areaId: 'area-x' } as unknown as { areaId: string; name: string })
  assertEquals(nameless.title, 'Scanned room-scan-2026-12-25T01-59-30')
  assertEquals('room' in nameless.payload, false)
  assertEquals(memoryScanName(walk, { areaId: 'area-x' } as unknown as { name: string }), 'room-scan-2026-12-25T01-59-30')
})

test('push: the job\'s artifact names a scan as its event does, by the rule the editor names it with', async () => {
  const kitchen = { areaId: 'area-kitchen', name: 'Kitchen' }
  // A scan sent into a room: stored under its session's id when it came with no name, else named after the room.
  const sent = { ...SCAN, name: 'sess-photo-20261225-125459-6e580e31', source: 'photo-ingest' } as ScanManifest
  assertEquals(memoryScanName(sent, kitchen), 'Kitchen', 'a session\'s id is no name of its own')
  assertEquals(memoryScanName({ ...sent, name: 'kitchen' } as ScanManifest, kitchen), 'Kitchen', 'nor is the room\'s name the upload page sent')
  assertEquals(memoryScanName({ ...sent, name: 'kitchen' } as ScanManifest, kitchen, { saved: true }), 'kitchen', 'unless a person saved it')
  assertEquals(memoryScanName(sent, null, { room: 'Kitchen' }), 'Kitchen', 'the room from what tells its name, when the push names none')
  const main = await fs.readFile(new URL('../../../server/main.ts', import.meta.url), 'utf8')
  assert(/label: `\$\{memoryScanName\(scan, snapshot\.room, snapshot\.nameAbout\)\} in Companion Memory`/.test(main), 'the artifact label reads the snapshot\'s nameAbout')
})

test('push: a walk whose room is renamed, or that is filed under another, is a new event; pushed again as it is, a duplicate', async () => {
  const walk = { ...SCAN, name: 'room-scan-2026-12-25T01-59-30', geoPose: null } as unknown as ScanManifest
  const srv = await stubServer()
  const dir = await tempScans('none', { sidecars: { 'room.json': FACTS_SIDECAR } })
  try {
    const push = async (room: { areaId: string; name: string } | null) =>
      (await pushScanToMemory(cfgFor(srv.base), walk, { scansDir: dir, room })).sourceId
    const first = await push({ areaId: 'area-bedroom', name: 'Bedroom' })
    assertEquals(await push({ areaId: 'area-bedroom', name: 'Bedroom' }), first, 'the same room is a duplicate')
    const renamed = await push({ areaId: 'area-bedroom', name: 'Main bedroom' })
    assert(renamed !== first, 'the room\'s new name is not dropped as a duplicate of the first push')
    assertEquals(await push({ areaId: 'area-bedroom', name: 'Main bedroom' }), renamed)
    assert(await push({ areaId: 'area-study', name: 'Study' }) !== renamed, 'filed under another room is a new event')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push G23: a move of the scan, its undo and a place on the map change its version; another scan\'s do not', async () => {
  const MOVED = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, -1, 1]
  const move = scanPatch(1, { transform: { matrix: MOVED } })
  const version = async (patches: EditPatch[]): Promise<string> => versionOf((await pushedEvent(SCAN, patches)).sourceId)
  assertEquals(await version([move]), `${SCAN.scanId}#scan-patch-1`)
  const undo = scanPatch(2, { transform: { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }, revertsPatchId: move.patchId })
  assertEquals(await version([move, undo]), `${SCAN.scanId}#scan-patch-2`)
  const onTheMap = scanPatch(3, {
    transform: { matrix: MOVED },
    geoAnchor: { lat: 35.0047, lng: -116.0016, height: null, headingDeg: 90 },
  })
  assertEquals(await version([move, undo, onTheMap]), `${SCAN.scanId}#scan-patch-3`)

  // A patch named only by the scan's file name is the scan's too (patchTargetsScan); another scan's is not.
  const byFile = { ...scanPatch(4, { transform: { matrix: MOVED } }), scanId: undefined } as EditPatch
  assertEquals(await version([move, byFile]), `${SCAN.scanId}#scan-patch-4`)
  const other = scanPatch(5, { scanId: 'scan-other', targetId: 'other.glb', transform: { matrix: MOVED } })
  assertEquals(await version([other]), SCAN.scanId)

  // The tags' own patches still count, after or before the scan's: the newest of all names the version.
  const tag = { patchId: 'patch-9', worldId: 'world-a', scanId: SCAN.scanId, targetId: `${SCAN.scanId}:table_001:lod`, scope: 'object', createdAt: '', label: 'Desk' } as EditPatch
  assertEquals(await version([move, tag]), `${SCAN.scanId}#patch-9`)
  assertEquals(await version([tag, move]), `${SCAN.scanId}#scan-patch-1`)
})

test('push: a change that leaves the Tags alone is a new event over an earlier push, and a re-push of it is a duplicate', async () => {
  const srv = await stubServer()
  const dir = await tempScans('none', { sidecars: { 'room.json': FACTS_SIDECAR } })
  try {
    const push = async (patches: EditPatch[]): Promise<string> => {
      const edits = scanObjectEdits({ editPatches: patches, things: [], thingObservations: [] }, SCAN)
      return (await pushScanToMemory(cfgFor(srv.base), SCAN, { scansDir: dir, edits })).sourceId
    }
    const first = await push([])
    const renamed = await push([scanPatch(1, { scanDetails: { name: 'Front room' } })])
    assert(renamed !== first, 'the rename is not dropped as a duplicate of the first push')
    assertEquals(versionOf(renamed), `${SCAN.scanId}#scan-patch-1`)
    assertEquals(await push([scanPatch(1, { scanDetails: { name: 'Front room' } })]), renamed)
    // A record written before records said their version was for the plain scan id: an edit since is still a new event.
    const recordPath = `${dir}/room.memory-push.json`
    const record = JSON.parse(await fs.readFile(recordPath, 'utf8'))
    delete record.version
    await fs.writeFile(recordPath, JSON.stringify({ ...record, sourceId: first }))
    assert(await push([scanPatch(2, { scanDetails: { name: 'Back room' } })]) !== first, 'the edit is not dropped')
  } finally {
    await srv.close()
    await fs.rm(dir, { recursive: true })
  }
})

test('push G23: the scan\'s pose on Earth as people placed it goes as geo_pose, heading from true north; the capture\'s fix stays as it was', async () => {
  // A pose as scanGeoPoseOf(world, scan) (src/world/scan-geo.ts) gives it.
  const pose = {
    lat: 35.00471, lng: -116.00163, height: { datum: 'ellipsoid', heightM: 812.4 }, headingDeg: -30, accuracyM: 0.4,
    headingAccuracyDeg: 2, source: 'earth-anchor', registered: true, distanceM: 12.5,
  }
  const geopose = { position: { lat: 35.00471, lon: -116.00163, h: 812.4 }, quaternion: { x: 0, y: 0, z: 0.2588, w: 0.9659 } }
  const ofWorld = { ok: true, pose, geopose: { geopose, meta: { source: 'earth-anchor' } }, northReference: 'true' }
  const sent = await pushedEvent(SCAN, [], ofWorld)
  assertDeepEquals(sent.payload.geo_pose, {
    lat: 35.00471,
    lon: -116.00163,
    height_m: 812.4,
    height_datum: 'ellipsoid',
    heading_deg: 330,
    north_reference: 'true',
    accuracy_m: 0.4,
    heading_accuracy_deg: 2,
    source: 'earth-anchor',
    registered: true,
    geopose,
  })
  // The phone's compass at export is still the magnetic bearing it was, in `location`.
  const location = sent.payload.location as Record<string, unknown>
  assertEquals(location.device_heading_at_export, 81.5)
  assertEquals(location.northReference, 'magnetic')

  // The geo-pose route's reply: its pose, which has no GeoPose quaternion; an orthometric height says its geoid.
  const reply = { scanId: SCAN.scanId, revision: 2, pose: { ...pose, height: { datum: 'orthometric', heightM: 845, geoidModel: 'EGM2008' }, headingDeg: 45 } }
  const fromRoute = (await pushedEvent(SCAN, [], reply)).payload.geo_pose as Record<string, unknown>
  assertDeepEquals([fromRoute.height_m, fromRoute.height_datum, fromRoute.geoid_model, fromRoute.heading_deg, 'geopose' in fromRoute], [845, 'orthometric', 'EGM2008', 45, false])

  // A heading from any other north is not sent as a true one; a pose with no heading says so.
  const magnetic = (await pushedEvent(SCAN, [], { ...ofWorld, northReference: 'magnetic' })).payload.geo_pose as Record<string, unknown>
  assertDeepEquals([magnetic.heading_deg, magnetic.heading_accuracy_deg, magnetic.lat], [null, null, 35.00471])
  const level = (await pushedEvent(SCAN, [], { pose: { ...pose, headingDeg: null } })).payload.geo_pose as Record<string, unknown>
  assertEquals(level.heading_deg, null)

  // No pose: none sent, and the payload is what it was.
  for (const none of [{ ok: false, reason: 'no-origin', message: 'The Place is not on Earth.' }, { pose: null }, { pose: { ...pose, lat: 91 } }, null]) {
    assertEquals('geo_pose' in (await pushedEvent(SCAN, [], none)).payload, false, JSON.stringify(none))
  }
  assertEquals('geo_pose' in (await pushedEvent(SCAN, [])).payload, false)
})
