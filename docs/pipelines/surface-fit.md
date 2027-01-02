# Check a scan against a room or design

Start with a single walk. In the web editor, open a scan and expand **Surface check**. Set the distance tolerance, select a direction, then choose **Show only issues** and **Show target**. Use **Whole scan** to return. The [editor tests](../../tests/mock-editor-surface-fit.spec.ts) cover a wall displaced by 50 mm, an occluded patch, estimated scale, a phone drawer and a separate design.

| Direction | Question | What to do next |
| --- | --- | --- |
| Scan → planes | How far is each sampled return from the nearest measured surface? | Check whether the return belongs to furniture before moving any wall. |
| Planes → scan | How far is each sampled surface location from a recorded return? | Check a possible blind spot from another angle. Occlusion or sparse observations can explain a gap. |

The [sampler](../../tests/unit/node/surface_fit.test.ts) uses metres, areas of triangles and nearest distances. It reports up to 6,000 samples in each direction with a median and 95th percentile. Moving the camera or changing tolerance leaves the sample locations unchanged. The default 30 mm tolerance is a review setting. The measured planes and the observations can share a sensor, so use a separate reference to establish accuracy.

The [input checks](../../tests/unit/node/fit_source.test.ts) require metric scale and one tracking frame. The editor chooses one source, in order of preference, from LiDAR, registered depth, room mesh vertices and feature points. It clips overhanging wall patches to a single unambiguous floor and ceiling for inspection. It preserves the original scan. Exclude people captures and scans affected by tracking resets.

## Compare a draft

1. Use [Prepare for CADground](cadground.md) for a measured GLB and optional OBJ plane reference. A draft copied from a scan is useful for editing. It cannot independently validate that scan.
2. Under **Compare a design**, select **Place coordinates** for the returned plane file, or **Scan coordinates** for a file already expressed in this walk's frame. Verify the origin, axes, dimensions and scale. Use triangulated Y-up OBJ geometry in metres. A walk with observations alone can still be checked against this file.
3. In **Adjust one design plane**, choose a flat group. Preview a signed whole-millimetre offset along the displayed normal. Reset restores the imported position. Switching groups also resets the preview. Inspect edges before using **Save OBJ**. Moving one group may separate edges or open a seam.
4. **Use room planes** restores the recorded reference. For a walk without planes, choose **Remove design**.

The [reader checks](../../tests/unit/node/surface_fit.test.ts) cover a 2 MiB limit, up to 4,096 triangles and geometry-only import. [Draft tests](../../tests/unit/node/fit_design_offset.test.ts) cover the single-group offset and export. The [browser replay](../../tests/mock-editor-surface-fit.spec.ts) checks that comparison stays local and the exported draft contains numeric geometry.

## Make a connected room draft

With one metric scan selected, open **Surface check**. When the walk includes one level floor with a simple closed perimeter and one level ceiling, choose **Create room draft** or ask Companion “Create a room draft” and choose **Review room draft**. The editor derives upright walls from the perimeter and fills openings. This is a design assumption. It cannot confirm wall thickness, openings, hidden structure or real clearances.

1. Select a wall, floor or ceiling. Enter the **total** distance from its original position in whole millimetres, up to 1,000 mm in either direction. Positive moves a wall out, lowers the floor or raises the ceiling. Choose **Preview** to adjust the joined surfaces. **Discard offset** cancels a pending number and keeps the earlier previews.
2. In Ask Companion, enter “Move wall 1 out by 5 cm” and select **Review offset**. It fills the form and waits for **Preview**. Ask “Move wall 1 out by 1 cm” next and the form will show **60 mm**. You can then move another wall or lower the ceiling. The first change stays in place.
3. Ask “Verify my draft” or “Did that help?” to compare recorded points and sampled design area at the same tolerance. Open **Scene evidence** to check sample counts. If a target is available, choose **Inspect** to find it in the room. A worse fit can be intentional. Occlusion or clutter may explain a gap.
4. Use **Undo** and **Redo** one step at a time, or ask “Undo draft change” and confirm. Up to 32 steps are available in this tab. Previewing a new change after undo clears the redo list. **Reset** restores all original surfaces and can be undone.
5. Choose **Save OBJ** to download the current draft. A saved, eligible alignment enables Place coordinates for CADground. Otherwise use the scan frame. **Use room planes**, closing the check or changing walks discards the local draft and its history.

