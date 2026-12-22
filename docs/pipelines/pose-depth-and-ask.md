# Recovering a missed view and explaining the evidence

[Roadmap](../roadmap.md) · [Spatial research decisions](spatial-research-decisions.md) · [Replay](spatial-replay.md) · [Spatial MCP](../operations/SPATIAL_MCP.md)

**December 21 source review.** Start with one question in Corridor. “Did I get the wall beside the second door?” A useful answer identifies the gap, shows the last supporting photo and explains what to capture next. Only an accepted observation of that patch should change the answer. A predicted pose, estimated surface or fluent response cannot certify it.

| Order | What the person sees | Engineering decision |
|---|---|---|
| P0 · Ask Companion | A dated photo, the missing area and one next action | Borrow ROSA’s approach to task-specific tools. Use Scan’s own authorization and evidence checks. |
| P0 · Capture | An outline where depth changes abruptly and a suggestion to move sideways | Start with existing stereo and MapAnything geometry. Keep MoGe weights outside the product and Hub pending clearance. |
| P1 · Reconstruction | A separate proposed camera path after a tracking dropout | Compare ViPE with the existing solve on continuous video. Preserve the original tracking segments, sync marks and scan. |
| Later · Robotics | A read-only report on a recorded robot walkthrough | Evaluate an isolated ROS 2 reader only if the recorded telemetry answers a question Scan cannot already answer. |

No third-party models or robotics software ran in this source review. The follow-up [continuous walks and guided checks](continuous-walk.md) and [offline pose and depth tools](pose-depth-replay.md) cover simulation, interchange and evidence handling. Real ViPE and MoGe inference remain separate experiments.

## What the saved inputs can test

