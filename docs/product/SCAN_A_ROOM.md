# Scan a room and check the result

Try one room first. Pick a floor corner and a second, easy-to-find spot about two metres away. If you use a second device, use those spots in the same order. The first gives the scans a common starting point and the second sets the direction.

[Phone](#phone) · [Tablet](#tablet) · [Quest](#quest) · [Browser](#browser) · [Check the save](#check-the-save) · [Compare walks](#compare-walks)

The pictures show test scenes and example data from the [display checks](../testing/SCAN_CONTROLS.md). A fixture can show where to tap. It cannot tell you how well the camera tracks or recognises objects.

## Before you start

1. **Sign in if required.** On a computer signed in to your Scan server, open **Sign in another device** (`/pair.html`). Keep that tab open. **Enlarge QR code** keeps the invitation. On the phone open Companion Scan and choose **Scan sign-in QR** to read it, or choose **Scan QR** on Quest. On a returning Quest, look under **Settings** when signed out. On a [Companion Hub](../operations/COMPANION_HUB.md#how-the-apps-reach-scan-on-a-hub) you need no computer. Choose **Sign in with Companion Account** on the phone or **Use phone** on Quest, then skip step 2.
2. **Check the request.** For **Quick approval**, match the six digits before approving on the computer. For **Scan server** or **CI-Portal**, follow the link and compare the letters. If the camera cannot read the QR, use the eight letters below it. Generate a fresh invitation for each device. See [pairing checks](../../tests/mock-qr-sign-in.spec.ts) and [Quest sign-in](../targets/meta-quest.md#sign-in-and-scan).
3. **Optional shared room.** For a phone and Quest together, use the same server and account. On the phone open **More ways to scan** beside **Scan a room**, choose **Start or join a room → Start room**, select the Place and choose **Get room code**. On Quest open **Settings → Join room** and check the destination before continuing. These eight **digits** select a room for one walk. You still need both floor marks for alignment. See [room codes](../paired-room.md) and [join tests](../../tests/unit/node/shared_room.test.ts).

**Scanning alone?** Check the server and select the Place on Home. Choose **Scan a room**. A room code is for joining a shared walk. If sign-in is disabled, skip pairing. [Home tests](../../tests/mock-footprint-home.spec.ts) · [Server settings](../../tests/mock-footprint-settings.spec.ts)

**Need one detail?** Use [Quick capture](../ui-flow/README.md#quick-capture) for a marked photo or note. For a room plan, start a walk instead. [Capture and receipt tests](../../tests/mock-quick-capture.spec.ts)

## Phone

**Already paired?** Open **Settings → Account** to scan a new sign-in QR, enter a code, or switch accounts. You can cancel a switch before approving it. For the current Place itself, use the **Details** tab on Home. [Account screen](../images/screens/current/account.png) · [Account checks](../../tests/mock-pair-entry.spec.ts) · [Place menu](../../tests/mock-footprint-settings.spec.ts)

<table>
  <tr>
    <td width="35%" valign="top"><img src="../images/screens/scan-controls/phone.png" width="270" alt="Simulated room on a phone with floor guidance, Your path so far, shutter, Things and Finish"></td>
    <td valign="top">
      <p><strong>Start with the floor.</strong> Start a room walk and move the phone slowly from side to side. For reconstruction, check <strong>More → Photos for 3D</strong> and review where the images will go before enabling it.</p>
      <p><strong>Set the direction.</strong> Where <strong>Sync point</strong> is available, aim the ring at your first spot. Tap when the ring is ready. Aim at the second spot at least 60 cm away, then tap again. Look for <strong>Sync point set</strong>. If you see <strong>Floor changed</strong>, redo the first point on the new floor.</p>
      <p><strong>Read the map.</strong> Here the guidance sits over the test scene. On a <a href="../images/screens/current/camera.png">shorter native preview</a> it fits below the picture. Tap the map at left to enlarge it. <strong>Your path so far</strong> shows the route when no surface counts are available. In the <a href="../images/screens/current/coverage.png">floor map example</a>, <strong>Ceiling 0</strong> is a cue to tilt up and pause. Screen readers can announce elapsed time.</p>
      <p><strong>Check a label.</strong> Open <strong>Things</strong> to review suggestions. The shutter appears for manual photos. In <a href="../images/screens/current/landscape.png">landscape</a>, look for the controls to the right of the camera.</p>
    </td>
  </tr>
</table>

**Ask during a walk.** Tap the green orb. Try **Find a tag** or say which tag you want in the question, for example “Highlight the desk.” Look for rings around the matching sightings. Use **Guide rescan** for coverage help. [See a simulated example](../images/screens/current/README.md#ask-find-and-verify) · [Walk rehearsals](../../tests/mock-companion-rehearsal.spec.ts)

**Check a count.** Keep Ask open after a connected inventory answer. Take a second angle and [compare the views](../operations/SCENE_COMPANION.md#compare-live-counts). Check flagged tags and possible duplicates yourself. If tracking drops, first ask a new question. [Comparison and tracking tests](../../tests/mock-rescan-guide.spec.ts)

[Camera and floor guide tests](../../tests/mock-native-ar.spec.ts) · [Shutter and guidance](../../tests/mock-footprint-camera.spec.ts) · [Walk options](../../tests/mock-footprint-walk.spec.ts)

## Tablet

Choose a Place and open **Rooms**. Tap a marker to identify an object or open **Things** for the list by room. To scan from a video or join a shared room, use the arrow beside **Scan a room**. On **Finish**, check the room name before rotating. Confirm the name stayed in place, then choose **Save room**. [Phone and tablet checks](../ui-flow/README.md#phone-and-tablet) · [Tablet resize and save test](../../tests/mock-ui-mobile.spec.ts)

| Choose a capture method | Check the name | Rotate and save |
| --- | --- | --- |
| [![Tablet Home with More ways to scan expanded](../ui-flow/tablet/glance-ways.png)](../ui-flow/tablet/glance-ways.png) | [![Study on the portrait Finish card](../ui-flow/tablet/02-finish.png)](../ui-flow/tablet/02-finish.png) | [![Study remains in the name field after rotation](../ui-flow/tablet/03-finish-landscape.png)](../ui-flow/tablet/03-finish-landscape.png) |

For other layouts, see the [Android emulator and WebKit examples](../images/screens/devices/README.md).

## Quest

<img src="../images/screens/scan-controls/quest.png" width="510" alt="Quest wrist panel with 39 frames sent, 3 queued, a measured room preview and the red Stop and save square at left">

1. **Find the menu.** Raise your left wrist and use your right hand to tap or point and pinch. Choose **Settings → Right wrist** to swap. If you rest your wrist during a walk, the [panel parks nearby](../../meta/app/src/test/java/com/companionintelligence/scan/quest/HandPanelTest.kt). Raise your wrist to bring it back. **Settings → Controls** shows [controller labels and loose fist shortcuts](../../meta/README.md#hands-and-controllers).
2. **Check the floor.** Choose **Enable camera** if prompted. For floor marks, choose **Allow room** if asked for spatial access. Once tracking and the camera are ready, the [idle scanner loads the saved Quest map automatically](../../meta/app/src/test/java/com/companionintelligence/scan/quest/RoomSetupTest.kt). If there’s no map, choose **Space Setup**. Check that the outline fits the room.
3. **Start the walk.** Press **Start scan** at far left or press **X**. Review the server. Choose **Start + room** to share measured outlines at save. Mesh sharing has its own choice. **Photos only** leaves out the map, mesh and sync point.
4. **Match two spots.** With the room included, choose **Sync point**. Point your free hand at the first floor spot. When the ring says **Ready**, pinch thumb to index finger and release fully, or press **A** or the trigger. Repeat at least 60 cm away on the same floor, in the same order as on your phone. Check **Sync point set** and the line between 1 and 2.
5. **Check your position.** Open **Room map** to compare your location with the walls. Where space allows, the [small grid dots](../../meta/app/src/main/java/com/companionintelligence/scan/quest/RoomMapView.kt) are half a metre apart. If the outline cuts through the room, finish this walk and redo Space Setup before the next one.
6. **Check an object.** Walk around it and pause at a second angle. Aim at its label and pinch or pull the trigger. Use **Scene** to inspect objects and planes, or **Edit box** to adjust a selection. Treat the box as an estimate. Use measured outlines for room dimensions.
7. **Finish.** Choose **Stop & save** or press **B**. If either mark is missing on a mapped walk, [new photos pause](../../meta/app/src/test/java/com/companionintelligence/scan/quest/capture/CaptureGatesTest.kt). Choose **Resume to mark floor** or **Resume to mark 2** to finish the pair. Choose **Resume scan** to keep walking, or **Save without sync** to keep the walk separate. For a paired walk, wait for confirmation that the room and point were saved.
8. **Review.** After the save, choose **Review** if you have tagged frames. Select an object to read its details. Open the saved walk in the web editor for the photos and floor plan.

For local inspection use **Ask → Count tag** and **Find**. For a connected answer, review an **Ideas** draft before **Send**. Dictation and playback depend on installed speech services. [Wrist walkthrough and tests](../../meta/README.md#ask-companion-on-your-wrist)

[Wrist and box controls](../targets/meta-quest.md#wrist-controls-and-object-boxes) · [Panel checks](../../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt) · [Room capture checks](../../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/RoomCaptureTest.kt)

## Browser

| Desktop web scanner | Immersive WebXR panel |
|---|---|
| ![Desktop test scene with coverage at lower left and actions grouped at lower right](../images/screens/scan-controls/browser.png) | ![WebXR panel showing guidance, Things, Sync point and Finish and exit](../images/screens/scan-controls/webxr.png) |
| Use the map at lower left. Open **Things** at lower right or **More** at the top. Press Escape to return to the control that opened the panel. The [installed desktop app](../../desktop/README.md) is for editing and viewing. | In a supported headset browser, point and pinch or use the trigger. **Finish & exit** returns you to the browser to review and save. Available actions depend on the session. |

If the headset reports **Preview only**, check for missing camera images before expecting photo tags. Record a simulated room, a tracking preview and an actual capture separately. [PICO preview tests](../../tests/mock-pico-webxr.spec.ts) · [WebXR setup](../targets/web-webxr.md)

[Desktop keyboard checks](../../tests/mock-footprint-desktop.spec.ts) · [WebXR panel checks](../../tests/mock-webxr-session-panel.spec.ts) · [Headset browser sign-in](../../tests/mock-xr-browser-sign-in.spec.ts)

## Choose a model in Ask Companion

Sign in to Scan, then open **Ask Companion → AI model**. Leave **Server default** selected or choose a model your server offers. You can review your question before sending it. In the editor, first open a Place you can edit. A shared edit link by itself uses the server default.

| Where you are | How to choose | What to check |
| --- | --- | --- |
| Phone or web scanner | Open Ask during the walk. Expand **AI model**. | The choice belongs to the conversation. [Model list](../ui-flow/mobile/22-live-model.png) · [Mobile checks](../../tests/mock-ui-mobile.spec.ts) |
| Immersive browser | Open the model list in Ask. Pick a model, then review your question. | Choosing a model sends no question. [WebXR checks](../../tests/mock-webxr-conversation.spec.ts) |
| Native Quest | Open **Settings → AI model** or **Ask → AI model**. | The hand switch and the anchor are in the top bar. [Quest controls](../../meta/README.md) |
| XREAL Home Space | Open **Settings → AI model → Choose**. | Use the photo review screen for questions. [Native panel guide](../../android-xr/scanner/README.md) |
| Web or desktop editor | Open the green orb, then **AI model**. | Sign in with editor access. [Saved scene checks](../../tests/mock-scene-companion.spec.ts) |

If the list is unavailable, check your account and connection. The [server checks](../../tests/unit/server/scene_agent_routes.test.ts) cover signed-in requests, shared links and a selection that is no longer available.

## Check the save

Walk past the same features from several angles. Include the floor, adjoining walls, ceiling edges and doorways. Pause at each angle so the views overlap.

| If you see | What to do |
|---|---|
| **Finish** on the phone | Check the Place and room. For a paired walk, look for **Sync point ready** and choose **Save with sync point**. For an ordinary walk use **Save room** when offered. |
| **Tracking changed** or **Floor marks unverified** | Use **Mark two floor spots** again if offered. **Save without sync** keeps a separate walk. On Quest, if tracking resets, check the floor before starting a new walk. |
| **Stop & save** on Quest | Press the same left square or **B**. Wait for the save. For a joined, marked walk, check **Place confirmed**, **room planes saved** and **Sync point saved** separately. |
| The phone kept a refused upload locally | Check **Scans on this phone** and retry against the original server. If local storage is full and the walk stays open, keep the app open while you restore connectivity. |

| Server accepted | Offline | Upload refused |
| --- | --- | --- |
| [![Office saved with a floor warning](../ui-flow/mobile/13-saved.png)](../ui-flow/mobile/13-saved.png) | [![Saved on this phone](../ui-flow/mobile/14-saved-on-this-phone.png)](../ui-flow/mobile/14-saved-on-this-phone.png) | [![Retry or open Scans on this phone](../ui-flow/mobile/15-server-refused.png)](../ui-flow/mobile/15-server-refused.png) |

The **Office saved** example still has a floor warning. Before relying on a plan, check coverage even when the server accepted the walk. [Save and recovery examples](../ui-flow/README.md#save-and-recover)

[Phone save states](../../tests/unit/node/footprint_finish.test.ts) · [Retry and local storage](../../tests/mock-native-ar.spec.ts) · [Quest confirmation checks](../targets/meta-quest.md#join-a-room-from-your-phone)

After saving, choose [See in 3D](../ui-flow/README.md#home-in-3d) on Home. Check the **Line up** prompt if a room is missing from the shared plan. [Room selection and alignment tests](../../tests/mock-footprint-home-3d.spec.ts)

## Find a photo in a saved walk

In the editor select a scan and open **Review scan → Tagged photos → Find photo evidence**. Choose an object such as a chair. Move the slider to check the walk through that photo, or choose **Check the whole walk**. Open a numbered result to inspect the original. The search uses saved tags on this device. Opening a result rechecks the walk and reads the photo from your Scan server.

A result needs two different photos with clear tags in one uninterrupted tracking segment. Tags can be wrong, and the photos may show different chairs. A missing result cannot tell you whether a chair was there. Close **Find photo evidence** to browse single or uncertain tags.

[Photo evidence rules](../../tests/unit/node/walk_evidence.test.ts) · [Source checks, scrubbing and access changes](../../tests/mock-walk-evidence.spec.ts)

## Compare walks

For a [What if design in your physical room](../memory-guides.md#what-if-in-the-physical-room), open the visits from Memory and use **Set floor points** in Scan to mark three permanent features. The two spots used for scan direction serve a different purpose. [Placement checks](../../tests/mock-guide-design-anchors.spec.ts)

Open **Capture status** at `/capture/console` on the signed-in server. Check the mark, direction and floor plan for each walk. A photo count alone cannot establish alignment.

In `/editor`, select the scan and open **Items → Photo tags** to check suggestions against the pictures. Use **Review scan → Compare walks**, pick the other walk and choose **Overlay**. Compare arrows, shared walls, paths and any excluded photos. If the plans disagree, choose **Keep separate** and repeat the questionable pass.

When both models are ready and **Combine in 3D** is available, compare **Show original** with **Show combined**. **Save combined GLB** downloads a separate copy. Keep the original walks.

[Tag review](../../tests/mock-editor-frame-tags.spec.ts) · [Comparison and export checks](../../tests/mock-editor-paired-walks.spec.ts) · [Reconstruction options](../targets/room-reconstruction.md)