These [local commands](../../tests/unit/node/design_command.test.ts) keep your geometry on this device. To [request a second opinion](draft-review.md), sign in and ask **“Ask Hub to review my draft”**. This shares rounded fit percentages, tolerance, the number of changed surfaces and the type of discrepancy with the Hub. The Hub can recommend a next check. **Show target** uses the current local comparison. Ordinary questions still use the configured assistant.

The [browser replay](../../tests/mock-editor-surface-fit.spec.ts) checks confirmations, stale proposals, the Hub request and the unchanged saved scan. [History tests](../../tests/unit/node/draft_history.test.ts) cover undo, redo, branching, joined offsets and tolerance changes. [Joint tests](../../tests/unit/node/room_draft.test.ts) check seams on oblique and concave rooms and refuse crossing walls. Imported OBJ groups stay independent even if the file was once a connected draft.

## Guide a fresh view

In a metric web camera or WebXR walk with registered depth, start the guide. The [patch tests](../../tests/unit/node/rescan_patches.test.ts) cover a coherent near-frontal discrepancy across nine cells, pending uploads and out-of-order acknowledgements. Follow the reticle to the same patch from a different angle when there is room to move. A fresh, focused 5 × 5 depth window must agree with the plane within 30 mm to verify that discrepancy. The [camera and XR replay](../../tests/mock-rescan-patches.spec.ts) keeps the issue open for a repeated angle or a second inconsistent observation. A saved editor target is historical. Start a new live check after relocalizing.

## Reproduce the nine-room checks

Use a local Vite server and the recorded simulator rooms, RGB-D sessions and fused outputs. The [fixture builder](../../tests/support/simulator-fit-glb.mjs) joins reference planes to the reconstructed point layer **after** fusion. Keep its outputs separate from the solver inputs. The [MCP replay](../../tests/support/simulator-fit-mcp.mjs) uses the SDK against the in-process request handler with a simulated, scoped Place. It checks the three tools and agreement on the selected patch. It does not call an LLM.

```sh
export SCAN_FIT_ROOMS_DIR="$(mktemp -d)"
for room in Bedroom Corridor Furniture-filledRoom GameRoom High-ceilingRoom L-shapeRoom LivingRoom Office TrapezoidalRoom
do
  node tests/support/simulator-fit-glb.mjs "$ROOMS" "$RGBD" "$FUSED" "$SCAN_FIT_ROOMS_DIR" "$room" || exit 1
done
node tests/support/simulator-fit-mcp.mjs "$SCAN_FIT_ROOMS_DIR"
UI_OUTPUT="$(mktemp -d)"
node_modules/.bin/playwright test --project=chromium-mock tests/mock-editor-surface-fit.spec.ts --output "$UI_OUTPUT"
node tests/support/room-draft-replay.mjs "$SCAN_FIT_ROOMS_DIR"
# Optional, using a trusted local build of CADground 0.5.0
node tests/support/room-draft-replay.mjs "$SCAN_FIT_ROOMS_DIR" "$CADGROUND_PACKAGE" "$UI_OUTPUT"
node_modules/.bin/playwright test --project=chromium-mock --project=webkit-rescan tests/mock-rescan-patches.spec.ts
```

On a Mac with Metal, set TEST_BOX_METAL=1 to use the accelerated Chromium configuration. For assistant access, see [read-only surface checks](../operations/AGENT_MCP.md#inspect-a-surface).

## Compare solver changes without hiding lost samples

Keep the camera path and registered depth files fixed across runs. Use the [per-ray comparison](../../tests/support/compare-fused-rays.py) for the two horizontal rings and [rendered-map comparison](../../tests/support/compare-depth-coverage.mjs) with `--require-ray-coverage` for the vertical and tilted sets. The horizontal comparison checks nine paired GLBs and exits unsuccessfully on any covered ray lost, new error over 10 cm, or previously close ray leaving the 5 cm band. [Counterexamples](../../tests/unit/python/test_score_fused_depth.py) cover unchanged totals with swapped misses. [Edge tests](../../tests/unit/python/test_open3d_clearance.py) cover preserving observed geometry while refining a foreground edge.

```sh
"$SCAN_OPEN3D_PYTHON" tests/support/compare-fused-rays.py "$BEFORE" "$AFTER" "$RGBD" horizontal.json
```

For an optional next-step suggestion, see [Review a room draft with Companion Hub](draft-review.md).
