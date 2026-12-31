# Test Infrastructure Guide — Companion-Scan

This guide details the test architecture, configuration, commands, and setups for testing the **Companion-Scan** project.

---

## 0. Where tests live

Three suites. The directory says which runner and which command own a test — that
separation once lived only in a hand-maintained file list, where it was invisible
and easy to break.

| Path | Runner | Command | What belongs here |
|---|---|---|---|
| `tests/*.spec.ts` | Playwright | `npm test` | Browser and API end-to-end specs. |
| `tests/unit/server/` | `node --test` | `npm run test:server` | Unit tests for server-side modules, and for the `src/` modules the server shares. Directory glob — adding a file needs no config change. `npm run typecheck:server` type-checks it, against Node's types. Until wave 18 this was `tests/unit/deno/`, on Deno. |
| `tests/unit/node/` | `node --test` | the `npm run test:*` scripts | Unit tests for browser-side modules that need DOM lib types (IndexedDB, canvas, `document`), and for scripts. `npm run verify` runs `npm run test:node`, which discovers every `tests/unit/node/*.test.ts` file. The other npm scripts select smaller sets for local runs. |

Four things to know before adding a test or moving one between them:

- **Playwright's default `testMatch` includes `*.test.ts`**, so it would try to
  run both unit directories. `playwright.config.ts` ignores `/unit\//` — at the
  top level *and* in each browser project, because a project-level `testIgnore`
  replaces the top-level value rather than merging with it.
- **Resolve repo paths from the repo root, not from the test module.** Tests
  that read source files or fixtures anchor on
  `new URL('../../../', import.meta.url)`. Using `import.meta.url` directly
  silently breaks on any move, and the failure reads as a missing fixture
  rather than a wrong base path.
- **An npm script that finds its tests by pattern goes through
  `scripts/run-tests.mjs`**, with the pattern in double quotes. It fails when no
  file matches. `node --test` alone reports `tests 0` and passes, as
  `npm run test:server` did on Windows. In the two suites it also fails a file
  that has not ended after 15 minutes, because one of its tests left a server or
  a child process running. It cannot stop a test in an endless loop, and it waits
  for a child process that still holds the test's output. A Python script goes
  through `scripts/python.mjs`, which finds Python 3 as `python3`, `python` or
  `py -3`.
  `tests/unit/node/npm_scripts.test.ts` holds the scripts to both.
- **A test that only macOS and Linux can run is skipped on Windows, with the
  reason in its `skip`.** That is one that runs a shell script or needs a file's
  mode. Windows makes a link to a file only for an administrator or with
  Developer Mode on (`noFileLinks` in `tests/support/links.ts`). It lets every
  account make a link to a folder, as a `junction`.

## 1. Commands

### Check device setup

Use Node 26 from the repository root.

- `npm run verify` runs the server and client unit suites, type checks, protocol and Python checks.
- `npm run coverage:device` reports line, branch and function coverage for the server and client modules named in `scripts/coverage-device.mjs`. Use the two reports to inspect Hub access, Portal sign-in, the server picker and queued scans. Browser and native code outside these modules needs separate testing.
- `npm run test:box` runs the API and Chromium mock suites against a local test server. Screenshots go to Playwright output by default. For a documentation refresh, run only the relevant specs with `SCAN_SCREENSHOT_DIR=docs/pipelines` for pipeline images or `SCAN_SCREENSHOT_DIR=docs/ui-flow` for mobile and desktop galleries. See `tests/support/pipeline-screenshot.ts`.
- Run `npm run device:preflight` against the chosen host before a hardware session. See [Device testing](DEVICE_TESTING.md) for the separate signed-in and camera checks.

### Reconstruct a room without a device

Use Node 26, the repository dependencies and a local COLMAP installation.
Choose a new directory in an existing parent. The first step refuses to overwrite a run.

```sh
run="$(mktemp -d)/room"
node scripts/test-virtual-room.mjs capture "$run"
node scripts/test-virtual-room.mjs depth "$run"
```

