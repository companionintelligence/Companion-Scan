> **Type:** Frontend (scanner), with small Android and server changes
> **Wave:** 24-capture-and-solve-lessons
> **Branch:** `feat/keyframe-capture-gate`
> **Commit style:** `feat(capture): summary`
> **Design:** this ticket is the spec. It follows the wave README's "Design pinned for the whole wave".
> **Dependencies:** None to build. 0002 and 0003 are needed before the hard skip can be turned on.

## Goal

Keep blurred or unsteady live keyframes out at capture, on every runtime, and not only on the iOS app.

- A keyframe is taken only after tracking has been steady for 600 ms, as Splatify-Anything does.
- Every frame gets a motion-blur estimate from the camera's motion.
- The existing blur gate then holds a blurred frame back on every runtime.
- The scanner says "Hold still" while it waits.
- The session records how often the gate acted.

The training-time blur filter stays off. Scan3D measured that dropping blurred photos after capture does more harm than
keeping them.

## Non-goals

- Don't change the training-time filter (`SPLAT_TRAIN_MIN_SHARPNESS`, still unset), or ingest's blur gate.
- Don't deblur or sharpen. Scan3D measured both doing worse.
- Don't change the keyframe spacing (`DENSE_KEYFRAME_CADENCE`, 0.30 m and 20°) or the photo auto-capture
  (`auto-capture.ts`, a separate stream).
- Don't change the iOS plugin's own estimate (`motionBlurPixels` in `ScanARPlugin.swift`).
- Leave the Quest apps alone.

## Pinned conventions

- **ADR 0001.** [ADR 0001](../../adr/0001-reuse-existing-domain-model.md) applies. This extends the gate that exists,
  and adds no second one:
  - **The gate.** `_gateMotionBlur` in `src/capture/keyframes.ts` already holds back a frame over the limit, for up to
    `MOTION_BLUR_TRIES` (4) tries or `MOTION_BLUR_WAIT_MS` (1500), then sends the least blurred. The limit is
    `MAX_MOTION_BLUR_PX` (3 px at 1280 px) or `NATIVE_MAX_MOTION_BLUR_PX` (4.5 px at 1920 px). Today it acts only on
    frames that carry `motionBlurPx`, which means only the iOS app's. This ticket gives every frame an estimate, so the
    same gate covers 8th Wall, WebXR and the Android app.
  - **Steady tracking.** `trackingIsStableForPlacement(status, reason)` (`src/ar/tracking-quality.ts`) decides what
    counts as steady. The status comes from `provider.trackingStatus()`, and the reason from
    `provider.getTrackingDiagnostics?.()?.reason`.
  - **The hint.** `motionHintText` (`src/capture/quality-monitor.ts`) gains one input, so the one status line still
    decides between competing messages.
  - **Counts.** They go in the existing finalize body and `session.json`. No new route or setting.
- **The estimator** goes in `src/capture/motion-blur.ts`, pure. It is the iOS formula ported, with the same names:
  - `blurPx = focalPx × exposureS × (|ω_xy| + |v_xy| / depthM)`;
  - ω and v are the camera's angular and linear velocity in camera axes, from the two latest pose samples;
  - the samples are no more than `MOTION_WINDOW_MS` (100) apart, as `motionWindow` on iOS. With nothing that close, the
    estimate is undefined and the frame is not gated, as now;
  - `depthM` is `BLUR_DEPTH_WITHOUT_POINTS_M` (1.0), the iOS default, because the web frames carry no feature-point
    depth;
  - `focalPx` is `(height / 2) / tan(fovY / 2)`, from `provider.getCameraFovY()` and the encoded JPEG's height.
- **Pose samples.**
  - While a session is active, the streamer reads `provider.getPose()` every `BLUR_POSE_SAMPLE_MS` (33 ms), on
    `performance.now()`, into a two-sample ring.
  - It is a read of the current pose only. It never calls `captureFrame()`, which allows one call in flight (see
    `pose-track.ts`).
- **Exposure.**
  - The iOS app keeps its own measured estimate.
  - The Android app gains `exposure: { durationS }` in its `captureFrame` result, from ARCore's
    `ImageMetadata.SENSOR_EXPOSURE_TIME` (nanoseconds). `RawFrame` gains an optional `exposure`.
  - The web runtimes use `ASSUMED_EXPOSURE_S` (1/60).
  - Each frame's meta records `motionBlurBasis`: `'measured-exposure'` or `'assumed-exposure'`.
