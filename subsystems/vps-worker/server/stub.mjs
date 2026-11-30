/**
 * Stub mode (`STUB_MODE=1`, or `--stub`): every route answers, with no GPU, no Python and no weights.
 *
 * Nothing here is a result. A build still runs the real orchestration in build.mjs, the same argument arrays, stages,
 * pruning, status.json and build.json; only the children are stood in for, by `stubCommand`, which writes what each
 * script would write, with placeholder contents. The "model" it writes is the uploaded prior, copied, which is what the
 * triangulate-from-prior build keeps of it. The localizer answers every query of a built map with the identity pose and a
 * fixed quality, and reads nothing from the image. `/health` says `stub: true`, and the Scan server's capability row
 * repeats it.
 */
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { MODEL_FILES } from './build.mjs'

/** HLOC's own confs for the one profile, as `extract_features.confs` holds them at c13273b. */
export const STUB_HLOC_CONFS = Object.freeze({
  superpoint_aachen: {
    output: 'feats-superpoint-n4096-r1024',
    model: { name: 'superpoint', nms_radius: 3, max_keypoints: 4096 },
    preprocessing: { grayscale: true, resize_max: 1024 },
  },
  netvlad: {
    output: 'global-feats-netvlad',
    model: { name: 'netvlad' },
    preprocessing: { resize_max: 1024 },
  },
})

/** The quality a stub answer claims. Fixed, and above the Scan server's acceptance floor, so its route can be exercised. */
export const STUB_QUALITY = Object.freeze({ inliers: 100, reprojectionErrorPx: 1, matches: 200 })

const PLACEHOLDER = 'stub mode: nothing was computed\n'

/**
 * What one of the build's children would do, done without Python: `{ code, stdout?, stderr? }`. Reads the same arguments
 * the real scripts take, so a stub build fails where an argument is wrong.
 */
export async function stubCommand(bin, args) {
  const script = args.find((arg) => arg.endsWith('.py'))
  const name = script ? path.basename(script) : ''
  const flag = (option) => {
    const i = args.indexOf(option)
    return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined
  }
  try {
    switch (name) {
      case 'prior_to_text.py':
        return await stubPriorToText(required(flag, '--input_dir'), required(flag, '--output_dir'))
      case 'hloc_generate_config.py':
        return await stubGenerateConfig(flag)
      case 'hloc_build_map.py':
        return await stubBuildMap(required(flag, '--config_file'))
      case 'conf_report.py': {
        const features = STUB_HLOC_CONFS[flag('--feature_conf')]
        if (!features) return { code: 2, stderr: 'conf_report.py: unknown --feature_conf\n' }
        const retrieval = flag('--retrieval_conf') === undefined ? null : STUB_HLOC_CONFS[flag('--retrieval_conf')] ?? null
        return { code: 0, stdout: `${JSON.stringify({ features, retrieval })}\n` }
      }
      default:
        return { code: 2, stderr: `stub mode has no stand-in for ${name || 'this command'}\n` }
    }
  } catch (error) {
    return { code: 1, stderr: `${name}: ${error instanceof Error ? error.message : String(error)}\n` }
  }
}

function required(flag, option) {
  const value = flag(option)
  if (value === undefined) throw new Error(`${option} is required`)
  return value
}

/** The prior as text, and as the binary model the from_poses branch writes back beside it. */
async function stubPriorToText(inputDir, outputDir) {
  await mkdir(outputDir, { recursive: true })
  for (const file of MODEL_FILES) {
    await copyFile(path.join(inputDir, file), path.join(outputDir, file))
    await writeFile(path.join(outputDir, file.replace(/\.bin$/, '.txt')), `# ${PLACEHOLDER}`)
  }
  return { code: 0, stdout: 'prior written as text\n' }
}

/** config.yaml as upstream's yaml.dump writes it (keys sorted), with the build mode the triangulate-from-prior patch adds. */
async function stubGenerateConfig(flag) {
  const input = required(flag, '--input_model_dir')
  const output = required(flag, '--output_dir')
  const configFile = required(flag, '--output_config_file')
  required(flag, '--hloc_dir')
  await mkdir(output, { recursive: true })
  await mkdir(path.dirname(configFile), { recursive: true })
  const reconstruction = {
    build_mode: flag('--build_mode') ?? 'reconstruct',
    feature_conf: flag('--feature_conf') ?? 'superpoint_aachen',
    image_path: path.join(input, 'images'),
    matcher_conf: flag('--matcher_conf') ?? 'superglue',
    pairs_strategy: flag('--pairs_strategy') ?? 'from_retrieval',
    prior_model_path: input,
    reconstruction_path: output,
    retrieval_conf: flag('--retrieval_conf') ?? 'netvlad',
  }
  const lines = ['hloc_reconstruction:']
  for (const [key, value] of Object.entries(reconstruction)) lines.push(`  ${key}: ${JSON.stringify(value)}`)
  lines.push('program_steps:', '  hloc_build_model: true', '  hloc_extract_features: true', '  hloc_find_image_pairs: true', '  hloc_matches_from_pairs: true')
  await writeFile(configFile, `${lines.join('\n')}\n`)
  return { code: 0, stdout: 'HLOC config written\n' }
}

/** Reads the stub's own config.yaml back: `key: "json value"` lines under hloc_reconstruction. */
function readStubConfig(text) {
  const values = {}
  for (const match of text.matchAll(/^ {2}(\w+): (.+)$/gm)) {
    try {
      values[match[1]] = JSON.parse(match[2])
    } catch {
      values[match[1]] = match[2]
    }
  }
  return values
}