The first command renders 28 known views of a 5 × 4 × 2.6 m room, sends JPEGs to a temporary Scan server,
retries an upload, finalizes the session and compares the saved frames byte for byte. The server uses mock
semantic inference. COLMAP solves the photographs. The test uses the known camera centres to put the solve in
metres and check the residual after alignment, so the residual measures relative camera recovery. It does
not establish independently recovered scale or physical tracking accuracy.

The second command simulates 16-bit depth, checks a malformed attachment and retry, fuses the maps into
2 cm voxels and checks the distance from each point to the nearest known surface.
Read `geometry.json` and `depth/measurement.json` beside the outputs. Open `room-metric.gltf` or
`room-metric.glb` for the sparse solve and `room-depth.glb` for the combined point clouds.
The level camera path has limited floor and ceiling coverage. Do not infer a complete enclosure from a low
surface error.

For the optional Gaussian test, set `BRUSH_BIN` to a working Brush CLI on a GPU host. Run the finish step
where splat-transform can encode both SOG and compressed PLY. The run directory can be copied between
machines with the same checkout and dependencies.

```sh
node scripts/test-virtual-room.mjs train "$run"
node scripts/test-virtual-room.mjs finish "$run"
```

Training stages a copy with the simulated camera poses removed. Finishing checks both compressed files,
reads back the Gaussian layer in `room-layered.glb` and checks that a deliberately tiny budget leaves it out.
The exports contain points and Gaussian attributes. Use a compatible splat renderer to judge appearance.

### Replay a furnished OpenXR scene

Record a single simulator eye with stable poses. The input directory must contain one
`keyframes.jsonl` row per image in walk order. Use `file` (a local `kf-0000.png` or `.jpg`),
`pose.position` in stage metres, `pose.rotation` as an XYZW quaternion and `intrinsics`
with width, height, fx, fy, cx and cy in pixels. Include `xrPoseSampleTimeNs` in nanoseconds
or `timestamp` in milliseconds. The camera looks along local negative Z with Y up.
Capture overlapping lateral views, including where walls meet the floor and ceiling.

```sh
run="$(mktemp -d)"
node scripts/test-virtual-room.mjs capture-xr "$run/images" "$frames"
node scripts/test-virtual-room.mjs tracked-xr "$run/tracked" "$run/images"
node scripts/test-virtual-room.mjs train "$run/tracked"
node scripts/test-virtual-room.mjs finish "$run/tracked"
```

The first step centres the asymmetric projection and corrects the pixel aspect ratio. It
uploads the images to an isolated server, then tries image-only pose recovery. If the solve
fails the quality checks, look for `rejected.json`. No aligned export is produced for that
solve. A successful process exit alone does not certify a scan. Keep the COLMAP database
and JPEGs for the second step. It uses the same matches with the recorded poses held fixed
and writes an independent point cloud. Training and export use that fixed-pose control.

For a single tracking epoch with at least eight matching poses and sufficient movement,
the quality check fits the recovered camera positions to the recorded path by filename.
It flags an RMS disagreement greater than both 0.25 capture units and 75% of the recorded
path's RMS radius. This is a conservative check for a severely distorted path. The
threshold is a heuristic, and a passing result says nothing about height or area accuracy.
Compare the plan with an independent boundary. A tilt alone cannot establish a surface.

Run `npm run coverage:device` for the room guidance and headset negotiation units.
The Playwright specs `mock-webxr-room-sweep`, `mock-webxr-session-panel` and
`mock-webxr-scene` exercise the simulated camera and controller interactions.

### Run Server and Dev Server
The project runs Vite (frontend dev server) and the API server (backend/inference, on Node) concurrently. To launch both:
```bash
npm run start
```
This spawns:
1. **API server:** runs `node server/main.ts` on port `8000` (`npm run server`, which also reads a `.env` file when there is one).
2. **Vite Dev Server:** serves the client pages (HTML/TS) on port `5173`.

Alternatively, you can run them individually:
*   **API server:** `npm run server` (`server/main.ts` under `scripts/node-watch.mjs`, which starts it again when one of its files changes)
*   **Vite Dev Server:** `npm run dev`

