# Companion Scan listing drafts

English · 0.2.5 build 35 · [Release checklist](README.md) · [Store fields](store-copy.json) · [Browser listing](../../public/manifest.json)

Use the [store fields](store-copy.json) for the five store records and the Scan Web manifest for the browser. Keep existing titles and package IDs. Make sure a reviewer can reach the screen in the first picture on the submitted build.

## Prepare the review kit

From the repository root, choose a new output directory. The [offline exporter](../../scripts/release/store-copy.mjs) checks the field set, internal UTF-8 byte budgets, both hosting choices and common signs of private review material. It writes one plain text file per field, a JSON copy and a draft receipt. It makes no store requests.

```sh
node scripts/release/store-copy.mjs --check
node --test tests/unit/node/scan_release_materials.test.ts
node scripts/release/store-copy.mjs --export ../scan-35-listing-drafts
```

Compare each draft with its current console record. Check the destination's own limits, submission status and review implications before changing any live field. The [listing tests](../../tests/unit/node/scan_release_materials.test.ts) verify draft structure and copy boundaries. A console review and device checks remain separate.

## Match the first three pictures to the listing

Each row describes a shot sequence for the matching build. Capture the actual app at the target resolution in a space cleared for promotion. Keep people, private rooms, pairing codes, account details and server addresses out of frame. Campaign films and simulated UI fixtures belong in internal review.

| Channel | First picture | Second picture | Third picture | Evidence and limits |
| --- | --- | --- | --- | --- |
| iPhone | Walk past the desk before moving it | Enlarge the coverage map and check the ceiling | Reopen the saved desk tag in the room | [Coverage](../../tests/mock-footprint-walk.spec.ts) · [Things](../../tests/mock-footprint-things.spec.ts) · [Finish](../../tests/mock-footprint-finish.spec.ts). Use iPhone assets. Keep iPad compatibility checks separate. |
| Google Play | Record a workshop bench on an Android phone | Correct the name of a shelf in Things | Search for the tag from Home | [Search and review](../../tests/mock-footprint-things.spec.ts) · [Runtime choice](../../tests/unit/node/native_ar_runtime_select.test.ts). Use the phone package and test a supported camera. |
| PICO Global | Open a practice room on PICO 4 Ultra | Select a tagged object and switch to Depth | Return to the window after preview | [Practice](../../tests/mock-footprint-simulation.spec.ts) · [PICO fallback](../../tests/mock-pico-webxr.spec.ts) · [WebXR controls](../../tests/mock-webxr-session-panel.spec.ts). Use the WebXR package. Verify entry and exit on the headset. Tracking alone supplies no evidence of photo capture. |
| Meta Quest | Raise the wrist panel | Mark two floor spots with room sharing enabled | Review the map and a selected tag after saving | [Panel fixtures](../../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt) · [Room capture](../../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/RoomCaptureTest.kt). **Hold for 18+.** Keep this record private unless the audience requirement can be met. |
| Desktop | Open a tagged chair in a saved room | Check the same chair from a second photo | Overlay two compatible walks, checking the walls | [Compare walks](../../tests/mock-editor-paired-walks.spec.ts) · [Photo tags](../../tests/mock-editor-frame-tags.spec.ts) · [Layers](../../tests/mock-editor-space-views.spec.ts) · [Desktop checks](device-load.md). Verify the installed Editor on each OS. Direct installers and a Microsoft Store submission are separate routes. |
| Scan Web | Start with a sample room | Review the available controls in the browser | Compare Scene and Mesh for the same object | [Practice room](../../tests/mock-footprint-simulation.spec.ts) · [Desktop browser](../../tests/mock-footprint-desktop.spec.ts) · [Tracking and images](../../tests/unit/node/webxr_camera_image.test.ts). Check the actual browser and permission state. Android XR and XREAL remain compatibility tests. |

## Review the claims

- **Ask Companion.** Reproduce a tag highlight and a suggested next view on the signed phone with the intended review server. Use a new camera angle to check the result. If the service is unavailable, omit the connected example. [Find a tag](../../tests/mock-companion-rehearsal.spec.ts) · [Rescan guidance](../../tests/mock-rescan-guide.spec.ts)
- **Saved views.** Check the exact scan for a completed point cloud, model or splat before showing a layer. Verify a second sighting against the source photos before confirming one object. [Splat review](../../tests/unit/node/splat_object_review.test.ts) · [Photo matches](../../tests/mock-editor-frame-tags.spec.ts)
- **Permissions.** Check the [location behavior](location-behavior.md), [optional reporting](optional-error-reports.md) and [server choice](../product/SCAN_A_ROOM.md). Verify the [location window](../../tests/unit/node/wp-walk-location.test.ts) and [reporting default](../../tests/unit/node/scan-diagnostics.test.ts) on each relevant build.
- **Launch.** Check the public download and a saved-room round trip before linking a campaign to that channel. Use the [rollout checklist](README.md#handoff-and-rollback) and keep [film rights and performance checks](marketing.md) separate from listing approval.
