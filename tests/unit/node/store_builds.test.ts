/**
 * The checks and scripts the store-bound builds run (the release workflows under .github/workflows/): what a Quest
 * release APK must say before it goes to Meta.
 *
 * Run: npm run test:store-builds
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_APK_BYTES, parseXmltree, questApkProblems } from '../../../scripts/native/check-quest-apk.mjs'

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
