> **Type:** Frontend
> **Wave:** 22-place-network
> **Branch:** `feat/editor-place-network`
> **Commit style:** `feat(editor): summary`
> **Design:** [ADR 0018](../../adr/0018-place-network-and-visual-localization.md), decisions 3 to 5;
> [PLACE_SCAN_DESIGN.md](../../product/PLACE_SCAN_DESIGN.md), "Editor Information Architecture", Left Drawer
> **Dependencies:** 0004 (`Project.vpsMaps`, `VpsMapRevision`), 0007 (links, their routes and the proposal card), 0008
> (the solve)

## Goal

The editor's Places tab shows the open Place's network: the Places it is linked to, their map revisions and the links
between them, each with its status and its uncertainty, how well each loop closes, and the proposals waiting for review.
A person who holds both owner links accepts or rejects a proposal there, on the card 0007 built, and can ask for one.

## Non-goals

- No change to the solve, the links' rules, the routes or the job: this ticket only reads and asks (0007, 0008).
- No map builds (a job, 0002) and no hand-placed links. Activate, revoke and delete are buttons here, on 0004's routes,
  and nothing about those routes changes.
- No coordinates of other Places on Earth: no latitude, longitude or GeoPose is printed for a linked Place.
- Do not draw other Places' scans in the 3D view; the editor shows one Place at a time (PLACE_SCAN_DESIGN, Main View).
- Do not turn the Places tab on for every build (see the open questions).

## Pinned conventions

- **ADR 0001.** No new type, route or store. The view reads `GET /projects` (every Place with its `placeLinks`,
  `vpsMaps`, `spatialFrame` and `georeference`), the open world's `jobs` (`place-link` artifacts, 0007), and
  `placeNetworkFor` (0008). It writes only through 0007's `PUT /projects/:id/place-links` and
  `POST /projects/:id/place-links/proposals`, with the editor's own URL helper (`withAccessToken`, `src/viewer/viewer.ts`),
  which adds this Place's token as `?token=`. Searched: the Places tab holds `PlacesPanel` (`src/viewer/places.ts`) and
  nothing about links; the World tab's `#register-proposals` holds the cards.
- **Where.** A second `.edit-section` in `#tab-places`, after the Places list: `#place-network-section` with the title
  "Place network" and `#place-network` (`viewer.html`). `renderPlacesPanel` (`viewer.ts`) renders it after `PlacesPanel`.
  The tab, and so the view, exists only in a build with `VITE_ENABLE_PLACE_COMPOSER=true` (`PLACE_COMPOSER_ENABLED`).
- **Two layers.** `src/viewer/place-network-rows.ts` is pure (no DOM, no three.js): it turns the projects, the solution
  and the open Place into rows of words and numbers, and the node tests run it. `src/viewer/place-network-view.ts` only
  draws and wires, as `src/viewer/register-proposal.ts` does for its card.
