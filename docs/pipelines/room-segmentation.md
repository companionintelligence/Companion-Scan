# Review furniture in a local room model

Use the [video room pipeline](video-room.md) to install the Python dependencies and build a `room.glb` from a folder of sequential frames. Keep the original frames in their original order. Work in a private folder outside the repository.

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
