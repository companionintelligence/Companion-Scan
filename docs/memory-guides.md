# Review two visits in Companion Scan

[Follow the editor tour](images/screens/editor/README.md) · [Compare devices](product/DEVICE_PARITY.md) · [Check placement in XR](images/screens/xr/README.md)

[![Six proposed items and three floor points in a synthetic kitchen, seen from above](images/screens/editor/top.png)](images/screens/editor/top.png)

In **What if**, **Top view** looks down on a draft. **Fit room** returns to perspective. Use **Face guide** to see the selected guide, **Ask guide** to jump to the text field and **Back to design** to return. Questions about the draft stay in the tab. Saving a proposal is a separate step. [Keyboard and privacy checks](../tests/mock-guide-layout.spec.ts) · [Draft and save checks](../tests/mock-guide-design.spec.ts)

## From Memory

Open **Compare visits** and **Open visit workspace** in Memory. For the saved plans and conversation, choose **Save conversations with my guides in Memory** and a guide. Open the Scan editor, check the displayed Memory origin and choose **Open in Scan**. Keep Memory open. The URL by itself cannot reopen a private review. See [the end-to-end review test](../tests/mock-guide-handoff.spec.ts).

- Switch between **Record A** and **Record B**. **Scan plan** shows a saved outline with illustrative wall heights. **Reviewed points** uses its own coordinate frame. A measurement at a landmark does not locate it on the drawing. The editor labels upload times separately. [Evidence checks](../tests/unit/node/guide_review.test.ts)
- Choose Oscar, June or Iris. Ask what changed, how far apart two reviewed landmarks are or what you told a guide. The built-in responses cover this pair, saved notes and follow-ups. They cannot see your camera or reconstruct missing geometry. An interrupted save is confirmed by reading the thread. If it cannot be confirmed, check **Refresh conversation** before resending. [Conversation checks](../tests/unit/node/guide_review.test.ts)
- Choose **Voice chat**. Check the local speech options and consent to transcript handling before starting. When downloadable models are offered, the editor explains the download sizes and hosts. **Dictate** lets you correct a draft. **Interrupt and listen** cuts off a reply. **Stop voice chat** ends listening. The review can still be used by typing. [Voice tests](../tests/unit/node/guide_voice.test.ts)
- On a headset with immersive AR support, set up speech first, then choose **Place in my room**. Look at the floor and select a valid target. Use **Talk**, **Stop**, **Move** or **Exit** in the session. Without saved floor marks, placement lasts for this session. [Placement tests](../tests/mock-guide-ar.spec.ts)
- End the review before leaving the device. Hiding the review, losing the grant or ending access in Memory clears the session. Open the visits again from Memory to reconnect. [Revocation test](../tests/mock-guide-handoff.spec.ts)

## Save and match a 3D room

1. In Memory, enable **Save conversations with my guides in Memory** and **Save 3D rooms and guide placement in Memory**. Confirm your Memory site in Scan. Select the correct record, then **Room & anchors**. The pair and the selected record identify this room. [Private round trip](../tests/mock-guide-persistence.spec.ts)
2. In Scan, use **Build room** on a tracked scan with measured geometry and **Save 3D file**. In the review choose **Open room GLB**. Alternatively choose **Scan with headset** on a browser with scene access, look around and exit AR. Check the preview before **Save to Memory**. Each record holds one model. A new headset capture describes the room today. Replacing a model clears its marks and spot. [Worker integration](../tests/unit/server/guide_reconstruction.test.ts) · [Capture and file tests](../tests/mock-guide-reconstruction.spec.ts)
3. **Mark floor** shows the floor from above. Pick three fixed features you can find again in order, such as the bases of door jambs. Space them at least 75 cm apart in a triangle with different side lengths. Select a clear spot for the guide and **Save to Memory**. The same spot works with Oscar, June and Iris. Use **Move saved guide** to change it. A plan alone can store marks, but an inaccurate plan may fail the physical match. [Storage tests](../tests/unit/node/guide_room_storage.test.ts) · [Editor test](../tests/mock-guide-persistence.spec.ts)
4. In **Place in my room**, select the same numbered features. A fresh alignment uses all three. A headset that restores a local anchor checks two points before showing the guide. If tracking, order or scale is uncertain, repeat the match. Treat the overlay as a visual reference. Check your physical surroundings. [Alignment tests](../tests/unit/node/guide_ar_room.test.ts) · [Simulated headset](../tests/mock-guide-room.spec.ts)
5. Sign in to the same Memory and reopen this pair and record to resume. **Reload room** checks for changes from other devices. Reload if a save is unconfirmed. To remove a local anchor first, open the matched room on that headset, select **Forget anchors** and **Confirm**. **How to align the room → Clear saved room** removes the model, marks and spot from Memory. The plan and conversation remain. [Conflict tests](../tests/unit/node/guide_room_storage.test.ts) · [Device cleanup](../tests/mock-guide-room.spec.ts)