- **What it shows, in this order.**
  - **Places** of the open Place's component: name; "Root, held fixed" for the root, else
    `about ±N cm and ±N.N° from <root>` (`sigma`, 0008); "On the map through <root>'s location" when `onEarth`, else
    "Not placed on a map"; a Place that holds no frame with an id: "No reference with an id yet: it cannot be linked".
  - **Map revisions** per Place, newest first: `Building`, `Qualified, not active`, `Active`,
    `Stale: the reference was replaced`, `Revoked`; the held-out error `±N cm, N.N°` from 0004's
    `fit.heldOutResidualM` and `fit.heldOutHeadingDeg` ("Not fitted yet" while `fit` is null); the date. A Place with
    none: "No visual map".
  - **Links** of the component: `<from> to <to>`, the method's words (`Photo localization`, `Shared session`,
    `Printed marker`, `By hand`, `From the two locations`), `effectivePlaceLinkStatus` as `Proposed, not accepted`,
    `Accepted`, `Stale: <Place>'s reference was replaced` or `Rejected`, the move (`N.NN m and a N.N° turn`, and the size
    for `dof: 7`), its own uncertainty from `covariance`, and "Counted for less: it disagrees with the others" when its
    weight in `linkWeights` is under 0.5. Stale and rejected links are listed apart and never in the totals.
  - **Loops**: `Closes within 0.5 m and 10°` or `Does not close: N.NN m and N.N° apart`, with "These limits are adopted,
    not measured." once. **Location checks**: `<Place>'s own location agrees` or `… is N m and N° from where the links
    put it`.
  - **Proposals**: every completed `place-link` job of the open world, newest per `toProjectId`, as 0007's card, built by
    the card function that `src/viewer/register-proposal.ts` exports (export it unchanged if 0007 kept it private).
  - **Ask for a link**: a select of the other Places that hold a frame with an id, the same password field the card
    uses, and "Propose a link". The answer: "Asked. The proposal appears here when the check is done." A 403: "Asking
    needs the owner links of both Places." The token is sent in the body, cleared after the request, and kept nowhere.
- **Revision actions.** Each revision row of the open Place, and only of the open Place, has the buttons its status
  allows: Activate (`qualified`), Revoke (`qualified` or `active`) and Delete (any). They call 0004's
  `PUT /projects/:id/vps-maps/:revisionId/status` with `{ status, expectedVersion }`, and
  `DELETE /projects/:id/vps-maps/:revisionId?expectedVersion=<n>`, naming the `vpsMapsVersion` the view read. The
  token is the open Place's own, as the editor sends it now (`withAccessToken`). A 403 says the action needs the
  Place's owner link. A 409 shows what changed and reloads the rows. Delete asks first, and says it removes the map's
  files and stops queries at once. A 409 `job-running` names the jobs.
- **Numbers.** Centimetres through `wholeCentimetres` (`src/world/distance-text.ts`), degrees to one decimal, metres to
  two. Every uncertainty is one standard deviation and is called "about". No line says aligned, verified or accurate.
- **Refresh.** The view renders when the Places panel does and when the world's jobs change (`renderWorldPanel`).
  `placeNetworkFor` keeps one solution, so a render with nothing changed solves nothing.
- **Tests.** `npx tsc --noEmit` does not see `tests/*.spec.ts`: `npm run typecheck:tests` does (CLAUDE.md).

## Before implementation

- PLACE_SCAN_DESIGN.md, Editor Information Architecture; `docs/product/UI_MANUAL.md` 10.3.
- `src/viewer/places.ts`, `renderPlacesPanel`, `switchSidebarTab` and `PLACE_COMPOSER_ENABLED` in `src/viewer/viewer.ts`,
  `#tab-places` in `viewer.html`.
- `src/viewer/register-proposal.ts` and 0007's card; `src/world/place-network.ts` (0008); `VpsMapRevision` (0004).
- `tests/mock-georef-hud.spec.ts` (every `/worlds`, `/projects` and `/scans` answer mocked, a stateful compare-and-swap),
  `tests/mock-rtc-room.spec.ts` (skipping by name in a build without the flag, FN-094).

## Open questions & answers

- Q: The task puts the view in the Places tab, which is hidden unless `VITE_ENABLE_PLACE_COMPOSER=true`, and that flag
  is off in `.env.example` (audit 2026-11-13, "Decide whether the desktop Place composer ships on"). — OPEN: ship the
  view behind the flag as the tab is (this ticket's default), turn the flag on, or show the tab with only this section.
- Q: Should the World tab keep its own copy of the place-link cards once the Places tab has them? — A (proposed by this
  ticket, owner to confirm): yes while the flag is off, since it is the only place a build without the flag can review.
- Q: How are other Places' names shown, when a linked Place may have another owner? — A: as `GET /projects` gives them,
  which the Places list already prints. No address, no coordinates.
- Q: The status words of a revision depend on 0004's `status` values. — A: the five of ADR 0018 decision 3
  (`VpsMapStatus`); a value outside them reads "Unknown status" and the test pins it.
- Q: Who gives the owner the buttons to activate, revoke or delete a revision? 0002's non-goals send "an editor control"
  to 0009, and 0004 ships the routes only. — A: this ticket, decided when the wave was reconciled on 2026-11-29: up to
  three buttons per row of the open Place on 0004's routes, with the open Place's own token (Pinned conventions).
- Q: Accept and "Propose a link" need the owner links of both Places, and nothing hands an owner link out (0004's
  first question). — OPEN; until it is settled the view says which links it needs and offers no way to find them.

## Files impacted

- New: `src/viewer/place-network-rows.ts`, `src/viewer/place-network-view.ts`,
  `tests/unit/node/wp-22-place-network-rows.test.ts`, `tests/unit/node/wp-22-place-network-wiring.test.ts`,
  `tests/mock-editor-place-network.spec.ts`.
- Changed: `viewer.html` (the section, its styles beside `#places-panel-content`), `src/viewer/viewer.ts`
  (`renderPlacesPanel`, the job-change render), `src/viewer/register-proposal.ts` (the card function exported, if it is
  not), `docs/product/UI_MANUAL.md` (10.3, the Places row), `docs/product/PLACE_SCAN_DESIGN.md` (Left Drawer, the Places
  bullet), `docs/factory/atlas.html` (flip `22-place-network/0009`).

## Schema required

None stored. The pure module's shapes:

```ts
export interface NetworkPlaceRow {
  projectId: string; name: string; root: boolean; uncertainty: string | null; onMap: string; linkable: boolean
}
export interface RevisionRow {
  projectId: string; revisionId: string; status: string; heldOut: string | null; createdAt: string
}
export interface LinkRow {
  linkId: string; fromName: string; toName: string; method: string; status: string
  move: string; uncertainty: string; countedForLess: boolean
  inSolve: boolean // true only when effectivePlaceLinkStatus is 'accepted' and the method is not 'georeference'
}
export interface PlaceNetworkRows {
  places: NetworkPlaceRow[]; revisions: RevisionRow[]; links: LinkRow[]
  loops: string[]; checks: string[]; proposals: Array<{ jobId: string; toProjectId: string }>
  askable: Array<{ projectId: string; name: string }>
}
export function placeNetworkRows(
  projects: readonly Project[], solution: PlaceNetworkSolution, openProjectId: string, jobs: readonly WorldJob[],
): PlaceNetworkRows
```

## Definition of Done

- [ ] With the flag on, the Places tab shows the open Place's network with statuses and uncertainties as pinned.
- [ ] Accept, Reject and "Propose a link" go through 0007's routes, with the other owner's token in the body only.
- [ ] A stale link never counts as current anywhere in the view.
- [ ] Activate, Revoke and Delete work on the open Place's revisions through 0004's routes; Delete asks first.
- [ ] UI_MANUAL.md and PLACE_SCAN_DESIGN.md say what the Places tab now holds.

## Tests

- [ ] `tests/unit/node/wp-22-place-network-rows.test.ts`, on `tests/unit/node/support/place-networks.ts` (0008): the
  rows of a chain, a loop that closes, one that does not, a down-weighted link, a stale and a rejected link, a Place with
  no frame id, every revision status and an unknown one; the root's words; no aligned, verified or accurate.
- [ ] `tests/unit/node/wp-22-place-network-wiring.test.ts` (source shape): `#place-network-section` is inside
  `#tab-places`; `renderPlacesPanel` mounts the view; the view imports `placeNetworkFor` and the card function.
- [ ] `tests/mock-editor-place-network.spec.ts`, skipped by name in a build without the flag: every `/worlds`,
  `/projects` and `/scans` answer mocked, with the open Place A (the root, surveyed), B linked and accepted, C linked and
  stale, D unlinked with a completed proposal, revisions on A (active, stale) and B (qualified). It checks the rows;
  that Accept sends one `PUT /projects/A/place-links` naming the version it read, with `toOwnerToken` in the body and no
  token of D in any URL; that a 409 shows the conflict and keeps the card; that a 403 shows the owner note; that
  "Propose a link" sends `{ toProjectId, toOwnerToken }`; that the field is empty after each request; that no visible
  text says aligned or verified. It also checks that the open Place's revisions show only the buttons their status
  allows; that Activate sends one `PUT /projects/A/vps-maps/<rev>/status` naming the version it read; that Delete
  asks first and then sends one `DELETE`; and that a 409 `job-running` names the job.

```
npx tsc --noEmit && npm run typecheck:tests
node --experimental-strip-types --no-warnings --test tests/unit/node/wp-22-place-network-*.test.ts
npm run test:wave
# in another shell: VITE_ENABLE_PLACE_COMPOSER=true npm start
npx playwright test --project=chromium-mock mock-editor-place-network
```

## Acceptance Criteria

- [ ] Given the mocked network, when the Places tab opens, then A reads as the root, B with its uncertainty, C as stale
  with its reason, and D's proposal has Accept and Reject.
- [ ] Given D's owner link pasted, when Accept is pressed, then one write is sent and the link moves to Accepted.
- [ ] Given A's qualified revision and A opened with its owner link, when Activate is pressed, then it reads Active, and
  the revision active before it reads as 0004's rule leaves it.
- [ ] Given a build without the flag, when the spec runs, then it is skipped by name, not passed.
- [ ] Two real linked Places read back in the view after a real proposal. **Needs 0007's worker run on two Places.**

## Risks / potential issues

- **Risk:** the view is invisible on a default build. — **Mitigation:** the open question; the World tab keeps the cards.
- **Risk:** a large registry makes every render solve. — **Mitigation:** `placeNetworkFor`'s cache; rows only for the
  open Place's component.
- **Risk:** a pasted owner link lingers in the page. — **Mitigation:** a password field, cleared in `finally`, never
  in `localStorage`; the spec checks it is empty.
- **Risk:** the uncertainty reads as a promise. — **Mitigation:** "about", one standard deviation, the adopted limits.

## Subtasks

1. [ ] `place-network-rows.ts` and its tests.
2. [ ] `place-network-view.ts`, the section in `viewer.html`, the wiring in `viewer.ts`, the wiring test.
3. [ ] The Playwright spec.
4. [ ] UI_MANUAL.md, PLACE_SCAN_DESIGN.md and the atlas.
