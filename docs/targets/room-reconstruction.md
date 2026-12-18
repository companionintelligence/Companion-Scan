# Build a 3D room from a saved scan

Use **Build room** to combine measured room geometry and camera detail in one downloadable GLB. Each build uses one saved scan on the Scan server. It can include a point cloud, measurements and a trained neural radiance field (NeRF) when the inputs support them. These are software capabilities. Hardware alignment and capture quality still need checks on each device.

## Capture the missing views

1. Choose one room. Where available, load its room map before recording. Enable **Photos for 3D** if you want to send images to the selected Scan server. A tracking preview with no camera access cannot supply those images.
2. Pause where the floor meets a wall and where the ceiling meets a wall. Look level and turn slowly around the room, keeping part of the last view in each photo. Include all eight directions, even in a narrow room.
3. When you have space to move, take a sideways step while keeping the same object in view. Revisit the floor and ceiling from another spot. Tilt down slightly to see the edges of tables, seats and shelves. Photograph both sides of anything hiding a wall.
4. Check the map. The web and mobile **Photo angles** counts use images acknowledged by the server in the current stretch of tracking. A camera angle cannot confirm that the floor, a wall or a hidden surface was measured. A tracking reset can restart the prompts. You can still finish and save.

### Share room geometry on Quest

On [native Quest](meta-quest.md#use-scene-on-quest), choose **Scene → Load room** before the walk. At **Start scan**, check the server and choose how to share this walk.

- **Start + room** sends the reviewed room outlines and any sync point and heading you set when the walk ends.
- **Start + room + 3D mesh** also shares the mesh for this scan. It can reveal furniture and belongings beyond the preview. This choice needs a global mesh and a matching `GLOBAL_MESH` anchor in the same room. The [server](../../server/quest_room.ts) accepts up to 20,000 vertices and 30,000 triangles in the same tracking frame.
- Choose **Photos only** to scan without sharing the map, mesh or sync point. **Back** cancels.

Stopping or pausing the app queues the approved data automatically. Look for **Mesh saved**. Only `roomMeshStatus` equal to `saved` in the finalize response confirms mesh storage. If you see **Mesh too large** or **Mesh save unconfirmed**, check `roomPlaneStatus` separately. Saved planes can still support reconstruction.

## Open and inspect the result

1. Sign in with editor access on the Scan server. In the editor at `/editor`, open the Place's name at the top and choose **Explore 3D rooms**, or go to `/explore.html`. Find the saved space by name and select it.
2. Choose **Build room** or **Rebuild room**. Wait for the server result. If contact drops, use **Check status** before submitting again. The original scan stays intact.
3. Use **3D room** to orbit the surfaces. Toggle **Cut away front** or **Hide ceiling** when available to look inside. Use **Top** and **Floor plan** to check corners, doorways and wall positions. Select an entry under **Objects** or **Surfaces** to locate it.
4. In **Point cloud**, increase **Dot size** for sparse areas. **Live NeRF** appears for a file with a readable embedded field. It needs WebGL2 and shows a static room from nearby viewpoints. A textured surface alone can look photographic.
5. Choose **Save 3D file** or **Save room + NeRF**. To inspect a self-contained GLB locally, open `/explore.html?local=1` and choose **Open GLB**. Local files do not queue server jobs. Other GLB tools may show only the default scene.

## What each target can contribute

| Capture path | Inputs and limits |
|---|---|
| [iPhone and iPad with ARKit](ios.md) | Posed photos, camera calibration and available room geometry. LiDAR points saved in the GLB and registered depth sent with individual images are separate options. |
| [Android with ARCore](android-arcore.md) | Posed photos, available planes and feature points. The server skips phone depth whose registration to the colour image is unverified. |
| [Web 8th Wall](web-8thwall.md) and [Scan 8W](android-8thwall.md) | Posed images can supply detail. Responsive coordinates have arbitrary scale. Absolute tracking can estimate metres. Check a known distance before relying on dimensions. |
| [WebXR](web-webxr.md) on phones or Quest Browser | Camera images and poses when permitted. Quest scene mode at `/quest.html` can also request mapped planes and meshes. Eye poses can differ from a passthrough camera's pose. |
| [PICO](pico.md), [XREAL Aura](xreal-aura.md) and [WebXR-only Android](android-webxr.md) | Try `/webxr.html` in the headset browser. WebXR, camera access and scene geometry depend on the runtime. The [Android XR probe](../../android-xr/README.md) records locally and uploads nothing. |
| [Native Quest](meta-quest.md) | Posed passthrough photos, accepted room planes and the optional shared mesh. Use a single uninterrupted tracking space. |
| Unity clients | The server can use compatible uploaded poses, lenses and labelled geometry. Check what the individual build sends. The web capture prompts run in the web client. |
| Imported photos, video or tripod images | First solve the camera path. With no native scan geometry, the worker uses one usable COLMAP or LingBot-Map solve and compatible lenses. Solver coordinates have relative scale and no automatic alignment to a measured room. |
| [Desktop](../../desktop/README.md) and browsers viewing scans | Inspect existing files or request a build on the connected server. Room training runs on that server. |

## How to interpret the model

The worker prefers a valid native mesh, then saved planes. It checks that poses and geometry share a tracking frame. A rejected tracking mismatch calls for another continuous walk. A room drawn from planes may omit furniture or openings. Camera images supply visible surface colour. **Estimated** colour fills some gaps, and uncoloured regions still need better views. The percentages describe the model's surface area. Surfaces missing entirely from the model fall outside that calculation.

Inspect the completed `room-reconstruct` job's `room-model` artifact metadata or the GLB's `extras.roomReconstruction`. Check `source`, `poseSource`, `scale`, `epoch`, `pointSource` and `cameras` before comparing scans. A point cloud may come from registered depth, the trained field, scan points or samples of photographed surfaces. Check `field` and `fieldNote` to see whether training succeeded. When present, `training.views` counts the images used for training and `training.guidedRays` counts training rays with geometry or depth guidance. The file route is `/scans/<scan-filename.glb>/room.glb`.

## Server settings

Geometry and texture processing can run without Python. For the optional field, provide Python 3 with PyTorch, NumPy and Pillow in the [Scan server](server.md) environment. Set these variables on the server process and restart it after changing them.

| Variable | Behaviour |
|---|---|
| `ROOM_FIELD_DEVICE` | Default `auto` tries CUDA only. Use `cuda` to request CUDA explicitly, `cpu` to opt into CPU training or `off` to skip the field. There is no automatic CPU fallback. |
| `ROOM_FIELD_PYTHON` | Interpreter executable, default `python3`. Use the path to the environment containing the training dependencies. |
| `ROOM_FIELD_STEPS` | Integer from 10 to 15,000. Defaults to 1,200 on CPU or 3,600 on CUDA. Use short runs for pipeline checks. More steps may improve detail. |

To check imports and device availability, run the [trainer](../../scripts/room-field.py) from the repository root in the server environment with training enabled.

```sh
"${ROOM_FIELD_PYTHON:-python3}" scripts/room-field.py --probe
```

For NeRF training, the [worker](../../scripts/reconstruct-room.mjs) requires at least eight distinct usable camera views and a camera span of at least 0.2 along one axis in source units. Turning in place provides too little parallax. The probe has 30 seconds, training has 38 minutes and the [whole job](../../server/room/reconstruct.ts) has 45 minutes. Training can be unavailable or fail while a usable mesh or cloud still produces a GLB. For an import with no geometry, first solve the cameras and then train the field. The worker needs usable field points to produce a model in that case.

Per-frame depth uploads are off by default. The [capture build flag](../../src/capture/keyframe-depth-feature.ts) is `VITE_ENABLE_KEYFRAME_DEPTH=true`. Check [privacy and consent](../operations/PRIVACY.md) before enabling it. The server skips depth it cannot register to the scan.
