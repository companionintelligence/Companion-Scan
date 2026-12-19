# Comparing camera solves with held-out renders

Use [the replay runner](../../scripts/test-virtual-room.mjs) on one recorded OpenXR sweep at a time. This test checks camera agreement, the appearance of two unseen views in a 16-frame fit, and whether the resulting layer reopens. A good image score alone cannot validate a floor plan. The pose solver and sparse seed can use every photo.

## Repeat a comparison

Use Node 26, installed project dependencies, COLMAP on PATH, Brush CLI 1.0 with evaluation support and the PlayCanvas converter. Supply a sweep with numbered PNG files and keyframes.jsonl, as described in [Meta simulator replay](META_SIMULATOR_REPLAY.md). Use new output directories for each run.

```sh
export BRUSH_BIN=/path/to/brush-cli
export SPLAT_TRANSFORM_CLI="$PWD/node_modules/@playcanvas/splat-transform/bin/cli.mjs"
run=$(mktemp -d)
node scripts/test-virtual-room.mjs capture-xr "$run/images" "$sweep"
node scripts/test-virtual-room.mjs tracked-xr "$run/tracked" "$run/images"
for fit in images tracked
do
  node scripts/test-virtual-room.mjs train "$run/$fit" --check-views &&
    node scripts/test-virtual-room.mjs finish "$run/$fit" || exit 1
done
node scripts/test-virtual-room.mjs compare-xr "$run/images" "$run/tracked"
```

The first solve estimates cameras from images. The control triangulates the matches using fixed recorded cameras and calibration. The [comparison](../../scripts/test-virtual-room.mjs) checks the source session, ordered photos, training settings and scores. A positive difference in dB favors the control. Keep both outputs, including failures. If an export falls below the quality threshold, try `--check-views --extended` on **both** copies in a fresh run. This raises the budget from 1,600 to 4,000 iterations and leaves the quality gate unchanged. Both use a 432-pixel limit, degree 1 harmonics and a 50,000 splat cap. Ordinary training keeps its existing defaults.

See [the scoring tests](../../tests/unit/server/splat_holdout.test.ts), [trainer tests](../../tests/unit/server/splat_train.test.ts) and [editor check](../../tests/mock-splat-toolbox.spec.ts). Record the trainer revision and GPU beside the results. Compare repeated fits to estimate normal run-to-run variation. Verify tracking epochs and calibration independently before relying on device poses. The recorded simulator control has no motion blur or real tracking loss.

## Experiments to run next

| Reference | Experiment | Acceptance evidence |
| --- | --- | --- |
| [GaussianObject](https://gaussianobject.github.io/) | Use intersecting silhouettes to test object support and reject isolated floaters. Keep generated appearance outside the measured layer. | Score visible masks and false merges on occluded neighbors. Hold out complete views before estimating silhouettes. |
| [gsplat on gfx1151](https://github.com/tomasthoresen/gsplat-gfx1151/blob/amd-gfx1151-port/PORT_gfx1151.v0.1.0.md) | Qualify a specific ROCm, wave32 and Radeon 8060S combination on the same splits. | Log runtime, memory, PSNR, SSIM and repeatability per GPU before scheduling jobs. |
| [OpenSplat](https://github.com/WebODM/OpenSplat) | Fit a second backend from the identical COLMAP cameras and seed. | Reopen the result in the same coordinate frame and compare against the same photos at the same resolution. |
| [SuperSplat](https://github.com/playcanvas/supersplat) | Compare reversible object isolation with manual splat selection. | Measure time to find a false detection and count accidental edits. Check that restoring the scene leaves the source intact. |

These are candidate experiments. The replay command uses Brush. No alternate trainer or generative repair is required.
