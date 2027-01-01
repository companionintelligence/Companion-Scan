#!/usr/bin/env node
/**
 * Run `node scripts/native/check-versions.mjs [--tag v0.2.10]` before packaging.
 * Use `--badging <phone|headset|quest|aura|8thwall> badging.txt` on the output of aapt2 dump badging.
 * Server, desktop, Android (phone and WebXR), Quest, Aura, iOS and diagnostics share a version.
 * Android packages and both iOS configurations also share a positive build number.
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

const read = (path) => readFileSync(join(ROOT, path), 'utf8')
const iosProject = 'mobile/ios/App/App.xcodeproj/project.pbxproj'
const questGradle = 'meta/app/build.gradle.kts'
const auraGradle = 'android-xr/scanner/build.gradle.kts'
const mobileGradle = 'mobile/android/app/build.gradle'

function npmVersions(app, source) {
  const prefix = app ? app + "/" : ""
  const manifest = prefix + "package.json"
  const lockfile = prefix + "package-lock.json"
  const lock = JSON.parse(source(lockfile))
  return {
    [manifest]: JSON.parse(source(manifest)).version,
    [lockfile]: lock.version,
    [`${lockfile} (root package)`]: lock.packages?.['']?.version,
  }
}

function gradleVersion(file, source) {
  return source(file).match(/^\s*versionName (?:= )?"([^"]+)"\s*$/m)?.[1]
}

/** Every place the apps' version is written, with what it says there. */
export function appVersions(source = read) {
  const cargoToml = source('desktop/src-tauri/Cargo.toml')
  const cargoLock = source('desktop/src-tauri/Cargo.lock')
  return {
    ...npmVersions('desktop', source),
    ...npmVersions('', source),
    'desktop/src-tauri/tauri.conf.json': JSON.parse(source('desktop/src-tauri/tauri.conf.json')).version,
    'desktop/src-tauri/Cargo.toml': cargoToml.match(/^\[package\][\s\S]*?^version = "([^"]+)"/m)?.[1],
    'desktop/src-tauri/Cargo.lock': cargoLock.match(/name = "companion-scan-desktop"\r?\nversion = "([^"]+)"/)?.[1],
    ...npmVersions('mobile', source),
    [`${mobileGradle} (versionName)`]: gradleVersion(mobileGradle, source),
    [`${questGradle} (versionName)`]: gradleVersion(questGradle, source),
    [`${auraGradle} (versionName)`]: gradleVersion(auraGradle, source),
    [`${iosProject} (MARKETING_VERSION)`]: iosSetting('MARKETING_VERSION', source),
    'src/shared/diagnostics.ts (fallback)': source('src/shared/diagnostics.ts').match(/VITE_SCAN_RELEASE\s*\?\?\s*['"]([^'"]+)['"]/)?.[1],
  }
}

/** Report either missing or inconsistent values instead of silently using the first configuration. */
function iosSetting(name, source) {
  const project = source(iosProject)
  const matches = [...project.matchAll(new RegExp(`^\\s*${name} = ([^;]+);`, 'gm'))]
  if (matches.length !== 2) return undefined
  return [...new Set(matches.map((match) => match[1].trim()))].join(' / ')
}

export function iosBuildNumber(source = read) {
  return Number(iosSetting('CURRENT_PROJECT_VERSION', source))
}

export function androidVersionCode(source = read) {
  return Number(source(mobileGradle).match(/^\s*versionCode (\d+)\s*$/m)?.[1])
}

export function questVersionCode(source = read) {
  return Number(source(questGradle).match(/^\s*versionCode = (\d+)\s*$/m)?.[1])
}

export function auraVersionCode(source = read) {
  return Number(source(auraGradle).match(/^\s*versionCode = (\d+)\s*$/m)?.[1])
}

// Keep the registered IDs independent of their Gradle declarations. A wrong package
// must fail even when the mistaken applicationId in source matches the built artifact.
const packages = {
  phone: 'com.companionintelligence.scan',
  headset: 'com.companionintelligence.scan.webxr',
  quest: 'com.companionintelligence.scan.quest',
  aura: 'com.companionintelligence.scan.aura',
  '8thwall': 'com.companionintelligence.scan.eighthwall',
}

