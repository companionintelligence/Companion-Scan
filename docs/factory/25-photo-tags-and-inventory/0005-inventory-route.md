> **Type:** Backend
> **Wave:** 25-photo-tags-and-inventory
> **Branch:** `feat/inventory-route`
> **Commit style:** `feat(inventory): summary`
> **Design:** this ticket is the spec
> **Dependencies:** 0001, 0002 (both import-free, so the server can use them)
> **Status:** built 2026-12-08, committed on `feat/wave-25-photo-tags-and-inventory`, not merged

## Goal

A physical inventory list of a Place in one request: one row per thing, with the name and Companion Memory category a
person set (else the scan's), where it is, which scans saw it, and the photos that show it. JSON for Companion Memory and
the Agent MCP, CSV for a person.

## Non-goals

- Do not write anything: the route reads the world file, the sidecars and the keyframe logs.
- Do not send to Memory (0006 does, from these rows).
- Do not add a second resolver or a second id rule.
- Do not replace the Agent MCP's read (`GET /worlds/:slug/assist`, `server/assist/assist_routes.ts`): it lists Things
  only, with no photos and no scan objects, redacted for an assistant and mounted only with `SCAN_ASSIST=1`. This route
  is the owner's own list, behind the same viewer token as the frames.

## Pinned conventions

- **ADR 0001:** a read of existing records, no new stored type, env var or job. Route `GET /worlds/:slug/inventory`
  (`?format=csv`), beside `GET /worlds/:slug/frames/:scanId` in `server/main.ts`, with the same access rule
  (`worldAccess(c, world, 'viewer')`). Its rows come from `SidecarDetection` (`readSidecarDetections`), `Thing` /
  `ThingObservation`, `EditPatch` and `FrameObservation` (`frameObservationsForScan`).
- **The editor's id rule already existed on the server**, in `thingLikesForScan` (`server/thing_match.ts`): a sidecar
  detection is `<scanId>:<node name>:lod`, the id the editor's patches and Thing observations name. The plan to move
  the rule out of `viewer.ts` was wrong, and is dropped. What moved instead are the two pure helpers the editor folded
  patches with: `patchesForScan` (a patch naming the scan by file name is the scan's) and `editTargetPatches` (an old
  patch naming the GLB node is the LOD's), from `src/viewer/` to `src/shared/thing_tags.ts`. `object-edits.ts`
  re-exports the second, so its importers did not change.
- **Rows started from the editor's Items list** (`inventoryItems`): once Things exist, a row per Thing and per object placed by
  hand that no Thing claims; before, a row per object of every scan. A `visible: false` object is left out. Amended
  2026-12-11: once Things exist, a row also for every other object no Thing holds a sighting of (`thingId: null`): a walk
  added since the job last ran, a scan outside the Place frame, an object whose position the capture only guessed. The
  rule hid them until someone pressed Understand, and a scan that was never calibrated never showed at all.
- **Category:** `facts.category` (Memory's `ci.inventory.category`), through `thingCategoryFor`: the person's, else the
  scan's (or the Thing's merged facts), else suggested from the person's name, then the scan's. `categorySource` says
  which. Text that is not exactly Memory's spelling is kept as `categoryAsWritten` (the facts rule stores `electronics`).
  The editor's semantic tag (`EditPatch.category`) is a separate field, `tag`.
- **Photos:** `framesSeeing` per scan that saw the thing, merged best view first by its `score` (now on `FrameSighting`),
  three per row.
- **Position:** Place frame (`localToWorld`), as the scan recorded it, to the millimetre, with the scan's
  `placementSource`. Where a person moved the object, in either editor and on any walk that saw it, the row gives where
  they put it and says `moved` (2026-12-12: the desktop editor saves that place as `transform.scanPosition` beside the
  node matrix). A move saved without it gives the recorded position and `moved`. An object whose position the capture
  only guessed (placement `fallback`: it hit nothing, so it put the object a set distance along its camera's ray) has no
  position until a person moves it: `null`, and blank x, y and z in the CSV (2026-12-11).
- **CSV:** `label,category,category_source,tag,notes,description,scan_id,x,y,z,placement,photo_url,photo_u,photo_v,
  confidence,id`, the best photo only, its URL made whole with `clientBaseUrl()`. RFC 4180 quoting, CRLF, UTF-8 with a
  byte-order mark; text starting `=`, `+`, `-`, `@`, tab or return is opened with `'` so a spreadsheet does not run it.
- `server/main.ts` is covered by the `world-hand-over` spec (`.agent-configs/specs.toml`): `npm run spec:world` must
  pass before this lands.
- Since 0010 the Agent MCP builds its objects with the same `buildInventory`. Rows also carry `kind`, `facts` and
  `sightings`, and a Thing whose every sighting was deleted has no row. Since 0009 the photo URLs open with the token
  the route took.

## Open questions & answers

- Q: Include things with no measured position (`placement: 'fallback'`)? — A (2026-12-11): they are rows, with no
  position. As built first, they were rows like any other, so a chair a capture could only guess stood 2 m ahead of the
  camera at eye height in the list, the CSV and what Companion Memory was sent. The correspondence job files no Thing
  from one either (`withoutGuessedSightings` in `server/thing_match.ts`), and says how many it left out. This is the
  server's list: the editor's Items list (`src/viewer/viewer.ts`) is a separate reader and has not changed.
- Q: Once Things exist, a scan outside the Place frame takes no part in matching, so its detections are in neither the
  editor's Items list nor this one. — A (2026-12-11): this one lists them, as rows no Thing holds, with the scan's own
  `placement` so a reader can tell how it was placed. The first answer kept the editor's rule so both lists agreed, and
  the lists then dropped every object of such a scan as soon as the Place had its first Thing. The editor's Items list
  (`src/viewer/viewer.ts`) has not changed, so the two lists differ until it follows.
- Q: Photo URLs need the session route, which is not behind the world token today (`GET /sessions/:id/keyframes/:file`).
  — OPEN: a separate finding; this route only names the URLs.
- Q: Frames of another tracking epoch are in another frame. — OPEN, as in 0002: no epoch filter yet.

## Files impacted

- New: `server/inventory.ts`, `tests/unit/server/inventory.test.ts`
- Changed: `server/main.ts` (the route), `src/shared/thing_tags.ts` (`patchesForScan`, `editTargetPatches`),
  `src/shared/frame-projection.ts` (`FrameSighting.score`), `src/viewer/object-edits.ts` (re-export),
  `src/viewer/viewer.ts` (calls the shared `patchesForScan`), `tests/unit/server/server_core_world_access.test.ts`

## Schema required

None stored. `InventoryRow` is a response shape, declared in `server/inventory.ts` (`INVENTORY_SCHEMA_VERSION = 1`).

## Definition of Done

- [x] Route, JSON and CSV.
- [x] One id rule and one patch replay, shared with the editor.
- [x] Rows follow the editor's Items list for the same Place (and, since 2026-12-11, list what no Thing holds as well).

## Tests

- [x] A relabel, a category and a clear in the patch log come out as the editor shows them.
- [x] An old patch naming the GLB node, and one naming the scan by file name, are the object's.
- [x] Hidden objects are left out; a moved one says so.
- [x] A Thing seen in two scans is one row with both scans and the best photos of both.
- [x] Photos are the best views by `framesSeeing`.
- [x] CSV quoting, the formula guard, the BOM and CRLF.
- [x] A world without a file is a 404; with sign-in on, a session alone is refused and the viewer token reads JSON and
  CSV (`server_core_world_access.test.ts`).

```bash
npm run typecheck:server && npm run test:server && npm run spec:world
```

## Acceptance Criteria

- [x] On a copy of this box's real data, `GET /worlds/default/inventory` answered 873 rows in 0.1 s, 722 with photos.
  The Android desk scan's monitor is `Electronics`, set by a person (the patch from 0004's demo), with its best photo
  `kf-00007.jpg` at (278, 628); marked on the image, that pixel and the keyboard's, phone's and mouse's land on the
  objects. The CSV downloads as `default-inventory.csv` with the same row.
- [x] Served by the deployed server after a `cscan-server` restart (2026-12-08 16:16): the same 873 rows and the same
  monitor row, on `:8000` and through the web app on `:5173`. This install is open by design (no strict world auth),
  so it answers without a token, as the frames route does here.

## Risks / potential issues

- **Risk:** the server and the editor disagree about an id and a person's tag is missing from the list.
  — **Mitigation:** one id rule (`thingLikesForScan`) and one patch fold, shared; a path id the editor gives a node with
  no name (`<scanId>/0.3-node`) is not folded on the server.
- **Risk:** reading every keyframe log of a large Place is slow. — **Mitigation:** up to 2000 frames per scan, as the
  frames route allows; 47 scans read in 0.1 s here.

## Subtasks

1. [x] Share the patch helpers. 2. [x] `server/inventory.ts` + tests. 3. [x] Route. 4. [x] CSV.
