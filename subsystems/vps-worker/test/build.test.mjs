/**
 * build.mjs, its children faked at the spawn (wave 22 ticket 0001): the argument arrays and `shell: false`, the stage
 * order, what a map's folder keeps after a success, an error and a stop, and an error with no path or frame name in it.
 * The fake runs stub mode's stand-ins (server/stub.mjs) unless a test overrides a script, so no Python is needed.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  BUILD_MODE,
  buildCommands,
  checkInputs,
  MAP_FILE_NAMES,
  mapLayout,
  NO_ANCHOR_TRANSFORM,
  PIN,
  PROFILE,
  PYTHON_REMEDIATION,
  runBuild,
  scrubPaths,
  STAGES,
  stageTracker,
  TOOLS_REMEDIATION,
  validateBuildRequest,
} from '../server/build.mjs'
import { stubCommand, STUB_HLOC_CONFS } from '../server/stub.mjs'

const REV = 'vpsrev-test-1'
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')

/** A COLMAP binary model file as far as the build reads one: the count it opens with, then anything. */
function colmapBin(count) {
  const bytes = Buffer.alloc(24, 7)
  bytes.writeBigUInt64LE(BigInt(count), 0)
  return bytes
}

/** A JPEG's first bytes, which is all the worker checks. */
const jpeg = (n) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, n, 0xff, 0xd9])

async function setup({ extra = false } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'vps-build-'))
  const mapsDir = path.join(root, 'maps')
  const layout = mapLayout(mapsDir, REV)
  const model = { 'cameras.bin': colmapBin(1), 'images.bin': colmapBin(2), 'points3D.bin': colmapBin(57) }
  const images = { 'sess-a/kf-00001.jpg': jpeg(1), 'sess-a/kf-00002.jpg': jpeg(2) }
  await mkdir(layout.prior, { recursive: true })
  for (const [name, bytes] of Object.entries(model)) await writeFile(path.join(layout.prior, name), bytes)
  const put = async (name, bytes) => {
    const file = path.join(layout.images, ...name.split('/'))
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, bytes)
  }
  for (const [name, bytes] of Object.entries(images)) await put(name, bytes)
  if (extra) {
    await put('sess-b/kf-00009.jpg', jpeg(9))
    await writeFile(path.join(layout.images, 'sess-a', '.upload-cut-short'), 'half')
  }
  const request = {
    images: Object.entries(images).map(([name, bytes]) => ({ name, sha256: sha(bytes) })),
    model: Object.entries(model).map(([name, bytes]) => ({ name, sha256: sha(bytes) })),
    ...PROFILE,
  }
  const tools = {
    python: 'python3',
    openvpsDir: path.join(root, 'openvps'),
    hlocDir: path.join(root, 'hloc'),
    pyDir: path.join(root, 'py'),
  }
  return { root, mapsDir, layout, request, tools }
}

/**
 * A spawn that records each call and runs stub mode's stand-in, or `overrides[script](args, child)`, which may return
 * 'hang' to run until the child is killed.
 */
function fakeSpawn(overrides = {}) {
  const calls = []
  const spawnFn = (bin, args, opts) => {
    const script = path.basename(args.find((arg) => arg.endsWith('.py')) ?? '')
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.signals = []
    let ended = false
    const end = (code, signal) => {
      if (ended) return
      ended = true
      child.emit('close', code, signal)
    }
    child.kill = (signal) => {
      child.signals.push(signal)
      setImmediate(() => end(null, signal))
      return true
    }
    calls.push({ bin, args, opts, script, child })
    setImmediate(async () => {
      const behave = overrides[script]
      const result = behave ? await behave(args, child) : await stubCommand(bin, args)
      if (result === 'hang' || ended) return
      if (result.stdout) child.stdout.emit('data', Buffer.from(result.stdout))
      if (result.stderr) child.stderr.emit('data', Buffer.from(result.stderr))
      end(result.code ?? 0, null)
    })
    return child
  }
  return { spawnFn, calls }
}

