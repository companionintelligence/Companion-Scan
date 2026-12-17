/**
 * The steel thread: synthetic rooms from the evaluation harness, taken through the Scan server the way a client sends them,
 * and read back the way the editor reads them. docs/testing/STEEL_THREAD.md has the requests, what each step checks and
 * what the run does not cover.
 *
 *   node scripts/steel-thread.mjs --server http://127.0.0.1:19100 --seeds 1,2 --noise medium
 *   node scripts/steel-thread.mjs --noise none --seeds 1          # the control: a reconstruction with no noise
 *   node scripts/steel-thread.mjs --help
 *
 * For each room it opens a Place, uploads two scans of it (a session with keyframes, the GLB, the sidecar, the finalize),
 * waits for the server's jobs with a polling loop, asks for thing correspondence, reads the Place back through the
 * editor's read routes, makes one edit through the editor's patch route and reads it back, and scores what the server built
 * against the synthetic truth. Every step is recorded; the report is written as JSON.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mulberry32 } from '../src/shared/test-homes.ts'
import { defaultOptions, evaluate } from './lib/eval-rooms/metrics.ts'
import { generateSynthetic, NOISE_PRESETS } from './lib/eval-rooms/synthetic.ts'
import { parseArgs, USAGE, UsageError } from './lib/steel-thread/args.ts'
import { contractProblems } from './lib/steel-thread/contract.ts'
import { keyframeMeta, orbitPose, placeholderJpeg } from './lib/steel-thread/frames.ts'
import { buildScanGlb, floorExtent, roomSurfacePoints } from './lib/steel-thread/glb.ts'
import { pollUntil } from './lib/steel-thread/poll.ts'
import { buildRunReport, StepLog, summaryLines } from './lib/steel-thread/report.ts'
import { buildSidecar, finalizeBody, uploadKeyOf } from './lib/steel-thread/sidecar.ts'
import {
  calibrationPair, identityFromServer, measuredSeparation, serverReconstruction, sidecarSightings, thingCeiling,
} from './lib/steel-thread/scoring.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CONTRACT_DIR = join(ROOT, 'tests', 'fixtures', 'scan-contract')
const KEYFRAME = { width: 160, height: 120, fovYDeg: 60 }
const EYE_HEIGHT_M = 1.4
const TARGET_HEIGHT_M = 0.9
const POINT_COUNT = 600
const CALL_TIMEOUT_MS = 120_000

class RoomStop extends Error {
  constructor(step) {
    super(`stopped at ${step}`)
    this.name = 'RoomStop'
  }
}

const readContract = (name) => JSON.parse(readFileSync(join(CONTRACT_DIR, name), 'utf8'))

function apiAt(origin) {
  const call = async (method, path, { json, form, headers = {} } = {}) => {
    const init = { method, redirect: 'error', headers: { ...headers }, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) }
    if (json !== undefined) {
      init.body = JSON.stringify(json)
      init.headers['Content-Type'] = 'application/json'
    }
    if (form !== undefined) init.body = form
    const url = new URL(path, origin)
    if (url.origin !== origin) throw new Error('Expected a local Scan endpoint')
    const response = await fetch(url, init)
    const text = await response.text()
    let body = text
    try {
      body = JSON.parse(text)
    } catch {
      /* not JSON: kept as text */
    }
    return { status: response.status, body, headers: response.headers }
  }
  return { call }
}

const briefly = (value) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text.length > 300 ? `${text.slice(0, 300)}…` : text
}

function expectStatus(reply, statuses, what) {
  if (!statuses.includes(reply.status)) throw new Error(`${what} answered ${reply.status}: ${briefly(reply.body)}`)
}

function expectContract(problems, what) {
  if (problems.length > 0) throw new Error(`${what} does not fit the contract: ${problems.slice(0, 3).join('; ')}`)
}

