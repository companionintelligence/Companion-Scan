/**
 * The checks and scripts the store-bound builds run (the release workflows under .github/workflows/): what a Quest
 * release APK must say before it goes to Meta, and whether native libraries load on 16 KB memory pages.
 *
 * Run: npm run test:store-builds
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32 } from 'node:zlib'
import { MAX_APK_BYTES, parseXmltree, questApkProblems } from '../../../scripts/native/check-quest-apk.mjs'
import { elfLoadAlignment, nativeLibraries, pageSizeProblems, zipNames } from '../../../scripts/native/check-page-size.mjs'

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
            A: http://schemas.android.com/apk/res/android:excludeFromRecents(0x01010017)=true
              E: intent-filter (line=70)
                  E: action (line=71)
                    A: http://schemas.android.com/apk/res/android:name(0x01010003)="android.intent.action.MAIN" (Raw: "android.intent.action.MAIN")
          E: activity (line=90)
            A: http://schemas.android.com/apk/res/android:name(0x01010003)="com.example.Other" (Raw: "com.example.Other")
`

test('the xmltree of a manifest is read as elements with their attributes', () => {
  const [manifest] = parseXmltree(XMLTREE).children
  assert.equal(manifest?.name, 'manifest')
  assert.equal(manifest?.attributes.installLocation, '0')
  assert.equal(manifest?.attributes.package, 'com.companionintelligence.scan.quest')
  const [application] = manifest?.children ?? []
  assert.deepEqual(application?.children.map((child: { name: string }) => child.name), ['activity', 'activity'])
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
    ['no launcher', BADGING, XMLTREE.replace('android.intent.action.MAIN" (Raw: "android.intent.action.MAIN")', 'android.intent.action.VIEW" (Raw: "android.intent.action.VIEW")'), /no activity answers/],
  ]
  for (const [what, badging, xmltree, expected] of cases) {
    const problems = questApkProblems({ badging, xmltree, size: 1 })
    assert.equal(problems.length, 1, `${what}: ${problems.join('; ')}`)
    assert.match(problems[0]!, expected, what)
  }
  assert.match(questApkProblems({ badging: BADGING, xmltree: XMLTREE, size: MAX_APK_BYTES }).join(), /under 1 GB/)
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
function zipOf(files: Record<string, Buffer>): Buffer {
  const locals: Buffer[] = []
  const entries: Buffer[] = []
  let offset = 0
  for (const [name, data] of Object.entries(files)) {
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
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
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

const ISSUER_SCRIPT = join(resolve(dirname(fileURLToPath(import.meta.url)), '../../..'), 'scripts/native/developer-id-issuer.sh')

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