- **Steady tracking, in detail.** `STABLE_TRACKING_MS` is 600.
  - The streamer keeps `_stableSince`. It is set on the first sample that passes `trackingIsStableForPlacement`, and
    cleared on any sample that does not.
  - `_tick` takes no keyframe until `now − _stableSince ≥ STABLE_TRACKING_MS`.
  - A runtime that reports no status (`UNKNOWN`) passes, as for placement, so WebXR before its first frame keeps
    streaming.
- **Hold still.** `motionHintText` gains `keyframeBlurred: boolean`, with the lowest priority, after "Moving too fast".
  The text is, verbatim: "Hold still — the camera frames are blurred". `StreamerStatus` gains `blurWaiting` to drive
  it, and `src/main.ts` passes it.
- **The hard skip, off by default.** An option `skipBlurredOverPx` refuses to send even the least blurred of a move's
  tries when that one is still over `MOTION_BLUR_SKIP_PX`. The move stays unspent.
  - `MOTION_BLUR_SKIP_PX` is 16 px at 1280 px, which is Splatify's 24 px at 1920 scaled.
  - It stays off until 0003 measures it. Scan3D found that losing views costs more than keeping blurred ones: the 15
    blurriest dropped scored 20.01 dB, against 25.01 dB kept.
- **A/B switch.** `?keyframegate=off` turns off both the 600 ms dwell and gating on estimated frames. Frames are still
  stamped. It exists for 0003's paired walks, like the page's other `?debug=` switches.
- **Counts.** The streamer counts:
  - `unsteadyTicks`: ticks the dwell refused;
  - `blurHeld`: frames held back;
  - `blurSentAnyway`: frames sent after the tries ran out;
  - `blurSkipped`: frames the hard skip refused;
  - `estimatedFrames`.

  `FinalizeSessionPayload` gains `keyframeGate`, and the finalize route (`server/main.ts`) writes it to `session.json`
  as it comes, after checking that each value is a whole number of 0 or more.

## Before implementation

- `src/capture/keyframes.ts`, `_tick`, `_gateMotionBlur` and `_captureKeyframe`, and the tests that hold today's gate:
  `tests/unit/node/wp-ios-capture.test.ts` and `wp-c-keyframes.test.ts` (F47).
- `motionBlurPixels` and `medianDepth` in `ScanARPlugin.swift`, the formula being ported.
- `src/ar/tracking-quality.ts`, `src/capture/quality-monitor.ts` (`motionHintText`), and where `src/main.ts` builds the
  hint.
- `ScanARRenderer.java` `capture`, and `src/ar/native.ts`, for how an Android frame becomes a `RawFrame`.
- The finalize route in `server/main.ts`.
- `docs/pipelines/splat-train.md`, "Blurred keyframes (opt-in)".

## Open questions & answers

- Q: Should the gate use Splatify-Anything's thresholds, warning at 10 px and skipping at 24 px? — A (proposed): keep
  ours. The existing
  limit is 3 px at 1280 px (4.5 px at 1920), already stricter than Splatify's warning.
  - So the hint shows whenever the gate waits.
  - Splatify's 24 px becomes the hard skip, off by default.
- Q: Is 3 px too strict for a web frame whose exposure is only assumed? — OPEN. Measure the keyframe rate on 8th Wall,
  over two paired walks with and without the gate. If the rate falls by more than 20%, raise the web limit to Splatify's
  warning level, 10 px at 1920 (6.7 px at 1280), and record it here.
- Q: Does the 600 ms dwell starve a runtime whose status flickers? — A (proposed): it shows as `unsteadyTicks` in the
  session. The device rows check it on 8th Wall and ARCore.

## Files impacted

- New:
  - `src/capture/motion-blur.ts`;
  - `tests/unit/node/wp-motion-blur.test.ts`, `tests/unit/node/wp-keyframe-gate.test.ts`.
- Changed:
  - `src/capture/keyframes.ts`, `src/capture/quality-monitor.ts`, `src/main.ts`;
  - `src/ar/provider.ts` (`RawFrame.exposure?`), `src/ar/native.ts`;
  - `mobile/android/app/src/main/java/com/companionintelligence/scan/ScanARRenderer.java`;
  - `server/main.ts`, the finalize route;
  - `server/splat/splat_train_dataset.ts` (`KeyframeRecord.motionBlurBasis?`);
  - `docs/pipelines/splat-train.md`, `docs/product/UI_MANUAL.md`, `docs/testing/DEVICE_TESTING.md`,
    `docs/factory/atlas.html`.

## Schema required

