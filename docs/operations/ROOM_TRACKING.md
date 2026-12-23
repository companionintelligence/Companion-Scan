# Capture a room with detail and inspect changes

Walk along the edge of the room. Look down to include where walls meet the floor, then raise the camera to include the ceiling. Keep one piece of furniture in view while stepping sideways in a shallow arc. A slow turn in place cannot provide the same camera baseline. The overlapping pass is a recommendation. You can still save a partial scan.

The WebXR, browser camera, mobile shell, shared Android headset capture and Unity capture guides use the camera data available on each target. The guide looks for eight distinct poses on the same pass. A switch of lens, tracking origin or a jump in time can start a new pass. A browser that cannot supply reliable camera poses cannot promise a metric pass.

When the scan has been saved, build a 3D room. In Explore, compare the textured surface, neutral material, edges, point cloud and measured plan. Walk inside a model that has a floor boundary. The neural view needs a trained field in the saved room. A track is a short sequence of estimates, and several can refer to the same item. Use the measured anchors for placement and the scan's own scale confidence for measurements.

## What runs on the server

Room reconstruction keeps the source mesh or planes in their source coordinates. It projects photos with depth visibility checks. It can train a compact NeRF using the same cameras, with depth supervision wherever available. A moving foreground mask excludes image samples from both the texture pass and neural training. Unobserved texture stays distinguishable from photographic coverage.

[WildTrack3D](https://github.com/weikaih04/wildtrack3d/tree/84d1f01d8b63d0358dbbc2f680079416decc05b6) is an optional server worker. The operator supplies its source, Python environment and weights. No model weights ship in Scan and no worker downloads them during reconstruction. Use an isolated environment with the upstream submodules, including the dependencies for video inference. Review the upstream [license](https://github.com/weikaih04/wildtrack3d/blob/84d1f01d8b63d0358dbbc2f680079416decc05b6/LICENSE) and the component model terms for your deployment.

| Variable | Meaning |
| --- | --- |
| WILDTRACK3D_ROOT | Absolute path to the reviewed WildTrack3D checkout |
| WILDTRACK3D_PYTHON | Python executable in the model environment |
| WILDTRACK3D_CHECKPOINT | Path to the released model checkpoint |
| WILDTRACK3D_LINGBOT | Path to the LingBot depth checkpoint. Defaults to lingbot.pt beside the tracker checkpoint |
| WILDTRACK3D_MAX_CLIPS | Maximum clips per job, up to 12 |
| WILDTRACK3D_MAX_FRAMES | Maximum consecutive frames per clip, from 2 to 16 |
| WILDTRACK3D_MAX_OBJECTS | Maximum prompts per clip, up to 6 |
| ROOM_FIELD_PYTHON | Python with NumPy and PyTorch for neural training |
| ROOM_FIELD_DEVICE | auto, cuda, cpu or off |
| ROOM_BLENDER | Optional absolute Blender executable for headless USDZ and FBX conversion |

The integration checks both pinned checkpoint sizes and SHA-256 digests in `scripts/wildtrack3d.py`. Configure these paths only from trusted administrator settings. The QA environment used Python 3.11, CUDA PyTorch 2.8.0 and torchvision 0.23.0 for tracking. On an 8 GB GPU the tested limits were four clips, four frames and one object per clip, with one inference at a time. Larger prompts can exhaust memory. The tracking step has a four-minute budget. Measure cold-start time on the intended server.

The job takes initial boxes from measured objects or saved frame detections, splits camera discontinuities, and rectifies small changes in the lens. It records disabled, unavailable, unpromptable and failed runs separately. A missing model does not prevent measured reconstruction. The GLB stores a bounded tracking summary and observations under `extras.roomReconstruction.tracking`. The job metadata holds counts. [MCP](AGENT_MCP.md) returns estimates only for authorized scans. Camera motion, inconsistent size or depth-only shifts can leave a track uncertain. Purely radial motion may be missed.

## Export

Save the GLB to preserve the layered room for Explore. Other mesh formats carry the textured surface. An OBJ ZIP includes its material and texture. FBX and USDZ require the configured converter. The separate capture download contains private JPEG copies, poses and calibrated lenses. Larger images are normalized to a maximum dimension of 1920 pixels. The export follows the [SpAItial mobile capture layout](https://docs.spaitial.ai/api/capture-worlds) and keeps independent passes such as left and right eyes in separate archives. Scan does not submit the capture to a third party. Validate any external import independently.

Capture ZIPs are built on demand and capped at 128 MiB for input and output. A ZIP goes to whoever can already read the walk's photos, poses and frame list one at a time (the photo route's check). On a signed-in server that is any allowed account, not only the one that recorded the walk. On an open server it is anyone. A Place's link opens the photos of a walk filed there but not its pose track or this archive, which need a Companion session. A missing association, a walk another account made, an expired session or a deleted scan prevents the export. The MapAnything estimate download uses the same checks. Restrict access before putting private captures on a server.

## Regression checks

Run with the repository's Node version. To cover Blender use a configured ROOM_BLENDER. Run the Python checks in the respective environments.

```sh
node --test tests/unit/server/room*.test.ts tests/unit/server/capture_export.test.ts tests/unit/server/wildtrack.test.ts tests/unit/node/simulator_surface.test.ts
python3 tests/unit/python/test_room_field_mask.py
python3 tests/unit/python/test_wildtrack3d.py
npm run typecheck:server
```

For a static simulator sweep compare floor geometry, object count and height to the measured baseline, record unfilled and photographic coverage independently, validate the GLB, and review each layer at matched camera positions. Any moving track in a known stationary room warrants investigation. Repeat with real moving objects and measured reference distances before relying on motion or depth accuracy.
