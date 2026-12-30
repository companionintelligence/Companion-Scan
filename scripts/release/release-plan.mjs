#!/usr/bin/env node
/**
 * What a release ships and whether its notes are written. The first job of .github/workflows/release.yml.
 *
 *   node scripts/release/release-plan.mjs --tag v0.2.9 [--android auto|always|skip] [--ios auto|always|skip]
 *
 * It checks the tag against the apps' version (scripts/native/check-versions.mjs) and decides whether each phone app
 * ships. Then it checks that this version's notes are committed (docs/release/notes/README.md):
 *
 *   docs/release/notes/<version>.md            always: the GitHub Release's "What's new"
 *   docs/release/notes/<version>.play.txt      when Android ships: Google Play's "What's new", 500 characters at most
 *   docs/release/notes/<version>.app-store.txt when iOS ships: the App Store's "What's New", 4,000 characters at most
 *
 * auto ships a phone app only when something it contains changed since its last store release. release.yml tags the
 * commit each upload was built from as android-v<version> or ios-v<version>; with no such tag yet, the app ships. A
 * file whose only change is the release's own version and build number does not count, because every release raises
 * those (check-versions.mjs keeps them in step).
 *
 * Exit code 0 with the plan printed; 1 with every problem listed. In a GitHub Actions job it also writes the plan to
 * $GITHUB_OUTPUT. It reads git and the checkout and writes nothing else.
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ROOT, versionProblems } from '../native/check-versions.mjs'
import { HOSTED_OFFER, PRIVATE_TEXT } from './store-copy.mjs'

export const NOTES_DIR = 'docs/release/notes'
export const MODES = ['auto', 'always', 'skip']

// Google Play's and the App Store's own limits for the text of one language.
export const PLAY_LIMIT = 500
export const APP_STORE_LIMIT = 4000

export const notesFiles = (version) => ({
  whatsNew: `${NOTES_DIR}/${version}.md`,
  play: `${NOTES_DIR}/${version}.play.txt`,
  appStore: `${NOTES_DIR}/${version}.app-store.txt`,
})

// What both phone apps are built from: the web build that scripts/native/build-web.mjs makes for mobile/, the notices
// and licence texts it bundles, its dependencies and the Capacitor shell around it. The release's checks
// (check-versions.mjs and the like) are left out. So are the notes, which live in docs/.
const SHARED_PHONE_PATHS = [
  'src',
  'public',
  ':(glob)*.html',
  'vite.config.ts',
  'tsconfig.json',
  'package.json',
  'package-lock.json',
  'scripts/native/build-web.mjs',
  'scripts/native/third-party-notices.mjs',
  'scripts/native/licence-texts',
  'scripts/copy-draco.mjs',
  'scripts/copy-ort-wasm.mjs',
  'mobile/package.json',
  'mobile/package-lock.json',
  'mobile/capacitor.config.ts',
  'mobile/scripts',
  'mobile/webview-update.html',
]

export const PHONES = {
  android: {
    name: 'Android',
    tagPrefix: 'android-v',
    paths: [...SHARED_PHONE_PATHS, 'mobile/android', '.github/workflows/android-release.yml'],
  },
  ios: {
    name: 'iOS',
    tagPrefix: 'ios-v',
    paths: [...SHARED_PHONE_PATHS, 'mobile/ios', '.github/workflows/ios-release.yml'],
  },
}

const VERSION = /^\d+\.\d+\.\d+$/

export function compareVersions(a, b) {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1
  return 0
}

/** The newest of `tags` that is `prefix` and a version at or below `version`, or null. */
export function lastStoreTag(tags, prefix, version) {
  return tags
    .filter((tag) => tag.startsWith(prefix) && VERSION.test(tag.slice(prefix.length)))
    .filter((tag) => compareVersions(tag.slice(prefix.length), version) <= 0)
    .reduce((best, tag) => (best === null || compareVersions(tag.slice(prefix.length), best.slice(prefix.length)) > 0 ? tag : best), null)
}

const setJson = (text, edit) => {
  const data = JSON.parse(text)
  edit(data)
  return JSON.stringify(data)
}

