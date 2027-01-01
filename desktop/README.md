# Companion Scan desktop shell

[Prepare the Editor](../docs/release/README.md) · [Inspect a saved room](../docs/product/SCAN_A_ROOM.md) · [Test desktop server selection](../tests/unit/node/desktop_phone_server.test.ts)

[Scan a room](../docs/product/SCAN_A_ROOM.md#browser) shows the desktop **browser** controls. For the installed editor, start with a saved walk and [compare its floor plan](../docs/product/SCAN_A_ROOM.md#compare-walks). Run the [desktop keyboard checks](../tests/mock-footprint-desktop.spec.ts) in a browser and test the [phone server](../tests/unit/node/desktop_phone_server.test.ts) separately.

Tauri 2 wraps the bundled Scan web app for Windows, macOS and Linux. The app, **Companion
Scan Editor**, is the Place Scan Editor and viewer. It connects to the Scan server whose https address the
person sets in it (the editor asks for one when none is set); it does not run the Scan
server, and its own window cannot capture. It can serve the web scanner to a phone on the
same network ([Scan with a phone](#scan-with-a-phone-on-this-network)). On a Mac with Apple
silicon it can also train a splat of a captured scan itself
([Solve on this Mac](#solve-on-this-mac)).

```sh
npm ci                      # in the repo root, once
ALLOW_DEV_ORIGINS=1 npm run server   # in the repo root: a Scan server that admits the dev window
cd desktop
npm ci
npm run dev                 # the app on the Vite dev server, which proxies to that Scan server
npm run build               # this OS's installers, in src-tauri/target/release/bundle
```

`npm run dev` needs a Scan server running with `ALLOW_DEV_ORIGINS=1`. The dev window's origin is
`http://localhost:5199`, and a Scan server admits a localhost page only with that flag
(`server/origin.ts`). See the last bullet under "What the app is".

Building needs Rust 1.90 or later. rustup fetches the version `src-tauri/rust-toolchain.toml` names,
which is the one the workflows build with. A universal Mac build needs both Mac targets in that
version, not only in your default one. After the first ordinary build, run
`rustup target add aarch64-apple-darwin x86_64-apple-darwin` in `src-tauri`.

The app needs the platform's WebView: WebView2 on Windows (the installers carry it, which is most of
their size, and install it if it is missing), WKWebView on macOS 12 or later, and WebKitGTK 4.1 on
Linux (`libwebkit2gtk-4.1-dev` and the rest of Tauri's prerequisites to build).

## Open the installed editor

| First launch | No server configured |
| --- | --- |
| [![Scan server address prompt in the Linux app](../docs/images/screens/devices/linux-editor.png)](../docs/images/screens/devices/linux-editor.png) | [![Empty editor offering to set a server or open a room file](../docs/images/screens/devices/linux-local.png)](../docs/images/screens/devices/linux-local.png) |

Enter your Scan server address, or close the prompt and choose **Open a room file** to inspect an existing model. **Account** lets you return to server setup and **Help** lists keyboard shortcuts. See the [Linux editor gallery](../docs/images/screens/devices/README.md#linux-editor) for both menus and capture instructions. These screenshots show the Tauri app on Linux in a virtual display. Check the native file picker and sign-in return separately on Windows and macOS. [Shell checks](../tests/mock-device-ui.spec.ts) · [Editor opening](../tests/mock-editor-opening.spec.ts) · [Desktop configuration](tests/native-config.test.mjs)

## Review a saved space

[![Editor showing selected room evidence and Find desk in Place](../docs/images/screens/current/evidence.png)](../docs/images/screens/current/README.md)

This [browser fixture](../tests/mock-scene-companion.spec.ts) exercises the shared editor. Native window controls and local training need their own checks.

1. Open a Place and choose a room. Check its name under **Ask Companion**. Changing rooms starts a fresh conversation. To ask about the entire Place, go back to the Place, choose **Show → Scans → All scans** and check for **Whole Place**. [Opening a Place](../tests/mock-editor-opening.spec.ts) · [Selection checks](../tests/mock-scene-companion.spec.ts)
2. Send “Highlight desk” and choose the matching desk. With it selected, send “Rename this to Workbench”. Choose **Review rename**, check which observations will change and choose **Save rename**. To reverse the change, send “Undo rename” and select **Undo rename**. [Edit and undo tests](../tests/mock-companion-edit.spec.ts)
3. From the whole Place, choose **Show → Scans → The ones you tick**. Leave exactly two walks with different capture times checked. Open **Ask Companion**, choose **Compare these scans** and press **Send**. The answer compares counts of positioned labels from earlier to later. Check the floor marks and photos before concluding that an object moved. [Scan filters](../tests/mock-editor-tools.spec.ts) · [Comparison tests](../tests/unit/server/scene_agent_routes.test.ts) · [Paired walk review](../tests/mock-editor-paired-walks.spec.ts)

To rehearse a handoff, choose one saved walk and verify the positioned count first. A [facts client with access to that Place](../docs/operations/AGENT_MCP.md#rehearse-an-inventory-handoff) can ask for a count and a decision against a hypothetical target. The exercise runs through the Scan server’s MCP endpoint. It has no editor grading control. [Practice tests](../tests/unit/server/agent_mcp_server.test.ts)

Under **Advanced**, start with **Understand** to link Things, **Reconstruct** to request a model, or **Publish** to send the selected content. Review the destination first. Use **Send summary** when only counts are needed. Developer builds can expose unfinished queue entries with `VITE_ENABLE_PLACEHOLDER_JOBS=true`. [Processing checks](../tests/unit/node/honest_placeholders.test.ts) · [Summary scope](../tests/mock-editor-scan-pick.spec.ts)

## What the app is

The window opens `viewer.html`, the editor. There is no AR capture in the window, so it
never loads the 8th Wall engine, and the window's bundle leaves it out.

- `npm run build` runs `scripts/native/build-web.mjs desktop` first. That is the root
  Vite build with `VITE_DISABLE_PWA=1` (no service worker, no web manifest) into
  `desktop/dist`, without `xr.js`, `xr-slam.js`, `xr-face.js` and `resources/`, and
  without the model weights and test files no app ships, or the on-device inference
  runtime that runs only on those weights (`ort/` and the WebGPU worker; the app never
  offers on-device inference, `tests/unit/node/inference_router.test.ts`). It refuses a `.env` file that
  sets a `VITE_` variable, so no local setting is baked in, and it writes
  `THIRD-PARTY-NOTICES.txt` and `LICENSE.txt` into the bundle. The same command then builds
  the scanner the app serves to phones into `desktop/served-web`, with the 8th Wall engine,
  which the app carries as its `web/` resources (about 40 MB).
- Links stay inside the app only when they are its own pages. The start screen's editor
  card goes to `/viewer.html`, because `/editor` is a rewrite that only a Scan server
  and the public site make; in the app an unknown path falls back to the scanner. A
  link to anywhere else (a server's own pages, a licence) opens in the default browser
  (`external_links` in `src-tauri/src/main.rs`). The editor's "Scan a Place" opens the
  start screen, which offers uploads but no live capture. The WebXR scanner entry is
  removed in the app, which has no WebXR.
- One other site can show inside the window, in a frame: the public Pascal viewer at
  `https://editor.pascal.app`, when someone compares a floor plan with a public Pascal project
  (`frame-src` in `src-tauri/tauri.conf.json`, and `is_embedded_viewer` in `src-tauri/src/main.rs`
  for macOS and Linux, where the web view asks the app about a frame's address too). A page in
  that frame cannot call the app's commands: no capability names another site.
- A file downloaded from the editor is saved by the web view. On macOS that needs a download
  handler, so `src-tauri/src/main.rs` makes the window from its entry in `tauri.conf.json`
  (`"create": false`), and the file goes to the Downloads folder
  (`tests/native-config.test.mjs`). No installed app has saved one yet.
- The app has no first-run screen of its own: the window opens the editor. The scanner
  page that "Scan a Place" opens wires its onboarding before its AR checks, and says the
  desktop app cannot capture. Open **Account** in the editor to set, test or change the Scan server,
  read **Legal notices** or sign in. The app asks for a server at launch when none is set.
  [Account menu tests](../tests/unit/node/editor_tools_viewer.test.ts)
- `npm run dev` serves the app from `vite.http.config.ts` on port 5199, because the
  main Vite config serves HTTPS with a certificate the webview does not trust. It starts
  Vite only (`beforeDevCommand` in `src-tauri/tauri.conf.json`), which proxies the Scan
  server's routes to `API_TARGET`, `http://localhost:8000` unless set. The dev window's origin
  is `http://localhost:5199` (`devUrl`), and a Scan server admits a localhost origin only when it
  runs with `ALLOW_DEV_ORIGINS=1` (`server/origin.ts`). Without the flag it answers the editor's
  `/events` and `/rtc-signal` WebSockets with 403 and logs
  `WebSocket upgrade rejected for origin: http://localhost:5199`, so the editor shows no live
  scan or job updates. Start the server with `ALLOW_DEV_ORIGINS=1 npm run server`, on a dev
  machine only, since the flag also admits every page on localhost or your LAN. A Scan server
  the app is pointed at needs the flag too. An installed app needs none: `tauri://localhost`,
  `http://tauri.localhost` and `https://tauri.localhost` are always admitted.

A build can name a default server with `VITE_API_BASE` in the parent environment;
an address saved in the app overrides it. Release builds set none. Do not ship a
developer's private LAN address in a public release.

## Scan with a phone on this network

**Choose the right QR code.** For account access, open **Sign in another device** on your signed-in Scan server and follow [the phone pairing steps](../mobile/README.md#first-walk). The network QR below opens a scanner address. It does not transfer the editor’s sign-in. [Pairing checks](../tests/mock-qr-sign-in.spec.ts) · [Phone link tests](../tests/unit/node/phone_scan_link.test.ts)

[**Add a room → Phone on this network → Start**](../tests/unit/node/desktop_phone_server.test.ts) serves the web scanner from this computer over
HTTPS (a browser gives a page the camera and WebXR only in a secure context), then shows its
address and a QR code. The phone's browser runs WebXR with passthrough where it has it, and the
8th Wall engine otherwise. The code is the open Place's scanner link moved onto this computer,
so a scan goes into that Place. The link names the Place (`?world=`, `?project=`) and holds no key
where the editor's server has sign-in on or lets a request with no key change the Place; otherwise it
is the scanner link the server gave, with its key, as the share codes are.

- The pages come from the app. Every other request goes on to the Scan server the app is set
  to, which must be `https`, or `http` on this computer, so a phone needs no route of its own to
  that server. The app's sign-in is never added to what a phone asks.
- It listens on port 8443, or the next one that is free and that no other program answers on at
  an address it offers, on every network interface, with a certificate the app makes for itself. The phone's browser warns about it once.
- The QR code uses the address this computer goes online from. A VPN's tunnel does not count, but a
  VPN whose adapter looks like a network card does, and a phone on this network cannot reach its
  address. Then open one of the others, which are listed beside the code.
- Windows and macOS can ask whether Companion Scan Editor may use the network. Allow it: until then
  the panel shows its QR code, but no phone gets an answer. On Windows, allow the kind of network
  this computer is on, which can be Public at home too. After a No, Windows does not ask again.
  Change it in **Windows Security → Firewall & network protection → Allow an app through firewall**.
- It is off until Start is pressed, and it ends with the app. It restarts when the app's Scan
  server changes.
- A request must name this computer (an IP address, `localhost` or its own host name), and one
  that says where it comes from must come from the served page itself
  (`src-tauri/src/phone_server.rs`).
- A tunnel on this computer in front of it (ngrok, Caddy) names its client in `X-Forwarded-For` or
  `X-Real-IP`. Both go on to the Scan server, the first as `X-Scan-Caller-Forwarded-For`. A Scan
  server with `SCAN_REQUIRE_AUTH=public` refuses an internet client named there. That holds when
  the app's Scan server address is Vite (port 5173 under `npm start`) and when it is a Scan server
  on another computer that lists this one in `HUB_TRUSTED_PROXY_CIDRS` (the test `isFromInternet:
  the desktop app's phone server, behind a tunnel on its machine, cannot hide an internet client`
  in `tests/unit/server/public_gate.test.ts`). Sign-in and its limits still count the address that
  connected to the app. No other site may show the served pages in a frame (the tests
  `a_tunnels_client_goes_on_beside_the_address_that_connected` and
  `no_other_site_may_frame_a_file_of_the_bundle` in `src-tauri/src/phone_server.rs`).
- A server that asks people to sign in cannot be signed in to through it, and the served
  scanner has no service worker: uploads wait in the page's own queue while the network is away.

Tried on 2026-12-07 on a Mac, with the built scanner and a stand-in Scan server, from a desktop
Chromium. The pages, engine, uploads and live-update socket worked. The
[18 December desktop builds](https://github.com/companionintelligence/Companion-Scan/actions/runs/50436936982)
include Windows, Linux and universal macOS packages. Test a real phone against each host separately.

On 2026-12-07/08 a test copy of the whole app ran on a Mac against a local server container. Start
showed the address and QR code, and the scanner answered over loopback; the network addresses did
not answer while a macOS prompt was open and unanswered. The port rule above fixes a fault found
then, and is unit-tested only ([the run](../docs/testing/DEVICE_TESTING.md#simulator-and-emulator-run-2026-12-07-and-2026-12-08)).

## Solve on this Mac

On a Mac with Apple silicon and macOS 15 or later, the editor can train a 3D Gaussian splat
from a scan's captured session on the Mac's GPU: on the selected scan's page, **Advanced** >
**Splat tools** > **On this Mac** > **Solve on this Mac**. The scan's camera frames must be on
the server (a capture with the camera stream on), posed by the capture.

1. The editor reads the scan's frame list (`GET /worlds/:slug/frames/:scanId?limit=2000`),
   takes one tracking epoch and at most 600 frames spread evenly
   (`src/viewer/mac-splat-plan.ts`), and downloads each keyframe
   (`GET /sessions/:id/keyframes/:file`). A frame the server no longer holds is left out.
2. It hands them to the app through eight commands of the app's own
   (`src-tauri/src/splat_solve.rs`). The page sends numbers and JPEG bytes, which the app
   checks (`src-tauri/src/splat_input.rs`); the app names every file, under
   `~/Library/Caches/computer.ci.scan.desktop/splat-solve/`, and runs only the solver beside
   it, `scan-splat-solve`. Only `capabilities/splat-solve.json` (macOS, the main window)
   grants those commands.
3. The solver (`mobile/ios/SplatKit`, the solve the iPhone app runs) reads the folder with
   the server's rules for pose and lens, tracks points through the images (a server session
   has no ARKit feature points), refines the poses (bundle adjustment), builds multi-view
   stereo depth, trains, and writes a PLY and an SPZ. The editor shows its progress, and
   **Cancel** stops it. The Mac asks for high quality: with 32 GB or more it keeps frames at up
   to 1920 px, trains at full resolution on every view with up to 1.5 million Gaussians and at
   least 12,000 steps, which takes several times longer than the iPhone's standard solve; with
   less memory it uses the phone's settings (`SolveSettings.high` in `mobile/ios/SplatKit`). High
   fits no per-frame exposure gain when the capture locked its exposure. macOS can stop a GPU step
   while other apps draw ("Impacting Interactivity"); the command then starts over, up to three
   times, and says so.
4. The editor draws the splat in the scan's own frame, without the far background shell, and
   **Save .spz…** and **Save .ply…** write a copy, shell included, where you choose in the
   system's save panel. **Send to server** sends the PLY to the Scan server as the scan's
   splat layer, which every editor of the scan then draws, and replaces the one it had
   (`POST /scans/:filename/splat-layer`, for the scan's owner only;
   `tests/unit/node/mac_splat_solve.test.ts`). Nothing else is uploaded.

The frames are deleted as soon as the solve succeeds. The splat is deleted when you discard
it, when another solve starts, when you leave the editor page (changing the Scan server, or
**Scan a Place**), when the app quits, and at the next launch. Switching Places keeps it.
A splat sent to the server is the scan's layer there, and is deleted with the scan.

What it takes and refuses:

- Each frame needs a pose from capture, and `fx` and `fy` (the iPhone and Quest apps) or a
  measured field of view (web captures: the editor says the focal length is estimated, which
  can blur the splat). A session whose frames all report the 60 degree placeholder is refused,
  as are video and photo uploads, which have no capture poses.
- 12 usable frames at least. Frames of another tracking epoch or picture size are left out.
- A capture not measured in metres (8th Wall responsive scale) solves, with a warning.
- An Intel Mac, or macOS before 15, says why it cannot.
- If other apps load the GPU heavily, macOS may stop one of the solver's command buffers
  ("Impacting Interactivity"); the solve fails with that message, and can be started again.

**How far it has run.** On 2026-11-29, on an M2 Max with synthetic captures. 60 frames at
480 x 360: about 10 seconds on a quiet GPU (up to 55 with the machine busy), 26 to 27 dB held-out
PSNR with exact poses and with field of view alone, about 26 dB with the poses jittered by 1 cm
and 0.5 degrees (19.6 dB without the image tracks), and opaque Gaussians a median 6 mm from the
true surfaces. 300 frames at 1440 x 1080, solved at 1080 x 810: 47 seconds with other apps on the
GPU, 34 dB held-out PSNR, 4.5 GB peak memory footprint. A first try of it crashed partway on an
array MLX had failed to compute, most likely after a stopped GPU command; the solver now ends with
MLX's message instead (tried with an injected failure). A debug build of the app solved,
cancelled, discarded, survived a reload mid-solve and cleared up after a crash, through its own
commands.
On 2026-12-11 the same solver on the same Mac, with a synthetic capture of the same size, took 14 s at standard quality
and 196 to 215 s at high, which is what this app asks for: 26.9 dB held-out PSNR at standard, and 27.2 to 27.5 dB at high
([DEVICE_TESTING.md](../docs/testing/DEVICE_TESTING.md#the-splat-solve-on-a-mac-with-a-synthetic-capture-2026-12-11)).
The 10 seconds above was therefore not a solve at high quality.
**Not tried:** a real capture, more than 300 frames, the save panel, the installed app against a
Scan server over HTTPS, an Intel Mac or macOS 12 to 14.

**Tests.** `npm run test:mac-splat` (in `verify`), `npx playwright test --project=chromium-mock
mock-mac-splat`, `npm run test:native --prefix desktop`, `cargo test` in `src-tauri`, and the
solver's own tests on a Mac (`mobile/ios/SplatKit/VENDORED.md`, *Building and testing*).

**Building.** On macOS, `npm run build` also runs `scripts/native/build-splat-solver.mjs`
(`tauri.macos.conf.json`), which builds the solver with Xcode into `src-tauri/binaries/`:
`Contents/MacOS/scan-splat-solve` and two resource bundles in `Contents/Resources`, about
23 MB in the app, signed ad-hoc with the hardened runtime. It needs Xcode with the Metal toolchain
(`xcodebuild -downloadComponent MetalToolchain` once). The solver is Apple silicon only, so a
universal app carries it for its arm64 half. A universal build (`npm run build -- --target
universal-apple-darwin`, app only) on 2026-11-29 put it in and passed `codesign --verify`; it
has not been run on an Intel Mac. For `npm run dev`, build the solver once:
`node ../scripts/native/build-splat-solver.mjs`. The solver also runs by itself on a server's
session folder: `scan-splat-solve --session scans/sessions/<id> --out <empty folder>`.

## Companion Account sign-in

The app's page is on its own origin (`tauri://localhost`, or `http://tauri.localhost`
on Windows), so the Scan server's session cookie never reaches it. The server accepts
those origins (`server/origin.ts`). The app signs in the way the phone app does
([mobile/README.md](../mobile/README.md#companion-account-sign-in)): at the Companion
Portal with a code, or at the Scan server through the person's default browser.

**At the Portal, with a code.** Use **Account → Connect account** in the editor or **Sign in to find it** beside
the Scan server address. Both open the Companion Account screen (`src/ui/portal-sign-in-dialog.ts`). It shows the code, the
Portal's `/device` address, a countdown, and a QR code of the approval page with the
code in it, which a phone can read off the screen; "Open sign-in page" opens that page
in the default browser (`tests/unit/node/portal_sign_in_view.test.ts`). Once the
sign-in is approved, the app finds the person's Scan server through the Portal as the
phone app does, and tries a server the Portal lists as on this machine too, last. That
one may be at plain `http://localhost:<port>`, how the Portal lists a self-hosted server
added as on this computer. It is the one plain http address the app uses: no network is
crossed, and its content security policy admits `http://localhost:*`. The policy does not admit
`http://127.0.0.1` or `http://[::1]`, so the screen says a server listed there is at an
address the app cannot use; add it on the Portal as `http://localhost:<port>`, or with
https. An address typed in is https (`tests/unit/node/portal_device_sign_in.test.ts`,
`tests/unit/node/api_base.test.ts`). The app has no native HTTP, so it
calls the Portal with the page's fetch, and the Portal has to admit the app's origins on
each route it calls. Its code and token routes do (CI-Portal `corsAllowOrigin.ts`); the
app list, the renewal and the revocation need the same (S5 of the 2026-12-04 sign-in
plan). On a Portal without it, a sign-in finishes but finds no server (the screen says
the Portal could not be asked, and the address typed in stays), and a sign-out cannot
tell the Portal, which the screen says too. Signed in either way, the account control
opens the same screen, which says who is signed in and has Sign out
(`src/shared/sign-out.ts`). Not verified: none of this has run against a real Portal or
in the built app.

**At the Scan server, through the browser.** This is what "Sign in at <host> instead"
does, on the Companion Account screen once a Scan server is set and unless the Portal
sign-in already serves it (`tests/unit/node/portal_sign_in_view.test.ts`):

1. The app opens the server's sign-in in the default browser, with `shell=desktop`, a
   PKCE challenge and a random state the app made (`src/shared/shell-sign-in.ts`).
2. After CI-Portal, the server sends the browser to
   `computer.ci.scan.desktop://auth?code=…&state=…`, a one-time code that lasts 60
   seconds and the app's state (`DESKTOP_RETURN_URL` in `server/portal_auth.ts`).
3. The installers register that scheme for the app (`plugins.deep-link` in
   `src-tauri/tauri.conf.json`). On Windows and Linux the link starts a second copy of
   the app, which hands it to the running one (`tauri-plugin-single-instance`) and
   quits. On macOS the system delivers it to the running app.
4. The app trades the code and its verifier at `POST /authenticate/shell/exchange` for
   a session token, keeps it in the WebView's storage, and sends it as
   `Authorization: Bearer`, never in a URL. The app reads the editor's pictures and
   downloads with it too (`tests/unit/node/editor_hub_login.test.ts`). A live socket, which
   cannot send a header, carries a URL token of five minutes instead, for that path alone
   (`src/shared/url-token.ts`, `tests/unit/node/url_token.test.ts`). So does a file over
   512 MiB, which the default browser downloads.

The deep-link plugin hands every page the process's last link again, so the app keeps the
latest codes it was handed and ignores any it has seen: a return that ended one sign-in
never ends the next. A link to the scheme without a code of the server's shape is ignored
too, so a web page that opens one cannot cancel a sign-in in progress, and so is a return
whose state is not the one the app sent: the sign-in in progress keeps its verifier and
still finishes (`tests/unit/node/shell_sign_in.test.ts`).

CI-Portal redirects only to the Scan server's own `/authenticate/oidc/callback`, so the
scheme needs no Portal registration. A server with sign-in off needs none of this: the
editor drops its account control and everything else works. On a Companion Hub the Hub's
own login may still be in front of it, and **Sign in to find it** takes the app through
([How the apps reach Scan on a Hub](../docs/operations/COMPANION_HUB.md#how-the-apps-reach-scan-on-a-hub)).
Not verified: a sign-in against a real Portal. A copy run straight from the build folder
is not registered for the scheme (a debug build registers itself for the current user),
and on macOS the app must be in Applications, or opened once, before the system knows its
scheme.

## Builds and releases

- **Desktop Build** (`.github/workflows/desktop-build.yml`, run by hand) builds Windows
  NSIS and MSI installers on `windows-latest`, a universal (`universal-apple-darwin`)
  app and dmg on `macos-latest`, and deb and rpm packages on `ubuntu-22.04`, and keeps
  them as artifacts for 14 days, each named for how it is signed. No AppImage. With its
  `sign` input on (main only) it also signs them: see [Signing](#signing).
- **Native Release** (`.github/workflows/native-release.yml`, run by hand with a tag)
  builds the same installers with the Android APK and, with its `publish` input on,
  publishes them as a GitHub pre-release; see [Releases](../docs/targets/README.md#releases)
  in the device-target docs. It signs no installer.
- Without signing, the installers are unsigned. The macOS app is ad-hoc signed
  (`signingIdentity "-"`), so on Apple silicon macOS offers **Open** from the right-click
  menu, or **Open Anyway** in Privacy & Security, instead of calling the download damaged.
  Windows SmartScreen warns on first run.
- The [candidate version](../tests/unit/node/native_release.test.ts) is 0.2.10, written in `tauri.conf.json`, `src-tauri/Cargo.toml`
  (and `Cargo.lock`) and `package.json`, in step with the Android and iOS apps.
  `node scripts/native/check-versions.mjs` checks all of them.

### Signing

**Desktop Build** with `sign` on signs from the GitHub environment `desktop-signing`, in isolated signing jobs. Create that environment first, with `main`
as its only deployment branch and no required reviewer: GitHub creates a missing one on first use, with no protection.
Missing required credentials fail the requested signing job.

- **macOS**: `APPLE_CERTIFICATE` (base64 of a "Developer ID Application" `.p12`) and
  `APPLE_CERTIFICATE_PASSWORD` sign the app, its splat solver included, with the hardened
  runtime, and the disk image. `APPLE_ID`, `APPLE_PASSWORD` (an app-specific password) and
  `APPLE_TEAM_ID` also notarize and staple both, with `notarytool`
  (`scripts/native/sign-macos-app.sh`). `APPLE_SIGNING_IDENTITY` picks one identity from a
  `.p12` that holds several. The job prints who issued the certificate and warns unless it is
  Apple's Developer ID G2 authority: certificates from the old authority stop signing on
  2027-02-01. Check the signing and notarization receipts for the installer you plan to ship.
  Review the [packaging tests](../tests/unit/node/native_release.test.ts) alongside those receipts.
  After changing the three notary secrets, run
  `gh workflow run notary-check.yml --ref main` and review the `desktop-signing` approval.
  The [manual check](../.github/workflows/notary-check.yml) prints `NOTARY_OK` if Apple
  accepts the read-only history request. It leaves the certificate and installers untouched.
  For `NOTARY_UNAUTHORIZED`, check the Apple ID and app-specific password. For
  `NOTARY_FORBIDDEN`, check the team and account access.
- **Windows**: Azure Artifact Signing over GitHub OIDC, as Companion-Hub signs:
  `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_SIGNING_ENDPOINT`,
  `AZURE_SIGNING_ACCOUNT` and `AZURE_CERTIFICATE_PROFILE`. The Entra app needs a federated
  credential for this repository's `desktop-signing` environment, and the signer role on the
  certificate profile. The [workflow](../.github/workflows/desktop-build.yml) signs the editor and
  NSIS uninstaller first. A separate runner embeds those files with offline WebView2. It disables
  Tauri's bundle tag patching to preserve the signed bytes. Revisit this if introducing a per-format
  updater. The final signing job signs the installers. Fresh Windows runners compare installed
  files with the signed originals, verify signatures, launch the editor and test removal.
  Unsigned builds rehearse the same packaging and installed file comparisons without credentials.
  See the [Windows installer regression test](../tests/unit/node/native_release.test.ts).
- **Linux**: the deb and rpm are not signed.

### Mac App Store

Use the universal application from the build job on a Mac with the distribution identities installed.
Set `MAS_APP_IDENTITY`, `MAS_INSTALLER_IDENTITY`, `MAS_TEAM_ID` and a fresh `MAS_BUILD` from App Store Connect.
Run the following from the repository root.

```sh
bash scripts/native/package-mac-store.sh "Companion Scan Editor.app" distribution.provisionprofile Editor.pkg
```

The Editor uses outgoing connections for Scan, incoming connections for phone pairing and file access for imports and exports. The local solver inherits its sandbox. Validate the signed package with Apple and test those operations on both architectures before submission. This command creates a local package only. The Developer ID disk image remains a separate distribution.

## Gates

- The bundle identifier `computer.ci.scan.desktop` is provisional. It also names the
  folder where the app keeps its local data, so changing it after people use a build
  orphans that data. The sign-in scheme follows it: change both, and
  `DESKTOP_RETURN_URL` and `DESKTOP_RETURN_PREFIX`, together.
- The app's window has no WebXR and no 8th Wall capture. Live AR capture is on the phone
  or headset, in an app or a browser, the scanner this app serves among them.
- The app carries the 8th Wall engine for the scanner it serves, so the engine's licence
  conditions apply to it: Legal notices names Niantic Spatial. The served scanner shows no
  notice in the phone's browser, like the hosted web app; that is on the owner's XR Engine
  sign-off list ([mobile/README.md](../mobile/README.md#gates)).
- Signing on Windows and notarization on macOS (which need the owner's certificates,
  above), product artwork and privacy declarations come before any store submission, which
  is the owner's to do.

### Test downloaded installers

Run **Installed desktop checks** with the run ID of a Desktop Build on main. Leave
**signed** enabled for a distribution check. The workflow uses the named build's
artifacts, never a newer build or a local recompilation. For an unsigned rehearsal,
clear the checkbox. This also selects the ad hoc Mac image. No signing secrets are
available to these jobs.

Leave **platform** set to **all** for the full check. To verify a signed Windows
build while macOS is pending, select **windows**. This checks both Windows
installers and says nothing about packages on the other platforms.

On disposable runners it installs each Windows installer separately, checks for a
responsive window and removes it. Ubuntu installs the DEB and Fedora the RPM, then
each checks for a visible window under Xvfb and removes the package. macOS mounts
the DMG, copies the app, verifies its signature and architectures, and checks that
the process stays up. Signed runs also require a stapled image and Gatekeeper
acceptance. These startup checks leave editing, graphics and upgrades to the
[device test pass](../docs/release/device-load.md).

### Recover a Mac notarization locally

When a protected signing job cannot authenticate, use a trusted main run's
`scan-desktop-macOS-app` artifact. Check its digest and commit before extracting
the tarball in an empty staging directory. On a Mac with a Developer ID Application
identity and an existing notarytool profile for the same team, run from the repo root

```sh
bash scripts/native/sign-macos-app.sh \
  --app "$STAGE/Companion Scan Editor.app" --dmg "$STAGE/Scan.dmg" \
  --identity "$CERTIFICATE_FINGERPRINT" --notarize --keychain-profile "$NOTARY_PROFILE"
```

The script checks access before replacing any signatures. It signs the nested
solver, signs the app, notarizes and staples the app, then repeats the checks
for the disk image. Mount the image, copy the app to an isolated folder and
check Gatekeeper and launch there. Record the local image digest separately.
The local profile leaves the protected workflow's credentials unchanged.
