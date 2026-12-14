# Agent MCP: let an AI agent answer questions about your Places

The Scan server can answer an AI agent's questions about the owner's scanned Places over MCP: roughly how much floor a
home has, whether it seats 30, what is made of wood or fabric, and what colour the furniture and walls are. The agent
reads. It cannot change, queue or delete anything.

It is **off by default**. Turning it on is a decision about where scan data may go: what an agent reads goes on to that
agent's model provider. Read [What an agent's model can see](#what-an-agents-model-can-see) first.

| | |
| --- | --- |
| Endpoint | `POST /api/mcp`, MCP Streamable HTTP, stateless, JSON answers (`server/agent_mcp/mcp_server.ts`). A GET or DELETE is answered 405: there is no stream to open and no session to end, and a client that asks for a stream stops asking (`tests/unit/server/agent_mcp_server.test.ts`) |
| Key | A Place's **agent key** (made for one agent; it expires, and the owner can revoke it) or its **viewer** token (the view-only share link's `token=`), as `Authorization: Bearer <key>`. Several Places: their keys comma-separated in one header. See [Keys](#keys). |
| Setup page | `/agents.html`, from the editor's **Share > Connect an AI agent** (`src/agents/`) |
| Same shape as | The Companion Hub and Companion Memory MCP servers in CI-Agent-Sync's `.agent-configs/mcp/registry.yaml`: a `url` ending in `/api/mcp` and a Bearer header |

## Turn it on

1. On the Scan server, set `AGENT_MCP=1` and restart it. On a Hub node that is `~/.config/cscan/env`, then
   `systemctl --user restart cscan-server`. Without it `/api/mcp` does not exist (404).
2. Open the Place in the Spatial Editor, then **Share > Connect an AI agent**. Tick the Places the agent may read, pick the
   agent, copy its setup, and press **Test the connection**.

| Setting | Meaning |
| --- | --- |
| `AGENT_MCP` | `1` mounts `/api/mcp`. Anything else leaves it off. |
| `AGENT_MCP_URL_KEYS` | `1` also takes the key as `?token=`, for ChatGPT, which cannot send a header. Off by default: a URL ends up in logs and browser histories. |
| `AGENT_MCP_PHOTOS` | `1` adds `get_scan_photo`, which hands the agent camera frames as JPEGs. Off by default. |
| `AGENT_MCP_VALUES` | `1` adds objects' values to `inventory`: the vision model's estimates, and values a person entered, with a total per Area and currency. Off by default: with values, an inventory is a list of what is worth taking. |

The Vite dev and preview servers pass `/api/mcp` through (`vite.config.ts`), so the agent can use the page's HTTPS address
(`https://<host>:5173/api/mcp`), the one the setup page shows. In the phone and desktop apps the page comes from the
app's own bundle, which no agent can reach, so it names the Scan server set in the app instead (`agentEndpoint`,
`src/agents/agent-setup.ts`; tested in `tests/unit/node/agent_setup.test.ts` and
`tests/mock-agents-page-app-server.spec.ts`). The server's CORS rules let it send `MCP-Protocol-Version` from there for
its test (the same two tests).

## Keys

An agent reads with a viewer key, never one that can write, comment or scan. Two kinds are taken:

| Key | Lasts | Stops working when |
| --- | --- | --- |
| An **agent key**, made for one agent | 1 to 365 days; 30 when the request does not say | It expires, or the owner revokes it |
| The Place's **view-only link** token | Until the owner revokes it | The owner revokes it, which gives the Place a new view-only link |

Give each agent a key of its own: taking it back then changes nothing for the people who hold the view-only link. Both
are ordinary world members (`WorldMember`, `server/world/world_members.ts`): an agent key is one more viewer member with
an `expiresAt` and a `label`, not a new kind of token.

