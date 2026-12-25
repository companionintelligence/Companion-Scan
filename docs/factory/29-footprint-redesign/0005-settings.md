> **Type:** Frontend
> **Wave:** 29-footprint-redesign
> **Branch:** `feat/footprint-redesign`
> **Commit style:** `feat(ui): summary`
> **Design:** the wave's design, screen group A31 (Settings, Your server, Account, Companion Memory, Place settings,
> the address and map sheets)
> **Dependencies:** 0004

## Goal

Settings (A31) becomes one page, opened from Home's Settings: Your server with its state in words, Account,
Companion Memory, Photos for 3D, then Location, Appearance, Help and tips, the privacy and legal links, Other devices
and About. Each row drives what the app already has. Place settings (A31) becomes a page for the place Home shows,
with its name, type, the rest of its rows and Delete place.

The ticket lands in two commits: Settings first, then Place settings.

## Non-goals

- Do not change how a walk is recorded, processed or built (the wave's rule). Every switch here changes what the
  app asks or offers, never what a walk records.
- Do not build On the map's map (A31c3), the address lookup (A31c1, A31c2) or Suggested fixes. Their rows say where
  the place stands and open the editor, where the map registration and the register proposals are today.
- Do not build Nearby places in the switcher. Suggest the nearest place gets its switch here; the switcher's Nearby
  section waits for decision 17 (map pictures).
- Do not move the camera's More sheet, the scan sheet's Settings tab or today's overlay. The overlay stays on
  `?onboarding=1` and on Help and tips. More moves to the camera in 0008.
- Frame heading joins Developer tools in 0007, which takes it off the camera. Until then the HUD keeps it.

## Pinned conventions

- Words on screen are the design's copy for A31, word for word, in `src/ui/fp/settings-copy.ts`. Where the design
  gives an example and not a rule, the rule is stated there.
- **ADR 0001.** Nothing new is stored on a place or sent to the server. Settings reads what exists:
  - the server's address (`savedServerAddress`, `serverName`), `GET /health` (`checkServer`, the model and
    `engineLoadState`), `GET /capabilities?versions=0` (`serverBuilds3d`), `GET /authenticate/status` and, on a
    phone, `GET /authenticate/pair/status` (`phoneCanPair`);
  - the Companion Account (`readAccountState`, `src/ui/account-chip.ts` and the Portal session);
  - `GET /memory/status`, as the overlay's Memory row reads it;
  - photos for 3D: `KeyframeConsent`, its ledger of sent walks and `deleteSentFrames` (today's
    `DELETE /sessions/:id?withScans=1`);
  - the scans kept on the phone (`ScanOutbox`) and its dialog;
  - the geocode answer (`saveGeocodeAnswer`, `GEOCODE_CONSENT_KEY`), the theme (`saveThemeChoice`, `THEME_KEY`),
    the inference mode (`INFER_MODE_KEY`), Auto photos (`AUTO_CAPTURE_KEY`).
- One new key, `companion-scan-suggest-nearest` (`SUGGEST_NEAREST_KEY`), off at first, as the design says for both
  Location switches. With it off New place sends no pose: the design says the switch "Uses this phone's location
  when you add or switch places". Nothing suggests a place yet and switching places reads no location, so the line on
  screen says what the switch changes instead: "When Scan knows where this phone is, a new place is saved there." The
  walk's own geo fix is unchanged.
- Place settings writes a place with `putPlaceChange` (`PUT /projects/:id` with `expectedUpdatedAt`, TAM-7) and
  deletes an empty place with `DELETE /projects/:id`. Home never deletes scans from the cached list. A scan may
  have moved, or the server may refuse to remove a parent place (`tests/mock-footprint-settings.spec.ts`).
- Settings is a page (`openPage`) with Back named Home. Its sub-pages are pages with Back named Settings. Confirms
  are `confirmSheet`.

## What is true today

- Home's Settings opens today's onboarding overlay (`runOnboarding`, `src/main.ts`), which holds the server row,
  the sign-in row, the Memory row and, in a shell, Legal notices.
- Photos for 3D (the keyframe consent switch and Delete frames this phone sent) is reachable only during a walk, in
  the scan sheet's Settings tab. A04 says "Photos for 3D are on. Change it in Settings." about a Settings that
  doesn't have it.
