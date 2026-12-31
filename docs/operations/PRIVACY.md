# Privacy: what Scan collects, keeps and deletes (store note, DRAFT)

**Draft for owner and counsel review.** Section 9 describes a release that supports operator-managed servers, including
review environments. Check the actual archive, deployment and third parties before entering store declarations.
This is a source audit, separate from the [public privacy notice](https://ci.computer/privacy/companion-scan).

**Private downloads.** Only the signed-in recording account can download the
[calibrated capture ZIP](../../tests/unit/server/room_export_access.test.ts) and the
[MapAnything estimate](../../tests/unit/server/mapanything.test.ts). Open installations
and recordings without an owner cannot export either file. Individual photos are still
subject to [Place and session access](../../tests/unit/server/world_photo_access.test.ts).
Restrict the server allowlist and review shared links before storing private walks.

**Visual positioning pilot.** The optional [camera query routes](../pipelines/visual-positioning.md)
take two or three JPEGs with lens and tracking information. The scanner route sends the images and
lens parameters to a private OpenVPS worker. The owner route processes them locally in memory against
retained RGB-D frames. Neither route creates a query archive. Protect the worker network, disable
request-body logging at proxies and obtain permission before sending images. Located GLB and GeoJSON
downloads disclose object locations to anyone with viewer access, including visitors on open installs.
The standard tagged download omits object Earth positions. See the
[query tests](../../tests/unit/server/vps_map_routes.test.ts) and [download tests](../../tests/unit/server/scan_tags.test.ts).

This is the "privacy note for store labels" of WP-15b step 1 and the conditions decision D15 was approved on: consent
with an easy way to withdraw (Apple 5.1.1(ii)), no feature held back for saying no (5.1.1(ii)), a retention and deletion
policy with a working deletion path (5.1.1(i)), minimisation (5.1.1(iii)), no camera frame sent to a hosted model without
disclosure (5.1.2(i)), no data mining of camera data (5.1.2(vi)), and a camera indication (2.5.14). Counsel's reading of
the engine licence (D16) still gates any store listing and is not part of this note.

## 1. Who runs the server

"Your Scan server" means the server you connect to. It can belong to you, an organization, or the publisher.
A private network limits who can connect. It does not prevent the operator from reading data on that server.

- A self-hosted server receives the uploads described below. Companion Account sign-in, platform services and the
  separate recipients in section 7 may still process data outside that server.
- On a managed server, including one provided for store review, the operator can access uploaded media, room geometry,
  coordinates, identity and logs. A signed-in scan or session can include its owner's account ID and email
  (`server/scan_owner.ts`). A shared account or workspace can expose data to other users with access.
  Use a clean, isolated review workspace with non-sensitive sample material. Describe who operates it and how to request
  removal before anyone uploads. Confirm deletion of test content, copies and jobs after review (sections 4 and 5).
- The same release supports both cases. The store draft includes the managed case. Reassess any expanded deployment.

## 2. What the app sends, and where

Only to your Scan server unless section 7 says otherwise. "When" is what the person did to make it happen.

| Data | When | Goes to | Code |
|---|---|---|---|
| **Camera frames** (keyframes): JPEG photos, at most 1280 px on the long edge (1920 px, the camera's full frame, from the iOS app), each with the phone's pose, the camera's field of view, the time and the tracking epoch; from the iOS app also the camera's focal length and principal point, the picture's exposure time, ISO, exposure offset and whether exposure and white balance were locked, and an estimate of its motion blur | Taken only while the stream is on, and only on a device that has agreed. One that cannot be sent then is kept and sent later, by an open scanner or editor page, until the app is next opened (section 3) | `POST /sessions/:id/keyframes` | `src/capture/keyframes.ts` |
| **Depth maps** with those frames: the distance to each point of a coarse grid over the same view, and the camera's intrinsics. **Off by default**: only from an iPhone or iPad app built with `VITE_ENABLE_KEYFRAME_DEPTH=true`, on a device with a LiDAR scanner | With a keyframe, so under the same stream and the same yes | The same request, stored as `kf-NNNNN.depth` beside the frame. A grid registered to its picture (ARKit's) is also fused into the scan's LiDAR layer, `<base>.lidar.glb`, by the server's `depth-reconstruct` job, queued when a capture is finalized unless `LIDAR_LAYER_AUTO=0`, and into the points a splat of the scan starts from | `src/capture/keyframe-depth.ts`, `server/keyframe_depth.ts`, `server/layers/lidar_layer.ts`, `server/layers/depth_seed.ts`; off unless built on: `tests/unit/node/wp-keyframe-depth.test.ts` |
| **Measured depth maps**: a depth image from a device's own depth camera (a Quest's environment depth, for one), with that camera's pose and intrinsics. **No app in this repository sends one yet**; the server accepts it | With a keyframe | The same request, stored as `kf-NNNNN.sensor-depth.png` beside the frame, and served like it; fused into the scan's LiDAR layer as the grid above is | `server/keyframe_sensor_depth.ts`, `tests/unit/server/keyframe_routes.test.ts` |
| A scan: point cloud, camera path, floor height, detected objects (label, position, confidence, a small photo crop of each, sent beside the GLB and stored as `<scan>.crops/<objectId>.jpg`), the calibration, a quality summary, and where it was taken (latitude, longitude, accuracy, compass bearing, street address) | When the person exports. A scan that has to wait (no network, or the server wants a sign-in) is kept and sent later; the small photo of each object goes with it only until the app is next opened (section 3) | `POST /upload-scan` | `src/export/gltf.ts`, `src/shared/queued-pictures.ts` |
| **The room model** the AR runtime keeps of the room: the floor, walls, ceiling, doors, windows and furniture surfaces it found (WebXR plane and mesh detection with Space Setup on Quest, ARCore planes on Android, ARKit planes in the iOS app, the Unity Quest app's planes, bounding boxes and room mesh), each with its outline, size and position in the room and the runtime's label for it; the room mesh's triangles; the furniture boxes (a table, a couch, a bed) with their sizes; and which of these features the session was granted. From it the server draws the room's floor plan, with the objects on it (section 5 lists those files) | With the scan, when the person exports a scan made with scene capture on (Quest Browser's WebXR scene mode, the Android app, the iOS app, the Unity Quest app). The native Scan for Quest app excludes mapped planes from uploads and offers a separate manual file export. A session that was not granted plane or mesh detection sends none | `POST /upload-scan` (the GLB's `scene-planes` and `scene-meshes` groups, and the sidecar's `sceneGraph`) | `src/ar/xr-scene.ts`, `src/ar/native-scene.ts` (the Android and iOS apps' planes, `tests/unit/node/native_scene.test.ts`), `src/export/scene-gltf.ts`, `server/floor_plan.ts` |
| **A RoomPlan room**, from the iOS app on an iPhone or iPad with LiDAR (**on by default**; Room outline in the scanner's More turns it off, and Skip on its screen leaves it out of one scan): the room's walls, doors, windows, openings and floors as Apple's RoomPlan measured them, each with its size, position, orientation and RoomPlan's confidence, its furniture as boxes with what each is (a sofa, a bed), and RoomPlan's data version, the iOS version and the time. The walls and furniture also become part of the scan's own room model and things. No pictures | With the scan, when the person saves the scan and taps Save room on RoomPlan's screen. The scan is kept on the phone before that screen opens: if the app is closed there, the scan is sent without the room when the app is next opened | `POST /upload-scan`, as its `roomPlan` part, stored beside the scan as `<scan>.roomplan.json` and served with it | `src/ar/native.ts`, `src/export/gltf.ts`, `server/room_plan.ts`, `tests/unit/server/room_plan.test.ts` |
| **LiDAR depth points**, from the iOS app on an iPhone or iPad with a LiDAR scanner, with "LiDAR depth points" on at the start screen (**on by default**; the switch is shown only on a device with the scanner): about twice a second while the scan tracks, the depth the scanner measured over the camera's view, as points in metres in the scan's own frame (every fourth depth pixel, 0.2 to 5 m away, only readings ARKit rates medium or high), each with the colour the camera saw at that point and ARKit's confidence in it. Points within 2 cm of one already kept are dropped, and the layer holds at most 1,000,000. They show the room's surfaces in colour, so they can show what the camera saw, people, screens and papers included, as a photograph can | While the walk runs they are held in the page's memory only, not in the session the phone saves. When the person stops, and in each autosave, they are written into the scan's GLB as nodes of their own (`lidar-points`, one for each tracking epoch), with a count in the scan's details. From there they go wherever the GLB goes: to your Scan server with the scan, into the optimizer's files and the editor, a Place's world export, a copy the person downloads or shares, and Companion Memory when the owner pushes there (section 7). A page that reloads in the middle of a walk loses them | `POST /upload-scan` (the GLB's `lidar-points` group, and the sidecar's `lidarPointCount` and `lidar`) | `src/ar/lidar-layer.ts`, `src/scene/lidar-cloud.ts`, `src/export/lidar-gltf.ts`, `src/shared/lidar-glb.ts`, `mobile/ios/App/App/ScanARPlugin+Lidar.swift`, `tests/unit/node/lidar_layer_setting.test.ts`, `tests/unit/node/lidar_layer_glb.test.ts` |
| **Each object's facts**: its name, description, category, brand, model, condition, colours, materials, dimensions, mass, capacity and estimated value, as far as they are known, and for each whether the vision model estimated it, the AR runtime measured it (a furniture box) or a person typed it. Objects a person added by hand, with where they put them | With the scan, when the person exports; the editor's edits each time the person saves one | `POST /upload-scan`, `POST /worlds/:slug/patches` | `src/export/gltf.ts`, `src/viewer/` |
| One photo per capture, for object detection; the model's answer now includes each object's estimated name, colours, materials, size and weight | When the person captures, in server detection mode (the default). Not sent in on-device mode | `POST /infer` | `src/inference/server.ts`, `src/inference/router.ts` |
| One object's picture (its crop from a capture, or a render of it), for the model to describe it | When the person asks the editor to fill in an object's details with AI | `POST /infer` with `mode=describe` | `src/viewer/` |
| **A pinched object's picture**, from the native Scan for Quest app: the part of one camera frame around an object its on-device detector found, as a JPEG, with the detector's word for its kind. The Scan server passes it to its vision model and writes no copy | During a walk, when the person picks a detected object with a pinch, a trigger or the pen (not the A button), after its own **Identify objects?** yes for that server and account, on a page that says the server's model may be on another computer. Nothing is cut while the detector sees a person, or a tracked hand shows, in or near the box, and a cut in which the detector or Android's face finder sees one is not sent; these checks are not certain to see everyone, and a headset whose face finder finds no face in a drawn one sends nothing. Turning **Settings → Identify pinched objects** off, or choosing **Withdraw**, forgets every such yes | `POST /infer/describe-local`: the server refuses it an Ollama cloud or remote model, or `OLLAMA_HOST` on ollama.com; any other model host it is set to gets it (section 7). An older server has no such route | `meta/app/src/main/java/com/companionintelligence/scan/quest/capture/ObjectCrop.kt`, `meta/app/src/test/java/com/companionintelligence/scan/quest/capture/ObjectCropTest.kt`, `meta/app/src/test/java/com/companionintelligence/scan/quest/capture/HandTraceTest.kt`, `meta/app/src/test/java/com/companionintelligence/scan/quest/capture/FaceFinderAbsentTest.kt`, `meta/app/src/androidTest/java/com/companionintelligence/scan/quest/capture/CaptureControllerDeviceTest.kt`, `meta/app/src/test/java/com/companionintelligence/scan/quest/identify/PickedByTest.kt`, `meta/app/src/test/java/com/companionintelligence/scan/quest/identify/IdentifyFlowTest.kt`, `meta/app/src/test/java/com/companionintelligence/scan/quest/ScanConsentTest.kt`, `meta/app/src/test/java/com/companionintelligence/scan/quest/upload/ObjectDescriberTest.kt`, `meta/app/src/main/java/com/companionintelligence/scan/quest/ImmersiveActivity.kt`, `server/main.ts`, `tests/unit/server/infer_route.test.ts`, `tests/unit/server/inference_ollama.test.ts` |
| A Place: its name, address, notes, floors and areas, the frame a calibration made, and two **reference photos** (the landmark and the heading marker) | When the person creates or calibrates a Place. A photo the server cannot take yet (no network, or it wants a sign-in) stays on the phone and is sent only by a page of the run of the app that took it (below) | `POST /projects`, `PUT /projects/:id`, `POST /projects/:id/reference-photos` | `src/main.ts`, `src/project/frame-sync.ts`, `server/project_media.ts` |
| Photos or a video the person chose to upload, and a person clip with its camera track | When the person chooses them | `POST /ingest-photos`, `POST /ingest-video` | `src/capture/clip-upload.ts`, `src/main.ts` |
| **A Quick capture**: one photo or short video, a voice note, and what the person typed and drew ([below](#quick-capture)) | When the person taps **Send** or **Send in background** on it, signed in. Nothing of it is sent before | `POST /api/scan/observations`, `POST /api/scan/observation-delivery` | `src/ui/fp/quick-capture.ts`, `server/observations/` |
| A written summary of a session, with its address | When the person exports it | `POST /upload-summary` | `src/export/summary.ts` |
| The phone's console log | Only with `?debug=remote` or the `remote-log` storage switch | `POST /client-logs` | `src/debug/remote-log.ts` |

On the phone itself the app keeps captures and detections (IndexedDB `ci-xr-scan`), the scans the server does not hold yet
(`companion-scan-outbox`), Quick captures (below), Places and their reference photos, the
list of scan sessions it streamed to (below), settings, and, for the offline queue, up to 24 requests (`public/sw.js`,
`src/page-upload-queue.ts`). **The queue deletes nothing for its age, and nothing for failing**: a request that has waited more
than a day, one that was refused for sign-in and has waited 30 days, and one that failed five sends are all **kept**, and the
person is asked about them, on the scanner's start screen and over the editor: **Send now**, **Keep waiting** or **Delete**
(`src/ui/queue-notice.ts`; Delete asks a second time). A request that failed five sends is set aside and not sent again by itself
until the person says Send now or Keep waiting. "Keep waiting" is not asked again for a day, "Send now" not for an hour. Only
**Delete** removes one, and only what the question named. A write the person is asked about is a scan upload that may be the
only copy of a scan on a phone, so it is not dropped to make room either: a new write is refused instead, and its caller keeps
what it has. Two things still delete a queued write without a question, and both say so in a notice: the cap of 24, which
stands in for storage (the queue reads keys, never every body, so it is bounded by count and not by bytes: oldest first, and
never a scan upload that waits for the person), and the server answering that the same bytes will never be taken (a 4xx that a
later try could not change, such as 413 for a body over its cap; a 404 that a proxy gives while the server restarts is not the
server's answer, and counts as a failed send). A request the server refused for sign-in is held, not counted
as a failed send. Camera frames are the exception to all of this: the queue holds none, and those waiting to be sent are kept
apart, only until the app is next opened (section 3). Nor does it hold a Place's reference photos, the small photo of each
object in a scan upload (section 3), or the web editor's edits of objects and of a Place's settings, which the open page keeps
and sends again. The iOS app also keeps ARKit's world map of each named Place the scanner runs in
(`Application Support/ScanWorldMaps/<world slug>.worldmap`, and one previous copy), saved every minute while a session runs and
when the app goes to the background (ADR 0010): ARKit's archive of what it mapped of the room, left out of iCloud and device
backups and never sent anywhere. Nothing in the app deletes it; removing the app does
(`tests/unit/node/mobile_shell_config.test.ts` holds the first half, and whether that should change is an open item in
section 10). The Android plugin can keep the pose and
heading of one origin anchor in `scan-origin-anchor.json` in the app's files directory (`mobile/README.md`), which is left out of
backup too; nothing in the scanner asks it to yet. With no Scan server saved, the iOS app keeps each model in
`Documents/scans`, including any saved LiDAR points. Models with RoomPlan data appear with their JSON in a
`<name>.room` folder. The app excludes the scans folder from backups. It discards interrupted writes on
the next opening of this storage. These files leave the phone only when the person shares a scan.
Delete them from the start screen or by removing the app (`mobile/ios/Tests/KeptModelsTests.swift`,
`mobile/ios/App/App/ScanARPlugin+Models.swift`). The Scan app has no dedicated advertising SDK in the reviewed dependencies.
Google Play Services for AR collects analytics on Android (section 7). Verify SDK behavior in release builds.

**Local and Hybrid walks.** On the Android app and the native Scan for Quest app, **Settings → Scan mode** says where a walk
goes ([what each mode does](../testing/ANDROID_SCAN_MODES.md)). **Local** uploads nothing of a walk, even with a server saved.
**Hybrid** sends the scan and its frames as **Server** does, after the same questions, and keeps a copy on the device. In both,
the device finds the things itself, and no picture is sent to be named (`tests/unit/node/android_modes.test.ts`,
[flow tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/identify/IdentifyFlowTest.kt)). An Android app
with no server starts in Local, one with a server in Server, and the Quest app in Server. Changing the mode sends nothing that a
Local walk kept.

- **On a phone** the Android app keeps each model of a walk in `scans` in its private files. A model holds what an exported
  scan holds without the photos, and where it was taken when location was on. Backups and a move to another phone leave it out.
  **3D models on this phone**, on the start screen, shares or deletes one at a time, and removing the app deletes them all
  (`mobile/android/app/src/test/java/com/companionintelligence/scan/KeptModelsTest.java`,
  `tests/unit/node/mobile_shell_config.test.ts`).
- **On the Quest** a walk that found something, or only read the room's outline, leaves a **local map** in `local-maps` in
  the app's folder on the headset. A computer connected by USB can read that folder once the person allows it. A map holds
  each thing found: its label, its place and rough size, how sure the detector was, and a name the model below
  suggested. It also holds the room's outline, if the person loaded the room. It holds no photo, account or location. It is
  saved when the walk stops, when Scan is paused, as when the headset comes off, and when tracking starts
  over. The app sends it nowhere. **Settings → Local maps → Delete maps** deletes them all, and so does removing the app.
  **Withdraw** and signing out leave them
  ([map tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/LocalMapTest.kt),
  [when one is saved](../../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/WalkMapTest.kt)).
- **Names suggested on the device.** When the person asks for it in these settings, the app downloads a model, Gemma 4, from
  Hugging Face (section 7). It then suggests a name in Local and Hybrid walks: on the phone for the main thing in a photo the
  person takes by hand, on the headset for a thing they pinch. The picture is read on the device and sent nowhere. The app
  skips it when it sees a person there, though that check can miss one. The model is kept out of backups. **Remove**, in the
  same settings, deletes it, and so does removing the app.

**Sign in another device.** The in-app QR reader decodes the picture locally. The receiving device sends the invitation
from the QR fragment or the manually entered code, its client type and a device label to the selected Scan server.
Compare the codes before approving on the computer. The direct routes request a device grant from the Scan server or
Companion Portal. Credentials are separate from camera frames. Keep QR codes, grants and sign-in links private
(`src/ui/read-sign-in-qr.ts`, `src/ui/scan-pair.ts`, `server/qr_sign_in.ts`, `tests/unit/node/phone_pair.test.ts`).

**Remote diagnostics.** A debug URL (`?debug=remote`) or the `remote-log` storage switch can send console messages,
timestamps, errors, URLs, stack traces and user agent to `POST /client-logs`. The server writes logs including
`client-logs.jsonl` and can relay them to event subscribers if `CLIENT_LOGS_BROADCAST=1`
(`src/debug/remote-log.ts`, `server/main.ts`). Leave both off in review. Set access and deletion rules for logs separately.

**The sign-in on the device.** A phone or desktop app signed in to a Companion Account keeps a session token, which
lasts seven days (`sessionTtlSec` in `server/portal_auth.ts`). The iOS app keeps it in the Keychain, readable after the
phone's first unlock and bound to this phone (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`,
`mobile/ios/App/App/ScanKeychainPlugin.swift`). An iCloud or computer backup carries that item only encrypted to this
phone, so a backup restored to another iPhone holds no usable session, and the app there asks the person to sign in
(`tests/unit/node/mobile_shell_config.test.ts`, `tests/unit/node/shell_session_keychain.test.ts`; on a phone, row S3 of
Checklist D in `docs/testing/DEVICE_TESTING.md`, not run yet). Restored to the same phone, after an erase for example,
the session comes back with the backup, as Apple restores a `ThisDeviceOnly` Keychain item to the device it came from
(Apple Platform Security, keychain data protection). An iOS build from before this kept the token in the web view's
storage. The first launch of this one moves it into the Keychain and removes the old copy (the same Keychain test), but
a backup made before that can still hold a token of that time. Everything else the iOS app keeps in its web view
(captures, Places, settings, the saved server and the offline queue) stays in its backups: it is the person's own work,
a restored phone would lose it otherwise, and none of it holds a token (the queue never stores the Authorization header:
`tests/unit/node/wp-14-scanner-ui-page-queue.test.ts`). The Android app seals the token with a key in the Android
Keystore, in a file in the app's no-backup folder, and moves one that an older build kept in web storage there the
first time it uses the server. On a phone whose Keystore refuses the token it stays in web storage, unencrypted
(`tests/unit/node/shell_session_keychain.test.ts`; not run on a phone yet). The app keeps all of its data out of backups
and device-to-device transfer (`tests/unit/node/mobile_shell_config.test.ts`).
The desktop app keeps it in its web view's storage. No app puts the session in a URL: a live socket, which cannot send a
header, and a download too large for the app, which goes to the person's browser, carry a URL token instead, made by the
server for that path (or that scan's files) and that kind of request alone, and good for five minutes (`POST /authenticate/url-token`;
`tests/unit/server/scan_session_guard.test.ts`, `tests/unit/node/url_token.test.ts`).

**The Portal sign-in on the device.** A phone or desktop app can also sign in at the Companion Portal with a code
(`src/shared/portal-device-sign-in.ts`), and then keeps the Portal's tokens too: an access token of about an hour, and a
refresh token that lasts seven days and is replaced at each renewal (`src/shared/portal-session.ts`). The iOS app keeps
them in the Keychain, as it does the session, and web storage holds only a marker; a Keychain item outlives the app, and a
reinstalled app does not read these back. The Android app seals the refresh token with a key in the Android Keystore, in
a file in the app's no-backup folder, and does not write the access token; the desktop app keeps them in its web view's
storage. The Portal's access token goes to the Scan servers the Portal lists for the appliance the token names, each
asked in turn who it is until one answers, and from then on to that one alone: an address typed in that the Portal does
not list never gets it. The code on screen, with its device code, is kept in web storage for the few minutes it is good,
so that a reloaded app goes on with it. Sign out tells the Scan server,
revokes the sign-in at the Portal and forgets the tokens on the device, whether or not either of them answers
(`tests/unit/node/portal_device_sign_in.test.ts`, `tests/unit/node/portal_keystore.test.ts`). Neither the iOS Keychain
store nor the Android Keystore store has run on a phone (`mobile/README.md`, Not done).

**The iOS app's "Photo-real on this iPhone" sends nothing unless the person sends a finished splat to their Scan server**
(`mobile/ios/SplatKit`, ARKit capture and 3D Gaussian splat training on the phone). No code in the package makes a network
request or reads the location. What it keeps on the phone:

- the captured frames, in memory only, while capturing and while the person looks the capture over;
- from the start of training, one recovery copy of the frames with their poses and camera settings, in
  `Application Support/SplatSolve/pending/`, left out of iCloud and device backups. It is deleted when training finishes or the
  person stops and discards it. It stays when training fails or the app is ended mid-training, and the splat screen then
  offers to train it again or discard it. A phone without room for it trains without one (`SplatSolver.swift`,
  `PendingCapture.swift`);
- beside it, a short note of why the last solve stopped: the text of the error (a GPU error, too little storage, a capture it
  could not use) and the time, in `last-solve-failed.json`. The splat screen shows it. It goes with the capture, or when the
  person dismisses it (`PendingCapture.swift`, `SolveGuardTests.swift`);
- during training, temporary files (depth maps with small colour pictures) in the app's temporary folder. A run iOS ends can
  leave them there until the splat screen is next opened;
- each finished splat in `Documents/splats/<id>/`, left out of backups too: the PLY and SPZ, a picture of the model and its
  camera pose, the processing log, and a record of counts, size and bounds (`SplatStore.swift`). A splat is a 3D picture of
  what the camera saw, so it can show people, screens and papers, as a photograph can.

A splat leaves the phone only when the person shares it, as PLY and SPZ, through iOS's share sheet, or sends it to their Scan
server. The editor shows it by reading it from the phone's own files (`src/viewer/solved-splat.ts`), and, when the person
is signed in to a server that has sign-in on, offers **Send to server** with a list of the server's scans: the PLY then goes
to the scan the person picks, as that scan's splat layer (`POST /scans/:filename/splat-layer`, for the scan's owner only:
the account the scan records, or any allowlisted account where it records none;
`src/viewer/device-splat-send.ts`, `tests/unit/node/splat_solve.test.ts`). A server with sign-in off is not offered the
phone's splat: it takes one only with a world's owner token, which the phone does not hold.
The server keeps only the layer it makes from it, `<base>.splat.glb` beside the scan,
without the far background shell, which every editor of the scan can then draw. The next splat sent to that scan replaces it,
and it is deleted with the scan (section 5; `tests/unit/server/server_core_device_splat.test.ts`). The capture's frames are
not sent.

**The macOS desktop app's "Solve on this Mac" downloads a scan's camera frames, and sends the splat back only when the person
asks** (`desktop/src-tauri/src/splat_solve.rs`, `mobile/ios/SplatKit`). When the person asks, the editor reads the scan's frame
list and downloads its keyframes from their Scan server with the same requests the editor already makes
(`GET /worlds/:slug/frames/:scanId`, `GET /sessions/:id/keyframes/:file`; `src/viewer/mac-splat-solve.ts`), and the app trains
a splat on the Mac's GPU. **Send to server** sends its PLY to the scan it was solved from, as that scan's splat layer, as the
iPhone's does above (`src/viewer/mac-splat-panel.ts`, `tests/unit/node/mac_splat_solve.test.ts`); nothing else of the solve is
sent. On the Mac:

- the frames, their poses and lens, the solver's working copy of them and its log, in the app's cache folder
  (`~/Library/Caches/computer.ci.scan.desktop/splat-solve/`, which Time Machine leaves out). The frames are deleted as soon as
  the solve succeeds, and with everything else of it when it fails or is cancelled;
- the finished splat, there too, until the person discards it, starts another solve, leaves the editor page or quits the app, or
  at the next launch, which empties the folder (a crash or a forced quit can leave it, frames included, until then);
- a copy where the person chooses, when they save it as PLY or SPZ.

A splat is a 3D picture of what the camera saw, so a saved one can show people, screens and papers, as a photograph can.

### WebXR depth points

The [WebXR switch](../pipelines/webxr-depth.md) starts off. Choosing it requests depth for one session. Points retained in the room model follow that model when saved, uploaded or shared. The WebXR sampler produces geometry only and does not attach a depth image to keyframe uploads. The [consent test](../../tests/mock-xr-depth.spec.ts) covers a fresh start. The [sampling tests](../../tests/unit/node/xr_depth_points.test.ts) cover survey-only mode, tracking loss and registration checks.

### Quick capture

**Quick capture** on Home records one detail of a room without a walk ([guide](../pipelines/field-observations.md)). It can hold:

- a photo or a video, taken with the camera or picked from the phone. The phone makes a new JPEG of a photo, at most 1920 px
  and without the original's metadata. **A video, at most 12 MB, is kept and sent as it is**, with its sound and with any
  place and time the camera wrote into it;
- a voice note: at most 45 seconds, recorded with the microphone once the person taps **Voice**, or an audio file they pick;
- a title, a note, a checklist, the names of a Place and a room, and circles and arrows on the photo.

It is kept on the phone (`companion-scan-field-observations`), and nothing of it leaves the phone until the person sends it.
**Send in background** lets the phone go on trying for up to 10 minutes. The Scan server keeps it under the person's account,
in `.field-observations/` in the scans folder. No other account can open it there, but whoever runs the server can read that
folder.

The person can pass on parts of it. A link to one capture shows its title, note and marked photo for an hour; a link to two
photos shows those for an hour; a task gives its text to another account on the server for seven days. A link works for
anyone who has it, and stopping it does not take back what someone already opened or saved. A pin on a floor plan is the
account's own.

**It has no age limit**, on the phone or the server. **Delete from server and device** deletes both copies, with the links,
pins and tasks made from it. **Remove local copy** deletes the phone's alone. Other deletions are in section 5
(`tests/unit/server/field_observation.test.ts`, `tests/unit/server/field_work.test.ts`,
`tests/unit/server/observation_delivery.test.ts`, `tests/mock-quick-capture.spec.ts`).

## 3. Camera frames and consent

A camera frame is a photograph of the inside of a home. It can show people, screens and papers.

- **What the person is told.** The side panel has a "Camera frames" row, always on screen, with a switch and one line: what is
  sent, where it goes, what for and that it can be turned off. A tap on Stream shows the full words before anything is
  sent. The words are in `KEYFRAME_CONSENT_COPY` (`src/capture/keyframe-consent.ts`) and say, in short: camera photos and
  where the phone was go to your Scan server to build 3D models; photos can show people, screens and papers; they go only
  to your Scan server; turning it off stops sending at once; frames already sent stay on your server until deleted.
  **That is not the whole story on a server where the owner has set up PhysAg3D** (section 7): a frame someone picks for a
  `thing-interactive-asset` job also goes to the owner's agent service and GPU host, and a copy stays in a case folder on the
  server until the frame is deleted. **Nor is it where the owner has set up compute workers** (section 7): a walk's photos
  also go to those machines. The words do not say so. Whether they must, and so whether `KEYFRAME_CONSENT_COPY_VERSION`
  goes up and everyone is asked again, is a Decision (section 10).
- **Depth is in the words of a build that sends it.** A build made with `VITE_ENABLE_KEYFRAME_DEPTH=true` also sends each
  frame's depth map: the shape of the room in metres. The words of such a build say that it sends "how far away things are",
  and their version is 2, so everyone who agreed to the words without it is asked again. The builds without it send what they
  did, say what they did (version 1) and ask nobody again (`consentCopy` in `src/capture/keyframe-consent.ts`,
  `tests/unit/node/wp-15b-keyframe-consent.test.ts`). It is sent from an iPhone or iPad and not from Android, whose depth the
  server could not place on the picture (`tests/unit/node/wp-keyframe-depth.test.ts`). Turning it on in a build other people
  use is still a Decision (section 10). Depth is deleted with its frames: every deletion below removes the session folder it
  is in (`tests/unit/server/keyframe_depth.test.ts`). A measured depth map, which no app here sends yet, is not in the words.
- **A walk asks as it starts, once.** On a phone, in a scan on a Scan server this device was never answered for, the question
  above comes up when the camera is running. Not now sends nothing and is not an answer: the device keeps only that it asked
  (`localStorage`, `companion-scan-keyframe-asked`: the version of the words and the server), so later walks do not ask again
  by themselves, and the camera says "No 3D photos" while none are being sent; a tap there asks again. A no given earlier
  is never asked about (`tests/unit/node/wp-15b-keyframe-controller.test.ts`, `tests/mock-keyframe-consent.spec.ts`).
- **The LiDAR depth layer has a switch and words of its own.** It is not a camera frame and not part of the stream above:
  `KEYFRAME_CONSENT_COPY` does not mention it and its version is not raised. On an iPhone or iPad with a LiDAR scanner the start
  screen shows a "LiDAR depth points" switch, **on** until the person turns it off, with the line "Saved in the 3D model, in
  colour." beside it while it is on. When the scan is saved, the Finish sheet says what was kept: "LiDAR depth: 840,000 points,
  saved in the 3D model on your server. Sharing the model shares them." ("on this phone" with no server saved) (`lidarStopLine`,
  `src/ar/lidar-layer.ts`). **These words are a proposal**: the decision is open in section 10. Off, the native plugin is not asked
  for the scanner's depth, no listener is added, nothing is collected, and the GLB has the nodes it has always had
  (`tests/unit/node/lidar_layer_glb.test.ts` and `tests/unit/node/lidar_layer_setting.test.ts` hold that, and
  `tests/unit/node/native_ar_provider.test.ts` that the start options carry no `lidar`). The answer is kept on the device
  (`localStorage`, `companion-scan-lidar-layer`) and is not tied to a Scan server, as the frame consent is: it says what the
  model keeps, and the model goes where the person sends it. Turning it off applies from the next scan, because the scanner's depth
  is chosen when a session starts. The points a scan kept stay in that scan's model until the scan is deleted (section 5): they are
  in no file but the scan's GLB and the copies made of it, and the sidecar holds only their count and settings.
- **The default.** Streaming has always been **off** until a person taps Stream: that is the only start in the scanner
  (`src/main.ts`, the `#stream-btn` handler). Decision D15 made it **on by default for a scan in a Place**, and on
  2026-11-29 the owner extended that to **every scan**, in a Place or not. That is
  built as: on only when this device has agreed, otherwise off. A device that has not agreed, or has withdrawn, starts
  nothing on its own and is not asked until the person taps Stream. The consent words ("While you scan") did not change,
  so their version was not raised: a yes given before now also starts streaming for scans outside a Place.
- **Per device, and per Scan server.** The answer is kept on the device (`localStorage`, `companion-scan-keyframe-consent`)
  with the time, the version of the words it was given for and the Scan server the dialog named. A change to what is sent
  or why raises the version (`KEYFRAME_CONSENT_COPY_VERSION`) and everyone is asked again. A yes is for the server it was
  given to: when the app is pointed at another one (the native app's Scan server setting), the yes stops counting, sending
  stops, the switch reads off and the person is asked again; pointed back, the yes counts again. A withdrawal is never turned
  back into a yes, by a new version or another server. A phone that cannot store the answer asks again on the next visit.
- **No feature depends on it.** Scanning, calibration, export, the editor and every job work the same whether the
  answer is yes, no or never given. The only thing that waits for a yes is sending frames. A test holds this
  (`tests/unit/node/wp-15b-keyframe-controller.test.ts`, the "source shape" tests): nothing but the consent modules and
  the panel row reads the answer. One thing did depend on it by accident and no longer does: the scan's quality verdict
  added "Stream RGB keyframes for reconstruction" to every scan with no frames, which made it read "Review" on a phone that
  had not agreed to send them. The advice is now given only while frames are being sent and none has reached the server
  ("No camera frame has reached your server yet"), and a scan with no frames reads as it would with them
  (`src/capture/quality-monitor.ts`, `tests/unit/node/wp-15b-keyframe-quality.test.ts`). What the answer cannot do is conjure the frames: a reconstruction job (LingBot-Map,
  COLMAP, splat training) on a scan whose frames were never sent has nothing to work from, and says so in the message it
  already gives ("requires RGB keyframe observations"). The same jobs run on the frames of a video or photo set the person
  uploads, which needs no consent because the person chose those files. No feature is paid for, so nothing paid waits on the answer.
- **A walk that starts with no server in reach takes its frames all the same.** With a yes for that server on record they are
  kept on the device under the rule below, and sent, with the request that opens their session, once the server answers. With
  no yes on record none are taken (`tests/unit/node/wp-held-frames.test.ts`, `tests/unit/server/keyframe_routes.test.ts`).
- **Frames that cannot be sent yet are kept until the app is next opened, and no longer.** A frame the server refuses
  until the person signs in (401, 403), gives no answer to (no network, no reply in 20 seconds), or that a gateway in front of
  it answers for while it is down or busy (502, 503, 504, 408, 429, or a 404 that is not the route's own "Session not found"),
  is kept in a database
  of its own (`companion-scan-held-frames`, `src/capture/held-frames.ts`), at most 600 with their depth maps, with the
  finalize of their session. It is sent only by an open page of the app (the scanner or the editor), only to the server it
  was taken for, only under the account its walk was taken for and only while the yes for that server holds: when the page starts, when the network or the person is back,
  when the server takes a frame again, and every minute. When Stop or End scan ends a walk, every frame that has not arrived is kept, the one
  being sent included, and let go of if it arrives after all. **A page that is left, hidden or closed hands every frame
  still waiting in it, the one being sent included, to that store in the turn it is left in**, with the finalize of their session,
  under the run they were taken in, so they follow the rule above (kept for the run of the app, deleted unsent at the next
  launch). The write is begun from `beforeunload`, `pagehide` and `visibilitychange`, each under the same id, and from the
  frame's bytes read when it was queued, because nothing that waits is certain to run in a page that is going. Chromium keeps a
  write begun in `beforeunload` when a page goes by navigation and drops one begun in `pagehide` or `visibilitychange` (the
  test `tests/mock-held-frames.spec.ts`, "waiting when a page is left mid-walk", holds this). **Not verified on a phone**: Safari
  may fire no `beforeunload`, and whether it keeps a write begun in `pagehide` has not been run on an iPhone; and a page the
  system ends with no event at all, as a phone's browser may end a hidden one, loses the few frames still waiting in it. A frame
  the server takes after all is let go of at once (`src/capture/keyframes.ts`, `src/capture/held-frames.ts`). **The offline queue carries no camera frame**, because it sends
  from a worker, which can run after the app has been closed (`public/sw.js`: a frame, and the request that opens a session
  for frames, are never queued, and any an earlier build left there are deleted unsent). The page deletes those itself, when
  it starts and before it tells a worker to send, since an earlier build's worker may still be the one in charge; one that
  such a worker sends in the background before the app is next opened is out of the page's reach. Another answer is not the server being out of reach. A frame
  being streamed that is refused with any other 4xx (such as 400, 409, 413 or 422) is dropped at once, and one met by another
  server error (such as 500) is tried three times and then dropped. A frame already kept is dropped only for 400,
  413, 415, 422, or a session the server no longer has (the route's own 404); any other answer leaves it kept, to be tried on
  the next pass until it is 30 days old.
  The finalize of a session that is sent while that session's frames still wait for a yes (this device has not agreed to the
  server in use) is kept as well, and sent once more after them, because the server counts a session's frames when it is
  finalized. So is a finalize that the server did not take itself, for one of the reasons above or another server error (such
  as 500), whether or not frames of its session wait: without it, deleting a scan would leave the frames taken after the
  walk's last export on the server (section 5).
- **What opening the app means** (`src/shared/app-launch.ts`). The app is open while its scanner, editor, agent setup or VR
  editor is on screen. A page the browser keeps in its back/forward cache after it was left is not on screen: it lets go of
  the app's hold, so that a tab opened meanwhile opens the app, and takes the hold again if the person comes back to it
  there. A page load opens the app when no other of those pages is open and either its tab did not have it open already,
  or the person has come back to it there: an address typed or a bookmark, in a tab that had gone somewhere else. The WebXR
  and headset entry pages (`/webxr.html`, `/scanner.html`, `/quest.html`) only lead on to the scanner, and write down how
  they themselves were come to, so that a typed address or a bookmark for one of them counts like one for the scanner, and
  a link in the app or on another site does not. So a reload (End scan reloads the page), a step between the app's own
  pages, a sign-in that leaves the page and comes back within an hour, a sign-in opened in a new tab and a second tab do not (the tab a sign-in was opened from is not marked as signing in, and neither
  is one whose link was clicked with Ctrl, Cmd, Shift or Alt held, which the browser opens in another tab or window). A native
  app's new process does. So does the Android app's activity when the system rebuilds it with a new web view in the same
  process, as a change of font size does, since the new web view has no mark; the iOS app's web view that the system ended
  and the app reloaded does not, since the page comes back with its mark (the Simulator and the emulator,
  `docs/testing/DEVICE_TESTING.md`, "the native shells"). **A browser with no
  Navigation API (Safari before 26.2)** cannot say that an address typed or a bookmark was a step from another page of the
  app rather than a return to the tab, so there it counts as opening the app, and what is kept of the run it left is
  deleted, unsent. **A browser that restores its tabs after being quit counts as the same run**, and
  the frames with it: a web page cannot tell a restored tab from a reloaded one. So does **a link on another site** that
  opens the app in a tab that had it: it cannot be told from the return from a sign-in page. Each run has a name, and a kept frame carries the name it was kept under, so a device clock that is
  set back changes nothing. When the app is opened, what was kept before is deleted by the first of those pages to start,
  before anything else can fail or return; a page with no line to say so (the editor, agent setup, VR editor) leaves the
  count for the next scanner page to say. The finalize of a session holds no picture: it is kept and sent, closing the
  session with the frames the server has and naming its scan, so that deleting the scan takes them. When the sign-in has already run out as a stream starts, no session can be
  opened and no frame is taken: the row says to sign in
  (`tests/unit/node/wp-held-frames.test.ts`, `wp-held-frames-mount.test.ts`, `wp-app-launch.test.ts`,
  `tests/mock-held-frames.spec.ts`).
- **Kept frames belong to an account.** The page asks the server who is signed in before it sends any. While somebody else is
  signed in, a frame stays on the phone, unsent and not counted on screen, and goes when the account that took it is signed in
  again. One with no account to its name, because the server gave no answer as the walk began or an earlier build kept it, goes
  only where the server has no accounts, or already has the walk as the signed-in account's own. Any other such frame is never
  sent, and the status line says that it might not be. Behind a Hub whose Scan server names no account, a new sign-in counts as
  somebody else, the same person's too: frames from before it are not sent, and the status line says the same of them. All of them are deleted, unsent, when the app is next opened, as above
  (`src/capture/held-frames.ts`, `tests/unit/node/held_frames_account.test.ts`). An answer that may be about one walk
  alone (403, 500 or 503) holds up the kept frames of that walk and no others (`tests/unit/node/wp-held-frames.test.ts`).
- **Photos kept for a later try, kind by kind.** The owner's decision is that no photo captured before the app is opened is
  kept to be sent later, so each kind that a refusal can hold is decided on its own, and none is held by deleting a scan or
  work that may be the only copy:
  - *The small photo of each object in a scan upload* (`crop:<objectId>` parts): **held for a later try only within the run of
    the app that took them.** A scan that has to wait (no network, or the server wants a sign-in) is kept on the phone, and a
    page of that run sends it with these photos. Once the app has been opened again they are deleted from what waits, and the
    scan is sent without them. The scan, its labels, positions and room are untouched, and the server takes a scan without them
    (`src/capture/scan-outbox.ts`, `src/capture/scan-outbox-page.ts`; `tests/unit/node/scan_outbox.test.ts`,
    `tests/unit/node/scan_outbox_page.test.ts`). A scan in the offline queue, where builds before that kept them, holds none
    at all: the photos are taken out as it is stored, by the page's queue and by the worker's, and out of what an earlier build
    stored whole, as the app is opened and before anything is sent (`src/shared/queued-pictures.ts`, `public/sw.js`;
    `tests/unit/node/queued_pictures.test.ts`, `tests/unit/node/sw_offline_queue.test.ts`). **Not done:** a photo inside the GLB's own data, which builds older than the
    separate photo parts wrote, is not taken out of a scan such a build stored.
  - *A Place's two reference photos* (and a check point's): **kept on the phone, held for a later try only within the run of the
    app that took them.** A photo the server cannot take (no network, or it wants a sign-in) stays in its waiting row and in
    the phone's own store, and is sent when the network or the person is back, by a page of that run. Once the app has been
    opened again it is **not sent**: the picture stays on the phone, maybe its only copy, until the Place is deleted there. The
    worker and the page's queue queue none, and delete any an earlier build queued, unsent (`src/project/frame-sync.ts`,
    `public/sw.js`; `tests/unit/node/wp-08c-frame-sync.test.ts`). A photo stored by a build that did not stamp its run counts
    as from an earlier one.
  - *A video or photos the person chooses to upload, and a person clip*: **not held.** They go straight from memory and are
    not queued, as before: they are large, a count-bounded queue cannot carry them, and a recorded clip is a camera picture
    taken in the app. When the server refuses or cannot be reached the person is told, and chooses the files or records again.
  - *Camera frames*: as above.
  - *Pictures that are only saved on the phone*: the captures and each detection's photo in the phone's own database
    (`ci-xr-scan`), and Tripod Scan photos not yet sent (a tripod set goes only when the person taps Send). The app sends none
    of them later, and this change does not delete any.
- **Withdrawing.** Turning the switch off, from this phone or from another tab on it, stops sending at once: nothing waiting
  in the streamer is sent, the upload in flight is cancelled (`KeyframeStreamer.abandon`, and in the editor the upload of a
  kept frame), and the frames kept to send later are deleted, as are any an earlier build left in the offline queue
  (`dropQueuedKeyframes` in `public/sw.js`). The row says how many were deleted unsent. Frames kept for another account on the
  server in use than the one signed in are not deleted by it, nor by "Delete frames this phone sent" below: they stay unsent, and are deleted when the
  app is next opened. Where nobody is known to be signed in, all are deleted. A finalize, which holds no picture, is still sent.
  The recommended and implemented choice for what is already on the server: **it stays until deleted, and the person can
  delete it with one more tap.** The same row then offers "Delete frames this phone sent", which asks to confirm and
  names each session this phone remembers sending to the server in use (kept on the phone,
  `companion-scan-keyframe-sessions`, with the server each was sent to) to `DELETE /sessions/:id`. A server from before phones
  could name a walk files one that began offline under an id of its own: the phone keeps that id too, and asks for both. Deleting is
  never a side effect of turning the switch off: the frames a scan was built from are that scan's data, and a person
  who only wants sending to stop should not lose the model of a room they still want. "Delete frames this phone sent"
  also deletes the frames still waiting on this phone, unsent, and the question and the answer say how many. When the scans
  made from those walks are to go too, the ones still waiting on this phone go first, unsent, and the answer says how many. The
  server refuses a scan of such a walk that reaches it later, from any device, and frames of one that began offline do not open
  it there again (section 5; `tests/unit/node/scan_outbox.test.ts`, `tests/unit/node/wp-15b-keyframe-controller.test.ts`).
  Settings' **Delete photos this phone sent** does the same, always with the scans (`tests/unit/node/wp-held-frames-mount.test.ts`).
  A stream that is running is stopped
  first, because the session being sent is one of those deleted, and the confirm says so. A session the server answers
  202 for (a job was still reading its frames: section 5) is not called deleted: it stays on the list, the row says it is
  hidden and will be deleted when the job ends, and the next press asks again (`tests/unit/node/wp-15b-keyframe-consent.test.ts`).
  A session the server no longer has counts as deleted only on the route's own reply: a server from before the route answers
  every `DELETE` with a plain 404, and those sessions are reported as not deleted and stay on the list. A server that deletes
  the frames but cannot delete the scans with them (from before `?withScans`) is said to have kept the scans (same test).
  A server that asks for an editor of each scan's Place (strict world auth) deletes the frames and keeps a scan this
  phone may not delete: the session leaves the list, since asking again changes nothing, and the row says how many
  saved scans are still on the server and that deleting them needs an editor of their Place (same test).
  **That list is the phone's own and is not complete, and the words say so** (the confirm says "this phone remembers
  sending", and the row says what the list leaves out): it keeps the newest 500 sessions and counts the older ones it let
  go of; builds before this one did not keep it; a phone whose storage was cleared has none; and a session sent to another
  Scan server is not asked about here (that server would answer "not found", which would read as deleted). What the list
  cannot name goes with its scan, with the retention setting, or through the server.
- **Other clients of the same routes.** The gimbal grid capture and the ingest scripts (`scripts/ingest-*.mjs`) post to the same
  session routes from the owner's own hardware. They are not the phone app and are not asked: the consent here is the phone
  app's, for what a phone sends from a pocket or a hand.
- **What the person sees while it runs.** The camera shows the Sending pill, whose sheet says "Sending photos to
  <server> to build the room in 3D. 12 sent." with Stop sending (`src/ui/fp/walk-copy.ts`). The row says
  "Sending frames. 12 sent", adding how many were skipped because uploads lagged and how many failed. When frames are
  waiting the row says how many, and that they are deleted, unsent, the next time the app is opened; the card a save leaves
  on Home says the same of closing the app. When the server asks
  for a sign-in the row, the status line and a banner on the start screen and in the editor say so. When the device holds
  600 the status line says that no more are kept until some are sent.

**Native Scan for Quest.** The headset asks for camera access to read a sign-in QR locally or capture a room.
Agreeing to sign in does not start a scan. Connected capture requires consent for the selected server and account.
It sends passthrough JPEGs and associated poses, camera calibration and timestamps. The bundled NanoDet model
runs on the headset. When available, a saved frame includes suggested object labels, confidence scores and boxes
in photo coordinates. The detector excludes the person category, but faces, screens and papers may still appear
in the photos. People with access to the saved session can review [photo tags](../targets/meta-quest.md#review-photo-tags)
in the editor and choose to display the matching photos. Optional local recording keeps a separate copy on the headset.

In **Server** mode, pinching a detected object during a walk can also send a picture of that object and what is around it to the same
server, which asks its vision model to name it. The app asks first, separately from the scan's consent, and the question says
that the model may be on another computer
([consent tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/ScanConsentTest.kt)). Turning
**Identify pinched objects** off in Settings, or choosing **Withdraw**, forgets every such yes, so the app asks again. After **Allow** it looks for a clear
picture for up to 12 seconds, as the wearer may still be at the menu; a later pinch gets 5. It sends nothing when its
checks see a person there, though they can miss one. When the server answered but the object was not named, the card says
the server got the picture. With no answer it does not say, and the picture may still have arrived. The answer stays on the
headset and is dropped when the walk ends
([flow tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/identify/IdentifyFlowTest.kt),
[request tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/upload/ObjectDescriberTest.kt),
[state tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/identify/PinchIdentifyTest.kt)).

[**Scene → Load room**](../targets/meta-quest.md#use-scene-on-quest) asks Quest separately for access to
the room map (`com.oculus.permission.USE_SCENE`). You can decline and still scan. The app uses mapped planes
for outlines and selection. Before each connected scan, **Start + room** authorizes sending the reviewed
structural outlines and any sync point and heading you set to the displayed server when you stop or the
app pauses. Anyone with access to that scan can see the layout, including doors and windows. The server
keeps these surfaces with the scan and can draw a floor plan. **Start + room + 3D mesh**, when available,
also shares a mesh that can reveal belongings. **Photos only** omits the map, mesh and sync point while
still sending the photos and associated data described above. **Back** cancels before the scan starts.
No choice sends furniture anchors, headset identifiers or the local review history.
See the [room consent tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/RoomCaptureTest.kt)
and [upload and deletion tests](../../tests/unit/server/keyframe_routes.test.ts).

The headset keeps up to 20 recent detection samples in memory for review after you stop. Starting another scan
clears the history. Signing out or withdrawing also clears the planes loaded in the app. **Freeze** pauses the
panel view only. Camera capture and keyframe uploads continue until you stop the scan.

**Scene → Ask** answers fixed questions about the current selection locally. All question buttons work without
microphone permission. On headsets with [Android on-device speech recognition](https://developer.android.com/reference/android/speech/SpeechRecognizer#createOnDeviceSpeechRecognizer(android.content.Context)),
**Enable mic** requests microphone access while idle. **Voice** starts a single listening attempt. It
ends on a result, error, cancellation, leaving the panel, pausing or a ten-second timeout. Scan never
records audio files, saves transcripts or transmits questions in this local selection mode. There is no network recognition fallback.

The wrist panel’s **Ask Companion** and the green orb in the scanner and editor offer a separate
[connected conversation](SCENE_COMPANION.md). **Send** can transmit your typed or dictated question,
recent turns and a limited summary of the selected scene to the Scan server and its configured Hub pool.
The summary includes category counts and can include tracking, coverage and measurements. This request
excludes audio, images and exact coordinates. Keep private details out of the question itself.
On supported Android devices the optional microphone uses on-device speech recognition to fill a draft.
You can cancel it or continue without microphone access. The editor’s local highlight and rename commands
stay out of the conversation sent to the Hub. Confirmed edits and undo update the saved Place on the Scan server.

In the web scanner, “What changed?” compares counts locally. After a connected answer, an explicit [previous-view comparison](SCENE_COMPANION.md#compare-live-counts) can also send one prior category summary to Scan. It includes counts, uncertainty and a partial-list flag. The scanner discards the prior summary on a tracking gap or when you close the panel. A request to leave tags out of the answer still sends the current summary to Scan. [Client checks](../../tests/mock-rescan-guide.spec.ts) · [Server checks](../../tests/unit/server/scene_agent_routes.test.ts)

The optional [practice exercise](AGENT_MCP.md#rehearse-an-inventory-handoff) returns evidence to an existing external reader. Scan stores no practice attempt. Check the receiving client's retention settings before sharing a brief or entering a learner's answer. [Tool tests](../../tests/unit/server/agent_mcp_server.test.ts)

**Save map** is a separate export. If you confirm and select a destination in the system file picker,
the file describes your mapped surfaces and their outlines in metres. It omits the camera images,
tracking identifiers and scan path. Keep the destination private and delete exported copies separately.
See [the Quest guide and linked tests](../targets/meta-quest.md#use-scene-on-quest).

**Withdraw** stops sending and requests removal of the current or latest session
and scans made from it (`DELETE /sessions/:id?withScans=1`). Unconfirmed requests stay on the headset for retry.
A server with strict world auth keeps each scan the headset may not delete (with its frames when the capture was
registered as that scan) and deletes the rest (section 5). The headset reports that withdrawal as refused by the server
and does not ask again.
Local maps stay on the headset until the person deletes them (section 2).
Check **Details** for pending requests and ask the operator about earlier sessions, exports and older server versions.
See `meta/app/src/main/java/com/companionintelligence/scan/quest/`, particularly `auth/WebPairing.kt`,
`upload/ScanServerClient.kt` and `upload/Withdrawals.kt`. The WebXR scanner in the browser has separate controls.

## 4. Retention

The setting is the server's `KEYFRAME_RETENTION_DAYS` (`.env.example`, `server/keyframe_retention.ts`).

- **Unset, `off` or `keep` means no automatic expiry.** Sessions can remain until someone deletes the session or its
  associated scan. The server treats `0` as invalid and keeps everything, with a warning. The optional purge below
  applies to eligible sessions. It provides no general retention deadline for scans, logs, backups or exported copies.
- **A number of days turns on a purge** of capture sessions whose last activity (the session's `startedAt` and
  `finalizedAt`, and the modification times of `session.json` and `keyframes.jsonl`) is older than that. A session
  being streamed to, or streamed or finalized this period, is not old. Work a job did on the session later does not
  count, and a purge removes what a job wrote in the folder with the frames. A value that is not a whole number of days
  from 1 to 36500 is ignored with a warning: a typo deletes nothing.
- **It is a WorldJob** (`keyframe-purge`, ADR 0003), queued at boot and once a day, run one at a time with every other job so it
  never removes a session a reconstruction job is reading. It is queued in the default world only. **A request is a dry run
  unless it says `dryRun: false`** (the boolean): a payload that is missing, empty or spells the flag another way (`"true"`, `1`,
  `"yes"`) reports and removes nothing. A real pass takes its period from the server's environment alone. A dry run may name
  `days` to show what a period would remove **before the setting is turned on**, so the first purge need not be the first look:

  ```bash
  curl -X POST "$SCAN_SERVER/worlds/default/jobs" -H 'Content-Type: application/json' \
    -d '{"type":"keyframe-purge","payload":{"dryRun":true,"days":30}}'
  curl "$SCAN_SERVER/worlds/default/jobs"   # the job's `result` is the report, and says if the setting is off
  ```
- **What it never removes.** A session that is a scan's own source (a video, photo set, tripod sweep or person clip a
  person uploaded; their records say `source` or `captureKind`): that is the scan, and deleting the scan deletes it.
  A Quick capture, which stays until someone deletes it (section 5).
  Anything that is not a real session folder directly under the sessions folder. Anything at all when the sessions folder
  is not inside `SCANS_DIR`.
- **A headset's walk is not an upload.** Scan for Quest finishes a walk by registering it as a scan, and its frames were
  streamed here like any other capture's, so the period takes them. The scan stays listed, with the model if one was
  built from the frames; without one it is an empty entry, which deleting the scan removes.
- **Side effect.** A purge removes the whole session folder, including what a job wrote there (poses, a LingBot-Map or
  COLMAP point cloud, the refined poses and cloud of `pose-refine`, the reference model the photo method of `place-register` keeps in `sfm-reference/`). A job that needs the frames afterwards fails with the message it already gives for a session with
  no frames ("requires RGB keyframe observations"). Files a job wrote beside the scan (`<scan>.lingbot.glb`, a splat) are
  not in the session folder and stay until the scan is deleted. A copy of a frame is different: a PhysAg3D case folder that
  copied one of the session's frames (section 7) is removed, whole, before the session is, and a session whose frames a
  `thing-interactive-asset` run is using is kept, with its copy, for the next pass. The asset made from it stays, as a splat does.
- **Visual maps keep the retention of their frames** (ADR 0018 decision 10). A Place's visual map (its feature files, retrieval
  index and sparse model, kept in the Place's own folder, `<PROJECT_MEDIA_DIR>/<projectId>/vps-maps/<revisionId>/`) is made
  from camera frames, so a purge that removes a session first removes every map built from it, wherever it is: its record on
  the Place, its files and partial download, its queued jobs and its copy on the VPS worker (`server/vps/vps_map_deletion.ts`,
  `tests/unit/server/vps_map_deletion.test.ts`). A session a map job is working on is kept for the next pass, with its maps.
  With the setting off, a map stays until it, its session or its Place is deleted.
- **It logs counts and nothing else**, for example "Retention 90 days: deleted 12 of 340 capture sessions (1.4 GB). Kept 8
  newer or undated and 3 that are a scan's own source. 0 could not be deleted." No session, scan, path or place is named.

## 5. Deletion

| Action | What it removes | Code |
|---|---|---|
| `DELETE /scans/:filename` | The GLB and its sidecar; the optimizer's files; **LingBot-Map's point cloud** (`.lingbot.glb`); **every file a splat job made from the scan** (`.splat.ply`, `.sog`, `.compressed.ply`, their manifests, `.interactions.json`) and a person scan's `.4d/` folder; **its layers** (`.lidar.glb`, `.splat.glb`, a job's or the one a device sent, the `.layers.json` that lists them and the depth-reconstruct manifest; `tests/unit/server/server_core_device_splat.test.ts`); **the floor plan drawn from it** (`.floor-plan.json`, `.floor-plan.svg`, `.floor-plan.dxf` and their manifest; `tests/unit/server/floor_plan_server.test.ts`); **its detections' photo crops** (`<scan>.crops/`; `tests/unit/server/scan_crops.test.ts`); **the RoomPlan room sent with it** (`.roomplan.json`; `tests/unit/server/room_plan.test.ts`); **its interactive assets' folder** (`<scan>.interactive/`: the GLBs and delivery reports, and the PhysAg3D case folders, each with a copy of the frame it was made from); **the folders SenseNova wrote for the scan's finished jobs** (`.sensenova/<jobId>/`); **the camera-frame sessions only that scan names**, each after the PhysAg3D case folders that copied one of its frames, under `PHYSAG3D_RUNS_DIR` too, and after **every visual map built from its frames** (as `DELETE /projects/:id/vps-maps/:revisionId` deletes one, below; a session a map job is working on is kept, and the answer is a 500 that keeps the scan); **every world export that holds a copy of it** (`<world>.world.glb`, built again on request), found by what the export holds and not only by which worlds list the scan now, so the export of a world the scan was moved out of goes too, and so does an export that cannot be read as an export, because it cannot be shown not to hold the scan (it goes with a scan that was found: its files or camera frames, a world that lists it, or an export that names it, and the answer's `worldExports` counts every export removed; a request for a scan that is not there is a 404 and removes nothing, whatever exports are in the folder); and the scan from every world: its row, its jobs, its comments and its patches, the placement a move kept in the world it left among them. A session another scan still names is kept, and the answer says which scan holds it. So is the scan, with a 500, while another scan's sidecar cannot be read and one of its sessions is still there, as that scan may be of the same walk; once its sessions are gone, nothing holds it back (`tests/unit/server/keyframe_deletion.test.ts`). **Never refused because a job is running on the scan** (C-01): jobs still waiting for it are cancelled, and a job running on it is asked to stop and waited for a few seconds (`DELETE_STOP_WAIT_MS`, default 5 s). When it has not ended by then, the answer is a **202** (`pending: true`, naming the job): from that moment nothing of the scan, its frames included, is listed or served (the scan list, the map's scan and Place locations, the worlds and their scan counts, a take's sessions, the agent's reads, the assist reads) and no job starts on it, the world exports that hold a copy of it are removed before that answer, a world's export is not served while a scan it lists is being deleted, and the deletion is finished by a `scan-delete` job as soon as the job has ended, or first thing after a restart. Asked again, the delete answers 202 until then and 404 once all of it is gone (`tests/unit/server/keyframe_routes.test.ts`, `tests/unit/server/scan_deletion.test.ts`; the agent's reads: `tests/unit/server/agent_mcp_place_source.test.ts`; the assist reads: `tests/unit/server/assist_route.test.ts`; the export route and the export job: `tests/unit/server/scan_deletion_wiring.test.ts`). A scan whose files are already gone but that a world still lists is taken out of the world, while the scans folder holds some other scan or has held one: a deletion that stopped after the files is finished when asked again, also after a restart. When neither its GLB nor its sidecar is found and the scans folder cannot tell that they are gone (it is not there, is not the folder the server started with, or was new or unreadable at start), or holds no scan and never has while a world still lists this one as a scan with a file of its own (a container started on another, empty volume; a walk with only its camera frames has no file), the answer is a **503** and nothing is touched (`tests/unit/server/session_gone.test.ts`, `tests/unit/server/scans_folder_stale.test.ts`) | `server/scan_deletion.ts`, `server/scan_job_guard.ts`, `server/scan_world_side.ts`, `server/session_deletion.ts`, `server/vps/vps_map_deletion.ts` |
| `DELETE /sessions/:id` | One session's frames, poses and job output, and, first, **every PhysAg3D case folder that holds a copy of one of its frames**, wherever it is (beside a scan or under `PHYSAG3D_RUNS_DIR`), and **every visual map built from its frames**, in any Place (as `DELETE /projects/:id/vps-maps/:revisionId` deletes one); the asset made from it stays until its scan is deleted. Refused (409) for the session an upload is made from, and for a capture `finalize` registered as a scan (`registerScan`, as a headset's is): `DELETE /scans/:filename` removes that scan and its frames. A job reading its frames (a job on a scan made from the session) is asked to stop as for a scan, and when it has not ended in time the answer is a **202** (`pending: true`): the frames are not listed or served and no more are taken from then on (the capture review and the assist reads describe a scan made from the session without reading the session, as once it is gone: `tests/unit/server/capture_review_route.test.ts`, `tests/unit/server/assist_route.test.ts`), a `session-delete` job deletes them as soon as the job has ended (first thing after a restart), and asking again answers 202 until then and 404 after (`tests/unit/server/keyframe_deletion.test.ts`, `tests/unit/server/keyframe_routes.test.ts`). With `?withScans=1`, which the Scan app's withdrawal sends, every scan made from the session (one whose sidecar names it, and the one its record names) is deleted too, each as `DELETE /scans/:filename` deletes it, so a scan whose upload reply never reached the phone goes as well. Each of those scans first asks what that route asks, an editor of the scan's world. A scan the caller may not delete is kept while the frames are still deleted, as without `?withScans=1`. The answer is then a 422 that lists the kept scans (`kept`, each with that route's 401 or 403) and says whether the frames were deleted, were already gone or, for a headset's capture registered as the kept scan, are kept with it (`frames`). The Scan app drops such a session from its list and says which scans are still on the server; the Quest app reports the withdrawal as refused (`tests/unit/server/place_write_roles.test.ts`, `tests/unit/server/keyframe_deletion.test.ts`, `tests/unit/node/wp-15b-keyframe-consent.test.ts`). Otherwise the answer is 202 while any of it waits for a job or a scan made from the session is still arriving or being stored, 200 when something was deleted and 404 when nothing was there (`tests/unit/server/keyframe_deletion.test.ts`, `tests/unit/server/keyframe_routes.test.ts`). **From then on the server takes no scan of that walk**: one that was arriving is not kept, and one that waited on a phone or in a queue is refused with a 410 whenever it comes, after a restart too. Nor do frames of it that waited on a phone open it again: `POST /sessions` answers 404 for its name, and the phone deletes them. For this it keeps a digest of the account's and the session's ids, of the newest 20,000 walks deleted this way, in `.withdrawn-sessions` in the scans folder (`server/withdrawn_sessions.ts`, `tests/unit/server/withdrawn_sessions.test.ts`). It is a **503** while what was made from the session cannot be known (its record cannot be read, the scans folder is not there, or the sidecar of a scan that may have been made from it cannot be read; a sidecar that is damaged, so read and not JSON, does not count, and is logged), and so is an answer for frames that are not found by a server that cannot tell that they are gone (`tests/unit/server/session_gone.test.ts`). A registered capture is not refused there: its scan is deleted and takes the frames with it, and while a job works on the scan both wait, hidden (`tests/unit/server/keyframe_deletion.test.ts`, `tests/unit/server/keyframe_routes.test.ts`). A `finalize` and a delete of the same session take turns, so a withdrawal sent while a capture is being registered takes the scan too (`tests/unit/server/keyframe_routes.test.ts`). When the session's record is already gone (an earlier delete failed, or was cut short, after the frames), `<sessionId>.glb` is deleted by name, so asking again finishes the scan instead of answering 404 over what is left (`tests/unit/server/keyframe_deletion.test.ts`, `tests/unit/server/keyframe_routes.test.ts`). Kept, with a 500 that says to try again, while a `thing-interactive-asset` run is using its frames or a job is working on a map built from them (that map is revoked by then, and answers no query), and while the Places registry cannot be read, since nothing can then say that no map was made from the session: a phone keeps such a session on its list and asks again, where it drops one it got a 409 for. 404 once it is gone, and a copy a first deletion could not remove goes then | `server/session_deletion.ts`, `server/physag3d/asset_files.ts`, `server/vps/vps_map_deletion.ts` |
| `DELETE /api/scan/observations/:id` | One Quick capture (section 2) with its links, its pins on floor plans and its tasks. Quick capture's **Delete from server and device** sends it and deletes the phone's copy too. For the account that made it only. The account's id and the capture's stay, so that a late retry cannot bring it back (`tests/unit/server/field_observation.test.ts`) | `server/observations/routes.ts`, `server/observations/store.ts` |
| `DELETE /scans?confirm=delete-all` | **Every account's Quick captures**, as the row above deletes one, those of an account that may no longer sign in included (`tests/unit/server/field_observation.test.ts`). Every scan, the files the splat and person jobs made from them, `.sensenova/`, every `<scan>.interactive/` folder, every `<scan>.crops/` folder (`tests/unit/server/scan_crops.test.ts`), every world export, every session with the PhysAg3D case folders that copied its frames and the visual maps built from it, a scan upload that was cut short, and what an interrupted video or photo upload or write left (below); and from every world its scan rows and its scan jobs, and, for a world that held scans, every patch that is not about the whole world (a Thing's relabel is one), its comments and the origin inferred from the scans' locations. A world that holds no scan row, because every scan was moved out of it, is cleaned of what names a scan as well (the placements a move kept, the notes a move handed over, the comments on a scan) and keeps the rest. Refused (409) while a job runs on any scan. Refused (401 or 403) with nothing deleted to a caller that is not an editor of the world of every stored scan, as `DELETE /scans/:filename` refuses one. With no scan stored it is refused to a caller that is neither a signed-in account nor, on an open install, a request with no token, since no world's token vouches for the camera frames it still deletes (`tests/unit/server/place_write_roles.test.ts`). A scan or an upload still arriving keeps its file. Places and their reference photos stay. What a killed run of the photo method left in a Place's `register-work/` (COLMAP's database and model) is removed too, and a leftover that cannot be removed is an error (500) that keeps the scans and the worlds as they were. A **503**, with nothing deleted, when the scans or sessions folder is not there or is not the folder the server started with, or when the scans folder, or a sessions folder set apart from it (`SESSIONS_DIR`), was new or unreadable at start, or when no scan is stored, in a scans folder that has never held one, while a world still lists one with a file of its own (`tests/unit/server/session_gone.test.ts`, `tests/unit/server/scans_folder_stale.test.ts`) | `server/scan_deletion.ts`, `server/main.ts`, `server/register/sfm_workspace.ts`, `server/session_id.ts` |
| `DELETE /projects/:id` | The Place's **reference photos**, **its world** (`worlds/project-<id>.json`: its name, latitude, longitude and street address, its Things and their observations, comments and share tokens) with the **export** built from it, and then its registry entry, in that order, so a failure (500, a fixed message) leaves a Place that can be deleted again. The notes of the scans its world still lists are handed to the Place those scans are filed under first, and the delete is refused (409, a fixed message, the Place and its world kept) while they cannot be. A world file that cannot be read (not a file that is not JSON: one that cannot be opened) stops the delete with the same 500, since it may be this Place's. The save that takes the entry out does not keep the registry it replaces as `projects.json.bak`, which still holds the Place's name, address and location: the backup is made the registry as saved, before the registry is replaced, so it holds no Place the registry does not (a failure there is the same 500, with the Place still listed). A registry that cannot be read is the exception: the backup is left as it was (see `projects.json.bak`, below). A request for that world's address afterwards builds a new world, as it does for any name; it holds none of what the Place's world held (its name, address, Things, comments or share tokens), and lists the stored scans a world for any name lists, which carry their own locations as they do in any world (see "What deletion does not do", below). Refused (409) while the Place holds any scan, an upload scan included (they have no GLB, so they were not counted before). **A Place that is not in the registry** (a merge took it out) is still answered: a world of it that is left, with its export, and its reference photos, are removed (200, `worldsRemoved`), after the notes of the scans that world still lists have been handed to the Place those scans are filed under; refused (409, a fixed message, the world kept as it is) while they cannot be, and 404 when nothing of the Place is left. Only a world that says it is that Place's is touched, and none is while the registry cannot be read (an unreadable registry reads every Place as gone: the answer is the 500 and nothing is removed). The Place's folder goes whole, so what a killed run of the photo method left in it (`register-work/`: COLMAP's database and model, no photograph) goes too, and so do **its visual maps' files** (`vps-maps/`). Before its world goes, each of its maps' queued jobs is taken out and its copy on the VPS worker removed, and its records go with its entry; the delete is refused (409, naming the jobs, the Place and its maps kept) while a job is working on one of them | `server/main.ts`, `server/place_deletion.ts`, `server/wp-a-projects.ts`, `server/vps/vps_map_deletion.ts` |
| `POST /projects/:id/merge` | The merged-away Place's **reference photos**, first; its registry entry (the registry's backup is made the registry as saved, as above); and, after the scans have been filed under the target and their notes handed to its world (ADR 0011), the merged-away Place's **world and its export**. The answer says `sourceWorldRemoved`: `false` when the world was kept, because a scan is still listed in it (its hand-over is waiting for the other world, or it is an upload with no GLB yet, which a merge never moves), because a job is queued or running in it, because a scan's record still names the Place, or because the registry cannot be read. Asking for the same merge again removes it once nothing is in the way; `DELETE /projects/<the merged-away id>` removes it unless a scan's record still names the Place or the notes of a scan with a file are waiting to be handed over (409 in both). A world that cannot be removed is a 500 with a fixed message, the Places stay merged, and the same request finishes it. So is a scan whose record could not be read or written, which still names the merged-away Place until then: a repeat answers the same 500 for as long as that lasts. A Place with a scan whose record cannot be read when the merge is asked for is not merged (503, nothing is changed): that scan could not be filed, and no list would show it. The placements a person set by hand over a scan against the merged-away world's origin (ADR 0011 keeps them in that world, and the answer says `handOver.placementsKept` while the world stays) go with the world: the answer does not report them as kept, and counts them as `placementsRemoved`, from the world's own file as it is removed, so a repeat of the merge counts them too. The merged-away Place's folder goes whole, and with it what a killed run of the photo method left there (`register-work/`) and its visual maps' files. Its maps do not move to the target: before its folder goes, their queued jobs are taken out and their copies on the VPS worker removed, and their records go with its entry; a job working on one of them refuses the merge (409, naming the jobs), and a worker that cannot be reached is a 500 that merges nothing | `server/main.ts`, `server/place_deletion.ts`, `server/vps/vps_map_deletion.ts` |
| `DELETE /projects/:id/vps-maps/:revisionId` | One visual map of a Place, wherever it lives, in this order: it is **revoked** first, so it answers no query from then on; its queued jobs are taken out of the Place's world; **its copy on the VPS worker** is unloaded and removed; **its files and derived features** (`<PROJECT_MEDIA_DIR>/<projectId>/vps-maps/<revisionId>/`) and a partial download beside them (`vps-maps/.<revisionId>.partial/`) are removed; and its **record** on the Place goes last. Refused (409, naming the job, the map kept revoked) while a job is working on it. A worker or a folder that cannot be removed is a 500 that keeps the record, revoked, and the same request finishes the deletion. Needs the Place's **owner token** on every install, an open one included: with `PUT /projects/:id/vps-maps/:revisionId/status`, which revokes a map without deleting it, these are the only `/projects` routes that ask for an owner token (README, Strict world authorisation). Of the deletions above, `DELETE /scans/:filename`, `DELETE /scans?confirm=delete-all` (for every stored scan), `DELETE /projects/:id`, `POST /projects/:id/merge` (of both Places) and `DELETE /sessions/:id?withScans=1` (for each scan it takes) ask for an editor of the world they change, on every install (`tests/unit/server/place_write_roles.test.ts`). The others ask for no token, as retention requires | `server/vps/vps_map_deletion.ts`, `server/vps/vps_map_routes.ts`, `tests/unit/server/vps_map_deletion.test.ts` |