### Run E2E Test Suite
The E2E test suite is driven by **Playwright**.
*   **Run all tests (Desktop Webkit simulation):**
    ```bash
    npx playwright test --project=webkit-desktop
    ```
*   **Run Mobile Safari viewport simulation:**
    ```bash
    npx playwright test --project=webkit-iphone15
    ```
*   **Run tests exercising Tailscale URLs with iPhone User-Agent:**
    ```bash
    npx playwright test --project=iphone-usb
    ```
*   **Run specific spec files:**
    ```bash
    npx playwright test tests/e2e-suite.spec.ts --project=webkit-desktop
    npx playwright test tests/server.spec.ts --project=webkit-desktop
    npx playwright test tests/project.spec.ts --project=webkit-desktop
    npx playwright test tests/ar-scan.spec.ts --project=webkit-desktop
    ```

### The development loop and the known-failures baseline

Running the Playwright suite raw is not a useful gate right now: a set of specs
has been red for a long time, so a run that fails on all of them every time
teaches you to ignore the result. `scripts/loop.mjs` (`npm run loop`) is the
gate that works instead. It runs tiers in order — types, server units, contract
gates, the startup-budget UI specs — and stops at the first failure, because a
type error makes every downstream result meaningless.

The startup **word** budget is checked twice on purpose. T1 runs
`npm run test:startup:budget`, which computes what the start screen says from
index.html and `resolveCapture()` for every subject x device — no browser, no
Vite server, and it is in `npm run verify` so the pre-push hook runs it too.
T3 then renders the page and asserts the browser's own count against that same
model. The split exists because the browser-only version was dark: it went 20
words over in #223 and stayed over until 2026-08-30, since GitHub CI runs no
Playwright at all.

`tests/known-failures.json` is that loop's **baseline**: a list of
Playwright test ids (spec file + full title) that were already failing when the
loop was introduced. The loop does not require the list to be empty. It fails on
a **change** in either direction:

- a failure not in the baseline — a regression you just introduced;
- a baselined test that now passes — which is how the list shrinks instead of
  quietly becoming permanent.

```bash
npm run loop            # tiers 0-3, the fast pre-commit loop
npm run loop:full       # through tier 5 — adds the reconstruction check and the
                        # whole mock suite, gated on change rather than on green
npm run loop:baseline   # re-record the baseline from a full mock run
```

Only run `loop:baseline` deliberately, and say why in the commit — it accepts
whatever is red at that moment as the new normal, so an accidental run buries a
regression instead of reporting it. The file's own `note` field states the rule:
shrink it; never grow it without saying why.

---

## 2. Environment Variables

Configure these variables in your environment or a `.env` file:

*   **`VITE_URL`**: The base URL where Vite is serving the application.
    *   *Default (development):* a developer machine's tailnet address (`https://<dev-machine>.<tailnet>.ts.net:5173`) or `http://localhost:5173`
    *   *Usage:* Checked by the Playwright tests to know what URL to load and query.
*   **`PORT`**: Port for the API server (Hono on Node).
    *   *Default:* `8000`
*   **`ALLOWED_ORIGIN_PREFIX`**: Prefix for CORS origin filtering on the server.
    *   *Default:* Localhost and tailscale networks (matched via RegExp pattern in `server/main.ts`).
*   **`SCANS_DIR`**: Directory on the server where uploaded `.glb` scans and companion JSON metadata are saved.
    *   *Default:* `./scans`
*   **`SUMMARIES_DIR`**: Directory where markdown session summaries are saved.
    *   *Default:* `./summaries`
*   **`PROJECTS_FILE`**: Location of the JSON file storing the Places.
    *   *Default:* `places/projects.json` in `WORLDS_DIR`

---

## 3. Test Architecture & Tiers

The test suite contains **53+ browser and server checks** organized across 4 distinct test tiers:

