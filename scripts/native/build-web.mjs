#!/usr/bin/env node
/**
 * The web build a native shell ships: `node scripts/native/build-web.mjs desktop|mobile|served [--ar-runtime=8thwall|webxr]`.
 *
 * Both shells bundle the Scan web app rather than loading a page from a server. This is that
 * build, run by desktop/src-tauri/tauri.conf.json (beforeBuildCommand) and mobile/package.json
 * (build:web), the same way on Windows, macOS and Linux.
 *
 * `desktop` also makes `served`: the scanner the desktop app serves to phones over HTTPS
 * (desktop/src-tauri/src/phone_server.rs, bundled as the app's `web/` resources). It is the web client
 * for a phone's browser, so it carries the 8th Wall engine, names no API server (the pages ask the
 * desktop app, which passes requests on) and, like the apps, has no PWA. The steps:
 *
 *   1. VITE_API_BASE may be unset: the app then asks for the person's Scan server. When it is
 *      set it must be an https origin (mobile/scripts/check-api-base.mjs).
 *   2. No .env file may set a VITE_ variable. Vite would bake it into the bundle, and a native
 *      build must carry no developer's address, key or secret.
 *   3. tsc --noEmit, then vite build with VITE_DISABLE_PWA=1 (no service worker and no manifest,
 *      see pwaSwitch() in vite.config.ts) into desktop/dist, mobile/www or desktop/served-web.
 *   4. The desktop app is the editor and viewer, with no AR capture, so its own bundle leaves out the
 *      8th Wall engine: xr.js, xr-slam.js, xr-face.js and resources/. The scanner it serves to phones
 *      carries it, so the desktop app's notices name it (shipsEngine).
 *   5. No app bundles what NATIVE_EXCLUDED lists. public/ is copied whole, and a developer's
 *      public/models (the on-device model weights, whose licence is unchecked) would otherwise
 *      ride along into an installer or an APK. Nor the DEV_PAGES: device-test pages that no page of
 *      the app links to, served by the dev server for a phone's browser. Nor the on-device inference
 *      runtime (ON_DEVICE_RUNTIME: ort/ and the WebGPU worker's files in assets/, about 55 MB), which
 *      runs only on those weights; src/inference/router.ts never offers it in an app build.
 *   5a. `--ar-runtime=8thwall` builds the Android app's 8th Wall variant: VITE_AR_RUNTIME=8thwall for
 *      the vite step (src/ar/runtime-select.ts, buildForcedRuntime), so the scanner starts on the 8th
 *      Wall engine and never on the native runtime. Mobile only: the desktop app has no AR. The
 *      variable may also come from the environment, as before; the build says which runtime it bakes.
 *   5b. `--ar-runtime=webxr` builds the Android app's WebXR-only variant (docs/targets/android-webxr.md):
 *      VITE_AR_RUNTIME=webxr, so the scanner starts on WebXR alone and never on the native runtime or
 *      the engine. Like the desktop bundle, it leaves the 8th Wall engine out, and its notices with it
 *      (bundlesEngine): no page of that build loads it (index.html reads the forced runtime from the
 *      meta tag vite.config.ts writes).
 *   5c. The mobile bundle, unless built so, leaves out the headset pages (HEADSET_PAGES), /quest.html and
 *      /xr-world.html, which no page of the app links to and a phone cannot run, and their script chunks
 *      (vite.config.ts, NATIVE_NO_HEADSET_PAGES). The WebXR-only variant is a headset's APK and keeps them.
 *   6. The bundle gets THIRD-PARTY-NOTICES.txt, generated from the lockfiles for exactly what it
 *      contains (scripts/native/third-party-notices.mjs; the desktop app's also name what it serves to
 *      phones), and LICENSE.txt. The vite step is told so (VITE_THIRD_PARTY_NOTICES), so Legal notices offers the
 *      list; Scan Web's own build has none and leaves it out. The mobile bundle also gets
 *      THIRD-PARTY-NOTICES-IOS.txt, for what only the iOS app compiles in (mobile/ios/SplatKit). The app's Legal notices
 *      view shows both. The same notices go to <shell>/build/third-party-notices.json, which the
 *      release workflow merges into the release asset. The mobile bundle's THIRD-PARTY-NOTICES.txt is the
 *      Android app's; the iOS app's, with the iOS runtime in place of the Android libraries, goes to
 *      mobile/build/ios/, and mobile/scripts/ios-notices.mjs puts it into the iOS app on cap copy and sync.
 *   6a. The mobile bundle also gets webview-update.html (mobile/), the page the app shows on a phone whose
 *      WebView is older than the web build is written for.
 *   7. The bundle is checked for what must not be in it, and for files its pages and scripts name
 *      that it does not hold (missingReferences). A bundle with the engine must also carry the XR
 *      Engine exactly as Niantic publishes it (scripts/native/check-xr-engine.mjs): a Windows clone
 *      made before .gitattributes holds converted copies in public/, which the build would ship.
 *      Then its contents are listed.
 */
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, posix, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { apiBaseProblem } from '../../mobile/scripts/check-api-base.mjs'
import { ENGINE_PACKAGE, engineProblems } from './check-xr-engine.mjs'
import { IOS_NOTICES_NAME, bundleNotices, iosNotices, packageOfModule, renderNotices, rustTargets } from './third-party-notices.mjs'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** Where each bundle goes. */
export const OUT_DIRS = { desktop: 'desktop/dist', mobile: 'mobile/www', served: 'desktop/served-web' }

