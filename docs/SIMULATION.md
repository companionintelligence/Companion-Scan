# Scan simulation

Select **Try a simulated room** on Welcome, Your first room or Home. You can also open `/?simulation=1&scene=relax_inn_seaview_suite_4k` on a [running Scan server](../README.md#quick-setup) to see the Seaview suite. Select **Environment** to switch scenes. The [entry tests](../tests/mock-footprint-simulation.spec.ts) cover these three links.

## Explore and export

Drag or use the arrow keys to look around. Press **Play** or move the slider to follow the six-second path. Pick a label or inventory item to face it. **Object IDs and position** shows the identifiers and coordinates. Compare **Scene**, **Depth** and **Mesh** to see where estimated geometry ends and the panorama fills the background. **Reset** returns to the starting view and **Exit** returns to Scan.

**Export GLB** saves a textured binary glTF with tagged nodes. **Metadata** saves its JSON sidecar. Both mark the environment as simulated. In the iOS and Android apps, [each button opens the system share sheet](../tests/mock-footprint-simulation.spec.ts). Choose a destination to keep the file. The apps stage files up to 32 MiB in private cache and clean up exports older than a day on the next export. See the [iOS bridge](../mobile/ios/App/App/ScanBridgeViewController.swift) and [Android cache tests](../mobile/android/app/src/test/java/com/companionintelligence/scan/ScanExportFilesTest.java). The [browser test](../scripts/test-simulation.mjs) checks both downloads and rejects attempts to open a real camera, start XR, change storage or upload data during simulation. Importing a local room is optional.

The [catalogue](../public/simulation/environments.json) records Poly Haven sources, SHA-256 hashes and model revisions. The replay uses frozen detections and estimated depth. A single panorama cannot reveal hidden surfaces. The short camera path uses a synthetic origin at 1° N, 1° E and 10 m ellipsoid height. X points east, Y up and −Z north. The assumed camera height is 1.55 m. Results measure consistency against synthetic references. Real tracking, inference quality and dimensions still require a device walk.

## Run the checks

Use the Node version in `.node-version` and Python 3.12. Run these commands at the repository root.

```sh
ONNXRUNTIME_NODE_INSTALL_CUDA=skip npm ci --include=dev
npx playwright install chromium
npm run test:simulation:client
python3.12 -m venv .runtime/vps-cpu
. .runtime/vps-cpu/bin/activate
python3 -m pip install -r scripts/requirements-vps-cpu.txt
npm run test:simulation
```

On Windows the environment holds `python`, not `python3`, and is activated with `.runtime\vps-cpu\Scripts\activate`. The npm script finds either.

The client check runs [fixture validation](../scripts/check-simulation.mjs), environment switching, room imports and export checks. The full command also runs [CPU pose recovery](../scripts/check-simulation-poses.py) against a held-out frame per scene. Each query needs at least 20 inliers and must land within 5 cm and 0.5° of the synthetic reference.

Only the full test harness [starts an isolated Scan server](../scripts/simulation-server.mjs). It creates test Places, uploads each export, validates the downloaded bytes, compares inventory tags and checks the corresponding Place GLB. It checks Compass coordinates and [publication to a local Memory fixture](#review-and-publish-a-simulated-place). Neither live service receives test data. Append `-- --out /path/to/empty-directory` to keep screenshots, GLBs and sidecars.

To compare the original panoramas without copying or uploading them, point the [checker](../scripts/check-simulation.mjs) at their directory.

```sh
SIMULATION_EXR_DIR="$HOME/Downloads/360HDRI" node scripts/check-simulation.mjs
```

Missing or changed sources fail the audit. Additional EXRs are counted separately until they have a reviewed depth grid, tags and pose reference.

## Updating the baseline

Original EXRs, model weights, private scans, accounts and running services are unnecessary for the gate. To replace the corpus, prepare a reviewed walk run with per-scene `input.json`, `scene.json`, `resolved.json`, `projection.json`, `vertices.f32` and `faces.u32` under `runs/<name>/` plus the tone-mapped panorama JPEGs. With libwebp's `cwebp` installed, [pack](../scripts/pack-simulation.mjs) into a staging directory first.

```sh
node scripts/pack-simulation.mjs WALK_DIRECTORY PANORAMA_DIRECTORY STAGING_DIRECTORY
```

Review every changed tag and the server projection before copying the staged files into the `public/simulation` directory. Refresh the corresponding independent `pose-30.jpg` renders as `tests/fixtures/simulation/<name>.jpg` in Scan. Inspect the new manifest digest before updating the checker. Run the complete simulation suite. A changed hash alone cannot establish that a new reference is correct.

## Local Quest and PICO rooms

Open simulation, then choose **Open simulator room** below the object list. Select a `.room.json` file prepared by Scan. A single local slot is replaced on each import. Switching back to a panorama keeps that slot available. Reload or exit to discard it. Files stay in memory unless you explicitly download an export. Keep local simulator assets, room files and exports outside the repository.

Quest room layouts show coloured geometry. Planar objects keep their zero-depth source extents in the tag metadata. A thin shell makes them visible. The PICO example uses the textured virtual camera apartment bundled in the emulator resources. Each named prop group contributes one bounding box. A group can represent multiple objects. Neither input supplies evidence about how a vision model would detect that object. The nearest real room surface can also differ from an object's centre.

The [room browser test](../scripts/test-room-import.mjs) checks a generated box and empty control on every simulation run, including a pixel check after switching texture sizes. It also tries a corrupted mesh. To include local packs in the same run, set `SIMULATION_ROOM_DIR` to a directory of prepared files. Set `SIMULATION_ROOM_REPORT` to a separate output directory for screenshots and, in Scan, tagged GLBs and JSON sidecars. Local filenames in the report use the simulator name and a source hash. No vendor runtime or SDK is needed to run the standard simulation checks.

### Preparing the files

From this repository with the root npm dependencies installed, use the [room converter](../scripts/prepare-simulator-room.mjs). Each output must be a new file. These example paths match the tested Mac installation.

```sh
rooms="$(mktemp -d)"
quest=/Applications/MetaXRSimulator.app/Contents/Resources/MetaXRSimulator/config/anchors
node scripts/prepare-simulator-room.mjs quest "$quest/scene_anchors_room_with_furnitures.json" "$rooms/furnished.room.json"
node scripts/prepare-simulator-room.mjs quest "$quest/scene_anchors_empty_room.json" "$rooms/empty.room.json"
node scripts/prepare-simulator-room.mjs pico "$HOME/.pico/6.3/emulator/resources" "$rooms/apartment.room.json"
echo "$rooms"
```

- `quest` reads the [Meta simulator's component-based room files](https://developers.meta.com/vr/documentation/unreal/xrsim-recorder-json/), including pose, local bounds and semantic labels. It does not read arbitrary Quest recordings. The converter uses rectangular bounds for planes. A concave floor can therefore extend outside the wall layout.
- `openxr` accepts a CSV from the Scan OpenXR bounds probe. Each line contains a semantic label, a semicolon, then 13 comma-separated numbers in order. These are the anchor position (XYZ), quaternion (XYZW), local minimum (XYZ) and extents (width, height, depth). A zero depth denotes a plane. The recorded headset path and colour imagery are separate inputs and are not included.
- `pico` expects the Toren1BD OBJ and its Main and Decor PNGs. Only those named files are opened. The dynamic TV poster is omitted. The assumed apartment floor is at Y = −1 in model units, using the three-unit room height as 3 m. This model is distinct from a live PICO video see-through background or spatial-meshing session.

The camera starts 1.55 m above the assumed floor. The conversion uses synthetic north and the same artificial origin as the panorama controls. [Scan's exporter](../src/simulation/scan.ts) records source hash, camera origin, anchor ID, original size and placement source. The reference projection is generated using [Scan's geodetic conversion](../src/world/enu.ts).

## Review and publish a simulated Place

The [server check](../scripts/simulation-server.mjs) verifies the uploaded bytes and inventory, then confirms each object. It checks the exported object IDs and coordinates against Compass and tests owner-only publication with a [local Memory fixture](../scripts/simulation-memory.mjs). This does not contact a live Memory account.

## Import a video from a calibrated renderer

A walkthrough video can supply the **vertical** field of view of the encoded camera as the multipart field `fovYDeg` on `POST /ingest-video` or as `--fov-y-deg` on the ingest script. Use a known fixed perspective projection with square pixels and a centred principal point. For a 640 × 480 render with a 320 px focal length, use the following command.

```sh
node scripts/ingest-video.mjs walk.mp4 --fps 2 --fov-y-deg 73.73979529168804
```

The importer computes the focal length for each saved JPEG from its decoded height, records the source of the lens and leaves poses unknown. The existing COLMAP solver uses those values as a starting point and can refine them. The value must be strictly between 20 and 140 degrees. Leave it unset when the lens is unknown or changes during the clip. Do not pass a panorama's 360° coverage as the perspective field of view.

A registered frame count alone can miss a bad camera solution. Compare the recovered focal length, camera centres and viewing directions against the renderer after aligning the two trajectories. The 3 × 4 COLMAP matrix in `colmap.poses.json` retains its historical key `cameraToWorld` but maps world to OpenCV camera coordinates. Use the existing `openCvW2cToC2w` conversion before comparing camera positions. For accuracy testing, keep the original camera path separate from the input frames.
