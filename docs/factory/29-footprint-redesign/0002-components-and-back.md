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

- Builders live in `src/ui/fp/`, one module per component, each taking the `Document` and plain options and
  returning an element. They set classes and attributes only: no inline styles (the `app.css` header; a measured
  length goes in a custom property through `style.setProperty`), no `innerHTML` with caller-supplied text (icons
  are the one `innerHTML`, from the Lucide map in `src/ui/icons.ts`). No `instanceof HTMLElement`, so they run in
  the node tests' fake DOM too.
- Classes: `fp-topbar`, `fp-sheet`, `fp-row` (in an `fp-list`, a `ul` with one `li` per row), `fp-chip`, `fp-pill`,
  `fp-btn` (with `is-primary`, `is-secondary`, `is-text`, `is-danger-text`, `is-danger`), `fp-switch` (a button
  holding an `fp-switch-thumb` span), `fp-field`, `fp-seg`, `fp-toast`, `fp-primer`, `fp-empty`, `fp-error`,
  `fp-confirm`. States are classes (`is-busy`, `is-selected`, `is-unavailable`, `is-on`) with their ARIA
  attributes (`aria-busy`, `aria-checked`, `aria-pressed`, `aria-invalid`, `aria-disabled`).
- Busy and unavailable controls stay focusable: `aria-disabled`, never `disabled`, so focus stays on a button that
  was just pressed and a screen reader still reaches its reason line. `guardClicks` (in `button.ts`) stops their
  clicks before the caller's listener hears them.
- The segmented control is one choice among a few, so it is a radio group (`role="radiogroup"`, `role="radio"`,
  `aria-checked`): one Tab stop, the arrow keys and Home and End move the choice and skip a segment that isn't
  there. The design names no role for it.
- The switch's locked state is described by the row's reason line (`aria-describedby`).
- Sizes, colours and motion come from 0001's tokens and the design's section 5: rows 56 px (72 with a thumbnail),
  buttons 52 px on pages and 56 on the camera, every target at least 48 px, sheets at most 92% of the visual
  viewport, focus to the sheet title on open and back to the opener on close.
- The confirm sheet is the one style for a destructive action: a question that names the thing, what goes and what
  stays, a danger fill that names the action and Keep it, with focus starting on Keep it.
- The toast is one at a time, `role="status"`, 4 s or 8 s with an action, paused while touched, never for a problem
  that needs a decision. It is a manual popover, so it shows above an open sheet. It sits 12 px above the pinned
  block it finds when it shows: the top sheet's pinned actions, measured from where the sheet comes to rest (it may
  still be sliding in), or else the page's `.fp-pinned` block. A screen with another pinned block (the camera's
  footprint panel) passes it as `above`.
- Back: `src/ui/fp/back-stack.ts` keeps an ordered stack of open layers. Opening one pushes a history entry for the
  same URL with its depth in `history.state` (`fpDepth`), and every Back arrives as `popstate`: the browser's Back,
  the Back control (`BackStack.back()` calls `history.back()`) and Android's. Android's needs no listener:
  `@capacitor/app` 8.1.2's `AppPlugin.handleOnBackPressed` calls `webView.goBack()` whenever nothing listens for
  `backButton` and the WebView can go back, and these entries are what lets it. Registering a `backButton`
  listener would turn that off, so nothing does. With no layer open, Back does what it did before.
