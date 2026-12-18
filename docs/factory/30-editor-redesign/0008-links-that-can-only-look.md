# 30-editor-redesign / 0008: a link that can only look, or comment, says so

> **Type:** Frontend
> **Wave:** 30-editor-redesign
> **Branch:** `feat/editor-8-roles`
> **Commit style:** `type(scope): summary`
> **Design:** the owner's editor review of 2026-12-17, fault 6 and "People you share it with"
> **Dependencies:** 0007

## Goal

Somebody who opens a link that can only look sees the place and nothing they would be refused. The top bar says **Can look**
or **Can comment**.

## Non-goals

- Do not change what a role may do. The server decides that and still refuses a save from a link that can only look.
- Do not change the phone's own pages of a place. They leave such controls out since wave 29.

## Pinned conventions

- ADR 0001: the role is the server's `MemberRole` and the words are the phone's (`SHARED_ROLE_WORDS`). No new field, no new
  route and no setting.
- One place in the page knows what this person may do (`src/viewer/place-role.ts`): `edit`, `comment` or `look`.
- A control that only an editor has carries `data-edit`. One rule hides them. What script draws asks `canEdit()`.
- What can't be done is left out, not greyed out.

## Before implementation

`GET /worlds/<slug>/share` in `server/main.ts`: it answers an editor with the links. Anybody else gets 403 and their
role. A world read with a link blanks the other members' tokens, so the page knows its role before that answer comes.

## Open questions & answers

- Q: What does a server get that doesn't say? A: the benefit of the doubt. The page leaves everything in, as before. A
  save is refused then. (2026-12-17)
- Q: Somebody is signed in and opens a link that can only look? A: their account counts, because the server lets them save.
  (2026-12-17)
- Q: The details of a thing, when there is no form to read them in? A: they are written out under More details: category,
  colour, size, weight, value, its own fields and its notes. (2026-12-17)
- Q: Scan results, whose buttons lead to the floor plan, the splat tools and the jobs? A: the results stay, those three
  buttons go. (2026-12-17)
- Q: What could be made from a scan, to somebody who can't make it? A: only what is made already, as "Made from this scan".
  (2026-12-17)

## Files impacted

`src/viewer/place-role.ts` (new), `src/viewer/viewer.ts`, `viewer.html`, `public/styles/app.css`, `src/viewer/home-panel.ts`,
`src/viewer/picked-panel-model.ts`, `src/viewer/object-details.ts`, `src/viewer/map-plane-panel.ts`,
`src/viewer/room-view.ts` (the phone's 3D view), `src/viewer/scan-results.ts`.

## Schema required

None.

## Definition of Done

- [x] From a link that can only look there is no Move, Add a thing, Rename, Remove, Line up, Scan, Share, Place settings or
  Save on any page of either panel. The keys for them do nothing
- [x] Plan, Find, Measure, Show, Recenter, the photos and Download stay
- [x] A link that can comment writes notes
- [x] **Sign in** stands where Account is for somebody who hasn't
- [x] An editor's link and a signed-in account see no pill and miss nothing
- [x] The phone's 3D view leaves the same things out

## Tests

- [x] `tests/unit/node/place_role.test.ts`: what each answer of the server lets somebody do
- [x] `tests/unit/node/picked_panel.test.ts`, `footprint_view.test.ts`: the panels and the phone's sheet
- [x] `tests/mock-editor-roles.spec.ts`: each page of the panels at 1280 x 600, 1536 x 649 and 1920 x 1080, with no request
  that writes

## Acceptance Criteria

Open Share, copy the **Can look** link and open it in a private window. The top bar says **Can look** and there is nothing to
press that answers "couldn't save".
