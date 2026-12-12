# COLMAP setup

Operator notes for the `colmap-poses` stage
([`docs/pipelines/colmap-poses.md`](../pipelines/colmap-poses.md) explains what
the stage does and why). This file records how COLMAP gets onto a box without
sudo, and — because it is the thing that costs the most time — why `which
colmap` failing does **not** mean COLMAP is missing.

## `which colmap` is the wrong check

On the current dev box `which colmap` returns nothing and COLMAP 3.13.0 is
installed and working. The supported install is a micromamba env, and a
micromamba env is not on `PATH` unless you activate it. `resolveColmapBin()` in
`server/colmap/colmap_poses.ts` already knows this — it falls back to
`~/.local/micromamba/envs/colmap/bin/colmap` — so the pipeline runs fine while
every by-hand check reports "not installed".

Check like the server does:

```bash
ls ~/.local/micromamba/envs/colmap/bin/colmap && \
  ~/.local/micromamba/envs/colmap/bin/colmap -h | head -2
```

On this box that prints `COLMAP 3.13.0 -- ... (Commit Unknown on Unknown with
CUDA)`.

**Do not symlink it onto `PATH`.** It would work (conda-forge binaries use
`$ORIGIN`-relative RPATH, which glibc resolves through symlinks), but the
fallback already covers it and the manifest is better without it: the resolver
writes the *absolute* path it ran into `colmap-poses.manifest.json`'s
`params.colmapBin`, so an operator reading a manifest can re-run the exact
binary by hand. If `colmap` resolves on `PATH`, manifests record the useless
string `colmap` instead. Use `COLMAP_BIN` if you need to point at a different
build.

## Installing it (no sudo, ~5 min, no compiling)

Pin the version. 3.13 is the one this install has been run with:

```bash
# micromamba itself, if absent — a single static binary, no sudo
"${SHELL}" <(curl -L micro.mamba.pm/install.sh)      # installs to ~/.local/micromamba

~/.local/micromamba/bin/micromamba create -y -n colmap -c conda-forge "colmap=3.13"
```

