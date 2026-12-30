> **Type:** Frontend / Docs
> **Wave:** 32-address-lookup
> **Branch:** `feat/openstreetmap-credit`
> **Commit style:** `type(scope): summary`
> **Design:** this ticket is the spec
> **Dependencies:** None

## Goal

Credit OpenStreetMap wherever Scan shows a street address and in Legal notices. The addresses are OpenStreetMap data under
the Open Database License, from Nominatim today and from OpenCage after 0002. No screen or file in the repo says so.

## Non-goals

- Do not change how an address is looked up or stored. That is 0002 and 0003.
- Do not credit OpenCage. Its FAQ says "There is no need to attribute us, it's not our data".
- Do not touch the map tile credit. Each tile source brings its own (`src/geo/tile-source.ts`).

## Pinned conventions

- The words and link are the OpenStreetMap Foundation's: "© OpenStreetMap contributors", linked to
  `https://www.openstreetmap.org/copyright`. Its Attribution Guidelines ask an app that shows geocoding results to credit
  OpenStreetMap "in the vicinity of the produced work or in a location where customarily attribution would be expected".
  So the credit goes under each address shown and in Legal notices.
- One module holds the words: `src/geo/osm-credit.ts`. Legal notices, both map popups and the summary read them there.
- Legal notices order: Companion Scan, ARCore (Android), the XR Engine, OpenStreetMap, Third-party software. ARCore stays
  ahead of the engine (Google asks for its sentence to be prominent). OpenStreetMap shows in every build, Scan Web included.
- ADR 0001: no new type, config variable or connection.

## Before implementation

`src/ui/legal-notices.ts` and `tests/unit/node/legal_notices.test.ts`, `buildPopupHtml` in `src/viewer/geomap.ts`, the
history map's popup in `src/main.ts` (`popupText.textContent = loc.address ?? loc.filename`), `buildMarkdown` in
`src/export/summary.ts`.

## Open questions & answers

- Q: Is Legal notices enough on its own? A: No. The guidelines ask for the credit near the work. OpenCage's FAQ
  suggests an about page as well. Both. (read 2026-12-24)
- Q: Does an address passed on to Companion Memory need the credit with it? A: OPEN, for Liam. The guidelines don't settle
  it: "A group of geocoding results need not maintain attribution attached to the results, as long as it does not form a
  Derivative Database."
- Q: Does a Place's typed address get the credit too? A: The editor's Place popup can't tell a typed address from a
  looked-up one, so it credits any address. That is harmless. 0002 records where each scan's address came from.

## Files impacted

New: `src/geo/osm-credit.ts`, `tests/unit/node/osm_credit.test.ts`.
Changed: `src/ui/legal-notices.ts`, `src/viewer/geomap.ts`, `src/main.ts`, `src/export/summary.ts`,
`public/styles/app.css`, `tests/unit/node/legal_notices.test.ts`, `CREDITS.md`, `NOTICE.md`, `THIRD_PARTY.md`.

## Schema required

None.

## Definition of Done

- [x] Legal notices has an OpenStreetMap section in every build: the credit, the licence and a link to the copyright page.
- [x] The editor's Place popup and the phone's history-map popup show the credit under an address. Without one they show none.
- [x] The downloaded summary has the credit line under its address lines.
- [x] `CREDITS.md`, `NOTICE.md` and `THIRD_PARTY.md` name the data and the ODbL.

## Tests

- [x] `tests/unit/node/osm_credit.test.ts`: the words and link, the editor popup with and without an address, the phone
  popup's wiring, the summary's line and the three files.
- [x] `tests/unit/node/legal_notices.test.ts`: every build's section order includes OpenStreetMap.

```
node --no-warnings --test tests/unit/node/osm_credit.test.ts tests/unit/node/legal_notices.test.ts tests/unit/node/web_markup_escaping.test.ts
npx tsc --noEmit && npm run typecheck:tests && npm run test:node
```

## Acceptance Criteria

- [x] Settings > Legal notices on any build lists "OpenStreetMap" with "© OpenStreetMap contributors" and a link that
  opens `https://www.openstreetmap.org/copyright`.
- [ ] A pin with an address on the phone's history map shows the credit under it (not yet seen on a phone).

## Risks / potential issues

- **Risk:** in the iOS or Android shell the credit link in a Leaflet popup may open in the WebView, not the system
  browser. **Mitigation:** none in this ticket. The popup's "Open in Google Maps" link behaves the same way today.

## Subtasks

1. [x] `src/geo/osm-credit.ts` with the words and link, as DOM, HTML and Markdown.
2. [x] The Legal notices section and its tests.
3. [x] The two popups and the summary.
4. [x] The three credit files.
