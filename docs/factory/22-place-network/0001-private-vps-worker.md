> **Type:** Infra + Backend
> **Wave:** 22-place-network
> **Branch:** `feat/vps-worker`
> **Commit style:** `feat(vps-worker): summary`
> **Design:** [ADR 0018](../../adr/0018-place-network-and-visual-localization.md), decisions 7 and 8;
> [OpenVPS pilot](../../pipelines/openvps.md), stage 2 (the service column)
> **Dependencies:** None in this wave. Needs this PC's RTX 4080 and the downloads the owner approves first (wave README,
> decision 1).

## Goal

Run OpenVPS MapLocalizer and the HLOC build scripts at the pinned `dd8df87`, with ADR 0018's five patches, on this PC's
NVIDIA RTX 4080 laptop GPU, behind one small service that only the Scan server reaches, at `VPS_WORKER_URL`. Give the
server the client, the health check and the skip contract that 0002, 0003 and 0005 call.

## Non-goals

- Do not register a job type, write a `VpsMapRevision` or add a Scan server route (0002 to 0005).
- Do not deploy MapBuilder's web service (`mapbuilder/Backend`, `mapbuilder/Frontend`), MapAligner or FusionAuth, and do
  not use the upstream `docker-compose.yaml`.
- Do not push the worker image anywhere or add it to `.github/workflows/docker-publish.yml`.
- Do not download anything before the owner approves the list (Subtask 1).
- Do not add a Scan server setting besides `VPS_WORKER_URL` (`VPS_LOCALIZE` is 0005's).

## Pinned conventions

- **ADR 0001** ([reuse the existing domain model](../../adr/0001-reuse-existing-domain-model.md)). The precedent is the
  off-box 4D worker, copied in shape: `subsystems/4d-capture/` (own `package.json`, Node built-ins only, `npm run stub`,
  `npm test` with no GPU) and its server half, `server/person4d/person_4d.ts` (knobs resolved once, `opts ?? env ??
  default`; a `_fetch` seam; never throws; unset or unreachable is `skipped` with a remediation). The health check is a
  `service` row in `serviceProbes` (`server/capabilities.ts`), beside `fdanyone-host`. Searched first: no HLOC, retrieval
  or VPS code exists in `server/`, `src/` or `subsystems/` (ADR 0018 fact 5). New: one setting and one connection.
- **`VPS_WORKER_URL`**: an `http(s)` URL; trailing slashes stripped; one with a user name or password is refused. The
  capability row prints its origin only (`serviceOrigin`). No worker token (Q2).
- **Pin**, written once in `subsystems/vps-worker/pin.json` and reported by `/health`: OpenVPS
  `dd8df87d756e1417a66d4ea76c19c18cb02d8812`; HLOC at the commit Q1 settles; `pycolmap==3.13` and `torch==2.4.1`, as both
  upstream Dockerfiles install. `VPS_WORKER_PIN` in `server/vps/vps_worker.ts` holds the same values.
- **The five patches** (decision 7), unified diffs against the pin in `subsystems/vps-worker/patches/`, applied by
  `scripts/prepare.mjs` with `git apply --check`, then `git apply`:

| Id | Change | Upstream files at the pin |
|---|---|---|
| `inliers` | Each answer gains `quality`, one entry per `poses[]` entry: `{ inliers, reprojectionErrorPx, matches }`, the RMS over the PnP inliers. Today `ret["num_inliers"]` only picks a cluster and rejects below `kMinNumInliers = 20`. | `maplocalizer/server/hloc_localizer.py` (`localize`, `pose_from_cluster`), `maplocalizer/server/base_localizer.py` (`LocalizationResult`), `maplocalizer/server/main.py` (the response), `maplocalizer/server/oscp/geoposeprotocol_ext.py` (`GeoPoseResponseExtended`) |
| `no-anchor-no-geopose` | An answer with no `geoposes` has `"geopose": null`. Today `main.py` passes `None` and the constructor replaces it with `GeoPose()`, 0°, 0°, 0 m. | `maplocalizer/server/main.py`, `maplocalizer/server/oscp/geoposeprotocol_ext.py` (`__init__`, `fromJson`) |
| `transform-keeps-scale` | Saving a transform keeps the keys it does not set (`coord_scale`, `frame_ref`, `metric_alignment`). Today `saveHlocTransform` writes only `latitude`, `longitude`, `height`, `matrix`. | `mapbuilder/Backend/src/transform.ts` |
| `reload-on-transform-change` | A loaded map whose `transform.json` changed on disk (mtime or size) re-reads it before it answers. Today `load_map_core` returns early for a loaded map. | `maplocalizer/server/main.py` (`load_map_core`) |
| `retrieval-consistent` | A build whose config names a retrieval conf writes `global_features.h5` whatever its pairs strategy (today only `from_retrieval` does), and `load_map` turns retrieval off for a map without the file instead of failing at its first query. | `mapbuilder/scripts_mapping/hloc_build_map.py`, `maplocalizer/server/hloc_localizer.py` (`load_map`) |

  Revised by the owner on 2026-11-30 (Q3, Q4): `transform-keeps-scale` is dropped and `triangulate-from-prior` is the
  fifth patch, after `retrieval-consistent`. As written, `no-anchor-no-geopose` changes only
  `maplocalizer/server/oscp/geoposeprotocol_ext.py`. `pin.json` holds the list and each patch's files.

- **The service**, `subsystems/vps-worker/server/service.mjs` (Node ≥ 22, no dependencies), is the only listener the
  container publishes. `:rev` matches `/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/` (no dot: MapLocalizer names a map by its folder's
  `Path.stem`, which stops at one); `:session` matches `/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/`. Any request with an `Origin`
  header is 403 and no CORS header is ever sent; a `POST` that is not `application/json` is 415; a digest that does not
  match its bytes is 400. Errors are `{ error }`, with every path and `kf-NNNNN.jpg` name removed (`scrubPaths`' rules,
  `server/register/sfm_workspace.ts`).

```
GET    /health                                   VpsWorkerHealth
PUT    /maps/:rev/inputs/:model                  cameras.bin | images.bin | points3D.bin, octet-stream, ≤ 64 MiB
PUT    /maps/:rev/inputs/images/:session/:file   one keyframe, image/jpeg, /^kf-\d+\.jpg$/, ≤ 16 MiB
POST   /maps/:rev/build                          BuildRequest → 202 { attached: false } | 200 { attached: true }
GET    /maps/:rev                                MapStatus
GET    /maps/:rev/files                          MapFiles (status ok only)
GET    /maps/:rev/files/:name                    one MapFileName
POST   /maps/:rev/localize                       OSCP request, forwarded unchanged with X-OpenVPS-Map-Id: :rev
DELETE /maps/:rev                                stop its build, unload it, remove its folder → { removed: boolean }
```

- **Build.** A second submit of a running or finished `:rev` re-attaches; one that ended `error` or `skipped` runs again.
  Children get an argument array and `shell: false`, never `exec` (ADR 0018 fact 6: MapBuilder hands an uploaded name to
  `bash -c`). Stages: `py/prior_to_text.py` (the text model `hloc_build_map.py`'s `from_poses` branch reads, its lines
  117-127); `hloc_generate_config.py`, its four required paths and `--feature_conf superpoint_aachen --matcher_conf
  superpoint+lightglue --retrieval_conf netvlad --pairs_strategy from_poses`; `hloc_build_map.py`; then `transform.json` (`latitude`, `longitude`, `height`
  null, identity `matrix`), `status.json` and `build.json`. Not run: `stray_zip_extract.py`, `stray_to_colmap.py`,
  `colmap_model_filter_images.py`, `hloc_metric_alignment.py`: they assume a metric StrayScanner capture.
- **What stays.** When a build ends, however it ends, `:rev`'s folder keeps only the `MapFileName` files, as MapLocalizer
  loads them: `<MAPS_DIR>/<rev>/status.json`, `.../hlocMaps/<rev>/{config.yaml,transform.json,build.json}` and
  `.../hlocMaps/<rev>/hloc_reconstruction/` (the three `.bin` files and both `.h5`). Keyframes, the prior, `matches.h5`,
  pair lists and COLMAP's database are removed.
- **MapLocalizer** is the service's child, `python3 -m fastapi run server/main.py` on the loopback address and a port the
  container does not publish, with `debug=False` (debug writes the query image to disk, `hloc_localizer.py` lines 764-783),
  `maxLoadedMaps=3` (the three-map candidate limit; adopted, not measured) and `uploadsDir` = `MAPS_DIR`.
- **Network.** The container publishes only the service's port, on `LISTEN_HOST` (default: the loopback address). If the
  Scan server is on another host, `LISTEN_HOST` is this PC's tailnet address and a tailnet or firewall rule admits only it.
  Revised by the owner on 2026-11-30 (Q2, Q6): the container publishes no port; it is on a private Docker network that
  only the Scan server's container joins, and `LISTEN_HOST` is `0.0.0.0` inside it.
- **Worker settings**, the subsystem's own (as 4d-capture has `PORT` and `LISTEN_HOST`), not the Scan server's: `PORT`
  (9050), `LISTEN_HOST`, `MAPS_DIR` (`work/maps`), `OPENVPS_DIR` and `HLOC_DIR` (the pinned clones under `work/`), `PYTHON`
  (`python3`), `STUB_MODE` (`1`, or `--stub`). The image keeps this subsystem at `/app/vps-worker`.
- **Licence fence (decision 8).** The only build profile is `superpoint_aachen` + `superpoint+lightglue` + `netvlad`; other
  features or matchers are 400, naming the field, `superglue` (upstream's default matcher, research-only weights) included.
  Weights and pinned clones live under the gitignored `subsystems/vps-worker/work/`. The image is built on this PC and never
  pushed or given to anyone. `/health` says `licence.superpoint: 'non-commercial-research'` and the capability row repeats
  it. The choice is revisited before any shared or commercial deployment.
- **Skip contract** (`server/vps/vps_worker.ts`). Unset, invalid or not answering `/health` is `skipped` with
  `VPS_WORKER_REMEDIATION`; another pin, a missing patch or profile is an error (`workerPinProblem`). A skipping job writes
  status `completed`, an artifact whose type ends `-skip` with `skippedReason` and `remediation`, and a result matching
  `SKIP_RESULT_RE` (`src/shared/capture-review.ts`).

## Before implementation

- ADR 0018 (facts 5 and 6, decisions 6 to 10); `docs/pipelines/openvps.md` (stage 2, Pilot acceptance).
- `subsystems/4d-capture/README.md` and `subsystems/4d-capture/server/service.mjs`; `server/person4d/person_4d.ts`;
  `server/capabilities.ts` (`serviceProbes`, `probeServiceHealth`); `tests/unit/server/wp-runners-capabilities.test.ts`.
- Upstream at the pin, read only: `maplocalizer/server/` (`main.py`, `hloc_localizer.py`, `base_localizer.py`, `env.py`,
  `oscp/`), `maplocalizer/Dockerfile`, `mapbuilder/scripts_mapping/`, `mapbuilder/Backend/src/transform.ts`, `README.md`.

## Open questions & answers

- Q1: Which HLOC commit? The upstream README's setup runs three `git checkout` lines in a row (`abb2520`, `2e2a551`,
  `c13273b`), so the last wins; `maplocalizer/README.md` pins `abb252080282…`, which the top README marks as for
  pycolmap ≤ 3.11; both upstream Dockerfiles install `pycolmap==3.13`, which the top README pairs with `c13273b`. ADR 0018
  records only `openvps@dd8df87`. — A: HLOC is pinned at `c13273bd0ecc2917a35910fd843712a1c6243193`, and OpenVPS stays
  at `dd8df87d756e1417a66d4ea76c19c18cb02d8812`. pycolmap 3.13 and torch 2.4.1 are pinned too. All four are in
  `pin.json` and `VPS_WORKER_PIN` (decided by owner, 2026-11-30).
- Q2: What enforces "reachable only from the Scan server"? MapLocalizer has no auth, allows every CORS origin and has GET
  admin routes (`/load_map/{id}`, `/unload_map/{id}`); ADR 0018 adds no worker credential, where the 4D worker has
  `FDANYONE_TOKEN`. — A: network placement, and no worker token. For the pilot the worker has its own container, on a
  private Docker network (`internal: true`) that only the Scan server's container joins; it publishes no port, and its
  image is built locally and never pushed. Inside it the service listens on `0.0.0.0:9050`, which only that network
  reaches, and MapLocalizer stays on the container's loopback address. The Scan server's `VPS_WORKER_URL` is
  `http://vps-worker:9050`. `subsystems/vps-worker/docker/compose.yaml` declares both containers; since the host reaches
  nothing on an internal network, the subsystem README says how the Scan server's container is started on it (decided by
  owner, 2026-11-30).
