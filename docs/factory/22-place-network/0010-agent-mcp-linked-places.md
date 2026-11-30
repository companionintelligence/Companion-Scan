> **Type:** Backend
> **Wave:** 22-place-network
> **Branch:** `feat/agent-mcp-linked-places`
> **Commit style:** `feat(agent-mcp): summary`
> **Design:** [ADR 0018](../../adr/0018-place-network-and-visual-localization.md), decisions 5 and 10;
> [AGENT_MCP.md](../../operations/AGENT_MCP.md)
> **Dependencies:** 0007 (links, `effectivePlaceLinkStatus`), 0008 (`solvePlaceNetwork`, `relativePlacePose`); and,
> outside this wave, the agent MCP work another session has open in `server/agent_mcp/` (revocable keys, an answer
> contract, `find_object`, `what_changed`, `inventory`), merged to main before this starts

## Goal

An agent that holds the keys of two linked Places sees the link in `list_places`, and can ask for positions in either
Place's frame. It never gets a GeoPose or a georeference, and every answer is cut by the same redaction as today.

## Non-goals

- No GeoPose, georeference, latitude, longitude, height above a datum or bearing, no root, no location check (0008's
  `checks`) and no `placeGeoPose` call: none of the network's Earth side reaches an agent (ADR 0018 decision 10).
- No new tool, no write, no job: the endpoint stays read-only and closed-world.
- Do not mention a Place the presented keys cannot read: not its name, key, id or how many links it has.
- Do not change how keys are taken or checked: that is the other session's (revocable keys).
- Do not merge objects across Places: Things stay matched within one Place.

## Pinned conventions

