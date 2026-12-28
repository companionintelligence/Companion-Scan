# Rescan one thing with Ask Companion

[Camera guide](../../src/capture/rescan-conversation.ts) · [Room replay](continuous-walk.md) · [Object association](scan-tags.md) · [Delivery receipts](keyframe-depth.md)

## Try the two-cabinet walk

1. Start a room scan and let the camera find two cabinets. Ask “Rescan the cabinet”. If more than one matches, choose **Show matches → List**, open **More** on the intended cabinet and choose **Rescan this one**. Check that only one ring remains. The [browser exercise](../../tests/mock-rescan-guide.spec.ts) also checks that these commands stay local.
2. Look at the other cabinet. Ask “Did you get it?” A new observation of the other cabinet cannot confirm the pin. Pointing at the other one and asking “Did you get this cabinet?” should prompt you to switch. Try “Rescan selected” to pick an existing selection explicitly. The [command cases](../../tests/unit/node/rescan_command_scenarios.test.ts) cover ambiguity, unknown names, manual labels and interruptions.
3. Return to the first cabinet. Ask again after a new clear observation. A confirmed tag only verifies another sighting. A photo without a measured position still needs a side view. Use actual edge measurements to compare widths. Object boxes alone cannot verify fit.
4. Say “Stop guiding” or dismiss the guide. The scan continues. Name the room and save. In the [offline replay](../../tests/mock-footprint-finish.spec.ts), the interrupted upload stays in the outbox through reload. The binary GLB and metadata must agree about the two IDs, observation indices and estimated dimensions before retry. This fixture scripts sightings and checks saved records. It does not establish that a real photo was stored.
5. On Quest select the tag or surface before requesting a rescan. A [Quest pin](../../meta/app/src/main/java/com/companionintelligence/scan/quest/scene/PinnedRescan.kt) needs a later acknowledged camera view with a changed bearing, enough baseline and a clear projection in the same tracking segment. The [native tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/PinnedRescanTest.kt) use simulated poses. Check speech recognition, physical gestures and alignment separately.

## Return to the same spot

Use [Help aiming](../../tests/mock-rescan-guide.spec.ts) or ask “Where should I point?” while a tag or surface is pinned. On WebXR the [gold tab](../../tests/mock-webxr-conversation.spec.ts) marks a placed object. On Quest use [Check view](../../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt) to request the next cue.

“Did you get it?” checks the existing pin even after turning away. “Did you get this wall?” also checks where the camera points. A [second spot](../../tests/unit/node/rescan_conversation.test.ts) on the same plane can be different. The 10 cm aiming tolerance only resolves what you mean. A verified depth sample must still support the original point.

Choose **Retry same target** on the phone, **Rescan it** in WebXR or **Retry pin** on Quest to request another check. Only a later view can satisfy the retry. To switch, select a different object and ask “Rescan selected”. See the [two-cabinet cases](../../tests/unit/node/rescan_command_scenarios.test.ts) and [native timing controls](../../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/PinnedRescanTest.kt).

After the [registered upper recovery replay](continuous-walk.md), compare the same recorded side view and 90° turn on two builds. The [follow-up test](../../tests/support/replay-guided-walk.mjs) writes a sibling `-follow-ups.json` report and a `retry.png` in each room. The strict run fails on ambiguous credit, stale evidence, a changed point or missing directions. Recovery on a different wall cannot verify the first mark.

~~~sh
node tests/support/replay-guided-walk.mjs "$ROOMS" "$WORK/walks" "$WORK/before" --follow-ups "$OLD_LOCAL_VITE"
node tests/support/replay-guided-walk.mjs "$ROOMS" "$WORK/walks" "$WORK/after" --require-follow-ups "$NEW_LOCAL_VITE"
~~~

## What counts as evidence

| Check | Required evidence | If missing |
| --- | --- | --- |
| [Another object sighting](../../tests/unit/node/rescan_conversation.test.ts) | Same walk, tracking segment, key, identity and label, plus a later confident observation with placement | Keep the request open or repick a changed target. A shutter already encoding when the request started cannot confirm it. |
| [A wall, floor or ceiling](../../tests/unit/node/rescan_patches.test.ts) | The original target projected onto a fresh photo. A depth claim requires registered samples supporting the patch | A turn away, blockage or stale receipt leaves the target pending. Skip records no success for that spot. |
| [A lost upload response](../../tests/unit/node/wp-held-frames.test.ts) | On an enrolled server, the same owner, session, frame index, epoch, run digest and JPEG digest | Keep conflicting records pending. Never promote a retry to proof of depth or a fresh observation. |
| [A saved relation](../../tests/mock-editor-ask-sightings.spec.ts) | Both endpoints resolve in the current authorized selection and revision | Clear stale highlights. A separation does not establish a clear route. |
| [Change across visits](../../src/shared/displacement.ts) | Matched identity and comparable registration, with displacement beyond the combined error and minimum movement threshold | Distinguish estimated alignment, uncertainty and unverified movement. See [visit tests](../../tests/mock-editor-visit-memory.spec.ts). |

## Controls and evaluation

- Enable **SCAN_MASK_SURFACE_ASSOCIATION=1** only for the measured RGB-D comparison. Run the [synthetic kitchen controls](../../tests/unit/python/test_virtual_mask_geometry.py) with both settings. Track excess groups, labels lost and false joins separately. A smaller count alone cannot validate a merge.
- Enable **SCAN_CAPTURE_FRAME_RECEIPTS=1** on a signed-in test server to exercise owner-bound retries. [Server tests](../../tests/unit/server/capture_rooms.test.ts) include a lost response and a restart. Disabling the flag stops enrollment. Neither setting backfills evidence into old photos.
- For offline analysis, run the following command on a calibrated sweep and its frozen predictions. The [ranker](../../scripts/rescan_depth.py) reports hypothetical camera positions under shadowViews. A projected gap is neither observed coverage nor a safe direction to walk. [Controls](../../tests/unit/python/test_rescan_candidates.py) check occlusion, duplicate poses and tracking resets.

~~~sh
python3 scripts/rescan_depth.py guide "$SESSION" "$PREDICTIONS" --rank-views
node --test tests/unit/node/rescan_command_scenarios.test.ts tests/unit/node/rescan_conversation.test.ts
~~~

Use the [continuous walk procedure](continuous-walk.md) to compare fixed returns, extra tilts and conversations separately. Count the original spot, an alternate on the same wall and another wall separately. Keep independent photographs and measured edges for the next end-to-end evaluation. A scripted camera run cannot establish live model quality, speech latency or physical placement.

## Repeat the offline save in WebKit

Start Scan's local mock API and Vite as for the [Playwright projects](../../playwright.config.ts). Set VITE_URL to the local HTTPS origin if you use a nondefault port. No phone, device camera or Tailscale connection is required.

~~~sh
npx playwright test --project=webkit-rescan --workers=1 --retries=0
node --test tests/unit/node/wp-native-export-copy.test.ts
~~~

WebKit in offline emulation can reject a local Blob read before a scan enters the outbox. For an offline camera scan without embedded textures, the [in-memory exporter](../../src/export/offline-glb.ts) collects the geometry buffers through a Three.js exporter plugin. It checks the current writer layout and uses the standard exporter for textured simulations and online scans. Run the [byte comparison](../../tests/unit/node/wp-native-export-copy.test.ts) on every Three.js update. The [offline walk](../../tests/mock-footprint-finish.spec.ts) checks the GLB and sidecar after a fresh page load and checks delivery once connectivity returns.