/** Every file under `dir`, as sorted paths with forward slashes. */
async function tree(dir) {
  const out = []
  const walk = async (at, rel) => {
    for (const entry of await readdir(at, { withFileTypes: true })) {
      const name = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) await walk(path.join(at, entry.name), name)
      else out.push(name)
    }
  }
  await walk(dir, '')
  return out.sort()
}

const build = (ctx, spawnFn, extra = {}) =>
  runBuild({ rev: REV, mapsDir: ctx.mapsDir, request: ctx.request, ...ctx.tools, env: {}, spawnFn, checkTools: false, ...extra })

test('every child is an argument array with shell: false: prior_to_text, hloc_generate_config, hloc_build_map, conf_report', async () => {
  const ctx = await setup()
  try {
    const { layout, tools } = ctx
    const commands = buildCommands({ rev: REV, mapsDir: ctx.mapsDir, ...tools, env: {} })
    const scripts = path.join(tools.openvpsDir, 'mapbuilder', 'scripts_mapping')
    assert.deepEqual(commands.prior.args, [
      '-u', '-B', path.join(tools.pyDir, 'prior_to_text.py'),
      '--input_dir', layout.prior, '--output_dir', layout.input, '--image_dir', layout.images,
    ])
    assert.deepEqual(commands.config.args, [
      '-u', '-B', path.join(scripts, 'hloc_generate_config.py'),
      '--hloc_dir', tools.hlocDir,
      '--input_model_dir', layout.input,
      '--output_dir', layout.reconstruction,
      '--output_config_file', layout.config,
      '--feature_conf', 'superpoint_aachen',
      '--matcher_conf', 'superpoint+lightglue',
      '--retrieval_conf', 'netvlad',
      '--pairs_strategy', 'from_poses',
      '--build_mode', BUILD_MODE,
    ])
    assert.deepEqual(commands.build.args, ['-u', '-B', path.join(scripts, 'hloc_build_map.py'), '--config_file', layout.config])
    assert.deepEqual(commands.confs.args, [
      '-u', '-B', path.join(tools.pyDir, 'conf_report.py'), '--feature_conf', 'superpoint_aachen', '--retrieval_conf', 'netvlad',
    ])

    const { spawnFn, calls } = fakeSpawn()
    const ended = await build(ctx, spawnFn)
    assert.equal(ended.status, 'ok', ended.error)
    assert.deepEqual(calls.map((call) => call.script), ['prior_to_text.py', 'hloc_generate_config.py', 'hloc_build_map.py', 'conf_report.py'])
    for (const call of calls) {
      assert.equal(call.bin, 'python3')
      assert.equal(call.opts.shell, false, `${call.script} runs without a shell`)
      assert.ok(Array.isArray(call.args) && call.args.every((arg) => typeof arg === 'string'), `${call.script} gets an argument array`)
      assert.equal(call.opts.cwd, layout.root)
    }
    assert.deepEqual(calls.map((call) => call.args), [commands.prior.args, commands.config.args, commands.build.args, commands.confs.args])
    for (const name of ['stray_zip_extract.py', 'stray_to_colmap.py', 'colmap_model_filter_images.py', 'hloc_metric_alignment.py']) {
      assert.ok(!calls.some((call) => call.args.some((arg) => arg.endsWith(name))), `${name} is never run`)
    }
  } finally {
    await rm(ctx.root, { recursive: true, force: true })
  }
})

