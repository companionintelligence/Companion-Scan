# Vendored code

`Sources/Trainer`, `Sources/Capture` and `LICENSE` are copied from
[Splatelier](https://github.com/shuta-ochiai/Splatelier) (Apache License 2.0), commit
`93e26aa` (version 0.6.0, "Merge pull request #78").

Not vendored: the app (`App/`), `SplatViewerKit` and its `StepMesh` Rust library, the CLI,
`Vendor/MetalSplatter`, the Slang sources (`slang/`; the generated Metal kernels in
`Sources/Trainer/Resources/Slang` are included), the tests and scripts.

## Dependencies

`Package.swift` pins the versions upstream resolved at that commit:

| Package | Version |
| --- | --- |
| [mlx-swift](https://github.com/ml-explore/mlx-swift) | 0.33.0 |
| [spz-swift](https://github.com/scier/spz-swift) | 2.1.0 |
| [swift-numerics](https://github.com/apple/swift-numerics) (through mlx-swift) | 1.1.1, in `Package.resolved` |

## Changes to the vendored files

Every changed line is marked `Companion Scan`. The changes let the app pause a solve while it is not
on screen (iOS does not allow GPU work then, and MLX ends the process when a command buffer fails)
and cancel one, which upstream cannot, let the Mac's solve of a server session match frames the
way bundle adjustment does, let a capture that cannot be trained fail with a reason, which the
app shows and keeps the frames for, where upstream ends the process, and end a capture where ARKit
is interrupted, where upstream mixes what comes afterwards into it.

| File | Change |
| --- | --- |
| `Sources/Trainer/SolveGate.swift` | Added: the process-wide pause and cancel state. |
| `Sources/Trainer/Training/ThermalThrottle.swift` | A cancelled solve stops waiting for the device to cool. |
| `Sources/Trainer/Training/TrainingLoop.swift` | `try SolveGate.checkpoint()` once per training and continued-training iteration; `waitWhilePaused()` per view of the thumbnail search. |
| `Sources/Trainer/Geometry/CostVolumeMVS.swift` | `waitWhilePaused()` per reference view and before the fusion. |
| `Sources/Trainer/Geometry/BundleAdjustment.swift` | `waitWhilePaused()` per iteration; a cancelled solve stops refining. |
| `Sources/Trainer/GaussianModel.swift`, `Sources/Trainer/Resources/Slang/knn_grid.metal` | The grid neighbour search runs in chunks of 40,000 queries, each its own command buffer: one dispatch over 600k points was stopped by macOS. The `.metal` file is edited by hand (two reserved `grid_dims` entries: first query, query count). |
| `Sources/Capture/CaptureBA.swift` | `waitWhilePaused()` per frame of the ORB extraction; `fundamentalMatrix` is public, for `ImageFeatureTracks`. |
| `Sources/Capture/CaptureTrainingError.swift` | Added: why a capture cannot be trained. |
| `Sources/Capture/CaptureStretch.swift` | Added: which of ARKit's frames and anchor changes still belong to a capture. |
| `Sources/Capture/ARKitCaptureSession.swift` | `CaptureStretch` in place of the `capturing` flag. From an interruption or a failed session on, no frame is taken and no anchor is moved or removed, and the frames taken before are kept. `CaptureDiagnostics.interrupted` tells the app of an interruption. |
| `Sources/Capture/CaptureTraining+Intake.swift`, `CaptureGeometry.swift`, `CaptureTraining+Seed.swift`, `CaptureTraining.swift` | Four preconditions that ended the process (a capture with no frames, every frame dropped as a pose outlier, every frame dropped by the quality filter, no seed clouds) throw a `CaptureTrainingError` instead. So `prepareGeometry`, `filterFrames`, `captureLiDAROrSyntheticSeed` and `concatenateSeedClouds` throw, and `train` passes the error on. |

## Wide-angle loop closure (FlexGlue)

`FlexGlueMatcher.swift` and `CaptureBA+FlexGlueLoop.swift` are vendored unchanged. Their
correspondence head is ported from [FlexGlue](https://github.com/cvg/FlexGlue) (MIT, see
`Licenses/FlexGlue.txt`). The models they would run are **not** in this repository and must not be
added: FlexGlue's descriptor is a DINOv3 backbone under the DINOv3 License. Companion Scan never
passes `wideLoopModels`, so the feature is off.

## Updating

Copy `Sources/Trainer` and `Sources/Capture` again from the new upstream commit, re-apply the changes
above, compare the resolved dependency versions, copy changed license texts into `Licenses/`, and
run the tests below. `git log` on this folder shows the unchanged import and the changes as separate
commits.

## The Mac's solver

`Sources/SplatSolveCLI` builds `scan-splat-solve`, the command the macOS desktop app bundles
(`scripts/native/build-splat-solver.mjs`; desktop/README.md). It takes a capture session's folder as
the Scan server stores it and runs `SplatSolver`, the flow the iPhone runs. Two things are specific
to server sessions, which have none of ARKit's feature points: `SessionFolder` reads the folder with
the server's rules for pose and lens, and `ImageFeatureTracks` tracks points through the images for
bundle adjustment, in place of ARKit's. The command also ends at the first MLX error with that
error's message (`SplatSolver.onMLXError`): MLX reports a failed GPU command and carries on, and
the trainer then reads an array that was never computed, which crashes. The iPhone app sets the same
hook with `SplatSolver.terminatingOnMLXError`, which first writes the message beside the recovery
copy (`PendingCapture.markFailed`), so the next launch can say why the solve ended.

## Building and testing

On an Apple silicon Mac with Xcode and its Metal toolchain, from this folder:

```bash
swift build                                       # compiles for macOS; MLX's kernels need xcodebuild to run
xcodebuild test -scheme SplatKit-Package -destination 'platform=macOS' -derivedDataPath <dir>
TEST_RUNNER_SPLATKIT_E2E=1 xcodebuild test -scheme SplatKit-Package -destination 'platform=macOS' \
  -derivedDataPath <dir> -only-testing:SplatSolveTests/SplatSolveEndToEndTests   # trains a synthetic capture

# The synthetic capture as a server session, and the command on it:
TEST_RUNNER_SPLATKIT_SESSION_DIR=<session> xcodebuild test -scheme SplatKit-Package -destination 'platform=macOS' \
  -derivedDataPath <dir> -only-testing:SplatSolveTests/SessionFolderTests/testExportASyntheticSession
xcodebuild -scheme scan-splat-solve -configuration Release -destination 'platform=macOS,arch=arm64' -derivedDataPath <dir> \
  CLANG_COVERAGE_MAPPING=NO CLANG_ENABLE_CODE_COVERAGE=NO build
<dir>/Build/Products/Release/scan-splat-solve --session <session> --out <empty folder> --holdout 8
```

The two coverage settings matter: the scheme Xcode makes gathers coverage, and an instrumented
command writes a `default.profraw`, with local build paths in it, into the folder it runs in.

No CI job runs these tests. The mobile-build workflow builds the package for the iOS Simulator, as
part of the app; the desktop-build workflow builds the solver for the Mac app.
