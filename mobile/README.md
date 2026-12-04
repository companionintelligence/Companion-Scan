# Scan mobile shell

Capacitor 8 iOS and Android shell around the Scan web app in the repo root.

**Not a store build.** The Android app is published only as a GitHub pre-release: a release APK built by `.github/workflows/native-release.yml` and signed with the project's release key or a throwaway key (see *Publishing*). Nothing is uploaded to Google Play or the App Store, and iOS is not built for release at all.

## Gates

Still open for the Android pre-release:

- **AR capture has not run on a phone.** See *Native AR capture* below. The release notes say so.
- **The identifiers are provisional.** `com.companionintelligence.scan` names where the app keeps its local scans, and is permanent once on Google Play, so confirm it before people rely on a build.
- **iOS and the stores are the owner's to do.** They need the owner's Apple and Google accounts (see *Publishing*).

Before any store build, also:

- **Measure first.** The mobile wrapping assessment (2026-10-31, section 2, row "Scan") gates this app on measurement on real devices. Apple 4.2.1 rates a bare wrapper around an AR app as high review risk.
- **AR runs natively, and neither native path has run on a device.** WebXR is unavailable in both WebViews, so the shell's AR is the `ScanAR` plugin, which runs ARKit (iOS) and ARCore (Android) itself. See *Native AR capture*. The 8th Wall path (`public/xr.js`) has not been run in the shell either.
- **xr.js licence.** `public/xr.js` and its files are Niantic Spatial's proprietary XR Engine, under the XR Engine License Agreement, and they are bundled into this shell unmodified. The Agreement and Niantic's guidance allow the original binary in a free app that shows Niantic's copyright notice and a link to the Agreement; the app shows both under Legal notices (`src/ui/legal-notices.ts`, on the first-run screen and in the editor's Navigate menu). Clause 1.2 still forbids a paid product whose value comes mainly from the engine, so re-check it before any paid build. It is also the fallback when a native session cannot start, so the native runtime does not take it out of the shell. Niantic can end the licence on five days' notice (section 7.2). The owner's sign-off also covers the hosted web app: it serves the same engine (`public/xr.js`) but shows no Niantic notice, a gap older than the apps, and whether section 1.3.2 asks it for one is the owner's call. It also decides whether the apps may leave out the engine files they never load, `xr-face.js` and the face, semantics and media files in `resources/` (about 24 MB; see *Not done*): section 1.1 allows the engine only in its original form, so the build keeps every file, and `scripts/native/check-xr-engine.mjs` would then check only the files the apps ship.
- **Server address.** The shell reaches the Scan server whose address the person sets in the app (see *Server address* below). Companion Account sign-in runs in the system browser sheet and gives the shell a session token (see *Companion Account sign-in*). It is verified on the iOS simulator against a stand-in Portal only.

## Build

Run these inside this directory, after `npm ci` in the repo root. It is a standalone npm project, not part of the root workspace.

```bash
npm ci                    # once
npm run build             # the web build into www/, then cap sync for both platforms
npm run open:ios
npm run open:android
```

For Android alone, as the workflows do: `npm run build:web`, then `npx cap sync android`, then `./gradlew assembleRelease` (or `assembleDebug`) in `android/`.

`npm run build:web` is `scripts/native/build-web.mjs mobile`: the root Vite build with `VITE_DISABLE_PWA=1` into `www/`, without the model weights (`public/models`, whose licence is unchecked), the on-device inference runtime that runs only on them (`ort/` and the WebGPU worker, about 55 MB; the app never offers on-device inference, `tests/unit/node/inference_router.test.ts`), or the test-only files, with `THIRD-PARTY-NOTICES.txt` and `LICENSE.txt` added. It stops if a page or script of the bundle names a file the bundle does not hold (`tests/unit/node/native_build.test.ts`). It refuses a `.env` file that sets a `VITE_` variable, so no local setting is baked in. It also stops unless the XR Engine files in `www/` are Niantic's published bytes (`scripts/native/check-xr-engine.mjs`), which a Windows clone made before `.gitattributes` does not have: delete `public/xr*.js` and run `git checkout -- public` to fix one. Git ignores everything `cap sync` writes, so run `npm run sync` after a clone.

The release APK's libraries, transitive ones included, are pinned in `android/app/gradle.lockfile`, and `THIRD-PARTY-NOTICES.txt` lists them from it. The release build uses the versions pinned there, and fails when it would take in a library the lockfile does not list or leave out one it does, so the notices cannot fall behind the APK. After changing a dependency or updating Capacitor, run `npx cap sync android`, then in `android/`: `./gradlew :app:dependencies --configuration releaseRuntimeClasspath --write-locks`. A library from a group the notices do not know yet stops the web build until its licence is checked and added to `ANDROID_LICENCES` in `scripts/native/third-party-notices.mjs`. Every entry there is Apache-2.0 except ARCore (`com.google.ar:core`), which is under Google's proprietary ARCore Additional Terms of Service: its entry carries a notice of its own (the disclosure Google asks for, with its links) and then the text of the terms, in place of the Apache text. `tests/unit/node/android_lockfile.test.ts` fails when `app/build.gradle` declares a library the lockfile does not pin, which the unlocked debug build never shows.

`ios/App/CapApp-SPM` is the local Swift package the Xcode project depends on. It is committed, taken from the Capacitor 8 SPM template, and `cap sync` updates it. Without it, `cap sync` falls back to CocoaPods and fails on the missing Podfile.

