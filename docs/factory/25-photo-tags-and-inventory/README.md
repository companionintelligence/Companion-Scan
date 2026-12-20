# Wave 25 — Photo tags and inventory

> **Duplicate sightings.** When auditing duplicates, compare [per-frame labels](../../../tests/unit/server/scan_tag_frames.test.ts) with [the inventory](../../../tests/unit/server/inventory.test.ts). Follow [the object identity review](../../testing/OBJECT_IDENTITY_REVIEW.md) for ambiguous matches.

**Renumbered (2026-12-08).** Drafted as waves 21 to 24 on a tree based on `03291a3`. main was then rewritten and gained
waves of its own under those numbers (`21-spatial-map-agent-tools`, `22-place-network`, `23-roomplan-capture`,
`24-capture-and-solve-lessons`), so on rebasing onto main at `a65547f` these became waves 25 to 28, and every reference
to them was renumbered.

Planned on 2026-12-08. A person who scanned a room should be able to open any photo the phone took, see the tags of the
things in it, fix a tag there or in the 3D view, and come away with an inventory list Companion Memory can take. Each
tag is kept once, in the Place's edit log, and every view reads it from there.

The ask, in the owner's words: "get the frustum pyramid and rgb image to reconstruct a render of the scanned
environment in the server scan editor window … tags to be persistent from the real world to the gaussian render space
… an inventory of the original images, their location and position, the image recognition/tag data … always
editable … align the tag editor in the server so that the user can edit tags on an image or the render window and all
the related assets are updated … easy to collect a physical inventory list for the companion memory."

## What already existed (surveyed 2026-12-08, before any code)

Most of the pieces were there. The wave connects them; it adds one shared module per new idea and no new stored type.

