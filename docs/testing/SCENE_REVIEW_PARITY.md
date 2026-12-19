# From a room scan to a usable scene

Review of Companion Scan at fc68cb3b plus the current replay changes, 19 December 2026. Vendor features below come from their documentation. We did not send them captures, time their services or independently measure their accuracy. The [roadmap](../roadmap.md#scene-review-and-delivery) records the follow-up work.

## Choose the output before capture

| User task | Reference workflow | Companion Scan evidence and remaining gap |
| --- | --- | --- |
| Walk through a furnished room | [SpAItial Capture](https://docs.spaitial.ai/create/capture-app) guides a phone sweep, supports LiDAR-free capture, then lets the user review coverage and submit to a workspace. | Partial. [Room photo tests](../../tests/unit/node/room_photo_views.test.ts) exercise framing, pace and parallax. [Quest tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/capture/CaptureSweepTest.kt) cover an object arc. Surface coverage still needs to guide a return to specific unseen walls, supports and doorways. |
| Inspect a photoreal scene or edit polygons | [Echo-3 and Echo-3 Mesh](https://docs.spaitial.ai/create/echo-3-mesh) offer separate splat and textured mesh outputs, camera paths, measurement and a cutaway view. [Capture exports](https://docs.spaitial.ai/create/capture-app) include collision geometry. | Partial. [Tracked room](../../scripts/replay-tracked-room.mjs) reopens a textured mesh and points. [Brush replay](SPLAT_REPLAY.md) checks compressed PLY, SOG and a GLB containing points and splats. These are separate outputs. [Device ingestion](../../tests/unit/server/device_splat.test.ts) uses PLY. A single checked bundle with collision variants, camera mapping and a cutaway through the same metric frame remains a gap. |
| Isolate an object and use it in a simulator | [Proxima-1](https://docs.spaitial.ai/create/proxima-1) separates textured objects, allows physics settings and exclusion, and exports simulator packages including Isaac USD. | Partial. [Object review](../../tests/mock-splat-object-review.spec.ts) isolates a bounding volume. [Mask lifting](../../tests/unit/python/test_mask_geometry.py) tests visible surfaces. [Object mesh tests](../../tests/unit/python/test_object_mesh.py) are distinct from physics validation. A crop can include the wall behind the object. No comparable tested rigid-body handoff with contact, mass and joint constraints. |
| Automate a capture and use its result | [SpAItial MCP](https://docs.spaitial.ai/api/mcp-server) can start and inspect jobs including multiple uploads. Its [capture API](https://docs.spaitial.ai/api/capture-worlds) offers completion events. | Different scope. [Scan MCP](../operations/AGENT_MCP.md) exposes read-only spatial facts, visits and evidence with separate layout access. [MCP tests](../../tests/unit/server/agent_mcp_spatial.test.ts) cover spatial queries. A write-capable automation path needs separate permissions, spend limits, cancellation and idempotent job IDs. |
| Turn a raw building cloud into plans | [Pointorama](https://www.pointorama.com/ai-powered-indoor-mapping-from-raw-scan-to-structured-floor-plan-in-minutes) describes automated levels, rooms, walls and openings from a raw cloud. | Partial. [Scene planes or cloud fitting](../../tests/unit/server/floor_plan_scene.test.ts) and [pose-backed opening proposals](../../tests/unit/server/floor_plan_openings.test.ts) cover individual scans. The point-only replay below closes five single rooms. Level separation, stairs and opening detection across a building remain unverified. |
| Correct a plan and deliver CAD or BIM | [Pointorama’s review workflow](https://www.pointorama.com/ai-powered-indoor-mapping-from-raw-scan-to-structured-floor-plan-in-minutes) includes snapping, checking dimensions, adjusting openings and producing floor and facade drawings. | Partial. [Paired plans](../../tests/unit/node/paired_plans.test.ts), [measurement](../../tests/unit/node/measure_area.test.ts), [DXF](../../tests/unit/python/test_floor_plan_dxf.py) and [IFC4](../../tests/unit/server/floor_plan_scene.test.ts) exist. [IFC conversion](../../scripts/floor_plan_ifc.py) assumes thickness. Moving whole rooms is different from editing a shared corner and updating adjoining spaces, hosted openings and both exports. No verified facade drawing flow. |

## Reproduction and results

Use [Meta scene replay](META_SIMULATOR_REPLAY.md), [Save and retry](SCAN_SESSION_REPLAY.md), [measured room replay](../../scripts/replay-tracked-room.mjs) and [the seed comparison](SPLAT_REPLAY.md#compare-a-measured-mesh-seed). Synthetic inputs only. Every room contributed 16 short-arc stereo pairs. The left camera supplied all solver inputs. Right views were checked against OpenXR poses and reserved. Brush 94ee1d8f on an RTX 3070 trained 14 left views and evaluated two. The prior camera solve and sparse feature cloud can use all 16. These are rendering checks on a short path, with no claim of independent test scenes, sensor precision or whole-room completeness.

Both fits used the same ordered JPEGs, poses, calibration, sparse point bytes and settings. The experimental fit adds visible, color-consistent mesh samples. Higher PSNR and SSIM are better. The last column comes from a separate textured surface replay with neural filling off. It is the fraction of mesh area directly photographed, excluding estimated color. The two difficult rooms use 4,000 steps, the others 1,600.

| Simulator room | PSNR dB, sparse → augmented | SSIM, sparse → augmented | Direct photo area |
| --- | ---: | ---: | ---: |
| Bedroom | 37.71 → 36.84 | .968 → .974 | 17.2% |
| Corridor, 4k | 40.47 → 40.93 | .992 → .993 | 6.4% |
| Furniture-filled Room | 32.38 → 33.17 | .976 → .985 | 16.5% |
| Game Room | 28.64 → 28.06 | .913 → .908 | 13.9% |
| High-ceiling Room | 36.81 → 35.69 | .985 → .990 | 6.6% |
| L-shape Room, 4k | 37.14 → 36.73 | .968 → .978 | 15.7% |
| Living Room | 35.96 → 34.79 | .966 → .971 | 9.6% |
| Office | 31.58 → 34.26 | .967 → .981 | 17.0% |
| Trapezoidal Room | 30.26 → 33.35 | .961 → .977 | 19.3% |

- **Decision.** Keep the seed experimental. PSNR rose in four rooms, with median change −0.41 dB. SSIM rose in eight. Game Room regressed on both. Repeat across seeds and evaluate new trajectories before selecting a production default.
- **Geometry.** The initial image-only L-shape fit registered just 2/16 photos. A separate rerun with the same images registered all 16. Both tracked fits in the table use the same verified source run. Corridor’s sparse control exceeded the [spread threshold](../../server/splat/splat_quality.ts) even at 4,000 steps. The augmented run passed. Its reference cloud is larger by construction. An extent ratio against a different seed cannot prove improved geometry. Check distance to independent depth and floor control points.
- **Exports.** All nine augmented fits reopened as layered GLBs. Separately, the nine measured surfaces reopened with 91,402 triangles. Saving and retrying preserved 107 planes and the supplied floor area and ceiling height. IFC4 validation reopened nine individual storeys with 61 walls and 23 openings in total. These are single-room fixtures. Combining storeys needs its own fixture.
- **Recognition.** The [local NanoDet replay](SCAN_SESSION_REPLAY.md) saved 76 observations and none in four rooms. No precision or recall can be inferred from those counts. [Virtual kitchen masks](../../tests/unit/python/test_virtual_mask_geometry.py) are renderer labels. For 16 objects, noisy poses gave 27 groups before and 23 after. Exact poses gave 20 and 19. Duplicate cabinets, island, oven and hood remain under pose noise. The [adjacent-chair regression](../../tests/unit/python/test_mask_geometry.py) protects against treating the gap between separate objects as a surface.
- **Other clients.** [PICO and Android asset imports](VIRTUAL_SCAN_PATHS.md) had identical image hashes for Toren1BD. Count one WebGL scene, 16 registered photos, 947 sparse points and 4,452 splats. Quest panel, Aura Core, iOS simulated statistics and browser tests measure code behavior. Headset touch and phone tracking still require devices.

## Can the points alone close a plan?

Run the [point-only comparison](../../scripts/compare-simulator-plans.py) with Python and NumPy on the [converted suite](META_SIMULATOR_REPLAY.md). The worker sees 120,000 area-weighted XYZ samples per room with seed 1219, a known up axis and metric units. No room labels, structural planes, openings or camera poses enter inference. The samples come from complete synthetic meshes. These have different occlusion and density patterns from real walks. Plane areas from the same simulator are comparison references, with no independent ground survey.

```sh
python3 scripts/compare-simulator-plans.py "$SUITE" "$NEW_OUTPUT"
```

| Room | Plane area in m² | Point estimate in m² | Difference |
| --- | ---: | ---: | ---: |
| Bedroom | 32.88 | Open | — |
| Corridor | 21.45 | 21.00 | −2.1% |
| Furniture-filled Room | 10.30 | 9.80 | −4.9% |
| Game Room | 37.95 | Open | — |
| High-ceiling Room | 50.87 | 49.67 | −2.4% |
| L-shape Room | 19.58 | Open | — |
| Living Room | 63.46 | Open | — |
| Office | 17.44 | 17.22 | −1.3% |
| Trapezoidal Room | 12.33 | 11.76 | −4.6% |

All nine runs estimated a height within 6.2 cm of the plane reference. Only five returned an area. Each closed outline used a rectilinear fit. An area close to the reference cannot establish a correct corner or angled wall. Preserve the four open results as incomplete and compare their SVGs to the scene-plane versions before any corner correction.

## Nine-room follow-up

We repeated the [Meta replay](META_SIMULATOR_REPLAY.md) on 19 December. Each new room came from a single OpenXR session. We verified 1,424 left and right images against the recorded poses. Four rooms needed shorter, uninterrupted sweeps after operator timeouts. All nine meshes and plane records matched their original sessions byte for byte.

The [surface replay](../../scripts/replay-tracked-room.mjs) credits direct image projection only. The old capture used 16 cameras. The handheld column filters the new path to camera heights 0.65–2 m above the recorded floor. Virtual positions outside that range measure what more angles can fill. These results measure path changes in simulation. They do not establish real-world sensor accuracy.

| Room | New poses | Old direct | Handheld | All heights | Previous → trial PSNR, dB |
| --- | ---: | ---: | ---: | ---: | ---: |
| Bedroom | 116 | 17.2% | 85.0% | 88.0% | 36.84 → 37.94 |
| Corridor | 30 | 6.4% | 90.2% | 91.7% | 40.93 → 41.40 |
| Furniture-filled | 30 | 16.5% | 85.7% | 88.4% | 33.17 → 39.28 |
| Game Room | 116 | 13.9% | 86.8% | 91.9% | 28.06 → 29.16 |
| High ceiling | 128 | 6.6% | 84.8% | 95.6% | 35.69 → 37.05 |
| L-shape | 30 | 15.7% | 90.1% | 91.3% | 36.73 → 35.41 |
| Living Room | 116 | 9.6% | 76.5% | 82.6% | 34.79 → 35.90 |
| Office | 116 | 17.0% | 78.7% | 82.3% | 34.26 → 36.15 |
| Trapezoidal | 30 | 19.3% | 85.2% | 86.6% | 33.35 → 34.06 |

The splat column is a **separate matched experiment**. Both fits used the original 16-image arc with views 0 and 8 withheld from Brush. We retained the previous L-shape fit because the candidate lost detail. High ceiling and Trapezoidal used 2,400 steps after 4,000-step fits failed the extent check. See the [render and stereo checks](RECONSTRUCTION_REVIEW.md). Stereo and image scores sometimes moved in different directions.

The [point-only replay](../../scripts/compare-simulator-plans.py) closed the four open outlines. Eight of nine estimates were within 5% of reference area. The [wall replay](../../scripts/compare-simulator-walls.mjs) held out floor and ceiling labels. It recovered Game Room at 37.89 m² against 37.95 m², improving on the point estimate of 28.22 m². It also recovered Living Room and declined the seven weaker inputs. Office and Trapezoidal still had point-only worst corner errors of 1.60 and 1.68 m. Inspect corners before using a plausible area.

With 16 evenly spaced photos per fresh room, the [mask evaluation](OBJECT_IDENTITY_REVIEW.md) found 52 groups visible in three or more photos under the old prompt and 59 under the expanded prompt. High ceiling fell from six to three and L-shape from two to zero. A group count cannot establish precision or recall. Review uncertain labels before accepting them.
