# Check the scanner controls

Use this checklist with [Scan a room](../product/SCAN_A_ROOM.md). It covers the [mobile and desktop layout](https://github.com/companionintelligence/Companion-Scan/pull/535) and [XR panels](https://github.com/companionintelligence/Companion-Scan/pull/536). Each unchecked box is a test to run on the candidate build.

## Repeatable checks

Run from the repository root with the [test dependencies](TEST_INFRA.md) installed. The browser tests use isolated mock servers. Run the Android command with the [Quest build prerequisites](../targets/meta-quest.md#build) installed.

```sh
node --test tests/unit/node/phone_sync.test.ts tests/unit/node/phone_sync_roundtrip.test.ts \
  tests/unit/node/footprint_finish.test.ts tests/unit/node/shared_room.test.ts
TEST_BOX_PROJECTS=chromium-mock npm run test:box -- \
  tests/mock-qr-sign-in.spec.ts tests/mock-xr-browser-sign-in.spec.ts \
  tests/mock-native-ar.spec.ts tests/mock-footprint-desktop.spec.ts \
  tests/mock-reanchor.spec.ts tests/mock-editor-paired-walks.spec.ts \
  tests/mock-webxr-session-panel.spec.ts tests/mock-xr-world.spec.ts
(cd meta && ./gradlew :app:testDebugUnitTest)
```

Use [the device kit](DEVICE_TEST_KIT.md) for preflight. Test one non-sensitive room with two recognisable floor spots. Keep QR codes, room codes, account details, private pictures and logs out of the repository.

## Capture pass

- [ ] **Pairing.** Enlarge a QR and check the letters are unchanged. Decline a request, then approve a fresh one after matching both screens. Confirm the intended account and server on the device. Try code entry with camera access denied. [Pairing cases](../../tests/mock-qr-sign-in.spec.ts) and [browser fallback](../../tests/mock-xr-browser-sign-in.spec.ts).
- [ ] **iOS and Android.** On each native camera, try portrait, landscape and a short display. Check the whole picture, visible suggestions and reachable controls. The timer and red dot stay out of the phone layout. Use a screen reader to check the elapsed time. In portrait the map runs alongside the action column. Open it, check the scale and watch counts refresh. Test a missing ceiling and unavailable planes separately. [Native preview cases](../../tests/mock-native-ar.spec.ts).
- [ ] **Desktop browser.** Check the lower-left map and grouped lower-right actions at 1280 × 800. Open the map, Things and More with Enter. Escape should return focus to the opener. **Finish → Keep scanning** should return focus to Finish. [Keyboard test](../../tests/mock-footprint-desktop.spec.ts).
- [ ] **Quest.** Test each wrist against a light wall and a dark corner. Check readable text, visible focus and pressed feedback without target movement. Tap the left square, then repeat with X. Check consent still requires a separate choice. Test **Photos only** and **Start + room** on separate walks. Check the preview and full **Room map** against the physical corners. Where the grid is visible, compare two dot intervals with one measured metre. [Panel tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt) and [Quest checklist](FIRST_RUN_QUEST_3.md).
- [ ] **WebXR.** Record the browser and runtime on [Quest](FIRST_RUN_QUEST_3.md), [PICO](FIRST_RUN_PICO_4_PRO.md) or [XREAL](FIRST_RUN_XREAL_AURA.md). Log denied or unsupported capabilities separately. Where immersive capture starts, test ray focus, a disabled action, trigger and pinch. Check **Finish & exit** returns to review. In the headset editor, move a test marker, undo and reload. [Panel](../../tests/mock-webxr-session-panel.spec.ts) and [editor](../../tests/mock-xr-world.spec.ts) cases.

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
