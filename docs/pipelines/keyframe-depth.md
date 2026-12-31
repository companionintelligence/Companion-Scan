# Keyframe depth: a measured depth map with each keyframe

A capture device that measures depth can send a depth map with a keyframe. The Quest 3's environment depth is the
first such source. The server keeps the map beside its frame, so later stages can measure objects instead of guessing
them.

**Why now (owner's decision, 2026-11-29).** The goal is a measured box around each scanned object. Today every box in a
Quest scan is a one-view guess: the 2D box is sized at one depth hit, and its depth is set to the smaller of its width
and height (`bbox-at-distance`). The scan holds no other geometry. The drafted plan for depth,
[`depth-reconstruct`](../factory/11-panoramic-canvas/0002-implement-depth-reconstruct.md), renders depth from the
LingBot-Map point cloud, which a Hub without LingBot-Map does not have. A prototype on a real Quest scan
estimated depth with a monocular model instead and fitted 77 boxes. They were usable but rough: the model's depth
differed from the Quest's own depth hits by about 24% (median). Asked to choose, the owner picked **Quest depth
first**. This page is the contract the Quest app writes to.

## What the device sends

Depth rides on the existing keyframe upload, `POST /sessions/:id/keyframes`, so the Quest app still uploads only
through the existing routes ([ADR 0013](../adr/0013-the-quest-app-is-a-native-spatial-sdk-app-that-feeds-the-same-server.md)).
Phones send a different format on the same `depth` field, a raw depth grid described by a `depthMeta` field
(`src/shared/keyframe-depth.ts`); an upload with `depthMeta` is read as that. For the format on this page, two
additions, both optional:

| Part | What |
| --- | --- |
| `depth` (multipart file) | The depth map: a **16-bit greyscale PNG**, not interlaced, at most 2048 pixels a side. Each sample is **millimetres** (big-endian, as PNG stores 16-bit samples). **0 means no data**, never a distance. Row 0 is the **top** of the image. |
| `meta.depth` (in the `meta` JSON) | The record that says how to read the PNG. Its fields are below. |

`meta.depth`:

| Field | Type | Meaning |
| --- | --- | --- |
| `width`, `height` | integers | The PNG's size. Must equal its header. |
| `units` | `'mm'` | The only unit accepted. |
| `kind` | `'z'` | Each sample is the distance along the depth camera's viewing axis (its −Z), not along the pixel's ray. |
| `pose` | `{ position: {x,y,z}, rotation: {x,y,z,w} }` | The **depth camera's** pose when the depth was taken, in the **scan frame**: camera-to-world, looking down its local −Z with +Y up. These are the same frame and convention as the keyframe's own `pose`. The rotation must be a unit quaternion. |
| `intrinsics` | `{ fx, fy, cx, cy }` | Pinhole intrinsics of the depth image, in its pixels, with v growing downward. `fx` and `fy` must be above 0. |
| `source` | string, at most 64 characters | What measured it. `'meta-environment-depth'` on a Quest. |
| `timestampNs` | number, optional | When the depth frame was taken, on the device's clock. |
| `nearM`, `farM` | numbers, optional | The depth camera's near and far planes, metres. A far plane at or in front of the near plane is left out. |

The depth camera is **not** the keyframe's camera. On a Quest the depth comes from the depth sensor's own frustum, at
its own pose, size and time, a few centimetres and some milliseconds away from the passthrough camera that took the
JPEG. Send the depth as measured, with its own camera, and do not resample it into the photo. Lining it up with the
keyframe is the server's job (below), where it can be tested.

### From a Quest's depth frame

These are notes for the app, not checked here. Verify each against Meta's current Depth API documentation before
relying on it.

- **The frame:** take the environment depth frame the runtime delivers, and the eye whose frustum is nearest the
  left passthrough camera that took the keyframe. That frame's pose and field of view are its camera.
- **Intrinsics from the field-of-view tangents** (`left`, `right`, `up`, `down`, all positive):
  `fx = width / (left + right)`, `cx = left · fx`, `fy = height / (up + down)`, `cy = up · fy` (v down, row 0 at the top).
  Flip the rows if the texture's row 0 is its bottom.
- **Depth values:** convert the texture's stored depth to metric z with the frame's near and far planes, then write
  millimetres, rounded, as 16-bit samples, clamped to 1…65535. Write 0 where the sensor has no value.
- **Pose:** use the depth frame's own pose, converted into the scan frame the same way the keyframe pose is.
- **Self-check:** the app's own depth raycast at a detection's box centre and this map, read at the same point through
  this record, should agree within a few centimetres. If they do not, the pose, the intrinsics or the row order is wrong.

A Quest 3 depth frame is 320 by 320, which is 205 KB of raw samples, usually far less as a PNG. It counts against the
session's byte budget like the frames.

## What the server does

Built in `server/keyframe_sensor_depth.ts` (the check) and `server/wp-a-keyframes.ts` (the write, which also keeps the
phone's grid, by the same rules). Tested in `tests/unit/server/keyframe_sensor_depth.test.ts` and on the running server
in `tests/unit/server/keyframe_routes.test.ts`.

- **Checks** the PNG header and the record together: signature, IHDR, 16-bit greyscale, not interlaced, size within
  the cap and equal to the record, units, kind, pose, intrinsics and source.
- **Keeps** a depth map that passes as `kf-NNNNN.sensor-depth.png` beside `kf-NNNNN.jpg`. The frame's
  `keyframes.jsonl` line carries the checked record as `depth`, with `file` and `bytes` added (`KeyframeDepth` in
  `src/world/types.ts`). Fields outside the contract are not kept. The reply adds `"depth": "kf-NNNNN.sensor-depth.png"`.
- **Drops** a depth map that fails, and **keeps the frame**. The reply and the line carry `depthDropped` with the
  reason, and the line has no `depth`. The same happens to a `meta.depth` that came without a file, and to a `depth`
  field that is not a file. A `depth` file with neither `meta.depth` nor `depthMeta` is dropped as `missing-metadata`.
- **Counts** the depth map in the session's byte budget (`KEYFRAME_SESSION_MAX_BYTES`), in the same queued step as its
  frame. The frame comes first: a map that would take the session over is dropped (`over-session-budget`) and the frame
  kept, and only a frame that does not fit on its own is refused with `413`.
- **Retries:** a retry adds no second `keyframes.jsonl` line, and the line's `depth` follows the retry. A new map
  replaces the old one, counted once; a retry without depth removes it.
- **Serves** it at `GET /sessions/:id/keyframes/kf-NNNNN.sensor-depth.png` as `image/png`, beside the frame. SenseNova,
  which reads every picture in a session, skips these (`tests/unit/server/wp-j-sensenova-sampling.test.ts`).
- **Deletes** it with its session: deleting the scan, `DELETE /sessions/:id`, and the keyframe retention purge all
  remove the whole session folder. A room's depth is as private as its photos.

## Recovering a lost frame reply

Set `SCAN_CAPTURE_FRAME_RECEIPTS=1` on the Scan server and restart it.
The [recording path](../../server/wp-a-keyframes.ts) then stores a server-computed
SHA-256 digest for every new JPEG, including uploads without depth. Unset
the flag and restart to disable lookup and restore the default log format
for future uploads. The [restart and retry test](../../tests/unit/server/capture_rooms.test.ts)
exercises this contract with a signed-in owner.

1. Keep the original server, account, session ID, upload index and JPEG
   bytes. Check `captureProtocol.frameReceipt === 1` in `GET /api/scan/v1`.
2. As that owner, request `GET /capture/receipts/:id?frameIndex=3`, replacing
   3 with the original index. A successful [receipt](../../server/capture_receipts.ts)
   includes `acceptedFrame` with `index`, `imageSha256`, `epoch` and
   `arRunSha256`. Compare the digest to the exact uploaded JPEG. Compare
   the epoch and the SHA-256 of the UTF-8 AR run ID to the original frame.
   Unknown tracking values are null. Keep any unknown or mismatched segment
   unresolved. The receipt confirms stored bytes only. Depth, pose quality
   and measurements require their own checks.
3. A retry at the same index can replace the image and epoch. Lookup reports
   the current accepted frame. A different account, absent frame, duplicate
   log entry, missing digest or changed file yields 404. An unavailable
   receipt leaves delivery uncertain. Never infer acceptance from the count.
   A verified room finalization closes the track to late replacements.

The [web and hybrid retry queue](../../src/capture/held-frames.ts) checks
[receipts](../../src/capture/frame-receipt.ts) for a signed-in JPEG upload
whose reply was lost. Only an enabled server signals `frameReceipt: 1` in
the signed-in `POST /sessions` response. Without this signal the queue
stores no owner digest and retries directly without extra requests.
For an enabled walk it stores a session-specific digest of the owner
identifier and verifies the current account before sending a session ID.
A match updates the delivered count only. It never adds live guidance or
confirms depth. A changed account, consent, server or conflicting receipt
stops recovery. With the feature disabled, or a missing frame in an
owner-verified walk, the queue retries the upload. Frames with depth use
the existing upload path. The queue retains its original app-run lifetime.

## What comes next

1. **The Quest app** sends `depth` and `meta.depth` with each keyframe (companion-unity).
2. **`depth-reconstruct`** has a runner whose first input is this measured depth: it fuses it, with a phone's grid where
   that is registered to its picture, into the scan's lidar layer `<base>.lidar.glb`, coloured from the keyframes
   (`server/layers/lidar_layer.ts`, `tests/unit/server/lidar_layer.test.ts`). Still to come: for each keyframe, the
   depth lined up with the keyframe's own camera as `kf-NNNNN.depth.png`, in the format and with the per-frame coverage
   its ticket specifies, named by `FrameObservation.depthUrl`. Where a session has no measured depth, its ticket's
   point-cloud source, or a monocular fallback, can follow.
3. **Measured boxes per object.** Each detection's pixels are lifted with that depth. Views of one object are grouped,
   and an upright box is fitted from all of them, with a new `ObjectBox` basis for a measured multi-view box. The box
   reaches Things, `export-world` and the editor (ADR 0001: it extends `ObjectBox` and `Thing`, and adds no new kind of
   thing).
