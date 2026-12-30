# Wave 32: street addresses from the Scan server

Planned on 2026-12-24 from main at `22320812`. A scan's street address comes from the phone today: during a walk's first
minute the phone sends its position, to six decimal places, straight to OpenStreetMap's public geocoder. This wave moves the
lookup to the Scan server, which names a scan after it is uploaded. On a Companion Hub it asks through the Hub and Companion
Portal, so one shared cache and one daily budget cover every Hub and the provider is OpenCage. Scan shows no credit for the
OpenStreetMap data its addresses come from, so the wave starts by adding one.

## What is true today (2026-12-24, main at `22320812`)

| Fact | Where |
| --- | --- |
| After this device's one-time yes, each new four-decimal cell a fix lands in during the walk's first 60 s gets a lookup at `nominatim.openstreetmap.org`, with the position to six decimals. | `_geocode`, `src/geo/geo-tracker.ts`; `SEED_FIX_WINDOW_S` in `src/geo/walk-location.ts` |
| The answers are kept in a Map in memory. The page reloads after every walk, so the next walk starts with none. | `_geocodeCache`; `reopenHome`, `src/main.ts` |
| Only one address is stored per scan: the export's fix keeps the snapshot's address when it is within 50 m. | `exportFields`, `src/geo/session-seed.ts` |
| The server never looks up an address. It stores what the phone sent as `geoAddress` and `geoDisplayAddress` in the scan's sidecar. Every reader (map popups, the Memory push, a Place's marker) reads it from there. | `geoPoseFromMeta`, `server/main.ts` |
| Nothing in the app, `CREDITS.md`, `NOTICE.md` or `THIRD_PARTY.md` credits OpenStreetMap for the addresses. | grep for "openstreetmap contributors" |
| A Hub gives Scan's container `HUB_URL`, `HUB_APP_KEY` and `CI_APP_URN`. The Scan server reads none of them. | Companion-Hub `app.helpers.ts`; `server/` |
| Companion Portal has a geocoding proxy with a shared cache and budgets, behind the Hub's device key. Its OpenCage provider (CI-Portal#1168) is on Portal's `dev` only; `main` still asks Google. | CI-Portal `domains/geocode` |

## Decisions (2026-12-24)

1. Scans keep street addresses. They name Memory events, the map popups and the downloaded summary.
2. A position rounded to the four-decimal cell (about 11 m) may pass through Companion's cloud to OpenCage.
3. On a Hub the server asks through the Hub (Companion-Hub#2834), never with the Hub's device key itself. A server that
   isn't on a Hub uses its own `OPENCAGE_API_KEY`, or names scans only from what it already has.
4. A scan is named from what the server has before anything is looked up: the Place's typed address, then another scan of
   the same Place within 25 m.
5. The phone keeps its one question. Its answer travels with each scan and the server never looks up a scan whose phone
   didn't say yes.

## Rules for every ticket

- ADR 0001: addresses stay in the sidecar's `geoAddress` and `geoDisplayAddress`, the place every reader already uses. No
  new cache file. A deleted scan takes its address with it.
- The lookup is a `WorldJob` (ADR 0003), so deletion, crash recovery and the job list cover it.
- Nothing more precise than the four-decimal cell leaves the server. The phone sends nothing to a geocoder.
- The credit says "© OpenStreetMap contributors" with a link to `https://www.openstreetmap.org/copyright`, where an address
  is shown and in Legal notices.

## Tickets

| # | Ticket | Needs | Status |
|---|---|---|---|
| 0001 | [Credit OpenStreetMap for addresses](0001-openstreetmap-credit.md) | none | draft PR |
| 0002 | [The server names a scan after upload](0002-server-names-scans.md) | Companion-Hub#2834 for Hubs | draft PR |
| 0003 | [The phone stops asking Nominatim](0003-phone-stops-geocoding.md) | 0002 | draft PR |

0002 can merge before 0003. It names only scans whose sidecar says `geoAddressLookup: true`. No phone sends that until
0003, so on its own it changes nothing for anyone. 0003 must not ship before 0002 is on the servers its phones use, or new
scans lose their address.

Outside this repo: CI-Portal#1168 has to reach production with an `OPENCAGE_API_KEY` before Hubs use this. Until then each
cell Portal hasn't seen is a paid Google lookup.
