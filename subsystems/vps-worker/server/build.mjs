/**
 * One map build, and the files it leaves (wave 22 ticket 0001; ADR 0018 decision 7): Scan's own keyframes and sparse
 * model in, HLOC's map out, in the layout MapLocalizer loads.
 *
 * One revision's folder, under MAPS_DIR:
 *
 *   <rev>/status.json                                   how the build ended. MapLocalizer indexes a folder only with it
 *   <rev>/input/prior/{cameras,images,points3D}.bin     the uploaded prior: Scan's sparse model
 *   <rev>/input/images/<session>/kf-NNNNN.jpg           the uploaded keyframes, named as the prior's images.bin names them
 *   <rev>/input/{cameras,images,points3D}.txt           the prior as text: the model hloc_build_map.py's from_poses branch reads
 *   <rev>/hlocMaps/<rev>/config.yaml                    hloc_generate_config.py's
 *   <rev>/hlocMaps/<rev>/transform.json                 no anchor (latitude, longitude and height null), identity matrix
 *   <rev>/hlocMaps/<rev>/build.json                     what was built, with what (WorkerBuildRecord)
 *   <rev>/hlocMaps/<rev>/hloc_reconstruction/           the model and both feature files, among HLOC's working files
 *
 * The stages. Each child gets an argument array and `shell: false`, never `exec` (ADR 0018 fact 6: MapBuilder hands an
 * uploaded file name to `bash -c`):
 *
 *   prior                 py/prior_to_text.py, then hloc_generate_config.py with its four paths, the one profile and
 *                         `--build_mode triangulate` (the triangulate-from-prior patch)
 *   features … retrieval  hloc_build_map.py; the stage is read from what it and HLOC print
 *   publish               py/conf_report.py (HLOC's own confs), transform.json, build.json
 *
 * Not run: stray_zip_extract.py, stray_to_colmap.py, colmap_model_filter_images.py and hloc_metric_alignment.py, which
 * assume a metric StrayScanner capture.
 *
 * However a build ends, the folder then keeps only what MapLocalizer loads: status.json and, after a success, the eight
 * MapFileName files. Keyframes, the prior, matches.h5, pair lists and COLMAP's database go. After an error, a skip or a
 * stop, status.json alone stays, so MapLocalizer finds no half-built map.
 *
 * Node's built-ins only, as the rest of this subsystem.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, readFileSync } from 'node:fs'
import { access, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

/** The pin, written once in pin.json: the upstream commits, the patches with their upstream files, the profile, the licence. */
export const PIN = JSON.parse(readFileSync(new URL('../pin.json', import.meta.url), 'utf8'))

/** The one build profile (the licence fence, ADR 0018 decision 8). Any other features, matcher or retrieval is refused. */
export const PROFILE = Object.freeze({ ...PIN.profiles[0] })

/** hloc_generate_config.py's build mode with the triangulate-from-prior patch: the map keeps the prior's cameras and poses. */
export const BUILD_MODE = 'triangulate'

/** A map id: no dot, since MapLocalizer names a map by its folder's `Path.stem`, which stops at one. */
export const MAP_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/
export const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
export const KEYFRAME_RE = /^kf-\d+\.jpg$/
export const SHA256_RE = /^[0-9a-f]{64}$/

/** The prior's three files, as Scan uploads them and the build request lists them. */
export const MODEL_FILES = Object.freeze(['cameras.bin', 'images.bin', 'points3D.bin'])

/** What a built map is, file by file: the only names `/files` lists and serves (`MapFileName`). */
export const MAP_FILE_NAMES = Object.freeze([
  'config.yaml', 'transform.json', 'build.json',
  'cameras.bin', 'images.bin', 'points3D.bin', 'features.h5', 'global_features.h5',
])

/** `MapStatus.stage`, in the order a build passes them. */
export const STAGES = Object.freeze(['prior', 'features', 'pairs', 'matches', 'model', 'retrieval', 'publish'])

/** No geodetic anchor, and the identity: the server fits the map to its Place itself (0003) and never reads a GeoPose. */
export const NO_ANCHOR_TRANSFORM = Object.freeze({
  latitude: null,
  longitude: null,
  height: null,
  matrix: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]],
})

