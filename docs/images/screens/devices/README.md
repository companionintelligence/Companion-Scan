# Scan on phones, tablets and desktop

[Mobile setup](../../../../mobile/README.md) · [Desktop setup](../../../../desktop/README.md) · [Walk through Scan](../../../ui-flow/README.md) · [Camera and editor](../current/README.md)

These are captures of Scan 0.2.9 at `ab6c374` with the [menu spacing and empty title fixes from `138beec`](../../../../tests/mock-device-ui.spec.ts) applied for the affected views. Android and Linux ran the actual packaged web UI in their native shells. The iPhone and iPad views use Playwright WebKit with a simulated iOS bridge. Each capture used a fresh profile, the built-in example or a fictional place. Select a picture for the full resolution.

## Android

On a fresh install, connect a server or choose **Use Local mode**. For a first look without an account, choose **Try it without a server**. **Scan mode** in Settings shows where detection runs and which data leaves the device. [Mode checks](../../../testing/ANDROID_SCAN_MODES.md) · [First run](../../../../tests/mock-footprint-first-run.spec.ts) · [Settings checks](../../../../tests/unit/node/footprint_settings.test.ts)

| First launch | Local mode | Home |
| --- | --- | --- |
| [![Android sign-in, QR, address and local options](android-start.png)](android-start.png) | [![Scan without a server prompt](android-local.png)](android-local.png) | [![Empty Home with the local storage banner](android-home.png)](android-home.png) |
| **Settings** | **Scan mode** | **More ways to scan** |
| [![Local detection and server paused in Settings](android-settings.png)](android-settings.png) | [![Local, Hybrid and Server choices](android-modes.png)](android-modes.png) | [![Expanded capture choices above the Scan a room button](android-ways.png)](android-ways.png) |

### Try the built-in room

Select **Try a simulated room** and switch between **Scene**, **Depth** and **Mesh**. Watch the lamp and the nearby table stay in the same positions. This is the bundled Seaview suite example with estimated depth. No camera or sensor data was collected. [Simulation flow](../../../../tests/mock-footprint-simulation.spec.ts) · [View checks](../../../../tests/unit/node/simulator_views.test.ts)

| Scene | Depth | Mesh |
| --- | --- | --- |
| [![Simulated suite with labelled objects](android-simulate.png)](android-simulate.png) | [![Estimated depth of the same suite](android-depth.png)](android-depth.png) | [![Triangular mesh with the same object labels](android-mesh.png)](android-mesh.png) |

### Android tablet

On the wide display, compare the pinned scan action on Home with the same control on the phone. The capture choices spread into columns. [Tablet layout checks](../../../../tests/mock-tablet-dialogs.spec.ts) · [Orientation and package checks](../../../../mobile/tests/native-config.test.mjs)

| Home | More ways to scan | Settings |
| --- | --- | --- |
| [![Tablet Home in landscape](android-landscape.png)](android-landscape.png) | [![Capture choices in three columns](android-landscape-ways.png)](android-landscape-ways.png) | [![Tablet Settings with one centered column](android-landscape-settings.png)](android-landscape-settings.png) |

### Android variants

Each debug package was installed separately. The [default](../../../targets/android-arcore.md) and [8th Wall](../../../targets/android-8thwall.md) builds open with the same phone controls. The [WebXR](../../../targets/android-webxr.md) package leads with headset instructions and offers **Enter code or scan QR**. These captures cover launch and navigation only. Validate tracking and headset input separately on supported hardware. [Runtime tests](../../../../tests/unit/node/native_ar_runtime_select.test.ts) · [Pairing tests](../../../../tests/mock-device-ui.spec.ts)

| Default | 8th Wall | WebXR |
| --- | --- | --- |
| [![Default Android welcome](android-start.png)](android-start.png) | [![Scan 8W welcome on the Android emulator](android-8thwall.png)](android-8thwall.png) | [![Scan WebXR headset prompt on the same emulator](android-webxr.png)](android-webxr.png) |

## iPhone and iPad layouts

Choose **Type the address**. The same form opens against the bottom edge on a phone and in the center of a tablet. On the 1024 × 1366 viewport the card measured 480 × 257 CSS pixels, centered at (512, 683). [Tablet dialog tests](../../../../tests/mock-tablet-dialogs.spec.ts) · [Server entry tests](../../../../tests/mock-device-ui.spec.ts)

| Phone welcome | Phone sheet | Tablet card |
| --- | --- | --- |
| [![iPhone-width sign-in choices](iphone-connect.png)](iphone-connect.png) | [![Manual address entry on a phone](iphone-address.png)](iphone-address.png) | [![The same address form presented as a centered tablet card](ipad-address.png)](ipad-address.png) |

