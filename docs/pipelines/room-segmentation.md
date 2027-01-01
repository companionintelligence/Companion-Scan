# Review furniture in a local room model

Use the [video room pipeline](video-room.md) to install the Python dependencies and build a `room.glb` from a folder of sequential frames. Keep the original frames in their original order. Work in a private folder outside the repository.

## Suggest furniture automatically

Run this optional command from the repository root on **one visit at a time**. Choose a new output folder.

```sh
python scripts/segment-room.py /path/room.glb /path/new-suggestions \
  --frames /path/frames --auto
```

Keep the resulting `room.glb` and `segments.json` together and private. Inspect each group from several angles. A chair label could describe just a patch of its back, and similar labels in two visits do not establish that an item moved. Automatic groups stay locked, including any remaining geometry from the same source parts. To correct a group or propose a portable item as movable, draw outlines below and run `--seeds` on the **original** GLB.

The [automatic segmentation tests](../../scripts/video_room/test_auto_segment.py) exercise the pinned [NanoDet model](../../meta/app/src/main/assets/NANODET-LICENSE.txt) offline and use procedural scenes to check the grouping rules. The tool samples up to 16 frames, registers each camera against the model, and uses GrabCut to refine local detections for chairs, sofas, tables, bowls, microwaves, ovens, sinks and refrigerators. It compares visible pixels to the model texture and matches instances through shared triangles. Each accepted triangle needs agreement from two viewing angles and no conflicting vote. It adds no unseen surfaces or metric dimensions.

Check `reviewRequired`, `diagnostics.registeredViews`, `detectedBoxes` and `labeledTriangles`. A box count includes repeated sightings. If too few cameras register, try sharper frames with more overlap. If detections lack agreement, move sideways while keeping the object in view, or outline it yourself. There is no output folder when no group qualifies.

## Draw the visible surfaces

1. Open [room-masks.html](../../scripts/room-masks.html) directly from disk in a recent browser with Web Crypto. The file picker is disabled on hosted copies.
2. Choose **Open frames** and select all JPEG or PNG frames from the same folder at once. Choose a label, tap at least three corners of the visible surface, then choose **Finish outline**. Draw separate polygons around obstructions.
3. Select another photo with a different camera position and trace the same item. Use **New item** for each distinct object, even when two share a label. Use up to 32 items and 16 distinct views overall.
4. Tap a finished polygon and choose **Delete outline** to redraw it. **Undo** removes the last point or reverses a completed edit. **Propose as movable** is available only for portable objects.
5. Choose **Export outlines** before closing the window. The JSON includes labels, image fingerprints, frame numbers and normalized outlines. Keep it private alongside the photos.

The [offline browser tests](../../tests/mock-room-masks.spec.ts) check selection, correction, export without filenames or photos, and the hosted copy restriction.

## Group triangles

Run this command from the repository root with a new output folder and the complete frame folder selected above.

```sh
python scripts/segment-room.py /path/room.glb /path/new-output \
  --frames /path/frames --seeds /path/outlines.json
```

Keep the new `room.glb` and `segments.json` together. Compare the model's SHA-256 with `modelSha256` before applying labels by node ID. The sidecar records supporting views, triangle counts, source IDs and whether each group can move. Built-ins and groups containing fixed surfaces stay locked. The model has no verified metric scale.

The tool uses your labels. It matches image features to the textured model, estimates each camera pose and checks which triangles are visible. A triangle needs agreement from two different viewing angles and no conflicting label. The [synthetic tests](../../scripts/video_room/test_segment.py) check the voting rules, original geometry, texture, camera, fixed surfaces, file fingerprints and overwrite protection.

Check `diagnostics.registeredViews`, `unconfirmedItems` and `unassignedTriangles`. If few views match, try sharper frames with more overlap and some sideways camera movement. A confirmed group may contain only a small patch of an item. Inspect it from several angles before moving it. Hidden surfaces and missing geometry require better capture.
