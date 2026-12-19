# Companion Scan — Documentation Index

Companion Scan turns a phone walk-through or uploaded media from a place you own
into a private, structured, explorable **4D place record** — captured on phone
or desktop, composed and reconstructed in the Companion Scan Editor,
and shareable with scoped capabilities. Inference is
**engine-agnostic**: `INFERENCE_MODE=ollama` (default) runs whatever
`OLLAMA_MODEL` is set to (`qwen3-vl:4b` by default — see `npm run setup:models`), `onnx` runs the bundled
`LiquidAI/LFM2.5-VL-1.6B-ONNX`, and `mock` is a deterministic colour-blob CV
engine for CI and tests.

Docs are grouped by directory, and each doc owns exactly one thing. The
directory is the grouping — if you are adding a doc, put it in the folder whose
description it fits rather than at this level.

| Folder | Owns |
|---|---|
| *(this level)* | The two cross-cutting authorities — system design and status — plus the Factory workflow. |
| [`targets/`](targets/README.md) | One page per device target, and the common server: what each is, what has run on a device, entry points, build, run and test. |
| [`product/`](product/) | What the product is and how it behaves: vocabulary, user journeys, UI reference. |
| [`operations/`](operations/) | Running it: deploy, CI, and hardware subsystems. |
| [`testing/`](testing/) | How it is verified: test architecture, on-device QA, fixture banks. |
| [`pipelines/`](pipelines/) | The reconstruction processors and their integrations. |
| [`adr/`](adr/) | Architecture Decision Records — decisions that outlive a single ticket. |
| [`factory/`](factory/) | Ticket waves. Local-only; never pushed to an issue board. |

## Release and partner materials

- [Store listing copy](release/store-copy.md)
- [AMD evaluation guide](partners/amd-evaluation.md)

## Top level

| Doc | What it covers |
|---|---|
| [../README.md](../README.md) | Front door: what Companion Scan is, the device-target matrix, the common server, quick setup, server settings and sign-in, the engine-agnostic inference explainer, and pointers into every other doc. |
| [architecture.md](architecture.md) | **Canonical system-design authority** — architecture diagrams, the 4D world data model, the complete API + world-job tables, deployment topology, Design Decisions, and Implementation Notes. |
| [roadmap.md](roadmap.md) | The **only** owner of timelines and status — what has shipped vs. what is planned. |
| [FACTORY.md](FACTORY.md) | The Factory ticket workflow, the atlas, and how a wave justifies itself. |

## audits/ — dated reviews

| Doc | What it covers |
|---|---|
| [audits/2026-11-27-mobile-room-scan-parity.md](audits/2026-11-27-mobile-room-scan-parity.md) | Phone/LiDAR room scanning, a static Quest scan-app comparison, open-source options, and a staged parity plan. |

## targets/ — device targets

| Doc | What it covers |
|---|---|
| [targets/README.md](targets/README.md) | The target matrix, where the device checklists are, and how the desktop and Android apps are built and released. |
| [targets/web-8thwall.md](targets/web-8thwall.md) | The web scanner on the 8th Wall engine: iPhone and iPad Safari. |
| [targets/web-webxr.md](targets/web-webxr.md) | The web scanner on WebXR: Android Chrome with ARCore, and the Meta Quest Browser, with the headset world editor. |
| [targets/android-arcore.md](targets/android-arcore.md) | The Android app on its own ARCore session (`ScanAR`), with 8th Wall and WebXR as the fallback. |
| [targets/android-8thwall.md](targets/android-8thwall.md) | The Android app built with `VITE_AR_RUNTIME=8thwall`, which starts on the 8th Wall engine. |
| [targets/meta-quest.md](targets/meta-quest.md) | The native Meta Quest app: planned, no code yet. |
| [targets/ios.md](targets/ios.md) | The iOS app on ARKit (`ScanAR`, drawn with RealityKit, ADR 0012), with its world maps. |
| [targets/server.md](targets/server.md) | The common Scan server: the Node API, the `WorldJob` system, the reconstruction and splat pipeline, and inference. |

The desktop app, the one target that does not capture, is documented in
[../desktop/README.md](../desktop/README.md).

## product/ — what it is and how it behaves

| Doc | What it covers |
|---|---|
| [product/SCAN_A_ROOM.md](product/SCAN_A_ROOM.md) | Scan a room from QR sign-in through phone, Quest or browser capture, verify floor marks, and compare walks in the editor. |
| [product/PLACE_SCAN_DESIGN.md](product/PLACE_SCAN_DESIGN.md) | **Current product contract** — Place/Area/Scan/Layer/Thing vocabulary, capture and upload flows, alignment, processing, sharing, GIS, and migration rules. |
| [product/UX_FLOW.md](product/UX_FLOW.md) | The everyday-user first-time journey (FTUE) — the happy path from place selection through capture or upload, calibration, structure, reconstruct, and share. |
| [product/UI_MANUAL.md](product/UI_MANUAL.md) | Surface-by-surface UI reference — the exhaustive control catalog for the AR HUD, start screen, and desktop editor. |
| [ui-flow/](ui-flow/README.md) | Pictures of every screen of the phone app and the editor, taken by the browser tests. |
| [product/ui-flow/](product/ui-flow/) | The phone's screens before wave 29. |
| [product/ui-manual/](product/ui-manual/) | Screenshots backing the UI manual. |

## operations/ — running it