Memory receives geometry in millimetres, its source, floor references and a position. The file, textures, camera feed and device anchor handles stay local. The renderer draws measured surfaces only. Missing walls, occluded areas and objects can leave gaps. Overhead outlines alone cannot recover past 3D geometry. Very dense GLBs may be simplified or refused. The saved budget is 20,000 vertices and 30,000 triangles. [Import checks](../tests/unit/node/guide_reconstruction.test.ts) · [Room receipt checks](../tests/unit/node/guide_room_storage.test.ts)

### Recover a room or What if layout on this headset

- On a supported device, check the panel after selecting three floor points. **Anchor saved on this headset** means the browser returned a persistent handle and Scan read the matching local record back. **Session only** means you should expect to mark all three points again. **Save anchor** retries the device save when offered. The guide position in Memory is a separate save. [Save and retry tests](../tests/unit/node/guide_ar_room.test.ts)
- If tracking drops, the guide and furniture disappear. Wait for a tracked floor. If Scan recovers the saved anchor, select the first two numbered floor features again. If either disagrees, repeat all three points in the correct order. Stop if the room does not match. The anchor checks your measurements and cannot establish physical accuracy. [Headset recovery](../tests/mock-guide-room.spec.ts) · [What if layout and opening checks](../tests/mock-guide-design-anchors.spec.ts)
- To replace an unavailable anchor, use **Forget anchors** and **Confirm** in that visit. Mark the three points again, then choose **Save anchor**. The same session requires this explicit action after forgetting. A refused deletion keeps its local entry for another attempt. A local link may expire after repeated browser refusals in separate sessions, subject to the existing age limit. [Scoped storage and cleanup](../tests/unit/node/guide_ar_room.test.ts) · [Runtime persistence tests](../tests/unit/node/wp-17a-anchor-persistence.test.ts)

## From an editable Scan project

Open **Ask** at the top of the editor’s left panel and choose **Show in the scene**. Pick Oscar, June or Iris. **Move here** brings the figure near the camera target and **Face guide** gives a closer view. The figure has no conversation of its own: what you type or say is asked in the Ask Companion panel, and **Talk** speaks its answer. A connected Hub receives that text, as described in [Ask Companion about a space](operations/SCENE_COMPANION.md). Audio stays on the device. The figure is drawn during the editor render pass only. To use saved history, start from Memory as above. [Project tests](../tests/mock-guide-editor.spec.ts)

## Source and verification

The review protocol, local dialogue, safety handling, animated guide assets and speech pipeline adapt Companion Intelligence's [Companion Avatar at 3b4575e2](https://github.com/companionintelligence/Companion-Avatar/tree/3b4575e2), under the repository licence and required notices. The body conversion is in [guide-actor.mjs](../scripts/guide-actor.mjs). The WebP fallback uses the same source rigs and the original guide-frames.mjs sheets. See [model terms](../public/guides/LICENSE.txt), [notices](../NOTICE.md) and [guide motion tests](../tests/unit/node/guide_actor.test.ts).

Run with Node 26 and installed dependencies. Start the Vite development server for the mock tests, including the WebXR emulator. Use its origin as VITE_URL.

