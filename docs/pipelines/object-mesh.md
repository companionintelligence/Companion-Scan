# Export one object from a scan

Run `npm run setup:grounded-sam2` on the Scan server and produce
[depth-backed instance masks](scan-tags.md) first. A placed object needs
registered depth and a metric camera pose. A free-floating RGB detection
or an arbitrary-scale reconstruction does not qualify.

In **World → Advanced queue → Export one object (GLB)** choose an object
and geometry source. After recomputing masks, select **Refresh objects**.
Select **Queue Job** and then **Review object** in the completed job.
Drag to orbit and switch between Original, Clay and Wireframe. Check the source
frame, supporting view count and depth coverage. Each asset uses one input
view even when several sightings support the tag. A different scan, tag,
engine or basis blocks the preview. Closing it leaves the room unchanged.
Use **Download object GLB** to save the file.
See the [editor test](../../tests/mock-editor-inventory.spec.ts) and
[signed-in server test](../../tests/unit/server/scan_tags.test.ts).

## What the file means

The default **Visible surface from depth** uses one real observation in the
scan frame (metres, Y up). It ranks views by mask area, depth coverage,
detector and mask scores with a penalty for frame clipping. It projects
depth to pixels, rejects outliers, triangulates local neighbours, rejects
long edges, removes fragments with fewer than 12 vertices and samples RGB
at the retained vertices. Small details may be lost. The result is partial
and may have holes. Check thin structures and depth boundaries. A high
coverage score does not certify dimensions or mask accuracy.
[Selection tests](../../tests/unit/server/object_mesh.test.ts) and
[geometry tests](../../tests/unit/python/test_object_mesh.py).