- Q3: `transform-keeps-scale` fixes `mapbuilder/Backend/src/transform.ts`, the only code that drops the scale keys, which
  runs only in MapBuilder's web service, which decision 7 does not deploy. — A: dropped, since MapBuilder's web service
  is not deployed. The patches, per ADR 0018 decision 7 as revised, are in this order: `inliers`, `no-anchor-no-geopose`,
  `reload-on-transform-change`, `retrieval-consistent`, `triangulate-from-prior`. "Unload and delete a map" is the
  service's own `DELETE /maps/:rev`, not an upstream patch: it calls MapLocalizer's unload on the container's loopback
  address, then removes the folder (decided by owner, 2026-11-30).
- Q4: Upstream `hloc_build_map.py` builds with `reconstruction.main(..., camera_mode=CameraMode.SINGLE)`: a fresh solve
  that uses the prior only for pairs and re-estimates one shared camera, so it cannot keep the prior's camera ids,
  intrinsics, distortion and poses, which stage 2 requires and 0002 checks. — A: yes. `triangulate-from-prior` is the
  fifth patch (`patches/0005-triangulate-from-prior.patch`), per ADR 0018 decision 7 as revised, and the build passes
  `--build_mode triangulate` (decided by owner, 2026-11-30).
- Q5: NetVLAD is the pin's default and only working retrieval (upstream README: DIR's weights are gone). ADR 0018 decides
  features and matcher, not retrieval, and NetVLAD's weights have no licence review. — A: NetVLAD's weights come from the
  MIT-licensed NetVLAD project (github.com/Relja/netvlad), mirrored by HLOC (decided by owner, 2026-11-30).