test('a build passes the stages in order, and its folder then keeps the eight map files and status.json, nothing else', async () => {
  const ctx = await setup()
  try {
    const stages = []
    const progress = []
    const { spawnFn } = fakeSpawn()
    const ended = await build(ctx, spawnFn, {
      onProgress: (fraction, stage) => {
        progress.push(fraction)
        if (stages.at(-1) !== stage) stages.push(stage)
      },
    })
    assert.equal(ended.status, 'ok', ended.error)
    assert.deepEqual(stages, STAGES)
    assert.ok(progress.every((p, i) => i === 0 || p >= progress[i - 1]), 'progress never goes back')
    assert.deepEqual([ended.progress, ended.stage], [1, null])

    const map = `hlocMaps/${REV}`
    assert.deepEqual(await tree(ctx.layout.root), [
      `${map}/build.json`,
      `${map}/config.yaml`,
      `${map}/hloc_reconstruction/cameras.bin`,
      `${map}/hloc_reconstruction/features.h5`,
      `${map}/hloc_reconstruction/global_features.h5`,
      `${map}/hloc_reconstruction/images.bin`,
      `${map}/hloc_reconstruction/points3D.bin`,
      `${map}/transform.json`,
      'status.json',
    ])
    assert.deepEqual(ended.files.map((file) => file.name), MAP_FILE_NAMES)
    for (const file of ended.files) assert.match(file.sha256, /^[0-9a-f]{64}$/)

    const record = JSON.parse(await readFile(ctx.layout.build, 'utf8'))
    assert.deepEqual(record.upstream, PIN.upstream)
    assert.deepEqual(record.patches, PIN.patches.map((p) => p.id))
    assert.deepEqual(
      [record.features, record.matcher, record.retrieval, record.pairs],
      ['superpoint_aachen', 'superpoint+lightglue', 'netvlad', 'from_poses'],
    )
    assert.deepEqual(record.preprocessing, { features: STUB_HLOC_CONFS.superpoint_aachen, retrieval: STUB_HLOC_CONFS.netvlad })
    assert.deepEqual(record.counts, { images: 2, registered: 2, points3D: 57 })
    assert.equal(typeof record.elapsedMs, 'number')
    assert.deepEqual(JSON.parse(await readFile(ctx.layout.transform, 'utf8')), NO_ANCHOR_TRANSFORM)
    const status = JSON.parse(await readFile(ctx.layout.status, 'utf8'))
    assert.equal(status.status, 'ok')
    assert.deepEqual(status.files, ended.files)
  } finally {
    await rm(ctx.root, { recursive: true, force: true })
  }
})

test('a failed HLOC build is an error with no path or frame name in it, and the folder keeps status.json alone', async () => {
  const ctx = await setup()
  try {
    const where = path.join(ctx.layout.images, 'sess-a', 'kf-00001.jpg')
    const { spawnFn } = fakeSpawn({
      'hloc_build_map.py': async () => ({
        code: 255,
        stdout: '2 mapping images\n',
        stderr: [
          'Exception occurred:',
          'Traceback (most recent call last):',
          `FileNotFoundError: [Errno 2] No such file or directory: '${where}'`,
          `cv2 could not read sess-a/kf-00002.jpg under ${ctx.mapsDir}`,
          'hloc_build_map failed',
        ].join('\n'),
      }),
    })
    const ended = await build(ctx, spawnFn)
    assert.equal(ended.status, 'error')
    assert.match(ended.error, /^The HLOC build failed \(exit 255\)/)
    assert.match(ended.error, /FileNotFoundError/)
    for (const leak of [ctx.root, ctx.mapsDir, 'kf-0000', 'sess-a', ctx.layout.images]) {
      assert.ok(!ended.error.includes(leak), `${JSON.stringify(leak)} is left in ${JSON.stringify(ended.error)}`)
    }
    assert.deepEqual(await tree(ctx.layout.root), ['status.json'])
    const status = JSON.parse(await readFile(ctx.layout.status, 'utf8'))
    assert.deepEqual([status.status, status.stage, status.error], ['error', null, ended.error])
  } finally {
    await rm(ctx.root, { recursive: true, force: true })
  }
})

