> **Type:** Backend
> **Wave:** 22-place-network
> **Branch:** `feat/vps-linked-answers`
> **Commit style:** `feat(vps): summary`
> **Design:** [ADR 0018](../../adr/0018-place-network-and-visual-localization.md), decisions 5 and 6
> **Dependencies:** 0005 (the route, `LocalizeAnswer`, `PlacePose.via`, the `ambiguous` rule), 0006 (the rule this
> must keep: no answer passes through a stale link), 0007 (`effectivePlaceLinkStatus`), 0008 (`placeNetworkFor`,
> `relativePlacePose`, `placeGeoPose`)

## Goal

An accepted localization also answers in every Place linked to the answering one, for each Place the request carries a
scanner token for. Two matching maps of linked Places stop being refused as `ambiguous` when the network says they
agree. 0005 answers in the matching Place only, and 0008 builds no route, so this ticket joins them.

## Non-goals

- No change to the solve, the link rules, the worker, the accept rule or the route's key and rate limit.
- No pose in a Place the request carries no scanner token for, even when the network reaches it.
- No GeoPose of its own on a linked pose: the camera has one position on the Earth, so at most one GeoPose is given,
  on the answering Place's pose.
- No new refusal word and no new setting.

## Pinned conventions

- **ADR 0001.** Extends 0005's `LocalizeAnswer`: more `PlacePose` entries with `via: 'link'`, and one optional
  provenance field. No new type, route, job or store.
- **Which Places.** For the answering Place A and every other Place X with a scanner token in the request:
  `relativePlacePose(placeNetworkFor(projects), A, X)`. A `null` (another component, or X not solved) gives no pose for
  X. The solution never holds a link that is stale, rejected or not accepted (0008's `excluded`), so the 0006 rule
  holds by construction. The replay below checks it.
- **The pose in X.** `p_X = T_{A→X} · p_A`, and the rotation is composed the same way, in scene axes (ADR 0015).
  `frameId` is X's current frame id.
- **Covariance.** The linked pose's `COV_POSE6` is the answering pose's, plus the relative pose's one-standard-deviation
  `sigma`: `sigma.positionM²` on x, y and z, and `sigma.yawDeg²` (in rad²) on `ry`, rotation about up in scene axes.
  When the answering pose has `COV_NONE`, the linked one has `COV_NONE` too.
- **GeoPose.** Only on the answering Place's pose. When A's component is on the Earth, `placeGeoPose(solution,
  projects, A)` supplies it, so a better-located root is used. Otherwise 0005's own rule applies. `placeGeoPose`
  refuses a tilted (7-DoF) component and a missing ellipsoidal height, and its refusal means no GeoPose. A height of 0
  is never written as a stand-in.
- **Two matching maps of linked Places.** When the best two candidates belong to the same component, map B's answer is
  moved into A's frame with `relativePlacePose`. If the two answers agree within 0.5 m and 10° (the loop check's limits,
  adopted, not measured), the better one answers and nothing is refused. If they disagree, the answer is `ambiguous`,
  as in 0005. Candidates in different components keep 0005's rule unchanged.
- **Provenance.** `network?: { rootProjectId: string; linkIds: string[] }`: the component's root and the accepted links
  of the component. It is present only when a linked pose was given or linked candidates were reconciled.
- **Pure core.** `linkedPoses(answer, solution, requestTokens)` in `server/vps/localize_answer.ts` takes no I/O, so
  0006's replays can drive it.

## Before implementation

- 0005's `server/vps/localize_answer.ts` and `server/vps/localize_route.ts`, as landed.
- 0008's `src/world/place-network.ts` (`placeNetworkFor`, `relativePlacePose`, `placeGeoPose`), and its fixtures in
  `tests/unit/node/support/place-networks.ts`.
- 0006's `spec/quint/placeLinks.qnt`, its invariant on answers, and the gate `npm run spec:links`.
- ADR 0015's scene axes, for which rotation is `ry`.

## Open questions & answers