/** Where each bundle's notices JSON and module list go: git-ignored build/ folders, never inside the bundle. */
export const BUILD_DIRS = { desktop: 'desktop/build', mobile: 'mobile/build', served: 'desktop/build/served' }

/** The notices of the iOS app's copy of the mobile bundle, which mobile/scripts/ios-notices.mjs puts into it. */
export const IOS_APP_NOTICES = 'mobile/build/ios/THIRD-PARTY-NOTICES.txt'

/** The licence files every bundle carries at its root. The Legal notices view reads them. */
export const NOTICE_FILES = ['THIRD-PARTY-NOTICES.txt', 'LICENSE.txt']

/** The page the mobile app shows when its WebView is too old (mobile/capacitor.config.ts, server.errorPath). */
export const WEBVIEW_UPDATE_PAGE = 'webview-update.html'

/** The AR engine. The desktop app's own bundle leaves it out: the editor and viewer never load it. So does a build that forces WebXR. */
export const ENGINE_FILES = ['xr.js', 'xr-slam.js', 'xr-face.js', 'resources']

/** The PWA files pwaSwitch() removes when VITE_DISABLE_PWA is set. A shell cannot use them. */
export const PWA_FILES = ['sw.js', 'manifest.json']

/**
 * What no app bundle carries, though the web build copies it out of public/ when it is there.
 * Keys are paths in the bundle; values say why.
 */
export const NATIVE_EXCLUDED = {
  'models': 'the LFM2.5-VL-1.6B-ONNX weights download_models.py fetches into public/models (git-ignored, about '
    + '2.2 GB). Their licence (LiquidAI lfm1.0) has not been checked for redistribution, so no app ships them.',
  'real-camera-artifacts': 'screenshots from device test runs, kept for the test docs. They are not app assets, '
    + 'and they show a test machine\'s own address bar.',
  'test-fixtures': 'the XR8 mock and a synthetic test image, used only by automated tests.',
}

/**
 * Pages of the web build that no app bundles: device-test and dev-server pages no page of the app links
 * to (FN-164). Keys are paths in the bundle; values say why. The two AR pages are Vite inputs
 * (vite.config.ts); their script chunks stay in assets/, unreferenced, until the config leaves them out
 * of a native build.
 */
export const DEV_PAGES = {
  'ar-hittest-sphere.html': 'an 8th Wall hit-test diagnostic. It loads XRExtras and the landing page from jsDelivr, which the desktop CSP refuses and the shells never load.',
  'ar-ground-anchor.html': 'an 8th Wall ground-anchor diagnostic, loading from jsDelivr like ar-hittest-sphere.html.',
  'camera-check.html': 'a camera check for a phone browser, opened from the dev server.',
  'compass-bench.html': "the compass survey page of docs/testing/DEVICE_TESTING.md, opened in a phone's browser.",
  'smoke.html': "the dev server's triage page. It calls server routes on its own origin, which in a shell is the app, and posts a fixture the shell bundle leaves out.",
  '404.html': "the static site's not-found page. A shell serves its own bundle and never shows it.",
}

