# Meta Quest app

See the [wrist panel](../product/SCAN_A_ROOM.md#quest), [Quest test commands](../../meta/README.md) and [on-device checklist](../testing/FIRST_RUN_QUEST_3.md).

A native app for Meta Quest 3 and 3S, built on the Meta Spatial SDK. It reads the headset's
passthrough camera, pairs each frame with the head pose, and uploads keyframes to the person's own
Scan server, where the existing reconstruction and splat jobs run.

Decision record: [ADR 0013](../adr/0013-the-quest-app-is-a-native-spatial-sdk-app-that-feeds-the-same-server.md).
Plan: [wave 13](../factory/13-device-targets/README.md), tickets 0005 and 0006.

## Check the native panel

| No room access | Share an outline | Add geometry |
| --- | --- | --- |
| ![Allow room after a refusal](../images/screens/xr/quest/01-setup-refused.png) | ![Before you scan offers a room outline](../images/screens/xr/quest/08a-add-room.png) | ![Start with an optional 3D mesh](../images/screens/xr/quest/08b-add-room-mesh.png) |

The [host-rendered wrist panels](../images/screens/xr/quest/README.md) distinguish room access from sending camera frames. Rehearse both refusals. A user who declines spatial data can still choose photos only. Check the [camera permission tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/CameraAccessTest.kt) separately. For browser capture or editing, compare the [immersive controls](../images/screens/xr/README.md#scan-in-the-browser).

## What it is

- **An immersive Spatial SDK app** (`meta/`, application id `com.companionintelligence.scan.quest`):
  - It turns passthrough on and uses the STAGE reference space.
  - It switches locomotion off, so the viewer pose is a physical head pose.
  - Its hand panel holds sign-in, capture controls, [Scene](#use-scene-on-quest) and the splat viewer.
- **Frames** come from the left passthrough camera through Camera2. **Scan QR** and **Enable camera**
  ask for `horizonos.permission.HEADSET_CAMERA` alone. Asked together with `android.permission.CAMERA`,
  Horizon OS ticks only its virtual cameras, so **Allow** would not open the headset camera. The app asks for
  `android.permission.CAMERA` only if the headset camera is allowed and still refuses to open. See
  [the permission rule](../../meta/app/src/main/java/com/companionintelligence/scan/quest/CameraAccess.kt)
  and [panel tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt).
  - The stream is YUV_420_888. The app asks for 1280×960; when the camera does not offer that
    size, it takes the offered size closest to it in area and says so on the panel
    (`chooseSize` in `capture/PassthroughCamera.kt`, the warning in `capture/CaptureController.kt`).
  - Intrinsics, lens pose and distortion are read from the camera's characteristics.
- **Head pose** comes from `Scene.getViewerPose()`:
  - It is sampled every frame into a ring buffer on the same clock as the camera timestamps.
  - It is interpolated to each frame's time and composed with the lens pose.
  - Every coordinate conversion lives in `pose/CoordinateConversions.kt`, which states its assumptions.
- **Upload** of the walk goes through the existing routes only: `POST /sessions`, `POST /sessions/:id/keyframes` and `POST /sessions/:id/finalize`.
  - Keyframes are JPEGs, with `meta` in the web scanner's shape.
  - The pose is camera-to-world in OpenGL/Blender axes, which is what the splat dataset builder reads.
  - For a walk's first 1200 keyframes the app takes at most one every 450 ms, and only once the head has moved 0.15 m or
    turned 10° since the last one; after them, one every 1.2 s, 0.30 m or 20° (`KeyframeSelector`, `KeyframeSelectorTest`).
  - HTTPS only; plain http is refused.
- **Identify** (pinching a detected object during a walk) sends one crop of one camera frame to
  `POST /infer/describe-local`, with the walk's sign-in, after its own consent, which says the server's model may be on
  another computer. Turning **Identify pinched objects** off in Settings, or choosing **Withdraw**, forgets that consent. Only a
  pinch, a trigger or the pen sends one, not A
  ([input test](../../meta/app/src/test/java/com/companionintelligence/scan/quest/identify/PickedByTest.kt)). After **Allow** the app looks for a clear picture for up to 12 seconds, and after a later
  pinch for up to 5. Nothing is cut while the detector sees a person, or a tracked hand shows, in or near the box, and a
  cut in which the detector or Android's face finder sees one is not sent; these checks can miss a person. A device whose
  face finder finds no face in a drawn one sends nothing. A hand that
  tracking loses is taken to be where it was last seen, for up to 30 seconds: with that in the picture, nothing is cut. The
  server answers `501` with `code: cloud-model` rather than give the picture to an Ollama cloud or remote model, or to
  `OLLAMA_HOST` on ollama.com; any other model host it is set to (`OLLAMA_HOST` or a linked Hub) gets it. A server older
  than the route has none, and the app says to update it. When the server answered but the object was not named, the card
  says the server got the picture. Nothing is kept from it on the server; the name and fact stay on the headset until the
  walk ends. See [what is sent](../operations/PRIVACY.md), the
  [crop checks](../../meta/app/src/test/java/com/companionintelligence/scan/quest/capture/ObjectCropTest.kt), the
  [face finder test](../../meta/app/src/test/java/com/companionintelligence/scan/quest/capture/FaceFinderAbsentTest.kt), the
  [capture tests on an emulator](../../meta/app/src/androidTest/java/com/companionintelligence/scan/quest/capture/CaptureControllerDeviceTest.kt), the
  [hand checks](../../meta/app/src/test/java/com/companionintelligence/scan/quest/capture/HandTraceTest.kt), the
  [consent tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/ScanConsentTest.kt), the
  [flow tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/identify/IdentifyFlowTest.kt), the
  [state tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/identify/PinchIdentifyTest.kt) and the
  [request tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/upload/ObjectDescriberTest.kt). The
  server's side is in the [route tests](../../tests/unit/server/infer_route.test.ts).
  Not tried on a headset.
- **Sign-in** supports a QR displayed by your Scan server, manual entry of the eight letters beneath
  it and approval on a phone. The browser sign-in route uses `shell=quest` and returns a one-time
  code to `com.companionintelligence.scan.quest://auth`. The app exchanges it for a session token.
  See [Sign in and scan](#sign-in-and-scan) and the [pairing tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/auth/WebPairingTest.kt).
- **A local recording**, optional, in mq3drecon's legacy layout under the app's external files folder.
  It writes `left_camera_raw/*.yuv`, the camera characteristics and image-format JSON, and `hmd_poses.csv`.
- **Splat viewer**: the Spatial SDK splat module draws a splat downloaded over HTTPS from the person's
  server, or a local file.
  - The SDK lists PLY and SPZ. From the person's server the app takes only `<scan>.splat.ply`
    (a bare name, or an https address under its `/scans/`); any `.ply` or `.spz` only from another
    https host or the local folder.
  - It refuses `.compressed.ply`, `.sog` and plain `http://` (`splat/SplatSource.kt`).
- **Photo tags** come from the NanoDet-Plus model bundled in the APK. ONNX Runtime runs the
  detector on the headset CPU during capture. The app removes the telemetry provider from the
  manifest and calls `setTelemetry(false)`. See [Review photo tags](#review-photo-tags).

## Status

On 2026-12-14 a Quest 3 test build paired with the Scan server and finalized a walk with 11
uploaded photos and poses. The original server lacked COLMAP. After installing COLMAP, the live server
registered all 11 frames and wrote a sparse GLB with 622 points. The server then had 23 detections
on nine photos from an offline pass over the uploaded frames. The editor displayed them all.
This walk predates on-device detection. Check the live boxes, mapped room outlines, room dimensions
and splat rendering on a headset before relying on them.

Check the current build on hardware with the [Quest checklist](../testing/FIRST_RUN_QUEST_3.md).
The earlier [emulator run](../testing/DEVICE_TESTING.md#simulator-and-emulator-run-2026-12-07-and-2026-12-08)
covered panel layout. The [Quest Build workflow](../../.github/workflows/quest-build.yml) runs
the JVM tests and builds the debug APK.

## Entry points and files

- `meta/app/src/main/java/com/companionintelligence/scan/quest/ImmersiveActivity.kt`: the activity.
- `capture/`: Camera2, calibration, keyframe selection.
- `pose/`: conversions, clocks, the pose buffer, epochs.
- `upload/`: the HTTPS client for the three routes, and `ObjectDescriber.kt` for a pinched object.
- `identify/`: pinch-identify, from a pinched object to the name on its card.
- `dataset/`: the local recording.
- `splat/`: the splat viewer.
- `scene/` tracks image detections, estimates 3D boxes and draws the camera trail and mapped room planes.
- `vision/` contains the ONNX Runtime integration and NanoDet decoder. The model and licence live in `meta/app/src/main/assets/`.
- `meta/app/src/main/cpp/`: the MX Ink stylus's OpenXR API layer, `libci_mxink_layer.so` (`mxink/`, built by
  `CMakeLists.txt`), and the OpenXR headers it is compiled against (`third_party/openxr/`). The OpenXR loader finds it
  by its manifest, `meta/app/src/main/assets/openxr/1/api_layers/implicit.d/ci_mxink_layer.json`, and `MxInk.kt` reads
  what it finds. Not run on a headset.
- `meta/app/src/main/AndroidManifest.xml`: permissions and features.
- [The Android XR probe](../../android-xr/quest-shared/build.gradle.kts) also compiles the
  shared Kotlin pose, frame selection and keyframe metadata sources. Run both targets’ tests
  when changing them.

## Build

JDK 21, the Android SDK (platform 36), NDK 27.3.13750724 and CMake 3.22.1 are needed: the build compiles the MX Ink
stylus's OpenXR API layer from `meta/app/src/main/cpp/` (`externalNativeBuild` in `meta/app/build.gradle.kts`). The
SDK Manager installs both (`sdkmanager "ndk;27.3.13750724" "cmake;3.22.1"`). The layer's decisions also have host
tests, which need only clang++: `sh meta/app/src/test/cpp/run_host_tests.sh`. On Windows, run it in Git Bash with
`CXX` naming a compiler that builds Windows programs.

```bash
cd meta
./gradlew testDebugUnitTest assembleDebug
```

The APK is `meta/app/build/outputs/apk/debug/app-debug.apk`. It is a debug build: use it on your own
headset only.

### Release build

Start [**Quest Release**](../../.github/workflows/quest-release.yml) manually. It runs the JVM tests,
assembles the release APK and invokes `scripts/native/check-quest-apk.mjs`. The script checks the
package, version, target SDK 34, automatic install location, required head tracking, supported
devices, launcher icon and exclusion from Recents. It rejects debuggable APKs, files of 1 GB or
more and incorrect [licence and notice assets](#third-party-notices). The release artifact includes
the unsigned APK, a throwaway-signed copy for sideload testing and copies of the legal files.

With `sign` on (main only) the workflow signs with APK Signature
Scheme v2 and v3 using the environment `quest-release` (secrets `QUEST_KEYSTORE_BASE64`,
`QUEST_KEYSTORE_PASSWORD`, and `QUEST_KEY_PASSWORD` if the key has its own; variables
`QUEST_KEY_ALIAS` and `QUEST_CERT_SHA256`). Meta takes an update only from the certificate of the
first upload, so `QUEST_CERT_SHA256` holds that certificate's SHA-256, and the job fails, keeping
nothing it signed, when the key's certificate is another one or the variable is empty. With it empty,
the job prints the key's digest first: if that is the release key, set the variable to it and run
again. `keytool -list -v -keystore <file> -alias <alias>` shows the same digest, as `SHA256`, before
any run. Nothing is uploaded to Meta (`tests/unit/node/store_builds.test.ts` holds the workflow to
this). A passing local check covers the packaged files and manifest. The signing step checks
the certificate separately.

### Third-party notices

Every library in the release APK, direct or transitive, is locked in `meta/app/gradle.lockfile`. The
release build fails when the libraries it resolves are not the ones locked there; the debug build is
not locked. After changing a dependency, run this in `meta/` and commit the lockfile:

```bash
./gradlew :app:dependencies --configuration releaseRuntimeClasspath --write-locks
```

The **Quest Build** workflow, when someone starts it, runs the same command and fails if the lockfile
changes, so that a lockfile that no longer matches the build shows before a release build fails on it.

For a release APK, install the pinned root packages before running Gradle. The notices use a licence
text from those packages. With Node and the Android tools on hand, run from the repository root.

```bash
npm ci --ignore-scripts
(cd meta && ./gradlew :app:assembleRelease)
node scripts/native/check-quest-apk.mjs meta/app/build/outputs/apk/release/app-release-unsigned.apk
```

The release build resolves the locked libraries before `:app:generateQuestNotices` runs
`node scripts/native/third-party-notices.mjs --shell quest`. That command writes three files to
`meta/build/third-party-notices/` (or the folder `--out-dir` names when run separately).

- `THIRD-PARTY-NOTICES.txt` includes the licence text for every locked library. The generator
  stops on libraries missing from `QUEST_LICENCES` and skips BOMs, which only align versions.
  It includes the SDK copyright notice and agreement from the AARs, the MIT notice for the Kotlin
  port of Project Nayuki's QR Code generator in `qr/QrCode.kt`, and the licence for the vendored
  OpenXR headers in `meta/app/src/main/cpp/third_party/openxr/` used by the MX Ink layer.
  It also includes the [OpenCV Zoo NanoDet-Plus licence](../../meta/app/src/main/assets/NANODET-LICENSE.txt).
  The generator checks the model bytes against the SHA-256 recorded in that file.
- `META-SPATIAL-SDK-NOTICES.html` preserves the SDK's original `notices.html`, which lists the
  third-party code in its native libraries.
- `third-party-notices.json` supplies the same notices to `--merge`.

The [release lockfile](../../meta/app/gradle.lockfile) pins seven Meta Spatial SDK modules at 0.15.0.
These include the Mixed Reality Utility Kit (MRUK) for mapped rooms and its transitive physics dependency.
The generator checks that the SDK AARs in the Gradle cache (`GRADLE_USER_HOME` or `~/.gradle`) all
carry identical copies of the agreement and SDK notices. The release task `:app:collectQuestLegalAssets`
packages the two human-readable files above and the repository's `LICENSE` as `assets/LICENSE.txt`.
The JSON stays alongside the APK for merging. Both debug and release APKs include `assets/nanodet.onnx`
and `assets/NANODET-LICENSE.txt`. The in-app licence reader uses the generated release notices.

In a release build, open **Settings → Privacy & notices → Read licences**. Choose **App** for
the project licence, **Libraries** for the generated notices or **Meta SDK** for the SDK notices.
The reader works offline and displays the HTML as text. If a build lacks a document, the panel
shows a support contact. The [panel test](../../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt)
covers opening the reader and returning to Settings without starting a capture.

The release workflow regenerates the notices after assembly. Before signing, `check-quest-apk.mjs`
requires exactly one copy of each of the three files under `assets/` and compares their bytes with
the repository licence and generated references. The unsigned and signed release artifacts also
include a `notices/` directory. See [the packaging and workflow tests](../../tests/unit/node/store_builds.test.ts)
and [the notice generator tests](../../tests/unit/node/quest_notices.test.ts).

## Run

### Sign in and scan

1. Install the APK on a Quest 3 or 3S in developer mode. Open **Scan for Quest** from the app library.
2. On your computer, open **Sign in another device** in Scan or visit `/pair.html` on your Scan server.
   Sign in there, select the approval method and keep the tab open. Leaving the page, switching methods
   or generating another QR cancels the pending invitation. **Enlarge QR code** keeps the same
   invitation. Use a fresh QR for each device. Skip this step for a Scan server on a Companion Hub, and
   choose **Use phone** in the next one. The
   [Hub's own login](../operations/COMPANION_HUB.md#how-the-apps-reach-scan-on-a-hub) stops a QR and its letters.
3. Choose **Scan QR** and grant camera access when prompted. The panel sits below your line of sight
   so you can see the QR. To sign in without camera access, choose **Enter code**, enter the HTTPS server
   address and eight letters below the QR, then choose **Use code**. Check the server before selecting
   **Connect**. For a Scan server on a Companion Hub, or without a computer, choose **Use phone** and approve
   a Companion Account code on your phone. When the Hub's login turns a QR or its letters away, the app says
   so and names **Use phone**
   ([pairing tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/auth/WebPairingTest.kt)).
   After setup, find **Scan QR** under **Settings** when signed out. To switch accounts, sign out under
   **Account** first.
   See [panel tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt)
   and [placement checks](../../meta/app/src/test/java/com/companionintelligence/scan/quest/HandPanelTest.kt).
4. With **Quick approval**, compare the six digits on both screens and approve on the computer.
   With **Scan server** or **CI-Portal**, compare the new letters and follow the approval link.
   Leave the original tab open until the device signs in.
5. Select **Enable camera** if prompted. The app reuses granted camera access on return. After a denial,
   allow the camera under Quest **Settings → Apps**. If opening fails, choose **Retry camera**.
   For floor marks, choose **Allow room** if prompted. With spatial access and tracking, the idle scanner
   [loads your saved Quest room](#use-scene-on-quest) automatically. Check the outline before starting.
   Neither permission starts a walk.
6. When the camera is ready, choose the square **Start scan** on the far left or press **X** on the left
   controller. Review the server and choose **Start + room** or **Photos only**.
   The [room review](../../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt)
   comes forward. Wait for **REVIEW**, then tap the wide **Start + room** button with either
   hand. If you use the right controller, release **A**, then hold it until recording starts.
   This chooses outlines. Use the separate mesh button if you also want the 3D mesh.
   If you see **TAP AGAIN**, lift your finger and touch the button once more.
   X cannot approve sharing. The larger map at upper left opens the full room view during a walk.
   Guidance and status sit to its right. When the panel floats free, either hand can tap it.
   On your wrist, tap with the opposite hand. For controller input, point and use the trigger.
   See the [panel input and layout tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt)
   and [wrist and reach tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/HandPanelTest.kt).
   Walk slowly around the room with overlapping views. Pause where the floor meets a wall and
   again where the ceiling meets a wall. Move between viewpoints to give the solver parallax.
7. Choose **Stop & save** in the same square or press **B** on the right controller. For an incomplete
   pair of floor marks, [finish the pair or save separately](#use-scene-on-quest). Check the upload count
   and wait for the saved confirmation. B cannot approve sharing room geometry. See the
   [controller checks](../../meta/app/src/test/java/com/companionintelligence/scan/quest/StopShortcutTest.kt).
   A photo the server refuses for good, for example as too large, does not stop the save: the scan
   keeps the others, and the panel says how many are missing. After three such photos in a row the
   rest wait on the headset until you choose **Retry save**. When the scan reaches the server's size
   limit, the panel says "Scan full · Stop to save it", and Stop saves what the server has. See the
   [refused photo checks](../../meta/app/src/test/java/com/companionintelligence/scan/quest/upload/PendingWalkTest.kt).
   A registered walk with at least eight keyframes queues the COLMAP camera solve. Check the
   job result and the GLB, since a missing [COLMAP runtime](../operations/COLMAP_SETUP.md)
   can leave the solve skipped. Request splat training separately in the editor.

### Wrist controls and object boxes

Raise your left wrist by default. Choose **Settings → Left wrist** or **Right wrist** to switch.
Use the other hand to point. **Settings → Controls** shows the [gesture guide](../../meta/README.md#hands-and-controllers)
and labels beside raised controllers. X starts, Y opens Ask, B requests a stop and A places a mark during sync.
The [panel follows your raised wrist](../../meta/app/src/test/java/com/companionintelligence/scan/quest/HandPanelTest.kt).
During capture you can look down to aim at the floor. Resting your wrist or briefly losing tracking leaves
the controls parked nearby. Tap detached controls with either hand. Raise your wrist to bring them back.
A detected MX Ink stylus temporarily puts the controls on the opposite wrist.

To select a button, point and [pinch thumb to index finger](../../meta/app/src/test/java/com/companionintelligence/scan/quest/HandPinchTest.kt),
then release fully. For [shortcuts](../../meta/app/src/test/java/com/companionintelligence/scan/quest/HandShortcutsTest.kt)
on supported hands, stay on the main panel and make a loose fist with the free hand away from the menu.
Make two gestures within 0.9 seconds. Swipe your thumb along the curled index finger twice forward to
start or twice back to request Stop. Tap twice to open Ask without sending. These shortcuts pause during
marking and review.

During a walk, aim at a box or its label and pinch, pull the trigger, or press the pen button.
The [selection tint and hit target](../../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/SceneRayTest.kt)
share one upright box. Open **Edit box**, or choose **Boxes** with nothing selected.

- **New box** uses a name and two opposite corners. **Fit box** changes the selected bounds.
  To fit with two hands, hold both pinches at opposite corners, then release. A single ray
  can only estimate depth when there is no measured surface or both points hit one face.
- **Move** uses a hold, drag and release. **Rename**, **Delete** and **Undo** affect the
  [current walk](../../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/BoxEditorTest.kt).
  Delete removes a marker. Original camera photos and detector observations remain intact.
- Choose **Start + room** to include edited boxes with the room. Photos only gives a preview.
  A [server receipt](../../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/RoomCaptureTest.kt)
  confirms the number saved. Older servers may save the room without the boxes.

### Join a room from your phone

1. Sign in to the same Scan server and account on both devices. On the phone, get a room code for the
   Place and optional Area you want to scan.
2. On Quest open **Settings → Join room**. Enter all eight digits and choose **Join**. Check the server,
   Place, Area and walk label. Choose **Done**. If you picked the wrong room, choose **Leave room**.
3. Choose **Allow room** if prompted. Wait for the Quest map and check that the measured floor covers
   the room. At **Start scan**, review the destination and choose **Start + room**. The code sets the
   destination for one walk. **Photos only** still files the walk there but omits its map, mesh and
   sync point.
4. For alignment, use **Sync point** on the same two floor marks in the same order as on the phone,
   at least 60 cm apart. If you see **Outside mapped floor**, return inside the outline. If it cuts
   through the room, finish the current walk, redo Quest Space Setup and reload the room before retrying.
5. Choose **Stop & save** and check **Place confirmed**, **room planes saved** and **Sync point saved**
   separately. If any confirmation is missing, check the scan in the editor. Use a fresh code to join
   another walk. A server or account change clears the selection.

See the [room join tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/upload/RoomJoinTest.kt),
[panel checks](../../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt)
and [map and retry checks](../../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/RoomCaptureTest.kt).

### Use Scene on Quest

1. **Optional room outlines.** Choose **Allow room** to grant spatial access. Once the camera and tracking
   are ready, the [idle main panel](../../meta/app/src/test/java/com/companionintelligence/scan/quest/RoomSetupTest.kt)
   reads the saved Quest room automatically. This keeps the map on the headset until you approve sharing.
   If there’s no map, choose **Space Setup** and follow the headset prompts. For a failed read, choose
   **Retry room**. **Check room** returns to the map while it loads. Press **Start scan** again to
   review it. **Hide room** keeps outlines hidden until you choose **Load room** again. You can skip
   room access and still capture photos and see object boxes.
2. **Inspect a detection.** Hold an object in view for several frames and move sideways to give it a
   second viewpoint. Look at its wireframe box or a mapped plane and press **A** on the right controller. The selected
   outline turns yellow. With hands, open **Scene** and tap a box or select an entry under
   **Objects** or **Planes**. Choose **Clear** to remove the selection.
3. **Review recent samples.** Choose **Freeze**, then **Previous** or **Next** to inspect
   recent detections. Capture and uploads continue. Choose **Go live** to return.
   Once the server confirms the save, choose **Review** to inspect up to 20 recent tagged samples
   taken at most once per second. Without local tags, the button stays **Scene**.
   These show numbered outlines. To see the underlying photos, [open the editor](#review-photo-tags).
4. **Ask about a selection.** Choose **Ask**, then **What is it?**, **Where is it?** or **How many?**.
   Answers use the selected sample or mapped room on this headset. A camera answer reports the
   location within the image and the number of boxes with this label in one sample. A plane answer
   uses the mapped outlines. Sample numbers are local to this review and differ from uploaded photo
   indices. Photo coordinates belong to the selected image only. Choose **Back** to
   return to Scene. If the camera view was frozen, choose **Go live** to resume following it.
5. **Try voice if available.** While idle, choose **Scene → Ask → Enable mic** and allow the
   microphone if you wish. Choose **Voice** to listen once. Say the English text of a question
   button, such as “Where is it?” or “Next view”. **Cancel** stops listening. Buttons work without
   a microphone and on headsets lacking an on-device speech recognition service. This local interaction
   uses a fixed set of questions. It sends no audio, transcript or question to an agent.

   For a connected walk, open **Ask** on the main wrist panel instead. **Inventory**, **Rescan** and
   **Count tag** fill a draft. You can also dictate on a supported headset. Check the draft before **Send**.
   [Ask Companion](../operations/SCENE_COMPANION.md#guide-a-walk) can send the question and a summary of
   the walk to Scan and the Hub. **Find** opens a matching box in Scene. **Guide rescan** shows what
   to try next. **Back** returns to the main panel. Use **Stop & save** to finish.

6. **Check the next view.** After floor and ceiling views the app tracks eight headings near level.
   Turning in place can cover the headings while missing depth cues. If there is space to move, keep
   an object in view from another position. A tracking reset clears the count. **Next view** repeats
   the current guidance. These prompts track camera poses and cannot verify a complete wall or surface.
   With the detector active, repeated very dark, bright or low-detail previews can also suggest a
   change of view. Flat surfaces may trigger the same tip as blur. A tip never discards a photo.
7. **Include a floor plan.** Before a connected walk, check the server name, surface count and floor
   preview. Choose **Start + room** to share outlines, edited boxes and any complete floor marks when
   you finish. **Start + room + 3D mesh** also shares the mesh when available. **Photos only** skips
   geometry and marks. **Back** cancels. If the floor is missing, check Space Setup and reload the room.
   To align two scans, choose **Sync point**. Point at a repeatable spot on the measured floor. When
   the ring says **Ready**, pinch thumb to index finger and release fully. A or the pointing trigger
   selects the same ring. Repeat at least 60 cm away on the same floor. Use the same order on the other
   device. **Edit sync → Remove sync** removes the pair. Stay in the same room.

   If you stop a mapped walk without a complete pair, **Photos paused** means
   [new photos stop](../../meta/app/src/test/java/com/companionintelligence/scan/quest/capture/CaptureGatesTest.kt)
   while queued uploads can finish. Choose **Resume to mark floor** to begin, or **Resume to mark 2**
   to keep the first mark and finish. Placement waits for floor tracking. **Resume scan** continues the
   walk. To leave the walk separate, choose **Save without sync** or release B and press it again once
   the [options are active](../../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt).

   Pausing the app still stops immediately and sends the approved layout and any complete point.
   Wait for **room planes saved** and, if placed, **Sync point saved**. An unconfirmed mark needs checking
   in the editor. If tracking resets, the app skips the room. Reload the room and repeat the walk.
8. **Optional room file.** With planes loaded and capture and upload finished, **Scene → Ask → Save map**
   describes the data. **Back** cancels. **Confirm** requests a local destination through Android's file
   picker if available. The standalone JSON includes plane labels and corner coordinates in metres
   in a right-handed, Y-up stage, with the SDK's Z sign reversed. A plane with only rectangular extents
   is marked `extent`. The file has no alignment to a scan. Deleting a scan does not remove the file.

The [scene tracker](../../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/SceneGraphTest.kt)
waits for repeated sightings before showing an object. A placement guide becomes an estimated 3D
box with enough parallax. The estimates stay in the current tracking space and reset when tracking
changes. Use measured room outlines for dimensions. Saved photo tags remain 2D.

Look back after walking at least 45 cm. The [camera trail](../../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/CaptureTrailTest.kt)
shows recent accepted viewpoints as small blue pyramids. Light dots mark image detections on the
miniatures. Amber dots show where a viewing ray meets a mapped surface. A dot on the wall behind an
object tells you where the ray hit the wall. Check the upload count separately.
The [Quest uploader](../../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/RoomCaptureTest.kt)
and [server](../../tests/unit/server/keyframe_routes.test.ts) share a [test room](../../tests/fixtures/quest-room.json).
The headset converts both camera poses and corners into the same right-handed, Y-up tracking space in metres.
On finalize the server checks the tracking epoch and camera positions. It keeps accepted structural planes in
the scan's scene graph. The floor plan projects each point to (x, −z). It can run before the camera solve,
even for a short walk. Setting `FLOORPLAN_AUTO=0` disables automatic drawing. A surface count confirms storage.
Check the completed floor-plan job for the drawing. Rectangular extents are estimates of the boundary.
The scan has its own origin. Two visits still need a shared alignment to compare positions.
See the [geometry tests](../../tests/unit/server/quest_room.test.ts) and [wearer checks](../testing/FIRST_RUN_QUEST_3.md),
[projection tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/SceneGraphTest.kt),
[plane selection tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/RoomPlaneTest.kt),
[local question and export tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/SceneQuestionsTest.kt),
[heading tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/capture/CaptureSweepTest.kt),
[quality tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/capture/CaptureQualityTest.kt)
and [panel tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt).

### Review photo tags

The **Tags** row shows recent object suggestions while you scan. Pause with a familiar object
in view, then move to another viewpoint for a new keyframe. A live suggestion can disappear
without being saved. After stopping, the count refers to tagged frames queued for upload.
Check the server to see which ones arrived.

In the editor, select the saved scan and open **Items → Photo tags**. Use **Previous** and
**Next** to browse tagged frames. Choose **Show photo** to load the matching image and see
numbered boxes, then **Hide photo** to conceal it. The section is hidden if no tagged frames are
available to you. It works while the 3D model is still processing. Scores describe individual
detections in one photo. Repeat sightings can describe the same object. These boxes have no
measured depth and do not add objects to the 3D inventory.

- The detector can supply up to eight suggestions per photo. It filters the person class, but
  the photo can still show people. Review the [capture privacy notes](../operations/PRIVACY.md)
  before sharing. The server stores labels, confidence scores and normalized rectangles with each
  matching keyframe. A late detector result leaves that frame untagged.
- A custom `.onnx` file in the app’s internal `files/models/` directory takes precedence over
  the bundled model. Custom models provide local diagnostic summaries only. If you see
  **Tags unavailable**, check **Details** for the vision status.
- Check [decoder tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/vision/NanoDetTest.kt),
  [keyframe validation](../../tests/unit/server/quest_frame_tags.test.ts) and the
  [editor test](../../tests/mock-editor-frame-tags.spec.ts) when changing this path.

## Test

The first session follows [FIRST_RUN_QUEST_3.md](../testing/FIRST_RUN_QUEST_3.md): the app and the Quest Browser, in
order, with the commands. Among what it records:

- the camera's timestamp source and active array size;
- whether the uploaded poses line up in the editor;
- what the splat viewer shows.

The Quest Browser checks for the web path stay in [web-webxr.md](web-webxr.md#test).

## Known gaps

- The display-time pose stamp is a heuristic. Frame times are start of exposure, with no rolling-shutter correction.
- A camera pose and 2D photo boxes alone do not establish object depth. The capture guidance
  tracks viewing angles and cannot verify floor or ceiling measurements.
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
  - [Quest Release](#release-build) packages the app and its notices separately from Native Release.
