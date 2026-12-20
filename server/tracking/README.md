# Object tracks in reconstructed rooms

Tracking is optional and runs with the room reconstruction job. With no model configured, the editor can show **candidate** boxes. These are image projections of saved oriented boxes and camera observations. They make no assertion that a camera could see through intervening objects or that an object moved. Prediction failure leaves ordinary reconstruction available.

## Review a suspected duplicate

Inspect the source frames before merging labels. Compare the same object across a continuous camera turn and then across any tracking restart. A projected box only marks a candidate. Check [camera motion and track breaks](../../tests/unit/server/wildtrack.test.ts) and [combining tracked rooms](../../tests/unit/server/combine_tracked_rooms.test.ts) before attributing movement to the object.

For a saved result, follow the [room review](../../docs/operations/ROOM_TRACKING.md). External agents can inspect the permitted track summary through [Agent MCP](../../docs/operations/AGENT_MCP.md). The [track reader tests](../../tests/unit/server/agent_mcp_tracks.test.ts) document exactly which files it accepts.

## Operator setup

Use a separate CUDA environment on the server. Follow the [WildTrack3D installation instructions](https://github.com/weikaih04/wildtrack3d/tree/84d1f01d8b63d0358dbbc2f680079416decc05b6) with both submodules, PyTorch, torchvision, vis4d and its requirements. Review the upstream terms and obtain the [released checkpoint](https://huggingface.co/weikaih/WildTrack3D) and [LingBot depth model.pt](https://huggingface.co/robbyant/lingbot-depth-postrain-dc-vitl14) separately. Even in inference mode WildTrack3D reads its depth architecture from the second file. This adapter includes neither weights nor upstream model code. Keep the checkout and checkpoint read-only to the worker. The loader verifies the released checkpoint size and SHA-256 before upstream deserialization.

Set these variables in the room worker environment only. Paths must be absolute.

| Name | Value |
| --- | --- |
| WILDTRACK3D_ROOT | Trusted source checkout containing wilddet3d/tracker.py |
| WILDTRACK3D_CHECKPOINT | Local model.ckpt file |
| WILDTRACK3D_LINGBOT | Local LingBot model.pt, defaults to lingbot.pt beside model.ckpt |
| WILDTRACK3D_PYTHON | Python executable in the CUDA environment, defaults to python3 |
| WILDTRACK3D_MAX_CLIPS | From 1 to 12 clips per room, default 12 |
| WILDTRACK3D_MAX_FRAMES | From 2 to 16 frames per clip, default 16 |
| WILDTRACK3D_MAX_OBJECTS | From 1 to 6 simultaneous prompts, default 6 |

Start with one clip, four frames and one object on a small GPU. Inference needs calibrated, metric or estimated-metric camera poses and two consecutive views with a seed. The model uses the [upstream video inference API](https://github.com/weikaih04/wildtrack3d/blob/84d1f01d8b63d0358dbbc2f680079416decc05b6/docs/INFERENCE.md). There are no automatic downloads or network transport in this adapter.

## Job boundary

Use a fresh private workspace for each job. The TypeScript adapter stages only hash-verified camera JPEGs and a numerical request. To debug a staged job, invoke the worker as follows in the same CUDA environment.

```sh
"$WILDTRACK3D_PYTHON" scripts/wildtrack3d.py "$WORKSPACE"
```

Input is wildtrack-input.json and numbered wt-0000.jpg files. Output is wildtrack-output.json plus optional one-bit masks. A worker exit code of 2 indicates missing model, checkpoint mismatch or unavailable CUDA. Remove the temporary workspace after reading the result. It contains camera images.

Each clip uses a single camera. Minor focal changes are rectified to the first frame and masks are restored to original JPEG coordinates. Larger lens changes, eye swaps, time jumps and coordinate resets start separate clips. Candidate boxes use normalized left, top, right, bottom coordinates. Frame numbers are saved keyframe indices. Times are relative to the first accepted camera timestamp. Samples use scan coordinates in metres, box-local X/Y/Z size and XYZW quaternion rotation. Track identities are local to a clip. Confidence gaps break tracks.

Dynamic exclusion requires at least four consecutive high-confidence poses with coherent displacement in room space. At least two views must show over six degrees of angular displacement from the first estimated centre, using the current camera position for both bearings. Camera turns above 15 degrees between observations and movement along the viewing ray remain uncertain. The conservative rule can miss real motion, and monocular depth estimates may still drift. Inspect alignment against the source images before relying on the result. These predictions do not replace native room geometry or establish measurement accuracy.
