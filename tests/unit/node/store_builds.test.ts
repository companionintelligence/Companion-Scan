/**
 * The checks and scripts the release builds run (the workflows under .github/workflows/): what a Quest release APK must
 * say before it goes to Meta, whether native libraries load on 16 KB memory pages, the signing scripts and what the iOS
 * sign job builds from, that the release workflows sign, upload and publish only when asked, and that the job that
 * pushes the container image gates it first.
 *
 * Run: npm run test:store-builds
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { crc32, gzipSync } from 'node:zlib'
import { MAX_APK_BYTES, findAapt2, parseXmltree, questApkProblems, questNoticeProblems } from '../../../scripts/native/check-quest-apk.mjs'
import { elfLoadAlignment, nativeLibraries, pageSizeProblems, zipNames } from '../../../scripts/native/check-page-size.mjs'
import { runStep, stepScript } from './support/workflow-steps.ts'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')
const script = (name: string) => join(ROOT, 'scripts/native', name)
const plist = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>${body}</dict></plist>\n`
const macOnly = { skip: process.platform !== 'darwin' && 'needs macOS and its own tools' }
const needsBash = { skip: process.platform === 'win32' && 'needs bash' }
// On macOS its own bash, 3.2, which a runner's step may get, whatever newer one a developer's PATH has first.
const systemBash = process.platform === 'darwin' ? '/bin/bash' : 'bash'

// ── The Quest release APK ─────────────────────────────────────────────────────────────────────

/** `aapt2 dump badging --include-meta-data` of the Quest release APK, trimmed to the lines the check reads. */
const BADGING = `package: name='com.companionintelligence.scan.quest' versionCode='1' versionName='0.1.0' platformBuildVersionName='16' platformBuildVersionCode='36' compileSdkVersion='36' compileSdkVersionCodename='16'
install-location:'auto'
minSdkVersion:'34'
targetSdkVersion:'34'
application-label:'Scan for Quest'
application: label='Scan for Quest' icon='res/BW.xml'
meta-data: name='com.oculus.supportedDevices' value='quest3|quest3s'
feature-group: label=''
  uses-feature-not-required: name='android.hardware.camera'
  uses-feature: name='android.hardware.vr.headtracking' version='1'
native-code: 'arm64-v8a'
`

/** `aapt2 dump xmltree --file AndroidManifest.xml` of the same APK, trimmed. */
const XMLTREE = `N: android=http://schemas.android.com/apk/res/android (line=2)
  E: manifest (line=7)
    A: http://schemas.android.com/apk/res/android:installLocation(0x010102b7)=0
    A: package="com.companionintelligence.scan.quest" (Raw: "com.companionintelligence.scan.quest")
      E: application (line=50)
        A: http://schemas.android.com/apk/res/android:icon(0x01010002)=@0x7f040000
          E: activity (line=66)
            A: http://schemas.android.com/apk/res/android:name(0x01010003)="com.companionintelligence.scan.quest.ImmersiveActivity" (Raw: "com.companionintelligence.scan.quest.ImmersiveActivity")
            A: http://schemas.android.com/apk/res/android:screenOrientation(0x0101001e)=0
            A: http://schemas.android.com/apk/res/android:excludeFromRecents(0x01010017)=true
              E: intent-filter (line=70)
                  E: action (line=71)
                    A: http://schemas.android.com/apk/res/android:name(0x01010003)="android.intent.action.MAIN" (Raw: "android.intent.action.MAIN")
          E: activity (line=90)
            A: http://schemas.android.com/apk/res/android:name(0x01010003)="com.example.Other" (Raw: "com.example.Other")
          E: meta-data (line=92)
            A: android:name="com.oculus.vr.focusaware"
            A: android:value=true
      E: uses-feature (line=94)
        A: android:glEsVersion=0x00030000
`

test('the xmltree of a manifest is read as elements with their attributes', () => {
  const [manifest] = parseXmltree(XMLTREE).children
  assert.equal(manifest?.name, 'manifest')
  assert.equal(manifest?.attributes.installLocation, '0')
  assert.equal(manifest?.attributes.package, 'com.companionintelligence.scan.quest')
  const [application] = manifest?.children ?? []
  assert.deepEqual(application?.children.map((child: { name: string }) => child.name), ['activity', 'activity', 'meta-data'])
  assert.equal(application?.children[0]?.attributes.excludeFromRecents, 'true')
})

test('a Quest release APK that meets Meta\'s manifest requirements passes', () => {
  assert.deepEqual(questApkProblems({ badging: BADGING, xmltree: XMLTREE, size: 100_000_000 }), [])
  // aapt2 before build-tools 35 prints sdkVersion for minSdkVersion.
  assert.deepEqual(questApkProblems({ badging: BADGING.replace("minSdkVersion:'34'", "sdkVersion:'32'"), xmltree: XMLTREE, size: 1 }), [])
})

test('each thing Meta asks of a Quest release APK is checked', () => {
  const cases: Array<[string, string, string, RegExp]> = [
    ['package', BADGING.replace("quest' versionCode", "other' versionCode"), XMLTREE, /the package is/],
    ['versionCode', BADGING.replace("versionCode='1'", "versionCode=''"), XMLTREE, /versionCode/],
    ['targetSdk', BADGING.replace("targetSdkVersion:'34'", "targetSdkVersion:'32'"), XMLTREE, /targetSdkVersion is 32/],
    ['minSdk', BADGING.replace("minSdkVersion:'34'", "minSdkVersion:'23'"), XMLTREE, /minSdkVersion is 23/],
    ['debuggable', `${BADGING}application-debuggable\n`, XMLTREE, /debuggable/],
    ['installLocation', BADGING.replace("install-location:'auto'\n", ''), XMLTREE, /installLocation/],
    ['headtracking', BADGING.replace("  uses-feature: name='android.hardware.vr.headtracking'", "  uses-feature-not-required: name='android.hardware.vr.headtracking'"), XMLTREE, /headtracking/],
    ['devices', BADGING.replace("meta-data: name='com.oculus.supportedDevices' value='quest3|quest3s'\n", ''), XMLTREE, /supportedDevices meta-data is missing/],
    ['unknown device', BADGING.replace('quest3|quest3s', 'quest3|pico4'), XMLTREE, /unknown devices: pico4/],
    ['icon', BADGING.replace("icon='res/BW.xml'", "icon=''"), XMLTREE, /launcher icon/],
    ['excludeFromRecents', BADGING, XMLTREE.replace('excludeFromRecents(0x01010017)=true', 'excludeFromRecents(0x01010017)=false'), /ImmersiveActivity does not set android:excludeFromRecents/],
    ['orientation', BADGING, XMLTREE.replace('screenOrientation(0x0101001e)=0', 'screenOrientation(0x0101001e)=1'), /screenOrientation/],
    ['focus', BADGING, XMLTREE.replace('android:value=true', 'android:value=false'), /focusaware/],
    ['graphics', BADGING, XMLTREE.replace('android:glEsVersion=0x00030000', ''), /GLES or Vulkan/],
    ['no launcher', BADGING, XMLTREE.replace('android.intent.action.MAIN" (Raw: "android.intent.action.MAIN")', 'android.intent.action.VIEW" (Raw: "android.intent.action.VIEW")'), /no activity answers/],
  ]
  for (const [what, badging, xmltree, expected] of cases) {
    const problems = questApkProblems({ badging, xmltree, size: 1 })
    assert.equal(problems.length, 1, `${what}: ${problems.join('; ')}`)
    assert.match(problems[0]!, expected, what)
  }
  assert.match(questApkProblems({ badging: BADGING, xmltree: XMLTREE, size: MAX_APK_BYTES }).join(), /under 1 GB/)
})

