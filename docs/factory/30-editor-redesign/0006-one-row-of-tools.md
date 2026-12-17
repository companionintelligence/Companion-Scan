# 30-editor-redesign / 0006: one row of tools, Show and the top bar's menus

> **Type:** Frontend
> **Wave:** 30-editor-redesign
> **Branch:** `feat/editor-6-tools`
> **Commit style:** `type(scope): summary`
> **Design:** the owner's editor review of 2026-12-17, faults 4, 5, 7, 8, 9 and 11
> **Dependencies:** 0005

## Goal

One row over the foot of the view has every tool: Plan, Measure, Add a thing, Show and Recenter. Show is the only place
that decides what is drawn. The top bar has the place, Find a thing, what the server is making, Help, Account and Share.
The page is called Companion Scan Editor.

## Non-goals

- Do not restyle what stays as it is. 0007 does.
- Do not hide a control from somebody whose link can only look. 0008 does.
- Do not change when an edit is saved. 0009 does. One Save and one Undo are in the top bar, there only while they have
  something to do.

## Pinned conventions

- ADR 0001: Share is the phone's sheet (`src/ui/fp/share.ts`) and a room's and a thing's words are the phone's. Walls, doors and windows on
  Plan come from the phone's plan (`scanPlan`, `src/viewer/schematic-map.ts`).
- The phone app's pages of `viewer.html` keep their own Show sheet and their own choice of room. Nothing of the row or of
  the top bar is on them.
- Plan is the same scene from straight above and not a drawing beside it, so picking, measuring, moving and adding work on
  it without a second copy of the code.
- What the old menus stored on a device is read once and laid over Show's switches.

## Before implementation

`src/viewer/view-menu.ts`, `share-menu.ts`, `map-panel.ts`, `device-entry.ts`, `desktop-nav.ts` and `#tool-dock` in
`viewer.html` as they were at 0005, `src/viewer/room-view.ts` for the phone's Show.

## Open questions & answers

- Q: What becomes of the Room map? A: Plan takes its place. The old window was a second drawing in which a thing could be
  picked but not moved or measured. (2026-12-17)
- Q: How high is Plan's cut? A: 2 m over the floor of the room on screen, which is above the furniture and under a ceiling. (2026-12-17)
- Q: Where do Points, Mesh, Cloud, Labels and Bounds go? A: the first three are one choice in Show (3D dots, 3D model or
  Photo-real) and the last two are switches under it. (2026-12-17)
- Q: A look that isn't there? A: it stays in the list, off, with the reason under it: not made yet, being made, didn't
  build or too big for a browser. (2026-12-17)
- Q: What does a scan in no room go by? A: its own name, in the jobs line as in Show. (2026-12-17)
- Q: An empty place? A: the row is away apart from Show, whose More layers opens a splat from a file or a link. (2026-12-17)
- Q: Help and Account in a narrow window? A: behind More, under 1100 px. (2026-12-17)
- Q: The bar of views that came to `main` meanwhile (3D space, Objects, Floor plan, Timeline, Visual layer, 4D playback, NeRF
  views, Explore 3D rooms)? A: the first four are Plan, the Things list and the Scans list, so their buttons go. Visual layer
  is **One layer alone** in Show, with its dot size, its cutaway and the 4D playback. NeRF views is **Rendered views** on the
  scan's page, next to Scan results. Explore 3D rooms and Open a room file are under the place's name. (2026-12-17)

## Files impacted

New: `src/viewer/show-menu.ts`, `src/viewer/plan-view.ts`, `src/viewer/tool-strips.ts`, `src/viewer/find-box.ts`,
`src/viewer/jobs-line.ts`, `src/viewer/dot-colour.ts`, `src/viewer/view-ray.ts`, `src/viewer/agents-link.ts`,
`tests/mock-editor-tools.spec.ts`, `tests/unit/node/editor_tools.test.ts`.

Removed: `src/viewer/view-menu.ts`, `src/viewer/share-menu.ts`, `src/viewer/map-panel.ts`, `src/viewer/device-entry.ts`,
`src/viewer/desktop-nav.ts`, `tests/unit/node/view_layers.test.ts`, `tests/unit/node/device_entry.test.ts`,
`tests/unit/node/editor_help.test.ts`.

Changed: `viewer.html`, `src/viewer/viewer.ts`, `src/viewer/measure.ts`, `src/viewer/measure-area-tool.ts`,
`src/viewer/add-object-tool.ts`, `src/viewer/editor-layout.ts`, `src/ui/fp/share.ts`, `public/styles/app.css`, the guides
under `docs/product/` and `docs/pipelines/` and the specs that went through the old menus.

## Schema required

None.

## Definition of Done

- [x] One row of tools, with a strip that says what to click next while one is on
- [x] Show has every switch of the View menu, of the layer list and of the buttons over the view, each once
- [x] Plan looks straight down with the ceiling cut away and things can be picked, measured, moved and added on it
- [x] Find a thing looks in every room
- [x] What the server is making is one line, with the reason when something didn't build
- [x] Share is the phone's sheet
- [x] The old menus, the Room map, the counts on the top bar and their styles are gone

## Tests

- [x] `tests/mock-editor-tools.spec.ts`: each tool, Show, Find, Share and the jobs line
- [x] `tests/mock-editor-panel-reach.spec.ts`: the wheel, Tab and a finger reach every control of Show and of the menus
- [x] `tests/mock-editor-controls.spec.ts`: the list of the 359 controls
- [x] `tests/unit/node/editor_tools.test.ts`

## Acceptance Criteria

In the sample home Plan shows the walls and the sofa from above and a second press brings the view back where it was.
Measure says the distance after two clicks. Show turns the names off and says why photo-real can't be shown. `sofa` in
Find a thing goes to the sofa.
