# Replay a captured Meta XR Simulator room

Use a local room directory with the OpenXR stage measurements and calibrated simulator images. A desktop passthrough probe supplies these inputs. No headset, service account or Android app is involved in replay.

* `bounds/scene.csv` contains one semantic label, a semicolon and 13 comma-separated numbers per anchor. These are position XYZ, orientation quaternion XYZW, plane or box local minimum XYZ, size XYZ in metres. All transforms are right handed, Y up, camera forward along −Z.
* `bounds/floor.csv` and `bounds/ceiling.csv` hold the original local UV contours, one coordinate pair per line. Without a contour the extent is marked as such. An exact repeated closing prefix is trimmed. Concave contours stay concave.
* `transforms.json` references JPEGs in `frames/`. Optional `transforms-right.json` references `right/`. Both contain camera-to-world OpenGL matrices, w, h, fl_x, fl_y, cx and cy per frame or at top level. If present, per-image SHA-256 hashes must match. Keep both original manifests, pose samples and images alongside the export.

From the checkout with dependencies installed, run the following with separate input and output directories.

```sh
node scripts/export-simulator-room.mjs "$CAPTURE" "$OUTPUT" "LivingRoom"
node --test tests/unit/node/simulator_gltf.test.ts tests/unit/server/{quest_room,floor_plan_scene}.test.ts
```

Open `room.glb` alone, or keep `room.gltf`, `room.bin` and `room.jpg` together. The default scene carries a node for each supplied anchor, including position-only observations. Calibrated camera extras preserve the asymmetric projection that standard glTF perspective cameras cannot express. Surface projection uses approximate visibility against the supplied proxies. Occlusions, texture seams and uncovered regions are expected. Category colour fills missing observations. Furniture bounds describe proxies. Identifiers are deterministic local keys derived from the capture, not persistent device identifiers.

To inspect in Scan, start a **separate** local server with empty scan, world and session directories, `LISTEN_HOST=127.0.0.1`, `INFERENCE_MODE=mock` and authentication disabled. Use its port explicitly. This step creates a Place, uploads the images and model and runs floor-plan and correspondence jobs. The labels are from the runtime. The mock detector does not generate these records. Capture times in the replay session are file modification times. Refer to the original manifests for OpenXR timestamps.

```sh
node scripts/import-simulator-room.mjs "$CAPTURE" "$OUTPUT" 19371
```

Open the URL in `editor.json`. Repeating the command with that file present checks the existing entry. Compare `verification.json`, `scene-graph.json`, `inventory.json` and `plan.json` to the source geometry. Single-scan observations do not establish cross-visit identity. Agreement tests coordinate conversion, not device accuracy.

If a matching neural capture has been trained, pair its learned point export with the measured scene.

```sh
node scripts/combine-simulator-field.mjs "$OUTPUT" "$FIELD"
```

The field directory must contain `field.pt`, `metrics.json` (source path and hash per image, held-out PSNR), `geometry.json` (point count) and a `field-points.glb` with vertex colours and stage metadata. Keep the neural checkpoint for rendering. In `combined.glb`, select the second scene for the estimated density points. Many viewers initially display only the first scene. Do not take measurements from the neural point cloud.

## Rehearse a Quest save from stereo captures

Use the [stereo replay tool](../../scripts/meta-scene-replay.mjs) to compare a reconstruction that estimates its own poses with one that has OpenXR tracking. The inputs are recordings from a desktop passthrough probe. This command runs offline and creates a new private output directory. Keep the recordings, outputs and any trained models outside public assets and source control.

```sh
node scripts/meta-scene-replay.mjs "$CAPTURE" "$NEW_OUTPUT"
```

This mode requires both camera manifests, JPEGs in matching pairs, image SHA-256 values, increasing `xrPoseSampleTimeNs` per eye and both floor and ceiling contours. Use one uninterrupted static-scene survey per room. Hold the rig steady while recording each pair. Separation is measured in the left camera frame. The replay expects parallel cameras, a 40–90 mm lateral baseline and less than 1 mm off-axis drift. These limits describe the test rig. The reported time skew matters for scenes with moving subjects.

| Output | Use |
| --- | --- |
| `sess-meta-raw/` | Feed the left JPEGs and numeric lens data to COLMAP. These records omit tracking. |
| `sess-meta-posed/` | Feed the same JPEGs with calibrated OpenGL camera-to-world poses to Brush or a local Quest session test. |
| `room.json` | Supply this as the `room` field of a posed Quest finalize request on an isolated test server. It contains the measured planes and any supported native global mesh. |
| `expected.json` | Compare the derived plan, runtime object observations and camera references with pipeline outputs. Use original right-eye JPEGs to evaluate novel views. No right-eye bytes enter either session. |
| `replay.json` | Inspect image counts, stereo baseline, maximum timing skew, floor area, ceiling height, planes and mesh triangles. |

