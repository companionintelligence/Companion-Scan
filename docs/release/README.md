# Companion Scan release guide

## 0.2.11 build 45

**Candidate under test.** The build number identifies the phone and headset packages. The Editor uses 0.2.11. The [server health endpoint](../../tests/unit/server/health_version.test.ts) reports 0.2.11. Build the browser and tools from the same reviewed commit. Keep the last submission intact until its review outcome and the new candidate are checked separately.

[Store drafts](store-copy.md) · [Target capabilities](../targets/README.md) · [Hardware checklist](device-load.md) · [Location review](location-behavior.md) · [Diagnostics](optional-error-reports.md) · [Campaign](marketing.md)

What's new is in [the 0.2.11 notes](notes/0.2.11.md). Its store texts also cover [0.2.10](notes/0.2.10.md), because that version never reached a store. The list below came with 0.2.9 and is still worth checking.

### Where 0.2.10 went

0.2.10 build 44 was released on 1 January 2027 as a [GitHub pre-release](https://github.com/companionintelligence/Companion-Scan/releases/tag/v0.2.10) with the desktop installers and an Android APK, and as a server image. Its APK has a throwaway key. Nothing was uploaded to Google Play or TestFlight: the run called the signing workflows without their secrets, so both stopped before signing. [release.yml](../../.github/workflows/release.yml) now passes them on, and [a test](../../tests/unit/node/release_run.test.ts) holds it to that. Anyone who installed the 0.2.10 APK must uninstall it before installing one signed with the release key. That removes the scans it keeps on the phone, so send them to a server first.

### What changed for someone scanning in 0.2.9

- **Choose an AI model.** Sign in to a server that offers a choice. Open Ask Companion in a live walk or an editable saved Place. Check that signing out in another tab clears the conversation. A shared edit link alone uses the server default. [Conversation checks](../../tests/mock-scene-companion.spec.ts) · [Immersive browser checks](../../tests/mock-webxr-conversation.spec.ts)
- **Use the Quest wrist menu.** Switch hands, pin the menu, then release it. Select a model and check that a previous answer does not carry into the new conversation. [Panel checks](../../meta/app/src/test/java/com/companionintelligence/scan/quest/ControlPanelScreensTest.kt)

- **Shared devices.** An offline import can resume when the connection returns under the same login. If you need to sign in again, choose your photos or video again. For a recording made in Scan, choose whether to keep it or discard it before signing in. A previous login’s room changes cannot retry under the next account. [Import tests](../../tests/mock-footprint-upload.spec.ts) · [Sign-in flow](../../tests/mock-footprint-first-run.spec.ts) · [Room changes](../../tests/unit/node/place_write.test.ts) · [Editor retries](../../tests/unit/node/setting_saves.test.ts)
- **Browser startup.** The built scanner caches its launch scripts for offline use. Check both first and repeat launches under the installed app URL. [Offline launch test](../../scripts/release/check-cold-pwa.cjs)
- **Desktop.** A local browser gives phone users instructions for finding their Scan server. The Mac app explains why it requests local network access. [Browser tests](../../tests/unit/node/wp-14-scanner-ui-boot.test.ts) · [Mac packaging tests](../../desktop/tests/native-config.test.mjs)

- **iPhone, Android and Scan Web.** Guide rescan keeps one wall spot marked while you take another view. A photo pointing elsewhere leaves it open. Two angles without matching depth still leave depth uncertain. If the view stays blocked, choose another angle or Skip. [Camera and XR controls](../../tests/mock-rescan-patches.spec.ts) · [Depth and occlusion checks](../../tests/unit/node/rescan_patches.test.ts)
- **Ask Companion.** Ask “Did we get the marked spot?” A compatible server can distinguish acknowledged photos, two angles, depth support and changed tracking. For a saved walk, check the retained photos and alignment before combining visits. [Ask tests](../../tests/unit/server/scene_agent_routes.test.ts) · [Scoped library access](../operations/SCAN_LIBRARY.md)
- **Quest private testing.** Confirm a sweep advances only on the matching photo receipt. Keep the headset release on hold for the 18+ requirement. [Receipt tests](../../meta/app/src/test/java/com/companionintelligence/scan/quest/upload/KeyframeUploaderTest.kt)
- **PICO review.** Use the practice room to compare Scene, Depth and Mesh. Verify the browser handoff on PICO 4 Ultra before promoting this route. [PICO preview](../../tests/mock-pico-webxr.spec.ts) · [Practice room](../../tests/mock-footprint-simulation.spec.ts)

The [continuous room walkthroughs](../pipelines/continuous-walk.md) and [pose and depth comparisons](../pipelines/pose-depth-replay.md) are development tools. Keep synthetic results and experimental model names out of store accuracy claims.

A walk can use a location fix to place a room on the map. When enabled, the first pose starts a one-minute window for position fixes. Starting a review or leaving the app stops the feed. Returning to the same walk does not grant another minute. Verify both an allowed and a denied walk. Check that a room still saves without a location. [Lifecycle tests](../../tests/unit/node/wp-walk-location.test.ts) · [Seed selection](../../src/world/georef.ts)

For an upgrade, pair once on the prior build, save a room, install in place and reopen the same Place. Keep its tags, floor marks, upload status, account and optional reporting preference. Also test a clean install with reporting off. Revoke microphone, location and camera separately. Confirm the scanner explains how to recover. [Account](../../tests/mock-pair-entry.spec.ts) · [Diagnostics](../../tests/unit/node/scan-diagnostics.test.ts) · [Control checks](../testing/SCAN_CONTROLS.md)

### Rehearse before signing

The full fixture run requires macOS with Xcode, Bash and jq for the Apple packaging tests. The inventory check and browser tests also run on Linux. Use the Node version in [.node-version](../../.node-version) and a clean checkout. Write a fresh receipt outside the checkout for each run.

```sh
npm ci
npm ci --prefix mobile --include=dev --ignore-scripts
npm ci --prefix spec --include=dev --ignore-scripts
node scripts/native/check-versions.mjs --tag v0.2.11
node scripts/release/rehearse.mjs --check
node scripts/release/store-copy.mjs --export ../scan-35-listing-drafts
node scripts/release/rehearse.mjs --run ../scan-35-fixtures.json
npx playwright install chromium webkit
npm run test:companion:sim
npm run test:webxr:sim
npm run build
node scripts/release/check-web.mjs dist
node scripts/release/check-pwa.mjs dist
```

The [fixture inventory](../../tests/unit/node/release_rehearsal.test.ts) includes the pinned spec tool versions, Capacitor bridge lifecycle and mobile notices. The [native provider tests](../../tests/unit/node/native_provider.test.ts) check that both shells register ScanAR and keep the alternate ArSession plugin off the bridge.

The [manual workflow](../../.github/workflows/release-rehearsal.yml) uses Node 24 for the browser download. It runs the browser jobs separately, uses local test accounts and saves only an aggregate fixture receipt. A missing group, skipped case, timeout, malformed summary or failed test blocks the fixture run. A dirty checkout is recorded. Reproduce on a clean commit before handing off. The browser jobs report separately in Actions. Quest SDK notice checks run after the Gradle build has resolved the actual AARs in [Quest release](../../.github/workflows/quest-release.yml). A receipt covers just the [listed fixtures](../../scripts/release/rehearse.mjs).

The [offline browser check](../../scripts/release/check-pwa.mjs) installs the built service worker in a clean Chromium profile, warms the scanner, stops the server and reloads offline. It covers shell availability only. Separately test queued image uploads, account expiry and conflict recovery before promising offline saves.

Run the [full simulation](../SIMULATION.md), the [load sweep](device-load.md) and [server CI](../../.github/workflows/server-ci.yml) too. For any model claims, retain input identifiers, model and worker versions, false positives, misses and a held-out view. A mock answer or a generated room demonstrates the interface only.

### Release in one run

[release.yml](../../.github/workflows/release.yml) ships a release from main in one run. It runs the tests, then publishes the server image, makes the GitHub Release with the desktop installers and the Android APK, sends the Android app to Google Play internal testing and the iOS build to TestFlight. It leaves the Quest app out while that is on hold. Write the [release notes](notes/README.md) for the version and commit them first: the run stops within a minute without them, before anything builds.

Check the plan and the notes, rehearse, then release:

```sh
node scripts/release/release-plan.mjs --tag v0.2.11
gh workflow run release.yml -R companionintelligence/Companion-Scan --ref main -f tag=v0.2.11
gh workflow run release.yml -R companionintelligence/Companion-Scan --ref main -f tag=v0.2.11 -f dry_run=false
```

A dispatch without `-f dry_run=false` is a dry run, as in Companion Memory's release: every build and test runs. Nothing is signed, uploaded, tagged or published. A release takes the last line. `android` and `ios` take `auto` (the default), `always` or `skip`. With `auto` an app ships only when something it contains changed since its `android-v` or `ios-v` tag, which the run sets on the commit each upload was built from. `-f image=false` leaves the server image out.

The run neither builds nor attaches the Quest app unless you add `-f quest=true`. Add it to a dry run to check the build. Add it to a release only once the 18+ hold is lifted: anyone can download what a GitHub Release holds.

The run makes the tag on the commit it builds, so the tag must not exist yet. The signing environments have no required reviewer, so the run signs and uploads without anyone approving it. The Android upload needs `PLAY_SERVICE_ACCOUNT_JSON` in the `android-signing` environment. Without it a release stops there. While the release runs, merge nothing into main that changes `.github/workflows`: the workflow token can't make a tag on a commit whose workflow files differ from main's.

The last job prints a table from [release-check.mjs](../../scripts/release/release-check.mjs) and the image reference for the CI-Marketplace pin PR. Run the check again whenever you like. The Play rows need a service-account key:

```sh
PLAY_KEY_FILE=~/path/to/play-key.json node scripts/release/release-check.mjs --version 0.2.11
```

Still by hand afterwards: the CI-Marketplace pin PR and its deploys, Google Play production, App Store review, the Meta Horizon Store upload and [the public site](../operations/DEPLOY.md#the-public-site-scancicomputer). The workflows in the table below still run on their own.

### Route each build

| Audience | Build and delivery | Evidence required before promotion |
| --- | --- | --- |
| iPhone | [iOS release](../../.github/workflows/ios-release.yml) → signed archive → TestFlight → App Store | Verify version, entitlement, clean launch, location denial, background, recovery and privacy answers. Build upload and review submission are separate. |
| iPad | The iPhone row's archive: one universal app | Upload iPad screenshots (13-inch). Test a walk upright and on its side, and with the app in a window. |
| Apple Vision | Check [Apple family and runtime support](../targets/ios.md) | Not a target. Keep visionOS out of the campaign. |
| Android phone | [Android release](../../.github/workflows/android-release.yml) → signed phone AAB → Play internal → production | Test ARCore, 16 KB alignment, release certificate, saved-room upgrade, permission disclosures and Play delivery. Check the production regions and 13+ audience. |
| PICO 4 Ultra | Same workflow, signed **headset APK** → PICO Global | Check the .webxr package and open a practice room. On hardware enter and leave immersive preview and verify floor plan navigation. Keep camera capture claims out of the listing. |
| Quest | [Native Quest](../../.github/workflows/quest-release.yml) → private QA | **Store hold for 18+**. Resolve the audience setting first. Check sharing, rating, private review access, device screenshots and binary. Test wrist controls, pinch, controller, floor marks and room receipt on a headset. |
| XREAL Aura | [Home Space panel](../../android-xr/scanner/README.md) → private QA | Check the `.aura` package and build number before updating the panel. Test connecting, saving offline, reconnecting and reviewing a walk under the same account. Keep the diagnostic probe internal. |
| Android XR and XREAL browsers | [.webxr and browser](../targets/xreal-aura.md) → compatibility lab | Check input, camera permission, depth availability and fallback. A working preview does not establish camera capture. |
| 8th Wall | [Separate Android test variant](../targets/android-8thwall.md) and [web runtime](../targets/web-8thwall.md) | Check engine notices and runtime selection. Keep the .eighthwall build away from the Play track. |
| macOS | [Editor](../../desktop/README.md) → universal DMG | Verify both slices, Developer ID, notarization and clean-machine launch. Local solver requires Apple silicon. |
| Windows | [Desktop build](../../.github/workflows/desktop-build.yml) → x64 setup and MSI | Check signatures, WebView launch, update and uninstall. Microsoft Store requires its own approved listing and packaging test. |
| Linux | [Native release](../../.github/workflows/native-release.yml) → amd64 deb and rpm | Install on both distribution families, test WebKit, server selection and reopening a room. Publish checksums alongside eligible downloads. |
| Browser and self-hosted server | [WebXR](../targets/web-webxr.md) and [Docker](../../.github/workflows/docker-publish.yml) → staging → release | Exercise TLS, phone pairing, old-client compatibility, offline reload, access isolation, save, worker retry and editor readback. Choose rehearse_arm64 with publish off to test both container architectures without a registry push. |
| Unity and Scan Mapper | [Separate headset projects](../../README.md#headsets) | Each has independent versioning, QA and signing. No binary from these jobs covers either project. |

### Handoff and rollback

1. Freeze one reviewed commit. Record its SHA, workflow run IDs and candidate version. Run release workflows with signing, upload and publication off first. Choose skip for Android signing when a fully unsigned native rehearsal is needed.
2. Bind every signed artifact to the commit, target, build, SHA-256, signer, operator and device result. Recheck the installed binary against the recorded package. Keep credentials, QR codes, personal rooms, raw logs and private reviewer notes out of artifacts.
3. Verify the [privacy notice](https://ci.computer/privacy/companion-scan) against the packaged permissions, reporting default and actual server configuration. Review each console independently. Retain an approval or hold per channel. Make a compatible server available before clients depend on it.
4. After approval, verify download from the public link on a clean account and run a short save and reopen. Only then enable the matching campaign CTA. Track submitted, approved, downloadable and verified as separate states.
5. Pause expansion and posts for a failed save, lost permissions, cross-account exposure or repeated startup failure. Preserve the affected walk. Restore the previous compatible server image and web assets after checking migration compatibility. Halt staged rollout where available. For installed clients prepare a corrected higher build, retain user data and repeat the failed route.
