> **Type:** Backend
> **Wave:** 32-address-lookup
> **Branch:** `feat/server-names-scans`
> **Commit style:** `type(scope): summary`
> **Design:** this ticket is the spec
> **Dependencies:** Companion-Hub#2834 (the Hub's route) for servers on a Hub. CI-Portal#1168 in production before Hubs use it.

## Goal

The Scan server names a scan with its street address after the scan is uploaded, when the phone that made it said yes to
address lookups. It uses what it already knows first and looks up only what it doesn't. The phone then no longer needs to
ask anyone (0003).

## Non-goals

- Do not change the phone. Until 0003 no phone sends `geoAddressLookup: true`, so this ticket changes nothing anyone sees.
- Do not name scans uploaded before this ticket. Their phone looked them up already, or was told no.
- Do not add a cache of answers. The stored scans are the cache. A deleted scan takes its address with it.
- Do not call Nominatim or Google from the server.

## Pinned conventions

- ADR 0001 and ADR 0003: the lookup is a new `WorldJobType`, `scan-address`, queued on upload as `floor-plan` is
  (`queueFloorPlanOnUpload`). Rules: `needsScan: true`, `startedBy: ['jobs-api', 'upload']`, `dedupe: 'target'`,
  `readsSession: false`. It sends a position off the server, so `jobNeedsCredential` is true for it, as for `memory-push`.
- The answer goes into the sidecar fields every reader uses: `geoAddress`, `geoDisplayAddress`. A new field
  `geoAddressSource` says where it came from: `place`, `nearby-scan` or `opencage`. World rows pick the address up on
  their next read (`refreshWorldScans` rebuilds each row from its sidecar).
- The phone's answer is a new sidecar field `geoAddressLookup` (`true` or `false`). Absent means not asked, which is a no.
- The order, first answer wins:
  1. The scan already has an address. Nothing to do.
  2. The scan's Place has a typed `address`. Use it.
  3. Another scan of the same Place within 25 m (`scansNear`, `withinMeasuredRadius`) has an address. Use it.
  4. Look it up.
- Where a lookup goes (`server/gis/scan_address.ts`, `addressLookupFrom(env)`):
  - On a Hub (`HUB_URL`, `HUB_APP_KEY` and `CI_APP_URN` all set): `POST ${HUB_URL}/api/geocode/apps/:urn/reverse` with
    `Authorization: Bearer ${HUB_APP_KEY}`.
  - Otherwise, with `OPENCAGE_API_KEY` set: OpenCage's API directly, with `no_record=1` and `address_only=1` as Portal sends.
  - Otherwise nowhere. Steps 1 to 3 still name scans.
- Only the four-decimal cell leaves the server (`toFixed(4)` after rounding, as Portal and the Hub do).
- `/capabilities` reports `addressLookup`: `{ provider: 'opencage', via: 'companion-hub' | 'direct' }`, or `null`. 0003
  reads it to word the phone's question and to skip the question when there is nothing to ask.

## Before implementation

`queueFloorPlanOnUpload` and the `/upload-scan` route in `server/main.ts`; `_runMemoryPushJob` and `claimJobScan`;
`WORLD_JOB_RULES` and `jobNeedsCredential` in `server/world/job_request.ts`; `scansNear` in `server/gis/place_index.ts`;
`geoPoseFromMeta`; every exhaustive switch over `WorldJobType` (`npm run typecheck:server` finds them);
Companion-Hub#2834 for the route's answers.

## Open questions & answers

- Q: Should a scan whose phone said no still get its Place's typed address? A: No. "No address" on the card means none.
  (decided 2026-12-24)
- Q: Should step 3 reach scans of other Places? A: No. Two flats in one building are two Places with different
  addresses. (decided 2026-12-24)
- Q: A lookup that fails (Portal down, the day's budget spent): when is it tried again? A: OPEN, for Liam. The job fails
  with the reason and the jobs API can queue it again. A sweep at boot or on a timer would make it automatic.
- Q: Should an operator be able to turn lookups off without phones' help? A: OPEN, for Liam. `FLOORPLAN_AUTO=0` is the
  pattern if so.

## Files impacted

New: `server/gis/scan_address.ts`, `tests/unit/server/scan_address.test.ts`.
Changed: `server/main.ts`, `server/world/job_request.ts`, `src/world/types.ts`, `src/world/job-types.ts`,
`src/shared/capture-suggestions.ts`, `.env.example`, `docs/operations/PRIVACY.md`, `docs/factory/atlas.html`. Also the job
lists in `tests/unit/server/capture_suggestions.test.ts` and `tests/unit/server/server_core_requests.test.ts`.

## Schema required

Sidecar (`<scan>.json`), all optional:

- `geoAddressLookup: boolean`, written by the phone (0003).
- `geoAddressSource: 'place' | 'nearby-scan' | 'opencage'`, written by this job with `geoAddress` and `geoDisplayAddress`.

`WorldJobType` gains `'scan-address'`.

## Definition of Done

- [x] An upload whose sidecar has a position, no address and `geoAddressLookup: true` queues one `scan-address` job.
- [x] The job names the scan from its Place, then a scan within 25 m, then a lookup. Its result says which.
- [x] A lookup sends the four-decimal cell and nothing else about the scan.
- [x] A refused or failed lookup fails the job with a reason and leaves the sidecar as it was.
- [x] A scan deleted while its job waits or runs is not written back.
- [x] `/capabilities` reports `addressLookup`.

## Tests

- [x] `tests/unit/server/scan_address.test.ts`: provider choice from env, each naming step, the request the Hub and
  OpenCage get, the short address built from the answer, a zero result, each refusal.
- [x] A server test: an upload with `geoAddressLookup: true` and a stand-in Hub ends with `geoAddress` in the sidecar.

```
npm run typecheck:server && npm run test:server
```

## Acceptance Criteria

- [ ] Given a Scan server on a Hub and an upload from a phone that said yes, the sidecar has `geoAddress` within seconds
  and `geoAddressSource: opencage`. A second scan in the same room gets `nearby-scan` and the Hub sees no second request.

## Risks / potential issues

- **Risk:** no lock guards a sidecar, so a Place move during the job could be overwritten. **Mitigation:** the job reads,
  checks and writes in one go, as the frame-tag backfill does. The pump runs one job at a time.
- **Risk:** the Hub's 100 points a day is spent on a busy day. **Mitigation:** steps 2 and 3 name most repeat scans
  without a lookup. The job fails with the Hub's reason.

## Subtasks

1. [x] `server/gis/scan_address.ts`: provider choice, the lookup, the naming order.
2. [x] The job type, its rules and every switch over job types.
3. [x] The upload hook and `/capabilities`.
4. [x] Tests, PRIVACY.md and the atlas.