How a scan finds its sessions: its own sidecar names one; every session finalized against it names it; and every session that
**follows** it names it. One scan can have several sessions, because the scanner closes a session and opens another after each
export (audit W4-4), so the session open when a walk ends holds the frames taken after the last export and never had a scan of
its own. The streamer finalizes it with `followsGlbFilename`, the scan the stream last exported, in a field of its own (`glbFilename`
keeps its one meaning, the scan made from the session), so deleting that scan takes the trailing frames of the walk with it. A scan that is
still being uploaded (its sidecar is in place, its `.part` is not yet renamed) counts as a user of its sessions for up to an hour,
so deleting another scan that shares one does not take the frames of a scan a moment from being published. While the sidecar of
another scan is there and cannot be read, a scan with frames is not deleted (500, nothing is removed): the other may be of the
same walk. One that can be read and is damaged names no session. The sessions and everything
made from the scan go **before** the scan's own GLB and sidecar (which go last, and only when nothing else failed), and inside a session
`session.json` goes with the folder, after the frames, so a deletion that stops half way leaves a scan that can be deleted again and a
session that can still be found; a file a job writes while the session is being
removed is taken with the folder. Frames of these sessions that still wait on a phone of the same account are not taken any more:
the server answers that the session is gone, and the phone deletes them, unsent. Deleting a copy saved in the middle of a walk
does not do that: the finished scan may still be on the phone, and its frames are still taken. For that it keeps a digest of the account and
the session's id (`.withdrawn-sessions` in the scans folder, `tests/unit/server/offline_walk_sessions.test.ts`). A failure is reported (500, with counts, no path) and the scan is kept: a file that cannot be
removed is never answered with a 200. A world file that cannot be read or written is a failure too: the answer is a 500 with a fixed message (the scan's
own files are gone by then, and a second try takes it out of the world). Deleting twice is a success. A job running on a scan would write its outputs after the delete,
which is why the delete asks it to stop and runs only once it has ended (a 202 when that takes longer than the short wait,
above), and why the pump does not start a job for a scan being deleted. All the routes sit behind the
same Companion session guard as the scan routes: once sign-in is on, or `SCAN_REQUIRE_AUTH=1`, none answers without a session.