```ts
// src/capture/motion-blur.ts
export const MOTION_WINDOW_MS = 100
export const BLUR_POSE_SAMPLE_MS = 33
export const BLUR_DEPTH_WITHOUT_POINTS_M = 1.0
export const ASSUMED_EXPOSURE_S = 1 / 60
export const STABLE_TRACKING_MS = 600
export const MOTION_BLUR_SKIP_PX = 16          // at FRAME_JPEG_MAX_LONG_EDGE_PX (1280); scaled with the long edge
export interface PoseSampleAt { atMs: number; pose: Pose }
export function estimateMotionBlurPx(a: PoseSampleAt, b: PoseSampleAt, focalPx: number, exposureS: number, depthM?: number): number | undefined
export function focalPxOf(fovYDeg: number, heightPx: number): number

// KeyframeRecord and the keyframe meta gain
  motionBlurBasis?: 'measured-exposure' | 'assumed-exposure'
// RawFrame gains
  exposure?: KeyframeExposure
// StreamerStatus gains
  blurWaiting: boolean
// FinalizeSessionPayload, and session.json, gain
  keyframeGate?: { unsteadyTicks: number; blurHeld: number; blurSentAnyway: number; blurSkipped: number; estimatedFrames: number }
```

## Definition of Done

- [ ] 8th Wall, WebXR and Android keyframes carry `motionBlurPx` and `motionBlurBasis`, and pass the same gate as the
  iOS app's.
- [ ] No keyframe is taken before tracking has been steady for 600 ms.
- [ ] The status line says "Hold still — the camera frames are blurred" while the gate waits.
- [ ] `session.json` has `keyframeGate`. The hard skip exists and is off.
- [ ] The splat-train doc says that the capture gate covers every runtime, and that the training filter stays off, with
  Scan3D's numbers.

## Tests

- [ ] `wp-motion-blur`:
  - a 30°/s turn at `focalPx` 1000 with 1/60 s gives about 8.7 px;
  - the translation term at 1 m;
  - samples more than 100 ms apart give undefined;
  - no motion gives 0;
  - `focalPxOf` at 65° on 1280 px.
- [ ] `wp-keyframe-gate`, on a fake provider:
  - NORMAL for 500 ms gives no keyframe, and 650 ms gives one;
  - a LIMITED sample resets the dwell;
  - UNKNOWN passes;
  - a web frame over 3 px is held, then the least blurred of 4 tries is sent, with `motionBlurBasis`
    `'assumed-exposure'`;
  - an Android frame with an exposure is `'measured-exposure'`;
  - the hard skip refuses only when its option is on;
  - `?keyframegate=off` turns off the dwell and the gate, and frames are still stamped;
  - the counts arrive in the finalize body.
- [ ] `motionHintText` returns the hint verbatim, only when nothing more urgent applies. Run `npm run test:status-line`.
- [ ] The server writes `keyframeGate` and refuses negative or fractional counts (`keyframe_routes`).
- [ ] `wp-ios-capture` and `wp-c-keyframes` pass unchanged.
- [ ] Device rows in Checklists D and E, and for 8th Wall: two paired walks, the keyframe counts, and `keyframeGate`.

```
npx tsc --noEmit && npm run typecheck:tests && npm run typecheck:server
node --experimental-strip-types --no-warnings --test tests/unit/node/wp-motion-blur.test.ts tests/unit/node/wp-keyframe-gate.test.ts tests/unit/node/wp-ios-capture.test.ts tests/unit/node/wp-c-keyframes.test.ts
npm run test:status-line
node --test --test-concurrency=1 tests/unit/server/keyframe_routes.test.ts
npm run spec:install && npm run spec:world   # server/main.ts changed
(cd mobile/android && ./gradlew testDebugUnitTest)
```

## Acceptance Criteria

- [ ] Given a person sweeping the phone quickly across a room with 8th Wall, when keyframes stream, then the status line
  asks them to hold still, and the session's `keyframeGate.blurHeld` is above 0.
- [ ] Given 0003's paired walks, then the held-out scores with the gate and without it are recorded here, before
  anyone turns on the hard skip.

## Risks / potential issues

- **Risk:** the assumed 1/60 s overstates blur in a bright room, so web keyframes wait too often. — **Mitigation:** the
  Open question's rule, and `motionBlurBasis` on every frame, so the effect can be measured.
- **Risk:** the 33 ms pose sampler costs battery. — **Mitigation:** it only reads the current pose, while a session is
  active, and the device rows check the frame rate.
- **Risk:** a held frame delays the next keyframe. — **Mitigation:** the existing 4 tries or 1.5 s limit, so a move
  still sends a frame.

## Subtasks

1. [ ] `motion-blur.ts` and its tests.
2. [ ] The pose sampler and the 600 ms dwell in the streamer.
3. [ ] Stamping and gating estimated frames, the counts, and the A/B switch.
4. [ ] Android's measured exposure, and `RawFrame.exposure`.
5. [ ] The hint, and the finalize field on the server.
6. [ ] Docs, device rows and the atlas.
