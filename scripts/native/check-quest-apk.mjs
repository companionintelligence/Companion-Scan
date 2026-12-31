#!/usr/bin/env node
/**
 * What the Quest app's release APK must say before it can go to the Meta Horizon Store:
 *
 *   node scripts/native/check-quest-apk.mjs <app-release.apk>
 *
 * It reads the APK with aapt2 ($AAPT2, or the newest build-tools under $ANDROID_HOME) and holds it to Meta's manifest
 * requirements for release builds and its packaging requirements: the app's package and a whole versionCode,
 * targetSdkVersion 34 (what an immersive app must target) with minSdkVersion 29 to 34, not debuggable,
 * android:installLocation="auto", a required headtracking feature, the supported devices, the launch activity left out
 * of Recents, a launcher icon, and a size under 1 GB (VRC.Quest.Packaging.5). The Scan release gate also compares the
 * licence and notices inside the APK to the files in this checkout after :app:assembleRelease. scripts/native/sign-apk.sh
 * checks the signature when it signs.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { apkVersionProblems } from './check-versions.mjs'
import { zipNames } from './check-page-size.mjs'
import { META_SDK_NOTICES_FILE, QUEST_NOTICES_DIR, ROOT, zipEntry } from './third-party-notices.mjs'

export const QUEST_PACKAGE = 'com.companionintelligence.scan.quest'
export const MAX_APK_BYTES = 1024 * 1024 * 1024

/** The headsets Meta's supportedDevices meta-data can name, as its manifest requirements list them. */
export const META_DEVICES = ['quest2', 'questpro', 'quest3', 'quest3s', 'vrglasses']

/** @typedef {{ name: string, attributes: Record<string, string>, children: XmlElement[] }} XmlElement */

/**
 * `aapt2 dump xmltree` output as a tree. Attribute values are as aapt2 prints them, without quotes (an "auto"
 * install location is "0", a true boolean "true"), keyed by the attribute's local name.
 * @param {string} text
 * @returns {XmlElement}
 */
export function parseXmltree(text) {
  /** @type {XmlElement} */
  const root = { name: '', attributes: {}, children: [] }
  const stack = [{ indent: -1, node: root }]
  for (const line of text.split('\n')) {
    const element = line.match(/^( *)E: ([\w.:-]+)/)
    if (element) {
      const indent = element[1].length
      while (stack.at(-1).indent >= indent) stack.pop()
      const node = { name: element[2], attributes: {}, children: [] }
      stack.at(-1).node.children.push(node)
      stack.push({ indent, node })
      continue
    }
    const attribute = line.match(/^ *A: (?:\S*:)?([\w]+)(?:\(0x[0-9a-f]+\))?=(?:"((?:[^"\\]|\\.)*)"|(\S+))/)
    if (attribute) stack.at(-1).node.attributes[attribute[1]] = attribute[2] ?? attribute[3]
  }
  return root
}

/** @type {(node: XmlElement, name: string) => XmlElement[]} */
const elements = (node, name) => [...(node.name === name ? [node] : []), ...node.children.flatMap((child) => elements(child, name))]

/**
 * What is wrong with the APK, from `aapt2 dump badging --include-meta-data`, its manifest's xmltree and its size.
 * @param {{ badging: string, xmltree: string, size: number }} apk
 * @returns {string[]}
 */