The [last Corridor replay](spatial-replay.md#compare-recovery-with-a-stereo-and-model-hybrid) reached 15.85% coverage initially, 16.01% after correcting the same rays and 23.59% with additional stereo samples. That puts obtaining another useful viewpoint ahead of changing the monocular estimator.

| Checked input | Good use | Limit |
|---|---|---|
| 712 archived left-eye images in nine simulator paths | Replay camera selection, tracking gaps and guidance | Corridor has 30 images. Across 29 consecutive pairs the median direction change was 60° and the median distance was 1.064 m. The largest step was 3.141 m. |
| 108 rendered WebXR views in nine rooms | Compare estimates on 36 centre views with two neighbours each | Four separate triplets per room cannot establish continuous tracking. The renderer and reference share geometry. |
| 220 saved views with 600 [landmark checks](landmark-recovery.md) from 39 still panoramas and five video sources | Test recognition, boundaries and abstention on foliage, reflections and moving subjects | Rotating one panorama adds no translation. Five samples per video do not provide a reference trajectory. Use original clips for playback checks only. |

To reproduce the spacing check, use the [camera path exporter](../../scripts/replay-camera-path.mjs) and verify each JPEG against its SHA-256 in `sources.json`. Within each room and in recorded order, compute the Euclidean distance between consecutive `at` positions and the angle between normalized `view` vectors. Use the median of each series separately. These distances describe recorded simulator positions, with no physical accuracy claim.

## ROSA and Ask Companion

[JPL’s ROSA](https://github.com/nasa-jpl/rosa/blob/ec777da5905aa1d6f78dda92cdc0b8172a328445/pyproject.toml) connects a conversational agent to ROS tools. Adopt its [specialized prompts and tools](https://github.com/nasa-jpl/rosa/wiki/Custom-Agents) for a scan coach. Adding [custom tools](https://github.com/nasa-jpl/rosa/blob/ec777da5905aa1d6f78dda92cdc0b8172a328445/src/rosa/rosa.py#L252-L276) retains [built-in tools](https://github.com/nasa-jpl/rosa/blob/ec777da5905aa1d6f78dda92cdc0b8172a328445/src/rosa/tools/__init__.py#L60-L101), including [ROS 2 parameter changes, service calls and topic publication](https://github.com/nasa-jpl/rosa/blob/ec777da5905aa1d6f78dda92cdc0b8172a328445/src/rosa/tools/ros2.py#L500-L595). A filtered topic listing cannot enforce read-only access.

1. Resolve the authorized Place, visit and tracking frame before retrieval. Start with `scene_brief` and `get_spatial_map`. Use `object_history` and `compare_visits` for changes. Respect missing scopes and distinguish a prior sighting from a current observation. See [MCP tests](../../tests/unit/server/agent_mcp_spatial.test.ts) and [route tests](../../tests/unit/server/agent_mcp_routes.test.ts).
2. For a live walk, expose only the minimum diagnostics needed for a decision. Include the last accepted photo time, pose age, tracking epoch and whether the named patch gained support. If a frame changed, ask the person to re-establish alignment. On disconnect show the last known state with its time.
3. Replay a wrong doorway, a stale camera, rejected upload, missing transform, deleted visit, revoked grant and identical coordinates in another Place. Require zero incorrect confirmations and zero cross-Place disclosures. Grade useful next actions against a checklist as well as [unsupported answers](../../tests/unit/server/scene_agent_checks.test.ts).
4. If a ROS source becomes necessary, process recorded observations in a separate reader with explicitly permitted fields. Keep raw logs and ROS credentials out of model context. Prove zero parameter writes, messages published, service calls or motion commands before considering live telemetry.

## MoGe and depth boundaries

[MoGe](https://github.com/microsoft/MoGe/blob/7ff472ddecc2f05fa2efc5396337b3e0de5f7247/README.md) estimates geometry from a single view. Version 1 gives relative geometry. Version 2 offers metric estimates and optional normals. Version 3 iteratively refines geometry. The [Small v2 normal model](https://huggingface.co/microsoft/moge-2-vits-normal) and [Large v3 model](https://huggingface.co/microsoft/moge-3-vitl) list CC BY-NC-SA 4.0 weights. Review the exact checkpoint and upstream terms separately from the MIT and Apache source code before any use.

- First compare a second-view prompt driven by [existing surface normals and depth edges](../../scripts/mapanything_geometry.py) with ordinary guidance. Measure how often the next accepted photo adds independent support to the requested surface. Check false confirmations behind shelves, on sky and through doorways. Keep movement in leaves separate from object identity.
- If cleared, compare the small model’s latency with v3 detail. The [MapAnything wrapper](https://github.com/facebookresearch/map-anything/blob/b9e220cd778b8559e8a868a553bc6890e684ae94/mapanything/models/external/moge/__init__.py#L32-L115) disables automatic masking and returns both camera Z and range. Apply `non_ambiguous_mask` to `depth_z` and discard non-finite and non-positive values. This validity mask gives no object class or instance.
- [v2](https://github.com/microsoft/MoGe/blob/7ff472ddecc2f05fa2efc5396337b3e0de5f7247/moge/model/v2.py#L265-L298) and [v3](https://github.com/microsoft/MoGe/blob/7ff472ddecc2f05fa2efc5396337b3e0de5f7247/moge/model/v3.py#L262-L320) accept horizontal field of view in degrees. Rectify off-centre imagery first or decline it. Restore source pixel coordinates and use the calibrated lens with [Scan’s camera conversion](../../scripts/webxr_stereo.py#L42-L56) once. Test a thin rail, sky and a cropped, off-axis camera before scoring.
- Extend the [paired scorer](../../tests/support/paired-feedforward-rays.py) to label each model, version and checkpoint truthfully. Freeze outputs before scoring. Separate raw predictions from calibration on disjoint pixels. On held-out common rays report matches within 25 mm, errors over 10 cm and abstentions. Report new surface cells, boundary leakage, p95 latency and peak memory separately. Retain the [stereo](../../tests/unit/python/test_webxr_stereo.py) and [worker](../../tests/unit/python/test_mapanything_worker.py) baselines.

## ViPE and camera recovery

[ViPE](https://github.com/nv-tlabs/vipe/blob/d3e4f09b950bac18d92c2cc3a44c3d58ec84c9df/docs/reference/configuration.md) estimates camera motion and intrinsics from video. Try it after upload when overlapping RGB frames survive a period of lost tracking. It cannot recover an unobserved wall. Begin with an isolated [CUDA worker](https://github.com/nv-tlabs/vipe/blob/d3e4f09b950bac18d92c2cc3a44c3d58ec84c9df/docs/installation.md) and route jobs by verified capabilities.

**Dependency check.** Both [pose only](https://github.com/nv-tlabs/vipe/blob/d3e4f09b950bac18d92c2cc3a44c3d58ec84c9df/configs/pipeline/pose_only.yaml) and [long pose only](https://github.com/nv-tlabs/vipe/blob/d3e4f09b950bac18d92c2cc3a44c3d58ec84c9df/configs/pipeline/pose_only_long.yaml) use a MoGe-2 scale prior even when they output no depth. [MetricTrail](https://github.com/nv-tlabs/vipe/blob/d3e4f09b950bac18d92c2cc3a44c3d58ec84c9df/configs/pipeline/metrictrail.yaml) uses MoGe-2 per frame. The [loader](https://github.com/nv-tlabs/vipe/blob/d3e4f09b950bac18d92c2cc3a44c3d58ec84c9df/vipe/priors/depth/moge.py) selects [weights marked CC BY-NC-SA 4.0](https://huggingface.co/Ruicheng/moge-2-vitl). The [ordinary preset](https://github.com/nv-tlabs/vipe/blob/d3e4f09b950bac18d92c2cc3a44c3d58ec84c9df/configs/pipeline/default.yaml) specifies UniDepth-L for keyframes. Record the complete resolved set of priors, checkpoints and dependent code for each preset before choosing an approved route.

**Experiment.** Record a continuous simulator loop through repeated doorways, with camera timestamps, lens changes and independent reference poses. Hide poses for short and long intervals while retaining images. Include pure rotation, a real break between tracking frames and a segment with no images. Compare the current solve, a simple interpolation baseline and the candidate using identical images. Fit scale and orientation only from retained anchors. Keep the held-out poses inaccessible until scoring.

**Import.** Join [OpenCV camera-to-world poses](https://github.com/nv-tlabs/vipe/blob/d3e4f09b950bac18d92c2cc3a44c3d58ec84c9df/vipe/utils/io.py#L138-L217) to original frame IDs and timestamps. Keep lens data per frame. The [bundled COLMAP exporter](https://github.com/nv-tlabs/vipe/blob/d3e4f09b950bac18d92c2cc3a44c3d58ec84c9df/scripts/vipe_to_colmap.py#L34-L90) inverts transforms and assumes the first pinhole calibration throughout. Test pose-only results and changing lenses in a dedicated adapter with [round-trip checks](../../tests/unit/python/test_colmap_interchange.py). Keep each tracking epoch separate pending independent registration.

**Decision.** Require fewer lost frames and lower held-out trajectory error without increasing large depth errors or introducing a single false doorway match or automatic cross-epoch join. Report scale drift before alignment, translation and rotation errors, loop closure drift, recovered coverage, p95 processing time and peak GPU memory per room. Keep the previous solve available on rejection, cancellation or worker failure.