/** What hloc_build_map.py prints and writes, in its order: features, pairs, matches, the model, then the retrieval index. */
async function stubBuildMap(configFile) {
  const config = readStubConfig(await readFile(configFile, 'utf8'))
  const reconstruction = config.reconstruction_path
  const prior = config.prior_model_path
  if (typeof reconstruction !== 'string' || typeof prior !== 'string') {
    return { code: 255, stderr: 'Exception occurred: the config names no reconstruction_path or prior_model_path\n' }
  }
  const images = await countFiles(config.image_path)
  await mkdir(reconstruction, { recursive: true })
  for (const file of ['features.h5', 'global_features.h5', 'matches.h5', `pairs_${config.pairs_strategy}.txt`, 'database.db']) {
    await writeFile(path.join(reconstruction, file), PLACEHOLDER)
  }
  for (const file of MODEL_FILES) await copyFile(path.join(prior, file), path.join(reconstruction, file))
  const stdout = [
    `${images} mapping images`,
    `[stub] Extracting local features with configuration: ${config.feature_conf}`,
    `Searching image pairs with strategy: ${config.pairs_strategy}`,
    `[stub] Matching local features with configuration: ${config.matcher_conf}`,
    'Triangulation against the prior model...',
    `Extracting global features with retrieval configuration ${config.retrieval_conf}`,
    'ALL DONE.',
  ]
  return { code: 0, stdout: `${stdout.join('\n')}\n` }
}

async function countFiles(dir) {
  if (typeof dir !== 'string') return 0
  let count = 0
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const entry of entries) {
    if (entry.isDirectory()) count += await countFiles(path.join(dir, entry.name))
    else if (entry.isFile()) count += 1
  }
  return count
}

/**
 * `child_process.spawn`'s shape over `stubCommand`: a child whose stdout and stderr emit what the stand-in printed, and
 * which closes with its code. `kill()` ends it at once, as a signal would.
 */
export function stubSpawn(bin, args) {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  let ended = false
  child.kill = (signal = 'SIGTERM') => {
    if (ended) return false
    ended = true
    setImmediate(() => child.emit('close', null, signal))
    return true
  }
  setImmediate(async () => {
    const result = await stubCommand(bin, args)
    if (ended) return
    ended = true
    if (result.stdout) child.stdout.emit('data', Buffer.from(result.stdout))
    if (result.stderr) child.stderr.emit('data', Buffer.from(result.stderr))
    child.emit('close', result.code ?? 0, null)
  })
  return child
}

/** MapLocalizer's Accept check: OSCP GeoPose protocol 2.0. */
const OSCP_ACCEPT_RE = /application\/vnd\.oscp\+json;\s*version=2\.0/i

/**
 * The localizer in stub mode: the interface localizer.mjs gives, in-process. A query is checked as MapLocalizer checks it
 * (the Accept header, an image, camera parameters), its map is counted as loaded (at most three, least recently used out),
 * and the answer is `stubAnswer`.
 */
export function createStubLocalizer({ maxLoadedMaps = 3 } = {}) {
  let loaded = []
  const touch = (rev) => {
    loaded = [...loaded.filter((id) => id !== rev), rev].slice(-maxLoadedMaps)
  }
  return {
    start() {},
    async stop() {},
    async status() {
      return { ready: true, loadedMaps: loaded.length, maxLoadedMaps }
    },
    async gpu() {
      return { cuda: false, name: null }
    },
    async localize(rev, { body, accept }) {
      if (!OSCP_ACCEPT_RE.test(String(accept ?? ''))) {
        return { status: 400, json: { ERROR: 'The request has no or malformed Accept header. Add the header application/vnd.oscp+json;version=2.0' } }
      }
      let request
      try {
        request = JSON.parse(Buffer.from(body ?? []).toString('utf8'))
      } catch {
        return { status: 400, json: { ERROR: 'The request is not JSON' } }
      }
      const reading = request?.sensorReadings?.cameraReadings?.[0]
      if (!reading) return { status: 400, json: { ERROR: 'Request has no camera readings' } }
      if (typeof reading.imageBytes !== 'string' || reading.imageBytes.length === 0) return { status: 400, json: { ERROR: 'Request has no image' } }
      if (!reading.params) return { status: 400, json: { ERROR: 'Request has no camera parameters' } }
      touch(rev)
      return { status: 200, json: stubAnswer(rev, request) }
    },
    async unload(rev) {
      const held = loaded.includes(rev)
      loaded = loaded.filter((id) => id !== rev)
      return held ? 'unloaded' : 'not-loaded'
    },
  }
}

/**
 * An answer in the patched MapLocalizer's wire shape: GeoPoseResponseExtended with `geopose: null` (no anchor), one framed
 * pose in the map's frame (the identity), and its `quality`.
 */
export function stubAnswer(rev, request) {
  const timestamp = Number.isFinite(Number(request?.timestamp)) ? Math.round(Number(request.timestamp)) : Date.now()
  const time = { sec: Math.floor(timestamp / 1000), nanosec: (((timestamp % 1000) + 1000) % 1000) * 1_000_000 }
  return {
    type: 'geopose',
    id: typeof request?.id === 'string' ? request.id : randomUUID(),
    timestamp,
    accuracy: { position: Number.MAX_VALUE, orientation: Number.MAX_VALUE },
    geopose: null,
    time,
    poses: [{
      pose: { t: { x: 0, y: 0, z: 0 }, q: { x: 0, y: 0, z: 0, w: 1 } },
      frame_ref: {
        uuid: rev,
        fqn: `openvps/hloc/${rev}/colmap_world`,
        has_coord_convention: true,
        coord_convention: 'CV',
        has_coord_scale: true,
        coord_scale: { target_unit: 'SI_METER', scale_factor: 1 },
      },
      cov: { covariance_type: 'COV_NONE' },
      stamp: time,
    }],
    geoposes: [],
    quality: [{ ...STUB_QUALITY }],
  }
}