**With sign-in on, a scan or a walk that records the account that made it is that account's to delete.** `DELETE /scans/:filename`
and `DELETE /sessions/:id` answer any other account 403, the server's owner too, as adding frames to the walk or finalizing it
does. With `?withScans=1` the walk's owner deletes the walk and their own scans made from it. A scan another account made that
names the walk stays. The 422 response lists it in `kept` with status 403 and reason `scan-owner`. A scan or a walk that records no account (made before accounts were
recorded, or with sign-in off) is every allowlisted account's. `DELETE /scans?confirm=delete-all` takes every account's scans and Quick captures,
so only the server's owner may send it: the first account on `PORTAL_OIDC_ALLOWED_EMAILS`. With sign-in off no account is asked
for. Place editor checks still apply (`tests/unit/server/place_write_roles.test.ts`, `tests/unit/server/walk_owner_deletes.test.ts`).

If the server cannot read the ownership record, deletion and device splat uploads return 503. Try again when
storage is available. A malformed owner field cannot grant access. A valid legacy record with no owner field still
uses the server's normal access rules (`tests/unit/server/walk_owner_deletes.test.ts`,
`tests/unit/server/server_core_device_splat.test.ts`).

A scan whose `.json` is damaged for good stays that way: with sign-in on the app cannot delete or move it, and no server
deletes its Place (409) or merges that Place into another (503). Whoever runs the server ends it, by putting the `.json` back or by
removing the scan's files from the scans folder. With sign-in off the scan can be deleted like any other
(`tests/unit/server/scan_record_unread.test.ts`).

