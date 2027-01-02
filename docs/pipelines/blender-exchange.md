# Editable Blender exchange

[Worker and access tests](../../tests/unit/server/blender_exchange.test.ts) exercise the exchange, point assignments, camera controls, file limits and owner session. They use an isolated Scan server. Use an installed Blender 5 executable to include the actual export and download. The [viewer test](../../tests/unit/node/blender_download.test.ts) checks availability and cancellation after a selection change.

## Enable on one host

Set `SCAN_BLENDER_BIN` to the absolute path of the Blender 5 executable in the Scan server environment and restart Scan. Leave it unset to disable the HTTP worker. Containers include the worker scripts. Provide an executable and dependencies **inside** the container. No Blender installation or network download runs on demand.

In the editor select a completed scan and choose **Editable Blender scene** alongside the tagged GLB. The [download](../../src/viewer/blender-download.ts) uses the signed-in scan owner's account. The server owner can also export older captures that have no recorded owner. A share link alone cannot start the worker. Selection changes cancel the request. If a new optimization, edit or access change invalidates the export, wait for processing to finish and reopen the scan.

The download may include private object labels, positions and evidence. Keep the ZIP in the same protected storage as the source scan.

| File | Purpose |
| --- | --- |
| `scene.blend` | Editable geometry and object properties. Textures, materials, animation and unsupported extensions are outside this working copy. |
| `scan.glb` | Verified lossless copy of the tagged export, with its original extensions, images and metadata. |
| `return.glb` | Blender's geometry export containing the temporary correspondence attributes. |
| `report.json` | Digests, counts and worst deviation of checked world coordinates. This measures file fidelity, independent of capture accuracy. |

## Run from the command line

Use a private directory and a new output name for each run. Paths below are examples. Use Node with native TypeScript support and install Scan's normal locked dependencies first.

```sh
export SCAN_BLENDER_BIN="/Applications/Blender 5.app/Contents/MacOS/Blender"
node scripts/scan-blender.mjs --input room.glb --output room-work
node scripts/scan-blender.mjs --input room.glb --returned room-work/return.glb --output checked
SCAN_BLENDER_TEST_BIN="$SCAN_BLENDER_BIN" node --test tests/unit/server/blender_exchange.test.ts tests/unit/node/blender_download.test.ts
```

Use `--verify-only` to omit the editable file. The second command validates an unchanged return against the exact input. To regenerate that return manually, use Blender 5's binary glTF export with extras, custom attributes, loose vertices, loose edges and Y-up enabled. Disable animations, materials, normals and UVs. Use the [fixed export script](../../scripts/scan-blender.py) as the reference.

The [carrier](../../server/blender/carrier.ts) stores nested evidence in a JSON string. It converts unsigned 16-bit point labels to exact temporary floats and adds an order index. The reader compares the hierarchy, source revision, evidence, object IDs, topology, membership and indexed positions with the original. It accepts at most 0.1 mm numerical drift, restores the original integer tags and checks the complete file digest. Edited transforms, detached nodes, relabelled points and remeshed geometry fail closed. Keep design edits in a separate proposal. The worker never updates an observation in Memory or changes its Compass position.

## Review a dimension

Pass `--measurement marks.json` to either CLI workflow. The [measurement test](../../tests/unit/server/blender_exchange.test.ts) constructs a complete example. Supply the following fields in one JSON object.

| Field | Required value |
| --- | --- |
| `sourceRevision` | SHA-256 of the exact input GLB, recorded in the previous report |
| `objectId`, `dimension` | One unambiguous object in this export and one of `width`, `height`, `depth` |
| `calibration` | Object with `basis` of `tape` or `calibrated-depth`, a known value in `metres`, and `tracks` for its two endpoints |
| `check` | Same structure for an independent dimension withheld from scale fitting |
| `target` | Two endpoint tracks for the requested dimension |

Every track contains 4–64 observations with a frame index, tracking epoch, calibrated pose, intrinsics, normalized UV coordinate and holdout flag. See [camera observation schema](../../server/agent_mcp/evidence_geometry.ts). Use at least three fitted views and one withheld view. Camera translation and angular separation are required. A panorama from a single optical centre cannot provide this evidence.

[Fixed-pose triangulation](../../server/blender/refine.ts) reports a candidate for review only when the independent check agrees within both 2% and 5 cm, and the fitted scale factor is between 0.5 and 2. Otherwise the proposal contains a discrepancy and no usable value. Coordinates are operator-supplied. Check the actual landmarks, capture frame and independent references before accepting a correction. This tool does not establish survey accuracy.

## Operational limits

The [worker](../../server/blender/worker.ts) uses one server job at a time, two Blender threads, a five-minute subprocess timeout and a disposable profile. The client supplies no path, script or Blender project. The process starts offline with factory defaults and automatic script execution disabled. The process shares the host operating system. Run it as an unprivileged user with host CPU, memory and disk limits.

Each source GLB, carrier and return must fit in 128 MiB. The editable file is limited to 256 MiB. Use a single static scene with embedded buffers and no external images, at most 8,192 source nodes, two million vertices and twelve million indexed corners. Use an ordinary mesh or point cloud for the exchange. Gaussian splats, skinned meshes, animations and instancing need a separate export.

## Optional 15-environment regression

Set `SCAN_BLENDER_TEST_BIN` to the absolute Blender 5 executable when running the [recognition replay](../../scripts/recognition/replay.sh). The [Blender stage](../../scripts/recognition/blender-replay.mjs) checks every export before Memory runs. The original files stay in `exports/`. The working returns, verified GLBs, sidecars, per-scene reports and summary stay in `blender/`. Memory reads the restored GLBs and Compass checks its receipts. Leave the variable unset for the standard replay.