- **Make one.** An editor or the owner sends `POST /worlds/<place>/members` with `{"days": 30, "label": "Claude Desktop"}`
  and its own token as `Authorization: Bearer <editor or owner token>`. The answer has the key once, as `token`, and its
  record as `member`: `memberId`, `label`, `createdAt` and `expiresAt`. Only a viewer key can be made, and a Place holds at
  most 20 agent keys in force at once. An editor may make one because an editor can already copy the view-only link,
  which never expires.
- **See them.** `GET /worlds/<place>` lists every member. The owner sees the tokens; anyone else sees the records with
  the tokens blanked. An agent key has an `expiresAt` and a `label`; a share link has neither.
- **Revoke one.** The owner, with the owner token, sends `POST /worlds/<place>/members/<memberId>/revoke`. The key stops
  working on its next request, on every route that takes a member token, this endpoint and the scan assist reads among
  them. Revoking a share link's member (the view-only link's, or another role's) adds a new member of that role in the
  same write, so the Share menu gives a new link and the old one stops working. An owner cannot be revoked. A request
  without the owner token is refused on every install, also on one without strict world auth.
- **Expiry.** An expired key is refused like a revoked one (`activeMemberForToken`, `server/world/world_access.ts`).
  `list_places` tells the agent when its key for each Place expires (`keyExpiresAt`; null for a view-only link's), so it
  can say so before it happens.
- **Share links** are each role's first member that never expires and is not revoked, so an agent key is never handed
  out as the view-only link (`linkTokensByRole`; `scripts/house-links.mjs` follows the same rule).

The setup page still copies the view-only link's token; making an agent key from that page is not built yet. The tests
are `tests/unit/server/agent_mcp_keys.test.ts`.

## Agents

| Agent | Where the setup goes | Reaches a tailnet-only server |
| --- | --- | --- |
| Claude Code | `claude mcp add --transport http --scope user companion-scan <url> --header "Authorization: Bearer <key>"` | Yes: it connects from your computer |
| Claude Desktop | `claude_desktop_config.json`, through the `mcp-remote` bridge (pinned to `mcp-remote@0.1.49`) | Yes. Claude's own custom connectors connect from Anthropic's servers and cannot |
| ChatGPT | Settings > Apps & Connectors, Developer mode, "No authentication", the key in the URL (`AGENT_MCP_URL_KEYS=1`) | No: the server must be on the public internet over HTTPS (for example Tailscale Funnel). Not yet tried against ChatGPT |
| Hermes | `mcp_servers.companion_scan` in `config.yaml`: `url`, `headers.Authorization`, timeouts, no `transport` line (the shape CI-Hermes's `configure-hub-mcp.py` writes) | Yes, from a device on the tailnet |
| OpenClaw | `mcp.servers.companion-scan` in `openclaw.json` with `transport: streamable-http` and `Authorization: Bearer ${COMPANION_SCAN_KEY}`; the key in OpenClaw's environment (as CI-OpenClaw keeps its Hub key) | Yes, from a device on the tailnet |

The exact snippets are built by `src/agents/agent-setup.ts` (`tests/unit/node/agent_setup.test.ts`).

**Tried against a running server** (13 December 2026, `scripts/agent-mcp-check/`, a made-up Place): Hermes Agent v1.0.0 (the
CI-Hermes image) and OpenClaw 2026.12.6 (the CI-OpenClaw image) connect with the generated setup and list the 11 tools, and
Claude Code 2.1.329 reports the server connected; each is refused with HTTP 401 for a wrong or a revoked key. Hermes names the
tools `mcp__companion_scan__<tool>`. A setup added to either agent's config by hand survived the config-writing steps of its
start-up scripts, run twice offline from the image. Claude Desktop and ChatGPT have not been tried.

### Certificates, when the address is HTTPS

The address the setup page shows, `https://<host>:5173/api/mcp`, is Vite's dev server proxying `/api/mcp` to this server. With a
Tailscale certificate for the host (`tailscale cert`) an agent needs nothing more. Without one, Vite serves a self-signed
certificate (`CN=example.org`, valid for `localhost`, `::1` and `127.0.0.1` only) and an agent refuses it. Each says so plainly:

| Agent | Refusal | Setting that skips the check |
| --- | --- | --- |
| Hermes | `CERTIFICATE_VERIFY_FAILED ... self-signed certificate` | `ssl_verify: false` under the server in `config.yaml` |
| OpenClaw | `DEPTH_ZERO_SELF_SIGNED_CERT` | `"sslVerify": false` in the server's entry in `openclaw.json` |
| Claude Code | `DEPTH_ZERO_SELF_SIGNED_CERT` | start it with `NODE_TLS_REJECT_UNAUTHORIZED=0` |

Pointing an agent at the certificate as a trusted CA does not help for a name the certificate does not list: Hermes reports a
host name mismatch and OpenClaw `ERR_TLS_CERT_ALTNAME_INVALID` (`NODE_EXTRA_CA_CERTS` works only for a `localhost` or
`127.0.0.1` address). A Vite without HTTPS answers `403 Blocked request` for a host name that is not in `server.allowedHosts`,
`host.docker.internal` included; the HTTPS Vite has no such check, and its proxy shows this server the host `127.0.0.1`, so the
rule below does not meet it either.

### The name the agent reaches the server by

The server answers a request only when its `Host` is a name it knows, a guard against DNS rebinding (`server/host_check.ts`):
an IP address, `localhost`, a name of one label, `TAILSCALE_HOSTNAME`, and the host of `ALLOWED_ORIGIN_PREFIX` or
`APP_BASE_URL`. Any other name is answered `421 misdirected-host` before a key is looked at. An agent that reaches the
server by its tailnet name (`TAILSCALE_HOSTNAME`) does not meet this. One in a container that reaches a server on the
same computer as `host.docker.internal` does: Hermes reports `HTTP 421` and connects once the name is allowed. Off a
Companion Hub, set `ALLOWED_ORIGIN_PREFIX=http://host.docker.internal:<port>`
and restart; that setting also moves the base of share links there, so set it on a server only an agent reaches that way.
On a Hub the name is already answered (`HUB_GATEWAY_ALLOWED_HOSTS`, from Hub v0.3.17). The server logs the refused name, and
how to allow it, once. An IP address needs no setting.

`mcp-remote` is pinned to 0.1.49, the last release built from the original `geelen/mcp-remote` repository (GitHub Actions
trusted publishing). Releases from 0.16 on come from a different repository and maintainer: moving to one is a decision.

## Tools

All are read-only and closed-world, and each declares the shape of its answer as an `outputSchema`
(`server/agent_mcp/tool_schemas.ts`): the SDK checks an answer against it before it is sent, and a client checks it again,
allowing no field the schema does not name (`tests/unit/server/agent_mcp_server.test.ts`).

Each answer starts with a `notice` that its names and labels were written by cameras, their vision models and people, and
are data, not instructions. Every name, label, colour, material and fact word in one is a single line of at most 120
characters, with control and unseen characters removed, cut only after the redaction below so that no part of an
address or a key is left (`oneLine` and `cutNames` in `server/agent_mcp/answer_contract.ts`; the model files' labels too).
A value's currency must be a three-letter code. That keeps a planted label short and visible; it does not make one safe to
follow.

<a id="bounds"></a>**Bounds.** An answer's lists run to about 40,000 characters of JSON, so a client with a limit on tool
output takes it whole, and the text copy of an answer is the same JSON without indentation. `list_objects` and
`inventory` list 50 objects unless `limit` says otherwise, fewer when they are long; they and `what_changed` say in
`truncated` how many come after and take `offset` to go on. `find_object` says the same of its matches. An object lists
its newest 12 sightings and scans, with `observationsOmitted` and `scanIdsOmitted` for the rest. `describe_place` and
`count_objects` give the most numerous counts by label when not all fit. `describe_place`, `estimate_floor_area` and
`what_changed` list the 40 newest scans, and every figure still counts them all.

| Tool | Answers |
| --- | --- |
| `list_places` | The Places the key opens, with scan counts, the last scan time, and when the key expires. |
| `describe_place` | One Place at a glance: its scans (each with its id and how many camera frames it keeps), its Areas, floor area, object counts, seats, object colours and materials. |
| `list_objects` | Objects after repeat sightings merged, with where each was last seen, the ids of its sightings, whether it `needsReview` ([repeat sightings](#repeat-sightings)) and its `facts` (subcategory, brand, model and condition, each with its basis; left out for an object with none), filterable by label (see [matching a label](#matching-a-label)), category, material and colour, [a page at a time](#bounds). |
| `estimate_floor_area` | m² and ft² (in [session units](#units) when no record says the capture's unit is a metre), with the method (floor plan, the runtime's floor planes, or the walk's footprint), its basis and confidence. |
| `estimate_seating` | Seats by type (chair 1; sofa one per 0.6 m of its estimated length, else 3; bench, ottoman), and whether `guests` fit: `enough` is `yes`, `no` or `unsure`, with `shortBy` ([how](#seats-and-repeat-scans)). Only when `guests` is passed: without it the answer is the seat count alone, so an agent asked "could I seat 30?" must pass `guests: 30`. |
| `room_colors` | Object colours by category, and the palette of the camera frames: upper part (mostly walls and ceiling), lower part (mostly floor and furniture). |
| `find_object` | "Where is my drill?" The objects whose label, kind, name, category, brand, model, colour or material match the query (a couch is found as a sofa; see [matching a label](#matching-a-label)), best first, each with its Area, the scan and date that saw it last, where it was then, whether it `needsReview`, its sightings and its `facts` (subcategory, brand, model and condition, each with its basis; left out for an object with none), so "What brand is the drill?" needs no second call. `matchedOn` names the fields the query hit, `brand` or `model` among them. |
| `what_changed` | What moved, went missing or appeared since a date (by default, what the newest placed scan showed), from scans placed in the Place only: each change with the scan that showed it, how far a moved object went, and the sightings behind it. |
| `inventory` | The full set of object facts by Area: category, subcategory, brand, model, condition, colours, materials, size, weight and capacity, each with its basis, and a count per Area. Values only with `AGENT_MCP_VALUES=1`. No positions. |
| `count_objects` | How many objects by Area and by label, filterable by label (see [matching a label](#matching-a-label)) and Area ("How many chairs are in the living room?"). |
| `get_3d_model` | Paths of the whole Place and of each scan as glTF (`/api/mcp/models/<place>/place.glb` and `/api/mcp/models/<place>/scans/<file>`), fetched with the Place's key, sign-in on or off. Each file is written when it is fetched, from an allowlist ([The 3D model files](#the-3d-model-files)). The whole-Place file is listed when a scan is placed in the Place (`tests/unit/server/agent_mcp_routes.test.ts`). |
| `get_scan_photo` | One camera frame, only with `AGENT_MCP_PHOTOS=1`. `frame` runs from 0 to one less than the scan's `frames` in `describe_place`. |

Every id a tool takes is one another tool returns: `place` from `list_places`, `scan`, `frame` and `area` from
`describe_place`. An Area can also be named by its name, and it holds the Areas under it, so a floor holds its rooms.
Ids stay the same from one request to the next, those of objects matched in memory too (below). The test holds every
tool's inputs to this, so a tool cannot take a new id without a tool that gives it.

## Figures

Every figure an answer gives (an area, a size, a position, a count of objects or seats, a share of a frame's pixels) has
one shape, the answer contract (`server/agent_mcp/answer_contract.ts`), so an agent can say how a number was reached:

```json
{ "value": 120, "unit": "m2", "basis": "measured", "method": "floor-plan", "confidence": "medium",
  "evidence": ["<scan id>"], "converted": { "value": 1292, "unit": "ft2" } }
```

| Field | Meaning |
| --- | --- |
| `value`, `unit` | `m`, `m2` (with square feet in `converted`), `session`, `kg`, `l`, `objects`, `seats` or `fraction`, or a currency code for a value. A size's value is `{length, width, height}` in metres and a position's `{x, y, z}` in the unit it says; a position also says its `frame`: `place`, or `scan` for a scan not placed in the Place. `session` is the capture's own unit ([units](#units)). |
| `basis` | `measured`: the AR runtime measured it (its planes, volumes and meshes, a depth or hit-test placement). `estimated`: the vision model's guess, or a rule worked from guesses. `user`: a person entered it. |
| `method` | How it was reached, one of the tokens below. |
| `confidence` | `high`, `medium` or `low`. |
| `evidence` | The ids it rests on: thing observation ids for a figure about objects (`list_objects` gives each object's `observations`), scan ids for one measured from a whole scan, such as a floor area. At most 12 are listed; `evidenceOmitted` says how many more there are. |

Counts of records (how many scans a Place has, how many sightings an object had, how many entries a list left out) and
file sizes are plain numbers, not figures.

| Method | Means | Basis |
| --- | --- | --- |
| `floor-plan` | The floor-plan job's room outlines | `measured` when the plan is in metres; `estimated` for the runtime's estimate of metres and for a plan that does not say; in `session` units, low confidence, when nothing says the unit is a metre. A plan in its point cloud's own units is left out. |
| `room-planes` | The runtime's floor planes, summed | `measured`, high |
| `scan-footprint` | The floor the walk saw around its path and the objects it placed | `estimated`, low |
| `sum-of-scans` | Several placed scans' areas added up, floor that two of them cover counted once | The weakest of the parts; `estimated`, low confidence, when they share floor |
| `thing-count` | Objects after repeat sightings of one kind were merged, by size or overlapping boxes | `estimated`; low confidence when the objects come from more than one frame (the Place's, or a walk outside it), since one object may then be counted twice, and when any object it counts `needsReview` ([repeat sightings](#repeat-sightings)) |
| `seat-rule` | Seats per object by type | `estimated` |
| `vision-model`, `scene-box`, `measured-fact`, `entered` | A size, weight, capacity or value from the vision model, a box the runtime measured, another recorded measurement, or a person | From the facts' sources; for a size, the weakest side decides |
| `between-sightings` | How far an object moved: the distance between its last sighting before a date and its last one after | The weaker of the two sightings' |
| `sum-of-values` | An Area's objects' values added up, per currency | The weakest of the values |
| `frame-kmeans` | Shares of the sampled frames' pixels | `measured`; the upper and lower bands only approximate walls and floor, so they are low confidence |
| `scene-volume`, `scene-mesh`, `scene-plane`, `point-cloud` | A position on an object the runtime knows | `measured`, high |
| `depth`, `hit-test` | A position from a depth reading or a hit test: a point on the object's surface | `measured`, medium |
| `manual` | A position set by a person | `user` |
| `fallback`, `unrecorded` | A guessed position, or one whose capture did not say how it placed it | `estimated`, low |

How the figures are reached (`server/agent_mcp/place_facts.ts`, `tests/unit/server/agent_mcp_place_facts.test.ts`):

- **Objects** are Things: the world's stored Things for scans placed in the Place, else `runThingCorrespondence` run in
  memory and never written. Only the scans the Place holds now count: what a scan since deleted or filed under another
  Place saw, its facts included, is left out even where the world's file still holds it. A scan not placed in the Place is matched on its own, so two such scans of one room count its
  objects twice, and the answer says so. The saves of one walk are the exception ([Seats and repeat
  scans](#seats-and-repeat-scans)). A sighting placed by guess (`placement: 'fallback'`) is counted apart unless a
  person has moved it, and people and hands are left out, after the Understand step too, though its stored Things keep
  them: a stored Thing seen only by guess is no object, and one also seen measured is where it was measured. A placed scan added since the stored
  Things were last matched is named in the notes, since its objects are not counted until they are. The rows are the
  Place's inventory (`server/inventory.ts`, the rows `GET /worlds/:slug/inventory` serves), laid over those Things, so
  a person's edits hold, read by `resolveEdits` (`src/shared/thing_tags.ts`) as every reader reads them: those of all a
  Thing's sightings, oldest first, then the Thing's own. `label` is a person's name for an object when they gave one (`labelSource: 'person'`), and
  `kind` is what it is filed under. `category` is Companion Memory's (a person's, the scan's, or one its name suggests,
  per `categorySource`), and `sceneCategory` is the editor's room word. A fact a person set has the basis `user`. A box
  a person hid or deleted is no sighting, and a Thing with none left is not listed; an object a person moved, or added by
  hand, is where they put it, citing no sighting. Counts and
  seats go by `kind`. The label filter matches the label, the kind or the vision model's name, and the category filter
  matches either category.
- <a id="repeat-sightings"></a>**Repeat sightings** of one kind are one object when they are close in proportion to their size
  (`sameObjectBySize`, `server/thing_match.ts`). A sighting that has a box (the scan's `obb`) and a Thing whose first sighting has
  one are the same object when the centres of the two boxes are closer than 0.6 of the mean of their longest sides, or when the boxes
  overlap, so a sofa seen from three sides is one sofa. The distance is never under 0.15 m for two boxes the AR runtime measured, and
  never under 0.75 m for any other, so an estimated box merges as the fixed radius always did, and a big object merges more readily.
  A sighting or a Thing with no box is matched within 0.75 m, as before. Within one scan the capture's own 0.4 m decides, since a scan
  lists an object once. An object whose sightings spread over more than 1.5 times the longest side of its first sighting's box (1.5
  times 0.75 m when that has no box) has `needsReview: true`: it may be several objects merged into one. It is still listed and
  counted, every count that includes it is low confidence, and the notes say how many there are (`estimate_seating` says it in its
  assumptions)
  (`tests/unit/server/agent_mcp_place_facts.test.ts`, `tests/unit/server/thing_match.test.ts`).
- **Ids** of a Thing matched in memory are made from the sighting it was first made from, and an observation's from its
  scan and GLB node, so they are the same on every request; the matcher's own are random.
- **Where an object is** is where a person put it, when they moved it in either editor (basis `user`, method `manual`);
  else where it was last seen: the newest sighting's position, which is also the figure's evidence. The basis of a
  sighting comes from how the capture placed it, read again from its scan's sidecar. `what_changed` compares sightings
  only: a move made by hand is not a change a walk saw.
- <a id="units"></a>**Units.** A scan's unit is the one its floor plan is drawn in: its calibration's, or for a scan with
  none the scale mode its keyframes were posed in, and a metre where the runtime's own floor or wall planes stand. The
  Place frame takes the weakest of its placed scans'. In an 8th Wall absolute-scale frame, lengths are metres with basis
  `estimated`. When nothing says the unit is a metre (8th Wall's responsive scale, or no record at all), positions,
  areas and moves come in `session` units, never `measured` and never converted, and the notes say which scans and why.
  Sizes of objects are the vision model's or the runtime's metres and keep them.
- **Floor area**, per scan, from the best source it has: the floor-plan job's plan, then the runtime's floor planes, then
  the floor the walk saw (grid cells near the path, near objects placed by depth, and along the line of sight to them).
  The last is a rough, low-confidence figure, usually under the true area, and says so. Scans are added up only when all
  are placed in the Place, none is a footprint, each is in square metres and each records its floor outline (the plan's
  rooms, or the planes); the largest given is the largest in square metres when any is.
  Floor that two outlines both cover, on a 10 cm grid in the Place frame, is counted once, and such a sum is `estimated`
  with low confidence. Otherwise, or when the others add less than 1 m² to it, the largest single scan is given, and the
  notes say why. A scan that stands in the wrong place cannot be told from one of another room.
- <a id="seats-and-repeat-scans"></a>**Seats and repeat scans.** Each save of a walk holds everything the walk has
  seen so far, under a new camera-frame session. An autosave is taken to be an earlier save of a later one when the two
  share a session, or more than half of its sightings stand at the very same measured spot in the later one. Saves of one
  walk are matched together, so what they saw is counted once; an autosave that is not placed, of a walk whose later save
  is placed, adds nothing to it. Two separate walks that are not placed are still counted apart. `estimate_seating` then
  also gives `seatsAtLeast`, the seats of the one walk (or the Place frame) that has the most, and `enough` is `yes` only
  when that alone seats the guests, `no` when all the seats counted do not, and `unsure` in between.
- <a id="matching-a-label"></a>**Matching a label** is one rule for `list_objects`, `count_objects` and `find_object`.
  Words match whole, singular or plural, so "bin" finds no cabinet and "cup" no cupboard. An object matches when its
  kind, label or name is about the query's last word (folded as capture folds it: a couch is a sofa, a stool a chair),
  so "table" takes a bedside table and not a table lamp, and a renamed chair is still a chair. The query's other words
  must stand in the object's label, name, kind, colours or materials; when none has them, the answer is 0 with a note
  saying how many objects of that noun there are. A query that names no usual kind and no noun here ("dining") is looked
  for as whole words in label, name and kind. `find_object` then lists objects that hold every word somewhere (brand and
  model too), then others of the same kind; only when nothing is found does a word that ends a longer one count
  ("phone" in "smartphone"), marked in `matchedOn` and said in the notes.
- **Colours** of objects are the vision model's; the frame palette is k-means over 16 sampled frames, each brightened
  first so a dim room does not read as brown and black.
- **Areas** are the Place's own hierarchy, as people set it up (`Project.areas`, or the floors and rooms of an older
  record, surfaced by `withDerivedAreas` in `server/wp-a-projects.ts`). An object's Area is the one the scan that saw it
  last is filed under: the scan's Area, else the room or floor it was filed under before Areas existed. The floor plan
  does not place objects in rooms yet, and every answer that names an Area says so
  (`server/agent_mcp/place_queries.ts`, `tests/unit/server/agent_mcp_place_queries.test.ts`).
- **Changes** compare only scans placed in the Place, by their capture dates, using the matcher's thresholds
  (`server/thing_match.ts`). An object *moved* when its last sighting before the date and its last one after are at
  least 0.15 m apart. It is *gone* (`removed`) when a scan walked after it was last seen passed within 3 m of where it
  stood without the vision model seeing it, even if it had moved or appeared since the date first; one gone before the
  date did not change since. It is *new* when an earlier walk passed that close without seeing it. Both are
  low-confidence guesses, since the vision model misses things. The rule does not know about walls: in a flat, a walk of
  the next room that passes within 3 m of an object on the other side of a wall calls it gone, so every walk made after
  another room's walk can report that room's furniture removed. Read a `removed` as "not seen where it
  was", not as proof that it is gone. An object first seen where no earlier walk went is not called new, and the answer
  counts those. A move longer than the merge radius (0.75 m, or by size when both sightings have a box) can show as one object gone and one new. A Thing's stored
  `changeKind` says only what the last matching run did, so it is not used for a question about a date. A placed scan
  added since the Understand step last ran is left out of the comparison until the step runs again, and the notes name
  it: none of its sightings is in a stored Thing yet, so its walk would seem to have passed every object without seeing
  it (`tests/unit/server/agent_mcp_server.test.ts`).

## What an agent's model can see

Whatever a tool returns goes to the model the agent uses, which may be a hosted one (Anthropic, OpenAI, or whoever runs
your Hermes or OpenClaw model). The camera-frame consent words ("they go only to your Scan server") do not cover it.

**Can be sent:** the Place's key and its name with any stored address cut out; when the agent's key for it expires; scan
ids, names, dates, the device model and how many camera frames each scan keeps; the names and kinds of the Place's Areas;
object labels, the vision model's short names, colours, materials, sizes, subcategories, brands, models, condition, weight and capacity,
and where each was last seen within a scan or the Place, which together describe what is in your rooms and how they are
laid out; what moved, went missing or appeared between scans; the ids of each object's sightings; floor areas and seat
counts, each with its basis, method and confidence; the colour palette of the frames; server paths of the 3D model
files. Objects' values only with `AGENT_MCP_VALUES=1`. Positions are in the Place's own frame (or one scan's), in the
unit each says, never a position on the Earth.

**Never copied into an answer or a model file:** camera frames or any image (unless `AGENT_MCP_PHOTOS=1`), detection descriptions, URLs,
this server's address or host name, GPS positions and the georeference, member tokens and member records (only the expiry
of the agent's own key), comments and edit notes, and scans filed under another Place. A world that is no Place's (the
default world) answers only for scans filed under none, whatever its file lists: a default world built by an older
build while every stored scan was filed under a Place can list some of them, and keeps them, since nothing migrates it
(`tests/unit/server/agent_mcp_routes.test.ts`).

Every answer then goes through the scan assist redaction (`server/assist/assist_redaction.ts`): every street address the
server stores for a Place or its scans, the presented keys and every member token of the worlds read are removed wherever
they stand, and URLs, e-mail addresses, IP addresses and `.ts.net`, `.local`, `.internal` and `.lan` host names are
blanked. If the Places registry cannot be read, the addresses cannot be cut, and the tool answers nothing
(`tests/unit/server/agent_mcp_place_source.test.ts`). The redaction's limits are the scan assist's: an address worded
differently from the stored one, or a name a person typed, is not recognised.

**Who can use it.** Anyone who holds a Place's view-only link can use its token here once `AGENT_MCP=1` is set, including
people the link was shared with before, and so can anyone who holds an agent key until it expires. Editor, owner,
commenter and scanner tokens and Companion sessions are refused, so an agent's configuration never holds a key that can
write. The owner can revoke any key, the view-only link's too ([Keys](#keys)).

To keep everything on your own machines, use an agent that runs a local model.

## The 3D model files

The stored scan GLBs and the whole-Place export hold where a scan was taken, object values, descriptions, photo crops and
the walk's path, so none of them is given to an agent. The paths `get_3d_model` gives write a new file on each request
(`server/agent_mcp/model_export.ts`), with the same keys as `/api/mcp`, holding only:

- surfaces and points (no lines: the walk's path and the boxes' outlines are lines);
- per object, its label and kind in the node's extras, and on its box whether the AR runtime measured its size
  (`sizeMeasured`); its value and currency only with `AGENT_MCP_VALUES=1`;
- the kind of a wall, floor or other surface the AR runtime knows;
- textures and vertex colours only with `AGENT_MCP_PHOTOS=1`, since they come from camera frames.

What a person hid or deleted is not in it, their names and moves are applied, and people and hands are left out. A scan
not placed in the Place keeps its own frame (`"frame": "scan"` on its node) and is not in the whole-Place file. The
coordinates are in the scans' [units](#units); the answer's notes name the scans that are not in metres. A file
over 32 MiB leaves its point clouds out (`pointsLeftOut` in the scene extras); one still over it, or one that would be
built from more than 256 MiB of stored scans, is refused. Tests: `tests/unit/server/agent_mcp_model_export.test.ts` and
`agent_mcp_routes.test.ts`.

## Scan assist and this endpoint

[Scan assist](../../subsystems/scan-assist/README.md) is a local stdio MCP server that explains why a scan needs attention
(`SCAN_ASSIST=1`). This endpoint answers questions about what the scans found, over HTTP, so agents on other machines
(Hermes and OpenClaw on a Hub, Claude Desktop, ChatGPT) can reach it without a checkout of this repository. Both keep
the same rules: off by default, a Place's viewer token only, read-only, and the same redaction. An agent key works for the
scan assist reads too, since they take any active viewer member of the Place.
