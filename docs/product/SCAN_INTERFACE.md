# Companion Scan interface standard

Use the [Quest review panel](../images/screens/scan-controls/quest-review.png) for the layout and the Portal Phthalo theme for contrast and colour. The room is the most important part of the screen. Keep the camera, measured geometry and photographs clear of decorative reflections.

[Compare current controls and device coverage](DEVICE_PARITY.md) · [Browser layouts](../ui-flow/README.md) · [Native screens](../images/screens/devices/README.md) · [XR controls](../images/screens/xr/README.md)

## What stays in place

| Surface | Layout | Interaction |
| --- | --- | --- |
| Wrist | Title and status across the top. Live map on the left. Next step and counts on the right. A square key aligns with two rows of smaller actions below. | Start and Stop & save share a location. On XREAL, Sign in occupies that square when a Portal connection is needed. Keep Help and the hand or world anchor in the header. |
| Phone | Keep the image above the controls in portrait. Use the spare side in landscape. Keep the scale and surface counts with the map. | Leave Finish in reach while scanning. Keep the next instruction visible when the camera is busy. |
| Editor | Room list and map on the left. Preserve the 3D view in the middle. Ask and evidence open from the right. | Show the Ask label when there is space. On a phone use a single drawer handle and keep a way back to the room. |
| Memory review | Group visits separately from views. Reserve space below the canvas for advice and camera buttons. | [Keep the date visible and move focus between the design and its question](../../tests/mock-guide-layout.spec.ts). |
| Portal | Show a large QR before pairing. After pairing show the destination, the matching letters and the action in reading order. | Say what is missing before Connect becomes available. Changing the destination requires confirming the letters again. |

## Colour and depth

Portal defaults to Phthalo in `apps/web-app/index.html`. Its canonical colours come from `@companionintelligence/tokens/colorways.css`. The table uses the dark Phthalo values in version 1.8.0. Scan lifts the background and keys slightly so their edges remain legible over the camera.

| Role | Portal | Scan |
| --- | --- | --- |
| Background | `#020f18` | `#041620` |
| Card or control | `#051f26` | `#0c323c` |
| Body text | `#e8f2f4` | `#e8f2f4` |
| Accent surface | `#0a2e38` | `#0a2e38` |
| Primary | `#3ae7ba` | Sage `#c5e8dc` or brighter mint on the glasses, with dark lettering |

Use one light edge on a key, a recessed edge on the map and a soft reflection on the headset housing. Preserve the icon and label on press. Give errors and recording their own words and shapes. Never rely on colour alone. Keep the QR and pairing letters flat and high contrast.

On the web, reuse `--scan-fx-edge`, `--scan-fx-sheen`, `--scan-fx-raised`, `--scan-fx-pressed`, `--scan-fx-panel` and `--scan-fx-recess` in [app.css](../../public/styles/app.css). The [editor](../../src/viewer/editor-chrome.css) consumes the same properties. Check both light and dark themes. Keep the camera viewport and pointer coordinates independent of the paint.

## Fit and reach

- Align the header, map and action rows on the same outside edges. Align button icons and labels as one group. Reserve a full row for each line of guidance.
- At 300 × 260 mm the XREAL panel uses an 11 mm inner margin and 12 mm between controls. Keep its 29 mm stacked icon separate from the smaller toolbar glyph.
- At 240 × 208 mm the Quest panel maps 600 × 520 dp to the wrist. The 30 dp main action gap is 12 mm. Recheck this ratio whenever the panel scale changes.
- Measure the space between **hit areas**. A reflection, outline or shadow must never receive input.
- Use the system font fallback when the brand font is unavailable. Test a long hostname and a long model name. Keep the destination fully readable before capture.

## Sign-in and Ask on XREAL

1. Open [Connect Scan](https://hub.ci.computer/device?app=scan) on a computer. Tap **Sign in** on the wrist and look at the QR. Use **Use code** if the camera cannot read it. Cancel returns to the wrist.
2. Choose the intended Scan server in Portal. Compare the letters on the two screens and confirm only if they match. The headset returns to the wrist after approval. Check the server address before pressing **Start scan**.
3. With Scan Unity connected, tap **AI model** on the wrist before recording, or **Ask → AI model** during a walk. Tap a model name to preview it and **Use model** to confirm. **Current** identifies the active model. **More** appears if the server offers over three choices. Back discards a preview. Closing the app or signing out clears the choice.
4. Tap the green **Ask** button. Check **Current scan** or **Last saved scan**, the question and model. Use **Next question** for suggestions or **Type** to enter your own. Switching models keeps your draft. Only **Ask Hub** sends it. Lift your finger between taps, or point, pinch and release. The top-right anchor holds the panel still.
5. Look for **Companion Hub** on model replies and **Scan evidence** on answers from verified counts or the server’s grounding checks. Some questions get the same answer across models. Use **Cancel** to stop waiting. During a walk, **Stop & save** remains available in Ask.

Ask shares the question, tracking state, photo and plane counts and a bounded summary of tag categories and uncertainty. The question request excludes images, names of custom tags and raw poses. Frame upload runs separately. Check **Details** for delivery progress.

The last-room summary is captured at Stop. It becomes available after a successful final save in the same app session, with the same account, server and sharing consent. It excludes later detections. Editing, withdrawing or starting a new walk makes the previous summary unavailable. A scan saved before restarting Scan Unity is still on the server, but this wrist shortcut cannot reopen it.

## Acceptance checks

Use synthetic scenes and test accounts for screenshots. Keep real pairing codes, names and private scans out of review galleries.

- From the wrist, cancel the reader, retry, approve, open Help, go back, then start. The map must return even if no wall has been detected. Never draw invented walls.
- During recording, check that Stop stays visible, that Add tag stays in place and that Ask requires the current session. Switch accounts during a pending response and verify it cannot appear for the new user.
- Test the after-save path separately. Wait for **Saved**, select a different model, then ask a question. Check for one question request with the selected model and the saved summary. Repeat with a failed save, changed account or withdrawn consent and verify the old summary stays private.
- On Quest, inspect each page at its physical panel scale. Check controller hints, fingertip contact and a ray pinch separately.
- In the editor, open Ask, switch rooms, inspect evidence and close the drawer with the keyboard. Repeat at 320 px, 390 px, tablet and desktop widths.
- Confirm the optical display, camera, physical touch and hand tracking on hardware before claiming a headset pass. A Unity render checks the panel, a browser fixture checks the layout and a physical walkthrough checks the fit.
