# Review a reconstruction against photos

In the Scan editor, open **Photos**, select a keyframe and choose **Check reconstruction**. Use a signed-in account that owns the scan and can edit the place. The scan needs a textured or vertex-coloured mesh. A tag box, an uncoloured plane, a splat by itself or a sparse point cloud supplies too little appearance evidence.

The private review uses the selected image and up to two nearby keyframes from the same scan, tracking epoch and pose source. A missing pose can borrow a nearby seed. The orientation is always relative to that seed's tracking frame. Without a usable seed or enough independently matched details, no correction is inferred. When a neighbour is unreadable the editor can still review the selected photo. The frame selector lists only the views actually reviewed.

- **Split** wipes between the source on the left and the aligned render on the right. Outer black wedges fall outside the common camera field. They are excluded from scoring.
- **Rotation only** means the camera direction was recovered. Its new position is unknown. **Position and rotation** uses the rendered depth of a device-tracked scan. Its accuracy depends on the scan's scale. Estimated HDRI meshes do not supply depth for this solve.
- Export just the cameras or keep proposals to export a draft. The JSON contains the scan and frame identifiers, input digest, calibration, relative solve, camera-to-scan pose when available and chosen actions. No photos are included. The report page itself does contain photos and should stay private.
- For missing coverage, change the outline size, choose a repair action and add a note. Check for occlusions from both sides before filling a hole. For a surface difference, inspect the outline, finish and lighting. Dismiss, restore or reset proposals before exporting.
- On a matched tag with a verified local offset, adjust the pixel shift and keep the proposal. The editor can stage a move only after confirmation. It preserves the current optical depth, limits the shift to a quarter of the image and one scan metre, and uses the usual move controls. Check the result in 3D, then save or cancel. A shift cannot tell how far to move toward the camera. No tag move is available on a borrowed seed.

A proposed repair never fills missing geometry, rewrites tracking, or changes Memory or Compass. Existing edits still use the normal save and export flow.

## Server

The runtime container includes CPU OpenCV and NumPy. For a source installation, activate a Python environment and run the following from Scan.

```sh
python -m pip install -r scripts/photo_review/requirements.txt
export SCAN_PHOTO_REVIEW_PYTHON="$(command -v python)"
npm run test:photo-review
```

The editor posts to `/worlds/:slug/scans/:scanId/photo-review`. The owner-only endpoint validates access again before returning. One worker is allowed. Input is at most 20 MiB, with one to four views of at most 320,000 pixels each, dimensions 80–720 and at most 128 projected targets per view. The worker accepts bounded raw RGBA and optional little-endian uint16 optical depth in millimetres. It uses standard input and output, times out after 35 seconds and does not write the review to disk. Requests bypass the offline queue.

The projection uses the recorded pinhole or camera FOV, with the standard Scan fallback if focal lengths are unavailable. This assumes undistorted frames and matching crops. The worker fits mutual SIFT matches, reserves spatially distinct correspondences for validation and rejects weak or spatially concentrated solutions. It rotates rays for a pan. When the available depths support a metric solution, it projects the points with a z-buffer. Areas without projected depth in this latter case are excluded from comparison to avoid treating disocclusion as damage.

Camera matrices in `camera` map render coordinates to photo coordinates, with X right, Y down, Z forward. The `recovered` camera uses Scan axes, Y up, view down negative Z, quaternion XYZW. Position is null for a rotation-only match. Its lens is [fx, fy, cx, cy] in the exported resolution with integer pixel centres. A draft box is [left, top, right, bottom] in fractions of the photo. Offsets are fractions of width and height, positive right and down.

The comparison compensates for exposure, checks differences at two scales, and excludes padding. It ranks up to three issues by affected image area and error magnitude. Repeated evidence for a stable target increases its rank. The score is a priority, not a confidence probability. Untagged regions have no cross-view identity and can show the same edge in different photos.

## Reproduce the 15-environment comparison

Run the [recognition replay](../../scripts/recognition/README.md) first. Use its output directory, the original perspective frames and an output directory outside the repository. Install Playwright Chromium and the Python dependencies above.

```sh
umask 077
# If the perspective JPEGs are not already present, regenerate them from the packaged panoramas.
python scripts/recognition/views.py "$FRAMES"
node scripts/recognition/check-photos.mjs "$REPLAY" "$FRAMES" "$REPORTS"
python scripts/photo_review/audit_mesh.py "$REPLAY/exports" "$REPORTS/mesh.json" --photos "$REPORTS/summary.json"
```