test('a stopped build ends its child, and the folder keeps status.json alone', async () => {
  const ctx = await setup()
  try {
    const controller = new AbortController()
    const { spawnFn, calls } = fakeSpawn({
      'hloc_build_map.py': async (args, child) => {
        child.stdout.emit('data', Buffer.from('2 mapping images\nSearching image pairs with strategy: from_poses\n'))
        return 'hang'
      },
    })
    const ended = await build(ctx, spawnFn, {
      killGraceMs: 50,
      onProgress: (fraction, stage) => {
        if (stage === 'pairs') setImmediate(() => controller.abort())
      },
      signal: controller.signal,
    })
    assert.deepEqual([ended.status, ended.error], ['error', 'The build was stopped.'])
    const hloc = calls.find((call) => call.script === 'hloc_build_map.py')
    assert.deepEqual(hloc.child.signals, ['SIGTERM'])
    assert.ok(!calls.some((call) => call.script === 'conf_report.py'), 'nothing runs after the stop')
    assert.deepEqual(await tree(ctx.layout.root), ['status.json'])
  } finally {
    await rm(ctx.root, { recursive: true, force: true })
  }
})

test('missing pinned scripts and a Python that cannot start are skips with the fix, never errors', async () => {
  const ctx = await setup()
  try {
    const { spawnFn, calls } = fakeSpawn()
    const unprepared = await build(ctx, spawnFn, { checkTools: true })
    assert.equal(unprepared.status, 'skipped')
    assert.match(unprepared.error, /OPENVPS_DIR/)
    assert.equal(unprepared.remediation, TOOLS_REMEDIATION)
    assert.equal(calls.length, 0, 'nothing ran')
    assert.deepEqual(await tree(ctx.layout.root), ['status.json'], 'a skip keeps no input either')
  } finally {
    await rm(ctx.root, { recursive: true, force: true })
  }

  const again = await setup()
  try {
    const { spawnFn } = fakeSpawn({
      'prior_to_text.py': async (args, child) => {
        child.emit('error', Object.assign(new Error('spawn python3 ENOENT'), { code: 'ENOENT' }))
        return 'hang'
      },
    })
    const noPython = await build(again, spawnFn)
    assert.equal(noPython.status, 'skipped')
    assert.equal(noPython.remediation, PYTHON_REMEDIATION)
  } finally {
    await rm(again.root, { recursive: true, force: true })
  }
})

test('a build that writes no global_features.h5 is an error naming it (the retrieval-consistent patch writes it)', async () => {
  const ctx = await setup()
  try {
    const { spawnFn } = fakeSpawn({
      'hloc_build_map.py': async (args) => {
        const result = await stubCommand('python3', args)
        await rm(path.join(ctx.layout.reconstruction, 'global_features.h5'))
        return result
      },
    })
    const ended = await build(ctx, spawnFn)
    assert.equal(ended.status, 'error')
    assert.match(ended.error, /without writing global_features\.h5/)
    assert.deepEqual(await tree(ctx.layout.root), ['status.json'])
  } finally {
    await rm(ctx.root, { recursive: true, force: true })
  }
})

test('checkInputs refuses a digest that does not match, and removes what the request does not list', async () => {
  const ctx = await setup({ extra: true })
  try {
    assert.equal(await checkInputs(ctx.layout, ctx.request), null)
    assert.deepEqual(await tree(ctx.layout.input), [
      'images/sess-a/kf-00001.jpg',
      'images/sess-a/kf-00002.jpg',
      'prior/cameras.bin',
      'prior/images.bin',
      'prior/points3D.bin',
    ])
    const wrong = { ...ctx.request, images: [{ ...ctx.request.images[0], sha256: sha(Buffer.from('other')) }, ctx.request.images[1]] }
    assert.match(await checkInputs(ctx.layout, wrong), /1 of the 5 files the request lists does not match its sha256/)
    const unsent = { ...ctx.request, images: [...ctx.request.images, { name: 'sess-a/kf-00003.jpg', sha256: sha(jpeg(3)) }] }
    assert.match(await checkInputs(ctx.layout, unsent), /1 of the 6 files the request lists was not uploaded/)
  } finally {
    await rm(ctx.root, { recursive: true, force: true })
  }
})