- A layer closed by its own control (Close, the scrim, an answer) closes at once, with any layers above it, and
  their entries leave the history in one `history.go(-n)`, which the stack knows is not a Back. A layer may ask
  first (the camera's Leave this scan? sheet, 0007): Back puts its entry back, asks, and closes it only on a yes.
  The question can be a confirm sheet on the same stack. Forward onto an entry whose layer has closed steps back
  over it.
- Depths count from the entry the page loaded on. A reload while a sheet is open (the app reloads after a sign-in)
  lands on that sheet's entry with the sheet gone, and the next sheet's Back must still close it.
- Escape, a drag down, a tap on the scrim and a dialog the browser closes by itself (Chrome skips `cancel` when
  there has been no tap since the last close) all go through `BackStack.back()`, so a sheet that asks is asked.
- The stack is made on first use (`backStack()`), so `src/main.ts` needs no wiring.
- ADR 0001: no navigation layer existed (no `pushState`, `popstate` or `backButton` in `src/` on `5e7c2fd`; the one
  history call is `src/viewer/viewer.ts`'s `replaceState(null, …)` on viewer.html), so this adds one rather than
  extending another. When the 3D view joins the stack (0012), that call has to keep `history.state`.

## Before implementation

- `src/ui/ask-sheet.ts`, `src/ui/shell-dialog.ts`, `src/ui/sheet-drag.ts` (pull to close is reused, not rewritten).
- `@capacitor/app` 8.1.2's `AppPlugin.java`, for what Android's Back does with no `backButton` listener.
- 0001's tokens in `app.css`.

## Open questions & answers

- Q: A walk in Chrome on Android, in the browser's own AR. A: Chrome shows the page's body over the camera there and
  nothing in the top layer, so a modal sheet was open, unseen and in the way of every tap (#363 found it for the old
  dialog). Sheets, menus and toasts now go through `src/ui/top-layer.ts`, which the old dialog uses too: over such a
  session they are part of the page, over a shade. `tests/mock-footprint-over-ar.spec.ts` holds it. Found 2026-12-15, after
  the sheets were built. OPEN: seen in Chrome on a phone.
- Q: A menu on the last row of a sheet. A: It opens over its button when there is no room under it. It used to open off
  the bottom of the screen.
- Q: Reuse `askSheet` for the confirm sheet? A: No. `askSheet` is a native `<dialog>` with today's look and many
  callers; the confirm sheet is built on `fp-sheet`, and each caller moves when its screen is rebuilt. `askSheet` is
  deleted when its last caller moves.

## Files impacted

- New: `src/ui/fp/*.ts` (one per component, plus `dom.ts`, `back-stack.ts` and `index.ts`),
  `tests/support/fake-dom.ts`, `tests/unit/node/footprint_components.test.ts`,
  `tests/mock-footprint-components.spec.ts`.
- Changed: `public/styles/app.css` (the components; `.fp-input-el` joins the 16 px touch-screen floor's exceptions,
  since the design's fields are 17 px; `--scan-pill-danger` for the danger pill's words, dark on light),
  `src/ui/icons.ts` (`info`, for the info toast and the neutral card), `package.json` (`test:footprint` runs both
  unit files), `tsconfig.tests.json` (type-checks them).

## Schema required

None.

## Definition of Done

- [x] Each component in Pinned conventions builds with every state the design lists for it.
- [x] The confirm sheet and the toast are callable from anywhere on the scan page (`confirm` and `toast` in
  `src/ui/fp/index.ts`).
- [x] Back closes the top sheet, then the top page, on Android's Back, the browser's Back and the Back control.
  Android's was tried on a Galaxy Z Fold7 on 2026-12-14 with a debug build of this ticket: one sheet, then two
  stacked (each Back closed the top one), Close then Back (Back left the page alone), and the confirm sheet (Back
  answered No).

## Tests

- [x] Unit: each builder's classes and ARIA for each state; the confirm sheet's focus order; the toast's timing
  rules; the back stack's push, pop and ask-first; a page loaded onto a layer's entry.
- [x] Browser (`?mock=`): every component rendered on one page at 411 x 960, dark and light, with a screenshot;
  Back closes a sheet and keeps the page.
- [x] `npm run verify`

## Acceptance Criteria

- [x] Given a sheet over a page, when Android's Back is pressed, then the sheet closes and the page stays.
- [x] Given a confirm sheet, when it opens, then focus is on Keep it.

## Risks / potential issues

- **Risk:** `history.pushState` disturbs a page that reads its query string (`?debug=`, `?mock=`, `?world=`).
  **Mitigation:** the stack pushes the current URL unchanged, with its state in `history.state` only.
- **Risk:** Android's Back now goes back through entries the stack pushed.
  **Mitigation:** only while a layer is open; with an empty stack there are no entries, and Back does what it does
  today.
- **Risk:** a layer opened without a tap (by a timer or a server's answer) leaves Android's Back dead until the next
  touch, or makes it close the layer under it too. Each `pushState` uses up the page's user activation, Chromium
  marks an entry added without one as one Back skips and the WebView's `canGoBack()` follows it. Seen on the Fold7,
  again on 2026-12-15 on the room's page after a save and on a second sheet after a first Back.
  **Mitigation:** in the Android app the page takes Back itself (`handleBackButton`, `@capacitor/app`'s `backButton`)
  and goes back from the page, which passes over nothing. Share, Ask an AI, Back, Back runs on the Fold7. In a browser
  layers still open from taps and one that opens by itself keeps its own Cancel.

## Subtasks

1. [x] Buttons, rows, chips, pills, switch, field, segmented control.
2. [x] Sheet, confirm sheet, toast, primer, empty state, error card, top bar.
3. [x] The back stack.
4. [x] Tests and `verify`.
