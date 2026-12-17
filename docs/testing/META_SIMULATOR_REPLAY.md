# Replay a captured Meta XR Simulator room

Use a local room directory with the OpenXR stage measurements and calibrated simulator images. A desktop passthrough probe supplies these inputs. No headset, service account or Android app is involved in replay.

* `bounds/scene.csv` contains one semantic label, a semicolon and 13 comma-separated numbers per anchor. These are position XYZ, orientation quaternion XYZW, plane or box local minimum XYZ, size XYZ in metres. All transforms are right handed, Y up, camera forward along −Z.
* `bounds/floor.csv` and `bounds/ceiling.csv` hold the original local UV contours, one coordinate pair per line. Without a contour the extent is marked as such. An exact repeated closing prefix is trimmed. Concave contours stay concave.
* `transforms.json` references JPEGs in `frames/`. Optional `transforms-right.json` references `right/`. Both contain camera-to-world OpenGL matrices, w, h, fl_x, fl_y, cx and cy per frame or at top level. If present, per-image SHA-256 hashes must match. Keep both original manifests, pose samples and images alongside the export.

From the checkout with dependencies installed, run the following with separate input and output directories.

```sh
node scripts/export-simulator-room.mjs "$CAPTURE" "$OUTPUT" "LivingRoom"
node --test tests/unit/node/simulator_gltf.test.ts tests/unit/server/{quest_room,floor_plan_scene}.test.ts
```

Open `room.glb` alone, or keep `room.gltf`, `room.bin` and `room.jpg` together. The default scene carries a node for each supplied anchor, including position-only observations. Calibrated camera extras preserve the asymmetric projection that standard glTF perspective cameras cannot express. Surface projection uses approximate visibility against the supplied proxies. Occlusions, texture seams and uncovered regions are expected. Category colour fills missing observations. Furniture bounds describe proxies. Identifiers are deterministic local keys derived from the capture, not persistent device identifiers.

To inspect in Scan, start a **separate** local server with empty scan, world and session directories, `LISTEN_HOST=127.0.0.1`, `INFERENCE_MODE=mock` and authentication disabled. Use its port explicitly. This step creates a Place, uploads the images and model and runs floor-plan and correspondence jobs. The labels are from the runtime. The mock detector does not generate these records. Capture times in the replay session are file modification times. Refer to the original manifests for OpenXR timestamps.

```sh
node scripts/import-simulator-room.mjs "$CAPTURE" "$OUTPUT" 19371
```

Open the URL in `editor.json`. Repeating the command with that file present checks the existing entry. Compare `verification.json`, `scene-graph.json`, `inventory.json` and `plan.json` to the source geometry. Single-scan observations do not establish cross-visit identity. Agreement tests coordinate conversion, not device accuracy.

If a matching neural capture has been trained, pair its learned point export with the measured scene.

```sh
node scripts/combine-simulator-field.mjs "$OUTPUT" "$FIELD"
```

The field directory must contain `field.pt`, `metrics.json` (source path and hash per image, held-out PSNR), `geometry.json` (point count) and a `field-points.glb` with vertex colours and stage metadata. Keep the neural checkpoint for rendering. In `combined.glb`, select the second scene for the estimated density points. Many viewers initially display only the first scene. Do not take measurements from the neural point cloud.
