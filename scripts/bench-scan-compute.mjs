/**
 * Benchmark the production Scan job pump, pose solver and Gaussian trainer on a
 * freshly rendered 16-view room. There is no capture directory or image input.
 *
 *   BENCH_MODES=local BENCH_STAGES=colmap BENCH_TRIALS=1 node scripts/bench-scan-compute.mjs
 *   SCAN_COMPUTE_DIR=/private/pool node scripts/bench-scan-compute.mjs
 *
 * Defaults: BENCH_MODES=local,remote BENCH_STAGES=colmap,brush BENCH_TRIALS=4
 * BENCH_SLOTS=4 BENCH_IMAGE_SIZE=1600 BENCH_ITERS=200 BENCH_SH_DEGREE=1
 * BENCH_RES=640 BENCH_MAX_SPLATS=100000 BENCH_KEEP=0 BENCH_TMP=<system tmp>
 * Install the selected tools locally (COLMAP_BIN, BRUSH_BIN or PATH) even for
 * remote runs. The normal Scan drivers check them before attempting delegation.
 *
 * Stdout is JSONL. The final line locates the private results.json. Local jobs
 * run serially. Pooled trials include transfer, queueing and artifact validation.
 * A failed job or local fallback fails the benchmark and suppresses its speedup.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { channel } from 'node:diagnostics_channel'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { runColmapPoses } from '../server/colmap/colmap_poses.ts'
import { runSplatTrain } from '../server/splat/splat_train.ts'
import { WorldJobPump } from '../server/world/world_job_pump.ts'
import { lookAtGl, writeToySession } from '../tests/unit/server/toy_sfm_scene.ts'

process.umask(0o077)
const { env } = process
const pool = env.SCAN_COMPUTE_DIR

function integer(name, fallback, min, max) {
  const value = Number(env['BENCH_' + name] ?? fallback)
  if (!Number.isSafeInteger(value) || value < min || value > max) throw Error('Invalid BENCH_' + name)
  return value
}

function list(name, choices) {
  const values = new Set((env['BENCH_' + name] ?? choices.join(',')).split(',').map(s => s.trim()))
  if ([...values].some(v => !choices.includes(v))) throw Error('Invalid BENCH_' + name)
  return [...values]
}

const settings = {
  trials: integer('TRIALS', 4, 1, 32),
  slots: integer('SLOTS', 4, 1, 4),
  trainIters: integer('ITERS', 200, 1, 100000),
  maxResolution: integer('RES', 640, 64, 4096),
  maxSplats: integer('MAX_SPLATS', 100000, 1, 5000000),
  shDegree: integer('SH_DEGREE', 1, 0, 4),
  maxImageSize: integer('IMAGE_SIZE', 1600, 128, 8192),
  keep: integer('KEEP', 0, 0, 1) === 1,
  stages: list('STAGES', ['colmap', 'brush']),
  modes: list('MODES', ['local', 'remote']),
}
if (process.argv.length > 2) throw Error('This benchmark only renders synthetic inputs. Configure it with BENCH_* variables.')
if (settings.modes.includes('remote') && !pool) throw Error('Set SCAN_COMPUTE_DIR or select BENCH_MODES=local')
// COLMAP's environment override takes precedence over its driver option.
env.COLMAP_MAX_IMAGE_SIZE = String(settings.maxImageSize)

const out = await mkdtemp(join(resolve(env.BENCH_TMP || tmpdir()), 'scan-bench-'))
const path = join(out, 'results.json')
const report = { started: new Date().toISOString(), out, settings, batches: [], comparisons: {} }
const emit = value => process.stdout.write(JSON.stringify(value) + '\n')
const save = () => writeFile(path, JSON.stringify(report, null, 2) + '\n')
const round = value => Math.round(value * 1000) / 1000
const short = value => String(value ?? 'unknown error').replaceAll(out, '<scratch>').replace(/\s+/g, ' ').slice(0, 280)

async function fixture() {
  const views = Array.from({ length: 16 }, (_, i) => {
    const t = 2 * Math.PI * i / 16
    const position = [2.92 + 1.38 * Math.cos(t), 1.29 + 0.26 * Math.sin(t), 2.97 + 0.45 * Math.sin(t) + 0.12 * Math.sin(2 * t)]
    const target = [3.21 + 0.23 * Math.cos(t), 0.89 + 0.07 * Math.cos(2 * t), 0.68]
    return { position, rotation: lookAtGl(position, target) }
  })
  const spec = {
    sessionId: 'sess-farm-posed', width: 640, height: 480, focalPx: 490, unit: 1,
    yawDeg: 0, origin: [0, 0, 0], views, positionNoise: 0, seed: 104,
  }
  const { sessionDir, files } = await writeToySession(out, spec, { reportFocal: true })
  const posed = await readFile(join(sessionDir, 'keyframes.jsonl'))
  const records = posed.toString().trim().split('\n').map(line => JSON.parse(line))
  if (files.length !== views.length || records.length !== views.length) throw Error('Incomplete synthetic fixture')
  // The solver must infer poses from pixels. Brush uses the same images with exact poses.
  const raw = Buffer.from(records.map(({ pose, epoch, ...rest }) => JSON.stringify(rest)).join('\n') + '\n')
  const images = await Promise.all(files.map(async name => [name, await readFile(join(sessionDir, name))]))
  const data = {
    colmap: new Map([['keyframes.jsonl', raw], ...images]),
    brush: new Map([['keyframes.jsonl', posed], ...images]),
  }
  // Hash metadata then each JPEG in capture order. JPEG encoders can differ across platforms.
  const sha256 = {}
  for (const [stage, inputs] of Object.entries(data)) {
    const hash = createHash('sha256')
    for (const bytes of inputs.values()) hash.update(bytes)
    sha256[stage] = hash.digest('hex')
  }
  report.fixture = { frames: views.length, width: spec.width, height: spec.height, seed: spec.seed, sha256 }
  if (!settings.keep) await rm(sessionDir, { recursive: true })
  return data
}

// Attribute pool logs to their own concurrent trial. A 'served by' line only
// proves transfer. The driver may reject that artifact and compute locally.
// Watch actual compute commands too, ignoring availability and help probes.
const context = new AsyncLocalStorage()
const children = channel('child_process')
function observeChild({ process: child }) {
  const row = context.getStore()
  if (!row) return
  child.once('spawn', () => {
    if (child.spawnargs.includes('--database_path') || child.spawnargs.includes('--total-train-iters')) {
      row.localCompute = true
    }
  })
}
const original = { log: console.log, warn: console.warn }
for (const key of Object.keys(original)) {
  console[key] = (...args) => {
    const row = context.getStore()
    const line = args.join(' ')
    const match = /^\[compute\] (colmap|brush) served by ([\w.-]+) in (\d+) ms$/.exec(line)
    if (row && match && match[1] === row.stage) {
      row.worker = match[2]
      row.workerMs = Number(match[3])
    }
    if (row && key === 'warn' && line.startsWith('[compute]')) row.workerWarnings.push(short(line))
    process.stderr.write(line + '\n')
  }
}

async function trial(row, sessionDir, signal) {
  const colmap = row.stage === 'colmap'
  const output = join(sessionDir, colmap ? 'farm.glb' : 'farm.splat.ply')
  const start = performance.now()
  try {
    const run = colmap
      ? await runColmapPoses({
          sessionDir, glbOutPath: output, signal, maxImageSize: settings.maxImageSize,
          featureType: 'SIFT', matcherType: 'SIFT',
        })
      : await runSplatTrain({
          sessionDir, outputPlyPath: output, signal, autoSolvePoses: false,
          trainIters: settings.trainIters, shDegree: settings.shDegree,
          maxResolution: settings.maxResolution, maxSplats: settings.maxSplats,
        })
    row.status = run.status
    row.quality = { status: run.quality?.status, degenerate: run.quality?.degenerate, reasons: run.quality?.reasons }
    if (colmap) Object.assign(row, { registered: run.registeredImages, points: run.pointCount, glbPoints: run.glbPointCount })
    else row.gaussians = run.gaussianCount
    if (run.status !== 'ok') throw Error(run.manifest.error || run.manifest.skippedReason || run.status)
    row.bytes = (await stat(output)).size
    const complete = colmap
      ? row.registered === report.fixture.frames && row.points > 0 && row.points === row.glbPoints
      : row.gaussians > 0
    if (!row.bytes || !complete) throw Error(run.glbError || 'Incomplete artifact')
    if (!run.quality || run.quality.degenerate) throw Error(run.manifest.qualityError || 'Missing or degenerate quality verdict')
  } catch (error) {
    row.status ??= 'error'
    row.error = short(error.message)
  }
  row.ms = Math.round(performance.now() - start)
  if (row.mode === 'remote') {
    row.route = row.localCompute ? 'local-fallback' : row.worker ? 'remote' : 'unconfirmed'
    if (row.route !== 'remote') row.error ??= 'Remote trial failed route check: ' + row.route
  } else {
    row.route = 'local'
    if (row.worker || !row.localCompute) row.error ??= 'No confirmed local computation'
  }
  row.ok = row.status === 'ok' && !row.error
  emit(row)
}

async function batch(stage, mode, data) {
  if (mode === 'remote') env.SCAN_COMPUTE_DIR = pool
  else delete env.SCAN_COMPUTE_DIR
  const slots = mode === 'local' ? 1 : settings.slots
  const jobs = new Map()
  try {
    for (let i = 1; i <= settings.trials; i++) {
      const id = [stage, mode, i].join('-')
      const sessionId = 'sess-' + id
      const sessionDir = join(out, sessionId)
      await mkdir(sessionDir)
      jobs.set(id, { sessionDir, sessionId, row: { stage, mode, i, localCompute: false, workerWarnings: [] } })
      for (const [name, bytes] of data) await writeFile(join(sessionDir, name), bytes)
    }
    let remaining = jobs.size
    const done = Promise.withResolvers()
    const pump = new WorldJobPump(async (_, id, signal) => {
      const { row, sessionDir } = jobs.get(id)
      await context.run(row, () => trial(row, sessionDir, signal))
    }, {
      maxConcurrent: slots,
      parallelJob: (_, id) => ({
        type: stage === 'colmap' ? 'colmap-poses' : 'splat-train',
        scanId: 'scan-' + id, sessionId: jobs.get(id).sessionId, filename: id + '.glb',
      }),
      afterDispatch: () => { if (--remaining === 0) done.resolve() },
    })
    const start = performance.now()
    for (const id of jobs.keys()) pump.enqueue('world-' + id, id)
    await done.promise
    const wallMs = Math.round(performance.now() - start)
    const rows = [...jobs.values()].map(j => j.row)
    const passed = rows.filter(r => r.ok).length
    const times = rows.map(r => r.ms).filter(Number.isFinite).sort((a, b) => a - b)
    const errors = rows.filter(r => !r.ok).map(r => ({ i: r.i, error: r.error ?? 'no result' }))
    const summary = {
      stage, mode, slots, wallMs, passed, served: rows.filter(r => r.route === 'remote').length,
      workers: [...new Set(rows.filter(r => r.route === 'remote').map(r => r.worker))],
      localFallbacks: rows.filter(r => r.route === 'local-fallback').length,
      throughputPerMinute: round(60000 * passed / Math.max(wallMs, 1)),
      meanMs: times.length ? Math.round(times.reduce((a, b) => a + b, 0) / times.length) : null,
      p95Ms: times[Math.ceil(0.95 * times.length) - 1] ?? null,
      counts: rows.map(r => r.points ?? r.gaussians ?? 0), errors,
    }
    emit({ summary })
    report.batches.push({ ...summary, rows })
    await save()
    if (errors.length || (mode === 'remote' && summary.served !== settings.trials)) process.exitCode = 1
    return summary
  } finally {
    if (!settings.keep) for (const job of jobs.values()) await rm(job.sessionDir, { recursive: true, force: true })
  }
}

children.subscribe(observeChild)
try {
  const data = await fixture()
  emit({ settings, out, fixture: report.fixture })
  for (const stage of settings.stages) {
    const batches = {}
    for (const mode of settings.modes) batches[mode] = await batch(stage, mode, data[stage])
    const { local, remote } = batches
    if (local && remote) {
      const complete = [local.passed, remote.passed, remote.served].every(n => n === settings.trials)
      report.comparisons[stage] = {
        speedup: complete ? round(local.wallMs / remote.wallMs) : null,
        localMs: local.wallMs, pooledMs: remote.wallMs, remoteServed: remote.served,
        localFallbacks: remote.localFallbacks,
      }
    }
  }
  report.finished = new Date().toISOString()
  emit({ comparisons: report.comparisons, report: path })
} finally {
  children.unsubscribe(observeChild)
  Object.assign(console, original)
  if (pool) env.SCAN_COMPUTE_DIR = pool
  else delete env.SCAN_COMPUTE_DIR
  await save()
}
