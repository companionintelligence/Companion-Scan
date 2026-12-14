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
- Do not change how a walk is recorded. Start on A04 opens the camera as today's Continue without a place does; the
  place is named at Finish (0009, decision 2).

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
  "can't tell" when the request fails or the report is missing.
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

- Q: Should sign-in lead A01 before it has run on a phone (decision 9)? A: The design leads with it. It ran on a
  Galaxy Z Fold7 against the real Portal on 2026-12-14: the code was approved and the phone signed in, and the
  sign-in was sealed in the Android Keystore. An iPhone hasn't been tried. OPEN for the owner.
- Q: On that run the account had no Scan server or Memory the Portal could list, so the approval page offered no
  Hub, and the app said "No Hub was picked when the sign-in was approved". The design's A02 error for that state is
  "No Hub was picked when you approved, so no server was looked for. Sign in again and pick your Hub.", which sends
  the person to pick a Hub that isn't there. Should that case read as "None on the account" instead? OPEN for the
  owner. Until answered, A02 shows the design's words.

## Files impacted

- New: `src/ui/fp/first-run.ts` (A01, A03, A04), `src/ui/fp/sign-in-page.ts` (A02, A02b),
  `src/shared/server-capabilities.ts` (the cached probe), `tests/unit/node/footprint_first_run.test.ts`,
  `tests/mock-footprint-first-run.spec.ts`.
- Changed: `index.html`, `src/main.ts`, `public/styles/app.css`, `src/capture/keyframe-consent.ts`,
  `tests/support/startup-budget.ts` and the tests that pin today's first run (`mock-ftue`,
  `mock-scanner-startup-budget`, `startup_word_budget`, `help_page`, `wp-14-scanner-ui-boot`).

## Schema required

None.

## Definition of Done

- [ ] A phone without `companion-scan-onboarded` opens on A01, and both paths reach the camera.
- [ ] Every state the design lists for A01 to A05 and A02b is reachable and matches its copy.
- [ ] The startup word budget counts A01 and A04 and stays inside 190 words.

## Tests

- [ ] Unit: the copy of each screen and state; the address field's folding; the capability reading's three
  variants; the consent record written against the host.
- [ ] Browser (`?mock=`): sign-in path and typed path from A01 to the camera, each error state of A03, the three A04
  variants, consent already given, dark and light, at 411 x 960.
- [ ] `npm run verify`

## Acceptance Criteria

- [ ] Given a new install, when the owner types an address and taps Start with photos for 3D, then the camera opens
  after 4 taps plus typing on Android.
- [ ] Given a new install on the sign-in path, then the camera opens after 5 taps on the phone and one approval in
  the browser, with no typing.
- [ ] Given an existing install, when the app opens, then nothing of A01 to A04 shows.

## Risks / potential issues

- **Risk:** The iOS motion request only works inside a user gesture.
  **Mitigation:** both Start buttons are native buttons and the request runs synchronously in their tap handler.
- **Risk:** Removing the overlay's auto-show hides the Server row from new owners who skip both paths.
  **Mitigation:** Try it without a server lands on the start screen, which keeps its ? button and its Add server
  note.

## Subtasks

1. [ ] A01 and the No server yet? sheet.
2. [ ] A03 with every error.
3. [ ] A02 and A02b over today's sign-in.
4. [ ] The capability probe and A04; the consent words.
5. [ ] A05: camera and motion inside the Start tap.
6. [ ] Startup budget, tests and `verify`.
