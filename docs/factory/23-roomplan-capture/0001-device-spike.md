# 0001 — Device spike: RoomPlan beside our ARKit session

> **Type:** Spike (iOS)
> **Wave:** 23-roomplan-capture
> **Branch:** `spike/roomplan-session`
> **Commit style:** `spike(roomplan): summary`
> **Design:** this ticket is the spec; [wave README](README.md)
> **Dependencies:** None. Needs a LiDAR iPhone and the owner's walking time.

## Goal

Find out what `RoomCaptureSession(arSession:)` does to the scan's ARKit session, and which axes RoomPlan's surfaces use,
before any product code depends on either.

## Non-goals

- Do not send anything to the web view or the server.
- Do not merge the spike code. Only this ticket's findings reach `main`.
- Do not commit a real room's geometry, images or measurements.

## Pinned conventions

- Spike code goes in a new extension, `mobile/ios/App/App/ScanARPlugin+RoomSpike.swift`, started from `start()` in
  `ScanARPlugin.swift` right after `view.session.run(...)`, and only when the process has the launch argument
  `-ScanRoomSpike`.
- Log lines start with `[ScanAR room spike]`.
- No new type, route or setting ([ADR 0001](../../adr/0001-reuse-existing-domain-model.md) is not touched).

## Before implementation

- `mobile/ios/App/App/ScanARPlugin.swift`: `start()`, the exposure and white-balance lock (`updateCameraLock`,
  `lockCamera`), the `ARSessionDelegate` methods, `sendPlanes`, `captureFrame`.
- `mobile/ios/App/App/ScanARPlugin+SplatSolve.swift`: how an extension of the plugin is laid out.

## Open questions & answers

- Q: Does RoomPlan replace `session.configuration`, and which of video format, frame semantics, plane detection and
  scene reconstruction change? — OPEN
- Q: Does it become `session.delegate`? If so, does setting ours again after `run` restore our callbacks without breaking
  RoomPlan? — OPEN
- Q: Do surfaces use width along local x, height along y and the normal along z, and do floor polygon corners use the
  same frame? — OPEN
- Q: How long does `RoomBuilder` take for one room? — OPEN

## Files impacted

New (spike branch only): `mobile/ios/App/App/ScanARPlugin+RoomSpike.swift`.
Changed (spike branch only): `mobile/ios/App/App/ScanARPlugin.swift`, `mobile/ios/App/App.xcodeproj/project.pbxproj`.
Changed (`main`): this ticket file, with the findings.

## Schema required

None.

## Definition of Done

- [ ] The findings table below is filled in from a walk on a LiDAR iPhone.
- [ ] A go or no-go for the wave is written here.
- [ ] The surface axes and polygon-corner frame are written here, in words and with a synthetic example, for 0003.

## Tests

- [ ] Walk: 5 minutes in one room with the spike on, then Stop.
- [ ] Walk: the same with the spike off, for comparison.

Record each value before RoomPlan starts, 5 s after, 60 s after and at the end:

| Check | Source |
|---|---|
| Video format size and frame rate; frame semantics; plane detection; scene reconstruction | `session.configuration` |
| Our object is still `session.delegate`; delegate frames per second | delegate callbacks |
| Captured image size; `captureFrame` JPEG size (expected 1440 × 1920) | `ARFrame`, plugin reply |
| Exposure and white-balance modes stay locked | `configurableCaptureDeviceForPrimaryCamera` |
| Plane anchors still arrive; scene depth present when asked | frame anchors, `sceneDepth` |
| Thermal state each minute; memory footprint | `ProcessInfo`, Xcode |
| Capture errors; instructions seen | `RoomCaptureSessionDelegate` |
| Counts of walls, doors, windows, openings, floors, objects and their categories | `CapturedRoom` |
| After `stop(pauseARSession: false)`: ARKit still tracking; `RoomBuilder` time | session, timing |

For the axes: for one wall, one door and the floor, log dimensions, transform columns and polygon corners, and compare
with the physical wall. Keep the numbers out of the repository.

```
cd mobile && npm run build
cd ios/App && xcodebuild -project App.xcodeproj -scheme App -configuration Debug \
  -destination 'generic/platform=iOS' build
```

Install and run from Xcode with `-ScanRoomSpike` in the scheme's launch arguments.

## Acceptance Criteria

- [ ] Given a 5-minute walk with RoomPlan running, the wave's gate (README) is judged pass or fail, with the values.

## Risks / potential issues

- **Risk:** RoomPlan changes the camera and breaks the locked exposure that splats rely on. **Mitigation:** the
  exposure rows above; a failure is a no-go.
- **Risk:** spike code reaches `main`. **Mitigation:** the branch is not merged.
- **Risk:** real room data leaks. **Mitigation:** numbers stay on the device and in local notes.

## Subtasks

1. [ ] Add the extension and the launch-argument check.
2. [ ] Log the table's values.
3. [ ] Build and install on the iPhone.
4. [ ] Walk with and without RoomPlan.
5. [ ] Write the findings, the axes and the go or no-go here.

### Findings

Not run yet.
