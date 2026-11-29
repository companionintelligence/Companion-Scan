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
  - Names: the depth file has its own pattern, `KEYFRAME_DEPTH_FILE_RE` (`/^kf-\d{5}\.depth\.f32$/`), beside
    `KEYFRAME_FILE_RE` in `server/wp-a-keyframes.ts`. **Do not widen `KEYFRAME_FILE_RE`.** It also picks the frames
    `frameObservationsForScan` reports and the frame PhysAg3D accepts, which goes to an agent service
    (`server/physag3d/physag3d.ts`).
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
- **Content type.** The `depth` part is sent as `application/octet-stream`, and the depth file is served as
  `application/octet-stream`. The route answers `image/jpeg` for every file today; that stays for the JPEG only.
- **Size.** `width` and `height` are positive integers, and `width * height` is at most 1,048,576, so a map is at most
  4 MiB. The route caps the **whole** multipart body at `UPLOAD_MAX_FRAME_BYTES` (12,000,000 by default) and answers
  413, so the cap leaves room for the JPEG (long edge 1280, `FRAME_JPEG_MAX_LONG_EDGE_PX`). The phone leaves out a map
  over the cap.
- **A bad map never costs the photograph.** `public/sw.js` drops a queued upload that is answered 400 or 413. So a
  depth part with no `meta.depth`, the wrong byte length (`width * height * 4`) or a size over the cap is not stored:
  the server keeps the JPEG, removes `depth` from the recorded line and answers 200 with `depth: 'rejected'`. It does
  the same when the JPEG fits the session budget and the two together do not.
- **Budget.** Depth files count against `KEYFRAME_SESSION_MAX_BYTES` with the JPEGs, in the same queued critical section
  (`writeKeyframe`, `server/wp-a-keyframes.ts`). The count matches both patterns, and a repeated index counts neither of
  the files it replaces.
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
  `server/main.ts`, `docs/operations/PRIVACY.md`, `docs/architecture.md`, `.env.example`, `docs/factory/atlas.html`.

## Schema required

- `meta.depth?: { width: number; height: number; format: 'float32le-m' }` on a keyframes.jsonl line.
- `KeyframeConsentRecord.depth?: boolean`.
- The keyframe reply gains `depth?: 'rejected'`, present only when a depth part was sent and not kept.
- `FrameObservation.depthUrl` filled when the line has `depth` and the file is there. Absent otherwise.

## Definition of Done

- [ ] With the switch on and a depth-capable native session, a keyframe's depth is stored beside its JPEG and
  `GET /worlds/<slug>/frames/<scanId>` names it in `depthUrl`.
- [ ] With the switch off, on a device with no depth, and on a web runtime, the upload is what it is today.
- [ ] A depth part the server will not keep leaves the JPEG stored and the request answered 200.
- [ ] `docs/operations/PRIVACY.md` says that depth can be sent, when, where it is kept and what removes it.

## Tests

- [ ] `tests/unit/server/keyframe_routes.test.ts`: stored, and served as `application/octet-stream`; wrong length,
  missing `meta.depth` and an over-cap size each keep the JPEG, store no depth and answer 200; depth counts against the
  session budget; `DELETE /sessions/:id`, the retention purge and a scan's deletion remove it.
- [ ] A depth file's name is not accepted where `KEYFRAME_FILE_RE` picks a frame (PhysAg3D).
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
- **Risk:** an owner who lowered `UPLOAD_MAX_FRAME_BYTES` gets a 413 for a frame that fits without its depth. —
  **Mitigation:** say so beside the setting in `.env.example`.
- **Risk:** depth shows the shape of a home. — **Mitigation:** off by default, its own words, the same deletion paths.

## Subtasks

1. [ ] Server: accept, check, budget, store, serve, `depthUrl`.
2. [ ] Capture: opt-in, one-frame read, upload.
3. [ ] Consent words and the privacy note.
4. [ ] Atlas.