export const TOOLS_REMEDIATION =
  'Run `node scripts/prepare.mjs` in subsystems/vps-worker to clone and patch the pinned OpenVPS and HLOC, then build the ' +
  'image (subsystems/vps-worker/README.md). Outside the image, set OPENVPS_DIR and HLOC_DIR to those clones.'

export const PYTHON_REMEDIATION =
  'Set PYTHON to the interpreter HLOC is installed in. In the image, python3 is the one on PATH.'

/** The most of a child's output kept for its error. */
const TAIL_BYTES = 32 * 1024
/** How long a stopped child gets between SIGTERM and SIGKILL. */
const KILL_GRACE_MS = 10_000

// ── Layout ──────────────────────────────────────────────────────────────────

/** Where one revision's files live under `mapsDir`. `rev` must already have passed MAP_ID_RE. */
export function mapLayout(mapsDir, rev) {
  const root = path.join(mapsDir, rev)
  const input = path.join(root, 'input')
  const map = path.join(root, 'hlocMaps', rev)
  const reconstruction = path.join(map, 'hloc_reconstruction')
  return {
    root,
    status: path.join(root, 'status.json'),
    input,
    prior: path.join(input, 'prior'),
    images: path.join(input, 'images'),
    hlocMaps: path.join(root, 'hlocMaps'),
    map,
    config: path.join(map, 'config.yaml'),
    transform: path.join(map, 'transform.json'),
    build: path.join(map, 'build.json'),
    reconstruction,
  }
}

/** The path of one MapFileName in a built map. */
export function mapFilePath(layout, name) {
  return ['config.yaml', 'transform.json', 'build.json'].includes(name)
    ? path.join(layout.map, name)
    : path.join(layout.reconstruction, name)
}

// ── Errors without paths ────────────────────────────────────────────────────

/**
 * `text` with every path and every frame name removed: the rules of `scrubPaths` in server/register/sfm_workspace.ts,
 * copied because the image carries only this subsystem. tests/unit/server/vps_worker.test.ts holds the two equal.
 *
 * The folders a run was given (`roots`) are removed whole, spaces and all; then a quoted string that holds a path separator;
 * then what is left by shape: absolute paths (POSIX and Windows), `file://` addresses, `~/`, `./` and `../` ones, and
 * `<folder>/kf-NNNNN.jpg` image names.
 */
export function scrubPaths(text, roots = []) {
  let out = String(text)
  // A root that is not a path (a bare `python3`, a command looked up on PATH) is not removed from a sentence that uses the word.
  const known = [...new Set(roots)].filter((root) => typeof root === 'string' && root.length >= 3 && /[\\/]/.test(root))
  for (const root of known.sort((a, b) => b.length - a.length)) {
    for (const form of [`file://${root}`, root, root.replaceAll('/', '\\')]) out = out.split(form).join('<path>')
  }
  return out
    // What is under a known folder is part of the one path.
    .replace(UNDER_A_PATH, '<path>')
    .replace(/(['"])([^'"\n]*[\\/][^'"\n]*)\1/g, '$1<path>$1')
    .replace(PATH_PATTERN, '$1<path>')
    .replace(/\b[\w.-]+\/kf-\d+\.jpg\b/g, '<path>')
    .replace(/\bkf-\d+\.jpg\b/g, '<path>')
    .replace(UNDER_A_PATH, '<path>')
}

