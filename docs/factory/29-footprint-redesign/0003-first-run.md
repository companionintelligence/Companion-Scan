> **Type:** Frontend
> **Wave:** 29-footprint-redesign
> **Branch:** `feat/footprint-redesign`
> **Commit style:** `feat(ui): summary`
> **Design:** the wave's design, screens A01 to A05 (with A02b) and the flow "First run to first scan"
> **Dependencies:** 0002

## Goal

A new owner goes from opening the app to walking their first room on three pages: Welcome and connect (A01), Sign
in with Companion Account (A02) or Type the address (A03), then Your first room (A04), whose Start buttons answer
the photos-for-3D question and ask for the camera inside the same tap (A05). It replaces today's two-step overlay
for a phone that hasn't finished onboarding.

## Non-goals

- Do not change what an existing install sees: with `companion-scan-onboarded` set, the app opens where it does
  today (Home, once 0004 lands).
- Do not remove today's overlay yet: it stays reachable from the start screen's ? button, because it holds the
  Server row, Legal notices and sign-in rows until Settings (0005) takes them.
- Do not change the sign-in protocol, the device grant or the token stores (`src/shared/portal-device-sign-in.ts`,
  `src/shared/shell-sign-in.ts`). A02 is a new face on today's Companion Account sign-in.
- Do not change how a walk is recorded. Start on A04 opens the camera with no question about a place first. The walk
  goes into the place that was picked, or the one Home opens (0004). With none, the place is named at Finish (0009,
  decision 2).

## Pinned conventions

- Words on screen are the design's copy for A01 to A05, A02b and the No server yet? sheet, word for word.
- Server address: `parseServerAddress`, `saveServerAddress` and `SCAN_SERVER_CHANGE_EVENT` in
  `src/shared/api-base.ts`; the reachability check is `checkServer` in `src/ui/server-setting.ts`. The field takes
  an address with or without `https://` and folds a pasted `https://` into the fixed prefix. The http error keeps
  today's words from `src/ui/server-setting.ts`.
- Sign-in (A02): `src/shared/portal-device-sign-in.ts` runs the code, the polling, the server lookup
  (`GET /api/users/me/apps`) and the token store, as `src/ui/portal-sign-in-dialog.ts` does today. The found server
  is shown on a sheet with its full host before anything connects. A02b is today's "Sign in at <host> instead".
- What you'll get (A04): from `GET /capabilities?versions=0` (`server/capabilities.ts`), read once and cached for
  the session. The server builds 3D when a reconstruction stage in the report is ready, can't when none is, and
  "can't tell" when the request fails or the report is missing. A failed request is not kept: the next screen that
  asks (Home, Settings) asks the server again.
- Photos for 3D: the answer is today's consent record (`src/capture/keyframe-consent.ts`) against this server.
  `KEYFRAME_CONSENT_COPY` takes the design's words, which keep every claim of today's and add the host and how to
  stop; `KEYFRAME_CONSENT_COPY_VERSION` stays 1 (decision 11).
- The camera prompt runs inside the Start tap, before ARCore's depth check (PR #383's order), and the iOS motion
  request runs inside the same tap. Both Start buttons are the secondary style, the same size, stacked.
- `companion-scan-onboarded` is written when the walk starts from A04, or on Try it without a server.
- Config and connections: none new. ADR 0001: the server address, the sign-in, the consent record and the
  capability report all exist and are reused as they are.

## Before implementation

- `src/main.ts`: `wireOnboarding`, `runOnboarding`, the start button and `requestPlaceSelection`'s skip path.
- `src/ui/ftue-status.ts`, `src/ui/server-setting.ts`, `src/ui/portal-sign-in-dialog.ts`,
  `src/ui/keyframe-consent-ui.ts`, `src/capture/keyframe-consent.ts`.
- `tests/support/startup-budget.ts` and its tests; `tests/mock-ftue.spec.ts`.

## Open questions & answers

- Q: A browser's server is the site the page came from. The public site runs none. A04 said "Connected to scan" there
  and asked to send photos to `scan.ci.computer`. What should it say? A: The design has no words for it. The status reads
  "No server here" and You'll get reads "A rough plan of the floor. The scan stays on this phone." A card with How to set
  one up takes the photos question's place. The one button, Start scanning, records a no to photos. The site counts as one
  without a server on a 404 from `/health` when no Scan server ever answered the phone there. OPEN: the words.
- Q: Should sign-in lead A01 before it has run on a phone (decision 9)? A: The design leads with it. It ran on a
  Galaxy Z Fold7 against the real Portal on 2026-12-14: the code was approved and the phone signed in, and the
  sign-in was sealed in the Android Keystore. An iPhone hasn't been tried. OPEN for the owner.
- Q: On that run the account had no Scan server or Memory the Portal could list, so the approval page offered no
  Hub, and the app said "No Hub was picked when the sign-in was approved". The design's A02 error for that state is
  "No Hub was picked when you approved, so no server was looked for. Sign in again and pick your Hub.", which sends
  the person to pick a Hub that isn't there. Should that case read as "None on the account" instead? A: Yes. The
  owner chose it on 2026-12-14 and the design now says so (decision 25). A token with no Hub in it now looks up the
  account's Scan servers (`findServers`): none listed reads as None on the account. A list that names one, or one
  that can't be read, keeps No Hub picked. No server is asked about the token either way.
- Q: An address on a Companion Hub sends the app to the Hub's own login, and A03 said "No answer from that address."
  What should it say? A: The design has no words for it. A02b opens with the title "Sign in to connect to beta-red", the
  line "This address sends the app to another page first. A Companion Hub does that until you sign in with your Companion
  Account." and Sign in with Companion Account alone, because the Hub's login turns the server's own sign-in and a code
  away (`tests/unit/node/footprint_hub_login.test.ts`). OPEN: the words.

