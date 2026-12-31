> **Type:** Frontend
> **Wave:** 29-footprint-redesign
> **Branch:** `feat/footprint-redesign`
> **Commit style:** `feat(ui): summary`
> **Design:** the wave's design, section 4 (design tokens)
> **Dependencies:** None

## Goal

Give the redesigned screens the design's colour roles, type roles, spacing, radii, motion and icons, in dark and
light, with Manrope served by the app itself instead of Google Fonts. No screen changes look in this ticket: it is
what every later ticket builds on.

## Non-goals

- Do not restyle any of today's screens. They keep their dark look and their `--ci-*` aliases until the ticket that
  replaces each one removes it.
- Do not add a light theme to today's screens. Light applies only inside a redesigned page, sheet or toast (`.fp-page`,
  `.fp-sheet`, `.fp-toast`).
- Do not change the camera, the AR overlay or the editor's tokens.
- Do not add `@companionintelligence/tokens` or `@companionintelligence/fonts` to `package.json` (see Open
  questions).

## Pinned conventions

- All styling stays in `public/styles/app.css`, as its header requires. The scan page's tokens stay scoped to
  `html:has(> body.page-scan)` (`tests/unit/node/wp-stylesheet-cascade.test.ts`).
- The redesign's classes are namespaced `fp-` (unused before this wave). Type roles are `.fp-t-display`,
  `.fp-t-title`, `.fp-t-coach`, `.fp-t-sheet`, `.fp-t-heading`, `.fp-t-body`, `.fp-t-row`, `.fp-t-secondary`,
  `.fp-t-button`, `.fp-t-chip` and `.fp-t-label`.
- Canon roles keep canon names (`--background`, `--foreground`, `--muted-foreground`, `--card`, `--popover`,
  `--border`, `--primary`, `--primary-foreground`, `--secondary`, `--accent`, `--ring`, `--destructive`,
  `--destructive-foreground`, `--success`, `--warning`, `--info`, `--shadow-md`, `--radius-md` to `--radius-2xl`).
  Scan-only values are `--scan-*`. Values are the design's table, which equals `@companionintelligence/tokens`
  1.6.0's `.dark` and `:root` sets for every canon role it names.
- Dark is the default. A redesigned page turns light when `html[data-theme="light"]`. `src/ui/theme.ts` sets that
  attribute from the phone's setting, or from a saved choice under `vite-ui-theme` (`light`, `dark` or `system`, the
  key Companion Memory uses), before first paint. `.fp-stage` keeps the dark values in both themes. In the phone apps
  `src/ui/system-bars.ts` gives the status bar dark icons over a pale page and light ones over the rest
  (`system_bars.test.ts`).
- Icons are Lucide's (ISC, from lucide 1.52.0), 24-unit box, 1.75 stroke, `currentColor`, added to
  `src/ui/icons.ts` as their own map (`LUCIDE`) and renderer (`lucideIcon()`), so today's screens keep `icon()` and
  its 1.8 stroke. The module stays free of npm dependencies. This ticket adds the design's table and the glyphs the
  shared components need (chevrons, check, x, pause, camera). Each later ticket adds what its own screens use, from
  the same Lucide version. Keys are the design's names: `trash-2` and `message-circle-question` are drawn as 1.52.0's
  `trash` and `message-circle-question-mark`.
- Manrope's face is declared at `400 700`, the weights the design uses and the ones Google Fonts served before, from a
  URL relative to the stylesheet. The service worker precaches the file with the stylesheet.
- Config: one localStorage key is added, `vite-ui-theme`, in `src/shared/storage-keys.ts`. ADR 0001: nothing in the
  app stored a theme before (searched `storage-keys.ts`, `src/`), and the key reuses Companion Memory's name so the
  two apps agree.

## Before implementation

- `public/styles/app.css` header and the scan token block; `tests/unit/node/wp-stylesheet-cascade.test.ts`.
- `src/ui/icons.ts`; `src/shared/storage-keys.ts`; the inline scripts in `index.html`.
- `public/sw.js` (`APP_SHELL`); `desktop/src-tauri/tauri.conf.json` (the CSP allowed Google Fonts and its handler).
- `docs/operations/PRIVACY.md` section 7 (Google Fonts rows); `THIRD_PARTY.md` "Not in any manifest";
  `scripts/native/third-party-notices.mjs` (the vendored group).