Use separate session directories for each trial. The two inputs share the same capture. Measuring a plan against those source planes checks conversion consistency. Assessing absolute accuracy requires independent measurements. Runtime object labels provide references, never detector predictions.

### Check for delayed compositor images

A settled head pose can arrive before the corresponding image. For a new static survey, hold each stop, discard the first composited image after moving, and recheck the pose while acquiring the pair. Run this check on the original replay before leaving the room.

```sh
node scripts/replay-mask-depth.mjs --check-settled "$NEW_OUTPUT"
```

The [timing check](../../scripts/lib/simulator-lag.mjs) compares visible mesh depth boundaries with the left photo at the recorded pose and at the preceding pose. It refuses sustained lag and reports insufficient evidence if fewer than four comparisons clearly support the recorded pose. A refusal calls for recapture with a longer hold. This is a check for a sustained one-stop delay. Isolated bad frames can still escape it.

For an archived walk, create a separate input for adaptive mask sampling. Use `16` in place of `--all` for a smaller, evenly sampled depth fixture. Full projection is limited to 256 stops.

```sh
node scripts/replay-mask-depth.mjs "$NEW_OUTPUT" "$NEW_DEPTH" --all
node --test tests/unit/node/room_seed.test.ts
```

Read `pose-audit.json` for per-frame evidence and inclusive zero-based correction intervals. A corrected photo retains its filename and timestamp. Its `simulatorPoseIndex` identifies the original pose used to generate depth. The frame immediately before each interval has ambiguous timing and is omitted. Original manifests, stereo holdouts and the separate localization reference path remain unchanged. The [lag regression](../../tests/unit/node/room_seed.test.ts) checks boundary exclusion, foreground depth, preserved image bytes and refusal of a delayed take.

### Repeat every recorded environment

Keep the initial simulator environment list as `rooms.json`. Each room lives in a subdirectory named for its environment with spaces removed. Save the current environment list to `env.json` at image capture and to `bounds/env.json` at scene measurement. The command reads the same list format that `metavr xrsim env list --format json` prints. Each room must also include the probe's `complete.json` with `name` equal to the subdirectory, `samples` equal to the pose count and `uniqueJPEGs` equal to twice that number.

```sh
node scripts/meta-scene-replay.mjs --all "$CAPTURE_ROOT" "$NEW_SUITE"
node --test tests/unit/node/meta_scene_replay.test.ts
```

A successful batch produces `suite.json` and one replay directory per environment. A missing room, stale selection, corrupt image, invalid mesh or receipt mismatch fails the batch. The [regression tests](../../tests/unit/node/meta_scene_replay.test.ts) use generated stereo images, exercise Scan's Brush dataset reader and Quest validators, and check that a failed replay leaves earlier outputs intact.

### Check a tracked room independently of the photo solver

Run the room worker on one replay directory. Supply a new output directory with an existing parent.

```sh
node scripts/replay-tracked-room.mjs --session "$REPLAY/sess-meta-posed" --room "$REPLAY/room.json" --out "$CHECK"
node --test tests/unit/server/room_coverage.test.ts tests/unit/node/simulator_surface.test.ts
```

The local worker uses recorded camera poses, calibrated images and measured geometry. It reopens `room.glb` and checks the texture, triangles and point count before writing `report.json`. Compare the area fractions `photo`, `estimated` and `missing` separately. Two agreeing oblique views can supply estimated colour only. `pairedEstimateFraction` is part of `estimated`. Plane patches require a matching stage mesh and a visible hole within a measured structural outline. A planes-only replay can project photographs onto measured planes but cannot recover unmeasured objects. This check runs without remote jobs or NeRF training and leaves the sparse solver and splat status unchanged.

See [measured geometry tests](../../tests/unit/server/room_coverage.test.ts) and [projection tests](../../tests/unit/node/simulator_surface.test.ts).

### Combine two measured passes

Use two independently exported Meta simulator sessions of the same static room.
Choose the pass with the preferred measured mesh as the fixed input. Supply an
unused output directory outside both inputs.

```sh
node scripts/combine-tracked-rooms.mjs --fixed "$FIRST" --moving "$SECOND" --out "$FUSED"
node --test tests/unit/server/combine_tracked_rooms.test.ts
```

