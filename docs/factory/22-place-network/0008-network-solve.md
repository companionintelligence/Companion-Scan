> **Type:** Backend (shared, browser-safe module)
> **Wave:** 22-place-network
> **Branch:** `feat/place-network-solve`
> **Commit style:** `feat(place-network): summary`
> **Design:** [ADR 0018](../../adr/0018-place-network-and-visual-localization.md), decisions 5 and 11; stage 5 of
> [the OpenVPS pilot](../../pipelines/openvps.md)
> **Dependencies:** 0006 (its Quint spec covers this module: no answer passes through a stale link), 0007 (`PlaceLink`,
> `effectivePlaceLinkStatus`, `georeferenceTransform`)

## Goal

One pure module turns the accepted, current Place links into a solved network: for each Place a transform to a root
held fixed and an uncertainty, a report of how well each loop closes, the other georeferences as checks, and a GeoPose
where the chain reaches an ellipsoidal height. The editor (0009) and the agent endpoint (0010) read the same answer.

## Non-goals

- No route, job, UI or stored result. Nothing here writes a link, a scan or a georeference.
- Do not use a `proposed`, `rejected` or stale link, a `georeference`-method link or 0007's prior as a measurement.
- Do not store a derived georeference or GeoPose, and do not export one: the caller decides what leaves the server.
- Do not refine links or re-fit evidence: links come in as 0007 stored them.

## Pinned conventions

- **ADR 0001 and 0002.** New module `src/world/place-network.ts`, browser-safe like `georef.ts` and
  `frame-generations.ts` (no Node or DOM reference, imports only from `src/world/`). It reuses `effectivePlaceLinkStatus`
  and `georeferenceTransform` (0007); `ACCURACY_FLOORS`, `readStoredGeoreference`, `georeferenceFrameState`,
  `ellipsoidalHeightM`, `toGeoPoseBasicQuaternion`, `placeFrameToScene`, `accuracyAt` (`georef.ts`); `enuToGeodetic`,
  `enuFromScene` (`enu.ts`); `multiplyMat4` (`mat4.ts`); `invertAffine` (`anchor-placement.ts`); `normaliseBearingDeg`
  (`geo.ts`); `frameIdOf` (`frame-generations.ts`); `placeFrameRevision` (`spatial-frame.ts`). Searched first: no pose
  graph exists. `fitRigid2D` fits at most 8 tapped points; `umeyamaSimilarity` is server-only and fits point sets.
- **Conventions are 0007's.** Column-major; `x_to = scale · R · x_from + t`; a link's covariance is that of
  `params(Z⁻¹ · truth)` in its `from` frame's axes, `params` = (x, y, z, yaw) for 4 and (x, y, z, rotation vector,
  ln scale) for 7; yaw is right-handed about +Y, wrapped to (-π, π].
- **Unknowns.** `X_p` carries Place `p`'s frame into the root's (`x_root = X_p · x_p`); `X_root` is the identity. A link
  `Z` from `a` to `b` has residual `e = params(Z⁻¹ · X_b⁻¹ · X_a)` and cost `ρ(eᵀ Σ⁻¹ e)`.
- **Robust least squares.** Gauss-Newton with iteratively reweighted Huber weights, `HUBER_K = 1.345` on the whitened
  residual norm; Jacobians by central differences with a step of 1e-6 (m, rad, ln scale); a dense Cholesky solve. Start:
  a spanning tree built breadth-first from the root, links in `linkId` order, each Place placed by composing measured
  links. Stop at a largest step under 1e-10 or after 50 iterations; `converged` says which. Adopted, not measured.
- **Components.** Places joined by included links are solved apart, each with its own root. A component is solved in 4
  degrees of freedom when every link in it has `dof: 4`, else in 7, and then a 4-DoF link adds tilt and ln-scale
  residuals of sigma `LEVEL_LINK_TILT_SIGMA_DEG = 0.5` and `LEVEL_LINK_SCALE_SIGMA = 0.005`. Adopted, not measured.