| Need | What the repo already had | Gap at planning time |
|---|---|---|
| Each photo's pose and pinhole | `keyframes.jsonl` per session (`server/wp-a-keyframes.ts`), served as `FrameObservation[]` by `GET /worlds/:slug/frames/:scanId` (`server/main.ts`, `frameObservationsForScan`); JPEGs at `GET /sessions/:id/keyframes/kf-NNNNN.jpg` | None in the data. |
| Frustum + RGB in the editor | `addFrameObservationLayers` (`src/viewer/viewer.ts`): a camera path, a fixed 0.18 × 0.32 m square pyramid every ~n/48 frames, a separate photo plane every ~n/12 frames | The pyramid ignored the pinhole; the photo sat 0.18 m out while the pyramid ended at 0.32 m; nothing could be clicked. |
| Tags and their edits | `EditPatch` (`label`, `category`, `notes`, `description`, `facts`) in the world file, read by `resolveEdits` (`src/shared/thing_tags.ts`); the editor writes through `saveObjectFields` → `POST /worlds/:slug/patches`, which redraws the chip, Items, Things and the Room map | No way to reach a tag from a photo. |
| Tag ↔ photo link | None recorded. Detections carry `captureIndex`, the phone's IndexedDB counter, not a keyframe index | Solved geometrically (0002): a tag's scan-frame position projected through each keyframe's pose and pinhole lands on the object. Checked on `sess-0dd09841…` (`kf-00000.jpg`): monitor, keyboard, mouse, phone, lamp and sticker all land on the object. |
| Companion Memory "things" categories | `enum ThingType` in CI-Server `backend/apps/api/src/common/constants.ts:55-86` (30 values, unused by Memory's own code; `ci.inventory.category` is free text). In this repo: seven different vocabularies (`SEMANTIC_TAGS`, `LABEL_CHOICES`, `TAG_CHOICES`, `CORE_LABELS`, `SCENE_TAGS`, `CATEGORY_SUGGESTIONS`, `defaultCategoryForTag`) | No shared list, nothing tied to Memory's. |
| Unity scan UI quick-tag menu | **Not found.** `unity/aura-scanner/` is a scaffold with no tag UI; no Unity project with a quick-tag menu is on this machine, in any sibling repo under `~/devel/`, or in this repo's history. | Open question 1. |
| Memory push | `server/memory_push.ts`, a `memory-push` WorldJob: GLB + splat upload, then one `capture.scan` event; `objects` (splat boxes) and `mesh_objects` (sidecar detections, with `category`) | It never reads `editPatches`, so no edit reaches Memory; `source_id` is the scan id, so a second push is a duplicate Memory drops. Memory promotes only `payload.objects`. |
| Splat render space | `splat-align` writes `projectTransform`; the editor applies it (`splat-viewer.ts`) so the splat and the scan's tags share the project frame | No splat has been trained on this box, so the demo shows photos against the mesh and points. |

## Tickets

Re-planned on 2026-12-08, after review. Wave 25 now finishes and lands the Scan side: the photos, one inventory, its
access, and the two tickets left from the first plan. Memory's side moved to wave 26, recognition provenance to wave 27
and the splat to wave 28 (below).

| # | Ticket | Status |
|---|---|---|
| 0001 | [Things categories: one shared list, Memory's](0001-thing-categories.md) | built |
| 0002 | [Which photos see a tag: frame projection](0002-frame-projection.md) | built; two fixtures to add before landing |
| 0003 | [Frustums from the photo's own pinhole, photo on the far plane, clickable](0003-photo-frustums.md) | built |
| 0004 | [Photos panel and photo viewer: image inventory, tags on the photo, quick tags](0004-photos-panel.md) | built |
| 0005 | [Inventory list route: one row per thing, resolved tags, its photos](0005-inventory-route.md) | built |
| — | ~~0006 Memory push sends the resolved tags~~ | moved to [`26-memory-contract/0002`](../26-memory-contract/0002-memory-push-resolved-tags.md) |
| 0007 | [Tag a thing from a photo: a click on the photo places a new object](0007-tag-from-photo.md), on mesh scans | built |
| 0008 | [Detection crops as assets, not data URLs in the GLB](0008-crops-as-assets.md) | built |
| 0009 | [Keyframe photos open with the Place's token](0009-keyframes-behind-the-place-token.md) | built |
| 0010 | [One inventory for the route and the Agent MCP](0010-one-inventory-for-route-and-agent.md) | built |
| 0011 | [Photo tag review fixes: click priority, closed tab, whose category](0011-photo-tag-review-fixes.md) | built |

"Built" means committed on `feat/wave-25-photo-tags-and-inventory` (not merged), type-checked and tested, and for 0001
to 0005 also shown on the running editor. Nothing is merged, so the atlas marks every ticket of this wave
planned.

The two "to draft" rows of the first plan moved too. A device's edits held for approval is now
[`26-memory-contract/0003`](../26-memory-contract/0003-device-edits-for-approval.md). Tag edits back to the phone was
drafted as `27-capture-provenance/0005` and withdrawn: the owner decided edits stay on the server (decision 3).

## Waves 26 to 28

| Wave | What it does | Why it is not this wave |
|---|---|---|
| [26-memory-contract](../26-memory-contract/README.md) | Agree the contract with Memory's owner, Liam, then send the resolved tags (was 0006), hold a device's edits for approval, and confirm the categories against the Unity menu | Memory promotes only `payload.objects`, and `source_id` dedupes a re-push. CI-Server's `ThingType` is used nowhere. Each needs Liam, and a run against a Memory instance. |
| [27-capture-provenance](../27-capture-provenance/README.md) | First, one tag menu with the same groups on every scanner and in the server editor. Then record the keyframe id, 2D box and epoch on `WorldDetection`; markers use them, with projection as the fallback; and an epoch filter in `framesSeeing` | It changes the scanners' tag UIs, the capture and the sidecar, and needs phone and headset runs. |
| [28-gaussian-space](../28-gaussian-space/README.md) | Train one splat and measure a tag through `projectTransform` against the fit residual. Then "View from here" on a splat, and a tag placed from splat depth | No splat has been trained on this box. |

## Order

- Every ticket of the wave is built. What remains before it lands: 0002's two fixtures, and the two acceptance runs no
  test stands in for (0007 on the desk scan, 0008 on a phone's real autosave).
- 0007 needed 0002 (`frameRay`) and 0004 (the photo viewer). 0008 was independent.
- 0005, 0007, 0008 and 0009 touch `server/main.ts` or a route it serves. `server/main.ts` is covered by the
  `world-hand-over` spec, so `npm run spec:world` runs before each lands.

## Open item

- **The world GLB export writes scan labels, not edited ones.** `server/world_export.ts` names each Thing's node and its
  `label` extra after `thing.canonicalLabel`, and leaves a person's edits as patches in the world, on purpose (its
  comment says so). A Place exported after edits therefore disagrees with its inventory. Whether the export should carry
  the resolved name and category is not decided or assigned. 0008 changed a scan's GLB (its crops), not the world
  export, so it did not settle this. It belongs with wave 26 if Memory takes the world export.

## Test plan

Each test is placed in the ticket that owns it.

| Test | Ticket | State |
|---|---|---|
| Projection fixtures: an iPhone/8th Wall frame without `fx`/`fy`; one camera's frames in portrait and in landscape | 0002 | to add before landing |
| Projection fixture: a frame of another epoch | `27-capture-provenance/0003` | planned |
| Inventory CSV quoting and the formula guard; the route refused under strict auth without a viewer token | 0005 | done (`inventory.test.ts`, `server_core_world_access.test.ts`) |
| The Agent MCP's listing gives a person's label and category after a patch | 0010 | done (`agent_mcp_server.test.ts`) |
| A keyframe opens with its Place's token and no other | 0009 | done (`server_core_world_access.test.ts`) |
| A Memory push carries the resolved tags; a re-push after an edit is not dropped | `26-memory-contract/0002` | planned |
| Patch validation accepts `'editor-photo'`, and still refuses other words | 0007 | done (`patch_validate.test.ts`) |
| A click on the photo posts a create patch at the ray's hit; nothing within 6 m adds nothing | 0007 | done (`mock-photo-tags.spec.ts`, `photo_tag_ray.test.ts`) |
| The export has no `data:` URLs; crops add nothing to the GLB's size | 0008 | done (`crops_export.test.ts`) |
| Crops are stored, served, and deleted with their scan; the GLB names the stored file | 0008 | done (`scan_crops.test.ts`) |
| The editor reads a crop file and an older scan's data URL | 0008 | done (`mock-photo-tags.spec.ts`) |
| An edit made in 3D shows on the photo | 0004, 0011 | done (`mock-photo-tags.spec.ts`) |
| A deterministic frustum click at a known far-plane centre, from the editor's own camera | 0011 | done (`mock-photo-tags.spec.ts`) |

## One source of truth

A tag is an `EditPatch` in the world file, and only there. The photo viewer, the 3D chip, the Items and Things lists,
the Room map, the inventory route (0005), the Agent MCP (0010) and, in wave 26, the Memory push all read it through
`resolveEdits`. The route and the MCP share one row builder, `buildInventory` (`server/inventory.ts`).
Nothing writes a tag back into a GLB, a sidecar or a `Thing` record: those stay the capture's record (the `server/
pipeline.ts` header keeps detection provenance on glTF nodes, and wave 08 ticket 0009 rejected copying tags into
Things). So "every related asset updates" means every reader re-reads the log, which the editor already does on each
save (`objectEdited`).

## Atlas

This wave's atlas pass. A wave card shows 0 / 10 done, because nothing is merged, and planned diffs sit on:

- the "Multi-scan World Editor" card (World & Viewer): up to 48 frustums of one fixed shape and at most 12 photos,
  none clickable → each frame's own lens with its photo, the Photos tab, "View from here" (0003, 0004, 0011);
- the `FrameObservation` row: read to draw → also projects a thing into the frames that see it (0002);
- the `EditPatch` row: `category` suggested from fourteen room words → Memory's categories; a tag from a photo is the
  same patch; `placedFrom` gains `'editor-photo'` (0001, 0004, 0007);
- the "/worlds CRUD, sharing & patches" card: no inventory request → `GET /worlds/:slug/inventory`, the same rows the
  Agent MCP reads (0005, 0010); keyframes open with the Place's token under sign-in (0009);
- the "GLB scan export" card: crops as data URLs → crops as files (0008).

The memory-push row's diff (a person's tags reach Memory) moved to wave 26's card, with the re-push and approval rule.
Waves 26, 27 and 28 each have a planned card.

## Decisions for the owner (answered 2026-12-08)

1. **The Unity quick-tag menu** is the one that shows the thing's current tag above six categories. The six names are
   still needed: the Unity project was not found on this machine. Until they are sent, the editor keeps Memory's 30
   `ThingType` values with ten offered first (0001). The photo tag editor takes the same layout, current tag above six
   chips, once the names are known (`26-memory-contract/0004`).
   **One menu everywhere** (the owner, later the same day): "All the edit tag on all device scanners and in the server
   tagged object list should all use the same menu with the same groups." That is
   [`27-capture-provenance/0004`](../27-capture-provenance/0004-one-tag-menu-everywhere.md), first in wave 27. It is
   not built here: it changes the phone's and the headset's tag UIs, which need device runs, and the headset panel needs
   a new layout. The shared module, `src/shared/thing-categories.ts`, stays the one source the Unity app must adopt.
2. **Edits after a scan is saved go through the server.** A person edits a saved scan in the server editor. When a
   device updates a saved scan and pushes it again, its edits are collected as proposals for approval, not applied: once
   approved they become the objects' patches, and the record connected to Memory is updated
   (`26-memory-contract/0002` and `/0003`).
3. **Edits don't go back to the phone.** In the owner's words: "Edits don't go back to the phone - they exist in past
   scans saved in the server." This replaces an earlier "yes"; its ticket (`27-capture-provenance/0005`) is withdrawn.
4. **Liam owns Companion Memory.** He is named on `26-memory-contract/0001`, which is to be recorded in CI-engineering.
   No repository by that name is on this machine, so it is drafted in this repo and not filed anywhere.

## Verification (run 2026-12-08)

The rows down to "The commits" ran on the tree based on `03291a3`, before the rebase; the rebase pass is last. What
the rebase onto main had to decide, where main had moved under this wave:

- **0010, the Agent MCP.** main's agent (#334, #335, #348) gives every figure a basis and a confidence, keeps ids
  stable and leaves out guessed things. This wave's inventory rows are laid over its Things rather than replacing them:
  a person's label, category, colours, materials and facts win, a thing a person deleted is gone, and one they placed
  by hand is listed where they put it. A row now carries its facts' sources, so a fact a person set has the basis
  `user`.
- **0009, keyframes.** main (A-03) no longer takes a session from a URL, so a session in `?token=` does not open a
  keyframe; a Place's viewer token still does. The measured depth map main serves beside a photo stays behind a
  session: a Place's token opens the JPEG only.
- **0003 and 0004, the photos.** main signs media URLs with a path-scoped token, so the photo planes and the Photos tab
  ask for a signed URL when they load a photo.

| Check | Result |
| --- | --- |
| `npm run typecheck:server` then `npm run test:server` | pass: 3112 tests, 3091 passed, 0 failed, 21 skipped (includes the 13 new tests) |
| `npx tsc --noEmit` | pass |
| `npm run typecheck:tests` | pass |
| `npm run test:viewport` | pass, 132/132 |
| Playwright, chromium-mock: `mock-photo-tags`, `mock-spatial-editor`, `mock-editor-inventory`, `mock-frame-banner`, `mock-editor-map` | pass, 30/30 |
| The running editor (`cscan-web` rebuilt) against the real Android desk scan | 13 photos listed; photo #0 marks phone, mouse, lamp, keyboard, mousepad, desk, monitor, sticker, paper; "View from here" lines the scan's labels up with the photo |
| 0005: `npm run typecheck:server` then `npm run test:server` again, with `inventory.test.ts` (8) and the inventory cases in `server_core_world_access.test.ts` | pass: 3120 tests, 3099 passed, 0 failed, 21 skipped |
| 0005: `npx tsc --noEmit`, `npm run typecheck:tests`; Playwright `mock-photo-tags`, `mock-editor-inventory`, `mock-spatial-editor` | pass; 15/15 |
| 0005: a server on a copy of this box's `scans/` and `worlds/default.json`, port 8765 | `GET /worlds/default/inventory`: 873 rows in 0.1 s, 722 with photos; the monitor is Electronics, set by a person; its photo pixel lands on it. `?format=csv` downloads `default-inventory.csv` |
| Review pass (0009, 0010, 0011): `npm run typecheck:server` then `npm run test:server`, Node 26.13.1 | pass: 3123 tests, 3102 passed, 0 failed, 21 skipped (the first run caught F-10 in `server_core_requests.test.ts`, the 4D token on a keyframe: fixed in 0009, a token no Place knows gets the gate's 401) |
| Review pass: `npx tsc --noEmit`, `npm run typecheck:tests`; `npm run test:viewport` | pass; 132/132 |
| Review pass: Playwright chromium-mock, `mock-photo-tags` (7, with 0011's three), `mock-spatial-editor`, `mock-editor-inventory`, `mock-frame-banner`, `mock-editor-map`, `mock-editor-homes` | 36 passed, 1 failed; the two serial tests after it did not run. The failure is `mock-editor-homes` "picking a semantic object resolves to the LOD": its `scan-session-test-home-` selector matches no scan uploaded since `server/scan_id.ts` stopped deriving ids from the session. It fails before any code this wave touched runs, and it failed again on its own. Not fixed here |
| Review pass: each of 0011's three specs against the old behaviour | each failed (an object click opened a photo; the closed list was redrawn), then passed with the fix |
| Review pass: `npm run spec:world` (`world-hand-over`) | pass: 67 of 67 steps on 03291a3 with these uncommitted changes; quint 0.34.0, rust backend, seed 0x5ca1ab1e; 10000 × 40-step runs per model, witnesses up to 100000 × 40, 300 traces per model replayed against the code. `QUINT_HOME` seeded with the Rust evaluator v0.8.0 (Linux x86_64, sha256 checked against CI-Agent-Sync `toolchains.yaml`) |
| 0007 and 0008 pass, Node 26.13.1: `npm run typecheck:server` then `npm run test:server` | pass: 3129 tests, 3108 passed, 0 failed, 21 skipped (with `scan_crops.test.ts`, 5, and 0007's validator case) |
| 0007 and 0008: `npx tsc --noEmit`, `npm run typecheck:tests` | pass |
| 0007 and 0008: `npm run test:editor:pick` (with `photo_tag_ray.test.ts`, 5), `npm run test:crops` (3), `npm run test:wave` | pass; 3/3; 2904/2904 |
| 0007 and 0008: Playwright chromium-mock, `mock-photo-tags` (10, with 0007's two and the crop-from-either-shape case), `mock-spatial-editor`, `mock-editor-inventory`, `mock-frame-banner`, `mock-editor-map`, `mock-editor-homes` | 39 passed, 1 failed, 2 did not run: the same `mock-editor-homes` stale selector. Its fix, d6011c9 on `refs/heads/claude/stoic-neumann-831ff2` (not merged here), run from a temporary copy against this tree: 6/6, so its uploads go through wave 25's `/upload-scan` |
| 0007 and 0008: `QUINT_HOME=~/.cache/spec-tools/quint-0.34.0 npm run spec:world` | pass: 67 of 67 steps in 127.5 s, on 03291a3 with these changes; quint 0.34.0, rust backend, seed 0x5ca1ab1e, the same bounds as above |
| 0007 and 0008: `cscan-server` and `cscan-web` restarted (18:12 and 18:13), `dist/` rebuilt | both active, with `cscan-gdino`; the build carries 0007's new-tag marker and the exporter's `crop:` parts; `GET /scans/<scan>.crops/<id>.jpg` gives 404 for a crop that is not there and 400 for a `.png` |
| The first commits (a local branch on `03291a3`, not pushed): the server commit alone in a worktree | `npx tsc --noEmit` and `npm run typecheck:server` pass; `scan_crops`, `inventory` and `patch_validate` tests 69/69. The editor commit and the two docs commits after it bring the tree to the one checked above |
| Rebase onto main at `a65547f` (branch `feat/wave-25-photo-tags-and-inventory`: its server, editor, docs and tickets commits), Node 26.13.1: `npm run typecheck:server` then `npm run test:server` | 3559 tests, 3525 passed, 10 failed, 24 skipped. The 10 are all in `floor_plan_server.test.ts`, whose floor-plan jobs never settle in its 45 s; the same 10 fail on a clean worktree of `a65547f` on this machine, so they are main's here, not this wave's |
| Rebase: `npx tsc --noEmit`, `npm run typecheck:tests`, `npm run test:viewport`, `npm run test:editor:pick`, `npm run test:crops` | pass; 132/132; 13/13; 3/3 |
| Rebase: Playwright chromium-mock, `mock-photo-tags`, `mock-spatial-editor`, `mock-editor-inventory`, `mock-frame-banner`, `mock-editor-map`, `mock-editor-homes` | 43/43 |
| Rebase: `QUINT_HOME=~/.cache/spec-tools/quint-0.34.0 npm run spec:world` | pass: 67 of 67 steps in 126.7 s on the tickets commit; quint 0.34.0, rust backend, seed 0x5ca1ab1e, 10000 x 40 steps per model |
| Before pushing: the rest of `npm run verify` (its 114 other steps; `typecheck:server` and `test:server` are above) | 111 pass. `tsc --noEmit` passes through npx (127 only outside npm). `test:quarantine` flags only files under `.claude/worktrees/`, another session's checkout inside this folder, which its walk does not skip. `test:measure-area` failed on its check of `viewer.ts`'s source, and that showed a real fault: the frustums' invisible pick targets were in reach of the Add object tool and both measure tools, so a point or a new object could land on a photo's far plane. They are on their own Three.js layer now, which only the photo pick tests, and the area tool treats the frustum layer as an overlay; its new test fails without that. 42/42 after, and the six editor mock specs 43/43 |
| Before pushing: `spec:gimbal`, `spec:links`, `ble-link-state` | 31 of 31 steps; 24 of 24; 1/1. `spec:sign` (`gimbal-correction-sign`) did not run: Dafny is not installed on this machine. It covers `subsystems/osmo-ble/protocol/control.mjs`, which this wave does not touch |

One real edit was saved through the photo tag editor during the demo: the monitor's category set to Electronics, patch
`patch-1796762598279-7fcffa49` in `worlds/default.json` (stored lowercase, `electronics`, by the existing facts rule;
`thingCategoryFor` reads it back as Memory's spelling). "Scan's category" on the same tag clears it.

Not checked: a phone or the Galaxy Tab S9 Ultra, a Unity build, a Companion Memory server, a trained splat (none on this
box, so tags over a splat render rest on `splat-align`'s transform, not on a run). 0007's acceptance on the real desk
scan was not run, because it saves a tag into the real Place; its mock spec places one on a fixture. 0008 has not seen a
real phone's autosave.

Run them again:

```bash
npm run typecheck:server && npm run test:server
```

```bash
npm run typecheck:tests && npx tsc --noEmit
```

```bash
CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium-browser TEST_BOX_PROJECTS=chromium-mock node scripts/test-box.mjs tests/mock-photo-tags.spec.ts --workers=1 --retries=0
```

```bash
npm run test:editor:pick && npm run test:crops
```
