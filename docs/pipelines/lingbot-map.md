# LingBot-Map server processing

This document walks through the end-to-end integration between Companion-Scan
sessions and [LingBot-Map](https://github.com/Robbyant/lingbot-map) — a
feed-forward Geometric Context Transformer that produces a dense 3D
reconstruction from a stream of RGB keyframes.

The integration adds a new `lingbot-map-reconstruct` world-job type that
spawns a Python worker over a session's keyframe directory and lands three
sibling artifacts plus a quantised `.lingbot.glb` sidecar that the Companion
Scan Editor can load alongside the original SLAM scan.

## Architecture

```
Mobile app   ──upload .glb──►  API server   ──fork──►  scripts/lingbot_map_worker.py
   │                              │                          │
   └──stream keyframes──►  scans/sessions/<id>/         loads torch + LingBot-Map
                                  │                    runs streaming inference
                                  ▼                          │
                          world-job pipeline                 ▼
                                  │           writes lingbot-map.point-cloud.ply
                                  │                  lingbot-map.poses.json
                                  │                  lingbot-map.manifest.json
                                  ▼
                          PLY → GLB sidecar
                          (lingbot_map_glb.ts)
                                  │
                                  ▼
                       <scan>.lingbot.glb in SCANS_DIR
                                  │
                                  ▼
                          editor overlay
                          (src/viewer/lingbot-map.ts)
```

## Files added by this integration

| File | Purpose |
|------|---------|
| `scripts/lingbot_map_worker.py` | Python entrypoint that runs LingBot-Map inference and writes the three sibling artifacts. |
| `server/lingbot-map/lingbot_map.ts` | Server-side driver that spawns the Python worker, parses the result manifest, and emits the GLB sidecar. |
| `server/lingbot-map/lingbot_map_glb.ts` | PLY → quantised GLB POINTS primitive (via gltf-transform). |
| `lingbot_map_ply.ts` | Runtime-agnostic binary-LE PLY parser shared by server + browser. |
| `src/viewer/lingbot-map.ts` | Three.js loader that pulls the PLY + poses and overlays them under the selected scan. |
| `scripts/fetch-lingbot-test-video.mjs` | Downloads the CC-BY reference clip. |
| `scripts/make-lingbot-fixture.mjs` | Extracts keyframes via ffmpeg and synthesises the artifact triple. |
| `tests/mock-lingbot-map.spec.ts` | Playwright integration test + screenshot capture. |
| `lingbot_map.test.ts` | Server unit tests (`tests/unit/server/`) for the spawn driver. |
| `lingbot_map_glb.test.ts` | Node `node:test` for the PLY → GLB pipeline. |

## Environment variables

| Var | Default | Used by |
|-----|---------|---------|
| `LINGBOT_MAP_PYTHON` | `python3` on PATH | Server, picks the python that has lingbot-map + torch installed. A bare name is looked up on PATH; an interpreter that is not there makes the job complete as **skipped**, with this variable in the hint and a `skipped` manifest in the session, the same as a missing torch or checkpoint (it used to fail the job). Resolved through the table `GET /capabilities` reports. The `floor-plan` job, queued after every successful reconstruction, runs `scripts/floor_plan_worker.py` with this interpreter and needs only its numpy ([splat-toolbox.md](splat-toolbox.md#floor-plan--walls-and-area-from-a-lingbot-map-cloud-cpu)). |
| `LINGBOT_MAP_MODEL_PATH` | (unset) | Path to the LingBot-Map checkpoint. If unset the worker emits a `skipped` manifest with a remediation hint. |
| `LINGBOT_MAP_SCRIPT` | `./scripts/lingbot_map_worker.py` | Override the worker location (useful for read-only deployments). Copy `scripts/_torch_device.py` and `scripts/_exit_with_parent.py` beside it: without the first the job is skipped, and without the second the worker says on stderr that it will not stop if the server is killed (`tests/unit/python/test_exit_with_parent.py`). |
| `LINGBOT_MAP_DEVICE` | `auto` | Torch backend to request (`auto`/`cpu`/`cuda`/`mps`/`xpu`). fp16 autocast runs on `cuda` only (NVIDIA and ROCm). MPS, XPU and CPU run fp32: XPU stays fp32 until fp16 is measured on Intel hardware (`_xpu_result` in `scripts/_torch_device.py`). Per-vendor setup is in [GPU_BACKENDS.md](../operations/GPU_BACKENDS.md). `auto` is a request, not an answer — `scripts/_torch_device.py` silently downgrades an unreachable backend to CPU, so read `params.resolvedDevice` and `params.deviceVendor` back out of the manifest to find out what actually ran. |

## Setup (one time, on the inference box)

Verified 2026-08-29 on the RTX 4080 Laptop box. Three things have to line up —
an interpreter with torch, the `lingbot_map` package, and the checkpoint — and
`scripts/lingbot_map_worker.py` gates on them **in that order**, so "checkpoint
missing" is not the first thing a half-installed box reports. Work down the list.

### 1. An interpreter that has torch

`LINGBOT_MAP_PYTHON` defaults to the bare name `python3`
(`server/lingbot-map/lingbot_map.ts`), which on this box resolves to
`/usr/bin/python3` — Python 3.14.4, no torch. That is the interpreter
`server/capabilities.ts` reports, and the reason its `lingbot-map-reconstruct`
row warns about a torchless python.

**Python 3.14 is not the blocker.** torch 2.13.0 publishes `cp314` and `cp314t`
manylinux wheels (checked against the PyPI JSON API). The blocker is that
`/usr/bin/python3` is the system interpreter, which nothing should install into.
Use a venv and point the env var at it:

```bash
uv venv --python 3.12 ~/.venvs/lingbot-map
VIRTUAL_ENV=~/.venvs/lingbot-map uv pip install torch==2.13.0 torchvision==0.28.0
```

`torchvision` is **not** in lingbot-map's `pyproject.toml`, but
`lingbot_map/utils/load_fn.py` imports it — install the package without it and
`load_and_preprocess_images`, one of the three symbols the worker imports, fails
with `No module named 'torchvision'`.

Both installs finished in under two seconds here: uv hardlinks out of a cache
that already held torch 2.13.0 from `~/.venvs/panoptic`, so `du -sh` reports
4.9 GB for the venv while the incremental disk cost is near zero. Budget ~5 GB
of download on a cold cache.

Measured result: `torch 2.13.0+cu130`, `torch.cuda.is_available() == True`,
`NVIDIA GeForce RTX 4080 Laptop GPU`.

### 2. The lingbot-map package

```bash
git clone https://github.com/Robbyant/lingbot-map ~/lingbot-map
VIRTUAL_ENV=~/.venvs/lingbot-map uv pip install -e ~/lingbot-map
```

The clone is 444 MB — 18 MB of that is the paper PDF and 203 MB is `example/`,
neither of which the worker touches.

### 3. The checkpoint

`huggingface.co/robbyant/lingbot-map` is public and ungated: no login, no
licence click-through, no `HF_TOKEN`. It publishes three reconstruction
checkpoints and one sky-segmentation ONNX. There is **no smaller variant** of the
reconstruction weights — all three are ~4.3 GiB, and `skyseg_batch.onnx` is a sky
mask used only by upstream's `demo.py`, never by this worker.

| File | Size | sha256 (HF LFS oid) | Use |
|------|------|---------------------|-----|
| `lingbot-map.pt` | 4,632,303,465 B (4.31 GiB) | `ee665103348e07e6b826d529b8e61de8f413d5432a4f2e84970d6c8fd2e1cd72` | Balanced — upstream's paper/benchmark default. Start here. |
| `lingbot-map-long.pt` | 4,632,303,465 B (4.31 GiB) | `832bc82cbae0bc9bbe946ef5ee1f7226abd8c0e183ccf8beddbb3d133576f409` | Long sequences / large scenes |
| `lingbot-map-stage1.pt` | 4,762,944,015 B (4.44 GiB) | `d95c8d8ac35cff8ed43033045940c6420173297ec6b4e5baa4a415164b2bf246` | Stage-1 weights, loadable into VGGT for bidirectional inference |
| `skyseg_batch.onnx` | 175,997,119 B (168 MiB) | `b09c0f6cf79e1caa2591b946b659487bd7c8208caddd3f80680cbb169617e378` | Not used by this pipeline |

```bash
huggingface-cli download robbyant/lingbot-map lingbot-map.pt \
  --revision 832df2c9083d335a0b0eb02859a35ae577ad37ed --local-dir ~/models/lingbot-map
```

The revision is the repo's main branch on 2026-12-21, where every file in the
table above has the sha256 given there, so the download stays that file even if
upstream publishes a new `lingbot-map.pt` under the same name. Direct URL, at the same
commit, if you would rather not use the CLI:
`https://huggingface.co/robbyant/lingbot-map/resolve/832df2c9083d335a0b0eb02859a35ae577ad37ed/lingbot-map.pt`

### 4. Point the server at both

```bash
export LINGBOT_MAP_PYTHON=~/.venvs/lingbot-map/bin/python
export LINGBOT_MAP_MODEL_PATH=~/models/lingbot-map/lingbot-map.pt
```

`LINGBOT_MAP_MODEL_PATH` names a **file**, not a directory — `capabilities.ts`
probes it as `kind: 'file'` and the worker checks it with `os.path.exists`.

## What the worker asks of the model

`scripts/lingbot_map_worker.py` builds upstream's `GCTStream` (from
`gct_stream_window`, or `gct_stream` with `LINGBOT_MAP_MODE=streaming`), loads
the checkpoint as upstream's `demo.py` does, and calls it once over the sampled
frames. `tests/unit/python/test_lingbot_manifest_worker.py` pins the rules below
on a made-up room and a stand-in model with upstream's interface.

**The points come from the depth.** Each pixel's depth is carried through the
lens and the camera the model solved for that frame, which is what upstream's own
viewer does. The worker used to switch on the model's two point heads and write
the world points they return, and a head the checkpoint has no weights for answers
with noise. `lingbot-map.pt` has none: its index lists 2,961 weights, for the
`aggregator`, the `camera_head` and the `depth_head` (read on 2026-12-11), and the
`config.json` published with it has both point heads off. Only
`lingbot-map-stage1.pt` has a `point_head`. The first real run on record, 2,436,672
points in a 3.7 cm cube, was such a cloud.

**A part without weights is an error.** The weights load with `strict=False`, as
upstream's do, so a few that are missing or unexpected are only counted (`weights`
in the manifest). When the checkpoint has nothing at all for a part of the model,
the run stops with that part's name and leaves the last run's files alone. So does
an answer without a depth, or with cameras that are not numbers.

**A checkpoint is data, not a program.** A PyTorch checkpoint is a pickle, which
can run code as it is read. The worker reads it with `weights_only=True`, so a file
that holds anything but tensors stops the job. The three published checkpoints hold
nothing else (read on 2026-12-12).

**The model is built as it was published**: 3D positions on (`enable_3d_rope`,
which the class has off and upstream's `config.json` and `demo.py` have on) and
four camera passes (`LINGBOT_MAP_CAMERA_ITERS`). The bounded window and the two
scale frames are for a 12 GB card (`LINGBOT_MAP_KV_WINDOW`,
`LINGBOT_MAP_SCALE_FRAMES`); upstream uses 64 and 8. The manifest's
`params.modelOptions` lists what a run was built with. One thing is changed: upstream
keeps the 3D positions in 64-bit floating point, which an Apple GPU does not have, so
the worker halves them. On the CPU the result is the same file, byte for byte.

**Unsure pixels are left out.** The model rates its depth from 1 up, and only
pixels above 1.5 become points: upstream's viewer draws the same ones
(`--confidence-threshold`, `params.confidenceThreshold`; `unsurePoints` counts the
rest). Every point has the colour of its pixel.

**The lens is written for the photos.** A frame's `intrinsicsMatrix` is in the
pixels of the picture the model saw (`imageSize` in the pose file). The file's
`camera` is the middle guess over the photos of the commonest size, in their own
pixels, and `otherCameras` has one for each other size, such as photos taken with the
phone turned. `colmap.poses.json` has the same fields. `splat-train` uses them for a
picture that has no lens on record, which is every photo and video upload; without one
that picture is taken to have a 55 degree vertical field of view
(`tests/unit/server/solved_pose_sources.test.ts`).

## Measured with the real model

Run on 2026-12-12 with `lingbot-map.pt` on an Apple M2 Max (96 GiB, torch 2.13.0,
fp32), on photos of a rendered room of 5 x 4 x 2.6 m whose true cameras, lens and
surfaces are known. The result has its own size and origin, so it was laid over the
room by its cameras first. Times are from a Mac busy with other work.

| Photos | Cameras off (rms) | Lens | Cloud to the true surfaces (median) |
|--------|-------------------|------|--------------------------------------|
| 60, one round, 16 used | 12 cm on a 6.4 m path | +5% | 6 cm |
| the same, phone held upright | 13 cm | +5% | 9 cm |
| the same, every third photo upright | 19 cm | +14% sideways, +2% upright | 13 cm |
| 120, 2.4 rounds, 16 used | 11 cm on a 13 m path | +2% | 3 cm |

The same photos and the same model gave a 3 cm speck before the points were taken
from the depth, and cameras 38 cm off and turned by 77 degrees (median) before the
server read them as camera-to-world. Calling the model another way did not help on 16
photos: one camera pass instead of four, or all photos in one block, gave the same
result, and upstream's `inference_streaming` and `inference_windowed` gave a worse one.

What the server makes of a run was checked on the 120-photo walk too. Uploaded without
AR poses, it became a cloud, a layer in the editor and a LAS file, and the floor plan was
skipped with the reason. With AR poses, 1 cm of noise in them, the floor plan measured
20.7 m² for the true 20 and a ceiling of 2.60 m for 2.60. Its outer walls are within 8 cm
of the true ones, and it also drew five lines that are furniture or a wall drawn twice. In
a training set built on the model's cameras, the cloud drawn into each photo lands on pixels
of its own colour: 3.7 of 255 off (median), against 40 with the cameras read the old way.

Where COLMAP can solve a walk, its cameras are far closer. On the walk with every third photo
upright, `splat-train` found LingBot's 16 photos too few and asked COLMAP, as it should: COLMAP
placed 43 of the 60 photos, 0.5 cm off (rms), with the lens within 0.1%.

Not tested: a real capture, an NVIDIA or AMD GPU since the worker changed, and a splat
trained on the result.

## Triggering a reconstruction from the editor

These [Chromium screenshots](../../tests/mock-lingbot-map.spec.ts) use synthetic points and poses.

1. Open the Companion Scan Editor (`/editor?project=<id>`).
2. Select a scan that has streamed keyframes.
3. In the right drawer, expand **Advanced → Advanced queue** to choose an individual job.

![Advanced queue before choosing a job](lingbot-map/screenshots/viewer-job-dropdown.png)

4. Select **LingBot-Map reconstruct**, then choose **Queue Job**.

![Job dropdown with LingBot-Map selected](lingbot-map/screenshots/viewer-job-dropdown-selected.png)

5. Watch the job pane — the local coordinator transitions
   `queued → processing → completed`. When `status === 'ok'`, the job
   surfaces two artifacts in its detail row:
   - `lingbot-map-reconstruction` (manifest + PLY + poses)
   - `lingbot-map-glb` (the optimised `.lingbot.glb` sidecar)

6. After the job completes, **Show** offers the 3D model. The **LingBot-Map** section, under **Advanced** on the
   scan's page, has the point and pose counts, the switches for the points and the
   camera's path and the downloads.

![LingBot-Map controls before any points are loaded](lingbot-map/screenshots/viewer-lingbot-panel.png)

![Synthetic point cloud with both point and camera path layers on](lingbot-map/screenshots/viewer-lingbot-panel-loaded.png)

## Triggering a reconstruction from curl

```bash
curl -X POST http://localhost:8000/worlds/default/jobs \
  -H 'Content-Type: application/json' \
  -d '{"type":"lingbot-map-reconstruct","scanId":"<scanId>"}'
```

The server enqueues the job and returns immediately. Subscribe to
`/events` (WebSocket) to receive `world-job-update` frames as the worker
progresses.

## Artifact layout

After a successful run the session directory contains:

```
scans/sessions/<sessionId>/
├── kf-00000.jpg            …
├── keyframes.jsonl         ←  input keyframe metadata (provenance)
├── lingbot-map.point-cloud.ply
├── lingbot-map.poses.json
└── lingbot-map.manifest.json
```

And alongside the source scan:

```
scans/
├── <scan>.glb              ←  original SLAM scan from the mobile app
├── <scan>.opt.glb          ←  optimize-scan output (existing pipeline)
├── <scan>.lod1.glb         ←  optimize-scan LOD (existing pipeline)
└── <scan>.lingbot.glb      ←  LingBot-Map POINTS primitive (this integration)
```

The `.lingbot.glb` carries the reconstruction's point count + session id in
the asset.extras `lingbotMap` block, so a re-loaded scene can re-attach
provenance without re-fetching the manifest.

## LAS download

`GET /scans/<scan>.glb/point-cloud.las?source=lingbot-map|live` answers with a
LAS 1.2 file of one of the scan's stored clouds (`lingbot-map` when no source is
named). It is made on request by `server/point_cloud_las.ts`, with no library,
and nothing is stored. It is under `/scans`, so the session guard covers it as it
covers the scan itself, and the answer is not cached
(`tests/unit/server/point_cloud_las_server.test.ts`). At most two such files
and the server's other built downloads (the floor plan's IFC and review, the
tagged GLB and GeoJSON) are made at once. One more is answered `503` with
`Retry-After: 5` and can be asked for again then (same test). A file still being
made when its scan is deleted is not sent: that request is answered `404`
(same test). Camera frames whose deletion was asked for are not read, before or
while the file is made: it is made as it will be once they are gone, so the
LingBot-Map cloud kept with them is answered `404` (same test). In the editor,
the **LingBot-Map** section (the scan's page, **Advanced**) offers **Download LAS** once a reconstruction has loaded
and **Download live-scan LAS** for a scan whose upload recorded points
(`tests/unit/server/point_cloud_las_links.test.ts`,
`tests/mock-point-cloud-las.spec.ts`).

**The files are estimates, not a survey.** Each one says so, and says what its
numbers are, in a variable length record (user id `companion-scan`, record 1,
described `estimated, not surveyed`) holding a `PointCloudLasProvenance` as JSON
(`src/world/manifests.ts`): the scan id, `scaleKind`, `units`, `metric`, the
frame and axes, where the colour came from, and the point count. The header names
the system identifier (`LingBot-Map estimate` or `AR tracking estimate`) and the
generating software (`Companion Scan LAS export`). Read the record: LAS has no
unit field, and the files carry no coordinate reference system.

| `source` | Points | Colour |
|----------|--------|--------|
| `lingbot-map` | The session's `lingbot-map.point-cloud.ply`. A cloud the run judged degenerate is a 409, as on the PLY route. | The photographs', where the PLY has it. |
| `live` | The cloud the phone accumulated while scanning: the `point-cloud` node of the scan's GLB, through its transform. A GLB built from a COLMAP solve has none (404). | The scanner's blue-to-red ramp by height, not camera colour. |

**Units and axes** (`tests/unit/server/point_cloud_las.test.ts`):

- A LingBot-Map cloud is fitted to the capture's AR poses first, with the floor
  plan's own fit and unit rule (`fitCloudToSession`, `floorPlanScaleKind`).
- `units` is `m` (and `metric` is true) only when the runtime that measured the
  capture is metric by contract: a calibration's `scaleKind`, or, for an
  uncalibrated scan, the weakest of its keyframes' stamps. `m-estimated`
  (8th Wall absolute scale) and `session` are recorded as not metric.
- A cloud in the AR session frame is turned from Y up to the Z up LAS readers
  expect: `X = x`, `Y = -z`, `Z = y`. These are the floor plan DXF's X and Y.
  The origin is where AR tracking started; nothing is moved into the Place's
  frame or geo-referenced.
- A LingBot-Map cloud that cannot be fitted (no AR poses, as in a photo or video
  ingest) is written as stored: `units: "cloud"`, `metric: false`, no axis known
  to be up, and `alignmentSkippedReason` saying why.

**A live cloud may not be one frame.** The scanner keeps the points of every
stretch of tracking in one cloud, and after an interruption the runtime may have
moved its origin. A `live` file repeats the sidecar's `frameShifts` and
`mixedEpochs`, each only when recorded. It adds a `frameNote` warning that the
points may not share one frame when the sidecar says they are mixed, or records an
interruption without saying whether they are
(`tests/unit/server/point_cloud_las.test.ts`). `units` and `metric` describe the
unit only, not whether the parts of the cloud agree.

The stored step is a thousandth of one coordinate unit (1 mm only when the file
is in metres). It is finer for a cloud under one unit across, and coarser when the
integers would not otherwise fit in 32 bits (`tests/unit/server/las.test.ts`). It
is the file's resolution, not the cloud's accuracy. Points with a coordinate that
is not finite are left out and counted in `droppedPoints`.

**Limits.** A `live` request is a 422 when the GLB's cloud declares more than
1,000,000 points, four times the scanner's own cap, or its accessors declare more
than 32,000,000 numbers in all (`tests/unit/server/point_cloud_las.test.ts`).
A file is built whole, in memory, on the server's event loop
(`server/point_cloud_las.ts`): other requests wait while it is built, which grows
with the point count, and downloads made at once add up in memory.

## Which frames it reconstructs

The model holds every frame it reconstructs in GPU memory at once, so the job
caps them: `LINGBOT_MAP_MAX_FRAMES`, 16 by default (16 frames took about 17 s on
a 12 GB RTX 4080 and 24 ran out of memory, measured when the worker still built
the two point heads, so there may be room for more now). The worker spreads the cap evenly
over the whole walk, first and last frame included, by the same rule as
`sampleEvenly` (`src/shared/sample-even.ts`). It used to keep the first 16, so a
two-minute video was reconstructed from its first seconds. The manifest lists the
frames it used in `sampledFrames`, beside `frameCount` and `totalCapturedFrames`
(`tests/unit/python/test_lingbot_manifest_worker.py`).

On a machine with the memory for it, 32 is better. The 120-photo walk of the rendered
room ([above](#measured-with-the-real-model)), on the M2 Max:

| Photos used | Cameras off (rms) | Share of the surfaces the walk saw with a point within 10 cm | Model's time | GPU memory |
|-------------|-------------------|--------------------------------------------------------------|--------------|------------|
| the first 16 | 11 cm on a 2.3 m path | 10% | 32 s | 18 GB |
| 16, spread | 11 cm on a 13 m path | 82% | 26 s | 18 GB |
| 24, spread | 10 cm | 79% | 42 s | 23 GB |
| 32, spread | 6 cm | 98% | 68 s | 29 GB |
| 48, spread | 6 cm | 99% | not recorded | not recorded |

Upright photos are taller in the model's picture and took more: 25 GB for 16 at the
peak, against 20 GB sideways.

So the pose file poses only those frames. `splat-train` does not train on so
small a share without saying so: see "Camera poses are a prerequisite" in
[`splat-train.md`](splat-train.md).

## Skipping / error contract

The Python worker is intentionally graceful: every run writes
`lingbot-map.manifest.json`, even when it skipped or errored. The job-pane
artifact carries the explanation:

| `status` | When | UI shows |
|----------|------|----------|
| `ok` | Inference produced a point cloud | Point + pose counts + sidecar GLB link |
| `skipped` | torch / lingbot_map not importable, model checkpoint missing, or no keyframes | The `skippedReason` and a `remediation` hint |
| `error` | Inference crashed, the checkpoint has no weights for a part of the model, or the answer has no depth | Exception class + message + tail of traceback |

### A run that dies before it writes

The worker writes its manifest at the end of a run and nowhere else, so a worker that is killed (the host's
out-of-memory killer, exit 137) or that faults in native code (exit 139) leaves no manifest of its own, and the one in the
session is the last run's. The driver notes the file's identity before it starts the worker (inode, size, modification and
change time) and reads the manifest for a result only when that has changed. When it has not, the run is an error, with
the exit code, what a 137 or 139 usually means, and the worker's last line of output, and the driver writes an `error`
manifest over the earlier one (`reason: "no-manifest"`, as a timeout writes `reason: "timeout"`) so the file never says
`ok` for a run that did not finish. The earlier run's cloud stays on disk, and a degenerate verdict from it is carried into
the new manifest, so that cloud stays refused. No floor plan is queued. A worker that wrote its manifest and then crashed on
the way out (CUDA teardown can) has a result: the exit code alone does not decide it.
`tests/unit/server/lingbot_crash_manifest.test.ts` runs these cases with shell stand-ins.

## Tests

Three layers of test coverage:

```bash
# Server unit tests — spawn surface + validation gates, and a run that dies before it writes
node --test tests/unit/server/lingbot_map.test.ts tests/unit/server/lingbot_crash_manifest.test.ts

# Node unit tests — PLY parser + GLB builder
npm run test:lingbot:glb

# Isolated Chromium run in a fresh checkout. Uses synthetic frames by default.
export SCAN_SCREENSHOT_DIR="$(mktemp -d)"
COUNT=1 TEST_BOX_PROJECTS=chromium-mock \
  npm run test:box -- tests/mock-lingbot-map.spec.ts --workers=1

# Optional video-based session with your own local servers.
npm run test:lingbot:fetch-video     # one-off
npm run test:lingbot:make-fixture    # one-off
API_URL=http://localhost:8000 VITE_URL=http://localhost:5173 \
  npx playwright test --project=chromium-mock mock-lingbot-map
```

The [test runner](../../scripts/test-box.mjs) prefers an existing
`scans/sessions/sess-fixture-lingbot` manifest when available. Use a checkout without
that session to repeat the synthetic examples above. The screenshot directory contains
`lingbot-map/screenshots/`.

## Test video provenance

`scripts/fetch-lingbot-test-video.mjs` downloads
**Big Buck Bunny** (© 2008 Blender Foundation), licensed under
[Creative Commons Attribution 3.0](https://creativecommons.org/licenses/by/3.0/).
Primary source: `download.blender.org`; fallback:
[Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Big_Buck_Bunny_4K.webm).
The clip is not redistributed by this repository; it is fetched on demand
when a contributor opts into the integration test.

For more physically meaningful reconstructions, set `SOURCE_URL` to any CC0
indoor walkthrough (a LingBot-Map example scene works well) before running
the fetch script.

## Limitations

- The Python worker has not yet been wired into the optimisation pipeline.
  When the source scan's `.opt.glb` is rebuilt, the `.lingbot.glb` sidecar
  remains valid but is not merged into the optimised file.
- `cameraToWorld` matrices in `lingbot-map.poses.json` are camera-to-world in
  OpenCV camera axes, as the model returns them (`colmap.poses.json` uses the
  same key for a world-to-camera; `server/splat/splat_train_dataset.ts` reads
  each its own way). They are in the LingBot-Map
  output frame, not Companion-Scan's ENU/Y-up world frame. The viewer renders
  them under the selected scan's transform — gizmo edits move both together,
  but cross-scan alignment comes from moving the scan: the gizmo, an Alignment
  check's Apply, or Match to neighbour's Accept match (`align-scan` queues those
  checks for every unplaced scan of a Place).
- Quantising the GLB at 14 bits/position is fine for indoor scans but starts
  to clip detail past ~30 m walkthroughs. Override via a future
  `quantize: 16` option on the GLB build call if needed.
