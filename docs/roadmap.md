# Roadmap

[Current interface coverage](product/DEVICE_PARITY.md) distinguishes browser and emulator checks from the [physical device test kit](testing/DEVICE_TEST_KIT.md).

[Guided tours, media export and the Captures Studio comparison](product/CAPTURES_STUDIO.md) cover the editor prototype, operator handoff and remaining release checks.

The first release goal is a walk someone can **save, reopen and question**. A second walk should make the room easier to understand without risking either original. The next decisions depend on evidence from the scanner, server and editor.

[System architecture](architecture.md) · [Screen gallery](images/screens/current/README.md) · [Simulator rehearsals](product/SCANNER_REHEARSALS.md) · [Hardware evidence](targets/README.md) · [Exploratory pilots](#later--exploratory)

## Field visits and design handoff

| Workflow | Local verification | Remaining acceptance |
| --- | --- | --- |
| Keep a detail without starting a walk | [Quick capture](pipelines/field-observations.md), [account switch](../tests/mock-quick-capture.spec.ts), [server receipts](../tests/unit/server/field_observation.test.ts) | Verify actual cameras and microphones, cold restart offline and recovery on shared devices. Scope a durable per-account upload receipt before introducing native background transfer. |
| Ask for a specific second view | [Photo request](../tests/unit/node/scene_shot.test.ts), [photo quality hints](../tests/unit/node/observation_detail.test.ts), [duplicate warning](../tests/unit/server/observation_duplicate.test.ts) | Bind verified pose and object identity across real phone and headset visits. Check legibility and evidence independently of human approval. |
| Review before leaving | [Local preview and queue resume](../tests/unit/node/finish_preview.test.ts), [camera](../tests/unit/node/footprint_camera.test.ts) | Verify haptics and preview timing under load. Test device shutdown independently of app resume. |
| Review and hand off two photos | [Private comparison and expiry](../tests/unit/server/field_observation.test.ts) | Review accessible guest links on deployed routes. Add typed measurement evidence and team assignment only with scoped review permissions. |
| Revise an architectural drawing | [Pascal handoff](pipelines/pascal-editor.md), [local edit and undo](../tests/support/check-pascal-scene.py) | Inspect real wall offsets, review mesh fallbacks, register the capture layer and verify a hosted editor workflow on a disposable project. |

## Spatial research priorities

[Review the December 21 decisions and acceptance exercise](pipelines/spatial-research-decisions.md). P0 pairs a targeted second look with dated, scoped retrieval and an independent training check. Track equal-ray correction separately from added stereo samples. P1 tests streaming pose, masked splat training, editable scene export and mesh inspection on copies. Keep generated views separate from observations.

The [ViPE, MoGe and ROSA review](pipelines/pose-depth-and-ask.md) adds a Corridor exercise. First have Ask explain which doorway still needs a photo. Guide the next view using available depth edges. Test pose recovery separately on continuous video with withheld tracking intervals.

## Release gates

**Scope of the December 20 review.** The baseline at `48065872` includes [camera exchange and voice changes](https://github.com/companionintelligence/Companion-Scan/pull/591) and [Ask claim checks](https://github.com/companionintelligence/Companion-Scan/pull/592). The local candidate through `b994b45b` adds [kit calculations](../tests/unit/server/scene_agent_inventory.test.ts), [one-turn live comparison](../tests/mock-rescan-guide.spec.ts) and [saved-walk practice](../tests/unit/server/agent_mcp_server.test.ts). Check the installed client and server revisions before using these examples. [Instructor approval, assignments and transfer testing](product/SCENE_COACH.md) remain proposals.

P0 protects the current walk and its evidence. P1 expands what a person can do with verified results. These are proposed exit checks. No item here establishes a store submission, a deployment or hardware acceptance.

| Order | Owner and outcome | What to do next | Evidence required to advance |
| --- | --- | --- | --- |
| P0.1 | Client · Find the controls | Rehearse sign-in from a paired account, cancel a switch, then find the room and start capture. Repeat with long server names, small viewports and landscape orientation. | [Account tests](../tests/mock-pair-entry.spec.ts) and [camera controls](../tests/mock-phone-guide-dock.spec.ts). No duplicate Account entry, covered button or misplaced upload. |
| P0.2 | Capture and API · Recover a walk | Run each save order with a dropped reply, tracking reset, pending photo and refused floor mark. Show which parts arrived before asking for another scan. | [Save replay](../tests/unit/server/scan_upload_restart.test.ts) and [room receipts](../tests/unit/server/capture_rooms.test.ts). One saved source per accepted walk. No false alignment success. |
| P0.3 | Agent and editor · Inspect a claim | Repeat the [22 conversations](product/SCANNER_REHEARSALS.md). Ask a follow-up after an angle change and again after changing the room. Review an occluded tag, a rename and undo. | [Live guide](../tests/mock-rescan-guide.spec.ts), [scope reset](../tests/mock-scene-companion.spec.ts), [editor edits](../tests/mock-companion-edit.spec.ts). Each numeric claim has evidence or an explicit unknown. No cross-room answer or unconfirmed edit. |
| P0.4 | Field QA · Verify one physical room | After simulator review, use two devices with the same ordered marks. Record versions, both save receipts, independent wall measurements and an editor readback. | [Paired-room protocol](paired-room.md) and [acceptance sequence](#two-devices-one-measured-room). A rejected fit keeps two usable walks. |
| P1.1 | Reconstruction · Keep the best model | Replay all nine rooms with baseline and held-out views. Recheck the Game Room outline, high ceiling, repeated furniture and weak texture patches. | [Room replay](testing/SCENE_REVIEW_PARITY.md), [splat comparisons](testing/SPLAT_REPLAY.md) and [object review](testing/OBJECT_IDENTITY_REVIEW.md). Record per-room coverage, scale, false merges, image error and latency before replacement. |
| P1.2 | Operations · Explain waiting and failures | Interrupt a worker and reconnect a client. Compare cold and warm response times for recognition, direct evidence, model answers and reconstruction. | [Worker tests](../tests/unit/server/compute_pool.test.ts), [recognition tests](../tests/unit/server/recognition_pool.test.ts) and [job outcomes](../tests/unit/server/job_outcome_route.test.ts). Show queue time, retries, original result and worker eligibility. |
| P1.3 | Delivery · Share only the intended result | Compare a counts summary, a scoped agent grant and an exported model. Revoke access while a client is connected. Open the export independently. | [MCP keys](../tests/unit/server/agent_mcp_keys.test.ts), [publication checks](../tests/mock-editor-scan-pick.spec.ts) and [export tests](../tests/unit/server/server_core_world_export_layers.test.ts). Document exactly what each recipient can retain. |

### What to check before a field walk

| Step | Ready to advance when | Reproduce |
| --- | --- | --- |
| Account recovery | An unapproved switch leaves the first account active. A second account cannot replay its pending uploads. Returning to the original account can retry with a fresh credential. | [Phone pairing](../tests/mock-pair-entry.spec.ts) · [Native queue](../tests/unit/node/wp-held-uploads.test.ts) |
| Find during capture | A tag arriving while a filter is open appears without losing a drafted question. Check a named object and an off-camera match. | [Live picker and guide](../tests/mock-rescan-guide.spec.ts) |
| Missed surface | Skip a ceiling. The measured count stays at zero and restarting the guide restores the prompt. A stale XR tap cannot finish the walk. | [Phone](../tests/mock-native-ar.spec.ts) · [XR panel](../tests/unit/node/xr_session_panel_scene.test.ts) |
| Review on a phone | Rotate from a short landscape window to portrait. The room list, Show, object details and Recenter stay reachable. | [Navigation](../tests/mock-editor-navigation.spec.ts) · [Screen tour](images/screens/current/README.md) |

Keep simulator results separate from the field record. For P0.4 collect real tracking, room alignment, camera permission, wrist input and voice evidence when a device run is scheduled.

### Record a decision

For each run keep the revision, target, scenario and input revision, expected result, observed result and evidence link. Record skipped checks and unresolved failures alongside passes. Use synthetic or approved redacted evidence in the repository. Keep credentials, household imagery and device identifiers out of public reports.

| Evidence | What it can establish | What still needs a separate check |
| --- | --- | --- |
| [Scripted browser run](../tests/mock-companion-rehearsal.spec.ts) | Layout, interaction, history and camera responses to known tags | Natural language quality and camera recognition |
| [Local API run](../tests/support/rehearse-companion.ts) | Route handling and replies for controlled inputs. Record whether a scripted Hub or local model answered. | Performance of an installed Hub pool |
| [Synthetic room replay](testing/META_SIMULATOR_REPLAY.md) | Differences between implementations on the same inputs | Real tracking stability, measurement error and physical input |
| [Field walk](testing/HOUSE_VALIDATION.md) | Behavior on the named build, runtime, device and property | Other hardware, other sites and release availability |

## Implemented in source

This section inventories implemented paths in the checkout. The linked tests define their scope. See [the target matrix](targets/README.md) for prior build and device evidence and [test infrastructure](testing/TEST_INFRA.md) for broader suite coverage.

### Capture (phone)

- [Capture intent](../tests/unit/node/capture_intent.test.ts) and [runtime selection](../tests/unit/node/native_ar_runtime_select.test.ts) use available capture methods. New person capture is off unless built with `VITE_ENABLE_PERSON_CAPTURE=true`. [Recorded 4D playback](../tests/unit/node/splat4d_window.test.ts) remains a separate path.
- The [camera guide](../tests/unit/node/room_photo_views.test.ts) and [Finish sheet](../tests/unit/node/footprint_finish.test.ts) surface gaps. Use the [save receipt](architecture.md#native-capture-receipts) to check room and mark status independently.

### Inference (engine-agnostic)

[Server inference](architecture.md#inference-engine-engine-agnostic) supports selectable engines. A capable web browser can opt into WebGPU for recognition. [App builds use the server](../tests/unit/node/inference_router.test.ts). The [Hub vision pool](operations/HUB_POOL.md) and [private compute workers](operations/SCAN_COMPUTE.md) have separate enrollment and data paths.

### Spatial + storage

[Session handling](../tests/unit/server/keyframe_routes.test.ts), [room sync](../tests/unit/node/room_sync.test.ts) and [save retries](../tests/unit/server/scan_upload_restart.test.ts) distinguish a stored visit from its pose and alignment evidence. A room invitation or a completed image upload alone cannot certify an aligned room.

### Companion Scan Editor (`/editor`, implemented by `viewer.html`)

Select a Place and inspect the [recorded layers](../tests/unit/server/editor_xr_scan_layers.test.ts). [Compare two selected scans](../tests/unit/server/scene_agent_routes.test.ts) by recorded label counts. Review a [confirmed rename and undo](../tests/mock-companion-edit.spec.ts) or [export a Place](../tests/mock-editor-place-export.spec.ts). See [the Place contract](product/PLACE_SCAN_DESIGN.md) for the data model.

### Optimization pipeline

The [world job queue](architecture.md#world-job-types--processing-worldsslugjobs) handles GLB optimization. The [editor](../tests/unit/server/editor_job_results.test.ts) can surface a skipped job. A usable artifact needs its own check.

### Realtime + reconstruction jobs

- [Build a room](targets/room-reconstruction.md) from measured geometry and camera evidence or [export a room package](testing/ROOM_PACKAGE.md) for another application.
- [Mask jobs on save](../tests/unit/server/masks_on_save.test.ts) and [automatic Quest training](../tests/unit/server/quest_auto_train.test.ts) require explicit setup and eligible sources. Check [splat candidates](../tests/unit/server/splat_candidate.test.ts) before publication.
- The normal editor omits [placeholder controls](../tests/unit/node/honest_placeholders.test.ts). Experimental builds can restore previews with `VITE_ENABLE_PLACEHOLDER_JOBS=true`. Older no-op reports can remain in job history.

### App shell + UX

[Account access](../tests/unit/node/footprint_settings.test.ts) brings sign-in and switching together. [Ask Companion](operations/SCENE_COMPANION.md) prioritizes suggestions from live labels and supports direct Find and Guide commands. Its context is bounded to the active space and recent turns. External agents need their own [Place grants](operations/AGENT_MCP.md).

### QA

Use `npm run test:companion:sim` for the [interactive review](product/SCANNER_REHEARSALS.md). Use the [device test kit](testing/DEVICE_TEST_KIT.md) and [house validation](testing/HOUSE_VALIDATION.md) to plan field acceptance.

## Near-term

Use the [release gates](#release-gates) for order. The sections below record the evidence, constraints and open work for each area.

### Field surveys and step-by-step work

Use [the six-panorama comparison and model decisions](testing/FIELD_DETECTION.md) to choose the next trial. These are development results. The [survey guide](pipelines/nature-mapping.md) and [spatial model review](pipelines/spatial-model-review.md) define the workflows and checks.

The [15-panorama replay](testing/field-focus.md) found 20 more matching observations using [focused passes](pipelines/mask-engines.md). Tree trunks account for 18 of those gains. Try a shorter list on dense views that already use all 12 slots. Benchmark the time cost on held-out scenes before expanding background jobs. Evaluate [local species suggestions](pipelines/inat-species.md) separately on close-ups, including similar species absent from the catalog.

1. **P0 · Find the right subject.** Offer separate wide and close-up prompts for a garden, forest, kitchen and PC bench. Save the exact prompt, model revision and source frame with each result. Keep conflicting labels in photo review. Count wrong-context suggestions and duplicate objects alongside misses.
2. **P0 · Link evidence across distance.** Start at a plot, trail segment, counter or chassis. Select one patch, ingredient or slot, take a second angled view, then attach a detail. Preserve unplaced photos offline. Require independent geometry for 3D placement. Test adjacent shrubs, two similar DIMMs, a divided ingredient and reacquisition after tracking loss.
3. **P0 · Keep uncertainty visible.** A descriptive short list can be useful even when species or part number remains unknown. Require confirmation before changing the inventory. Keep precise locations, EXIF, serials and private work images out of public shares and default agent responses.
4. **P1 · Revisit and compare.** Add a dated map, list and evidence view with a prior-stage overlay. Register overlapping local segments to measured landmarks, retain uncertainty, and test a reversed route. Allow coarse geography to re-rank a taxon only by choice. Preserve the image-only candidates, taxonomy version and user decisions. Compare cultivated and wild plants separately.
5. **P1 · Qualify specialist models.** Compare small custom segmentation exports with fixed and prompted baselines on independent sites, kitchens and boards. Verify vocabulary, precision, device, memory, latency, mask quality and identity continuity before allowing automatic jobs or pool scheduling. Use reviewed observations for any training set only with permission.

### Scene review and delivery

The [SpAItial and Pointorama comparison](testing/SCENE_REVIEW_PARITY.md) links each gap to current tests and nine room replays. See [capture, quality and compute](testing/RECONSTRUCTION_REVIEW.md), [object review](testing/OBJECT_IDENTITY_REVIEW.md), [room packages](testing/ROOM_PACKAGE.md) and [plan corrections](../tests/unit/server/floor_plan_review.test.ts) for implementation and checks.

1. **P0 · Show missing coverage.** The [camera guide](../tests/unit/node/room_photo_views.test.ts) and [Finish sheet](../tests/unit/node/footprint_finish.test.ts) now call out measured surfaces outside acknowledged views. Keep a save option visible. Next, check visibility against depth and masks. A framed wall behind a cabinet and an inferred texture must never count as direct evidence. Repeat the high ceiling, Game Room and doorway holds on touch and headset.
2. **P0 · Protect object identity.** [Observation review](testing/OBJECT_IDENTITY_REVIEW.md) supports comparing source photos and masks, linking identities and splitting observations. More groups appeared in the latest replay, but High ceiling and L-shape lost groups. Annotate repeated objects, score precision, recall and false merges, then confirm undo survives reopening on another client.
3. **P0 · Compare before replacing.** [Candidate checks](../tests/unit/server/splat_candidate.test.ts) stage the new fit before publishing. Keep the previous fit for the L-shape regression. Add revision rollback, independent depth and worst-patch comparisons. Recheck interrupted fits, stale previews and trackers after a rescan.
4. **P1 · Edit plans against the cloud.** The [nine-room replay](testing/SCENE_REVIEW_PARITY.md#nine-room-follow-up) now closes all nine point outlines. Eight are within 5% of reference area. Game Room needs measured wall support. Office and Trapezoidal still have corner errors above 1.5 m. Extend [single-contour review](../tests/unit/server/floor_plan_review.test.ts) to shared corners and hosted openings across rooms with undo. Reopen SVG, DXF and IFC and compare dimensions, corners and area. Check two floors, stairs, cabinets and a facade.
5. **P1 · Package one room for different users.** [Room packages](testing/ROOM_PACKAGE.md) combine a metric surface, camera transforms, proxy collision and an optional compatible splat. Test round trips in two independent importers. Compare door clearance and camera reprojection. Expand reviewed USD boxes to individual meshes only after support and collision checks pass.
6. **P1 · Review and automation.** Keep [fact queries](operations/AGENT_MCP.md) read-only. The [opt-in compute API](testing/RECONSTRUCTION_REVIEW.md#authorize-one-reconstruction) quotes, submits, tracks and cancels scoped work. Test interruption after submit and revocation while clients reconnect. Reconcile the existing job after a server restart before offering another paid run.

### Ask Companion during capture and review

1. **P0 · Verify the conversation on real walks.** The [green orb and API](operations/SCENE_COMPANION.md) share task evidence with [MCP](operations/AGENT_MCP.md#ask-about-a-task). Repeat the [browser scenarios](../tests/mock-scene-companion.spec.ts) on phone and desktop shells. Verify the on-device microphone, audio interruption, tracking latency and a change of account mid-question. Check that the spoken answer stops when the room changes.
2. **P0 · Benchmark evidence and speed separately.** Extend the [route regressions](../tests/unit/server/scene_agent_routes.test.ts) with shuffled categories, conflicting views, multilingual prompts, partial floor plans and unanswered questions. Require an observation or an explicit unknown for every numeric claim. Time the first request and warm requests independently.
3. **P1 · Verify headset controls.** The [Quest wrist panel and immersive WebXR guide](operations/SCENE_COMPANION.md#guide-a-walk) have automated coverage. Confirm in passthrough that Stop stays reachable, declining voice access leaves the presets usable and tracking loss pauses guidance. Check PICO and Android XR input separately before promising parity with Quest.
4. **P1 · Compare observations.** [Live differences](../tests/mock-rescan-guide.spec.ts) and [saved comparisons](../tests/unit/server/scene_agent_routes.test.ts) cover label counts. [Confirmed renames](operations/SCENE_COMPANION.md#change-a-name-in-the-editor) have an undo path. Add side-by-side evidence for choosing between sightings and separate review and undo for any future move, delete or merge action.

### Teach a task in a scanned space

1. **P0 · Rehearse a handoff.** The [read-only exercise](operations/AGENT_MCP.md#rehearse-an-inventory-handoff) asks for a count and an evidence-limited decision. Test missing categories, low confidence, stale answers and unsupported claims of physical readiness. Grade unfamiliar tasks separately from known replays.
2. **P0 · Prepare an instructor pilot.** Follow the [scene coach plan](product/SCENE_COACH.md) to attach reviewed checklist steps to a versioned station, assign a restricted view and invalidate changed bindings. Keep instructor approval separate from model feedback.
3. **P1 · Measure transfer.** Compare an unaided second attempt in a different layout against an illustrated checklist. Use the [EducationXR review](product/EDUCATIONXR_COMPARISON.md) to decide when embedded delivery, instructor controls or LMS exchange justify their cost.

### Indoor mapping and return visits

Use the [feature matrix](testing/INDOOR_MAPPING_MATRIX.md) to distinguish a saved observation, a route and a live position. Prioritize a private home or office that works without a venue deployment.

1. **P0 · Find an item on the correct floor.** [Floor selection](../tests/mock-editor-indoor.spec.ts) uses explicit room membership, scopes the lists and labels, and follows Find results across levels. Keep unassigned rooms discoverable. Verify two buildings with repeated floor and room names, a basement, a mezzanine and an item moved between visits. Show the source and observation time beside each result.
2. **P0 · Refuse uncertain alignment.** The [nine-room positioning replay](testing/INDOOR_POSITION_REPLAY.md) accepted 60/72 visits with up to 32 references, but only 23/72 after excluding close views. The [paired rerun](testing/INDOOR_POSITION_REPLAY.md#guarded-return-matching) raised strict alignment from 23 to 37 of 72, including 7 of 8 in Game Room, at a higher CPU cost. Keep manual floor selection and the two sync marks available. Compare image diversity and spatial sampling without access to the test poses. Include [repeated floors on small maps](testing/INDOOR_POSITION_REPLAY.md#repeated-floors-in-smaller-maps) and prompt for a wall or fixed object after a floor-only refusal. Require a real [three-pass pilot](pipelines/openvps.md#pilot-acceptance), including look-alike rooms on different floors, before offering automatic positioning.
3. **P1 · Connect rooms before suggesting routes.** Add stable IDs for shared boundaries, doors, corridors and vertical connections with direction, reviewed access, clear width and served floors. Test a lift outage, locked door, unknown opening and a step-free route. If a connection is uncertain, show a destination without directions.
4. **P1 · Exchange reviewed geometry.** Start with a private, offline [OSM and IMDF crosswalk](testing/INDOOR_MAPPING_MATRIX.md#what-to-preserve-between-systems). Require an explicit geographic transform. Validate and reopen an owner-approved export in a separate reader and a MapKit sample. Check posted floor names against numeric levels and report any lost features. Exclude captures, private assets and trails by default. Public publication is separate.
5. **P2 · Evaluate positioning providers.** Accept authorized measurements with provider, timestamp, uncertainty, coordinate frame, map revision, level and expiry. Distinguish a phone from a tagged asset. Test stale data, offline use, permission withdrawal, remapped floors and conflicting signals. Pilot one provider at a time against the same checkpoints and installation budget.

### Current development checks

| Priority | Implemented in the current development branch | Next evidence required |
| --- | --- | --- |
| P0 · Save | [Camera and Finish](../tests/unit/node/room_photo_views.test.ts) retain rare ceiling views after a long walk. [Registered depth](../tests/unit/node/coverage_depth.test.ts) can veto an obstructed target. [Replay tests](../tests/unit/server/scan_upload_restart.test.ts) guard a restored edit even when its revision number is reused. | Cover the same wall with and without a foreground obstacle. Disconnect after commit and restart twice. Verify both walks with the same directed marks and compare saved segments. |
| P0 · Locate | [Matched returns](testing/INDOOR_POSITION_REPLAY.md#new-angles-and-map-timing) improved from 37/72 to 41/72 by default, 48/72 with recovery on the same maps. [Matching tests](../tests/unit/python/test_vps_performance.py) cover exact match selection and early refusals. [Competing positions](../tests/unit/python/test_vps_consensus.py) need independent 3D support. | Preserve manual sync on refusal. Verify the Bedroom floor ambiguity, Game Room shelving and high-ceiling position error from an independent route. Keep optional recovery off until field checks pass. |
| P1 · Capture coverage | [Sharp retries](../tests/unit/node/wp-ios-capture.test.ts) and [side-view guidance](../tests/unit/node/room_photo_views.test.ts) help during capture. [Measured viewpoints](../scripts/simulator-nerf/test_plan_simulator_views.py) and a [stereo timing audit](../tests/unit/python/test_simulator_stereo.py) produced four revised reference maps in the [67/72 run](testing/INDOOR_POSITION_REPLAY.md#map-repairs-and-new-views). | Verify real exposure timestamps and observe uncoached walks on phone and headset. Revisit with lighting and furniture changes. Check coverage with 16 references before reducing the map budget. |
| P1 · Review | [Adjacent plan edits](../tests/mock-floor-plan.spec.ts) and [CAD checks](../tests/unit/server/floor_plan_review.test.ts) cover shared corners and openings. [Find](../tests/mock-editor-indoor.spec.ts) can narrow results by floor and room. | Validate a T-junction, multiple openings and repeated floor numbers. Independently measure one shared wall and door on a real property. |
| P1 · Deliver | [Whole Place export](../tests/mock-editor-place-export.spec.ts) gives editors a build action and viewers a download. [Server tests](../tests/unit/server/server_core_world_export_layers.test.ts) cover replaced, moved and deleted scans. | Open a revised Place in two independent readers, compare units and verify revocation during download. |

### Two devices, one measured room

The first release gate is simple. Someone can start a room on a phone, join it
from a headset, tell what each device saved and inspect the overlap. Keep both
original walks available even if alignment fails. Treat these as proposed
acceptance criteria. Passing a fixture alone does not qualify a device.

#### P0 · Make a saved room trustworthy

1. **Capture clients.** Verify the existing [room invitation](../tests/unit/server/capture_rooms.test.ts) across phone and headset. Check that both devices select the same Place and room. Mark the same two spots A → B independently on each device. Show a floor reticle, A, an
   arrow to B and the measured distance. Use the same words on touch, hand
   tracking and controllers. Show which data will leave the device before
   capture. Include approved room planes automatically on Save. Make mesh,
   photos and worker sharing separate choices. Offer a way to continue with
   photos when no measured floor is available.
2. **Check tracking before Finish.** Keep marks, poses and planes in their
   original tracking segment. After a reset, explain which mark needs another
   tap. Give a choice to re-mark or save the walk separately. If tracking
   changes while saving, keep the reviewed geometry together. Queue unresolved
   labels and show progress after exiting the camera. Quarantine implausible
   pose jumps with their camera, depth, plane and hit-test samples. Test a
   one-frame excursion, a persistent shift and a second shift within 500 ms.
   Keep uncertain segments separate. Make the next action
   specific, such as “Rescan the wall behind the sink”.
3. **Solve server.** [Keyed retry tests](../tests/unit/server/scan_upload_restart.test.ts)
   cover a lost response across restart with a writable, single-server cache.
   It retains at most 256 completed keys for 15 minutes. It cannot bridge a
   crash between storing the file and recording the job, and falls back to
   memory if persistence fails. Extend the [owner receipt](../tests/unit/server/capture_rooms.test.ts) with a unified progress view for photos, planes, point, direction, plan, object recognition and model.
   Include the accepted tracking segment and counts. Distinguish delayed,
   rejected, unsupported and saved. Allow the same account to retrieve the
   receipt after reconnect. Retrying the same upload must never duplicate a
   walk. A changed payload must never inherit an old success. Retry transient
   transport errors with a limit. Keep malformed model output out of the
   live request loop and offer a background retry of the affected frames.
   [Unity #108](https://github.com/companionintelligence/companion-unity/pull/108) restored [contract parity](../tests/unit/server/scan_contract.test.ts) for optional [bearing references](../tests/fixtures/scan-contract/scan-sidecar.json) and [409 after restore](../tests/fixtures/scan-contract/withdrawal.json). Run that check with COMPANION_UNITY_DIR set in each joint release. Verify both consumers on devices.
   Count low-confidence-only results separately from truncated or malformed
   detections. Test both sides of the confidence threshold without lowering it.
4. **Editor.** Start with a side-by-side floor plan. Color each walk, expose A
   and its heading, and show floors, shared walls and disagreement in cm and
   degrees. Link a failed check to the affected photo or surface. Keep **Save
   separately** available. Offer **Combine** as a reversible new revision only
   after independent checks. A combined revision must link each tag to its
   source walk and preserve edits. Show how many camera positions lie inside
   each measured footprint. When a walk crosses its boundary, prompt the user
   to verify the chosen room or add the next one. Retain the original path.

**Exit test.** Run both save orders, a network drop after server commit, an
app restart, a permission refusal, a tracking reset before review and another
during save. Verify each accepted point, direction and floor against persisted
geometry and the generated plan. A stale or absent mark must never display
“aligned”. Repeat with the two physical devices and record the installed
builds. Use the [cross-device fixture](../tests/unit/node/phone_sync_roundtrip.test.ts),
[Quest room tests](../meta/app/src/test/java/com/companionintelligence/scan/quest/scene/RoomCaptureTest.kt),
[upload tests](../tests/unit/server/keyframe_routes.test.ts) and
[editor fit tests](../tests/unit/node/room_sync.test.ts) as starting points.

#### P1 · Improve the model and explain the wait

- **Solve quality.** Partition by tracking segment and camera calibration.
  Use the directed mark to seed a gravity-aligned, metric transform. Cross-check
  it against floor height, two nonparallel walls and held-out photo matches.
  Never stretch one room to make it fit. Flag a reversed baseline, ambiguous
  repeated cabinets or too little overlap. Preserve unsupported areas as gaps.
  Use measured surfaces for shape, multiview depth for detail and sharp,
  exposure-consistent views for color. Compare a candidate splat with the
  last accepted version on unseen views before promoting it.
- **Pool and admin.** Give interactive detection a separate queue from dense
  reconstruction and splat training. Route only to approved workers with the
  model, memory and data access the job requires. Measure queue age, transfer,
  inference and end-to-end p50/p95 per stage. Checkpoint long jobs and reclaim
  expired leases. Provide retry of one failed stage and an audit trail without
  photos, prompts, credentials or full URLs. Show “server reachable”, “can
  save” and “can solve” separately. Make one slow or failing worker visible.
- **Editor and capture feedback.** Let a person select a room, inspect objects
  and switch between a plan, original photos, measured mesh, points and splats
  without losing their viewpoint. Highlight missing coverage and blurry areas.
  Let them send just that area back to a device for a short follow-up pass.
  Distinguish measured, inferred and edited content throughout export.

**Exit test.** Replay all nine simulator rooms with fixed poses and held-out
views, then verify a measured physical room. Report floor offset, wall error,
heading error, registration inlier count and fraction, missing surface area,
tag precision and time to first useful result. Set tolerances before running.
Track failures as well as successful matches. Compare single-worker and pool
runs on the same data, including a disconnected worker and a malformed reply.
Start with [coverage](../tests/unit/server/room_coverage.test.ts),
[combination](../tests/unit/server/combine_tracked_rooms.test.ts),
[holdout](../tests/unit/server/splat_holdout.test.ts),
[pool](../tests/unit/server/compute_pool.test.ts) and
[recognition](../tests/unit/server/quest_enrichment.test.ts) tests.

#### P1 · Make server setup predictable

- **Settings.** Show the active server, signed-in identity, Place, effective
  permissions, retention and allowed compute destinations on one screen. Test
  the route, protocol, authorization and actual capabilities before starting a
  walk. Explain whether to reconnect, update, authorize or continue locally.
  Scope pending uploads to their original account and server. Switching servers
  or signing out must never redirect a queued room.
- **SSO.** Use a single session model for Portal and direct server login.
  Validate the configured issuer against [OpenID Connect discovery](https://openid.net/specs/openid-connect-discovery-1_0.html).
  Use [authorization code with PKCE](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.1.1)
  for browser-based login. For QR pairing show the server and matching code
  on both screens, require approval, expire the challenge and reject replay.
  Keep the room invitation separate from login. If an issuer supports the
  [OAuth device flow](https://www.rfc-editor.org/rfc/rfc8628.html#section-3.5),
  honor its polling interval, slowdown, denial and expiry. Return to the
  interrupted screen after approval.
- **API discovery.** Extend [the existing discovery route](../tests/unit/server/capture_rooms.test.ts) at `/api/scan/v1` with versioned client fixtures covering protocol versions, login methods and links to OpenAPI, status and MCP.
  Advertise only implemented routes. Keep public discovery free of private
  machine and account details. Fetch effective capabilities after authorization.
  Use [protected resource metadata](https://www.rfc-editor.org/rfc/rfc9728.html)
  only for OAuth-protected resources. Never forward credentials across origins
  on a redirect. Generate client fixtures from the schemas and run compatibility
  checks against the previous release and a server with unknown features.

**Exit test.** Cover hosted and self-hosted servers, expired and reused codes,
issuer mismatch, wrong account, missing scopes, offline restart, sign-out with
a queued upload, stale discovery and an unavailable solver. A client must
explain its next action without exposing a token. Extend the
[server settings](../tests/unit/node/server_setting.test.ts),
[health](../tests/unit/server/health_version.test.ts),
[Portal discovery](../tests/unit/server/portal_discovery.test.ts),
[device sign-in](../tests/unit/server/device_sign_in.test.ts) and
[capabilities](../tests/unit/server/capabilities.test.ts) tests.

### Other near-term work

- **Finish and open the saved model.** The [web flow](../src/main.ts)
  already confirms a low-quality manual export and offers a 3D link after
  upload. Verify a headset confirmation that works in immersive mode, plus
  reconnect and open after a delayed save. Keep tracking loss, moving too
  fast and a missing ceiling as separate recommendations.
- **OpenVPS for one private Place** — qualify a retained photo reference for
  HLOC and measure return localization on independent images. Scan owns map
  build and revocation. Compass consumes an authorized map revision and offers
  alignment after pose checks. See the [OpenVPS pilot plan](pipelines/openvps.md).
- **Account isolation.** Verify [Portal sign-in](../tests/unit/server/portal_auth.test.ts)
  and [strict world access](../tests/unit/server/wp-a-auth.test.ts) across server switches.
  A pending room or cached result must stay with its original account.
- **Shared world links polish** — role-scoped links
  (`/worlds/<shareSlug>`, view/comment/edit/scanner/owner tokens) exist; add QR UI plus token
  revocation and expiry controls.
- **Loop-closure / drift correction** — reduce SLAM drift on long walk-throughs
  via loop closure and origin-return recalibration. `merge-points` is a placeholder
  today, and `align-scan` queues place-register's wall match, which proposes one rigid
  move per scan and corrects no drift inside a scan.
- **Multi-scan align + merge UX** — G22 put a pairwise proposal in the editor (Match to
  neighbour: an unsaved move with its fit, Accept or Discard) and gave `align-scan` a
  runner that queues a check per unplaced scan. The optional
  [Open3D refinement and depth layer](pipelines/open3d.md) add a third preview
  and a separate fused surface for review. Test ambiguous and repeated rooms
  on independent walks before considering automatic merges.
- **Capture evidence for assistants** — publish typed quality signals with the
  existing scan summary, then expose a read-only view of the capture, jobs and
  reconstruction evidence. See the [capture and editor integration plan](product/CAPTURE_ENGINE_INTEGRATIONS.md).
- **Spark editor on phone and desktop** — keep the shared editor renderer and
  establish device budgets for compressed assets, alignment, and repeated Place
  switches. See the [capture and editor integration plan](product/CAPTURE_ENGINE_INTEGRATIONS.md#spark-in-the-editor).

---

## Later / Exploratory

Promote a pilot only when its exit check passes. Keep the existing manual path available on every refusal. “Implemented” below means a change with a regression test in this branch. Physical trials, hosted services and third-party integrations require separate evidence.

### Design and rehearsal

Use the [design and rehearsal gates](pipelines/spatial-research-decisions.md#what-to-build-and-how-to-test-it) before trying parametric design proposals or simulated viewpoints. Start with typed dimensions, an isolated copy, a preview and undo. Retain the original evidence for review.

### Field and workspace experiments

Use the [research matrix](pipelines/spatial-model-review.md) to gate each experiment. Compare panoramic features across seams, a four-view splat against a trained one, and stage retrieval against literal object search. Require a measured reference for CAD handoff. Keep motion forecasts separate from observations. Try regional retrieval and leaf-change features only on held-out visits with the necessary model and dataset rights. Do not promote a pilot solely on these development panoramas.

### First pilots · Find, hand off and deliver one Place

| User outcome | Starting point and next build | Exit check |
| --- | --- | --- |
| Find an object by description | **Implemented** [ranked text search](../tests/unit/node/editor_first_view.test.ts) and [floor-aware results](../tests/mock-editor-indoor.spec.ts). Start with “bed in Upstairs” and compare exact names, aliases and location. Add optional per-Place embeddings of approved labels, then captions, behind this text baseline. Keep the evidence photo, time and stable edit target. | Freeze a set of queries including duplicates, moves and deleted objects. Compare top-1 and top-5 recall and p95 latency with text alone. Revoke access mid-query and rebuild the index after deletion. No result, caption or cached vector may cross Places. |
| Hand off an edit between two devices | Start with [world locks](../tests/unit/server/world_lock.test.ts) and [edit receipts](../tests/unit/server/scan_upload_restart.test.ts). Send a stable operation ID, base revision and object ID. Subscribe to committed revisions, resume from the last receipt, and show both edits on conflict. Keep an offline draft. | Rename the same chair on a phone and a headset in both orders. Disconnect one, undo on the other, then reconnect twice. Preserve both intents, apply each accepted edit once, and reject a revoked editor. |
| Take the complete Place to another tool | **Implemented** [Export whole Place (GLB)](../tests/mock-editor-place-export.spec.ts) and a viewer download. [Pin new downloads](../tests/unit/server/server_core_world_export_layers.test.ts) to their job and source revision. Next add an export receipt listing included scans, units, origin, skipped layers and unresolved warnings. | Open in two independent readers and compare transforms, floor spacing and tag edits. Replace or withdraw a scan during export. Refuse an incomplete or stale file, offer rebuild and keep the Place private. Rebuild [legacy files without provenance](../tests/unit/server/export_route_guard.test.ts) and confirm that the ordinary download excludes opt-in GeoPose data. |
| Exchange a reviewed indoor map | Use the [OSM, IMDF and MapKit crosswalk](testing/INDOOR_MAPPING_MATRIX.md#what-to-preserve-between-systems). Model building, posted level name, ordered elevation, room, opening and connector separately. Require a reviewed geographic transform before exporting. | Reopen a private two-level venue in an independent reader and a MapKit sample. Compare IDs, per-floor areas, openings and accessibility. Withhold directions through a missing or closed connector. Never publish the source scan as a side effect. |

### Second pilots · Improve captured geometry and feedback

| User outcome | Starting point and next build | Exit check |
| --- | --- | --- |
| Know which surface still needs a photo | **Implemented** [registered depth checks](../tests/unit/node/coverage_depth.test.ts) and [frame upload checks](../tests/unit/node/wp-keyframe-depth.test.ts). Extend the [mobile parity work](audits/2026-11-27-mobile-room-scan-parity.md) with calibrated depth, confidence and segment provenance in a metric room model. | Compare an empty doorway and one hidden by furniture. Hold out wall, glass and ceiling samples. Report missing area, measured error and unsupported patches. A depth hole, stale pose or rejected upload cannot certify a surface. |
| Improve a reconstruction without losing the original | Run [pose refinement](pipelines/pose-refine.md) separately on each phone or headset segment. Use [pose tests](../tests/unit/server/pose_refine.test.ts) and [held-out splat views](../tests/unit/server/splat_holdout.test.ts) to compare raw and refined candidates under the same training budget. | Fix the evaluation frames before training. Compare wall residual, scale, checkpoint drift and image error. Check the high ceiling and repeated cabinets separately. Keep the original solution on regression and retain both revisions for review. |
| Inspect a tag with glasses, hands or a controller | Start from [scene raycasting](../tests/unit/node/scene_raycast.test.ts) and [WebXR session tests](../tests/unit/node/webxr_scene_mode.test.ts). Add capability-based selection and floor-aligned bounds with label, resize handles and Undo. Fall back to a list when hands or depth disappear. | Test controller, pinch and gaze or stylus where supported. Select two nearby objects, lose tracking and reopen. Record device and input mode, wrong selections, frame time and anchor drift. A simulated input pass does not qualify a headset. |
| See a useful label sooner on Quest | Compare on-device inference and pose-paired keyframes with an explicit, opt-in [WebRTC trial](product/CAPTURE_ENGINE_INTEGRATIONS.md#quest-capture-and-live-inference). Reuse [room lifecycle checks](../tests/unit/server/rtc_rooms.test.ts). Attach frame ID, calibration and tracking segment to each result. | Replay identical motion under jitter, loss, permission withdrawal and disconnect. Measure p50 and p95 to first correct stable tag, false labels, upload bytes and missed render frames. Drop late results after resets. Stop transmission on withdrawal and keep normal capture usable. |

### Third pilots · Scale beyond one trusted server

| User outcome | Starting point and next build | Exit check |
| --- | --- | --- |
| Continue solving when a worker disappears | Extend the [compute pool](../tests/unit/server/compute_pool.test.ts) and [recognition pool](../tests/unit/server/recognition_pool.test.ts) with capability leases, job generations, checkpoints and separate interactive and batch budgets. Compare a durable queue with the current coordinator before adding a service. | Lose a GPU during training, reassign the lease, then deliver the old result late. Accept only one generation and account for transfer, queue time, retry cost and peak memory. No private data goes to an unapproved worker. |
| Restore a Place or share a single reviewed output | Build an opt-in private S3-compatible mirror from [stored scans](../tests/unit/server/scan_store.test.ts) and [share boundaries](../tests/unit/server/editor_share_scans.test.ts). Copy immutable revisions, verify checksums, then publish a manifest. Consider a CDN only for explicitly shared derivatives. | Restore into an empty server after an interrupted copy. Compare manifests, revoke a viewer and expire cached URLs. Replay deletion and check that a withdrawn artifact cannot reappear from a stale replica. |
| Locate a phone or tagged asset at a venue | Compare one approved provider at a time using the [positioning matrix](testing/INDOOR_MAPPING_MATRIX.md) and [pilot criteria](pipelines/openvps.md#pilot-acceptance). Keep the last scan observation separate from a live measurement with accuracy, level, frame, revision, time and expiry. | Test a moved anchor, stale signal, conflicting floor and provider outage against the same surveyed points. Measure false floor assignments, installation effort and recurring cost. Remove live markers on expiry while preserving the last observation. |

---

## Known limitations

- **Open world writes in unconfigured mode.** With sign-in disabled and
  no strict flags, [world writes remain open](../tests/unit/server/wp-a-auth.test.ts).
  Check the actual authentication configuration before sharing a server.
- **Tracking drift.** A tracking reset can separate observations into different frames. Preserve the original measurements and recheck the directed marks before aligning. [Tracking tests](../tests/unit/node/tracking_quality.test.ts) · [Round trip](../tests/unit/node/phone_sync_roundtrip.test.ts)

- **Compute capacity varies by installation.** Check eligible
  [reconstruction](../tests/unit/server/compute_pool.test.ts) and
  [recognition](../tests/unit/server/recognition_pool.test.ts) workers before
  promising a turnaround time. Local-only installations can still contend for compute.
- **Output quality varies.** A candidate can be rejected even when processing finishes. Read the [job outcome](../tests/unit/server/job_outcome_route.test.ts) and [holdout evaluation](../tests/unit/server/splat_holdout.test.ts) before replacing an asset.
- **Browser and shell behavior differs.** Test [WebXR camera access](../tests/unit/node/webxr_camera_image.test.ts) and [native runtime selection](../tests/unit/node/native_ar_runtime_select.test.ts) separately. A phone-sized WebKit viewport cannot establish native tracking.

---

## Architecture

See [the system map](architecture.md#1-high-level-system-architecture), [Ask and agent boundaries](architecture.md#ask-companion-and-external-agents), [API reference](architecture.md#api-routes--interface-specification) and [worker dispatch](architecture.md#world-job-types--processing-worldsslugjobs).