- **Root.** Per component, among Places with a usable georeference, one that reads (`readStoredGeoreference`) and was
  made against the frame the Place holds (`georeferenceFrameState(…) === 'matches'`, the rule 0005 applies to a GeoPose):
  the smallest `ACCURACY_FLOORS[source].originM`, then `.bearingDeg`, then `origin.accuracyM`, then
  `bearingAccuracyDeg`, then `projectId` in code-unit order. With none: the smallest `projectId`, and `onEarth: false`.
  Only usable georeferences are checks.
- **Uncertainty.** `(Jᵀ W J)⁻¹` at the solution, with the last weights, kept whole per component
  (`NetworkComponent.covariance`, row-major over `projectIds` without the root). Each Place also keeps its `dof × dof`
  block; `sigma.positionM` is the root of the trace of its position block, `sigma.yawDeg` and (7) `sigma.scaleRel` the
  roots of their diagonal terms. `relativePlacePose(solution, a, b)` reads the whole matrix, so it holds between two
  non-roots.
- **Loops.** One per included link outside the spanning tree. Its closing error is the product of the measured links
  around the loop (inverted where walked backwards), from that link's `from` Place: translation in m, rotation angle in
  degrees, scale ratio. `withinCheck` when at most `LOOP_CHECK = { translationM: 0.5, rotationDeg: 10 }` (ADR 0018:
  adopted, not measured; the wave's gate for 0007 and 0008).
- **Checks.** For every other Place `q` with a usable georeference in an `onEarth` component:
  `georeferenceTransform(g_q, g_root)` against `X_q`, horizontal distance of the translations and wrapped yaw difference.
  `allowedM = GEOREF_CHECK_FACTOR · hypot(prior.positionSigmaM, sigma.positionM)`, `allowedDeg` alike,
  `GEOREF_CHECK_FACTOR = 2` (adopted, not measured). A check never feeds the solve.
- **GeoPose, only with an ellipsoidal height.** `placeGeoPose(solution, projects, projectId)` answers only for a Place
  of an `onEarth`, 4-DoF component whose root has `ellipsoidalHeightM(…) !== null`. It builds a record from the root's:
  `origin` is `enuToGeodetic(root origin at its height, enuFromScene(placeFrameToScene(g_root) · t_q))`, `bearingDeg` is
  `normaliseBearingDeg(g_root.bearingDeg - yawDeg(X_q))`, `origin.accuracyM` is
  `hypot(accuracyAt(g_root, |t_q|), sigma.positionM)`, `bearingAccuracyDeg` is
  `hypot(g_root.bearingAccuracyDeg, sigma.yawDeg)`, and `anchorRef` is `q`'s `frameId`. It hands the record to
  `toGeoPoseBasicQuaternion` and drops it. Otherwise `null` with `'not-on-earth'`, `'no-ellipsoidal-height'` or
  `'not-level'` (the quaternion holds a heading only). So `meta.hSource` is always `'ellipsoid'`.
- **One rule for what enters.** `networkInputFromPlaces(projects)` takes links whose `effectivePlaceLinkStatus` is
  `accepted` and whose `method` is not `georeference`, and lists every other link in `excluded` with its reason. Nothing
  else builds an input: it is what 0006's property "no answer passes through a stale link" holds.
- **Cache.** `placeNetworkFor(projects)` keeps one solution keyed by every Place's `projectId`, `placeLinksVersion`,
  `georefVersion` and `placeFrameRevision`, so a changed link, georeference or frame recomputes it. No I/O.
- **Keys and order.** Places are keyed in `Map`s, never plain objects (an id may read `__proto__`, as `types.ts`
  warns). Output lists are sorted by `projectId` and `linkId`, so the same input in any order gives the same answer.
  `MAX_NETWORK_PLACES = 64` per component (adopted, it bounds the whole covariance): past it the component is
  `'too-large'` and not solved.

## Before implementation

- ADR 0018; 0006's spec, its registry entry and its conformance test; 0007 as landed.
- `src/world/georef.ts` (floors, `accuracyAt`, the GeoPose export), `src/world/enu.ts`, `src/world/mat4.ts`.
- How a pure shared module is tested under Node: `tests/unit/node/wp-15a-register-proposal.test.ts` (a `wp-*.test.ts`
  name is what puts a file into `npm run test:wave`, and so into `npm run verify`).

## Open questions & answers

- Q: ADR 0018 decision 6 answers a localization in every linked Place, which needs this module, and 0005 comes first.
  Which ticket wires the solve into `POST /api/vps/localize`? — A: 0011 (linked answers), decided when the wave was
  reconciled on 2026-11-29.
- Q: How is a component with both 4- and 7-DoF links solved? — A (proposed by this ticket, owner to confirm): in 7, with
  the level priors above on the 4-DoF links.
- Q: The ADR names the smallest floor and nothing else. Ties, an unconfirmed seed, a record with no `anchorRef`? — A
  (proposed): floors, then the claims, then the id; a seed takes part at its 10 m floor (`rootConfirmed` says whether a
  person confirmed the root); a record without `anchorRef` reads `'unknown'` and takes no part until it is saved again.
- Q: How strict is a georeference check? — A (proposed): twice the combined one-sigma, adopted, not measured.
- Q: 0006 may name the input builder and the excluded reasons differently, and must list this file in its `covers`. —
  OPEN: take 0006's names; a `covers` without this file is 0006's to fix.

## Files impacted

- New: `src/world/place-network.ts`, `tests/unit/node/wp-22-place-network-solve.test.ts`,
  `tests/unit/node/support/place-networks.ts` (synthetic networks: Places, frames, links with exact or perturbed
  transforms; 0009's node tests reuse it).
- Changed: `docs/architecture.md` (one paragraph), `docs/pipelines/openvps.md` (stage 5 points here),
  `docs/factory/atlas.html` (flip `22-place-network/0008`).

## Schema required

None stored. The module's types:

```ts
export interface NetworkLink {
  linkId: string; from: string; to: string; transform: number[]; scale: number; dof: 4 | 7; covariance: number[]
}
export interface NetworkPlace { projectId: string; frameId: string | null; georeference: ProjectGeoreference | null }
export type ExcludedReason = 'not-accepted' | 'stale' | 'georeference-method' | 'invalid' // a gone Place reads stale
export type Sigma = { positionM: number; yawDeg: number; scaleRel: number | null } // zeros for the root
export interface SolvedPlace {
  projectId: string; rootProjectId: string; toRoot: number[]; scale: number; dof: 4 | 7; covariance: number[]; sigma: Sigma
}
export interface NetworkComponent {
  rootProjectId: string; dof: 4 | 7; projectIds: string[]; onEarth: boolean; rootConfirmed: boolean
  converged: boolean; iterations: number; status: 'solved' | 'too-large'
  covariance: number[] // row-major, (dof · non-root Places)², in projectIds order without the root
}
export interface LoopClosure {
  linkIds: string[]; projectIds: string[]; translationM: number; rotationDeg: number; scaleRatio: number
  withinCheck: boolean
}
export interface GeoreferenceAgreement {
  projectId: string; rootProjectId: string; distanceM: number; yawDiffDeg: number
  allowedM: number; allowedDeg: number; agrees: boolean
}
export interface PlaceNetworkSolution {
  components: NetworkComponent[]; places: SolvedPlace[]; loops: LoopClosure[]; checks: GeoreferenceAgreement[]
  linkWeights: Array<{ linkId: string; weight: number; whitenedResidual: number }>
  excluded: Array<{ linkId: string; reason: ExcludedReason }>
}
type NetworkInput = { places: NetworkPlace[]; links: NetworkLink[]; excluded: PlaceNetworkSolution['excluded'] }
export function networkInputFromPlaces(projects: readonly Project[]): NetworkInput
export function solvePlaceNetwork(input: NetworkInput): PlaceNetworkSolution
export function placeNetworkFor(projects: readonly Project[]): PlaceNetworkSolution
export function relativePlacePose(s: PlaceNetworkSolution, from: string, to: string):
  { transform: number[]; scale: number; sigma: Sigma } | null
export function placeGeoPose(s: PlaceNetworkSolution, projects: readonly Project[], projectId: string):
  { geopose: GeoPoseExport } | { geopose: null; reason: 'not-on-earth' | 'no-ellipsoidal-height' | 'not-level' }
```

## Definition of Done

- [ ] The module solves chains, loops and networks with a bad link, in 4 and 7 degrees of freedom, as pinned.
- [ ] Only accepted, current links enter; every other link is listed with its reason.
- [ ] A GeoPose comes only from an ellipsoidal height, through `toGeoPoseBasicQuaternion`, never with `h` nominal.
- [ ] 0006's check passes against this module.

## Tests

`tests/unit/node/wp-22-place-network-solve.test.ts`, on synthetic networks from `support/place-networks.ts`:

- [ ] A chain A–B–C of exact 4-DoF links: `toRoot` equals the composed links to 1e-9; `sigma` grows along the chain;
  the root's covariance is zero.
- [ ] A loop A–B–C–A whose closing link (the one outside the breadth-first tree) is perturbed on its `from` side,
  `Z · P`, by 0.30 m and 2°: the loop reports 0.30 m and 2.0° to 1e-6 and `withinCheck`; at 0.80 m it does not.
- [ ] A bad link: four Places, six links of 1 cm and 0.1° sigma, one 3 m and 20° off: its weight in `linkWeights`
  falls under 0.1, and every Place is within 2 cm and 0.2° of the truth.
- [ ] 7-DoF: a size of 1.2 on one link is recovered to 1e-9; a mixed component is solved in 7 with the level priors.
- [ ] The root: survey before map click, the ties, a georeference of another frame or with no `anchorRef` left out,
  none at all.
- [ ] Excluded, with the reason: proposed, rejected, a frame replaced at either end and a deleted Place (`stale`),
  `georeference`, a malformed link.
- [ ] Checks: a consistent georeference agrees; one 30° off does not.
- [ ] GeoPose: an ellipsoidal height gives `h` the root's plus the up offset to 1 mm and the bearing `b - yaw`; an
  orthometric height gives `'no-ellipsoidal-height'`; a 7-DoF component `'not-level'`; no `Project` gains a record.
- [ ] Shuffled input gives a deep-equal answer; a `__proto__` id works; the cache answers again until a version moves.
- [ ] Source shape: the module imports nothing outside `src/world/` and no `node:` module.

```
node --experimental-strip-types --no-warnings --test tests/unit/node/wp-22-place-network-solve.test.ts
npm run test:wave
npx tsc --noEmit && npm run typecheck:server
npm run spec:install && npm run spec:links   # 0006's check, as 0005 names it; QUINT_HOME set in this shell
```

## Acceptance Criteria

- [ ] Given two linked Places with independently measured checkpoints, when the network is solved, then every loop
  closes within 0.5 m and 10° and the checkpoints agree (the wave's gate). **Needs two mapped Places.**
- [ ] Given a georeference with a surveyed ellipsoidal height, when a linked Place's GeoPose is read, then its axes,
  height and bearing agree with surveyed outdoor points (stage 5's check). **Needs surveyed points.**

## Risks / potential issues

- **Risk:** the uncertainty is only as good as the links' covariances, which 0007 models and does not measure. —
  **Mitigation:** the words that show it (0009, 0010) call it an estimate; the loop and georeference checks test it.
- **Risk:** a poor start on a long chain. — **Mitigation:** the tree start from measured links; `converged` is reported.
- **Risk:** a component of unrelated Places joined by a wrong link. — **Mitigation:** the loop check, review in 0007.

## Subtasks

1. [ ] The input builder, the components and the root, with their tests.
2. [ ] The 4-DoF solver and its uncertainty: chain, loop and bad-link tests.
3. [ ] 7-DoF and mixed components.
4. [ ] Loops, checks and the GeoPose.
5. [ ] The cache, the docs and the atlas.