- Q6: Does the pilot's Scan server run on this PC or on another host? — A: on this PC. The Scan server and the worker both
  run in containers here, as Q2 answers (decided by owner, 2026-11-30).
- The base image (added 2026-11-30): — A: upstream's, `nvidia/cuda:12.9.1-cudnn-devel-ubuntu24.04`; the owner approved
  those downloads (decided by owner, 2026-11-30).

- Q: How were the live checks run without building the Scan server's own image, whose downloads were not part of the
  approved list? — A (2026-11-30):
  - The compose file's worker ran alone on its internal network (`up -d vps-worker`).
  - From the host, port 9050 does not connect.
  - From a container on that network, `/health` answers with the RTX 4080, the pins, the five patch ids and the licence;
    MapLocalizer's port 9051 refuses; and a request with an `Origin` header is 403.
  - The capability row was read from the Scan server running on this PC, against a second copy of the worker published
    on `127.0.0.1` only. Once the 30 s capability cache had expired, it read "answered on NVIDIA GeForce RTX 4080 Laptop GPU,
    0 of 3 maps loaded; SuperPoint weights: non-commercial-research licence".
  - `py/test_patches.py` passed 14 of 14 in the rebuilt image.
- Q: Is every Python dependency held? — A (2026-11-30): HLOC's requirements name LightGlue by git URL with no commit, so
  `docker/Dockerfile` holds it at `5a650c444718caffc2669dc0094cde908f42dd73`, the commit the image was first built and
  tested with. `fastapi[standard]` brings in sentry-sdk and OpenTelemetry, which reach nothing from the internal network.

