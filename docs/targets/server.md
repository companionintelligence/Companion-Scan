# Scan server

[Rehearse a release](../release/README.md) · [Load and save checks](../release/device-load.md) · [Review permissions and geotags](../release/location-behavior.md)

The one server every target talks to: a Node 26 API that stores scans and Places, runs the
background jobs, and runs object detection. The phone apps and the desktop app have no server of
their own; each is pointed at a Scan server by its https address.

## What it is

- **The API.** `server/main.ts` serves HTTP and WebSocket routes on `:8000`: scans, sessions and
  keyframes, Places and worlds, edit patches, jobs, inference, sign-in, live events (`/events`)
  and WebRTC signalling. The canonical route table is in
  [architecture.md](../architecture.md#api-routes--interface-specification); the most used routes
  are in [README.md](../../README.md#server-api). It listens on `127.0.0.1`, this machine only,
  unless `LISTEN_HOST` names another address; the Docker image sets `0.0.0.0`
  ([DEPLOY.md](../operations/DEPLOY.md#configuration), `server/listen_host.ts`,
  `tests/unit/server/listen_host_server.test.ts`).
- **Behind Vite.** Phones and browsers reach the API through Vite on `:5173`, which serves the web
  app over HTTPS and proxies the API routes, in development (`npm run dev`) and in production
  (`vite preview`, [DEPLOY.md](../operations/DEPLOY.md)).
- **One job queue.** The [job pump](../../tests/unit/server/world_job_pump.test.ts) runs serially by default and can schedule independent work in parallel. The [job catalog](../architecture.md#world-job-types--processing-worldsslugjobs) distinguishes client requests from internal jobs such as upload optimization. Ordinary editor builds hide [unfinished actions](../../tests/unit/node/honest_placeholders.test.ts).
- **Reconstruction.** Start with the saved geometry, photos and available camera poses. LingBot-Map or COLMAP can provide poses for training. The [splat backend](../../README.md#splat-training-backends) can be Brush, Spirula Studio or SplatKit. Check [the model and its quality evidence](../pipelines/splat-train.md) before sharing. New person capture is [disabled by default](../product/SCANNER_REHEARSALS.md). Its separate processing path is described in [ADR 0006](../adr/0006-person-capture-is-a-calibrated-take-and-densification-is-a-subsystem.md).
- **Ask Companion.** A live request uses a bounded summary. A saved request reads the selected Place and visits. [Conversation tests](../../tests/unit/server/scene_agent_conversation.test.ts) exercise evidence and follow-ups. Use [scoped access](../operations/AGENT_MCP.md) for external assistants.
- **Optional tools.** Every reconstruction tool is an external program the server runs. A missing
  one makes its job complete as `skipped` with a `remediation`, so a box with none of them still
  runs the whole queue. Since wave 14 that includes `memory-push` without Companion Memory, a
  LingBot-Map interpreter that is not found and a `node` for splat-finish that is not found. A tool
  that is found and fails to start for another reason still fails the job.
- **Inference.** Choose `ollama` (default), `onnx`, `libreyolo26`, `grounding-dino` or the deterministic `mock` engine with `INFERENCE_MODE`. See the [Grounding DINO tests](../../tests/unit/server/inference_grounding_dino.test.ts), [LibreYOLO26 tests](../../tests/unit/server/libreyolo26.test.ts) and [inference setup](../../README.md#inference). The optional browser WebGPU path runs on the client.
- **Sign-in and origins.** "Sign in with Companion Account" (CI-Portal OIDC, `server/portal_auth.ts`)
  is off unless `PORTAL_OIDC_ENABLED` is on. With it on and `SESSION_SECRET` unset, the key that
  signs sessions is made on the first start and kept in the worlds folder (`server/session_secret.ts`),
  so a restart signs no one out. Outside a Companion Hub, its owner pairs it with their Companion
  Account at `/authenticate/portal-pairing`, so the apps that sign in at CI-Portal with that account
  can use it; this needs a CI-Portal that has Companion Scan servers, and until then the apps use
  the server's own code sign-in (`server/portal_pairing.ts`; `tests/unit/server/portal_pairing.test.ts`;
  README "Portal device tokens"). Through Vite, or a
  proxy listed in `HUB_TRUSTED_PROXY_CIDRS`, the
  address sign-in sends people back to, the client's address and the cookie's `Secure` flag come from
  the proxy's `X-Forwarded-*` headers, which the server believes from no other peer
  (`server/forwarded.ts`; `tests/unit/server/sign_in_vite_server.test.ts`,
  `tests/unit/server/forwarded_server.test.ts`). `server/origin.ts` admits `https://<TAILSCALE_HOSTNAME>`
  on any port, `ALLOWED_ORIGIN_PREFIX`, `APP_BASE_URL` and the apps' own origins, and admits
  localhost and LAN pages only with `ALLOW_DEV_ORIGINS=1`. Vite answers no CORS of its own: through
  its proxy the server's answer stands (`tests/unit/node/wp-vite-cors.test.ts`).
  `server/host_check.ts` answers only the host names the box is reached by (an IP address,
  `localhost`, a one-label name,
  `TAILSCALE_HOSTNAME`, the hosts of `ALLOWED_ORIGIN_PREFIX`, `APP_BASE_URL` and
  `FDANYONE_CALLBACK_BASE`, and on a Companion Hub the names the Hub sets, `APP_LOCAL_DOMAIN`,
  `APP_DOMAIN` and `APP_BASE_HOST`, and the names and `.suffix` entries in
  `HUB_GATEWAY_ALLOWED_HOSTS`, or on a Hub that writes no such list, `host.docker.internal` and
  every name under `.ts.net` and the LAN suffixes) and refuses any other with `421`, against DNS
  rebinding (`tests/unit/server/host_check_server.test.ts`;
  [COMPANION_HUB.md](../operations/COMPANION_HUB.md#the-names-the-api-answers-to)).

## Status

From [PLATFORM_SUPPORT.md](../operations/PLATFORM_SUPPORT.md), where a row is VERIFIED only when
someone ran it and read the output:

- **The server and the Vite frontend: VERIFIED on Linux x86_64**, on one host, **and on macOS on
  Apple Silicon**, on one Mac (an M2 Max, 2026-12-02, at `b0771b4`). There Vite served HTTPS with
  the Tailscale certificate, detection ran on a local Ollama, and the unit suite passed. With
  sign-in off, the calls the Unity iPhone app makes for one scan (health, sign-in status, session,
  keyframe, upload, finalize, infer, keyframe fetch and both deletes) got the answers the app
  expects. Only that happy path ran: `GET /sessions` and `POST /detect` were not called, nor were
  the sign-in routes. The run is recorded in
  [PLATFORM_SUPPORT.md](../operations/PLATFORM_SUPPORT.md#what-was-measured-and-where). Intel Macs
  and Windows are UNVERIFIED.
- **Tools on the Mac**, probed the same day: ffmpeg, ffprobe, COLMAP 4.1.1 (Homebrew) and python3
  were found. Later that day the COLMAP stages, now passing the option names the installed COLMAP
  lists, solved rendered rooms with that 4.1.1 (the `COLMAP_E2E=1` tests, 6 of 6, and 8 of 8 on
  2026-12-03 with the colmap-poses job's own solve added;
  [PLATFORM_SUPPORT.md](../operations/PLATFORM_SUPPORT.md#operating-systems)). Brush, the SplatKit
  solver and the other GPU tools were not installed. They are UNVERIFIED on a Mac, except Spirula
  and splat-detect, which are known not to work there (below).
- **Tools on the Linux host**, probed on 2026-08-30. ffmpeg ingest and the COLMAP pose solve are
  VERIFIED. Brush trained one session end to end there on 2026-08-30, from a synthetic
  walkthrough video (166 s, recorded in ADR 0007). Spirula is VERIFIED as found and
  version-stamped only.
- **Panoptic segmentation** is VERIFIED end to end on a different GPU, an RTX 3070, on 2026-11-12.
- **Known not to work:** Brush or Spirula on a CPU-only host, Spirula on macOS, splat-detect on
  macOS (its setup builds CUDA kernels), the COLMAP stages with COLMAP 3.12 (Ubuntu's apt
  package), and 4D person capture on this fleet (it needs about 44 GiB on one CUDA device, so it
  delegates off-box).
- **PhysAg3D interactive asset (opt-in, not run here).** The `thing-interactive-asset` job hands
  one keyframe to an operator-configured PhysAg3D controller. That controller uses its own agent
  service and a GPU host with at least 28 GiB free, and makes an articulated, simulated asset of a
  Thing.
  - Unconfigured, the job is skipped with a hint. It never starts on its own.
  - The image leaves the box.
  - A run holds the job slot for hours.
  - See [physag3d.md](../pipelines/physag3d.md) and
    [ticket 0011](../factory/13-device-targets/0011-physag3d-interactive-asset-job.md). Unit tests
    only; no real run.
- **CI.** `npm run typecheck:server`, `npm run test:server` and `npm run smoke:pipeline` run in
  `.github/workflows/server-ci.yml` only when started by hand. The pre-push hook runs
  `npm run verify` locally. That leaves the smoke test out, but checks that Server CI runs it and
  that every file it imports by path exists (`tests/unit/node/native_release.test.ts`).

## Entry points and files

| What | Where |
|---|---|
| Routes, CORS, capability tokens | `server/main.ts` |
| Origins the server admits | `server/origin.ts` |
| Job pump | `server/world/world_job_pump.ts`; legacy job shapes in `server/jobs.ts` |
| Scan optimization | `server/pipeline.ts` |
| Inference | `server/inference.ts`, `server/prompt.ts` |
| Sign-in | `server/portal_auth.ts`; the kept session key in `server/session_secret.ts`; pairing with the Companion Account in `server/portal_pairing.ts` |
| Companion Memory push | `server/memory_push.ts` |
| Whole-Place export | `server/world_export.ts` |
| Splat, COLMAP, LingBot-Map, panoptic, person 4D | `server/splat/`, `server/colmap/`, `server/lingbot-map/`, `server/panoptic/`, `server/person4d/` |
| Tool probe | `server/capabilities.ts` |
| Deployment | `deploy/` (systemd units, launchd agents and env template), `Dockerfile` |
| Settings | `.env.example` |

## Build

There is no build step: Node 26 runs the TypeScript (`node server/main.ts`) by stripping its types.
Install with `npm ci`, not `npm install`, with `ONNXRUNTIME_NODE_INSTALL_CUDA=skip` exported.
Type-check with `npm run typecheck:server` after any server change: type stripping runs only
erasable TypeScript, and a type-only import must say `type`, which that check enforces
([ADR 0016](../adr/0016-the-server-runs-on-node-26.md)). The container image is built from the
`Dockerfile` by `.github/workflows/docker-publish.yml`, run by hand. With its `publish` input off, the
default, it builds the image, boots it and checks `/health` and the pages, and pushes nothing; with
`publish` on, a second job builds the amd64 image again, checks it the same way, and only then pushes
the multi-arch image to GHCR, and a run from `main` moves `:latest`.

## Run

- Development: `npm start` runs the API (`npm run server`) and Vite together. On a dev machine use
  `ALLOW_DEV_ORIGINS=1 npm start` for pages on `localhost` ([README.md](../../README.md#quick-setup)).
- `npm run server` passes `--env-file-if-exists=.env`, so it reads a `.env` file when there is
  one. The systemd unit, the launchd agent and the Docker image do not: the units and the agents read
  `~/.config/cscan/env`. On a Mac the installer names the settings a `.env` has that the env file
  lacks or sets otherwise, never their values (`tests/unit/node/wp-launchd-services.test.ts`).
- A persistent Linux server: the systemd units, cert renewal and GPU inference in
  [DEPLOY.md](../operations/DEPLOY.md). A Mac: the same services as LaunchAgents that start at
  log-in, from the same installer ([DEPLOY.md](../operations/DEPLOY.md#macos-launchd)).
- On a Companion Hub, the Hub supplies the Companion Memory, vision model and sign-in settings
  ([COMPANION_HUB.md](../operations/COMPANION_HUB.md)).
- The settings the server reads, the first-run status rows and sign-in are in
  [README.md](../../README.md#first-run-setup-status-and-settings). Where each external tool is
  found, and how to install it, is in
  [README.md](../../README.md#reconstruction-toolchain-all-optional).
- Stopping the server stops the workers and native tools it started, with what they started: each
  runs in a process group of its own, which the server stops on SIGINT, SIGTERM, SIGHUP and exit.
  That is every child a runner starts under a deadline (`groupRunsByDefault` in
  `server/run_with_deadline.ts`, which `server/main.ts` calls at boot): the Python workers, and
  Brush, Spirula, splat-transform and COLMAP with them, PhysAg3D's `execute.py` aside. A server
  killed outright leaves a record of each in `WORKER_GROUPS_DIR` (`.runtime/worker-groups/` by
  default), and the next start stops any still running before it requeues their jobs, and logs
  `[workers] stopped process group …` (`tests/unit/server/worker_groups_server.test.ts`). The
  workers also stop as soon as the server that started them is gone: the repo's own (panoptic,
  LingBot-Map, floor plan) by themselves, splat-detect's and SenseNova's under
  `server/exit_with_parent.ts` (`tests/unit/server/process_groups.test.ts`,
  `tests/unit/python/test_exit_with_parent.py`). The native tools have no such watcher (SplatKit
  stops itself): a server killed outright leaves one running until the next start, which stops it
  from its record before it requeues the job (`tests/unit/server/native_tool_stop.test.ts`).
  Not covered: PhysAg3D's `execute.py`, which stops its own worker at its budget and runs in a
  session no group stop reaches, a tool that ignores SIGTERM and SIGKILL (the next start logs
  `could not stop`), a tool started by a server from before this, which left no record, and
  Windows.

Ask a running box what it has: `GET /health` reports the inference engine, and `GET /capabilities`
(or `node server/capabilities.ts` from a shell) reports every external
tool it found and where.

## Test

Before a device test, check the server the device will use:

- [DEVICE_TESTING.md](../testing/DEVICE_TESTING.md#prerequisites): `curl -fs https://<host>:5173/health`
  shows `"engineLoadState":"ready"`.
- [DEVICE_TEST_KIT.md](../testing/DEVICE_TEST_KIT.md): `npm run device:preflight` checks the
  Tailscale host, the HTTPS origin and the Vite proxy into the API. The
  [Surfaces](../testing/DEVICE_TEST_KIT.md#surfaces) table covers the whole-Place glTF
  (`export-world`), and the
  [GPU backend report](../testing/DEVICE_TEST_KIT.md#amd-apple-and-intel-machines-which-gpu-backend-the-workers-get)
  says which backend the workers get on AMD, Apple and Intel machines.

Without a device:

- `npm run test:server`: the server unit suite in `tests/unit/server/` (`node:test`).
- `npm run verify`: the hermetic gate (server type-check, the server suite, the frontend
  type-check and the Node suites). No servers or browsers.
- `npm run test:api`: the `api` Playwright project against a running server.
  `npm run test:box`: the browser loop on its own scratch servers and data.
- `npm run smoke:pipeline`: the scan-optimization pipeline end to end.
- [HOUSE_VALIDATION.md](../testing/HOUSE_VALIDATION.md): the whole-house field protocol
  (`npm run test:house`).

## Known gaps

- The job queue is one worker, and it shares the box with the vision model.
- Four job types have no worker. They complete with a result that starts `No-op:` and a report
  artifact, and change nothing. Several runners complete as `skipped`, with a hint, when their
  tool is not configured: the job's status reads `completed`, and its `outcome` reads `skipped`
  (`server/world/job_outcome.ts`, `tests/unit/server/job_outcome_route.test.ts`).
- With sign-in off, which is the default, anyone who can reach the server can read and write
  scans. `SCAN_REQUIRE_AUTH=1` is no way to protect such a server: it puts the session guard on
  the data, write and compute routes, and with sign-in off nobody can get a session, so those
  routes answer 401 to every request, the apps' included
  (`tests/unit/server/keyframe_routes.test.ts`, `tests/unit/server/data_lifecycle_route.test.ts`).
  A server others can reach needs sign-in on. `SCAN_REQUIRE_AUTH=public` is a backstop for a
  server that is not meant to be reached from the internet: with sign-in off it keeps the data
  and world routes to this machine and private networks, and answers 403 to any other address
  and to a Cloudflare tunnel or Tailscale Funnel (`tests/unit/server/public_gate.test.ts`).
  Behind a proxy it needs the proxy in `HUB_TRUSTED_PROXY_CIDRS`, or a proxy that names the
  client in `X-Forwarded-For` or `X-Real-IP`: a relay that names none, such as a TCP port
  forward, makes every request look private (README, `SCAN_REQUIRE_AUTH=public`). World reads
  are open by default, and `WORLD_STRICT_AUTH=1` requires capability tokens for protected world
  actions.
- On Windows the runners and the capability report build their fallback tool paths from `HOME`,
  then `USERPROFILE`, which Windows sets (`resolveHome` in `server/exec_probe.ts`,
  `tests/unit/server/capabilities.test.ts`). Nobody has run them on Windows, so the per-tool
  variables (`COLMAP_BIN`, `BRUSH_BIN`, ...) stay the recommended setting there.
- The `memory-push` job does not call Companion Memory's `ingest/finish` step yet
  ([COMPANION_HUB.md](../operations/COMPANION_HUB.md#companion-memory)).