```sh
node --test tests/unit/node/guide_*.test.ts tests/unit/node/lidar_layer_editor.test.ts
npx playwright test --project=chromium-mock tests/mock-guide-*.spec.ts
```

Simulated headset and speech tests exercise lifecycle and motion. Use a physical device for a final check of floor tracking, microphone permissions, acoustic echo and lip timing.

## Compare private layouts in What if

[Correct a drawing, attach the first plans, check a door and preview in Compass](product/PLAN_REVIEW.md).

[Preview the finishes and export editable furniture](product/EDITABLE_DESIGN.md) to try the design in Blender.

1. In Memory, open two visits with attached scan plans. Enable **Save conversations with my guides in Memory** and **Save What if layouts in Memory**. Choose a guide, open the Scan editor and verify your Memory origin. Saving room models is independent.
2. Pick Record A or B and **What if**. Add an item, then use **Move item** and tap the plan. You can also enter exact center coordinates. Dimensions and the shared aisle are in centimetres. Replace example sizes with measured ones, enter the combined uncertainty and apply changes. The white line shows the front. Open the appliance panel or rotate it to test the projected footprint.
3. Duplicate a layout to compare up to three options. Choosing or editing an option returns the selection to draft. Record a note, mark a preference and **Save design** before leaving. A matching version confirms the write. Reload to retrieve another device's edits. A conflict preserves your copy in this tab until you intentionally reload or end access.
4. Ask Oscar, June or Iris about the gap, compare options or ask what you decided. What if questions and replies stay in this tab. Memory saves the layout, preference and note, plus the optional floor points and guide spot described below. **Saved decisions** shows the latest 12 save summaries and lets you clear all options and their history for the selected record.
5. The plan is provisional. The stated gap uses the entered aisle and one open projection. The distance to another draft item is a separate calculation. Unknown geometry and multiple open doors need verification. The draft checks horizontal envelopes, independent of the route between measured doorway approaches. It cannot establish access, fit, installation or compliance.

Verified by [design checks](../tests/unit/node/guide_design.test.ts) and [editor handoff and revocation](../tests/mock-guide-design.spec.ts).

## What if in the physical room

1. Open the same visits from Memory with the guide conversation, **Save 3D rooms and guide placement in Memory**, and **Save What if layouts in Memory** enabled. With only design access, edits preserve private placement information and the editor cannot see the floor points. Open with both permissions to remove an anchored layout.
2. Choose a record and **What if**. Choose **Set floor points**. Tap three permanent floor features in order. Use an uneven triangle with points at least 75 cm apart. **Use room points** can copy marks from the same plan. A separately framed 3D model cannot supply those points. Optionally **Set guide spot** outside the proposed furniture.
3. Resolve highlighted conflicts, choose **Save design**, then confirm the version. **View layout in AR** needs an immersive AR browser with tracked floor support. Keep the Memory tab open. Recheck the same numbered features in your kitchen. On a new device, select all three. On a returning device that recovers its own anchor, two corroborating checks can suffice.
4. **Hide layout** and **Show layout** compare the proposal with the room. Ask Oscar, June or Iris “Where is the dishwasher?” or “What if I close the dishwasher?” The measurements come from the plan. Stay clear of real obstacles. A proposed box cannot establish a walkable path. Tracking loss or detected drift hides the proposal until alignment is checked again.
5. To explore another option, exit AR, select and save it, then reopen AR. All options in this record share the same points and guide spot. Guide moves in AR save a new design revision. A different record has its own placement. If a second device changes a design, the next revision check ends that preview. Reload to see the newer version.
6. To remove placement, use **Forget anchors** in AR on each device that saved one. Then choose **Clear placement** and **Save design** for this visit. This preserves the proposed items. The physical anchor handle stays on its device. Memory stores only plan coordinates. The separate room and original scan stay unchanged.

See [registration and version tests](../tests/unit/node/guide_design_anchor.test.ts), [furniture rendering](../tests/unit/node/guide_ar_furniture.test.ts) and [WebXR return and revocation](../tests/mock-guide-design-anchors.spec.ts).
