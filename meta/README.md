# Scan for Quest

Use this directory for the native Quest app. For the browser path, follow the [WebXR guide](../docs/targets/web-webxr.md). The [illustrated walkthrough](../docs/product/SCAN_A_ROOM.md#quest) shows the wrist panel, room preview and leftmost square for starting and saving.

## Build and check the panel

Install the [Android and JDK prerequisites](../docs/targets/meta-quest.md#build). From the repository root run

```sh
(cd meta && ./gradlew :app:testDebugUnitTest :app:assembleDebug)
```

Find the debug APK at `meta/app/build/outputs/apk/debug/app-debug.apk`. Follow the [Quest 3 checklist](../docs/testing/FIRST_RUN_QUEST_3.md) to test an installation. Keep a separate [test record](../docs/testing/SCAN_CONTROLS.md) for each headset and build.

| Check | Automated reference | Verify in passthrough |
|---|---|---|
| Panel | [Glass and button states](app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt), [placement](app/src/test/java/com/companionintelligence/scan/quest/HandPanelTest.kt) | Switch wrists, aim, press and read the text over light and dark backgrounds. |
| Pairing | [Invitation handling](app/src/test/java/com/companionintelligence/scan/quest/auth/WebPairingTest.kt) | Keep the QR visible and compare both screens before approval. |
| Start and save | [Consent](app/src/test/java/com/companionintelligence/scan/quest/ScanConsentTest.kt), [shortcuts](app/src/test/java/com/companionintelligence/scan/quest/StopShortcutTest.kt) | Check both sharing choices on separate walks, then verify what reached the server. |
| Scene | [Box edits](app/src/test/java/com/companionintelligence/scan/quest/scene/BoxEditorTest.kt), [room capture](app/src/test/java/com/companionintelligence/scan/quest/scene/RoomCaptureTest.kt) | Tilt your head, check upright edges and compare the floor marks with [the second walk](../docs/paired-room.md). |

See [release packaging](../docs/targets/meta-quest.md#release-build) for signing and [listing copy](../docs/release/store-copy.md) for store text. A debug APK provides no evidence of store submission.