/**
 * The headset pages: the Meta Quest Browser's entry to the scanner and the headset's world editor. No page of the phone
 * apps links to them, and a phone has no headset to run them on, so the mobile bundle leaves them out, unless it is built
 * to run WebXR alone: that APK is for headsets (XREAL Aura, PICO).
 */
export const HEADSET_PAGES = ['quest.html', 'xr-world.html']

/** Whether a build leaves the headset pages out (HEADSET_PAGES). */
export function leavesOutHeadsetPages(shell, arRuntime = null) {
  return shell === 'mobile' && arRuntime !== 'webxr'
}

/**
 * The WebGPU and SlimSAM workers use onnxruntime-web and its WebAssembly in ort/ (scripts/copy-ort-wasm.mjs)
 * and assets/. They run only on the model weights,
 * which no app carries (NATIVE_EXCLUDED, models), so no app could use it, and every app build leaves it out: about
 * 55 MB, more than half of the mobile bundle. src/inference/router.ts (ON_DEVICE_IN_BUILD) never offers it in an app
 * build, and the app's main chunk names no worker. `dir` is its folder in the bundle; `assets` match the hashed names
 * Vite gives its files in assets/; `packages` are the npm packages only the runtime brings, which the app's notices
 * then leave out with it.
 */
export const ON_DEVICE_RUNTIME = {
  dir: 'ort',
  assets: [/^(?:webgpu|slimsam)\.worker-[\w-]+\.js$/, /^ort\.webgpu\.bundle\.min-[\w-]+\.mjs$/, /^ort-wasm-simd-threaded[\w.-]*\.wasm$/],
  packages: ['onnxruntime-web'],
}

/**
 * The module ids the notices are made from: the build's list, less the modules of ON_DEVICE_RUNTIME's packages. The
 * list holds the worker's build too (vite.config.ts, bundleReport), though no app carries its files.
 */
export function modulesForNotices(modules) {
  return modules.filter((id) => !ON_DEVICE_RUNTIME.packages.includes(packageOfModule(id)))
}

/** The on-device runtime's files in a bundle, as relative paths (ON_DEVICE_RUNTIME). */
export function onDeviceRuntimeIn(outDir) {
  const assets = join(outDir, 'assets')
  const files = existsSync(assets) ? readdirSync(assets).filter((name) => ON_DEVICE_RUNTIME.assets.some((pattern) => pattern.test(name))) : []
  return [
    ...(existsSync(join(outDir, ON_DEVICE_RUNTIME.dir)) ? [ON_DEVICE_RUNTIME.dir] : []),
    ...files.sort().map((name) => `assets/${name}`),
  ]
}

/** The AR runtimes a native build may force, as VITE_AR_RUNTIME (src/ar/runtime-select.ts, buildForcedRuntime). */
export const AR_RUNTIMES = ['8thwall', 'webxr']

/**
 * Whether a bundle carries the 8th Wall engine, for the runtime the build forces (or null). The mobile app and
 * the scanner the desktop app serves to phones run it; the desktop app's own bundle and a build made to run
 * WebXR alone leave it out. src/ar/engine-state.ts (engineInBundle) is the same rule as a page sees it.
 */
export function bundlesEngine(shell, arRuntime = null) {
  return shell !== 'desktop' && arRuntime !== 'webxr'
}

/**
 * Whether what is built ships the engine at all, so its notices must name it: a bundle that carries it, and the
 * desktop app, which carries it in the scanner it serves to phones. src/ar/engine-state.ts (engineShipped) is the
 * same rule as the app's Legal notices see it.
 */
export function shipsEngine(shell, arRuntime = null) {
  return shell === 'desktop' || bundlesEngine(shell, arRuntime)
}

