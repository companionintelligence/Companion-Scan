> **Type:** Frontend
> **Wave:** 25-photo-tags-and-inventory
> **Branch:** `feat/photo-tags-and-inventory`
> **Commit style:** `feat(editor): summary`
> **Design:** this ticket is the spec
> **Dependencies:** 0001, 0002, 0003

## Goal

An inventory of the photos each scan was captured from: where each was taken, and the things it shows. Each thing is
marked on the photo, and its name and Companion Memory category can be changed there, through the same save as the 3D
view, so every place the tag is shown changes with it.

## Non-goals

- Do not add a write path: the photo viewer saves through `saveObjectFields` only.
- Do not place a new tag by clicking the photo (0007).
- Do not edit the Edit tab's semantic class (`EditPatch.category`, `SEMANTIC_TAGS`) from the photo.

## Pinned conventions

- **ADR 0001:** a tag is the object's `label` and its `category` fact, saved as an `EditPatch` (`POST
  /worlds/:slug/patches`) by `saveObjectFields` (`src/viewer/viewer.ts`), the editor's one write path. Its
  `objectEdited` redraws the chip, inspector, Items, Things and Room map, and now the Photos tab. No new type, route or
  store. Quick labels are `LABEL_CHOICES` (`src/viewer/xr-world-model.ts`), the phone Tag sheet's and headset panel's
  list.
- Module: `src/viewer/photo-inventory.ts`, bound to the editor through a host object (scans, objects, save, select,
  view from, frame shown, photo opacity). Markup: a Photos tab after Things in `viewer.html`, and `#photo-viewer` in
  the viewport.
- The list follows the selected scan (every scan with none selected); a filter matches a name or a category;
  "Photos of this" (or a 3D pick while the tab is open) narrows it to the photos that see one thing, best view first.
- Per photo: Place-frame position (the scan root's placement applied), heading (`cameraHeadingDeg`), seconds from the
  session's first frame, epoch when above 0, image size.
- A thing with no category shows the one its name implies, marked `?`, and the editor offers it first with a dashed
  outline: one click sets it.
- Saves: rename and quick label → `{ label }`; category → `{ facts: { category } }`; "Scan's category" →
  `{ facts: { category: null } }`.

## Before implementation

- `saveObjectFields`, `objectEdited`, `stableObjectId`, `objectNodesOf`, `nodeFacts`, `switchSidebarTab`.

## Open questions & answers

- Q: Which id does a photo edit name? — A: the editor's own target id for the node (`stableObjectId`, e.g.
  `<scanId>:monitor_001:lod`), the id a 3D edit names, so both are one object to the patch replay (the spec asserts it).
- Q: Should the list show all 982 photos of a large Place? — A: only the selected scan's when one is selected (seen in
  the first demo run, 2026-12-08).
- Q: Write a live patch during the demo? — A: one: the newest Android scan's monitor, category Electronics
  (`patch-1796762598279-7fcffa49` in `worlds/default.json`). "Scan's category" on the photo takes it back out.

## Files impacted

- New: `src/viewer/photo-inventory.ts`, `tests/mock-photo-tags.spec.ts`
- Changed: `src/viewer/viewer.ts`, `viewer.html`

## Schema required

None.

## Definition of Done

- [x] Photos tab: per scan, a card per photo with the things it shows.
- [x] Photo viewer: markers, tag list, editor (name, quick tags, category), View from here, opacity, previous/next.
- [x] Every edit goes through `saveObjectFields` and redraws the Photos tab.

## Tests

- [x] `tests/mock-photo-tags.spec.ts`: the card and the marker at the principal point; a category saved on the photo is
  one patch on the editor's target id, shown again after a reload; a quick label renames the 3D label and the Items row;
  Photos of this narrows the list.
- [x] An edit made in 3D shows on the photos: renamed in the Edit tab, the name is on the photo card when the tab opens
  (0011).
- [x] The review fixes (0011): a far plane behind an object no longer takes its click, the closed tab is not redrawn,
  and the tag editor says whose category it shows.

```
node scripts/test-box.mjs tests/mock-photo-tags.spec.ts --workers=1 --retries=0
npm run typecheck:tests
npm run test:viewport
```

## Acceptance Criteria

- [x] On the running editor, the newest Android scan lists 13 photos; photo #0 marks phone, mouse, lamp, keyboard,
  mousepad, desk, monitor, sticker, paper on those objects; a category set there is saved (200) and shown.
- [ ] Tried on the demo tablet (Galaxy Tab S9 Ultra). Its MCP connection was refused in this session.

## Risks / potential issues

- **Risk:** the tab draws a card per photo; a Place with thousands of frames is a long list. — **Mitigation:** the
  list follows the selected scan, images load lazily, and the tab redraws only while open.
- **Risk:** a marker for a thing hidden behind another. — **Mitigation:** depth-sorted; 0002's non-goal.
- **Risk:** the panel covers the bottom-left HUD while open. — **Mitigation:** it closes with ×; chosen so nothing draws
  over the photo.

## Subtasks

1. [x] Module and markup.
2. [x] Wire into the editor's save, selection and tab switch.
3. [x] Spec.
4. [ ] Tablet check.