The Xcode project also depends on `ios/SplatKit`, the on-device splat solve (see *Splats on the iPhone*). It makes the iOS build need Xcode with a Swift 6.3 toolchain (mlx-swift 0.33.0's manifest) and the Metal Toolchain, a separate Xcode component (`xcodebuild -downloadComponent MetalToolchain`). `cap sync` writes the app's iOS version into `CapApp-SPM/Package.swift`, and `.iOS(.v18)` needs that manifest's tools version at 6.0, which `experimental.ios.spm.swiftToolsVersion` in `capacitor.config.ts` sets.

The Android debug build is `./gradlew assembleDebug` from `android/`. It needs JDK 21, and the Android SDK with platform 36 and build-tools 36.0.0 (`ANDROID_HOME` set).

## Icons and launch screens

The app icon and both launch screens are drawn from `scripts/icon-source/scan-reticle.svg` by `npm run gen-icons` at the repo root. The background is the night-space colour `#041620`, the one `index.html`, `public/manifest.json` and `capacitor.config.ts` use. `tests/unit/node/app_icons.test.ts` fails if they drift apart. Rerun the script after changing the reticle or the colour, and don't edit the PNGs by hand.

## Decisions (provisional)

| Item | Value | Why |
|---|---|---|
| Bundle id, Android applicationId | `com.companionintelligence.scan` | Provisional. An Android id is permanent once uploaded. |
| Display name | Scan | |
| Devices | iPhone only (`TARGETED_DEVICE_FAMILY = 1`) | First review is iPhone-only. |
| iOS minimum | 18.0 | The on-device splat solve (`ios/SplatKit`, from Splatelier) needs iOS 18. The web bundle needs only 16.4, for its class static blocks, which was the minimum until the solve was added. |
| iOS entitlements | `com.apple.developer.kernel.increased-memory-limit` (`ios/App/App/App.entitlements`) | A splat capture and its training hold more memory than iOS allows an app by default. Signing needs a profile that may carry it; no device build with it has been signed yet. |
| Orientation | Portrait only, both platforms | The native camera is fitted to the portrait overlay rect. iOS: `ScanBridgeViewController`. Android: `screenOrientation="portrait"`. |
| AR runtime | Native (ARKit or ARCore) first, then 8th Wall, then WebXR | See *Native AR capture*. The web runtimes are the fallback when a native session cannot start. |
| Transport | HTTPS only | `androidScheme: https`, `server.cleartext: false`, `CapacitorHttp` off, `allowMixedContent: false`. There is no remote `url`. |
| Zoom | On, both platforms | WCAG 1.4.4. Capacitor defaults this to off. |
| PWA | Off in this build | `VITE_DISABLE_PWA` drops the service worker, the manifest and the link to it. See `pwaSwitch()` in `vite.config.ts`. |
| Sentry | None | The web code has no Sentry SDK. |
| Plugins | Capacitor core, App, Browser, the local `ScanAR` plugin (ARKit on iOS, ARCore on Android), and on iOS the local `ScanKeychain` plugin | App and Browser carry Companion Account sign-in from the browser sheet back to the app. `ScanAR` carries the native AR session; see *Native AR capture*. On iOS it also opens the splat capture; see *Splats on the iPhone*. `ScanKeychain` keeps the iOS app's session token; see *Companion Account sign-in*. |
| URL scheme | `com.companionintelligence.scan://auth` | Where a shell sign-in ends. Registered in `Info.plist` (`CFBundleURLTypes`) and `AndroidManifest.xml` (an intent filter). Must match `SHELL_RETURN_URL` in `server/portal_auth.ts`. |
| iOS purpose strings | Camera, location when in use, motion | The app asks for the camera and location. The motion string is never shown: Capacitor's web view grants the page's request for device orientation and motion without a prompt (`WebViewDelegationHandler.swift` in `@capacitor/ios` 8.6.0), and no native code uses Core Motion (`tests/unit/node/mobile_shell_config.test.ts`). Not yet seen on a device. No microphone: every `getUserMedia` call sets `audio: false`. No photo-library key: the file input uses the system picker. |
| Android permissions | `CAMERA`, `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION` | Device motion needs no Android permission. ARCore is optional (`com.google.ar.core` meta-data `optional`), so the app installs on phones without it. |
| Android backup | Off: `allowBackup="false"`, and `res/xml/data_extraction_rules.xml` excludes every domain from cloud backup and device-to-device transfer | The WebView's storage holds the session token and the scans. `allowBackup="false"` alone still lets Android 12 and later copy them to a new phone. |
| iOS backup | On for the WebView's storage; the session token is a Keychain item that never leaves the phone (`AfterFirstUnlockThisDeviceOnly`) | The WebView's storage holds the person's scans, Places, settings and the upload queue (IndexedDB `companion-scan-offline-queue`), which a restored phone should keep, and no token: the queue never stores the Authorization header (`tests/unit/node/wp-14-scanner-ui-page-queue.test.ts`). A backup restored to another phone holds no session, so the app there asks to sign in (`tests/unit/node/mobile_shell_config.test.ts`, `tests/unit/node/shell_session_keychain.test.ts`). |
| Version | Android `versionName` 0.2.2, `versionCode` 4; iOS `MARKETING_VERSION` 0.2.2, `CURRENT_PROJECT_VERSION` 4 | In step with the desktop app (`scripts/native/check-versions.mjs`). Raise `versionCode` and the iOS build number by one, together, with every release. iOS sat at 1.0 (1) until 2026-11-25, outside the check. |
| Release signing | Four environment variables, or `keystore.properties` | See *Publishing*. The release build type is never debuggable. |

## Server address

The shell has no server of its own. The person sets their Scan server's https address on the first-run screen (the Server row) or in the editor (Navigate, Scan server), and the app keeps it on the device. See [the README](../README.md#the-scan-server-in-the-android-ios-and-desktop-apps) for the rules, including why plain http is refused. Every server path in `src/` goes through `apiUrl()` or `wsUrl()` in `src/shared/api-base.ts`, which put that origin in front of it. The hosted web app never reads the saved address, so its URLs are unchanged.

A build can also name a default server, which an address saved in the app overrides:

```bash
VITE_API_BASE=https://<server-origin> npm run build
```

`scripts/check-api-base.mjs` lets the variable be unset, and refuses a value that is not an https origin.

The server accepts the shell's origins: `capacitor://localhost` (iOS) and `https://localhost` (Android), in `server/origin.ts`, beside the desktop app's. In dev, Vite answers no CORS of its own, so the server's answer reaches the shell through Vite's proxy, preflights included (`tests/unit/node/wp-vite-cors.test.ts`). Live events and capture have not run in the shell on a device.

## Companion Account sign-in

The shell's origin never receives the server's session cookie, so the shell signs in another way. "Sign in with Companion Account" opens the server's sign-in in the system browser sheet, with a PKCE challenge and a random state the shell made. The server completes the Portal sign-in as it does on the web. Then it redirects to `com.companionintelligence.scan://auth?code=…&state=…`, with a one-time code that lasts 60 seconds and the shell's state. The app opens that URL, closes the sheet, and trades the code and its verifier at `POST /authenticate/shell/exchange` for a session token. Any web page can open a link to the app's scheme, so a return whose state is not the one the app sent is ignored, and the sign-in in progress keeps its verifier and still finishes (`tests/unit/node/shell_sign_in.test.ts`). From then on the shell sends the token as `Authorization: Bearer`, and the first-run status row reads "Signed in." The code is in `src/shared/shell-sign-in.ts`, and the server half is in `server/portal_auth.ts`. The desktop app uses the same code with its own scheme; see [desktop/README.md](../desktop/README.md#companion-account-sign-in).

- The token is the server's signed session, valid for seven days. The iOS app keeps it in the Keychain, through the `ScanKeychain` plugin (`ios/App/App/ScanKeychainPlugin.swift`, `src/shared/shell-session-store.ts`), bound to this phone: a backup carries it only encrypted to this phone, so a backup restored to another iPhone holds no usable session and the app there asks to sign in, while one restored to the same phone brings the session back (see *Decisions*). A token an older build kept in the WebView's `localStorage` is moved into the Keychain on the first launch, and removed from `localStorage`; if the Keychain refuses it, it stays where it was and is still used (`tests/unit/node/shell_session_keychain.test.ts`). A Keychain item outlives the app, so it is kept with the server that issued it, and a session read back for any other server, or by a reinstall with no server saved yet, is dropped. The Android app keeps the token in the WebView's `localStorage`, as before: it is left out of backup and device-to-device transfer (see *Decisions*), so the token does not leave the phone that way. A Keystore store there would need a plugin of its own.
- The token goes in the `Authorization` header and never in a URL. A request that cannot carry a header (an image, a download link, the live-event and live-preview sockets) carries a URL token instead: the shell asks `POST /authenticate/url-token` for one that opens that path, or that scan's files, for one kind of request (a GET, or a socket's opening request), for five minutes (`src/shared/url-token.ts`; `tests/unit/node/url_token.test.ts`, `tests/unit/server/scan_session_guard.test.ts`). A download link left on the screen is signed again when it is tapped.
- Update a Scan server that has sign-in on together with the apps, or before them. An app from before URL tokens puts its session in `?token=`, which an updated server refuses (`tests/unit/server/scan_session_guard.test.ts`), so its pictures, download links and live sockets get `401` there; its other requests carry the session as `Bearer` and still work. An app with URL tokens tells an older server by its `404` for `POST /authenticate/url-token` while `GET /authenticate/status` says sign-in is on. It sends those URLs without a credential, which that server refuses too, writes `update the Scan server` to the console, and asks again a minute later (`tests/unit/node/url_token.test.ts`). With sign-in off (and `SCAN_REQUIRE_AUTH` unset) these URLs need no credential, so the order does not matter.
- There is no sign-out in the shell, as there is none on the web. A token lasts until it expires. The server checks the allowlist on every call, so removing an account from `PORTAL_OIDC_ALLOWED_EMAILS` ends its shell access at once.
- On the iOS Simulator, before the Keychain store and the state check (A-03, A-11), the full round trip ran, and so did the status row after an app restart and the app returning from the sheet. That run used a local stand-in for the Portal, not the real one. The sign-in as it is now (the session in the Keychain, the state, the URL tokens) has not run on the Simulator or a phone: rows S1 to S4 of Checklist D in [DEVICE_TESTING.md](../docs/testing/DEVICE_TESTING.md#d-sign-in--the-companion-session-on-the-iphone) are its check. Android is not verified: its intent filter and Custom Tabs return have not run on a device.

## Native AR capture

The shell runs AR natively, with ARKit on iOS and ARCore on Android, through the `ScanAR` Capacitor plugin. The web side is `NativeARProvider` (`src/ar/native.ts`). It implements the same `ARProvider` contract as the 8th Wall and WebXR providers, so the scanner above it does not change.

**Which runtime starts.** In the shell, the scanner starts on the native runtime when `ScanAR.capabilities()` reports `supported`. If the native session cannot start, the same canvas goes to the 8th Wall provider (once its engine loads), and then to WebXR. In a browser, native is never chosen, so the 8th Wall and WebXR paths are as they were. `?ar=webxr` and `?ar=8thwall` keep their runtimes (`src/ar/runtime-select.ts`). The WebXR-only build (`npm run build:webxr`, for XREAL Aura and PICO headsets) is the exception: it runs WebXR alone, whatever the address says, and its bundle leaves the 8th Wall engine out ([docs/targets/android-webxr.md](../docs/targets/android-webxr.md)).

**The plugin.** Native code: `ios/App/App/ScanARPlugin.swift` and `android/app/src/main/java/com/companionintelligence/scan/ScanARPlugin.java`, with the GL frame loop in `ScanARRenderer.java`. The JavaScript shape is in `src/ar/native-bridge.ts`.

- `capabilities()` returns `platform`, `engine`, `supported`, `depth`, and a `reason` when unsupported. iOS adds `worldMap`, true when the platform keeps world maps, `keyframeJpeg` (below), and `splatSolve`, true on an iPhone that can train a splat (*Splats on the iPhone*), and `roomPlan`, true on an iPhone with LiDAR, where `captureRoom()` runs (below). Android adds `checking`, true while ARCore is still checking the device, so the page asks again. Android also adds `installable`, true when ARCore can run here but is missing or too old. `supported` stays false then, and `start()` would ask Google Play to install it.
- `start({ depth, hitGrid, worldMap })` returns `rect` (CSS pixels, where the overlay canvas goes) and `cameraAspect`.
  - `worldMap` is iOS only: the name of a saved map. The reply's `worldMap` says whether it was `loaded`, `missing`, `unreadable` or `rejected`: ARKit refused the map, and the session runs without it. The map is read off the main queue, and a start given one answers at the session's first frame, when ARKit refuses the map, or after 3 s, whichever comes first (`tests/unit/node/wp-leave-scanner.test.ts`).
  - On both platforms, the same options answer with the running session, and a new `hitGrid` is applied to it. A different `depth`, or on iOS a different `worldMap`, starts the session again. On iOS the running session first ends as `stop()` ends it, so a named Place's map is saved before it goes (`tests/unit/node/mobile_shell_config.test.ts`).
  - Depth the device cannot give is refused, not dropped.
- `stop()` ends the session and gives the WebView back its background. It answers once the session is torn down, which on iOS comes after the save of a named Place's map, and the page removes its listeners only then (`tests/unit/node/native_ar_provider.test.ts`).
  - iOS sends no event of the session once `stop()` reaches it, even from an ARKit callback that arrives after the next session has started. It ends the session the same way when the WebView starts to load another page (a link, a reload, the back button) or its content process ends, so leaving the scanner without End scan does not leave ARKit and the camera running. A `start()`, `openGeoView()` or `openSplatSolve()` that comes while a session is being ended waits for it (`tests/unit/node/wp-leave-scanner.test.ts`, which reads the Swift; not run on a device: Checklist D row 14 in [DEVICE_TESTING.md](../docs/testing/DEVICE_TESTING.md#checklist-d--native-arkit-scan-ios-shell)).
  - `openGeoView()` is refused at once while something is shown over the app, such as the sign-in sheet, and when UIKit does not take the presentation, so its call is always answered and no scan is refused for a geo view that never opened. The geo-view page then says why and offers the view again (`tests/unit/node/wp-leave-scanner.test.ts`; not run on a device: Checklist D row 18).
  - The Android plugin ends its session the same way when the WebView starts to load another page: Capacitor's bridge calls its `removeAllListeners()`, and it releases ARCore and the camera as `stop()` does. A `start()` of the old page already on its way to the UI thread then is refused, and opens nothing (`tests/unit/node/wp-leave-scanner.test.ts`; not run on a device: Checklist E row 15).
  - The scanner also stops the provider on `pagehide`, on every platform, and reloads a page the browser brings back from its back/forward cache (`tests/unit/node/wp-leave-scanner.test.ts`).
  - When ARKit itself stops the session (`session(_:didFailWithError:)`), the iOS plugin sends tracking `notAvailable`, then `failed` with ARKit's error code, and ends the session as `stop()` does. A named Place's map is saved first, unless what failed was tracking itself or the saved map, and `captureFrame()` is refused until the next `start()`. Before the first pose the page shows it as a start failure (code 103 as a refused camera); after it, the page stops the scan and offers to save it (`tests/unit/node/native_ar_provider.test.ts`, `tests/unit/node/wp-leave-scanner.test.ts`; not run on a device: Checklist D row 16).
  - A saved map ARKit refuses (`invalidWorldMap`) does not end the scan. The session runs again without it, keeps autosaving to the Place, and sends `reset`. The page starts a new epoch on it only when tracking had read NORMAL before the refusal. A session started from a saved map reads `limited.relocalizing` until ARKit has matched the map, so a refusal usually comes before that, and the scan then stays in its first epoch, because nothing was recorded in the refused map's frame (`tests/unit/node/wp-leave-scanner.test.ts`, `tests/unit/node/native_ar_provider.test.ts`; not run on a device: Checklist D row 17).
  - World-map saves run one at a time, each inside a background task so that one under way when the app leaves the front can finish, and are written off the main queue. A save stops waiting for ARKit's map after 10 s, so `stop()` answers, and a map handed over after that is still written unless a newer save has begun; each save logs how long ARKit took. The autosave also runs as the app is about to leave the front, while ARKit still tracks (`tests/unit/node/mobile_shell_config.test.ts`; not run on a device: Checklist D row 19).
- `captureFrame({ depth })` returns the full camera frame as a JPEG in portrait, the camera-to-world transform, the projection, and optionally depth in metres. iOS also takes `maxLongEdge` and `jpegQuality`, resizing and encoding once to them, and returns `sourceWidth`, `sourceHeight`, `intrinsics` (`fx`, `fy`, `cx`, `cy` in the JPEG's pixels), `exposure` and `motionBlurPx` (*Keyframes on iOS*, below). Android ignores the two options.
- `hitTest({ x, y })` returns an exact hit at normalised coordinates of the rect.
- `captureRoom()` is iOS only, for Room, a prototype that is off by default (R-18 of the 2026-12-02 iOS review; `ios/App/App/ScanARPlugin+RoomPlan.swift`). It opens Apple's RoomPlan screen on the running scan's ARKit session, and answers `{ room }` once the person keeps the room (walls, doors, windows, openings and floors, with RoomPlan's dimensions, transforms and data version, and `frame`: `scan` when the room can be shown to be in the frame of the scan's poses, `unverified` otherwise) or `{ cancelled: true }`. From the call on the session sends no events, and a named Place's map is saved one last time before RoomPlan runs; the page ends the session afterwards. With Room on, Stop asks for the room before the save, and the room goes up with the scan; the server keeps it as `<scan>.roomplan.json` and nothing reads it yet ([docs/targets/ios.md](../docs/targets/ios.md); `tests/unit/node/native_ar_room_plan.test.ts`; not run on a device: Checklist D row 23).
- `setOriginAnchor({ x, y, heading })` and `getOriginAnchor()` are Android only and optional in the TypeScript contract. See *The origin anchor* below.
- Events: `pose` (about 30 per second), `points` (about 5 per second; a larger cloud is thinned by a whole-number step toward 1,500, so an event carries up to 2,999 points: `flatPoints` in `ScanARPlugin.swift`, the same step in `ScanARRenderer.java`, `tests/unit/node/native_provider.test.ts`), `hits` (a grid of samples, about twice a second; on iOS cast off the main queue, one grid at a time, with a cost Checklist D row 15 measures), `tracking` on change, and `error` (Android). iOS sends `failed` and `reset` instead: ARKit stopped the session, or started it again in a new coordinate frame (`src/ar/native-bridge.ts`; `tests/unit/node/native_provider.test.ts`).

**Choices that matter.**

- The camera is fitted whole inside the WebView ("contain"), the same as the 8th Wall provider. A keyframe is then the full frame, and its lens matches the overlay (see the `CameraFit` note in `src/ar/eighthwall.ts`).
- The overlay renders the scanner's Three.js scene from the native pose and projection every frame. The page is transparent while a session runs, and `<html>` carries the `native-ar` class.
- Depth is optional and sent only when asked for: LiDAR on iOS, the ARCore depth API on Android. The keyframe stream asks for it only in a build that turns it on (*Depth in keyframes*, below).
- **Exposure and white balance lock (iOS).** A second after tracking turns normal, the plugin locks both through `configurableCaptureDeviceForPrimaryCamera`. A shutter slower than 1/250 s is shortened to it with ISO raised to keep the brightness; where the sensor's top ISO cannot make up the light, the shutter stays as long as it needs. Focus stays automatic. Both go back to automatic on stop, on an error and on an interruption, and the next normal tracking locks again. When the metered light stays more than 2 EV from the lock for 5 s (another room, not a glance at a window), it unlocks and locks anew. Not run on a device.
- **Poses are display-oriented.** Pose events and `captureFrame()` send the camera-to-world transform in the portrait display's orientation, the orientation the projection and the JPEG are in. On Android that is ARCore's `getDisplayOrientedPose()`, and on iOS the inverse of `viewMatrix(for: .portrait)`. The SDKs' own camera poses, ARCore's `getPose()` and ARKit's `camera.transform`, are the sensor's, a quarter turn about the view axis from that. `src/ar/native-bridge.ts` states the convention. Not yet checked on a device.
- **Camera permission.**
  - Android: `start()` asks for `android.permission.CAMERA` through Capacitor's `camera` permission alias before it opens the session. A refusal rejects `start()`, and the page starts the web runtime.
  - iOS: ARKit asks itself, with `NSCameraUsageDescription`, the first time the session runs. A refusal arrives as the `failed` event with ARKit's code 103 (`cameraUnauthorized`), and the page shows it as a refused camera, whatever the phone's language (`tests/unit/node/native_ar_provider.test.ts`; not run on a device: Checklist D row 16).
- **Installing ARCore (Android).** On a phone where ARCore can run but is missing or too old, `start()` asks Google Play to install or update it (`ArCoreApk.requestInstall`). The call waits while Google Play has the screen, and finishes when the app comes back. Today the page starts the native runtime only when `supported` is true, so it never calls `start()` on such a phone. It starts 8th Wall there, with a note, as before. Choosing native for an `installable` phone is an owner decision.
- **Backgrounding (Android).** Capacitor calls the plugin's `handleOnPause()` and `handleOnResume()` with the activity. Pausing stops the GL loop and pauses the ARCore session, which releases the camera, and `tracking` reports `notAvailable`. Resuming lets the next frame resume the session, and the pose events carry the tracking state again. `handleOnDestroy()` releases the session.
- **The origin anchor (Android).** `setOriginAnchor` places an ARCore anchor on the first feature point or plane under a point of the rect, and saves its pose and the caller's heading to `scan-origin-anchor.json` in the app's files directory. That directory is left out of backup and device-to-device transfer, like the rest of the app's data. The anchor follows ARCore's refinements while the session runs. `getOriginAnchor` returns the origin this session placed, as `{ anchor }`, or `{ anchor: null }`. v1 does not restore an origin across sessions: the file is written, nothing reads it back, and the origin is set again each session. No cloud anchors are used.

**Verification status.**

- Android: the debug build compiled (`./gradlew assembleDebug`, JDK 21 and SDK 36), and `./gradlew testDebugUnitTest` passed the origin file's round trip (`OriginAnchorStoreTest`), as recorded with #268 (`f6b993d`), before the branches were merged. Mobile Build run 45260987425 then built the Android debug APK from `81e437c`, whose tree is the merged tree (`e897380`'s).
  - On 2026-11-23, wave 14's native-apps branch, since merged as #289, built the merged tree with its changes: `assembleDebug`, `testDebugUnitTest` (19 JVM tests: `ScanARRules` and the origin file) and `:app:assembleDebugAndroidTest`.
  - The mobile-build workflow now runs the same, and builds the 8th Wall variant too.
  - It has **not run on a device**. The pause, resume and destroy hooks, the ARCore install, the display-oriented pose and the origin anchor are unverified there.
- iOS: **compiled, not run on a device.** On 2026-11-29 the app, with the exposure lock, the blur estimate and the keyframe encoder, built for a generic iOS device with Xcode 27.2, unsigned. The mobile-build workflow's iOS Simulator job compiled the Swift and passed, as recorded with #266 (`1f1e913`, run 44013563826), before the branches were merged. The merged tree differs from that one in the iOS target's `Info.plist` and in the unregistered `ArSessionPlugin.swift`, which is in the tree and not in the target. Mobile Build run 45260987425 compiled the merged tree and built the Simulator app, from `81e437c`, whose tree is `e897380`'s. On 2026-11-23 the same job compiled the tree with the camera drawn in RealityKit's `ARView` instead of SceneKit's `ARSCNView` (ADR 0012), on commit `20b2e46` (run 45247696203). The workflow runs only when someone starts it by hand. On 2026-11-25 `9872ccb` was also built on a Mac with Xcode 27.2, for the Simulator and, development-signed, for a device, which was installed on one iPhone and has not been tested there.
  - Wave 14's native-apps branch changed `ScanARPlugin.swift` (the display-oriented pose, and the relocalization answer) and `Info.plist` (portrait only, `arkit` required). Mobile Build run 45327838056 compiled them on `main` at `8deb264`, after the merge, with the Android and the Android 8th Wall debug APKs. None of it has run on a phone.
- Web: `npm run test:native-ar` covers the codec, the provider against a fake plugin (including the fallback), and the runtime choice. `tests/mock-native-ar.spec.ts` runs the scanner in Chromium on a stand-in plugin, and checks the handover to the 8th Wall mock.

**Known gaps.**

- iOS: ARKit stops the session when the app is backgrounded. The plugin reports the interruption as tracking `notAvailable`, and autosaves the map of a named Place (ADR 0010) as the app leaves the front, with time from iOS to finish. The pose events carry the state again after the app returns.
  - For a named Place, the plugin asks ARKit to keep relocalizing into the session's map, so the scan stays in the Place's coordinates (`sessionShouldAttemptRelocalization`). If the person never goes back, tracking stays `limited.relocalizing` until they stop and start the scan.
  - Any other session restarts at once, in a new frame. The plugin sends `reset` before the new frame's first pose, and the page starts a new epoch on it (`tests/unit/node/native_ar_provider.test.ts`). That rests on ARKit asking the plugin before its first frame after the interruption, which only a phone can show (Checklist D row 4).
  - Not yet run on a device.
- Depth is stored beside its keyframe and nothing reads it yet: no route serves it, and `FrameObservation.depthUrl` in `src/world/types.ts` stays empty. Neither plugin returns a confidence map, so none is kept.

## Keyframes on iOS

Where the plugin says `keyframeJpeg` (iOS only), the provider offers `captureKeyframe` and the keyframe stream (`src/capture/keyframes.ts`) takes a different path. Android and the web runtimes keep the old one. All of it is tested against a stand-in plugin (`tests/unit/node/wp-ios-capture.test.ts`) and none of it has run on a device.

- **One JPEG pass.** The plugin turns the camera image to portrait, resizes it to the upload limit (long edge 1920 px, the camera's full frame; Lanczos when it must shrink) and encodes it at quality 0.9, and those bytes are uploaded. The page decodes nothing.
- **Lens and exposure in the meta.** `intrinsics` gains `fx`, `fy`, `cx`, `cy` (from ARKit's `camera.intrinsics`, turned to portrait and scaled to the JPEG) and `perFrame: true`, as the phone refocuses while it walks. `exposure` holds `durationS`, `iso`, `offsetEv`, `locked`, `whiteBalanceLocked`, and `motionBlurPx` the blur estimate. The server keeps them on the frame's `keyframes.jsonl` line; the training dataset reads the lens, and COLMAP starts from it ([colmap-poses.md](../docs/pipelines/colmap-poses.md#the-lens), [pose-refine.md](../docs/pipelines/pose-refine.md#the-lens)).
- **Motion-blur gate.** The plugin estimates each frame's blur in pixels from the camera's turn and its movement across the view (at the median feature-point depth) since the frame before, over the exposure. A keyframe blurred by more than 4.5 px of its 1920 px JPEG (3 px at 1280) is not sent: the move stays unspent and the next poll (250 ms) takes another. After 4 tries, or 1.5 s, the least blurred of them goes, so a dim room still streams.
- **Denser keyframes.** For a session's first 300 frames: 0.15 m or 10°, at most one per 450 ms (about two a second), against 0.30 m, 20° and 1.2 s elsewhere and after them. Nothing on the server runs per uploaded keyframe, so detection runs no more often; the queue still skips frames when uploads lag.

## Depth in keyframes (opt-in, off by default)

A build made with `VITE_ENABLE_KEYFRAME_DEPTH=true` sends each streamed keyframe's depth map with it. Without that, nothing changes: the session starts without depth, `captureFrame` is asked for none, and the upload is the JPEG and its `meta` (`tests/unit/node/wp-keyframe-depth.test.ts`).

```bash
VITE_ENABLE_KEYFRAME_DEPTH=true npm run build:web   # in mobile/, then npm run sync
```

The camera-frame consent words do not mention depth, so giving such a build to other people is the owner's call ([PRIVACY.md](../docs/operations/PRIVACY.md), sections 3 and 10). The consent itself still gates the upload: depth goes only with a keyframe.

- **Capture.** Where `capabilities().depth` is true the session starts with depth, and the keyframe stream asks for it in the same `captureFrame` call as the JPEG, so both are of one camera frame. A device without depth keeps its native session and sends colour only. A web runtime sends no depth (`tests/unit/node/wp-keyframe-depth.test.ts`, against a stand-in plugin).
- **Format** (`src/shared/keyframe-depth.ts`, schema 1). Little-endian uint16 millimetres in the JPEG's portrait orientation, 0 for no depth, deflated with `CompressionStream`, or sent raw where it is missing or would not shrink. Two extra multipart fields, `depth` and `depthMeta`: the grid's size, the unit, the encoding, the pinhole intrinsics read from the frame's projection (in the pixels of the uploaded JPEG), and the registration. A server that answers 413 to a keyframe with depth is sent the colour frame again alone (`tests/unit/node/wp-keyframe-depth.test.ts`).
- **Registration.** `color-frame` for ARKit when the two grids have one shape; `unverified` for ARCore, whose depth image is registered to its GPU texture, which the plugin does not map to the camera image. Neither has been checked on a device.
- **Server** (`server/keyframe_depth.ts`, `server/wp-a-keyframes.ts`). A valid part is written as `kf-NNNNN.depth` beside the JPEG, counted in `KEYFRAME_SESSION_MAX_BYTES`, and described by `depth` on the frame's `keyframes.jsonl` line. A part that is invalid, that inflates to another size than its grid, or that does not fit the budget is dropped, the colour keyframe is kept, and the line says why in `depthDropped`. Deleting the session, its scan, or letting retention purge it removes the depth files (`tests/unit/server/keyframe_depth.test.ts`, `tests/unit/server/keyframe_routes.test.ts`).

## Splats on the iPhone

The iOS app can make a 3D Gaussian splat on the phone, with nothing sent anywhere. The start screen shows "Make a splat on this iPhone" when `ScanAR.capabilities()` says `splatSolve`, which needs an A14 chip or newer (iPhone 12 or later). It opens a full-screen native flow:

1. A guided ARKit capture: a live preview of what has been covered, exposure and white balance locked after a second, blurred and badly lit frames skipped.
2. A check of the capture: how many frames, from how many places. Too few is refused.
3. Bundle adjustment, multi-view stereo and splat training on the phone's GPU, with progress, a picture of the model, the thermal state and cancel, and the screen kept awake. A solve pauses while the app is not on screen, because iOS allows no GPU work then.
4. A PLY and an SPZ in `Documents/splats/<id>/`. The editor shows the splat from there (`viewer.html?solvedSplat=<id>`), and the share sheet takes the files out.

What stays on the phone, and for how long: [PRIVACY.md](../docs/operations/PRIVACY.md), section 2.

- **Code.** `ios/SplatKit`, a local Swift package: the trainer and capture of [Splatelier](https://github.com/shuta-ochiai/Splatelier) (Apache-2.0), vendored with a few marked changes (`ios/SplatKit/VENDORED.md`), and `SplatSolve`, the flow on top of them. The package also declares macOS 15, so a Mac app can reuse it.
- **Plugin.** `openSplatSolve()` resolves once the screen is up, and is refused while a scan or the geo view runs, as ARKit runs one session at a time (`openGeoView` is refused while the splat screen is open). The `splatSolveClosed` event carries `{ splatId }` when a splat was made or picked, and nothing otherwise. `closeSplatSolve()` closes the screen; a training it stops keeps its capture, to be trained later. `listSplats()` lists the splats on the phone, and `shareSplat({ id })` opens the share sheet with the PLY and the SPZ. The web side is `src/ar/splat-solve.ts` and `src/viewer/solved-splat.ts`.
- **Limits.** The frame count, frame size and number of Gaussians follow the phone's memory (`ios/SplatKit/Sources/SplatSolve/Core/SolveSettings.swift`).
- **Verification.** Compiled for iOS devices and the Simulator. The package's tests and a solve of a synthetic capture ran on a Mac's GPU on 2026-11-29. **Nothing of it has run on an iPhone**: the capture, the screens, the share sheet, background pauses, heat and the memory limits are untried.
- **Tests.** `npm run test:splat-solve` at the repo root, `tests/mock-splat-solve.spec.ts` (Chromium with a stand-in plugin), and the package's own tests on a Mac (`ios/SplatKit/VENDORED.md`, *Building and testing*).

## Publishing

**GitHub pre-release (Android).** `.github/workflows/native-release.yml`, run by hand with a tag, builds the release APK with the desktop installers and, with its `publish` input on, publishes them together; see [Releases](../docs/targets/README.md#releases) in the device-target docs. With `publish` off, the default, nothing is published. Its `android_signing` input picks the key: `auto` uses the release key when `publish` is on and the repository secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD` are all set, and otherwise a throwaway key generated in the job and never stored. With only some of them set, `auto` stops and names the missing ones rather than fall back to a throwaway key: a misnamed secret would otherwise put out an APK that everyone must uninstall, losing their scans, before the first one signed with the release key. `keystore` and `throwaway` force one, and `skip` publishes an unsigned APK. The APK's name says which. Android updates an app only with a build signed by the same key, so every APK signed with a throwaway key needs the previous one uninstalled first.

**Stores.** Nothing in this folder uploads anything. The steps below need the owner's Apple and Google accounts.

**iOS (TestFlight).** Create the App Store Connect app for `com.companionintelligence.scan` first. Then, from `mobile/ios/App`:

```bash
xcodebuild -project App.xcodeproj -scheme App -configuration Release \
  -destination 'generic/platform=iOS' -archivePath ../../build/Scan.xcarchive \
  DEVELOPMENT_TEAM=<team-id> archive
```

Export and upload from Xcode Organizer, or with `xcodebuild -exportArchive` and an `app-store-connect` export options plist.

**Android (Play internal testing).** Create the Play app for `com.companionintelligence.scan` and an upload key. Give Gradle the key in one of two ways, all four values or none:

- the environment, as the release workflow does: `ANDROID_SIGNING_STORE_FILE` (the keystore's path), `ANDROID_SIGNING_STORE_PASSWORD`, `ANDROID_SIGNING_KEY_ALIAS` and `ANDROID_SIGNING_KEY_PASSWORD`;
- or `mobile/android/keystore.properties` (git-ignored), for a local build, with `storeFile`, `storePassword`, `keyAlias` and `keyPassword`.

With neither, the release build is unsigned; with only some of the environment variables, Gradle stops and names the missing ones. The release build type is never debuggable. Then, from `mobile/android`:

```bash
./gradlew bundleRelease
```

The bundle is `app/build/outputs/bundle/release/app-release.aab`.

## Not done

- AR capture on a real phone: the camera and location prompts (and, on iOS, that no motion prompt comes; see *iOS purpose strings* above and `tests/unit/node/mobile_shell_config.test.ts`), the 8th Wall SLAM start, GLB export, and the sign-in return on Android.
- The store gates in PR #244: the measurement step, and the owner's sign-off on the XR Engine licence (see *xr.js licence* above) before any store binary.
- `PrivacyInfo.xcprivacy` is drafted. Its collected data types are the Apple answers of [PRIVACY.md](../docs/operations/PRIVACY.md#9-store-answers-draft-after-section-1) section 9, which assume the developer hosts the Scan server, and the owner has not decided that (`tests/unit/node/mobile_shell_config.test.ts` keeps the two the same). Its required-reason APIs are the splat solve's, and the draft's comment lists what the owner must decide. The privacy policy and the App Privacy and Play data-safety answers are still open. Location goes to OpenStreetMap Nominatim, and captures go to the Scan server. If the Scan server names a map tile host (`MAP_TILE_SOURCE`) other than itself, the map asks that host for tiles once the person allows it on the device; the host sees the phone's IP address, and each tile address carries the tile's position, so it learns roughly where the map is looking.
- Companion Account sign-in against the real Portal, and on Android. Both are unverified (see *Companion Account sign-in*).
- Keystore storage for the Android app's session token. It is in `localStorage`, which the app keeps out of backups. The iOS app's Keychain store has not been built by Xcode, nor run on a device or the Simulator: a sign-in there, the move of a token an older build kept in `localStorage`, and a backup restored to another iPhone, which should ask for sign-in again, are still to be tried (rows S1 to S3 of Checklist D in [DEVICE_TESTING.md](../docs/testing/DEVICE_TESTING.md#d-sign-in--the-companion-session-on-the-iphone)).
- The ARCore disclosure (Android): the Legal notices view shows Google's sentence and links, word for word from Google's page (checked 2026-11-16, page last updated 2024-10-31). It has had no legal review, has never been seen on a device, and Google's rules ask that it be prominent, so whether to show it before the first AR session is the owner's call. The notices file is generated once for both shells, so on iOS its text still carries the Android-only sentence until it is split.
- A 1024 px vector master for the app icon (see *Icons and launch screens*).
- `ScanAR` on a device. An ARKit iPhone has not run it: a development-signed build is on one iPhone, untested, and the simulator job compiles the Swift, but ARKit behaviour is only verified on a phone. An ARCore Android phone has not run a session either (the build passes).
- Room, the RoomPlan prototype, on a LiDAR iPhone: RoomPlan on the scan's own session, the room's frame and its accuracy against a tape measure (Checklist D row 23). Nothing reads the stored room yet; whether it replaces plane detection for rooms is the team's decision after that run.
- The splat solve on an iPhone: capture, training, heat, memory and the signed entitlement (*Splats on the iPhone*). The editor shows a splat, but no server route stores one, so it cannot be added to a Place.
- Depth on a phone: the opt-in upload (*Depth in keyframes*) is tested against a stand-in plugin only. Serving it, using it in a reconstruction, a confidence map, and ARCore's registration of depth to the camera image are not built.
- Restoring a saved origin in a later session. v1 does not do it: ARCore's frame does not carry over between sessions, and no cloud anchor is used. A restore needs its frame verified on a device first.
- A bundle of only what the apps load. `www/` still holds about 24 MB of the XR Engine that neither app loads: `xr-face.js` (7.7 MB) and `resources/face-model.tflite`, `face-mesh-model.tflite` and `face-ear-model.tflite` (4.1 MB), for the engine's face effects, and `resources/semantics-worker.js` and `semantics-model.tflite` (7.5 MB) and `media-worker.js` (5 MB), for its sky layers and its video recorder. The scanner asks the engine for the SLAM chunk alone and uses none of those modules (`tests/unit/node/native_build.test.ts`); no device run has yet checked that the engine never fetches the two workers. They stay until the owner's sign-off on the licence says the apps may leave them out (see *xr.js licence*): `scripts/native/check-xr-engine.mjs` stops a build that lacks any engine file.