The env on this box was created unpinned on 2026-08-26 and resolved to 3.13.0
([splat-train.md](../pipelines/splat-train.md)). conda-forge has had 4.x since 2026-03 (4.0.1,
uploaded 2026-03-16 in CPU and CUDA builds; 4.2.1 is the newest on 2026-12-02, by conda-forge's
file list on anaconda.org), and an unpinned create can resolve to it. 4.x renamed two things the
stages pass, and the stages pass whichever names the installed COLMAP lists
([Option names: 3.13 and 4.x](#option-names-313-and-4x)), so 3.13, 4.1.1 and 4.2.1 all work. 4.0
has not been run. 3.12, Ubuntu's apt package, lacks the `FeatureExtraction.*` options, and
`GET /capabilities` shows the COLMAP stages as not ready on it, naming the options it lacks.

On a Mac, `brew install colmap` works: Homebrew's 4.1.1 (built without CUDA) ran the
`COLMAP_E2E=1` tests on an M2 Max on 2026-12-02 (the joint solve, the photo method of
`place-register` and the pose refinement; 6 passed in 90 s), and on 2026-12-03 with the
colmap-poses job's own single-session solve added (8 passed in 102 s;
[PLATFORM_SUPPORT.md](PLATFORM_SUPPORT.md#what-was-measured-and-where)). Homebrew's 4.2.1 passed
all 9 on 2026-12-11. Its matchers abort in the faiss 1.16.1 it comes with (`faiss::FaissException`,
exit 134), so the server runs a matcher that faiss brought down again on COLMAP's own brute-force
matcher (`--SiftMatching.cpu_brute_force_matcher 1`), and the job's log holds both runs. By hand, add
that option. conda-forge also builds
3.13.0 for `osx-arm64` and `osx-64`, which nobody has run on a Mac.

That is the whole install. conda-forge ships a **prebuilt CUDA binary**
(`colmap-3.13.0-cuda_129h1e19e12_4`) with Ceres, Eigen, FLANN and the CUDA
runtime bundled — nothing is compiled locally. Building COLMAP from source
instead means Ceres + Eigen + FLANN + SQLite + Qt and a 20–60 min compile; do
not, when a 5-minute prebuilt package exists.

Cost on disk: 2.0 GB for the env plus 938 MB of package cache
(`~/.local/micromamba/pkgs`, safe to delete afterwards with `micromamba clean
-a`).

The CUDA build runs fine on a CPU-only host — CUDA is loaded lazily and the
pipeline asks for CPU features anyway (see below), so there is no reason to
hunt for a separate CPU-only package.

## What the pipeline actually needs

`runColmapPoses()` shells out to three subcommands — `feature_extractor`,
`exhaustive_matcher`, `mapper` (the last one twice; the two-pass mapper is
deliberate, see `colmap_poses.ts:20`). No GUI, no dense stage, no `patch_match_stereo`,
so a headless build with no Qt is sufficient.

Every option spelling the code passes was checked against this build's own
`-h` output and all are accepted:

| Subcommand | Options the code passes |
|---|---|
| `feature_extractor` | `--image_list_path` (one call for each picture size, where a session has several), `--ImageReader.single_camera`, `--ImageReader.camera_model`, `--ImageReader.camera_params` (when the keyframes report a lens: [colmap-poses.md](../pipelines/colmap-poses.md#the-lens)), `--FeatureExtraction.type`, `--FeatureExtraction.use_gpu`, `--SiftExtraction.max_image_size` (`--FeatureExtraction.max_image_size` on 4.x) |
| `exhaustive_matcher` | `--FeatureMatching.type` (`SIFT`; `SIFT_BRUTEFORCE` on 4.x), `--FeatureMatching.use_gpu` |
| `mapper` | `--Mapper.init_min_num_inliers`, `--Mapper.abs_pose_min_num_inliers`, `--Mapper.min_num_matches`, `--Mapper.init_min_tri_angle`, `--Mapper.tri_min_angle` |

A solve over several sessions (`runColmapJointPoses`, see
[`place-register.md`](../pipelines/place-register.md)) passes the same options, except that
`feature_extractor` is called once per session, with `--image_list_path` and
`--ImageReader.single_camera_per_folder` in place of `--ImageReader.single_camera` and that
session's own `--ImageReader.camera_params`, and that it matches with `matches_importer`
(`--match_list_path`, `--match_type pairs`, `--FeatureMatching.type`, `--FeatureMatching.use_gpu`)
unless every pair is wanted. All of those are in this build's `-h` output, and the
`COLMAP_E2E=1` toy test runs them against 3.13.0 (checked 2026-11-17: exit 0, three sessions on
three cameras).

The 3.13 option-namespace move (`max_image_size` stayed under `SiftExtraction`
while `type`/`use_gpu` moved to `FeatureExtraction`) is the one that bites, and
it is already handled — the comment in `featureExtractorArgs`
(`server/colmap/colmap_poses.ts`) records what the wrong spelling looked like.

### Option names: 3.13 and 4.x

4.x finished that move, and renamed the matcher type the stages ask for:

| What | COLMAP 3.13 | COLMAP 4.x |
|---|---|---|
| The longest image edge | `--SiftExtraction.max_image_size` | `--FeatureExtraction.max_image_size` |
| SIFT features matched by brute force | `--FeatureMatching.type SIFT` | `--FeatureMatching.type SIFT_BRUTEFORCE` |

Each refuses the other's spelling and stops the step with exit 1. So the server reads which
options the installed binary takes from its own `<command> -h`, once per binary (again when the
file changes), and passes those names (`server/colmap/colmap_options.ts`;
`tests/unit/server/colmap_options.test.ts`, `tests/unit/server/splat_train_colmap_args.test.ts`).
`COLMAP_MATCHER_TYPE=SIFT` or `SIFT_BRUTEFORCE` is passed under the binary's own spelling too. A
binary that lacks an option a stage passes makes that stage `skipped`, naming the option, before
any step runs, and `GET /capabilities` shows the stage as not ready with the same words
(`tests/unit/server/capabilities.test.ts`). Every other option is spelled the same in 4.1.1's help;
the help Homebrew's 4.1.1 printed is kept in `tests/fixtures/colmap-help/4.1.1/`.

## GPU is off on purpose, and it is not the bottleneck

`USE_GPU = '0'` is hardcoded in `colmap_poses.ts` because GPU feature
extraction needs a display on most hosts. On *this* box that is pessimistic —
`--FeatureExtraction.use_gpu 1` runs headless against the RTX 4080 and exits 0
— but nothing here is slow enough to be worth trading portability for: a
17-frame session solves in **5.9 s wall** end to end on CPU. Revisit only if a
capture arrives with hundreds of frames, and then via `COLMAP_BIN`-style env
config rather than by flipping the constant.

## Verified on this box, 2026-08-29

The server then ran on Deno (until wave 18), so the record's commands are Deno's.

```bash
deno run -A <runner calling runColmapPoses({ sessionDir })>  # 17 keyframes
```

Result: `status: "ok"`, 5.9 s, binary resolved through the fallback to
`/home/<user>/.local/micromamba/envs/colmap/bin/colmap`, poses and seed cloud
written. `deno test -A tests/unit/server/colmap_poses.test.ts` — 27 passed.

**But the reconstruction was degenerate: 3 of 17 images registered, 1
triangulated point.** That is a capture problem, not a tool problem. The
keyframes in `scans/sessions/sess-a7e2f642-…` are a dim room shot at 720×960,
and COLMAP found only ~50–330 SIFT features per frame — too few, and too poorly
distributed, to establish a baseline. Note the images are *below*
`COLMAP_MAX_IMAGE_SIZE` (1600), so no downscaling was involved; the frames are
simply dark and low-texture.

So COLMAP being installed does not by itself make the gimbal grid-capture path
produce a usable model. The next thing to fix is capture quality — brighter
scene, more texture, real translation between shots — not the solver. A run
that registers a handful of images out of many still reports `status: "ok"`;
read `registeredImages` against `frameCount` in the manifest before trusting a
result.
