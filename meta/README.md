# Scan for Quest

Use this directory for the native Quest app. For the browser path, follow the [WebXR guide](../docs/targets/web-webxr.md). The [illustrated walkthrough](../docs/product/SCAN_A_ROOM.md#quest) shows the wrist panel, room preview and leftmost square for starting and saving.

## Start from the wrist panel

- **Pair.** Leave the computer’s **Sign in another device** tab open. Choose **Scan QR** at first launch or under **Settings** when signed out. If the invitation cannot be read, use **Enter code** and the eight letters. Check the server and approval prompt together. [Pairing walkthrough](../docs/targets/meta-quest.md#sign-in-and-scan) · [Panel checks](app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt)
- **Capture.** Set a wrist in **Settings**. For measured outlines, load the room before starting. Use the left square to start and confirm **Start + room** when the review appears. Check the frame and upload counts, then **Stop & save**. [Room controls](../docs/product/SCAN_A_ROOM.md#quest) · [Consent tests](app/src/test/java/com/companionintelligence/scan/quest/ScanConsentTest.kt)
- **Review.** Open the saved walk in the [editor](../desktop/README.md#review-a-saved-space). For a phone and headset comparison, follow [the shared floor marks](../docs/paired-room.md). A room code selects a destination. It cannot establish alignment. [Paired walk checks](../tests/mock-editor-paired-walks.spec.ts)

## Ask Companion on your wrist

1. Before starting a walk, open **Ask**. If your headset supports on-device English recognition, choose **Enable mic** to allow dictation. The permission prompt can pause the app, so Scan only offers it between walks. You can always use the presets or keyboard.
2. Sign in and start a scan. Open **Ask** on the main panel. Tap **Ideas** to draft a question based on current tags. For instance, a laptop suggests an office inventory. Tap again to cycle through [ten prompts](app/src/test/java/com/companionintelligence/scan/quest/WalkIdeasTest.kt). You can also choose **Inventory**, **Rescan** or **Dictate**. Review the draft and tap **Send** when ready.
3. Tap **Find** on a match to select a current box in **Scene**. If it disappeared, look again and retry. Use **Edit box** and **Undo** there to correct a live label or position. The assistant cannot change a box itself. **Guide rescan** shows the current capture guidance, including tracking loss and any suggested tag. **Stop & save** remains available during a request.
4. After an answer, **Follow up** prepares an editable question. Check it before pressing **Send**. If **Read aloud** is available, tap it to hear the answer using an installed offline English voice. **Stop voice** interrupts playback. Starting a new question also stops it.
5. **Cancel** stops waiting. A request already sent may have reached the server. Leave **Ask** with **Back** to clear the conversation. Use **Scene → Ask** for local questions about a selected tag. [Wrist controls and voice tests](app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt)

**Send** shares your question, up to two completed question and answer pairs, and a summary of the current view with your signed-in Scan server for processing with Companion Hub. The app clears this context when you leave Ask, the account or walk changes, or the tracking origin resets. Check your draft for private information before sending it.

The summary includes category and uncertainty counts, tracking status and a photo count. Plane counts require a reviewed room and current tracking. The app adds no photos, raw audio, coordinates, object IDs or custom tag names to the summary. The regular scan upload is separate. The local guide works without an assistant connection. [Request and history tests](app/src/test/java/com/companionintelligence/scan/quest/upload/LiveCompanionTest.kt)

### Find a tag without sending a question

During a walk, tap **Count tag** to count current tags. Tap again to cycle through the labels. Your selected object comes first, followed by uncertain and repeated labels. Use **Find chair** to inspect a chair, or type or dictate “Where are the chairs?” to bring up the same local action.

- A repeated label may refer to several objects or several sightings of one object. Use **Find** to check the boxes before relying on the count.
- If the count includes **uncertain** tags, tap **Guide**. Pause at a second angle with the whole object in view. **Find** in the guide favors a match that still needs verification. A tag can be uncertain because the label is weak or its position is unresolved. **Ideas** skips those tags when choosing a question.
- If a tag disappears, **Find** opens the guide. When tracking and the tag return, tap **Find** to inspect the current box. **Close guide** restores the answer. Editing the question clears actions from the old reply.

The [wrist flow tests](app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt) exercise these steps with simulated observations, including a walk without assistant access. Saved walks cannot supply a live match.

## Build and check the panel

With the Android dependencies and Robolectric images already cached, render the panel on the host from the repository root. This exercises the Android layout, touch callbacks and simulated replies. It cannot check optical alignment or physical hand tracking.

```sh
(cd meta && ./gradlew --offline :app:testDebugUnitTest -PuiScreensDir="$PWD/app/build/outputs/ui-screens")
```

In `meta/app/build/outputs/ui-screens`, compare `11j-ask-tracking-lost` with `11k-ask-tracking-recovered` for tracking recovery and `11l-ask-uncertain` with `11m-ask-verify` for a second view. The `11e` through `11i` Ask images cover a reply, a guided rescan, office and kitchen questions, and local inspection without Send.

The [wrist tests](app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt) render `11p-read-follow-up` and `11q-stop-voice` with a simulated reader. Check speech availability and audio on a headset before relying on playback.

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
| Ask Companion | [Request and response tests](app/src/test/java/com/companionintelligence/scan/quest/upload/LiveCompanionTest.kt), [wrist flow](app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt) | Try a walk with and without microphone access. Verify the draft, Find, live guidance, Cancel, and Stop while waiting. |
| Scene | [Box edits](app/src/test/java/com/companionintelligence/scan/quest/scene/BoxEditorTest.kt), [room capture](app/src/test/java/com/companionintelligence/scan/quest/scene/RoomCaptureTest.kt) | Tilt your head, check upright edges and compare the floor marks with [the second walk](../docs/paired-room.md). |

See [release packaging](../docs/targets/meta-quest.md#release-build) for signing and [listing copy](../docs/release/store-copy.md) for store text. A debug APK provides no evidence of store submission.