- `saveThemeChoice` and `saveGeocodeAnswer` exist and nothing calls them.
- The app shows no version. The apps are 0.2.2 (`versionName`, `MARKETING_VERSION`). The web build has none.
- The camera check, compass bench and smoke pages exist under `public/` and nothing links to them.
- Nothing on the phone lists Scan for Quest, Scan Mapper or Companion Scan Editor.
- The phone can't edit a place: the old Place sheet left with 0004. The editor edits name, type and parent
  (`saveProjectHierarchy`), the map registration and areas.

## Files impacted

- New: `src/ui/fp/settings-copy.ts`, `src/ui/fp/settings.ts` (the pages, DOM only), `src/ui/fp/settings-screen.ts`
  (what each row reads and does), `src/ui/fp/place-settings.ts`, `tests/unit/node/footprint_settings.test.ts`,
  `tests/mock-footprint-settings.spec.ts`.
- Changed: `src/main.ts` (Home's Settings and More), `src/ui/fp/home.ts` (More on the place), `src/ui/fp/home-copy.ts`,
  `src/shared/storage-keys.ts`, `public/styles/app.css`, `package.json` (`test:footprint`) and the tests that pin
  Settings opening the overlay (`account_chip`, `startup_word_budget`, `wp-14-scanner-ui-boot`,
  `place_geopose_north`).
- Also changed by the first commit:
  - `src/ui/fp/first-run.ts`: Type the address (A03, with A02b) is `openAddressSheet`, which Change server opens too.
  - `src/shared/server-capabilities.ts`: one read of the capability report serves `serverBuilds3d` and
    `serverStages`, which says what the server makes.
  - `server/main.ts`: `GET /health` names the server's `version` (package.json's), for Your server's Details.
    `src/ui/ftue-status.ts` carries it through.
  - `src/capture/keyframe-consent-controller.ts`: `deleteConfirmed`, the same delete as the panel's after Settings'
    own confirm. `src/ui/keyframe-consent-ui.ts`: `settingsPhotos()`, the one way Settings reaches photos for 3D.
  - `src/ui/scan-outbox-ui.ts` exports the list of scans kept on the phone. `src/ui/fp/row.ts`: a value with a
    chevron. `src/ui/icons.ts`: Lucide's `server`.
- Also changed by the second commit:
  - New: `src/ui/fp/menu.ts`, the kit's popover menu, which Home's More opens. `tests/unit/node/footprint_place_settings.test.ts`.
  - `src/ui/fp/home-screen.ts`: Place settings and Delete place for the place Home shows, with its name and type
    written through `putPlaceChange` (`src/project/place-write.ts`, which had no caller since 0004).
  - `src/project/home-model.ts`: `placeMarks` and `suggestedFixes`. `src/project/place-list.ts`: `deletePlace`.
  - `public/styles/app.css`: the menu takes the light theme as pages and sheets do (`footprint_tokens` pins the
    scope). `tag_crud_wiring`'s TAM-7 test pins Place settings as the phone's one Place write.

## Schema required

None.

## Definition of Done

- [x] Home's Settings opens Settings. Back returns to Home.
- [x] Every row of A31 is there and drives today's logic, or says where its feature is.
- [x] Place settings opens from Home and saves a name and a type.
- [x] `npm run verify`

## Tests

- [x] Unit: the copy of each page and state; each row's value from the state it reads; the switches write their
  keys; Delete photos counts the walks the ledger holds (`footprint_settings` and `deleteConfirmed` in
  `wp-15b-keyframe-controller`). Place settings' rows, the marks and the fixes read from a place, Delete place's
  single request and each refusal, the Name and Type sheets and the menu (`footprint_place_settings`).
- [x] Browser (`?mock=`): Settings from Home, each sub-page and Back, the Photos for 3D switch, the theme, dark and
  light at 411 x 960. More and Place settings: the menu with the keyboard, every row's value, Name and Type saved on
  the version read, Delete place kept and then done, dark and light (`mock-footprint-settings`, 18 tests).

## Acceptance Criteria

