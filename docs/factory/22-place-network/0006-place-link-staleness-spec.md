> **Type:** Spec (Quint) + Docs
> **Wave:** 22-place-network
> **Branch:** `test/place-link-spec`
> **Commit style:** `test(place-link-spec): summary`
> **Design:** [ADR 0018](../../adr/0018-place-network-and-visual-localization.md) decisions 4 and 5, and its follow-up "a
> Quint spec entry for link staleness"; [ADR 0011](../../adr/0011-frame-generations.md); CLAUDE.md, "Specifications and
> verification"
> **Dependencies:** None. 0007 and 0008 implement what it models, and add its replays.

## Goal

Before any link code exists, write a Quint model of Place links. It covers frame generations, reviewed links, their
staleness and the answers computed through them. It comes with a registry entry and a gate, so that 0007 and 0008 conform
to it by trace replay, as `world-hand-over`'s code conforms to its model. The rule ADR 0018 names: no answer passes
through a stale link.

## Non-goals

- No TypeScript and no replay test: 0007 adds the link replay, and 0008 adds the network replay.
- Do not change `spec/quint/worldHandOver.qnt`, `spec/quint/check-world.mjs` or the `world-hand-over` entry.
- Do not model geometry, the least squares, covariances, member tokens or the worker. Each is one boolean or none.
- No CI trigger (the verification policy's cost rule) and no `required` gate.

## Pinned conventions

- **ADR 0001, applied to specs.** It reuses the registry format (`.agent-configs/specs.toml`, CI-Agent-Sync's
  `specs.schema.json`), `spec/lib/gate.mjs`, `spec/quint/itf.ts`, and the pinned Quint 0.34.0 with its evaluator v0.8.0 in
  `QUINT_HOME`. The gate follows `check-world.mjs` step for step. New: one model file, one test file, one gate, one entry
  and one npm script. No new tool or toolchain.
- **CLAUDE.md's rules.** The spec comes before the code (rule 2). No assume, deleted invariant, lowered bound or gate
  downgrade without the owner's review (rule 5). The PR body carries the verification block: entry, commit, seed, samples
  and steps (rule 6).
- **The model's words are the code's,** so each replay maps one-to-one. The names are the ones 0004, 0007 and 0008 pinned:
  `markPlaceLinksStale` (run in `applySpatialFrameWrite`, the merge and the delete), `effectivePlaceLinkStatus` (asked by
  every reader), the compare-and-swap write of `server/world/place_link_write.ts` on the `from` Place's
  `placeLinksVersion`, the `place-link` job (its result is an artifact, never a stored link), `networkInputFromPlaces`,
  `placeNetworkFor` with its key, and `answeringRevision`. A ticket that renames one renames it here in the same PR.
- **What a write may do** (0007's route). A new `linkId` may be stored `proposed`, `accepted` or `rejected`. A held link
  moves only from `proposed` to `accepted` or `rejected`, or from `accepted` to `rejected`. Both ends' generations must be
  the Places' current ones, and the caller must hold an owner token of both Places. Writing the record already held is
  `unchanged`, whatever version is named.
- **Abstractions, stated in the file's header.** A frame write is one step that mints a generation no Place has held.
  Its own rules, and `aSupersededGenerationNeverReturns`, are `frameModel`'s and are assumed here. A deleted or merged-away
  Place leaves for good. The solve is reachability over the links it takes in (its least squares is 0008's), and a link
  carries no transform. The pump runs one job at a time.
- **Bounds.** Places 1 to 3, starting on generations 1 to 3; generation ids up to 8; link ids 1 to 4, each used once; two
  reviewers. Run: seed `0x5ca1ab1e` (`SPEC_SEED` overrides it), 10,000 samples of 40 steps and witnesses up to 100,000
  samples, as the world gate runs; 300 `--mbt` traces of 40 steps.
- **Planted bugs.** Each is a module instance the gate requires to fail, run with `--invariants` set to the one property
  it breaks:

| Module | Switch | Must fail |
|---|---|---|
| `placeLinksWithoutGenerationCheck` | `CHECK_GENERATIONS = false`: no stale marking, no effective status, no current-frame check | `noAnswerThroughASupersededGeneration` |
| `placeLinksWithoutVersionCheck` | `CHECK_VERSION = false`: the write ignores `expectedVersion` | `aLinkWriteNeedsTheVersionItRead` |
| `placeLinksAppliedByTheJob` | `JOB_PROPOSES_ONLY = false`: the job stores its link `accepted` | `onlyPersonAcceptedLinksAreUsed` |
| `placeLinksStaleCache` | `CACHE_KEYED = false`: `placeNetworkFor` reuses a solution whatever changed | `noAnswerThroughASupersededGeneration` |

- **Conformance plan,** in `world-hand-over`'s way. Each later ticket adds its replay, its fixtures (written by
  `--refresh-fixtures`, the fewest trace prefixes that cover every case) and two gate steps: replay the traces, and
  refuse its planted bugs' traces.
  - 0007 adds `tests/unit/server/place_links_trace.test.ts` (`LINKS_ITF_DIR`, fixtures `spec/quint/traces/links/`).
    `newGeneration` and `removePlace` go through `applySpatialFrameWrite` and the delete, `finishJob` through the job's
    artifact builder, and `write` through the write of `place_link_write.ts`, with `owners` standing for the token
    check, which the route test covers. After every step it compares `effectivePlaceLinkStatus` and
    `placeLinksVersion` with the model's. It refuses the traces of `placeLinksWithoutVersionCheck` and
    `placeLinksWithoutGenerationCheck`.
  - 0008 adds `tests/unit/server/place_network_trace.test.ts` (`NETWORK_ITF_DIR`, `spec/quint/traces/network/`).
    `activateMap` and `answer` go through `answeringRevision`, `networkInputFromPlaces` and `placeNetworkFor`. It compares
    the Places reached and the links used, and refuses `placeLinksStaleCache`'s traces. 0008 then sets `status` to
    `conformance` and writes the entry's `conformance` field.
  - Whichever ticket wires linked answers into the localize route, and 0010, run this check: `covers` names their files.

## Before implementation

- ADR 0018 decisions 4 and 5, and ADR 0011; 0004, 0005, 0007 and 0008 as drafted (their names and rules are the model's).
- `.agent-configs/specs.toml` (`world-hand-over`), `spec/quint/worldHandOver.qnt` (`frameModel`, its witnesses and
  planted bug), `spec/quint/worldHandOverTest.qnt` (`frameTest`), `spec/lib/gate.mjs`, `spec/quint/itf.ts`,
  `tests/unit/server/frame_generations_trace.test.ts`, `spec/README.md`.

## Open questions & answers

- Q: Which status after this ticket? — A: `checked`. The model's check passes, and no code is tied to it yet (0008 moves
  it to `conformance`).
- Q: `covers` names files that 0005, 0007, 0008 and 0010 have not written. — A: the schema requires only artefacts to
  exist. The paths are the ones those tickets pin. A ticket that changes one changes it here in the same PR.
- Q: A `target` id from the planning catalogue? — OPEN. None is known for this entry, so it is left out.
- Q: Can an answer pass through a linked Place the request cannot read? — OPEN, for whichever ticket wires linked answers
  into the localize route. The model does not include readability.
- Q: Is the entry validated? — A (2026-11-30): `agentctl` is not installed on this PC. The entry was checked against
  CI-Agent-Sync's `integrations/verification/specs.schema.json`: its required fields, enums and patterns hold, and every
  artefact exists. Run `agentctl spec validate --repo .` where CI-Agent-Sync is installed before ticking that box.
- Q: Was `--deep` run? — A (2026-11-30): no. Java 21 is installed, but Apalache 0.62.4 is not in `QUINT_HOME`, so no
  depth is recorded yet. The gate's other 24 steps pass in PowerShell and in Git Bash, in 36 to 46 s.
- Q: Does a re-measured link keep its `linkId` and gain a `revision`? — A: no, as 0007 pins it: the job mints a new id per
  proposal, and a stale link stays stale. That is why ids are used once here.

## Files impacted

- New: `spec/quint/placeLinks.qnt`, `spec/quint/placeLinksTest.qnt`, `spec/quint/check-links.mjs`.
- Changed: `.agent-configs/specs.toml`, `package.json` (`"spec:links": "node spec/quint/check-links.mjs"`),
  `spec/README.md` (the gate table and the run list), `CLAUDE.md` (the entry table in "Specifications and verification"),
  `docs/factory/atlas.html` (0006's badge on "Visual positioning", on landing).

## Schema required

The model, `spec/quint/placeLinks.qnt` (a sketch; the file holds the definitions):

```
module placeLinkModel {
  const CHECK_GENERATIONS: bool; const CHECK_VERSION: bool; const JOB_PROPOSES_ONLY: bool; const CACHE_KEYED: bool
  type Status = Absent | Proposed | Accepted | Stale | Rejected
  type Link = { from: int, to: int, fromGen: int, toGen: int, status: Status, byPerson: bool, owners: bool }
  type Used = { link: int, fromGen: int, toGen: int }
  type Code = NoCode | NotOwners | VersionChanged | NotAllowed | NotCurrent
  var gen: int -> int              // a Place's current generation; 0 once the Place is gone
  var mapGen: int -> int           // its active revision's generation (0004); 0 for none
  var links: int -> Link           // stored on the `from` Place
  var version: int -> int          // placeLinksVersion
  var proposals: int -> Used       // the job's artifacts, by linkId
  var job: { busy: bool, from: int, to: int, fromGen: int, toGen: int }
  var reads: int -> (int -> int)   // each reviewer's last read of each Place's version
  var cache: { built: bool, key: int -> (int, int), input: Set[Used] }   // placeNetworkFor
  var lastWrite: { code: Code, stored: bool, unchanged: bool, expected: int, before: int }
  var lastAnswer: { origin: int, viaMap: bool, originGen: int, used: Set[Used], reached: Set[int], rebuilt: bool }
  var retired: Set[int]; var everAccepted: Set[int]
  // actions: newGeneration(p), removePlace(p), activateMap(p), startJob(from, to), finishJob,
  //          readPlace(r, p), write(r, linkId, decision, owners), answer(origin, viaMap)
}
module placeLinks { import placeLinkModel(CHECK_GENERATIONS = true, CHECK_VERSION = true,
                                          JOB_PROPOSES_ONLY = true, CACHE_KEYED = true).* }
// and one module per planted bug, as in the table above
```

- **Steps.** `newGeneration` and `removePlace` mark stale, in the same step, every proposed or accepted link that names
  the old generation, and raise the holder's version. `write` checks in 0007's order: owners, the held record
  (`unchanged`), the version, the transition, the current generations. Each refusal is a `Code`, which the replay maps to
  0007's answer. `answer` with `viaMap` needs `mapGen[origin] == gen[origin]`. It takes `cache.input` when the key
  matches every Place's version and generation, and otherwise rebuilds it from `networkInputFromPlaces`. `reached` is the
  origin's component over that input, walked either way, and `used` is every link in it that touches a reached Place.
  Every step but `answer` resets `lastAnswer`, and every step but `write` resets `lastWrite`, as `frameModel` resets its
  `lastWrite`.
- **Invariants.**
  - `noAnswerThroughASupersededGeneration`: both generations of every used link are current, and so is the origin's for
    an answer via a map.
  - `onlyPersonAcceptedLinksAreUsed`: every used link is `accepted`, and a person wrote it.
  - `aNewGenerationStalesItsLinks`: no proposed or accepted link names a generation that is not current.
  - `aRetiredLinkNeverReturns`: a link that went stale or was rejected stays so.
  - `acceptedOnlyByOwnersOfBoth`.
  - `aLinkWriteNeedsTheVersionItRead`: a stored write named the version it found.
- **Witnesses.** `answeredThroughTwoLinks`, `cacheRebuiltAfterANewGeneration`, `acceptedLinkWentStale`,
  `proposalOfASupersededGenerationRefused`, `staleReadRefused`, `acceptRefusedWithoutBothOwners`,
  `acceptedThenWithdrawn` and `relinkedAfterANewGeneration`.
- **Tests** (`placeLinksTest.qnt`). `aLinkIsUsedOnlyOnceAcceptedTest`, `aNewGenerationStalesTheLinkTest`,
  `aWriteFromAnOldReadIsRefusedTest`, `aProposalOfASupersededGenerationIsRefusedTest`,
  `theCacheIsRebuiltAfterAFrameChangeTest` and `acceptingNeedsBothOwnersTest`. The progress test is
  `relinkAfterANewGenerationTest`: link, stale, re-measure, accept, answer again. Staleness is never a dead end.

The registry entry, appended to `.agent-configs/specs.toml`:

```toml
[[spec]]
id = "place-link-staleness"
title = "Place links: a new frame generation stales every link that names the old one, links are used only once a person accepts them, and no answer passes through a superseded generation"
kind = "protocol"
tool = "quint"
status = "checked"
gate = "advisory"
artefacts = ["spec/quint/placeLinks.qnt", "spec/quint/placeLinksTest.qnt", "spec/quint/check-links.mjs"]
covers = [
  "server/wp-a-projects.ts",
  "src/world/place-links.ts",
  "server/world/place_link_write.ts",
  "server/world/place_link_routes.ts",
  "server/register/place_link.ts",
  "src/world/place-network.ts",
  "src/world/vps-maps.ts",
  "server/vps/localize_answer.ts",
  "server/agent_mcp/linked_places.ts",
]
docs = ["docs/adr/0018-place-network-and-visual-localization.md", "docs/adr/0011-frame-generations.md"]
requires = ["node", "quint"]
check = ["npm", "run", "--silent", "spec:links"]
timeout_seconds = 300
properties = [
  "noAnswerThroughASupersededGeneration", "onlyPersonAcceptedLinksAreUsed", "aNewGenerationStalesItsLinks",
  "aRetiredLinkNeverReturns", "acceptedOnlyByOwnersOfBoth", "aLinkWriteNeedsTheVersionItRead",
  "relinkAfterANewGenerationTest (progress: staleness is never a dead end)",
]
notes = "One model, placeLinkModel: three Places, generation ids minted once (frameModel's rule, assumed), links stored on their from Place behind a compare-and-swap on placeLinksVersion, proposals as job artifacts, and the solve as reachability over accepted current links, with a cache keyed on every Place's versions and frame. Planted bugs: placeLinksWithoutGenerationCheck, placeLinksWithoutVersionCheck, placeLinksAppliedByTheJob, placeLinksStaleCache. Replays come with 0007 (links) and 0008 (the network). `node spec/quint/check-links.mjs --deep` adds Apalache (Java 21, port 8846)."
```

## Definition of Done

- [x] `npm run spec:links` passes on this PC (Windows, PowerShell), with `QUINT_HOME` set as `spec/README.md` says.
- [x] Each planted bug fails with its line, and each witness is observed.
- [ ] The entry validates (`agentctl spec validate --repo .`, where CI-Agent-Sync is installed). The CLAUDE.md table
  and `spec/README.md` list it.

## Tests

- [x] `spec/quint/check-links.mjs` mirrors `check-world.mjs` for one model. Its steps, in order:
  1. the pinned quint is there, `QUINT_HOME` is set, and `quint --version` prints 0.34.0;
  2. the model and the tests typecheck;
  3. `quint test --main placeLinksTest` passes, with the count and each test named;
  4. `quint run --main placeLinks` checks every invariant, and its "Checked invariants" line names each declared one;
  5. each witness prints `[observed]`;
  6. each planted bug exits 1, with its line;
  7. `--mbt` writes 300 traces to a scratch folder, and the gate counts them. 0007 and 0008 replay them.
  8. `--deep` runs Apalache, to a depth measured on the first green run and written beside the model, as the world
     gate records its depths.
  It ends with the verification line, in `check-world.mjs`'s format.
- [x] `npm run test:spec:gate` still passes: the gate helpers do not change.

```
npm run spec:install
npm run spec:links
node spec/quint/check-links.mjs --deep        # optional; needs Java 21
npm run test:spec:gate
```

## Acceptance Criteria

- [x] Given the model with every switch on, `quint run` finds no violation in 10,000 traces of 40 steps.
- [x] Given `placeLinksStaleCache`, `quint run` finds an answer through a link one of whose Places has a newer generation.
- [ ] Given 0007's and 0008's replays as planned above, no action of the model needs a new name or a new pick.

## Risks / potential issues

- **Risk:** the model drifts from 0007's route while 0007 is being built. — **Mitigation:** 0007 depends on this ticket,
  and its replay compares every step. A rule that changes changes here first (CLAUDE.md rule 2).
- **Risk:** the bounds hide a longer chain. — **Mitigation:** three Places give a two-link chain and a loop, and `--deep`
  checks every path to its depth.
- **Risk:** the gate outgrows `timeout_seconds`. — **Mitigation:** measure it on the first green run. Raising the limit
  is not a weakening; lowering a bound would be.

## Subtasks

1. [x] `placeLinks.qnt`: the model, its invariants, witnesses and planted bugs.
2. [x] `placeLinksTest.qnt`: the scenarios and the progress test.
3. [x] `check-links.mjs` and the `spec:links` script.
4. [ ] The registry entry, the CLAUDE.md table, `spec/README.md`, and the atlas badge on landing.