export function questApkProblems({ badging, xmltree, size }) {
  const problems = []
  const value = (pattern) => badging.match(pattern)?.[1]
  const name = value(/^package: name='([^']*)'/m)
  if (name !== QUEST_PACKAGE) problems.push(`the package is ${name ?? '(none)'}, not ${QUEST_PACKAGE}`)
  const code = Number(value(/^package: .*\bversionCode='([^']*)'/m))
  if (!Number.isInteger(code) || code < 1) problems.push('the versionCode is not a positive whole number')
  const target = Number(value(/^targetSdkVersion:'(\d+)'/m))
  if (target !== 34) problems.push(`targetSdkVersion is ${target || '(none)'}: an immersive Quest app targets API 34`)
  const min = Number(value(/^(?:minSdkVersion|sdkVersion):'(\d+)'/m))
  if (!(min >= 29 && min <= 34)) problems.push(`minSdkVersion is ${min || '(none)'}: Meta accepts 29 to 34`)
  if (/^application-debuggable\b/m.test(badging)) problems.push('the APK is debuggable')
  if (value(/^install-location:'([^']*)'/m) !== 'auto') problems.push('android:installLocation is not "auto"')
  if (!/^ *uses-feature: name='android\.hardware\.vr\.headtracking'/m.test(badging)) {
    problems.push('android.hardware.vr.headtracking is not a required feature')
  }
  const devices = value(/^meta-data: name='com\.oculus\.supportedDevices' value='([^']*)'/m)
  if (!devices) problems.push('the com.oculus.supportedDevices meta-data is missing')
  else {
    const unknown = devices.split('|').filter((device) => !META_DEVICES.includes(device))
    if (unknown.length) problems.push(`com.oculus.supportedDevices names unknown devices: ${unknown.join(', ')}`)
  }
  if (!value(/^application: label='[^']+' icon='([^']+)'/m)) problems.push('the application has no label and launcher icon')
  const tree = parseXmltree(xmltree)
  const features = elements(tree, 'uses-feature')
  if (!features.some(({ attributes }) => Number(attributes.glEsVersion) >= 0x30000 ||
    (attributes.name === 'android.hardware.vulkan.version' && Number(attributes.version) >= 0x400000))) {
    problems.push('the Quest manifest must declare a GLES or Vulkan version')
  }
  const app = elements(tree, 'application')[0]
  if (!app?.children.some(({ name, attributes }) => name === 'meta-data' &&
    attributes.name === 'com.oculus.vr.focusaware' && attributes.value === 'true')) {
    problems.push('the application must set com.oculus.vr.focusaware to true')
  }
  const launchers = elements(tree, 'activity').filter((activity) =>
    elements(activity, 'action').some((action) => action.attributes.name === 'android.intent.action.MAIN'))
  if (!launchers.length) problems.push('no activity answers android.intent.action.MAIN')
  for (const activity of launchers) {
    // aapt2 prints Android's SCREEN_ORIENTATION_LANDSCAPE enum as 0.
    if (activity.attributes.screenOrientation !== '0') {
      problems.push(`the launch activity ${activity.attributes.name ?? ''} must set android:screenOrientation="landscape"`)
    }
    if (activity.attributes.excludeFromRecents !== 'true') {
      problems.push(`the launch activity ${activity.attributes.name ?? ''} does not set android:excludeFromRecents="true"`)
    }
  }
  if (size >= MAX_APK_BYTES) problems.push(`the APK is ${size} bytes: a Quest APK must be under 1 GB`)
  return problems
}

/**
 * Require exactly one copy of each release asset. Compare bytes, including the SDK's original HTML.
 * @param {Buffer} apk
 * @param {string} [noticesDir] Output of third-party-notices.mjs --shell quest
 * @returns {string[]}
 */
export function questNoticeProblems(apk, noticesDir = QUEST_NOTICES_DIR) {
  const names = zipNames(apk)
  const problems = []
  for (const file of ['LICENSE.txt', 'THIRD-PARTY-NOTICES.txt', META_SDK_NOTICES_FILE]) {
    const asset = `assets/${file}`
    const copies = names.filter((name) => name === asset).length
    if (copies !== 1) {
      problems.push(`expected one ${asset} in the APK, found ${copies}`)
      continue
    }
    const source = file === 'LICENSE.txt' ? join(ROOT, 'LICENSE') : join(noticesDir, file)
    if (!existsSync(source)) {
      problems.push(`cannot verify ${asset}: missing ${source}. Run :app:assembleRelease in meta/ first.`)
      continue
    }
    const expected = readFileSync(source)
    if (!expected.toString('utf8').trim()) problems.push(`cannot verify ${asset}: ${source} is empty`)
    else if (!zipEntry(apk, asset)?.equals(expected)) problems.push(`${asset} does not match ${source}`)
  }
  return problems
}

/** aapt2: $AAPT2, or the one in the newest build-tools of $ANDROID_HOME, which is aapt2.exe on Windows. */
export function findAapt2(env = process.env, platform = process.platform) {
  if (env.AAPT2) return env.AAPT2
  const tools = env.ANDROID_HOME ? join(env.ANDROID_HOME, 'build-tools') : null
  const versions = tools && existsSync(tools)
    ? readdirSync(tools).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).reverse()
    : []
  const file = platform === 'win32' ? 'aapt2.exe' : 'aapt2'
  const found = versions.map((version) => join(tools, version, file)).find((path) => existsSync(path))
  if (!found) throw new Error('aapt2 not found: set ANDROID_HOME, or AAPT2')
  return found
}

function aapt2(tool, args) {
  const run = spawnSync(tool, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (run.status !== 0) throw new Error(`aapt2 ${args.join(' ')} failed: ${run.error?.message ?? run.stderr}`)
  return run.stdout
}

if (import.meta.main) {
  const apk = process.argv[2]
  if (!apk) throw new Error('usage: check-quest-apk.mjs <app.apk>')
  const tool = findAapt2()
  const badging = aapt2(tool, ['dump', 'badging', '--include-meta-data', apk])
  const xmltree = aapt2(tool, ['dump', 'xmltree', '--file', 'AndroidManifest.xml', apk])
  const size = statSync(apk).size
  const problems = questApkProblems({ badging, xmltree, size })
  problems.push(...apkVersionProblems('quest', badging))
  if (size < MAX_APK_BYTES) problems.push(...questNoticeProblems(readFileSync(apk)))
  if (problems.length) {
    for (const problem of problems) console.error(`::error::${apk}: ${problem}`)
    process.exit(1)
  }
  console.log(`${apk}: ${badging.split('\n')[0]}`)
  console.log(`${apk}: passed the release manifest checks and contains the expected licence and notices`)
}
