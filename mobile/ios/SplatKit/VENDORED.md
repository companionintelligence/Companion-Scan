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
and cancel one, which upstream cannot.

| File | Change |
| --- | --- |
| `Sources/Trainer/SolveGate.swift` | Added: the process-wide pause and cancel state. |
| `Sources/Trainer/Training/ThermalThrottle.swift` | A cancelled solve stops waiting for the device to cool. |
| `Sources/Trainer/Training/TrainingLoop.swift` | `try SolveGate.checkpoint()` once per training and continued-training iteration; `waitWhilePaused()` per view of the thumbnail search. |
| `Sources/Trainer/Geometry/CostVolumeMVS.swift` | `waitWhilePaused()` per reference view and before the fusion. |
| `Sources/Trainer/Geometry/BundleAdjustment.swift` | `waitWhilePaused()` per iteration; a cancelled solve stops refining. |
| `Sources/Capture/CaptureBA.swift` | `waitWhilePaused()` per frame of the ORB extraction. |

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

## Building and testing

On an Apple silicon Mac with Xcode and its Metal toolchain, from this folder:

```bash
swift build                                       # compiles for macOS; MLX's kernels need xcodebuild to run
xcodebuild test -scheme SplatKit-Package -destination 'platform=macOS' -derivedDataPath <dir>
TEST_RUNNER_SPLATKIT_E2E=1 xcodebuild test -scheme SplatKit-Package -destination 'platform=macOS' \
  -derivedDataPath <dir> -only-testing:SplatSolveTests/SplatSolveEndToEndTests   # trains a synthetic capture
```

No CI job runs these: the macOS runners have no Metal GPU. The app's Xcode project builds the package
for iOS (the mobile-build workflow).
