# Third-party dependencies

Every direct dependency declared in this repository's manifests — both
`dependencies` and `devDependencies` — grouped by licence, alphabetical within
each group. Transitive dependencies are not listed; resolve them with your
package manager's own `licenses` command.

**32 direct dependencies** across 6 licence groups.

| Licence | Count |
| --- | ---: |
| MIT | 21 |
| Apache-2.0 | 5 |
| BSD-3-Clause | 3 |
| BSD-2-Clause | 1 |
| not declared in package metadata | 1 |
| first-party (internal) | 1 |

## MIT

1. [`@modelcontextprotocol/sdk`](https://modelcontextprotocol.io) `1.30.0` — runtime
2. [`@sparkjsdev/spark`](https://sparkjs.dev/) `2.2.0` — runtime
3. [`@stoprocent/noble`](https://github.com/stoprocent/noble#readme) `2.8.0` — runtime
4. [`locar`](https://github.com/AR-js-org/locar.js) `0.2.12` — runtime (MIT by its LICENSE file; its package.json declares no licence)
5. [`onnxruntime-web`](https://github.com/Microsoft/onnxruntime#readme) `1.30.0` — runtime
6. [`three`](https://threejs.org/) `0.186.0` — runtime
7. [`ws`](https://github.com/websockets/ws) `8.21.3` — runtime
8. [`zod`](https://zod.dev) `3.25.76` — runtime
9. [`@gltf-transform/core`](https://gltf-transform.dev/) `4.5.0` — dev
10. [`@gltf-transform/extensions`](https://gltf-transform.dev/extensions.html) `4.5.0` — dev
11. [`@gltf-transform/functions`](https://gltf-transform.dev/functions.html) `4.5.0` — dev
12. [`@playcanvas/splat-transform`](https://playcanvas.com) `3.5.1` — dev
13. [`@types/leaflet`](https://github.com/DefinitelyTyped/DefinitelyTyped) `1.9.22` — dev
14. [`@types/three`](https://github.com/DefinitelyTyped/DefinitelyTyped) `0.186.0` — dev
15. [`@types/webxr`](https://github.com/DefinitelyTyped/DefinitelyTyped) `0.5.24` — dev
16. [`@vitejs/plugin-basic-ssl`](https://github.com/vitejs/vite-plugin-basic-ssl/#readme) `2.3.0` — dev
17. [`concurrently`](https://github.com/open-cli-tools/concurrently#readme) `10.0.5` — dev
18. [`iwer`](https://github.com/meta-quest/immersive-web-emulation-runtime#readme) `2.4.0` — dev
19. [`jimp`](https://github.com/jimp-dev/jimp#readme) `1.6.1` — dev
20. [`vite`](https://vite.dev) `8.3.0` — dev
21. [`fflate`](https://github.com/101arrowz/fflate) `0.8.3` — server runtime

## Apache-2.0

1. [`@huggingface/transformers`](https://github.com/huggingface/transformers.js#readme) `4.3.0` — runtime
2. [`@playwright/test`](https://playwright.dev) `1.66.1` — dev
3. [`draco3dgltf`](https://github.com/google/draco#readme) `1.5.7` — dev
4. [`playwright`](https://playwright.dev) `1.63.0` — dev
5. [`typescript`](https://www.typescriptlang.org/) `7.0.2` — dev

## BSD-3-Clause

1. [`@mapbox/vector-tile`](https://github.com/mapbox/vector-tile-js) `2.0.4` — runtime
2. [`pbf`](https://github.com/mapbox/pbf) `4.0.1` — runtime
3. [`protomaps-leaflet`](https://github.com/protomaps/protomaps-leaflet) `5.1.0` — runtime

## BSD-2-Clause

1. [`leaflet`](https://leafletjs.com/) `1.9.4` — runtime

## not declared in package metadata

1. [`qrcode-terminal`](https://github.com/gtanner/qrcode-terminal) `0.12.0` — dev

## first-party (internal)

1. [`@companionintelligence/video-kit`](https://github.com/companionintelligence/Companion-Scan) `^0.1.0` — dev

## Optional server tools

[Unsplat](https://github.com/bhqanhuit/unsplat/tree/dbffbe4878eed90f3f2655362b10a21e1abb923e)
is MIT licensed, copyright 2026 Bùi Huỳnh Quốc Anh. The [download](tests/unit/server/unsplat.test.ts)
includes its licence whenever it includes the upstream tools.

## Not in any manifest

<!-- Maintained by hand: the generator reads package manifests, and these are not in one. -->

These ship with the web app or the native apps, but no manifest above declares them.

| Component | Where it comes from | Licence |
| --- | --- | --- |
| Niantic Spatial XR Engine (8th Wall) | Vendored binary: `public/xr.js`, `xr-slam.js`, `xr-face.js` and `public/resources/` (@8thwall/engine-binary 1.0.0). In the web app, the Android and iOS apps, and the desktop app, which carries it for the scanner it serves to phones. | [XR Engine License Agreement](https://github.com/8thwall/engine/blob/main/LICENSE), proprietary and binary only. See [NOTICE.md](NOTICE.md). |
| Draco 3D decoder (Google) | `public/draco/`, copied from `three/examples/jsm/libs/draco/gltf` by `scripts/copy-draco.mjs` | Apache-2.0 |
| onnxruntime-web WebAssembly runtime (Microsoft) | `public/ort/`, copied from `onnxruntime-web` by `scripts/copy-ort-wasm.mjs` | MIT |
| QR Code generator library (Project Nayuki) | Vendored source: `src/third-party/qrcodegen/qrcodegen.ts` | MIT |
| Microsoft Rocketbox guide models and motion clips | Oscar, June and Iris in `public/guides/`. [Source and licence](public/guides/LICENSE.txt) and [build script](scripts/guide-actor.mjs). | MIT |
| Manrope typeface (The Manrope Project Authors) | Vendored font: `public/fonts/manrope-latin-var.woff2`, the file `@companionintelligence/fonts` 1.0.0 ships (its SHA-256 is pinned in `tests/unit/node/footprint_tokens.test.ts`), with its licence beside it as `public/fonts/LICENSE-Manrope.txt`. Every page sets its text in it; no page loads it from Google Fonts. | OFL-1.1 |
| JetBrains Mono typeface (The JetBrains Mono Project Authors) | Vendored font: `public/fonts/jetbrains-mono-latin-var.woff2` (its SHA-256 is pinned in `tests/unit/node/footprint_tokens.test.ts`), with its licence beside it as `public/fonts/LICENSE-JetBrains-Mono.txt`. Ask an AI draws an assistant's setup in it; no page loads it from Google Fonts. | OFL-1.1 |
| Lucide icons (Lucide Icons and Contributors), 1.52.0, and 1.23.0 for the icons of things on Home's map | Vendored geometry: the `LUCIDE` map in `src/ui/icons.ts`, which the redesigned screens draw. The licence text the notices carry is `scripts/native/licence-texts/lucide-LICENSE.txt`. | ISC, and MIT (Cole Bemis, Feather) for the icons Lucide derives from Feather |
| Tauri and its Rust crates (`rfd`, the save panel, in the macOS app only) | The desktop app, pinned in `desktop/src-tauri/Cargo.lock` | Mostly MIT or Apache-2.0; five crates are MPL-2.0. See [NOTICE.md](NOTICE.md). |
| Capacitor's Android runtime and AndroidX | The Android app: `mobile/package-lock.json` and the Gradle build in `mobile/android` | MIT (Capacitor), Apache-2.0 (AndroidX) |
| OpenStreetMap data (© OpenStreetMap contributors) | The street addresses scans are named with, from OpenStreetMap's geocoder or from OpenCage. Data, not code: nothing is vendored. Credited in the app by `src/geo/osm-credit.ts` | Open Database License (ODbL 1.0) |
| NOAA World Magnetic Model, WMM2025 (coefficients) | Vendored data: `src/world/wmm2025-coefficients.ts`, generated by `scripts/gen-wmm-coefficients.mjs` from a copy of the WMM2025 coefficient file read from a public mirror, not NOAA's own download (the module's header gives the file's SHA-256 and where it came from). Read by `src/world/declination.ts`, so it ships in any build that bundles that module, and a native app's `THIRD-PARTY-NOTICES.txt` then carries the notice. Valid 2025.0 to 2030.0: replace it with WMM2030 before 2030-01-01. | Public domain: NCEI states that the WMM source code is in the public domain and not licensed or under copyright. The coefficients are U.S. Government material and not subject to copyright protection (notice under 17 U.S.C. 403, from <https://www.ncei.noaa.gov/products/world-magnetic-model>). See [NOTICE.md](NOTICE.md). |
| Google ARCore SDK (`com.google.ar:core` 1.57.0) | The Android app only: a Google Maven dependency in `mobile/android/app/build.gradle`, with the version in `mobile/android/variables.gradle` | [ARCore Additional Terms of Service](https://developers.google.com/ar/develop/terms): Google's own terms, not a permissive licence. Google's user privacy requirements ask an app that uses ARCore to disclose that prominently in the app, for example with "This application runs on Google Play Services for AR (ARCore), which is provided by Google and governed by the [Google Privacy Policy](https://policies.google.com/privacy)." See [NOTICE.md](NOTICE.md). |
| XREAL Home Space preview | [Android XR release graph](android-xr/scanner/gradle.lockfile), including ARCore 1.56.0 | [Packaged notices and verification](android-xr/scanner/README.md#check-the-home-space-preview). ARCore Additional Terms of Service for the ARCore SDK and Apache 2.0 for the remaining reviewed runtime coordinates. |
| Meta Spatial SDK (`com.meta.spatial:meta-spatial-sdk` 0.15.0, with its `-isdk`, `-mruk`, `-physics` (transitive), `-splat`, `-toolkit` and `-vr` modules) | The Quest app only: Maven Central dependencies in `meta/app/build.gradle.kts`. `meta/app/gradle.lockfile` pins them, and every other library in the release APK, which its release build enforces. | [Meta Platform Technologies SDK License Agreement](https://developer.oculus.com/licenses/oculussdk/): proprietary, not a permissive licence. Its section 1.3 asks a redistribution to carry Meta's copyright notice and the License or Notice file the SDK includes. Each of its AARs carries `LICENSE`, the agreement, and `notices.html`, which lists the third-party code in its native libraries. The Quest app's notices (`scripts/native/third-party-notices.mjs --shell quest`) carry the copyright notice and the agreement, with `notices.html` beside them. See [NOTICE.md](NOTICE.md). |
| [NanoDet-Plus 416](https://github.com/opencv/opencv_zoo/tree/25f423d0e04c31a17254620e58febd7386da523b/models/object_detection_nanodet) | The native Quest app and the Android app bundle the unmodified OpenCV Zoo model `object_detection_nanodet_2022nov.onnx`, from `meta/app/src/main/assets/nanodet.onnx`: the Quest app for [photo tags](docs/targets/meta-quest.md#review-photo-tags), the Android app for [Local and Hybrid walks](docs/testing/ANDROID_SCAN_MODES.md). The notice generator verifies its SHA-256. | [Apache-2.0](meta/app/src/main/assets/NANODET-LICENSE.txt) |
| [LibreYOLO26](https://github.com/LibreYOLO/libreyolo26) (LibreYOLO, Copyright (c) 2026 Xuban Ceccon) | Optional, and not shipped: `npm run setup:libreyolo26` downloads the weights to the operator's server and exports them with the `libreyolo` package (MIT, `scripts/requirements-libreyolo26.txt`). The weights' LICENSE and NOTICE are kept beside the exported graph. `scripts/yolo_masks.py` takes its score rule and the per-size weights from the package's `postprocess/libreyolo26.py`. | Apache-2.0 for the code and weights. The training data includes Objects365, which its authors offer for academic use. |
| ONNX Runtime Android (`com.microsoft.onnxruntime:onnxruntime-android` 1.32.0) | The Quest app and the Android app run NanoDet-Plus with it: a Maven Central dependency in `meta/app/build.gradle.kts` and `mobile/android/app/build.gradle`. The Quest app keeps only its arm64 native library. | MIT, as its POM declares, with Apache-2.0 code of Microsoft's [1DS C++ SDK](https://github.com/microsoft/cpp_client_telemetry) in it: ONNX Runtime builds that SDK into its native library for its telemetry, and the SDK's Java HTTP client into its `ai.onnxruntime.telemetry` classes. Its `classes.jar` carries the SDK's licence as `META-INF/LICENSE-1DS`. The apps' notices point to onnxruntime's `ThirdPartyNotices.txt` for the other third-party code it contains. |
| LiteRT-LM Android (`com.google.ai.edge.litertlm:litertlm-android` 0.21.0, with LiteRT 2.5.0: `litert-api`, `litert-gpu` and `litert-ynnpack` of `com.google.ai.edge.litert`) | The Quest app and the Android app run the optional model below with it, on the device: a Google Maven dependency in `meta/app/build.gradle.kts` and `mobile/android/app/build.gradle` | Apache-2.0 ([LiteRT-LM](https://github.com/google-ai-edge/LiteRT-LM), [LiteRT](https://github.com/google-ai-edge/LiteRT)). Each library's `THIRD_PARTY_NOTICE.txt` is in `scripts/native/licence-texts/` and in the apps' notices. |
| [Gemma 4 E2B](https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm/tree/c6a1202a829ddd234650c1adaebfa7215c935c8b) (Google, converted by the LiteRT Community) | Not shipped. The Quest app and the Android app download `gemma-4-E2B-it.litertlm` from Hugging Face when the person asks for it, to [suggest names](docs/testing/ANDROID_SCAN_MODES.md#what-a-tag-means). `android-local/src/com/companionintelligence/local/LocalNames.java` pins the revision, the size and the SHA-256. | Apache-2.0, as the model's page declares |
| OkHttp in the Android app (`com.squareup.okhttp3:okhttp` 4.12.0, with Okio 3.6.0) | What the Android app sends in the background goes through it: a Maven Central dependency in `mobile/android/app/build.gradle` | Apache-2.0, with the data file under MPL-2.0 that the Quest app's OkHttp row below names |
| Splatelier's trainer and capture (commit `93e26aa`) | The iOS app and the macOS desktop app's splat solver: vendored source in `mobile/ios/SplatKit/Sources/Trainer` and `Sources/Capture`, with the changes listed in `mobile/ios/SplatKit/VENDORED.md`. It ports or follows parts of further projects, listed in `mobile/ios/SplatKit/NOTICE`. | Apache-2.0 |
| MLX Swift 0.33.0 (with MLX, MLX C, {fmt}, JSON for Modern C++, metal-cpp and PocketFFT), spz-swift 2.1.0 and Swift Numerics 1.1.1 | The iOS app and the macOS desktop app's splat solver: Swift packages the solve uses, pinned in `mobile/ios/SplatKit/Package.resolved` | MIT, Apache-2.0 (metal-cpp, Swift Numerics) and BSD-3-Clause (PocketFFT). Texts in `mobile/ios/SplatKit/Licenses/`. |
| OkHttp (`com.squareup.okhttp3:okhttp` 4.12.0, with Okio 3.6.0) | The Quest app, for its HTTPS calls (uploads, sign-in and splat downloads): a Maven Central dependency in `meta/app/build.gradle.kts`, which the Meta Spatial SDK also depends on. The Android app, for its background sends: a dependency in `mobile/android/app/build.gradle` | Apache-2.0, but for one data file: its `publicsuffixes.gz` is compiled from the [Public Suffix List](https://publicsuffix.org/), which is under the [Mozilla Public License 2.0](https://mozilla.org/MPL/2.0/), as the `NOTICE` beside it in the library says. |
| OpenXR headers (Khronos OpenXR-SDK, tag `release-1.1.65`) | The Quest app only: vendored source in `meta/app/src/main/cpp/third_party/openxr/` (`openxr.h`, `openxr_platform.h`, `openxr_platform_defines.h` and `openxr_loader_negotiation.h`, unmodified, with the repository's `LICENSE`), which the MX Ink stylus's OpenXR layer, `libci_mxink_layer.so`, is compiled against. The `README.md` there gives each file's blob SHA. The Quest app's notices list them (`QUEST_OPENXR_HEADERS`). | Apache-2.0 OR MIT, as each header states |
| openreality's object merge rule (Open Reality) | The size-relative rule for merging repeat sightings and the review flag, translated into `server/thing_match.ts` (`sameObjectBySize`, `reviewOf`) from `deduplicate_detections` and the functions around it in `core/vggt_slam/object_detector.py` at commit `86f545d`, lines 50 to 252 and 395 to 472 of https://github.com/reality-opened/openreality. The licence notice is in the header of `server/thing_match.ts`. | BSD-2-Clause, Copyright (c) 2026, Open Reality (reality-opened) |

---

_Generated by [`scripts/generate-attribution.mjs`](https://github.com/companionintelligence/CI-Engineering/blob/main/scripts/generate-attribution.mjs) for `Companion-Scan`. Regenerate rather than editing generated sections by hand._
