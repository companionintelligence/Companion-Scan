> **Type:** Frontend
> **Wave:** 25-photo-tags-and-inventory
> **Branch:** `fix/photo-tag-review`
> **Commit style:** `fix(editor): summary`
> **Design:** this ticket is the spec
> **Dependencies:** 0003, 0004

## Goal

Three defects a review of 0003 and 0004 found, each fixed with a test that fails without the fix.

1. **A click on an object opened a photo.** `openPhotoAt` ran before `editor.pick` and took the click on any hit on a
   frustum's pick mesh, nearer or farther than the object. Frustums are on by default, so a far plane behind a chair took
   the chair's click.
2. **The Photos list was rebuilt with its tab closed.** `photoInventory.refresh()` ran on every edit and every layer
   load. It projects every object into every photo and builds a card per photo.
3. **The photo editor could not tell whose category it showed.** `photoObjects` dropped `nodeFacts(node).sources`, so
   "Scan's category", which takes a person's category back out, also showed when the category was the scan's own and
   there was nothing to take out.

## Non-goals

- No change to what a pick selects among objects. The rule in `SceneEditor` stays.

## Pinned conventions

- **ADR 0001:** reuses `SceneEditor`'s pick rule. `hitAt` is `pick` without selecting, and it returns the distance.
  `pick` calls it. Reuses the facts sources the Edit tab already reads (`nodeFacts`).
- The nearer of the photo hit and the object hit takes the click. The frustum and photo groups are passed through by
  every pick, as the gizmo is.
- `PhotoInventoryHost.listShown()` decides whether the list is drawn. The open photo is drawn whenever it is open.
- `PhotoObject.categorySource` is the fact's source. Only `'user'` shows "Scan's category". The tag editor says "Set by
  a person" or "From the scan".
- The photo viewer's ‹ › × buttons get `aria-label`s, since a glyph is not a name.

## Files impacted

- Changed: `src/viewer/editor.ts` (`hitAt`, `PickExclusions`), `src/viewer/viewer.ts` (the canvas click,
  `photoHitAt`, `photosTabOpen`, `photoObjects`, the `lookFrom` test hook), `src/viewer/photo-inventory.ts`
- Tests: `tests/mock-photo-tags.spec.ts`

## Schema required

None.

## Definition of Done

- [x] Each fix has a chromium-mock test. Each test was run against the old behaviour and failed there.

## Tests

- [x] "a click on an object with a photo's far plane behind it selects the object; a far plane alone opens its photo":
  the pixels come from the editor's own camera (`lookFrom`, `viewPixelOf`). The second click is the deterministic
  frustum click at a known far-plane centre.
- [x] "an edit made with the Photos tab closed leaves its list alone, and opening the tab shows the edit". This also
  covers an edit made in 3D showing on the photos.
- [x] "the photo says whose category it is, and only a person's can be taken back out".

```
CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium-browser TEST_BOX_PROJECTS=chromium-mock node scripts/test-box.mjs tests/mock-photo-tags.spec.ts --workers=1 --retries=0
```

## Acceptance Criteria

- [ ] On the Android desk scan with frustums on, a click on the monitor selects it, and a click on an empty far plane
  opens that photo.

## Risks / potential issues

- **Risk:** the frustum pick mesh no longer blocks a pick, so a click through a photo plane reaches an object behind it.
  — **Mitigation:** intended. A photo plane is see-through at the editor's default opacity.

## Subtasks

1. [x] Click priority. 2. [x] Closed-tab redraw. 3. [x] Category source. 4. [x] Tests.