/**
 * The shell and options from the command line: `desktop|mobile [--ar-runtime=<name>]`. Throws on an
 * argument it does not know, so a misspelt option never builds the default variant under the wrong name.
 */
export function parseBuildArgs(argv) {
  const [shell, ...rest] = argv
  const options = { shell, arRuntime: null }
  for (const arg of rest) {
    const match = /^--ar-runtime=(.*)$/.exec(arg)
    if (!match) throw new Error(`unknown argument "${arg}": the only option is --ar-runtime=<${AR_RUNTIMES.join('|')}>`)
    if (!AR_RUNTIMES.includes(match[1])) throw new Error(`--ar-runtime=${match[1]}: the runtimes a build can force are ${AR_RUNTIMES.join(', ')}`)
    if (shell !== 'mobile') throw new Error('--ar-runtime is for the mobile shell only: the desktop app has no AR')
    options.arRuntime = match[1]
  }
  return options
}

/** The .env files `vite build` reads (mode production). */
const ENV_FILES = ['.env', '.env.local', '.env.production', '.env.production.local']

/** The VITE_ variables a .env file in `dir` would put into a build: `[file, name]` pairs. */
export function viteVariablesInEnvFiles(dir = ROOT) {
  const found = []
  for (const file of ENV_FILES) {
    const path = join(dir, file)
    if (!existsSync(path)) continue
    for (const match of readFileSync(path, 'utf8').matchAll(/^\s*(?:export\s+)?(VITE_[A-Za-z0-9_]+)\s*=/gm)) {
      found.push([file, match[1]])
    }
  }
  return found
}

/** What a finished bundle must not contain, as relative paths that exist in it. */
export function forbiddenInBundle(outDir, shell, arRuntime = null) {
  const names = [...PWA_FILES, ...Object.keys(NATIVE_EXCLUDED), ...Object.keys(DEV_PAGES), ...(bundlesEngine(shell, arRuntime) ? [] : ENGINE_FILES),
    ...(leavesOutHeadsetPages(shell, arRuntime) ? HEADSET_PAGES : [])]
  return [...names.filter((name) => existsSync(join(outDir, name))), ...onDeviceRuntimeIn(outDir)]
}

/**
 * The files a bundle's pages and scripts name that it does not hold, as `[file, reference]` pairs: what the app
 * would fail to load. It reads what the build writes, the pages at the root and the scripts and stylesheets in
 * assets/: the src and href of a page's elements (a local path with a file extension; routes such as /editor are
 * the app's own), the chunks a script imports (`from"./x.js"`, `import("./x.js")`), and every path into assets/
 * (Vite's preload lists, `new URL("/assets/x.js", import.meta.url)`, a stylesheet's url()). The XR Engine is
 * checked whole by engineProblemsInBundle, and paths a script builds at run time are not seen.
 */
