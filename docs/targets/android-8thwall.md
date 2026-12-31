# Android app, 8th Wall

The same Android shell as [android-arcore.md](android-arcore.md), built so that the scanner
starts on the 8th Wall engine and never on the phone's ARCore session.

## First launch

[<img src="../images/screens/devices/android-8thwall.png" width="260" alt="Scan 8W debug app showing sign-in, Local mode and simulation">](../images/screens/devices/android-8thwall.png)

The **Scan 8W** APK opened with the same account, QR and Local mode choices as the default APK on the Android 16 emulator. [Compare all three packages](../images/screens/devices/README.md#android-variants). Test the camera and motion sensors on the intended phone before relying on tracking. [Package checks](../../mobile/tests/native-config.test.mjs) · [Runtime checks](../../tests/unit/node/native_ar_runtime_select.test.ts)

## What it is

- A web build made with `VITE_AR_RUNTIME=8thwall` forces the 8th Wall runtime when the page's
  address names no `?ar=` value (`buildForcedRuntime` in `src/ar/runtime-select.ts`, read in
  `src/main.ts` section 3). The native ARKit or ARCore runtime is then never chosen. Any other
  value, or none, forces nothing, so the default build is unchanged.
- An address that names a runtime still wins: `?ar=webxr` opens WebXR in this build too.
- The page still asks `ScanAR.capabilities()` once. It does not wait for ARCore, and it starts no
  native session.
- The engine is bundled unmodified, as in the default build, and the status line reads
  "8th Wall ready" when the engine has loaded. If the engine does not load, the scanner tries
  WebXR, which the Android WebView does not have.
- The launcher shows it as **Scan 8W**, with a badged icon: `mobile/android/app/build.gradle` lays
  `src/runtime-8thwall/res` over `src/main` when the web bundle names this runtime.
- Scan 8W uses `com.companionintelligence.scan.eighthwall` for its package and sign-in scheme.
  `ExampleInstrumentedTest.onlyThisVariantsSignInReturnOpensTheApp` checks the return on Android.

## Old phones

This is the build for a phone ARCore does not run on, which is many old Android phones: 8th Wall
tracks with the camera and motion sensors inside the app's own WebView.

- **Android 7.0 or later**, 32-bit and 64-bit.
- **Android System WebView 111 or later**, the oldest the web bundle is built for. With an older
  one the app shows a page that says to update it (`mobile/webview-update.html`, through
  `android.minWebViewVersion` and `server.errorPath` in `capacitor.config.ts`) instead of a blank
  screen. On most phones with Android 7 to 9 the WebView is Chrome's own, and there the page names
  Chrome and opens Chrome in Google Play (`WebViewUpdatePage.java`, `WebViewUpdatePageTest.java`).
  A phone with the Play Store can update that far: even Android 7 receives Chrome up to 119.
- **A fixed-focus camera is enough**: the manifest does not require autofocus.
- The other two Android builds have the same minimums.
- **iPhones**: the iOS app needs iOS 18, for its on-device splat solve, so an older iPhone scans
  with the web scanner in Safari ([web-8thwall.md](web-8thwall.md)), iOS 16.4 or later.

## Status

- **A build switch and its unit test only.** The switch came with
  `tests/unit/node/native_ar_runtime_select.test.ts`, which checks that `8thwall` forces 8th Wall
  and every other value forces nothing.
- **Built once, locally.** At commit `81e437c`, the tree `main` merged as `e897380` (#282), the
  steps under [Build](#build) made a debug APK of about 41 MB, whose main web chunk differs from the
  default build's ([Builds of the merged tree](README.md#builds-of-the-merged-tree)). That build
  ran from a script outside this repository.
- **Built in CI since wave 14.** `npm run build:8thwall` in `mobile/` (`build-web.mjs
  --ar-runtime=8thwall`) makes this build, and the Mobile Build workflow has a job for it, which
  built a debug APK on `main` at `8deb264` (run 45327838056). Native Release still builds only the
  default, native-first APK.
- **Built and started at `9872ccb`.** On 2026-11-25 this build was made on a Mac and started on an
  Android 16 emulator ([Builds of 9872ccb](README.md#builds-of-9872ccb-2026-11-25)).
- **8th Wall ran inside the app on an emulator.** On 2026-12-07 a debug APK of this build ran on an
  Android 14 emulator (WebView 113): the engine loaded, the camera reached video on the emulator's
  virtual room, tracking read NORMAL with a first pose, and a camera frame was captured. With the
  WebView floor raised past that WebView, the app showed the update page.
- **Not run on a device.** The one 8th Wall device result is in Android Chrome, not in the shell:
  on an XREAL Beam Pro, about 2 starts in 8 reach video
  ([AR_DEVICE_SUPPORT.md](../operations/AR_DEVICE_SUPPORT.md#xreal-beam-pro)). No old phone has
  run it.
- **Emulator run, 2026-12-07/08.** A test build saved a capture to a local server container and opened
  it in 3D ([the run](../testing/DEVICE_TESTING.md#simulator-and-emulator-run-2026-12-07-and-2026-12-08)).

## Entry points and files

| What | Where |
|---|---|
| The switch | `buildForcedRuntime()` in `src/ar/runtime-select.ts` |
| Where it is read | `src/main.ts`: the `?ar=` value, else `buildForcedRuntime(import.meta.env.VITE_AR_RUNTIME)` |
| Provider | `src/ar/eighthwall.ts`, engine `public/xr.js` |
| The shell | as in [android-arcore.md](android-arcore.md#entry-points-and-files) |
| Offline queue | `src/page-upload-queue.ts`, as in [android-arcore.md](android-arcore.md#entry-points-and-files) |

## Build

`npm run build:8thwall` in `mobile/` does the first two steps below, and `npm run build:web:8thwall` the
first. These are the steps the 2026-11-23 build ran. `scripts/native/build-web.mjs` refuses a
`.env` file that sets a `VITE_` variable, and passes the environment it was started with to Vite,
so set the variable on the command line. From `mobile/`, after `npm ci` in the repo root:

```bash
VITE_AR_RUNTIME=8thwall npm run build:web
npx cap sync android
(cd android && ./gradlew assembleDebug)
```

The current Scan 8W and default builds have separate package IDs and can be installed side by side
(`mobile/tests/native-config.test.mjs`). Android installs an update to one package only when it is
signed with the same key. Replacing a package signed with another key requires uninstalling that
package first, which removes the scans it keeps on the phone.

## Run

Install **Scan 8W**, verify the app ID and [connect the server](android-arcore.md#run). On Home select the Place and choose **Scan a room**. Check for 8th Wall tracking even on a phone with ARCore. [Variant tests](../../mobile/tests/native-config.test.mjs) · [Home tests](../../tests/mock-footprint-home.spec.ts)

## Test

[Checklist E](../testing/DEVICE_TESTING.md#checklist-e--native-arcore-scan-android-app) row 12
runs this build on a device, after the native rows on the same phone. On its own, use the 8th Wall
rows that apply:

- Install and set up the app as in the
  [Android native shell](../testing/DEVICE_TEST_KIT.md#android-native-shell) steps of
  DEVICE_TEST_KIT.md, building the web bundle as above.
- Read the status line before AR starts: it should read "8th Wall ready", and the console should
  show no `[native-ar] trackingStatus:` line.
- With `?debug=remote,verbose`, and `npm run logs:watch` against a server started with `CLIENT_LOGS_BROADCAST=1`, the provider's camera lines
  (`[8thwall] Camera status: ...`, then `[8thwall] trackingStatus: NORMAL`) say whether the start
  reached video, as [AR_DEVICE_SUPPORT.md](../operations/AR_DEVICE_SUPPORT.md#practical-guidance)
  describes for the browser.
- [Checklist A](../testing/DEVICE_TESTING.md#checklist-a--iphone-safari-8th-wall-slam) steps 4 to 8
  are the 8th Wall capture steps on an iPhone; they are the closest written steps for this build.

Without a device: `npm run test:native-ar` runs `native_ar_runtime_select.test.ts`.

## Known gaps

- Native Release does not build this APK, and no install or run of it on a physical device is
  recorded.
- Side-by-side installation of the current package IDs has not been checked on a physical phone.
- The XR Engine licence sign-off that gates any store build applies here as in the default build
  ([mobile/README.md](../../mobile/README.md#gates)).
