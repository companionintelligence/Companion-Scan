# Wave 23 — RoomPlan capture

> **Phone accuracy.** The [native room adapter](../../../tests/unit/node/native_ar_room_plan.test.ts) and [server room tests](../../../tests/unit/server/room_plan.test.ts) cover the data path. For accuracy on a particular phone, follow [house validation](../../testing/HOUSE_VALIDATION.md).

Planned on 2026-11-29 from a comparison with room-capture products and from the "semantic room-model adapter" line of
the [mobile room-scan parity review](../../audits/2026-11-27-mobile-room-scan-parity.md). On a LiDAR iPhone, Apple's
[RoomPlan](https://developer.apple.com/documentation/roomplan) runs on the scan's own ARKit session and gives measured
walls, doors, windows, openings and furniture. They go into the room scene the server already draws floor plans from.

**Built since (2026-12-30), another way than planned.** RoomPlan runs after the walk, as the scan is saved, on the scan's
own session, not beside it. It is on by default on a device with LiDAR, with Skip on its screen. Its room and furniture
enter the room scene (`src/ar/room-plan-scene.ts`), so 0003 and most of 0004 are done: the floor plan, the things,
Companion Memory and the assistant's tools have them (`tests/unit/node/room_plan_scene.test.ts`). Three choices differ from
the tickets. The scene's own `source` stays `arkit`, because the sync point and paired plans are matched by it, and only
the planes and volumes say `roomplan`. An open doorway is an opening of kind `door` with `doorless`, so readers that know
doors and windows still see the way through. RoomPlan replaces ARKit's planes only in the room it measured, so a whole-home
walk keeps the others; where one ARKit floor lies under that room and others too, or RoomPlan gives no floor, ARKit's floor
stays and RoomPlan's is left out. The room is also kept beside the scan as RoomPlan gave it, `<scan>.roomplan.json`.

**Nothing of it has run on a device.** Checklist D row 23 is still to do: how long RoomPlan takes to build a room, whether
its room stays in the scan's frame, and its walls against a tape measure. Not built: 0002's events beside the walk, 0005,
0006, and merging rooms.

## Why little else has to change

The scan already has a room scene (`SceneGraphSummary`: planes and volumes, `src/world/types.ts`), and it already:

- draws a floor plan with doors and windows from labelled planes (`buildScenePlan`, `server/floor_plan.ts`);
- turns object volumes into Things with measured sizes, and merges camera sightings into them
  (`src/scene/scene-objects.ts`, `src/spatial/resolver.ts`);
- is exported into the GLB and the upload sidecar (`src/export/scene-gltf.ts`).

So RoomPlan is one more source of that scene ([ADR 0001](../../adr/0001-reuse-existing-domain-model.md)), not a new room
model. Today the iOS app sends ARKit planes only (`src/ar/native-scene.ts`) and no volumes.

```mermaid
flowchart LR
  A[ARKit session] --> K[Keyframes, points, hits and planes, as today]
  A --> R[RoomCaptureSession on the same session]
  R -->|room and guidance events| P[Native provider: NativeScene]
  K --> P
  P --> S[Room scene: planes and volumes]
  S --> T[Things from volumes, camera sightings adopt them]
  S --> U[Upload: sidecar sceneGraph and GLB]
  U --> F[Floor plan: walls, doors, windows, objects, DXF]
```

## What RoomPlan gives (iOS 27.2 SDK interface and Apple's documentation)

- `RoomCaptureSession(arSession:)` and `stop(pauseARSession:)`, iOS 17 and later. The app already requires iOS 18.
  `RoomCaptureSession.isSupported` is false on a phone without LiDAR.
- Surfaces: wall, door (open or not), window, opening, floor. Each has a confidence (high, medium, low), dimensions, a
  transform, polygon corners (iOS 17), an optional curve and a parent wall.
- Objects in 16 categories (storage, refrigerator, stove, bed, sink, washerDryer, toilet, bathtub, oven, dishwasher,
  table, sofa, chair, fireplace, television, stairs), each a box with a confidence.
- Walking guidance: `moveCloseToWall`, `moveAwayFromWall`, `slowDown`, `turnOnLight`, `lowTexture`, `normal`.
- Errors: `exceedSceneSizeLimit`, `worldTrackingFailure`, `invalidARConfiguration`, `deviceTooHot`,
  `deviceNotSupported`, `internalError`.
- A finished room comes from `RoomBuilder(options: [.beautifyObjects])`.
- Apple's [WWDC 2023 session 10192](https://developer.apple.com/videos/play/wwdc2023/10192/) says a custom
  `ARWorldTrackingConfiguration` is honored, and advises rooms of at most about 186 m² and at least 50 lux.

**Not documented:** whether RoomPlan keeps our video format, exposure and white-balance lock, plane detection, depth
and session delegate. Ticket 0001 answers that before any product code is written.

## Decisions this plan proposes

Each is the owner's to change before building.

1. On by default on LiDAR iPhones once 0001 passes, with a **Room model** switch under More.
2. While RoomPlan has walls, its surfaces and objects replace ARKit's planes, except ceiling planes (RoomPlan reports no
   ceiling). Without walls, ARKit's planes are used as today.
