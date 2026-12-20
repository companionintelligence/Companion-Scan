# From a Meta XR Simulator capture to a viewable room

Use a local simulator capture, with one directory per environment. Keep the raw left and right JPEGs, calibrated `transforms.json` and `transforms-right.json`, scene CSVs and polygons, `bounds/spaces.json`, its native mesh binary and `bounds/floor-reference.json`. Coordinates use OpenXR STAGE in metres with Y up. The native room verification directory also needs the full spaces list with original scene indices and the verified triangle count. Do not mix captures.

For one field with both appearance and surface occupancy, see [joint training, texture fusion and GLB export](JOINT.md). The original presets below are useful comparison baselines.

## Check coverage before training

Run `python3 test_plan_simulator_views.py` and `python3 test_supplement_path.py` in this directory with NumPy installed. The [planner tests](test_plan_simulator_views.py) and [supplemental path tests](test_supplement_path.py) check view selection without an XR runtime.

For a room comparison, keep the same source archive and evaluation views across fits. Check ceiling coverage, openings and furniture edges in geometry and textured views. Record the scene, capture path and missing views alongside the result. See [Meta replay](../../docs/testing/META_SIMULATOR_REPLAY.md) and [reconstruction review](../../docs/testing/RECONSTRUCTION_REVIEW.md).

## Fit a field

This is a lab tool. Training requires CUDA PyTorch, NumPy, Pillow, a C++17 compiler and FFmpeg with libx264. Use a new output directory for each fit. Set `CAPTURES` and `WORK` to absolute paths. Run from the repository root.

```sh
room=High-ceilingRoom
src="$CAPTURES/$room"
out="$WORK/models/$room"
mkdir -p "$WORK/models"
cd scripts/simulator-nerf
c++ -std=c++17 -O3 -shared -fPIC raster.cpp -o raster.so
python3 test_raster.py
python3 field.py fit "$src" "$out" --steps 3250 --extended 1400 --refit 1100 --samples 112 --res 384 --width 336 --preview 420 --guidance .035
python3 points.py "$out" --samples 224
python3 weights.py "$out"
python3 animation.py "$out"
python3 replay_check.py "$out"
python3 geometry_check.py --simulator "$CAPTURES" "$out"
cd ../..
```

For image detail, use a second output under `$WORK/models/strong/$room`. Replace the fit flags with `--detail --steps 6200 --extended 2150 --refit 1550 --samples 144 --res 448 --width 336 --preview 420 --guidance .012`. Keep the same grouped holdout for both fits. Compare the held-out scores in metrics.json before the final fit on every image. The presets differ in sampling, bounds, depth guidance and compute budget. They are not a controlled estimate of one change alone.

The depth loss uses native triangle intersections and unobstructed floor and ceiling hits. It excludes depth edges. The wider detail fit also masks openings and relaxes depth guidance over time. Measured planes influence the learned density. Agreement within 10 cm on a 25 cm grid measures consistency with those same planes. It cannot establish independent accuracy. Wider fits can produce points outside the room.

## Export and check

```sh
exported="$WORK/rooms/$room"
node scripts/export-simulator-room.mjs "$src" "$exported" "$room"
node scripts/export-simulator-surface.mjs "$src" "$exported" "$out"
node scripts/pack-simulator-room.mjs "$exported" "$CAPTURES/extra/$room" "$out"
python3 scripts/simulator-nerf/portable.py "$out" "$WORK/preview.png" --view 1
```

The atlas contains separate scenes for the native mesh, measured scene with calibrated cameras, and learned cloud. The _ANCHOR attribute stores nearby measurement associations, not object segmentation. Projected colour is checked for angle and visibility. Inferred colour has separate coverage in surface.json. Unresolved patches remain slate. The learned field travels separately in field.npz with novel-cameras.json. NumPy and Pillow suffice for CPU rendering. Never load untrusted checkpoints.

For a running local atlas, use `node scripts/check-simulator-explorer.mjs 19373 "$WORK/screenshots" webkit geometry`, then repeat with `detail`. Run `python3 scripts/simulator-nerf/check_browser.py "$WORK/models" "$WORK/screenshots"` to compare each reset frame with the CPU integrator. This tests rendering agreement independently of whether a novel reconstruction looks correct. The simulator dashboard is opt-in via the scan-explore meta element. An ordinary build reads the signed-in user's scan list instead.

## Open a complete review archive

With an existing Scan-Review folder, make a fresh local Vite build and run the staging helper from the repository root. Use a private, loopback-only simulator server with this static directory. Staging publishes the synthetic browser assets unconditionally to anyone who can access that static server. It omits raw images, simulator logs and PyTorch checkpoints. The Open editor links additionally require the matching imported worlds on the server. This command does not create, modify or upload any scans.

```sh
node node_modules/vite/bin/vite.js build --outDir "$WORK/site"
node scripts/stage-simulator-explorer.mjs "$WORK/Scan-Review" "$WORK/site"
node scripts/stage-simulator-explorer.mjs "$WORK/Scan-Review" "$WORK/site" --verify
```

Visit /explore.html on the local server. Use All floor plans to open a map, or All objects to locate a specific item. Look around renders the learned field from the browser. Point cloud shows the measured-room cutaway first. Use All points for every sample or Ceiling to inspect roof coverage. For the original and revised models at a fixed camera, select NeRF tour and then Compare.

## Shallow furniture views in the optional texture pass

For a fresh run, use [supplement_path.py](supplement_path.py) as the desktop capture harness’s supplemental `path.py` module. The harness imports `path(room)` and `matrix(eye)`. Set `PREVIOUS_SIMULATOR` to the parent directory of the original room captures. Run `python3 test_supplement_path.py` here to check the planner with NumPy alone.

The planner uses the original 72 requested poses, capture log and matching room bounds. It keeps the twelve overhead views and the four waist-height camera locations. The latter now look 16–22° down across furniture edges. The harness must record both eyes and verify the resulting sixteen pairs before use with `--supplement`. Only recorded OpenXR poses and images qualify for export. The planner refuses to resume a different trajectory. Earlier captures remain valid as recorded.
