> **Type:** Frontend / Docs
> **Wave:** 32-address-lookup
> **Branch:** `feat/phone-stops-geocoding`
> **Commit style:** `type(scope): summary`
> **Design:** this ticket is the spec
> **Dependencies:** 0002, on every server its phones use

## Goal

The phone stops sending its position to Nominatim. It keeps its one question about addresses, now about the Scan server's
lookup. The answer goes with each scan so the server can name it (0002).

## Non-goals

- Do not show an address in the camera view or on the finish sheet. Neither has shown one since wave 29.
- Do not look anything up on the phone, from any provider.

## Pinned conventions

- ADR 0001: the question stays `src/geo/geocode-consent.ts`, stored under `GEOCODE_CONSENT_KEY` with its
  `{ host, allowed }` shape. The host it names becomes the server's provider from `/capabilities` `addressLookup`
  (0002). The key and shape are frozen, so an old answer for `nominatim.openstreetmap.org` is kept but no longer matches:
  each device is asked once more.
- No `addressLookup` on the server (none set up, or no server at all): no question, `geoAddressLookup` is not sent and
  scans have no address unless a person types one.
- The answer goes into the sidecar as `geoAddressLookup: true | false` at export, beside the `geo*` fields
  (`src/export/gltf.ts`). The fix keeps `address: null` until the server names the scan.
- The card's words: "Look up the street address?" and "To name the street, your Scan server sends your position, rounded
  to about 11 m, to OpenCage's address lookup through Companion's cloud. Without it, the scan keeps its coordinates and
  has no address." For a server with its own key: "...to OpenCage's address lookup (api.opencagedata.com)."

## Before implementation

`src/geo/geo-tracker.ts` (`_geocode`, `_askGeocode`), `src/geo/geocode-consent.ts`, `src/geo/session-seed.ts`
`exportFields`, `src/export/gltf.ts`, the Location rows in `src/ui/fp/settings-screen.ts` and `settings-copy.ts`, the
node tests over the tracker (`wp-e-geo-tracker`, `wp-e2-geo-backoff`, `wp-e3-geo-cache-persist`,
`wp-capture-core-geo-privacy`) and the five Playwright specs that pre-answer `GEOCODER_HOST`.

## Open questions & answers

- Q: Ask on the first walk or in Settings only? A: On the first fix of a walk, as today. (decided 2026-12-24)
- Q: Does the downloaded summary wait for the server's address? A: No. It is written when the walk ends and has the
  coordinates only. The map popups and Memory get the address. (decided 2026-12-24)

## Files impacted

Changed: `src/geo/geo-tracker.ts`, `src/geo/geocode-consent.ts`, `src/export/gltf.ts`,
`src/shared/server-capabilities.ts`, `src/ui/fp/settings.ts`, `src/ui/fp/settings-screen.ts`,
`src/ui/fp/settings-copy.ts`, `src/main.ts`, the tests above with `footprint_settings`, `mock-footprint-settings` and
`mobile_shell_config`, `docs/operations/PRIVACY.md` (sections 7 and 9), `docs/release/location-behavior.md`,
`mobile/ios/App/App/Info.plist`, `NOTICE.md`, `README.md`, `docs/factory/atlas.html`.

Deleted: `tests/unit/node/wp-e2-geo-backoff.test.ts` and `wp-e3-geo-cache-persist.test.ts`, which tested the lookup's
retries and its cache. `src/geo/session-seed.ts` needed no change: the answer goes on the export through `addressAnswer`.

## Schema required

Sidecar: `geoAddressLookup: boolean`, absent when the phone didn't ask.

## Definition of Done

- [x] No request from the phone to any geocoder, with any answer.
- [x] The card names the server's provider and route. It shows only when the server has a lookup.
- [x] Each upload's sidecar carries `geoAddressLookup` when the device has answered.
- [x] Settings' Location toggle reads and writes the answer for the current server's provider.
- [x] PRIVACY.md, location-behavior.md and the iOS prompt say what happens now.

## Tests

- [x] The tracker's node tests: no fetch at all; the question once per device and provider; the answer on the export.
- [x] Playwright: the specs that pre-answered Nominatim pre-answer the new provider, or none.

```
npx tsc --noEmit && npm run typecheck:tests && npm run test:node && npm run test:server
```

## Acceptance Criteria

- [ ] On a phone with a Hub's Scan server, a walk asks once, sends nothing to Nominatim (checked in the network log) and
  the scan shows its street on the history map a few seconds after upload.

## Risks / potential issues

- **Risk:** a phone on a server without 0002 loses addresses. **Mitigation:** the question shows only when `/capabilities`
  reports `addressLookup`, which only a server with 0002 does.
- **Risk:** the native apps bundle the web code, so phones keep calling Nominatim until their app updates.
  **Mitigation:** none. 0002 doesn't depend on it. The iOS location prompt changes in this PR and so reaches a phone
  with the same app release as the new web code.

## Subtasks

1. [x] The tracker without lookups. The answer on the export.
2. [x] The card's words and the provider from `/capabilities`.
3. [x] Settings.
4. [x] Tests, docs and the iOS prompt.
