# Scan for Quest

[0.2.10 build 44](../docs/release/README.md) is a private Quest candidate. Public release remains on hold for the 18+ requirement. Compare the [package check](../scripts/native/check-quest-apk.mjs) with the [wrist and room tests](../docs/targets/meta-quest.md) before headset QA.

Use this directory for the native Quest app. For the browser path, follow the [WebXR guide](../docs/targets/web-webxr.md). The [illustrated walkthrough](../docs/product/SCAN_A_ROOM.md#quest) shows the wrist panel, room preview and leftmost square for starting and saving.

## Start from the wrist panel

| Map loaded | Recording | Saved |
| --- | --- | --- |
| ![A local floor plan with two openings](../docs/images/screens/xr/quest/01i-mapped-room-ready.png) | ![Three frames queued with Stop and save at left](../docs/images/screens/scan-controls/quest.png) | ![Receipt with room planes and sync point saved](../docs/images/screens/scan-controls/quest-review.png) |

Read the wrist status before moving on. **Ready** means you can start. **REC** can include frames waiting to send. After stopping, look for **Saved** and check which parts were kept. The [native panel gallery](../docs/images/screens/xr/quest/README.md) includes the refusal, camera consent, incomplete sync, retry and tracking recovery states. These are Robolectric renders. The [browser headset editor](../docs/images/screens/xr/README.md#edit-a-room) uses separate controls.

**Settings → Scan mode → Change** cycles between Server, Local and Hybrid. [Choose where a walk is saved and test a private build](../docs/testing/ANDROID_SCAN_MODES.md). The pairing and upload steps below describe the server path.

- **Pair.** Keep **Sign in another device** open on your computer. **Scan QR** asks for camera access if needed. To sign in without the camera, choose **Enter code** for the eight letters or **Use phone** for Companion Account approval. Check the server and match the approval prompt. [Pairing walkthrough](../docs/targets/meta-quest.md#sign-in-and-scan) · [Panel checks](app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt)
- **Prepare.** Select **Enable camera** if prompted. For floor marks, choose **Allow room** when prompted. Once the camera and tracking are ready, the idle scanner automatically reads the saved Quest room with your permission. Check the outline. If there’s no map, choose **Space Setup**. These steps leave recording off. [Room setup tests](app/src/test/java/com/companionintelligence/scan/quest/RoomSetupTest.kt)
- **Capture.** Press the left square **Start scan**. Review the destination and choose **Start + room** for measured outlines or **Photos only** to skip the map and floor marks. Check the frame and upload counts, then choose **Stop & save**. [Room controls](../docs/product/SCAN_A_ROOM.md#quest) · [Consent tests](app/src/test/java/com/companionintelligence/scan/quest/ScanConsentTest.kt)
- **Recover an interrupted upload.** For a signed-in scan, return to the original account and server. Select **Retry save** or use **Details → Withdraw**. Check the confirmed photo count and room receipt before leaving. A walk interrupted before Stop can recover accepted photos only. If the walk’s Place or Area was deleted in the meantime, the walk is saved without it and the panel says **Check Place in editor**. If the server no longer has the walk, **Save as new** sends the photos still on the headset as a new scan. While your sign-in can’t be renewed, the walk goes on and its photos wait on the headset. [Restart and account checks](app/src/test/java/com/companionintelligence/scan/quest/upload/PendingWalkTest.kt) · [Withdrawal checks](app/src/test/java/com/companionintelligence/scan/quest/upload/WithdrawalsTest.kt)
- **Scan as a guest.** On a server that accepts anonymous uploads, choose **Live only** to skip recovery. For a protected copy of pending uploads, stop casting, choose **Get code**, write down all 12 digits privately and press **I saved it** before granting consent. The code works only for this walk, installation and server. If raw dataset recording is enabled, **Raw + live** saves a separate unencrypted copy. **Get code** skips that recording for this walk. [Guest controls](app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt) · [Guest recovery tests](app/src/test/java/com/companionintelligence/scan/quest/upload/PendingWalkTest.kt)
- **Recover a guest scan.** On the same headset, stay signed out and save the original server address including its path. Open **Settings → Recover guest scan**, enter the code and choose **Recover**. Choose **Retry save** to send the remaining photos or **Details → Withdraw** to discard the pending copy and request deletion. An outstanding withdrawal resumes when you recover it. Losing the code, clearing app data or switching to a different installation prevents recovery. [Restart tests](app/src/test/java/com/companionintelligence/scan/quest/upload/PendingWalkTest.kt) · [Withdrawal tests](app/src/test/java/com/companionintelligence/scan/quest/upload/WithdrawalsTest.kt)
- **Identify in Server mode.** During a walk, pinch a detected object (or click it with a controller) and your Scan server's vision model, which may be on another computer, names it, with one fact, on a card by the object. It asks first, sends a picture of the object and what is around it, and sends nothing when a person or a hand is detected in it; the check can miss one. Without the server the box keeps its own label. [Crop checks](app/src/test/java/com/companionintelligence/scan/quest/capture/ObjectCropTest.kt) · [Request tests](app/src/test/java/com/companionintelligence/scan/quest/upload/ObjectDescriberTest.kt) · [Consent tests](app/src/test/java/com/companionintelligence/scan/quest/ScanConsentTest.kt)
- **Review.** Open the saved walk in the [editor](../desktop/README.md#review-a-saved-space). For a phone and headset comparison, follow [the shared floor marks](../docs/paired-room.md). A room code selects a destination. It cannot establish alignment. [Paired walk checks](../tests/mock-editor-paired-walks.spec.ts)

The [Quest 3 field record](../docs/targets/meta-quest.md#status) covers an earlier photo and pose upload. Repeat [wrist input, live labels, voice and saved room checks](../docs/testing/FIRST_RUN_QUEST_3.md) on each candidate. Keep a separate result for Quest Browser.

## Hands and controllers

Raise your left wrist and operate the panel with your right hand. On the main screen or in Settings, **Right hand** moves the menu to your right wrist. **Left hand** moves it back. **Help** opens a practice screen and **Back** returns to where you started. In **Settings → Menu wrist**, the check mark shows the saved side. While using MX Ink, the pen hand stays free and the quick switch is disabled.

Tap the **anchor** at the upper right to keep the menu in place. Either hand can touch the locked menu. Tap the highlighted anchor again or select a wrist to bring it back. The lock clears when you move more than 1.25 m from the panel, open the QR reader, pause the app, recenter or change tracking origins.
 During a walk you can look down or rest your wrist. The [panel](app/src/test/java/com/companionintelligence/scan/quest/HandPanelTest.kt) stays near its last position while it’s in reach. Raise your wrist to bring it back. Room review comes forward for a separate choice. Sign-in sits lower to leave the QR visible. **Settings → Controls** shows the guide and labels beside raised controllers.

[Settings](app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt) lists the setting, current value and action in columns. Choose **Manage** beside **Account** to sign out. **Server** stays at the bottom and jumps to the wide address field. After **Save** or **Clear**, check **In use** before starting a scan. This line shows which server receives the photos.

<img src="../docs/images/screens/scan-controls/quest-controls.png" width="510" alt="Controls guide for Quest showing X, B, Y, A, trigger, pinch and double thumb gestures">

| Action | Controller | Hand |
| --- | --- | --- |
| Choose a button | Aim and pull the trigger | Tap it or point and pinch |
| Start from the main panel | Left X | Swipe thumb forward twice |
| Include mapped outlines on review | Release and hold right A | Choose **Start + room** |
| Place a floor mark | A or the pointing trigger | Pinch at a **Ready** ring and release |
| Open Ask from the main panel | Left Y | Tap thumb against index finger twice |
| Stop and review the save | Right B | Swipe thumb back twice |

To try gestures without starting a scan, open **Settings → Controls**. The **Practice** panel shows which thumb movement it detected. Keep your free hand clear of the wrist panel and release between movements. Return to the main panel to use the shortcuts.

For [hand shortcuts](app/src/test/java/com/companionintelligence/scan/quest/HandShortcutsTest.kt), stay on the main panel. Make a loose fist with your free hand away from the menu. Swipe or tap your thumb twice on your curled index finger within 0.9 seconds. Shortcuts require compatible hand tracking and pause during floor marking and review. Use the buttons if gestures are unavailable. Opening Ask leaves the question unsent.

**Sync point** needs two spots on the same measured floor. Point with your free hand. When the ring says **Ready**, [pinch thumb to index finger](app/src/test/java/com/companionintelligence/scan/quest/HandPinchTest.kt) and release fully. Repeat at least 60 cm away in the same order as the other device. Look for **Sync point set** and the [1 → 2 line](app/src/test/java/com/companionintelligence/scan/quest/scene/SyncGuideTest.kt).

At a [mapped doorway](app/src/test/java/com/companionintelligence/scan/quest/scene/SceneGraphTest.kt), Scan can keep the last visible in-room tags on screen for up to nine seconds if you stay within 35 cm of the opening. These are previews. When you return, Scan checks the map, mesh and tracking session before restoring eligible tags. Moving into another room or losing tracking clears the preview.

**Stop & save** pauses new photos if the mapped walk lacks a complete pair. At **Photos paused**, choose **Resume to mark floor** or **Resume to mark 2** to finish the pair. **Resume scan** lets you keep scanning. **Save without sync** or a fresh B press once the buttons are active keeps the walk separate. [Stop and resume tests](app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt)

After the server confirms the save, choose **Review** to see recent tagged frames on the headset. Select an object to read its details. If there are no local samples, the button stays **Scene**. Open the web editor to inspect the saved photos. Starting the next walk clears this local history.

<img src="../docs/images/screens/scan-controls/quest-review.png" width="510" alt="Sample Quest receipt showing the room and sync point saved, with Review beside Start scan">

## Ask Companion on your wrist

Once signed in, use **Settings → AI model → Choose** or **Ask → AI model**. The list comes from your Scan server. The selected model applies to this app session and clears on sign-out or a server change. If it disappears, refresh and choose again. Scan will not silently switch an explicit choice to another model. Local guidance stays available.

1. Before starting a walk, open **Ask**. If your headset supports on-device English recognition, choose **Enable mic** to allow dictation. The permission prompt can pause the app, so Scan only offers it between walks. You can always use the presets or keyboard.
2. Sign in and start a scan. Open **Ask** on the main panel. Tap **Ideas** to draft a question based on current tags. For instance, a laptop suggests an office inventory. Tap again to cycle through [ten prompts](app/src/test/java/com/companionintelligence/scan/quest/WalkIdeasTest.kt). You can also choose **Inventory**, **Rescan** or **Dictate**. Review the draft and tap **Send** when ready.
3. Tap **Find** on a match to select a current box in **Scene**. If it disappeared, look again and retry. Use **Edit box** and **Undo** there to correct a live label or position. The assistant cannot change a box itself. **Guide rescan** shows the current capture guidance, including tracking loss and any suggested tag. **Stop & save** remains available during a request.
4. After an answer, **Follow up** prepares an editable question. Check it before pressing **Send**. If **Read aloud** is available, tap it to hear the answer using an installed offline English voice. **Stop voice** interrupts playback. Starting a new question also stops it.
5. **Cancel** stops waiting. A request already sent may have reached the server. Leave **Ask** with **Back** to clear the conversation. Use **Scene → Ask** for local questions about a selected tag. [Wrist controls and voice tests](app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt)
6. After **Stop & save**, wait for confirmation and open **Ask** again. **Inventory** and **Summary** draft questions about the last saved walk. **Clear chat** clears your questions and answers. Live guidance requires a new walk. The headset keeps the counts at Stop in memory for the same signed-in walk, consent and tracking origin. Guest walks, recovered uploads and incomplete saves are excluded. [Saved walk checks](app/src/test/java/com/companionintelligence/scan/quest/upload/SavedAskTest.kt)

To check a second camera angle, select a box or mapped surface in **Scene**, open **Ask**,
choose **Rescan** and tap **Ask locally**. **Wrist guide** clears chat and keeps the pin on the
main panel. If the area is clear, keep the target in view and shift the camera toward the
suggested side. The [guide](app/src/main/java/com/companionintelligence/scan/quest/scene/PinnedRescan.kt)
follows a shift to either side and checks for known obstructions. It cannot tell whether a path
is safe. If neither side looks clear, stop the guide. Hold steady when prompted.
After a side photo is saved, the normal sweep prompts return. **Ask → Check view → Ask locally** checks the original target. **Stop guide**
clears the pin and leaves the scan running. A calibrated side photo confirms framing only.
The native Quest client does not measure depth from that photo.

**Send** shares your question, up to two completed question and answer pairs, and a summary of the current view or last saved walk with your signed-in Scan server for processing with Companion Hub. The app clears recent chat when you leave Ask, the account or walk changes, or the tracking origin resets. Check your draft for private information before sending it.

The summary includes category and uncertainty counts, tracking status and a photo count. Plane counts require a reviewed room and tracking at the time of the observation. The app adds no photos, raw audio, coordinates, object IDs or custom tag names to the summary. The regular scan upload is separate. The local guide works without an assistant connection. [Request and history tests](app/src/test/java/com/companionintelligence/scan/quest/upload/LiveCompanionTest.kt)

The [web scanner’s previous-view comparison](../docs/operations/SCENE_COMPANION.md#compare-live-counts) uses a different request. The native wrist sends one summary and recent exchanges. Use [saved scan review](../desktop/README.md#review-a-saved-space) to compare two finished walks.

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

### Optional error reports

In a configured build, open **Settings → Privacy & notices** to share error codes with Sentry. Sharing starts off. Enable or disable it independently of room sharing on each headset. Sentry receives an error category, build and timestamp. Like other network services it also receives the connection IP. The [diagnostics tests](app/src/test/java/com/companionintelligence/scan/quest/QuestDiagnosticsTest.kt) check that reports omit scan content, raw errors and account information.

Set `SENTRY_DSN` to the public Sentry Cloud project DSN before building, or configure the same repository variable for the [Quest release workflow](../.github/workflows/quest-release.yml). Leave it empty to omit the setting and disable reporting. Never supply an API token. Events cover camera, tracking, upload, save and room failures. The app drops pending reports when reporting is switched off. Confirm the submitted privacy disclosures cover this option before release.

### Build checks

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
