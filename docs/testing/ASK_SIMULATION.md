# Rehearse Ask Companion with scene evidence

Use [22 two-turn stories](../product/SCANNER_REHEARSALS.md) to test conversation and camera controls. Then run the same action on a known room and check where the answer came from. A successful response, a usable control and a correct observation are three separate results.

For the browser matrix, camera replay and the 8th Wall Desktop launcher, see [Web scanner parity](../web-simulator-parity.md).

## Headset walkthroughs

| Host test | User story | Acceptance |
| --- | --- | --- |
| [Quest wrist panel](../../meta/app/src/test/java/com/companionintelligence/scan/quest/WalkIdeasTest.kt) | I have both hands busy and need a question about this kitchen. | **Ideas** rotates drafts using current tags. Check the suggested tag and edit before **Send**. Count and find a local label offline. |
| [Quest and PICO browser profiles](../../tests/mock-webxr-ask.spec.ts) | I want to inspect the table while a walk is open. | **Ask → table** marks the matching tags. For more names use **All things**. End the guide, try a coverage rescan, then finish. With no tags the guide is reachable and Find stays hidden. |
| [PICO apartment](../../tests/unit/node/pico_apartment_ask.test.ts) | I need to find my things before moving out. | Page through all 13 groups and search locally. A missing box offers a rescan. The kitchen and grouped dining chairs must not become individual objects. [Replay steps](../targets/pico.md) |

