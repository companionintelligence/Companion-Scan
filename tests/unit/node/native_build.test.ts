/**
 * The web build the native shells ship (scripts/native/build-web.mjs): what it refuses to
 * build with, and what it checks the finished bundle for. The build itself runs in the shells'
 * own builds; these cases run on a scratch folder.
 *
 * Run: npm run test:native-build
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  AR_RUNTIMES,
  DEV_PAGES,
  ENGINE_FILES,
  HEADSET_PAGES,
  IOS_APP_NOTICES,
  NATIVE_EXCLUDED,
  ON_DEVICE_RUNTIME,
  OUT_DIRS,
  PWA_FILES,
  ROOT,
  bundlesEngine,
  engineProblemsInBundle,
  forbiddenInBundle,
  leavesOutHeadsetPages,
  missingReferences,
  modulesForNotices,
  onDeviceRuntimeIn,
  parseBuildArgs,
  shipsEngine,
  viteVariablesInEnvFiles,
} from '../../../scripts/native/build-web.mjs'
import { engineInBundle, engineShipped } from '../../../src/ar/engine-state.ts'
import { ENGINE_SHA256 } from '../../../scripts/native/check-xr-engine.mjs'
import { bundleNotices } from '../../../scripts/native/third-party-notices.mjs'

function scratch(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'native-build-'))
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
  return dir
}

test('each shell builds into its own folder, never the web build in dist/', () => {
  assert.deepEqual(OUT_DIRS, { desktop: 'desktop/dist', mobile: 'mobile/www', served: 'desktop/served-web' })
})

test('a desktop build also makes the scanner the app serves to phones, which names no server of its own', () => {
  const build = readFileSync(join(ROOT, 'scripts/native/build-web.mjs'), 'utf8').replace(/\r\n/g, '\n')
  assert.match(build, /if \(options\.shell === 'desktop'\) buildShellWeb\('served'\)/)
  assert.match(build, /\.\.\.\(shell === 'served' \? \{ VITE_API_BASE: '' \} : \{\}\),/, 'its pages ask the app that served them')
  const config = JSON.parse(readFileSync(join(ROOT, 'desktop/src-tauri/tauri.conf.json'), 'utf8'))
  assert.deepEqual(config.bundle.resources, { '../served-web/': 'web/' }, 'the app carries it as web/')
})

test('a .env file that sets a VITE_ variable is found, so a native build can refuse it', () => {
  const dir = scratch({
    '.env': '# VITE_HOSTNAME=commented.example\nOLLAMA_HOST=http://localhost:11434\nVITE_HOSTNAME=machine.tailnet.ts.net\n',
    '.env.production.local': 'export VITE_API_BASE=https://scan.example.ts.net\n',
    '.env.example': 'VITE_PORT=5173\n',
  })
  try {
    assert.deepEqual(viteVariablesInEnvFiles(dir), [['.env', 'VITE_HOSTNAME'], ['.env.production.local', 'VITE_API_BASE']])
    assert.deepEqual(viteVariablesInEnvFiles(scratch({ '.env': 'SESSION_SECRET=x\n' })), [], 'only VITE_ variables reach a bundle')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('no app bundle may hold the on-device model weights, whose licence is unchecked, or the test-only files', () => {
  assert.deepEqual(Object.keys(NATIVE_EXCLUDED), ['models', 'real-camera-artifacts', 'test-fixtures'])
  assert.match(NATIVE_EXCLUDED.models, /LFM2\.5-VL/)
  const dir = scratch({ 'index.html': '', 'models/LFM2.5-VL-1.6B-ONNX/onnx/model.onnx': '', 'test-fixtures/room.jpg': '' })
  try {
    for (const shell of ['desktop', 'mobile', 'served'] as const) {
      assert.deepEqual(forbiddenInBundle(dir, shell), ['models', 'test-fixtures'], shell)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('no app bundle carries the on-device inference runtime, which runs only on the weights no app carries', () => {
  // The folder the worker points onnxruntime-web at, which scripts/copy-ort-wasm.mjs fills in public/.
  assert.equal(ON_DEVICE_RUNTIME.dir, 'ort')
  assert.match(readFileSync(join(ROOT, 'src/inference/lfm-driver-web.ts'), 'utf8'), /ort\.env\.wasm\.wasmPaths = '\/ort\/'/)
  assert.match(readFileSync(join(ROOT, 'scripts/copy-ort-wasm.mjs'), 'utf8'), /join\(root, 'public', 'ort'\)/)
  // Named as the build of 2026-12-02 named them; the fiducial tag worker, which the scanner runs, is not the runtime.
  const runtime = [
    'ort',
    'assets/ort-wasm-simd-threaded.jsep-B5gdmGHs.wasm',
    'assets/ort.webgpu.bundle.min-BrjkzDXG.mjs',
    'assets/slimsam.worker-Ag_4-Tkf.js',
    'assets/webgpu.worker-BEr3K6cI.js',
  ]
  const dir = scratch({
    'index.html': '',
    'ort/ort-wasm-simd-threaded.jsep.wasm': '',
    'ort/ort-wasm-simd-threaded.jsep.mjs': '',
    'assets/main-CXYkyU8V.js': '',
    'assets/tag-worker-a0oB9mn7.js': '',
    'assets/slimsam.worker-Ag_4-Tkf.js': '',
    'assets/webgpu.worker-BEr3K6cI.js': '',
    'assets/ort.webgpu.bundle.min-BrjkzDXG.mjs': '',
    'assets/ort-wasm-simd-threaded.jsep-B5gdmGHs.wasm': '',
  })
  try {
    assert.deepEqual(onDeviceRuntimeIn(dir), runtime)
    for (const shell of ['desktop', 'mobile', 'served'] as const) assert.deepEqual(forbiddenInBundle(dir, shell), runtime, shell)
    assert.deepEqual(forbiddenInBundle(dir, 'mobile', 'webxr'), runtime, 'nor the WebXR-only build')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  // The build removes it before it checks the bundle, and makes the notices without its package.
  const build = readFileSync(join(ROOT, 'scripts/native/build-web.mjs'), 'utf8').replace(/\r\n/g, '\n')
  const body = build.slice(build.indexOf('export function buildShellWeb'))
  assert.match(body, /const onDevice = onDeviceRuntimeIn\(outDir\)\n {2}for \(const name of onDevice\) rmSync\(join\(outDir, name\), \{ recursive: true, force: true \}\)/)
  assert.ok(body.indexOf('onDeviceRuntimeIn(outDir)') < body.indexOf('forbiddenInBundle(outDir, shell, runtime)'))
  assert.match(body, /const modules = modulesForNotices\(JSON\.parse\(readFileSync\(report, 'utf8'\)\)\.modules\)/)
  const [ort, three, router] = [
    join(ROOT, 'node_modules/onnxruntime-web/dist/ort.webgpu.bundle.min.mjs'),
    join(ROOT, 'node_modules/three/build/three.module.js'),
    join(ROOT, 'src/inference/router.ts'),
  ]
  assert.deepEqual(modulesForNotices([ort, three, router]), [three, router], 'the worker build lists onnxruntime-web, which the app does not carry')
  // The app's router reads the variable this build sets, so an app never offers the path (tests/unit/node/inference_router.test.ts).
  assert.match(body, /VITE_DISABLE_PWA: '1'/)
  const routerSource = readFileSync(router, 'utf8').replace(/\r\n/g, '\n')
  assert.match(routerSource, /export const ON_DEVICE_IN_BUILD = !import\.meta\.env\?\.VITE_DISABLE_PWA\n/)
  assert.match(routerSource, /private _spawnWorker\(\): void \{\n(?: {4}\/\/.*\n)* {4}if \(!ON_DEVICE_IN_BUILD\) return\n/,
    'returning on the build constant lets the bundler drop the worker from the main chunk, or missingReferences stops the build')
})

test('trimming SlimSAM catches an editor that still points to the web-only worker', () => {
  const dir = scratch({
    'viewer.html': '<script type="module" src="/assets/viewer-a1.js"></script>',
    'assets/viewer-a1.js': 'new Worker(new URL(`/assets/slimsam.worker-C_r3.js`,``+import.meta.url),{type:`module`})',
    'assets/slimsam.worker-C_r3.js': '',
  })
  try {
    assert.deepEqual(missingReferences(dir), [])
    for (const file of onDeviceRuntimeIn(dir)) rmSync(join(dir, file))
    assert.deepEqual(missingReferences(dir), [['assets/viewer-a1.js', 'assets/slimsam.worker-C_r3.js']])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the app notices list no onnxruntime-web, which no app carries', {
  skip: existsSync(join(ROOT, 'node_modules/three')) ? false : 'three is not installed (run npm ci)',
}, () => {
  type Generated = { components: Array<{ name: string }> }
  const notices = (bundleNotices as unknown as (options: { shell: 'desktop'; bundledModules: string[]; targets: string[] }) => Generated)(
    { shell: 'desktop', bundledModules: [], targets: [] })
  assert.ok(notices.components.some((c) => c.name.startsWith('Draco 3D decoder')), 'control: the vendored components are listed')
  assert.deepEqual(notices.components.filter((c) => /onnxruntime/i.test(c.name)).map((c) => c.name), [])
})

test('the build stops on a file that a page or a script of the bundle names and the bundle does not hold', () => {
  const dir = scratch({
    'index.html': [
      '<link rel="icon" href="/icon-192.png"><link rel="modulepreload" crossorigin href="/assets/three-a1.js">',
      '<script type="module" crossorigin src="/assets/main-a1.js"></script>',
      '<a href="/viewer.html?world=default">editor</a>',
      // Not files of the bundle: the app's routes, another origin, a fragment, a data: URL.
      '<a href="/editor">x</a><a href="/">x</a><a href="/?ar=webxr&amp;xrscene=on">x</a><a href="/authenticate/oidc?redirect=/editor">x</a>',
      '<a href="https://scan.example/x.js">x</a><a href="#">x</a><img src="data:image/png;base64,AAAA">',
      // A path a script builds at run time is not seen.
      "<script>const s = document.createElement('script'); s.src = '/test-fixtures/xr8-mock.js'</script>",
    ].join('\n'),
    'viewer.html': '<script type="module" crossorigin src="/assets/viewer-a1.js"></script>',
    'icon-192.png': '',
    'assets/main-a1.js': [
      'import{t as e}from"./three-a1.js";',
      'const w=()=>new Worker(new URL(`/assets/webgpu.worker-a1.js`,``+import.meta.url),{type:`module`});',
      'const c=()=>import(`./clip-recorder-a1.js`);',
      '__vite__mapDeps.f=["assets/clip-upload-a1.js"];',
      // A key of a WebAssembly import object, not an import.
      'const imports={"./spark_rs_bg.js":{}};',
    ].join(''),
    'assets/viewer-a1.js': 'import"./three-a1.js";',
    'assets/three-a1.js': '',
    'assets/clip-recorder-a1.js': '',
    'assets/clip-upload-a1.js': '',
    'assets/webgpu.worker-a1.js': '',
    'assets/style-a1.css': '.a{background:url(/assets/marker-a1.png)}.b{behavior:url(#default#VML)}',
    'assets/marker-a1.png': '',
  })
  try {
    assert.deepEqual(missingReferences(dir), [], 'everything named is there')
    // The worker left out while the main chunk still names it, as a build would leave it if the bundler kept the URL.
    rmSync(join(dir, 'assets/webgpu.worker-a1.js'))
    assert.deepEqual(missingReferences(dir), [['assets/main-a1.js', 'assets/webgpu.worker-a1.js']])
    rmSync(join(dir, 'assets/three-a1.js'))
    rmSync(join(dir, 'assets/marker-a1.png'))
    rmSync(join(dir, 'icon-192.png'))
    rmSync(join(dir, 'viewer.html'))
    assert.deepEqual(missingReferences(dir), [
      ['assets/main-a1.js', 'assets/three-a1.js'],
      ['assets/main-a1.js', 'assets/webgpu.worker-a1.js'],
      ['assets/style-a1.css', 'assets/marker-a1.png'],
      ['assets/viewer-a1.js', 'assets/three-a1.js'],
      ['index.html', 'icon-192.png'],
      ['index.html', 'assets/three-a1.js'],
      ['index.html', 'viewer.html'],
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  // buildShellWeb fails on any, once the bundle has been trimmed and before its notices are written.
  const build = readFileSync(join(ROOT, 'scripts/native/build-web.mjs'), 'utf8').replace(/\r\n/g, '\n')
  const body = build.slice(build.indexOf('export function buildShellWeb'))
  assert.match(body, /const dangling = missingReferences\(outDir\)\n {2}if \(dangling\.length\) \{\n {4}fail\(/)
  assert.ok(body.indexOf('onDeviceRuntimeIn(outDir)') < body.indexOf('missingReferences(outDir)'))
  assert.ok(body.indexOf('missingReferences(outDir)') < body.indexOf('bundleNotices('))
})

test("the desktop app's own bundle may not hold the AR engine; no bundle may hold the PWA files", () => {
  const dir = scratch({
    'index.html': '', 'viewer.html': '', 'xr.js': '', 'xr-slam.js': '', 'resources/media-worker.js': '', 'sw.js': '',
  })
  try {
    assert.deepEqual(ENGINE_FILES, ['xr.js', 'xr-slam.js', 'xr-face.js', 'resources'])
    assert.deepEqual(PWA_FILES, ['sw.js', 'manifest.json'])
    assert.deepEqual(forbiddenInBundle(dir, 'desktop'), ['sw.js', 'xr.js', 'xr-slam.js', 'resources'])
    assert.deepEqual(forbiddenInBundle(dir, 'mobile'), ['sw.js'], 'the Android app ships the engine, which it runs')
    assert.deepEqual(forbiddenInBundle(dir, 'served'), ['sw.js'], 'and so does the scanner the desktop app serves to phones')
    assert.deepEqual(forbiddenInBundle(dir, 'mobile', '8thwall'), ['sw.js'], 'and so does its 8th Wall variant')
    assert.deepEqual(forbiddenInBundle(dir, 'mobile', 'webxr'), ['sw.js', 'xr.js', 'xr-slam.js', 'resources'],
      'the WebXR-only build may not hold the engine either')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('which bundles carry the engine and which builds ship it: the build script and the pages keep one rule', () => {
  const cases = [
    { shell: 'mobile', runtime: null, bundled: true, shipped: true },
    { shell: 'mobile', runtime: '8thwall', bundled: true, shipped: true },
    { shell: 'mobile', runtime: 'webxr', bundled: false, shipped: false },
    // The desktop app's own pages never run it, but the app carries it in the scanner it serves to phones.
    { shell: 'desktop', runtime: null, bundled: false, shipped: true },
    { shell: 'served', runtime: null, bundled: true, shipped: true },
  ] as const
  for (const { shell, runtime, bundled, shipped } of cases) {
    const name = `${shell} ${runtime ?? 'default'}`
    assert.equal(bundlesEngine(shell, runtime), bundled, `${name}: the bundle`)
    assert.equal(engineInBundle(shell === 'desktop', runtime), bundled, `${name}: the page`)
    assert.equal(shipsEngine(shell, runtime), shipped, `${name}: the notices files`)
    assert.equal(engineShipped(runtime), shipped, `${name}: the app's Legal notices`)
  }
})

test("the mobile build stops on an XR Engine that is not Niantic's bytes, as a converted Windows checkout would ship", () => {
  const dir = mkdtempSync(join(tmpdir(), 'native-build-'))
  try {
    for (const file of Object.keys(ENGINE_SHA256)) {
      mkdirSync(join(dir, file, '..'), { recursive: true })
      copyFileSync(join(ROOT, 'public', file), join(dir, file))
    }
    assert.deepEqual(engineProblemsInBundle(dir, 'mobile'), [], 'the engine as published')
    writeFileSync(join(dir, 'xr-slam.js'), readFileSync(join(dir, 'xr-slam.js'), 'utf8').replace(/\n/g, '\r\n'))
    assert.deepEqual(engineProblemsInBundle(dir, 'mobile').map(([file]) => file), ['xr-slam.js'])
    assert.deepEqual(engineProblemsInBundle(dir, 'desktop'), [], 'the desktop bundle carries no engine to check')
    assert.deepEqual(engineProblemsInBundle(dir, 'mobile', 'webxr'), [], 'nor does the WebXR-only build')
    assert.deepEqual(engineProblemsInBundle(dir, 'mobile', '8thwall').map(([file]) => file), ['xr-slam.js'], 'the 8th Wall build is checked')
    // buildShellWeb fails on any of them, once the bundle is built and before its notices are written.
    const build = readFileSync(join(ROOT, 'scripts/native/build-web.mjs'), 'utf8').replace(/\r\n/g, '\n')
    const body = build.slice(build.indexOf('export function buildShellWeb'))
    assert.match(body, /const engine = engineProblemsInBundle\(outDir, shell, runtime\)\n {2}if \(engine\.length\) \{\n {4}fail\(/)
    assert.ok(body.indexOf('engineProblemsInBundle(outDir, shell, runtime)') < body.indexOf('bundleNotices('))
    // The runtime it checks for is the one the vite step bakes: the option, or else the environment's.
    assert.match(body, /const runtime = arRuntime \?\? process\.env\.VITE_AR_RUNTIME \?\? null/)
    assert.match(body, /engineBundled: shipsEngine\(shell, runtime\)/, 'the notices name the engine only where it is shipped')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the apps carry about 24 MB of the XR Engine that the scanner never asks for; leaving it out waits on the owner (A-07)', () => {
  // The engine's face chunk and models, and the workers of its sky layers (with their model) and of its video recorder.
  const neverAsked = [
    'xr-face.js', 'resources/face-model.tflite', 'resources/face-mesh-model.tflite', 'resources/face-ear-model.tflite',
    'resources/semantics-worker.js', 'resources/semantics-model.tflite', 'resources/media-worker.js',
  ]
  const bytes = neverAsked.reduce((sum, file) => sum + statSync(join(ROOT, 'public', file)).size, 0)
  assert.equal(Math.round(bytes / 1e6), 24, 'docs/targets/ios.md and mobile/README.md give the size')
  // The mobile build keeps them: the licence allows the engine only as Niantic publishes it, and the check of the
  // finished bundle (check-xr-engine.mjs) stops the build when any of these is missing.
  for (const file of neverAsked) assert.ok(file in ENGINE_SHA256, `${file} is one of the files check-xr-engine.mjs requires`)

  // The scanner asks the engine for the SLAM chunk alone, whether it preloads it (index.html) or loads it (eighthwall.ts).
  const sourceFiles = (dir: string): string[] => readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => (
    entry.isDirectory() ? sourceFiles(join(dir, entry.name)) : /\.(ts|js|mjs)$/.test(entry.name) ? [join(dir, entry.name)] : []
  ))
  const pages = ['index.html', 'scanner.html', 'viewer.html', 'webxr.html', 'xr-world.html']
  const code = [...sourceFiles('src'), ...pages].map((file) => readFileSync(join(ROOT, file), 'utf8')).join('\n')
  assert.deepEqual([...new Set([...code.matchAll(/\bloadChunk\(\s*['"`](\w+)['"`]\s*\)/g)].map((match) => match[1]))], ['slam'])
  assert.deepEqual([...new Set([...code.matchAll(/preloadChunks = '(\w+)'|data-preload-chunks="(\w+)"/g)].map((match) => match[1] ?? match[2]))], ['slam'])
  // Nor does it use the modules that would load the rest: the XR8 it declares has no face, sky-layer or recorder controller.
  const eighthwall = readFileSync(join(ROOT, 'src/ar/eighthwall.ts'), 'utf8')
  const declared = eighthwall.slice(eighthwall.indexOf('declare const XR8: {'), eighthwall.indexOf('\n}\n', eighthwall.indexOf('declare const XR8: {')))
  assert.match(declared, /loadChunk\(name: string\)/)
  for (const module of ['FaceController', 'LayersController', 'MediaRecorder']) {
    assert.ok(!declared.includes(module) && !new RegExp(`XR8\\.${module}\\b`).test(code), `the scanner uses XR8.${module}`)
  }
  // In the engine, the face chunk is imported only where loadChunk('face') asks for it.
  const engine = readFileSync(join(ROOT, 'public/xr.js'), 'utf8')
  assert.match(engine, /if\("face"===e\)\{if\(g\.FaceController\)return;const e=yield import\(A\+"xr-face\.js"\)/)
  assert.equal(engine.split('xr-face.js').length - 1, 1, 'and nowhere else')
})

test('no shell bundle carries the dev pages, which no page of the app links to (FN-164)', () => {
  assert.deepEqual(Object.keys(DEV_PAGES).sort(), ['404.html', 'ar-ground-anchor.html', 'ar-hittest-sphere.html', 'camera-check.html', 'compass-bench.html', 'smoke.html'])
  // Each is a page of the tree the web build can copy or make: a root page (a Vite input) or a file of public/.
  for (const page of Object.keys(DEV_PAGES)) {
    assert.ok(existsSync(join(ROOT, page)) || existsSync(join(ROOT, 'public', page)), `${page} is neither a root page nor a file of public/`)
  }
  // And no page the app ships links to one.
  for (const entry of ['index.html', 'scanner.html', 'viewer.html', 'webxr.html', 'xr-world.html']) {
    const html = readFileSync(join(ROOT, entry), 'utf8')
    for (const page of Object.keys(DEV_PAGES)) assert.ok(!html.includes(`href="/${page}"`) && !html.includes(`href="${page}"`), `${entry} links to ${page}`)
  }
  const dir = scratch({ 'index.html': '', 'smoke.html': '', 'ar-hittest-sphere.html': '', '404.html': '' })
  try {
    for (const shell of ['desktop', 'mobile'] as const) {
      assert.deepEqual(forbiddenInBundle(dir, shell), ['ar-hittest-sphere.html', 'smoke.html', '404.html'], shell)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the phone apps leave out the headset pages and their chunks; the WebXR-only headset build and the other shells keep them', () => {
  assert.deepEqual(HEADSET_PAGES, ['quest.html', 'xr-world.html'])
  assert.deepEqual(
    [['mobile', null], ['mobile', '8thwall'], ['mobile', 'webxr'], ['desktop', null], ['served', null]].map(([shell, runtime]) => leavesOutHeadsetPages(shell!, runtime)),
    [true, true, false, false, false],
  )
  const dir = scratch({ 'index.html': '', 'quest.html': '', 'xr-world.html': '' })
  try {
    assert.deepEqual(forbiddenInBundle(dir, 'mobile'), ['quest.html', 'xr-world.html'])
    assert.deepEqual(forbiddenInBundle(dir, 'mobile', 'webxr').filter((name) => HEADSET_PAGES.includes(name)), [])
    assert.deepEqual(forbiddenInBundle(dir, 'desktop'), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  // Their script chunks are left out too: the Vite inputs go with the same switch, which the build sets.
  const config = readFileSync(join(ROOT, 'vite.config.ts'), 'utf8')
  assert.match(config, /\.\.\.\(process\.env\.NATIVE_NO_HEADSET_PAGES \? \{\} : \{\s*quest: [^\n]*'quest\.html'\),\s*xrWorld: [^\n]*'xr-world\.html'\),\s*\}\)/)
  const build = readFileSync(join(ROOT, 'scripts/native/build-web.mjs'), 'utf8').replace(/\r\n/g, '\n')
  assert.match(build, /leavesOutHeadsetPages\(shell, runtime\) \? \{ NATIVE_NO_HEADSET_PAGES: '1' \} : \{\}/)
  // And no page the app keeps links to one.
  for (const entry of ['index.html', 'scanner.html', 'viewer.html', 'webxr.html']) {
    const html = readFileSync(join(ROOT, entry), 'utf8')
    for (const page of HEADSET_PAGES) assert.ok(!html.includes(`href="/${page}`) && !html.includes(`href="${page}`), `${entry} links to ${page}`)
  }
})

test("cap copy and cap sync put the iOS app's own third-party notices into its copy of the web build, and only into iOS's", () => {
  assert.equal(IOS_APP_NOTICES, 'mobile/build/ios/THIRD-PARTY-NOTICES.txt')
  const scripts = JSON.parse(readFileSync(join(ROOT, 'mobile/package.json'), 'utf8')).scripts
  for (const hook of ['capacitor:copy:after', 'capacitor:sync:after']) assert.equal(scripts[hook], 'node scripts/ios-notices.mjs', hook)
  const hook = readFileSync(join(ROOT, 'mobile/scripts/ios-notices.mjs'), 'utf8')
  const dir = scratch({
    'mobile/scripts/ios-notices.mjs': hook,
    'mobile/ios/App/App/public/THIRD-PARTY-NOTICES.txt': 'Android app',
  })
  const web = join(dir, 'mobile/ios/App/App/public/THIRD-PARTY-NOTICES.txt')
  const run = (platform: string) => spawnSync(process.execPath, [join(dir, 'mobile/scripts/ios-notices.mjs')], {
    encoding: 'utf8',
    env: { ...process.env, CAPACITOR_PLATFORM_NAME: platform },
  })
  try {
    assert.equal(run('ios').status, 1, 'with no iOS notices built, the sync stops rather than keep the Android ones')
    assert.equal(readFileSync(web, 'utf8'), 'Android app')
    mkdirSync(join(dir, 'mobile/build/ios'), { recursive: true })
    writeFileSync(join(dir, IOS_APP_NOTICES), 'iOS app')
    assert.equal(run('android').status, 0)
    assert.equal(readFileSync(web, 'utf8'), 'Android app', 'the Android copy is left as it is')
    assert.equal(run('ios').status, 0)
    assert.equal(readFileSync(web, 'utf8'), 'iOS app')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the 8th Wall variant is a mobile build with --ar-runtime=8thwall, and a misspelt option stops the build (FN-163)', () => {
  assert.deepEqual(AR_RUNTIMES, ['8thwall', 'webxr'], 'the two values buildForcedRuntime (src/ar/runtime-select.ts) acts on')
  assert.deepEqual(parseBuildArgs(['mobile']), { shell: 'mobile', arRuntime: null })
  assert.deepEqual(parseBuildArgs(['mobile', '--ar-runtime=8thwall']), { shell: 'mobile', arRuntime: '8thwall' })
  assert.throws(() => parseBuildArgs(['mobile', '--ar-runtime=native']), /runtimes a build can force are 8thwall, webxr/)
  assert.throws(() => parseBuildArgs(['mobile', '--ar=8thwall']), /unknown argument/)
  assert.throws(() => parseBuildArgs(['desktop', '--ar-runtime=8thwall']), /mobile shell only/)
  // The mobile shell's scripts build it, and the mobile workflow builds its APK.
  const scripts = JSON.parse(readFileSync(join(ROOT, 'mobile/package.json'), 'utf8')).scripts
  assert.equal(scripts['build:web:8thwall'], 'node ../scripts/native/build-web.mjs mobile --ar-runtime=8thwall')
  assert.equal(scripts['build:8thwall'], 'npm run build:web:8thwall && npm run sync')
  assert.match(readFileSync(join(ROOT, '.github/workflows/mobile-build.yml'), 'utf8'), /npm run build:web:8thwall --prefix mobile/)
})

test('the WebXR-only variant (XREAL Aura, PICO) is a mobile build with --ar-runtime=webxr, synced into the Android project alone', () => {
  assert.deepEqual(parseBuildArgs(['mobile', '--ar-runtime=webxr']), { shell: 'mobile', arRuntime: 'webxr' })
  assert.throws(() => parseBuildArgs(['desktop', '--ar-runtime=webxr']), /mobile shell only/)
  const scripts = JSON.parse(readFileSync(join(ROOT, 'mobile/package.json'), 'utf8')).scripts
  assert.equal(scripts['build:web:webxr'], 'node ../scripts/native/build-web.mjs mobile --ar-runtime=webxr')
  assert.equal(scripts['build:webxr'], 'npm run build:web:webxr && cap sync android', 'its devices run Android, so the iOS project never gets this bundle')
  // The mobile workflow builds its APK, from that bundle, and checks the engine was left out before Gradle runs.
  const workflow = readFileSync(join(ROOT, '.github/workflows/mobile-build.yml'), 'utf8').replace(/\r\n/g, '\n')
  const job = workflow.slice(workflow.indexOf('\n  android-webxr:\n'), workflow.indexOf('\n  ios:\n'))
  assert.match(job, /npm run build:web:webxr --prefix mobile\n\s+cd mobile && npx cap sync android/)
  assert.ok(job.includes(`for f in ${ENGINE_FILES.join(' ')}; do`), 'the job checks each of ENGINE_FILES')
  assert.ok(job.indexOf('for f in xr.js') < job.indexOf('./gradlew assembleDebug'), 'before the APK is built')
  assert.match(job, /name: scan-android-webxr-debug-apk/)
})