/** A removed path followed by the names under it: what is left of a path that was cut in pieces. */
const UNDER_A_PATH = /<path>(?:[\\/][^\s'",;)]*)+/g

/** Where a path can start, the folders under it (which can hold spaces), and its last name (which cannot). */
const PATH_START = String.raw`(?:file:\/\/\/?|[A-Za-z]:[\\/]|~[\\/]|\.{1,2}[\\/]|\/)`
const PATH_FOLDER = String.raw`[^\\/'",;)\n]+[\\/]`
const PATH_LAST = String.raw`(?:[^\s\\/'",;)]*[^\s\\/'",;):.])?`
const PATH_PATTERN = new RegExp(String.raw`(^|[\s'"(=:])${PATH_START}(?:${PATH_FOLDER})*${PATH_LAST}`, 'g')

// ── The request ─────────────────────────────────────────────────────────────

/**
 * A BuildRequest, checked: `{ request }`, or `{ error }` naming the field. The profile is the licence fence's one, so
 * `superglue` (upstream's default matcher, whose weights are licensed for research only) is refused by name.
 */
export function validateBuildRequest(body) {
  if (!isObject(body)) return { error: 'A build request is a JSON object: images, model, features, matcher, retrieval and pairs.' }
  for (const field of ['features', 'matcher', 'retrieval', 'pairs']) {
    if (body[field] !== PROFILE[field]) return { error: profileRefusal(field, body[field]) }
  }

  if (!Array.isArray(body.images) || body.images.length === 0) return { error: 'images: list the keyframes, at least one.' }
  const images = []
  const names = new Set()
  for (const [i, entry] of body.images.entries()) {
    if (!isObject(entry) || typeof entry.name !== 'string') return { error: `images[${i}]: each entry is { name, sha256 }.` }
    const parts = entry.name.split('/')
    if (parts.length !== 2 || !SESSION_ID_RE.test(parts[0]) || !KEYFRAME_RE.test(parts[1])) {
      return { error: `images[${i}]: a name is a session id, a slash and a keyframe file name, as the prior's images.bin names it.` }
    }
    const sha256 = digestOf(entry.sha256)
    if (!sha256) return { error: `images[${i}]: sha256 is 64 hexadecimal digits.` }
    if (names.has(entry.name)) return { error: `images[${i}]: this keyframe is listed twice.` }
    names.add(entry.name)
    images.push({ name: entry.name, sha256 })
  }

  const modelError = 'model: list cameras.bin, images.bin and points3D.bin, each once.'
  if (!Array.isArray(body.model)) return { error: modelError }
  const model = []
  for (const [i, entry] of body.model.entries()) {
    if (!isObject(entry) || !MODEL_FILES.includes(entry.name)) return { error: `model[${i}]: a name is cameras.bin, images.bin or points3D.bin.` }
    const sha256 = digestOf(entry.sha256)
    if (!sha256) return { error: `model[${i}]: sha256 is 64 hexadecimal digits.` }
    if (model.some((m) => m.name === entry.name)) return { error: modelError }
    model.push({ name: entry.name, sha256 })
  }
  if (model.length !== MODEL_FILES.length) return { error: modelError }

  return {
    request: {
      images,
      model,
      features: PROFILE.features,
      matcher: PROFILE.matcher,
      retrieval: PROFILE.retrieval,
      pairs: PROFILE.pairs,
    },
  }
}

function profileRefusal(field, value) {
  const want = PROFILE[field]
  if (field === 'matcher' && typeof value === 'string' && /superglue/i.test(value)) {
    return `matcher: superglue is refused, since its weights are licensed for research only. This worker builds ${want} (ADR 0018 decision 8).`
  }
  return `${field}: this worker builds ${want} only (the licence fence, ADR 0018 decision 8).`
}

/**
 * Checks every input the request lists against its bytes, then removes what it does not list (partial uploads, keyframes of
 * an earlier attempt), so the build is the request and nothing else. Returns null, or why the build cannot start.
 */
export async function checkInputs(layout, request) {
  const listed = [
    ...request.model.map((m) => ({ file: path.join(layout.prior, m.name), sha256: m.sha256 })),
    ...request.images.map((img) => ({ file: path.join(layout.images, ...img.name.split('/')), sha256: img.sha256 })),
  ]
  let missing = 0
  let mismatched = 0
  for (const { file, sha256 } of listed) {
    const actual = await sha256OfFile(file)
    if (actual === null) missing += 1
    else if (actual !== sha256) mismatched += 1
  }
  if (missing > 0) return `${missing} of the ${listed.length} files the request lists ${missing === 1 ? 'was' : 'were'} not uploaded.`
  if (mismatched > 0) return `${mismatched} of the ${listed.length} files the request lists ${mismatched === 1 ? 'does' : 'do'} not match ${mismatched === 1 ? 'its' : 'their'} sha256.`

  await keepOnly(layout.prior, MODEL_FILES)
  const bySession = new Map()
  for (const { name } of request.images) {
    const [session, file] = name.split('/')
    if (!bySession.has(session)) bySession.set(session, [])
    bySession.get(session).push(file)
  }
  await keepOnly(layout.images, [...bySession.keys()])
  for (const [session, files] of bySession) await keepOnly(path.join(layout.images, session), files)
  return null
}

// ── The commands ────────────────────────────────────────────────────────────

/**
 * Every child of one build, as argument arrays. Pure, so a test reads exactly what runs. Python gets `-u` (its prints are
 * how the stage is followed) and `-B` (nothing written beside the pinned scripts).
 */
export function buildCommands({ rev, mapsDir, python, openvpsDir, hlocDir, pyDir, env = process.env }) {
  const layout = mapLayout(mapsDir, rev)
  const scripts = path.join(openvpsDir, 'mapbuilder', 'scripts_mapping')
  const py = (script, args) => ({ bin: python, args: ['-u', '-B', script, ...args], cwd: layout.root, env })
  return {
    prior: py(path.join(pyDir, 'prior_to_text.py'), [
      '--input_dir', layout.prior,
      '--output_dir', layout.input,
      '--image_dir', layout.images,
    ]),
    config: py(path.join(scripts, 'hloc_generate_config.py'), [
      '--hloc_dir', hlocDir,
      '--input_model_dir', layout.input,
      '--output_dir', layout.reconstruction,
      '--output_config_file', layout.config,
      '--feature_conf', PROFILE.features,
      '--matcher_conf', PROFILE.matcher,
      '--retrieval_conf', PROFILE.retrieval,
      '--pairs_strategy', PROFILE.pairs,
      '--build_mode', BUILD_MODE,
    ]),
    build: py(path.join(scripts, 'hloc_build_map.py'), ['--config_file', layout.config]),
    confs: py(path.join(pyDir, 'conf_report.py'), [
      '--feature_conf', PROFILE.features,
      '--retrieval_conf', PROFILE.retrieval,
    ]),
  }
}

/**
 * What hloc_build_map.py and HLOC print, and the stage each line starts: upstream's prints, the patched script's
 * ("Triangulation against the prior model...", "Extracting global features with retrieval configuration netvlad", which
 * the retrieval-consistent patch runs after the model) and HLOC's log lines at the pin. A stage is entered once, so the
 * "Extracting local features" line of the global pass does not go back to `features`.
 */
const STAGE_MARKERS = [
  ['retrieval', /global-feats|global features|global_features|retrieval conf/i],
  ['matches', /Matching local features/i],
  ['pairs', /Searching image pairs|Pairs from poses|pairwise distances/i],
  ['model', /Reconstruction\.\.\.|Triangulation|3D reconstruction|Importing features into the database/i],
  ['features', /mapping images|Extracting local features/i],
]

/** The HLOC stages, between `prior` and `publish`. */
const HLOC_STAGES = ['features', 'pairs', 'matches', 'model', 'retrieval']

/** Follows one hloc_build_map.py run line by line, and calls `onStage(stage, fraction)` as each stage starts. */
export function stageTracker(onStage) {
  const entered = new Set(['features'])
  return (line) => {
    for (const [stage, pattern] of STAGE_MARKERS) {
      if (!pattern.test(line)) continue
      if (!entered.has(stage)) {
        entered.add(stage)
        onStage(stage, 0.1 + 0.8 * ((entered.size - 1) / HLOC_STAGES.length))
      }
      return
    }
  }
}

/**
 * Runs one child to its end. Never rejects: `{ code, signal, tail, stdout?, spawnError? }`. The signal stops it, SIGTERM
 * then SIGKILL after `killGraceMs`. `tail` is the last of its output, for an error; `stdout` is kept only when asked.
 */
export function runCommand(spawnFn, command, { signal, onLine, captureStdout = false, killGraceMs = KILL_GRACE_MS } = {}) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawnFn(command.bin, command.args, {
        cwd: command.cwd,
        env: command.env,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      resolve({ code: null, signal: null, tail: '', spawnError: error })
      return
    }
    let tail = ''
    let stdout = ''
    let pending = ''
    let settled = false
    let killTimer = null
    const take = (chunk, isStdout) => {
      const text = String(chunk)
      tail = (tail + text).slice(-TAIL_BYTES)
      if (captureStdout && isStdout && stdout.length < 1024 * 1024) stdout += text
      if (!onLine) return
      pending += text
      const lines = pending.split(/\r\n|\r|\n/)
      pending = lines.pop() ?? ''
      for (const line of lines) onLine(line)
    }
    child.stdout?.on('data', (chunk) => take(chunk, true))
    child.stderr?.on('data', (chunk) => take(chunk, false))
    const stop = () => {
      try { child.kill('SIGTERM') } catch { /* already gone */ }
      killTimer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch { /* already gone */ }
      }, killGraceMs)
      killTimer.unref?.()
    }
    const finish = (result) => {
      if (settled) return
      settled = true
      if (killTimer) clearTimeout(killTimer)
      signal?.removeEventListener('abort', stop)
      if (pending && onLine) onLine(pending)
      resolve({ ...result, tail, ...(captureStdout ? { stdout } : {}) })
    }
    child.on('error', (error) => finish({ code: null, signal: null, spawnError: error }))
    child.on('close', (code, closedBy) => finish({ code, signal: closedBy ?? null }))
    if (signal?.aborted) stop()
    else signal?.addEventListener('abort', stop, { once: true })
  })
}