The optional models receive one padded RGBA crop. RGB and alpha outside
the selected mask are zero. Their outputs have no size and no place of
their own, so the server [fits them to the scan](#size-and-place-of-a-generated-object).
Compare novel surfaces to other views before placing a result. No generated parts, articulation, placement or collision
geometry enter the parent scan or Place. [Worker](../../server/object_mesh.ts)
and [input tests](../../tests/unit/python/test_object_mesh.py).

Look in `scene.extras.companionScan` for the basis, object and scan IDs,
source image, mask, pose-record and depth hashes, scores, selected observation,
supporting view count, triangle count and review flags. For generated assets,
the observation's position and visible extent describe the source scan.
They are not a transform for the returned mesh. `placement` says whether the fit
was accepted. If it was, the file is in the scan frame in metres, with
`scaleKind: "estimated-metric"`. If not, `frame` is `object` and the scale is `unknown`. Use the object ID to look
up `observations3D[].meshInputId` in a [tagged export](scan-tags.md).
The server rechecks the files at extraction time. The job uses the current
evidence for the requested ID when execution begins. Save the original
mask result and tagged GLB if comparing different models.
[Queue and round-trip test](../../tests/unit/server/scan_tags.test.ts).

## Size and place of a generated object

The [fit](../../scripts/place_object_mesh.py) turns the object about the vertical,
moves it and scales it evenly until it covers the masks and meets the measured
depth of up to five frames. It never changes the mesh. It needs no model and no GPU.

- **Refused** when the frames come from one spot (under 10 cm apart), when the
  outline overlap is under 60%, or when the surfaces are over 3 cm apart on average.
  The object then keeps its unknown scale.
- **Least sure for thin things.** In tests a floor lamp was refused in 10 of 30 rooms, and its size was up to 25% off in the rest.
- **Checked on a frame it hasn't seen** when three or more frames show the object.
- **Direction in doubt.** The near side can match as well with the hidden side
  somewhere else, as with a kettle whose handle no frame shows. The file then has
  `facingUncertain: true` and the review says "It may face another way".
- **Hidden parts are ignored.** Something measured in front of the object doesn't count against it.
- **Upright only.** It assumes the generator returned the object standing up.
- **Animals are never placed.** They move between frames.

The fit follows section 4.6 of the [ReconViaGen-Agent report](https://arxiv.org/abs/2612.48539).
The code is our own. Its [tests](../../tests/unit/python/test_place_object_mesh.py) use
ray-traced rooms with a known answer. It hasn't been tried on a generated object from a real walk.

## Optional local generation

The four adapters are experimental. The [tests](../../tests/unit/python/test_object_mesh.py)
substitute upstream callables. The real desk run exercised only measured
geometry. Check each CUDA environment on a known object before enabling
it for users. The links below pin the source revisions used for API review.

| Engine | Environment prefix | Setup and output |
| --- | --- | --- |
| `sam-3d-objects` | `SCAN_MESH_SAM3D` | [SAM 3D Objects](https://github.com/facebookresearch/sam-3d-objects/blob/f91db411c50efee93d8db7aeb323885650f6f722/doc/setup.md) takes an RGB array and binary mask. Install the approved weights at `checkpoints/hf/pipeline.yaml` and sibling paths. The upstream setup specifies 32 GB NVIDIA VRAM. Review the [SAM License](https://github.com/facebookresearch/sam-3d-objects/blob/main/LICENSE). |
| `trellis2` | `SCAN_MESH_TRELLIS2` | [TRELLIS.2](https://github.com/microsoft/TRELLIS.2/tree/75fbf0183001ed9876c8dbb35de6b68552ee08bd) for textured assets. Linux, NVIDIA with 24 GB or more, `microsoft/TRELLIS.2-4B`, auxiliary encoders including DINOv3, and o-voxel. The adapter runs the 512 pipeline and requests a 2K texture. Review dependencies separately from the MIT model and code. |
| `direct3d-v3` | `SCAN_MESH_DIRECT3D` | [Direct3D-V3 1.1](https://github.com/DreamTechAI/Direct3D-V3/tree/9429fd8d11ceaea421c8d80f233a675115764431) and [VecShape](https://github.com/DreamTechAI/VecShape) for shape reconstruction. Cache `wushuang98/VecShape` and `wushuang98/Direct3D-V3-1.1`. The adapter uses the original foreground and skips the optional Qwen enhancer. |
| `hunyuan3d-2.1` | `SCAN_MESH_HUNYUAN` | [Hunyuan3D 2.1](https://github.com/Tencent-Hunyuan/Hunyuan3D-2.1/tree/82920d643c0dc2f7bfd7255f45f62d386edfe60c) shape only, `tencent/Hunyuan3D-2.1`. No paint stage. The [community license](https://github.com/Tencent-Hunyuan/Hunyuan3D-2.1/blob/main/LICENSE) excludes the EU, UK and South Korea. Check terms for the service and intended output use before enabling. |

For each engine install its upstream dependencies in a dedicated environment
and preload every required model, including utility networks. Use a trusted
checkout. Set the two absolute paths on the server and restart it, for example

```sh
export SCAN_MESH_TRELLIS2_ROOT=/opt/scan/TRELLIS.2
export SCAN_MESH_TRELLIS2_PYTHON=/opt/scan/envs/trellis2/bin/python
```

Only configured pairs appear beside the depth option. A configured path
does not prove the GPU or weights are ready. The [launcher](../../server/object_mesh.ts)
requests offline Hub and Transformers operation, filters the child environment
and defaults to 20 minutes for generation (`OBJECT_MESH_TIMEOUT_MS`).
The [adapter](../../scripts/generate_object_mesh.py) imports third-party
code locally. Use OS-level isolation and restrict worker network access
where required. The Python environment settings provide no network sandbox.
The separate [PhysAg3D job](physag3d.md) has its own host and data flow.
See [configuration tests](../../tests/unit/server/object_mesh.test.ts) and
[capability tests](../../tests/unit/server/capabilities.test.ts).

## HTTP

With editor access, GET `/worlds/:slug/scans/:scanId/mesh-inputs` for
`engines` and `inputs`. Use a returned ID in POST `/worlds/:slug/jobs`.

```json
{
  "type": "object-mesh",
  "scanId": "scan-EXAMPLE",
  "payload": { "engine": "observed", "objectId": "rgbd-0123456789abcdef01234567" }
}
```

Use the completed job's `object-mesh-glb` artifact URL. The GLB is a separate
scan asset, subject to the scan's access and deletion rules. Treat it as a
copy of visible scene content even after purging the camera frames. No
model path, image URL or command can be supplied in the request.
[Request tests](../../tests/unit/server/object_mesh.test.ts),
[download tests](../../tests/unit/server/scan_tags.test.ts) and
[session guards](../../tests/unit/server/scan_job_guard.test.ts).

## Reproduce

Use the [desk fixture instructions](scan-tags.md#real-scan-test) and set
`SCAN_TAG_RESULTS` to an existing private output directory. The same
integration test downloads `monitor.glb`, reads the extras and indices,
and confirms the masks were unchanged. For the December 14 test the selected
Grounded SAM 2 monitor had two supporting frames. One frame yielded 24,770
vertices and 48,726 triangles. Khronos glTF Validator 2.0.0-dev.3.10 reported
zero errors and zero warnings. This test measures transport and geometry
consistency. It does not evaluate similarity to a complete reference mesh.

On an authorized GPU host, set `SCAN_MESH_TEST_ENGINE` to one configured ID
such as `trellis2` when running the same desk test. This queues a second
job, checks its input digest, review flags and unknown scale, and saves
`trellis2.glb` alongside the measured monitor if `SCAN_TAG_RESULTS` is set.
Inspect the two outputs for fidelity before enabling the engine for users.

```sh
node --test tests/unit/server/object_mesh.test.ts
.runtime/grounded-sam2/bin/python tests/unit/python/test_object_mesh.py
.runtime/grounded-sam2/bin/python tests/unit/python/test_place_object_mesh.py
```