export function missingReferences(outDir) {
  const assets = existsSync(join(outDir, 'assets')) ? readdirSync(join(outDir, 'assets')).filter((name) => /\.(js|mjs|css)$/.test(name)) : []
  const files = [...readdirSync(outDir).filter((name) => name.endsWith('.html')), ...assets.map((name) => `assets/${name}`)]
  const missing = []
  for (const file of files.sort()) {
    const text = readFileSync(join(outDir, file), 'utf8')
    const dir = posix.dirname(file)
    const references = new Set()
    if (file.endsWith('.html')) {
      for (const [, value] of text.matchAll(/\s(?:src|href)=["']([^"']+)["']/g)) {
        // Another origin, a data: or blob: URL, or a fragment.
        if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(value)) continue
        const path = value.replace(/[?#].*$/, '')
        if (/\.\w+$/.test(path)) references.add(path.startsWith('/') ? path.slice(1) : posix.join(dir, path))
      }
    } else if (!file.endsWith('.css')) {
      for (const [, , path] of text.matchAll(/\b(?:from|import)\s*\(?\s*(["'`])(\.\.?\/[^"'`]+?)\1/g)) references.add(posix.join(dir, path))
    }
    for (const [, path] of text.matchAll(/["'`(]\/?(assets\/[\w.@~-]+\.\w+)/g)) references.add(path)
    for (const reference of references) {
      if (!existsSync(join(outDir, reference))) missing.push([file, reference])
    }
  }
  return missing
}

/**
 * The XR Engine files in a finished bundle that are missing or not Niantic's published bytes, as
 * `[file, problem]` pairs. The desktop app's own bundle and the WebXR-only build carry none.
 */
export function engineProblemsInBundle(outDir, shell, arRuntime = null) {
  return bundlesEngine(shell, arRuntime) ? engineProblems(outDir) : []
}

function sizeOf(path) {
  const stat = statSync(path)
  if (!stat.isDirectory()) return stat.size
  return readdirSync(path).reduce((total, entry) => total + sizeOf(join(path, entry)), 0)
}

function fail(message) {
  console.error(`[native web build] ${message}`)
  process.exit(1)
}

function node(script, args, env) {
  const run = spawnSync(process.execPath, [join(ROOT, script), ...args], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, ...env },
  })
  if (run.status !== 0) fail(`${script} ${args.join(' ')} exited with ${run.status}`)
}

export function buildShellWeb(shell, { arRuntime = null } = {}) {
  const outRel = OUT_DIRS[shell]
  if (!outRel) fail(`unknown shell "${shell}": use one of ${Object.keys(OUT_DIRS).join(', ')}`)
  const outDir = join(ROOT, outRel)
  const runtime = arRuntime ?? process.env.VITE_AR_RUNTIME ?? null
  const chosen = shell === 'served' ? 'chosen at run time (WebXR, with 8th Wall behind it)' : 'chosen at run time (native first in the shell)'
  console.log(`[native web build] ${shell}: AR runtime ${runtime ? `forced to ${runtime} (VITE_AR_RUNTIME)` : chosen}`)

  const problem = apiBaseProblem(process.env.VITE_API_BASE)
  if (problem) fail(problem)
  const baked = viteVariablesInEnvFiles()
  if (baked.length) {
    fail(`refusing to build: ${baked.map(([file, name]) => `${file} sets ${name}`).join(', ')}. `
      + 'A native build must not carry local settings. Move them out of the .env file, or set them in the environment for this build.')
  }

  if (shell === 'mobile' && !existsSync(join(ROOT, 'mobile', 'node_modules', '@capacitor', 'android'))) {
    fail('mobile/node_modules is missing: run npm ci --prefix mobile first. The notices list its Android runtime.')
  }
  const buildDir = join(ROOT, BUILD_DIRS[shell])
  mkdirSync(buildDir, { recursive: true })
  const report = join(buildDir, 'bundle-modules.json')
  rmSync(report, { force: true })

  node('node_modules/typescript/bin/tsc', ['--noEmit'])
  node('node_modules/vite/bin/vite.js', ['build', '--outDir', outRel, '--emptyOutDir'], {
    VITE_DISABLE_PWA: '1',
    NATIVE_BUNDLE_REPORT: report,
    // Every bundle made here gets THIRD-PARTY-NOTICES.txt (below), so its Legal notices offer the list (src/ui/legal-notices.ts).
    VITE_THIRD_PARTY_NOTICES: '1',
    ...(arRuntime ? { VITE_AR_RUNTIME: arRuntime } : {}),
    ...(leavesOutHeadsetPages(shell, runtime) ? { NATIVE_NO_HEADSET_PAGES: '1' } : {}),
    // The served scanner asks the desktop app that served it, whatever server the app itself was built for.
    ...(shell === 'served' ? { VITE_API_BASE: '' } : {}),
  })

  for (const [name, why] of Object.entries(NATIVE_EXCLUDED)) {
    if (!existsSync(join(outDir, name))) continue
    rmSync(join(outDir, name), { recursive: true, force: true })
    console.warn(`[native web build] left out ${name}/: ${why}`)
  }
  for (const name of Object.keys(DEV_PAGES)) rmSync(join(outDir, name), { force: true })
  if (leavesOutHeadsetPages(shell, runtime)) {
    for (const name of HEADSET_PAGES) rmSync(join(outDir, name), { force: true })
  }
  if (!bundlesEngine(shell, runtime)) {
    for (const name of ENGINE_FILES) rmSync(join(outDir, name), { recursive: true, force: true })
    if (shell === 'mobile') console.log(`[native web build] left out the 8th Wall engine: a build forced to ${runtime} never loads it`)
  }
  const onDevice = onDeviceRuntimeIn(outDir)
  for (const name of onDevice) rmSync(join(outDir, name), { recursive: true, force: true })
  if (onDevice.length) console.log(`[native web build] left out the on-device inference runtime (${onDevice.join(', ')}): no app carries the model it runs`)
  const left = forbiddenInBundle(outDir, shell, runtime)
  if (left.length) fail(`${outRel} still contains ${left.join(', ')}`)
  const dangling = missingReferences(outDir)
  if (dangling.length) {
    fail(`${outRel} names files it does not hold, which the app would fail to load: `
      + `${dangling.map(([file, reference]) => `${reference} (in ${file})`).join(', ')}`)
  }
  const engine = engineProblemsInBundle(outDir, shell, runtime)
  if (engine.length) {
    fail(`${outRel} does not carry ${ENGINE_PACKAGE} as Niantic publishes it, and its licence allows no other form: `
      + `${engine.map(([file, problem]) => `${file} (${problem})`).join('; ')}. A checkout that converted line endings `
      + 'is the usual cause: delete public/xr*.js and run `git checkout -- public` (.gitattributes keeps them unconverted).')
  }

  if (!existsSync(report)) fail(`the build wrote no module list to ${report}, so its notices cannot be made`)
  const modules = modulesForNotices(JSON.parse(readFileSync(report, 'utf8')).modules)
  const notices = bundleNotices({
    shell,
    bundledModules: modules,
    targets: shell === 'desktop' ? rustTargets() : [],
    engineBundled: shipsEngine(shell, runtime),
  })
  const version = JSON.parse(readFileSync(join(ROOT, 'desktop', 'package.json'), 'utf8')).version
  writeFileSync(join(outDir, 'THIRD-PARTY-NOTICES.txt'), renderNotices(notices, version))
  if (shell === 'mobile') writeFileSync(join(outDir, IOS_NOTICES_NAME), renderNotices(iosNotices(), version))
  if (shell === 'mobile') {
    // The iOS app's copy of the bundle gets these in place of THIRD-PARTY-NOTICES.txt (mobile/scripts/ios-notices.mjs).
    const ios = bundleNotices({ shell, platform: 'ios', bundledModules: modules, engineBundled: shipsEngine(shell, runtime) })
    mkdirSync(dirname(join(ROOT, IOS_APP_NOTICES)), { recursive: true })
    writeFileSync(join(ROOT, IOS_APP_NOTICES), renderNotices(ios, version))
  }
  if (shell === 'mobile') copyFileSync(join(ROOT, 'mobile', WEBVIEW_UPDATE_PAGE), join(outDir, WEBVIEW_UPDATE_PAGE))
  copyFileSync(join(ROOT, 'LICENSE'), join(outDir, 'LICENSE.txt'))
  writeFileSync(join(buildDir, 'third-party-notices.json'), JSON.stringify(notices))
  console.log(`[native web build] notices: ${notices.components.length} components (${notices.titles.join('; ')})`)

  const entries = readdirSync(outDir).sort()
  const total = entries.reduce((sum, entry) => sum + sizeOf(join(outDir, entry)), 0)
  console.log(`[native web build] ${shell}: ${relative(ROOT, outDir)} holds ${entries.length} entries, ${(total / 1e6).toFixed(1)} MB`)
  for (const entry of entries) console.log(`  ${entry}${statSync(join(outDir, entry)).isDirectory() ? '/' : ''} ${(sizeOf(join(outDir, entry)) / 1e3).toFixed(0)} kB`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let options
  try {
    options = parseBuildArgs(process.argv.slice(2))
  } catch (err) {
    fail(err.message)
  }
  buildShellWeb(options.shell, { arRuntime: options.arRuntime })
  // The desktop app carries the scanner it serves to phones (tauri.conf.json, bundle.resources).
  if (options.shell === 'desktop') buildShellWeb('served')
}
