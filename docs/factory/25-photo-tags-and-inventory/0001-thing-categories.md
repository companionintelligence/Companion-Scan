> **Type:** Frontend (shared module)
> **Wave:** 25-photo-tags-and-inventory
> **Branch:** `feat/photo-tags-and-inventory`
> **Commit style:** `feat(things): summary`
> **Design:** this ticket is the spec
> **Dependencies:** None

## Goal

One list of things categories, Companion Memory's own, that the editor's quick tags and its details form offer, and
one function that reads this repo's many category and label words as one of them.

## Non-goals

- Do not change what the scanner writes into a capture (`defaultCategoryForTag`, `src/shared/scene-labels.ts`): its
  lowercase words stay. Changing stored data waits for the owner (README, decision 1).
- Do not change the facts rule that stores `category` folded to lowercase (`src/shared/object-facts.ts`, `text('category', …, true)` and the patch check's `case 'category'`).
- Do not replace `SEMANTIC_TAGS` (the Edit tab's semantic class, `EditPatch.category`): it is a different field.
- Do not add a validation list on the server: Memory's own column is free text.

## Pinned conventions

- **ADR 0001:** extends `ObjectFacts.category` (`src/world/types.ts`), which the editor already sets through an
  `EditPatch` (`facts.category`) and the Memory push already sends (`factsToMemoryProperties`, `server/memory_push.ts`).
  No new field, no env var, no route. Searched: `THING_CATEGORIES`, `ThingCategory`, `QuickTag`, "quick tag" in this repo
  and every repo under `~/devel/` (none); the seven vocabularies listed in the README (none is Memory's).
- **The list:** CI-Server `backend/apps/api/src/common/constants.ts:55-86`, `enum ThingType`, all 30 values, verbatim
  and in order.
- **Where it lives:** `src/shared/thing-categories.ts`, import-free, so the server can use it in 0005 and 0006.
- **Lookup:** `thingCategoryFor(word)` folds case, `_`/`-` and accents; a Memory category in any spelling, a lowercase
  category of this repo, or an object word maps; a multi-word label maps by its last word; a plain `s` plural maps by
  its singular; anything else is null. A word with no clear Memory category (`lighting`, `fixture`, `plant`, `lamp`,
  `door`, `window`, room structure) is null, not a guess.
- **Details form:** `CATEGORY_SUGGESTIONS` (`src/viewer/object-details.ts`) is `THING_CATEGORIES`.

## Before implementation

- `src/shared/scene-labels.ts` `defaultCategoryForTag`; `src/viewer/object-details.ts` `CATEGORY_SUGGESTIONS`;
  `src/shared/object-facts.ts` (how `category` is cleaned); CI-Server's `ThingType`.

## Open questions & answers

- Q: Which list is the Unity scan UI's quick-tag menu? — A (owner, 2026-12-08): the menu that shows the current tag
  above six categories. Its six names are still OPEN: `unity/aura-scanner/` is a scaffold with no tag UI, and `gh` was
  not signed in, so the org's other repos could not be searched. When they arrive, `QUICK_THING_CATEGORIES` becomes
  those six (each must be a `ThingType` value, or the mapping says which) and the photo tag editor shows the current tag
  above them.
- Q: Should a lamp be `Decorations and Home Décor` or `Furniture`? — A: neither until the owner says; Memory has no
  lighting category, and a guess would be stored as if a person chose it. It maps to null (decided while building, 2026-12-08).
- Q: The server stored `Electronics` as `electronics`. A bug? — A: no, the facts rule folds `category` to lowercase on
  every write. `thingCategoryFor` reads it back as `Electronics`; 0006 sends Memory's spelling. Seen in the live demo,
  2026-12-08.

## Files impacted

- New: `src/shared/thing-categories.ts`, `tests/unit/server/thing_categories.test.ts`
- Changed: `src/viewer/object-details.ts` (`CATEGORY_SUGGESTIONS`), `src/viewer/object-details-panel.ts` (placeholder text)

## Schema required

None. `ObjectFacts.category` is unchanged (text, stored lowercase).

## Definition of Done

- [x] `THING_CATEGORIES` is `ThingType`, 30 values.
- [x] The details form suggests the same list.
- [x] `thingCategoryFor` maps the repo's words and returns null for the unmapped ones.

## Tests

- [x] `thing_categories.test.ts`: the list's size, spelling and order ends; the quick list is a subset; the details form
  suggests the same list; the scanner's words, labels, plurals and multi-word labels map; unmapped words give null.

```
npm run test:server
npm run typecheck:server
npx tsc --noEmit
```

## Acceptance Criteria

- [x] A thing tagged on a photo with a Memory category shows that category again after a reload (0004's spec).
- [ ] The owner has confirmed the list against the Unity quick-tag menu.

## Risks / potential issues

- **Risk:** CI-Server's `ThingType` changes and this copy drifts. — **Mitigation:** the test pins the count and the
  ends; a change shows as a failing test once someone updates one side. A shared package would be better once Memory
  publishes one.
- **Risk:** old captures say `furniture`, new edits say `Furniture` (stored as `furniture`). — **Mitigation:** both are
  the same word once folded, and every reader goes through `thingCategoryFor`.

## Subtasks

1. [x] Write the module and its test.
2. [x] Point the details form at it.
3. [ ] Confirm the list with the owner (Unity menu).
