/**
 * The licence fence and the network fence, read from the files (wave 22 ticket 0001; ADR 0018 decisions 7 and 8).
 *
 * SuperPoint's weights are licensed for non-commercial research only, so they, the pinned clones and every other weight
 * stay under the gitignored work/, the image is built on the owner's PC and no workflow builds or pushes it. The image takes
 * from OpenVPS only maplocalizer/ and mapbuilder/scripts_mapping/, never MapBuilder's web service, MapAligner or
 * FusionAuth, and its MapLocalizer runs with debug=False. pin.json names the five patches and the upstream files each
 * changes. The compose file publishes no port of the worker and puts it on an internal network. The NetVLAD and
 * LightGlue weights the image fetches at build time are checked against sha256 hashes pinned in the Dockerfile before
 * the code that loads them runs, since the addresses they come from are not versioned.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SUBSYSTEM = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO = path.resolve(SUBSYSTEM, '..', '..')
const read = (...parts) => readFileSync(path.join(...parts), 'utf8').replace(/\r\n/g, '\n')

/** The worker image's name, as docker/Dockerfile's build line and docker/compose.yaml give it. */
const IMAGE = 'companion-scan-vps-worker'

/** ADR 0018 decision 7 as revised (owner, 2026-11-30): the patches, in order, and the upstream files each changes. */
const PATCHES = [
  ['inliers', [
    'maplocalizer/server/hloc_localizer.py',
    'maplocalizer/server/base_localizer.py',
    'maplocalizer/server/main.py',
    'maplocalizer/server/oscp/geoposeprotocol_ext.py',
  ]],
  ['no-anchor-no-geopose', ['maplocalizer/server/oscp/geoposeprotocol_ext.py']],
  ['reload-on-transform-change', ['maplocalizer/server/main.py']],
  ['retrieval-consistent', ['mapbuilder/scripts_mapping/hloc_build_map.py', 'maplocalizer/server/hloc_localizer.py']],
  ['triangulate-from-prior', ['mapbuilder/scripts_mapping/hloc_build_map.py', 'mapbuilder/scripts_mapping/hloc_generate_config.py']],
]

test('no weights file sits in this subsystem outside work/', () => {
  const found = []
  const walk = (dir, rel) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const name = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (!rel && (entry.name === 'work' || entry.name === 'node_modules')) continue
        walk(path.join(dir, entry.name), name)
      } else if (/\.(pth|pt|ckpt|mat|onnx|safetensors)$/i.test(entry.name)) {
        found.push(name)
      }
    }
  }
  walk(SUBSYSTEM, '')
  assert.deepEqual(found, [])
  assert.match(read(SUBSYSTEM, '.gitignore'), /^work\/$/m, 'work/ is gitignored')
})

test('no workflow names the worker image or builds it', () => {
  const workflows = path.join(REPO, '.github', 'workflows')
  for (const name of readdirSync(workflows).filter((file) => /\.ya?ml$/.test(file))) {
    const text = read(workflows, name)
    assert.ok(!text.includes(IMAGE), `${name} names the worker image`)
    assert.doesNotMatch(text, /vps-worker\/docker|vps-worker\/work/, `${name} builds the worker image`)
  }
  assert.doesNotMatch(read(workflows, 'docker-publish.yml'), /vps-worker/, 'the published image has nothing of the worker')
})

/** The Dockerfile's instructions: comment lines dropped, continued lines joined, each `{ op, args, text }`. */
function instructions(dockerfile) {
  const joined = dockerfile.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n').replace(/\\\n/g, ' ')
  return joined.split('\n').map((line) => line.trim()).filter(Boolean).map((text) => {
    const [op, ...args] = text.split(/\s+/)
    return { op: op.toUpperCase(), args, text }
  })
}

