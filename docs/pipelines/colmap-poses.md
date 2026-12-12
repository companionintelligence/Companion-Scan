# Camera poses (COLMAP)

Structure-from-motion pose solving on CPU, so a scan can reconstruct
end-to-end on a laptop.

## Why this stage exists

Brush trains from *posed* images. Keyframes streamed from a live WebXR/SLAM
session carry a pose per frame; `photo-ingest` and video sessions do not.
Until this stage existed, the only fallback for a pose-less session was
`lingbot-map.poses.json`, written by a GPU-bound Python worker — so on any
host without that worker installed, the entire splat chain died here:

```
dataset build failed: no camera poses: keyframe records carry no pose …
```

The trainer was never the blocker. Every `photo-ingest` session on a machine
without LingBot-Map was unreconstructable, and the error named only the GPU
provider, which sent operators looking for a GPU rather than at the actual
gap.

## What it writes

Into the session directory, deliberately mirroring LingBot-Map's outputs:

| File | Contents |
|---|---|
| `colmap.poses.json` | `{ tool, camera, otherCameras, frames: [{ file, cameraToWorld }] }` — a 3×4 **world-to-camera** matrix in the **OpenCV** convention per registered frame, and the lens COLMAP fitted to each picture size ([below](#the-lens)) |
| `colmap.point-cloud.ply` | Sparse triangulated cloud (xyz + rgb), used to seed Brush's splat init |
| `colmap-poses.manifest.json` | Run index — status, registered image count, point count, timing, plus `gravityAligned` and the pre-rotation `upAxis` (see below) |

`cameraToWorld` holding a *world-to-camera* matrix is a misnomer: the key comes
from `lingbot-map.poses.json`, where it is true. It is kept on purpose, so that
`buildBrushDataset` reads either provider's file through one path (ADR 0001).
That reader knows which solver wrote the file, and converts COLMAP's matrix with
`openCvW2cToC2w` and LingBot's with `openCvC2wToOpenGl`.

## The emitted model is gravity-aligned (world +Y up)

SfM has no gravity reference. COLMAP's world frame is whatever the initial
image pair happened to establish, so the raw reconstruction comes out tilted
at an arbitrary angle and a Y-up viewer renders the room on its side. (Brush
hits the same problem and records its own guess in the exported PLY's
`comment Vertical axis:` line — on the reference capture that came out as
roughly −X.)

So both the poses and the point cloud are rotated before they are written:
`estimateUpAxis()` (`server/colmap/colmap_model.ts`) averages row 1 of every
registered image's world-to-camera rotation — in the OpenCV convention that
row is the camera's *down* vector in world space — and `rotationBetween()`
maps the result onto +Y. Averaging over every view cancels per-shot tilt; the
cue it relies on is simply that a handheld phone is held roughly upright.

Two consequences to know:

- **It is an estimate, not a measurement.** ADR 0005: nothing here has been
  checked against a measured vertical, so treat "up is +Y" as approximate.
  When the mean down-vector is too short to be meaningful (fewer than 3
  registered images, or views pointing in wildly different directions) the
  rotation is skipped rather than applied confidently in the wrong direction
  — the manifest then has `gravityAligned: false` and no `upAxis`.
- **It fixes orientation, not scale.** The model is still in arbitrary SfM
  units. Metres come only from `splat-align` (Umeyama fit against a
  calibrated scan) — see [`splat-align.md`](splat-align.md).

## The lens

COLMAP starts the session's camera from the lens its keyframes report (`--ImageReader.camera_params`: the median
focal length and principal point, in the frames' own pixels), through the same prior a joint solve gives each session
(`colmap_sessions.ts`). The mapper refines the focal length either way, and the poses file records the lens COLMAP
fitted. Tests in `tests/unit/server/colmap_poses.test.ts`:

- A session whose keyframes report `fx` and `fy` (the iOS and Quest apps) starts from those. Where some frames report
  only a field of view, the frames in pixels alone make the prior ("a session that reports its lens in pixels starts
  COLMAP from it").
- A session that reports only a field of view (the web scanner) starts from the focal length that field of view implies
  at the height of the uploaded JPEG, with the principal point at the centre ("a session that reports only a field of
  view starts COLMAP from it, as a joint solve does").
- A session that reports no lens, only the AR runtimes' 60 degree placeholder, or a field of view outside 20 to 140
  degrees starts from COLMAP's own guess, a focal length of 1.2 times the longer image side ("a placeholder field of
  view, an implausible one or no lens leaves COLMAP its own starting guess").

**A session held both ways has a camera for each picture size.** COLMAP leaves out a picture whose size is not its
camera's, says so in its log (`CAMERA_SINGLE_DIM_ERROR`) and exits 0. So a session with pictures of more than one size,
such as an upload of upright and level photos, is extracted once for each size, each from the lens its own frames
report. In the poses file `camera` is the lens of most pictures and `otherCameras` holds the rest; the readers take the
lens of a picture's own size, else of its shape. Measured on 2026-12-11 with Homebrew's COLMAP 4.2.1 and its brute-force
matcher, on the rendered walk of `tests/unit/server/colmap_toy_sfm.test.ts` with every third picture upright: 28 of 28
frames registered in 3 runs of 3, both focal lengths within 0.2% and the centres within 0.2 cm of the truth. With one
camera for all, the same pictures gave 3 and 6 of 28, and the advice to turn on more light. A session solved before the
change gains its missing photos on a re-run, because its kept `colmap-work/` holds no features of them.

**Changed on 2026-12-03: a field of view counts.** Until then a web scanner session started from COLMAP's own guess
too, and on Homebrew's COLMAP 4.1.1 that was not safe. On the rendered walk of
`tests/unit/server/colmap_toy_sfm.test.ts`, 10 runs by hand from COLMAP's guess all registered 28 of 28 frames, were
judged not degenerate and reported ok, and 6 of them were wrong: 4 fitted a focal length 4% to 23% off, and 2 fitted a
right one but put the camera centres 17 to 19 cm from where they were. COLMAP's mapper is multithreaded and seeded at
random, so each run settles differently. Started from the field of view, 15 runs of 15 were right: 5 as the test's
"lens: a field of view only" case, whose limits are 1% and 6 cm, and 10 by hand on the same walk, where the focal
length came out 0.1% off and the centres 1.85 cm from the recorded ones, which carry 1 cm of noise on each axis. The
prior can be off for a web session under `?camerafit=cover`, whose field of view is the display's rather than the
uploaded frame's (`src/ar/eighthwall.ts`); a joint solve takes the same risk, and the mapper refits the focal length.
A web session solved before the change keeps its `colmap-work/` on a re-run over the same frames, and with it the
starting camera COLMAP guessed, because COLMAP skips images already in its database (`colmap_poses.test.ts`, "a re-run
over changed frames re-solves instead of replaying the last answer", holds the reuse). Delete that folder to solve the
session again from its reported lens.

A session whose records carry no lens (video and photo ingest write none) still starts from COLMAP's guess, which is
the start that went wrong 6 times in 10 on that walk. No real capture has been measured either way.

## Running it

Auto-chained — `splat-train` runs it when a session has no poses, so normally
you do nothing. To run it explicitly:

```bash
curl -X POST localhost:8000/worlds/default/jobs \
  -H 'content-type: application/json' \
  -d '{"type":"colmap-poses","scanId":"<scan-id>"}'
```

Or drive the whole chain from the CLI:

```bash
node scripts/scan-room.ts <session-id>
```

## Setup

The server needs **COLMAP 3.13 or 4.x**: Ubuntu's apt package is 3.12, which lacks the `--FeatureExtraction.*` options
the server passes. 4.x names the longest-edge option and the SIFT matcher type differently from 3.13, and the server
passes the names the installed binary lists in its own `-h`
([COLMAP_SETUP.md](../operations/COLMAP_SETUP.md#option-names-313-and-4x)). Build 3.13.0 from its tag, install it from
conda-forge ([COLMAP_SETUP.md](../operations/COLMAP_SETUP.md)), or on a Mac `brew install colmap` (4.1.1, run on
2026-12-02).

A missing binary is reported as a **skip** with a remediation, never a
failure — the server keeps running and the UI explains what to install.
A COLMAP that lacks an option the stage passes is a skip too, naming the
option, before any step runs (`tests/unit/server/splat_train_colmap_args.test.ts`).

| Env | Default | Purpose |
|---|---|---|
| `COLMAP_BIN` | `colmap` (PATH, then `~/.local/micromamba/envs/colmap/bin/colmap`) | Binary location. The fallback is the sudo-less install in [`splat-train.md`](splat-train.md) § Setup, which is not on PATH unless the env is activated. |
| `COLMAP_FEATURE_TYPE` | `SIFT` | `FeatureExtractorType` is a strict enum. On the conda-forge COLMAP 3.13.0 our setup installs, `SIFT` is the only accepted value — `ALIKED`, `ALIKED_N16ROT` and `ALIKED_N32` are all rejected with `Unknown string value … for enum: FeatureExtractorType` (exit 1). Check your own build before overriding. |
| `COLMAP_MATCHER_TYPE` | `SIFT` | Same enum story: 3.13.0 takes only `SIFT`, and 4.x only `SIFT_BRUTEFORCE` for the same matcher. Either name is passed as the installed COLMAP spells it; any other value is passed as written (`tests/unit/server/colmap_options.test.ts`). Brute force is what SIFT matching does by default anyway. |
| `COLMAP_MAX_IMAGE_SIZE` | `1600` | Longest edge fed to feature extraction |
| `SPLAT_TRAIN_AUTO_POSES` | `1` | `0` disables auto-chaining from `splat-train` |

## Two behaviours worth knowing

**The mapper runs twice.** A single pass over a handheld indoor capture
routinely registers a fraction of the frames and discards the model as
"insufficient size". Re-running it seeded with `--input_path` grows the
reconstruction substantially — on the reference capture, 11 → 20 of 22
images and 0.69px → 0.52px mean reprojection error. A failed second pass
falls back to the first model rather than losing a usable one.

**Matching depends on the session length.** Up to 100 frames every pair is matched (`exhaustive_matcher`: 4,950 pairs for 100 frames). A longer session is frame-ordered, so each frame is matched with the next ten of its session (`matches_importer` over a pair list: 2,945 pairs for 300 frames, where every pair would be 44,850). The manifest's `matching` field records which one ran and how many pairs. The sequence rule leaves out pairs between frames far apart in the walk, so a walk that returns to a room is not joined to its earlier frames by this solve; naming those pairs needs the frames' poses, which this solve does not read. Registration on long sessions has not yet been compared with exhaustive matching on the benchmark corpus. Pinned in `tests/unit/server/colmap_poses.test.ts`.

**COLMAP writes two different layouts.** A fresh `mapper` run emits numbered
sub-models (`0/`, `1/`, …) and `0` is *not* reliably the largest. A run given
`--input_path` writes its single model **directly into `--output_path`**,
with no subdirectory. Model discovery checks both; looking only for
subdirectories silently discards every seeded pass.

## Several sessions at once

`runColmapPoses` solves one session. Registering a scan against the Place's other
scans needs frames from several sessions in one model, with a camera for each
phone: that is `runColmapJointPoses` in
[`server/colmap/colmap_joint.ts`](../../server/colmap/colmap_joint.ts), which writes to a
work directory of its own and never into a session. It is described in
[`place-register.md`](place-register.md#slice-2-building-blocks).

## Sessions that already have poses

This stage solves a session from nothing, in a frame of COLMAP's own. A session
streamed with capture poses can instead have them tightened and kept in the
capture's frame: [`pose-refine.md`](pose-refine.md).

## When it legitimately cannot solve

SfM needs **parallax** — the camera must translate, not just rotate. A camera
panning in place (a gimbal, a phone pivoting on one spot) produces views
related by a homography, from which no depth can be triangulated at any
resolution, with any feature detector, on any GPU.

COLMAP names this precisely. Its two-view geometry classification is the
diagnostic:

```sql
-- in <session>/colmap-work/db.db
SELECT config, COUNT(*) FROM two_view_geometries WHERE rows > 0 GROUP BY config;
--   2 = CALIBRATED           usable baseline
--   6 = PLANAR_OR_PANORAMIC  homography only — rotation-only or a flat scene
```

All `PLANAR_OR_PANORAMIC` and no `CALIBRATED` means the capture cannot be
reconstructed. The stage reports this as an error naming the cause, because
the fix is a re-capture, not a setting.

Measured on the Osmo gimbal rig: a grid confined to **one narrow station**
classified **29 of 36 image pairs `PLANAR_OR_PANORAMIC`** and registered only
**4 of 9 images**. Widening the sweep helps (the phone's lens sits off the
pan/tilt axes, so a large pan yields a small baseline, and each station sees
more of the room), which is why that rig's default preset is the Dome: 7 columns × 2
tilts, 14 positions a station, swept from each of several stations (the control page defaults
to four) — but no sweep width manufactures translation. See
[`../operations/GIMBAL_INTEGRATION.md`](../operations/GIMBAL_INTEGRATION.md).

**Frame count matters more than frame quality.** A 9-photo sweep of one room
registered only 4 images; pooling four captures of the same room to 22 images
registered 20. `scripts/scan-room.ts --pool <a> <b> … --as <id>` merges
sessions for exactly this reason.