test('Quest packages one exact copy of the project licence and each generated notice', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quest-legal-'))
  try {
    const files: Record<string, Buffer> = {
      'assets/LICENSE.txt': readFileSync(join(ROOT, 'LICENSE')),
      'assets/THIRD-PARTY-NOTICES.txt': Buffer.from('Quest notices\n'),
      'assets/META-SPATIAL-SDK-NOTICES.html': Buffer.from('<p>SDK notices</p>\r\n'),
    }
    const apk = zipOf(files)
    assert.match(questNoticeProblems(apk, dir).join(), /missing .*THIRD-PARTY-NOTICES.txt/, 'no unchecked APK when the build outputs are absent')
    for (const [name, data] of Object.entries(files)) {
      if (name !== 'assets/LICENSE.txt') writeFileSync(join(dir, name.slice('assets/'.length)), data)
    }
    assert.deepEqual(questNoticeProblems(apk, dir), [])
    for (const [name, data] of Object.entries(files)) {
      const wrongPath = { ...files, [name.slice('assets/'.length)]: data }
      delete wrongPath[name]
      assert.deepEqual(questNoticeProblems(zipOf(wrongPath), dir), [`expected one ${name} in the APK, found 0`])
      const stale = zipOf({ ...files, [name]: Buffer.concat([data, Buffer.from('\n')]) })
      assert.ok(questNoticeProblems(stale, dir)[0]?.startsWith(`${name} does not match `), 'even a changed line ending fails')
    }
    const duplicate = zipOf([...Object.entries(files), ['assets/LICENSE.txt', Buffer.from('a second licence')]])
    assert.deepEqual(questNoticeProblems(duplicate, dir), ['expected one assets/LICENSE.txt in the APK, found 2'])
    const empty = Buffer.from('  \n')
    writeFileSync(join(dir, 'THIRD-PARTY-NOTICES.txt'), empty)
    assert.match(questNoticeProblems(zipOf({ ...files, 'assets/THIRD-PARTY-NOTICES.txt': empty }), dir).join(), /is empty/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('aapt2 comes from the newest build-tools, under the name each system gives it, unless AAPT2 names one', () => {
  const home = mkdtempSync(join(tmpdir(), 'quest-aapt2-'))
  try {
    writeTree(home, {
      'build-tools/9.0.0/aapt2': '', 'build-tools/9.0.0/aapt2.exe': '',
      'build-tools/35.0.0/aapt2': '', 'build-tools/35.0.0/aapt2.exe': '',
      'build-tools/36.0.0/zipalign': '',
    })
    const tool = (name: string) => join(home, 'build-tools', '35.0.0', name)
    assert.equal(findAapt2({ ANDROID_HOME: home }, 'linux'), tool('aapt2'))
    assert.equal(findAapt2({ ANDROID_HOME: home }, 'darwin'), tool('aapt2'))
    assert.equal(findAapt2({ ANDROID_HOME: home }, 'win32'), tool('aapt2.exe'))
    assert.equal(findAapt2({ ANDROID_HOME: home, AAPT2: '/opt/aapt2' }, 'win32'), '/opt/aapt2')
    rmSync(tool('aapt2.exe'))
    rmSync(join(home, 'build-tools', '9.0.0', 'aapt2.exe'))
    assert.throws(() => findAapt2({ ANDROID_HOME: home }, 'win32'), /aapt2 not found: set ANDROID_HOME, or AAPT2/)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('the Quest CLI rejects a valid manifest without the assets even through a symlink', needsBash, () => {
  const dir = mkdtempSync(join(tmpdir(), 'quest-cli-'))
  try {
    const cli = join(dir, 'check.mjs')
    symlinkSync(script('check-quest-apk.mjs'), cli)
    const apk = join(dir, 'empty.apk')
    writeFileSync(apk, zipOf({ 'AndroidManifest.xml': Buffer.from('x') }))
    const tool = join(dir, 'aapt2')
    writeFileSync(join(dir, 'badging'), BADGING)
    writeFileSync(join(dir, 'xmltree'), XMLTREE)
    writeFileSync(tool, '#!/bin/sh\ncat "$2"\n', { mode: 0o755 })
    const result = spawnSync(process.execPath, [cli, apk], { cwd: dir, env: { ...process.env, AAPT2: tool }, encoding: 'utf8' })
    assert.equal(result.status, 1, result.stderr)
    for (const file of ['LICENSE.txt', 'THIRD-PARTY-NOTICES.txt', 'META-SPATIAL-SDK-NOTICES.html']) {
      assert.ok(result.stderr.includes(`assets/${file} in the APK, found 0`), result.stderr)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ── 16 KB memory pages (Google Play) ──────────────────────────────────────────────────────────

/** A little 64-bit little-endian ELF file with the segments given, each a [p_type, p_align] pair. */
function elf64(segments: Array<[number, number]>): Buffer {
  const file = Buffer.alloc(64 + segments.length * 56)
  file.writeUInt32BE(0x7f454c46, 0)
  file[4] = 2
  file[5] = 1
  file.writeBigUInt64LE(64n, 0x20)
  file.writeUInt16LE(56, 0x36)
  file.writeUInt16LE(segments.length, 0x38)
  segments.forEach(([type, align], i) => {
    file.writeUInt32LE(type, 64 + i * 56)
    file.writeBigUInt64LE(BigInt(align), 64 + i * 56 + 48)
  })
  return file
}

/** A ZIP archive of stored (uncompressed) files. */
function zipOf(files: Record<string, Buffer> | Array<[string, Buffer]>): Buffer {
  const contents = Array.isArray(files) ? files : Object.entries(files)
  const locals: Buffer[] = []
  const entries: Buffer[] = []
  let offset = 0
  for (const [name, data] of contents) {
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt32LE(crc32(data) >>> 0, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(Buffer.byteLength(name), 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt32LE(crc32(data) >>> 0, 16)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(Buffer.byteLength(name), 28)
    entry.writeUInt32LE(offset, 42)
    locals.push(local, Buffer.from(name), data)
    entries.push(entry, Buffer.from(name))
    offset += 30 + Buffer.byteLength(name) + data.length
  }
  const directory = Buffer.concat(entries)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(contents.length, 8)
  end.writeUInt16LE(contents.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

const PT_LOAD = 1
const PT_NOTE = 4

test('an ELF library\'s alignment is that of its least aligned loadable segment', () => {
  assert.equal(elfLoadAlignment(elf64([[PT_LOAD, 0x4000], [PT_NOTE, 4], [PT_LOAD, 0x10000]])), 0x4000)
  assert.equal(elfLoadAlignment(elf64([[PT_LOAD, 0x4000], [PT_LOAD, 0x1000]])), 0x1000)
  assert.throws(() => elfLoadAlignment(elf64([[PT_NOTE, 4]])), /no loadable segment/)
  assert.throws(() => elfLoadAlignment(Buffer.from('not a library, and longer than the sixty-four bytes of an ELF header')), /not an ELF file/)
  const elf32 = elf64([[PT_LOAD, 0x4000]])
  elf32[4] = 1
  assert.throws(() => elfLoadAlignment(elf32), /not a 64-bit ELF file/)
})

test('every 64-bit library of an APK or a bundle must be aligned for 16 KB pages; 32-bit ones need not', () => {
  const apk = zipOf({
    'AndroidManifest.xml': Buffer.from('x'),
    'lib/arm64-v8a/libgood.so': elf64([[PT_LOAD, 0x4000]]),
    'lib/armeabi-v7a/libold.so': Buffer.from('32-bit, not read'),
    'lib/x86_64/libbad.so': elf64([[PT_LOAD, 0x1000]]),
  })
  assert.deepEqual(zipNames(apk), ['AndroidManifest.xml', 'lib/arm64-v8a/libgood.so', 'lib/armeabi-v7a/libold.so', 'lib/x86_64/libbad.so'])
  assert.deepEqual(nativeLibraries(apk), [{ name: 'lib/arm64-v8a/libgood.so', alignment: 0x4000 }, { name: 'lib/x86_64/libbad.so', alignment: 0x1000 }])
  const problems = pageSizeProblems(nativeLibraries(apk))
  assert.equal(problems.length, 1)
  assert.match(problems[0]!, /lib\/x86_64\/libbad\.so: a loadable segment is aligned to 0x1000/)
  const bundle = zipOf({ 'base/lib/arm64-v8a/libarcore.so': elf64([[PT_LOAD, 0x4000]]) })
  assert.deepEqual(pageSizeProblems(nativeLibraries(bundle), { expectLibraries: true }), [])
})

test('a package known to ship libraries fails when none is found, and a broken library fails', () => {
  const empty = zipOf({ 'classes.dex': Buffer.from('x') })
  assert.deepEqual(pageSizeProblems(nativeLibraries(empty)), [])
  assert.match(pageSizeProblems(nativeLibraries(empty), { expectLibraries: true }).join(), /holds no 64-bit native library/)
  assert.match(pageSizeProblems(nativeLibraries(zipOf({ 'lib/arm64-v8a/libx.so': Buffer.from('junk') }))).join(), /libx\.so: not an ELF file/)
})

// ── The macOS signing certificate ─────────────────────────────────────────────────────────────

const ISSUER_SCRIPT = join(ROOT, 'scripts/native/developer-id-issuer.sh')

test('a Developer ID certificate that Apple\'s G2 authority did not issue is warned about', { skip: process.platform === 'win32' && 'needs bash and openssl' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'developer-id-'))
  try {
    /** What the script says of a self-signed certificate, whose issuer is then its own subject. */
    const said = (name: string, subject: string) => {
      const pem = join(dir, `${name}.pem`)
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', subject, '-keyout', join(dir, `${name}.key`), '-out', pem], { stdio: 'ignore' })
      return execFileSync('bash', [ISSUER_SCRIPT, pem], { encoding: 'utf8' })
    }
    const g2 = said('g2', '/C=US/O=Apple Inc./OU=G2/CN=Developer ID Certification Authority')
    assert.match(g2, /issued by: CN=Developer ID Certification Authority,OU=G2,/)
    assert.doesNotMatch(g2, /::warning::/)
    const old = said('old', '/C=US/O=Apple Inc./OU=Apple Certification Authority/CN=Developer ID Certification Authority')
    assert.match(old, /::warning::This certificate is not from Apple's Developer ID G2 authority[^\n]*2027-02-01/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ── The macOS signing script ──────────────────────────────────────────────────────────────────

/** A little app bundle in `dir`: its main executable, a second program beside it as the splat solver is, and a resource. */
function dummyApp(dir: string): string {
  const app = join(dir, 'Dummy.app')
  mkdirSync(join(app, 'Contents/MacOS'), { recursive: true })
  mkdirSync(join(app, 'Contents/Resources'), { recursive: true })
  writeFileSync(join(app, 'Contents/Info.plist'), plist('<key>CFBundleExecutable</key><string>Dummy</string>'
    + '<key>CFBundleIdentifier</key><string>test.dummy.scan</string><key>CFBundlePackageType</key><string>APPL</string>'))
  copyFileSync('/usr/bin/true', join(app, 'Contents/MacOS/Dummy'))
  copyFileSync('/usr/bin/false', join(app, 'Contents/MacOS/scan-splat-solve'))
  writeFileSync(join(app, 'Contents/Resources/notes.txt'), 'not a program\n')
  return app
}

// By path: macOS's own bash, 3.2, is what the runner runs the script with, and a newer one first on the PATH
// (Homebrew's) reads what it cannot.
const signWithSystemBash = (args: string[], env: NodeJS.ProcessEnv = process.env) =>
  spawnSync('/bin/bash', [script('sign-macos-app.sh'), ...args], { encoding: 'utf8', env })

test('Mac App Store packaging checks both slices before reading any profile', macOnly, () => {
  const dir = mkdtempSync(join(tmpdir(), 'store-mac-'))
  try {
    const app = dummyApp(dir)
    const profile = join(dir, 'sample.provisionprofile')
    writeFileSync(profile, '')
    // Stop before the real keychain or any signing command. This exit means both slices passed.
    writeFileSync(join(dir, 'security'), '#!/bin/bash\nexit 73\n', { mode: 0o755 })
    const env = {
      PATH: dir + ':/usr/bin:/bin:/usr/sbin:/sbin',
      MAS_APP_IDENTITY: 'fixture', MAS_INSTALLER_IDENTITY: 'fixture', MAS_TEAM_ID: 'fixture', MAS_BUILD: '1',
    }
    const binary = join(app, 'Contents/MacOS/Dummy')
    for (const slices of [['arm64', 'x86_64'], ['arm64'], ['x86_64']]) {
      execFileSync('/usr/bin/clang', [...slices.flatMap(arch => ['-arch', arch]), '-x', 'c', '-c', '-', '-o', binary],
        { input: 'int main(void) { return 0; }' })
      const result = spawnSync('/bin/bash', [script('package-mac-store.sh'), app, profile, join(dir, 'Dummy.pkg')],
        { encoding: 'utf8', env })
      assert.equal(result.status, slices.length === 2 ? 73 : 1, slices.join(' + ') + ': ' + result.stderr)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the macOS signing script runs under /bin/bash: every program in the app is signed, then the app and its disk image', macOnly, () => {
  const dir = mkdtempSync(join(tmpdir(), 'sign-macos-'))
  try {
    const app = dummyApp(dir)
    const dmg = join(dir, 'out/Dummy.dmg')
    const result = signWithSystemBash(['--app', app, '--dmg', dmg, '--identity', '-'])
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.deepEqual(result.stdout.split('\n').filter((line) => line.startsWith('signing ')),
      ['signing Contents/MacOS/scan-splat-solve', 'signing Dummy.app'], 'the program beside the main one, and then the app')
    assert.match(result.stdout, /\nsigned, not notarized: /)
    assert.ok(existsSync(dmg))
    for (const signed of [app, join(app, 'Contents/MacOS/scan-splat-solve')]) {
      assert.match(spawnSync('codesign', ['-dv', signed], { encoding: 'utf8' }).stderr, /flags=0x[0-9a-f]+\(adhoc,runtime\)/, `${signed}: hardened runtime`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the notarizing path stops unless Apple accepts, and staples the app before it goes into the image', macOnly, () => {
  const dir = mkdtempSync(join(tmpdir(), 'notarize-macos-'))
  try {
    const bin = join(dir, 'bin')
    mkdirSync(bin)
    // Stand-ins for the tools that need a certificate or Apple. Each notes in $STUB_LOG its first and last arguments,
    // a path by its name (xcrun: the tool, its verb and what that is given).
    const noted = (name: string) => `for last; do :; done; echo "${name} \${1##*/} \${last##*/}" >> "$STUB_LOG"`
    const stubs: Record<string, string> = {
      codesign: noted('codesign'),
      spctl: `${noted('spctl')}; echo "source=Notarized Developer ID" >&2`,
      hdiutil: `${noted('hdiutil')}; : > "$last"`,
      ditto: `${noted('ditto')}; if [ "$1" = -c ]; then : > "$last"; else cp -R "$1" "$2"; fi`,
      xcrun: 'echo "xcrun $1 $2 ${3##*/}" >> "$STUB_LOG"\n'
        + '[ "$1 $2" != "notarytool submit" ] || echo "{\\"id\\":\\"1234\\",\\"status\\":\\"$STUB_STATUS\\"}"',
    }
    for (const [name, body] of Object.entries(stubs)) {
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`)
      chmodSync(join(bin, name), 0o755)
    }
    const run = (status: string) => {
      const work = join(dir, status)
      mkdirSync(work)
      const log = join(work, 'tools.log')
      const result = signWithSystemBash(
        ['--app', dummyApp(work), '--dmg', join(work, 'Dummy.dmg'), '--identity', 'Developer ID Application: Test (ABCDE12345)', '--notarize'],
        { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_LOG: log, STUB_STATUS: status, APPLE_ID: 'someone', APPLE_PASSWORD: 'x', APPLE_TEAM_ID: 'ABCDE12345' })
      return { result, calls: readFileSync(log, 'utf8').trim().split('\n') }
    }
    const accepted = run('Accepted')
    assert.equal(accepted.result.status, 0, accepted.result.stdout + accepted.result.stderr)
    assert.deepEqual(accepted.calls, [
      'xcrun notarytool history --apple-id',
      'codesign --force scan-splat-solve',
      'codesign --force Dummy.app',
      'codesign --verify Dummy.app',
      'ditto -c app.zip',
      'xcrun notarytool submit app.zip',
      'xcrun stapler staple Dummy.app',
      'xcrun stapler validate Dummy.app',
      'spctl --assess Dummy.app',
      'ditto Dummy.app Dummy.app',
      'hdiutil create Dummy.dmg',
      'codesign --force Dummy.dmg',
      'codesign --verify Dummy.dmg',
      'xcrun notarytool submit Dummy.dmg',
      'xcrun stapler staple Dummy.dmg',
      'xcrun stapler validate Dummy.dmg',
      'spctl --assess Dummy.dmg',
    ])
    assert.match(accepted.result.stdout, /\nsigned, notarized and stapled: /)
    const refused = run('Invalid')
    assert.equal(refused.result.status, 1)
    assert.match(refused.result.stderr, /Apple did not accept app\.zip for notarization \(status: Invalid\)/)
    assert.equal(refused.calls.at(-1), 'xcrun notarytool log 1234', 'Apple\'s log of the refusal is asked for, and nothing goes on')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ── The store release workflows ───────────────────────────────────────────────────────────────

/** The release workflows that build for a store. Each is started by hand and signs, or uploads, only when asked. */
const STORE_RELEASES = ['android-release.yml', 'ios-release.yml', 'quest-release.yml']

const workflow = (file: string) => readFileSync(join(ROOT, '.github/workflows', file), 'utf8').replace(/\r\n/g, '\n')

/** A workflow's jobs, each job's text by its id. */
function jobsOf(wf: string): Record<string, string> {
  const jobs = wf.split(/^jobs:\n/m)[1] ?? ''
  return Object.fromEntries(jobs.split(/^ {2}(?=[\w-]+:\n)/m).filter(Boolean).map((job) => [job.slice(0, job.indexOf(':')), job]))
}

/** The scripts a workflow's run: steps hand to a shell, block or single line. */
function runScripts(wf: string): string[] {
  const blocks = [...wf.matchAll(/^( +)(?:- )?run: \|\n((?:\1 .*\n|\n)*)/gm)].map((m) => m[2]!)
  const lines = [...wf.matchAll(/^ +(?:- )?run: (?!\|)(.+)$/gm)].map((m) => m[1]!)
  return [...blocks, ...lines]
}

test('each store release workflow starts by hand, signs only when asked on main, and keeps secrets from the build', () => {
  for (const file of STORE_RELEASES) {
    const wf = workflow(file)
    assert.match(wf, /^on:\n {2}workflow_dispatch:\n {4}inputs:\n/m, `${file}: started by hand`)
    assert.doesNotMatch(wf, /^ {2}(push|pull_request|schedule|release):/m, `${file}: nothing else starts it`)
    const gates = [...wf.matchAll(/^ {6}(sign|upload):\n((?: {8}.*\n)+)/gm)]
    assert.ok(gates.some((gate) => gate[1] === 'sign'), `${file}: a sign input`)
    for (const gate of gates) assert.match(gate[2]!, /^ {8}default: false\n {8}type: boolean\n/m, `${file}: ${gate[1]} is off unless asked for`)
    assert.match(wf, /^permissions:\n {2}contents: read\n\n/m, `${file}: read-only`)
    assert.doesNotMatch(wf, /^ +[\w-]+: write$/m, `${file}: nothing writes`)
    for (const m of wf.matchAll(/uses: (\S+)/g)) assert.match(m[1]!, /^actions\/[\w-]+@[0-9a-f]{40}$/, `${file}: ${m[1]}`)
    const checkouts = wf.match(/- uses: actions\/checkout@/g)?.length ?? 0
    assert.equal(wf.match(/- uses: actions\/checkout@[^\n]*\n {8}with:\n {10}persist-credentials: false\n/g)?.length ?? 0, checkouts, `${file}: no checkout keeps its token`)
    const scripts = runScripts(wf)
    assert.ok(scripts.length > 5, `${file}: the run scripts were found`)
    for (const script of scripts) assert.doesNotMatch(script, /\$\{\{/, `${file}: values reach a script through env`)
    const jobs = jobsOf(wf)
    assert.doesNotMatch(jobs.build ?? '', /secrets\./, `${file}: the build sees no secret`)
    assert.match(jobs.build ?? '', /if \[ "\$SIGN" = true \] && \[ "\$REF" != refs\/heads\/main \]; then\n[\s\S]*?exit 1\n/, `${file}: signing off main stops the build`)
    assert.match(jobs.sign ?? '', /^ {4}if: inputs\.sign && github\.ref == 'refs\/heads\/main'\n/m, `${file}: the sign job runs only with sign, on main`)
    assert.match(jobs.sign ?? '', /^ {4}environment: [\w-]+\n/m, `${file}: behind an environment`)
    assert.doesNotMatch(jobs.sign ?? '', /\bnpm (ci|install|run)\b|gradlew /, `${file}: the sign job builds nothing`)
  }
})

test('the Android release checks what Google Play asks and uploads only to internal testing, a release the testers get unless draft is asked for', () => {
  const wf = workflow('android-release.yml')
  const jobs = jobsOf(wf)
  const build = jobs.build ?? ''
  assert.match(build, /web: build:web\n {12}tasks: bundleRelease assembleRelease\n/, 'the phone app: a bundle for Play and an APK')
  assert.match(build, /web: build:web:webxr\n {12}tasks: assembleRelease\n/, 'the headset app')
  assert.match(build, /grep -q "\^targetSdkVersion:'36'" badging\.txt/)
  assert.match(read('mobile/android/variables.gradle'), /targetSdkVersion = 36\n/)
  assert.match(build, /zipalign" -c -P 16 -v 4 "\$apk"/)
  assert.equal(build.match(/node scripts\/native\/check-page-size\.mjs --expect-libs "\$(apk|aab)"/g)?.length, 2, 'the APK and the bundle')
  assert.match(build, /dump config --bundle="\$aab"[\s\S]*?grep -q PAGE_ALIGNMENT_16K /)
  assert.match(build, /bundletool-all-1\.18\.3\.jar\n +echo "[0-9a-f]{64} {2}\$jar" \| sha256sum -c -\n/, 'the downloaded tool is checked against its digest')
  const upload = jobs.upload ?? ''
  assert.match(upload, /^ {4}if: inputs\.upload && inputs\.sign && github\.ref == 'refs\/heads\/main' && needs\.sign\.outputs\.signed == 'true'\n/m)
  assert.match(upload, /^ {4}environment: android-signing\n/m)
  assert.match(upload, /--track internal --release_status "\$RELEASE_STATUS" /)
  assert.ok(upload.includes("\n          RELEASE_STATUS: ${{ inputs.release_status || 'completed' }}\n"), 'the testers get it when started on its own too')
  assert.match(upload, /\n {12}draft\|completed\) ;;\n {12}\*\) echo "::error::[^\n]*"; exit 1 ;;\n/, 'completed or draft, nothing else')
  assert.match(wf, /\n {6}release_status:\n {8}description: [^\n]+\n {8}required: false\n {8}default: completed\n {8}type: choice\n {8}options:\n {10}- completed\n {10}- draft\n/, 'a dispatch offers draft and defaults to completed')
  assert.match(wf, /\n {6}release_status:\n {8}description: [^\n]+\n {8}required: false\n {8}default: completed\n {8}type: string\n/, 'a call defaults to completed')
  assert.doesNotMatch(wf, /default: draft\n/, 'nothing starts as a draft by default')
  assert.doesNotMatch(wf, /--track (production|beta|alpha)\b|release_status (inProgress|halted)|--rollout/, 'never production, never a staged rollout')
})

test('the iOS release archives unsigned, signs with a profile that fits, and uploads only on request, without altool', () => {
  const wf = workflow('ios-release.yml')
  const jobs = jobsOf(wf)
  assert.match(wf, /\n {6}runner:\n[\s\S]*?default: macos-26\n[\s\S]*?options:\n {10}- macos-26\n {10}- xcode-27\n/, 'Xcode is selectable')
  assert.match(jobs.build ?? '', /CODE_SIGNING_ALLOWED=NO archive\n/, 'the build job archives unsigned')
  assert.equal(wf.match(/-onlyUsePackageVersionsFromResolvedFile/g)?.length, 2, 'both archives build the resolved packages')
  const sign = jobs.sign ?? ''
  assert.match(sign, /^ {4}environment: ios-signing\n/m)
  assert.match(sign, /check-ios-profile\.sh "\$RUNNER_TEMP\/profile\.plist" "\$APPLE_TEAM_ID" com\.companionintelligence\.scan "\$certificate"\n/)
  assert.match(sign, /check-ios-archive\.sh" "\$RUNNER_TEMP\/Scan-signed\.xcarchive" "\$VERSION" "\$BUILD" --signed\n/)
  assert.match(sign, /elif \[ "\$UPLOAD" != true \]; then\n/, 'upload takes the upload input')
  assert.match(sign, /\n {8}if: steps\.secrets\.outputs\.sign == 'true' && steps\.secrets\.outputs\.upload == 'true'\n[\s\S]*?--destination upload /)
  for (const script of runScripts(wf)) assert.doesNotMatch(script, /altool/)
})

test('the iOS export options template holds no account value', () => {
  const template = read('mobile/ios/ExportOptions.template.plist')
  assert.match(template, /<key>method<\/key>\s*<string>app-store-connect<\/string>/)
  assert.match(template, /<key>destination<\/key>\s*<string>export<\/string>/)
  assert.match(template, /<key>teamID<\/key>\s*<string>TEAM_ID<\/string>/)
  assert.match(template, /<key>com\.companionintelligence\.scan<\/key>\s*<string>PROFILE_UUID<\/string>/)
  assert.match(template, /<key>manageAppVersionAndBuildNumber<\/key>\s*<false\/>/, 'the build number is the project\'s')
})

test('the iOS export options are filled from the team and the profile', macOnly, () => {
  const dir = mkdtempSync(join(tmpdir(), 'export-options-'))
  try {
    const out = join(dir, 'ExportOptions.plist')
    execFileSync('bash', [script('ios-export-options.sh'), '--team', 'ABCDE12345', '--profile', '11111111-2222-3333-4444-555555555555', '--destination', 'upload', '--out', out])
    const filled = readFileSync(out, 'utf8')
    assert.match(filled, /<key>teamID<\/key>\s*<string>ABCDE12345<\/string>/)
    assert.match(filled, /<key>destination<\/key>\s*<string>upload<\/string>/)
    assert.doesNotMatch(filled, /TEAM_ID|PROFILE_UUID/)
    const bad = spawnSync('bash', [script('ios-export-options.sh'), '--team', 'not a team', '--profile', 'x', '--out', out], { encoding: 'utf8' })
    assert.equal(bad.status, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('only an App Store profile of the team, for the app, with its entitlement and not expired, passes', macOnly, () => {
  const dir = mkdtempSync(join(tmpdir(), 'profile-'))
  try {
    const entitlements = (extra: string) => `<key>Entitlements</key><dict><key>application-identifier</key><string>ABCDE12345.com.companionintelligence.scan</string>${extra}</dict>`
    const limit = '<key>com.apple.developer.kernel.increased-memory-limit</key><true/>'
    const body = (expires: string, extra: string, more = '') =>
      `<key>Name</key><string>Scan</string><key>ExpirationDate</key><date>${expires}</date><key>TeamIdentifier</key><array><string>ABCDE12345</string></array>${entitlements(extra)}${more}`
    const check = (name: string, text: string) => {
      const file = join(dir, `${name}.plist`)
      writeFileSync(file, plist(text))
      return spawnSync('bash', [script('check-ios-profile.sh'), file, 'ABCDE12345', 'com.companionintelligence.scan'], { encoding: 'utf8' })
    }
    const next = `${new Date().getUTCFullYear() + 1}-01-01T00:00:00Z`
    const good = check('good', body(next, limit))
    assert.equal(good.status, 0, good.stderr)
    const cases: Array<[string, string, RegExp]> = [
      ['expired', body('2020-01-01T00:00:00Z', limit), /expired/],
      ['no-entitlement', body(next, ''), /increased-memory-limit/],
      ['development', body(next, `${limit}<key>get-task-allow</key><true/>`), /development profile/],
      ['ad-hoc', body(next, limit, '<key>ProvisionedDevices</key><array/>'), /not an App Store profile/],
    ]
    for (const [name, text, expected] of cases) {
      const result = check(name, text)
      assert.equal(result.status, 1, name)
      assert.match(result.stderr, expected, name)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an iOS archive is checked for what App Store Connect asks, and warned about for April 2027', macOnly, () => {
  const dir = mkdtempSync(join(tmpdir(), 'archive-'))
  try {
    const check = (name: string, changes: Record<string, string> = {}, privacy = true) => {
      const app = join(dir, name, 'Products/Applications/App.app')
      mkdirSync(app, { recursive: true })
      const values: Record<string, string> = {
        CFBundleIdentifier: '<string>com.companionintelligence.scan</string>',
        CFBundleShortVersionString: '<string>0.2.2</string>',
        CFBundleVersion: '<string>4</string>',
        MinimumOSVersion: '<string>18.0</string>',
        UILaunchStoryboardName: '<string>LaunchScreen</string>',
        UIApplicationSceneManifest: '<dict/>',
        ITSAppUsesNonExemptEncryption: '<false/>',
        DTSDKName: '<string>iphoneos27.0</string>',
        ...changes,
      }
      writeFileSync(join(app, 'Info.plist'), plist(Object.entries(values).map(([key, value]) => `<key>${key}</key>${value}`).join('')))
      if (privacy) writeFileSync(join(app, 'PrivacyInfo.xcprivacy'), plist(''))
      return spawnSync('bash', [script('check-ios-archive.sh'), join(dir, name), '0.2.2', '4'], { encoding: 'utf8' })
    }
    const now = check('good')
    assert.equal(now.status, 0, now.stderr)
    assert.doesNotMatch(now.stdout, /::warning::/)
    const xcode26 = check('sdk26', { DTSDKName: '<string>iphoneos26.4</string>' })
    assert.equal(xcode26.status, 0, xcode26.stderr)
    assert.match(xcode26.stdout, /::warning::built with iphoneos26\.4\. From April 2027/)
    const cases: Array<[string, Record<string, string>, boolean, RegExp]> = [
      ['sdk18', { DTSDKName: '<string>iphoneos18.5</string>' }, true, /iOS 26 SDK or later/],
      ['build', { CFBundleVersion: '<string>3</string>' }, true, /is build 3, not 4/],
      ['encryption', { ITSAppUsesNonExemptEncryption: '<true/>' }, true, /ITSAppUsesNonExemptEncryption/],
      ['privacy', {}, false, /PrivacyInfo/],
    ]
    for (const [name, changes, privacy, expected] of cases) {
      const result = check(name, changes, privacy)
      assert.equal(result.status, 1, name)
      assert.match(result.stderr, expected, name)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('with upload asked for and no key to sign with, the sign job says that nothing is uploaded', needsBash, () => {
  const cases = [
    { file: 'android-release.yml', step: 'See whether the upload key is there', shell: 'bash',
      secrets: ['ANDROID_KEYSTORE_BASE64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD'] },
    { file: 'ios-release.yml', step: 'See which signing secrets exist', shell: systemBash,
      secrets: ['APPLE_TEAM_ID', 'IOS_DIST_CERT_P12_BASE64', 'IOS_DIST_CERT_PASSWORD', 'IOS_PROVISIONING_PROFILE_BASE64', 'APPSTORE_ISSUER_ID', 'APPSTORE_KEY_ID', 'APPSTORE_PRIVATE_KEY'] },
  ]
  const NOT_UPLOADED = 'The unsigned (builds stand|archive stands)\\. Nothing is uploaded: the store takes only a signed build\\.$'
  for (const { file, step, shell, secrets } of cases) {
    const sign = jobsOf(workflow(file)).sign ?? ''
    const text = sign.split(/^ {6}- /m).find((chunk) => chunk.startsWith(`name: ${step}\n`)) ?? ''
    assert.match(text, /\n {10}UPLOAD: \$\{\{ inputs\.upload \}\}\n/, `${file}: the upload input reaches the script`)
    const none = Object.fromEntries(secrets.map((name) => [`HAS_${name}`, 'false']))
    const asked = runStep(stepScript(sign, step), { env: { ...none, UPLOAD: 'true' }, shell })
    assert.equal(asked.status, 0, asked.log)
    assert.match(asked.outputs, /^sign=false$/m, file)
    assert.match(asked.summary, new RegExp(NOT_UPLOADED, 'm'), `${file}: in the summary`)
    assert.match(asked.log, new RegExp(`^::warning::Nothing is signed: .*${NOT_UPLOADED}`, 'm'), `${file}: and in the warning`)
    const unasked = runStep(stepScript(sign, step), { env: { ...none, UPLOAD: 'false' }, shell })
    assert.equal(unasked.status, 0, unasked.log)
    assert.match(unasked.log, /^::warning::Nothing is signed: /m, file)
    assert.doesNotMatch(unasked.log + unasked.summary, /uploaded/, `${file}: nothing about an upload nobody asked for`)
  }
})

// ── The iOS sign job's inputs ─────────────────────────────────────────────────────────────────

/** A gzipped ustar archive of the entries given. Type 1 is a hard link and 2 a symbolic link, to `link`. */
function tarGz(entries: Array<{ name: string; text?: string; type?: '0' | '1' | '2'; link?: string }>): Buffer {
  const blocks = entries.flatMap(({ name, text = '', type = '0', link = '' }) => {
    const data = Buffer.from(text)
    const header = Buffer.alloc(512)
    header.write(name, 0, 100)
    header.write('0000644\x000000000\x000000000\0', 100)
    header.write(`${data.length.toString(8).padStart(11, '0')}\x0000000000000\0`, 124)
    header.write('        ', 148)
    header.write(type, 156)
    header.write(link, 157, 100)
    header.write('ustar\x0000', 257)
    header.write(`${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `, 148)
    return [header, data, Buffer.alloc((512 - (data.length % 512)) % 512)]
  })
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]))
}

const SPM_MANIFEST = 'mobile/ios/App/CapApp-SPM/Package.swift'
/** The packages the iOS app's Swift package takes from mobile/node_modules, as the lockfile names them. */
const iosPlugins = () => [...read(SPM_MANIFEST).matchAll(/\.package\([^)\n]*path: "\.\.\/\.\.\/\.\.\/(node_modules\/[^"]+)"/g)].map((m) => m[1]!)
const sha512 = (data: Buffer) => `sha512-${createHash('sha512').update(data).digest('base64')}`

/** Writes each file of `files` under `dir`. */
function writeTree(dir: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
}

/**
 * The sign job's fresh checkout, as far as its inputs go: the script, the app's Swift package, a lockfile whose
 * plugins are archives beside it (`recorded` gives another integrity than theirs), and one tracked file of the app.
 */
function signCheckout(dir: string, recorded?: string): string {
  const root = join(dir, 'checkout')
  writeTree(root, { 'mobile/ios/App/App/Info.plist': 'from the checkout\n', [SPM_MANIFEST]: read(SPM_MANIFEST) })
  mkdirSync(join(root, 'scripts/native'), { recursive: true })
  copyFileSync(script('ios-sign-inputs.sh'), join(root, 'scripts/native/ios-sign-inputs.sh'))
  chmodSync(join(root, 'scripts/native/ios-sign-inputs.sh'), 0o755)
  const packages = Object.fromEntries(iosPlugins().map((entry, i) => {
    const archive = tarGz([{ name: 'package/Package.swift', text: `// ${entry}, as the registry has it\n` }])
    const file = join(dir, `plugin-${i}.tgz`)
    writeFileSync(file, archive)
    return [entry, { resolved: pathToFileURL(file).href, integrity: recorded ?? sha512(archive) }]
  }))
  writeFileSync(join(root, 'mobile/package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages }))
  return root
}

const needsSignTools = { skip: (process.platform === 'win32' || spawnSync('jq', ['--version']).status !== 0) && 'needs bash, tar, curl, openssl and jq' }
// The runner's macOS tools first: its /bin/bash is 3.2, whatever newer one a developer's PATH has.
const systemPath = `/usr/bin:/bin:${process.env.PATH}`

test('every plugin the iOS app takes from node_modules is in the lockfile, at the registry and with a SHA-512', () => {
  const lock = JSON.parse(read('mobile/package-lock.json'))
  assert.ok(iosPlugins().length > 0)
  for (const entry of iosPlugins()) {
    assert.match(lock.packages[entry]?.resolved ?? '', /^https:\/\/registry\.npmjs\.org\//, entry)
    assert.match(lock.packages[entry]?.integrity ?? '', /^sha512-[A-Za-z0-9+/]{86}==$/, entry)
  }
})

test('the iOS sign job builds from its own checkout, adding only what cap sync made and the lockfile\'s plugins', needsSignTools, () => {
  const jobs = jobsOf(workflow('ios-release.yml'))
  const dir = mkdtempSync(join(tmpdir(), 'ios-inputs-'))
  try {
    // The build job's tree, after one of its dependencies rewrote what the signed build is made from.
    const built = join(dir, 'built')
    writeTree(built, {
      'mobile/ios/App/App/public/index.html': 'the web app\n',
      'mobile/ios/App/App/public/assets/app.js': 'its script\n',
      'mobile/ios/App/App/capacitor.config.json': '{}\n',
      'mobile/ios/App/App/config.xml': '<widget/>\n',
      'mobile/ios/App/App/Info.plist': 'rewritten\n',
      'mobile/ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme': 'a script action\n',
      'mobile/ios/debug.xcconfig': 'rewritten\n',
      ...Object.fromEntries(iosPlugins().map((entry) => [`mobile/${entry}/Package.swift`, 'rewritten\n'])),
    })
    const packed = runStep(stepScript(jobs.build ?? '', 'Pack what cap sync made, for the sign job'), { cwd: built })
    assert.equal(packed.status, 0, packed.log)
    const root = signCheckout(dir)
    const temp = join(dir, 'runner')
    mkdirSync(join(temp, 'input'), { recursive: true })
    copyFileSync(join(built, 'scan-ios-sign-input.tar.gz'), join(temp, 'input/scan-ios-sign-input.tar.gz'))
    const placed = runStep(stepScript(jobs.sign ?? '', 'Put the build\'s inputs in place'), { cwd: root, env: { RUNNER_TEMP: temp, PATH: systemPath } })
    assert.equal(placed.status, 0, placed.log)
    const text = (path: string) => readFileSync(join(root, 'mobile', path), 'utf8')
    assert.equal(text('ios/App/App/public/index.html'), 'the web app\n')
    assert.equal(text('ios/App/App/public/assets/app.js'), 'its script\n')
    assert.equal(text('ios/App/App/capacitor.config.json'), '{}\n')
    assert.equal(text('ios/App/App/config.xml'), '<widget/>\n')
    assert.equal(text('ios/App/App/Info.plist'), 'from the checkout\n', 'a tracked file stays the checkout\'s')
    assert.deepEqual(readdirSync(join(root, 'mobile/ios')), ['App'])
    assert.deepEqual(readdirSync(join(root, 'mobile/ios/App')).sort(), ['App', 'CapApp-SPM'])
    for (const entry of iosPlugins()) assert.equal(text(`${entry}/Package.swift`), `// ${entry}, as the registry has it\n`)
    assert.deepEqual(readdirSync(temp), ['input'], 'nothing is left beside the download')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the iOS sign inputs refuse more than the build makes, a link, a way out, and a plugin the lockfile does not record', needsSignTools, () => {
  const made = [{ name: 'public/index.html', text: 'x' }, { name: 'capacitor.config.json', text: '{}' }, { name: 'config.xml', text: 'x' }]
  const cases: Array<[string, Parameters<typeof tarGz>[0], RegExp, string?]> = [
    ['a file besides', [...made, { name: 'Info.plist', text: 'rewritten' }], /holds more than the build makes: \S*Info\.plist/],
    ['a symbolic link', [...made, { name: 'public/link', type: '2', link: '../../Info.plist' }], /holds a link or a special file/],
    ['a hard link', [...made, { name: 'public/twin', type: '1', link: 'config.xml' }], /holds a link or a special file/],
    ['a way out', [...made, { name: 'public/../../escaped', text: 'x' }], /\.\./],
    ['too little', made.slice(0, 2), /lacks public\/, capacitor\.config\.json or config\.xml/],
    ['another plugin', made, /is not the node_modules\/@capacitor\/app that mobile\/package-lock\.json records/, sha512(Buffer.from('something else'))],
  ]
  for (const [what, entries, expected, recorded] of cases) {
    const dir = mkdtempSync(join(tmpdir(), 'ios-refused-'))
    try {
      const root = signCheckout(dir, recorded)
      const temp = join(dir, 'runner')
      mkdirSync(temp)
      writeFileSync(join(dir, 'input.tar.gz'), tarGz(entries))
      const result = spawnSync('bash', [join(root, 'scripts/native/ios-sign-inputs.sh'), join(dir, 'input.tar.gz')],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: systemPath, RUNNER_TEMP: temp } })
      assert.notEqual(result.status, 0, what)
      assert.match(result.stderr, expected, what)
      assert.equal(readFileSync(join(root, 'mobile/ios/App/App/Info.plist'), 'utf8'), 'from the checkout\n', what)
      assert.ok(!existsSync(join(root, 'mobile/node_modules')), `${what}: no plugin is unpacked`)
      assert.equal(existsSync(join(root, 'mobile/ios/App/App/public')), recorded !== undefined, `${what}: a refused tarball places nothing`)
      assert.deepEqual(readdirSync(temp), [], `${what}: nothing is left behind`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

test('the iOS build stops when it changes a file the sign job takes from its own checkout', needsBash, () => {
  const build = stepScript(jobsOf(workflow('ios-release.yml')).build ?? '', 'Build and sync the web app')
  const dir = mkdtempSync(join(tmpdir(), 'ios-sync-'))
  try {
    // A stand-in for `npm run build --prefix mobile`: what cap sync writes, and what $STUB writes besides.
    writeTree(dir, { 'bin/npm': '#!/bin/sh\nmkdir -p mobile/ios/App/App/public\necho x > mobile/ios/App/App/public/index.html\n[ -z "$STUB" ] || echo changed >> "$STUB"\n' })
    chmodSync(join(dir, 'bin/npm'), 0o755)
    // Nothing of a git hook's environment, nor of this machine's git settings, reaches the throwaway repository.
    const hermetic = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))), ...hermetic }
    const repo = join(dir, 'repo')
    writeTree(repo, { 'mobile/ios/.gitignore': 'App/App/public/\n', [SPM_MANIFEST]: 'as committed\n' })
    for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'x']]) {
      execFileSync('git', args, { cwd: repo, env, stdio: 'ignore' })
    }
    const run = (stub: string) => runStep(build, { cwd: repo, env: { ...hermetic, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, STUB: stub } })
    const same = run('')
    assert.equal(same.status, 0, same.log)
    for (const changed of [SPM_MANIFEST, 'mobile/ios/App/App/Extra.swift']) {
      const result = run(changed)
      assert.equal(result.status, 1, changed)
      assert.ok(result.log.includes(changed) && /::error::the build changed or added files under mobile\/ios/.test(result.log), result.log)
      execFileSync('git', ['checkout', '-q', '--', '.'], { cwd: repo, env })
      rmSync(join(repo, 'mobile/ios/App/App/Extra.swift'), { force: true })
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the Quest release checks the APK as Meta asks, keeps one certificate, and uploads nothing', () => {
  const wf = workflow('quest-release.yml')
  const jobs = jobsOf(wf)
  const build = jobs.build ?? ''
  assert.match(build, /\.\/gradlew :app:testDebugUnitTest :app:assembleRelease --no-daemon\n/)
  assert.match(build, /node scripts\/native\/check-quest-apk\.mjs meta\/app\/build\/outputs\/apk\/release\/app-release-unsigned\.apk\n/)
  assert.match(build, /node scripts\/native\/third-party-notices\.mjs --shell quest\n/)
  assert.match(build, /npm ci --ignore-scripts[\s\S]*?:app:assembleRelease[\s\S]*?third-party-notices\.mjs --shell quest[\s\S]*?check-quest-apk\.mjs[\s\S]*?sign-apk\.sh --throwaway/,
    'compare the built APK against fresh references before signing')
  assert.match(build, /cp LICENSE release\/notices\/LICENSE\.txt\n/)
  assert.match(build, /cp meta\/build\/third-party-notices\/\* release\/notices\/\n/)
  const sign = jobs.sign ?? ''
  assert.match(sign, /^ {4}environment: quest-release\n/m)
  assert.match(sign, /scripts\/native\/sign-apk\.sh "\$\{unsigned\[0\]\}"/)
  assert.match(sign, /EXPECTED_CERT: \$\{\{ vars\.QUEST_CERT_SHA256 \}\}[\s\S]*?\[ "\$digest" != "\$expected" \]; then\n[\s\S]*?exit 1\n/, 'another certificate stops it')
  for (const script of runScripts(wf)) assert.doesNotMatch(script, /ovr-platform-util|curl /, 'nothing goes to Meta')
  const gradle = read('meta/app/build.gradle.kts')
  assert.match(gradle, /minSdk = 34\n {8}targetSdk = 34\n/, 'what Meta asks of a new immersive app')
})

test('an APK is signed with apksigner, or with its jar where the build tools are for Windows, also in folders with a space', needsBash, () => {
  const sign = (tools: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), 'sign apk '))
    try {
      writeTree(dir, { 'app.apk': 'apk', 'tools/zipalign': '#!/bin/sh\n', ...tools })
      for (const tool of ['tools/zipalign', ...Object.keys(tools)]) chmodSync(join(dir, tool), 0o755)
      const result = spawnSync('bash', [script('sign-apk.sh'), join(dir, 'app.apk'), join(dir, 'signed.apk')], {
        encoding: 'utf8',
        env: { ...process.env, ANDROID_BUILD_TOOLS: join(dir, 'tools'), JAVA_HOME: join(dir, 'jdk'), SIGN_KEYSTORE: 'key', SIGN_STORE_PASSWORD: 'x', SIGN_KEY_ALIAS: 'release', SIGN_KEY_PASSWORD: 'x' },
      })
      return { ...result, signed: existsSync(join(dir, 'signed.apk')) }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  // Stands in for apksigner: its last argument is the APK, which comes after --out and the signed one.
  const signer = `if [ "$1" = verify ]; then
  echo 'Verified using v2 scheme (APK Signature Scheme v2): true'
  echo 'Signer #1 certificate SHA-256 digest: ab'
  exit
fi
while [ "$1" != --out ]; do shift; done
cp "$3" "$2"
`
  // Stands in for the JDK's java, which is given apksigner's jar.
  const java = `#!/bin/sh
[ "$1" = -jar ] && [ -f "$2" ] || exit 9
shift 2
${signer}`
  for (const [name, tools] of Object.entries({
    apksigner: { 'tools/apksigner': `#!/bin/sh\n${signer}` },
    'its jar': { 'tools/apksigner.bat': 'exit /b 1', 'tools/lib/apksigner.jar': 'jar', 'jdk/bin/java': java },
  })) {
    const { status, stdout, stderr, signed } = sign(tools)
    assert.equal(status, 0, `${name}: ${stderr}`)
    assert.equal(stdout, 'Signer #1 certificate SHA-256 digest: ab\n', name)
    assert.ok(signed, name)
  }
  const none = sign({})
  assert.equal(none.status, 1)
  assert.match(none.stderr, /::error::no apksigner in /)
})

test('the Quest release keeps a signed APK only when its certificate is the one QUEST_CERT_SHA256 names', needsBash, () => {
  const sign = jobsOf(workflow('quest-release.yml')).sign ?? ''
  assert.match(sign, /\n {6}- uses: actions\/upload-artifact@[^\n]*\n {8}if: steps\.secrets\.outputs\.sign == 'true'\n {8}with:\n {10}name: scan-quest-release-signed\n/, 'nothing is kept from a failed signing')
  const step = stepScript(sign, 'Sign the APK, and hold it to the release certificate')
  const digest = 'ab'.repeat(32)
  const run = (expected: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'quest-sign-'))
    try {
      // The checkout, with a stand-in for the signing script that names the certificate as apksigner does.
      writeTree(dir, {
        'checkout/scripts/native/sign-apk.sh': `#!/bin/sh\ncp "$1" "$2"\necho "Signer #1 certificate SHA-256 digest: ${digest}"\n`,
        'runner/unsigned/companion-scan-quest_1.0.0-1-unsigned.apk': 'apk',
        'runner/unsigned/notices/NOTICES.txt': 'notices',
      })
      chmodSync(join(dir, 'checkout/scripts/native/sign-apk.sh'), 0o755)
      const result = runStep(step, {
        cwd: join(dir, 'checkout'),
        env: { RUNNER_TEMP: join(dir, 'runner'), KEYSTORE_BASE64: 'a2V5', SIGN_STORE_PASSWORD: 'x', KEY_PASSWORD: '', SIGN_KEY_ALIAS: 'release', EXPECTED_CERT: expected },
      })
      assert.ok(!existsSync(join(dir, 'runner/quest-release-key')), 'the keystore does not outlive the step')
      return { ...result, sums: existsSync(join(dir, 'checkout/signed/SHA256SUMS.txt')) }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  const unset = run('')
  assert.equal(unset.status, 1, unset.log)
  assert.match(unset.log, new RegExp(`^::error::QUEST_CERT_SHA256 is not set.* This key's certificate SHA-256 is ${digest}:`, 'm'))
  assert.match(unset.summary, new RegExp(digest), 'the digest to set it to is in the summary')
  assert.ok(!unset.sums)
  const another = run('cd'.repeat(32))
  assert.equal(another.status, 1, another.log)
  assert.match(another.log, /::error::the APK is signed with the certificate \S+, not the one in QUEST_CERT_SHA256/)
  assert.ok(!another.sums)
  // As keytool prints it.
  const same = run(Array(32).fill('AB').join(':'))
  assert.equal(same.status, 0, same.log)
  assert.equal(same.summary, `Signed with the certificate SHA-256 ${digest}.\n`)
  assert.ok(same.sums)
})

// ── The container image ───────────────────────────────────────────────────────────────────────

test('the container is pushed only with publish on, by the one job that may write packages', () => {
  const wf = workflow('docker-publish.yml')
  assert.match(wf, /^on:\n {2}workflow_dispatch:\n {4}inputs:\n {6}publish:\n {8}description: [^\n]+\n {8}required: false\n {8}default: false\n {8}type: boolean\n/m, 'publish is off unless asked for')
  assert.doesNotMatch(wf, /^ {2}(push|pull_request|schedule|release):/m, 'nothing but a dispatch starts it')
  assert.match(wf, /^permissions:\n {2}contents: read\n\n/m, 'every job reads by default')
  const jobs = jobsOf(wf)
  assert.deepEqual(Object.keys(jobs), ['build', 'arm64', 'publish'])
  assert.doesNotMatch(jobs.build ?? '', /packages: write|docker login|push: true|secrets\./, 'the build and its gates push nothing and see no token')
  assert.doesNotMatch(jobs.arm64 ?? '', /packages: write|docker login|docker push|push: true|imagetools|secrets\.|GITHUB_TOKEN/, 'the arm64 build and its gates push nothing and see no token')
  assert.doesNotMatch(jobs.arm64 ?? '', /^ {4}permissions:/m, 'the arm64 job has only the workflow\'s read access')
  const publish = jobs.publish ?? ''
  assert.match(jobs.arm64 ?? '', /^ {4}needs: build\n {4}if: inputs\.publish \|\| inputs\.rehearse_arm64\n {4}runs-on: ubuntu-24\.04-arm\n/m, 'built on arm hardware, after the gates, and only when asked')
  assert.match(publish, /^ {4}needs: \[build, arm64\]\n {4}if: inputs\.publish\n/m, 'after both gates, and only when asked')
  assert.match(publish, /^ {4}permissions:\n {6}contents: read\n {6}packages: write\n/m)
  assert.equal(wf.match(/^ +[\w-]+: write$/gm)?.length, 1, 'write is granted once')
  assert.match(publish, /\n {10}GITHUB_TOKEN: \$\{\{ secrets\.GITHUB_TOKEN \}\}\n/, 'the token reaches docker login through env')
  assert.match(stepScript(publish, 'Log in to GHCR'), /^printf '%s' "\$GITHUB_TOKEN" \| docker login ghcr\.io -u "\$OWNER" --password-stdin$/)
  for (const script of runScripts(wf)) assert.doesNotMatch(script, /\$\{\{/, 'values reach a script through env')
})

test('a dry run of the container build says in its summary that nothing was pushed', needsBash, () => {
  const say = stepScript(jobsOf(workflow('docker-publish.yml')).build ?? '', 'Say whether this run publishes')
  const TAGS = 'ghcr.io/o/image:sha-abc1234,ghcr.io/o/image:latest'
  const dry = runStep(say, { env: { PUBLISH: 'false', TAGS } })
  assert.equal(dry.status, 0, dry.log)
  assert.match(dry.summary, /^Nothing was pushed: publish is off\.[^\n]* ghcr\.io\/o\/image:sha-abc1234 ghcr\.io\/o\/image:latest\n$/)
  const live = runStep(say, { env: { PUBLISH: 'true', TAGS } })
  assert.doesNotMatch(live.summary, /Nothing was pushed/)
})

/** The names of the container's two gates, as the workflow writes them. */
const HEALTH_GATE = '"Gate: /health reports ok"'
const PAGES_GATE = '"Gate: static UI served (scanner + editor)"'

/** A job's steps in order: each one's name as written, or '' for one without, and its text without comment lines. */
function stepsOf(job: string): Array<{ name: string; text: string }> {
  return job.split(/^ {6}- /m).slice(1).map((step) => ({
    name: step.match(/^name: (.+)\n/)?.[1] ?? '',
    text: step.replace(/^ *#.*\n/gm, '').trimEnd(),
  }))
}

test('the publish job boots and gates the amd64 image on the builder that pushes it, before it signs in', () => {
  const jobs = jobsOf(workflow('docker-publish.yml'))
  const publish = jobs.publish ?? ''
  const steps = stepsOf(publish)
  const order = ['Set up Docker Buildx', 'Build image (load for testing)', 'Start container', HEALTH_GATE, PAGES_GATE, 'Load the arm64 image that passed its gates', 'Log in to GHCR', 'Push the amd64 image', 'Push the arm64 image', 'Join them under the tags']
  const at = order.map((name) => steps.findIndex((step) => step.name === name))
  assert.ok(at.every((index, i) => index > (at[i - 1] ?? -1)), `the publish job has ${order.join(', ')}, in that order: ${at.join(' ')}`)
  const text = (name: string) => steps.find((step) => step.name === name)!.text
  // A step without a condition of its own runs only when all before it passed.
  for (const name of order) assert.doesNotMatch(text(name), /^ {8}if:/m, `${name}: runs only after what is before it passed`)
  assert.doesNotMatch(publish, /continue-on-error/, 'no failure is passed over')

  for (const name of ['Start container', HEALTH_GATE, PAGES_GATE]) {
    assert.equal(stepScript(publish, name), stepScript(jobs.build ?? '', name), `${name}: as the build job does it`)
  }
  const load = text('Build image (load for testing)')
  assert.match(load, /^ {10}load: true\n {10}platforms: linux\/amd64\n/m)
  assert.match(load, /^ {10}cache-from: type=gha$/m, 'from what the build job built, when the cache has it')
  assert.doesNotMatch(load, /push:/)
  const tag = load.match(/^ {10}tags: (\S+)$/m)?.[1]
  assert.ok(tag, 'the image to gate has a name')
  assert.ok(text('Start container').includes(`\n          IMAGE: ${tag}\n`), 'what is booted is what was just built')

  // The loaded image survives container teardown. A second build would allow a cache miss to change it.
  assert.equal(publish.match(/uses: docker\/build-push-action@/g)?.length, 1, 'build once on this runner')
  assert.doesNotMatch(publish, /push: true|docker (?:buildx )?build\b/)
  assert.match(load, /^ {10}provenance: false\n {10}sbom: false$/m)
  const push = stepScript(publish, 'Push the amd64 image')
  assert.ok(push.includes(`docker tag ${tag} "$AMD64_TAG"\n`), 'the image started above is the source of the tag')
  assert.match(push, /^docker push "\$AMD64_TAG"$/m)
  assert.equal(publish.match(/docker push /g)?.length, 2, 'one push per tested image')
  assert.equal(publish.match(/docker buildx imagetools create /g)?.length, 1, 'and one step joins them')
  assert.doesNotMatch(publish, /setup-qemu-action|linux\/amd64,linux\/arm64/, 'nothing is emulated: Node 26 crashes under QEMU')
})

test('the arm64 image is built on arm hardware, gated as the amd64 image is, and the image that passed is the one pushed', () => {
  const jobs = jobsOf(workflow('docker-publish.yml'))
  const arm = jobs.arm64 ?? ''
  const publish = jobs.publish ?? ''
  const steps = stepsOf(arm)
  const order = ['Set up Docker Buildx', 'Build image (load for testing)', 'Start container', HEALTH_GATE, PAGES_GATE, 'Save the gated image', 'Keep the gated image for the publish job']
  const at = order.map((name) => steps.findIndex((step) => step.name === name))
  assert.ok(at.every((index, i) => index > (at[i - 1] ?? -1)), `the arm64 job has ${order.join(', ')}, in that order: ${at.join(' ')}`)
  const text = (name: string) => steps.find((step) => step.name === name)!.text
  assert.match(workflow('docker-publish.yml'), /rehearse_arm64:\n +description: [^\n]+\n +required: false\n +default: false\n +type: boolean/)
  for (const name of order.slice(0, -2)) assert.doesNotMatch(text(name), /^ {8}if:/m, name)
  for (const name of order.slice(-2)) assert.match(text(name), /^ {8}if: inputs\.publish$/m, name)
  assert.doesNotMatch(arm, /continue-on-error/, 'no failure is passed over')
  for (const name of ['Start container', HEALTH_GATE, PAGES_GATE]) {
    assert.equal(stepScript(arm, name), stepScript(jobs.build ?? '', name), `${name}: as the build job does it`)
  }
  const load = text('Build image (load for testing)')
  assert.match(load, /^ {10}load: true\n {10}platforms: linux\/arm64\n/m)
  assert.match(load, /^ {10}provenance: false\n {10}sbom: false$/m)
  assert.doesNotMatch(load, /push:/)
  const tag = load.match(/^ {10}tags: (\S+)$/m)?.[1]
  assert.ok(tag, 'the image to gate has a name')
  assert.ok(text('Start container').includes(`\n          IMAGE: ${tag}\n`), 'what is booted is what was just built')
  assert.match(stepScript(arm, 'Save the gated image'), new RegExp(`^docker save ${tag} -o arm64-image\\.tar$`), 'what is kept is what was booted')
  // The publish job loads that file and pushes that image, nothing rebuilt.
  assert.match(publish, /name: arm64-image\n/, 'the file it fetches is the one the arm64 job keeps')
  const push = stepScript(publish, 'Push the arm64 image')
  assert.match(push, new RegExp(`docker tag ${tag} "\\$ARM64_TAG"`))
  assert.match(push, /^docker load -i arm64-image\.tar$/m)
})

test('container promotion pushes only each tested image and stops on load, tag or push failure', needsBash, () => {
  const publish = jobsOf(workflow('docker-publish.yml')).publish ?? ''
  const dir = mkdtempSync(join(tmpdir(), 'scan-promote-'))
  try {
    writeTree(dir, { docker: '#!/bin/sh\necho "docker $*"\nif [ "$1" = "$FAIL" ]; then exit 11; fi\n' })
    chmodSync(join(dir, 'docker'), 0o755)
    for (const arch of ['amd64', 'arm64']) {
      const source = arch === 'amd64' ? 'ci-web-xr-scan:gate' : 'ci-web-xr-scan:gate-arm64'
      const target = 'ghcr.io/test/scan:sha-abc1234-' + arch
      const variable = arch.toUpperCase() + '_TAG'
      const step = 'Push the ' + arch + ' image'
      for (const name of [step, 'Join them under the tags']) {
        const body = stepsOf(publish).find(s => s.name === name)!.text
        assert.ok(body.includes(variable + ': ${{ env.IMAGE_NAME }}:sha-${{ needs.build.outputs.short }}-' + arch + '\n'), name)
      }
      const run = (FAIL = '') => runStep(stepScript(publish, step), {
        env: { PATH: dir + ':/bin:/usr/bin', [variable]: target, FAIL },
      })
      const commands = [
        ...(arch === 'arm64' ? ['docker load -i arm64-image.tar'] : []),
        'docker tag ' + source + ' ' + target,
        'docker push ' + target,
      ]
      const success = run()
      assert.equal(success.status, 0, success.log)
      assert.deepEqual(success.log.trim().split('\n'), commands)
      for (const [i, command] of commands.entries()) {
        const failure = run(command.split(' ')[1])
        assert.equal(failure.status, 11, failure.log)
        assert.deepEqual(failure.log.trim().split('\n'), commands.slice(0, i + 1))
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('each gate of the publish job fails for a container that is not healthy or a page that is missing', needsBash, () => {
  const publish = jobsOf(workflow('docker-publish.yml')).publish ?? ''
  const dir = mkdtempSync(join(tmpdir(), 'gate-'))
  try {
    // The container as the gates see it through curl: /health answers $BODY, and every page is there but $MISSING.
    writeTree(dir, {
      curl: '#!/bin/sh\nfor url; do :; done\ncase "${url#http://localhost:8080}" in\n  /health) printf %s "$BODY" ;;\n  "$MISSING") printf 404 ;;\n  *) printf 200 ;;\nesac\n',
      docker: '#!/bin/sh\necho "docker $*"\n',
      sleep: '#!/bin/sh\n',
    })
    for (const name of ['curl', 'docker', 'sleep']) chmodSync(join(dir, name), 0o755)
    const gate = (name: string, BODY: string, MISSING = '') => runStep(stepScript(publish, name), { env: { PATH: `${dir}:${process.env.PATH}`, BODY, MISSING } })
    const healthy = gate(HEALTH_GATE, '{ "status": "ok" }')
    assert.equal(healthy.status, 0, healthy.log)
    const unhealthy = gate(HEALTH_GATE, '{"status":"starting","child":{"status":"ok"}}')
    assert.equal(unhealthy.status, 1, unhealthy.log)
    assert.match(unhealthy.log, /^container never became healthy$/m)
    const served = gate(PAGES_GATE, '')
    assert.equal(served.status, 0, served.log)
    for (const path of ['/', '/scanner.html', '/viewer.html', '/pair.html', '/agents.html', '/icon-192.png']) {
      const missing = gate(PAGES_GATE, '', path)
      assert.equal(missing.status, 1, missing.log)
      assert.ok(missing.log.includes(`GET ${path} → 404\n`), missing.log)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