/** A COPY or ADD's flags and sources (every argument but the last, the destination), in either form. */
function copySources(instruction) {
  const flags = {}
  const rest = []
  for (const arg of instruction.args) {
    const flag = /^--([a-z-]+)=(.*)$/.exec(arg)
    if (flag && rest.length === 0) flags[flag[1]] = flag[2]
    else rest.push(arg)
  }
  const form = rest.join(' ')
  const list = form.startsWith('[') ? JSON.parse(form) : rest
  return { flags, sources: list.slice(0, -1).map((source) => source.replace(/^\.\//, '').replace(/\/+$/, '') || '.') }
}

/** What the image may take from the OpenVPS clone: the two folders, and its licence. */
const OPENVPS_ALLOWED = new Set(['maplocalizer', 'mapbuilder/scripts_mapping', 'LICENSE'])

test('docker/Dockerfile takes from OpenVPS only maplocalizer/ and mapbuilder/scripts_mapping/, and sets debug=False', () => {
  const dockerfile = read(SUBSYSTEM, 'docker', 'Dockerfile')
  const steps = instructions(dockerfile)
  const stages = new Set(steps.filter((s) => s.op === 'FROM').map((s) => /\sAS\s+(\S+)/i.exec(s.text)?.[1]).filter(Boolean))
  const fromOpenvps = []
  for (const step of steps.filter((s) => s.op === 'COPY' || s.op === 'ADD')) {
    const { flags, sources } = copySources(step)
    const context = flags.from && !stages.has(flags.from) ? flags.from : null
    if (context && /openvps/i.test(context)) {
      fromOpenvps.push(...sources)
    } else if (!flags.from) {
      for (const source of sources) {
        assert.notEqual(source, '.', `${step.text}: the whole build context would take work/ and its clones`)
        assert.ok(!/^(work|work\/openvps|work\/openvps\/mapbuilder)$/.test(source), `${step.text}: takes all of a clone`)
        if (/openvps/i.test(source)) fromOpenvps.push(source.replace(/^work\/openvps\//, ''))
      }
    }
  }
  assert.ok(fromOpenvps.includes('maplocalizer') && fromOpenvps.includes('mapbuilder/scripts_mapping'), `the image takes ${JSON.stringify(fromOpenvps)}`)
  for (const source of fromOpenvps) assert.ok(OPENVPS_ALLOWED.has(source), `the image takes ${source} from OpenVPS`)

  const said = steps.map((s) => s.text).join('\n')
  for (const never of [/mapbuilder\/Backend/i, /mapbuilder\/Frontend/i, /mapaligner/i, /fusionauth/i]) {
    assert.doesNotMatch(said, never, `the Dockerfile's instructions name ${never}`)
  }
  assert.match(said, /debug=False/, 'MapLocalizer runs with debug=False: debug writes the query image to disk')
  assert.doesNotMatch(said, /^EXPOSE\b/m, 'the image publishes no port')
})

/** Each weight the image fetches by address: where from, where torch.hub's code looks for it under TORCH_HOME. */
const FETCHED_WEIGHTS = [
  // HLOC's NetVLAD({}): checkpoint_urls['VGG16-NetVLAD-Pitts30K'], saved as <hub>/netvlad/<model_name>.mat.
  { url: 'https://cvg-data.inf.ethz.ch/hloc/netvlad/Pitts30K_struct.mat', file: '${TORCH_HOME}/hub/netvlad/VGG16-NetVLAD-Pitts30K.mat', hash: 'NETVLAD_SHA256' },
  // LightGlue('superpoint'): its release v0.1_arxiv, saved by load_state_dict_from_url as <hub>/checkpoints/<file_name>.
  { url: 'https://github.com/cvg/LightGlue/releases/download/v0.1_arxiv/superpoint_lightglue.pth', file: '${TORCH_HOME}/hub/checkpoints/superpoint_lightglue_v0-1_arxiv.pth', hash: 'LIGHTGLUE_SHA256' },
]

test('docker/Dockerfile checks the NetVLAD and LightGlue weights against pinned sha256 hashes before the code that loads them runs', () => {
  const steps = instructions(read(SUBSYSTEM, 'docker', 'Dockerfile'))
  const fetch = steps.findIndex((s) => s.op === 'RUN' && s.text.includes('sha256sum -c') && s.text.includes('TORCH_HOME'))
  assert.ok(fetch >= 0, 'a RUN fetches the weights into TORCH_HOME and checks them with sha256sum -c')
  const load = steps.findIndex((s) => s.op === 'RUN' && s.text.includes('NetVLAD({})'))
  assert.ok(load > fetch, 'the weights are checked before HLOC and LightGlue load them, so their code finds them and fetches nothing')
  assert.match(steps[load].text, /LightGlue\(\{'features': 'superpoint'\}\)/)
  const torchHome = steps.slice(0, fetch).findLast((s) => s.op === 'ENV' && /^TORCH_HOME=/.test(s.args[0] ?? ''))
  assert.equal(torchHome?.args[0], 'TORCH_HOME=/app/weights/torch')
  const run = steps[fetch].text
  for (const weight of FETCHED_WEIGHTS) {
    const pinned = steps.slice(0, fetch).find((s) => s.op === 'ARG' && s.args[0]?.startsWith(`${weight.hash}=`))
    assert.match(pinned?.args[0] ?? '', new RegExp(`^${weight.hash}=[0-9a-f]{64}$`), `${weight.hash} is a sha256`)
    assert.ok(run.includes(weight.url), `fetched from ${weight.url}`)
    assert.ok(run.includes(`"\${${weight.hash}}"`), `checked against ${weight.hash}`)
  }
  // The names the code looks for, in the shell variables the RUN saves to and checks.
  assert.ok(run.includes(`netvlad="${FETCHED_WEIGHTS[0].file}"`), run)
  assert.ok(run.includes(`lightglue="${FETCHED_WEIGHTS[1].file}"`), run)
  assert.match(run, /curl -fsSL -o "\$netvlad" https:\/\/cvg-data/)
  assert.match(run, /curl -fsSL -o "\$lightglue" https:\/\/github\.com\/cvg\/LightGlue/)
  assert.match(run, /"\$\{NETVLAD_SHA256\}" "\$netvlad" "\$\{LIGHTGLUE_SHA256\}" "\$lightglue" \| sha256sum -c -$/)
})

test('pin.json lists the five patches in order, each with its upstream files, and the pin', () => {
  const pin = JSON.parse(read(SUBSYSTEM, 'pin.json'))
  assert.deepEqual(pin.patches.map((patch) => [patch.id, patch.upstreamFiles]), PATCHES)
  pin.patches.forEach((patch, i) => {
    assert.equal(patch.patch, `patches/000${i + 1}-${patch.id}.patch`)
    for (const file of patch.upstreamFiles) assert.match(file, /^(maplocalizer\/|mapbuilder\/scripts_mapping\/)/, `${patch.id} changes ${file}, which is not deployed`)
  })
  assert.deepEqual(pin.upstream, {
    openvps: 'dd8df87d756e1417a66d4ea76c19c18cb02d8812',
    hloc: 'c13273bd0ecc2917a35910fd843712a1c6243193',
  })
  assert.deepEqual(pin.python, { pycolmap: '3.13', torch: '2.4.1' })
  assert.deepEqual(pin.profiles, [{ features: 'superpoint_aachen', matcher: 'superpoint+lightglue', retrieval: 'netvlad', pairs: 'from_poses' }])
  assert.deepEqual(pin.licence, { superpoint: 'non-commercial-research' })
  assert.ok(!pin.patches.some((patch) => patch.id === 'transform-keeps-scale'), "MapBuilder's web service is not deployed")
})

test('each patch changes only the upstream files pin.json gives it', () => {
  const pin = JSON.parse(read(SUBSYSTEM, 'pin.json'))
  for (const patch of pin.patches) {
    let text
    try {
      text = read(SUBSYSTEM, patch.patch)
    } catch {
      assert.fail(`${patch.patch} is missing: the patches are the upstream side of this ticket`)
    }
    const changed = new Set([...text.matchAll(/^\+\+\+ b\/(\S+)/gm)].map((m) => m[1]))
    assert.ok(changed.size > 0, `${patch.patch} changes nothing`)
    for (const file of changed) assert.ok(patch.upstreamFiles.includes(file), `${patch.patch} changes ${file}, which pin.json does not list`)
  }
})

/** One service's block of compose.yaml: from its key to the next key at the same depth. */
function serviceBlock(compose, name) {
  const start = compose.indexOf(`\n  ${name}:\n`)
  assert.ok(start >= 0, `compose.yaml has a ${name} service`)
  const rest = compose.slice(start + 1)
  const end = rest.slice(1).search(/^ {2}\S|^\S/m)
  return end < 0 ? rest : rest.slice(0, end + 1)
}

test('docker/compose.yaml: the worker publishes no port, is on the internal network alone, has the GPU and keeps its maps in a volume', () => {
  const compose = read(SUBSYSTEM, 'docker', 'compose.yaml')
  const worker = serviceBlock(compose, 'vps-worker')
  assert.doesNotMatch(worker, /^\s+(ports|expose):/m, 'the worker publishes no port')
  assert.match(worker, /^ {4}networks:\n {6}- vps-private\n(?! {6}- )/m, 'the worker joins the private network and no other')
  assert.match(worker, /dockerfile: docker\/Dockerfile/)
  assert.match(worker, new RegExp(`image: ${IMAGE}:local`))
  assert.match(worker, /pull_policy: build/, 'built here, never pulled')
  assert.match(worker, /driver: nvidia[\s\S]*capabilities: \[gpu\]/, 'a GPU reservation')
  assert.match(worker, /LISTEN_HOST: 0\.0\.0\.0/)
  assert.match(worker, /- vps-maps:\/app\/vps-worker\/work\/maps/)
  assert.match(worker, /^ {4}shm_size: 4gb$/m, "HLOC's matching needs more than Docker's default 64 MiB of shared memory")
  assert.match(compose, /^ {2}vps-private:\n {4}name: vps-private\n {4}internal: true$/m, 'the network is internal')
  const scan = serviceBlock(compose, 'scan')
  assert.match(scan, /VPS_WORKER_URL: http:\/\/vps-worker:9050/)
  assert.match(scan, /^ {4}networks:\n {6}- default\n {6}- vps-private$/m, 'the Scan server joins both networks')
  assert.match(scan, /context: \.\.\/\.\.\/\.\.\n {6}dockerfile: Dockerfile/, "the Scan server's own image, from the repo's Dockerfile")
})