// ── One build ───────────────────────────────────────────────────────────────

/**
 * Builds one map from the inputs already under `<mapsDir>/<rev>/input/`. Never rejects. Resolves the build's end as
 * MapStatus fields (`status`, `progress`, `stage: null`, and `error` and `remediation` when it did not succeed), plus `files`
 * (MapFiles' list) and `record` (build.json's WorkerBuildRecord) on success. status.json says the same on disk.
 *
 * `checkTools` (off in stub mode) skips the build, with the fix, when the pinned scripts or HLOC are missing; a Python that
 * cannot be started is a skip too. A child that fails is an error carrying the end of its output, every path and frame
 * name removed. `signal` stops the build: its child is stopped and the build ends as an error.
 */
export async function runBuild(ctx) {
  const {
    rev,
    mapsDir,
    request,
    python,
    openvpsDir,
    hlocDir,
    pyDir,
    env = process.env,
    spawnFn = nodeSpawn,
    signal,
    onProgress = () => {},
    checkTools = true,
    upstream = { openvps: PIN.upstream.openvps, hloc: PIN.upstream.hloc, patches: PIN.patches.map((p) => p.id) },
    now = Date.now,
    killGraceMs = KILL_GRACE_MS,
  } = ctx
  const layout = mapLayout(mapsDir, rev)
  const startedAt = now()
  const scrub = (text) => scrubPaths(text, [layout.root, mapsDir, openvpsDir, hlocDir, pyDir])
  const commands = buildCommands({ rev, mapsDir, python, openvpsDir, hlocDir, pyDir, env })
  let progress = 0
  const report = (fraction, stage) => {
    progress = Math.max(progress, fraction)
    onProgress(progress, stage)
  }
  const stopped = () => ({ status: 'error', error: 'The build was stopped.' })

  /** Runs one child; null when it succeeded, else how the build ends. */
  const step = async (command, what, options = {}) => {
    if (signal?.aborted) return { outcome: stopped() }
    const result = await runCommand(spawnFn, command, { signal, killGraceMs, ...options })
    if (signal?.aborted) return { outcome: stopped() }
    if (result.spawnError) {
      return result.spawnError.code === 'ENOENT'
        ? { outcome: { status: 'skipped', error: `${what}: the Python interpreter could not be started.`, remediation: PYTHON_REMEDIATION } }
        : { outcome: { status: 'error', error: scrub(`${what}: ${messageOf(result.spawnError)}`) } }
    }
    if (result.code !== 0) {
      const ended = result.code === null ? `ended by ${result.signal ?? 'a signal'}` : `exit ${result.code}`
      return { outcome: { status: 'error', error: scrub(`${what} failed (${ended})${lastLines(result.tail)}`) } }
    }
    return { result }
  }

  const stages = async () => {
    await rm(layout.status, { force: true })
    await rm(layout.hlocMaps, { recursive: true, force: true })
    if (checkTools) {
      const missing = await missingTool({ openvpsDir, hlocDir, pyDir })
      if (missing) return { status: 'skipped', error: `${missing} is not here.`, remediation: TOOLS_REMEDIATION }
    }

    report(0.02, 'prior')
    let ran = await step(commands.prior, 'Reading the prior')
    if (ran.outcome) return ran.outcome
    ran = await step(commands.config, 'Writing the HLOC config')
    if (ran.outcome) return ran.outcome

    report(0.1, 'features')
    ran = await step(commands.build, 'The HLOC build', { onLine: stageTracker((stage, fraction) => report(fraction, stage)) })
    if (ran.outcome) return ran.outcome
    const missing = []
    for (const name of MAP_FILE_NAMES.filter((n) => n !== 'transform.json' && n !== 'build.json')) {
      if (!(await isFile(mapFilePath(layout, name)))) missing.push(name)
    }
    if (missing.length > 0) return { status: 'error', error: `The HLOC build ended without writing ${missing.join(', ')}.` }

    report(0.95, 'publish')
    ran = await step(commands.confs, "Reading HLOC's confs", { captureStdout: true })
    if (ran.outcome) return ran.outcome
    const confs = parseConfReport(ran.result.stdout ?? '')
    if (!confs) return { status: 'error', error: "conf_report.py printed no { features, retrieval } object." }

    await writeJson(layout.transform, NO_ANCHOR_TRANSFORM)
    const record = {
      upstream: { openvps: upstream.openvps, hloc: upstream.hloc },
      patches: [...upstream.patches],
      features: PROFILE.features,
      matcher: PROFILE.matcher,
      retrieval: PROFILE.retrieval,
      pairs: PROFILE.pairs,
      elapsedMs: Math.max(0, now() - startedAt),
      preprocessing: { features: confs.features, retrieval: confs.retrieval },
      counts: {
        images: request.images.length,
        registered: await headerCount(mapFilePath(layout, 'images.bin')),
        points3D: await headerCount(mapFilePath(layout, 'points3D.bin')),
      },
    }
    await writeJson(layout.build, record)
    return { status: 'ok', record }
  }

  let outcome
  try {
    outcome = await stages()
  } catch (error) {
    outcome = { status: 'error', error: scrub(messageOf(error)) }
  }

  let files
  try {
    await pruneMapFolder(layout, { keepMap: outcome.status === 'ok' })
    if (outcome.status === 'ok') files = await listMapFiles(layout)
  } catch (error) {
    outcome = { status: 'error', error: scrub(`The finished map could not be kept: ${messageOf(error)}`) }
    files = undefined
    await pruneMapFolder(layout, { keepMap: false }).catch(() => {})
  }

  const ended = {
    status: outcome.status,
    progress: outcome.status === 'ok' ? 1 : progress,
    stage: null,
    ...(outcome.error ? { error: outcome.error } : {}),
    ...(outcome.remediation ? { remediation: outcome.remediation } : {}),
  }
  try {
    await writeStatus(layout, { ...ended, finishedAt: new Date(now()).toISOString(), ...(files ? { files } : {}) })
  } catch {
    // The record in memory still says how it ended; a restart then finds no status.json and takes the folder as receiving.
  }
  return { ...ended, ...(files ? { files } : {}), ...(outcome.record ? { record: outcome.record } : {}) }
}