// The release's own version and build number, in each phone file check-versions.mjs reads them from, replaced with
// the same placeholder on both sides of a diff. Everything else in the file still counts.
const VERSION_LINES = {
  'package.json': (text) => setJson(text, (d) => { delete d.version }),
  'mobile/package.json': (text) => setJson(text, (d) => { delete d.version }),
  'package-lock.json': (text) => setJson(text, (d) => { delete d.version; if (d.packages?.['']) delete d.packages[''].version }),
  'mobile/package-lock.json': (text) => setJson(text, (d) => { delete d.version; if (d.packages?.['']) delete d.packages[''].version }),
  'mobile/android/app/build.gradle': (text) =>
    text.replace(/^(\s*versionName )"[^"]+"(\s*)$/m, '$1"VERSION"$2').replace(/^(\s*versionCode )\d+(\s*)$/m, '$1BUILD$2'),
  'mobile/ios/App/App.xcodeproj/project.pbxproj': (text) =>
    text.replace(/^(\s*MARKETING_VERSION = )[^;]+;/gm, '$1VERSION;').replace(/^(\s*CURRENT_PROJECT_VERSION = )\d+;/gm, '$1BUILD;'),
  'src/shared/diagnostics.ts': (text) => text.replace(/(VITE_SCAN_RELEASE\s*\?\?\s*['"])[^'"]+(['"])/, '$1VERSION$2'),
}

/** Whether a file's change between two texts is only the version and build number. A missing side is a change. */
export function onlyVersionChanged(file, before, after) {
  const normalize = VERSION_LINES[file]
  if (!normalize || before === null || after === null) return false
  try {
    return normalize(before) === normalize(after)
  } catch {
    return false
  }
}

/** Whether a phone app ships and why, from the files that changed since its last store release. */
export function decidePhone({ platform, mode, lastTag, changedFiles }) {
  const { name } = PHONES[platform]
  if (mode === 'skip') return { ship: false, reason: `${platform}=skip was chosen for this run` }
  if (mode === 'always') return { ship: true, reason: `${platform}=always was chosen for this run` }
  if (!lastTag) return { ship: true, reason: `no ${PHONES[platform].tagPrefix}* tag marks an earlier ${name} release` }
  if (!changedFiles.length) return { ship: false, reason: `nothing the ${name} app contains changed since ${lastTag}` }
  const more = changedFiles.length > 1 ? ` and ${changedFiles.length - 1} more` : ''
  return { ship: true, reason: `${changedFiles[0]}${more} changed since ${lastTag}` }
}

const gitIn = (root) => (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })

function gitShow(git, ref, file) {
  try {
    return git(['show', `${ref}:${file}`])
  } catch {
    return null
  }
}

/** The plan for one phone app at `ref` (the commit being released), with `git` run in the checkout. */
export function phonePlan({ platform, mode, version, ref = 'HEAD', git = gitIn(ROOT) }) {
  if (!MODES.includes(mode)) throw new Error(`${platform} must be one of ${MODES.join(', ')}, not "${mode}"`)
  const { tagPrefix, paths } = PHONES[platform]
  const lastTag = mode === 'auto' ? lastStoreTag(git(['tag', '--list', `${tagPrefix}*`]).split('\n').map((t) => t.trim()), tagPrefix, version) : null
  const changedFiles = lastTag
    ? git(['diff', '--name-only', `${lastTag}^{commit}`, ref, '--', ...paths]).split('\n').filter(Boolean)
      .filter((file) => !(file in VERSION_LINES && onlyVersionChanged(file, gitShow(git, lastTag, file), gitShow(git, ref, file))))
    : []
  return { ...decidePhone({ platform, mode, lastTag, changedFiles }), lastTag: lastTag ?? '' }
}

