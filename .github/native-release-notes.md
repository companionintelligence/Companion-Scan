Companion Scan {{VERSION}} for desktop and Android. **GitHub pre-release.** These downloads follow the [desktop and Android test route](https://github.com/companionintelligence/Companion-Scan/blob/main/docs/release/README.md). Check availability in each store separately.

## Before you install

- **The apps need a compatible Scan server.** Connect to a self-hosted Scan server. Enter its HTTPS address when you open the app. See [Companion Hub: how Scan finds its services](https://github.com/companionintelligence/Companion-Scan/blob/main/docs/operations/COMPANION_HUB.md). Check the destination before saving a room.
- **The desktop app is the editor and viewer only.** It is **Companion Scan Editor**: it opens the Place Scan Editor and cannot capture. Scan with a phone, then review, edit and export on the desktop.
- **AR capture in the Android app has been tried on one phone, a Galaxy Z Fold7.** Scanning rooms, lining them up and saving them to a server worked there in December 2026, on the phone's own ARCore session. No other phone has been tried. The 8th Wall engine, which takes over in the app when that session can't start, hasn't been tried in it on any phone. Expect problems there.

## Downloads

| File | For |
| --- | --- |
| `{{WINDOWS_SETUP}}` | Windows 10 and 11 (installer) |
| `{{WINDOWS_MSI}}` | Windows (MSI package) |
| `{{MACOS_DMG}}` | macOS 12 or later, Apple silicon and Intel |
| `{{LINUX_DEB}}` | Debian, Ubuntu and their derivatives |
| `{{LINUX_RPM}}` | Fedora, RHEL and their derivatives |
| `{{ANDROID_APK}}` | Android 7.0 or later |
| `SHA256SUMS.txt` | The SHA-256 of every file here |
| `LICENSE`, `THIRD-PARTY-NOTICES.txt` | Companion Scan's licence, and the licences of everything the apps include |

## Installing

**Windows.** The installers are not code-signed, so SmartScreen may say "Windows protected your PC". Choose **More info**, then **Run anyway**. The desktop app was called Companion Scan and then Scan Editor: the setup `.exe` installs Companion Scan Editor beside an earlier one, which you can then uninstall.

**macOS.** The app is ad-hoc signed and not notarized, so macOS will not open it with a double-click the first time. Drag it to Applications, then right-click (or Control-click) it, choose **Open**, and choose **Open** again. If macOS still refuses, open **System Settings > Privacy & Security** and choose **Open Anyway** next to the message about Companion Scan Editor. An earlier Companion Scan.app or Scan Editor.app stays in Applications until you delete it.

**Linux.** Install the package with your package manager, which also installs WebKitGTK 4.1: `sudo apt install ./{{LINUX_DEB}}` or `sudo dnf install ./{{LINUX_RPM}}`.

**Android.** Download the APK on the phone and open it. Android asks you to allow installs from the browser or file manager you used; allow it for that app. {{ANDROID_SIGNING}} Android installs an update only when it is signed with the same key as the app already installed. When a later build is signed with a different key, uninstall this one first, which also removes the scans it keeps on the phone. The app is left out of Android backup and phone-to-phone transfer, so its scans and sign-in stay on this phone only.

To check a download against `SHA256SUMS.txt`: `sha256sum -c SHA256SUMS.txt --ignore-missing` on Linux, `shasum -a 256 -c SHA256SUMS.txt --ignore-missing` on macOS, or `Get-FileHash <file>` in PowerShell on Windows.

## Licences

Companion Scan is licensed under the PolyForm Noncommercial License 1.0.0 (`LICENSE`). The Android app and the desktop app include the Niantic Spatial XR Engine (8th Wall), which is proprietary and licensed under the [XR Engine License Agreement](https://github.com/8thwall/engine/blob/main/LICENSE). The desktop app carries it in the scanner it serves to phones. The Android app also includes Google's ARCore SDK, which is proprietary and licensed under the [ARCore Additional Terms of Service](https://developers.google.com/ar/develop/terms), not under the licence of this app. `THIRD-PARTY-NOTICES.txt` lists every other component with its licence, and each app shows these under Legal notices.

Built from {{COMMIT}}.
