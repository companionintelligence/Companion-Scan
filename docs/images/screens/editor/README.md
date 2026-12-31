# Review two visits in Scan

This is a **synthetic kitchen** in the real editor. The two visits, walls, shelf and six proposed items come from a [local Memory test window](../../../../tests/support/guide-design.ts). The 50 cm example is a calculation from that draft. No personal room or account appears here.

[Ordinary Place editor](../../../ui-flow/README.md#desktop-editor) · [Review instructions](../../../memory-guides.md) · [Device coverage](../../../product/DEVICE_PARITY.md) · [Headset checks](../xr/README.md)

## Inspect a scene

Choose **Show → Scene preview** to orbit, zoom and fit the visible scans. The [controls and PNG guide](../../../product/SCENE_PREVIEW.md) explains what you can save. These Chromium screens show the [four synthetic rooms](../../../../tests/support/sample-home.ts) used to check framing. The detached room has no verified alignment.

| Desktop | Phone in landscape |
| --- | --- |
| [![Inspecting the synthetic Place in Scene preview](scene-preview-1440.png)](scene-preview-1440.png) | [![Touch controls for a short landscape viewport in Scene preview](scene-preview-568.png)](scene-preview-568.png) |

## Start in the Place editor

If you are already in Scan, the green orb opens **Ask Companion**. Follow the evidence back to its object. In a paired walk, start side by side. Check the reference marks before trusting an overlay. [Object details](../../../../tests/mock-editor-map.spec.ts) · [Sources](../../../../tests/mock-editor-ask-sightings.spec.ts) · [Paired walks](../../../../tests/mock-editor-paired-walks.spec.ts)

| Objects | Details | Evidence | Selection |
| --- | --- | --- | --- |
| [![Objects added to the plan](editor-with-added-things.png)](editor-with-added-things.png) | [![Selected lamp with editable fields](details-page.png)](details-page.png) | [![Ask Companion with source buttons](Ask-sources.png)](Ask-sources.png) | [![Measured object selected in the scene](Ask-pair.png)](Ask-pair.png) |

| Desktop guide | Phone guide | Phone comparison |
| --- | --- | --- |
| [![Iris in the desktop editor](assistant-in-scene-1440.png)](assistant-in-scene-1440.png) | [![Iris with the phone question sheet](assistant-in-scene-390.png)](assistant-in-scene-390.png) | [![Separate plans when reference marks do not match](phone-review.png)](phone-review.png) |

| Side by side | Registered overlay |
| --- | --- |
| [![Walk plans side by side](two-plans.png)](two-plans.png) | [![Selected walks overlaid on a common frame](overlay.png)](overlay.png) |

Use [the dated visit comparison](../../../../tests/mock-editor-visit-memory.spec.ts) to inspect the same table at each date. The [in-scene guide checks](../../../../tests/mock-guide-editor.spec.ts) cover the standard editor. For a private proposal, continue from Memory below.

| Compare | Earlier | Later |
| --- | --- | --- |
| [![Visit timeline in the editor](Compare.png)](Compare.png) | [![Earlier table selection](Earlier.png)](Earlier.png) | [![Later table selection](Later.png)](Later.png) |

## 1. Choose the visit and the evidence

From Memory open the pair in Scan. Check the sender before choosing **Open in Scan**. In this test the sender is on loopback. Choose a record and read the timestamp. Keep an upload date distinct from the time a scan was captured.

| Confirm the sender | Scan plan | Reviewed points |
| --- | --- | --- |
| [![Consent before opening both visits](consent.png)](consent.png) | [![Partial wall outline with Oscar](plan.png)](plan.png) | [![A confirmed shelf shown on its own coordinate grid](points.png)](points.png) |

A [**3D room**](import.png) needs a separate source of geometry. Follow [Save and match a 3D room](../../../memory-guides.md#save-and-match-a-3d-room) for import or headset capture. [Restoration tests](../../../../tests/mock-guide-persistence.spec.ts) · [Review tests](../../../../tests/mock-guide-layout.spec.ts)

## 2. Try a change

[Furnished view](furnished.png) shows illustrative finishes. [See how to edit the pieces in Blender](../../../product/EDITABLE_DESIGN.md).

Select **What if** and choose a layout. Use **Fit room** to see depth, **Top view** to judge the floor space and **Face guide** for a conversation. Numbered circles are floor references. The furniture belongs to the proposed layout. Confirm obstacles and clearances on site.

| Fit room | Top view |
| --- | --- |
| [![Perspective view of a proposed kitchen island](desktop.png)](desktop.png) | [![Plan from above with the dishwasher panel open](top.png)](top.png) |

Choose an item, adjust its dimensions or position, and compare a duplicate before choosing **Save design**. Moving a guide in the draft uses **Move guide spot** under **Place this layout**. For immersive review, [check the numbered points](../xr/README.md) before relying on a restored pose. [Design checks](../../../../tests/mock-guide-design.spec.ts) · [Placement checks](../../../../tests/mock-guide-design-anchors.spec.ts)

## 3. Ask a guide

Choose a portrait, then **Ask guide**. Try “What is the gap with the dishwasher open?” **Back to design** returns focus to the layout controls. The [test](../../../../tests/mock-guide-layout.spec.ts) checks all three replies against the same 50 cm example and checks that asking sends neither a conversation append nor a design save.

| Guide | Face guide | Answer |
| --- | --- | --- |
| Oscar · desktop | [![Oscar in the desktop viewport](meet-oscar.png)](meet-oscar.png) | [![Oscar’s local design reply](answer-oscar.png)](answer-oscar.png) |
| June · phone | [![June and the guide selector](meet-june.png)](meet-june.png) | [![June’s reply with Back to design](answer-june.png)](answer-june.png) |
| Iris · tablet | [![Iris beside the proposed furniture](meet-iris.png)](meet-iris.png) | [![Iris reviewing the draft](answer-iris.png)](answer-iris.png) |

[Inspect voice choices](voice.png) before enabling audio. The capture stops at the permission screen. Use **End review** when done. [Voice options](../../../../src/viewer/guide/panel.ts) · [Revocation checks](../../../../tests/mock-guide-handoff.spec.ts)

## 4. Check the same room after rotation

These are Chromium viewport tests. The native shells, WebKit and immersive display have [separate evidence](../../../product/DEVICE_PARITY.md).

| Small phone · 320 × 568 | Phone · 390 × 844 | Tablet · 768 × 1024 |
| --- | --- | --- |
| [![Visit and view controls split across rows](compact.png)](compact.png) | [![Proposal above the guide drawer](phone.png)](phone.png) | [![Tablet proposal with space for placement](tablet.png)](tablet.png) |

| Short landscape · 568 × 320 | Landscape · 844 × 390 | Desktop · 1440 × 900 |
| --- | --- | --- |
| [![Camera controls below the plan, with the guide further down](small-landscape.png)](small-landscape.png) | [![Side panel next to the room](landscape.png)](landscape.png) | [![Desktop with separated camera and design controls](desktop.png)](desktop.png) |

On the shortest screen, scroll down to the design. The [layout checks](../../../../tests/mock-guide-layout.spec.ts) cover the complete camera row and its separation from the canvas.

## Refresh

Use the [repository setup](../../../../README.md#quick-setup), Node 26 and Playwright Chromium. Run `npm run docs:editor` from the repository root. Set `SCAN_EDITOR_PORT` to change the Vite port. The [runner](../../../../tests/support/refresh-editor.ts) uses an isolated API, stages the screenshots and copies only the expected filenames after the tests pass. Inspect the images before committing. Keep traces, personal rooms and credentials out of the gallery.

## Room proposals

The [local editor](../../../product/ROOM_PROPOSALS.md) shows an estimated reconstruction from a synthetic kitchen sequence. Gaps and fragmented edges are visible in the generated mesh. These two Chromium captures use a separate generated model and are outside the standard screenshot refresh.

| Phone · 390 × 844 | Desktop · 1440 × 900 |
| --- | --- |
| [![Component picker and offsets under the kitchen](room-proposal-390.png)](room-proposal-390.png) | [![Kitchen reconstruction and movement controls side by side](room-proposal-1440.png)](room-proposal-1440.png) |