/** Runs one step: records what it found, or what stopped it, and throws RoomStop when it failed. */
async function step(log, name, body) {
  const started = Date.now()
  try {
    const result = await body()
    log.record(name, true, result.detail, result.data, Date.now() - started)
    return result.value
  } catch (error) {
    log.record(name, false, error instanceof Error ? error.message : String(error), undefined, Date.now() - started)
    throw new RoomStop(name)
  }
}

function scoreRow(result) {
  const detection = result.detection
  const atThreshold = (rows, threshold) => rows.find((row) => Math.abs(row.threshold - threshold) < 1e-9)
  const apRows = detection.ap.available ? detection.ap.byIou : []
  const row = { count: detection.predictedObjects, truthObjects: detection.truthObjects, unsizedPredictions: detection.unsizedPredictions }
  for (const threshold of [0.25, 0.5]) {
    const tag = threshold === 0.25 ? '25' : '50'
    const score = atThreshold(detection.byIou, threshold)
    row[`f1At${tag}`] = score?.f1 ?? null
    row[`precisionAt${tag}`] = score?.precision ?? null
    row[`recallAt${tag}`] = score?.recall ?? null
    row[`apAt${tag}`] = atThreshold(apRows, threshold)?.ap ?? null
  }
  row.relations = result.relations ? { truth: result.relations.truth, checkable: result.relations.checkable, held: result.relations.held, recall: result.relations.recall } : null
  return row
}

const pct = (value) => (typeof value === 'number' ? value.toFixed(2) : '-')