Both inputs must have one tracking epoch each. The worker checks the camera
poses, lenses and left-image digests against their own replay references.
Ambiguous plans need a valid `syncAnchor` in both room records marking the
same floor point and heading. Keep the two sessions within 192 total photos
for a native mesh or 144 for planes only. The fixed geometry and the accepted
photographs produce one textured `room.glb`. Check the transform, alignment
error and accepted view counts in `report.json`. This is a static simulator
texture replay. Its camera order does not describe movement between walks.

See [the alignment and replay checks](../../tests/unit/server/combine_tracked_rooms.test.ts).

### Verify wall estimates with floor and ceiling annotations withheld

The [scene plan job](../../server/floor_plan.ts) gives an observed Quest floor contour priority. A rectangular floor extent still requires an unambiguous wall loop within its bounds. Only **when the floor plane is absent** can the job estimate a room from walls and the native mesh. It runs automatically when generating a scene plan, including a rerun on a saved scan with the original sidecar.

The original [closed wall loop](../../tests/unit/server/quest_extent.test.ts) requires all of the following.

- Meta OpenXR structural planes and native mesh agree on a single tracking epoch. Between 3 and 96 walls form one simple closed loop. Each endpoint has exactly one partner within 8 cm and lies within 8 cm of the intersecting corner. No gaps are bridged.
- Wall bottoms and tops agree to 8 cm at each level, the room is at least 1.8 m high, and every referenced mesh vertex lies inside the shell within 8 cm.
- Near-horizontal mesh faces within 8 cm of each level cover at least 1 m² and 15% of the enclosed area, spanning at least half the room in each horizontal axis. A 10 cm grid counts overlapping observations once. More than 250,000 candidate grid tests causes the fit to abstain.

When wall rectangles include padding, the [second fit](../../server/mesh_wall_extent.ts) can use the measured mesh levels if every wall rectangle spans both levels within 8 cm. It clips up to 16 cm of overhang where the observed wall lines cross. It never extends a join across more than 8 cm of missing wall. Near-vertical triangles within 8 cm of each edge must span 65% of room height and occupy at least 11 of 20 horizontal strips. The same horizontal support, epoch, containment and simple loop checks still apply.

A narrow pier may meet a continuous backing wall at two measured intersections. The [pier regressions](../../tests/unit/server/quest_extent.test.ts) require an inward projection with a cap and two observed sides. If just one side lacks corroborating triangles, the estimated outline keeps that side but the disclaimer and `rooms[i].meshFit.rescanEdge` call for a rescan. The index starts at zero and refers to the segment from that vertex to the next. A final index wraps to vertex zero. The plan preserves the unadjusted wall observations.

Room geometry comes from the wall intersections. Mesh cells supply the missing heights. The result carries the `wall-loop` estimate label in the plan, editor and MCP confidence. A failed check leaves the native plan incomplete. It never turns a table, the mesh bounds or a walk path into a room.

To reproduce on a converted suite, use fresh output directories.

```sh
python3 scripts/compare-simulator-plans.py "$SUITE" "$POINTS"
node scripts/compare-simulator-walls.mjs "$SUITE" "$POINTS" "$WALLS"
node --test tests/unit/server/quest_extent.test.ts
```

The second run passes only the wall records, mesh and tracking metadata through the Quest validator and production plan writer. It reads the withheld floor contour for scoring after solving. Both comparisons stay in the same metric frame. Maximum corner error uses nearest vertices in both directions. A second metric, `boundaryWorstM`, samples both perimeters at intervals up to 2 cm and finds the greatest distance to the opposite outline. A null wall score means the estimator declined a room. The point-only baseline remains separate.

In the nine-room replay the Game Room mesh projects to a 29.12 m² convex hull. Point samples alone yielded 28.22 m². The ten walls and native mesh yielded 37.89 m² against the withheld 37.95 m² contour, reducing worst corner error from 2.287 m to 0.023 m. Living Room also passed the original wall checks. The [wall replay](../../scripts/compare-simulator-walls.mjs) estimated seven additional outlines from padded extents. Office still needs another view of one pier side. Trapezoidal Room contained a mesh-supported pier absent from the simpler floor reference, a local boundary difference of 56 cm despite an area error under 3%. This measures agreement between related simulator signals. Physical accuracy still needs a tape or survey reference.

## Replay colour and depth together

Run the [paired-view comparison](../../scripts/compare-simulator-views.mjs) with an original Meta capture containing `rooms.json`. The optional third argument is another capture of the same environments in the same stage. Give every run a new output folder.

