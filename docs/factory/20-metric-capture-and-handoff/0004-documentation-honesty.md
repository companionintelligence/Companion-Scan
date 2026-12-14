> **Type:** Docs
> **Wave:** 20-metric-capture-and-handoff
> **Branch:** `claude/s1-docs`
> **Commit style:** `Docs: summary`
> **Design:** this ticket is the spec
> **Dependencies:** None

## Goal

Correct three things the documentation said or left out about what Scan does, each held by a test.

## Non-goals

- Do not change behaviour. Only documents, two env-file comments and tests change.
- Do not change ADR 0010 or decide what happens to iOS world maps.
- Do not edit `docs/roadmap.md`.

## Pinned conventions

- A doc claim about behaviour cites a test (CLAUDE.md, "Specifications and verification").
- **ADR 0001** ([reuse the existing domain model](../../adr/0001-reuse-existing-domain-model.md)): strict world
  authorisation is documented under the settings that already turn it on (`PORTAL_OIDC_ENABLED`, `WORLD_STRICT_AUTH`,
  `SCAN_REQUIRE_AUTH`). No setting is added or renamed.

## Before implementation

- `src/ar/eighthwall.ts` (`featurePoints`), `src/export/gltf.ts` (point colours).
- `server/wp-a-auth.ts`, `server/world/world_access.ts`, the `/worlds` routes in `server/main.ts`.
- `docs/adr/0010-ios-world-maps-stay-on-the-phone.md`, `mobile/ios/App/App/ScanARPlugin.swift`.

## Open questions & answers

- Q: Had the README said nothing about sign-in and world writes? — A: it had one sentence ("World writes need that
  world's token") in the sign-in section, and two other places named only `WORLD_STRICT_AUTH=1`. None said that sign-in
  turns strict mode on, which reads need a token, or that a session is not a world token.
- Q: Should the app delete iOS world maps? — OPEN, for the owner (`docs/operations/PRIVACY.md`, section 10).
- Q: Does strict mode protect a Place? — A: no. It covers the `/worlds/<slug>` routes. `/projects`, `/scans`,
  `/sessions` and `/process-scan` never ask for a world token, and some of them change or delete a world. The documents
  say so; behaviour is unchanged.
- Q: Should those routes ask for a world token? — OPEN, for the owner (wave README).

## Files impacted

- Changed: `README.md`, `docs/architecture.md`, `docs/operations/PRIVACY.md`, `.env.example`,
  `deploy/cscan.env.example`, `docs/factory/atlas.html`, and the tests below.

## Schema required

None.

## Definition of Done

- [x] The README says live points are positions with no camera colour, and where an exported GLB's colour comes from.
- [x] The README says that turning on sign-in turns on strict world authorisation, and what that asks of each world
  route.
- [x] The README, the architecture doc, the env examples and the atlas say that strict mode covers only the
  `/worlds/<slug>` routes.
- [x] The privacy note carries the iOS world map question as an open item.

## Tests

- [x] `tests/unit/node/frame_epoch_eighthwall.test.ts`: `featurePoints` returns x, y and z only.
- [x] `tests/unit/node/glb_provenance.test.ts`: the exported cloud is coloured by height.
- [x] `tests/unit/server/wp-a-auth.test.ts`: sign-in is strict even with both flags set to `0`.
- [x] `tests/unit/server/server_core_world_access.test.ts`: what reads without a credential, and what each write needs,
  with sign-in on; what the Place, scan and process-scan routes allow with no world token, with sign-in on and with
  `WORLD_STRICT_AUTH=1` alone; and that a direct sign-in ends in the editor with no token in the address.
- [x] `tests/unit/node/mobile_shell_config.test.ts`: the iOS app removes only the older copy of a world map.

```
npm run typecheck:server && npx tsc --noEmit && npm run typecheck:tests
npm run test:viewport && npm run test:frame-epoch && npm run test:provenance && npm run test:mobile-config
node --test --test-concurrency=1 tests/unit/server/wp-a-auth.test.ts tests/unit/server/server_core_world_access.test.ts
```

## Acceptance Criteria

- [x] Each corrected sentence names the test or the file that holds it.

## Risks / potential issues

- **Risk:** the world map test reads Swift source, not a running app. — **Mitigation:** it fails when a removal or a
  delete method is added; behaviour on a device is not claimed.

## Subtasks

1. [x] Verify the three claims in code.
2. [x] Tests.
3. [x] Documents and atlas.
