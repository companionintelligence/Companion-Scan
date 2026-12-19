# Can Scan recognize a room from a different approach?

19 December 2026 · [Indoor feature matrix](INDOOR_MAPPING_MATRIX.md) · [Pilot criteria](../pipelines/openvps.md#pilot-acceptance)

**[New return tests](#new-angles-and-map-timing) aligned 41/72 pairs with the updated default, 48/72 with optional recovery and 67/72 after revising four reference maps.** The paired baseline was 37/72. All four revised rooms reached 8/8 with optional recovery disabled. Keep the existing placement until the user accepts a verified match. Offer manual floor selection and sync marks on refusal.

## Original matched runs

| Map sampling | Same room accepted | Wrong room accepted | P90 position and heading on accepted queries | Warm P50 and P95 |
| --- | ---: | ---: | ---: | ---: |
| 16 evenly spread images | 47/72 (65.3%) | 0/72 | 0.024 m · 0.45° | 232 / 538 ms |
| 30–32 evenly spread images | 60/72 (83.3%) | 0/72 | 0.013 m · 0.24° | 269 / 980 ms |
| 27–32 after excluding close views | 23/72 (31.9%) | 0/72 | 0.026 m · 0.40° | 286 / 737 ms |

Each room contributes eight disjoint two-photo queries per run. Here are the accepted counts. A refusal stays in the denominator.

| Room | 16 | Up to 32 | Close views excluded |
| --- | ---: | ---: | ---: |
| Bedroom | 5 | 8 | 0 |
| Corridor | 3 | 8 | 0 |
| Furniture-filled | 8 | 8 | 8 |
| Game Room | 3 | 1 | 0 |
| High ceiling | 7 | 7 | 7 |
| L-shape | 2 | 5 | 0 |
| Living Room | 8 | 7 | 0 |
| Office | 8 | 8 | 8 |
| Trapezoidal | 3 | 8 | 0 |

- In Game Room the larger map produced five ambiguous refusals. More photos alone did not fix repeated detail. Six rooms accepted no query at all after excluding close views. Across the strict run there were 46 no-match and three weak-match refusals.
- The 16-image sample had 30 pairs with at least one close reference. The larger sample had 69. The stress run discards map views closer than **both** 20 cm and 12° to any same-room query image before resampling. This changes the reference set and sometimes its size. It tests viewpoint dependence, without estimating the distribution of real visits.
- Timings are one local CPU run per configuration. They cover [locateInScan](../../server/vps/rgbd.ts), excluding the first query on each map. Each timing distribution mixes 63 positive and 72 negative calls and excludes network, decoding the archive and generating the depth maps. Percentiles use nearest ranks. Position and heading errors are measured only for accepted positive queries.

## Reproduce offline

Use separate directories of [Meta simulator replays](META_SIMULATOR_REPLAY.md). The map set used the [longer sweeps](SCENE_REVIEW_PARITY.md#nine-room-follow-up) with 712 total left-eye views. The visit set used the earlier 16-view arc in each room. Install [CPU dependencies](../../scripts/requirements-vps-cpu.txt) in an isolated Python environment. Run from the repository root with Node supporting TypeScript.

```sh
node --test tests/unit/node/indoor_position_replay.test.ts tests/unit/node/room_seed.test.ts
node scripts/replay-indoor-position.mjs "$PYTHON" "$MAPS" "$VISITS" 16 even > even16.json
node scripts/replay-indoor-position.mjs "$PYTHON" "$MAPS" "$VISITS" 32 even > even32.json
node scripts/replay-indoor-position.mjs "$PYTHON" "$MAPS" "$VISITS" 32 novel > novel32.json
```

The [runner](../../scripts/replay-indoor-position.mjs) checks identical room metadata and rejects repeated JPEGs within each map and its query sets. Reference depth comes from the [projected simulator mesh](../../scripts/replay-mask-depth.mjs). The local RGB-D matcher sees relative camera motion in a two-frame pair. The evaluation uses the second camera’s absolute pose for scoring. The stress filter alone also sees absolute visit poses when choosing the reference set. Negative pairs come from the next room in the fixed list, wrapping at the end. All runs reuse the same queries. JSON contains the sampling counts, per-room refusals, warm timings and individual outcomes.

These are recorded synthetic scenes with ideal relative tracking and unchanged geometry. They cannot establish physical accuracy or performance on a changed building. The experiment uses Scan’s local matcher. It does not exercise a hosted OpenVPS service, floor inference, radios or a live headset.

## Next experiment

Select reference images by visual diversity and spatial coverage without seeing query poses. Compare against the three controls above. Retain refusal thresholds and record each false offer, especially for look-alike rooms on different levels. Obtain at least 30 independent physical checkpoints across three passes with changed lighting and directions before enabling automatic suggestions. Apply the [positioning pilot criteria](../pipelines/openvps.md#pilot-acceptance) to device results.

## Guarded return matching

On the same 27–32 reference stress test, the original matcher aligned **23 of 72** returns and the revised matcher aligned **37 of 72**. Game Room went from **0 to 7 of 8**. All nine reference and visit manifests matched. Neither run offered a pose on any of the 72 wrong-room pairs. The [comparison tool](../../scripts/compare-indoor-position.mjs) counts a positive only when it meets both provisional limits, at most 0.50 m of position error and 10° of heading error. This offline score uses the withheld pose after the matcher has decided. The device never sees that answer.

| Room | Original aligned | Revised aligned | Remaining refusals |
| --- | ---: | ---: | ---: |
| Bedroom | 0 | 5 | 3 |
| Corridor | 0 | 0 | 8 |
| Furniture-filled | 8 | 8 | 0 |
| Game Room | 0 | 7 | 1 |
| High ceiling | 7 | 8 | 0 |
| L-shape | 0 | 0 | 8 |
| Living Room | 0 | 0 | 8 |
| Office | 8 | 8 | 0 |
| Trapezoidal | 0 | 1 | 7 |

- **Method.** A fresh Meta XR Simulator visit produced 16 stereo poses per room. All 144 left images matched the earlier visit byte for byte. The reference sweeps were unchanged. The matcher tries calibrated, paired map rays where projected mesh depth is weak. [Regression tests](../../tests/unit/python/test_vps_rgbd.py) exercise competing positions and insufficient independent views. A provisional version matched seven Living Room pairs with about 20° heading error. The stricter version refused them. Repeat the reference capture with stable image timing before drawing conclusions about that scene.
- **Cost.** In this paired rerun warm P50/P95 changed from 524/1,374 ms to 1,037/2,692 ms. Accepted P90 position and heading changed from 0.026 m and 0.40° to 0.025 m and 0.31°. The CPU was also running other tests. These observations do not estimate phone latency.
- **Repeat.** Use the same [replay runner](../../scripts/replay-indoor-position.mjs) on each worker version. The earlier table uses a historical runner without manifests. Recreate the baseline with the current scoring code and the original worker. The [comparison checks](../../tests/unit/node/indoor_position_replay.test.ts) reject changed inputs, duplicate visits and missing controls.

```sh
node scripts/compare-indoor-position.mjs original.json revised.json
SCAN_VPS_SPARSE_DEPTH=1 node scripts/replay-indoor-position.mjs "$PYTHON" "$MAPS" "$VISITS" 32 novel > sparse.json
node scripts/compare-indoor-position.mjs revised.json sparse.json
```

The optional sparse experiment uses wide-angle ORB features with multiple registered depth views. In the matched run this aligned 44 of 72, adding seven L-shape returns, with zero wrong-room offers. P90 errors on accepted returns rose to 0.035 m and 0.58°. Leave it disabled pending more wrong-room, camera-timing and device measurements. A separate trial with new reference photographs must be reported separately because the input manifests change.

### Repeated floors in smaller maps

Also run the [replay](../../scripts/replay-indoor-position.mjs) with `16 novel`. In an earlier version the evenly sampled Bedroom map offered three incorrect positions, each about 4.42 m away. All matched features on those six images were within 3 cm of the repeating floor. The [horizontal-plane regression](../../tests/unit/python/test_vps_rgbd.py) now requires four distinct pixels more than 10 cm from the median supporting height for a triangulated pose. Each pixel gets one vote across camera pairs. The check uses the gravity-aligned map frame and does not assume the floor is at Y = 0. In the Bedroom replay all three incorrect offers became refusals. Keep manual marks available and ask for an angled view of a wall or a fixed object when only flooring is visible.

### Separate capture experiments

These tests change the reference photos. Keep them out of the paired totals above. In each case the visit retained its eight original two-photo attempts, with eight controls from another room. Each reference session was decoded separately. Only the synthetic stage, with matching room geometry, was used to group registered depth views for this offline diagnostic.

| Reference change | Aligned | Wrong-room offers | What to test next |
| --- | ---: | ---: | --- |
| Living Room, same 116 target poses. Wait for 14 stable pose samples and two matching captures per eye before moving. | 8/8 | 0/8 | Verify exposure timestamps against poses on a real device. A stationary simulator can reproduce identical images. Real camera noise makes byte equality unsuitable for live capture. |
| Corridor, four lateral passes at different heights facing the two cabinets. Use 40 poses selected from the room bounds, then the sparse trial. | 8/8 | 0/8 | Verify side views of both landmarks in a second corridor. Repeat with the cabinets moved and check for mistaken offers. |
| Trapezoidal Room, 44 oblique views toward fixed landmarks, with sparse mode enabled. | 7/8 | 0/8 | Repeat with changed light and furniture. Confirm that the reference still contains stable architectural features. |

Retain manual placement when geometry repeats. The [duplicate-wall regression](../../tests/unit/python/test_vps_rgbd.py) also exercises the ordinary registered-depth path when each camera alone has too little support. Two strong pooled positions 10 m apart must fail in either reference order.

## New angles and map timing

Each of the nine Meta XR Simulator rooms contributed one new 16-pose visit. The [stereo exporter](../../tests/unit/node/meta_scene_replay.test.ts) validated 288 distinct images within their captures. Only left-eye photographs went to the matcher. Each consecutive pair was one attempt, for eight attempts per room. All eight attempts share a single camera arc. All visits used the same target poses as the previous exercise. The 16 Living Room left images differed, so both implementations were rerun on the new material.

The [paired check](../../tests/unit/node/indoor_position_replay.test.ts) compares camera, image and registered-depth manifests. For the first three columns the references were identical. Each retained 27–32 images after removing map views within both 20 cm and 12° of any visit pose. The ground truth filter can only remove views. The worker gets relative poses. A return counts when both error limits hold on the second photo, at most 50 cm and 10° heading. A refusal stays in the denominator.

| Room | Before | Updated default | Recovery on | Revised maps |
| --- | ---: | ---: | ---: | ---: |
| Bedroom | 5 | 4 | 4 | 4 |
| Corridor | 0 | 0 | 0 | 8 |
| Furniture-filled | 8 | 8 | 8 | 8 |
| Game Room | 7 | 7 | 7 | 7 |
| High ceiling | 8 | 8 | 8 | 8 |
| L-shaped Room | 0 | 0 | 7 | 8 |
| Living Room | 0 | 0 | 0 | 8 |
| Office | 8 | 8 | 8 | 8 |
| Trapezoidal Room | 1 | 6 | 6 | 8 |
| **Total out of 72** | **37** | **41** | **48** | **67** |

### What changed on fixed maps

- [CPU matching](../../tests/unit/python/test_vps_performance.py) uses blocks of descriptor scores to rule out impossible ratio matches before exact distance calculation. It bounds temporary storage, skips impossible veto fits and stops after a failed frame. The [service test](../../tests/unit/server/vps_rgbd.test.ts) checks cache invalidation and refusal after reference deletion.
- [One-to-one support](../../tests/unit/python/test_vps_consensus.py) checks unique pixels and 3D points after fitting. The [competing-wall check](../../tests/unit/python/test_vps_rgbd.py) also considers evidence outside the first 16 stereo views. Bedroom lost one alignment. Its repeating floor supported a position 3.49 m away. Keep the refusal and request a turn toward a doorway or shelf.
- [Wide-angle recovery](../../tests/unit/server/vps_sparse_depth.test.ts) remains opt-in with `SCAN_VPS_SPARSE_DEPTH=1`. With the original maps it recovered seven extra L-shaped pairs. Using only 16 references across the suite yielded 17/72 aligned with zero incorrect offers in 72 wrong-room attempts. Small maps still need more coverage.
- [Exposure and blur handling](../../tests/unit/node/wp-ios-capture.test.ts) spaces keyframes from the last queued exposure and allows one stationary retry after sending a blurry fallback. The [walk guidance](../../tests/unit/node/room_photo_views.test.ts) calls for a pause or a side view. The simulator trials used scripted camera moves and did not test people following those prompts.

The baseline on `91403dde` and revised opt-in worker took 738 → 385 ms warm median and 1,459 → 1,009 ms P95. Each run included 135 local CPU requests after excluding the first call to each room. That includes wrong-room controls. The 63 warm same-room attempts alone took 817 → 400 ms median. The P90 position and heading errors on accepted returns rose from 2.50 cm and 0.31° to 2.92 cm and 0.40°. The requests were run sequentially under varying local load. Treat this as a development comparison. The default and map-change confirmation runs used parallel workers and their timings are excluded.

### Map repairs and new views

The [stereo timing audit](../../tests/unit/python/test_simulator_stereo.py) used the original right eye to diagnose a sustained offset on the **reference** sweep only. In Living Room, left images 1–25 matched the previous right exposure. The new reference reassigned those 25 left views, omitted pose 25 and kept the other poses unchanged. Depth was projected again. The source replay was preserved. This derived reference cannot be used as an independent right-eye quality test. A device recording needs actual exposure timestamps and tracking state.

The [view planner](../../scripts/simulator-nerf/test_plan_simulator_views.py) uses measured room boundaries, anchored furniture and the mesh. It checks clearance and requests discrete simulator stops. It does not use any visit photos. The [reference exporter](../../tests/unit/node/meta_scene_replay.test.ts) keeps runtime restarts separate. Only the temporary reference index groups separately validated views on a byte-identical synthetic stage. Do not combine independent device sessions this way.

The revised maps used 32 references from the repaired Living Room sweep, 32 from 40 new lateral stops in Corridor, 29 from 32 stops in the recessed arm of L-shaped Room, and 32 from 44 oblique stops in Trapezoidal Room. The other five maps did not change. The revised maps aligned all 32 returns in the four target rooms with recovery both off and on. Across all nine, 67/72 aligned with a P90 position error of 2.63 cm and heading error of 0.46°. Four Bedroom pairs and one Game Room pair were refused. The two revised-map runs each refused all 576 wrong-room pairs, as did the original-map recovery run. These checks reuse the same recorded visits across conditions. They cannot establish a field false-positive rate.

Next, capture independent returns at a different height and lighting level. Test the Bedroom with a sideways view of a fixed corner. In Game Room collect an additional angle on the shelving. Verify the high-ceiling case separately. Its 18.2 cm P90 position error was the highest in the suite despite all eight alignments passing.

### Reproduce the checks

Use fresh output paths. Prepare the standard [nine-room export](META_SIMULATOR_REPLAY.md) first. The planner prints requested poses. Capture those in the simulator, verify the actual camera poses and stereo frames, and export each measured room. Put unchanged maps alongside the replacement references.

```sh
node scripts/replay-indoor-position.mjs "$PYTHON" "$MAPS" "$VISITS" 32 novel > default.json
SCAN_VPS_SPARSE_DEPTH=1 node scripts/replay-indoor-position.mjs "$PYTHON" "$MAPS" "$VISITS" 32 novel > recovery.json
node scripts/compare-indoor-position.mjs default.json recovery.json
SCAN_VPS_SPARSE_DEPTH=1 node scripts/replay-indoor-position.mjs "$PYTHON" "$MAPS" "$VISITS" 32 novel all > controls.json
"$PYTHON" scripts/audit_simulator_stereo.py "$SWEEPS/LivingRoom" "$MAPS/LivingRoom" --write-reference "$REVISED/LivingRoom"
"$PYTHON" scripts/simulator-nerf/plan_simulator_views.py "$SWEEPS/Corridor" > stops.json
node scripts/meta-scene-replay.mjs --references "$EXTRA/Corridor" "$REVISED/Corridor"
SCAN_VPS_SPARSE_DEPTH=1 node scripts/replay-indoor-position.mjs "$PYTHON" "$REVISED" "$VISITS" 32 novel all Corridor > corridor.json
```

Compare paired results only when inputs match. The `all` option checks every other room. Append a room name to test just that reference, or omit it for the complete matrix. Validate changed lighting, moved furniture, a second approach and real camera timing before field rollout. Keep manual sync available whenever the matcher declines.