**A scan names only a walk of its own account.** With sign-in on, `POST /upload-scan` whose metadata names another account's
walk (`sessionId`) is refused with 403. Nothing is stored. So is `POST /upload-summary` that names one: a summary goes with the
walk it names. A finalize that names another account's scan as the walk's
(`glbFilename`, `followsGlbFilename`) finalizes the walk without that name. It is not refused, because the phone keeps a finalize
refused with 403 and sends it again after every sign-in, so the walk would never be finalized. Such a link would make the walk the
scan's: its frames would go when the scan is deleted. A Place the scan is filed in would also open the walk's photos to the
Place's links. A link stored before this check does not take the walk with the scan: deleting a scan leaves every walk another
account made. A scan whose sidecar records no account counts as the account's of the walk it was made from. One that no account
is found for at all takes only walks that record none (`sessionIdsLinkedToScan`, `tests/unit/server/walk_owner_deletes.test.ts`,
`tests/unit/server/keyframe_deletion.test.ts`). Nor does it open the walk's frames: such a scan names no walk to its Place, to a
job on it or to the photo method. A Place's link opens no photo of the walk through it either, even from a world file written
before this check (`readScanMeta`, `keyframeDenial`, `tests/unit/server/walk_owner_deletes.test.ts`).

**The policy for a Place:** deleting a Place never removes keyframes by itself, and never leaves them behind. It is refused while
the Place holds a scan; each scan takes its own frames with it when it is deleted; the reference photos and the Place's world belong
to the Place and go with it, before its registry entry. A merge is a deletion of the merged-away Place, and its world goes with it
once what is in it has been handed over.

