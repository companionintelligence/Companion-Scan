# 0002 — iOS plugin: room capture, events and finishRoom

> **Type:** Native (iOS) + bridge types
> **Wave:** 23-roomplan-capture
> **Branch:** `feat/roomplan-plugin`
> **Commit style:** `feat(roomplan): summary`
> **Design:** [wave README](README.md); findings of [0001](0001-device-spike.md)
> **Dependencies:** 0001, with a go.

## Goal

The ScanAR plugin runs RoomPlan on the scan's ARKit session when asked, sends the room and Apple's guidance to the web
view, and returns a finished room on request. A RoomPlan error never ends or fails the scan.

## Non-goals

- No conversion into the room scene (0003) and no UI (0006).
- No USDZ export and no merging of rooms.
- The Android plugin does not change.

## Pinned conventions

- [ADR 0001](../../adr/0001-reuse-existing-domain-model.md): extends the ScanAR plugin and its interface in
  `src/ar/native-bridge.ts`. No second plugin.
- `capabilities()` adds `roomPlan: RoomCaptureSession.isSupported`. Android sends nothing, which means false.
- `start` takes `roomPlan: boolean` (default false). It is ignored where unsupported.
- `room` event: `{ timestamp, final, surfaces: NativeRoomSurface[], objects: NativeRoomObject[] }`. The whole current
  room each time, at most once a second and only when it changed, like `planes`. At most 200 surfaces and 200 objects.
- `NativeRoomSurface`: `{ id: 'room-<uuid, lowercase>', kind: 'wall' | 'door' | 'window' | 'opening' | 'floor',
  confidence: 'high' | 'medium' | 'low', position: [x, y, z], rotation: [x, y, z, w], size: [width, height],
  polygon?: number[], parentId?: string, open?: boolean, curved?: boolean }`. `position` and `rotation` are the
  surface's own transform in the world; `polygon` is RoomPlan's corners, flattened, in that frame.
- `NativeRoomObject`: `{ id, category, confidence, position, rotation, size: [x, y, z] }`, `category` being the
  RoomPlan case name.
- `roomGuidance` event: `{ instruction }`, one of the six RoomPlan instruction names.
- `roomStopped` event: `{ reason }`, one of the six `CaptureError` case names. RoomPlan stops; ARKit keeps running.
- `finishRoom()` resolves `{ room: { surfaces, objects } | null, reason?: string }`. It calls
  `stop(pauseARSession: false)`, builds with `RoomBuilder(options: [.beautifyObjects])`, and resolves `null` with a
  reason after 15 s.
- `startRoom()` resolves `{ started: boolean }` and starts RoomPlan again on the running session.
- `tearDown()` stops RoomPlan. The `planes` event is unchanged.
- Swift: a new file `ScanARPlugin+Room.swift` (the delegate conformance); stored properties go in
  `ScanARPlugin.swift`, since an extension cannot hold them. Register `finishRoom` and `startRoom` in `pluginMethods`.

## Before implementation

- 0001's findings, especially the session delegate and configuration rows.
- `ScanARPlugin.swift`: `start()`, `stop()`, `tearDown()`, `sendPlanes`, `planeEntry`.
- `src/ar/native-bridge.ts`: the capability, event and method types.

## Open questions & answers

- Q: Full room each time, or changes only? — A: full room, as it is small and the web side stays simple (proposed
  2026-11-29).
- Q: Does the delegate need to be set again after RoomPlan starts? — OPEN (0001).

## Files impacted

New: `mobile/ios/App/App/ScanARPlugin+Room.swift`.
Changed: `mobile/ios/App/App/ScanARPlugin.swift`, `mobile/ios/App/App.xcodeproj/project.pbxproj`,
`src/ar/native-bridge.ts`, and the mock plugins in the tests that implement the interface.

## Schema required

The three TypeScript interfaces and the method replies above, in `src/ar/native-bridge.ts`. No server schema.

## Definition of Done

- [ ] The capability, option, events and methods exist as pinned.
- [ ] A RoomPlan error leaves poses, planes and keyframes running.
- [ ] A non-LiDAR phone and Android behave exactly as before.

## Tests

- [ ] Type checks pass with the new types.
- [ ] Native tests pass with mocks that omit `roomPlan`.
- [ ] The app builds for the Simulator.
- [ ] On a LiDAR iPhone, `room` events arrive within 10 s of facing a wall, and `finishRoom` returns a room.

```
npx tsc --noEmit
npm run typecheck:tests
npm run test:native-ar
npm run test:native-provider
cd mobile && npm run build
cd ios/App && xcodebuild -project App.xcodeproj -scheme App -configuration Debug -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath build CODE_SIGNING_ALLOWED=NO ARCHS=arm64 \
  ONLY_ACTIVE_ARCH=YES build
```

## Acceptance Criteria

- [ ] Given a LiDAR iPhone and `roomPlan: true`, when walls are scanned, then `room` events list them.
- [ ] Given a RoomPlan error, when it occurs, then `roomStopped` arrives and the scan continues.
- [ ] Given `roomPlan: false`, no RoomPlan code runs.

## Risks / potential issues

- **Risk:** conversion work on the main thread drops frames. **Mitigation:** the once-a-second limit; convert off the
  delegate queue if 0001 shows cost.
- **Risk:** `RoomBuilder` takes long on a large room. **Mitigation:** the 15 s limit and `final` flag.

## Subtasks

1. [ ] Types in `native-bridge.ts`.
2. [ ] Capability and start option.
3. [ ] Delegate, events and limits.
4. [ ] `finishRoom` and `startRoom`.
5. [ ] Teardown and errors.
6. [ ] Build and device check.
