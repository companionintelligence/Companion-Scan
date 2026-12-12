# Splat toolbox

The **Splat Toolbox** is the set of tools that turn a Companion-Scan capture
session into a viewable, trainable, and queryable 3D Gaussian-splat scene. Each
tool is a thin Node driver over a proven external engine, wired into the
Companion Scan Spatial Editor as a job type (or exposed as a script). This document is the
inventory: what each tool is, when you reach for it, and how to drive it from
the **editor UI**, from a **scanner/session**, and from **curl**.

All the trained/derived artifacts land next to the scan in `SCANS_DIR` as
sidecars (`<base>.splat.ply`, `<base>.splat-train.manifest.json`,
`<base>.interactions.json`, `<base>.splat-detect.manifest.json`,
`<base>.splat-align.manifest.json`, the floor plan's `<base>.floor-plan.*`),
and are served back through the
`/scans/:filename` routes the Spatial Editor already understands. Pose-solving
outputs are the exception — they belong to the *session*, not the scan, and
stay in `scans/sessions/<id>/`.

> **A splat is only as measured as the poses it was trained on.** Trained on the
> phone's poses (a live scan), it stands where its scan does, in the capture's
> unit, which is metres only if the AR runtime measured in metres. Trained on
> solved poses (photos, video), it has no unit: monocular SfM recovers geometry
> only up to an unknown scale factor, and the **Align** stage sizes and places it,
> for a calibrated scan (`tests/unit/server/splat_placement.test.ts`).

---

## Tools at a glance

| Tool | Engine | Job type / entry point | Produces |
|------|--------|------------------------|----------|
| **View** | SparkJS (`@sparkjsdev/spark`) | viewer splat layer | in-browser 3DGS render |
| **Solve poses** | [COLMAP](https://colmap.github.io/) (CPU) | `colmap-poses` world job (auto-chained *before* train) | `colmap.poses.json` + `colmap.point-cloud.ply` (+ manifest) |
| **Train** | [Brush](https://github.com/ArthurBrussee/brush) (wgpu) | `splat-train` world job | `<base>.splat.ply` (+ manifest) |
| **Finish** | [@playcanvas/splat-transform](https://github.com/playcanvas/splat-transform) | `splat-finish` world job (auto-chained after train) | `<base>.sog` + `<base>.compressed.ply` (+ manifest) |
| **Align** | Umeyama 7-DoF similarity fit (pure TS) | `splat-align` world job (**queued explicitly**) | `<base>.splat-align.manifest.json` — the metric scale |
| **Detect** | [splat_analyzer](#detect--splat_analyzer) + OWLv2 | `splat-detect` world job | `<base>.interactions.json` (+ manifest) |
| **Floor plan** | [`scripts/floor_plan_worker.py`](#floor-plan--walls-and-area-from-a-lingbot-map-cloud-cpu) (numpy, CPU) | `floor-plan` world job (auto-chained after `lingbot-map-reconstruct`) | `<base>.floor-plan.json` + `.svg` + `.dxf` (+ manifest), fitted to the capture's AR poses: metres when they were |
| **Ingest video** | ffmpeg (+ adaptive fps + blur gate) | `scripts/ingest-video.mjs` / `POST /ingest-video` | keyframe session (pose-less) |
| **Ingest photos** | sharp/jimp (+ EXIF ordering + blur gate) | `scripts/ingest-photos.mjs` / `POST /ingest-photos` | keyframe session(s) (pose-less) |

### GPU placement (the multi-GPU AMD host, 2× RX 7900 XTX)

Placement differs by engine, and **the HIP device numbering is inverted vs
`rocm-smi`** — do not trust the index you read off `rocm-smi` for the pin:

| Engine | Pin env | Value on this box |
|--------|---------|-------------------|
| Brush (train / compress) | `CUBECL_WGPU_DEFAULT_DEVICE` | wgpu adapter index |
| splat_analyzer torch/HIP (detect) | `HIP_VISIBLE_DEVICES` | `1` on this host. Unset is no pin (the default since wave 14): set it here |

Unpinned Ollama has OOM'd torch jobs; keep the pins explicit when running detect
alongside a warm model.

---

## View — SparkJS

**What:** renders a trained `<base>.splat.ply` in the Spatial Editor as a
**Trained Splat** layer under the owning scan, using SparkJS's `SplatMesh`.

**When:** any time a scan has a `splat-train` manifest with `status: ok`.

**How**
- **Editor:** open the scan; the splat layer auto-discovers the manifest and
  loads the served `.ply` (`src/viewer/splat-layer.ts` → `splat-viewer.ts`).
- **curl:** `curl $BASE/scans/<base>.splat-train.manifest.json` to confirm a
  splat exists, then `GET /scans/<base>.splat.ply` for the geometry.

See `splat-train.md` for the full viewer wiring.

---

## Solve poses — COLMAP

**What:** CPU structure-from-motion. Feature-extract → exhaustive match → a
two-pass mapper, writing `colmap.poses.json` and a sparse seed cloud into the
session dir, files of the same shape as LingBot-Map's, so `buildBrushDataset`
reads either provider through one path (ADR 0001). The emitted model is
gravity-aligned to world +Y up, because SfM carries no gravity reference.
The frame list (`GET /worlds/:slug/frames/:scanId`) takes an upload's cameras
from the same file, so its photos show in the editor once it is solved.

**When:** the session has no per-frame poses — every `photo-ingest` and
video-ingest session. `splat-train` runs it automatically in that case, so
normally you never queue it by hand.

**How**
- **Auto:** any `splat-train` on a pose-less session (`SPLAT_TRAIN_AUTO_POSES=0`
  to opt out and have the "no camera poses" failure surfaced instead).
- **curl:** `-d '{"type":"colmap-poses","scanId":"scan-<id>"}'`

**Env:** `COLMAP_BIN` (default `colmap` on PATH), `COLMAP_FEATURE_TYPE`,
`COLMAP_MATCHER_TYPE`, `COLMAP_MAX_IMAGE_SIZE`. A missing binary → a `skipped`
manifest with a remediation. Full detail, including the two-layout gotcha and
the rotation-only-capture diagnosis, in
**[colmap-poses.md](colmap-poses.md)**.

---

## Train — Brush

**What:** converts a scan's keyframe session into a Nerfstudio dataset and spawns
the Brush CLI to train an INRIA-format 3DGS `.ply`, landed as a scan sidecar.

**When:** a scan has a finalized session with keyframes. Poses are no longer a
precondition you have to satisfy yourself: a live AR session carries
per-keyframe poses, and for a pose-less one `splat-train` auto-chains
`colmap-poses` (CPU) before giving up. `splat_train_dataset.ts` looks for
`colmap.poses.json` first and `lingbot-map.poses.json` second — COLMAP leads
because it is the solver that can actually have run on an arbitrary host, and
when both exist it is the model with a measured reprojection error behind it.

**How**
- **Editor:** Splat Toolbox → **Train splat** on the selected scan (enqueues a
  `splat-train` world job).
- **Session:** an ingest session's poses are solved first — by the auto-chained
  `colmap-poses` job, or by `lingbot-map-reconstruct` where that GPU worker is
  installed; then `splat-train` consumes either via `splat_train_dataset.ts`.
- **curl:**
  ```sh
  curl -X POST $BASE/worlds/default/jobs \
    -H 'authorization: Bearer <editor-token>' \
    -H 'content-type: application/json' \
    -d '{"type":"splat-train","scanId":"scan-<id>"}'
  ```

**Env:** `BRUSH_BIN` (then `brush-cli` on PATH, then `~/brush/target/release/brush-cli`). Missing
binary → a `skipped` manifest with a remediation hint, never a crash. Full
env/params table in `splat-train.md`.

**Building Brush bites twice** — `rustc` must be **1.95 or newer**
(burn/cubecl/rerun refuse to compile below it), and the build flag is
`cargo build --release -p brush-cli`, **not** `--bin brush-cli`. The workspace's
`default-members` scopes `--bin` to a different package, and the resulting
error is actively misleading: it says there is no bin target named `brush-cli`
while listing `brush-cli` as an available bin. Full setup in
[splat-train.md](splat-train.md#setup-one-time-on-the-inference-box).

Invariants preserved by the dataset converter: Nerfstudio `camera_model` is
**PERSPECTIVE**, and poses are emitted as OpenGL camera-to-world with **no extra
axis flip** (a solver's poses are converted to that first: LingBot's
`cameraToWorld` is a camera-to-world in OpenCV axes, COLMAP's a world-to-camera
under the same key).

---

## Detect — splat_analyzer

**What:** runs open-vocabulary 3D object detection over a splat. The driver
(`server/splat/splat_detect.ts`) spawns `splat_analyzer/run_local.py`, which renders the
splat, runs **OWLv2** open-vocab detection on the renders, lifts the 2D boxes
into 3D, and writes `interactions.json`. The driver copies that next to the scan
and writes a `splat-detect` manifest.

**When:** a scan has a trained `<base>.splat.ply` (preferred), **or** a session
point cloud (`lingbot-map.point-cloud.ply`) that the driver first converts to a
3DGS-attribute PLY via `pointcloud_to_gs.py`. So you can detect even before a
full Brush train has run. The manifest's `input` says which it was: the boxes are
in that one's frame, so the editor places boxes found on a splat where it places
the splat (`tests/unit/server/splat_detect.test.ts`,
`tests/unit/server/splat_placement.test.ts`).

**Tuning:** camera coverage (`SPLAT_DETECT_QUALITY` low/medium/high) and the
clustering knobs (`SPLAT_DETECT_MIN_VOTES` / `_SCORE_THRESHOLD` / `_MIN_PEAK_SCORE`,
or per-job payload `quality`/`minVotes`/`scoreThreshold`/`minPeakScore`) decide
detection quality far more than the pipeline does. They ship **uncalibrated** —
run `npm run tune:detect -- <room>.splat.ply` against a real trained room splat to
pick values, then set the env. See **[SPLAT_DETECT_ROADMAP.md](SPLAT_DETECT_ROADMAP.md)**
for the calibration runbook and the plan to surface detections in the AR scanner.

**How**
- **Editor:** Splat Toolbox → **Detect objects**; optional prompt override.
- **curl:**
  ```sh
  curl -X POST $BASE/worlds/default/jobs \
    -H 'authorization: Bearer <editor-token>' \
    -H 'content-type: application/json' \
    -d '{"type":"splat-detect","scanId":"scan-<id>","payload":{"prompt":"sofa, chair, table, tv"}}'
  ```

**Prompt:** optional per-job; defaults to env `SPLAT_DETECT_PROMPT`
(`sofa, chair, table, tv, lamp, plant, bed, desk, shelf, door, window`).

**Env:** `SPLAT_DETECT_PYTHON` (default `~/.venvs/splat-analyzer/bin/python`),
`SPLAT_DETECT_DIR` (default `~/splat_analyzer`), `HIP_VISIBLE_DEVICES` (default
unset: no pin, so torch takes its first device; it used to default to `1`, the second GPU of
one host), `POINT_SPLAT_SIZE` (default `6`), `SPLAT_DETECT_QUALITY` (default `medium`, 90
views; `low` is 24). A missing python/dir → a `skipped`
manifest; an analyzer crash or a run with no `interactions.json` → an `error`
manifest carrying a stderr tail.

---

## Ingest video — ffmpeg

**What:** "walk the house shooting normal video, upload it, get a 3D map." Splits
an ordinary phone video into scaled JPEG keyframes and lays them down as a
capture session the rest of the pipeline understands. The records carry **no
pose** — poses come later from `lingbot-map-reconstruct`.

What runs automatically:

- **Adaptive fps** — with no explicit `--fps`, the sample rate adapts to the
  clip length (`ffprobe` duration): `max(2, ceil(40 / seconds))`, capped at 10.
  Short clips still yield ≥40 frames of parallax; long walkthroughs keep the
  economical 2fps. An explicit `--fps` (or the route's `fps` field) wins over that.
- **The whole clip** — the frames are capped at `--max-frames` (300). A clip with
  more than that at the rate above is sampled more slowly, so the frames span all
  of it: a ten-minute walkthrough at 0.5 fps. `session.json` and the route's reply
  say how long the clip is (`durationSeconds`), how much of it was sampled
  (`coveredSeconds`) and whether any was left out (`truncated`: a clip that holds
  less than it declares, or one of unknown length that runs past the cap).
- **Blur gate** — each extracted frame's sharpness (variance of the 3x3
  Laplacian on downscaled grayscale, `scripts/ingest-quality.mjs`) is measured
  and frames under `--min-sharpness` (default 60, env `INGEST_MIN_SHARPNESS`,
  0 disables) are dropped. Survivors are re-indexed so `kf-NNNNN.jpg` stays
  contiguous; the count lands in `session.json` as `droppedBlurry`. If the gate
  would drop *every* frame, it keeps them all instead. Live-captured keyframes
  do not pass through ingest; `splat-train` has an opt-in filter for them
  (`SPLAT_TRAIN_MIN_SHARPNESS`, [`splat-train.md`](splat-train.md)).

**When:** you have a video instead of a live AR scan, or you want a
non-interactive capture path.

**How**
- **Scanner:** the scanner's **Upload video** control posts to `/ingest-video`.
- **Script (box-side):**
  ```sh
  node scripts/ingest-video.mjs <video.mp4> --scans-dir <isolated-dir>
  ```
  Last stdout line is JSON `{ sessionId, frameCount, sessionDir, droppedBlurry, fps, durationSeconds, coveredSeconds, truncated }`.
- **curl:**
  ```sh
  curl -X POST $BASE/ingest-video \
    -F video=@floor1.mp4 -F name='Downstairs'
  # → 202 { sessionId, scanId, jobId, frameCount, durationSeconds, coveredSeconds, truncated }
  ```
  The route registers a `scan-<sessionId>` in the `default` world and
  auto-enqueues a `lingbot-map-reconstruct` job. Uploads over
  `INGEST_MAX_VIDEO_BYTES` (default 1.5 GB) get a `413`.

---

## Ingest photos — sharp/jimp

**What:** "shot a burst of stills around the room / found a folder of house
photos." Orders a photo set by capture time (EXIF `DateTimeOriginal`, file
mtime fallback — noted as `timesFrom` in `session.json`), drops blurry shots
with the same blur gate as the video arm, scales to the same long-edge cap,
and lays the survivors down as a pose-less keyframe session
(`source: 'photo-ingest'`). The CLI additionally **clusters by capture-time
gap** (default: a gap > 2h starts a new session — archive folders often hold
several visits); the server route always ingests one upload as one session.

**How**
- **Script (box-side, clustering on):**
  ```sh
  node scripts/ingest-photos.mjs <photos-dir> --scans-dir <isolated-dir> \
    [--cluster-gap-hours 2] [--min-sharpness 60]
  ```
  Last stdout line is JSON `{ sessionId, frameCount, sessionDir, droppedBlurry,
  timesFrom, sessions: [...] }`.
- **curl:**
  ```sh
  curl -X POST $BASE/ingest-photos \
    -F name='Kitchen stills' \
    -F files=@img_0001.jpg -F files=@img_0002.jpg -F files=@img_0003.jpg
  # → 202 { sessionId, scanId, jobId, frameCount, droppedBlurry }
  ```
  The route registers a `scan-<sessionId>` in the `default` world and
  auto-enqueues a `lingbot-map-reconstruct` job, exactly like `/ingest-video`.
  Uploads over `INGEST_MAX_PHOTOS_BYTES` (default `1500000000`: the 1000-photo count cap at 1.5 MB a photo) get a `413`.

---

## Finish — splat-transform (SOG + compressed PLY)

**What:** the post-processing Stage 4. `server/splat/splat_finish.ts` spawns the
[@playcanvas/splat-transform](https://github.com/playcanvas/splat-transform)
CLI (an npm devDependency, run via node) on a scan's trained
`<base>.splat.ply` to produce the two web-delivery artifacts plus a manifest:

- `<base>.sog` — super-compressed SOG bundle (ONE ZIP file holding `meta.json`
  + WebP attribute textures). ~8x smaller than the raw PLY (12.6% on the
  verify fixture); SparkJS loads it natively.
- `<base>.compressed.ply` — SuperSplat compressed PLY, ~4x smaller (26.5% on
  the fixture); loads through Spark's standard PLY path.
- `<base>.splat-finish.manifest.json` — status, `sizes`
  (`inputBytes`/`sogBytes`/`compressedBytes`), timing, and `legs`: each leg's
  outcome (`status`, `exitCode`, `error`; for a leg that landed its file, `path`
  and `bytes`), and `clean` when the clean-up was asked for.

With the [clean-up](#clean-up-opt-in) on, both are made from a copy of the splat
with its stray blobs taken out.

The compressed PLY leg runs first. It is one pass that finishes quickly at any
size, and each leg has a one-hour default budget. A SOG leg that fails or is
stopped does not take the compressed PLY down with it: the file stays on disk and
`legs.compressedPly` records it as landed. The run is `error` in that case, and
only an `ok` run sets `sogPath` and `compressedPlyPath`. A run stopped while the
compressed PLY leg runs does not start the SOG leg.

**What compresses the `.sog`.** A GPU is used for one thing, clustering the
spherical harmonics. On the CPU that is a single-threaded k-means whose time goes
about with the passes times the square of the splat count until its codebook is
full (65,536 entries). On an Apple M2 Max the default ten passes took 4 to 5
minutes of CPU at 30,000 splats and did not finish a 400,000-splat room in an
hour. With no adapter the CLI's own default does not fall back to the CPU: it
exits with an error and leaves an empty file. So the finish job chooses:

- `SPLAT_FINISH_GPU` unset or `auto`: the first GPU `splat-transform -L` lists
  (software rasterisers such as llvmpipe are passed over), recorded in the
  manifest as `params.gpu` and `params.adapter`. With none listed, the CPU; when
  the run on it fails, also the CPU, and `legs.sog.reason` says what failed.
- `cpu` or an adapter index: used as given, under the CPU limit below. A named
  adapter that fails is an error of the run.
- The CPU is not given a splat with harmonics above 30,000 gaussians
  (`SOG_CPU_MAX_SPLATS`, at 10 passes; fewer `SPLAT_FINISH_SH_ITERS` raise it with
  the square root, to about 95,000 at 1). The SOG leg is then `skipped` with a
  `reason`, the run is `ok` without a `sogPath`, the job's result says so, and the
  viewer loads the `.compressed.ply`, a larger download.
- A splat without harmonics needs no GPU, and none is looked for.

`tests/unit/server/splat_finish.test.ts` pins the order of the legs, the per-leg
record and each of these choices.

The viewer's splat layer **prefers the finished artifacts** (`.sog`, then
`.compressed.ply`); the Splat Toolbox shows the compressed sizes and a
**Download .sog** link next to the existing Download .ply.

**Load policy** (`src/viewer/splat-layer.ts`, `src/viewer/splat-budget.ts`;
tests `tests/unit/node/wp-splat-load-policy.test.ts`):

- A desktop falls back to the raw `.splat.ply` when the finished artifacts fail.
  A phone (coarse primary pointer, tablets included) does not: it is given the
  raw file only when the finish manifest says there is nothing else.
- Each artifact is checked against a byte and splat budget before it is
  requested, from the manifest sizes. Phone: 100 MiB and 1.5M gaussians.
  Desktop: 1 GiB and 8M. These numbers are provisional and unmeasured.
- A refused artifact is listed with a reason (`over-byte-budget`,
  `over-splat-budget`, `size-unknown`) in the layer's `refused`. When another
  artifact was requested and failed, the thrown `SplatLoadError` carries the
  list.
- When every artifact is refused, nothing is drawn and the Splat Toolbox says
  so: the file, its byte or gaussian count against the limit, and how to get a
  smaller one. It does not report the splat as ready, count it as View content
  or offer a download, and there is no "load anyway"
  (`tests/mock-splat-refused.spec.ts`). The refusal is not cached, so the next
  selection reads the manifests again.
- The rest of the editor agrees once the scan has been selected: a splat-only
  scan's row says the splat is not shown, Map Quality keeps the Photoreal tier
  but says it is not shown, and the View menu says a splat was not loaded (same
  spec). A raw-only refusal names the last `splat-finish` run's reason when it
  was skipped or failed (`tests/unit/node/wp-splat-load-policy.test.ts`).
- At SH degree 2, the trainer default, a raw `.splat.ply` of more than about
  640,000 gaussians is over the phone byte limit (at the default 1M cap it is
  estimated at 164 MB). A phone draws nothing for such a scan unless
  `splat-finish` has produced a smaller file.
- A 401 or 403 ends the chain, for a 4D frame too.
- The 4D person sequence has no budget yet.
- Trained and 4D splats are not raycast, so a tap does not run Spark's
  per-gaussian ray test. What a tap picks or measures is unchanged: the editor
  and the measure tool already discarded splat hits
  (`tests/unit/node/wp-splat-raycast.test.ts`).

**SOG version:** `tests/unit/server/splat_finish_sog_version.test.ts` runs the
installed splat-transform and fails when the SOG meta version it writes is not
one listed for the locked Spark (version 2 for Spark 2.1.0). splat-transform
3.11.0 added `--sog-version`; earlier releases have no such option.

**When:** automatically — every successful `splat-train` auto-enqueues a
`splat-finish` for the same scan (kill switch: `SPLAT_FINISH_AUTO=0`). Or
manually re-run it after tuning, via the job queue.

**How**
- **Editor:** select the scan, then in the **Project** tab open **Advanced queue**,
  choose **Splat finish (compress)** and press **Queue Job**.
- **curl:**
  ```sh
  curl -X POST $BASE/worlds/default/jobs \
    -H 'authorization: Bearer <editor-token>' \
    -H 'content-type: application/json' \
    -d '{"type":"splat-finish","scanId":"scan-<id>"}'
  ```
- **CLI (box-side smoke):**
  ```sh
  node node_modules/@playcanvas/splat-transform/bin/cli.mjs -L   # the adapters
  node node_modules/@playcanvas/splat-transform/bin/cli.mjs -w -g 0 \
    <base>.splat.ply <base>.sog    # -g cpu only for a small splat
  node node_modules/@playcanvas/splat-transform/bin/cli.mjs -w \
    <base>.splat.ply <base>.compressed.ply
  ```

**Env:** `SPLAT_FINISH_AUTO` (default on; `0` disables the auto-chain),
`SPLAT_FINISH_CLEAN` (default off; `1` turns on the [clean-up](#clean-up-opt-in)),
`SPLAT_FINISH_GPU` (default `auto`; `cpu`, or a WebGPU adapter index from `-L` —
dawn/Vulkan numbering, NOT a HIP id), `SPLAT_FINISH_SH_ITERS` (k-means iterations,
default 10), `SPLAT_TRANSFORM_CLI` (override the cli.mjs path),
`SPLAT_FINISH_NODE` (default `node` on PATH). A missing input splat, CLI or
node → a `skipped` manifest with a remediation (a missing node used to fail the
job); a CLI crash or a run with no output → an `error` manifest carrying the
stderr tail. `GET /capabilities` reports node and the CLI as the
`splat-finish-node` and `splat-transform-cli` rows.

### Clean-up (opt-in)

`SPLAT_FINISH_CLEAN=1` has `splat-finish`, and `scripts/scan-room.ts`, take stray blobs out of a copy of the trained
splat and make the `.sog` and `.compressed.ply` from that copy (`server/splat/splat_clean.ts`,
`tests/unit/server/splat_clean.test.ts`). The `.splat.ply` is only read, so it keeps every blob: turn the switch off and
run `splat-finish` again to have them back. It is off by default.

Five rules run in this order, each on what the one before it left:

| Rule | Removes | Runs when |
|---|---|---|
| `nonFinite` | NaN and most infinite values (`splat-transform -N`) | always |
| `faint` | raw opacity -3.5 or less, about 3% opaque (`-V`) | always |
| `oversized` | longer than 1.5 m along an axis (`-V`) | the splat's unit is the metre |
| `unseen` | the centre is in the picture of fewer than 3 training cameras; with metres, a camera counts from 0.1 m | the cameras are known (Brush, SplatKit) |
| `floaters` | adds nothing to any solid 5 cm voxel (`-G 0.05,0.3,0.03`) | the unit is the metre and there is a GPU: the one [the `.sog` uses](#what-compresses-the-sog) |

The size test is per axis, and there is no smallest size: a wall is made of flat discs. The camera test has no far
limit: one of 5 m took out the view through a window (see Measured).

- **Units.** Trained on the phone's poses, a splat is in the capture's unit: metres from WebXR and the apps, an estimate
  of them from 8th Wall's absolute scale. Trained on solved poses, or on a responsive-scale capture, it has no metre, so
  `oversized`, `floaters` and the 0.1 m limit of `unseen` do not apply.
- **Cameras.** Brush's are read from the dataset's `transforms.json`, SplatKit's from the keyframes, turned as its PLY
  is. A Spirula splat gets no `unseen` rule: whether it writes its splat in its dataset's frame has not been checked.
- **SplatKit's background**, the sphere it bakes into the end of its PLY, is held back from every rule and put back. A
  train manifest without `backgroundCount` (runs from before the driver recorded it) leaves `oversized`, `unseen` and
  `floaters` off, since they could remove it.
- **A cap.** A rule other than `nonFinite` that would remove more than a quarter of what it is given is not applied, and
  the manifest says so. Strays are not that many, so such a rule is wrong about the scan (its unit, or its cameras).
- **Without a GPU** the floater rule, which has no CPU form, is skipped and says so. The others run.

The finish manifest records it as `clean`: `status` (`ok`, `skipped`, `error`), `inputCount`, `outputCount`,
`backgroundCount`, `cameraCount`, `metres`, and `rules`, where each rule has its `removed` count and, when it did not run,
why (`skipped`). A clean-up that fails leaves the finish to compress the whole splat. The job's result line says how many
blobs came off, the Splat Toolbox shows the count after the compressed sizes, and the finished files are sized by the
count they kept.

Limits:

- The three-camera test asks only whether a blob is inside a camera's picture, not whether something stands in front of
  it. A stray behind a wall that cameras face is kept.
- A solid stray that cameras saw is kept: no rule judges colour or shape, and there is no smallest size. Haze that
  cameras saw goes only with the floater rule, so without a GPU it stays.

**Measured** on a rendered room with a window and a thin floor lamp, solved with SplatKit on an Apple M2 Max and scored
on 28 views the solve never saw: a clean walk at high quality, and a walk with pose drift, exposure wander and sensor
noise at high and at standard quality. No real scan, and no Brush or Spirula splat, has been through the clean-up.

| | clean, high | noisy, high | noisy, standard |
|---|---|---|---|
| splats trained | 325,261 | 403,680 | 305,780 |
| removed without a GPU | 32,284 | 42,814 | 7,016 |
| removed with a GPU | 32,778 | 43,965 | 7,262 |
| PSNR, views between walked frames: trained, cleaned (GPU) | 24.85, 24.81 | 19.10, 19.10 | 19.20, 19.19 |

Nearly all of it is the `faint` rule: `unseen` took 3, 0 and 1, `oversized` none. Averages over the views, the window
and the lamp moved by 0.06 dB at most. One view lost 0.3 dB to the three blobs of `unseen`: up through the window at an
angle the walk never had, where the trained splat is already poor. No view gained more than 0.06 dB, so what this buys is
a smaller file, not a cleaner picture. Through the real finish step on the GPU, the noisy high-quality splat's `.sog`
went from 7.4 MB to 6.8 MB and its `.compressed.ply` from 24.7 MB to 22.0 MB, and the step took 48 s instead of 31 s
(one run each).

Two things were measured and left out:

- A 5 m limit on the camera test cost 2.0 to 4.2 dB on the pixels seen through the window.
- The floater filter at `0.05,0.5,0.1` takes about half the solid strays of a made-up splat, but cost the trained ones up
  to 0.9 dB through the window and 0.6 dB on the lamp. At `0.05,0.3,0.03` it takes that splat's haze and no solid stray.

---

## Align — Umeyama similarity fit

**What:** the stage that sizes and places a splat trained on solved poses.
`server/splat/splat_align.ts` fits a 7-DoF similarity (rotation, translation,
uniform scale) between the SfM camera centres and the *same* cameras expressed
in the Place's metric frame, and writes
`<base>.splat-align.manifest.json` carrying a row-major `projectTransform`,
the `scale`, the RMS `residualM`, and the `calibrationMethod` behind it.

**When:** on a calibrated scan whose unit is metres, or the runtime's estimate
of them (`scaleKind`). The fit itself needs only solved poses plus that
calibration — it never reads the `.ply` — so it can run before or after
training; the manifest is simply named after the splat it describes. **It is not
auto-chained**: unlike `splat-finish`, you queue it.

**How**
- **curl:** `-d '{"type":"splat-align","scanId":"scan-<id>"}'`

**It refuses rather than guesses.** An uncalibrated scan, a unit that is not
metres or was never recorded, a splat already trained on the phone's poses, a
missing pose solve, fewer than 4 paired cameras, a straight-line capture, a
non-positive scale, or a residual over 0.25 m all produce a `skipped` manifest
with the reason (`tests/unit/server/splat_align.test.ts`). A wrong scale is worse than no scale — it makes every
downstream distance wrong while looking fine.

**Env:** none. Thresholds are exported constants in `splat_align.ts`.

> **Unverified end to end.** The fit and every refusal path are unit-tested,
> but no run against a real calibrated capture is recorded. See
> **[splat-align.md](splat-align.md)**.

---

## Floor plan — walls and area from a LingBot-Map cloud (CPU)

**What:** a 2D plan of the room: its walls, an outline and the outline's
area. `server/floor_plan.ts` runs `scripts/floor_plan_worker.py` (the standard
library and numpy: no torch, no GPU) on the session's
`lingbot-map.point-cloud.ply`, with the interpreter `LINGBOT_MAP_PYTHON` names:

0. first, the fit: the cloud is carried into the capture's own AR session
   frame (metric when the runtime is, and Y up), by the similarity that maps
   LingBot-Map's camera poses (`lingbot-map.poses.json`) onto the same
   keyframes' AR poses (`keyframes.jsonl`), paired by file name
   (`fitCloudToSession`). The rotation comes from the cameras' orientations,
   so a capture walked in a straight line still fixes it; the scale and the
   offset come from their centres,
1. a height histogram along that frame's Y → floor and ceiling heights,
2. the wall band (floor + 0.4 to ceiling − 0.3) rasterised into a 2 cm
   occupancy grid (wider cells past 4096 a side),
3. the cells of that grid that are wall: those with points at enough of the
   band's height, and at least a quarter of the points of the fullest cell
   within 0.2. Neither depends on how far away the camera was, so a wall at the
   end of a room that was walked at the other end is still a wall
   (`tests/unit/python/test_floor_plan_dxf.py`),
4. a morphological clean-up, then seeded-RANSAC line fits → wall segments,
   snapped to the dominant frame when within about 7°; a line that stays within
   0.15 of a longer one is the same wall again and is dropped,
5. an outline: a rectangle from the outermost snapped walls, else the convex
   hull of the wall cells → area, perimeter, ceiling height. A room that is not
   a rectangle gets the rectangle around it, so its area reads too large.

A scan whose AR runtime reported wall planes is drawn from those instead, with
no cloud and no worker (`floorPlanFromScenePlanes`). A floor plane with no wall
is only the patch the phone tracked, so it is drawn for a scan that has no cloud
and the editor says what it is (`tests/unit/server/floor_plan_scene.test.ts`).

The plan is drawn looking down, right-handed (x to the right, −z up the page),
so it is the room seen from above and not its mirror image.

> **Metres when the capture measured them.** A LingBot-Map reconstruction is
> in its own frame and units, so the fit above is what gives the plan a scale
> and an up axis, and the worker's thresholds (the 2 cm grid, the band
> margins, the 0.5 shortest wall) their meaning. One unit of the result is one
> unit of the capture's AR session, which the scan's `scaleKind` describes:
> `metric` (WebXR, ARCore, ARKit) gives `units: "m"`, `estimated-metric`
> (8th Wall absolute scale) gives `"m-estimated"`, and `arbitrary` or no
> record gives `"session"`, whose numbers are not known to be metres. The
> drawing's labels say "m" only for the first two. Derived, not survey-grade,
> either way: every file says so in its `disclaimer`.
>
> A calibration is what records `scaleKind` on a scan. A scan with no
> calibration takes its unit from its keyframes instead. The scanner stamps
> each one with its runtime's scale mode (`scaleMode` in `keyframes.jsonl`),
> and the weakest of the keyframes with an AR pose decides:
>
> - `webxr-metric` or `native-metric` on every one gives `"m"`.
> - 8th Wall's `absolute-ready` gives `"m-estimated"`, as a calibration in
>   that mode would.
> - Any other 8th Wall mode on even one frame gives `"session"`: responsive
>   scale, or absolute scale before the estimate is in.
> - So does a frame with no stamp, as on every capture made before the
>   scanner stamped them.
>
> A calibrated scan keeps its calibration's unit, or `"session"` when the
> calibration recorded none. So does a scan that splat-align has sized from
> measured distances: its sidecar then holds a `known-distance` record, which
> counts as a calibration here.
>
> A capture with no AR poses (a photo or video ingest) has nothing to fit to,
> so its floor plan is a `skipped` job that says why, rather than a plan drawn
> on a guess. So is one whose poses the cloud does not fit: fewer than four
> keyframes posed by both, cameras that did not move, orientations more than
> 10° RMS apart, or centres more than 0.25 (in the session's units) RMS apart
> after the fit, the line splat-align uses.

Deterministic (a fixed RNG seed, no timestamps in the outputs). On a synthetic
4 × 3 box room of 3.65 million points it took 0.6 s on a development machine;
PR #273 reported about 4 s on a 3.65-million-point garden capture, which it
called a degenerate outdoor scene (32 walls, closed by convex hull). On
synthetic captures whose LingBot frame is shrunk to 0.3 and tilted 35°, the
4 × 3 m room comes out at 11.9 m² and a 1.2 × 6 m hallway at 7.1 m², both with a
2.5 m ceiling. The files land beside the scan, and go with it when it is
deleted:

- `<base>.floor-plan.json`: `walls: [{x1, y1, x2, y2, lengthM}]`,
  `rooms: [{polygon, areaM2, method}]`, `floorZ`/`ceilingZ`/`ceilingHeightM`,
  `areaM2`, `perimeterM`, `wallCount`, `gridCellM`, `upAxis`, `units`,
  `frame` (`scan`: the AR session frame) and `disclaimer`.
- `<base>.floor-plan.svg`: the plan drawn: walls, a mint room fill, the
  longest walls' lengths, a grid and a scale bar of one metre (or one unit),
  a north-arrow placeholder (the plan is not geo-referenced) and the
  disclaimer. Served under a policy that lets it run nothing.
- `<base>.floor-plan.dxf`: the same drawing for CAD tools
  (**The DXF**, below; optional). Served as `image/vnd.dxf` under the SVG's headers
  (`tests/unit/server/floor_plan_server.test.ts`).
- `<base>.floor-plan.manifest.json`: `status` (`ok`/`skipped`/`error`),
  `planPath`, `svgPath`, `dxfPath` or `dxfSkippedReason`, `areaM2`, `wallCount`, `roomCount`,
  `ceilingHeightM`, `disclaimer`, `units`, `frame`, `alignment` (paired keyframes, scale, the two residuals), the
  openings and room name or why there are none (above), params
  and timing (`FloorPlanManifest`, `src/world/manifests.ts`). This is what the
  editor and report tooling read.

**Openings and a room name** are estimates added after the worker's run, from
what the capture's detectors saw (`server/floor_plan_openings.ts` reads;
`src/shared/floor_plan_openings.ts` has the geometry and the limits;
`tests/unit/server/floor_plan_openings.test.ts` covers what follows).

- **Frame.** The plan is drawn in the AR session frame the keyframe poses are
  in: plan `x` is AR x and plan `y` is AR −z. A ray from a keyframe's pose and
  lens therefore meets the fitted walls without a further alignment. The same
  test file draws a room from a tilted LingBot-frame cloud with the real worker
  and finds a door and a window where they are, to within 0.2.
- **Which detections place an opening.** Only `panoptic-scan`'s door and window
  segments (`panoptic.segments.json`): they alone are kept with a keyframe and
  an outline. The live `/infer` engines, Grounding DINO among them, keep no
  record of the frame they saw; what survives in the scan's sidecar is a label
  and a position, which cannot size an opening. `panoptic-scan` is not part of
  the automatic chain, so run it and then **Generate floor plan** again.
- **How.** The box's centre ray picks the nearest wall; its extent along that
  wall and its height are those of the upright rectangle on the wall whose
  picture the box bounds, so a phone held looking down or up does not widen it.
  Wall segments on one line count as one wall, since the fit breaks a wall at a
  doorway. Outlines of one kind that overlap are one opening.
- **On the wall or not.** The views of each end of an opening are solved for how
  far out from the wall's line the outlined thing is. More than 0.25 either way
  is rejected (`off-plane`): something standing in front of the wall, or seen
  through a gap in it, slides along the wall as the camera moves. Views whose
  rays differ by less than about 11° cannot tell, and are rejected too
  (`no-baseline`), so the camera has to have moved sideways past the opening.
- **Rejected:** also an opening seen on fewer than two keyframes; extents that
  scatter; widths outside
  0.4–2.5 (door) or 0.25–4 (window); a door that does not reach down to the
  floor or up to 1.4; a window centred under 0.6; scores under 0.5; and
  keyframes from another tracking stretch than most (`epoch`, `arRunId`).
  These limits are written in metres, applied in the plan's units, and are not
  measured error rates.
- **Output.** The plan JSON gains `openings: [{kind, wall, offset, width, x1,
  y1, x2, y2, confidence, supportingFrames, widthTruncated?, estimate}]`.
  `wall` indexes `walls` (the longest segment on that line) and `offset` runs
  from its (x1, y1), so it can be negative where the wall was broken.
  `confidence` says how well the views agree; it is not a probability. The SVG
  draws a door dashed and a window as a double line, each labelled "estimate";
  the DXF puts them on layer `OPENINGS`. The manifest carries the same list and
  `openingsEvidence` (how many outlines were used, and why the rest were not).
- **Room name.** Objects with a position inside the room outline (the scan
  sidecar's detections and `panoptic-lift`'s) may suggest `bedroom`,
  `kitchen`, `bathroom`, `living room`, `dining room` or `office`, as
  `rooms[].suggestedName {name, confidence, objects, estimate}`, drawn as
  "possibly … (estimate)". A lone weak object or a tie suggests nothing.
- **When there is nothing to add,** the plan files are exactly what the worker
  wrote, and the manifest says why (`openingsSkippedReason`,
  `roomNameSkippedReason`). A `FLOORPLAN_WORKER` copy that cannot redraw a plan
  (`--from-plan`) keeps its first drawings; the JSON and manifest still have the
  estimates, and `estimatesDrawingSkippedReason` says so.

Run on synthetic captures only: no real panoptic output has been through it.

**The DXF** is ASCII, R12 (`AC1009`), written by the worker itself with no
library. `tests/unit/python/test_floor_plan_dxf.py` parses it back and checks
what the first three points below say.

- **Axes**, the same picture as the SVG: DXF X is the plan JSON's `x` (right in
  the SVG), DXF Y is the plan JSON's `y` (up the page in the SVG), Z is 0. One
  drawing unit is one plan unit; nothing is offset, scaled or turned. The plan
  is not geo-referenced, so +Y is not north, and the DXF draws no north arrow.
- **Layers:** `WALLS` (a `LINE` per wall), `ROOMS` (a closed `POLYLINE` per
  outline, and a suggested room name), `DIMENSIONS` (the lengths the SVG labels:
  the four longest walls), `NOTES`, and `OPENINGS` where the plan has openings.
- **Units:** `NOTES` says "derived, not survey-grade" and what a drawing unit
  is. Lengths carry "m" and `$INSUNITS` is 6 (metres) only for `m` and
  `m-estimated`, the latter noted as approximate; for `session` and `cloud`,
  `$INSUNITS` is 0 (unitless). R12 defines no units variable of its own, so a
  tool may ignore `$INSUNITS`: read the note before measuring.
- Not opened in a CAD program yet: only the test's own reader has parsed it.
- **Optional:** a missing DXF does not fail the run. A `FLOORPLAN_WORKER` copy
  from before it refuses `--out-dxf` (argparse's "unrecognized arguments", exit
  2) and is run once more without the flag; a worker that exits 0 without
  writing the file is taken as it is; and the shipped worker says on stderr when
  it cannot write one. Each gives an `ok` plan with no `dxfPath`, the reason in
  `dxfSkippedReason`, and no DXF left from an earlier run. Any other failure is
  still an `error`, including a worker that refuses the flag in some other way
  (`tests/unit/server/floor_plan.test.ts`,
  `tests/unit/server/floor_plan_server.test.ts`,
  `tests/unit/python/test_floor_plan_dxf.py`).

**In the editor:** Layers → **Floor plan** shows the selected scan's numbers,
with their unit, the drawing, **Download SVG**, **Download JSON** and
**Download DXF** (only for a plan whose manifest names a DXF: one drawn before
the worker wrote it, or by a run that wrote none, has none;
`tests/unit/server/floor_plan_layer.test.ts`), and
**Generate floor plan**, which queues the job. It is a section of the Layers
tab, not a scene layer: nothing draws the plan in the 3D scene yet, so it adds
no Scene layers row and no View menu switch.

**When:** automatically after every successful `lingbot-map-reconstruct` of
the scan (kill switch: `FLOORPLAN_AUTO=0`), from the editor, or through the
jobs API.

**How**
- **Editor:** Layers → Floor plan → **Generate floor plan**.
- **curl:**
  ```sh
  curl -X POST $BASE/worlds/default/jobs \
    -H 'authorization: Bearer <editor-token>' \
    -H 'content-type: application/json' \
    -d '{"type":"floor-plan","scanId":"scan-<id>","payload":{"minWallM":0.5}}'
  ```
- **CLI (box-side smoke):** without `--transform` the worker draws the cloud in
  its own frame and units, guessing the up axis as the narrowest extent (a
  hallway defeats that guess); the job always passes the fit.
  ```sh
  "${LINGBOT_MAP_PYTHON:-python3}" scripts/floor_plan_worker.py \
    --ply scans/sessions/<sess>/lingbot-map.point-cloud.ply \
    --out-json plan.json --out-svg plan.svg --out-dxf plan.dxf
  ```

**Env:** `LINGBOT_MAP_PYTHON` (the interpreter; it needs numpy, which the
LingBot-Map venv has), `FLOORPLAN_AUTO` (default on; `0` stops the chain),
`FLOORPLAN_MIN_WALL_M` (shorter segments are dropped, in the plan's units,
default 0.5; a job's `payload.minWallM` wins), `FLOORPLAN_WORKER` (another copy
of the script; put `scripts/_exit_with_parent.py` beside it, or the worker says
on stderr that it will not stop if the server is killed,
`tests/unit/python/test_exit_with_parent.py`), `FLOORPLAN_TIMEOUT_MS` (default
600000). No cloud, a cloud its LingBot run judged degenerate, a capture the cloud
cannot be fitted to, a cloud with no wall in it, an interpreter that is not found,
a missing worker or an interpreter without numpy → a `skipped` manifest with the fix; a worker crash, a
timeout or a run
that wrote no plan (the JSON and SVG) → an `error` manifest with the stderr tail. A failed run
leaves the plan files already there; its manifest records the failure, as
splat-detect's does. `GET /capabilities` lists the stage as `floor-plan`, on
the `lingbot-map-python` row.

**Limits:** openings and room names are estimates, tried on synthetic captures
only; something within 0.25 of a wall that a detector calls a door or window is
reported as one; a window seen through an open passage onto a farther wall is
not reported; an outline cut off by the frame of a phone held at a tilt to one
side can read wide; one outline per scan; a capture with no AR poses gets no plan; the
units are metres only when the capture's AR runtime measured in metres, as
its calibration or, with none, its keyframes record it; an uncalibrated
capture from before the keyframe stamp, or from the Quest app, which sends
none, stays in session units; the north arrow is a placeholder; the fit and
the plan have run on synthetic captures only, not on a real LingBot-Map cloud.

---

## Further reading / candidate tools

Curated from the [awesome-3D-gaussian-splatting](https://github.com/MrNeRF/awesome-3D-gaussian-splatting)
index (which now fans out to an external paper database) against our specific
roadmap gaps. Verify current status before adopting; these are directions, not
dependencies.

**Compression (shrink the splat we ship to the viewer):**
- **Self-Organizing Gaussians (SOG)** — ✅ landed as the `splat-finish` job
  above (splat-transform's SOG writer); the viewer already prefers the `.sog`.
- **SPZ (Niantic)** — a compact binary splat container; splat-transform can
  also write `.spz`, so adding it to `server/splat/splat_finish.ts` is a one-liner if a
  consumer wants that format.

**Meshing from splats (the GLTF export leg):**
- **2D Gaussian Splatting (2DGS)** — flattens 3D Gaussians to oriented disks,
  giving far cleaner surfaces to extract a mesh from than vanilla 3DGS; the
  natural front-end for a splat→GLTF path.
- **SuGaR** — binds Gaussians to a surface and extracts a mesh via Poisson
  reconstruction; a candidate for turning a room splat into the GLTF the editor
  already renders.

**SLAM-coupled / pose-free 3DGS (skip the separate pose-solve step):**
- **MonoGS / Gaussian Splatting SLAM** — monocular SLAM that builds the splat and
  the trajectory jointly; could replace the two-stage ingest→solve→train
  for the video arm.
- **COLMAP-Free 3DGS (CF-3DGS)** — trains without precomputed poses. Less urgent
  now that `colmap-poses` gives pose-less sessions a CPU solver, but it would
  still collapse two stages into one. Note that neither of these recovers
  scale either — pose-free is not metric.

**Splat segmentation / language-embedded (richer than box detection):**
- **LangSplat** — embeds CLIP language features per Gaussian for open-vocab 3D
  queries; a step beyond OWLv2 boxes toward "select the sofa" in the splat.
- **Gaussian Grouping** — segments and edits the splat by object identity; useful
  for per-object layers in the editor instead of flat interaction boxes.