**What deletion does not do (read before publishing):**

- **iOS world maps** (section 2) are not reached by any deletion here, deleting a Place included: they are files on the
  phone, the server holds no copy, and the app never deletes one (section 10).
- **A Place's reference photos on another device.** Deleting a Place in the app or the editor deletes them from the server and
  from the phone or browser it is deleted on, those an earlier build kept there included (`forgetProjectMirror` in
  `src/project/project-store.ts`; `tests/unit/node/wp-place-frame-sync.test.ts`). Copies on another device, or of another
  account on the same one, stay until the app or the site's data is removed there. So do the photos of a Place that an earlier
  version deleted, and of a calibration made while the server was deleting the Place.
- **Splats made on an iPhone** (section 2) are not reached by any deletion here either: they are files on the phone, and the
  server holds no copy of one the person has not sent. The splat screen deletes them one at a time, and discards an unfinished
  capture; removing the app removes them all. A copy the person shared is theirs. One sent to the Scan server is a scan's
  splat layer there, and goes with that scan (`DELETE /scans/:filename`, above).
- **Models and local maps of Local and Hybrid walks** (section 2) are not reached by a deletion on the server or by **Withdraw** on
  the headset. The person deletes them in the app, or by removing it.
- **A solve on a Mac** (section 2) is not reached by a deletion on the server: frames downloaded before it stay on the Mac until
  the solve ends, and a splat made from them stays until the app removes it. A saved copy is the person's; a sent one is the
  scan's splat layer, as above.