The synthetic server returns four rooms in Cedar House. Check the photo choice before leaving **Your first room**. Choose **Other ways to scan**, then dismiss the menu and select **Details**. Compare the room count after rotation. [Home and plan tests](../../../../tests/mock-footprint-home.spec.ts) · [First room tests](../../../../tests/mock-footprint-first-run.spec.ts)

| Photo choice | Rooms and plan |
| --- | --- |
| [![First-room instructions and optional photos for 3D](ipad-consent.png)](ipad-consent.png) | [![Four-room example and capture options on the tablet](ipad-home.png)](ipad-home.png) |
| **Details after rotation** | **More ways to scan** |
| [![Landscape place details and room count](ipad-landscape.png)](ipad-landscape.png) | [![Landscape capture options above the pinned actions](ipad-ways.png)](ipad-ways.png) |

## Linux editor

The [desktop shell](../../../../desktop/README.md) opens on the server prompt. Close it for **Open a room file** or return through **Account**. **Help** lists movement and keyboard shortcuts. [Desktop configuration tests](../../../../desktop/tests/native-config.test.mjs) · [Editor opening tests](../../../../tests/mock-editor-opening.spec.ts)

| Set a server | Work from a file |
| --- | --- |
| [![First launch of the Tauri editor with the server prompt](linux-editor.png)](linux-editor.png) | [![Editor showing Open a room file after closing the prompt](linux-local.png)](linux-local.png) |
| **Help** | **Account** |
| [![Editor shortcut reference](linux-help.png)](linux-help.png) | [![Account menu with no server configured](linux-account.png)](linux-account.png) |

## Reproduce the captures

Use a clean checkout with the root, mobile and desktop dependencies installed through `npm ci` in each directory. Keep personal accounts, photos and persisted application data out of the capture profile.

| Surface | How to replay | Scope |
| --- | --- | --- |
| Android 16, API 36 | Follow the [Android debug build](../../../targets/android-arcore.md#build) for each variant. Install on a fresh emulator in airplane mode. Take screenshots with `adb -s "$SERIAL" exec-out screencap -p > screen.png`. | Build 43, JDK 21, installed Build Tools 36.0.0. The phone ran at 1080 × 2400, 420 dpi. For the tablet, set 1600 × 2560 at 320 dpi, rotate to landscape and relaunch. |
| WebKit | Build the mobile bundle with `npm run build:web --prefix mobile`. Use a fresh touch context, mock the [iOS bridge](../../../../tests/mock-native-ar.spec.ts) and intercept server calls using the [Home fixture](../../../../tests/mock-footprint-home.spec.ts). | Phone 393 × 852. Tablet 1024 × 1366, then 1366 × 1024. Images are in CSS pixels. Verify Safari, WKWebView, the software keyboard, ARKit and LiDAR on [Apple hardware](../../../targets/ios.md#test). |
| Linux | Build icons in `desktop/`, run `node scripts/native/build-web.mjs desktop` from the root and run `cargo build --locked --features tauri/custom-protocol` in `desktop/src-tauri`. Launch the debug binary with empty XDG directories and no server. | Tauri with WebKitGTK on a 1440 × 960 virtual display. This local build used Rust 1.99.1. Windows, macOS and release installers need separate runs. |

Run both shell configuration suites with `npm run test:native --prefix mobile` and `npm run test:native --prefix desktop`. Use the [device load checklist](../../../release/device-load.md) for saving, recovery and physical-device checks before release.

For the layout regressions, run the following with the dev server on HTTPS localhost. Set `VITE_URL` to its actual URL if the port differs.

```bash
VITE_URL=https://localhost:5173 npx playwright test --project=chromium-mock \
  tests/mock-device-ui.spec.ts tests/mock-editor-no-server.spec.ts \
  tests/mock-editor-shell-back.spec.ts tests/mock-editor-phone-search.spec.ts \
  tests/mock-tablet-dialogs.spec.ts tests/mock-footprint-home.spec.ts
```

After the automated checks, open **More ways to scan** on the Android emulator. Look for a single Photos entry and a clear gap between the menu and the **Scan a room** button. Repeat on a short screen and scroll to **Start or join a room**. In the installed editor, check that **No Place open** fits between **Scan** and **Hide panel** at 1100 and 1440 pixels. The [device regression tests](../../../../tests/mock-device-ui.spec.ts) check menu geometry, scrolling and title width. The emulator screenshot also checks for duplicate text rendered beneath the controls.
