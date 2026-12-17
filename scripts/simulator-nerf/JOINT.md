# Joint surface and appearance training

The joint fit shares a tri-plane grid and decoder. Optical density controls the rendered view. A separate output estimates surface occupancy for the point cloud. Its RGB coefficient stays zero so existing NPZ viewers still work. The original geometry and `--detail` commands in [README.md](README.md) keep their single density output.

Use a complete 72-pose stereo simulator capture in OpenXR STAGE metres. Set `CAPTURES` and `WORK` to absolute paths. Use trusted local inputs and a separate output directory for each fit. Training requires CUDA PyTorch with fused Adam (reference run used 2.7.1), NumPy, Pillow, a C++17 compiler and FFmpeg with libx264. The tests run on CPU PyTorch.

```sh
cd scripts/simulator-nerf
c++ -std=c++17 -O3 -shared -fPIC raster.cpp -o raster.so
python3 test_raster.py
python3 test_joint.py
room=LivingRoom
out="$WORK/joint/$room"
python3 pipeline.py "$CAPTURES/$room" "$out"
python3 replay_check.py "$out"
python3 optical_depth.py "$out"
```

The pipeline produces the checkpoint, portable weights, point GLB, camera views, orbit video and metrics. Repeating a command with matching arguments, images and geometry reuses the fit and rebuilds exports. The separate depth pass checks portable weights against the checkpoint and writes `depths.npz` with 72 left-eye camera-Z images in millimetres. Zero means unsupported. The profile uses 336 × 352 pixels and 224 integration steps.

## Optional 116-view simulator capture

Use this route **only in the desktop Meta XR Simulator**. Some viewpoints are several metres above the floor. Never ask a person or a physical device to follow the route.

Point `PREVIOUS_SIMULATOR` at the parent directory of the original 72-view room captures. The planner checks each room's `trajectory.json` against the requested poses in `source.jsonl` and compares the scene, floor and ceiling CSVs. Acquire bounds in a fresh room directory with the same name. Put this script directory on the capture harness's Python path. For a new survey using the simulator's 60 mm stereo rig, choose the mesh-checked callback.

```python
from supplement_path import mesh_path as path, matrix
```

This requires the current room's `bounds/spaces.json` and its native `GLOBAL_MESH` binary. The planner checks the floor outline and object bounds, keeps a 180 mm sphere around the head free of triangles and checks both eye positions for surrounding geometry. It probes along the three axes in both directions and samples four image diagonals per eye. These probes can miss small holes. Verify the recorded camera poses and rendered images after capture.

An unsupported viewpoint moves to the nearest available floor-grid location at the same height and orientation. If no location works or the object arc would need changing, the planner stops. The original `texturePass` measurements describe the proposed route. See `replay.json` under `meshGuard.adjustments` for the changed indices and positions in STAGE metres. See `MeshPathTest` in [test_supplement_path.py](test_supplement_path.py) for the clearance, visibility, invalid mesh and replay checks.

To reproduce the prior 116-view route with the original positions, use the unchecked callback in a separate directory.

```python
from supplement_path import full_path as path, matrix
```

The default `from supplement_path import path, matrix` still requests only 16 additional views. Both full callbacks request 116 views in the following order, with position adjustments only when using `mesh_path`.

| View index | Coverage |
| --- | --- |
| 0–71 | Original camera poses |
| 72–87 | Twelve overhead and four waist-height views |
| 88–99 | Overlapping arc aimed at an object, or a lateral sweep when no suitable target exists |
| 100–115 | Low orbit, replaced in rooms taller than 5 m by twelve upper-wall and four ceiling views |

The planner writes the requested pass ranges to `replay.json` and target metadata to `arc.json`. A null target indicates a sweep. The harness must record the actual OpenXR poses, calibration and both eye images. Keep the new capture separate from the fixed 72-view training inputs and 16-view supplement. Run `python3 -B test_supplement_path.py` to check all three presets on CPU.

## Game Room and high-ceiling variants

Game Room uses image landmarks to reduce reliance on the simulator's proxy walls. Install SciPy and OpenCV with SIFT for the feature step. Keep both the NPY and its JSON sidecar. The trainer checks the point hash and the 48 initial left-eye training images. It also recognizes this pair as `sparse_train.npy` and `sparse_train.json` in the capture directory.

