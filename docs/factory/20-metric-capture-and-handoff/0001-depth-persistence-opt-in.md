> **Type:** Frontend + Backend
> **Wave:** 20-metric-capture-and-handoff
> **Branch:** `feat/keyframe-depth`
> **Commit style:** `Depth: summary`
> **Design:** this ticket is the spec; background in the [mobile room-scan parity review](../../audits/2026-11-27-mobile-room-scan-parity.md) (P0)
> **Dependencies:** None

## Goal

When a person turns it on, keep the phone's depth map with the keyframe it belongs to: same camera frame, same pose,
same upload, same deletion. Later reconstruction work then has real depth to read. Off by default.

## Non-goals

- Do not build anything that reads the depth: no reconstruction, no TSDF, no mesh, no editor layer. `depth-reconstruct`
  stays as it is.
- Do not add confidence maps. Neither plugin returns one (`NativeDepthPayload` is width, height and metres).
- Do not add depth for WebXR or 8th Wall, and do not ask the Quest app for it.
- Do not change what a capture sends when the switch is off.

## Pinned conventions

- **ADR 0001** ([reuse the existing domain model](../../adr/0001-reuse-existing-domain-model.md)).
  - Connection: the existing `KeyframeStreamer` to `POST /sessions/:id/keyframes`, with one more **optional** multipart
    part, `depth`. No new upload route, queue or job type.
  - Data: `FrameObservation.depthUrl` (`src/world/types.ts`) is declared and has no producer. This ticket is its first
    producer. No new type.
  - Serving: `GET /sessions/:id/keyframes/:file` also accepts the depth file's name, behind the same guard.
  - Consent: the existing record under `KEYFRAME_CONSENT_KEY` gains `depth?: boolean`. No new storage key. Searched
    before adding it: no other depth setting, store or route exists in `src/` or `server/`.
- **One frame.** The keyframe's capture is one `captureFrame({ depth: true })` call. `NativeARProvider.captureDepth()`
  is a second read of a later frame and is not used here.
- **Only where the device says so.** Depth is asked for only when the plugin's `capabilities()` answers `depth: true`.
  The iOS plugin refuses a depth start on a device with no LiDAR, and a failed native start hands the scanner to the
  8th Wall runtime, so asking blind loses the native session. Changing the option restarts the native session (a new
  tracking epoch), so the switch takes effect at a start, not in the middle of a walk.
- **Bytes.** Little-endian Float32 metres, row-major, turned like the JPEG: what `NativeDepthPayload` carries, with no
  rescaling. The frame's `meta` gains `depth: { width, height, format: 'float32le-m' }`. The file is
  `kf-NNNNN.depth.f32` beside `kf-NNNNN.jpg`.
- **The server checks it.** `byteLength === width * height * 4`, both positive integers no larger than 2048. A request
  that fails the check is a 400 and stores neither file. The depth bytes count against `KEYFRAME_SESSION_MAX_BYTES`
  with the JPEG, in the same queued critical section (`writeKeyframe`, `server/wp-a-keyframes.ts`).
- **Consent.** Depth is sent only while camera frames are being sent (a current yes for this server) **and** the depth
  switch is on. A record with no `depth` field means no. Withdrawing frames stops depth with them, in flight and queued,
  because it is one request.
- A frame whose depth map is missing (the runtime had none yet) is sent without it. The scan never waits for depth.

## Before implementation

- `src/ar/native.ts` (`captureFrame`, `captureDepth`, the `depth` option), `src/ar/native-bridge.ts`.
- `mobile/ios/App/App/ScanARPlugin.swift` (`portraitDepth`), `mobile/android/.../ScanARRenderer.java` (`depthOf`).
- `src/capture/keyframes.ts`, `src/capture/keyframe-consent.ts`, `public/sw.js` (the offline queue).
- `server/wp-a-keyframes.ts`, the keyframe routes and `frameObservationsForScan` in `server/main.ts`.
- `docs/operations/PRIVACY.md`, sections 2 to 6.

## Open questions & answers

- Q: Does adding depth raise `KEYFRAME_CONSENT_COPY_VERSION`, so that everyone is asked about frames again? — A
  (proposed by this ticket, owner to confirm): no. The version 1 words stay true for a person who does not turn depth
  on, and depth has its own switch with its own words.
- Q: Is Float32 the format to keep, or 16-bit millimetres at half the size? — A: Float32, because it is what both
  plugins return and nothing reads it yet. Revisit with the first reader.

## Files impacted

- New: none required.
- Changed: `src/ar/provider.ts` (`RawFrame.depth?`), `src/ar/native.ts`, `src/capture/keyframes.ts`,
  `src/capture/keyframe-consent.ts`, the panel row in `src/main.ts`, `server/wp-a-keyframes.ts`, the keyframe routes in
  `server/main.ts`, `docs/operations/PRIVACY.md`, `docs/architecture.md`, `docs/factory/atlas.html`.

## Schema required

- `meta.depth?: { width: number; height: number; format: 'float32le-m' }` on a keyframes.jsonl line.
- `KeyframeConsentRecord.depth?: boolean`.
- `FrameObservation.depthUrl` filled when the line has `depth` and the file is there. Absent otherwise.

## Definition of Done

- [ ] With the switch on and a depth-capable native session, a keyframe's depth is stored beside its JPEG and
  `GET /worlds/<slug>/frames/<scanId>` names it in `depthUrl`.
- [ ] With the switch off, on a device with no depth, and on a web runtime, the upload is what it is today.
- [ ] `docs/operations/PRIVACY.md` says that depth can be sent, when, where it is kept and what removes it.

## Tests

- [ ] `tests/unit/server/keyframe_routes.test.ts`: stored and served; wrong length refused with nothing written; depth
  counts against the session budget; `DELETE /sessions/:id`, the retention purge and a scan's deletion remove it.
- [ ] `tests/unit/node/native_ar_provider.test.ts`: depth asked only when opted in and capable.
- [ ] The consent tests (`tests/unit/node/wp-15b-keyframe-*.test.ts`): no `depth` field is no; withdrawal stops it.
- [ ] A frame observation test: `depthUrl` present with a depth file, absent without.

```
npm run typecheck:server && npx tsc --noEmit && npm run typecheck:tests
npm run test:server && npm run test:native-ar && npm run test:keyframe-privacy
```

## Acceptance Criteria

- [ ] Given a session with depth on, when the frames are deleted by any of the existing routes, then no depth file is
  left.
- [ ] Given a LiDAR iPhone, when a room is walked with depth on, then each stored map matches its photograph. **Needs a
  device.**

## Risks / potential issues

- **Risk:** the depth map and the JPEG do not cover exactly the same view, ARCore's especially. — **Mitigation:** store
  the map's own size, claim no pixel registration, and check it on a device before anything reads it.
- **Risk:** size. A 256 by 192 map is 196,608 bytes a frame, and base64 over the bridge is a third larger. —
  **Mitigation:** the session budget refuses past the cap; measure the capture's cadence on a device.
- **Risk:** depth shows the shape of a home. — **Mitigation:** off by default, its own words, the same deletion paths.

## Subtasks

1. [ ] Server: accept, check, budget, store, serve, `depthUrl`.
2. [ ] Capture: opt-in, one-frame read, upload.
3. [ ] Consent words and the privacy note.
4. [ ] Atlas.
