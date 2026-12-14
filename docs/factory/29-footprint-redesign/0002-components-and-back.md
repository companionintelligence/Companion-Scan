> **Type:** Frontend
> **Wave:** 29-footprint-redesign
> **Branch:** `feat/footprint-redesign`
> **Commit style:** `feat(ui): summary`
> **Design:** the wave's design, section 5 (components) and section 2 (Back always goes one level up)
> **Dependencies:** 0001

## Goal

Build the components every redesigned screen is made of, as small TypeScript builders with their styles in
`app.css`, plus one way to go back: a stack of pages and sheets that the Back button, Android's Back and the
browser's Back all pop one level.

## Non-goals

- Do not build the footprint, the camera's bottom well, AR names, the 3D view's tool bar or the compass. Their
  tickets (0006, 0007, 0012) build them.
- Do not move any of today's native dialogs. The ticket that rebuilds a screen moves its dialogs to the confirm
  sheet and the toast, so no dialog is migrated into a screen that is about to be deleted. Today there are 27 native
  `confirm`, `alert` and `prompt` calls: 17 in the editor (`src/viewer/`) and 10 on the scan page.
- Do not change any of today's screens.

## Pinned conventions

- Builders live in `src/ui/fp/`, one module per component, each returning an element and taking plain options.
  They set classes and attributes only: no inline styles (the `app.css` header), no `innerHTML` with
  caller-supplied text.
- Classes: `fp-topbar`, `fp-sheet`, `fp-row`, `fp-chip`, `fp-pill`, `fp-btn` (with `is-primary`, `is-secondary`,
  `is-text`, `is-danger-text`, `is-danger`), `fp-switch`, `fp-field`, `fp-seg`, `fp-toast`, `fp-primer`, `fp-empty`,
  `fp-error`, `fp-confirm`. States are classes (`is-busy`, `is-selected`, `is-unavailable`) or ARIA attributes
  (`aria-busy`, `aria-checked`, `aria-invalid`).
- Sizes, colours and motion come from 0001's tokens and the design's section 5: rows 56 px (72 with a thumbnail),
  buttons 52 px on pages and 56 on the camera, every target at least 48 px, sheets at most 92% of the visual
  viewport, focus to the sheet title on open and back to the opener on close.
- The confirm sheet is the one style for a destructive action: a question that names the thing, what goes and what
  stays, a danger fill that names the action and Keep it, with focus starting on Keep it.
- The toast is one at a time, `role="status"`, 4 s or 8 s with an action, paused while touched, never for a problem
  that needs a decision.
- Back: `src/ui/fp/back-stack.ts` keeps an ordered stack of open layers. Opening one pushes a history entry
  (`history.pushState`), and `popstate`, Android's Back (the `App` plugin's `backButton` event, reached through
  `Capacitor.Plugins` as `src/shared/shell-sign-in.ts` reaches `appUrlOpen`) and a Back control all close the top layer. A layer may ask first (the camera's Leave this scan?
  sheet, 0007). ADR 0001: no navigation layer existed (no `pushState`, `popstate` or `backButton` in `src/` on
  `5e7c2fd`), so this adds one rather than extending another.

## Before implementation

- `src/ui/ask-sheet.ts`, `src/ui/shell-dialog.ts`, `src/ui/sheet-drag.ts` (pull to close is reused, not rewritten).
- How `src/shared/shell-sign-in.ts` reaches the `App` plugin (`Capacitor.Plugins`, typed locally).
- 0001's tokens in `app.css`.

## Open questions & answers

- Q: Reuse `askSheet` for the confirm sheet? A: No. `askSheet` is a native `<dialog>` with today's look and many
  callers; the confirm sheet is built on `fp-sheet`, and each caller moves when its screen is rebuilt. `askSheet` is
  deleted when its last caller moves.

## Files impacted

- New: `src/ui/fp/*.ts` (one per component, plus `back-stack.ts` and `index.ts`), `tests/unit/node/footprint_components.test.ts`, `tests/mock-footprint-components.spec.ts`.
- Changed: `public/styles/app.css`, `src/main.ts` (Back wiring), `package.json` (the spec in a script).

## Schema required

None.

## Definition of Done

- [ ] Each component in Pinned conventions builds with every state the design lists for it.
- [ ] The confirm sheet and the toast are callable from anywhere on the scan page.
- [ ] Back closes the top sheet, then the top page, on Android's Back, the browser's Back and the Back control.

## Tests

- [ ] Unit: each builder's classes and ARIA for each state; the confirm sheet's focus order; the toast's timing
  rules; the back stack's push, pop and ask-first.
- [ ] Browser (`?mock=`): every component rendered on one page at 411 x 960, dark and light, with a screenshot;
  Back closes a sheet and keeps the page.
- [ ] `npm run verify`

## Acceptance Criteria

- [ ] Given a sheet over a page, when Android's Back is pressed, then the sheet closes and the page stays.
- [ ] Given a confirm sheet, when it opens, then focus is on Keep it.

## Risks / potential issues

- **Risk:** `history.pushState` disturbs a page that reads its query string (`?debug=`, `?mock=`, `?world=`).
  **Mitigation:** the stack pushes the current URL unchanged, with its state in `history.state` only.
- **Risk:** Capacitor's Back event also reaches today's screens.
  **Mitigation:** with an empty stack it falls through to today's behaviour.

## Subtasks

1. [ ] Buttons, rows, chips, pills, switch, field, segmented control.
2. [ ] Sheet, confirm sheet, toast, primer, empty state, error card, top bar.
3. [ ] The back stack and its wiring.
4. [ ] Tests and `verify`.