- **ADR 0001.** No new type outside `server/agent_mcp/`, no new key and no new route. `PlaceSource`
  (`server/agent_mcp/mcp_server.ts`) gains one read, `network()`, which `createFilePlaceSource`
  (`server/agent_mcp/place_source.ts`) builds from the two reads it already has: `deps.readPlaces()` (the registry, now
  holding `placeLinks`) and `places()` (the worlds this request's keys open). Searched: no answer path relates two
  Places today; `describe_place` and `list_objects` answer one Place at a time.
- **Which Places are linked.** The solve runs on the readable Places only: `solvePlaceNetwork(networkInputFromPlaces(
  readable))`, where `readable` is the registry's Places whose world `places()` returns. So a link to a Place the keys do
  not open never enters, and no chain passes through one. Linked means in the same solved component. The endpoint reads
  only component membership and `relativePlacePose` from the solution; it never reads `excluded` aloud.
- **Readability is the source's.** Ask `source.places()`, never `agentCanRead` directly, so the other session's
  revocable keys decide what is readable here too.
- **Frames.** Each Place's own answers give positions in its world's scene, not in the raw Place frame: a scan in the
  Place frame is placed through the georeference when the Place has one (`placeSceneScan`, rule 1,
  `server/world/world_origin.ts`), so the scene is `placeFrameToScene(georef)` times the Place frame, else the frame
  itself. A link is between raw Place frames (0007). A position of Place A asked in B's frame is therefore
  `p_B = S_B · T_B←A · S_A⁻¹ · p_A`, with `S_X = placeFrameToScene(world_X.georeference)` when the world holds one
  and the identity otherwise, and `T_B←A` from `relativePlacePose(solution, A, B)` (scale included for 7 DoF).
  The answer then reads exactly as B's own answers read. `S_A` and `S_B` are used, never sent.
- **`list_places`.** Each entry gains `linkedPlaces: Array<{ place, name, direct, uncertainty: { positionM, yawDeg } }>`:
  the linked Places' keys (`shareSlug`) and names, whether one accepted, current link joins the two, and the
  `relativePlacePose` sigma rounded to centimetres and tenths of a degree. Empty when there are none.
- **Positions in a linked frame.** Every tool whose answer holds positions with `frame: 'place'` takes an optional
  `frame` argument, a linked Place's key or name, resolved by `resolvePlace`. Today that is `list_objects`; of the
  other session's tools, each that returns such positions takes it too (`find_object` and `inventory` are expected to).
  Converted objects carry `frame: 'linked-place'` (`PositionFrame` in `place_facts.ts` gains it) and the answer
  `positionsIn: { place, name, uncertainty: { positionM, yawDeg } }`. Objects in `frame: 'scan'` are not converted.
- **Refusals, in words.** A `frame` that names no readable Place gets the existing "No Place called …" sentence. A
  readable Place in another component: "That Place is not linked to this one by any link this connection can read." A
  readable pair whose only link is stale (`effectivePlaceLinkStatus`): "The link between these Places is out of date:
  one of them has a new reference. Its owner can check it again in the Spatial Editor."
- **Redaction.** An answer that names or converts into Place B goes through `source.redact(value, [world, target])`, so
  both worlds' member tokens and addresses are cut; a failure to cut is the existing refusal.
- **Instructions.** `INSTRUCTIONS` gains: "Places can be linked. list_places shows which; tools that give positions
  take `frame`, a linked Place's key, to give them in that Place's frame. Positions are metres in a Place's own frame,
  never on Earth, and a link's uncertainty is an estimate."
- **Spec.** An answer through a stale link is what 0006's property forbids. If 0006's entry lists
  `server/agent_mcp/` in `covers`, its check runs here; either way a test pins it.

## Before implementation

- `server/agent_mcp/mcp_server.ts`, `place_source.ts` and `place_facts.ts` **as they are on main once the other
  session's work has landed**: the answer contract, the key checks and the new tools' shapes. Do not assume them.
- `docs/operations/AGENT_MCP.md`; `tests/unit/server/agent_mcp_server.test.ts` (`fakeSource`) and
  `agent_mcp_place_source.test.ts`; `server/assist/assist_redaction.ts`.
- `placeSceneScan` and `placeCalibratedScan` (`server/world/world_origin.ts`), `placeFrameToScene`
  (`src/world/georef.ts`); 0007 and 0008 as landed.

## Open questions & answers

- Q: ADR 0018 decision 10 says agents get positions "in a Place frame". For a georeferenced Place the endpoint already
  answers in the world's scene, the Place frame turned to x east and z south, which carries the Place's true bearing. —
  OPEN (the ADR and the code disagree): this ticket keeps each Place's scene as its frame, as its own answers already
  are; answering in the raw Place frame instead changes every existing answer and is a decision for the owner.
- Q: May a chain between two readable Places pass through a Place the keys cannot read? — A (proposed by this ticket,
  owner to confirm): no. The solve runs on the readable Places only, so the answer depends on nothing the agent may not see.
- Q: Which field of the other session's answer contract carries `positionsIn` and its uncertainty? — OPEN until that
  work is on main.
- Q: Which of `find_object`, `what_changed` and `inventory` return positions in a Place frame? — OPEN until landed;
  each one that does takes `frame`, and this ticket lists them here before coding.
- Q: The atlas has no entry for the agent MCP endpoint (only the wave card names 0010), so this change has no diff to
  flip. — OPEN: whoever lands first, this ticket or the other session, adds the entry with its before and after.

## Files impacted

- New: `server/agent_mcp/linked_places.ts` (pure: the readable network, the linked Places of one world, the conversion
  `p_B = S_B · T_B←A · S_A⁻¹ · p_A`, the sentences), `tests/unit/server/agent_mcp_linked_places.test.ts`.
- Changed: `server/agent_mcp/mcp_server.ts` (`PlaceSource.network`, `list_places`, the `frame` argument, `INSTRUCTIONS`),
  `server/agent_mcp/place_source.ts`, `server/agent_mcp/place_facts.ts` (`PositionFrame`),
  `tests/unit/server/agent_mcp_server.test.ts` (`fakeSource` gains `network`), `agent_mcp_place_source.test.ts`,
  `docs/operations/AGENT_MCP.md` (the tools table, "What an agent's model can see"), `docs/factory/atlas.html`.

## Schema required

No stored data. The source's new read:

```ts
export interface AgentLinkedPlace {
  world: WorldProject
  direct: boolean
  /** From the asking Place's raw frame to this one's (0008), scale included. */
  pose: { transform: number[]; scale: number; sigma: { positionM: number; yawDeg: number; scaleRel: number | null } }
}
export interface AgentPlaceNetwork {
  linked(world: WorldProject): AgentLinkedPlace[]
  why(from: WorldProject, to: WorldProject): 'linked' | 'not-linked' | 'out-of-date'
}
// PlaceSource gains: network(): Promise<AgentPlaceNetwork>
// PositionFrame becomes 'place' | 'scan' | 'linked-place'
```

## Definition of Done

- [ ] `list_places` names the linked Places the keys open, with the uncertainty, and nothing else of the network.
- [ ] `list_objects`, and each landed tool that returns Place-frame positions, answers in a linked Place's frame.
- [ ] No answer holds a GeoPose, a georeference or anything read from one, and every answer is redacted for both worlds.
- [ ] A stale link is never used, and its sentence says why.
- [ ] AGENT_MCP.md says what linked answers send.

## Tests

`tests/unit/server/agent_mcp_linked_places.test.ts`, with two to four worlds, a registry and links built in the file
(server tests do not import `tests/unit/node/support/`), through the SDK client as `agent_mcp_server.test.ts` does:

- [ ] `list_places` with the keys of A, B and C (A–B linked, B–C linked): B is `direct` from A, C is not; with only A's
  and C's keys, neither is linked to the other, and B's name and key appear nowhere in the answer's text.
- [ ] A Place D linked to A whose key was not presented appears in no answer, by name, key, id or count.
- [ ] `list_objects` with `frame: B`: each position equals `S_B · T_B←A · S_A⁻¹ · p` to 1e-9 for A and B
  georeferenced at different bearings, for neither, and for one of them; `frame: 'scan'` objects are unchanged;
  `positionsIn` is present.
- [ ] A link made stale by a new frame on B: B leaves `linkedPlaces`, and `frame: B` gets the out-of-date sentence.
- [ ] `frame` naming an unreadable Place gets the existing "No Place called" sentence and nothing more.
- [ ] No key of any answer is `lat`, `lng`, `latitude`, `longitude`, `bearing`, `bearingDeg`, `geopose`, `georeference`
  or `altitudeM`, and no member token of A or B is in the text.
- [ ] A key the source no longer opens (a key revoked through the other session's work) drops its Place from every link.

```
npm run typecheck:server
node --test --test-concurrency=1 tests/unit/server/agent_mcp_linked_places.test.ts
node --test --test-concurrency=1 tests/unit/server/agent_mcp_server.test.ts tests/unit/server/agent_mcp_place_source.test.ts
npm run test:server
npm run spec:links   # 0006's check, as 0005 names it, when its covers lists server/agent_mcp/
```

## Acceptance Criteria

- [ ] Given an agent set up with the view-only links of two linked Places, when it asks where an object of one is in
  the other's frame, then it gets metres with an uncertainty and no location on Earth. **Needs two linked Places and an
  agent (Share > Connect an AI agent).**
- [ ] Given a frame replaced on one Place, when the agent asks again, then it is told the link is out of date.

## Risks / potential issues

- **Risk:** the other session's changes and this one touch the same three files. — **Mitigation:** start after it is on
  main; read the landed files; keep the conversion in its own module.
- **Risk:** a turn applied the wrong way round shows only on georeferenced Places. — **Mitigation:** the test with two
  bearings, and one with a 7-DoF link.
- **Risk:** linked frames hand an agent's model provider how two Places lie to each other. — **Mitigation:** only with
  both Places' view-only keys; AGENT_MCP.md says so under what can be sent.
- **Risk:** an agent reads a converted position as exact. — **Mitigation:** `uncertainty` on every converted answer, and
  the instructions say it is an estimate.

## Subtasks

1. [ ] `linked_places.ts`: the readable network, the conversion and the sentences, with their tests.
2. [ ] `PlaceSource.network` in the file source and in `fakeSource`.
3. [ ] `list_places`, the `frame` argument on each position tool, `INSTRUCTIONS`.
4. [ ] AGENT_MCP.md and the atlas.
