> **Type:** Frontend (shared module)
> **Wave:** 25-photo-tags-and-inventory
> **Branch:** `feat/photo-tags-and-inventory`
> **Commit style:** `feat(frames): summary`
> **Design:** this ticket is the spec
> **Dependencies:** None

## Goal

Say which keyframe photos show a point of the scan, and where in each photo it lands, from the pose and pinhole each
keyframe already records, so a tag and its photos are linked without a new capture field.

## Non-goals

- Do not record a source keyframe on detections (`captureIndex` stays the phone's own counter).
- Do not test occlusion: a thing behind a wall that is in the field of view counts as seen. Depth maps (wave 20 0001)
  could add that later.
- Do not model lens distortion; nothing else in the capture path does.

## Pinned conventions

- **ADR 0001:** reads `FrameObservation` (`src/world/types.ts`) as served by `GET /worlds/:slug/frames/:scanId`; no field
  added. Reuses `rotateVectorByQuat`, `conjugateQuat` and `isRotation` from `src/shared/pose-math.ts` and the pixel
  convention of `CameraIntrinsics` (`src/shared/camera-intrinsics.ts`: x right, y down, top-left origin).
- **Camera convention:** the pose is camera to scan, three.js: the camera looks down -Z, +Y up
  (`server/splat/splat_train_dataset.ts` says the same).
- **Pinhole:** recorded `fx/fy/cx/cy` win; else `fy` from `fovYDeg` (default 60) and the image height, `fx = fy`, the
  principal point at the centre.
- **Seen:** depth in `[nearM 0.05, farM 6]` metres and inside the image (`marginPx` 0). A frame with `posed: false` or
  a zero quaternion sees nothing.
- **Order:** `framesSeeing` sorts by `depth × (1 + off-centre share of the half diagonal)`, best view first.
- **Inverse:** `frameRay(frame, u, v)` is the unit ray through a pixel; `frameImageCorners(frame, d)` the image plane's
  corners at `d` metres, in the camera frame.
- File: `src/shared/frame-projection.ts`, import-free beyond the shared pose maths.

## Before implementation

- `server/main.ts` `frameObservationsForScan` (what the route fills); one real `keyframes.jsonl`.

## Open questions & answers

- Q: Is the pose camera-to-scan in the frame the detections' `worldPos` is in? — A: yes, checked on
  `sess-0dd09841…/kf-00000.jpg`: the monitor, keyboard, mouse, phone, lamp, sticker, paper and mousepad of
  `1796718049001_android-scan…` all land on the object, within the object's size (2026-12-08). Kept as a test fixture.
- Q: What about frames of a different tracking epoch than the detection? — OPEN. The editor draws every frame; a frame of
  another epoch can mark a thing in the wrong place. `FrameObservation.epoch` is there to filter on once detections
  carry theirs.

## Files impacted

- New: `src/shared/frame-projection.ts`, `tests/unit/server/frame_projection.test.ts`

## Schema required

None.

## Definition of Done

- [x] `projectToFrame`, `framesSeeing`, `frameRay`, `frameImageCorners`, `framePinhole`, `framePosed`.
- [x] Checked against three.js's camera and against the real keyframe.

## Tests

- [x] The principal point; three.js's `Vector3.project` for a pinhole from the field of view; behind, too near, too far,
  off the image, margin; no pose; no image size; the real keyframe; `frameRay` round trip; order and limit of
  `framesSeeing`; the image corners.
- [ ] To land with wave 25: an iPhone frame from 8th Wall, which has no `fx`/`fy` (the pinhole comes from the field of
  view alone); one camera's frames in portrait and in landscape, with the same point landing on the same thing in both.
- [ ] Moved to wave 27 (`27-capture-provenance/0003`): a frame from another tracking epoch is not offered as a view of a
  thing placed in this one.

```
node --test tests/unit/server/frame_projection.test.ts
npm run test:server
```

## Acceptance Criteria

- [x] A detection of a real Android scan is marked on the photo where the object is.

## Risks / potential issues

- **Risk:** a thing seen through a wall is listed as in the photo. — **Mitigation:** the photo viewer sorts by depth
  and shows the distance in each marker's tooltip; occlusion needs depth (out of scope).
- **Risk:** a far object lands on many photos. — **Mitigation:** `farM` 6 m.

## Subtasks

1. [x] Module.
2. [x] Tests, with the real fixture.