const PLACEHOLDER = /\b(?:TODO|TBD|FIXME|XXX)\b|\{\{|lorem ipsum/i

/** What is wrong with the notes this release needs. `read` returns a file's text, or null when it is missing. */
export function notesProblems({ version, android, ios, read }) {
  const files = notesFiles(version)
  const problems = []
  const text = (file, what) => {
    const body = read(file)
    if (body === null) {
      problems.push(`${file} is missing: write ${what} and commit it before the release (${NOTES_DIR}/README.md)`)
      return null
    }
    const trimmed = body.replace(/\r\n/g, '\n').trim()
    if (!trimmed) problems.push(`${file} is empty`)
    else if (PLACEHOLDER.test(trimmed)) problems.push(`${file} still has a placeholder (${trimmed.match(PLACEHOLDER)[0]})`)
    return trimmed || null
  }
  const whatsNew = text(files.whatsNew, `what's new in ${version}`)
  if (whatsNew && /^# /m.test(whatsNew)) problems.push(`${files.whatsNew} has a # heading: the release puts it under its own "What's new" heading, so use ## or none`)
  const store = (file, what, limit) => {
    const body = text(file, what)
    if (!body) return
    const length = [...body].length
    if (length > limit) problems.push(`${file} is ${length} characters, over the store's ${limit}`)
    if (PRIVATE_TEXT.test(body)) problems.push(`${file} has an address, a test host, a password, the word draft or a tab`)
    if (HOSTED_OFFER.test(body)) problems.push(`${file} offers a hosted server: Scan asks for a self-hosted one`)
  }
  if (android) store(files.play, `Google Play's "What's new" for ${version}`, PLAY_LIMIT)
  if (ios) store(files.appStore, `the App Store's "What's New" for ${version}`, APP_STORE_LIMIT)
  return problems
}

/** The whole plan: versions, both phone apps and the notes they need. */
export function releasePlan({ tag, android = 'auto', ios = 'auto', ref = 'HEAD', root = ROOT, git = gitIn(root) }) {
  const problems = versionProblems(tag)
  const version = VERSION.test(tag.slice(1)) ? tag.slice(1) : ''
  const phones = {}
  for (const [platform, mode] of Object.entries({ android, ios })) {
    try {
      phones[platform] = version ? phonePlan({ platform, mode, version, ref, git }) : { ship: false, reason: 'no version', lastTag: '' }
    } catch (error) {
      problems.push(error.message)
      phones[platform] = { ship: false, reason: 'not decided', lastTag: '' }
    }
  }
  const read = (file) => (existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : null)
  if (version) problems.push(...notesProblems({ version, android: phones.android.ship, ios: phones.ios.ship, read }))
  return { version, phones, notes: version ? notesFiles(version) : {}, problems }
}

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, '')
    if (!['tag', 'android', 'ios', 'ref'].includes(key ?? '') || argv[i + 1] === undefined) {
      throw new Error('Usage: node scripts/release/release-plan.mjs --tag vX.Y.Z [--android auto|always|skip] [--ios auto|always|skip] [--ref <commit>]')
    }
    args[key] = argv[i + 1]
  }
  if (!args.tag) throw new Error('--tag is required')
  return args
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let args
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exit(2)
  }
  const plan = releasePlan(args)
  const { android, ios } = plan.phones
  const lines = [
    `Companion Scan ${plan.version || args.tag}`,
    `Android: ${android.ship ? 'ships' : 'skipped'} (${android.reason})`,
    `iOS: ${ios.ship ? 'ships' : 'skipped'} (${ios.reason})`,
    `Notes: ${[plan.notes.whatsNew, android.ship && plan.notes.play, ios.ship && plan.notes.appStore].filter(Boolean).join(', ')}`,
  ]
  console.log(lines.join('\n'))
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, [
      `version=${plan.version}`,
      `android=${android.ship}`,
      `ios=${ios.ship}`,
      `whats_new=${plan.notes.whatsNew ?? ''}`,
      `play_notes=${android.ship ? plan.notes.play : ''}`,
      '',
    ].join('\n'))
  }
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Release plan\n\n${lines.map((l) => `- ${l}`).join('\n')}\n`)
  if (plan.problems.length) {
    const mark = process.env.GITHUB_ACTIONS === 'true' ? '::error::' : ''
    for (const problem of plan.problems) console.error(`${mark}${problem}`)
    process.exit(1)
  }
}
