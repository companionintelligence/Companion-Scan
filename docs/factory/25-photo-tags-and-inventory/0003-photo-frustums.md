> **Type:** Frontend
> **Wave:** 25-photo-tags-and-inventory
> **Branch:** `feat/photo-tags-and-inventory`
> **Commit style:** `feat(editor): summary`
> **Design:** this ticket is the spec
> **Dependencies:** 0002 (`frameImageCorners`, `framePosed`)

## Goal

Draw each keyframe's frustum from its own pinhole, with its photo on the frustum's far plane, so looking out from a
frame's pose shows the photo over the scan where the scan's geometry is; and let a click on a photo open it.

## Non-goals

- Do not change the frames route or `FrameObservation`.
- Do not draw LingBot-Map's frustums (`src/viewer/lingbot-map.ts`): they have no rotation, a separate matter.
- Do not change the live device frustum (`upsertLiveFrustum`), which keeps `createCameraFrustumMesh`.

## Pinned conventions

- **ADR 0001:** the existing layer types `cameraFrustums` and `rgbFrames` (`src/world/layers.ts`), registered with
  `addLayerNode` so the View menu, the Layers rows and `applyLayerVisibility` drive them as before. No new layer type.
- Module: `src/viewer/frame-photos.ts`. `addFrameObservationLayers` (`src/viewer/viewer.ts`) keeps the camera path and
  calls `buildFrameLayers`.
- Frustum depth `FRUSTUM_DEPTH_M = 0.25`. Every drawable frame (posed, with a size) gets a frustum, merged into one
  `LineSegments`; every far plane one quad of one pick mesh (`colorWrite: false`).
- Photos: at most `PHOTO_PLANE_LIMIT = 40` per scan, evenly spread, each downscaled to 256 px wide on a canvas, fetched
  the first time the plane is drawn (`onBeforeRender`). The open photo: an outline and its full-size photo, drawn with
  the frustums whatever the photos layer says.
- Click order on the canvas: Add object, Measure, then a photo (`openPhotoAt`), then `editor.pick`.
- "View from here": the camera takes the frame's pose (through the scan root's placement), its vertical field of view,
  and its up vector, so the photo's roll is kept; the first drag levels the camera again (`levelCamera`). Closing the
  photo puts the field of view back to 60°.

## Before implementation

- `src/viewer/viewer.ts` `addDerivedCameraLayers`, `addFrameObservationLayers`, `initRenderer` (click), `initWorldScene`.

## Open questions & answers

- Q: Draw every frame's photo? — A: no: 182 full-size textures are ~670 MB of GPU memory, too much for the demo
  tablet. 40 small ones plus the open one at full size (decided while building, 2026-12-08).
- Q: The orbit controls drop the camera's roll on every update. — A: set `camera.up` to the photo's up while looking out
  of it; the first drag resets it (2026-12-08).
- Q: The splat's own frame? — A: unchanged. The frustums hang from the scan root; a splat with a trustworthy
  `projectTransform` is drawn in the same project frame (`splat-viewer.ts`). No splat was trained on this box, so the
  photo-over-splat view was not seen.

## Files impacted

- New: `src/viewer/frame-photos.ts`
- Changed: `src/viewer/viewer.ts` (frame layers, click, Place switch cleanup, View from here)

## Schema required

None.

## Definition of Done

- [x] Frustums from the pinhole, photo on the far plane, every frame clickable.
- [x] Layer switches unchanged; a Place switch disposes the layers.
- [x] View from here keeps the photo's field of view and roll.

## Tests

- [x] `tests/mock-spatial-editor.spec.ts`, `tests/mock-editor-inventory.spec.ts`: the camera layers' rows and the View
  menu's reasons are unchanged (run 2026-12-08, all pass).
- [ ] A spec that clicks a frustum in 3D. Not written: a click on a 0.25 m plane in a WebGL view is fragile in CI; the
  path is checked by hand.

```
node scripts/test-box.mjs tests/mock-spatial-editor.spec.ts tests/mock-editor-inventory.spec.ts --workers=1 --retries=0
```

## Acceptance Criteria

- [x] On the newest Android scan, "View from here" on photo #0 puts the scan's mousepad, lamp and mouse labels on those
  objects in the photo (screenshots in the wave's demo notes).

## Risks / potential issues

- **Risk:** the pick mesh catches clicks meant for an object right behind a photo. — **Mitigation:** only while the
  frustums layer is on; a photo is 0.25 m from its camera, which is rarely where an object is.
- **Risk:** a scan whose frames span several tracking epochs draws some frustums in the wrong place. — **Mitigation:**
  as before this ticket; 0002's open question.

## Subtasks

1. [x] `frame-photos.ts`.
2. [x] Wire into `addFrameObservationLayers`, the click, the Place switch.
3. [x] View from here with roll.