async function uploadScan(ctx, set, scanIndex) {
  const { api, contract, options, truth, place, log } = ctx
  const scanId = set.scanId
  const capturedMs = Date.parse(set.capturedAt)
  const scanName = `${truth.roomId} ${scanId} seed ${ctx.seed}`
  const pair = calibrationPair(truth)
  const extent = floorExtent(truth)
  const radiusM = 0.35 * Math.min(extent.widthM, extent.depthM)
  const centre = [0, 0, 0]

  const session = await step(log, `session.open[${scanId}]`, async () => {
    const reply = await api.call('POST', '/sessions', { json: {} })
    expectStatus(reply, contract.sessionCreate.reply.status, 'POST /sessions')
    expectContract(contractProblems(reply.body, contract.sessionCreate.reply.fields, false), 'the session reply')
    return { value: reply.body.sessionId, detail: `session ${reply.body.sessionId}`, data: { sessionId: reply.body.sessionId } }
  })

  const cameraPath = []
  await step(log, `keyframes.upload[${scanId}]`, async () => {
    let accepted = 0
    for (let index = 0; index < options.keyframes; index++) {
      const pose = orbitPose({ centre, index, count: options.keyframes, radiusM, eyeHeightM: EYE_HEIGHT_M, targetHeightM: TARGET_HEIGHT_M })
      const meta = keyframeMeta({ index, capturedAtMs: capturedMs + index * 1000, pose, ...KEYFRAME })
      expectContract(contractProblems(meta, contract.keyframeMeta.fields, true, contract.keyframeMeta.values), `keyframe ${index}`)
      const image = await placeholderJpeg(index, KEYFRAME.width, KEYFRAME.height)
      const form = new FormData()
      form.append('image', new Blob([image], { type: 'image/jpeg' }), `kf-${index}.jpg`)
      form.append('meta', JSON.stringify(meta))
      const reply = await api.call('POST', `/sessions/${session}/keyframes`, { form })
      expectStatus(reply, contract.keyframeUpload.reply.status, `POST /sessions/…/keyframes (${index})`)
      expectContract(contractProblems(reply.body, contract.keyframeUpload.reply.fields, false), `the keyframe ${index} reply`)
      if (reply.body.index !== index) throw new Error(`keyframe ${index} was filed as ${reply.body.index}`)
      cameraPath.push([pose.position.x, pose.position.y, pose.position.z])
      accepted++
    }
    return { detail: `${accepted} keyframes accepted`, data: { accepted } }
  })

  const exported = await step(log, `export[${scanId}]`, async () => {
    const detections = set.boxes.filter((box) => box.size !== null)
    const glbDetections = detections.map((box) => ({
      objectId: box.id,
      label: box.label,
      confidence: box.score,
      center: box.center,
      yaw: box.yaw,
      size: box.size,
      description: `synthetic ${box.label}`,
    }))
    const points = roomSurfacePoints(truth, POINT_COUNT, mulberry32(ctx.seed * 1000 + scanIndex + 7))
    const glb = await buildScanGlb({
      roomId: truth.roomId, scanName, sessionId: session, capturedAt: set.capturedAt, detections: glbDetections, points, cameraPath, floor: extent,
    })
    const separationM = measuredSeparation(set, pair)
    const sidecar = buildSidecar({
      set, sessionId: session, projectId: place.projectId, scanName, capturedAt: set.capturedAt,
      keyframeCount: options.keyframes, pointCount: POINT_COUNT, separationM,
    })
    expectContract(contractProblems(sidecar, contract.sidecar.fields, true, contract.sidecar.values), 'the sidecar')
    return {
      value: { glb, sidecar, separationM, detectionCount: detections.length },
      detail: `GLB of ${glb.byteLength} bytes, ${detections.length} detections, sidecar fits the contract`,
      data: { glbBytes: glb.byteLength, detections: detections.length, separationM },
    }
  })

  const upload = await step(log, `upload[${scanId}]`, async () => {
    const filename = `steel-thread-${truth.roomId}-${scanId}.glb`
    const form = new FormData()
    form.append('file', new Blob([exported.glb], { type: 'model/gltf-binary' }), filename)
    form.append('metadata', JSON.stringify(exported.sidecar))
    const reply = await api.call('POST', '/upload-scan', { form, headers: { 'Idempotency-Key': uploadKeyOf(session, exported.glb) } })
    expectStatus(reply, contract.scanUpload.reply.status, 'POST /upload-scan')
    expectContract(contractProblems(reply.body, contract.scanUpload.reply.fields, false), 'the upload reply')
    if (reply.body.size !== exported.glb.byteLength) throw new Error(`the server kept ${reply.body.size} bytes of a ${exported.glb.byteLength}-byte GLB`)
    if (reply.body.projectTransformRejected) throw new Error(`the server set the calibration aside: ${reply.body.projectTransformRejected}`)
    return { value: reply.body, detail: `stored as ${reply.body.filename}, job ${reply.body.job}`, data: { filename: reply.body.filename, job: reply.body.job } }
  })

  await step(log, `finalize[${scanId}]`, async () => {
    const body = finalizeBody({ glbFilename: upload.filename, pointCount: POINT_COUNT, detectionCount: exported.detectionCount, poseCount: options.keyframes })
    expectContract(contractProblems(body, contract.finalize.request.fields, true), 'the finalize body')
    const reply = await api.call('POST', `/sessions/${session}/finalize`, { json: body })
    expectStatus(reply, contract.finalize.reply.status, 'POST /sessions/…/finalize')
    expectContract(contractProblems(reply.body, contract.finalize.reply.fields, false), 'the finalize reply')
    if (reply.body.keyframeCount !== options.keyframes) throw new Error(`the session holds ${reply.body.keyframeCount} keyframes, not ${options.keyframes}`)
    if (reply.body.glbFilename !== upload.filename) throw new Error(`the session names ${reply.body.glbFilename}, not ${upload.filename}`)
    return { detail: `session closed with ${reply.body.keyframeCount} keyframes`, data: { keyframeCount: reply.body.keyframeCount } }
  })

  await step(log, `optimize[${scanId}]`, async () => {
    const settled = await pollUntil({
      what: `the optimize-scan job ${upload.job}`,
      timeoutMs: options.timeoutMs,
      intervalMs: options.intervalMs,
      check: async () => {
        const reply = await api.call('GET', `/jobs/${encodeURIComponent(upload.job)}`)
        expectStatus(reply, [200], 'GET /jobs/:id')
        if (reply.body.status === 'done') return { done: true, value: reply.body }
        if (reply.body.status === 'error') throw new Error(`the optimize-scan job failed: ${reply.body.error ?? 'no reason given'}`)
        return { done: false, detail: `status ${reply.body.status}` }
      },
    })
    return { detail: `optimized after ${settled.attempts} checks in ${settled.elapsedMs} ms`, data: { attempts: settled.attempts, elapsedMs: settled.elapsedMs } }
  })

  return { scanId, sessionId: session, filename: upload.filename, sidecar: exported.sidecar, separationM: exported.separationM }
}

