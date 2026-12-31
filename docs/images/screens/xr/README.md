# Scan in a headset

Choose the app you opened. A headset can run several of these independently. A scan, permission or sign-in in one app does not establish the same state in another.

| Where you started | What to look for | Evidence here |
| --- | --- | --- |
| [Scan for Quest](quest/README.md) | Wrist controls, room sharing, two marks, Review and Ask | Native Kotlin panels rendered on the host |
| [Scan in a browser](#scan-in-the-browser) | Camera status, Things, Sync point and Finish & exit | Chromium and an emulated Quest session |
| [Headset editor](#edit-a-room) | Select a tag, rename it, move it where supported and undo | Browser preview and immersive VR using a test world |
| [What if](#check-a-placement) | Floor checks, guide position and furniture layout | Simulated Memory and floor poses |
| [PICO](#pico) | Preview without images, Save room and offline recovery | Emulated browser profile |
| [Android XR and XREAL Aura](#android-xr-and-xreal-aura) | Practice, Ask, Find and recovery after tracking resets | Browser profiles with and without a simulated camera |
| [Scan Mapper](#scan-mapper) | Choose a Memory server, enter AR, export and inspect pins | Separate Mapper web build with local fixtures |
| [Scan Unity and Probe](#other-builds) | Native controls or diagnostics | Earlier reference images only |

These images show the app running with synthetic data. They contain no household scans or live account information. The emulator shows the panel against an empty background and can leave the browser controls visible around it. Compare the controls and transitions. Only a headset run can establish field of view, hand reach, passthrough, camera quality or persistent alignment in a real room.

## Scan in the browser

Start by reading **Camera** and **3D photos** separately. The example shows the camera active and 3D photos off. **More** offers photo controls, export, tags and a guide. Inspect the sending prompt before enabling identification. **Finish & exit** returns to review. Check the destination on the receipt before leaving.

| In the session | Panel detail |
| --- | --- |
| ![Emulated Quest session with a measured room and two Things](../headset/01-webxr-capture-emulated.jpg) | ![In-room panel with Ask, Things, Sync point and Finish and exit](../scan-controls/webxr.png) |

| More | Photo permission | Things |
| --- | --- | --- |
| ![More menu including Export and Start photos](more.jpg) | ![Send photos for ID prompt with a Not now choice](consent.jpg) | ![Two example tags for a sofa and a table](things.jpg) |

The [Quest entry page](../headset/04-quest-page-unsupported.jpg) shows the fallback when the browser cannot start an immersive session. Compare it with the [native Quest permission flow](quest/README.md#set-up-a-walk).

## Edit a room

Use **Fit room** for an overview or **Top view** to look down on the scan. Drag to orbit. Both views frame the visible scan in the space beside or above the controls. Top view keeps the ceiling if it was captured. These [browser checks](../../../../tests/mock-xr-world.spec.ts) use an 8 × 4 m synthetic room with a point cloud, five boxes and two named markers.

| Phone preview | Desktop preview from above |
| --- | --- |
| ![Studio example with chair and lamp labels above the preview controls](preview-phone.png) | ![Same example from above with grid and markers hidden](preview-top.png) |

Use **Hide marks** in the preview or on the main VR card to inspect a loaded model without the grid and markers. **Show marks** restores them. When only markers are available they stay on. These controls change the local view and leave saved positions alone. Entering VR uses the tracked headset pose. Exiting returns to the preview.

Open the same place in a headset browser. **Enter VR** appears when the browser supports it. Pick an object with a pinch or a trigger. The gold label identifies the selection. Use **Rename** for a label correction. If two walks have yet to be matched, the editor can offer renaming while keeping **Move** disabled. **Ask** answers questions about the place on the same card, and **Find** in an answer selects the thing it names. The [editor checks](../../../../tests/mock-xr-world.spec.ts) also cover stale revisions and refused saves.

| Browser preview | Inside VR |
| --- | --- |
| ![Living room preview with chair and lamp markers and editor links](../headset/02-headset-editor.jpg) | ![Card in the room with Things, Undo and Exit VR](../headset/03-headset-editor-in-vr.jpg) |
| ![Chair selected, with Rename and Move choices](picked.jpg) | ![Tag choices open for the highlighted chair](rename.jpg) |

This test world has two markers and no photographed room surface. The floating markers show selection and editing without implying a finished reconstruction.

## Check a placement

Open a saved **What if** design from Scan and follow the numbered floor prompts. Use the same positions in order. The guide and furniture should stay hidden until the checks pass. **Restart points** is the recovery path when the first point is wrong.

| Begin alignment | Check the third spot |
| --- | --- |
| ![First floor point requested before showing the guide](floor-check.jpg) | ![Third spot requested with Restart points available](point-3.jpg) |

![Oscar beside the example dishwasher with the door open, after the floor checks](what-if.jpg)

The [placement test](../../../../tests/mock-guide-design-anchors.spec.ts) checks the rendered positions for Oscar and a returning session with Iris, then revokes access. The [design fixture](../../../../tests/support/guide-design.ts) supplies a test layout. The harness treats its simulated floor as tracked. This does not measure drift or verify visual alignment in a real kitchen.

## PICO

With tracking but no image access, look for **Preview** and **No images**. The [PICO test](../../../../tests/mock-pico-webxr.spec.ts) checks that photo controls stay unavailable and verifies the locally saved GLB and measured planes after leaving the session.

| Tracking only | Floor reference |
| --- | --- |
| ![Preview shows room surfaces and two tags with no camera capture](pico-preview.jpg) | ![Sync point asks for a floor corner](pico-mark.jpg) |
| ![Save room sheet after leaving the immersive session](pico-review.jpg) | ![Saved on this headset with Open Home](pico-saved.jpg) |

If the browser does not advertise WebXR AR, [Try anyway](pico-browser.jpg) retains the selected world. If starting the session fails, [Live tracking unavailable](pico.jpg) offers alternatives. Recheck both paths on the [PICO device](../../../testing/FIRST_RUN_PICO_4_PRO.md).

## Android XR and XREAL Aura

**Ask** can guide a practice walk without images. **Find** must distinguish a photo direction from an object with a known depth. The browser panels below came from [Android XR and Aura tests](../../../../tests/mock-android-xr-ask.spec.ts). Use [the Aura checklist](../../../testing/FIRST_RUN_XREAL_AURA.md) for the separate Home Space app, browser, Unity and Probe installs.

| Android XR | Ask or tag | Guide or depth |
| --- | --- | --- |
| Practice with no camera or room data | ![No tags yet and Guide rescan](android-xr-ask.png) | ![Practice step 2 asks for the ceiling edge](android-xr-guide.png) |
| Photo observations | ![A lamp needs a side view to establish depth](android-photo-only.png) | ![One of two lamp observations still has unknown depth](android-mixed-depth.png) |

| Aura browser | Ask | Find |
| --- | --- | --- |
| Tracking only | ![Sofa and table in tracking-only mode](aura-ask-no-media-api.png) | ![Table guidance with No images](aura-find-no-media-api.png) |
| Simulated video | ![Ask with the recording indicator](aura-ask-fake-video.png) | ![Table guidance with camera recording](aura-find-fake-video.png) |
| Recovery | ![The target clears after recentering](aura-recenter.png) | ![Browser fallback when the glasses do not offer an AR session](aura-browser-fallback.png) |

## Scan Mapper

[Mapper](https://github.com/companionintelligence/Companion-Scan-Meta/tree/10baeaa168d91dfc864584f23a0e9833d5af6eb9/webxr-ar-ai) has its own page, camera switch and Memory selection. The setup panels use a mock account and a loopback server. The address shown only works inside that test. Finding the example server should leave it untouched until you confirm the check. **Using Companion Memory** follows a separate choice.

| Sign in | Found | In use | Phone width |
| --- | --- | --- | --- |
| ![Mapper entry with camera off](../mapper/01-sign-in.jpg) | ![Found Companion Memory with a Check button](../mapper/02-found-memory.jpg) | ![Using Companion Memory with two example models](../mapper/03-using-memory.jpg) | ![Narrow browser that lacks immersive AR](../mapper/04-phone-width.jpg) |

| Emulated session | Empty viewer |
| --- | --- |
| ![Mapper wrist status in the emulated session](../mapper/05-in-headset.jpg) | ![Empty viewer awaiting a GLB](../mapper/06-viewer-empty.jpg) |
| ![Loaded synthetic room with seven pins](../mapper/07-viewer-home.jpg) | ![Selected floor pin and properties](../mapper/08-viewer-pin.jpg) |

## Other builds

The earlier [Quest app view](../headset/05-quest-app-panel.jpg), [Probe diagnostic](../headset/06-probe-on-android-xr.jpg) and [Unity gallery](../unity/) are historical references. The Unity examples cover [Quest ready](../unity/13-quest-ready.jpg), [recording](../unity/14-quest-recording.jpg), [consent](../unity/15-quest-consent.jpg), [placing a tag](../unity/16-quest-placing-a-tag.jpg) and [Aura ready](../unity/17-aura-ready.jpg). Each build needs its own permission, tracking, tagging and reopen checks. A browser pass says nothing about a Unity binary or the [native Aura panel](../../../../android-xr/scanner/README.md).

## Reproduce the captures

The browser refresh started from Scan `ab6c374`. Use a clean browser profile, Chromium’s fake media device and the checked-in fixtures. Keep production servers, service workers, live camera feeds and private review links out of the run. From the repository root, start Vite in one terminal with an unused loopback API port. Avoid editing the app during capture because a Vite reload ends the session.

```sh
npm ci
npx playwright install chromium
TAILSCALE_HOSTNAME=127.0.0.1 API_TARGET=http://127.0.0.1:49937 \
  npx vite --host 127.0.0.1 --port 49938 --strictPort
```

In another terminal, run the event and state checks.

```sh
VITE_URL=https://127.0.0.1:49938 npx playwright test \
  --project=chromium-mock --workers=2 --retries=0 \
  tests/mock-webxr-session-panel.spec.ts tests/mock-xr-world.spec.ts \
  tests/mock-guide-design-anchors.spec.ts tests/mock-pico-webxr.spec.ts \
  tests/mock-android-xr-ask.spec.ts
```

The Android XR suite writes the named panel PNGs into Playwright’s output directory. The other tests verify behavior. To retake their views, set the viewport to 1400 × 930 before navigation and add a temporary `await page.screenshot({ path: 'state.jpg', quality: 94 })` at the checkpoints below. For the placement popup, use its own Playwright page. Wait for the panel to be placed and the target to be enabled before pressing a key.

| Fixture | Capture checkpoints |
| --- | --- |
| [Browser controls](../../../../tests/mock-webxr-session-panel.spec.ts) and [panel helpers](../../../../tests/support/xr-panel.ts) | Use `/?ar=webxr&xrscene=on&mock=webxr&mockscene=room` with auto capture off. Run `watchPanelCanvas` before navigation. Take the initial view and `capturePanel(page, 'webxr')`, then choose More, Start photos, Not now, Back and Things. |
| [Room framing](../../../../tests/mock-xr-world.spec.ts) | Run the test named `a wide scan` for `preview-phone.png` and `preview-top.png` in the Playwright test output. It also checks the six viewport sizes and a round trip into emulated VR. |
| [Headset editor](../../../../tests/mock-xr-world.spec.ts) | Use `mockWorldApi` with the example title Living room. Capture before Enter VR. Wait for a positioned action on the card before setting the viewer pose. Capture again, then after the right-hand pinch and after Rename. |
| [What if](../../../../tests/mock-guide-design-anchors.spec.ts) | Take the first view after `enter`, the second after points (−1, −3) and (1, −3), and the last after (−0.5, −1.5) and `verifyLayout`. |
| [PICO](../../../../tests/mock-pico-webxr.spec.ts) | Capture the unsupported page and rejected AR path separately. During preview, capture before and after Sync point. Cancel the mark, finish, switch the test browser offline and capture before and after Save room. |
| [Mapper setup](https://github.com/companionintelligence/Companion-Scan-Meta/blob/10baeaa168d91dfc864584f23a0e9833d5af6eb9/webxr-ar-ai/tests/e2e/ftue.spec.js) and [example scene](https://github.com/companionintelligence/Companion-Scan-Meta/blob/10baeaa168d91dfc864584f23a0e9833d5af6eb9/webxr-ar-ai/scripts/capture-screenshots.mjs) | In Mapper’s `webxr-ar-ai`, run `node scripts/sync-brand.mjs` first. Capture the mocked discovery and use states at 420 × 1080 and signed-out at 390 × 844 without IWER. Grant the emulated session at 1320 × 780. Use the sample GLB in the 1440 × 900 viewer, then select the floor pin. If the exporter needs an import map, resolve `three` to `/node_modules/three/build/three.module.js` in the local harness. |

For matching framing, point the simulated head slightly down. With a standing height of 1.6 m, the vertical field of view, yaw and pitch in radians were (0.69, 0, −0.28) for capture, (1.07, −0.415, −0.32) for the VR editor, (0.62, −0.43, −0.17) for floor prompts and (1.22, −0.22, −0.26) for the layout. Move the simulated viewer by 0.15 m in X and 0.24 m in Z for the last view. For the native Quest renders, use the [separate panel suite](quest/README.md#recreate-and-verify).
