# Wave 29: the footprint, a new phone app

> **Phone controls.** Use [the current phone walkthrough](../../product/SCAN_A_ROOM.md#phone), [Account checks](../../../tests/mock-pair-entry.spec.ts) and [guided rescan tests](../../../tests/mock-rescan-guide.spec.ts) when revisiting these layouts.

Planned on 2026-12-14. The owner asked for the phone app's screens to be redesigned around one object, the
footprint: a map of the floor in half-metre tiles that fills in during the walk, becomes the room's portrait at
Finish and is then the plan the room's things sit on. The design covers every screen of the phone app in 33 groups,
numbered A01 to A33, with their words, states and build notes. It is the owner's, and each ticket here names the
screens it builds. The words on screen are copied from it, not rewritten.

One rule from the owner holds for every ticket: **nothing in this wave changes how a walk is recorded, processed or
built in 3D.** Marks stay at the start of a walk (`calibrateScan()` runs before `reanchor.arm()`, `src/main.ts`),
uploads keep their sizes, the phone words the job states it already gets and a place is named in the app's own
order. "Looks complete" is today's Ready verdict in words.

## What is true today (2026-12-14, main at `5e7c2fd`)

| Fact | Where |
| --- | --- |
| The scanner is one page with no router and no Android Back handling. Screens are layers stacked by z-index and toggled by class. Stop reloads the page. | `index.html`, `src/main.ts` (`stopScan`) |
| First run is a two-step overlay with Continue, then a start screen of subject chips (Room, Building, Object, Person) and method cards. The server address is a row in a status list. | `#onboarding-overlay`, `#start-screen`, `src/ui/ftue-status.ts`, `src/ui/server-setting.ts` |
| The Place picker is a modal sheet each method card opens, with Continue without a place. | `mountPlacePicker`, `src/main.ts` |
| During a walk the screen shows a status line, a verdict chip (Sparse, Review, Ready), a coverage bar and a five-button bar: Objects, Tag, the Auto shutter, More and Stop. | `#hud-panel`, `#scan-bar`, `updateVerdictUI` |
| AR pills show a name, a confidence percentage and a live distance. No threshold changes how a pill looks. | `src/ui/overlay.ts` |
| Stop asks one question, saves and reloads. Nothing names the room. The result is a card on the start screen. | `stopScan`, `src/ui/scan-summary.ts` |
| The 3D view is a separate page, the editor, opened by a full navigation. | `viewer.html`, `src/viewer/` |
| Confirmations are native dialogs or `askSheet`. | `src/ui/shell-dialog.ts`, `src/ui/ask-sheet.ts` |
| The app is dark only. Its colour tokens are a hand-copied block, and Manrope loads from Google Fonts at runtime, so an offline phone falls back to the system font. | `public/styles/app.css` (scan tokens), `index.html`, `docs/operations/PRIVACY.md` section 7 |

About 70 unit tests read `src/main.ts` as text, and about 30 each read `index.html` and `public/styles/app.css`.
Each ticket changes the tests that pin what it replaces, and says which in its Tests section.

## Tickets

| # | Ticket | Screens | Needs | Status |
|---|---|---|---|---|
| 0001 | [Tokens, type, font, icons and themes](0001-tokens-type-and-themes.md) | none (foundation) | none | built |
| 0002 | [Components, one confirm sheet, one toast and Back](0002-components-and-back.md) | none (foundation) | 0001 | built; Back run on a Fold7 |
| 0003 | [First run: welcome, sign-in, address, first room](0003-first-run.md) | A01 to A05 | 0002 | built; the typed address run on a Fold7, the sign-in path from a new install not yet |
| 0004 | [Home and the place switcher](0004-home-and-places.md) | A06 to A08 | 0003 | built; run on a Fold7 with and without a server, the place switcher not yet |
| 0005 | [Settings and Place settings](0005-settings.md) | A31 | 0004 | built; Settings run on a Fold7, Place settings not yet |
| 0006 | [The footprint: tiles from the walk, drawn at every size](0006-footprint.md) | used by A07, A10, A15, A18, A21 | 0001 | built; Home draws its empty plan with it, 0007 and 0009 the rest |
| 0007 | [The camera: coach line, footprint panel, bottom well, names with distance and sureness](0007-camera.md) | A09 to A12 | 0002, 0006 | built; two real walks run on a Fold7 |
| 0008 | [Things and More during the walk](0008-things-and-more.md) | A13, A14 | 0007 | built; run on a Fold7 |
| 0009 | [Finish, saving and sending](0009-finish-and-saving.md) | A15, A17 | 0007 | built; five real walks saved on a Fold7 |
| 0010 | [Marks as a walk begins](0010-marks-as-a-walk-begins.md) | A16, A25 | 0007 | built; marks left on a Fold7 and a later walk lined up with them |
| 0011 | [The Room page](0011-room-page.md) | A18 | 0009 | built; a real room opened on a Fold7 with its plan |
| 0012 | [The 3D view: Show, Measure, Plan and the Thing sheet](0012-3d-view.md) | A19 to A22 | 0011 | built; a real room run on a Fold7, Measure and Place it not yet |
| 0013 | [Things in Home, Home in 3D and lining up by hand](0013-things-home-3d-line-up.md) | A23, A24, A26 | 0012 | built; not yet run on a phone |
| 0014 | [Tripod, video and photos](0014-tripod-video-photos.md) | A27, A28 | 0004, 0009, 0011 | built; not yet run on a phone |
| 0015 | [Share Home and Ask an AI](0015-share-and-ask-an-ai.md) | A29, A30 | 0004 | built; Share, Ask an AI and the share sheet run on a Fold7 |
| 0016 | [When a walk can't start, and server and job problems](0016-cant-start-and-server-problems.md) | A32, A33 | 0004 | built; a refused camera run on a Fold7, the server cards not yet |

Tickets 0004 to 0016 are listed with their scope. Each one's file is written before its work starts, from the code
as it is then, because the tickets before it move most of what it would name.

## Order

0001 and 0002 first: every screen is built from them. Then the walk from first run to the Room page in order (0003,
0004, 0006 to 0011), since each screen hands over to the next. 0005 and 0012 to 0016 follow in any order once Home
exists. Each ticket leaves the app working: a screen not yet redesigned keeps today's look and behaviour, and the
old screen it replaces is removed in the same ticket.

## Decisions this wave follows

The design states 29 decisions that are the owner's. The owner answered 24 to 29 on 2026-12-14, while the wave was
being built. Until the owner answers the rest, the wave builds what the design draws. Each ticket that depends on one
names it.

| # | Decision | What this wave does |
| --- | --- | --- |
| 1 | Photos for 3D on a Hub | Asked on every server, a Hub included |
| 2 | Name the room and the place at Finish | The first save creates Home. Continue without a place goes |
| 3 | Marks stay at the start of a walk | As today: the second room offers them, later rooms find them as the walk begins |
| 4 | Pages follow the phone's light or dark setting | 0001; the camera and the 3D view stay dark |
| 5 | No room size from a scan's bounds | No bounding-box size anywhere |
| 6 | The Auto switch goes | Photos are taken as you walk; Pause photos stops them; a switch stays in Developer tools |
| 7 | Prepare and Understand hidden on the phone | The desktop editor keeps them |
| 8 | Every way to scan stays on Home | No drawer |
| 9 | Sign-in leads the first run | 0003. It ran on a Galaxy Z Fold7 against the real Companion Portal on 2026-12-14; an iPhone hasn't been tried |
| 10 | Turning off keys and links is for owners | 0015 |
| 11 | The consent words change, version stays 1 | 0003 |
| 12 | Strings that tests pin change with those tests | Every ticket |
| 13 | The app's mark | The room the app's icon has been since #468 and #469, on Home and the welcome page too. The design draws the reticle; the owner chose the room on 2026-12-15 |
| 14 to 23 | New marks, one-mark line-up, recording a person, map pictures, a place's heading, a scan's Photos list, adding a thing in 3D, a tripod plan, the old-WebView page, merging places | Named in the ticket each one touches, built as the design draws it |
| 24 | The words before the camera stay inside 190 | 0003: A04's can't-build and can't-tell lines are shorter. The owner raised the limit to 197 on 2026-12-16 for "Try a simulated room"; 197 at worst. The phone apps' first run may be 202, for their two sign-in buttons |
| 25 | An account with no Hub gets None on the account | 0003: a token with no Hub looks up the account's Scan servers |
| 26 | Things on the footprint are the kit's dot | 0006, as built |
| 27 | Names on drawings follow the rule | 0006, as built: 4 on the hero, up to 8 on plans |
| 28 | Keep copying the tokens and Manrope | 0001, as built, until both packages install without registry sign-in |
| 29 | Shared with you waits for the server | 0004: `GET /projects` reports owner and role and the switcher draws the section |

## Atlas

A wave card (0 / 16), and planned diffs on the Scanner start screen and first-run setup card, the AR overlay card
and the Side panel and session history card.

## Test plan

Every ticket runs `npm run verify` (the pre-push hook) and adds a browser spec under `tests/` for each screen it
builds, at 411 x 960 CSS px, in dark and, for pages, light. Words on screen are checked against the design's copy
in unit tests that read the source, as today's copy tests do. Tickets that touch the walk (0007 to 0010) also run on
the Fold7 before they are marked done.