async function runRoom(ctx) {
  const { api, contract, options, seed, truth, sets, stamp, log } = ctx
  const room = {
    seed, noise: options.noise, roomId: truth.roomId, title: truth.title ?? truth.roomId,
    placeId: null, worldSlug: null, ok: false, steps: [], scores: null, identity: null, calibration: null,
  }
  try {
    const place = await step(log, 'place.create', async () => {
      const reply = await api.call('POST', '/projects', { json: { name: `steel-thread ${truth.roomId} seed ${seed} ${options.noise} ${stamp}` } })
      expectStatus(reply, [201], 'POST /projects')
      return { value: reply.body, detail: `Place ${reply.body.projectId}`, data: { projectId: reply.body.projectId } }
    })
    ctx.place = place
    room.placeId = place.projectId
    const opened = await step(log, 'place.world', async () => {
      const reply = await api.call('GET', `/projects/${encodeURIComponent(place.projectId)}/world`)
      expectStatus(reply, [200], 'GET /projects/:id/world')
      if (reply.body.projectId !== place.projectId) throw new Error(`the world is for ${reply.body.projectId}, not ${place.projectId}`)
      return { value: reply.body, detail: `world ${reply.body.shareSlug}`, data: { worldId: reply.body.worldId } }
    })
    const slug = opened.shareSlug
    room.worldSlug = slug
    const uploads = []
    for (const [index, set] of sets.entries()) uploads.push(await uploadScan(ctx, set, index))

    await step(log, 'world.settle', async () => {
      let quiet = 0
      const settled = await pollUntil({
        what: 'the Place\'s jobs',
        timeoutMs: options.timeoutMs,
        intervalMs: options.intervalMs,
        check: async () => {
          const reply = await api.call('GET', `/worlds/${encodeURIComponent(slug)}/jobs`)
          expectStatus(reply, [200], 'GET /worlds/:slug/jobs')
          const running = reply.body.filter((job) => job.status === 'queued' || job.status === 'processing')
          if (running.length > 0) {
            quiet = 0
            return { done: false, detail: `${running.length} job(s) running: ${running.map((job) => job.type).join(', ')}` }
          }
          quiet++
          // Two quiet checks in a row: a job that a finished one starts (a place alignment check) has had its turn to appear.
          if (quiet < 2) return { done: false, detail: 'no job running; checking once more' }
          return { done: true, value: reply.body }
        },
      })
      const byType = {}
      for (const job of settled.value) byType[`${job.type}:${job.status}`] = (byType[`${job.type}:${job.status}`] ?? 0) + 1
      return { detail: `${settled.value.length} job(s) settled, ${Object.keys(byType).join(', ') || 'none'}`, data: { jobs: byType } }
    })

    const queued = await step(log, 'thing.queue', async () => {
      const reply = await api.call('POST', `/worlds/${encodeURIComponent(slug)}/jobs`, { json: { type: 'thing-correspondence' } })
      expectStatus(reply, [202], 'POST /worlds/:slug/jobs')
      return { value: reply.body, detail: `job ${reply.body.jobId}${reply.body.deduped ? ' (already waiting)' : ''}`, data: { jobId: reply.body.jobId } }
    })
    await step(log, 'thing.settle', async () => {
      const settled = await pollUntil({
        what: `the thing-correspondence job ${queued.jobId}`,
        timeoutMs: options.timeoutMs,
        intervalMs: options.intervalMs,
        check: async () => {
          const reply = await api.call('GET', `/worlds/${encodeURIComponent(slug)}/jobs`)
          expectStatus(reply, [200], 'GET /worlds/:slug/jobs')
          const job = reply.body.find((item) => item.jobId === queued.jobId)
          if (!job) throw new Error(`the job ${queued.jobId} is not in the Place's list`)
          if (job.status === 'completed') return { done: true, value: job }
          if (job.status === 'failed') throw new Error(`thing correspondence failed: ${job.error ?? 'no reason given'}`)
          return { done: false, detail: `status ${job.status}` }
        },
      })
      return { detail: `matched in ${settled.attempts} checks, ${settled.elapsedMs} ms: ${settled.value.result ?? 'no result text'}`, data: { attempts: settled.attempts, elapsedMs: settled.elapsedMs } }
    })

    const world = await step(log, 'world.read', async () => {
      const reply = await api.call('GET', `/worlds/${encodeURIComponent(slug)}`)
      expectStatus(reply, [200], 'GET /worlds/:slug')
      const scans = reply.body.scans ?? []
      for (const upload of uploads) {
        const row = scans.find((scan) => scan.filename === upload.filename)
        if (!row) throw new Error(`${upload.filename} is not in the Place's scans`)
        if (row.sessionId !== upload.sessionId) throw new Error(`${upload.filename} is linked to session ${row.sessionId}, not ${upload.sessionId}`)
        if (row.calibrationMethod !== 'two-point-ground' || row.calibrationStatus !== 'provisional') {
          throw new Error(`${upload.filename} reads as ${row.calibrationMethod}/${row.calibrationStatus}`)
        }
        if (Math.abs((row.calibrationSeparationM ?? NaN) - upload.separationM) > 1e-9) {
          throw new Error(`${upload.filename} has calibration separation ${row.calibrationSeparationM}, not ${upload.separationM}`)
        }
      }
      if (!Array.isArray(reply.body.things) || reply.body.things.length === 0) throw new Error('the Place has no Things after matching')
      const sized = uploads.reduce((sum, upload) => sum + upload.sidecar.detections.length, 0)
      const observations = reply.body.thingObservations ?? []
      return {
        value: reply.body,
        detail: `${scans.length} scans, ${reply.body.things.length} Things from ${observations.length} sightings of ${sized} detections`,
        data: { scans: scans.length, things: reply.body.things.length, observations: observations.length, detections: sized },
      }
    })

    await step(log, 'frames.read', async () => {
      const counts = []
      for (const upload of uploads) {
        const row = world.scans.find((scan) => scan.filename === upload.filename)
        const reply = await api.call('GET', `/worlds/${encodeURIComponent(slug)}/frames/${encodeURIComponent(row.scanId)}?limit=2000`)
        expectStatus(reply, [200], 'GET /worlds/:slug/frames/:scanId')
        counts.push(reply.body.count)
        if (reply.body.count !== options.keyframes) throw new Error(`${upload.scanId} shows ${reply.body.count} frames, not ${options.keyframes}`)
      }
      return { detail: `${counts.join(' and ')} frames shown, one scan each`, data: { frames: counts } }
    })

    await step(log, 'sessions.read', async () => {
      for (const upload of uploads) {
        const reply = await api.call('GET', `/sessions/${encodeURIComponent(upload.sessionId)}`)
        expectStatus(reply, contract.sessionRead.reply.status, 'GET /sessions/:id')
        expectContract(contractProblems(reply.body, contract.sessionRead.reply.fields, false), 'the session record')
        if (reply.body.keyframeIndices.length !== options.keyframes) throw new Error(`${upload.sessionId} holds ${reply.body.keyframeIndices.length} keyframes`)
      }
      return { detail: `${uploads.length} session records list ${options.keyframes} keyframes each`, data: {} }
    })

    await step(log, 'score.reconstruction', async () => {
      const serverScans = uploads.map((upload) => {
        const row = world.scans.find((scan) => scan.filename === upload.filename)
        return { serverScanId: row.scanId, sightings: sidecarSightings(upload.sidecar, truth.roomId, upload.scanId), row }
      })
      const harness = defaultOptions()
      const server = evaluate([truth], [serverReconstruction(world, truth.roomId)], harness).rooms[0]
      const client = evaluate([truth], serverScans.map((scan) => scan.sightings), harness).rooms[0]
      const ceiling = evaluate([truth], [thingCeiling(truth)], harness).rooms[0]
      const identity = identityFromServer({
        truth,
        scans: serverScans.map((scan) => ({ serverScanId: scan.serverScanId, sightings: scan.sightings })),
        observations: (world.thingObservations ?? []).map((observation) => ({ thingId: observation.thingId, scanId: observation.scanId, targetId: observation.targetId })),
        identityIou: harness.identityIou,
      })
      const pair = calibrationPair(truth)
      room.scores = { server: scoreRow(server), client: scoreRow(client), ceiling: scoreRow(ceiling) }
      room.identity = { server: identity, client: client.identity }
      room.calibration = {
        pair: { a: pair.a, b: pair.b, truthM: pair.distanceM },
        scans: serverScans.map((scan) => {
          const measured = uploads.find((upload) => upload.scanId === scan.sightings.scanId).separationM
          return {
            scanId: scan.sightings.scanId, sentM: measured, serverM: scan.row.calibrationSeparationM,
            errorPct: ((measured - pair.distanceM) / pair.distanceM) * 100,
          }
        }),
      }
      const s = room.scores
      const detail = `server F1@.25 ${pct(s.server.f1At25)} F1@.5 ${pct(s.server.f1At50)}; ceiling ${pct(s.ceiling.f1At25)} ${pct(s.ceiling.f1At50)}; client ${pct(s.client.f1At25)} ${pct(s.client.f1At50)}; identity P ${pct(identity.precision)} R ${pct(identity.recall)}`
      if (options.noise === 'none') {
        const same = (a, b) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-9
        const exact = same(s.server.f1At25, s.ceiling.f1At25) && same(s.server.f1At50, s.ceiling.f1At50)
        const pairsExact = identity.truePairs === 0 || (same(identity.precision, 1) && same(identity.recall, 1))
        if (!exact || !pairsExact) throw new Error(`control: the server does not reproduce the truth it was given (${detail})`)
      }
      return { detail, data: { server: s.server, ceiling: s.ceiling, client: s.client, identity } }
    })

    await step(log, 'edit.patch', async () => {
      const thing = world.things[0]
      const label = `${thing.canonicalLabel} (steel thread edit)`
      const reply = await api.call('POST', `/worlds/${encodeURIComponent(slug)}/patches`, { json: { targetId: thing.thingId, scope: 'thing', label } })
      expectStatus(reply, [200], 'POST /worlds/:slug/patches')
      if (reply.body.ok !== true || typeof reply.body.patch?.patchId !== 'string') throw new Error(`the patch was not stored: ${briefly(reply.body)}`)
      ctx.edit = { thingId: thing.thingId, label, patchId: reply.body.patch.patchId }
      return { detail: `renamed one Thing to "${label}" (patch ${reply.body.patch.patchId})`, data: { patchId: reply.body.patch.patchId, revision: reply.body.revision ?? null } }
    })

    await step(log, 'edit.persisted', async () => {
      const edit = ctx.edit
      const reread = await api.call('GET', `/worlds/${encodeURIComponent(slug)}`)
      expectStatus(reread, [200], 'GET /worlds/:slug')
      const patch = (reread.body.editPatches ?? []).find((item) => item.patchId === edit.patchId)
      if (!patch || patch.label !== edit.label || patch.scope !== 'thing' || patch.targetId !== edit.thingId) {
        throw new Error('the patch is not in the Place\'s log after a fresh read')
      }
      const inventory = await api.call('GET', `/worlds/${encodeURIComponent(slug)}/inventory`)
      expectStatus(inventory, [200], 'GET /worlds/:slug/inventory')
      const row = (inventory.body.rows ?? []).find((item) => item.thingId === edit.thingId)
      if (!row) throw new Error('the renamed Thing is not in the inventory')
      if (row.label !== edit.label || row.labelSource !== 'person') throw new Error(`the inventory shows "${row.label}" (${row.labelSource})`)
      return { detail: `patch in the log and "${row.label}" in the inventory after a fresh read`, data: { patchId: edit.patchId } }
    })
  } catch (error) {
    if (!(error instanceof RoomStop)) log.record('internal', false, error instanceof Error ? error.message : String(error))
  }
  room.steps = log.steps
  room.ok = log.steps.length > 0 && log.ok
  return room
}

