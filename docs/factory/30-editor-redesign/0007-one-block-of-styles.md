# 30-editor-redesign / 0007: one block of styles, on the redesign's tokens

> **Type:** Frontend
> **Wave:** 30-editor-redesign
> **Branch:** `feat/editor-7-styles`
> **Commit style:** `type(scope): summary`
> **Design:** the owner's editor review of 2026-12-17, fault 14 and "Colours and type"
> **Dependencies:** 0006

## Goal

Everything the editor draws is styled in one part of `public/styles/app.css`, on the tokens the phone app uses. The mint is
gone from the editor and from the dialogs it shares with the phone app. So is every rule nothing uses.

## Non-goals

- Do not change what a control does or where it is.
- Do not restyle the pages that are not the editor: the agents page, the headset pages, the QR scanner and the smoke test keep
  their own look. So do the marks the phone draws over its camera (`src/world/origin-decal.ts`, `anchor-marker.ts`).
- Do not hide a control from somebody whose link can only look. 0008 does.

## Pinned conventions

- ADR 0001: the tokens are `--scan-*` and the canon's, defined once for `.page-scan` and `.page-viewer`. The editor adds its
  type sizes (`--ed-name` to `--ed-label`) and no colour.
- A button, a field, a row, a fold and a line of small print have one class each (`ed-btn`, `ci-input`, `ed-row`,
  `ed-fold`, `ed-say`), in the page and in what script draws.
- Names that script or a test looks up (`scan-item`, `scan-name`, `scan-status`, `scan-dirty`) stay.

## Before implementation

The three blocks of editor styles as they were at 0006: `TOKENS: viewer` to `COMPONENT: map-plane`, "Editor: fingers, short
screens and notches" and "The editor (wave 30)". `tests/unit/server/editor_text_targets.test.ts` for the floors of text
and targets.

## Open questions & answers

- Q: How small may text be? A: 13 px with a mouse and 14 px on a touch screen, as the design says. The N on the compass is the
  one exception and the test names it. (2026-12-17)
- Q: What does a scan go by in the list? A: when it was made, as on its own panel. `room-scan-2026-12-16T08-44-33` is its
  file's name and stays under Name and notes. A name somebody gave it wins. (2026-12-17)
- Q: The colours of the 3D helpers? A: the map's grid, the boxes of things found in a splat and the outlines on a map go to
  sage with the rest. (2026-12-17)
- Q: The pictures in the guides? A: the editor's old ones are deleted. The browser tests take new ones for
  `docs/ui-flow/desktop/`. The README shows a made-up home. (2026-12-17)

## Files impacted

`public/styles/app.css`, `viewer.html`, `src/viewer/viewer.ts` and the modules that draw into it (`scan-health-panel.ts`,
`register-proposal.ts`, `scan-layers-panel.ts`, `stitch-tools.ts`, `move-mode.ts`, `geomap.ts`, `livefeed.ts`,
`phone-server.ts`, `scanner-share.ts`, `places.ts`, `object-prompt.ts`), `src/viewer/picked-panel-model.ts`, the guides with pictures of the
editor and the tests that read the old names.

## Schema required

None.

## Definition of Done

- [x] One block and no other rule for `.page-viewer` but the phone's 3D view and the headset's preview
- [x] No mint and none of the old names (`vu-*`, `job-btn`, `layer-tool`, `edit-section`) in the page or its styles
- [x] No text under 13 px, or 14 px on a touch screen
- [x] A button is 48 px on a touch screen and a field 44 px
- [x] What has the `hidden` attribute is hidden, by one rule in place of nineteen that missed five elements
- [x] On a phone the map dialog has its map over its form, where the map was 76 px wide
- [x] The places' map opens under the top bar, a place that can't be read stops saying "Loading rooms…"

## Tests

- [x] `tests/unit/server/editor_text_targets.test.ts`: sizes, targets and colours of the block
- [x] `tests/unit/node/wp-stylesheet-cascade.test.ts`, `viewport_zoom.test.ts`
- [x] `tests/mock-editor-map-dialog-text.spec.ts`: the maps' text where it is drawn
- [x] `tests/mock-editor-panel-reach.spec.ts` and `tests/mock-editor-controls.spec.ts`: every control is still reached

## Acceptance Criteria

Open a scan, unfold Advanced and press each row. Buttons, fields and folds look the same there as in Place settings, on a
thing and in Line up.