/** Only the relevant Gradle file is needed in an isolated build checkout. */
export function apkVersionProblems(variant, badging, source = read) {
  if (!Object.hasOwn(packages, variant)) return [`unknown Android variant "${variant}"`]
  const rows = badging.split(/\r?\n/).filter(line => line.startsWith('package: '))
  if (rows.length !== 1) return ['expected one package line from aapt2 dump badging']
  const project = variant === 'quest' ? questGradle : variant === 'aura' ? auraGradle : mobileGradle
  const version = gradleVersion(project, source)
  const code = variant === 'quest' ? questVersionCode(source) : variant === 'aura' ? auraVersionCode(source) : androidVersionCode(source)
  const problems = []
  if (rows[0].match(/\bname='([^']+)'/)?.[1] !== packages[variant]) problems.push(`expected package ${packages[variant]}`)
  if (!Number.isSafeInteger(code) || code < 1 || rows[0].match(/\bversionCode='(\d+)'/)?.[1] !== String(code)) {
    problems.push(`expected ${variant} versionCode ${code} from Gradle`)
  }
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '') || rows[0].match(/\bversionName='([^']+)'/)?.[1] !== version) {
    problems.push(`expected ${variant} versionName ${version} from Gradle`)
  }
  if (/^application-debuggable\b/m.test(badging)) problems.push('the release APK is debuggable')
  return problems
}

/** What is wrong with the versions, for `tag` when one is given. Empty when nothing is. */
export function versionProblems(tag, source = read) {
  const versions = appVersions(source)
  const problems = []
  const values = new Set(Object.values(versions))
  if (values.size !== 1) {
    problems.push(`the versions differ: ${Object.entries(versions).map(([file, v]) => `${file} ${v ?? '(none)'}`).join(', ')}`)
  }
  const [version] = values
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) problems.push(`"${version}" is not a plain x.y.z version, which the MSI installer needs`)
  const code = androidVersionCode(source)
  if (!Number.isSafeInteger(code) || code < 1) problems.push(`the Android versionCode "${code}" is not a positive whole number`)
  const quest = questVersionCode(source)
  if (quest !== code) problems.push(`the Quest versionCode "${quest}" is not the Android versionCode ${code}: raise both together`)
  const aura = auraVersionCode(source)
  if (aura !== code) problems.push(`the Aura versionCode "${aura}" is not the Android versionCode ${code}: raise both together`)
  const build = iosBuildNumber(source)
  if (build !== code) problems.push(`the iOS build number (CURRENT_PROJECT_VERSION) "${iosSetting('CURRENT_PROJECT_VERSION', source) ?? '(none)'}" is not the Android versionCode ${code}: raise both configurations together`)
  if (tag !== undefined) {
    if (!/^v\d+\.\d+\.\d+$/.test(tag)) problems.push(`the tag "${tag}" is not v and a plain x.y.z version`)
    else if (tag.slice(1) !== version) problems.push(`the tag ${tag} does not match the apps' version ${version}`)
  }
  return problems
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const badging = args.length === 3 && args[0] === '--badging'
  if (!badging && args.length && (args.length !== 2 || args[0] !== '--tag')) {
    console.error('Usage: node scripts/native/check-versions.mjs [--tag vX.Y.Z | --badging <phone|headset|quest|aura|8thwall> badging.txt]')
    process.exit(1)
  }
  const value = args[1]
  const problems = badging ? apkVersionProblems(value, readFileSync(args[2], 'utf8')) : versionProblems(value)
  if (problems.length) {
    for (const problem of problems) console.error(problem)
    process.exit(1)
  }
  if (badging) console.log(`${value} package, release version and build match the expected target`)
  else console.log(`Apps at ${Object.values(appVersions())[0]}, Android, Quest, Aura and iOS build ${androidVersionCode()}${value ? `, tag ${value}` : ''}: all in step`)
}