```sh
node scripts/compare-simulator-views.mjs "$CAPTURE" "$VIEW_REPORT" "$RETURN_CAPTURE"
node --test tests/unit/node/simulator_views.test.ts tests/unit/node/meta_scene_replay.test.ts
```

Open `$VIEW_REPORT/index.html` locally. Each strip shows the nearest source, the reconstruction with up to eight extra views, and the withheld right eye. Navy pixels lack a colour sample. Purple pixels lack usable depth. Each room has camera IDs, input hashes, OpenXR sample times, alignment evidence and per-view scores in JSON. Raw inputs are unchanged.

The [projection tests](../../tests/unit/node/simulator_views.test.ts) cover unequal optical centres, translation, missing surfaces, occlusion and uncorroborated colour. Mesh depth comes from the simulator’s triangles at each recorded camera pose. The longest render edge is 352 pixels. Both methods use the same left-only pose correction. The nearest source uses squared stage distance plus the squared distance between look directions. Extra cameras compete to cover holes on a sparse visibility grid. A second selection discounts parallax to reduce texture distortion at oblique angles. The [projection tests](../../tests/unit/node/simulator_views.test.ts) check that a less distorted crop can win when both cameras see the gap. The competing set can supply one last view for missing pixels. Beyond 3° from the target ray, a second position at least 12 cm away must agree within 12 RGB levels on average. The [patch test](../../tests/unit/node/simulator_views.test.ts) requires that same pair to agree at two or more adjacent pixels on the same depth surface. This can leave narrow gaps where the two cameras agree at just one point. Rays over 45° apart cannot contribute. The [fallback tests](../../tests/unit/node/simulator_views.test.ts) keep primary samples unchanged. A later camera can replace a fill only when its ray is closer to the target direction, within 3°, and passes the same depth and image bounds checks.

Right-eye images are opened by the converter for integrity checks. Their colours enter scoring only after rendering. On a return walk, the [CLI regression](../../tests/unit/node/meta_scene_replay.test.ts) also excludes source poses within both 20 cm and 12° of the target. These are correlated views of static simulator scenes. Room geometry comes from the native mesh. This measures projected colour coverage and error, without training a splat or checking metric accuracy on hardware.

In `scores.json`, divide `before` and `after` by `rays` for the fraction of depth-supported pixels with colour. Divide each RGB error sum by three times its corresponding pixel count. Compare `commonBefore` and `commonAfter` on the same rays. Check `addedBad / added` for newly coloured pixels with mean channel error over 24 out of 255. A zero denominator has no score. The separate `timing` block compares the nearest original and timing-corrected projections.

## Check padded wall heights separately

```sh
node scripts/compare-simulator-walls.mjs "$SUITE" "$POINTS" "$WALL_TRIAL" --check-padding
node --test tests/unit/node/simulator_wall_padding.test.ts tests/unit/server/quest_extent.test.ts
```

This optional simulator diagnostic runs only where the regular wall reconstruction declined the room. The [padding tests](../../tests/unit/node/simulator_wall_padding.test.ts) require at least three walls and half of all walls to agree with both mesh levels within 8 cm. At least two other walls must share the same outward padding at both ends within 1 cm. Mixed epochs, partial walls and ambiguous levels disqualify the trial. The second input trims only vertical overhang and goes through the same wall-loop, mesh, epoch and closure checks. It never supplies the reference floor contour to the solver. A failed check remains empty. The `paddingTrial` result stays separate from `meshAndWalls` and does not change the production solver.

## Review tags from a different angle

For a static simulator room, lift two disjoint photo sets against **one** pose-corrected session from [replay-mask-depth](../../scripts/replay-mask-depth.mjs). Supply the resulting current and previous room-crosscheck JSON files. Limit the two sets together to 32 photos.

```sh
python3 scripts/revisit_mask_links.py "$POSED_SESSION" "$CURRENT_JSON" "$PREVIOUS_JSON"
python3 -m unittest discover -s tests/unit/python -p 'test_revisit_mask_links.py'
```

The [link checker](../../scripts/revisit_mask_links.py) considers uncertain masks that need another view. It requires a matching earlier object with at least three images, shared measured cells, and overlap when projected in both directions. A mask with an alternative label requires 90% overlap each way. The [input and duplicate regressions](../../tests/unit/python/test_revisit_mask_links.py) exercise file, frame and placement checks. Every saved tag must reference unique, accepted masks with its own label from the same photo set. A stale frame, negative mask index or label mismatch stops the comparison. Results are review suggestions with both photo IDs and mask indices. They do not update tags or establish movement between visits. Score these suggestions separately from recognition on the current photos alone.
