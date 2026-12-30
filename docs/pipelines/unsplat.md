# From a Scan splat to an Unsplat scene

[Unsplat](https://github.com/bhqanhuit/unsplat) rebuilds a capture in Blender with
an agent. Its exporter works on Blender objects. Scan supplies the capture,
a point reference and, when possible, a first pass at object layout. The person
rebuilding the scene still checks the geometry, materials and contacts.

## Download a capture

In the editor, select a scan with a trained splat. On the scan's page, open **Download**
and choose **Download Unsplat for Blender (.zip)**. To include detected boxes, run
**Detect** on the current splat first. A guest reading only through a Place link
does not get this download. See [the editor test](../../tests/mock-guest-scan-files.spec.ts).

The equivalent request is `GET /scans/<filename>.glb/unsplat.zip`. For a local
server with sign-in off, a scan named `room.glb` can be downloaded with

```sh
curl --fail --output room.unsplat.zip http://127.0.0.1:8000/scans/room.glb/unsplat.zip
```

Unzip it in an empty directory and follow the [included instructions](../../server/unsplat/README.md).
The first Blender command creates `unsplat/scenes/scan/scan_v1.blend`. For a metric
capture with usable boxes it also runs Unsplat's editor exporter. The result is
a **draft**. Every box starts fixed with a plastic preset, regardless of the object.
The [Blender test](../../tests/unit/server/unsplat_blender.test.ts) reopens the
file, exports USD and USDZ, and checks the visual and collider against a known
point. It does not assess realism or simulator performance.

## Server setup and data handling

- Optionally run `npm run setup:unsplat` in the server checkout. It installs
  nine files under `.runtime/unsplat/` from [dbffbe4](https://github.com/bhqanhuit/unsplat/tree/dbffbe4878eed90f3f2655362b10a21e1abb923e).
  The [installer](../../server/unsplat/install.mjs) verifies their SHA-256 digests.
  A missing or changed set leaves the download usable. Run `node install.mjs`
  inside the extracted directory on the Blender machine to fetch the same files.
  The server never downloads code in response to a scan request.
- The archive contains the **original** PLY including its header and appearance
  data. Handle it as private room imagery. The JSON contains geometry, short
  labels and placement information. It omits account data, notes, geographic
  translation, photos, tokens and server paths. This is a scan export, so it
  does not apply Place edits or agent redaction. The server streams the ZIP
  without keeping a second copy. No external agent or editor runs on the server.
- Use the original server-trained `.splat.ply`. A device layer alone, a plain
  point cloud, a compressed PLY or SOG alone will not work. A missing scan or
  PLY returns 404, an unsupported or incomplete PLY returns 422, and a file
  too large for the classic ZIP writer returns 413. The [route tests](../../tests/unit/server/unsplat.test.ts)
  cover authorization, private response headers, invalid paths, incomplete and
  missing input, cancellation and deletion.
- For capture-frame PLYs the importer undoes SplatKit's turn where applicable.
  For solver poses a valid similarity fit contributes orientation and scale
  around the PLY origin. Mixed poses, missing evidence or an undetermined up
  direction keep the capture unplaced. Estimated, arbitrary or unknown scale
  produces a point reference only. Check a known length before building.
- The [scene reader](../../server/unsplat/capture.ts) prefers measured scan
  volumes and mesh bounds for capture-frame splats. Otherwise it uses complete
  oriented boxes from `splat-detect` on the current splat. It ignores manifests
  and interactions older than the PLY and detections from the LingBot fallback.
  File times are a freshness check. When restoring backups, preserve timestamps
  or rerun the relevant jobs. The first 512 boxes are included, with the
  remainder counted in `omittedBoxes`. These are proposals for review.

## Which segmentation tool to try next

[Grounded SAM 2](grounded-sam2.md) now produces prompted object masks in a
separate [session job](../../tests/unit/server/grounded_sam2.test.ts).
Keep the panoptic worker for walls and floors. Test cross-view grouping next.
The [expanded review](segmentation-models.md) also covers plants and direct 3D
segmentation. None of the mask paths changes Unsplat's draft boxes.

[SceneAgent's overview](https://sceneagent.dev/uses/gaussian-splat-to-simulation)
names Grounding DINO and SAM. Its [paper, sections 3.3–3.4](https://arxiv.org/html/2610.34745v1)
gives the important next step. Masks seen from different cameras become one
instance using spatial proximity and overlapping sets of visible Gaussians.
The paper uses OpenCLIP and DINOv2 features for physics prediction. Its numerical
priors need review. The object and part stages are separate decisions. For
example, a chair needs one identity across views before anyone can decide
whether its wheels need separate colliders.

The [warehouse annotations](https://sceneagent.dev/places/warehouse/annotations.json)
contain 71 distinct IDs. I counted 52 boxes, 17 meshes and two cylinders under
`physics.collision_primitive`. That supports starting with boxes, then reviewing
chairs, shelving and other shapes where a box fills a real gap. These records
do not supply a per-Gaussian mask or a segmentation accuracy score.

| Candidate | What it adds | Fit for Scan |
| --- | --- | --- |
| [Grounded SAM 2](https://github.com/IDEA-Research/Grounded-SAM-2) and [SAM 2](https://github.com/facebookresearch/sam2) | Prompt a mask with a detected box and track it through video. | The [worker](../../scripts/grounded_sam2_worker.py) uses independent keyframes. Add tracking for continuous video and geometry for disjoint views. |
| [Mask2Former](panoptic-scan.md) | Dense room surfaces as well as discrete objects. | Keep as a baseline. The [worker](../../scripts/panoptic_worker.py) reduces each mask to statistics. [Panoptic lift](../../tests/unit/server/panoptic_lift.test.ts) gives positions. Preserve pixel membership for the next experiment. |
| [Carveout](https://github.com/smallfly/Carveout) with [SAM 3](https://github.com/facebookresearch/sam3) | Renders PLY or SOG, assigns instance membership and exports per-object PLYs and interaction records without retraining. | Closest fit for existing assets. Interactive review, gated weights and tested 24–32 GB NVIDIA setups limit unattended use. Check axes and schema before importing any boxes. |
| [Multiview mask lifting](https://github.com/Anubha03/Multi-view-segmentation-and-mask-lifting-for-3D-Gaussian-scenes) | Grounding DINO and SAM 2 on synthetic views with depth-aware voting on Apple silicon. | Useful Mac prototype. Use viewpoints inside the room and test separate instances of the same class. Its default orbit views suit isolated subjects. |
| [Gaussian Grouping](https://github.com/lkeab/gaussian-grouping) and [SAGA](https://arxiv.org/abs/2312.00860) | Learned Gaussian identity or affinity features for persistent groups or interactive selection at different scales. | Evaluate if view voting cannot separate adjacent objects. Both require additional scene training. |
| [LangSplat](https://arxiv.org/abs/2312.16084) | Scene-specific language features for free-text retrieval. | Prioritize for search. Finding all chairs still leaves the task of assigning each chair a separate body. |
| [SAM 3D Objects](https://github.com/facebookresearch/sam-3d-objects) and [PartSAM](https://arxiv.org/abs/2509.21965) | Reconstruct a masked object from one image, then segment the resulting 3D object into parts. | Reserve for selected objects whose shape or moving parts matter. Check the generated geometry against other views and compare with [Scan's PhysAg3D job](../../tests/unit/server/physag3d.test.ts). That [optional workflow](physag3d.md) sends a keyframe off the server. |

### Proposed comparison

1. Use a consenting room capture with two similar chairs, a partly occluded
   object on a shelf and a walkable gap. Keep a few views out for scoring.
2. Compare the existing [OWLv2 boxes](../../tests/unit/server/splat_detect.test.ts)
   against masks on the same views. Lift only visible contributors with the
   original camera poses, depth and opacity. Connect instances across views,
   retaining confidence, source views and an unassigned class for weak evidence.
3. Key membership by original PLY digest and vertex index. Invalidate it on a
   retrain or reorder. Keep the source immutable and export each reviewed object
   in the same local frame.
4. Measure held-out mask IoU, instance merges and splits, background leakage,
   false collisions across the gap, time and peak memory. Review material and
   mobility separately. A good silhouette cannot establish mass or friction.
