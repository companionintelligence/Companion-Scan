# Virtual kitchen walks

Use these walks to reproduce failures in camera registration, tracking and the handoff to Brush without collecting anyone’s photos. The [scenario tests](../../tests/unit/server/virtual_scan_paths.test.ts) check occlusion, metric depth, timestamp gaps, tracking changes, coordinate conventions and scoring. The [local runner](../../scripts/virtual-scan-run.ts) exercises the production COLMAP driver and its GLB export. It disables worker routing for this check.

## Run

From a checkout with Node 26 and the locked packages installed, give each run a new output directory. Its parent must exist.

```sh
node --test tests/unit/server/virtual_scan_paths.test.ts
node scripts/virtual-scan-run.ts ./kitchen-frames kitchen
node scripts/virtual-scan-run.ts ./kitchen-checks all --solve
```

The second command only writes the fixture. The third requires a local COLMAP installation on PATH or in `COLMAP_BIN`. Read `results.json` and check both `status` and `passed`. A missing tool fails a requested solve. The rotation control is expected to fail reconstruction or receive a rescan verdict. Its `passed` field records whether Scan rejected it for the expected reason.

| Scenario | Input | Expected result with `--solve` |
| --- | --- | --- |
| `kitchen` | 16 views of the island, appliances, cabinets, floor and ceiling | All views registered and a ready GLB |
| `dropout` | Four missing samples, including two consecutive drops | The 12 remaining images register despite timing gaps |
| `tracking-reset` | A new origin and heading at sample 10 | Image geometry recovers. The tracker comparison stays within one epoch or is omitted. The dataset test verifies that Brush uses only the larger recorded epoch. |
| `wrong-track` | Same images as the clean walk, recorded poses paired to the wrong samples | The solved images still fit the room. Scan flags a tracking path mismatch and recommends a rescan. |
| `rotation-only` | Turn at a fixed spot without walking | No usable reconstruction |

## Replay and score

`writeVirtualScan(parent, scenario, { width: 480 })` in [virtual-scan-paths.ts](../../scripts/virtual-scan-paths.ts) writes a new `sess-virtual-<scenario>` directory containing JPEGs and `keyframes.jsonl`. The returned `files` and `records` can drive a multipart replay. Use only the frame files and records as input. Keep the sibling `<scenario>.truth.json` separate. It supplies the exact camera paths, geometry and visible pixel boxes for later checks. Bounds are left, top, right, bottom with exclusive right and bottom. The deterministic [renderer](../../scripts/virtual-scan-scene.ts) uses OpenGL camera axes, metres and a centered pinhole lens.

Pass the truth object, parsed `colmap.poses.json` and optional raw `colmap.point-cloud.ply` bytes to [scoreVirtualScan](../../scripts/virtual-scan-score.ts). The score fits rotation, translation and scale using even original sample numbers, then evaluates the odd numbered camera positions and orientations. The solver sees all available images. Absolute scale cannot be inferred from these residuals. The point check computes distance to the nearest box face, including hidden faces. It does not measure surface completeness.

The runner checks synthetic regressions at under 10 mm camera RMS, 1° orientation RMS, 1% focal error and 100 mm at the 95th percentile of sparse point distances. It verifies at least 100 points and equal counts in the model, PLY and GLB. These tolerances are specific to the rendered room. Real hardware still needs tests for motion blur, reflective surfaces, timing, sensor calibration and distance to known landmarks.

For a capture from a simulator compositor, use `scripts/test-virtual-room.mjs capture-xr`. For throughput across workers, use [the private compute benchmark](../operations/SCAN_COMPUTE.md).
