# Exchange cameras and inspect predicted depth

Use a trusted, static local working copy with Python 3.11+, NumPy, SciPy and Pillow. The [exchange command](../../scripts/colmap_interchange.py) creates a new sibling directory for each operation. It leaves the source intact. The [interchange tests](../../tests/unit/python/test_colmap_interchange.py) cover camera rotation, equal-size lenses, seed colors, path rejection and malformed files.

## Move a calibrated capture into a reconstruction tool

```sh
python3 scripts/colmap_interchange.py export ./session ./exchange
```

The result has an `images` directory and a [COLMAP text model](https://colmap.github.io/format.html) in `sparse/0`. Choose this root in a trainer that accepts registered cameras without tracks. Use an undistorted, upright capture. There are two input options.

* A solved Scan session with `colmap.poses.json` and the matching `kf-00000.jpg` style photos. The solved lens takes precedence. Multiple cameras require an explicit valid camera index on every frame, even when image dimensions match.
* A single WebXR tracking run and epoch with calibrated per-frame lenses, metric poses, a `keyframes.jsonl` manifest and JPEGs. Export converts right/up/back poses to world-to-camera right/down/forward matrices. Lens centres stay in pixel-edge coordinates.

Check the original camera model first. A solved sidecar can omit distortion parameters even for a SIMPLE_RADIAL solve. For those images, use COLMAP image undistortion and the corresponding corrected intrinsics before export. JPEGs can carry original EXIF metadata, including location. Keep the exchange local or review the metadata before sharing it.

The exchange contains registered poses, optional RGB seeds carried over from an import and **no feature tracks**. It does not manufacture observations, use an unrelated point cloud as seeds or infer undistortion. The text model is unsuitable for restarting bundle adjustment that expects original keypoints and tracks.

## Bring an external solve back

```sh
python3 scripts/colmap_interchange.py import ./exchange ./review
python3 scripts/colmap_interchange.py export ./review ./round-trip
```

Provide the same folder layout. For binary input use the installed COLMAP converter first. Copy or hard-link the matching photos under `converted/images` in a fresh working directory.

```sh
mkdir -p converted/sparse/0
colmap model_converter --input_path external/sparse/0 --output_path converted/sparse/0 --output_type TXT
cp -R external/images converted/images
python3 scripts/colmap_interchange.py import converted ./review-binary
```

* The importer accepts up to 2,048 upright, undistorted PINHOLE images with single-component filenames and up to one million seed points. Each photo must match its camera and fit within 16 MiB and 16 megapixels. PNG inputs are converted to JPEG. JPEG bytes are preserved. Use a separate directory for each model.
* `interchange.json` records the source IDs and names, new names and transcoding. The resulting directory is a standalone pose dataset. `colmap.poses.json` uses Scan's historical `cameraToWorld` field for an OpenCV **world-to-camera** 3 × 4 matrix. [Training](../../server/splat/splat_train_dataset.ts) and [walk review](../../src/viewer/walk-model.ts) read the lens assigned to each frame.
* With seeds, `colmap.point-cloud.ply` contains positions and RGB. `interchange.seeds.txt` preserves the seed IDs for export. Original tracks and fit errors are discarded. The importer writes no tracking history, device depth or trusted measurements. Keep the original model for downstream processing that needs tracks, masks, calibration history or confidence.
* Scale is unverified even after exchange. Validate against known distances before interpreting a unit as a metre. A new dataset is never posted to a server or attached to an existing scan by this command.

## Test feed-forward depth

This [offline pilot](../../scripts/feedforward_depth.py) uses the [small indoor metric Depth Anything V2 checkpoint](https://huggingface.co/depth-anything/Depth-Anything-V2-Metric-Indoor-Small-hf) at revision `8078d68a9c75a972131914f6afd0c1723be0da7f`. Install PyTorch, Transformers and safetensors in the inference environment and cache the checkpoint and processor before running. Loading is local only. Choose CPU, MPS or CUDA explicitly with lower-case names. The evaluator also needs OpenCV.

```sh
python3 scripts/feedforward_depth.py ./fixture/session ./predictions --device cpu
python3 tests/support/score-feedforward-depth.py ./fixture ./predictions ./scores
```

The predictor accepts at most 120 selected frames. Use `--step` and `--offset` to subsample longer walks. It stores source and prediction hashes, inference times and float32 camera-Z grids with zero for invalid predictions. Keep these files separate from device depth. The [tests](../../tests/unit/python/test_feedforward_depth.py) use an injected predictor and need no weights.

The evaluator expects the twelve images of a [four-sweep fixture](../../tests/support/score-webxr-sweeps.py) centred at 72, 216, 360 and 504 with side steps of 12, plus the corresponding simulator reference grids. It freezes predicted points before opening reference geometry. Each view uses the same known pose. It neither estimates camera poses nor trains splats.

* **Raw** samples one point on each fourth row and fourth column.
* **Two neighbors** requires camera-Z agreement within 25 mm in both adjacent predictions. This can still accept shared model errors.
* **Stereo scaled** fits a single multiplicative factor per centre image using median stereo-to-predicted depth ratios from at least 128 supported odd-row samples. Only even rows are scored. Both share the source photos. Missing support skips that view.

The evaluator emits colored point GLBs for nonempty variants and an audit in `score.json`. It counts visible 2 cm reference cells with a same-ray estimate within 25 mm and separately counts errors above 10 cm. Geometry from this pilot is for inspection only. Even a favorable median can hide large depth errors. Compare error rates and coverage together before testing any fusion with measured surfaces.
