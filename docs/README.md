# Companion Scan documentation

[0.2.10 release guide](release/README.md) · [Location and consent](release/location-behavior.md) · [Review listing fields](release/store-copy.md) · [Video campaign](release/marketing.md)

[Project setup](../README.md) · [Current screenshots](images/screens/current/README.md) · [Architecture](architecture.md) · [Release gates](roadmap.md#release-gates)

## Find a screen

[Compare devices](product/DEVICE_PARITY.md) · [Phone and tablet workflow](ui-flow/README.md) · [Native apps and WebKit](images/screens/devices/README.md) · [Browser tools](images/screens/browser/README.md) · [Editor and guides](images/screens/editor/README.md) · [Headsets](images/screens/xr/README.md)

[![Proposed kitchen viewed from above in the Scan editor](images/screens/editor/top.png)](images/screens/editor/README.md)

## Choose a starting point

| I want to… | Start here | Check the result |
| --- | --- | --- |
| Try the app without a device | [Explore a simulated space](SIMULATION.md) | [Repeat 22 Ask Companion scenarios](product/SCANNER_REHEARSALS.md) |
| Capture my first room | [Sign in, mark the floor and save](product/SCAN_A_ROOM.md) | [Verify the separate receipts](architecture.md#native-capture-receipts) |
| Scan one room from two devices | [Join the same room](paired-room.md) | [Compare directed marks and measured walls](../tests/unit/node/room_sync.test.ts) |
| Make a model | [Build a 3D room](targets/room-reconstruction.md) | [Inspect the room package](testing/ROOM_PACKAGE.md) or [review a splat](testing/SPLAT_REPLAY.md) |
| Ask about a walk or saved Place | [Use the green orb](operations/SCENE_COMPANION.md) | [Inspect evidence and follow-ups](../tests/unit/server/scene_agent_conversation.test.ts) |
| Compare inventory | [Live counts and planning](operations/SCENE_COMPANION.md#compare-live-counts) | [Test a changed view or a partial count](testing/ASK_SPATIAL_REHEARSAL.md#inventory-and-practice-checks) |
| Rehearse a handoff | [Practice on one saved walk](operations/AGENT_MCP.md#rehearse-an-inventory-handoff) | [Separate practice from the proposed instructor pilot](product/SCENE_COACH.md) |
| Ask ChatGPT across saved scans | [Connect a Companion account](operations/SCAN_LIBRARY.md) | [Check a photo and a reviewed match across two visits](testing/SCAN_LIBRARY.md) |
| Limit an external assistant to one Place | [Choose a client and grant](operations/AGENT_MCP.md#choose-a-connection) | [Review what spatial tools reveal](operations/SPATIAL_MCP.md) |
| Document a detail or compare two visits | [Quick capture and private photo handoff](pipelines/field-observations.md) | [Review and revoke a photo link](pipelines/field-observations.md#review-a-return-visit) |
| Take a room into Pascal Editor | [Review a wall and export an editable copy](pipelines/pascal-editor.md) | [Check the handoff locally](pipelines/pascal-editor.md#replay-and-check-a-handoff) |
| Share only selected photos | [Prepare an expiring evidence export](operations/SCAN_EVIDENCE.md) | [Verify the client received the right photo](operations/SCAN_EVIDENCE.md#check-the-answers) |
| Troubleshoot a walk | [Camera or save issues](product/SCAN_A_ROOM.md#check-the-save) · [Ask issues](operations/SCENE_COMPANION.md#if-ask-cannot-answer) | [Check hardware evidence](operations/AR_DEVICE_SUPPORT.md) and [record a repeatable case](change-evidence.md) |
| Operate a server | [Deploy Scan](operations/DEPLOY.md) | Check [vision requests](operations/HUB_POOL.md), [private workers](operations/SCAN_COMPUTE.md) and [access boundaries](architecture.md#roles--tokens-world_strict_auth) separately |
| Decide what to ship | [Review the next release](roadmap.md#release-gates) | [Compare supported targets](targets/README.md) and [record hardware evidence](testing/DEVICE_TEST_KIT.md) |

**For developers.** From the repository root, run `npm run test:companion:sim` with the dependencies and Playwright browsers installed. Open `test-results/companion-sim/review.html` to compare conversations, evidence and camera highlights. The [simulation runner](../tests/support/run-companion-sim.ts) uses local services. Read [how the scenarios work](product/SCANNER_REHEARSALS.md) before interpreting scripted replies or timing an optional model.

## Release and partner materials

- [Device and load checks](release/device-load.md) · [Capture and save benchmark](../scripts/bench-capture-save.mjs)
- [Change and release evidence](change-evidence.md) · [Build channels](targets/README.md#releases) · [License FAQ](License-FAQ.md)
- [Store listing copy](release/store-copy.md)
- [AMD evaluation guide](partners/amd-evaluation.md)

## Top level

| Doc | What it covers |
|---|---|
| [../README.md](../README.md) | Front door: what Companion Scan is, the device-target matrix, the common server, quick setup, server settings and sign-in, the engine-agnostic inference explainer, and pointers into every other doc. |
| [architecture.md](architecture.md) | System diagrams, capture trace, access checks, route reference, job types and deployment topology. |
| [roadmap.md](roadmap.md) | Release gates, implementation evidence, open questions and pilot acceptance checks. |
| [FACTORY.md](FACTORY.md) | The Factory ticket workflow, the atlas, and how a wave justifies itself. |

## audits/ — dated reviews

| Doc | What it covers |
|---|---|
| [Editor artifacts](audits/2026-08-30-scan-artifacts-and-editor.md) · [Scan review](audits/2026-11-02-companion-scan-review.md) | Earlier editor and product assessments. |
| [Publish readiness](audits/2026-11-11-publish-readiness.md) · [Goal readiness](audits/2026-11-13-goal-readiness.md) | November snapshots. Use the current release gates for decisions. |
| [audits/2026-11-27-mobile-room-scan-parity.md](audits/2026-11-27-mobile-room-scan-parity.md) | Phone/LiDAR room scanning, a static Quest scan-app comparison, open-source options, and a staged parity plan. |

## targets/ — device targets

| Doc | What it covers |
|---|---|
| [targets/README.md](targets/README.md) | The target matrix, where the device checklists are, and how the desktop and Android apps are built and released. |
| [targets/web-8thwall.md](targets/web-8thwall.md) | The web scanner on the 8th Wall engine: iPhone and iPad Safari. |
| [targets/web-webxr.md](targets/web-webxr.md) | The web scanner on WebXR: Android Chrome with ARCore, and the Meta Quest Browser, with the headset world editor. |
| [targets/android-arcore.md](targets/android-arcore.md) | The Android app on its own ARCore session (`ScanAR`), with 8th Wall and WebXR as the fallback. |
| [targets/android-8thwall.md](targets/android-8thwall.md) | The Android app built with `VITE_AR_RUNTIME=8thwall`, which starts on the 8th Wall engine. |
| [targets/meta-quest.md](targets/meta-quest.md) | Native Spatial SDK capture and room sharing. [Measured-room tests](../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/RoomCaptureTest.kt). |
| [targets/ios.md](targets/ios.md) | The iOS app on ARKit (`ScanAR`, drawn with RealityKit, ADR 0012), with its world maps. |
| [targets/server.md](targets/server.md) | The common Scan server: the Node API, the `WorldJob` system, the reconstruction and splat pipeline, and inference. |
| [targets/android-webxr.md](targets/android-webxr.md) | WebXR-only shell and fallback checks. |
| [targets/pico.md](targets/pico.md) | Browser, shell and runtime constraints. [First run](testing/FIRST_RUN_PICO_4_PRO.md). |
| [targets/xreal-aura.md](targets/xreal-aura.md) | Aura browser and shell, [Android XR probe](../android-xr/README.md) and [Unity prototype](../unity/aura-scanner/README.md). |
| [Desktop](../desktop/README.md) | Editor, viewer and [local Mac training](../tests/unit/node/mac_splat_solve.test.ts). |

## product/ — what it is and how it behaves

| Doc | What it covers |
|---|---|
| [Current app screens](images/screens/current/README.md) | Visual reference for the current interface. |
| [Camera exchange](product/RECONSTRUCTION_INTERCHANGE.md) · [Local splat inspection](product/SPLAT_INSPECTION.md) | Convert calibrated captures, check depth and inspect Gaussian centres without editing a Place. |
| [Capture integrations](product/CAPTURE_ENGINE_INTEGRATIONS.md) · [Spatial tool review](product/SPATIAL_TOOL_REVIEW.md) | Implemented inspection paths and proposed integrations. |
| [Station handoff pilot](product/SCENE_COACH.md) · [EducationXR comparison](product/EDUCATIONXR_COMPARISON.md) | Open-book exercise, evaluation results and proposed training workflows. |
| [Scan interface standard](product/SCAN_INTERFACE.md) | Portal colours, wrist and phone layout, editor controls and sign-in checks. |
| [product/SCANNER_REHEARSALS.md](product/SCANNER_REHEARSALS.md) | 22 conversations, automation and review criteria for the camera and editor. |
| [product/SCAN_A_ROOM.md](product/SCAN_A_ROOM.md) | Scan a room from QR sign-in through phone, Quest or browser capture, verify floor marks, and compare walks in the editor. |
| [product/PLACE_SCAN_DESIGN.md](product/PLACE_SCAN_DESIGN.md) | **Current product contract** — Place/Area/Scan/Layer/Thing vocabulary, capture and upload flows, alignment, processing, sharing, GIS, and migration rules. |
| [product/UX_FLOW.md](product/UX_FLOW.md) | The everyday-user first-time journey (FTUE) — the happy path from place selection through capture or upload, calibration, structure, reconstruct, and share. |
| [product/UI_MANUAL.md](product/UI_MANUAL.md) | Surface-by-surface UI reference — the exhaustive control catalog for the AR HUD, start screen, and desktop editor. |
| [ui-flow/](ui-flow/README.md) | Phone and editor flows captured by browser tests. |
| [product/ui-flow/](product/ui-flow/README.md) | Earlier phone flows for comparison. |
| [product/ui-manual/](product/ui-manual/) | Screenshots backing the UI manual. |

## operations/ — running it

| Doc | What it covers |
|---|---|
| [Capture patterns](operations/CAPTURE_PATTERNS.md) · [Room details](operations/ROOM_TRACKING.md) | Choose a path and inspect changes in a room. |
| [operations/SCENE_COMPANION.md](operations/SCENE_COMPANION.md) | Ask, guide, highlight, review and undo. |
| [operations/AGENT_MCP.md](operations/AGENT_MCP.md) | Set up Place-scoped clients and revoke access. |
| [operations/SPATIAL_MCP.md](operations/SPATIAL_MCP.md) | Query layout, measures and observation candidates. |
| [operations/MEMORY_PLACES.md](operations/MEMORY_PLACES.md) | Send reviewed results to Companion Memory. |
| [operations/PRIVACY.md](operations/PRIVACY.md) | Draft store notes for data collection, retention and deletion. |
| [operations/SCAN_COMPUTE.md](operations/SCAN_COMPUTE.md) | Enroll private reconstruction, mask and splat workers. |
| [operations/GPU_BACKENDS.md](operations/GPU_BACKENDS.md) | Compare compute paths and hardware requirements. |
| [operations/DEPLOY.md](operations/DEPLOY.md) | Self-hosting and deployment — the API server, Vite proxy, Ollama, and Tailscale/HTTPS setup. |
| [operations/PLATFORM_SUPPORT.md](operations/PLATFORM_SUPPORT.md) | What runs on which OS and accelerator, what is untested, and `server/capabilities.ts` — the probe that answers "what can this machine actually do?" for your own box. |
| [operations/AR_DEVICE_SUPPORT.md](operations/AR_DEVICE_SUPPORT.md) | Which phones have run the live scanner and how we know, and where runtime anchors exist. |
| [operations/CI.md](operations/CI.md) | What CI runs, and what it deliberately does not. |
| [operations/COMPANION_HUB.md](operations/COMPANION_HUB.md) | How Scan finds Companion Memory, the vision model and Companion Account sign-in when the Companion Hub installs it, and how the phone, desktop and Quest apps reach it there. |
| [operations/HUB_POOL.md](operations/HUB_POOL.md) | A self-hosted Scan server using the inference pool of a Companion Hub of your organization: `npm run hub -- connect`. |
| [operations/GIMBAL_INTEGRATION.md](operations/GIMBAL_INTEGRATION.md) | DJI Osmo Mobile 6 gimbal control over BLE, the `osmo-gimbal` MCP server, and automated grid capture into the ingest pipeline. |
| [operations/COLMAP_SETUP.md](operations/COLMAP_SETUP.md) | Installing COLMAP for the `colmap-poses` pose solve — including why the supported install lands somewhere `which` cannot see. |

## testing/ — how it is verified

| Doc | What it covers |
|---|---|
| [Web scanner parity](web-simulator-parity.md) · [Synthetic round trip](testing/STEEL_THREAD.md) | Separate fixture, browser engine and server readback checks. |
| [Ask simulations](testing/ASK_SIMULATION.md) · [Spatial rehearsal](testing/ASK_SPATIAL_REHEARSAL.md) | Rehearse headset input, review evidence and check inventory practice. |
| [Quest 3](testing/FIRST_RUN_QUEST_3.md) · [XREAL Aura](testing/FIRST_RUN_XREAL_AURA.md) · [PICO 4 Pro](testing/FIRST_RUN_PICO_4_PRO.md) | Device-specific first runs and limitations. |
| [Indoor mapping matrix](testing/INDOOR_MAPPING_MATRIX.md) | Compare positioning options and evidence requirements. |
| [Synthetic captures](testing/SCAN_SESSION_REPLAY.md) | Generate a controlled input, inspect the [Meta replay](testing/META_SIMULATOR_REPLAY.md) and compare [virtual paths](testing/VIRTUAL_SCAN_PATHS.md). |
| [Scene review](testing/SCENE_REVIEW_PARITY.md) | Inspect [object identity](testing/OBJECT_IDENTITY_REVIEW.md), [reconstruction](testing/RECONSTRUCTION_REVIEW.md) and [return visits](testing/INDOOR_POSITION_REPLAY.md). |
| [Field detection](testing/FIELD_DETECTION.md) | Compare panorama observations and [focused passes](testing/field-focus.md). |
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
| [Visual positioning](pipelines/visual-positioning.md) · [VPS worker](../subsystems/vps-worker/README.md) | Localize against retained references. |
| [Segmentation choices](pipelines/segmentation-models.md) · [Interactive assets](pipelines/physag3d.md) | Compare mask models and inspect the single-keyframe asset job. |
| [Unsplat](pipelines/unsplat.md) · [Splat detection setup](splat-detect.md) | Export for Blender or configure detection over a trained splat. |
| [Model selection](pipelines/spatial-model-review.md) | Compare [mask engines](pipelines/mask-engines.md), [nature surveys](pipelines/nature-mapping.md) and [species suggestions](pipelines/inat-species.md). |
| [Scene graph](pipelines/scene-graph.md) | Trace [object tags](pipelines/scan-tags.md), [mask evidence](pipelines/grounded-sam2.md) and [mesh export](pipelines/object-mesh.md). |
| [Registration](pipelines/place-register.md) | Evaluate a proposed transform, [refine poses](pipelines/pose-refine.md) or plan a [localization pilot](pipelines/openvps.md). |
| [pipelines/colmap-poses.md](pipelines/colmap-poses.md) | COLMAP pose solve — the CPU path to `poses.json` + a sparse seed cloud, and the quality verdict that says whether the solve is usable. |
| [pipelines/lingbot-map.md](pipelines/lingbot-map.md) | LingBot-Map reconstruction integration — point cloud + poses from a session. |
| [pipelines/keyframe-depth.md](pipelines/keyframe-depth.md) | A measured depth map with each keyframe: the contract a capture device (the Quest first) writes to, and what the server keeps. |
| [pipelines/splat-toolbox.md](pipelines/splat-toolbox.md) | Splat tools index — the desktop editor's Splat Toolbox (train, download `.ply`, splat-detect). |
| [pipelines/splat-train.md](pipelines/splat-train.md) | Dataset conversion and Brush versus Spirula measurements. See [trainer selection](architecture.md#splat-trainers-are-a-selectable-backend-not-a-second-job-type) for the SplatKit path. |
| [pipelines/splat-align.md](pipelines/splat-align.md) | Fitting a trained splat to the scan's metric ground calibration. |
| [pipelines/panoptic-scan.md](pipelines/panoptic-scan.md) | Per-keyframe panoptic segmentation and the lift that turns its 2D segments into world positions. |
| [pipelines/4d-person.md](pipelines/4d-person.md) | Experimental person clips and sequence playback. [New capture is off by default](../tests/unit/node/capture_intent.test.ts). |
| [pipelines/SPLAT_DETECT_ROADMAP.md](pipelines/SPLAT_DETECT_ROADMAP.md) | Where splat-based detection is heading. |

## Companion tools and fixtures

- Compare [Scan assist](../subsystems/scan-assist/README.md), [the Agent MCP test server](../scripts/agent-mcp-check/README.md) and [local splat inspection](product/SPLAT_INSPECTION.md).
- Rehearse [speech interruption](../scripts/voice-replay/README.md) or [a simulator reconstruction](../scripts/simulator-nerf/README.md). Check [real photo provenance](../test-data/real/README.md) before using example data.
- Review [object tracks](../server/tracking/README.md), [person clips](../subsystems/4d-capture/README.md) or [gimbal control](../subsystems/osmo-ble/README.md).
- Check [verification gates](../spec/README.md) and the [scan contract fixtures](../tests/fixtures/scan-contract/README.md).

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