async function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    if (!(error instanceof UsageError)) throw error
    process.stderr.write(`steel-thread: ${error.message}\n\n${USAGE}`)
    return 2
  }
  if (options.help) {
    process.stdout.write(USAGE)
    return 0
  }

  const startedAt = new Date().toISOString()
  const stamp = startedAt.replace(/\.\d+Z$/, 'Z').replace(/[-:]/g, '')
  const api = apiAt(options.server)
  const health = await api.call('GET', '/health')
  if (health.status !== 200) throw new Error(`${options.server}/health answered ${health.status}`)
  const signIn = await api.call('GET', '/authenticate/status')
  if (health.body?.mode !== 'mock' || signIn.status !== 200 || signIn.body?.enabled !== false) {
    throw new Error('Use a disposable Scan server with mock inference and no existing accounts')
  }
  const contract = {
    sessionCreate: readContract('session-create.json'),
    keyframeUpload: readContract('keyframe-upload.json'),
    keyframeMeta: readContract('keyframe-meta.json'),
    scanUpload: readContract('scan-upload.json'),
    sidecar: readContract('scan-sidecar.json'),
    finalize: readContract('session-finalize.json'),
    sessionRead: readContract('session-read.json'),
  }
  const rooms = []
  for (const seed of options.seeds) {
    const run = generateSynthetic({ seed, noise: NOISE_PRESETS[options.noise], scans: 2 })
    for (const truth of run.truths) {
      if (!options.rooms.includes(truth.roomId)) continue
      const sets = run.sets.filter((set) => set.roomId === truth.roomId)
      const log = new StepLog()
      rooms.push(await runRoom({ api, contract, options, seed, truth, sets, stamp, log }))
      process.stdout.write(`${rooms.at(-1).ok ? 'pass' : 'FAIL'}  seed ${seed}  ${truth.roomId}\n`)
    }
  }

  const report = buildRunReport({
    startedAt,
    finishedAt: new Date().toISOString(),
    server: { url: options.server, health: health.body, signIn: signIn.body },
    options: { seeds: options.seeds, noise: options.noise, keyframes: options.keyframes, rooms: options.rooms, timeoutMs: options.timeoutMs, intervalMs: options.intervalMs, harness: 'scripts/lib/eval-rooms' },
    contract: { version: 1, source: 'tests/fixtures/scan-contract', checked: ['request fields (closed)', 'reply fields and statuses (open)'] },
    rooms,
  })
  const out = options.out ? resolve(process.cwd(), options.out) : join(ROOT, 'test-data', 'steel-thread', `report-${stamp}.json`)
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`)
  process.stdout.write(`\n${summaryLines(report).join('\n')}\n\nReport written to ${out}\n`)
  return report.ok ? 0 : 1
}

process.exitCode = await main()
