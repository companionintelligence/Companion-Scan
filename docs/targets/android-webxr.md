# Android app, WebXR only

The Android shell of [android-arcore.md](android-arcore.md), built so that the scanner runs WebXR
and nothing else. It is for devices that run apps on Android but have no ARCore. Two have pages:

- [XREAL Aura](xreal-aura.md): wired XR glasses, with apps running on Android XR on a Compute Puck.
- [PICO](pico.md): PICO's headsets, on PICO OS 5 (PICO 4, PICO 4 Ultra, Neo3) and PICO OS 6 (PICO Space Pro).

Whether this APK can scan depends on the device's WebView having WebXR. Each device page says
what its documents state, and what the first run there must find out:

- PICO OS 6: PICO documents WebXR in its WebView.
- Android XR and PICO OS 5: their documents do not say.

Plan: [wave 17](../factory/17-xr-device-targets/README.md).

## First launch

[<img src="../images/screens/devices/android-webxr.png" width="260" alt="Scan WebXR welcome with Enter code or scan QR">](../images/screens/devices/android-webxr.png)

The installed **Scan WebXR** APK shows **Scan with your headset** and **Enter code or scan QR** on the Android 16 emulator. [Compare the Android packages](../images/screens/devices/README.md#android-variants). The welcome screen verifies the package UI. Use the [headset tests](#test) to establish whether the device can enter an XR session. [Package checks](../../mobile/tests/native-config.test.mjs) · [Pairing tests](../../tests/mock-device-ui.spec.ts)

## What it is

- **Scan WebXR** on the launcher, with a badged icon (`mobile/android/app/src/runtime-webxr/res`). Its
  package ID is `com.companionintelligence.scan.webxr`, separate from the default build (`mobile/tests/native-config.test.mjs`).
- **WebXR only.** The web bundle is built with `VITE_AR_RUNTIME=webxr`
  (`scripts/native/build-web.mjs --ar-runtime=webxr`). `pageForcedRuntime` in
  `src/ar/runtime-select.ts` then forces WebXR, whatever the address says.
- **No ARCore session.** The scanner never starts one, but it still asks
  `ScanAR.capabilities()` once at start, so ARCore's availability check runs. The ARCore library
  stays in the APK, because the Android project is the default one.
- **No 8th Wall engine.** The bundle leaves the engine out, as the desktop app's window bundle does
  (`bundlesEngine`). So:
  - `index.html` asks for no `xr.js`. `vite.config.ts` writes
    `<meta name="scan-ar-runtime" content="webxr">` at the top of `<head>`, and the loader reads it.
  - The engine's notice is gone from `THIRD-PARTY-NOTICES.txt` and from Legal notices
    (`engineInBundle` in `src/ar/engine-state.ts`).
  - ARCore's disclosure stays, because the library is in the APK.
- **No runtime switch.** The button that switches between WebXR and 8th Wall is hidden: this
  bundle has no 8th Wall.
- **If tracking fails**, check the browser separately. On PICO, **Live tracking unavailable** can offer a browser attempt at `/webxr.html?xrscene=on` on the configured server. Without a server, use a simulated room to inspect controls. A preview can have planes and poses without camera images. Verify a saved photo separately. [Browser recovery and preview tests](../../tests/mock-pico-webxr.spec.ts)
- Scan WebXR uses `com.companionintelligence.scan.webxr` for its package and sign-in scheme.
  `ExampleInstrumentedTest.onlyThisVariantsSignInReturnOpensTheApp` checks the return on Android.
- **No device's own libraries, permissions or manifest entries.** Native runtimes for Android XR
  and for PICO are tickets of their own (wave 17, 0003 and 0005).

## Status

- **Installed on one XREAL Aura, where it opens but cannot capture** (2026-11-24, from `60e9681`).
  - The puck's WebView has no WebXR.
  - The details are on [xreal-aura.md](xreal-aura.md#status).
  - It has not run on a PICO headset.
- **Builds here** (2026-11-24). On `main` at `1deaad7`, this change's tree:
  - built a bundle of 63.8 MB with no engine files;
  - built a debug APK of about 25 MB, with no engine files in its assets.
  - `aapt2 dump badging` shows the default build's package, version and permissions.
- **Checked in Chromium, not on a device:**
  - Served on its own, the built bundle requested no `xr.js`. Its start screen read "WebXR is
    not available here", and the runtime switch was hidden.
  - A dev server run with `VITE_AR_RUNTIME=webxr`, and with no `?ar=` in the address, chose WebXR
    under the `?mock=webxr` emulator and requested no `xr.js`. No session was started.
- **CI:** the Mobile Build workflow has a job for this build, "Android, WebXR only (debug APK)".
  It checks that the bundle left the engine out before Gradle runs.
  - It passed in run 45480257543 on 2026-11-24, at `da82b88` on `feat/xreal-aura-target`, which merged as #308.
    The workflow has not changed since.
  - Native Release does not build this APK. Android Release
    ([`android-release.yml`](../../.github/workflows/android-release.yml)) builds a release one,
    unsigned with a throwaway-signed copy, or signed with the upload key on request. That workflow
    has not run yet; the same Gradle build of it ran here on 2026-12-04, and its APK targets API 36
    and passed the 16 KB page checks. No device has run it.
- **Built again for the device kit** on 2026-11-25, at `9872ccb`: a debug APK of 25.6 MiB that names the
  kit's Scan server. It has not run on a device.
- **Unit tests:**
  - `native_ar_runtime_select.test.ts`: the forced runtime.
  - `native_build.test.ts`: the build option, the scripts, the workflow job, and which bundles
    carry the engine.
  - `desktop_engine_state.test.ts`: runs `index.html`'s loader against every address, app and
    build, and holds it to `engineExpected`.
  - `wp-14-scanner-ui-runtime-switch.test.ts`: the hidden switch.
  - `legal_notices.test.ts` and `third_party_notices.test.ts`: the notices.
- **Emulator run, 2026-12-07/08.** On an Android emulator, whose WebView has no WebXR, the app offered
  no live capture and pointed to `/webxr.html` ([the run](../testing/DEVICE_TESTING.md#simulator-and-emulator-run-2026-12-07-and-2026-12-08)).

## Entry points and files

| What | Where |
|---|---|
| The forced runtime | `buildForcedRuntime()` and `pageForcedRuntime()` in `src/ar/runtime-select.ts`, read in `src/main.ts` section 3 |
| The engine left out | `bundlesEngine()` in `scripts/native/build-web.mjs`, `engineInBundle()` in `src/ar/engine-state.ts` |
| The loader | the engine loader in `index.html`, the `forcedRuntimeMeta` plugin in `vite.config.ts` |
| The notices | `bundleNotices({ engineBundled })` in `scripts/native/third-party-notices.mjs`; `openLegalNotices()` in `src/ui/legal-notices.ts` |
| Provider | `src/ar/webxr.ts` |
| The shell | as in [android-arcore.md](android-arcore.md#entry-points-and-files) |
| CI | the `android-webxr` job in `.github/workflows/mobile-build.yml` |

## Build

JDK 21, and the Android SDK with platform 36 (`ANDROID_HOME` set), as for
[android-arcore.md](android-arcore.md#build). From the repo root:

```bash
npm ci
npm ci --prefix mobile
npm run build:webxr --prefix mobile
(cd mobile/android && ./gradlew assembleDebug)
```

`npm run build:webxr` runs `npm run build:web:webxr` (the web bundle), then `cap sync android`.
Its devices run Android, so the iOS project never gets this bundle. The APK is
`mobile/android/app/build/outputs/apk/debug/app-debug.apk`. It is a debug build: use it on your own
device only.

The current WebXR and ARCore builds have separate package IDs and can be installed side by side
(`mobile/tests/native-config.test.mjs`). Android installs an update to one package only when it is
signed with the same key. Replacing a package signed with another key requires uninstalling that
package first, which removes the scans it keeps on the device. The earlier Aura install does not
verify the current `.webxr` package on hardware.

The published [v0.2.1 headset prerelease](https://github.com/companionintelligence/Companion-Scan/releases/tag/v0.2.1-headsets.1)
used `com.companionintelligence.scan`, the default package ID. A current `.webxr` build installs as
a separate app, so it does not update that prerelease or carry its local scans across. Preserve any
scans you need before uninstalling the old app. The current package suffix is checked by
`mobile/tests/native-config.test.mjs`.

## Test

- On a device: the first-run lists on [xreal-aura.md](xreal-aura.md#first-run-on-an-aura-what-to-record)
  and [pico.md](pico.md#first-run-on-a-pico-headset-what-to-record).
- Without a device: the unit tests above, and `npm run test:native-ar`.

## Known gaps

- **Not captured on any device.**
  - On the one Aura it was installed on, the WebView had no WebXR.
  - The [PICO emulator](pico.md#status) provided browser tracking without camera images or planes. Physical capture remains unverified.
- **The ARCore notice shows** in Legal notices, though this build never starts ARCore, because the
  library is in the APK. Taking it out means the Android project must differ per build.
- **Window sizing.** The WebXR package follows the host orientation. The phone and 8th Wall
  packages retain their portrait camera layout. Check the headset panel and controller targets after resizing.
- **Google Play.** The build is not published there. The manifest implies features, which
  `aapt2 dump badging` lists: `android.hardware.camera` (from `CAMERA`), `android.hardware.location`,
  and `android.hardware.faketouch`. A store uses them to filter
  devices. An `adb install` ignores them: the system does not check `uses-feature` at install.
- **The identifiers are provisional**, as in [android-arcore.md](android-arcore.md#known-gaps).