- **A walk that never exported anything** (the stream ran, the page ended, no autosave or export happened) streamed frames that
  name no scan. Nothing deletes them but the retention setting, `DELETE /sessions/:id`, and "Delete frames this phone sent" (for the
  sessions that phone remembers). This is audit W4-4, still open: one session per scan is not built.
- **What a stop of the server cut short** is named by no scan or session, so deleting a scan or a Place does not reach it: the raw
  video or photos of an upload that was arriving or being read, in `scans/tmp/`, and the `<name>.<id>.tmp` copy of a file that was
  being written (a sidecar, a world, an export), in the scans and worlds folders, which holds what the file it was to replace held.
  The next start of the server removes both, with a scan upload cut short more than an hour before and what was sent with it;
  delete-all removes them too, a `.tmp` copy once it is an hour old (`server/scan_deletion.ts`;
  `tests/unit/server/ingest_stream_server.test.ts`). Pictures the server had already taken out of that video, or stored from
  those photos, stay in a session that no scan names until delete-all.
- **An upload that failed or was refused** leaves no picture: a video whose frames could not all be taken out, or a tripod set with
  too few spots once its blurred photos were left out. The session made for it is removed before the answer. A person clip is
  kept without its preview frames (`tests/unit/server/ingest_stream_server.test.ts`).
- **Quick captures on a phone** (section 2) are not reached by a deletion on the server, delete-all included. **Remove local copy**
  deletes one there, and removing the app deletes them all. One a phone was already sending in the background can still arrive for
  up to 10 minutes after a delete-all.
- **The copy a resave replaced** (TAM-1). A scan the Quest app sends again for its capture session, after a tag edit, is stored over
  the scan, and the copy it replaced, its photos of the objects included, is kept for 10 minutes in the scans folder's hidden
  `.replaced/` folder, with a record a restart reads, so that the app can take the resave back. A scan a signed-in account sent is
  replaced only by that account. A `DELETE /scans/:filename` in those 10 minutes puts that copy back instead of deleting, and answers 409 with
  `restored: true` (the withdrawal contract's `reply.restored`: not gone, so a client asks again); asked again, it deletes the scan.
  Every deletion of the scan, or of its session with its scans, removes the copy kept aside, and so does the end of the 10 minutes,
  or the next start of a server that was down then (`tests/unit/server/scan_resave_route.test.ts`,
  `tests/unit/server/scan_replace.test.ts`, `tests/unit/server/scan_contract.test.ts`).
- **Things and their observations** (an object's label and position, found in a scan, and the description and facts its scan gave it:
  name, colours, materials, size, mass and the rest) go with the scan that saw them. Deleting a scan, deleting every scan, a scan whose
  file has gone and a scan filed under another Place all take its observations out of the Place's world, and a Thing no scan the world
  still holds saw goes with them. A Thing another scan also saw stays, made again from what that scan said: its position, the scan it was
  first and last seen in, its facts and its description are the remaining scans', and what only the deleted scan said of it is gone. A
  Thing a person made stays. A world file an earlier build wrote, which still holds a deleted scan's observations, is cleaned the next
  time the world is read (`dropWhatGoneScansSaw` in `server/main.ts`, `tests/unit/server/scan_things_prune_route.test.ts`). A scan
  sent again for its capture session, after a tag was deleted on the headset, takes what Things took from that tag the same way, once
  the earlier copy can no longer be put back (`dropWhatResavesDropped`, `tests/unit/server/scan_resave_route.test.ts`). A relabel or
  other edit a person made to a Thing (a patch of scope `thing`) stays while another scan still sees the Thing, without the deleted
  scan's id in it; one about a Thing no other scan sees goes with the scan (`server/world/scan_removal_patches.ts`).
- **A merged-away Place's world** is removed by the merge, with its export, once nothing in it is waiting (the `POST /projects/:id/merge`
  row above). Until then it stays, with what it holds: the Place's name, location, Things and comments, which `GET /worlds/<slug>` answers to a
  request that carries no token while sign-in is off (with sign-in on, only to a session or one of the world's tokens), and its share tokens, which the file holds and that route holds back from such a request. A merge does not hand those over (it hands over a scan's notes, comments and finished jobs): they go with
  the world, as do the notes on the whole Place and the placements a scan had against that world's origin. A world an earlier build's merge left
  (the registry has no such Place) is removed the same way, by `DELETE /projects/<id>` or by asking for the merge again. A world that says it is
  another Place's, which an earlier build's merge re-labelled into it, goes with that Place's deletion.
- **`projects.json.bak` and `projects.json.corrupt-<time>`.** The Places registry is `places/projects.json` in the worlds folder
  unless `PROJECTS_FILE` names another file (`server/places_file.ts`), so a copy of the worlds folder holds it. Every save of the
  registry keeps the one it replaces beside it as `projects.json.bak`, so a bad save can be undone; that copy holds every Place
  that was in the registry, with its name, address and location, until the next save. A save that removes a Place
  (`DELETE /projects/:id`, and the merge) does not keep it: the backup is made the registry as saved. When the
  registry file cannot be read, the first save keeps a copy of its bytes as `projects.json.corrupt-<time>` before it writes a new one, and leaves the
  backup as it was, whatever the save is: the registry written over an unreadable file was built from nothing that could be read (an empty list and the
  default Place), so the backup, the last registry that could be read, is the only copy of the Places the file held, and a save that removed the one
  Place it can find there, the default Place, does not replace it. In that case the backup can still hold the default Place's record. The
  `.corrupt-<time>` copy is the owner's: it holds whatever Places the unreadable file held, no deletion reads, changes or removes it, and it stays
  until the owner removes it.
- **A world that has gone is not built again** when its address is asked for (a stale link, an open editor tab). Since wave 14 a `GET /worlds/<slug>`
  for a world with no file answers 404, except `default` and the `project-<id>` world of a Place still in the registry. Until then the server built and
  saved a new world for any address, listing stored scans with their locations, and answered a request that carried no token.
- **SenseNova folders** are found through the scan's jobs in its worlds. The folder of a job that has aged out of a world's job history is
  not found by a single-scan delete; "clear all scans" removes the whole `.sensenova/` folder.
- **In the app**, a person who may edit the Place deletes one scan from the server with **Delete scan**, on the room's page and in
  the editor (`src/ui/fp/room-page.ts`, `src/viewer/viewer.ts`; `tests/unit/node/privacy_deletes.test.ts`). With sign-in on, a scan
  that records the account that made it is deleted for that account only; anyone else reads that only its owner can. "Delete frames
  this phone sent" and Quick capture's **Delete from server and device** delete the rest of what this section says a person can.
  No button sends `DELETE /scans?confirm=delete-all`.
- The phone's own copy (the history drawer, "Clear session") is separate: its confirm already says copies on the server stay.
- **A visual map's copy on a VPS worker that the server cannot reach** (ADR 0018). Every deletion of a map asks the worker
  to unload and remove it, and the answer of `DELETE /projects/:id/vps-maps/:revisionId` says what the worker said
  (`removed`, `absent`) or that no worker is configured (`unconfigured`). The worker is the private OpenVPS worker
  (`subsystems/vps-worker/`), named by `VPS_WORKER_URL`; with the setting unset no map is ever loaded on one, and every
  deletion says `unconfigured`. A map built while the setting was set and deleted while it is not (its setting removed) is
  gone from this server and stays on the worker until it is removed there.
- **A source scan moved to another Place** leaves the maps built from it on the Place it left (wave 22 ticket 0004, an open
  question). Deleting the scan, or its session, still deletes them, wherever they are.
- **What a PhysAg3D run sent off the server** (section 7): the frame and the prompt the owner's agent service received, and what the
  GPU host received and made. No deletion here reaches them. Nor does one stop a PhysAg3D worker that outlived the server's time
  limit for its run (it runs in a session of its own): until it is stopped by hand it can write into its case folder again.
- Copies a person made are theirs: a downloaded GLB (its LiDAR depth points too, when the scan kept them), and a shared export.
- What went to Companion Memory stays there, sent by hand or by itself (section 7). The questions that delete a scan or a Place say so,
  and where to delete it in Memory (`tests/unit/node/scan_own_name.test.ts`, `tests/unit/node/footprint_place_settings.test.ts`).
- Backups of the server's disk are the owner's.

## 6. Minimisation (5.1.1(iii))

The frame stream is capped and thinned by the code: for a session's first 1200 frames, a frame is taken only after the camera has
moved 0.15 m or turned 10 degrees, at most about two a second, for a better 3D reconstruction. After those, on a device too slow
to encode a photo in 0.2 s, and while 300 wait on the device unsent, it is one after 0.30 m or 20 degrees, at most one per 1.2 s
(`tests/unit/node/wp-c-keyframes.test.ts`). A photo is at most 1280 px on the long edge, JPEG quality 0.8, with at most three
waiting (a frame is skipped, not queued, when uploads lag), and the server refuses a session past 2 GiB
(`KEYFRAME_SESSION_MAX_BYTES`) or 2000 frames. **The iOS app's photos are larger**: up to 1920 px on the long edge at quality 0.9, about three times the bytes (the same test). It holds back a frame its camera
motion would blur. The stream pauses while the page is hidden. These are limits, not measurements of need: how few frames
registration actually requires is an open question (DX9).

The iOS splat capture keeps at most 600 frames at 1080 px on the long edge on an iPhone with 8 GB of memory (400 with 6 GB,
250 at 960 px below that) and skips blurred and badly exposed ones (`SolveSettings.swift`). Its LiDAR depth is off.

## 7. Third parties

In Local mode no camera frame leaves the device (section 2).

