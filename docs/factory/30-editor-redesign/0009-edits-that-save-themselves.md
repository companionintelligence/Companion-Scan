# 30-editor-redesign / 0009: edits save themselves, with Undo

> **Type:** Frontend + Server
> **Wave:** 30-editor-redesign
> **Branch:** `feat/editor-9-edits`
> **Commit style:** `type(scope): summary`
> **Design:** the owner's editor review of 2026-12-17, decision 3
> **Dependencies:** 0005, 0008

## Goal

What you change in the editor is saved when you leave the field, as on the phone. **Undo** takes it back. The nine Save
buttons go. A change that doesn't reach the server is sent again by itself and the top bar says it isn't saved.

## Non-goals

- No Redo.
- Undo reaches back over this window's own changes, up to fifty of them. Somebody else's are in History.
- Nothing is kept over a reload. The browser still asks before you leave with a change that isn't saved.
- Deleting a scan, a room or a place still asks first and has no Undo.

## Pinned conventions

- ADR 0001: the same patches, the same `PendingSaves` queue (`src/viewer/editor.ts`) and the same Undo stack
  (`src/viewer/object-undo.ts`). No new field, route or setting. `POST /worlds/<slug>/patches/revert` takes one more scope.
- A field on the page saves itself when it is left. A mode or a form that is opened has its own end: **Done** in Move and
  Line up, **Save** in the Rename dialog.
- **Save as approximate** and **Confirm location and heading** stay. They are two answers to one question. One of them
  moves every scan in the place. So does Spatial authoring's Save, which sends a file's worth of changes.
- The planned spec `unsaved-work-leave-guard` states the rule for leaving: with a change that is waiting, on its way or
  refused the browser asks. With none it never does. A refused change is never sent again without a new one.

## Before implementation

`planObjectRevert` in `src/world/object-revert.ts`, `PendingSaves` in `src/viewer/editor.ts`, `saveProjectHierarchy` and
`openScanDetailsForm` in `src/viewer/viewer.ts`, `PUT /projects/<id>` and `POST /worlds/<slug>/scans/<id>/details` in
`server/main.ts`.

## Open questions & answers

- Q: What did Undo not reach? A: an edit of a thing that is matched over several scans. The server refused it and the button
  said so. It now goes back in every scan the thing is in. (2026-12-18)
- Q: And what the server keeps no patches of, such as the place's name? A: the page saves what was there before. (2026-12-18)
- Q: Two people in the same field? A: a place's fields are sent on top of what the other saved, each by itself. A scan's
  name or notes that both changed asks **Use yours** or **Keep theirs**. (2026-12-18)
- Q: When is a failed save sent again? A: after 2, 5, 15, 30 and then every 60 seconds. It goes at once when the network or
  the server is back or **Try again** is pressed. (2026-12-18)

## Files impacted

`src/world/object-revert.ts` (the server's route reads it), `src/viewer/object-undo.ts`, `src/viewer/save-retry.ts` (new),
`src/viewer/viewer.ts`, `src/viewer/object-details-panel.ts`, `src/viewer/object-fields-panel.ts`,
`src/viewer/tool-strips.ts`, `viewer.html`.

## Schema required

None. A revert patch can have scope `thing`, which patches have had since ADR 0001's things.

## Definition of Done

- [x] A thing's note, details and own fields, the place's name, kind and what it is part of and a scan's room, name and
  notes are saved when they are left
- [x] Save in the top bar, Save details, Discard, the note's Save, Save Place structure and the scan form's Save are gone
- [x] Undo names what it takes back. It takes back each of those, a room's name and the place's address
- [x] What can't be read stays as typed, is marked and isn't sent
- [x] A change that didn't arrive is sent again by itself. The top bar says **Not saved. Try again** until it has
- [x] A refused one says why and isn't sent again
- [x] What Fill with AI proposes is kept or dropped by the person
- [x] Renaming the place changes its name in the top bar at once
- [x] A scan can be put in a room that has no scan yet
- [x] The scale bar says the same from every side of a room
- [x] A room's floor on the plan comes from the scan's full file once its preview has gone

## Tests

- [x] `tests/unit/node/object_revert.test.ts`, `object_undo.test.ts`: the undo of a thing's edit over two scans
- [x] `tests/unit/server/patch_routes.test.ts`: the same over the route, with a newer name and a thing that is gone
- [x] `tests/unit/node/save_retry.test.ts`: the waits and when there is nothing to send
- [x] `tests/mock-editor-saves.spec.ts`: each field and its Undo at 1280 x 600, 1536 x 649 and 1920 x 1080, two people in one
  scan's notes, a server that is down, one that refuses and leaving the page

## Acceptance Criteria

Open a thing, type a weight and press Tab. Reload: it is there. Change the weight and press **Undo**: the first one is back.
Stop the server, change the brand, start it again: within a minute the top bar stops saying **Not saved**.
