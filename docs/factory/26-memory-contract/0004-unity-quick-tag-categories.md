> **Type:** Frontend
> **Wave:** 26-memory-contract
> **Branch:** `feat/quick-tag-six`
> **Commit style:** `feat(categories): summary`
> **Design:** the Unity scan UI's quick-tag menu
> **Dependencies:** the six category names from the owner

## Goal

The editor's photo tag editor offers what the Unity quick-tag menu offers: the thing's current tag above six
categories. Each of the six is one of Memory's, so a tag set on the headset and one set in the editor file a thing the
same way.

## Non-goals

- Do not drop the other 24 categories: "More categories…" keeps all 30.

## Pinned conventions

- **ADR 0001:** `QUICK_THING_CATEGORIES` in `src/shared/thing-categories.ts` becomes the six, in the menu's order. It
  is the list every tag menu shows first, on every scanner and in the editor (`27-capture-provenance/0004`).
- If a Unity name is not one of the 30, it is mapped with `thingCategoryFor`'s synonyms or raised with the Memory owners
  (0001). It is never added as a 31st category.

## Open questions & answers

- Q: The six names? — OPEN. The Unity project is not on this machine, in a sibling repo or in this repo's history. Ask
  the owner for the names or the project.

## Files impacted

- Changed: `src/shared/thing-categories.ts`, `src/viewer/photo-inventory.ts` (the current tag above the six chips)

## Schema required

None.

## Definition of Done

- [ ] The six chips are the Unity menu's, in its order, under the current tag.

## Tests

- [ ] `thing_categories.test.ts`: each of the six is one of the 30, unchanged by `thingCategoryFor`.
- [ ] `mock-photo-tags.spec.ts`: the current tag shows above six chips.

## Acceptance Criteria

- [ ] Side by side with the Unity menu on the headset, the same six in the same order.

## Risks / potential issues

- **Risk:** the Unity menu uses names Memory does not have. — **Mitigation:** 0001 decides, before this ticket maps them.

## Subtasks

1. [ ] Get the six. 2. [ ] The list. 3. [ ] The layout. 4. [ ] Tests.