- Q: Should a linked pose also need the token of every Place between A and X? — A: no. The solve gives X's pose from
  the whole component, not along a path. The answer shows only A and X, and the request holds tokens for both.
- Q: One GeoPose or one per Place? — A: one, on the answering pose. It is the same camera.
- Q: Is 0.5 m and 10° the right agreement limit between linked maps? — A: adopted from the loop check, not measured.
  Revisit with device data.

## Files impacted

- Changed: `server/vps/localize_answer.ts` (`linkedPoses`, the linked candidate rule, the provenance field),
  `server/vps/localize_route.ts` (passes the network solution and the request's tokens), `docs/pipelines/openvps.md`
  (linked answers), `docs/factory/atlas.html` (flip this ticket's diff on landing).
- New: `tests/unit/server/localize_linked.test.ts`, and the localize replay in 0006's gate
  (`scripts/specs/check-links.mjs` step list).

## Schema required

```ts
// server/vps/localize_answer.ts: 0005's types, extended
export interface LocalizeProvenance { /* 0005's fields */ network?: { rootProjectId: string; linkIds: string[] } }
export function linkedPoses(
  answer: PlacePose, solution: PlaceNetworkSolution, tokenProjectIds: readonly string[], projects: readonly Project[],
): PlacePose[]                                              // via: 'link', one per reachable Place with a token
export const LINKED_AGREEMENT_M = 0.5, LINKED_AGREEMENT_DEG = 10   // adopted, not measured (ADR 0005 rule 5)
```

## Definition of Done

- [ ] An accepted answer lists a `via: 'link'` pose for every linked Place the request holds a scanner token for, and
  none for any other Place.
- [ ] Each linked pose's covariance adds the relative pose's sigma as pinned, and carries no GeoPose.
- [ ] Two agreeing maps of linked Places answer, two disagreeing ones are `ambiguous`, and unlinked ones are unchanged.
- [ ] A link that turns stale between two requests drops the linked pose on the next one.

## Tests

- [ ] `tests/unit/server/localize_linked.test.ts`, with a fake worker and 0008's network fixtures:
  - a chain A to B to C, with tokens for A and C, gives poses in A and C and none in B;
  - the pose in C equals the composed transforms, within float tolerance;
  - the covariance grows by the sigma as pinned;
  - a stale or rejected link gives no linked pose;
  - two linked maps that agree give no `ambiguous`; two that disagree, and two unlinked ones, do;
  - the provenance names the root and the links;
  - no linked pose carries a GeoPose, and no height of 0 is ever written.
- [ ] 0006's gate replays the model's answer traces through `linkedPoses`.

```
npm run typecheck:server
node --experimental-strip-types --no-warnings --test tests/unit/server/localize_linked.test.ts
npm run test:server
npm run spec:install && npm run spec:links
```

## Acceptance Criteria

- [ ] Given Home and Studio linked and accepted, and a request holding both scanner tokens, when the camera is matched
  in Home's map, then the answer holds poses in both, with the Studio pose's uncertainty larger by the link's.
- [ ] Given Studio's frame replaced since the link was accepted, when the same request runs, then only Home's pose is
  given.
- [ ] A real two-Place walk on a device. **Needs 0007's links measured on two real Places.**

## Risks / potential issues

- **Risk:** a linked pose reads as precise as the matched one. — **Mitigation:** its covariance always includes the
  link's sigma, and the answer names `via: 'link'`.
- **Risk:** reconciling linked candidates hides a wrong room in a look-alike building. — **Mitigation:** only
  candidates in one component are reconciled, and only when they agree. The pilot's wrong-room queries run again on a
  linked pair before this ships.
- **Risk:** the solve runs on every request. — **Mitigation:** `placeNetworkFor`'s cache, refreshed only when links or
  georeferences change.

## Subtasks

1. [ ] `linkedPoses` and the covariance rule, with unit tests.
2. [ ] The linked-candidate rule in the accept path, with tests.
3. [ ] The route passes the solution and tokens, and the provenance field is added.
4. [ ] The localize replay in 0006's gate.
5. [ ] `docs/pipelines/openvps.md` and the atlas.
