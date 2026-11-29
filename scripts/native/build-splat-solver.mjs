#!/usr/bin/env node
/**
 * Builds "Solve on this Mac": the scan-splat-solve command of mobile/ios/SplatKit, into desktop/src-tauri/binaries,
 * which desktop/src-tauri/tauri.macos.conf.json puts in the macOS app (the command in Contents/MacOS, its two resource
 * bundles in Contents/Resources). Run by the macOS app's beforeBuildCommand; for `tauri dev`, run it once.
 *
 *   node scripts/native/build-splat-solver.mjs
 *
 * Needs macOS with Xcode and its Metal toolchain (`xcodebuild -downloadComponent MetalToolchain`): MLX's Metal library
 * is only built by Xcode. Elsewhere it does nothing. The command is Apple silicon only (MLX needs it), so a universal
 * app carries it for its arm64 half; the app offers the solve on Apple silicon alone. The package versions are the ones
 * Package.resolved pins.
 */
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const PACKAGE_DIR = join(ROOT, 'mobile', 'ios', 'SplatKit')
export const OUT_DIR = join(ROOT, 'desktop', 'src-tauri', 'binaries')
export const DERIVED_DATA = join(ROOT, 'desktop', 'build', 'splat-solver')
export const SOLVER = 'scan-splat-solve'
/** The resource bundles the command loads: the trainer's Slang kernels and MLX's Metal library. */
export const RESOURCE_BUNDLES = ['SplatKit_Trainer.bundle', 'mlx-swift_Cmlx.bundle']

/** The xcodebuild arguments: the pinned packages, arm64 alone, no signing identity (the app is signed ad-hoc). */
export function xcodebuildArguments(derivedData = DERIVED_DATA) {
  return [
    '-scheme', SOLVER,
    '-configuration', 'Release',
    '-destination', 'generic/platform=macOS',
    '-derivedDataPath', derivedData,
    '-onlyUsePackageVersionsFromResolvedFile',
    // The scheme Xcode makes for a local package gathers coverage, which instruments (and slows) the command.
    'CLANG_COVERAGE_MAPPING=NO',
    'CLANG_ENABLE_CODE_COVERAGE=NO',
    'ARCHS=arm64',
    'ONLY_ACTIVE_ARCH=NO',
    'build',
  ]
}

function fail(message) {
  console.error(`[splat solver] ${message}`)
  process.exit(1)
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options })
  if (result.status !== 0) fail(`${command} ${args.join(' ')} failed (${result.status ?? result.signal})`)
}

function sizeOf(path) {
  const stat = statSync(path)
  if (!stat.isDirectory()) return stat.size
  return readdirSync(path).reduce((total, entry) => total + sizeOf(join(path, entry)), 0)
}

export function buildSplatSolver() {
  if (process.platform !== 'darwin') {
    console.log('[splat solver] not macOS: the app is built without it')
    return
  }
  if (spawnSync('xcrun', ['metal', '--version'], { stdio: 'ignore' }).status !== 0) {
    fail('the Metal toolchain is missing: run `xcodebuild -downloadComponent MetalToolchain` once, then build again')
  }
  run('xcodebuild', ['-quiet', ...xcodebuildArguments()], { cwd: PACKAGE_DIR })
  const products = join(DERIVED_DATA, 'Build', 'Products', 'Release')
  const built = readdirSync(products).filter((name) => name.endsWith('.bundle')).sort()
  const unknown = built.filter((name) => !RESOURCE_BUNDLES.includes(name))
  if (unknown.length) {
    fail(`the build made ${unknown.join(', ')}, which the app would not carry: add it to RESOURCE_BUNDLES and to `
      + 'bundle.macOS.files in desktop/src-tauri/tauri.macos.conf.json')
  }
  for (const name of [SOLVER, ...RESOURCE_BUNDLES]) {
    if (!existsSync(join(products, name))) fail(`the build made no ${name} in ${products}`)
  }
  rmSync(OUT_DIR, { recursive: true, force: true })
  mkdirSync(OUT_DIR, { recursive: true })
  for (const name of [SOLVER, ...RESOURCE_BUNDLES]) cpSync(join(products, name), join(OUT_DIR, name), { recursive: true })
  const solver = join(OUT_DIR, SOLVER)
  // Local symbols are nothing the command needs; stripping breaks the linker's signature, so sign again: ad-hoc, with the
  // hardened runtime, as Tauri signs the app it goes into.
  run('strip', ['-x', solver])
  run('codesign', ['--force', '--sign', '-', '--options', 'runtime', '--timestamp=none', solver])
  chmodSync(solver, 0o755)
  // Exit 3 is a machine that cannot solve (a CI runner's virtual GPU): the build still stands.
  const check = spawnSync(solver, ['--check'], { encoding: 'utf8' })
  if (check.status !== 0 && check.status !== 3) fail(`the built solver does not run (${check.status ?? check.signal}): ${check.stderr}`)
  console.log(`[splat solver] ${check.stdout.trim()}`)
  console.log(`[splat solver] ${OUT_DIR}: ${[SOLVER, ...RESOURCE_BUNDLES]
    .map((name) => `${name} ${(sizeOf(join(OUT_DIR, name)) / 1e6).toFixed(1)} MB`).join(', ')}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) buildSplatSolver()