```sh
mkdir -p "$WORK/support"
game="$CAPTURES/GameRoom"
points="$WORK/support/sparse_train.npy"
python3 image_check.py "$game" --training-out "$points"
python3 pipeline.py "$game" "$WORK/joint/GameRoom" --landmarks "$points"
python3 pipeline.py "$game" "$WORK/alternate/GameRoom" --landmarks "$points" --envelope
python3 pipeline.py "$CAPTURES/High-ceilingRoom" "$WORK/alternate/High-ceilingRoom" \
  --steps 6750 --extended 2150 --refit 1650 --samples 144 --guidance .0045 --margin 3.8
```

The optional envelope limits geometric supervision at the first footprint wall, floor or ceiling. It uses a 3.7 cm wall inset and requires cameras inside the room. The optical target remains unchanged, though shared features can alter the refitted appearance.

Compare the 16 held-out images after the 96- and 128-image stages. Both eyes of each held-out pose stay out until the final 144-image fit. Geometry used during training measures agreement with that reference. Independent physical accuracy still requires real measurements.

## Build the textured room

From the repository root, set `src` to one capture, `model` to its completed fit, `native` to the verified native scene export, and `extra` to the same room's additional stereo capture. Use a fresh `room` output directory. The mesh path also uses SciPy, OpenCV, scikit-image and fast-simplification. Use the repository's TypeScript-capable Node runtime.

```sh
node scripts/export-simulator-room.mjs "$src" "$room" "GameRoom"
python3 scripts/simulator-nerf/fuse_depth.py "$src" "$model" "$model/depths.npz" "$room" --voxel .04 --triangles 21600
node scripts/export-simulator-surface.mjs "$src" "$room" "$model" "$room" --supplement "$extra" --photos-only
mv "$room/surface.glb" "$room/direct.glb"
mv "$room/surface.json" "$room/direct.json"
node scripts/export-simulator-surface.mjs "$src" "$room" "$model" "$room" --supplement "$extra" --complete
node scripts/pack-simulator-room.mjs "$room" "$native" "$model" --embed-field
```

Use the matching room name from the simulator. The extra capture needs both transform files, SHA-256 image digests and a verified.json record identifying the room, mesh digest, stereo pairs and calibration. Omit both supplemental arguments if no second capture is available. These cameras affect only texturing and appear as texture-only nodes. The held-out test excludes both eyes at each chosen pose, then the final field refits on all primary images.

For the original native geometry, skip fuse_depth and omit the fourth positional argument to both surface commands. Inspect side views and interior camera replays before choosing. Smooth distant walls can look photorealistic despite an unreliable optical depth estimate. The optional `optical_depth.py "$model" --surface` pass exports occupancy depth as `surface-depths.npz` for a second candidate. Always bake and compare both colour modes on the same positions. The complete mode fills short, connected gaps with low-frequency colour. Surface coverage separates observations, inferred colour and unsupported areas. Unobserved geometry inside the camera hull can use free space connected to a camera through the native voxel grid.

## Check the package

The self-contained atlas.glb has three scenes. Its default scene contains the textured room. Other scenes contain measured anchors and cameras, and the untrimmed learned point cloud. The optional extras.companionField entry points to a binary buffer view containing portable weights, with its SHA-256 and four novel view transforms. Scan verifies these bytes before rendering the NeRF. Standard glTF viewers can ignore the custom entry. The separate atlas.gltf uses external textures and buffers and does not carry the embedded field.

The staging helper in [the simulator guide](README.md) also accepts joint review folders. Each joint entry in manifest.json has joint enabled, the before and after alignment summaries, the surface type in rebuilt, and optional starting azimuth in degrees. The per-room folder contains the completed exports, native/spaces.json, field/, previous/, previous/detail/ and preview and NeRF JPEGs. Only the allowlisted browser assets are staged. Run the following checks with the local replay server running.

```sh
node --test tests/unit/node/simulator_joint.test.ts
python3 scripts/simulator-nerf/test_fuse_depth.py
node scripts/check-simulator-explorer.mjs "$PORT" "$WORK/browser" webkit joint
python3 scripts/simulator-nerf/check_browser.py "$WORK/nerf" "$WORK/browser" --rooms "$WORK/rooms"
node scripts/check-simulator-textures.mjs "$CAPTURES" "$PREVIOUS/rooms" "$WORK/rooms" "$WORK/replay"
```

For those multi-room checks, keep each model in nerf/KEY or nerf/alternate/KEY and record its relative path in rooms/KEY/chosen.json alongside its room key and method (native or recon). Mark completed 176-camera packages with a packed file. The replay checker uses twelve identical primary poses per room. Transparent pixels contribute black to the error. Inferred colour can be opaque. Treat this as a diagnostic on the capture images, separate from neural validation and physical room accuracy.
