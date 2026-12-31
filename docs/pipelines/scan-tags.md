# 3D object tags in Companion Scan

See [Choosing a mask model](mask-engines.md) for per-model installation, GPU selection,
browser previews and speed comparisons.

See [Editable Blender exchange](blender-exchange.md) for a verified copy that preserves tagged GLB evidence.

## Run it

Run `npm run setup:scan-tags` as the server user with Node and uv installed.
The [installer](../../scripts/setup-grounded-sam2.mjs) keeps two Python
3.12 environments because the segmenters need different Transformers versions.
It installs [Grounded SAM 2](grounded-sam2.md), [RF-DETR Seg Nano](https://huggingface.co/Roboflow/rf-detr-seg-nano),
[BioCLIP 2](https://huggingface.co/imageomics/bioclip-2) and IfcOpenShell.
RF-DETR and BioCLIP have [pinned revisions and file digests](../../scripts/scan_tag_models.py).
Use `GROUNDED_SAM2_PYTHON` or `SCAN_TAGS_PYTHON` for custom interpreters.
The latter runs RF-DETR, EoMT, [optional YOLO exports](mask-engines.md#local-yolo-segmentation) and IFC. BioCLIP runs in the selected detector's
environment. The server [probes interpreters](../../tests/unit/server/capabilities.test.ts).
A detected interpreter alone cannot establish that weights are ready.

1. Select a scan with camera frames. Open **World → Advanced queue →
   Object masks**. Choose Grounded SAM 2 for a prompt or
   RF-DETR and EoMT for fixed vocabularies. Leave the RF-DETR field empty to use all
   of its classes. [Animal sightings](#animal-sightings) have a separate
   installer and output. [Editor test](../../tests/mock-editor-inventory.spec.ts).
2. Optionally enable BioCLIP. For supported plant, fungus or animal labels the
   [worker](../../scripts/scan_tag_models.py) scores padded crops against a
   small list. **Review latest masks** shows up to three unconfirmed suggestions.
   [Ambiguous crops](../../tests/unit/python/test_bioclip_field.py) can return no match.
   A true species outside the list cannot win. Never replace a reviewed label
   with the best match. Select **Queue Job**.
3. **Download tagged GLB** for the selected scan or run **Export world** again
   to refresh the stored Place GLB. The original upload is unchanged. The
   [signed-in test](../../tests/unit/server/scan_tags.test.ts) exercises both
   paths. Use the session [mask download](grounded-sam2.md#http-and-output)
   for unplaced masks, per-image review and full-resolution silhouettes. A
   video or photos the server hasn't built yet has no GLB to tag. **Download
   tagged GLB** and the located downloads wait until the server has made the
   scan's GLB. A LingBot-Map cloud doesn't count, as it is a layer beside the
   GLB ([editor test](../../tests/mock-editor-inventory.spec.ts)).
4. For one object, use [Export one object (GLB)](object-mesh.md).
   Match `scene.extras.companionScan.objectId` to `observations3D[].meshInputId`
   even when the parent node was merged with a capture tag.
   [Export test](../../tests/unit/server/scan_tags.test.ts).

An RF-DETR job with optional biological suggestions uses the same queue and
latest-result slot as Grounded SAM 2. Each successful run replaces the previous
mask result for that session, even when the model returns no detections.
Save the first export before comparing models. [Request tests](../../tests/unit/server/grounded_sam2.test.ts).

```json
{
  "type": "grounded-sam2",
  "scanId": "scan-EXAMPLE",
  "payload": { "engine": "rf-detr-seg-nano", "threshold": 0.4, "bioclip": true }
}
```

## Animal sightings

Run `npm run setup:megadetector` once, then choose **MegaDetector + SAM 2** in
the [editor](../../tests/mock-editor-inventory.spec.ts). For optional BioCLIP
suggestions also run `npm run setup:scan-tags`. An editor can submit the
[same job](../../tests/unit/server/grounded_sam2.test.ts) programmatically.

```json
{
  "type": "grounded-sam2",
  "scanId": "scan-EXAMPLE",
  "payload": { "engine": "megadetector-sam2", "threshold": 0.3 }
}
```

The [installer and detector](../../scripts/megadetector.py) verify the SHA-256
digests of the ONNX bundle and weights. The detector runs locally on CPU.
SAM 2 uses the configured Torch device. The detector is **MegaDetector V6
Apache RT-DETR Compact**, Microsoft AI for Good Lab (AI4G),
[model zoo](https://github.com/microsoft/MegaDetector/blob/main/docs/model_zoo.md),
[original weights](https://doi.org/10.5281/zenodo.15398270),
[SPARROW ONNX bundle](https://zenodo.org/records/24790698).
Keep the bundle's attribution and license with any redistributed weights.

Only the animal class supplies prompts to SAM 2. A proposal covering at least
90% of the frame is dropped before segmentation. Each accepted mask is an
independent observation. [Geometry tests](../../tests/unit/python/test_mask_geometry.py)
cover filtering, camera registration and repeat sightings. With no registered
depth, look for `no-depth` in the private `megadetector-sam2.json` session file.
Running this job leaves the room masks intact, even with no animal detections.

With depth, [both GLBs](../../tests/unit/server/scan_tags.test.ts) carry
`scanTags.wildlife` beside any room results. Each marker is a review candidate
with `temporalScope: "sighting"`. Detector proposals use pixel XYWH, while
`bboxPx` is the inclusive mask extent. Sightings never vote for permanent
point ownership. Counting markers can count one animal repeatedly. The
[agent export](../../tests/unit/server/agent_mcp_model_export.test.ts) keeps
the sighting flag and strips private evidence.

For the optional [queue test](../../tests/unit/server/grounded_sam2.test.ts),
use the four `data/data_example/images/val` images from
[Pytorch-Wildlife-Assets](https://zenodo.org/records/15376499) (`demo_data_det.zip`).
Copy them in filename order as `kf-00000.jpg` through `kf-00003.jpg` and set
`MEGADETECTOR_TEST_FRAMES` to that directory. Install both setups above. Run
`node --test tests/unit/server/grounded_sam2.test.ts`. The fixture has no depth.
The wildlife crop filter skips BioCLIP if either side of the mask bounds
is under 64 pixels. This is a conservative heuristic. On the four small
squirrel crops the initial top-three lists missed squirrel on all four.
The test checks suppression on the same examples, not general species accuracy.

## Audit of the data path

| Stage | What to check | Evidence |
| --- | --- | --- |
| Capture and retry | A replacement image used to keep an earlier pose. Replace the whole log entry and bind paired image and depth bytes by SHA-256. Preserve the frame count. | [Queue test](../../tests/unit/server/wp-s-keyframe_queue.test.ts) |
| Capture to GLB and sidecar | Preserve label and fact sources, review, placement, rotation, box basis, normalized XYXY, timestamps, observation count and up to 16 recent observations. The server validates sidecar fields independently. | [GLB test](../../tests/unit/node/glb_provenance.test.ts), [sidecar test](../../tests/unit/server/sidecar_detections.test.ts) |
| Image to 3D | Lift registered phone depth or reproject sensor depth with the sensor and colour cameras. Reject mixed tracking epochs, unsuitable scale modes, bad poses, changed inputs, sparse and discontinuous depth. A plain RGB mask stays in the session. | [Geometry tests](../../tests/unit/python/test_mask_geometry.py), [worker](../../scripts/mask_geometry.py) |
| Association | A mask needs at least 24 samples and 50% sampling-adjusted depth coverage. Initial groups require a matching label, at least three shared 5 cm cells and 35% overlap of the smaller set with the group's first view. The 2nd and 98th percentiles bound visible surfaces. | [Geometry tests](../../tests/unit/python/test_mask_geometry.py) |
| Adjacent objects | Flag a mask that spans two distinct same-label instances in another view for review. By default, reconcile two groups only if each has one possible partner, they share no image file, and two distinct photos from positions at least 5 cm apart each directly support every member. | [Geometry tests](../../tests/unit/python/test_mask_geometry.py), [worker](../../scripts/mask_geometry.py) |
| Splat boxes | A box and a measured surface more than 1 mm apart cannot link. A near miss within 1 cm still blocks a competing link. Only strong multi-view evidence can dismiss a more distant conflict in the same voxel. Shared point cells remain unassigned. | [Parallel panel and export tests](../../tests/unit/server/splat_mask_match.test.ts) |
| Other producers | Accept existing panoptic placements. Solved positions require the declared transform back to scan space. Accept splat-detect boxes only on a current trained splat in the capture frame. Skip solver, mixed, unknown and SplatKit exports on this path. | [Frame tests](../../tests/unit/server/scan_tags.test.ts), [join](../../server/scan_tags.ts) |
| Merge and edits | Join close observations to a unique matching label or original AI label within 8 cm. Replay edits on the export copy. Drop hidden and deleted nodes, preserve original positions on moves, and remove affected point assignments. | [World export tests](../../tests/unit/server/world_export.test.ts) |
| Distribution | A viewer-authorized scan download and a regenerated Place file include evidence. Agent models rebuild their own allowlist. They keep transforms, labels, available units, candidate status and distinct supporting view counts. They omit the tag overlay geometry, raw evidence and session IDs. Photo and value switches remain independent. | [Route tests](../../tests/unit/server/scan_tags.test.ts), [agent tests](../../tests/unit/server/agent_mcp_model_export.test.ts) |

## Optional matching across voxel boundaries

Set `SCAN_MASK_SURFACE_ASSOCIATION=1` on the Scan server and restart it to
enable the additional checks for new static mask jobs. Unset it and restart
to restore the default. The [mask worker](../../scripts/grounded_sam2_worker.py),
[local fusion](../../scripts/fuse_masks.py) and [indoor sampling](../../scripts/indoor_sampling.py)
all use [the same association code](../../scripts/mask_geometry.py).
[Geometry tests](../../tests/unit/python/test_mask_geometry.py) cover these rules.

- Start in filename and mask-index order. A second grid shifted by 1 cm
  can flag a mask covering two neighbors for review. It adds no votes.
- For repeated tracks of the same label, require two photos at least 5 cm
  apart that each support every member directly. Reject repeated image
  digests and groups sharing a photo. When ordinary cell overlap falls short,
  require at least three cells on each surface with samples within 1 cm of
  the other. Credit shared cells and samples within 2.5 cm toward 35% coverage
  of either view. Keep the original cells and vote counts for downstream use.
- More than two repeated tracks can join together only with that same pair
  of witnesses across the whole set. Otherwise keep only mutually unique
  pairs. Two single sightings need 75% coverage within 1 cm in both directions.
- An image-edge crop gets a separate reprojection check when its label has
  just one established track (at least three photos) and no photo contains
  two instances. The broader mask must have at least twice the area and
  match projected depths within 2.5 cm, with contact on the retained
  surface. Two clipped views need the same broader witness. One crop needs
  two broader witnesses. Cameras must be at least 5 cm apart and photo
  digests must be unique. Already attached crops cannot supply evidence.
  Moving animals keep their separate single-frame path.
- The [seed tests](../../tests/unit/server/mask_identity.test.ts) verify
  that a new earlier photo or a changed mask index can preserve the same
  scan's exported ID and mesh reference. The earlier result must belong to
  the same scan, session and engine. Its first supporting photo, depth,
  camera record, label, bounds and mask must survive in a unique match.
  Splits, merges and changed evidence cannot transfer a seed. The new
  result supplies every observation and measurement. Cross-visit identities
  still require Place correspondence.

The optional `trace` callback on `lift` receives local seed, comparison,
split, witness, edge and result events. Treat filenames and labels as private.
The [synthetic replay](../../tests/unit/python/test_virtual_mask_geometry.py)
compares both settings with identical inputs. With the option enabled,
it requires one group for each of 16 labels with exact poses and with
recorded noise, retaining every accepted mask exactly once. These are
fixture limits only.

## Check geometry without model downloads

Run `python -IB tests/unit/python/test_virtual_mask_geometry.py` with NumPy,
SciPy, Pillow, Node and the installed project dependencies. The [kitchen
replay](../../tests/unit/python/test_virtual_mask_geometry.py) generates 16 views,
uses the renderer's visible masks and depth, then repeats with recorded pose
noise. It processes disjoint label batches independently and sums the resulting
group counts. Each of the 16 fixture objects has a unique label. Excess groups
measure fragmentation. This test supplies the labels, so it cannot score
recognition. The [two-chair test](../../tests/unit/python/test_mask_geometry.py)
exercises same-label separation across all 24 orders of four photos.

## Reading the GLB

The [exporter](../../server/world_export.ts) uses ordinary glTF 2.0 `extras`.
A single scan uses its own frame. A Place applies each scan's transform once.
A Place coordinate describes the export layout. It can be an unverified
placement. Check the scan's calibration before comparing distances.

* The scan root has `scanId`, `scaleKind`, `tagCount`, selected `capture` context
  and `scanTags`. The latter holds warnings, model revisions, rejection counts
  and the camera-to-scan poses and pinhole intrinsics available for accepted
  masks. Scan axes are Y-up, with cameras looking along local −Z. Never
  interpret arbitrary or unknown scan units as measured metres.
* Object nodes have `objectId`, `targetId`, `scanPosition`, `placePosition` in
  a Place, and `thingId` when correspondence exists. Capture IDs survive
  composition. A derived ID keys the same evidence across the two downloads.
  A different crop, rerun or new visit can change it. A candidate is not
  automatically a new inventory item.
* `observations3D` gives source, placement basis, position and confidence.
  For RGB-D it holds each supporting file, instance index, source digests,
  inclusive pixel bounds, area, detector score, optional predicted IoU, depth
  coverage and samples, median depth and any biological suggestions.
  `visibleSizeM` is a partial visible extent. Overlay meshes carry
  `role: "tag-overlay"` and `collision: false`. Exclude them explicitly
  when importing into physics tools. Generic loaders may ignore extras.
* On eligible point-cloud primitives, `_SCAN_TAG` is a scalar unsigned
  16-bit index into the **enclosing scan's** `pointTags.objectIds`.
  Zero means unassigned. The [optimizer regression](../../tests/unit/server/pipeline_scan_tags.test.ts)
  checks the integer IDs, dictionary and evidence in the full export and
  downsampled previews. Rebuild older optimized files from the original GLB
  if their tag accessor has been normalized.
  Only an unambiguous cell supported from two or more
  frames receives an ID. The [implementation](../../server/scan_tags.ts)
  skips shared meshes, Gaussian splats, existing attributes and primitives
  above two million points. Mesh vertices and Gaussians have no inferred
  per-element ownership. These are conservative associations, with no
  guarantee of correct instance boundaries.
* The scan and Place outputs remain sensitive. A raw input can contain
  crops, a walk path or descriptions. The capture context allowlist omits
  direct scene address/GPS fields. Only the separate agent response uses
  the [agent privacy rules](../../tests/unit/server/agent_mcp_model_export.test.ts).

## Real scan test

Use the [original TUM Freiburg 1 Desk archive](https://webshare.cvg.cit.tum.de/g/rgbd/dataset/freiburg1/rgbd_dataset_freiburg1_desk.tgz)
and a fresh output path. [Dataset and attribution](grounded-sam2.md#real-capture-test-on-14-december-2026).
The [preparer](../../scripts/eval-grounded-sam2.py) checks the checksum,
uses the nearest recorded ground truth poses and registered depth, converts
depth to millimetres and samples the cloud every fourth pixel on each axis.
It saves the reference timestamps in `timing.json` for the
[held-out RGB-D replay](visual-positioning.md#reproduce-the-cpu-check).
It uses the Freiburg 1 pinhole calibration without lens distortion correction.
The [test](../../tests/unit/server/scan_tags.test.ts) uploads the cloud, seven
RGB-D pairs and poses, queues the worker, downloads both GLBs and checks
identity and point references after decoding.

```sh
export SCAN_TAG_TEST_DIR="$HOME/desk-tag-test"
.runtime/grounded-sam2/bin/python scripts/eval-grounded-sam2.py ~/Downloads/rgbd_dataset_freiburg1_desk.tgz "$SCAN_TAG_TEST_DIR" --prepare-tags
mkdir -p "$SCAN_TAG_TEST_DIR/results"
SCAN_TAG_RESULTS="$SCAN_TAG_TEST_DIR/results" node --test tests/unit/server/scan_tags.test.ts
.runtime/grounded-sam2/bin/python tests/unit/python/test_mask_geometry.py
```

Local results on 14 December 2026 follow. The RF-DETR row is a worker run
on the same seven frames. Its classes and score threshold differ. The counts
measure data flow and coverage. They do not measure precision or recall.

| Model | Masks | Placed sightings | Candidate groups | Groups with multiple views |
| --- | ---: | ---: | ---: | ---: |
| Grounded SAM 2, threshold 0.30 | 61 | 36 | 26 | 8 |
| RF-DETR Seg Nano, all classes, threshold 0.40 | 52 | 35 | 20 | 10 |

Grounded SAM 2 left 22 sightings out for sparse depth and three for
near-full-frame masks. Both downloads retained the same 26 IDs and 17,291
assigned points out of 102,840. Only seven groups owned points. The desk
accounted for 15,316 by itself. One two-view mouse candidate owned none.
Duplicates remain possible, including multiple keyboard candidates. The recorded poses isolate the export path from pose
estimation errors. A private phone or headset capture still needs its own
accuracy evaluation.

## Building geometry

For a current metric, scan-frame, Y-up floor plan use **Download IFC4** or
`GET /scans/<filename>.glb/floor-plan.ifc` with a signed-in session.
The [route test](../../tests/unit/server/floor_plan_scene.test.ts) checks
wall, space, door and window entities, openings, quantities and refusal of
unitless plans. An IFC still being made when its scan is deleted is not sent:
that request is answered `404` (same test). The [converter](../../scripts/floor_plan_ifc.py) assumes
100 mm thick walls with unjoined ends and 40 mm panels. Verify every opening,
height and quantity on site. This is a review model. It has no native Revit
authoring, MEP inference or survey accuracy certification.

## What to test next

* [visloc-rs map localization](https://github.com/rsasaki0109/visloc-rs/blob/main/docs/basalt_map_localization.md)
  suggests matching a return visit against saved landmarks and recording the
  inlier count for each accepted frame. First compare the [COLMAP-compatible photo reconstruction](https://github.com/rsasaki0109/visloc-rs/blob/main/docs/photos_to_splat.md)
  against known poses. Track registration fraction, held-out reprojection
  error, scale drift and the displacement of unchanged tags. Keep alternate
  poses separate until the metric transform is verified. Stereo-inertial
  localization needs suitable synchronized, calibrated inputs.
* [S-Agent 2.0's perception API](https://github.com/Ropedia/S-Agent-2.0/blob/main/agent/configs/profile/prompt/perception_api.md)
  suggests querying named instances with numeric values, units, an observer
  and supporting evidence. Keep observations separate from reviewed identities.
  A useful next test asks which objects moved between two verified visits.
* [SpatialRT's examples](https://github.com/xkqin/SpatialRT/blob/main/examples/README.md)
  suggest baking a static scene for repeated simulation queries. Build it
  from reviewed structural geometry, represent movable objects separately
  and test for duplicate geometry before adding dynamic bodies. Missing depth
  means unknown space. A point cloud with tag boxes cannot certify clearance.

These three projects are research references here. None is a runtime dependency.

### Point labels in viewer previews

The optimizer quantizes standard geometric and color attributes only. Categorical custom attributes keep their source type and accessor metadata. A point-cloud preview uses the same draw-order representatives for position and each point attribute. A smaller preview still discards points. Keep the original for membership comparisons. Regenerate old previews from the original if a previous optimizer changed their integer tags. [Regression tests](../../tests/unit/server/pipeline_scan_tags.test.ts).
