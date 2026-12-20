# Wave 21: Spatial map and agent tools

> **Assistant access.** Choose [Ask Companion](../../operations/SCENE_COMPANION.md) for a conversation in Scan or [Agent MCP](../../operations/AGENT_MCP.md) for an external assistant. Check [the MCP contract](../../../tests/unit/server/agent_mcp_server.test.ts) before adding tools.

Planned on 2026-11-29. The owner asked for three things that day:

- the agent MCP endpoint (Companion-Scan #329, merged as `03291a3`), so that their own AI agent can answer questions
  about a scanned home or office;
- a deep comparison with [openreality](https://github.com/reality-opened/openreality) (BSD-2-Clause), read at commit
  `86f545d`;
- a plan for spatial-map agent skills and the spatial reasoning this repo could add.

This wave covers phases 1 and 2 of that plan. Phase 1 builds a spatial map per Place. Phase 2 adds fixed-rule spatial
tools that work on that map. Phase 3, agent skills that chain those tools, is deferred (see the end of this README).

This wave was rebased onto main at `f5d7215` on 2026-11-30. Three changes had landed on main since it was drafted:

- **#334.** Agent keys that expire and can be revoked. The answer contract: every figure is `{value, unit, basis,
  method, confidence, evidence}`, and every tool has an `outputSchema`. Ids of Things matched in memory are stable
  across requests.
- **#335.** `find_object`, `what_changed`, `inventory` and `count_objects`.
- **#333.** A building is one Place, and its rooms are its Areas.

So this wave dropped its own object-history ticket, because `what_changed` and `find_object` answer that. It turned
`where_is` into spatial context added to `find_object` (0006). And it puts every figure through the answer contract.

At planning time (`f6d8bff`; checked again at `f5d7215`), the agent MCP's read-only tools:

- They answered counts, floor area, seating, colours and materials. From #335 on, they also answer where an object was
  last seen and in which Area, and what moved, went missing or appeared.
- No tool knew about rooms, walls, doors or surfaces, or where one object stood relative to another. None knew how much
  floor was clear, or a way through a room.
- Repeat sightings of one object merged only when they were within 0.75 m of each other, whatever the object's size.
  A sofa seen from three sides could count as two or three sofas.
- On beta-glass, the default Place held 20 scans, none of them placed in the Place. Many were autosaves of the same
  test walks. `describe_place` counted each scan on its own and reported 280 objects and 82 seats. No answer said which
  scans to move or place.

## Tickets

| # | Ticket | Tool(s) added | Status |
|---|---|---|---|
| 0001 | [Size-relative merge of repeat sightings](0001-size-relative-thing-merge.md) | none | partial: built in #466, but for the corpus counts |
| 0002 | [Place readiness in answers, and clean-up guidance](0002-place-readiness-guidance.md) | none (`describe_place` gains `readiness`) | planned |
| 0003 | [Spatial map per frame](0003-spatial-map.md) | `get_spatial_map` | planned |
| 0004 | [Occupancy grid](0004-occupancy-grid.md) | none (used by 0009 to 0011) | planned |
| 0005 | [Map image and spatial map resource](0005-map-image-and-resource.md) | `get_map_image`, resource `companion-scan://places/{place}/spatial-map` | planned |
| 0006 | [Where it stands, and what is near it](0006-where-is-and-objects-near.md) | `objects_near`; `find_object` gains `spatial` | planned |
| 0007 | [Object relations](0007-object-relations.md) | `object_relations` | planned |
| 0008 | [Measure](0008-measure.md) | `measure` | planned |
| 0009 | [Free floor space](0009-free-space.md) | `free_space` | planned |
| 0010 | [Will it fit](0010-will-it-fit.md) | `will_it_fit` | planned |
| 0011 | [Route through the Place](0011-route.md) | `route` | planned |

The object-history ticket drafted as 0012 was dropped on the rebase, because main's `what_changed` and `find_object`
(#335) answer it.

## Order and parallel work

Recommended first step: 0001 and 0002, then 0003, then 0006, 0007 and 0008. Those three tickets hold the four tools that
need only the map: find, near, relations and measure.

- **0001 and 0002** can run in parallel.
  - Both change `placeObjects` in `server/agent_mcp/place_facts.ts`. 0001 changes its merge note and adds
    `needsReview`. 0002 changes which scans it reads, since superseded autosaves are skipped.
  - Whichever lands second rebases.
- **0003** needs 0001, because it reads `ThingObservation.box` and `ThingObservation.placement`.
- **0004, 0005, 0006, 0007 and 0008** need 0003. They can be drafted in parallel, but they land one at a time, because
  each one registers its tools in the same block of `server/agent_mcp/mcp_server.ts`.
- **0009 and 0011** need 0004. **0010** needs 0004 and 0009, since it reuses 0009's clear-rectangle search.

These shared files force the one-at-a-time landing. Each conflict in them is an append, so rebase onto whatever has
landed:

- `server/agent_mcp/mcp_server.ts`: tool registration, and the `INSTRUCTIONS` string.
- `tests/unit/server/agent_mcp_server.test.ts`: protocol cases over the SDK client.
- `docs/operations/AGENT_MCP.md`: the tools table and "How the figures are reached".
- `docs/factory/atlas.html`: badges.
- `server/agent_mcp/spatial_geometry.ts`: 0003 creates it, and later tickets add functions to it. No ticket changes a
  function another ticket added.
- `tests/unit/server/agent_mcp_fixtures.ts`: 0003 creates the synthetic flat, and 0006 to 0011 add objects to it. No
  ticket changes the size or position of an object another ticket's tests rely on.

## Design pinned for the whole wave

The tickets depend on each other, so these rules are fixed here once.

- **Where the code lives.**
  - Pure modules go under `server/agent_mcp/`, tested with `node:test` in `tests/unit/server/agent_mcp_*.test.ts`.
  - Plan geometry that the editor and the server share moves to `src/shared/plan-geometry.ts` (0003).
  - The schematic map's drawing moves to `src/shared/schematic-map.ts` (0005).
  - Server code never imports from `src/viewer/`. At planning time no server module did.
- **Nothing new to configure or store** ([ADR 0001](../../adr/0001-reuse-existing-domain-model.md)).
  - No setting, job type, route, token type or stored file.
  - Everything is computed per request from what the server already stores: world files, scan sidecars, floor-plan
    files and keyframe logs.
  - The only change to stored data is three optional fields, written by thing correspondence (0001):
    `ThingObservation.box`, `ThingObservation.placement` and `Thing.review`.
- **Frames.** Positions compare only inside one frame.
  - The Place frame holds every scan placed in the Place (`scanTakesPartInThingMatching`, `server/thing_match.ts`).
  - Each scan that is not placed is a frame of its own.
  - Every answer names the frame it is in.
- **Units.**
  - Every frame carries `units`, a `FloorPlanUnits` value other than `'cloud'` (`'m'`, `'m-estimated'` or
    `'session'`). It is resolved as the floor plan resolves its units: `floorPlanUnitsFor(floorPlanScaleKind(...))`
    in `server/floor_plan.ts`. A frame of several scans takes the weakest of their units.
  - Every length or area an answer gives is a figure in main's answer contract (`server/agent_mcp/answer_contract.ts`,
    #334), built with its `figure()` or `areaFigure()`:
    - in an `'m'` frame: unit `'m'` or `'m2'`, basis `measured`, with feet or square feet in `converted`;
    - in an `'m-estimated'` frame: the same units, basis `estimated`;
    - in a `'session'` frame: unit `'session'`, never converted.

    0003 adds `'ft'` and `'session'` to `UNITS`. Each ticket adds the `METHODS` tokens its computations need, and
    the tool output schemas in `server/agent_mcp/tool_schemas.ts` are built from the contract's zod schemas, as every
    tool's are on main.
  - A tool that needs metres (the grid, free space, fit, route, and relations with metric thresholds) refuses a
    `'session'` frame and says why. This follows openreality's rule: do not call a length metres until it is known to
    be metres.
- **Areas.** Since #333, a building is one Place and its rooms are its Areas.
  - A map room drawn from a scan that is filed under an Area carries that Area (`scanArea` and `areaRef`,
    `server/agent_mcp/place_queries.ts`), so `count_objects`, `inventory` and the spatial tools name rooms alike.
  - A drawn room is never an Area by itself. Only a person files scans under Areas.
- **Every tool has an `outputSchema`**, and every id a tool takes is returned by another tool, as #334 requires.
  `get_spatial_map` returns the frame, room, wall, door and object ids that 0005 to 0011 take.
- **Plan coordinates.** (u, v) = (x, −z) of the frame, as `FloorPlanFile` and the schematic map use (ADR 0015).
- **Boxes.**
  - A `LevelBox` (0003) is a box that can turn only about the vertical axis, made from an `ObjectBox`.
  - It keeps the box's `basis`: `'scene-volume'` or `'scene-mesh'` means measured, and `'bbox-at-distance'` or
    `'manual'` means estimated.
  - It adds `'facts'` for a box sized from the vision model's `lengthMm`, `widthMm` and `heightMm`.
  - Any answer that rests on a box says whether that box was measured or estimated.
- **Privacy.** The scan assist rules, as #329 applied them, are unchanged.
  - Every answer goes through `answer()` and so through `redactForAssist`.
  - The map image's labels are cut before the image is drawn (0005).
  - What is new is geometry: room outlines, walls and doors. 0003 adds them to the agent MCP paragraph of
    `docs/operations/PRIVACY.md`.
  - Every new tool carries the `READ_ONLY` annotations, and none queues a job or writes a file.
- **Honesty.** These rules come from openreality, where they are written down and tested:
  - A refusal reaches the agent unedited.
  - Every count is a contract figure whose confidence says how far to trust it. It is never `high` when any of its
    objects `needsReview` (0001).
  - A relation or measurement says whether it rests on measured or estimated geometry.
  - A route is not a safety assessment.
- **Credit.** openreality is BSD-2-Clause, Copyright (c) 2026, Open Reality (reality-opened).
  - A module that translates its code keeps that notice and the licence's conditions and disclaimer in its header, and
    gets a row in the hand-maintained "Not in any manifest" table of `THIRD_PARTY.md`. The merge rule (0001) is
    translated.
  - A module that takes only rules or numbers names the source in a comment. The grid (0004) and the route (0011) take
    rules and numbers only, because their inputs are polygons and boxes, not openreality's point clouds. If either
    translates a function after all, it moves to the first case.

### The agent's tools after this wave

| Tool | Ticket | Question it answers |
|---|---|---|
| `list_places`, `describe_place`, `list_objects`, `estimate_floor_area`, `estimate_seating`, `room_colors`, `get_3d_model`, `get_scan_photo` | #329, #334 | As before. `describe_place` gains `readiness` (0002). |
| `find_object`, `what_changed`, `inventory`, `count_objects` | #335 | As before. `find_object` gains `spatial`: the room, what the object rests on and the landmarks near it (0006). |
| `get_spatial_map` | 0003 | Rooms, walls, doors, windows, surfaces and objects of one Place, by frame |
| `get_map_image` | 0005 | A top-down drawing of a frame, as a PNG |
| `objects_near` | 0006 | "What is next to the sofa?" |
| `object_relations` | 0007 | "Is the lamp on the desk? What stands against the wall by the window?" |
| `measure` | 0008 | "How far is the bed from the window? How big is the living room?" |
| `free_space` | 0009 | "How much open floor does the living room have?" |
| `will_it_fit` | 0010 | "Will a 2.2 m sofa fit, and will it get through the door?" |
| `route` | 0011 | "How do I get from the desk to the front door, and how narrow is the way?" |

## Found but deferred

- **Phase 3, agent skills.** These are workflows that chain the tools above: host an event, a safety walkthrough,
  will-it-fit shopping, a home inventory for insurance, an accessibility check, a design palette, find my stuff, and
  moving and packing. They also cover packaging: a Claude Code plugin and skill, MCP prompts, and progress
  notifications. They wait for the tools.
- **Quest scans read as session units.** At planning time, Quest keyframes carried no `scaleMode` (see the header of
  `keyframesScaleKind` in `server/floor_plan.ts`). A Quest scan that nobody calibrated therefore resolves to
  `'session'` units, and every metric tool in this wave refuses it.
  - The fix belongs to the producers: the Unity Quest app, in its own repository, and the native Quest app in `meta/`
    would stamp `native-metric`.
  - That is outside this wave. It is decision 1 below.
- **Better data in.** These belong to their own waves:
  - depth per keyframe on Quest;
  - fusing an object's boxes across views (the 2026-11-29 object-boxes prototype);
  - rooms without a floor plan;
  - LingBot-Map point clouds as obstacles in the grid.
- **Scan assist's four tools at `/api/mcp`.** This is a separate change, and scan assist itself is unchanged.
- **Other repositories and real clients.**
  - A `companion-scan` entry in CI-Agent-Sync's MCP registry belongs to that repository.
  - Runs with real clients (Claude Desktop, ChatGPT, Hermes, OpenClaw) need a signed-in client, and ChatGPT also needs
    a public HTTPS address.
- **A household-question benchmark on real scans.** Each ticket asks its own questions of a synthetic Place. A benchmark
  on real scans needs answers the owner has checked.
- **Caching the map between requests.** Only if 0003's timing test shows the map is slow to build.
- **Robot and simulator exports** (openreality's LeRobot and Isaac Sim targets). Nobody has asked for them.

## Atlas

This wave's atlas pass adds:

- a wave card;
- a base feature card, **Agent MCP endpoint**, in Server & Auth, and its three settings (`AGENT_MCP`,
  `AGENT_MCP_URL_KEYS`, `AGENT_MCP_PHOTOS`) in Config variables *(gap filled)*. Until this pass the atlas did not
  mention the endpoint that #329 merged;
- planned diffs on that card, for readiness (0002), the spatial map (0003 to 0005) and the spatial tools (0006 to 0011);
- planned diffs on "Thing correspondence" and on the `Thing / DetectionObservation` row (0001);
- a base feature card, **Schematic map**, in World & Viewer *(gap filled)*, with a planned diff (0005).

Scan assist, the stdio MCP server behind `SCAN_ASSIST=1`, had no atlas entry either. This wave does not change it, so the
pass leaves that gap for a wave that does.

Every diff is marked planned except 0001's, which is done (#466) but for the corpus counts its ticket asks for. No other ticket has been built.

## Verification available on this machine

- Type-checks, and the server unit files each ticket names.
- On Windows the full server suite has failures that are already present on main, so each ticket compares its failures
  by name against main, as #329 did.
- No AI agent client was signed in at planning time. A run with a real client is a manual check named in each ticket.

## Decisions for the owner

1. **Quest scans in metres.** Should the Quest apps stamp `native-metric` on their keyframes? Until they do, a Quest
   scan gets no grid, free space, fit or route answers. It still gets counts, `find_object` and topological relations.
2. **The map image.** Can `get_map_image` be on without `AGENT_MCP_PHOTOS`? 0005 proposes yes: it is a drawing, with no
   camera pixels in it.
3. **Geometry to the agent's model provider.** Room outlines, walls and doors join object positions in what the agent's
   model provider sees (0003). This falls under the open decision on hosted models in
   [PRIVACY.md](../../operations/PRIVACY.md).
4. **Stored Things.** Should the stored Things job (`thing-correspondence`) also use the size-relative rule? 0001
   proposes yes. Only new matches change: an observation already filed keeps its Thing.
5. **A way out.** Should `route` answer "the nearest door" at all? 0011 proposes yes. The answer says the door is the
   nearest one the scans saw, that it may not lead outside, and that the route is not a safety assessment.