/** The first of the pinned scripts, HLOC or this subsystem's Python helpers that is missing, by name, or null. */
async function missingTool({ openvpsDir, hlocDir, pyDir }) {
  const scripts = path.join(openvpsDir, 'mapbuilder', 'scripts_mapping')
  const needed = [
    [path.join(scripts, 'hloc_generate_config.py'), "OpenVPS's hloc_generate_config.py (OPENVPS_DIR)"],
    [path.join(scripts, 'hloc_build_map.py'), "OpenVPS's hloc_build_map.py (OPENVPS_DIR)"],
    [hlocDir, 'The HLOC clone (HLOC_DIR)'],
    [path.join(pyDir, 'prior_to_text.py'), "This subsystem's py/prior_to_text.py"],
    [path.join(pyDir, 'conf_report.py'), "This subsystem's py/conf_report.py"],
  ]
  for (const [file, what] of needed) {
    try {
      await access(file)
    } catch {
      return what
    }
  }
  return null
}

/** conf_report.py's answer: the last line of its stdout that is `{ features, retrieval }`. */
export function parseConfReport(stdout) {
  const lines = String(stdout).split(/\r?\n/).map((line) => line.trim()).filter(Boolean).reverse()
  for (const line of lines) {
    try {
      const value = JSON.parse(line)
      if (isObject(value) && isObject(value.features) && (value.retrieval === null || isObject(value.retrieval))) {
        return { features: value.features, retrieval: value.retrieval }
      }
    } catch {
      // not the JSON line
    }
  }
  return null
}