## Files impacted

- New: `src/ui/fp/first-run.ts` (A01, A03, A04), `src/ui/fp/sign-in-page.ts` (A02, A02b),
  `src/shared/server-capabilities.ts` (the cached probe), `src/ui/fp/page.ts` (the page shell A01, A02 and A04 sit
  in), `src/ui/fp/room-art.ts` (A01's static Living room), `tests/unit/node/footprint_first_run.test.ts`,
  `tests/mock-footprint-first-run.spec.ts`.
- Changed: `src/main.ts`, `public/styles/app.css`, `src/capture/keyframe-consent.ts`, `src/ui/keyframe-consent-ui.ts`
  (`recordFirstRunAnswer`, so the walk reads the answer), `src/shared/portal-device-sign-in.ts` (`defer` and
  `takeFoundServers`, so the found server shows before anything connects), `src/ui/portal-sign-in-dialog.ts` (its
  words exported for A02's states the design leaves to today's), `src/ui/icons.ts`, `package.json`
  (`test:footprint`), `tests/support/startup-budget.ts` and the tests that pin today's first run (`mock-ftue`,
  `mock-scanner-startup-budget`, `startup_word_budget`, `wp-14-scanner-ui-boot`, `account_chip`,
  `wp-15b-keyframe-controller`). `index.html` and `help_page` needed no change: the overlay is as it was.

## Schema required

None.

## Definition of Done

- [x] A phone without `companion-scan-onboarded` opens on A01 and both paths reach the camera.
- [ ] Every state the design lists for A01 to A05 and A02b is reachable and matches its copy. All but two: A01
  opened from a link that carries the address (no link reaches the app with one today and the ticket adds no
  connection) and A05's iOS camera and motion reasons, which are Info.plist's and stay as they are. A02's later banner
  is Home's server card (0016).
- [x] The startup word budget counts A01 and A04 and stays inside 197 words. It counts both (`firstRunWords()`).
  With the design's first words A01 then A04 was 203 at worst. The owner kept the ceiling at 190 on 2026-12-14 and A04's
  can't-build and can't-tell lines were cut (the design's decision 24). "Try a simulated room" then came in on both
  pages at four words each and on 2026-12-16 the owner raised the ceiling to 197 for it: A04 alone is 143 words at
  worst and A01 then A04 is 197 (a server that can't build 3D or didn't say, on an iPhone), pinned in
  `startup_word_budget.test.ts` so it can only shrink. The common path (a server that builds 3D, on Android) is 191.
  The phone apps add Scan sign-in QR and Enter code, which people need to sign in. The owner allowed their five words on
  2026-12-16, so the apps' first run has its own ceiling of 202.

## Tests

- [x] Unit: the copy of each screen and state; the address field's folding; the capability reading's three
  variants; the consent record written against the host.
- [x] Browser (`?mock=`): sign-in path and typed path from A01 to the camera, each error state of A03, the three A04
  variants, consent already given, dark and light, at 411 x 960.
- [x] `npm run verify`

## Acceptance Criteria

- [x] Given a new install, when the owner types an address and taps Start with photos for 3D, then the camera opens
  after 4 taps plus typing on Android. Walked in the browser spec (Type the address, Connect, Start, then the
  camera prompt) and on the Fold7 on 2026-12-15 with a server on the laptop. Its A04 no longer speaks of motion, which
  Android never asks for (`motionAsked`).
- [ ] Given a new install on the sign-in path, then the camera opens after 5 taps on the phone and one approval in
  the browser, with no typing. Walked in the browser spec (Sign in, Open sign-in page, Connect, Start, then the
  camera prompt); not yet on a phone.
- [x] Given an existing install, when the app opens, then nothing of A01 to A04 shows.

## Risks / potential issues

- **Risk:** The iOS motion request only works inside a user gesture.
  **Mitigation:** both Start buttons are native buttons and the request runs synchronously in their tap handler.
- **Risk:** Removing the overlay's auto-show hides the Server row from new owners who skip both paths.
  **Mitigation:** Try it without a server lands on the start screen, which keeps its ? button and its Add server
  note.
- **Risk:** The found server sheet on A02 opens after approval, without a tap, so Android Back before any touch closes
  A02 with it (Chromium marks the entry under a layer pushed without user activation skippable). Seen on the Fold7.
  Cancel and Connect are not affected. The app now takes Back itself (0002), which is built to close the sheet alone.
  This case hasn't been run on the phone again.

## Subtasks

1. [x] A01 and the No server yet? sheet.
2. [x] A03 with every error.
3. [x] A02 and A02b over today's sign-in.
4. [x] The capability probe and A04; the consent words.
5. [x] A05: camera and motion inside the Start tap.
6. [x] Startup budget, tests and `verify`.

## Notes

- A04's "To stop at any time, tap Sending on the camera" names a control that arrives with the camera screen in
  0007. Until then the walk's own stream button stops sending.
- The iOS primer ("the camera and motion") shows where a motion prompt follows: Safari on iOS. The iOS app's web view
  grants motion without one (`tests/unit/node/mobile_shell_config.test.ts`), so it reads the camera line there.
- A sign-in code that was on screen when the app reloaded (the person approving it in the browser) opens A02 again
  over A01 and is followed there, as `resumePortalSignIn` does for today's dialog.
- `?firstrun=welcome` opens A01 whatever the server and `?firstrun=1` opens the first run on the server in use, for
  the browser specs; `?onboarding=1` still opens today's overlay, which the ? button opens too.