| Doc | What it covers |
|---|---|
| [operations/DEPLOY.md](operations/DEPLOY.md) | Self-hosting and deployment — the API server, Vite proxy, Ollama, and Tailscale/HTTPS setup. |
| [operations/PLATFORM_SUPPORT.md](operations/PLATFORM_SUPPORT.md) | What runs on which OS and accelerator, what is untested, and `server/capabilities.ts` — the probe that answers "what can this machine actually do?" for your own box. |
| [operations/AR_DEVICE_SUPPORT.md](operations/AR_DEVICE_SUPPORT.md) | Which phones have run the live scanner and how we know, and where runtime anchors exist. |
| [operations/CI.md](operations/CI.md) | What CI runs, and what it deliberately does not. |
| [operations/COMPANION_HUB.md](operations/COMPANION_HUB.md) | How Scan finds Companion Memory, the vision model and Companion Account sign-in when the Companion Hub installs it. |
| [operations/HUB_POOL.md](operations/HUB_POOL.md) | A self-hosted Scan server using the inference pool of a Companion Hub of your organization: `npm run hub -- connect`. |
| [operations/GIMBAL_INTEGRATION.md](operations/GIMBAL_INTEGRATION.md) | DJI Osmo Mobile 6 gimbal control over BLE, the `osmo-gimbal` MCP server, and automated grid capture into the ingest pipeline. |
| [operations/COLMAP_SETUP.md](operations/COLMAP_SETUP.md) | Installing COLMAP for the `colmap-poses` pose solve — including why the supported install lands somewhere `which` cannot see. |

## testing/ — how it is verified

| Doc | What it covers |
|---|---|
| [testing/SCAN_CONTROLS.md](testing/SCAN_CONTROLS.md) | Mobile, desktop and headset display checks, tracking recovery, saving and editor readback. |
| [testing/TEST_INFRA.md](testing/TEST_INFRA.md) | Test architecture — tiers, mocks, the mock CV engine, and the npm test commands. |
| [testing/DEVICE_TESTING.md](testing/DEVICE_TESTING.md) | On-device QA over the tailnet, the Android MCP device fleet, and the room-loop drift benchmark. |
| [testing/DEVICE_TEST_KIT.md](testing/DEVICE_TEST_KIT.md) | Start here before a device test: the preflight, each surface with what the dev box checked, and the steps for each device. |
| [testing/HOUSE_VALIDATION.md](testing/HOUSE_VALIDATION.md) | Field-acceptance / whole-house validation procedure. |
| [testing/user-test-suite.md](testing/user-test-suite.md) | Scripted user-facing test scenarios. |
| [testing/REAL_CAMERA_FIXTURE_BANK.md](testing/REAL_CAMERA_FIXTURE_BANK.md) | Privacy-safe local bank of validated Android camera evidence. |
| [testing/REAL-SCAN-FIXTURE.md](testing/REAL-SCAN-FIXTURE.md) | The real-scan fixture used by the pipeline tests. |
| [testing/EVALUATION_ROOMS.md](testing/EVALUATION_ROOMS.md) | The room evaluation harness: F1, AP, identity, layout and scale error against hand-checked rooms, its file formats, the synthetic rooms that check it, and how to add a real room. |

## pipelines/ — reconstruction processors

| Doc | What it covers |
|---|---|
| [pipelines/colmap-poses.md](pipelines/colmap-poses.md) | COLMAP pose solve — the CPU path to `poses.json` + a sparse seed cloud, and the quality verdict that says whether the solve is usable. |
| [pipelines/lingbot-map.md](pipelines/lingbot-map.md) | LingBot-Map reconstruction integration — point cloud + poses from a session. |
| [pipelines/keyframe-depth.md](pipelines/keyframe-depth.md) | A measured depth map with each keyframe: the contract a capture device (the Quest first) writes to, and what the server keeps. |
| [pipelines/splat-toolbox.md](pipelines/splat-toolbox.md) | Splat tools index — the desktop editor's Splat Toolbox (train, download `.ply`, splat-detect). |
| [pipelines/splat-train.md](pipelines/splat-train.md) | 3DGS training deep-dive — the dataset converter, the skip contract, and **both `SPLAT_BACKEND` drivers** (Brush, the default, and Spirula Studio) with the measured A/B between them. |
| [pipelines/splat-align.md](pipelines/splat-align.md) | Fitting a trained splat to the scan's metric ground calibration. |
| [pipelines/panoptic-scan.md](pipelines/panoptic-scan.md) | Per-keyframe panoptic segmentation and the lift that turns its 2D segments into world positions. |
| [pipelines/4d-person.md](pipelines/4d-person.md) | Person capture as an animated splat sequence — the one job type that delegates off-box (ADR 0006). |
| [pipelines/SPLAT_DETECT_ROADMAP.md](pipelines/SPLAT_DETECT_ROADMAP.md) | Where splat-based detection is heading. |

## adr/ — decisions

Start at [adr/README.md](adr/README.md) for the index. ADR 0001 (reuse the
existing domain model) is the one most likely to apply to a change you are
about to make.

## factory/ — ticket waves

Waves live in numbered folders with a `README.md` each; see
[FACTORY.md](FACTORY.md) for the workflow and
[factory/TICKET_TEMPLATE.md](factory/TICKET_TEMPLATE.md) for the shape of a
ticket. `factory/atlas.html` is the living picture of the system.

---

_Provenance: the original project request is frozen at
[../history/ORIGINAL_REQUEST.md](../history/ORIGINAL_REQUEST.md). Timelines live
only in [roadmap.md](roadmap.md); system design lives only in
[architecture.md](architecture.md)._