The camera frames themselves go to your Scan server (the iOS splat capture's go nowhere, section 2), and by default to no other
host: the server runs LingBot-Map, COLMAP, Brush and the other jobs as local tools, and no server module sends a keyframe elsewhere unless the owner
turns on something listed below (compute workers, Quest recognition, PhysAg3D or an AI agent's photos). The app does
contact other services, and the brief for this note said there are none. That is not so:

| Service | What it receives | When | Code |
|---|---|---|---|
| **OpenCage, through the Scan server** (`api.opencagedata.com`, on a Companion Hub through the Hub and Companion Portal) | Only after [operator opt-in](../../tests/unit/server/scan_address.test.ts) with `SCAN_EXTERNAL_GEOCODING=1` and user permission. From the Scan server, the scan's GPS position rounded to four decimals (about 11 m) and nothing else of the scan. On a Hub the request goes to the Hub with the app's own key; the Hub sends it to Portal with the Hub's device key. Portal keeps the answer in its shared cache by the rounded position and asks OpenCage with `no_record=1`. A server with its own `OPENCAGE_API_KEY` asks OpenCage directly, also with `no_record=1`. The answer is kept in the scan's sidecar (`geoAddress`, `geoDisplayAddress`, `geoAddressSource`) and goes when the scan does | After an upload whose phone answered yes (`geoAddressLookup: true` in its metadata). The phone asks once, with a card that names the route (through Companion's cloud, or `api.opencagedata.com` for a server with its own key). It keeps the answer under `companion-scan-geocode-consent`. A no, or no answer, sends nothing. A different route is asked again. A lookup is made only when the scan's Place has no typed address and no scan of the same Place within 25 m has one. With no Hub and no key, nothing is looked up and the phone shows no card. The phone itself sends its position to no geocoder. Until wave 32 it asked OpenStreetMap's Nominatim (`nominatim.openstreetmap.org`) itself, with the position to six decimals. An iOS or Android app built before then still does until it is updated | `server/gis/scan_address.ts` (`tests/unit/server/scan_address.test.ts`) |
| **A map tile host**, only one the Scan server names in `MAP_TILE_SOURCE` without `"proxy": true`; none by default | Which map tiles are requested, so roughly where the map is looking, the IP address, the User-Agent and the page's origin as Referer | When the history drawer's map or the editor's map is shown (the street map under the scans is on from the start in the full editor, on a computer or a phone, where the Place has a location, even a rough one from a phone's GPS fix; after **Clear location** it stays off until it is turned on), and, for a host other than the Scan server, only after this device has said yes to the one-time question about it. A no on one map stops them all | `src/geo/tile-source.ts`, `src/geo/basemap-layer.ts`, `src/geo/consent.ts`, `src/viewer/map-plane-model.ts` (`tests/unit/node/tile_source.test.ts`, `tests/unit/node/wp-geo-map-plane.test.ts`) |
| **Companion Portal, for the street map** (`hub.ci.computer`), only with `MAP_TILE_SOURCE=portal` | From the Scan server, not the device: which map tiles are requested, so roughly where a map is looking (a tile is about 2 km wide at the closest), the server's own IP address and its User-Agent. No account, cookie, token, Referer or visitor address. Portal asks OpenFreeMap (`tiles.openfreemap.org`) for a tile it does not hold, and sends it neither the server nor the visitor. The server keeps tiles as the next row says | When a map is shown and its tile is not in the server's cache. The device is not asked, because none of its requests leaves the Scan server's origin | `src/geo/tile-source.ts` (`STREET_MAP`), `server/gis/tile_proxy.ts` (`tests/unit/node/tile_source.test.ts`, `tests/unit/server/tile_proxy.test.ts`) |
| **A map tile host the Scan server fetches from**, when `MAP_TILE_SOURCE` has `"proxy": true` | From the Scan server, not the device: which map tiles are requested, so roughly where a map is looking, the server's own IP address and its User-Agent (`Companion-Scan-tile-proxy/1.0`). No cookie, token, Referer or visitor address is forwarded. The server keeps the tiles it fetched in `TILE_CACHE_DIR` (64 MiB at most, for as long as the provider's Cache-Control allows, seven days when it says nothing), which records which tiles were looked at | When a map is shown and its tile is not in the server's cache. The device is not asked about the host, because none of its requests leaves the Scan server's origin. OpenStreetMap's own tile servers are refused for this | `server/gis/tile_proxy.ts`, `server/gis/tile_cache_store.ts` (`tests/unit/server/tile_proxy.test.ts`, `tests/unit/node/wp-geo-map-tiles.test.ts`) |
| **Google Play Services for AR (ARCore)**, Android app only | Google account ID when signed in to Google, otherwise a device ID. Google also retains app, SDK and device diagnostics, performance metrics and API activity for analytics and AR operation | Required when ARCore runs. Recheck against the shipped SDK. No Cloud Anchor or Geospatial calls identified in the default Android app | [Google’s SDK disclosure](https://developers.google.com/ar/develop/play-safety-label), `mobile/android/app/build.gradle`, `src/ui/legal-notices.ts` |
| **Hugging Face** (`huggingface.co` and the delivery host it leads to), the Android app and the native Quest app | The device's network address, Android's own User-Agent (the Android version and the device's model) and which file is asked for: the model Gemma 4, 2.48 GB. No account, scan or picture | Only when the person asks for the model: **Download** under Gemma 4 in the phone's **Settings → Scan mode**, **Get Gemma** in the headset's Settings. On a connection that may cost money the phone asks first | `android-local/src/com/companionintelligence/local/LocalNames.java`, `meta/app/src/test/java/com/companionintelligence/local/LocalNamesTest.kt` |
| **Apple's ARKit geo tracking**, iOS app only | Whatever ARKit sends Apple, under Apple's privacy policy, to check its coverage at the phone's position and download its localization imagery there: both need a network connection (`ARConfiguration.h` in the iOS SDK). **Not verified** what the request carries | When the person opens the geo view (Places around you) on a phone that supports geo tracking, once location is allowed | `mobile/ios/App/App/GeoViewController.swift` (ADR 0017) |
| **A STUN or TURN host**, only one the build names (`VITE_WEBRTC_ICE_SERVERS`; none by default, and none is built in) | A STUN host: the public address and port a device connects from, and when. A TURN host also relays the stream's packets, so it sees both devices' addresses and when and how much each sends; the packets are encrypted between the two devices, so it can read no picture, scan data or room name | Only in a build with `VITE_ENABLE_WEBRTC_LIVE=true` (off by default) that also names the host, while the live view connects and runs | `src/rtc/ice-servers.ts`, used by `src/rtc/broadcaster.ts` and `src/viewer/livefeed.ts` (`tests/unit/node/wp-ice-servers.test.ts`) |

The app serves its own typeface, Manrope, from `public/fonts/`. No page asks Google Fonts for it any more
(`tests/unit/node/footprint_tokens.test.ts`).

**Not verified:** whether the vendored 8th Wall XR Engine (`public/xr.js`) makes any network request of its own. It cannot be
read for this (the licence bars it and counsel has not answered), so it needs a network capture on a device (below).

Optional, and only if the owner turns them on:

- Compute workers, the machines enrolled under `SCAN_COMPUTE_DIR` ([SCAN_COMPUTE.md](SCAN_COMPUTE.md), `server/compute/`).
  For a camera solve or a splat training, and for object masks with `SCAN_MASK_POOL=1`, a worker receives the walk's photos
  as they are stored, with any metadata inside them. For a solve it also gets the lens numbers, for a training the camera poses
  and a sparse point cloud. It deletes them when the job ends. Nobody is asked: this holds for jobs a person starts and for
  the splat training the server starts by itself for a finished phone walk (`SCAN_BUILD_AFTER_MIN`, five minutes after the
  last scanning; `0` stops it).
- Recognition of a Quest walk after it is saved (`SCAN_QUEST_ENRICH=1`): copies of its photos, without their metadata, go to
  the model host in `OLLAMA_HOST` or the linked Hub, and to the extra Hub when one is set
  ([HUB_POOL.md](HUB_POOL.md#quest-keyframe-recognition-after-save)).
- Companion Account sign-in with the Companion Portal. The phone and desktop apps also offer the Portal's own code sign-in,
  which the person starts, whatever the server is set to; the app then calls the Portal itself (the Companion Portal row of
  section 10).
- Pushing a finished scan to Companion Memory (`server/memory_push.ts`). It sends the GLB (its LiDAR depth points too, when the scan kept them), a splat, the floor plan with its room outlines and sizes, the detected objects and
  their positions, the scan name and ids, the capture time, the GPS position with its accuracy and compass heading, the street
  address and display address, and the Place's georeference, with each object's description and facts. It also sends the
  scan's notes, each object's notes and typed fields, and where the scan stands on the map now (its position, its height when
  known, and its heading from true north), which a person may have set there. It sends no camera frame. The GLB goes as it was
  scanned: with the path walked, with things hidden or removed since, and, from an app older than 9 December 2026, with a small
  picture of each thing cut out of a frame.
  A person sends a scan by hand, or turns on **Keep Companion Memory up to date** for a Place. The app asks about that once, after
  the first scan of the Place is saved, and says what goes and to whom (`tests/unit/node/memory_question.test.ts`). Then each scan
  of the Place goes by itself until it is turned off, except what the app saves in the middle of a walk (`server/memory_keep.ts`, `tests/unit/server/memory_keep.test.ts`). When
  those words change, the server gets another Memory or its sign-in is turned on or off, nothing goes until a person has said
  yes again. With sign-in on, only the server's owner can turn it on, and only the owner's scans go. The server keeps who turned
  it on, when, for which words and for which Memory.
- Off-box person reconstruction on the host named by `FDANYONE_HOST`. It receives every clip of the take, each clip's pose
  track and timing, and where its camera stood in the Place.
- Object detection on another machine: each capture photo goes to `GDINO_URL` when `INFERENCE_MODE=grounding-dino`, and to
  `OLLAMA_HOST` in the default `ollama` mode, which defaults to the same machine. Frames sent to a model host the owner points
  at a hosted API would be a 5.1.2(i) disclosure; nothing in the code does so by default.
- Describing an object: the editor, when asked, and the native Quest app, for a pinched object, send that object's
  picture to the model host in `OLLAMA_HOST`. The server refuses the Quest app's only for an Ollama cloud or remote model,
  or `OLLAMA_HOST` on ollama.com (`tests/unit/server/infer_route.test.ts`, `tests/unit/server/inference_ollama.test.ts`).
  Any other host it is set to, on another computer or a linked Hub (below) included, gets the picture.
- A Companion Hub of the owner's organization (`npm run hub -- connect`, `server/hub_link.ts`,
  [HUB_POOL.md](HUB_POOL.md)). Each capture photo, and an object's picture when asked, then goes to that Hub instead of
  `OLLAMA_HOST`, over the tailnet or over the internet (the command says which), and the Hub may run the request on
  another Hub pooled with it. To sign in, the server's owner approves a code on the Companion Portal; Portal issues the
  token the Hub checks, and no picture goes to Portal. Signing in also gives Portal this machine's name and platform,
  and connecting gives the Hub the name. `npm run hub -- disconnect` and a restart of the server end it.

**PhysAg3D, when the owner sets it up** (`PHYSAG3D_DIR` and `PHYSAG3D_CONFIG`, `server/physag3d/physag3d.ts`,
`docs/pipelines/physag3d.md`). Nothing goes anywhere until someone with a Place's editor token requests a
`thing-interactive-asset` job naming one keyframe; the server never queues one by itself. Then that one keyframe goes to:

- **the owner's PhysAg3D controller**: `execute.py` and the agent worker it starts, which the server runs on its own machine as
  its own user. The worker has a shell there; what stops it reading other files is only its instructions, not the server;
- **the controller's agent service**: the owner's Codex CLI with the owner's own ChatGPT login, so OpenAI's service under the
  owner's account and its terms, with the prompt (which names the case folder's path on the server). This is a hosted model
  receiving a camera frame: a 5.1.2(i) disclosure;
- **the controller's GPU host**: the generation host the PhysAg3D config names, over SSH, into a folder per run.

How long the copy is kept. On the server, the frame is copied into a case folder (with the images the agent makes from it), and
that case folder is removed **before** the frame itself whenever the frame goes: `DELETE /sessions/:id`, the retention purge,
deleting the scan, and clearing all scans (`removeSessionCaseCopies`, `server/physag3d/asset_files.ts`). While a run is using the
frame, those deletions keep the frame and its copy and say to try again (a phone asks again; the purge takes it on its next pass).
The asset made from it (a GLB and a delivery report) stays until the scan is deleted, as a splat made from the frames does. Off the
server, the agent service and the GPU host keep what they received for as long as their own terms and the owner's setup do:
nothing on the server can delete it, and no deletion here reaches it.

**An assistant, when the owner turns on the assist reads** (`SCAN_ASSIST=1`, off by default;
`subsystems/scan-assist/`). Once they are on, **anyone who holds a viewer link of a Place can use them**, including people the
link was shared with before: they can point their own MCP client, and their own model, at that Place. An editor, and anyone
on a server without strict world authorisation, can obtain that link. What a client asks for goes to **whatever model it
uses**, which may be a hosted one: scan names, object labels and their positions within the Place, scan dates, quality and
calibration figures, and job results and errors. No camera frame or other image, detection description, GPS position, address
field, Place name, comment or token is copied into those replies, and each Place's stored address, with those recorded for
this Place's scans, is cut where it stands in other text (`tests/unit/server/assist_route.test.ts`). A name, or an address in
other words than the stored one, that a person typed into a label or a scan name is not recognised and goes with it. From the
moment a scan's deletion is asked for, nothing of it is in those replies, and a session whose frames are being deleted is not
read for them (C-01, `tests/unit/server/assist_route.test.ts`); what a model was sent before that stays wherever it went. The
full list is in
[the subsystem's README](../../subsystems/scan-assist/README.md#what-a-hosted-model-can-see). The camera-frame consent words
do not cover it.

**An AI agent, when the owner turns on agent access** (`AGENT_MCP=1`, off by default; `server/agent_mcp/`,
[AGENT_MCP.md](AGENT_MCP.md)). The same holds: **anyone who holds a viewer link of a Place can use it**, and so can anyone
who holds an agent key of that Place until the key expires, and what an agent asks for goes to **whatever model it uses**.
It sends object labels and short names, their colours, materials, sizes, brands, models, condition, weight and
capacity, where each was last seen within the Place or a scan, what moved, went missing or appeared between scans, the
ids of their sightings, the names of the Place's Areas, floor areas, seat counts, the colour palette of the camera frames,
scan names, dates and frame counts, and when the agent's key expires. With values and positions together, an inventory
is a list of what is worth taking and where it is, so objects' values are sent only when the owner also sets
`AGENT_MCP_VALUES=1`, and the inventory gives no positions. No camera frame or other image (unless the owner also sets
`AGENT_MCP_PHOTOS=1`), detection description, URL, host name, GPS position or other position on the Earth, comment,
member record or token is copied into an answer, and every answer goes through the scan assist redaction
(`tests/unit/server/agent_mcp_server.test.ts`, `tests/unit/server/agent_mcp_place_source.test.ts`). Leave legacy URL keys off. Scoped credentials belong in headers only.

**ChatGPT inventory.** The optional [private bridge](CHATGPT_BRIDGE.md) reads one Place with an expiring facts grant stored on the bridge host. The setup screen issues a one-day key. Operators can choose a longer expiry for a managed service. In service mode, a private file holds session digests and expiry records across restarts. Clearing sessions or changing the bound grant invalidates them. The bridge sends ChatGPT the distinct generic object types it recognizes and whether the answer is partial. It withholds custom labels, counts, positions, images, measurements, identifiers and keys. The words you type into ChatGPT and the conversation itself are handled by that service. Choose a Place you are comfortable sharing. Disconnect in ChatGPT and revoke the grant in Scan when finished. See [bridge filtering and revocation tests](../../tests/unit/server/chatgpt_bridge.test.ts).

**Agent keys.** An agent can be given a key of its own instead of the view-only link's token: a viewer member that expires
after 1 to 365 days (30 by default) and that the owner can revoke at any time (`server/world/world_members.ts`,
`tests/unit/server/agent_mcp_keys.test.ts`). An editor can make one, as an editor can already copy the view-only link. Only
the owner, by the owner token, revokes a key; revoking the view-only link's token gives the Place a new view-only link,
and the old one stops working everywhere. A key works only on the agent endpoint and the scan assist reads. The Place's
own routes and its photos refuse it (`tests/unit/server/world_photo_access.test.ts`). A revoked or expired key is refused
there at once. What an agent's model provider already received is not taken back by revoking its key.

**ICE servers for the live preview, when the build names them** (`VITE_WEBRTC_ICE_SERVERS`; `src/rtc/ice-servers.ts`,
`tests/unit/node/wp-ice-servers.test.ts`). The live preview (`VITE_ENABLE_WEBRTC_LIVE`, off by default) sends the phone's
camera picture to the editor over a peer-to-peer connection, and the Scan server only relays the two devices' signalling.
A build names no ICE server of its own: **the default is none**, and the preview then contacts no third party. With none,
each device offers only its own local addresses, so the preview connects when each can reach the other's local address, on
one network or one tailnet. **Two devices on different networks cannot, in general, connect peer to peer without a
server**: neither can learn an address on which the other can reach it.

- A **STUN** server is told the public address and port a device connects from, and when. It receives no picture, scan data
  or room name.
- A **TURN** server relays the stream's packets. It sees both devices' addresses and when and how much each sends. The
  packets are encrypted between the two devices, so it can read no picture, scan data or room name. It needs a username and a
  credential, which are in the page that every visitor loads: use one that only relays and that the server limits.

To set your own, run a STUN or TURN server, or choose one whose terms you have read, and put its addresses in
`VITE_WEBRTC_ICE_SERVERS`, in the environment of the build (`.env.example` shows the format; the native apps' web build
refuses a `.env` file that sets a `VITE_` name). Each address starts with `stun:`, `stuns:`, `turn:` or `turns:`. A setting
that is not valid is refused whole, so the preview uses no server, and the browser console says why. When a build does name
servers, the console lists their hosts, never a credential, once, at the first connection.

**A rule for what is added later.** A live link or media server added to the app is configured with ICE servers of its own,
or none. Some media servers hand public STUN servers to the clients that connect, and a client then contacts a third party
that no setting here names. Read what a client is given when it connects, not only what this app sets, and add every host it
will contact to the tables in this note.

No camera, depth or ARKit data is used for advertising, marketing or data mining (5.1.2(vi)), and none is sold or shared for
tracking: there is no code that does either.

## 8. Camera indication (Apple 2.5.14)

- While the scanner runs, the live camera picture is the screen's background (letterboxed on some phones). That is the indication inside the app.
- Frames are taken only while the page is in the foreground (the stream pauses when it is hidden), and only while the Stream
  button is green and the row says "Sending frames" or "Sign in to send frames". In the second state, where the sign-in has
  run out in the middle of a walk, pictures go on being taken and are kept on the device (at most 600) until the person signs
  in. One taken then that could not be sent is sent later by an open scanner or editor page, stream or no stream
  (section 3); no picture is taken for that.
- The operating system's own camera indicator (the iOS dot, Android's privacy indicator) is the platform's. **Not verified:**
  it has not been seen on a device with this build (see below).
- The iOS splat capture shows the live camera full screen while it captures, with the number of frames it has.
- The iOS camera prompt in `mobile/ios/App/App/Info.plist` covers on-device sign-in QR reading, room capture,
  optional LiDAR geometry and colored depth points, and sending photos, room data and videos to a configured server.
  The location prompt describes optional address lookup. The microphone prompt describes voice notes in Quick capture and sound in recorded videos.
  These prompts do not replace consent in the app. The optional colored depth layer in the GLB is separate from
  sending depth with each keyframe. The latter stays off unless `VITE_ENABLE_KEYFRAME_DEPTH=true`
  (`src/capture/keyframe-depth-feature.ts`), and the consent words of a build with it on say so (section 3).
- iOS asks to add to the photo library when the person first saves a picture or a video there from the share sheet, as a room
  tour's. The app adds that file alone and has no key to read the library.

## 9. Store answers (DRAFT, after section 1)

**Apple App Privacy** for an operator-managed server with sign-in, including a review workspace.
Compare the archive and these proposed answers with [Apple's definitions](https://developer.apple.com/app-store/app-privacy-details/).

| Data type | Collected | Linked to the person | Used for tracking | Purpose |
|---|---|---|---|---|
| Photos or videos (keyframes, reference photos, uploads, Quick captures) | Yes | Yes | No | App functionality |
| Audio data (the sound of a video the person uploads, and voice notes in Quick capture) | Yes | Yes | No | App functionality |
| Precise location | Yes | Yes | No | App functionality |
| Coarse location (including reduced-accuracy fixes) | Yes | Yes | No | App functionality |
| Physical address (street or home addresses saved on scans and Places) | Yes | Yes | No | App functionality |
| Other diagnostic data (optional remote console logs and optional error categories) | Yes | Yes | No | App functionality |
| Environment scanning (the room model of section 2: planes and meshes, with the AR runtime's name for each surface; and the LiDAR depth points of a scan made with that switch on) | Yes | Yes | No | App functionality |
| Other user content (scans, detected objects, summaries, Place names and notes, and what a person types in Quick capture) | Yes | Yes | No | App functionality |
| Other data (capture metadata and Place structure) | Yes | Yes | No | App functionality |
| Email address (the Companion Account's, once the person signs in on a server with sign-in on) | Yes | Yes | No | App functionality |
| Name (the Companion Account's, when it has one) | Yes | Yes | No | App functionality |
| User ID (the Companion Account's id, its `sub`) | Yes | Yes | No | App functionality |
| Contacts (address book) and advertising data | No | | | |

The three account rows are what Companion Account sign-in hands the app, on a server with sign-in on, which a server others can
reach needs (`docs/targets/server.md`). `POST /authenticate/shell/exchange` answers with the session token, the email and the
name (`server/portal_auth.ts`). The token's payload, which the app can read, holds the id (`sub`), the email and the name
(`SessionClaims`, `signSession`). The app keeps the token in the iOS Keychain and sends it as `Authorization: Bearer` on every
signed-in request (`src/shared/shell-sign-in.ts`; `tests/unit/server/portal_auth.test.ts` covers the sign-in). The code
sign-in at the Portal hands the app the Portal's access token instead, which carries the same email, name and id; the app
reads the name from it, or else the email, keeps it as section 2 says, and sends it the same way to the Scan server the
Portal named (`src/shared/portal-session.ts`; `tests/unit/node/portal_device_sign_in.test.ts`). The server
logs the email at sign-in and sign-out (`server/portal_auth.ts`), and when the owner pairs the server with their Companion
Account or unpairs it (`server/portal_pairing.ts`). The pairing it keeps holds the Portal's id for the server and the `sub`
of the account that paired it, so its page can tell that account from another, and no one's email
(`tests/unit/server/portal_pairing.test.ts`). It also keeps the `sub` and email as the owner of each capture session and
uploaded scan a signed-in request makes, in the session's record and the scan's sidecar, and lists them with the sessions and
scans (`server/scan_owner.ts`; `tests/unit/server/scan_owner.test.ts`). The owner and counsel can still change these answers
(section 10).

The app accepts reduced-accuracy fixes (`mobile/ios/App/App/ScanARPlugin+Location.swift`, `src/geo/geo-tracker.ts`).
A map request can reveal the area displayed even if the person is elsewhere. Assess the tile host separately.
The draft treats retained addresses as Physical Address and debug logs sent to the server as potentially linked.

The iOS splat capture adds no type to these answers: what it captures and makes stays on the phone unless the person shares it,
or sends a finished splat to their Scan server as a scan's splat layer, content of the kinds the rows above already answer Yes
for (section 2).

The LiDAR depth layer (section 2) adds no data type and changes no answer in this table: its points are the depth and colour of the
room's surfaces, the kind of data the Environment scanning row already answers for the room model, so that row's words now name
them. Whether Apple's Environment scanning is the right type for coloured depth points, and not also Photos or Videos, is for the owner and
counsel (section 10).

`PrivacyInfo.xcprivacy` is drafted (`mobile/ios/App/App/`, in the Xcode project's Resources). It declares each row above
that says Yes as the row has it: collected, linked to the person, not used for tracking, for app functionality. So it answers
for a developer who hosts (`tests/unit/node/mobile_shell_config.test.ts` keeps it and this table the same). Its required-reason API
declarations are those of the on-device splat solve (system boot time 35F9.1, file timestamps C617.1, disk space E174.1);
Xcode's privacy report on an archive may name more. Read again on 2026-12-03: the app's own Swift reads a file date
(`PendingCapture.swift`) and free space (`SplatSolver.swift`), MLX calls `fstat` and binds `systemUptime`, and nothing in
the app, Capacitor 8.6.0, mlx-swift 0.33.0 or spz-swift 2.1.0 reads `UserDefaults`, which would need CA92.1; Capacitor's own
manifests declare no such API. Section 10 maps what leaves the phone to these data types.

**Google Play Data safety:** use the default Android package, including ARCore and the bundled XR fallback.
Check [Play's definitions and exceptions](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en)
and recheck all SDKs in the final bundle.

- Include name, email, user IDs, addresses, approximate and precise location, photos, videos, audio in uploaded files,
  voice notes in Quick capture, other user-generated content (room models, Places and notes), and applicable files and documents. Consent to a
  particular upload is separate from ordinary on-device camera tracking and QR decoding.
- For ARCore include Google user IDs or device IDs, app activity, diagnostics and other performance data
  (section 7). Count retained analytics even if no Companion Account is connected. Include remote diagnostics too.
- Evaluate third-party sharing for Google, Hugging Face (the optional model download, section 7), the Scan server's optional address
  lookup (OpenCage, section 7), map tiles, external processing,
  sharing and exports. Document any exception under Play's definition. A recipient's own no-onward-sharing
  statement alone does not establish an exception for the app's transfer to that recipient.
- The server picker requires HTTPS (`src/ui/server-setting.ts`). Verify every destination including SDKs and
  configured integrations before attesting that all transfers are encrypted.
- Section 5 describes Scan data deletion. The app also links to [Companion Account settings](https://hub.ci.computer/user-settings)
  (`ACCOUNT_MANAGEMENT_URL`, `src/ui/legal-notices.ts`). Verify the signed-out and signed-in deletion paths.
  Separate servers and downloaded or forwarded copies need their own deletion requests.

## 10. Open items

| Item | Who | Needs |
|---|---|---|
| Confirm server operators, effective access, workspace isolation and deletion contacts for each distribution, including review | Owner | Verify before distributing |
| Confirm the proposed address, approximate location, diagnostics and account classifications. Check SDK and third-party purposes, sharing and retention against the shipped build | Owner and Counsel | Review before store declarations |
| What `PrivacyInfo.xcprivacy` declares as collected (`NSPrivacyCollectedDataTypes`). The draft at the end of this section sets out what the iOS app sends off the phone and to whom, with Apple's data type for each and what the manifest declares today. Besides the row above, it leaves open whether the Scan server's address lookup at OpenCage, Apple's geo tracking, Google Fonts and the Companion Portal's sign-in pages are the developer's to declare | Owner and Counsel | Decision; then the manifest, section 9's Apple table and App Store Connect's answers change together (`tests/unit/node/mobile_shell_config.test.ts`) |
| The retention period (section 4), default today: keep | Owner | Decision |
| Quick capture (section 2) in the [public privacy notice](https://ci.computer/privacy/companion-scan), App Store Connect's answers and Google Play's Data safety form: photos, videos, voice notes and text, no age limit, and how to delete them | Owner and Counsel | Before a build that has it goes to a store |
| One keyframe session per scan, so that a walk's frames are one thing to delete (audit W4-4, section 5) | Engineering | Before default-on ships widely |
| Counsel's read of the engine licence and of section 7 (D16) | Counsel | Gates every listing |
| Whether the engine contacts a Niantic service; the OS camera indicator; a `?debug=remote`-free run of the whole scan flow with a network log | Device | A phone and a proxy log |
| When server registration starts to use camera frames to line scans up, the consent words change and `KEYFRAME_CONSENT_COPY_VERSION` goes up | Engineering | Before WP-15b slice 2 ships |
| Local and Hybrid walks, what they keep on the device, and the model download from Hugging Face (sections 2 and 7) in the [public privacy notice](https://ci.computer/privacy/companion-scan), which named none of them on 2026-12-30, and in the store answers | Owner and Counsel | Before a build that has them goes to a store |
| Whether an app that other people use is built with depth in keyframes (`VITE_ENABLE_KEYFRAME_DEPTH`, section 3), and whether the words written for such a build ("how far away things are", version 2) are the ones wanted | Owner | Decision, before such a build is given to anyone else |
| Whether the consent words ("they go only to your Scan server") must name PhysAg3D, which sends a picked frame to the owner's agent service and GPU host when it is set up (sections 3 and 7), and so raise `KEYFRAME_CONSENT_COPY_VERSION` | Owner | Decision, before an owner whose phones stream frames turns PhysAg3D on |
| The same for compute workers (`SCAN_COMPUTE_DIR`), which get a walk's photos (sections 3 and 7), and whether the server may use them for the training it starts by itself without a setting that says so | Owner | Decision, before an owner whose phones stream frames enrolls a worker |
| Whether assistant tools may send scan text to a hosted model or only a local one, and what words say so (every holder of a Place's viewer link can use the assist reads and the agent MCP server; an agent can instead be given an agent key, which expires and which the owner can revoke, as can the viewer link's token) | Owner | Decision, before an owner is advised to turn `SCAN_ASSIST` or `AGENT_MCP` on |
| The LiDAR depth layer (sections 2 and 3): its consent words (the switch's label and note, and the Finish sheet's LiDAR line), that it is on by default with a switch on the start screen (the owner's decision, 2026-12-30), whether the yes should be tied to a Scan server as the frame consent is, whether a build other people use offers it at all, and App Store Connect's answer for it (Environment scanning, as the room model; section 9's row names the points now). `NSCameraUsageDescription` (`mobile/ios/App/App/Info.plist`) says that the optional Room scan uses LiDAR and does not name the layer; whether it should also say that, with the switch on, the scanner's depth points can be kept in the 3D model that goes to the Scan server is the owner's (section 8) | Owner | Decision, before a build with the switch is given to anyone else |
| Should the iOS app delete a Place's ARKit world map, and when: with the Place, from a control in the app, or not at all? Today the maps stay on the phone and the app never deletes one; only removing the app does (section 2, `docs/adr/0010-ios-world-maps-stay-on-the-phone.md`, `tests/unit/node/mobile_shell_config.test.ts`) | Owner | Decision |

**Draft: what the iOS app sends off the phone, and to whom** (for the decision on `PrivacyInfo.xcprivacy` above). Read
from the source: the page the app shows (`src/`, in its web view) and the app's own Swift (`mobile/ios/App/App`,
`mobile/ios/SplatKit`). Each row gives Apple's App Privacy data type, with its key in a privacy manifest. "Linked" and
"Tracking" are this draft's reading for a developer who hosts the Scan server with sign-in on (section 1), for the owner and
counsel to settle. "Declared" says whether the manifest declares that type today. Every
request the page makes also carries the phone's IP address and the web view's User-Agent, with `CompanionScan` added
(`mobile/capacitor.config.ts`).

| To | What | When | Apple data type (manifest key) | Linked | Tracking | Declared |
|---|---|---|---|---|---|---|
| Scan server | Camera frames (keyframes), a Place's two reference photos, the photos, videos and person clips the person picks, a Quick capture's photo or video, one photo per capture for detection, and an object's picture for the model to describe | As section 2 says; frames only after this device's yes (section 3) | Photos or Videos (`NSPrivacyCollectedDataTypePhotosorVideos`) | Yes | No | Yes |
| Scan server | The sound in a video the person films or picks to upload; the file is sent as it is (`/ingest-video`, `src/main.ts`). A Quick capture's voice note, and the sound of its video (`/api/scan/observations`, `src/ui/fp/observation-media.ts`) | When the person uploads a video that has sound, or sends the Quick capture | Audio Data (`NSPrivacyCollectedDataTypeAudioData`) | Yes | No | Yes |
| Scan server | Where each scan was taken (latitude, longitude, accuracy, compass bearing), the phone's fix when a Place is created (`POST /projects`, `geoPose`), the position in an exported summary, and a Place's position on the map (`PUT /projects/:id/georeference`, `src/world/georef-client.ts`) | When the person exports a scan or a summary, creates a Place, or sets the Place's position | Precise Location (`NSPrivacyCollectedDataTypePreciseLocation`) or Coarse Location (`NSPrivacyCollectedDataTypeCoarseLocation`) | Yes | No | Yes |
| Scan server | The room model: planes, meshes and furniture boxes, with the AR runtime's label for each; with Room outline on (the default on a device with LiDAR), RoomPlan's room: its walls, doors, windows, openings, floors and furniture boxes (the upload's `roomPlan` part, section 2); with LiDAR depth points on (a start-screen switch on a device with the scanner, on by default), the scan's depth points in colour with ARKit's confidence, in the scan's GLB (section 2); in a build with `VITE_ENABLE_KEYFRAME_DEPTH=true` (off by default), a depth map with each keyframe | With an exported scan, RoomPlan's room and the LiDAR depth points with the scan they were kept for; depth with each keyframe | Environment Scanning (`NSPrivacyCollectedDataTypeEnvironmentScanning`) | Yes | No | Yes, though section 9's row names planes, meshes and the LiDAR depth points, not the keyframe depth maps |
| Scan server | Scans (point cloud, camera path, floor height), detected objects with their crops, each object's facts, the editor's edits, review comments, session summaries; a Quick capture's title, note, labels, checklist and marks; a splat made on the phone, as a scan's splat layer (`POST /scans/:filename/splat-layer`, section 2) | When the person exports, saves an edit or a review comment, exports a summary, sends a Quick capture, or sends a splat (**Send to server**) | Other User Content (`NSPrivacyCollectedDataTypeOtherUserContent`); a splat can show what a photograph can, so counsel may read it as Photos or Videos | Yes | No | Yes |
| Scan server | A Place's name, notes, floors and areas and a Place's address. The phone no longer sends a scan's street address: the Scan server finds one after the upload (section 7). The phone sends only whether it may (`geoAddressLookup`) | When the person creates or edits a Place; with an exported scan | Other User Content for names and notes, Other Data Types (`NSPrivacyCollectedDataTypeOtherDataTypes`) for structure, Physical Address (`NSPrivacyCollectedDataTypePhysicalAddress`) for addresses | Yes | No | Yes |
| Scan server | The Companion Account session token, or with the code sign-in the Portal's access token, as a Bearer header on every signed-in request; either carries the account's email address, name and id (`sub`), and the server logs the email at its own sign-in and at sign-out (section 9) | Once the person signs in, on a server with sign-in on | Email Address (`NSPrivacyCollectedDataTypeEmailAddress`), Name (`NSPrivacyCollectedDataTypeName`), User ID (`NSPrivacyCollectedDataTypeUserID`) | Yes | No | Yes |
| Companion Intelligence via Sentry | Fixed failure code, time, random event ID, platform, version and environment. Network metadata reaches the service. | Only after enabling [optional error reports](../release/optional-error-reports.md) on a configured client | Other diagnostic data | No account identifier in this payload. Remote console logging remains linked. | No | Yes |
| Scan server | The phone's console log, with the User-Agent (`POST /client-logs`, `src/debug/remote-log.ts`) | Only with `?debug=remote` or the `remote-log` storage switch, which no screen of the app sets | Other Diagnostic Data (`NSPrivacyCollectedDataTypeOtherDiagnosticData`) | Yes | No | Yes |
| Companion Portal | What the person enters on the Portal's sign-in pages, in the browser sheet the app opens for them; the app's page never sees it (`src/shared/shell-sign-in.ts`). With the code sign-in the app also calls the Portal itself, with the phone's IP address: it asks for a code, naming itself "Companion Scan app" on "iOS", polls for the tokens, and with the tokens, which name the account, asks for the person's Scan servers and Memories, renews the access token, and revokes the sign-in at sign-out (`src/shared/portal-device-sign-in.ts`, `src/shared/portal-session.ts`; `tests/unit/node/portal_device_sign_in.test.ts`) | When the person opens the account screen to sign in (the code is asked for at once); while signed in, to renew the token; at sign-out | The Portal's own account data (Email Address, Name, User ID); whether data entered in that sheet is the app's to declare is for counsel | Yes | No | The types are declared, for what the app receives |
| Apple, ARKit geo tracking | What ARKit sends to check its coverage and fetch localization imagery at the phone's position (section 7) | In the geo view, on a phone that supports geo tracking | Precise or Coarse Location, if Apple's own service is the developer's to declare at all | Not by the app | No | No |
| Companion Portal, for the street map | From the Scan server: the addresses of the tiles a map shows, so roughly where it is looking (section 7) | When a map is shown with `MAP_TILE_SOURCE=portal` | Coarse Location (`NSPrivacyCollectedDataTypeCoarseLocation`), if a map's area counts as the person's location | No | No | No |
| A map tile host the Scan server names | The addresses of the tiles a map shows, so roughly where it is looking (section 7) | When a map is shown, after this device's yes for that host | Coarse Location (`NSPrivacyCollectedDataTypeCoarseLocation`), if a map's area counts as the person's location | No | No | No |
| The editor that watches, and a STUN or TURN host only if the build names one | The live camera picture, with the scan's points, detections and pose, to the editor over WebRTC, signalled through the Scan server (`src/rtc/broadcaster.ts`). To a STUN or TURN host, when the build names one (`VITE_WEBRTC_ICE_SERVERS`; none by default, section 7): the phone's public address and port, and through a TURN host the stream's packets, encrypted between the two devices | Only in a build with `VITE_ENABLE_WEBRTC_LIVE=true` (off by default), while the live view runs; to a STUN or TURN host only when the build names one (`src/rtc/ice-servers.ts`) | Photos or Videos, for the picture, if a stream nothing keeps counts as collected | Yes, for the picture | No | The type is declared |
| The 8th Wall engine (`public/xr.js`) | **Not verified** (section 7) | `index.html` loads and runs `xr.js` at every launch of the scanner page; the engine tracks only when the native session cannot start. The network capture must cover both | Not known until a network capture (the Device row above) | | | |

Not sent: what the splat capture records and makes stays on the phone unless the person shares a splat through iOS's share
sheet, to wherever they choose, or sends one to their Scan server (the Scans row above), and the ARKit world maps never leave
the phone (section 2). A link the person opens, such as a
map credit, sends what any visit to that page sends: the Google Maps link beside a Place or in a summary also gives Google
that position, to six decimal places (`src/viewer/geomap.ts`, `src/export/summary.ts`).
