# Splat training (Brush, or Spirula Studio)

This document walks through the end-to-end integration between Companion-Scan
sessions and [Brush](https://github.com/ArthurBrussee/brush) — a fast,
cross-platform Gaussian-splat trainer that runs headless on `wgpu`.

The integration makes the reserved `splat-train` world-job type real: it
converts a scan's keyframe session into a Nerfstudio dataset, spawns the Brush
CLI over it, lands the exported INRIA 3DGS `.ply` as a scan sidecar, and
surfaces it as an auto-loading **Trained Splat** layer in the Companion Scan
editor.

Brush is the default trainer and everything below describes it. A second,
interchangeable trainer — Spirula Studio — can be selected with
`SPLAT_BACKEND=spirula`; see [Backends](#backends) for the licence constraint
that shapes that integration, the setup, and a measured A/B.

## Architecture

```
Mobile app   ──upload .glb──►  API server   ──fork──►  brush-cli (Brush)
   │                              │                          │
   └──stream keyframes──►  scans/sessions/<id>/         trains Gaussian splat
                                  │                    on wgpu (GPU1 pin)
                                  ▼                          │
                          world-job pipeline                 ▼
                          (_runSplatTrainJob)         exports splat_{iter}.ply
                                  │                          │
                    session → Nerfstudio dataset             ▼
                    (splat_train_dataset.ts)      copy to SCANS_DIR as
                                  │               <base>.splat.ply + manifest
                                  ▼                          │
                          <base>.splat.ply in SCANS_DIR      │
                                  │◄─────────────────────────┘
                                  ▼
                          editor splat layer
                          (src/viewer/splat-layer.ts →
                           splat-viewer.ts → SplatMesh)
```

## Files added by this integration

| File | Purpose |
|------|---------|
| `splat_train_dataset.ts` | Session → Nerfstudio `transforms.json` converter (pure, unit-tested). Reads `keyframes.jsonl` + `kf-*.jpg`, derives per-frame intrinsics, builds c2w matrices, links images, seeds init from the point cloud of the solver that posed the frames. |
| `server/splat/splat_frame_selection.ts` | The opt-in sharpness filter of that dataset ([Blurred keyframes](#blurred-keyframes-opt-in)). |
| `server/splat/splat_train.ts` | Server-side driver that builds the dataset, spawns `brush-cli`, locates the exported `.ply`, lands it, and writes a `splat-train` manifest (mirrors `server/lingbot-map/lingbot_map.ts`). |
| `src/viewer/splat-layer.ts` | Viewer loader that discovers a scan's splat manifest and loads the served `.ply` into a SparkJS `SplatMesh` under the selected scan. |
| `scripts/make-splat-fixture.mjs` | Synthesises a valid 3DGS `.ply` + manifest fixture for the integration test (Brush can't run in CI). |
| `tests/mock-splat-train.spec.ts` | Playwright integration test + screenshot capture. |
| `splat_train.test.ts` | Server unit tests (`tests/unit/server/`) for the driver + dataset converter. |
| `server/splat/spirula_train.ts` | The alternative backend: same options, same manifest fields, same skip/error/ok contract, spawning Spirula Studio instead of Brush. See [Backends](#backends). |
| `spirula_train.test.ts` | Server unit tests for the Spirula driver — arg assembly, binary resolution, checkpoint discovery, skip/error contract. |

## Environment variables

| Var | Default | Used by |
|-----|---------|---------|
| `BRUSH_BIN` | `brush-cli` on PATH, then `~/brush/target/release/brush-cli` | Server — the Brush CLI binary. Set, it is taken at its word; unset, PATH is tried before the documented path, the same order `GET /capabilities` reports (one resolver, `locateTool` in `server/exec_probe.ts`). If missing/unrunnable the job records a `skipped` manifest with a remediation hint. |
| `BRUSH_DEVICE` | *(unset)* | Server — forwarded as `CUBECL_WGPU_DEFAULT_DEVICE` only when set. Selects the wgpu adapter (**not** HIP). Leave unset on a single-GPU host and on Apple Silicon, where there is no `DiscreteGpu` and a stale pin selects nothing. Set `DiscreteGpu(1)` only on the multi-GPU AMD box, to reach the non-Ollama 7900 XTX and avoid the `llvmpipe` software adapter. |
| `BRUSH_TRAIN_ITERS` | `15000` | Total training iterations. |
| `BRUSH_SH_DEGREE` | `2` | Spherical-harmonic degree of the splats. |
| `BRUSH_MAX_RES` | `1920` | Max image resolution loaded into training. |
| `SPLAT_TRAIN_DEPTH_SEED` | *(unset: on)* | Server, Brush and Spirula. `0` stops a splat from starting from the depth the phone measured (Seeded from the phone's depth, below). |
| `SPLAT_TRAIN_MIN_SHARPNESS` | *(unset: off)* | Server, both backends. Leaves keyframes under this sharpness out of the training dataset ([Blurred keyframes](#blurred-keyframes-opt-in)). |
| `SPLAT_TRAIN_RELATIVE_SHARPNESS` | *(unset, off)* | Optional fraction of the sharpness of a retained near-duplicate. Valid above zero through 0.5. |
| `SPLAT_TRAIN_MIN_FRAMES` | `30` | Server, both backends. The sharpness filter's frame floor; it also never leaves less than half. Read only when the filter is on. |

See [Backends](#backends) for `SPLAT_BACKEND` and the `SPIRULA_*` variables.

## Setup (one time, on the inference box)

Brush is `wgpu`-based, so this works on Metal, Vulkan and DX12 — an Apple
Silicon Mac is a perfectly good trainer and needs no CUDA.

```bash
# 1. Build Brush (Rust). Needs rustc >= 1.95 — burn/cubecl/rerun all refuse
#    to compile below it. `rustup toolchain install 1.95` and `cargo +1.95 …`
#    if your default stable is older.
git clone https://github.com/ArthurBrussee/brush ~/brush
cd ~/brush && cargo build --release -p brush-cli
```

Two things about that command that bite:

- **`-p brush-cli`, not `--bin brush-cli`.** The workspace sets
  `default-members = ["apps/brush-app"]`, so `--bin` is scoped to that package
  and fails with `no bin target named 'brush-cli'` — while unhelpfully
  reporting `available bin in 'brush-cli' package: brush-cli`.
- **The binary lands in `~/brush/target/release/`, not `~/brush/src/target/`.**
  Upstream has no `src/` directory any more (it is `apps/` + `crates/`).

```bash
# 2. Point the server at it (the default already assumes this path).
export BRUSH_BIN=~/brush/target/release/brush-cli

# 3. Only on a multi-GPU host: pin the wgpu adapter (NOT HIP_VISIBLE_DEVICES).
#    Leave unset everywhere else — a pin naming an absent adapter selects nothing.
# export BRUSH_DEVICE="DiscreteGpu(1)"

# Sanity-check the flags the driver relies on:
~/brush/target/release/brush-cli --help
```

**Verified on Linux, 2026-08-26 (first Linux setup of this pipeline).** Both halves install
entirely under `$HOME` — no `sudo`, no system packages — which matters because the box this was
done on has no passwordless sudo:

```bash
# Rust, user-local. The repo needs >= 1.95; stable resolved to 1.98.0.
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal
. "$HOME/.cargo/env"
git clone --depth 1 https://github.com/ArthurBrussee/brush ~/brush
cd ~/brush && cargo build --release -p brush-cli      # 4m28s on an RTX 4080 laptop

# COLMAP without apt: micromamba is a single user-local binary, conda-forge ships a CUDA build.
curl -Ls https://micro.mamba.pm/api/micromamba/linux-64/latest | tar -xj bin/micromamba
export MAMBA_ROOT_PREFIX=$HOME/.local/micromamba
./bin/micromamba create -y -n colmap -c conda-forge colmap   # got COLMAP 3.13.0 with CUDA
# Unpinned, that line can get a newer 4.x, which has not been run with the COLMAP stages
# (3.13 and 4.1.1 have). Pin "colmap=3.13" (docs/operations/COLMAP_SETUP.md).
```

The resulting paths, which is what `BRUSH_BIN` / `COLMAP_BIN` want:

```
BRUSH_BIN=$HOME/brush/target/release/brush-cli
COLMAP_BIN=$HOME/.local/micromamba/envs/colmap/bin/colmap
```

Two notes worth keeping:

- **`.env` is read only when `npm run server` or `npm start` starts the server.** They pass
  `--env-file-if-exists=.env`, so Node loads `.env` from the directory it starts in, and
  `server/main.ts` then reads it through `process.env`. A server started any other way (the
  systemd unit, the Docker image, a bare `node server/main.ts`) does not read it: export
  `BRUSH_BIN` into that process's environment (`set -a; . ./.env; set +a` works in a shell).
- **Check the driver's flags against the build you got.** `server/splat/splat_train.ts` passes
  `--total-train-iters`, `--sh-degree`, `--max-resolution`, `--export-every`, `--export-path`,
  `--export-name` and `--eval-every`; all seven exist in the build above, but Brush is a moving
  target and a missing flag surfaces as a training failure, not a config error.

## Camera poses are a prerequisite

Brush trains from posed images, so every frame needs a camera pose. Keyframes
streamed from a live WebXR/SLAM session carry one; `photo-ingest` and video
sessions do not. For those, a solver must run first, and `splat-train`
auto-chains one (`SPLAT_TRAIN_AUTO_POSES=0` to opt out):

| Provider | Job | Writes | Needs |
|---|---|---|---|
| COLMAP | `colmap-poses` | `colmap.poses.json` + `colmap.point-cloud.ply` | CPU only |
| LingBot-Map | `lingbot-map-reconstruct` | `lingbot-map.poses.json` + `lingbot-map.point-cloud.ply` | GPU |

Both files have the same shape, so `buildBrushDataset` reads either through one
path (ADR 0001). Their matrices do not mean the same thing (COLMAP's are
world-to-camera, LingBot's camera-to-world), and the reader converts each its own
way (`tests/unit/server/solved_pose_sources.test.ts`). COLMAP is tried first
because it is the one that can run anywhere. See
[`colmap-poses.md`](colmap-poses.md).

LingBot-Map reconstructs a capped number of frames (`LINGBOT_MAP_MAX_FRAMES`,
16 by default), spread over the whole walk, so on a long walk its pose file
poses a small share of the frames. When it covers less than
`SPLAT_TRAIN_MIN_POSE_COVERAGE` (0.8 by default) of the frames that carry no
capture pose, `splat-train` asks COLMAP to pose them all and trains on COLMAP's
poses. If COLMAP cannot (not installed, no parallax in the capture, or a solve it
judged unusable itself), or `SPLAT_TRAIN_AUTO_POSES=0`, it trains on LingBot's
share as before, and the manifest's `poseCoverage` (`needed`, `posed`, `source`,
`partial`) says so (`tests/unit/server/splat_pose_coverage.test.ts`). A LingBot
run that judged its own reconstruction degenerate is not a pose source at all. A
COLMAP solve that did is used only when LingBot left no poses, and then `partial`
says that too. The lens and the seed cloud come from the solver the poses came
from.

The manifest's `poseFrame` records whose poses the splat was trained on, which is
the frame it comes out in: `capture` (the phone's), `solver`, or `mixed` when some
pictures had a capture pose and others a solved one
(`tests/unit/server/splat_train.test.ts`, `tests/unit/server/spirula_train.test.ts`,
`tests/unit/server/splatkit_train.test.ts`).

A session that has capture poses trains on them. It takes no solver's cloud as its seed, because
that is in the solver's own frame and scale; it can start from the phone's own depth
(Seeded init, below). Its splat does not inherit COLMAP's verdict. It does use the lens of a COLMAP solve, unless that
solve judged itself unusable.

The capture poses are corrected first. When the session has no accepted
refinement, `splat-train` runs [`pose-refine`](pose-refine.md) in-process before
it builds the dataset, and trains on the result. A refusal is kept and not asked
for again until the photos change. Without COLMAP, or when the refinement is
refused or fails, it trains on the recorded poses, and the manifest's
`refinedPoses.reason` and the job's result say why. `SPLAT_TRAIN_AUTO_POSES=0`
turns this off with the solver above; `payload.useRefinedPoses: false` trains one
job on the recorded poses, and `true` uses an earlier refinement without making a
new one (`tests/unit/server/pose_refine.test.ts`, "a training corrects the
positions first, once"; `tests/unit/server/pose_refine_server.test.ts`).

**A live scanner session needs no solver at all.** All 17 keyframes of
`sess-a7e2f642` carry a capture-time `pose`, so `buildBrushDataset` never
raises "no camera poses" and COLMAP is never spawned. A missing COLMAP is
therefore *not* a splat-train blocker for scanner captures — only for
`photo-ingest` / video sessions. Read a `COLMAP binary not found` skip as "this
session had no poses", not "the splat pipeline is unconfigured".

`colmap-poses` looks for its binary on PATH and then at
`~/.local/micromamba/envs/colmap/bin/colmap` — the sudo-less install the Setup
section above prescribes, which is *not* on PATH unless you activate the env.
Before that fallback existed, a box that had followed our own instructions
still reported "COLMAP binary not found" (measured: `which colmap` fails here
while that path is COLMAP 3.13.0 with CUDA). `COLMAP_BIN` still overrides both.

## Data path — session → Nerfstudio dataset

`splat_train_dataset.ts` writes a `brush-dataset/` subdirectory inside the
session:

```
scans/sessions/<id>/brush-dataset/
├── transforms.json     fl_x/fl_y/cx/cy/w/h + frames[] (file_path + 4×4 c2w)
├── images/kf-*.jpg     symlinked (fallback: copied) from the session
└── sparse_pc.ply       (optional) the cloud of the solver that posed the frames, for init
```

Convention notes baked in from the spike:

- **No axis flip.** Companion-Scan / WebXR / three.js poses are already in the
  OpenGL/Blender camera-to-world convention Nerfstudio expects. The pose
  position + quaternion drop straight into the 4×4 `transform_matrix`.
- **One stretch of tracking.** Frames taken before and after the AR runtime lost
  its place, or moved its origin, carry positions that do not line up. Each frame
  says which stretch it is from (`epoch`), and the set takes the stretch with the
  most posed frames, as `pose-refine` and the Mac solver do. The manifest's
  `otherEpochFrames` and the job's result say how many were left out
  (`tests/unit/server/splat_train_epochs.test.ts`). To use the whole walk, capture
  it again without a break in tracking.
- **Real image dims.** Frame width/height are read from the actual JPEG's
  Start-Of-Frame marker, never trusted from `keyframes.jsonl` (the phone
  downscales frames, so the recorded dims can drift). `fl_x`/`fl_y` are derived
  from the recorded vertical FOV (or client `fx`/`fy`) scaled to real pixels.
- **One lens per picture shape.** COLMAP solves a lens for each picture size. A
  picture takes the one solved on its own size, else the one solved on its shape,
  scaled, else the lens recorded with it. LingBot-Map's lens is an estimate, so it
  is used only for a picture with no lens on record; a photo or video upload has none.
- **Seeded init.** When COLMAP or LingBot-Map posed the frames and left a point
  cloud, that solver's cloud is copied in as `sparse_pc.ply` and referenced from
  `transforms.json` (`ply_file_path`). Brush's PLY importer accepts a plain
  xyz(+rgb) cloud as SfM init; otherwise Brush random-inits inside the camera
  frustums. Brush also starts from a lone `.ply` it finds anywhere in the dataset,
  named there or not, so the last run's seed and `exports/` are removed first.
- **Seeded from the phone's depth.** When every frame trains on the capture's own pose and the
  frames carry depth registered to their pictures ([`keyframe-depth.md`](keyframe-depth.md)), that depth is fused into the seed: a
  3 cm cell, up to 5 m from the camera, from at most 150 frames of the stretch that is trained on, 200,000 points at most
  (`server/layers/depth_seed.ts`, `tests/unit/server/depth_seed.test.ts`). The manifest's `depthSeed` says how many points
  and frames. The splat is not measured against it, as it is against a solver's cloud. Brush and Spirula read it; SplatKit
  reads the session itself and gets none. ARCore's depth is `unverified` and is not used. No comparison on a real room has
  been made yet: train one capture twice, the second time with `SPLAT_TRAIN_DEPTH_SEED=0`.

## Blurred keyframes (opt-in)

Photo and video ingest drop blurred frames as they write a session
([`splat-toolbox.md`](splat-toolbox.md), "Blur gate"). Live-captured keyframes
can include the least blurred photo from a fast movement. Brush and Spirula
check such photos automatically when the camera supplied per-frame lens and
motion readings. A candidate must exceed 3 pixels of motion blur per 1280
pixels on its long edge. The builder also requires a retained, low-motion
replacement with matching lens, pose, roll and image structure and more than
four times the measured sharpness. The training manifest records
`blurFilter.motionOnly` for this check. Assigning either sharpness setting
overrides it. Set both to zero to keep every usable frame. The
[synthetic JPEG tests](../../tests/unit/server/splat_blur_filter.test.ts)
cover the selection and minimum count.

If two AR runs reuse the selected tracking segment number, build a separate
dataset for each walk. The [tracking tests](../../tests/unit/server/splat_train_epochs.test.ts)
cover refusal of conflicting runs.

To apply a broader filter, choose a sharpness threshold for either backend.

```bash
SPLAT_TRAIN_MIN_SHARPNESS=60   # unset or 0 disables the absolute threshold
SPLAT_TRAIN_MIN_FRAMES=30      # the filter's frame floor (default 30)
```

For a more conservative filter, set only `SPLAT_TRAIN_RELATIVE_SHARPNESS=0.25`.
A frame then needs a retained replacement at over four times its sharpness
in the same view group, within 0.12 pose units and eight degrees, with matching
coarse brightness patterns. Low-contrast images and views without comparable
neighbors stay in the dataset. Setting both thresholds combines their exclusions.
The same minimum frame count and view coverage apply in both cases.
See [the selection and dataset tests](../../tests/unit/server/splat_blur_filter.test.ts).

Sharpness is ingest's own measure, the variance of the Laplacian on a grayscale
copy no longer than 640 px (`frameSharpness`, `scripts/ingest-quality.mjs`).
**60 is ingest's default and has not been calibrated on live keyframes.** A
plain wall scores low even when it is in focus, so read
`blurFilter.droppedFrames` on a real run before relying on a threshold. No A/B has measured what the filter does
to splat quality.

A frame under the threshold is left out unless one of these needs it:

- **Coverage.** Frames are grouped by where the camera stood (1 m cells across
  the floor, 2 m high) and which way it looked (level, up or down in 45° heading
  sectors, with one group straight up and one straight down). A group with no
  frame measured at or over the threshold keeps its sharpest blurred one, so no
  direction loses all its measured views. A solved pose frame has no metres;
  there the cells group by its own units.
- **Number.** The dataset keeps at least `SPLAT_TRAIN_MIN_FRAMES` of the measured
  frames and at least half of them. So a session no larger than the floor loses
  nothing.

A frame that cannot be decoded (a truncated JPEG with a readable header, for
one) is used as it is and listed in `unmeasuredFrames`. It counts toward neither
rule, because the trainer may not be able to load it either.

A session whose frames came through video or photo ingest is not filtered again.
That is `source` `video-ingest` or `photo-ingest`, and also a station capture
uploaded as photos (`POST /ingest-photos` with `stations`), whose `source` reads
`station-dome`: it is known by the `droppedBlurry` count ingest left in
`session.json`. A station capture of live keyframes
(`POST /sessions/:id/station-capture`) has no such count and is filtered.

The session's own files are never
changed: only `transforms.json` and the dataset's `images/` differ. The COLMAP
or LingBot-Map solve and the seed cloud still use every frame.

With `payload.useRefinedPoses` too ([`pose-refine.md`](pose-refine.md)), the
filter chooses first, from the poses before refinement, so the same frames are
kept with or without it. A frame left out as blurred stays out; a kept frame that
has a refined pose trains on it. The manifest then has `blurFilter` and
`refinedPoses`, and `refinedPoses.frames` counts dataset frames only
(`splat_blur_filter.test.ts`, "refined poses move the kept frames";
`pose_refine.test.ts`, "both on").

When the switch is on, the `splat-train` manifest has a `blurFilter` block
(`SplatBlurFilterRecord`, `src/world/manifests.ts`), and `frameCount` counts the
frames the trainer was given:

```json
"blurFilter": {
  "minSharpness": 60,
  "minFrames": 100,
  "offeredFrames": 200,
  "droppedFrames": [{ "file": "kf-00012.jpg", "reason": "blurred", "sharpness": 18.4 }],
  "keptBlurredFrames": [{ "file": "kf-00031.jpg", "reason": "coverage", "sharpness": 41.2 }],
  "unmeasuredFrames": []
}
```

`minFrames` there is the floor that applied to this run. `skippedReason` appears
in the block when nothing was filtered: an ingested session, or no frame could be
measured (a host with no working image decoder).

The switch, the grouping, the floor, the undecodable frame, both kinds of station
capture and the manifest block are covered by
`tests/unit/server/splat_blur_filter.test.ts`, on synthetic sharp and blurred
JPEGs. It has not been run through a real trainer.

## Brush invocation

```
brush-cli <brush-dataset/> \
  --total-train-iters $BRUSH_TRAIN_ITERS \
  --sh-degree $BRUSH_SH_DEGREE \
  --max-resolution $BRUSH_MAX_RES \
  --export-every $BRUSH_TRAIN_ITERS \
  --export-path <brush-dataset/exports> \
  --export-name splat_{iter}.ply \
  --eval-every $BRUSH_TRAIN_ITERS
```

The positional dataset argument auto-disables Brush's GUI (headless). The GPU
is pinned via `CUBECL_WGPU_DEFAULT_DEVICE=$BRUSH_DEVICE` in the child's env.
Brush does not write a manifest — the driver counts gaussians from the exported
PLY header and writes the `splat-train` manifest itself.

### Every path that reaches Brush is absolute — deliberately

`SCANS_DIR` defaults to the *relative* `./scans` (`server/main.ts`), so the
world-job runner hands the driver `./scans/sessions/sess-…`. Both places that
string used to travel to resolve it against something other than the server's
cwd, and both failed silently rather than loudly:

- **Image symlinks.** `brush-dataset/images/kf-*.jpg` are symlinks into the
  session. A relative *target* resolves against the directory holding the link,
  so every link landed dangling (`images/./scans/sessions/…`). Creating a
  dangling symlink is not an error on POSIX, so the dataset looked fine;
  Brush reported `dataset contains no usable training views (all images missing
  or filtered out)` and exited 1. Measured on the 17-frame session
  `sess-a7e2f642`: 17 frames written, 0 readable.
- **`--export-path`.** `brush-cli --help`: *"Path is relative to the dataset's
  parent directory (or CWD if unavailable)"* — not to our cwd and not to the
  dataset dir. A relative export path therefore writes the trained `.ply` to
  `<sessionDir>/<the-relative-path>/…`, `findExportedPly` sees an empty
  `exports/`, and the run reports "produced no `.ply`" on a **zero** exit code
  — throwing away a completed multi-minute train.

`runSplatTrain` and `buildBrushDataset` each call `resolve()` on their inputs
on the way in, so callers may keep passing relative paths and everything
downstream (symlink targets, the CLI's dataset argument, the manifest's
`sessionDir`) is absolute. `materialiseImage` additionally `stat()`s each link
it creates and falls back to a byte copy if it does not resolve, so a dangling
image can no longer reach the trainer from any direction. Two server unit tests pin
this (`buildBrushDataset materialises READABLE images from a relative
sessionDir`, `…returns an absolute datasetDir…`); both fail against the
pre-`resolve()` converter.

## Triggering a training run from the editor

1. Open the Companion Scan Editor (`/editor?project=<id>`).
2. Select a scan that has streamed keyframes.
3. On the right, press **Make it** beside Photo-real 3D.

4. Confirm the training action. The local coordinator
   transitions `queued → processing → completed`. On success the job surfaces a
   `splat-ply` artifact (the `.ply` + gaussian count + manifest link).
5. Pick **Photo-real** in **Show**. **Splat tools**, under **Advanced** on the scan's page, has the
   gaussian count.

## Triggering a training run from curl

```bash
curl -X POST http://localhost:8000/worlds/default/jobs \
  -H 'Content-Type: application/json' \
  -d '{"type":"splat-train","scanId":"<scanId>"}'
```

Subscribe to `/events` (WebSocket) for `world-job-update` frames.

## Artifact layout

After a successful run the scan directory contains:

```
scans/
├── <base>.glb                       ←  original SLAM scan from the mobile app
├── <base>.splat.ply                 ←  trained Gaussian splat (this integration)
├── <base>.compressed.ply            ←  optional compressed variant (if Brush emits one)
├── <base>.splat-train.manifest.json ←  run index: status/gaussianCount/params/timing
└── <base>.splat-train.log           ←  SplatKit only: the solver's own log of the run that made the splat
```

and inside the session:

```
scans/sessions/<sessionId>/brush-dataset/…   ←  the Nerfstudio dataset Brush trained on
```

The sidecars are served through the gated `/scans/…` route via a suffix
allowlist (`.splat.ply`, `.compressed.ply`, `.splat-train.manifest.json`, `.splat-train.log`), with
the same path-traversal guard as the `.glb` route. The same list is what a scan's deletion takes beside it, so the
log goes with its scan. A log is served with the server paths in it cut to file names, as a manifest is.

The three binary files (`.splat.ply`, `.compressed.ply`, `.sog`) are streamed, not read whole. A `Range` request gets that part, at most 8 MiB per response, and each response carries an `ETag` and `Last-Modified`, so a browser revalidates on each use and gets a 304 with no body while the file is unchanged (`tests/unit/server/splat_sidecar_serving.test.ts`). A retrain removes the `.sog`, the finish manifest and, unless it wrote one, the `.compressed.ply` it replaced (`tests/unit/server/splat_derivatives_retrain.test.ts`).

The `.sog` and `.compressed.ply` of the finish step can be made with faint blobs taken out, leaving the `.splat.ply` as
trained: [splat-toolbox.md, Clean-up](splat-toolbox.md#clean-up-opt-in). Off unless `SPLAT_FINISH_CLEAN=1`.

## Skipping / error contract

The driver never hard-crashes the server; every run writes a manifest:

| `status` | When | UI shows |
|----------|------|----------|
| `ok` | The trainer produced a `.ply` | Gaussian count + splat layer link |
| `skipped` | `BRUSH_BIN` (or `SPIRULA_BIN`, or `SPLATKIT_BIN`) missing/unrunnable, the scan has no keyframes, a pose solve was needed and COLMAP is absent, or `scan-splat-solve` exits 3 (this machine cannot solve) | `skippedReason` + a `remediation` hint |
| `error` | Dataset build failed, the trainer exited non-zero, or no `.ply` was exported | Error message + stderr tail |

Every `error` branch puts a diagnosis on the **manifest**, not only in the
returned log: the manifest is the durable record, and `result.log` is dropped
after the job commits. A non-zero exit records `brush exited <code>: <last
lines of Brush's stderr>`; the Spirula driver records the same, and additionally
falls back to the stdout tail when a failing run left stderr empty (Spirula
splits its streams — progress on stdout, diagnosis on stderr). This is not cosmetic — the first `splat-train` job
ever run in this repo recorded exactly `"error": "brush exited 1"` and nothing
else, while the stderr it discarded said `dataset contains no usable training
views`, which names the actual cause (see "Every path that reaches Brush is
absolute").

## Backends

`splat-train` is one job type with three interchangeable trainers. `SPLAT_BACKEND`
picks which binary `_runSplatTrainJob` spawns:

| `SPLAT_BACKEND` | Driver | Binary |
|---|---|---|
| `brush` (default, and any unset/unrecognised value) | `server/splat/splat_train.ts` | `brush-cli` |
| `spirula` | `server/splat/spirula_train.ts` | `spirula` (Spirula Studio) |
| `splatkit` | `server/splat/splatkit_train.ts` | `scan-splat-solve` (our Metal trainer, Apple silicon Mac) |

It is a backend switch, not a second job type, because nothing downstream
differs: every driver lands `<base>.splat.ply` plus a
`<base>.splat-train.manifest.json`, and `splat-finish` / `splat-detect` consume
those by name. A `splat-train-spirula` job would have duplicated the whole chain
to change one argv (ADR 0001). The manifest's `tool` field says which trainer
actually ran (`"brush"`, `"spirula"` or `"splatkit"`). An unrecognised value falls back to
Brush rather than failing the job — a typo'd env var must not stop a fleet from
reconstructing.

### SplatKit on a Mac

On an Apple silicon Mac (macOS 15 or later), `SPLAT_BACKEND=splatkit` trains with the solver the iPhone and Mac apps
use (`mobile/ios/SplatKit`). Build it once with `node scripts/native/build-splat-solver.mjs` (needs Xcode and its Metal
toolchain), or point `SPLATKIT_BIN` at it. `SPLATKIT_QUALITY` is `high` (default) or `standard`. It reads the session's
frames and the phone's ARKit poses directly, so no COLMAP solve runs. The splat is in the capture's own frame (metres),
turned 180° about Z; the editor places it by the scan's placement, with no splat-align job (the train manifest says
`tool: "splatkit"`), and turns its `splat-detect` boxes with it. A walk needs at least 12 sharp frames and has to move round what it shows: turning on the spot
gives no depth.

How big its `.ply` is: 248 bytes a gaussian, whatever degree the solver trained at, because it zero-fills the
spherical-harmonics columns up to degree 3 (MetalSplatter reads only 0 or 45 of them). The driver reads that degree
from the file's header and records it as `params.shDegree` (3), so the editor sizes the raw file by what it holds. A
phone takes a raw `.ply` up to 100 MiB, about 423,000 gaussians of this file. High keeps up to 600,000 gaussians (1,500,000
on a Mac with 32 GB or more) and Standard keeps 300,000, about 71 MB. When a phone refuses a High splat, the editor says
to compress it, or to set `SPLATKIT_QUALITY=standard` (`tests/unit/server/splatkit_train.test.ts`,
`tests/unit/node/wp-splat-load-policy.test.ts`). `BRUSH_MAX_SPLATS` and `SPIRULA_CAP_MAX` do nothing to a SplatKit run.

How the command's result becomes a manifest (`server/splat/splatkit_train.ts`):

| It exits | Meaning | `status` |
|---|---|---|
| 0, with a `done` event | Solved | `ok`, with `<base>.splat.ply`, the manifest and the log below |
| 3 | This machine cannot solve: not Apple silicon, a build missing its resource bundles, or a GPU that will not run it | `skipped`, with the command's own words as `skippedReason` and how to build it, or switch back to Brush, as `remediation`. Nothing is wrong with the capture |
| 1, 2, 130, or no `done` event | Failed, refused the capture (too few frames), or was stopped. A failure includes a capture whose every frame was dropped, and a splat with fewer than 1,000 Gaussians of its own (outside the 6,000 of the background shell), which the command refuses to call a splat | `error`, with its words. Its work folder stays in the session folder, with `solve.log` in it |

- **Its log is kept.** On a solve, its `solve.log` is copied to `<base>.splat-train.log` before its work folder goes
  (cut from the front past 1 MB), and the manifest's `solveLog` names it. A run of the same scan that follows and
  skips or fails removes the old one, so a log is never left beside the manifest of a run it does not belong to.
- **Refined poses are not used.** The command trains from the poses the phone recorded and refines them itself. A
  request with `useRefinedPoses` is answered with `refinedPoses: { used: false, … }` on the manifest, and the job's
  result says so, as it does for the other two trainers.

### Held-out scores, and which build is kept

A Brush run over 24 photos or more keeps every 8th photo out of training and scores the splat on them. Without scores
nobody could tell whether a rebuild is better than what it replaces. `payload.evalHoldout` decides for one job: `true`
also asks SplatKit and shorter walks (8 photos or more), and `false` trains on every photo. `SPLAT_PHOTO_CHECK=0` turns
the default off. The splat then trains on 7 frames in 8. In the editor the choice is **Check against photos** beside
**Train splat**, which is neither on nor off until somebody chooses ([toolbox tests](../../tests/mock-splat-toolbox.spec.ts)).

What happens with the scores (`server/splat/splat_candidate.ts`, `src/shared/splat-compare.ts`; tests:
[keep better](../../tests/unit/server/splat_keep_better.test.ts),
[the whole job](../../tests/unit/server/splat_keep_better_server.test.ts),
[the comparison](../../tests/unit/node/splat_compare.test.ts)):

- **The same photos again.** A rebuild holds out the photos the shown splat was checked on, also when the walk has grown
  or lost photos. Photos are matched by their content and the size they are scored at, not by camera position. So a build
  on refined poses can be compared with one on the phone's own. Each is scored from the positions it was trained with.
- **One measure.** The server measures each held-out picture itself (`holdout.photos`: PSNR, and SSIM on brightness over
  8 px blocks), because trainers measure differently. This needs Brush's `--eval-save-to-disk` and at most 1,024 photos.
  A larger walk is scored and not compared.
- **Which is kept.** The build that matches the shared photos better, by more than 0.25 dB or 0.005 SSIM. When the scores
  disagree, the new one. With fewer than three shared photos the whole run's scores decide, if both runs held out the very
  same photos from the same positions at the same size. Otherwise, and when one of the two was not scored, the new one. A
  build that failed its size and shape check never replaces one that passed.
- **The other stays.** `<base>.splat-other.ply` and `<base>.splat-other.manifest.json` hold the one that is not shown,
  until the next build. `payload.useOther: true` swaps the two, and
  `payload.otherBuild` (when it was trained) says which is meant, so a swap that is started again doesn't swap back. It trains nothing and needs no photos. The scan's splat
  takes twice the room on disk. Both go when the scan is deleted. Only the full splat is kept: the small copies
  `splat-finish` made of it go, and a swap makes them again.
- **A second walk of the same room is another scan.** Its photos are its own, so this does not choose between two scans.

The check photos come from the same walk, so a good score says little about views far from where the person walked. On a
rebuild with refined poses the check photos were refined too.

The [holdout tests](../../tests/unit/server/splat_holdout.test.ts) cover both SplatKit split orders and check count
consistency. A split with more views than captured or a mismatch in the sampled interval yields a holdout error. A score
outside the valid SSIM range is treated as missing. A held-out run that was asked for is its own job: it is not deduped
with a plain run waiting for the same scan. A retrain that is skipped, with no trainer on the server for example, ends as
a skip like a first training and leaves the previous splat and its manifest as they are
([candidate tests](../../tests/unit/server/splat_candidate.test.ts)).
See also the [training driver tests](../../tests/unit/server/splat_train.test.ts).

- **SplatKit.** The command is run with `--holdout 8`. Its `done` event carries `holdout.heldOut.{psnr, ssim}` and
  `holdout.training.{psnr, ssim}`, and its log says how many frames it held out. The manifest gets `holdout`
  (`SplatHoldoutScores`, `src/world/manifests.ts`): PSNR rounded to 0.01, SSIM to 0.001, the frame counts, the
  training scores beside them (a wide gap means overfitting), `lpips: null` with `missing: ['lpips']`, and
  `computedBy: 'trainer'`. A run that was asked and has no scores, or no frame counts, gets `holdoutError` instead,
  one sentence, and stays `ok`: the training worked. A run that was not asked has neither field and the same
  arguments as before.
- **Brush.** With at least eight usable frames the trainer receives `--eval-split-every 8`.
  The server checks the loaded view counts, the final iteration and both scores. Workers return only numeric
  evaluation fields alongside the PLY. Short walks train on all frames. A short walk, an old worker without
  metrics or an unrecognised log format yields a reason in `holdoutError`. The split is for image training.
  COLMAP can still use all images for cameras and sparse points, so this test cannot establish metric accuracy.
- **Spirula** continues to train without holding out photos and reports that no score was measured.
- **The scores are raw**, not colour-corrected. The trainer prints a colour-corrected pair beside them, and Scan3D
  reports only the corrected kind, so the two do not compare. Compare scores only within one scene.
- **On the Mac app,** the solve is run with `--holdout` only when `SPLATKIT_HOLDOUT` is set in the app's environment:
  `1` or `true` for one frame in eight, or a number from 2 to 1000. The scores come back with the summary and are in
  the solver's log; the editor does not show them yet.

### What SplatKit has been shown to do

Only on synthetic captures, on one Mac: a 60-frame session solved at `high` in 3 to 4½ minutes (eight runs; the held-out
PSNR was 26.9 to 27.5 dB in seven and 25.3 dB in one), and at `standard` in 12 to 14 seconds with 26.9 to 27.0 dB. The
runs, their numbers and what they did not check are in
[DEVICE_TESTING.md](../testing/DEVICE_TESTING.md#the-splat-solve-on-a-mac-with-a-synthetic-capture-2026-12-11). No
real capture has been solved by it.

### Licensing — process invocation only

[Spirula Studio](https://github.com/harry7557558/spirula-studio) is **GPL-3.0**;
this repo ships under the PolyForm Noncommercial License 1.0.0. The only
permitted coupling is the one this repo already uses for Brush and COLMAP:
**invoke a prebuilt binary as a separate process** — argv in, files out.

- No Spirula source is vendored, translated, or adapted into this repo, and none
  may be. Not a function, not a shader, not a header.
- The binary is **not committed**. It is resolved at runtime from `SPIRULA_BIN`
  or a small fallback list, and its absence is a `skipped` manifest with a
  remediation, never a crash.
- Everything the driver knows about the CLI came from `spirula --help` /
  `spirula train --help` and from running it — not from reading its source.

### Setup

Download a prebuilt release; **do not build from source** (it needs the Vulkan
SDK). Releases carry a `*-ubuntu-vulkan-x86_64.zip` for Linux, plus Windows and
occasional macOS assets.

```bash
# 1. Fetch and unzip a release, user-local. Verify the sha256 the release page
#    publishes for the asset before running it.
mkdir -p ~/opt/spirula && cd ~/opt/spirula
curl -LO https://github.com/harry7557558/spirula-studio/releases/download/v2026.8.28/spirula-2026.8.28-ubuntu-vulkan-x86_64.zip
sha256sum spirula-2026.8.28-ubuntu-vulkan-x86_64.zip   # 4231faa3…b372b59 for this asset
unzip -o spirula-2026.8.28-ubuntu-vulkan-x86_64.zip && chmod +x spirula

# 2. Nothing else to configure: ~/opt/spirula/spirula is the first fallback path.
#    Select the backend per-run or in the server's environment:
export SPLAT_BACKEND=spirula

# 3. Sanity-check. It prints its adapter list at startup, which is also how you
#    learn the index/name to give SPIRULA_DEVICE on a multi-GPU host.
~/opt/spirula/spirula train --help
```

It needs a Vulkan loader and an ICD (`libvulkan.so.1` plus e.g.
`/usr/share/vulkan/icd.d/nvidia_icd.json`) — no CUDA toolkit, no Python.

| Var | Default | Used by |
|-----|---------|---------|
| `SPLAT_BACKEND` | `brush` | Server — which trainer a `splat-train` job spawns. |
| `SPIRULA_BIN` | *(unset → `spirula` on PATH, then the first runnable of `~/opt/spirula/spirula`, `~/.local/bin/spirula`, `/usr/local/bin/spirula`)* | Server — the Spirula binary. Missing/unrunnable ⇒ `skipped` + remediation. |
| `SPIRULA_DEVICE` | *(unset)* | Forwarded as `--device` only when set (an index or a name substring). Leave unset on a single-GPU host; Spirula picks the discrete adapter over integrated and `llvmpipe` on its own. |
| `SPIRULA_TRAIN_ITERS` | `15000` | `--num-iterations`. Mirrors `BRUSH_TRAIN_ITERS`, not Spirula's own `30000`. |
| `SPIRULA_SH_DEGREE` | `2` | `--sh-degree`. Mirrors `BRUSH_SH_DEGREE`, not Spirula's own `3`. |
| `SPIRULA_PRESET` | `3dgs` | The positional preset. `360-camera`, `in-the-wild`, `synthetic`, `linear-color` and `meshing` also exist; `360-camera` is the reason this backend is interesting for equirectangular captures. |
| `SPIRULA_QUALITY` | `medium` | `--quality` — the splat budget (`low`/`medium`/`high`/`ultra`). |

The iteration and SH defaults are deliberately Brush's rather than Spirula's: a
backend switch must change the trainer, not the training budget, or every
comparison measures the wrong thing.

There is no `SPIRULA_MAX_RES`. Spirula has no image max-resolution flag anywhere
in its 194-flag `--help-all`; it trains at the dataset's native size, and that
difference is load-bearing when reading the numbers below.

### Dataset: one converter, two camera-model spellings

Spirula reads the same Nerfstudio layout `splat_train_dataset.ts` already writes
for Brush, with exactly one incompatibility. Its parser rejects
`"camera_model": "PERSPECTIVE"` — the spelling Brush's own docs use for a
distortion-free pinhole:

```
error: NerfstudioParser: unsupported camera model PERSPECTIVE
```

Measured against the 32-frame `sess-video-20260830-033839` dataset by feeding
each spelling to `spirula train --data-format nerfstudio --num-iterations 1`:

| `camera_model` | Brush | Spirula |
|---|---|---|
| `PERSPECTIVE` | yes | **no** — parser error above, exit 1 |
| `OPENCV` | yes | yes |
| `PINHOLE` | no | yes |
| `SIMPLE_PINHOLE` | no | yes |

So `buildBrushDataset` gained a `cameraModel` option (default `PERSPECTIVE`, so
Brush is untouched) rather than growing a second converter, and the Spirula
driver asks for `OPENCV`. The geometry written is byte-identical either way —
the option names the lens model, it does not change a single intrinsic. The two
backends also build into different directories (`brush-dataset/` vs
`spirula-dataset/`) so a run of one never clobbers the other's
`transforms.json`.

### Output layout

Spirula has no export flag. 2026.8.28, the build run here, writes checkpoints as
`<output-dir-prefix>/<name>/step-<9 digits>.ckpt/{state.tar,splat.ply}`, and
`splat.ply` is a standard INRIA 3DGS PLY (`element vertex N`, `f_dc_*`,
`f_rest_*`) — so the same `countPlyVertices` reads it and the same viewer loads
it.

2026.11.27 and later (from their docs, `docs/ply-exports.md` and
`docs/run-records.md` at that tag; no such build has run here yet) save
`<name>.ply` and `<name>.tar` beside `config.json`, or
`<name>_step-<9 digits>.ply` when every save is kept, prune the `step-*.ckpt`
folders, and record the run in `<name>/run.json`. The driver reads either
layout, newest first: `run.ply`, then the highest `run_step-<n>.ply`, then the
highest `step-<n>.ckpt/splat.ply`. Before this, it knew only the old layout, so
every run on 2026.11.27 ended in "produced no splat".

When `run.json` is there, it decides rather than the exit code. A run it records
as `completed` with `final_checkpoint: true` is landed even on a non-zero exit,
with `exitWarning` in the manifest: the 2026.11.27 macOS build exits 134 after its
last save (upstream issue #518). A run it records as `running`, `stopped` or
`failed` is not landed, even on exit 0. The record is copied into the manifest's
`run` field, so the manifest names the build that trained the splat
(`run.spirulaVersion`).

The driver deletes its run folder (`spirula-dataset/spirula-out/run`) before each
run, so a run can never land the splat an earlier one left there; a later
release would also write a re-run into `run_2` rather than over `run`. The last
run's splat is already in `scans/`, and Scan never resumes a Spirula run, so
nothing it uses is lost (`tests/unit/server/spirula_train.test.ts`).

Two flags are passed unconditionally and are not exposed as options:
`--disable-viewer 1 --keep-viewer-alive 0`. Spirula defaults
`--keep-viewer-alive` to **1**, i.e. it stays running to serve a web viewer on
port 7007 after training finishes. A `WorldJob` that spawned it without these
would never return.

### Measured A/B

Both runs: the same 32-keyframe session `sess-video-20260830-033839` (a
walkthrough video ingest, COLMAP-solved 32/32 with a 140 KB sparse seed cloud),
same box (RTX 4080 Laptop, 12 GB), 15000 iterations, SH degree 2.

| | Brush | Spirula (`3dgs`, `--quality medium`) |
|---|---|---|
| Wall time | 166 s | **142 s** |
| Gaussians | 246,838 | 997,855 |
| `.ply` size | 37.5 MB | 163.6 MB |
| Training resolution | ≤ 1280 long edge (`BRUSH_MAX_RES`, 1280 for this run) | native |

Read with care — this is not "Spirula is 4× better". Spirula reached its
`--cap-max` splat budget of 1,000,000 (997,855 of it) while Brush densified to a
quarter of that, and Spirula trained at native resolution while Brush downscaled
to 1280. It is faster *and* denser here, but the 163 MB sidecar is a real
downstream cost: `splat-finish` compresses it, and a scan's `.ply` is served
over the wire. Lower `SPIRULA_QUALITY` before assuming the default budget is the
right one for a room scan.

## Troubleshooting

| Symptom (in the manifest) | Cause | Fix |
|---|---|---|
| `skipped`: `Brush binary not found or not executable: …` (`BRUSH_BIN` set) or `Brush binary not found (looked in: …)` | No Brush at `BRUSH_BIN`, on PATH or at the default path | Build it — see Setup. This is the only prerequisite for a session captured with SLAM poses. |
| `skipped`: `COLMAP binary not found: colmap` | A pose-less session (photo/video ingest) auto-chained `colmap-poses` | Install COLMAP or set `COLMAP_BIN` (see [`colmap-poses.md`](colmap-poses.md)). Sessions streamed from the scanner already carry poses and never reach this. |
| `skipped`: `only N keyframe(s) in session` | Fewer than 3 frames | Capture more, walking between viewpoints. |
| `error`: `brush exited 1: … no usable training views …` | The dataset's `images/` entries do not resolve | Should be impossible now (see the absolute-paths section). Check `ls -lL <session>/brush-dataset/images/` for dangling links. |
| `error`: `brush exited 0 but produced no .ply in …` | Export landed outside the export dir | `find <session> -name 'splat_*.ply'` — a relative `--export-path` got through. |
| `error`: `spirula exited 0 but its run record says the run did not complete: …` | Spirula 2026.11.27 or later stopped or failed, and said so in `run.json` | Read the reason after the colon, and the log `run.json` names, then re-run. |
| `error`: `no camera poses: …` with `SPLAT_TRAIN_AUTO_POSES=0` | Auto-chaining disabled | Queue `colmap-poses` on the session by hand, then re-queue `splat-train`. |
| `ok`, with `poseCoverage.partial` set | LingBot-Map posed only some of the frames and COLMAP could not pose the rest, or COLMAP's own unusable solve was all there was | The splat covers only the frames in `poseCoverage.posed`. Fix what `partial` names (install COLMAP, or capture again with more movement between photos), then re-queue `splat-train`. |
| `skipped`: `… does not take options the stage passes: …` | The installed COLMAP lacks an option name the stage passes (3.12, Ubuntu's apt package, lacks the `FeatureExtraction.*` ones) | Install COLMAP 3.13 or 4.x, or set `COLMAP_BIN` to one ([COLMAP_SETUP.md](../operations/COLMAP_SETUP.md#option-names-313-and-4x)). The names are read from the binary's own `-h` before any step runs (`tests/unit/server/splat_train_colmap_args.test.ts`). |
| `error`: `feature_extractor failed (exit 1): … Failed to parse options …` | An enum value the installed build rejects | COLMAP validates option names *and* enum members strictly and aborts the step. The names, and the SIFT matcher's type (`SIFT` on 3.13, `SIFT_BRUTEFORCE` on 4.x), follow the binary's own `-h`; another value set in `COLMAP_FEATURE_TYPE` or `COLMAP_MATCHER_TYPE` is passed as written, so check it against `colmap feature_extractor -h` or `colmap exhaustive_matcher -h`. |
| `ok` from `colmap-poses`, but a bad splat | Sparse registration | `ok` only means COLMAP registered *at least one* image. Compare `registeredImages` against `frameCount` in `colmap-poses.manifest.json` — a 17-frame sweep of ours solved only **3 images / 5 points**, which is a capture problem (wide baselines, heavy JPEG compression), not a tooling one. |

## Tests

```bash
# Server unit tests — driver validation, arg assembly, dataset converter, skip fallback
# (Brush, Spirula, detect, finish and its clean-up, and align)
npm run test:splat:unit

# The Spirula backend's unit tests on their own. `npm run test:server` sweeps the
# whole directory and picks them up too.
node --test tests/unit/server/spirula_train.test.ts

# The SplatKit backend with the command stood in, and the held-out scores it records. No Mac needed.
node --experimental-strip-types --no-warnings --test tests/unit/server/splatkit_train.test.ts tests/unit/server/splat_holdout.test.ts

# The SplatKit solver itself, on an Apple silicon Mac: the package's tests, and its GPU ones only when asked.
# See mobile/ios/SplatKit/VENDORED.md, "Building and testing".
cd mobile/ios/SplatKit && TEST_RUNNER_SPLATKIT_E2E=1 xcodebuild test -scheme SplatKit-Package -destination 'platform=macOS'

# Real brush-cli, ~200 iterations, on a session already on this box. Opt-in:
# it needs a GPU and a built Brush, so it is skipped unless BRUSH_E2E=1.
# It DISCOVERS the session with the most kf-*.jpg under scans/sessions/
# (SPLAT_E2E_SESSION=<sessionId> pins one); scans/ is gitignored, so there is
# no committed fixture to point at — an earlier hardcoded fixture path meant
# this test could not run even when asked for.
BRUSH_E2E=1 node --test --test-name-pattern=BRUSH_E2E \
  tests/unit/server/splat_train.test.ts

# Playwright integration — synthetic fixture + UI + screenshots
npm run test:box -- tests/mock-splat-train.spec.ts   # its own servers, the fixture made fresh
# or against servers of your own:
npm run test:splat:make-fixture      # one-time (re-run after edits)
API_URL=http://localhost:8000 VITE_URL=http://localhost:5173 \
  npx playwright test --project=chromium-mock mock-splat-train
```

The Playwright fixture is fully synthetic: `scripts/make-splat-fixture.mjs`
writes a valid INRIA 3DGS `.ply` and the `<base>.splat-train.manifest.json` the
world job would have written. The real trainer is a GPU binary that can't run
in CI, but the served-`.ply` → `SplatMesh` data path is identical to a real run.

## Limitations

- A real end-to-end Brush training run is still **not** exercised in CI: CI has
  no GPU, so the `BRUSH_E2E` test above is opt-in and the automated coverage is
  the synthetic fixture + injected-spawn unit tests. Note what that costs —
  a mock `_spawn` never reads the dataset's images, so no mock test can see a
  broken `images/` directory. The relative-path failure above therefore passed
  the entire suite while making every real run impossible. Run `BRUSH_E2E=1`
  locally after touching the dataset converter or the CLI arguments.
- Measured on this box (Linux, RTX 4080 laptop, 2026-08-28), through the real
  world-job code path with the runner's own relative `SCANS_DIR`: session
  `sess-a7e2f642` (17 posed keyframes) → **92,216 gaussians, 14 MB `.ply`,
  79.6 s** at the default 15,000 iterations / SH degree 2 / 1280 px. Only
  `BRUSH_BIN`'s default path was needed; nothing was configured.
- **A splat is in the frame of what posed its pictures** (`poseFrame`). Trained
  on the phone's poses, as every live scan is, it stands where the scan does, in
  the capture's unit: metres from WebXR and the apps, an estimate from 8th Wall's
  absolute scale, and no unit from its responsive scale
  (`tests/unit/server/splat_placement.test.ts`).
- **A splat trained on solved poses has no metres.** Monocular SfM is
  scale-blind — COLMAP's output is correct only up to an unknown scale factor, at
  an arbitrary origin. `colmap-poses` gravity-aligns the model (world +Y up),
  which fixes orientation but not size. It takes the separate, explicitly-queued
  `splat-align` job to place and size it. See
  [`splat-align.md`](splat-align.md).
- The trained splat is attached under the scan's root transform, so gizmo edits
  move it with the scan. Precise cross-scan alignment still needs the scan
  moved: an Alignment check applied (`place-register`, which `align-scan` queues
  for every unplaced scan of a Place) or Match to neighbour accepted; `splat-align`
  addresses scale and frame, not scan-to-scan registration.
- Brush does not emit a compressed PLY by default; the `.compressed.ply` sidecar
  is best-effort (only landed if a compressed variant appears in the export dir).

## Screenshots

### Editor walkthrough with synthetic data

The [Chromium fixture](../../tests/mock-splat-train.spec.ts) exercises the editor without running a GPU trainer.
On a selected scan, choose **Advanced → Advanced queue → Splat train** for a single training job.
The fixture shows the control and a seeded output. It does not measure training quality.

![Advanced queue with Splat train selected](splat-train/screenshots/viewer-job-dropdown-splat.png)

Open **Splat tools** to choose training options or enter an object prompt.

![Splat tools with training settings and a detection prompt](splat-train/screenshots/toolbox-panel.png)

The following screenshots show what to check at each stage. The video upload test uses a mock response.
The quality labels describe available artifacts, so even a synthetic splat can reach **Photoreal**.

| Stage | What to look for |
| --- | --- |
| Upload | [Home after sending a video](splat-train/screenshots/scanner-upload-video.png) reports the build in progress. |
| Check quality | Open **Advanced → Map Quality** to see [Preview](splat-train/screenshots/editor-quality-preview.png), the [processing message](splat-train/screenshots/editor-quality-processing.png) or [Photoreal](splat-train/screenshots/editor-quality-photoreal.png). |
| Inspect the layer | [Splat tools](splat-train/screenshots/viewer-splat-panel.png) contains the visibility switch. Check [loaded layer status](splat-train/screenshots/viewer-splat-panel-loaded.png) and [compression details](splat-train/screenshots/viewer-splat-finish.png). |
| Review objects | Look for the [detection count](splat-train/screenshots/toolbox-detect.png) above the prompt. |

### Trained model and historical editor

Real Brush output (334,681 gaussians, 15k iterations, trained on the multi-GPU AMD host's
second RX 7900 XTX in ~6 minutes) loaded in the editor:

![Real trained splat rendering in the viewer](splat-train/screenshots/viewer-real-splat-loaded.png)

The Trained Splat layer panel for a scan with a completed run and the **Advanced queue** entry that launches one,
in the editor as it was before December 2026. Both are under **Advanced** on a scan now:

![Trained Splat layer panel](splat-train/screenshots/viewer-trained-splat-panel.png)

![Advanced queue with splat-train selected](splat-train/screenshots/viewer-queue-splat-train.png)

### Refresh the synthetic examples

Run the [layer](../../tests/mock-splat-train.spec.ts), [panel](../../tests/mock-splat-toolbox.spec.ts)
and [quality](../../tests/mock-editor-quality.spec.ts) tests from the repo root.
The quality test uploads two studios itself, so skip the extra seed data with `COUNT=0`. Run the [test box](../../scripts/test-box.mjs)
in a separate checkout if another suite is using `.test-run`.

```bash
export SCAN_SCREENSHOT_DIR="$(mktemp -d)"
COUNT=0 TEST_BOX_PROJECTS=chromium-mock npm run test:box -- \
  tests/mock-splat-train.spec.ts tests/mock-splat-toolbox.spec.ts \
  tests/mock-editor-quality.spec.ts --workers=1
```

Review the images in `$SCAN_SCREENSHOT_DIR/splat-train/screenshots/` before replacing fixture images.
Keep the trained model and historical editor images above separate.

See [the replay comparison](../testing/SPLAT_REPLAY.md) for matched image-only and recorded-camera runs.

### Checking the editor headline

A trained file can still be inspected before verification. [The quality stepper](../../src/viewer/quality-tier.ts) requires a passing geometric check and ten or more held-out frames in a consistent one-in-eight split. Pilot cutoffs are raw PSNR of at least 22 dB, SSIM of at least 0.80 and at most 25% difference in the worst grid cell when patch data exists. These choices are provisional. Missing, colour-corrected and inconsistent scores stay unverified. A passing image score cannot prove independent camera positions, coverage of the whole home, scale or movement. Inspect the worst region in Splat tools.

[Room detail scheduling](../../src/viewer/splat-budget.ts) shares the device limits across trained scan layers. It reserves space before decode, including fallback attempts. Unknown counts or bytes reserve a full slot on that axis. The selected scan wins, followed by visible scan origins near the view target. After navigation the editor checks nearby rooms again. Meshes and outlines remain independently usable. This approximates visibility and does not verify doorways. Manually imported files, other overlays, decoded textures and GPU overhead are outside the estimate.

Check the editor with [the quality and scheduling tests](../../tests/unit/node/quality_tier.test.ts). For an offline phone room, the [local editor](../../room-proposal.html) also offers a dense photo-detail command. Its surface preview does not earn the trained-splat badge.