- [x] Given a phone on beta-red, when the owner opens Settings, then Your server reads beta-red, Connected and
  Naming things: Ready. The Photos for 3D switch is as A04 left it. Run on the Fold7 on 2026-12-15 with a server on the
  laptop in beta-red's place.
- [x] Given Appearance set to Light, then every page and sheet is light at once and stays light after a restart.

## Risks / potential issues

- **Risk:** Suggest the nearest place off at first means new places have no pin until it is turned on.
  **Mitigation:** the design asks for it; the ticket's open question names it for the owner.

## Subtasks

1. [x] Settings with its rows and sub-pages.
2. [x] Place settings.

## Open questions & answers

- Q: Other devices: the design gives "each with one line" and no lines. A: Written here from the README's table, so
  they say what each one is. OPEN for the owner to word.
- Q: The Companion Memory row has a chevron and no page in the design. A: A value and no chevron until the design
  gives the page.
- Q: Naming things while the model loads: the design has Ready and Not working only. A: The line is left off while
  it loads, rather than invent a word.
- Q: Look up street addresses says "an address you type". No lookup of a typed address exists yet (A31c1 is a
  non-goal). A: The switch is the device's OpenStreetMap answer (`GEOCODE_CONSENT_KEY`), which the design's map
  moves to Place settings > Address. Today that same yes also lets a walk name its street from its position, so the
  line says that instead of the design's words: "Sends this phone's position to OpenStreetMap during a scan, to name
  the street." OPEN for the owner: keep the walk's lookup on this answer, or give it its own.
- Q: Details lists the version. The server named none. A: `GET /health` names `version` now (package.json's).
- Q: Change server in a browser. A: Not offered: a browser's server is the page's own. A phone app and the desktop app
  get it. It opens the first run's Type the address. No server yet opens the same sheet.
- Q: Account on a server with sign-in off, or Companion Memory with no answer or one that wants a sign-in. A: Neither
  row is drawn. There is nothing to sign in to and nothing known about Memory yet. An app that holds a Companion Account
  sign-in for that server has the Account row all the same, because a Companion Hub's login lets the app in by it. Its
  page has Sign out, and a QR or a code only where the server can take one
  (`tests/unit/node/footprint_hub_login.test.ts`).
- Q: Where Where things get named goes. A: After Appearance, with its value and a chevron.
- Q: On this device needs a 2.2 GB model in the browser first. Its Download and Remove were on the scan sheet's Settings
  tab, which nobody could open once 0008 took the rail away and the design draws only the two choices. A: They are under
  the two choices now (`src/ui/fp/device-model.ts`): what is missing and how big it is, a bar while it downloads, Finish
  the download after a stop and Remove it from this device. Our words. OPEN for the owner.
- Q: Help and tips over Settings. A: It closes Settings and opens the overlay over Home, so Back from the overlay is
  Home, as it was before Settings.
- Q: Place settings' values when a place has something: the design draws a place with no address, no map position
  and no bigger place. A: The address itself (as A31c2 shows it), Placed for a place with a registration or a pin (the
  map's toast says "Home placed on the map."), the bigger place's name. A type never set reads Not set. OPEN for the
  owner to word Placed.
- Q: Marks says "left in Kitchen". The frame records no room. A: The room of the first scan lined up against the
  frame (its `calibrationFrameId`), which is the walk that left the marks. A frame from before frame ids, or that scan
  with no room, gives the count alone. A one-point frame is one mark; no frame reads None.
- Q: Suggested fixes counts what? A: The editor's alignment checks, newest per scan, whose proposal can still be
  applied (`registerApplyState` is ready). None has no chevron. A world that couldn't be read draws no row.
- Q: The Name and Type sheets have no design. A: New place's field and chips under the row's title, with Save. The
  same type, or the same name, closes the sheet without a write.
- Delete place waits for this phone's pending scans and calibration to sync. A refusal leaves scans intact and
  requires fresh confirmation. “Home deleted.” follows a server acknowledgement
  (`tests/unit/node/footprint_place_settings.test.ts`, `tests/unit/node/wp-place-frame-sync.test.ts`).
- Q: Who gets which rows? A: More only for a place on the server (not the Home a first save will create). Name and
  Type for the account's own places and ones shared with it to edit. Delete place for its own only. After a delete,
  Home opens the first place left, or the first-place Home when none is.
