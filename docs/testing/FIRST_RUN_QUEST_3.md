# First run on a Meta Quest 3

See the [wrist controls](../product/SCAN_A_ROOM.md#quest) and [display checks](SCAN_CONTROLS.md#capture-pass) before the walk. Record the native app and browser as separate runs.

One pass through the scanner's Quest paths: the native app (`meta/`) and the Quest Browser at `/webxr.html`. It merges
[meta-quest.md](../targets/meta-quest.md), [web-webxr.md](../targets/web-webxr.md) and the device kit's order.
A Quest 3 paired and uploaded a walk on 2026-12-14. Repeat this checklist on the build under test, including
the Scene and photo tag checks. Write the results back into
`meta-quest.md` and `web-webxr.md` (Status) and [AR_DEVICE_SUPPORT.md](../operations/AR_DEVICE_SUPPORT.md), with the
date, the build and the headset's software version.

Sister checklists: [FIRST_RUN_XREAL_AURA.md](FIRST_RUN_XREAL_AURA.md), [FIRST_RUN_PICO_4_PRO.md](FIRST_RUN_PICO_4_PRO.md).

## Compare the two interfaces

| Native wrist panel | Browser session |
| --- | --- |
| ![Native paused photos and the option to finish a second floor mark](../images/screens/xr/quest/02h3-confirm-save.png) | ![Browser recording panel with Finish and exit](../images/screens/scan-controls/webxr.png) |

- [ ] On the [native app](../images/screens/xr/quest/README.md#align-and-save), stop after one floor mark. Confirm that photos pause and that saving without sync never reports a complete pair.
- [ ] In the [browser](../images/screens/xr/README.md#scan-in-the-browser), finish and verify the review sheet appears. Reopen the place and check selection and undo in a test copy.
- [ ] Compare actual controller reach, text clarity and visibility after recentering. The sample panels above were rendered off device.

## Ground rules

- **Each install needs the owner's yes.**
- **Keyframes show a room.** They go only to the Scan server you set. Keep logs and screenshots out of the
  repository.
- Use **Scan for Quest** for the [native test](../../meta/README.md) and Quest Browser for the web test. Keep [Scan Unity and Scan Mapper](../../README.md#builds) in separate records. Preserve the installed app and unsent walks if the signing identity differs.

## What you need

| What | Where |
|---|---|
| A Scan server the headset can reach over HTTPS | for example `https://<host>.<tailnet>.ts.net:5173`; open `/health` in the Quest Browser first |
| The native Quest app | `cd meta && ./gradlew assembleDebug` (`app/build/outputs/apk/debug/app-debug.apk`); in the device kit, `scan-quest-debug.apk` |
| A computer with adb and desktop Chrome | for the app's logs, and `chrome://inspect` for the Quest Browser's console |

## 0. Connect

1. In the Meta Horizon app on the phone that manages the headset, open the headset's settings and turn on Developer
   Mode.
2. Connect the headset over USB and allow USB debugging in the headset.
3. `adb devices -l`. A device listed as `unauthorized` is waiting for that answer.

**Record:**

```bash
adb shell getprop ro.product.model
adb shell getprop ro.build.version.release
adb shell getprop ro.build.version.sdk
adb shell getprop ro.build.version.incremental
adb shell pm list features > quest-features.txt
adb shell dumpsys media.camera > quest-cameras.txt
```

Also note the Horizon OS version from Settings, General, About. The native app needs v74 or later.

## 1. The native app

```bash
adb install -r scan-quest-debug.apk
adb logcat -c
```

1. Start **Scan for Quest** from the app library (Unknown Sources). On your computer, open **Sign in another device**
   on the Scan server and keep the QR page open. On the headset follow [Sign in and scan](../targets/meta-quest.md#sign-in-and-scan).
   With camera access unset, check **Scan QR** requests it. Try **Enter code** or **Use phone** without camera
   access. Confirm these sign-in paths leave permission requests to **Enable camera**.
2. Choose **Enable camera** if needed. On a fresh install, check the question names the headset camera and press
   **Allow** without changing a box. The camera should open. Verify granting access leaves recording off. With the camera ready, try
   **Allow room**. Decline and confirm **Photos only** still works. On a separate run, grant spatial access.
   With tracking, verify the idle scanner [automatically reads the saved Quest map](../../meta/app/src/test/java/com/companionintelligence/scan/quest/RoomSetupTest.kt).
   Try a missing map and choose [**Space Setup**](../targets/meta-quest.md#use-scene-on-quest) explicitly.
   Compare the loaded outline with the floor, walls and ceiling. Check **Hide room** survives a relaunch.
   Choose **Load room** to show it again.
   Open **Settings → Controls**. On the **Practice** panel, try a double thumb tap and double swipes
   in both directions. Verify that feedback appears without opening Ask or changing capture. Go back to Main.
3. Tap the left square **Start scan**. Repeat after sleeping and waking the headset using **X** on the left
   controller. Check that holding X cannot confirm sharing. Review the server and surface count. Choose
   **Start + room**, then **Sync point**. Look down, point with the free hand and wait for **Ready**.
   [Pinch thumb to index finger](../../meta/app/src/test/java/com/companionintelligence/scan/quest/HandPinchTest.kt)
   and release fully. Repeat at least 60 cm away on the same floor. Confirm **Sync point set**. Try A and
   the trigger on separate passes. Walk slowly for a minute. Pause at floor and ceiling edges and look at
   a chair from two positions. Rest your wrist. Check the panel stays parked nearby as you look around,
   then returns smoothly when you raise your wrist. Check both wrists and the
   [loose fist shortcuts](SCAN_CONTROLS.md#capture-pass) where supported.
4. Look at an object box and press **A**. Tilt your head and step sideways. The vertical
   edges should stay upright and the base parallel to the floor. Check the same object without a map. Repeat with a mapped plane. Check that the selected outline turns yellow
   and compare its alignment as you turn. Repeat with **Scene → Objects** and **Planes** using hand tracking.
   Choose **Freeze** and browse with **Previous** and **Next**. Check that capture continues, then **Go live**.
5. Check the **Tags** row, then choose **Stop & save** in the same left square. Verify a completed pair saves without a further prompt. Confirm the saved
   plane count and **Sync point saved**. On another walk, place one mark and press B. Check **Photos paused**
   blocks [new photos](../../meta/app/src/test/java/com/companionintelligence/scan/quest/capture/CaptureGatesTest.kt)
   and a held B cannot confirm. Choose **Resume to mark 2** and verify mark 1 remains. Complete the pair.
   Repeat with zero marks. Try **Resume to mark floor**, **Resume scan** and **Save without sync** on
   separate attempts. Verify a fresh B press after the options activate can also save without sync.
   Test pausing the app separately from Stop, then open the floor-plan
   job in that scan. Compare the outline, ceiling height and door position with tape measurements. Check an
   asymmetric feature to catch a mirrored plan. Record the measurements and plan separately. Repeat with
   **Photos only** and confirm the new scan omits the boundaries. A tracking reset should also omit them.
   See the [upload test](../../tests/unit/server/keyframe_routes.test.ts) and
   [coordinate checks](../../tests/unit/server/quest_room.test.ts). Once the server confirms a tagged walk, choose **Review**.
   Select an object to check its details. Confirm a new walk clears those local samples.
   On a walk without tagged frames, check the button stays **Scene**.
   Wait for the uploads. In the editor, select the scan, open **Items → Photo tags** and choose
   **Show photo**. Compare the suggested labels and boxes with the
   matching photo. Use **Next** to check another tagged frame if present.
6. Repeat while selecting a box, then choose **Ask**. Compare the suggested name, image location and
   number of boxes with this label against that sample. Switch to a room plane. Check that the answer
   changes with the selection. Use **Next view** to check each missing tilt, the headings and the
   sideways prompt. Walk only where clear. A second lap should keep eight sampled directions.
7. While idle, check microphone denial and the tap controls. If **Enable mic** appears, allow it for a
   separate run. Verify no listening starts until **Voice** is pressed. Test “What is it?”, **Cancel**,
   backgrounding and returning. Repeat offline. If on-device speech is unavailable, record that outcome.
8. With a non-sensitive room loaded and upload finished, choose **Ask → Save map**. Test **Back** first,
   then **Confirm**. Check the file contains boundary data only and remove the test copy. Record a missing
   picker separately. Verify that normal capture never creates a room file.
9. Read the app's log. Check controller and panel selections against the selected box or plane type.
   See the [Scene guide](../targets/meta-quest.md#use-scene-on-quest) and its linked tests.

```bash
adb logcat -d -s CaptureController PassthroughCamera ImmersiveActivity > quest-native.txt
```

**Record:**

- The camera: the `PassthroughCamera` line `camera <id>: camera_source=… position=…`, and the `CaptureController`
  line `opened: …; timestamps …; lens pose reported=…`. That line gives the timestamp source. Note the size the panel
  says it chose, and any warning that 1280×960 was not offered.
- Record the frame and upload counts on the panel and whether the session appears on the server.
- Note any missing, mirrored or drifting outlines and whether **A** and hand selection picked the same
  item. Distinguish a projected 2D box from a mapped plane when reporting alignment.
- Record how many photos have tags and whether each box matches its object. Report missing or inaccurate
  suggestions separately from upload failures. Avoid saving private photos, labels or sign-in codes in logs.
- The poses: open the session in the editor and check that the keyframe cameras line up with the room. If they turn
  the wrong way or sit mirrored, say which.
- The splat viewer, once the server has built a splat: what it shows.
- Whether a system dialog (the Meta button, a permission prompt) pauses the capture, and whether the session is
  finalized.

### Guest recovery on a shared headset

Use a test server that accepts anonymous uploads and an approved test room. Keep any separate local dataset recording off. Leave sign-in requirements unchanged on production and demo servers.

1. While signed out, select **Start scan → Get code** with casting and recording off. Privately save the 12 digits, select **I saved it**, review the destination and allow the upload. Use **Photos only** for this check.
2. Disconnect the network. After photos queue, interrupt the app and reopen it. Verify the last guest’s photo counts and tags stay hidden. Check **Settings → Recover guest scan** with an incorrect code. The result should give away no scan details.
3. On the original server, while signed out, enter the correct code. Verify the counts. Reconnect the network and confirm no photos upload before **Retry save**. After retry, compare confirmed server indices with the expected set.
4. Repeat using **Details → Withdraw**. Verify local cleanup and the server deletion receipt. Try **Live only** separately. Confirm that restarting never offers that walk for recovery.

### Walks whose Place, session or sign-in is gone

Use a test server and a signed-in headset. Start each walk in a new test Place and disconnect the network after some photos were sent, so that more wait on the headset. Choose **Stop & save**.

1. Delete the Place in the editor, reconnect the network and choose **Retry save**. Verify one scan with all confirmed photos and no Place, and **Check Place in editor** on the panel.
2. For a second walk, delete its session on the server, reconnect the network and choose **Retry save**. Verify the panel says the server no longer has the walk and how many photos are left. Check that **X** and the start gesture send nothing. Choose **Save as new** and verify one new scan with those photos.
3. For a third walk, take the Companion Portal offline before the sign-in needs a renewal. Verify the walk goes on while its photos wait, and that **Retry save** sends them once the Portal is back.

See [guest UI tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt), [restart and isolation tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/upload/PendingWalkTest.kt) and [withdrawal tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/upload/WithdrawalsTest.kt). Hardware QA must separately confirm Quest keyboard focus, pause behavior and Android Keystore access.

## 2. The Quest Browser, at `/webxr.html` (no install)

1. In the Quest Browser, open `https://<host>:<port>/webxr.html`.
2. For the console: with the headset on USB, open `chrome://inspect` on the computer and inspect the Quest Browser tab.
3. The page forwards to `/?ar=webxr`. With sign-in on and no session it stays on **WebXR scanner**: press **Start WebXR scan** to go on without signing in. Press **Scan a room** and allow the camera when asked. On the first open, **Your first room** comes up over Home: start from one of its Start buttons instead.

**Record:**

- The console's `[webxr]` lines: which features the session was granted. The Quest Browser is not expected to grant
  `dom-overlay`, so the page's own overlay is not drawn in the session.
- Whether the in-session status panel shows in front of you, and whether the trigger (`select`) on it starts and stops
  the scan, and captures.
- Whether a camera prompt appears, and whether the console says `[webxr] No camera stream — frame capture disabled`.
  Then `(await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput')`.
- After Stop: whether the session reaches the server, and whether its poses line up in the editor. Until a camera model
  is set, a keyframe's pose and field of view are the eyes', and under `?debug=` the panel's **More** says so (`pose: the eyes, no
  camera model set`).

### Measuring the camera, for the WebXR page

WebXR does not say where the passthrough camera is. The page takes a measured model in its address, and the headset
keeps it: `?camoffset=x,y,z` (metres in the viewer's frame: +x right, +y up, −z forward), `?campitch=<degrees>`
(negative looks down) and `?camfov=<vertical degrees>`; `?camera=clear` forgets it.

`quest-cameras.txt` from step 0 holds what Camera2 reports for each passthrough camera: its lens pose
(`android.lens.poseTranslation`, `android.lens.poseRotation`, `android.lens.poseReference`) and intrinsics
(`android.lens.intrinsicCalibration`). Send the file back: a developer turns it into those three values, and the next
session opens `/webxr.html?camoffset=…&campitch=…&camfov=…` once.

## 3. The headset editor

Open `https://<host>:<port>/xr-world.html?world=<slug>` in the Quest Browser and press Enter VR. Select a Thing with a
controller or a hand pinch, then rename and move it from the card (a controller can also use the thumbstick and grip),
and check that the edit is saved ([DEVICE_TEST_KIT.md](DEVICE_TEST_KIT.md)).

## What to send back

`quest-features.txt`, `quest-cameras.txt`, `quest-native.txt`, the console notes from step 2, and the date and build
for each.
