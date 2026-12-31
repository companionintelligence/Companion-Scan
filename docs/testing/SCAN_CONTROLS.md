# Check the scanner controls

[Device comparison](../product/DEVICE_PARITY.md) · [Touch layouts](../ui-flow/README.md#phone-and-tablet) · [Headset states](../images/screens/xr/README.md) · [Editor sizes](../images/screens/editor/README.md)

Repeat [the editor checks](../../tests/mock-guide-layout.spec.ts) at 320 × 568 and 568 × 320. Select a visit, switch views, ask about a draft and return by keyboard. Verify that the time stays visible during review, the plan stays clear of its instructions and ending access removes the room name.

Use this checklist with [Scan a room](../product/SCAN_A_ROOM.md). It covers the [mobile and desktop layout](https://github.com/companionintelligence/Companion-Scan/pull/535) and [XR panels](https://github.com/companionintelligence/Companion-Scan/pull/536). Each unchecked box is a test to run on the candidate build.

## Repeatable checks

Run from the repository root with the [test dependencies](TEST_INFRA.md) installed. The browser tests use isolated mock servers. Run the Android command with the [Quest build prerequisites](../targets/meta-quest.md#build) installed. On Windows, run the last command, a C++ test, in Git Bash with `CXX` naming a compiler that builds Windows programs.

```sh
node --test tests/unit/node/phone_sync.test.ts tests/unit/node/phone_sync_roundtrip.test.ts \
  tests/unit/node/footprint_finish.test.ts tests/unit/node/shared_room.test.ts
TEST_BOX_PROJECTS=chromium-mock npm run test:box -- \
  tests/mock-qr-sign-in.spec.ts tests/mock-xr-browser-sign-in.spec.ts \
  tests/mock-native-ar.spec.ts tests/mock-footprint-desktop.spec.ts \
  tests/mock-reanchor.spec.ts tests/mock-editor-paired-walks.spec.ts \
  tests/mock-webxr-session-panel.spec.ts tests/mock-xr-world.spec.ts
(cd meta && ./gradlew :app:testDebugUnitTest)
sh meta/app/src/test/cpp/run_hand_input_test.sh
```

Use [the device kit](DEVICE_TEST_KIT.md) for preflight. Test one non-sensitive room with two recognisable floor spots. Keep QR codes, room codes, account details, private pictures and logs out of the repository.

## Capture pass

- [ ] **Pairing.** Enlarge a QR and check the letters are unchanged. Decline a request, then approve a fresh one after matching both screens. Confirm the intended account and server on the device. Try code entry with camera access denied. [Pairing cases](../../tests/mock-qr-sign-in.spec.ts) and [browser fallback](../../tests/mock-xr-browser-sign-in.spec.ts).
- [ ] **iOS and Android.** On each native camera, try portrait, landscape and a short display. Check the whole picture, visible suggestions and reachable controls. The timer and red dot stay out of the phone layout. Use a screen reader to check the elapsed time. In portrait the map runs alongside the action column. Open it, check the scale and watch counts refresh. Test a missing ceiling and unavailable planes separately. [Native preview cases](../../tests/mock-native-ar.spec.ts).
- [ ] **Desktop browser.** Check the lower-left map and grouped lower-right actions at 1280 × 800. Open the map, Things and More with Enter. Escape should return focus to the opener. **Finish → Keep scanning** should return focus to Finish. [Keyboard test](../../tests/mock-footprint-desktop.spec.ts).
- [ ] **Quest access.** With camera access unset, try **Use phone** or **Enter code**. Confirm sign-in alone never prompts for the camera. Try **Scan QR** and **Enable camera** separately. Grant camera access and check recording stays off. Decline **Allow room** and try **Photos only**. With spatial access, verify the saved Quest room loads automatically while idle. Check **Hide room** persists and **Space Setup** waits for a choice. [Setup tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/RoomSetupTest.kt) · [Quest checklist](FIRST_RUN_QUEST_3.md)
- [ ] **Quest panel.** Test both wrists against a light wall and a dark corner. Check text, focus and pressed feedback. Start from the left square and repeat with X. Check consent needs a fresh choice. On a **Start + room** walk, compare the preview and full **Room map** with physical corners. Where the grid is visible, compare two dot intervals with one measured metre. [Panel tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt)
- [ ] **Quest wrist.** Look down, rest the wrist and briefly hide it. Keep the panel in reach and check it stays parked through small head movements. Check either hand can tap detached controls, a held press keeps the target steady, and raising the wrist brings the panel back smoothly. [Placement tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/HandPanelTest.kt)
- [ ] **Quest practice.** Open **Settings → Controls** and try each double gesture with your free hand. Check feedback after the first and second movements, then try waiting longer than 0.9 seconds. Verify practice cannot start or stop a walk or open Ask. Swap wrists and repeat. Check the first gesture after leaving practice starts a new pair.
- [ ] **Quest doorway.** Record a stable tag beside a mapped door. Step just over the threshold (within 35 cm of the opening) for six seconds. Check that the last visible in-room tag stays in position during the gap. Return and check that the same tag recovers once. Repeat after more than nine seconds and after switching rooms. Check that neither restores an old tag without new evidence. [Room recovery tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/SceneGraphTest.kt)
- [ ] **Quest shortcuts.** Open **Settings → Controls**. Verify X/Y labels follow the left controller and A/B the right, then disappear on exit. Try X to start, Y to open Ask and B to stop. On supported hands, make a loose fist away from the menu on Main. Swipe your thumb along the curled index finger twice forward to start or twice back to stop. Tap twice to open Ask without sending. Check a single swipe, held gesture, tracking loss or switching hands cannot complete a shortcut. Repeat during marking and review to check thumb shortcuts are disabled. [Gesture tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/HandShortcutsTest.kt)
- [ ] **Quest floor marks.** Try pointing through the wrist, behind a mapped wall, at the wrong floor and within 60 cm of mark 1. No invalid second mark should stick. At **Ready**, pinch thumb to index finger. Hold and move the pointer to check it places only one mark. Release fully, then try A and the pointing trigger separately. Verify both map numbers and the direction. Start a redo and cancel it. The original pair should survive. [Pinch tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/HandPinchTest.kt) · [Floor checks](../../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/SyncGuideTest.kt)
- [ ] **Quest Stop.** On a mapped walk without marks, try **Stop & save**, B and the double back swipe separately. Verify **Photos paused** prevents new photos while existing uploads may finish. Test **Resume scan** and **Resume to mark floor**. Stop with only mark 1, briefly lose floor tracking and verify placement waits for tracking. **Resume to mark 2** must keep mark 1. A held B or another gesture cannot confirm. After the buttons activate, try **Save without sync** and a fresh B press on separate walks. Check complete pairs and **Photos only** skip this prompt. Compare server receipts for planes, position and direction. Test app pause and tracking reset separately. [Frame tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/capture/CaptureGatesTest.kt) · [Stop tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt)
- [ ] **Quest Review.** During a paused save, return to a floor with a previously completed pair. Verify **Save with sync** appears and new photos stay paused. After a confirmed save with local tags, open **Review**, choose an object and check its details against the photo in the editor. Check the [sample receipt](../images/screens/scan-controls/quest-review.png).
- [ ] **WebXR.** Record the browser and runtime on [Quest](FIRST_RUN_QUEST_3.md), [PICO](FIRST_RUN_PICO_4_PRO.md) or [XREAL](FIRST_RUN_XREAL_AURA.md). Log denied or unsupported capabilities separately. Where immersive capture starts, test ray focus, a disabled action, trigger and pinch. Check **Finish & exit** returns to review. In the headset editor, move a test marker, undo and reload. [Panel](../../tests/mock-webxr-session-panel.spec.ts) and [editor](../../tests/mock-xr-world.spec.ts) cases.

## Ask during capture

- [ ] **Inspect a tag.** Find a known label, check a second angle and inspect a weak match. Record the observed count, duplicates and uncertainty separately from the number physically present. [Live guide](../../tests/mock-rescan-guide.spec.ts) · [Quest controls](../../meta/README.md#ask-companion-on-your-wrist)
- [ ] **Compare views on the web scanner.** Follow [the two-question example](../operations/SCENE_COMPANION.md#compare-live-counts) while tracking, then repeat after closing the panel and after a tracking gap. Confirm a new question is needed before comparison. [Client cases](../../tests/mock-rescan-guide.spec.ts)
- [ ] **Verify voice separately.** Try typing without microphone access. When supported, review a dictated draft before sending. Interrupt playback, then start a new question. Log recognition and speaker output separately. [Speech cases](../../tests/mock-scene-companion.spec.ts) · [Rehearsal](ASK_SPATIAL_REHEARSAL.md)

## Verify the saved room

- [ ] **Sync.** Join one Place with a separate room code. Try a second point closer than 60 cm. Verify the phone blocks it. Mark A then B about two metres apart on each device. Check the arrow against the same doorway. [Phone guide](../../tests/mock-native-ar.spec.ts) and [room join](../../tests/unit/node/shared_room.test.ts).
- [ ] **Tracking loss.** On a separate test pass, check the warning when the floor changes. Redo the marks or explicitly save separately. For a shift in a calibrated browser walk, try saving the first part and lining up again. If Quest reports a reset, verify the floor before starting over. [Shift cases](../../tests/mock-reanchor.spec.ts), [phone save after resets](../../tests/unit/node/phone_sync_roundtrip.test.ts) and [Quest room tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/RoomCaptureTest.kt).
- [ ] **Save.** On the phone, check **Sync point ready** before saving with the point. On Quest use **Stop & save** or B. Confirm the Place, planes and sync point separately in [Capture status](../paired-room.md). On a disposable phone test walk, retry a refused save from **Scans on this phone** and check there is one server copy. [Retry cases](../../tests/mock-native-ar.spec.ts).
- [ ] **Review.** Compare saved floor outlines, heading and camera paths. Check a photo tag against its image. Confirm a stale mark keeps combination disabled. For a verified pair of models, inspect the overlay and export the combined GLB. Reopen both originals. [Photo tags](../../tests/mock-editor-frame-tags.spec.ts) and [comparison cases](../../tests/mock-editor-paired-walks.spec.ts).

## Record one result per target

| Build and commit | Device, OS and runtime | Mock, emulator or physical | Check | Expected and observed | Pass, fail, blocked or skipped |
|---|---|---|---|---|---|
| | | | | | |

For accuracy measurements record the tape length, measured length and difference for at least two walls. Use [house validation](HOUSE_VALIDATION.md) for the full protocol. A passed layout test says nothing about physical tracking, depth, headset contrast or store readiness.