## Files impacted

- New: `subsystems/vps-worker/` — `README.md`, `package.json` (`serve`, `stub`, `test`), `.gitignore` (`work/`,
  `node_modules/`), `pin.json`, `patches/0001-inliers.patch` to `0005-triangulate-from-prior.patch` (five, in `pin.json`'s
  order: Q3 and Q4), `scripts/prepare.mjs`, `server/{service,build,localizer,stub}.mjs`,
  `py/{prior_to_text,conf_report,test_patches}.py`, `docker/Dockerfile`, `docker/compose.yaml` (Q2 and Q6),
  `test/{service,build,fence}.test.mjs`.
- New: `server/vps/vps_worker.ts`, `tests/unit/server/vps_worker.test.ts`.
- Changed: `server/capabilities.ts` (the `vps-worker` row; the header's "three network dependencies"),
  `tests/unit/server/wp-runners-capabilities.test.ts`, `.env.example`, `deploy/cscan.env.example`, `README.md` ("Settings
  the server reads"; the project structure), `docs/pipelines/openvps.md` (stage 2 names the subsystem),
  `.github/workflows/subsystem-tests.yml` (a `vps-worker` job), `docs/factory/atlas.html` (0001's badge).

## Schema required

```ts
// server/vps/vps_worker.ts
export type VpsWorkerConfig = { ok: true; url: string } | { ok: false; skippedReason: string; remediation: string }
export interface VpsWorkerHealth {
  status: 'ok'; service: 'vps-worker'; stub: boolean
  upstream: { openvps: string; hloc: string }                        // full commits, as pin.json
  patches: string[]                                                  // applied ids, in pin.json's order
  profiles: Array<{ features: string; matcher: string; retrieval: string | null }>
  licence: { superpoint: 'non-commercial-research' }
  localizer: { ready: boolean; loadedMaps: number; maxLoadedMaps: number }   // a count, never the map ids
  gpu: { cuda: boolean; name: string | null }
}
// The worker's wire shapes, which 0002 and 0003 use
export type MapFileName = 'config.yaml' | 'transform.json' | 'build.json' | 'cameras.bin' | 'images.bin'
  | 'points3D.bin' | 'features.h5' | 'global_features.h5'
export interface BuildRequest {
  images: Array<{ name: string; sha256: string }>    // '<sessionId>/kf-NNNNN.jpg', as the prior's images.bin names it
  model: Array<{ name: 'cameras.bin' | 'images.bin' | 'points3D.bin'; sha256: string }>
  features: 'superpoint_aachen'; matcher: 'superpoint+lightglue'; retrieval: 'netvlad'; pairs: 'from_poses'
}
export interface MapStatus {
  status: 'receiving' | 'running' | 'ok' | 'error' | 'skipped'; progress: number; error?: string; remediation?: string
  stage: 'prior' | 'features' | 'pairs' | 'matches' | 'model' | 'retrieval' | 'publish' | null
}
export interface MapFiles { files: Array<{ name: MapFileName; bytes: number; sha256: string }> }
export interface WorkerBuildRecord extends Pick<VpsWorkerHealth, 'upstream' | 'patches'> {   // build.json
  features: string; matcher: string; retrieval: string | null; pairs: string; elapsedMs: number
  preprocessing: { features: Record<string, unknown>; retrieval: Record<string, unknown> | null }  // HLOC's own confs
  counts: { images: number; registered: number; points3D: number }
}
export interface LocalizeQuality { inliers: number; reprojectionErrorPx: number; matches: number }  // answer.quality[i]
```

## Definition of Done

- [x] `npm run stub --prefix subsystems/vps-worker` serves every route with no GPU, Python or weights.
- [x] On this PC the image builds from the pinned, patched tree and sees the GPU, and the Scan server's capability report
  shows `vps-worker` reachable.
- [x] The subsystem README states the pin, the patches and their files, what is not deployed, the licence fence, the setup
  on this PC and a confidence table, as `subsystems/4d-capture/README.md` does.

## Tests

- [x] `tests/unit/server/vps_worker.test.ts`: unset, non-http(s) and user-info URLs give the skip or refusal with the
  remediation; a trailing slash is stripped; `fetchWorkerHealth` makes a refused connection a skip and a 500 or malformed
  body an error, and never throws; `workerPinProblem` names another commit, a missing patch and a missing profile;
  `VPS_WORKER_PIN` equals `pin.json`.
- [x] `wp-runners-capabilities.test.ts`: unset, the row is not found and has a remediation; versions off makes no request;
  versions on asks `<url>/health` with no `Authorization` header, and the detail names stub mode or the GPU and the
  licence; the row prints an origin only.
- [x] `subsystems/vps-worker/test/service.test.mjs` (stub): each route's shape; `Origin` is 403; a bad `:rev`, `:session`,
  name, size or digest is 400 or 413; a second submit re-attaches; `DELETE` is idempotent; `superglue` is 400.
  `test/build.test.mjs` (fake spawn): argument arrays, `shell: false`, stage order, the kept files after success, error
  and cancel, a scrubbed error.
- [x] `test/fence.test.mjs`: no `.pth`, `.pt`, `.ckpt`, `.mat`, `.onnx` or `.safetensors` file outside `work/`; no
  workflow names the image; `docker/Dockerfile` copies only `maplocalizer/` and `mapbuilder/scripts_mapping/`, sets
  `debug=False` and names none of `mapbuilder/Backend`, `mapbuilder/Frontend`, `mapaligner`, FusionAuth; `pin.json` lists the
  five ids with their upstream files.
- [x] `py/test_patches.py`, in the container: `quality` per pose; `"geopose": null` with no anchor; a changed
  `transform.json` reloads; a map with no `global_features.h5` loads with retrieval off.

```
npm run typecheck:server
node --test tests/unit/server/vps_worker.test.ts tests/unit/server/wp-runners-capabilities.test.ts
npm run test:server
npm test --prefix subsystems/vps-worker
python3 -B -m unittest discover -s /app/vps-worker/py -p 'test_*.py'   # on this PC, in the worker container
```

## Acceptance Criteria

- [x] Given `VPS_WORKER_URL` unset, `GET /capabilities` shows the `vps-worker` row not found, with the remediation.
- [x] Given the worker on this PC, `GET /capabilities?versions=1` on the Scan server shows the row reachable, naming the
  RTX 4080 and the SuperPoint licence. **Needs this PC.**
- [x] The pinned clone's `HEAD` is `dd8df87d756e1417a66d4ea76c19c18cb02d8812`, and every patch passes `git apply --check`.
- [x] The service does not answer a host other than the Scan server's, and MapLocalizer answers nothing outside the
  container. **Needs this PC.**

## Risks / potential issues

- **Risk:** 12 GiB of GPU memory, and each loaded map holds its own SuperPoint, LightGlue and NetVLAD models
  (`HlocLocalizer.load_map`). — **Mitigation:** measure three resident maps, record it in the README, and lower
  `maxLoadedMaps` if they do not fit.
- **Risk:** the identity `transform.json` makes each answer's `frame_ref.coord_scale` claim a metre per map unit, which is
  false. — **Mitigation:** the server reads only `pose` and `quality`, applies the revision's own fit (0003), and never
  forwards a worker answer.
- **Risk:** a `LISTEN_HOST` off the loopback address with no firewall rule exposes an unauthenticated service. —
  **Mitigation:** loopback by default; the setup makes the rule a step, and an acceptance criterion checks it.

## Subtasks

1. [x] List every download (base image, apt and pip packages, OpenVPS and HLOC at the pin with submodules, SuperPoint,
   LightGlue and NetVLAD weights) with its source and size. The owner approves it before anything is fetched.
2. [x] `pin.json`, the five patches and `scripts/prepare.mjs` (clone into `work/`, check the commit, apply the patches).
3. [x] The service, stub mode, their tests, and `docker/Dockerfile` (upstream's MapLocalizer one, plus Node and
   `mapbuilder/scripts_mapping/`).
4. [x] `server/vps/vps_worker.ts`, the capability row, the env templates (`VPS_WORKER_URL`, commented, empty, with a line
   saying the map jobs skip unset and the worker must answer the Scan server alone) and the README row.
5. [x] On this PC: check that `nvidia-smi` reports CUDA 12.9 or later (the base image
   `nvidia/cuda:12.9.1-cudnn-devel-ubuntu24.04` needs it), build the image, run it with the GPU, run `py/test_patches.py`,
   and check the row from the Scan server.
6. [x] Docs: the subsystem README, `docs/pipelines/openvps.md`, the README project structure, the atlas badge.