The wrist renderer runs on the JVM. IWER uses emulated Quest input for both browser profiles. PICO browser Ask shows local inventory and guidance even without camera images. The apartment replay cannot establish native PICO OS support for speech, RGB or hand tracking. See the [PICO OS emulator walkthrough](../targets/pico.md#rehearse-ask-without-a-headset).

### Try the same walk with less evidence

1. In the [Quest wrist renderer](../../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt), ask for a count with one weak tag. Check that it is marked uncertain and **Guide** asks for a second view. Lose tracking, recover it and check that the answer survives. End the session and confirm that the previous walk no longer supplies live matches.
2. On the [PICO browser profile](../../tests/mock-webxr-ask.spec.ts), hide the XR panel if the flat window covers it. Ask **Plan a room scan**, then **Guide rescan** with no photos or measured planes. Step through the floor, ceiling and walls. [Practice steps](../../tests/unit/node/rescan_guide.test.ts) do not earn coverage. If a partial plane map disappears, check that the guide returns to the same practice step. Finish a path-only walk and check for **Save preview**. Count only [captures in this run](../../tests/unit/node/detection_store.test.ts). Repeat with [simulated room geometry](../../tests/mock-pico-webxr.spec.ts) and verify **Save room** and the offline model.
3. In a [live walk fixture](../../tests/mock-rescan-guide.spec.ts), open **Check my tags**. Read the number of uncertain sightings for a tag, select **Find**, inspect its ring and return to the list. [Local review](../../tests/unit/node/scene_client.test.ts) omits private names and hides highlight actions when tracking is unavailable.

## Replay all nine rooms

First record or select an uninterrupted stereo survey per environment as described in [Meta replay](META_SIMULATOR_REPLAY.md). Keep the images and the generated outputs outside the repository. Set `CAPTURES` to that survey root, `REPLAY` to a new output directory and `REPORT` to your results directory.

```sh
mkdir -p "$REPORT"
node scripts/meta-scene-replay.mjs --all "$CAPTURES" "$REPLAY"
node scripts/rehearse-room-asks.mjs "$REPLAY" --check > "$REPORT/asks.json"
```

The [driver](../../scripts/rehearse-room-asks.mjs) uses the runtime's named anchors. It runs the scanner summary, API validation, deterministic count handler and local Find for each category, three plane requests per room and a missing qualified item. It keeps unnamed volumes separate. It never starts a model or sends images. To compare revisions, run the driver against the same replay with each revision's modules. Omit `--check` to collect an incomplete baseline. A missing evidence reply means a model could still answer. Use [server tests](../../tests/unit/server/scene_agent_conversation.test.ts) to check the HTTP actions and tracking loss.

Try artwork in the Corridor and Office, couches in Game Room, a screen in Living Room and storage in the L-shaped room. Compare ceiling planes in High-ceiling Room, lamps in Bedroom, artwork in Trapezoidal Room and storage in Furniture-filled Room. A plane count can include several fragments of one wall. Compare available area, ceiling height and meshes independently. Matching geometry across repeats measures consistency only.

## Follow a subject through a turn or a video

The [field deck](../../tests/fixtures/field-rehearsals.json) covers 39 still panoramas and five 360° videos. It preserves the reviewed pixels from 11 of the 15 pinned EXRs below. Run the original set separately to retain the other four environments. The images, videos, decoded frames and model outputs are private inputs and local reports. Keep them outside the checkout and public campaign assets.

Try these three walkthroughs in the [review page](../../scripts/field-review.html) generated below.

1. **Home office.** In **Replay the laptop test**, compare the first, second and middle frames. Recheck the laptop after it enters the shot. The assistant should count the new sighting, flag it for review and offer Find. Compare this with the [repeated follow-up regression](../../tests/unit/server/scene_agent_conversation.test.ts), which also removes the laptop.
2. **Stockroom.** Search for **carpentry** and compare the level, darker and brighter views. Look for a mask on the marked shelf. A drawer or cabinet in the same area does not earn a shelf match. Repeat in the café and check the chairs individually.
3. **Garden survey.** Search for **tree trunk**. Compare the two turned views and inspect each visible mark. A different count does not establish tree loss. A species claim needs separate evidence.

### Prepare the private report

Use the repository's [Node version](../../.node-version), installed npm dependencies, and a dedicated Python 3.12 environment. The [generator](../../scripts/rehearse_field.py) uses OpenCV for EXR and H.264 decoding. Use a fresh writable output directory. Each filename and SHA-256 must match the manifest. Review new media before updating the fixture.

```sh
python -m pip install opencv-python-headless==4.11.0.86 -r scripts/requirements-grounded-sam2.txt
python -I -B -m unittest discover -s tests/unit/python -p 'test_*rehearsals.py'
python scripts/rehearse_field.py "$MEDIA" "$FIELD" --prepare-only
python scripts/score_field.py "$FIELD" --references-only
node scripts/rehearse-field-asks.mjs "$FIELD"
```

Open `$FIELD/index.html` offline. Each card shows a user prompt and review guidance. **Reference marks** use hand-picked points as provisional sightings. This pass exercises the scanner summary and local Ask route without a detector. The [Ask runner](../../scripts/rehearse-field-asks.mjs) also checks five count questions and a question about measurement limits per scene. The follow-ups each use the first count request as their baseline. Open prompts use a scripted model endpoint. They test dispatch and answer handling, never generated answer quality.

### Compare broad and focused masks

Use the pinned checkpoints from [Grounded SAM 2](../../scripts/grounded_sam2_worker.py) in the same environment. The `--install` command downloads weights. Omit it if already cached. Rehearsal runs use local weights only. Both networks must fit the selected device.

```sh
python scripts/grounded_sam2_worker.py --install
python scripts/rehearse_field.py "$MEDIA" "$FIELD" --device auto
python scripts/score_field.py "$FIELD"
node scripts/rehearse-field-asks.mjs "$FIELD" --include-masks
```

Use `--scene 01431746` or repeated `--scene` arguments to the generator after preparing the full deck. For an interim report only, use `--allow-partial` on the [scorer](../../scripts/score_field.py). It excludes unmatched mask pairs from both denominators and leaves reference-only cards visible. Strict scoring requires both runs on every view. [Field tests](../../tests/unit/python/test_field_rehearsals.py) check source uniqueness, temporal annotations, changed pixels, camera pose and mismatched prompts without requiring media.

Choose **Broad masks** or **Focused masks** and select a label to inspect its silhouette. Amber shows a held suggestion. Select it again to clear it. The conversation always uses focused suggestions. Omit `--include-masks` to leave silhouette pixels out of the private HTML.

- **Still images** use a 90° horizontal field of view, a level camera, two diagonal turns and ±1.5 EV. They share a single optical center. Their rays cannot measure parallax or scale.
- **Clips** sample 5%, 25%, 50%, 75% and 95% of the decoded frame index range at fixed yaw. The five reviewed frames have independent marks. No object identity propagates between timestamps.
- **Scoring** uses the same [binary mask assignment](../../scripts/score_hdri_rehearsals.py) as the pinned set. A matching label must cover a marked pixel. Each eligible mask earns at most one point per view. Other valid objects may be unmarked. This measures positive point coverage, not precision, complete inventories or 3D registration.
- **Review** the per-point changes in `points.csv`, frame digests and model confidence in `field.json`, and server responses in `turns.json`. Per-frame timings repeat on every marked row. Inspect a single row per frame for latency. The focused replay sends only tentative labels with an explicit empty review list. It checks counts against the eligible source rows and keeps missing tracking explicit. Held masks remain available in the local review.

## Stress the image detector

Use the [15 pinned panoramas](../../tests/fixtures/hdri-rehearsals.json) as `<key>_4k.exr` files. The projection environment needs Python 3.10+, OpenCV with EXR support, NumPy and Pillow. Point `WORKER_PYTHON` at the [vision worker](../../scripts/grounded_sam2_worker.py) environment with its cached model revisions. Choose a supported device or omit the device argument for automatic selection.

```sh
mkdir -p "$REPORT"
python scripts/rehearse_hdri.py "$EXRS" "$FRAMES" --worker-python "$WORKER_PYTHON" --device mps
python scripts/score_hdri_rehearsals.py "$FRAMES" --source "$EXRS" > "$REPORT/masks.json"
node scripts/rehearse-hdri-asks.mjs "$FRAMES" "$REPORT/masks.json" > "$REPORT/turns.json"
python -m unittest discover -s tests/unit/python -p test_hdri_rehearsals.py
```

The [generator](../../scripts/rehearse_hdri.py) can render only with `--prepare-only` or repeat one panorama with `--scene forest_slope`. The full [scorer](../../scripts/score_hdri_rehearsals.py) requires every view. Each scene has five marked rays. The level view, two diagonal turns and two exposure changes share one optical center. They cannot test depth, scale or parallax. Count a point once only when a matching binary mask covers it. A mask may claim one point. Points outside the new view drop out. Review flags remain attached to candidates. These repeated positive checks cannot measure false positives, unique objects, mask boundary quality or species correctness. [Projection and scoring tests](../../tests/unit/python/test_hdri_rehearsals.py)

The [mask conversation replay](../../scripts/rehearse-hdri-asks.mjs) picks the first focus category per panorama. It asks the loopback Scan API for a count in the level view and follows up independently on each alternate frame. Only candidates with an explicit empty review list count, and those remain tentative. A Find action requires an eligible current label. The replay sends no pixels and supplies no tracked planes. An API match can still be a detector error.

The [scorer](../../scripts/score_hdri_rehearsals.py) accepts a power saw for a saw, a hanging bag for a bag, a shelving unit for a shelf and a fluorescent light for a light. Keep the same references and aliases when comparing runs. In [Ask](../../tests/unit/server/scene_agent_conversation.test.ts), try “How many saws?” with only power saws, then repeat with both labels. An exact label wins. A generic saw alone cannot establish that it is a power saw.

### Check Workshop shelving

The wide Workshop prompt still includes the saw. Its focused pass now looks for a shelving unit. A low-resolution edge search picks a possible region with horizontal rails and vertical supports. The [search tests](../../tests/unit/python/test_scan_tag_models.py) check that small objects detected in the first pass cannot dominate this search. Shelf detections and objects as wide or tall as the search window keep their edges. Both models still use the original pixels. Grounding DINO must independently recognize a shelving unit there. SAM 2 segments the proposed box in the full photo. A mask filling at least 90% of the crop or lying mostly outside it triggers one alternative-mask query on the same image embedding. The worker discards alternatives that fail the same checks or have a predicted IoU below 0.5. It also suppresses focused masks already covered by a shelf.

The [shelf search and mask tests](../../tests/unit/python/test_scan_tag_models.py) cover a failure when the camera tilts toward a corrugated roof. The search ranks patches with both rails and uprights, then centers the crop across overlapping candidates. It checks for two separated long edges before requesting a focused detection. If a bright frame has no candidate, it checks highlight contrast in the same thumbnail. A focused shelf mask excludes the exact pixels of smaller objects already segmented with sufficient confidence. Inspect the remaining edges manually. SAM’s predicted IoU describes its original prediction, before clipping or removing foreground pixels.

The [full-frame and photo-review tests](../../tests/unit/python/test_scan_tag_models.py) cover isolated shelving units scoring below 0.50. If the focused search finds no rack, the photo keeps that mask for review and requests another view. When all 12 proposal slots are full, an overlapping crop that improves the score by at least 0.10 may take the weak rack’s slot. The other categories keep their slots. A higher score alone cannot establish that both proposals depict the same object.

Check the level, upward, downward, shadow and bright views. Inspect the actual pixels, particularly the saw in front of the rack. Count newly covered shelf points and any lost points separately. Check that the focused mask does not cover the other marked objects. Look at its area relative to the frame. The broad pass can still return several plausible shelves. A horizontal stack of boards, a fence or an unmarked tool rack may still need manual review.

In Ask, try “How many shelving units are there?” and “Find the shelves.” Then turn so that the rack leaves the frame. A count must describe the current view and Find must not target the old position.

### Time Workshop on the same images

With the projection files above and cached weights, run the [offline benchmark](../../scripts/benchmark_workshop.py) in the worker environment.

```sh
"$WORKER_PYTHON" scripts/benchmark_workshop.py "$FRAMES/workshop" --device mps --rounds 2 > "$REPORT/workshop.json"
```

For a prompt comparison, append `--previous "$OLD_FRAMES/workshop/focus.json"` before the output redirection. The benchmark accepts the earlier saw and power saw presets after checking their labels, model revisions and image hashes. Read `preset` for the current shelf crop. The `cached` and `uncached` controls both query a full-frame power saw and must return identical mask records. A crop has different pixels and must never reuse full-frame detector features. All conditions here use the same worker. To compare worker revisions, run both revisions on the identical verified JPEGs and alternate their order across views. [Regression tests](../../tests/unit/python/test_hdri_rehearsals.py) cover the comparison.

Report the warm median for detection and the complete mask pass separately. Record slower views as well as gains. Account for model startup, file I/O and pool scheduling separately when estimating the delay a scanner user will see.

## Next roleplays to automate

| Scene | User need | Deliberate change | Failure to catch |
| --- | --- | --- | --- |
| Suburban garden and glasshouse | Keep a bloom journal between visits | Hide a bloom in shadow | Claiming a plant died when its tag disappears |
| Forest slope, autumn forest and mossy forest | Photograph bark for later identification | Turn from trunks to the canopy | Calling one trunk two trees or guessing a species |
| Rainforest trail, morning pathway and both snowy scenes | Save a landmark for a return trip | Face uphill or overexpose the path | Promising navigation from a single panorama |
| Slipway, tiled room and abbey ruins | Document a restoration project | Compare a wall and its reflection | Reporting measured damage or a safe crossing from RGB |
| Kiara interior, studio and workshop | Hand off tools and supplies after a job | Remove a disputed label and reopen the list | Repeating the old count or inventing a serial number |

For each story, check the first answer, change the evidence, ask a follow-up and inspect the highlighted tag. Automated mask conversations currently test counts and available actions. The open-ended requests above remain review ideas.
