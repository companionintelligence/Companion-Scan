# Compare two visits in one coordinate frame

This experimental local tool estimates the relative position, rotation and scale of two [reconstructed rooms](video-room.md). Use it for visual review only. Dimensions, gravity, real-world anchors, object identity and motion remain unverified. Repeated furniture and a large object that changed position can still lead to a plausible but wrong match.

Use the Python environment from the reconstruction guide. From the repository root, change to `scripts` and pass two distinct, framed Scan proposal GLBs followed by a new private directory.

```sh
cd scripts
python -m video_room.align "$HOME/first/room.glb" "$HOME/second/room.glb" "$HOME/comparison"
```

- The first visit moves into the second visit's arbitrary coordinate system. Keep both originals unchanged. For several views of a room, align each to the same reference. Check every pair independently.
- Exit 0 produces `aligned.glb` and `alignment.json`. The transformed copy preserves its own camera, texture coordinates and editable pieces. Open both it and the unchanged second GLB in one scene to inspect overlap. Do not center or resize either file separately.
- Exit 1 produces only a rejection report. Keep the visits separate. Capture more shared surfaces at several depths and locations. Exit 2 indicates an input or output problem.
- Treat the models and reports as private. Textures can contain identifying details. The report binds its matrix to these exact files by SHA-256. If either model changes, run alignment again. Matching fingerprints do not authenticate the source or prove that the files represent one room.

Inspect shared fixed features near the edges as well as the center. Compare cabinets and doorways at different depths. Reject a result that lines up on only one appliance or changes significantly around corners. Gaps in either model are unknown. Never infer that an item was removed from a gap.

## Reading the report

The [registration code](../../scripts/video_room/align.py) matches distinctive image features in both directions and lifts them onto visible triangles. It reserves every fourth match in a deterministic shuffle before fitting a proper rotation, positive uniform scale and translation. Repeated orientations in a small image cell count once. The [alignment tests](../../scripts/video_room/test_alignment.py) cover known transforms, withheld mismatches, partial outliers, ambiguous transforms, flat surfaces, input validation and file isolation.

| Field | Interpretation |
|---|---|
| `accepted` and `reason` | A passing proposal still needs review. Rejected pairs have no transform or aligned model. |
| `movingToReference` | Row-major 4×4 matrix for a column vector [x, y, z, 1] in the original first GLB. The copy already has this transform applied. |
| `matches`, `inliers`, `regions` | Candidate matches, agreements including withheld matches, and spatial distribution in image cells. The fit requires at least 18 agreements in total, at least 12 training agreements, support across multiple mesh parts and at least three populated training regions on both sides. |
| `heldOutMatches`, `heldOutInliers` | Correspondences excluded from fitting and how many fall within tolerance. These are features of the same models, not new camera frames. At least four must agree. |
| `medianErrorFraction`, `p90ErrorFraction` | Median and 90th percentile for agreeing matches only. Each distance is the larger of the forward and inverse errors relative to the respective visit's robust diagonal, taken between the 5th and 95th vertex percentiles per axis. Tolerance is 1.5% in both directions. |
| `regionDriftFraction` | Sensitivity to dropping one occupied image cell at a time. The fit is rejected if the estimated drift bound within half a source diagonal of the overlap center exceeds 4%. This is not a physical error bound. |

The [reader](../../scripts/video_room/alignment_model.py) accepts only the bounded Scan proposal format. It does not resolve external textures or run embedded code. Run the [procedural checks](../../scripts/video_room/test_alignment.py) from `scripts` with `python -m unittest video_room.test_alignment -v`.
