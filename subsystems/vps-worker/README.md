# VPS worker

The private OpenVPS worker of Companion Scan's Place network ([ADR 0018](../../docs/adr/0018-place-network-and-visual-localization.md),
decisions 7 and 8; wave 22 [ticket 0001](../../docs/factory/22-place-network/0001-private-vps-worker.md)). It builds a visual
map of a Place from Scan's own keyframes and sparse model, and localizes camera images against it. Inside, it is
[OpenVPS](https://github.com/OpenArCloud/openvps) MapLocalizer and the [HLOC](https://github.com/cvg/Hierarchical-Localization)
build scripts at a pinned commit, patched, on this PC's NVIDIA GPU. Outside, it is one small Node service, which only the
Scan server reaches, at `VPS_WORKER_URL`.

```
GET    /health                                   the pin, the profile, the licence, the localizer, the GPU
PUT    /maps/:rev/inputs/:model                  cameras.bin | images.bin | points3D.bin, application/octet-stream, ≤ 64 MiB
PUT    /maps/:rev/inputs/images/:session/:file   one keyframe, image/jpeg, kf-NNNNN.jpg, ≤ 16 MiB
POST   /maps/:rev/build                          BuildRequest → 202 { attached: false } | 200 { attached: true }
GET    /maps/:rev                                MapStatus: receiving | running | ok | error | skipped, progress, stage
GET    /maps/:rev/files                          the map's files with their sizes and sha256, once it is ok
GET    /maps/:rev/files/:name                    one of them
POST   /maps/:rev/localize                       an OSCP GeoPose request, forwarded unchanged with X-OpenVPS-Map-Id: :rev
DELETE /maps/:rev                                stop its build, unload it, remove its folder → { removed: boolean }
```

The shapes are the ticket's Schema, and `server/vps/vps_worker.ts` holds them for the Scan server.

- `:rev` matches `^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$`, with no dot: MapLocalizer names a map by its folder's stem, which stops
  at one. `:session` matches `^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`, and a keyframe is `kf-<number>.jpg`.
- A request with an `Origin` header comes from a browser and is 403. No answer carries a CORS header.
- A POST that is not `application/json` is 415, and so is an upload of the wrong type. A body over its limit is 413. A bad
  id, session or name is 400, and so is a build request whose sha256 values do not match the uploaded bytes.
- Errors are `{ error }`, with every path and keyframe name removed: the rules of `scrubPaths`
  (`server/register/sfm_workspace.ts`), copied into `server/build.mjs` and held equal to it by
  `tests/unit/server/vps_worker.test.ts`.
- A second submit of a running or finished map re-attaches. One that ended `error` or `skipped` runs again, once its inputs
  are uploaded again. A built map does not change: its inputs are 409.
- A localize of a map that is not built here is 409, not 404: the Scan server takes a 404 as "no answer".
- `DELETE` is idempotent: a map the worker does not hold is `{ removed: false }`. A MapLocalizer that does not unload the
  map keeps it, with a 502, so the Scan server asks again.

## What a build does

The Scan server uploads the prior (Scan's sparse COLMAP model) and the keyframes it registers, then submits a
`BuildRequest` that lists each with its sha256. The service checks every digest, removes anything the request does not
list, and runs the stages. Each child gets an argument array and `shell: false`, never `exec`: MapBuilder hands an
uploaded name to `bash -c` (ADR 0018 fact 6).

| Stage | What runs |
|---|---|
| `prior` | `py/prior_to_text.py --input_dir <rev>/input/prior --output_dir <rev>/input --image_dir <rev>/input/images`: the text model that `hloc_build_map.py`'s `from_poses` branch reads (its lines 117-127). Then `hloc_generate_config.py` with its four paths, `--feature_conf superpoint_aachen --matcher_conf superpoint+lightglue --retrieval_conf netvlad --pairs_strategy from_poses`, and `--build_mode triangulate` (the `triangulate-from-prior` patch). |
| `features`, `pairs`, `matches`, `model`, `retrieval` | `hloc_build_map.py --config_file <rev>/hlocMaps/<rev>/config.yaml`. The stage is read from what it prints. |
| `publish` | `py/conf_report.py` (HLOC's own confs, which go into `build.json`), then `transform.json` (no anchor: `latitude`, `longitude` and `height` null, identity `matrix`), `build.json` and `status.json`. |

Python runs with `-u` and `-B`. Not run: `stray_zip_extract.py`, `stray_to_colmap.py`, `colmap_model_filter_images.py` and
`hloc_metric_alignment.py`, which assume a metric StrayScanner capture.

**What stays.** However a build ends, the map's folder then keeps only what MapLocalizer loads:

```
<MAPS_DIR>/<rev>/status.json
<MAPS_DIR>/<rev>/hlocMaps/<rev>/config.yaml, transform.json, build.json
<MAPS_DIR>/<rev>/hlocMaps/<rev>/hloc_reconstruction/cameras.bin, images.bin, points3D.bin, features.h5, global_features.h5
```

Keyframes, the prior, `matches.h5`, pair lists and COLMAP's database are removed. After an error, a skip or a stop,
`status.json` alone stays, so MapLocalizer indexes no half-built map. A missing pinned script, HLOC clone or helper, and a
Python that cannot start, are `skipped` with the fix; a child that fails is `error` with the end of its output, every path
removed. The records live in memory and are read back from these folders at start, so a restart keeps every finished map.

## The pin

Written once in [`pin.json`](pin.json), reported by `/health`, and held equal to `VPS_WORKER_PIN` in
`server/vps/vps_worker.ts` by the Scan server's tests.

| | |
|---|---|
| OpenVPS | `dd8df87d756e1417a66d4ea76c19c18cb02d8812` |
| HLOC | `c13273bd0ecc2917a35910fd843712a1c6243193` (owner, 2026-11-30: the last of the three `git checkout` lines of upstream's README, and the one it pairs with pycolmap 3.13) |
| pycolmap | 3.13 |
| torch | 2.4.1 |
| LightGlue | `5a650c444718caffc2669dc0094cde908f42dd73`, held in `docker/Dockerfile`: HLOC's requirements name it by git URL with no commit, so the image holds it at the one it was first built and tested with |
| Base image | `nvidia/cuda:12.9.1-cudnn-devel-ubuntu24.04`, upstream's (owner approved the downloads, 2026-11-30) |

`/health` reports `pin.json` as the image carries it. `scripts/prepare.mjs` makes the clones the image is built from: it
refuses a clone whose `HEAD` is not the pin and a patch that does not pass `git apply --check`, so an image built from
`work/` carries both. `py/test_patches.py` checks the patches' effects inside the container.

## The patches

ADR 0018 decision 7, as revised (owner, 2026-11-30): unified diffs in `patches/`, applied in this order by
`scripts/prepare.mjs` with `git apply --check`, then `git apply`.

| Id | What it changes | Upstream files at the pin |
|---|---|---|
| `inliers` | Each answer gains `quality`, one entry per `poses[]` entry: `{ inliers, reprojectionErrorPx, matches }`, the RMS over the PnP inliers. | `maplocalizer/server/hloc_localizer.py`, `base_localizer.py`, `main.py`, `oscp/geoposeprotocol_ext.py` |
| `no-anchor-no-geopose` | An answer with no `geoposes` has `"geopose": null`, not a GeoPose at 0°, 0°, 0 m. | `maplocalizer/server/oscp/geoposeprotocol_ext.py` |
| `reload-on-transform-change` | A loaded map whose `transform.json` changed on disk (mtime or size) re-reads it before it answers. | `maplocalizer/server/main.py` |
| `retrieval-consistent` | A build that names a retrieval conf writes `global_features.h5` whatever its pairs strategy, and `load_map` turns retrieval off for a map without the file. | `mapbuilder/scripts_mapping/hloc_build_map.py`, `maplocalizer/server/hloc_localizer.py` |
| `triangulate-from-prior` | `build_mode: triangulate` runs HLOC's `triangulation.main` with the prior as its reference model, so the map keeps the prior's camera ids, intrinsics, distortion and poses. | `mapbuilder/scripts_mapping/hloc_build_map.py`, `hloc_generate_config.py` |

Two items of the earlier list are not patches. `transform-keeps-scale` is dropped: it fixed
`mapbuilder/Backend/src/transform.ts`, which runs only in MapBuilder's web service, and that is not deployed. "Unload and
delete a map" is this service's own `DELETE /maps/:rev`: it stops the map's build, calls MapLocalizer's `/unload_map/{id}`
on the container's loopback address, then removes the folder.

## What is not deployed

From OpenVPS the image takes only `maplocalizer/` and `mapbuilder/scripts_mapping/` (and its licence). MapBuilder's web
service (`mapbuilder/Backend`, `mapbuilder/Frontend`), MapAligner and FusionAuth are not deployed, and upstream's
`docker-compose.yaml` is not used. `test/fence.test.mjs` reads the Dockerfile and fails if that changes.

## Licence fence

| Part | Licence |
|---|---|
| SuperPoint's weights (`superpoint_v1.pth`, from HLOC's `SuperGluePretrainedNetwork` submodule) | **Non-commercial research only** |
| LightGlue | Apache-2.0 (ADR 0018 decision 8) |
| NetVLAD's weights (VGG16-NetVLAD-Pitts30K) | MIT: the [NetVLAD project](https://github.com/Relja/netvlad), mirrored by HLOC (owner, 2026-11-30) |
| OpenVPS | MIT |

So:

- the only build profile is `superpoint_aachen` + `superpoint+lightglue` + `netvlad`, with `from_poses` pairs. Any other
  features, matcher, retrieval or pairs is 400, naming the field, and `superglue`, upstream's default matcher, whose weights
  are licensed for research only, by name;
- weights and the pinned clones live under the gitignored `work/` and in the image, never in the repo;
- the image is built on this PC and never pushed, tagged for a registry or given to anyone. No workflow builds it;
- `/health` says `licence.superpoint: 'non-commercial-research'`, and the Scan server's capability row repeats it.

The choice is revisited before any shared or commercial deployment (ADR 0018 decision 8).

## Who reaches it

MapLocalizer has no auth, allows every CORS origin and has GET admin routes. The service adds no credential (Q2): the
network is the access control. For the pilot (owner, 2026-11-30), the Scan server and the worker both run in containers on
this PC ([`docker/compose.yaml`](docker/compose.yaml)):

- the worker's container is on a private Docker network, `vps-private`, declared `internal: true`, which only the Scan
  server's container joins. It publishes no port;
- inside it the service listens on `0.0.0.0:9050`, which only that network reaches, and MapLocalizer on the container's
  own loopback address, `127.0.0.1:9051`;
- the Scan server's `VPS_WORKER_URL` is `http://vps-worker:9050`.

An internal network gives the host no way in, so nothing on this PC outside the two containers reaches the worker, the
browser and `curl` included. The Scan server's container also joins the default network, to publish its own port.

## Setup on this PC

1. Check the driver: `nvidia-smi` must report CUDA 12.9 or later, which the base image needs. Docker Desktop runs GPU
   containers through WSL 2.
2. Make the pinned, patched clones under `work/`: `node subsystems/vps-worker/scripts/prepare.mjs` (`--check` verifies
   them and changes nothing).
3. Build and start both containers, from the repo root:

   ```bash
   docker compose -f subsystems/vps-worker/docker/compose.yaml up -d --build
   ```

   The worker's image takes its weights at build time and has no network at run time. It is about 10.9 GB compressed
   and 20 GB unpacked; its first build took about 18 minutes, and a rebuild after a change to this subsystem's code takes
   2 to 5 s. The worker gets 4 GB of shared memory (`shm_size`): in Docker's default 64 MiB, HLOC's matching dies with a
   bus error. The Scan server starts with empty `scans` and `worlds` volumes; replace them with bind mounts of an existing
   data folder to use its Places.
4. Check the worker from the Scan server's container, which is the only place that reaches it:

   ```bash
   docker compose -f subsystems/vps-worker/docker/compose.yaml exec scan \
     node -e "fetch('http://vps-worker:9050/health').then((r) => r.json()).then((h) => console.log(h))"
   ```

   Then open `http://127.0.0.1:8000/capabilities?versions=1`: the `vps-worker` row is reachable, and names the GPU and the
   SuperPoint licence.
5. Run the patches' tests in the worker's container:

   ```bash
   docker compose -f subsystems/vps-worker/docker/compose.yaml exec vps-worker \
     python3 -B -m unittest discover -s /app/vps-worker/py -p 'test_*.py'
   ```

**An existing Scan server container** joins the network instead of the `scan` service: start the compose file's worker
alone (`up -d vps-worker`), recreate the Scan server's container with `-e VPS_WORKER_URL=http://vps-worker:9050`, as its
environment is fixed at creation, then `docker network connect vps-private <its name>`.

**GPU memory, measured on this PC (2026-11-30).** The RTX 4080 laptop GPU has 12 GiB, and each loaded map holds its own
SuperPoint, LightGlue and NetVLAD models (`HlocLocalizer.load_map`). One loaded map adds 630 MiB, and three use 3486 MiB;
a query peaks at 2174 MiB of tensors. So the three resident maps of `MAX_LOADED_MAPS` (`server/localizer.mjs`) fit; the
limit itself is ADR 0018's three-map candidate limit, adopted, not measured. Loading a map takes 6.7 s, and a warm query
0.9 s.

## Diagnose a failed localization

1. Confirm the Scan server can reach its worker using [the configuration checks](../../tests/unit/server/vps_worker.test.ts).
2. Check the selected Place and map revision with [the map route tests](../../tests/unit/server/vps_map_routes.test.ts). A stale or deleted revision should be investigated before retrying a localization.
3. Compare [position results](../../tests/unit/server/vps_position.test.ts) against [indoor replay evidence](../../docs/testing/INDOOR_POSITION_REPLAY.md). Use [the paired-walk procedure](../../docs/paired-room.md) for manual alignment with floor marks.

## Stub mode and tests

```bash
npm run stub --prefix subsystems/vps-worker   # every route, with no GPU, no Python and no weights
npm test --prefix subsystems/vps-worker       # this subsystem's tests: stub mode and fakes, no GPU
```

Stub mode runs the real build orchestration with stand-ins for the Python children: the map it publishes is the uploaded
prior, copied, with placeholder feature files. Its localizer answers every query of a built map with the identity pose and
a fixed `quality`, and reads nothing from the image. `/health` says `stub: true`.

## Environment

The service's own settings, not the Scan server's (as `subsystems/4d-capture` has `PORT` and `LISTEN_HOST`). The image
sets the paths; the defaults are for a run outside it.

| Variable | Default | In the image | Purpose |
|---|---|---|---|
| `PORT` | `9050` | unset: `9050` | The service's port |
| `LISTEN_HOST` | `127.0.0.1` | `0.0.0.0` | Its address. Off the loopback address, only a private network may reach it: it takes no credential |
| `MAPS_DIR` | `work/maps` | `/app/vps-worker/work/maps`, a volume | The maps, one folder each; MapLocalizer's `uploadsDir` |
| `OPENVPS_DIR` | `work/openvps` | `/app/openvps` | The patched OpenVPS: `maplocalizer/` and `mapbuilder/scripts_mapping/` |
| `HLOC_DIR` | `work/hloc` | `/app/Hierarchical-Localization` | The HLOC clone, which `hloc_generate_config.py` checks |
| `PYTHON` | `python3` | unset: `python3` on PATH, the venv's (`/opt/venv`, Python 3.12.3) | The interpreter HLOC is installed in |
| `STUB_MODE` | `0` | unset: `0` | `1` (or `--stub`) answers every route with no GPU |

MapLocalizer is started as `python3 -u -B -m fastapi run server/main.py --host 127.0.0.1 --port 9051` from
`<OPENVPS_DIR>/maplocalizer`, with `uploadsDir`, `debug=False` (debug writes the query image to disk) and
`maxLoadedMaps=3` in its environment, which pydantic-settings puts before `server/.env`.

## Confidence levels

Read this before trusting anything above.

| Part | Status |
|---|---|
| The service: routes, the Origin refusal, 400, 409, 413 and 415, scrubbed errors, re-attach, retry, idempotent `DELETE`, a restart | **Verified** by `npm test` (`test/service.test.mjs`), in stub mode |
| A build's orchestration: argument arrays, `shell: false`, stage order, what stays after a success, an error and a stop | **Verified** with a fake spawn (`test/build.test.mjs`) |
| The fences in the files: no weights outside `work/`, no workflow builds the image, what the Dockerfile copies, `debug=False`, the patches against `pin.json`, the compose file's network | **Verified** (`test/fence.test.mjs`) |
| The Scan server's client, capability row and skip contract | **Verified** (`tests/unit/server/vps_worker.test.ts`, `wp-runners-capabilities.test.ts`) |
| The image, and the GPU inside it | **Verified on this PC** (2026-11-30): the image builds, and `/health` names the RTX 4080 |
| The patches' effects | **Verified on this PC**: `py/test_patches.py`'s 14 tests pass in the container |
| MapLocalizer as the service's child, and a real build through the service | **Run once on this PC**, end to end in the container: upload, build (18 s), files, localize (the answer has `quality`) and delete. No automated test here runs the real app or HLOC |
| Three resident maps in 12 GiB | **Measured**: 3486 MiB for three, and a query peaks at 2174 MiB (above) |
| The pilot's accuracy targets on a Place's own capture | **Not measured**: that is ticket 0003's gate |
| Nothing outside the private network reaches the service, and nothing outside the container reaches MapLocalizer | **Needs this PC**: the compose file says so, and the fence test reads it, but nothing has tried from outside |

## How the Scan server treats this service

`server/vps/vps_worker.ts` is its client. With `VPS_WORKER_URL` unset, invalid, or not answering `/health`, the map jobs
complete as skipped with `VPS_WORKER_REMEDIATION`, as every optional GPU tool does: a `<type>-skip` artifact with
`skippedReason` and `remediation`, and a result that reads `<job> skipped: <reason> — <remediation>`. A worker at another
commit, without a patch or without the profile is an error (`workerPinProblem`), never a skip: it is a fault to fix. The
capability report's `vps-worker` row prints the URL's origin only, and with `?versions=1` asks `/health` with no
`Authorization` header.
