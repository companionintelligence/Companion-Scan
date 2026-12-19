# Review object identities

## Editor

Run Grounded SAM 2 on an RGB-D session. In Spatial authoring, pick a numbered object, open Source observations and choose Show frame. Show mask checks the selected session, scan, photo bytes, mask index, box and mask bytes before tinting the silhouette. A changed mask leaves the photo visible. If another photo joined two supported instances, Review joined box shows the rejected observation. A split here edits identity links across observations. It cannot paint new pixels into a mask.

To combine two candidates, confirm one object, select the second, then select the first in Identity. Compare both photographs where available. Center distance appears only when the observations share a metric frame. Link to this object saves the identity. Split off observation returns the selected sighting to review. Its location and image stay separate across automatic matching. A split keeps the original anchor, history and overlays with their owner. To undo, link the observation back to the confirmed identity.

Checks live in [mock-spatial-editor.spec.ts](../../tests/mock-spatial-editor.spec.ts), [scene_graph.test.ts](../../tests/unit/server/scene_graph.test.ts) and [test_mask_geometry.py](../../tests/unit/python/test_mask_geometry.py). The two-chair fixture checks all 24 frame orders and requires zero votes in the gap.

## Offline evaluation

[replay-mask-depth.mjs](../../scripts/replay-mask-depth.mjs) reads one directory created by [Meta replay](META_SIMULATOR_REPLAY.md) and writes a separate simulator fixture. It projects the foremost triangles into each selected image. These are simulated optical-axis depths, independent of the detector labels. They cannot establish sensor accuracy. [room_seed.test.ts](../../tests/unit/node/room_seed.test.ts) checks occlusion and source isolation.

```sh
node scripts/replay-mask-depth.mjs "$SESSION" "$OUTPUT" 16
```

Use those JPEGs for both mask passes with [the installed worker](../pipelines/grounded-sam2.md). Compare [the default prompt](../../server/grounded_sam2.ts) at 0.30 to the same prompt ending at lamp. Match JPEG hashes before comparing repeated groups. In the nine original 16-view arcs, the expanded pass produced 734 proposals and 69 groups with at least three observations. It found storage in previously empty NanoDet rooms, including an L-shape cabinet in seven views, a Furniture-filled cabinet in 16, a High ceiling dresser in 13 and a Trapezoidal cabinet in 14. Duplicates and incorrect labels remain. Groups count proposals across views, without certifying distinct objects.

The [three-class score](../../scripts/score_mask_instances.py) uses 24 approximate boxes marked by visual inspection of seven TUM Freiburg 1 Desk photos from [the desk replay](../pipelines/grounded-sam2.md). Run it on each worker result with `python3 scripts/score_mask_instances.py result.json`. [Scorer tests](../../tests/unit/python/test_score_mask_instances.py) reject mismatched JPEGs and prevent two detections receiving credit for one label. The cutoff is 0.50 box IoU with one-to-one matches within each class and frame. Results on these photos only, with each prompt at 0.30, were as follows.

| Prompt | Matched / predicted | Precision | Recall |
| --- | ---: | ---: | ---: |
| Original 10 classes | 21 / 32 | 65.6% | 87.5% |
| 16 classes including television | 9 / 16 | 56.3% | 37.5% |
| 15 classes without television | 20 / 29 | 69.0% | 83.3% |

Television competed with monitor. Removing it recovered 11 monitor matches while leaving one fewer than the original. This small prompt-selection set needs independent human annotation and more rooms before making broader accuracy claims.
