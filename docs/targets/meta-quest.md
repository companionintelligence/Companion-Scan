# Meta Quest app

A native app for Meta Quest 3 and 3S, built on the Meta Spatial SDK. It reads the headset's
passthrough camera, pairs each frame with the head pose, and uploads keyframes to the person's own
Scan server, where the existing reconstruction and splat jobs run.

Decision record: [ADR 0013](../adr/0013-the-quest-app-is-a-native-spatial-sdk-app-that-feeds-the-same-server.md).
Plan: [wave 13](../factory/13-device-targets/README.md), tickets 0005 and 0006.

## What it is

- **An immersive Spatial SDK app** (`meta/`, application id `com.companionintelligence.scan.quest`):
  - It turns passthrough on and uses the STAGE reference space.
  - It switches locomotion off, so the viewer pose is a physical head pose.
  - Its one panel holds the server address, start and stop, frame and upload counts, and the splat viewer.
- **Frames** come from the left passthrough camera through Camera2, after the runtime permission
  `horizonos.permission.HEADSET_CAMERA` (and `android.permission.CAMERA`) is granted.
  - The stream is YUV_420_888. The app asks for 1280×960; when the camera does not offer that
    size, it takes the offered size closest to it in area and says so on the panel
    (`chooseSize` in `capture/PassthroughCamera.kt`, the warning in `capture/CaptureController.kt`).
  - Intrinsics, lens pose and distortion are read from the camera's characteristics.
- **Head pose** comes from `Scene.getViewerPose()`:
  - It is sampled every frame into a ring buffer on the same clock as the camera timestamps.
  - It is interpolated to each frame's time and composed with the lens pose.
  - Every coordinate conversion lives in `pose/CoordinateConversions.kt`, which states its assumptions.
- **Upload** goes through the existing routes only: `POST /sessions`, `POST /sessions/:id/keyframes` and `POST /sessions/:id/finalize`.
  - Keyframes are JPEGs, with `meta` in the web scanner's shape.
  - The pose is camera-to-world in OpenGL/Blender axes, which is what the splat dataset builder reads.
  - The app sends at most one keyframe every 1.2 s, and only once the head has moved 0.30 m or turned 20° since
    the last one (`KeyframeSelector`).
  - HTTPS only; plain http is refused.
- **Sign-in**: when the server has sign-in on, the app opens the CI-Portal sign-in in the system
  browser with `shell=quest`, comes back on `com.companionintelligence.scan.quest://auth` with a
  one-time code, trades it for the session token, and sends that token as a Bearer header on
  every request (`auth/`). Not run on a headset.
- **A local recording**, optional, in mq3drecon's legacy layout under the app's external files folder.
  It writes `left_camera_raw/*.yuv`, the camera characteristics and image-format JSON, and `hmd_poses.csv`.
- **Splat viewer**: the Spatial SDK splat module draws a splat downloaded over HTTPS from the person's
  server, or a local file.
  - The SDK lists PLY and SPZ. From the person's server the app takes only `<scan>.splat.ply`
    (a bare name, or an https address under its `/scans/`); any `.ply` or `.spz` only from another
    https host or the local folder.
  - It refuses `.compressed.ply`, `.sog` and plain `http://` (`splat/SplatSource.kt`).
- **On-device vision hook**: ONNX Runtime, CPU provider.
  - It loads a model from the app's files folder if one is there, and says so if not.
  - No weights are bundled, and its outputs stay on the headset. It runs only while a capture runs.
  - ONNX Runtime's own telemetry is switched off: its start-up provider is removed from the manifest, and the app calls `setTelemetry(false)`.

## Status

**Builds here, not run on a headset** (2026-11-23).