## Open questions & answers

- Q: The design says the app imports `@companionintelligence/tokens/tokens.css` and self-hosts Manrope from
  `@companionintelligence/fonts`, with `lint:canon` in CI. Do we add the packages now? A: Not in this ticket. Both
  are on GitHub Packages (`npm.pkg.github.com`): every `npm ci` (CI, Docker, the app builds) would need registry
  auth, and `fonts` is private, so CI needs the org to grant this repo read access. `tokens.css` also sets light
  values on `:root` for every page, keeps dark under `.dark` and defines its own `--ci-*` names, all of which collide
  with `app.css`'s per-page scoping and its legacy aliases. This ticket copies the canon values the design names into
  `app.css` and pins them in a test, and serves the fonts package's own `manrope-latin-var.woff2` byte for byte, so
  moving to the packages later is a path change. The owner chose on 2026-12-14 to keep the copies until both
  packages install without registry sign-in (the design's decision 28).
- Q: Root 17 px and 0.2pt tracking on body text: on the page or on redesigned pages only? A: Redesigned surfaces only
  (`.fp-page`, `.fp-sheet`, `.fp-toast`, `.fp-stage`), so today's screens don't reflow.

## Files impacted

- New: `public/fonts/manrope-latin-var.woff2`, `public/fonts/LICENSE-Manrope.txt`, `src/ui/theme.ts`,
  `scripts/native/licence-texts/lucide-LICENSE.txt`, `tests/unit/node/footprint_tokens.test.ts`.
- Changed: `public/styles/app.css`, `index.html`, `viewer.html`, `agents.html`, `src/main.ts` (theme wiring),
  `src/ui/icons.ts`, `src/shared/storage-keys.ts`, `public/sw.js`, `desktop/src-tauri/tauri.conf.json`,
  `docs/operations/PRIVACY.md`, `THIRD_PARTY.md`, `scripts/native/third-party-notices.mjs`, `package.json` (a
  `test:footprint` script in `verify`), `tests/unit/node/sw_offline_queue.test.ts`,
  `tests/unit/node/wp-stylesheet-cascade.test.ts` (its rule reader skips `@font-face`, the first at-rule in the
  stylesheet that holds declarations), `desktop/tests/native-config.test.mjs`.

## Schema required

None.

## Definition of Done

- [x] The scan page's token block holds every role in the design's colour table, dark and light, and the type,
  spacing, radius and motion tokens.
- [x] Manrope is served from `/fonts/`, and no page requests `fonts.googleapis.com` or `fonts.gstatic.com`.
- [x] `src/ui/theme.ts` sets `data-theme` before first paint and follows the phone's setting while the app runs.
- [x] The design's icon table is in `src/ui/icons.ts`.
- [x] Privacy, third-party and notices docs name the font and the icons, and drop Google Fonts.

## Tests

- [x] `tests/unit/node/footprint_tokens.test.ts`: each dark and light role value equals the design's table; the
  `@font-face` points at a file that exists and whose SHA-256 equals the fonts package's; no HTML page links Google
  Fonts; the theme resolver maps `light`, `dark`, `system` and junk; every icon in the design's table exists.
- [x] `npm run verify`

```
npm run test:footprint
npm run verify
```

## Acceptance Criteria

- [x] Given a phone in light mode, when the scanner opens, then today's screens look as they did, and an element
  inside `.fp-page` reads the light values.
- [x] Given no network, when the app opens, then text is set in Manrope.

## Risks / potential issues

- **Risk:** The light block leaks into today's screens.
  **Mitigation:** it is scoped to `.fp-page`, `.fp-sheet` and `.fp-toast`, and the test checks that the one rule naming
  `data-theme` is that one.
- **Risk:** The vendored font drifts from canon.
  **Mitigation:** the test pins its SHA-256 to fonts 1.0.0's file.

## Subtasks

1. [x] Tokens and type roles in `app.css`; `@font-face`; the font file and its licence.
2. [x] `theme.ts`, the boot line in `index.html`, the storage key.
3. [x] Icons.
4. [x] Drop Google Fonts from the three pages; privacy, third-party and notices docs.
5. [x] Tests and `verify`.