test('validateBuildRequest: superglue and every other profile are refused by the field, and the names and digests are checked', async () => {
  const ctx = await setup()
  try {
    assert.ok(validateBuildRequest(ctx.request).request)
    const superglue = validateBuildRequest({ ...ctx.request, matcher: 'superglue' }).error
    assert.match(superglue, /^matcher: superglue is refused/)
    assert.match(superglue, /research only/)
    assert.match(validateBuildRequest({ ...ctx.request, features: 'disk' }).error, /^features: /)
    assert.match(validateBuildRequest({ ...ctx.request, retrieval: 'openibl' }).error, /^retrieval: /)
    assert.match(validateBuildRequest({ ...ctx.request, retrieval: null }).error, /^retrieval: /)
    assert.match(validateBuildRequest({ ...ctx.request, pairs: 'from_retrieval' }).error, /^pairs: /)
    const image = (name, sha256 = sha(jpeg(1))) => validateBuildRequest({ ...ctx.request, images: [{ name, sha256 }] }).error
    for (const bad of ['kf-00001.jpg', 'sess-a/kf-1.png', '../sess/kf-00001.jpg', 'sess.a/kf-00001.jpg', 'a/b/kf-00001.jpg']) {
      assert.match(image(bad), /^images\[0\]/, bad)
    }
    assert.match(image('sess-a/kf-00001.jpg', 'abc'), /sha256/)
    assert.match(validateBuildRequest({ ...ctx.request, images: [ctx.request.images[0], ctx.request.images[0]] }).error, /twice/)
    assert.match(validateBuildRequest({ ...ctx.request, model: ctx.request.model.slice(0, 2) }).error, /^model: /)
    assert.match(validateBuildRequest({ ...ctx.request, model: [...ctx.request.model.slice(0, 2), { name: 'other.bin', sha256: sha(jpeg(1)) }] }).error, /^model\[2\]/)
    assert.match(validateBuildRequest([]).error, /JSON object/)
  } finally {
    await rm(ctx.root, { recursive: true, force: true })
  }
})

test('stageTracker enters each stage once, so the global pass does not go back to features', () => {
  const seen = []
  const track = stageTracker((stage) => seen.push(stage))
  for (const line of [
    '[2026/11/30 06:00:00 hloc INFO] Extracting local features with configuration:',
    "{'model': {'max_keypoints': 4096, 'name': 'superpoint', 'nms_radius': 3},",
    'Searching image pairs with strategy: from_poses',
    '[2026/11/30 06:00:01 hloc INFO] Matching local features with configuration:',
    'Triangulation against the prior model...',
    '[2026/11/30 06:00:02 hloc INFO] Running 3D triangulation...',
    "Kept the prior's 1 cameras and 2 image poses.",
    'Extracting global features with retrieval configuration netvlad',
    '[2026/11/30 06:00:03 hloc INFO] Extracting local features with configuration:',
    "{'model': {'name': 'netvlad'}, 'output': 'global-feats-netvlad',",
    'ALL DONE.',
  ]) track(line)
  assert.deepEqual(seen, ['pairs', 'matches', 'model', 'retrieval'])
})

test('scrubPaths takes out paths, quoted paths and frame names, and leaves the words', () => {
  assert.equal(scrubPaths('E1 could not read /home/someone/maps/vpsrev-1/input/images/sess-a/kf-00003.jpg: bad file'), 'E1 could not read <path>: bad file')
  assert.equal(scrubPaths('image sess-abc/kf-00012.jpg has no features'), 'image <path> has no features')
  assert.equal(scrubPaths('C:\\Users\\someone\\maps\\kf-00001.jpg could not be read'), '<path> could not be read')
  assert.equal(scrubPaths("E can't read '/srv/My House/db.db'"), "E can't read '<path>'")
  assert.equal(scrubPaths('open /srv/Jane Doe Home/maps/x.bin failed', ['/srv/Jane Doe Home/maps']), 'open <path> failed')
  assert.equal(scrubPaths('12 of 14 images were registered (86%)'), '12 of 14 images were registered (86%)')
  assert.equal(scrubPaths('install python3 or set PYTHON', ['python3']), 'install python3 or set PYTHON')
})