- `./gradlew testDebugUnitTest assembleDebug` in `meta/` passed then with 81 JVM unit tests in 13 classes, and a debug APK of about 101 MB. ONNX Runtime adds about 36 MB of that. It passed again on commit `81e437c`, the tree `main` merged as `e897380` (#282) ([Builds of the merged tree](README.md#builds-of-the-merged-tree)).
- Since wave 14 (#289) the app has 108 JVM unit tests, in 16 test files, and the **Quest Build**
  workflow (`.github/workflows/quest-build.yml`, started by hand) runs them and builds the debug
  APK. Its run 45327834865 passed on `main` at `8deb264`, after the merge.
- The unit tests cover:
  - the pose conversions, against the server's `poseToMatrix` and the SDK's own pose classes;
  - the uploader, against an HTTPS mock server;
  - the local recording's names, keys, CSV header and byte layout.
- **Not verified:** everything on a headset. That includes the camera, the timestamp pairing, the panel, the splat rendering, and whether a dialog pauses and finalizes a capture.
- On 2026-12-07/08 the 108 JVM tests passed again (one timed out under load and passed on a rerun), and
  the panel's views were drawn in a harness on a phone emulator ([the run](../testing/DEVICE_TESTING.md#simulator-and-emulator-run-2026-12-07-and-2026-12-08)).

## Entry points and files

- `meta/app/src/main/java/com/companionintelligence/scan/quest/ImmersiveActivity.kt`: the activity.
- `capture/`: Camera2, calibration, keyframe selection.
- `pose/`: conversions, clocks, the pose buffer, epochs.
- `upload/`: the HTTPS client for the three routes.
- `dataset/`: the local recording.
- `splat/`: the splat viewer.
- `vision/`: the ONNX Runtime hook.
- `meta/app/src/main/cpp/`: the MX Ink stylus's OpenXR API layer, `libci_mxink_layer.so` (`mxink/`, built by
  `CMakeLists.txt`), and the OpenXR headers it is compiled against (`third_party/openxr/`). The OpenXR loader finds it
  by its manifest, `meta/app/src/main/assets/openxr/1/api_layers/implicit.d/ci_mxink_layer.json`, and `MxInk.kt` reads
  what it finds. Not run on a headset.
- `meta/app/src/main/AndroidManifest.xml`: permissions and features.
- Eight pure-Kotlin files are compiled into the Android XR probe as well, from here:
  - `pose/` (all five);
  - `capture/KeyframeSelector.kt` and `capture/YuvFrame.kt`;
  - `upload/KeyframeMeta.kt`.

  They are named in `android-xr/quest-shared/build.gradle.kts`. A change to one must keep both builds passing (wave 17
  ticket 0003). Quest Build checks both: the probe's tests and APK run in its `android-xr` job.

## Build

JDK 21, the Android SDK (platform 36), NDK 27.3.13750724 and CMake 3.22.1 are needed: the build compiles the MX Ink
stylus's OpenXR API layer from `meta/app/src/main/cpp/` (`externalNativeBuild` in `meta/app/build.gradle.kts`). The
SDK Manager installs both (`sdkmanager "ndk;27.3.13750724" "cmake;3.22.1"`). The layer's decisions also have host
tests, which need only clang++: `sh meta/app/src/test/cpp/run_host_tests.sh`.

```bash
cd meta
./gradlew testDebugUnitTest assembleDebug
```

The APK is `meta/app/build/outputs/apk/debug/app-debug.apk`. It is a debug build: use it on your own
headset only.

### Release build

[**Quest Release**](../../.github/workflows/quest-release.yml), started by hand, runs the JVM tests,
builds the release APK and checks it as Meta asks of a release
(`node scripts/native/check-quest-apk.mjs <apk>`): the package and version, `targetSdkVersion` 34,
`android:installLocation="auto"`, a required head tracking feature, the supported headsets
(`com.oculus.supportedDevices`, `quest3|quest3s`), a launcher icon, `excludeFromRecents` on the
launch activity, not debuggable, under 1 GB. It keeps it unsigned, with a throwaway-signed copy for a
sideload test, beside its third-party notices. With `sign` on (main only) it signs with APK Signature
Scheme v2 and v3 using the environment `quest-release` (secrets `QUEST_KEYSTORE_BASE64`,
`QUEST_KEYSTORE_PASSWORD`, and `QUEST_KEY_PASSWORD` if the key has its own; variables
`QUEST_KEY_ALIAS` and `QUEST_CERT_SHA256`). Meta takes an update only from the certificate of the
first upload, so `QUEST_CERT_SHA256` holds that certificate's SHA-256, and the job fails, keeping
nothing it signed, when the key's certificate is another one or the variable is empty. With it empty,
the job prints the key's digest first: if that is the release key, set the variable to it and run
again. `keytool -list -v -keystore <file> -alias <alias>` shows the same digest, as `SHA256`, before
any run. Nothing is uploaded to Meta (`tests/unit/node/store_builds.test.ts` holds the workflow to
this). The workflow has not run; `check-quest-apk.mjs` passed on a release APK built on a Mac on
2026-12-04.

### Third-party notices

Every library in the release APK, direct or transitive, is locked in `meta/app/gradle.lockfile`. The
release build fails when the libraries it resolves are not the ones locked there; the debug build is
not locked. After changing a dependency, run this in `meta/` and commit the lockfile:

```bash
./gradlew :app:dependencies --configuration releaseRuntimeClasspath --write-locks
```

The **Quest Build** workflow, when someone starts it, runs the same command and fails if the lockfile
changes, so that a lockfile that no longer matches the build shows before a release build fails on it.

After the app's build, and `npm ci` in the repo root, this command makes the notices that a release
attaches beside the APK:

```bash
node scripts/native/third-party-notices.mjs --shell quest
```

It writes three files to `meta/build/third-party-notices/` (or the folder `--out-dir` names):

- `THIRD-PARTY-NOTICES.txt`:
  - every library the lockfile pins, with the licence `QUEST_LICENCES` gives it and that licence's
    text; a library the table does not name stops it. A BOM is left out, as in the Android app's
    notices: it only aligns versions, and puts nothing in the APK;
  - for the Meta Spatial SDK, the copyright notice section 1.3 of its agreement asks for, then the
    agreement as the SDK's AARs carry it (`LICENSE`);
  - the OpenXR headers the MX Ink layer is compiled against (`QUEST_OPENXR_HEADERS`), vendored in
    `meta/app/src/main/cpp/third_party/openxr/`, with the `LICENSE` kept beside them.
- `META-SPATIAL-SDK-NOTICES.html`: the `notices.html` the SDK's AARs carry, unchanged, which lists the
  third-party code in its native libraries.
- `third-party-notices.json`: the same notices, for `--merge`.

The SDK's two files are read from its AARs in the Gradle cache (`GRADLE_USER_HOME`, or `~/.gradle`),
so the build runs first. The script stops unless every AAR carries the same two. The app itself
neither carries nor shows the notices.

## Run

1. Install it on a Quest 3 or 3S in developer mode: `adb install -r app-debug.apk`. It needs Horizon OS v74 or later.
2. Start it from the app library and allow the headset camera.
3. In the panel, enter the Scan server's address (`https://<host>:<port>`) and save it.
4. Start a capture. Walk the room. Stop it.
5. The walk then appears on the server as a scan, and finalizing it queues the camera solve (`colmap-poses`, on the
   server, which needs COLMAP) that builds its first model, a sparse point cloud. A walk of fewer than eight keyframes is
   not solved, and the scan asks for a rescan. A splat is trained when someone asks for one (`splat-train`, in the editor).

With sign-in on, press **Sign in with Companion Account** on the panel first; the uploads then
carry the session token.

## Test

The first session follows [FIRST_RUN_QUEST_3.md](../testing/FIRST_RUN_QUEST_3.md): the app and the Quest Browser, in
order, with the commands. Among what it records:

- the camera's timestamp source and active array size;
- whether the uploaded poses line up in the editor;
- what the splat viewer shows.

The Quest Browser checks for the web path stay in [web-webxr.md](web-webxr.md#test).

## Known gaps

- The display-time pose stamp is a heuristic. Frame times are start of exposure, with no rolling-shutter correction.
- Frames upload as pinhole. Distortion is saved only in the local recording.
- The vision hook's only output is a text summary on the panel: nothing maps it onto
  `WorldDetection` or uploads it (wave 13 ticket 0009, the rest).
- mq3drecon was not run here, and only part of it can read the recording (read at mq3drecon `97d15f7` on
  2026-11-24).
  - Its reader takes the image size from the camera's active array, so the recording fits only if that is 1280×960.
  - Its `export-colmap`, `reconstruct`, `foundation-stereo-depth` and `visualize-cameras` commands also read the right
    camera, which the recording lacks.
  - `reconstruct` also reads depth, which the recording lacks too.
  - Only `yuv-to-rgb` and its Python API take a left-only recording.
- Licences:
  - The Meta Spatial SDK is under the Meta Platform Technologies SDK License Agreement, which must be reviewed before the app is distributed.
  - ONNX Runtime is MIT.
  - Native Release does not build `meta/`. **Quest Release** does, with its notices
    ([Release build](#release-build)), and has not run yet.
