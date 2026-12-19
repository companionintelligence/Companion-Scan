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

## Check visible instance masks and depth

Add `--masks` to either runner command to write a sibling `<scenario>.masks/` directory. For example, run `node scripts/virtual-scan-run.ts ./mask-checks all --solve --masks`. The [alignment and isolation tests](../../tests/unit/server/virtual_scan_paths.test.ts) reproject each pixel to its known surface, check the island hides the cabinets, and compare replay bytes with the option off and on. Only the JPEGs and `keyframes.jsonl` belong in a capture. Keep the answer files out of uploads, training and reconstruction.

Read `manifest.json` in each mask directory. Each frame pairs the JPEG filename and original walk sample with two raw arrays, both in top-to-bottom row order with no header or padding. An `.ids.u8` byte is the index of the nearest visible instance in `labels`. The walls share the `room` ID. Floor and ceiling have separate IDs. Each `.depth.u16le` value is an unsigned 16-bit little-endian axial depth in millimetres. Zero means no hit in either array.

For pixel `(x, y)`, multiply `[(x + 0.5 - cx) / fx, (cy - y - 0.5) / fy, -1]` by the depth in metres. Multiply this vector by the frame's camera-to-world rotation matrix and add its position. Use the manifest pose even when testing a tracking fault. It is the pose used to render the image. The [synthetic renderer](../../scripts/virtual-scan-scene.ts) provides visible surfaces only. The solve score below measures reconstruction independently of these masks.

## Replay and score

`writeVirtualScan(parent, scenario, { width: 480 })` in [virtual-scan-paths.ts](../../scripts/virtual-scan-paths.ts) writes a new `sess-virtual-<scenario>` directory containing JPEGs and `keyframes.jsonl`. The returned `files` and `records` can drive a multipart replay. Use only the frame files and records as input. Keep the sibling `<scenario>.truth.json` separate. It supplies the exact camera paths, geometry and visible pixel boxes for later checks. Bounds are left, top, right, bottom with exclusive right and bottom. The deterministic [renderer](../../scripts/virtual-scan-scene.ts) uses OpenGL camera axes, metres and a centered pinhole lens.

Pass the truth object, parsed `colmap.poses.json` and optional raw `colmap.point-cloud.ply` bytes to [scoreVirtualScan](../../scripts/virtual-scan-score.ts). The score fits rotation, translation and scale using even original sample numbers, then evaluates the odd numbered camera positions and orientations. The solver sees all available images. Absolute scale cannot be inferred from these residuals. The point check computes distance to the nearest box face, including hidden faces. It does not measure surface completeness.

The runner checks synthetic regressions at under 10 mm camera RMS, 1° orientation RMS, 1% focal error and 100 mm at the 95th percentile of sparse point distances. It verifies at least 100 points and equal counts in the model, PLY and GLB. These tolerances are specific to the rendered room. Real hardware still needs tests for motion blur, reflective surfaces, timing, sensor calibration and distance to known landmarks.

For a capture from a simulator compositor, use `scripts/test-virtual-room.mjs capture-xr`. For throughput across workers, use [the private compute benchmark](../operations/SCAN_COMPUTE.md).

## Record and reconstruct a simulator walk

[virtual-scan-replay.mjs](../../scripts/virtual-scan-replay.mjs) records the Scan simulator's scene canvas before the browser clears it. It uses the same WebGL camera, walk slider, view offsets and file reader as the app. Playwright Chromium must already be available. The script uses a fresh profile and loopback Vite server. It requires no headset, login or remote worker.

Pick a scene ID from [the catalog](../../public/simulation/environments.json) or prepare a room using local emulator assets. Keep imported rooms, recordings and derived models outside the checkout.

```sh
work=$(mktemp -d)
node scripts/virtual-scan-replay.mjs "$work/suite" relax_inn_seaview_suite_4k
node scripts/test-virtual-room.mjs capture-xr "$work/suite-solve" "$work/suite"

resources="$HOME/.pico/6.3/emulator/resources"
node scripts/prepare-simulator-room.mjs pico "$resources" "$work/apartment.room.json"
node scripts/virtual-scan-replay.mjs "$work/apartment" "$work/apartment.room.json"
node scripts/test-virtual-room.mjs capture-xr "$work/apartment-solve" "$work/apartment"
```

For an Android emulator with the same Toren1BD files, set `resources` to its `emulator/resources` directory. The converter's `pico` argument identifies the Toren1BD format. Check the input hashes and the ordered JPEG hashes in `manifest.json` before counting two runs as different scenes. This exercises the host renderer and imported assets. It does not exercise a guest camera API or the headset app.

Each run records 16 distinct 640 × 480 JPEGs, 375 ms apart. The matching `keyframes.jsonl` contains the actual rendered orientations, camera positions, timestamps and lens settings. No labels or control panels appear in the images. The recorder checks frame timing, camera movement, pose validity, dimensions, blank images and duplicates. Invalid scene names fail even if the viewer offers a fallback.

The `capture-xr` command uses this recording format for a multipart upload with a retry, local COLMAP reconstruction and metric GLB export. Compare `views` with `submitted` in `geometry.json`. Its `cameraRmsM` fits all registered cameras to the recorded walk. It cannot establish physical scale accuracy. `rejected.json` means the solver flagged the result for rescanning. The short baseline of a replay or a panorama with estimated depth can limit reconstruction.
