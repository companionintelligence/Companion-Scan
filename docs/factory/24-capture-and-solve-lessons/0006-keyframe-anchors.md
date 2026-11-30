> **Type:** Native (iOS, Android) and Backend
> **Wave:** 24-capture-and-solve-lessons
> **Branch:** `feat/keyframe-anchors`
> **Commit style:** `feat(capture): summary`
> **Design:** this ticket is the spec. It follows the wave README's "Design pinned for the whole wave".
> **Dependencies:** None to build. 0002 and 0003 are needed before the default can change.

## Goal

Keep ARKit's and ARCore's later corrections of drift.

- Each kept keyframe gets an anchor at its camera pose.
- When the scan ends, each anchor's current pose is read back and sent with the session's finalize, as that frame's
  corrected pose.
- The server keeps the corrected poses beside the recorded ones and records how far they moved.
- The splat dataset, the floor-plan fit and `pose-refine` can train on the corrected poses when asked.

Splatify-Anything measured a median correction of 38 mm on one scan, by the same method.

## Non-goals

- No WebXR anchors. The WebXR provider requests the feature but uses none of it (`docs/targets/web-webxr.md`).
- No anchors in the Quest apps (`meta/`, and the Unity app's own repository).
- Never change a recorded pose. `keyframes.jsonl` lines stay exactly as written.
- Don't make corrected poses the default anywhere. That waits for 0003's numbers.
- Don't touch the origin anchor (`setOriginAnchor`, Android) or the world-map save and load, beyond keeping keyframe
  anchors out of saved maps.

## Pinned conventions

- **ADR 0001.** [ADR 0001](../../adr/0001-reuse-existing-domain-model.md) applies. This copies the way `pose-refine`
  keeps poses, and adds no second mechanism:
  - **Beside the recorded poses.** `pose-refine` writes `pose-refine.poses.json` and never changes the recorded poses.
    This writes `keyframe-anchors.json` the same way.
  - **One reader.** `loadAnchorPoses(sessionDir)` returns the `LoadedRefinedPoses` shape and the `RefinedDatasetPoses`
    set (`server/colmap/pose_refine.ts`, `server/splat/splat_train_dataset.ts`). The dataset builder takes it through
    the same path as refined poses.
  - **Same fingerprint.** `poseRefineInputFingerprint(sessionDir)` is stored with the artifact, so a reader uses the
    poses only while the keyframes still match.
  - **Same record.** The training and floor-plan manifests record a request with `RefinedPoseUse`.
  - **One new meta field.** `KeyframeRecord` gains `anchorId`, written through like any meta field, so a corrected pose
    can be matched to its frame.
  - **No second route.** The poses ride on the existing `POST /sessions/:id/finalize` body.
- **Plugins.**
  - **The option.** `captureFrame({ anchor: true })` adds an anchor and returns `anchorId`. Only the keyframe path
    (`captureEncodedKeyframe` in `src/ar/native.ts`) passes it. Captures for `/infer` never do.
  - **The new method.** `keyframeAnchors()` returns `{ anchors: Array<{ anchorId, transform, tracking }> }`. Each
    transform is the anchor's current pose, already turned into the display-oriented camera pose that the keyframe was
    sent with. Only tracked anchors are listed.
  - **The flag.** `capabilities().keyframeAnchors` is true on both shells.
- **iOS** (`ScanARPlugin.swift`).
  - Adding an anchor:
    - Add `ARAnchor(name: "scan-kf", transform: frame.camera.transform)` with `session.add(anchor:)`.
    - Keep the fixed offset from that transform to the display-oriented pose sent with the frame:
      `inverse(camera.transform) * displayOrientedTransform(of: camera)`.
    - The id is the anchor's `identifier`, as a lowercased UUID.
  - Reading back: the corrected pose is the anchor's current transform times its offset.
  - Saved world maps: anchors named `scan-kf` are left out of every saved map (`map.anchors` filtered before
    archiving), so a Place's next session does not start with them.
- **Android** (`ScanARRenderer.java`, on the GL thread).
  - Adding an anchor: `session.createAnchor(camera.getPose())`, keeping the offset
    `camera.getPose().inverse().compose(camera.getDisplayOrientedPose())`.
  - Reading back: the corrected pose is `anchor.getPose().compose(offset)`. Only anchors in `TrackingState.TRACKING`
    are listed.
  - Every keyframe anchor is detached on stop.
- **Caps.**
  - `MAX_KEYFRAME_ANCHORS_IOS` is 300, the same as `DENSE_KEYFRAMES_PER_SESSION`.
  - `MAX_KEYFRAME_ANCHORS_ANDROID` is 100, because ARCore warns that every anchor costs tracking work.
  - Keyframes past the cap get no anchor and keep their recorded pose. Both numbers are guesses for the device check to
    measure.
- **Web** (`src/capture/keyframes.ts`).
  - The frame's meta carries `anchorId`.
  - `_closeSession` calls `provider.keyframeAnchors?.()` before the finalize POST, and puts what it returns in the body
    as `anchorPoses`, matched to frame indices by `anchorId`.
  - A provider that has already stopped answers null, and nothing is sent.
- **The finalize route** (`server/main.ts`).
  - It checks each entry:
    - the index is a whole number in range;
    - the `anchorId` is 64 characters or fewer and equals that frame's recorded `anchorId`;
    - every pose number is finite.

    Bad entries are dropped and counted.
  - For each accepted frame it measures `moveM` and `turnDeg` against the recorded pose.
  - It writes `keyframe-anchors.json`, and adds `anchorCorrection` to `session.json`.
  - It runs once, after `countKeyframeLines`, so any keyframe POSTs still writing have finished.
- **The consumers.** Each is opt-in by a payload flag, and each records what it did as `RefinedPoseUse`:
  - **`splat-train`, with `payload.useAnchorPoses`.** It cannot be combined with `useRefinedPoses`: a run that asks for
    both is refused, with "choose one pose source".
  - **`floor-plan`, with `payload.useAnchorPoses`.** `fitCloudToSession` reads the corrected poses for the frames that
    have them. This changes only the cloud path; scene planes are anchors that ARKit and ARCore already keep updated.
  - **`pose-refine`, with `payload.useAnchorPoses`.** COLMAP triangulates from the corrected poses. These are the
    "COLMAP priors".
- **Measured before a default changes.** 0003 runs its corpus with and without `useAnchorPoses`, records 0002's scores
  and the median correction, and writes the result in `docs/benchmarks/splat-train.md`.

## Before implementation

- `server/colmap/pose_refine.ts` from `PoseRefineArtifact` to `loadRefinedPoses`, and how `useRefinedPoses` reaches the
  dataset builder (`server/main.ts`, `server/splat/splat_train_dataset.ts`).
- The finalize route in `server/main.ts`, `countKeyframeLines`, and `wp-a-keyframes.ts` (the per-session queue).
- `ScanARPlugin.swift`: `captureFrame`, `displayOrientedTransform`, `saveCurrentWorldMap` and `tearDown`. Also
  `ScanARPlugin.java` and `ScanARRenderer.java`: `capture`, the origin anchor, and `stop`.
- `src/capture/keyframes.ts`, `_closeSession` and `_captureKeyframe`, and `src/ar/native.ts`.
- The end-of-scan order in `src/ar/reanchor-host.ts` and `src/main.ts`. Confirm that the streamer closes before the AR
  session stops. If it does not, read the anchors at the export step and hand them to `stop()`.

## Open questions & answers

- Q: Should the corrected pose go into `keyframes.jsonl` as `anchorPose`? — A (proposed): no.
  - Rewriting the log at finalize could race a late keyframe write, and it would change `pose-refine`'s input
    fingerprint.
  - A file beside the log is how this repo already keeps a second set of poses.
  - So `KeyframeRecord` gains only `anchorId`.
- Q: Are 300 and 100 anchors safe? — OPEN. Settle it with the device check: frame time and the keyframe rate on one
  iPhone and one ARCore phone, with and without anchors, over a 5-minute walk.
- Q: What about a session whose epoch changed mid-walk (a re-anchor or a reset)? — A (proposed): ARKit and ARCore drop
  anchors on a reset, so those frames get no corrected pose. The artifact lists only the frames it has.

## Files impacted

- Changed:
  - `mobile/ios/App/App/ScanARPlugin.swift`;
  - `mobile/android/app/src/main/java/com/companionintelligence/scan/ScanARPlugin.java`, `ScanARRenderer.java`;
  - `src/ar/native-bridge.ts`, `src/ar/native.ts`, `src/ar/provider.ts` (an optional `keyframeAnchors?`);
  - `src/capture/keyframes.ts`;
  - `server/main.ts`: the finalize route, and the three payload flags;
  - `server/splat/splat_train_dataset.ts` (`anchorId`), `server/colmap/pose_refine.ts`, `server/floor_plan.ts`;
  - `src/world/manifests.ts`: `anchorPoses?: RefinedPoseUse` on the training and floor-plan manifests;
  - `docs/pipelines/splat-train.md`, `docs/pipelines/pose-refine.md`, `docs/testing/DEVICE_TESTING.md` (Checklists D
    and E), `docs/factory/atlas.html`.
- New:
  - `server/capture/keyframe_anchors.ts`, holding the artifact, `loadAnchorPoses` and the finalize-side check;
  - `tests/unit/server/keyframe_anchors.test.ts`;
  - `tests/unit/node/wp-keyframe-anchors.test.ts`.

## Schema required

```ts
// server/capture/keyframe_anchors.ts
export const KEYFRAME_ANCHORS_FILE = 'keyframe-anchors.json'
export interface KeyframeAnchorsArtifact {
  schemaVersion: 1
  tool: 'arkit' | 'arcore'
  createdAt: string
  sessionId: string
  /** poseRefineInputFingerprint at finalize. A reader uses the poses only while it still matches. */
  inputFingerprint: string
  frames: Array<{ file: string; anchorId: string; pose: { position: Vec3; rotation: Quat }; moveM: number; turnDeg: number }>
  summary: AnchorCorrection
}
export interface AnchorCorrection { frames: number; medianM: number; p90M: number; maxM: number; dropped: number }
export function loadAnchorPoses(sessionDir: string): Promise<LoadedRefinedPoses>

// server/splat/splat_train_dataset.ts: KeyframeRecord gains
  /** The anchor the plugin put at this frame (0006), to match a corrected pose to it. */
  anchorId?: string

// The finalize body (src/capture/keyframes.ts FinalizeSessionPayload, and the route) gains
  anchorPoses?: Array<{ index: number; anchorId: string; pose: { position: Vec3; rotation: Quat } }>
// session.json gains
  anchorCorrection?: AnchorCorrection
```

```ts
// src/ar/native-bridge.ts
keyframeAnchors?(): Promise<{ anchors: Array<{ anchorId: string; transform: number[]; tracking: 'tracking' }> }>
// NativeCaptureOptions gains anchor?: boolean; NativeFrame gains anchorId?: string
```

## Definition of Done

- [ ] On both shells, every keyframe up to its cap carries `anchorId`, and finalize sends the corrected poses.
- [ ] The server writes `keyframe-anchors.json` and `anchorCorrection`, and never changes `keyframes.jsonl`.
- [ ] `splat-train`, `floor-plan` and `pose-refine` use the corrected poses only when asked, and say so.
- [ ] Saved world maps hold no keyframe anchors.

## Tests

- [ ] `keyframe_anchors` (server):
  - a finalize with 10 good entries and 3 bad ones (a wrong id, a NaN, an index out of range) writes 10 and
    `dropped: 3`;
  - median, p90 and max on known moves;
  - `loadAnchorPoses` refuses once the keyframes change.
- [ ] The dataset builder with `useAnchorPoses` uses the corrected pose for anchored frames and the recorded one for the
  rest; with both flags it refuses.
- [ ] The floor-plan cloud fit uses the corrected poses when asked.
- [ ] `wp-keyframe-anchors` (web), on a fake provider:
  - `anchor: true` only on keyframes;
  - `anchorId` in the meta;
  - `anchorPoses` in the finalize body, matched by id;
  - nothing is sent from a stopped provider.
- [ ] An Android JUnit test of the offset composition, beside `ScanARPlanesTest`.
- [ ] Device rows in Checklists D and E: the anchor count against the cap, the frame time, and the recorded median
  correction.

```
npm run typecheck:server && npx tsc --noEmit
node --test --test-concurrency=1 tests/unit/server/keyframe_anchors.test.ts tests/unit/server/keyframe_routes.test.ts
node --experimental-strip-types --no-warnings --test tests/unit/node/wp-keyframe-anchors.test.ts tests/unit/node/wp-c-keyframes.test.ts
npm run spec:install && npm run spec:world   # server/main.ts changed
(cd mobile/android && ./gradlew testDebugUnitTest)
```

## Acceptance Criteria

- [ ] Given a 5-minute walk on an iPhone, when the scan ends, then `session.json` has `anchorCorrection`, and its
  `medianM` is recorded in this ticket.
- [ ] Given `splat-train` with `useAnchorPoses`, then its manifest says how many frames used corrected poses.

## Risks / potential issues

- **Risk:** hundreds of anchors slow tracking on ARCore. — **Mitigation:** the lower cap, and the device row.
- **Risk:** an anchor that ARKit moved badly, after a bad relocalization, makes a pose worse. — **Mitigation:** opt-in,
  `maxM` in the record, and 0003's scores decide.
- **Risk:** the AR session stops before the anchors are read. — **Mitigation:** the order check in Before
  implementation, with a fallback at the export step.

## Subtasks

1. [ ] iOS: anchors at capture, `keyframeAnchors()`, and the world-map filter.
2. [ ] Android: the same on the GL thread, with the JUnit test.
3. [ ] Web: `anchorId` in the meta, and `anchorPoses` at close.
4. [ ] Server: the finalize check, the artifact and `loadAnchorPoses`, with tests.
5. [ ] The three payload flags, with tests.
6. [ ] Docs, device rows and the atlas.
