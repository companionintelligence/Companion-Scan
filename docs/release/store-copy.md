# Companion Scan listing drafts

English · 0.2.10 build 44 · [Release checklist](README.md) · [Store fields](store-copy.json) · [Browser listing](../../public/manifest.json)

Use the [store fields](store-copy.json) for the five store records and the Scan Web manifest for the browser. Keep existing titles and package IDs. Make sure a reviewer can reach the screen in the first picture on the submitted build.

## Prepare the review kit

From the repository root, choose a new output directory. The [offline exporter](../../scripts/release/store-copy.mjs) checks the field set, internal UTF-8 byte budgets and common signs of private review material. It also checks that every listing asks for a self-hosted Scan server and that none offers a hosted one. It writes one plain text file per field, a JSON copy and a draft receipt. It makes no store requests.

```sh
node scripts/release/store-copy.mjs --check
node --test tests/unit/node/scan_release_materials.test.ts
node scripts/release/store-copy.mjs --export ../scan-35-listing-drafts
```

Compare each draft with its current console record. Check the destination's own limits, submission status and review implications before changing any live field. The [listing tests](../../tests/unit/node/scan_release_materials.test.ts) verify draft structure and copy boundaries. A console review and device checks remain separate.

### Check search terms and opening lines

- **Apple.** Review the [keyword field](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information/) separately. Use at least three characters per term and at most 100 UTF-8 bytes in total. Keep app and company names out. The English exporter checks term length, whitespace around separators and duplicates. Check the subtitle against the [product page guidance](https://developer.apple.com/app-store/product-page/).
- **Google Play.** Check the [title, short description and full description limits](https://support.google.com/googleplay/android-developer/answer/9859152?hl=en). In a Place with saved sightings, search for a tag and check the room and any available date. Avoid implying live tracking.
- **Meta Horizon.** The English listing draft uses Companion Scan. Check the existing store record and registered package before applying any change. After installation, open [Scan for Quest](../../meta/app/src/main/AndroidManifest.xml). The exporter budgets 1,500 bytes for the long description. Verify the choice between Start + room and Photos only before capture in the [wrist controls](../../meta/app/src/main/java/com/companionintelligence/scan/quest/ControlPanel.kt).
- **Other destinations.** Verify each field in its own console. The shared 80-byte short description budget is a house limit. For PICO, check the practice room before testing browser handoff. For Quest, keep the 18+ hold. For desktop, verify both photo access and plan comparison. Keep the web manifest and page previews in sync.
- **Background reading.** [How we built Companion Scan](https://ci.computer/blog/how-we-built-companion-scan) explains the simulator tests. Keep the article link outside the copy fields. Use a capture from the submitted build to demonstrate each claim.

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

## Check the release notes

- **Phones.** In Guide rescan, pick a marked wall. Take a photo pointing elsewhere, then try another angle. A blocked view should keep the marker in place. Check the [scanner and XR card](../../tests/mock-rescan-patches.spec.ts), [photo evidence](../../tests/unit/node/rescan_patches.test.ts) and [acknowledgements](../../tests/unit/server/scene_agent_routes.test.ts). Keep depth unverified on an image-only pair.
- **Quest.** Interrupt one photo upload. Confirm that guidance waits for a matching receipt. [Sweep](../../meta/app/src/test/java/com/companionintelligence/scan/quest/capture/CaptureSweepTest.kt) · [Upload](../../meta/app/src/test/java/com/companionintelligence/scan/quest/upload/KeyframeUploaderTest.kt)
- **Desktop.** Select a single saved walk on the intended server. Ask how many photos the server received and whether tracking changed. Check the answer against the [saved diagnostic test](../../tests/unit/server/scene_agent_routes.test.ts). Keep this example out of any channel whose review server lacks that capability.

## Review the claims

- **Ask Companion.** Reproduce a tag highlight and a suggested next view on the signed phone with the intended review server. Use a new camera angle to check the result. If the service is unavailable, omit the connected example. [Find a tag](../../tests/mock-companion-rehearsal.spec.ts) · [Rescan guidance](../../tests/mock-rescan-guide.spec.ts)
- **Saved views.** Check the exact scan for a completed point cloud, model or splat before showing a layer. Verify a second sighting against the source photos before confirming one object. [Splat review](../../tests/unit/node/splat_object_review.test.ts) · [Photo matches](../../tests/mock-editor-frame-tags.spec.ts)
- **Permissions.** Check the [location behavior](location-behavior.md), [optional reporting](optional-error-reports.md) and [server choice](../product/SCAN_A_ROOM.md). Verify the [location window](../../tests/unit/node/wp-walk-location.test.ts) and [reporting default](../../tests/unit/node/scan-diagnostics.test.ts) on each relevant build.
- **Launch.** Check the public download and a saved-room round trip before linking a campaign to that channel. Use the [rollout checklist](README.md#handoff-and-rollback) and keep [film rights and performance checks](marketing.md) separate from listing approval.
