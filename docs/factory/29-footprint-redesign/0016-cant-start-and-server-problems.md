> **Type:** Frontend, with one method on the app's own ScanAR plugin
> **Wave:** 29-footprint-redesign
> **Branch:** `feat/footprint-redesign`
> **Commit style:** `feat(ui): summary`
> **Design:** the wave's design: A32 (with A32b1, A32b2, A32c and A32d) and A33 (with A33b and A33c); section 5's Error
> card, Page and Pill. The kit's screens (`screens/A32*.html`, `screens/A33*.html`) are the reference markup.
> Decision 22.
> **Dependencies:** 0004 (Home), 0007 (the camera), 0011 (Make more), 0014 (Tripod, Video and Photos)

## Goal

A walk that can't start says why on one screen, with the fix and a way round it. Home says what is wrong with the
server in one card at a time and a job that didn't build says so in its row with what to do about it.

Today a failed start writes the reason in three places the redesign no longer shows (`#ar-help`, the Start button's
label and the permission banner under Home), Home has a card for no server alone and a failed Make more job looks as
if it was never asked for.

## Non-goals

- Do not change how a runtime is chosen, probed or started, or the 5 second first-frame watchdog
  (`src/ar/preflight.ts`, `src/ar/fallback-provider.ts`, `src/ar/native.ts`).
- Do not change the server's jobs, their messages or their recovery.
- Do not change the desktop app's and the editor's own notices, or the marker pages that use `probeVerdict`.
- Do not change when the outbox and the offline queue send, only what Home says of them.

## Pinned conventions

- Words on screen are the design's, in `src/ui/fp/problem-copy.ts`.
- ADR 0001: no new job, route, queue or config variable. The server's state is read from the calls Home already makes
  (`GET /projects`, the place's world) and `checkServer`'s `GET /health` (`src/ui/server-setting.ts`). A job's failure is
  `WorldJob.error`. One storage key is new, for when the server last answered (below).
- A tool's own message shows only under Details. A 401 is always Sign-in ended and never Not answering.
- Cards never cover Scan a room, because a walk works offline.

### A32 When a walk can't start

- One page (`src/ui/fp/cant-start.ts`) over Home with Back "Home": a 32 px icon in Text colour, the title at 26/32, the
  body, then the buttons at the foot. Nothing is red.
- Which one it is comes from the failure (`startProblem`, beside `startFailureVerdict` in `src/ar/preflight.ts`):
  - **Camera refused**: "Companion Scan can't use the camera", with the line for the app it runs in (`appShell()`).
    Open Settings, then Use a video or photos instead.
  - **Motion refused** (iOS): "Motion access is off". The camera doesn't open.
  - **No live scanning** (no AR runtime at all, or one that says not supported): "This phone can't scan as you walk". Use a
    tripod, Film a video, Choose photos and Details, which lists what was tried.
  - **Didn't start** (any other failure, an engine that didn't load and a session with no camera frame in 5 seconds):
    "Live scanning didn't start". Try again, then Use a tripod instead.
- Open Settings opens the app's own page in the phone's settings: `openSettings` on the ScanAR plugin, Android
  (`ACTION_APPLICATION_DETAILS_SETTINGS`) and iOS (`openSettingsURLString`). A browser has no such page, so there the
  button isn't shown and the line is today's for the browser.
- Granted in Settings: when the app comes back with the camera allowed (`src/ar/camera-access.ts`), the page closes and the
  walk starts. Try again does the same. A failed start leaves a runtime that can't be started twice, so both load the
  page again and start the walk in the same place, of the same kind and for the same room. The address asks for it
  (`open=walk`, with `kind` and `name`; `src/shared/open-first.ts`) and it is taken off as the page loads. `open=tripod`,
  `video`, `photos` and `ways` do the same for the ways round once Home has gone.
- Back on the page leaves Home as it was. Scan a room then tries again on a page loaded again.
- A pose that arrives late, after Didn't start, closes the page and the walk goes on.
- An engine that didn't load keeps Scan a room on Home and a tap says Live scanning didn't start. `#ar-help` stays for a
  phone with nothing to scan with and for the desktop app. The old banner (`#permission-error-banner`) is gone.
- The old-WebView page (A32b2) is `mobile/webview-update.html`, which Capacitor shows by itself with no script and none
  of the app's code: the design's words and Open Google Play. Capacitor shows the same page when a new enough engine
  failed to load the app, so the engine picks the words by `color-mix()`, which came with Chrome 111, the oldest the app
  runs on. That engine and every iPhone, reads "Companion Scan didn't open. Close it, then open it again." Where the
  WebView is Chrome's own, as on most phones with Android 7 to 9, the page names Chrome and links to it: the app opens it
  at `#chrome` there (`WebViewUpdatePage.java`, `tests/mock-webview-update.spec.ts`).

### A33 Server and job problems

- Home's card, one at a time, in this order: no server, sign-in ended, wrong server, not answering, offline, waiting to
  send. `serverProblem` (`src/project/server-problem.ts`) picks it. Offline is the phone's own state, so a phone that
  says it is offline is never told the server isn't answering and the top bar's Offline shows with that card alone.
- **Not answering** has Try again, which reads Home again and Details: "Last answer at 21:14." and what was tried. The
  time is kept per server address in `companion-scan-server-answered`.
- **Wrong server**: `checkServer` says `not-scan`, asked only when the places couldn't be read. Only in the apps: a browser's
  server is the page's own, so there it is Not answering.