### Tier 1: Feature Coverage (Tests 1–15)
*   **F1 (Backend API):** Boot & Health (`GET /health`), Inference (`POST /infer`), Scan Upload (`POST /upload-scan`), Scan Listing/Deletion (`GET /scans`, `DELETE /scans/:filename`, guarded `DELETE /scans?confirm=delete-all`), Scan Locations Index (`GET /scan-locations`), Projects CRUD.
*   **F2 (Mobile Capture):** Frame conversion & JPEG compression, Focal length to vertical FOV conversion ($58.71^{\circ}$ check), SLAM point cloud extraction, Centroid mapping.
*   **F3 (Web3D Viewer):** Async model loading, click-to-pick raycasting, View Mode (semantic colors) material overrides, Custom tags & notes edits, downsampled/wireframe overlays.

### Tier 2: Boundary & Corner Cases (Tests 16–30)
*   **Security & Validation:** Rejects missing image params on `/infer` (400), sanitizes filenames and blocks path traversal attempts on `/scans/:filename`.
*   **Robustness:** Truncated VLM JSON string parsing and recovery, denormalized pixel coordinates normalization, server startup fallback when ONNX models are missing.
*   **Fallback Physics:** Null hit-test placements (2.0 meters in front of camera), point cloud raycast projections, duplicate detections mitigation (dedup within `0.3m`), corrupt/NaN camera intrinsics fallback, invalid view mode recovery, divide-by-zero model scaling protection, and the geo map never reaching a CDN for Leaflet (it is bundled from npm; Test 30 asserts zero unpkg requests).

### Tier 3: Cross-Feature Combinations (Tests 31–33)
*   **Inference Toggles:** Toggling from remote server inference to local client-side WebGPU (F1 + F2).
*   **Collab Sync:** WebRTC communication syncing 3D canvas edits to connected peers (F1 + F3).
*   **Geotag Flow:** End-to-end capture with GPS geolocation to index map markers in GeoMap (F2 + F3 + F1).

### Tier 4: Real-World Scenarios (Tests 34–38)
*   **Stress & Offline:** Continuous scans in heavily cluttered rooms with duplicate objects, sequential queue handling for rapid-fire frame capture, offline scanning persisting data in IndexedDB with delayed synchronizations.
*   **Walkthroughs:** Multi-floor construction project site setups and real-time remote inspection.

---

## 4. Setup Guidelines