Each scene loads the actual tagged GLB and renders three views in the same browser renderer as the editor. The starting headings are deliberately wrong by +8°, −6° and +5°. The worker receives no correct heading. The check requires all 45 recovered orientations to be within one degree and the exported tag counts to match the Compass receipts. The independent CPU check rasterizes actual GLB triangles from the known camera at 640×480 and 960×720. It verifies the highest ranked coverage region per environment and reports nearby vertex IDs. Running it without `--photos` measures the largest connected hole in the central view only, which answers a different question.

To test a replay GLB through the editor, set `SCAN_PHOTO_FIXTURE` to `$REPLAY/exports/empty_play_room_4k/scan.glb` and `SCAN_PHOTO_SOURCE` to `$FRAMES/empty_play_room_4k/1.jpg` before running the two photo editor specs. That test uses a mocked place and routes the actual browser payload to the Python worker. The server suite covers the signed-in HTTP route separately.

All panorama views share one optical centre and source image. They can establish rotational consistency and visible gaps, but cannot validate translation, hidden surfaces, real-world distances or relocalization in a building. Use a separate moving capture with measured camera positions for those checks.

## Automatic repair for simulated panoramas

Open **Scan → Simulation** and select a panorama. **Surface repair** starts on. Turn it off to see and export the original surface. Turn it on again to restore the repaired preview and downloads. The GLB and JSON always use the same selection. Reopening an environment starts a new preview with repair enabled. This control applies to estimated panorama meshes only. Device scans, Quest and PICO room geometry, photo-review proposals and previously saved scans are unchanged.

At a depth discontinuity the source grid deliberately has missing triangles. Scan extends the foreground and background independently toward an image edge. Distinct local contrast can move the split within the middle half of a grid interval. Otherwise it uses the midpoint. A three-way junction keeps independent depths. No added face spans a depth difference greater than 12 cm or 6% of its nearest radius. The repair skips poles, ambiguous slopes and unsupported areas. Small holes can remain. Translation can reveal different occlusions behind thin objects. Use a second measured view to establish their shape.

Tag raycasts use the original surface only. The repair appends geometry to the original position, texture-coordinate and index buffers. The GLB scene extras and JSON sidecar include `simulation.surfaceRepair` with original and added counts, method, limits and placement source. The original download omits that field. The `originalSurface` helper restores the source arrays from an unmodified repaired grid and its metadata. Reordering or optimizing the buffers in another tool can invalidate that operation. Keep the original download when editing elsewhere.

### Compare a repair and its undo

Use a saved original replay with its matching photo review and mesh audit. Set `BEFORE` to its replay directory and `AUDIT` to the JSON from `audit_mesh.py --photos`. Use the same reviewed detector output for both runs. Set `AFTER` and `SCAN_REPAIR_UNDO_DIR` to new private output directories outside the checkout. Use the [recognition replay environment](../../scripts/recognition/README.md) with Memory and Compass source paths configured.

```sh
umask 077
export SCAN_REPAIR_UNDO_DIR="${AFTER}-original"
bash scripts/recognition/replay.sh "$DETECTIONS" "$AFTER" --min-boxes 55 --min-placed 55 --max-tags 140
node scripts/recognition/check-photos.mjs "$AFTER" "$FRAMES" "$AFTER/photos"
node scripts/recognition/check-repair-handoff.mjs "$BEFORE" "$AFTER"
python scripts/photo_review/compare_repairs.py "$BEFORE/exports" "$AFTER/exports" "$AUDIT" "$AFTER/fixed.json"
python scripts/photo_review/compare_repairs.py "$BEFORE/exports" "$SCAN_REPAIR_UNDO_DIR" "$AUDIT" "$AFTER/undo.json" --restored
```

With the undo directory set, the browser exports both versions in every panorama and checks that redo returns the same GLB bytes and equivalent JSON. The handoff check follows each source object through Memory's per-import ID mapping to Compass. It requires identical source IDs, labels, GLB positions, marker positions and matches for all 55 references within 25 cm.

The independent mesh check verifies source file hashes, triangle bounds and original buffer prefixes. It holds the first review's cameras and regions fixed, even when a later review ranks different issues. It requires fewer missing pixels in each of the three original regions at both resolutions and no newly uncovered pixels in the 45 tested views. Pixel counts include overlapping views and measure visible coverage only.