3. A RoomPlan error never stops or fails a scan.
4. A doorway with no door is drawn as a gap in the wall, not as a door.
5. One RoomPlan room per walk. Merging rooms comes later.

## Tickets

| # | Ticket | Depends on | Needs the owner | Status |
|---|---|---|---|---|
| 0001 | [Device spike: RoomPlan beside our ARKit session](0001-device-spike.md) | none | a LiDAR iPhone and about 30 minutes of walking | planned |
| 0002 | [iOS plugin: room capture, events and finishRoom](0002-ios-room-plugin.md) | 0001 passes | none | planned |
| 0003 | [Room scene from RoomPlan](0003-room-scene.md) | 0002 | none | done, after the walk; not run on a device |
| 0004 | [Floor plan openings and privacy](0004-floor-plan-openings.md) | 0003 | none | done, as `doorless`; not run on a device |
| 0005 | [DXF for floor plans drawn from planes](0005-scene-plan-dxf.md) | 0004 | none | planned |
| 0006 | [Walking guidance and a room outline](0006-guidance-and-outline.md) | 0002, 0003 | a device check | planned |
| 0007 | [Accuracy against a tape measure](0007-accuracy-check.md) | 0003, 0004 | a tape measure and about 30 minutes | planned |

Order: 0001, 0002, 0003, then 0004 and 0006. 0005 follows 0004 (both change `server/floor_plan.ts`). 0003 and 0006 both
change `src/main.ts` and `src/ar/native.ts`, so they run one after the other. 0007 is last.

## Names the tickets share

A later ticket uses these and does not define its own.

- Capability `roomPlan` and start option `roomPlan` (0002).
- Events `room`, `roomGuidance` and `roomStopped`; methods `finishRoom()` and `startRoom()` (0002).
- Types `NativeRoomEvent`, `NativeRoomSurface` and `NativeRoomObject` in `src/ar/native-bridge.ts` (0002).
- Scene source `'roomplan'`, and `confidence` on `ScenePlane` and `SceneVolume` (0003).
- Optional `ARProvider` members `finishRoom?()` and `startRoom?()` (0003), and `onRoomGuidance?()` (0006).
- `ROOM_MODEL_KEY = 'companion-scan-room-model'` (0003).

## Gates

| After | Gate |
|---|---|
| 0001 | During a 5-minute walk with RoomPlan running: keyframes keep their size, exposure and white balance stay locked, poses, points, hits and planes keep arriving at their rates, no capture error, and the thermal state stays below serious. If any fails, stop, write down why, and re-plan (for example RoomPlan as a separate pass after the walk). |

## Atlas

This wave's atlas pass, as planned:

- "Native AR runtimes (ScanAR)": a planned diff (0002, 0003, 0006).
- A new entry, "Room scene and the floor plan from planes", which the atlas did not have, with a planned diff
  (0003 to 0005).

## Left for later

- **Merging rooms.** `StructureBuilder` merges rooms that share one coordinate space. A Place already saves its ARKit
  world map, so walks of one Place could be merged. This needs its own wave.
- **USDZ export.** RoomPlan can export USD or USDZ. Sharing it from the app, or storing it with the scan, is separate.
- **iPad.** The app runs on iPad since 2026-12-30. RoomPlan has not been tried there.
- **Android and headsets.** ARCore has no room model. Quest already reports Space Setup volumes.

## Risks

- RoomPlan may replace the session configuration or delegate (0001).
- Heat and battery on long walks (0001, 0007).
- Odd shapes and vaulted ceilings are weak points of RoomPlan, as [Laan Labs found](https://labs.laan.com/blogs/semantic-geometry-apple-roomplan)
  with its first release (2022).
- The local axes of a surface and its polygon corners are measured in 0001, not assumed.
- A real room's geometry and measurements are private: tests use synthetic rooms, and no real capture is committed.

## Verification available

Node tests, server tests, type checks and an iOS Simulator build run on a development Mac; RoomPlan compiles for the
Simulator but reports no support there. Everything about capture needs a LiDAR iPhone.

## How this was drafted

From the code at `5e51f89`, the RoomPlan interface in the iOS 27.2 SDK, Apple's documentation and the WWDC session
above. Nothing was run on a device.