### Tailscale Integration & CORS
The API server is designed to support remote devices (like iPhones) connecting over a Tailscale Tailnet.
*   **CORS Origin Matching:** The rules are in `server/origin.ts`; CORS, the WebSocket upgrade and the file routes all ask them. They admit the native shells (iOS `capacitor://localhost`, Android `https://localhost`, the desktop app's `tauri://localhost` and `http(s)://tauri.localhost`), the configured tailnet host and `ALLOWED_ORIGIN_PREFIX`, and the app's public address (`APP_BASE_URL`). `localhost`, `127.0.0.1` and private or Tailscale address ranges (`192.168.x.x`, `10.x.x.x`, `172.16.0.0/12`, `100.64.0.0/10`) are admitted only with `ALLOW_DEV_ORIGINS=1`, and any other `*.ts.net` name is refused. `npm run test:box` sets `ALLOW_DEV_ORIGINS=1` for the server it boots, because its pages are served from `https://localhost`; without it the viewer's `/events` WebSocket is refused and every spec that waits for a live job update times out.
*   **Configuring HTTPS:** To use WebXR/8th Wall on a remote phone, the app must be served over HTTPS. Ensure the Tailscale URL is configured with HTTPS or use `vite-plugin-basic-ssl` to test securely.

### Running the server
`node server/main.ts` starts it, in the Docker container (its `CMD`), under the systemd unit, and in
`npm run server`. Node has no permission flags to give it: until wave 18 the server ran on Deno with
`--allow-net`, `--allow-read`, `--allow-write`, `--allow-env`, `--allow-ffi` and `--allow-run`
([ADR 0016](../adr/0016-the-server-runs-on-node-26.md)). It needs Node 26 (`.node-version`).

### Offline vs. Online Scenarios
*   **Offline Scanning:** When offline, the app writes frame data, telemetry, and temporary detections into the browser's local **IndexedDB** database.
*   **Delayed Sync:** When connection is restored, the client reads the queue of unsynced sessions from IndexedDB, uploads them sequentially to `/upload-scan`, and clears the local cache.

---

## 5. Synthetic Test Data & Mocked AR Runtimes

Everything in this section is deterministic — seeded generators, scripted
runtimes, and a model-free CV engine — so the full scan pipeline runs in CI
with no device, no SLAM binary, and no VLM weights.

### Generated corpus (`npm run gen:test-data` → `test-data/`, gitignored)

| Artifact | Generator | Contents |
|---|---|---|
| `test-data/homes/` | `scripts/generate-test-homes.mjs` | **24 procedural home scans** (8 archetypes × 3 variants: studio, living room, kitchen, office, dining, kids, media, one-bed). Each GLB matches the mobile exporter schema — point cloud (11k–22k pts sampled from walls/floor/furniture with SLAM-style noise), camera path, floor plane, detection boxes with full `extras`, geo metadata — plus a server-metadata sidecar and `expected.json` ground truth (dims, furniture positions/sizes/labels). |
| `test-data/cv/` | `scripts/generate-cv-images.mjs` | **16 synthetic room images** (pseudo-3D front views with palette-coloured furniture) + `expected.json` bounding-box ground truth. A deterministic regression fixture for the *mock* engine only — no photo-trained vision model can score meaningfully against it (see below). |

Seed a running server with the corpus: `npm run seed:test-data`
(`COUNT=6` for a subset, `SERVER_URL=` to target another server).

### Real-photograph corpus (`test-data/real/`, checked in — not generated)

Unlike the corpora above, `test-data/real/` is **not** produced by `npm run gen:test-data`
and is carved out of the `test-data/` gitignore. It holds real photographs with
human-verified ground truth (`verifiedBy`/`verifiedAt` per entry) — the only corpus that
can tell a working vision model from a fabricating one; see
`docs/factory/06-detection-ground-truth/0001-real-photograph-corpus.md` and
`test-data/real/README.md` for sourcing, privacy and synonym policy. As of this writing
it is scaffolded (schema + policy) but has **0 photographs** — a manual/physical step not
yet done.

### Mock CV engine (`INFERENCE_MODE=mock`)

`server/inference.ts` gains a third engine: a deterministic colour-blob detector
(grid sampling + union-find connected components over the shared palette in
`src/shared/cv-palette.ts`). It closes the loop with the generated CV images
and the xr8-mock camera feed — `/infer` returns exact, repeatable detections.

Score any engine against a corpus, chosen by `CV_CORPUS` (default `real`):
```bash
npm run eval:cv                       # CV_CORPUS=real (default) → test-data/real/report.json
CV_CORPUS=synthetic npm run eval:cv   # mock-engine fixture → test-data/cv/report.json
STRICT=1 CV_CORPUS=synthetic npm run eval:cv   # CI gate (mock engine baseline: P=R=100%, meanIoU≈0.94)
```
Scoring a non-mock engine against `CV_CORPUS=synthetic` prints a loud warning and adds
`outOfDistributionWarning` to `report.json` — a real vision model is expected to score
~0% there and that is not a verdict on the model. See
`docs/factory/06-detection-ground-truth/0002-retarget-eval-and-bench.md`.

### Detection regression gate

`STRICT=1` (above) is also the regression gate — see
`docs/factory/06-detection-ground-truth/0003-detection-regression-gate.md`. It compares a
run against a **committed baseline** (`<corpus dir>/baseline.json`, a checked-in copy of a
prior `report.json` — same shape, no new format) and fails only on a drop bigger than
`scripts/lib/detection-gate.mjs`'s `BASELINE_TOLERANCE` (±0.05 on precision/recall/meanIoU,
a placeholder pending measured run-to-run variance — see that ticket's "Manual step
remaining"). Without a committed baseline it falls back to the original fixed thresholds,
which is what the synthetic corpus above uses today (it's gitignored, so nothing can be
committed there).

**What triggers it** — a change to any of: `server/inference.ts`, `server/prompt.ts`,
`src/inference/prompt.ts`, `src/shared/model-catalog.ts`, `src/shared/ollama-model.ts`,
`src/capture/capture.ts` (the full list, with why each one matters, is
`scripts/lib/detection-gate.mjs`'s `TRIGGER_FILES`). Deliberately narrow — see
`docs/factory/06-detection-ground-truth/0003-detection-regression-gate.md`'s "What triggers
the gate".

**Two enforcement halves**, per that ticket's chosen option 3:

1. **CI-executable, every PR, no model needed** (`.github/workflows/server-ci.yml`'s
   `detection-gate` job):
   - A path filter (`npm run check:detection-gate`) that WARNS if a trigger file changed
     but `test-data/real/` has 0 photographs (true as of this writing — 0001's manual step),
     and FAILS if the real corpus is populated but `test-data/real/baseline.json` wasn't
     updated in the same diff.
   - The mock-engine pipeline regression (`npm run gate:mock`) — starts the API server
     with `INFERENCE_MODE=mock`, runs `CV_CORPUS=synthetic STRICT=1 npm run eval:cv`. Catches
     harness/schema breakage, not model-quality regressions (the mock engine runs no model).
2. **Local, human, pre-merge — required when you touch a trigger file above:**
   ```bash
   CV_CORPUS=real STRICT=1 npm run eval:cv    # scores your change against the real corpus
   npm run accept:detection-baseline          # promotes report.json -> baseline.json
   git add test-data/real/baseline.json       # commit it alongside your change
   ```
   This needs Ollama and the real corpus populated — CI cannot do it (no GPU, no models; see
   the ticket's "hard constraint: CI has no model"). If `eval:cv` prints a `FAIL` line, the
   diff regressed detection quality beyond tolerance; investigate before promoting a new
   baseline over it.

### Mocked AR runtimes

*   **XR8 mock** (`public/test-fixtures/xr8-mock.js`, load with `/?mock=xr8`):
    scripted replacement for the 8th Wall engine — emits SLAM poses, world
    feature points, and a fake camera feed showing palette-coloured furniture.
    The CI equivalent of the 8th Wall desktop simulator / forum mocks pattern.
*   **WebXR emulation** (`/?ar=webxr&mock=webxr`): installs
    [iwer](https://github.com/meta-quest/immersive-web-emulator) — Meta's
    Immersive Web Emulation Runtime — via a lazy-loaded test hook
    (`src/test/webxr-emulation.ts`), exposing the device as
    `window.__iwerDevice` for tests.

### New Playwright projects

| Project | Needs | Command |
|---|---|---|
| `api` | The API server only (no browser binary). Pair with `INFERENCE_MODE=mock` + generated corpus. | `API_URL=http://localhost:8000 npm run test:api` |
| `chromium-mock` | Vite + the API server (mock engine) + headless Chromium (fake-media flags). | `VITE_URL=https://localhost:5173 npm run test:mock` |

Coverage: `api-test-homes` (24-home upload → job queue → manifests/LODs →
world synthesis → deletion → keyframe sessions), `api-cv-mock` (/infer shape,
ground-truth IoU ≥ 0.8, determinism), `mock-xr8-scan` (full capture →
inference → resolve pipeline in a browser), `mock-webxr-emulated` (WebXR
route + emulated immersive-ar session), `mock-editor-homes` (editor scan
list, progressive load status, layers, measurement tool).

Note: `@playwright/test` is pinned to one exact version in `package.json`.
Two versions did not work here: 1.59.0 never finishes `npx playwright install`
under Node 26 (`tests/unit/node/playwright_install.test.ts`), and 1.60.0 cannot
load these specs ("did not expect test.describe()"). With the Chromium of
1.65.2 or 1.66.1 a walk starts only in a test that grants motion access as well
as the camera (`tests/support/walk-permissions.ts`).
