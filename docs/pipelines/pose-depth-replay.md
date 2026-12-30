# Testing a second view and a recovered camera pose

[Continuous walkthroughs](continuous-walk.md) · [Decision record](pose-depth-and-ask.md) · [Ask diagnostics](../operations/SPATIAL_MCP.md) · [Adapter tests](../../tests/unit/python/test_rescan_candidates.py)

## Which view would help?

Run the [boundary evaluation](../../tests/support/score-rescan-boundaries.py) on the four translated triplets per room from the [calibrated replay](spatial-replay.md#compare-recovery-with-a-stereo-and-model-hybrid). The input folders contain JPEGs with tracking and frozen, posed MapAnything Apache predictions. Use a fresh output directory. The scorer writes both sets of predictions before opening the first reference image.

~~~sh
"$PY" tests/support/score-rescan-boundaries.py "$WORK/sweeps" "$WORK/mapped" "$WORK/edges"
"$PY" scripts/rescan_depth.py guide "$WORK/sweeps/Corridor/session" "$WORK/mapped/Corridor"
~~~

The [offline guide](../../scripts/rescan_depth.py) looks across a depth jump or a hole left at a silhouette. It requires a vertical run of depth changes, locally stable depths on each side and a matching difference from stereo on the selected row. The suggested side is the farther side of the edge in the source image. The estimate gives no information about safe walking space. `supportPixels` counts model candidates near the selected pixel. Stereo tests the two windows beside it.

On the December 21 development scenes, out of 36 centre views, the model-only comparison offered 26 suggestions. In 20 the farther side agreed with the simulator and the two reference depths differed by more than 10 cm. The stereo check offered 11, all in agreement, and abstained on 25. A conservative filter loses useful prompts too. No edge suggestion alone confirms a wall. The live scanner uses the separate [patch evidence checks](../../tests/unit/node/rescan_patches.test.ts).

## Comparing a local depth estimator

The [boundary scorer](../../tests/support/score-rescan-boundaries.py) runs a second pass on the first pass's abstentions. It tries several pixel spans across each potential edge. A hint requires independently stable stereo windows on both sides, a matching depth order and ratio, and support at a second row outside the original windows. The [negative controls](../../tests/unit/python/test_rescan_candidates.py) cover ramps, reversed depth, isolated rows, missing values and mismatched grids.

| Offline development replay, nine rooms | Directions offered | Farther side agreed | Abstentions |
| --- | ---: | ---: | ---: |
| Posed MapAnything plus the original stereo check | 11 of 36 | 11 | 25 |
| Additional hints on those abstentions | 10 of 25 | 10 | 15 |
| Combined | 21 of 36 | 21 | 15 |

These results use the same development scenes used to refine the checks. The score tests the order of two reference depths across a boundary. It does not measure how much geometry a return view would add, or establish that the space is safe to enter. The live scanner still requires new evidence. The command below inspects the additional hints for one room.

~~~sh
"$PY" scripts/rescan_depth.py guide "$WORK/sweeps/Corridor/session" "$WORK/mapped/Corridor" --advisor
~~~

The offline adapter accepts two separately pinned checkpoints. The [v2 small](https://huggingface.co/microsoft/moge-2-vits-normal) and [v3 large](https://huggingface.co/microsoft/moge-3-vitl) weight cards list CC BY-NC-SA 4.0. Keep them out of releases and hosted jobs pending clearance for the intended use. No pretrained MoGe inference was included in these measurements.

For an approved local experiment, supply the matching [MoGe package](https://github.com/microsoft/MoGe/tree/7ff472ddecc2f05fa2efc5396337b3e0de5f7247) and a local checkpoint. No download or install step is part of the scanner. Use one camera-Z prediction per original pixel. An off-axis principal point or unequal focal lengths require rectification before this adapter. The scorer validates checkpoint, revision, photo and capture hashes. Output labels retain the actual predictor, even though the second arm keeps its legacy JSON key `mapped`.

~~~sh
mkdir -p "$WORK/test-depth"
"$PY" scripts/rescan_depth.py moge "$WORK/sweeps/Corridor/session" "$WORK/test-depth/Corridor" \
  microsoft/moge-2-vits-normal "$LOCAL_CHECKPOINT" --device cuda
"$PY" tests/support/score-feedforward-depth.py "$WORK/sweeps/Corridor" \
  "$WORK/test-depth/Corridor" "$WORK/test-depth-result"
~~~

Repeat with a new directory per room before using [paired rays](../../tests/support/paired-feedforward-rays.py). Compare raw and independently scaled arms on the same valid pixels. Check abstentions, the near matches and the large errors together. See [the full mocked estimator round trip](../../tests/unit/python/test_depth_comparison.py).

Once each room has a matching local prediction bundle, use this command to compare both advisors on the same abstained views. The scorer checks the model identity, input hashes, camera calibration and depth files before opening the scoring references. Mixed checkpoints or partial sets fail the run.

~~~sh
"$PY" tests/support/score-rescan-boundaries.py "$WORK/sweeps" "$WORK/mapped" "$WORK/advisors" --moge "$WORK/test-depth"
~~~

Read `totals.mapAdvisor` and `totals.mogeAdvisor` for the extra prompts alone and `combined` for first-pass plus extra prompts. Without `--moge`, each room records `moge.status` as `unrun`. The scorer reads recorded predictions and never loads weights.

## Importing a provisional trajectory

The [ViPE interchange tool](../../scripts/replay_pose_candidate.py) is offline. Use an authorized clip from [the walkthrough fixture](continuous-walk.md). The export directory must be new. Each numbered folder contains ordered images. Its adjacent manifest maps local image ordinals to source indices, times, image hashes and the tracking frame. A discontinuity, camera change, tracking reset or interval over 100 ms starts another clip.

~~~sh
"$PY" scripts/replay_pose_candidate.py "$WALKS/Corridor/session" "$WORK/clips" prepare
"$PY" scripts/replay_pose_candidate.py "$WALKS/Corridor/session" "$WORK/candidate.json" \
  import 0 "$SOURCE_FINGERPRINT" "$SOLVER_POSE_NPZ" "$EXPECTED_POSE_SHA256"
~~~

Use both fingerprints from the same trusted solver job receipt. Computing the expected hash from an incoming file during import would defeat the substitution check. Preserve image order and frame rate at the solver. The [ViPE output format](https://github.com/nv-tlabs/vipe/blob/d3e4f09b950bac18d92c2cc3a44c3d58ec84c9df/vipe/utils/io.py#L148-L173) uses the solver’s local frame indices in `inds` and 4 × 4 OpenCV camera-to-world matrices in `data`. Neither model software nor weights ship with this importer.

Fit rotation, scale and translation against retained anchors only. Require at least three anchors spanning 10 cm, with a maximum 5 cm position and 3° angular residual. Decline gaps with missing images, inadequate displacement, excessive motion or unbounded endpoints. The proposed poses stay in a separate file with `measured: false`. Compare their `estimates` with [scoreWalk](../../tests/support/continuous-walk.mjs) only after freezing all clips. The source trajectory, scale, tracking epochs and sync points remain authoritative.

Synthetic round trips across 27 clips retained 270 eligible pose estimates and added no cross-reset, rotation-only or missing-image joins. The test deliberately re-expressed interpolation results in different coordinate systems. It measures interchange fidelity. Video inference, calibration drift in physical rooms and GPU performance need independent trials.