// ── What stays ──────────────────────────────────────────────────────────────

/**
 * Leaves only what MapLocalizer loads: status.json, and with `keepMap` the map's eight files in their places. Everything
 * else goes: the keyframes and the prior under input/, matches.h5, the pair list, COLMAP's database and models.
 */
export async function pruneMapFolder(layout, { keepMap }) {
  await keepOnly(layout.root, keepMap ? ['status.json', 'hlocMaps'] : ['status.json'])
  if (!keepMap) return
  await keepOnly(layout.hlocMaps, [path.basename(layout.map)])
  await keepOnly(layout.map, ['config.yaml', 'transform.json', 'build.json', 'hloc_reconstruction'])
  await keepOnly(layout.reconstruction, ['cameras.bin', 'images.bin', 'points3D.bin', 'features.h5', 'global_features.h5'])
}

/** Removes every entry of `dir` not named in `names`. A missing folder holds nothing to remove. */
export async function keepOnly(dir, names) {
  let entries
  try {
    entries = await readdir(dir)
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return
    throw error
  }
  for (const name of entries) {
    if (!names.includes(name)) await rm(path.join(dir, name), { recursive: true, force: true })
  }
}

/** The built map's files, in MapFileName order, each with its size and sha256. Throws when one is missing. */
export async function listMapFiles(layout) {
  const files = []
  for (const name of MAP_FILE_NAMES) {
    const file = mapFilePath(layout, name)
    const info = await stat(file)
    if (!info.isFile()) throw new Error(`${name} is not a file`)
    files.push({ name, bytes: info.size, sha256: await sha256OfFile(file) })
  }
  return files
}

