> **Type:** Frontend (capture) + Backend
> **Wave:** 27-capture-provenance
> **Branch:** `feat/detection-provenance`
> **Commit style:** `feat(capture): summary`
> **Design:** this ticket is the spec
> **Dependencies:** none

## Goal

A detection says which keyframe it was recognised in, where in that keyframe its box is, and which tracking epoch that
was. A photo then shows the thing because the phone saw it there, not only because a projection says so.

## Non-goals

- Do not store a new record: these are fields on the detection the phone already writes.
- Do not change how a detection's 3D position is found.

## Pinned conventions

- **ADR 0001:** extends `WorldDetection` (`src/spatial/resolver.ts`) and the sidecar entry it is written as
  (`src/export/gltf.ts`, read by `server/world/sidecar_detections.ts`). New fields: `keyframeId?: string` (the
  `FrameObservation.frameId` it was seen in), `epoch?: number` (`recordEpoch`'s meaning). The box stays the existing
  normalised `bbox`, now stated to be in that keyframe's image.
- A detection made from a frame that was not kept as a keyframe has no `keyframeId`. It is never pointed at the nearest
  keyframe by guess.
- Old sidecars without these fields read as before.

## Open questions & answers

- Q: Is the frame the model saw always the keyframe streamed? — OPEN. Check the capture loop: if the model runs on a
  frame the streamer drops, record the id only when they are the same frame.

## Files impacted

- Changed: `src/spatial/resolver.ts`, the capture loop that runs inference, `src/export/gltf.ts`,
  `server/world/sidecar_detections.ts`, `src/world/types.ts` (the sidecar shape)

## Schema required

`WorldDetection.keyframeId?: string`, `WorldDetection.epoch?: number`, and the same on the sidecar entry. Additive.

## Definition of Done

- [ ] A new scan's sidecar carries `keyframeId`, `bbox` and `epoch` for each detection made on a keyframe.

## Tests

- [ ] Export test: a detection captured on keyframe 7 in epoch 2 is written with both.
- [ ] Sidecar reader: old entries read unchanged, and new ones keep the fields.

```
npm run test:server && npm run test:store
```

## Acceptance Criteria

- [ ] On a phone scan of the desk, the monitor's detection names a keyframe that shows the monitor inside its box.

## Risks / potential issues

- **Risk:** the 8th Wall and WebXR loops differ in which frame inference sees. — **Mitigation:** the open question above,
  checked on both before the field is written.

## Subtasks

1. [ ] Trace the frame from inference to keyframe. 2. [ ] Fields. 3. [ ] Export and reader. 4. [ ] Tests.