- **Sign-in ended** too when `checkServer` says `redirected`, asked in the same case: a Companion Hub's login is in front
  of the server. From an app it takes the Companion Account alone, which Sign in then offers. In a browser Sign in loads
  the page again, and the login answers (`tests/unit/node/footprint_hub_login.test.ts`). An app's other pages look for that
  login too before they say that the server can't be reached (`loginAsks` in `src/ui/server-setting.ts`).
- **Waiting to send**: scans in the outbox while none is being sent. Send now tries them all (`outbox.flush('retry')`).
- **Job failed** in Make more: the pill "Didn't build", the reason in words and the fix. `jobProblem` reads the message:
  one that says the walk's photos are missing or too few (the server's and SplatKit's own words, held to their sources by
  a test) gives "The walk sent too few photos for 3D. Scan the room again with Photos for 3D on." and Scan
  again; a job the server lost gives "beta-red stopped while building the 3D model." and Try again; any other gives
  "beta-red couldn't build the 3D model." and Try again. Details holds the tool's own message.
- **Job not on the server** is built (0011).

## Open questions & answers

- Q: On the public site, which runs no server, Home read "scan isn't answering. Scans save on this phone and send when
  it's back." A: The card reads "No server here. Scans stay on this phone and nothing gets named." with How to set one up,
  because a browser has no address to connect. Settings says the same and leaves out what needs a server. A server that
  has answered the phone at that address still reads as not answering when its proxy says 404, as a Hub's does while the
  app restarts. OPEN: the words.
- Q: Camera refused in a browser. A: The design has no words for it. It reads "Allow it for this site in your browser's
  settings, then try again." with Try again where the apps have Open Settings. OPEN: the words.
- Q: Motion refused in Safari, not the app. A: "Turn it on in Settings > Safari > Motion & Orientation Access, then try
  again.", with Try again. OPEN: the words.
- Q: The page says "Settings > Apps > Companion Scan" and Android lists the app as "Scan" (`app_name`). A: The
  app is renamed. Android and iOS both list it as "Companion Scan", as the help, the top bar and a store listing say.
  Decided by the owner, 2026-12-15. The package id and the sign-in address stay `com.companionintelligence.scan`. The
  8th Wall and WebXR test builds keep their short names.
- Q: Use a video or photos instead is one button for two ways. A: It goes to Home's Ways to scan, where Tripod, Video and
  Photos are. OPEN: whether it should open one of them.
- Q: The design has the words for the 3D model's failed job alone. A: The others read "couldn't build the photo-real 3D",
  "couldn't draw the floor plan" and "couldn't finish the deeper analysis". OPEN: the words.
- Q: A room made from a video or photos whose job wanted more photos. A: It has no walk to do over, so it reads "couldn't
  build the 3D model." with Try again and Details has the reason.
- Q: A motion answer that fails because no tap asked for it, after Try again in Safari. A: The walk can't start by itself
  there, so the page shows Home and the next tap on Scan a room asks. An app's own AR needs no motion access from the
  page, so there the walk goes on.
- Q: Two places say sign-in is needed, the card and the queue's own banner on Home. A: The card says it and the banner
  stays for what waits past a day.
- Q: A02's later banner on Home ("This phone lost its sign-in. Sign in again."), which 0003 left to Home. A: A33b's card
  is that banner: the server asks this phone to sign in again, with Sign in. Two for one state would say it twice.
- Q: iOS closes an app whose camera setting is changed. A: Then the app opens again on Home and nothing starts by itself.
  Needs an iPhone to see.
- Q: The design's list of states puts Not answering before Offline. A: With the phone offline both are true and only one
  is the reason, so Offline is said.

## Schema required

None. One localStorage key, `companion-scan-server-answered`: `{ origin, at }`, the last time this phone's server
answered. Nothing reads it but the card's Details.

## Definition of Done

- [x] The four pages of A32, from each failure, with their buttons.
- [ ] Open Settings on Android and iOS and coming back with the camera allowed. Android ran on the Fold7 on 2026-12-15:
  Open Settings opens the app's page and allowing the camera there starts the walk on the way back. iOS is written but
  not compiled: it needs a Mac.
- [x] The old-WebView page.
- [x] Home's cards in order, each with its action.
- [x] Didn't build in Make more with its three reasons.

## Tests

- [x] Unit (`footprint_problems.test.ts`): the words; which page each failure gives; which card each state gives and the
  order; the reason each job message gives.
- [x] Browser at 411 x 960 (`mock-footprint-problems.spec.ts`): each page from a failed start, Try again, the ways round,
  each card and the failed job against a stubbed server.
- [x] Android: the app's page in the phone's settings opens, on the Fold7.
- [x] `npm run verify`.

## Acceptance Criteria

- [x] Given the camera refused in the Android app, Scan a room shows "Companion Scan can't use the camera" with Open
  Settings and Back is Home.
- [x] Given a start that fails once, Try again starts the walk.
- [x] Given a 401 from the server, Home says "beta-red asks you to sign in again." and nothing else.
- [x] Given a `lingbot-map-reconstruct` that failed for want of keyframes, 3D model reads Didn't build with Scan again and
  the tool's message only under Details.

## Risks / potential issues

- **Risk:** a page shown over a session that was about to work. **Mitigation:** the watchdog's verdict closes the page
  itself when a pose arrives, as it takes back today's banner.
- **Risk:** a wrong reason sends someone to settings that are already right. **Mitigation:** Camera refused needs a
  permission error, as `startFailureVerdict` requires today.

## Subtasks

1. [x] This ticket.
2. [x] `startProblem`, the page and its ways round; `open=walk`.
3. [x] `openSettings` on the plugin, both platforms; the old-WebView page.
4. [x] `serverProblem` and Home's card.
5. [x] `jobProblem` and Make more's row.
6. [x] The browser spec; `verify`.