/** status.json, written whole or not at all. */
export async function writeStatus(layout, status) {
  await writeJson(layout.status, status)
}

/** status.json as written, or null. */
export async function readStatus(layout) {
  try {
    const value = JSON.parse(await readFile(layout.status, 'utf8'))
    return isObject(value) ? value : null
  } catch {
    return null
  }
}

// ── Small helpers ───────────────────────────────────────────────────────────

/** A file's sha256 in hex, or null when there is no such file. */
export async function sha256OfFile(file) {
  try {
    if (!(await stat(file)).isFile()) return null
  } catch {
    return null
  }
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

/** The count a COLMAP binary model file opens with: registered images in images.bin, points in points3D.bin. */
async function headerCount(file) {
  const handle = await open(file, 'r')
  try {
    const head = Buffer.alloc(8)
    const { bytesRead } = await handle.read(head, 0, 8, 0)
    if (bytesRead < 8) throw new Error(`${path.basename(file)} is shorter than its header`)
    return Number(head.readBigUInt64LE(0))
  } finally {
    await handle.close()
  }
}

async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${randomUUID()}.tmp`
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`)
  await rename(tmp, file)
}

async function isFile(file) {
  try {
    return (await stat(file)).isFile()
  } catch {
    return false
  }
}

/** The last few lines of a child's output, for its error. */
function lastLines(tail) {
  const lines = String(tail).split(/\r\n|\r|\n/).map((line) => line.trim()).filter(Boolean).slice(-4)
  if (lines.length === 0) return ''
  const text = lines.join(' | ')
  return `: ${text.length > 600 ? `…${text.slice(-600)}` : text}`
}

function digestOf(value) {
  return typeof value === 'string' && /^[0-9a-fA-F]{64}$/.test(value) ? value.toLowerCase() : null
}

export function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}
