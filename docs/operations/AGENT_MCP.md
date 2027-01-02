# Ask an agent about a scanned Place

See the [single-walk tour example](../product/CAPTURES_STUDIO.md#try-it-on-this-branch) for a spatial key and an editor preview on this branch.

For the green orb in the scanner and editor, see [Ask Companion](SCENE_COMPANION.md). For an external assistant, choose how much of your saved work it should be able to read.

## Choose a connection

| Task | Connection | Access boundary |
| --- | --- | --- |
| Search visits on one server in ChatGPT | [Companion Scan Library](SCAN_LIBRARY.md) | The signed-in account's current and future scans while connected. The operator and account holder must both allow photo reads. [Consent tests](../../tests/unit/server/library_login.test.ts) |
| Check one office in Claude Code, Hermes, OpenClaw or OpenCode | [Private Place key](#connect-a-private-place) | One Place including future walks filed there. Choose facts or spatial data. Neither scope includes camera photos. [Key tests](../../tests/unit/server/agent_mcp_keys.test.ts) |
| Ask ChatGPT which object types were tagged in the Game Room | [Inventory bridge](CHATGPT_BRIDGE.md) | Generic labels for one Place. The ChatGPT tab on the setup page prepares this connection. [Setup tests](../../tests/unit/node/agent_setup.test.ts) |
| Review specific walks, plans and photos | [Selected evidence](SCAN_EVIDENCE.md) | An expiring export for ChatGPT or a local MCP client. Inspect the complete plan of each selected walk before sharing. [Export tests](../../tests/unit/server/scan_evidence.test.ts) |

A prompt can narrow an answer. Only the connection limits which scans the assistant can request. See the [five-client check](../testing/SCAN_LIBRARY.md) for the difference between a direct connection and a test adapter.

## Inspect a surface

Use a scoped key with a current spatial grant for one Place. Ask “Which part of the ceiling needs another view? Show the supporting samples and explain what is uncertain.” The [tool tests](../../tests/unit/server/agent_mcp_surface_fit.test.ts) exercise these requests through the MCP SDK.

1. Call `evaluate_fit` with `place`, `scan` and an optional `toleranceMm` from 5 to 250. Read the two distributions separately. Keep the revision.
2. Pass the same arguments and revision to `inspect_deviation`. Filter on `direction` using `observation` or `model`. Use the returned `nextOffset` for the next page. Restart the check if the revision changes.
3. Call `next_best_view` with that revision. The suggested patch uses the requested scan's coordinates. Report whether it lacks support or disagrees with a return. Relocalize before showing a marker in a new walk.

To compare visits, set `earlierScan` to a different dated session in the same Area. The reference supplies the planes and the newer walk supplies observations. Both must retain their original verified placement in a common frame with multi-mark fit evidence and acceptable combined uncertainty. A spacing-only calibration cannot establish that alignment. Missing evidence or stale access stops the check.

The tools return estimated summaries and sample positions. They cannot change a model. Clutter and occlusion can produce discrepancies. Use the [editor and capture guide](../pipelines/surface-fit.md) to investigate. Inventory-only and unscoped connections do not expose these tools.

## Resume a check

When the server enables spatial MCP for this Place, open [My follow-ups](SCENE_COMPANION.md#pick-up-a-saved-check), expand **Use another agent** and select **Copy agent request**. Read the proposed message before sending it to an assistant connected with a private spatial Place key. The message includes the selected goal, Place slug, checkpoint and optional walk references. Treat these as private. Keep the key in your client configuration. [Editor controls](../../tests/mock-editor-checks.spec.ts) · [MCP tests](../../tests/unit/server/scene_checks.test.ts)

The read-only tool `resume_check` takes `place`, `checkpoint` and, for a filtered view, `walks`. Pass the copied arguments unchanged. The current spatial grant decides access. Selecting a subset in the editor limits this request while the key continues to cover the entire Place. Revoke the key to end that access. Deleting a personal check leaves the underlying observations available to an authorized reader. The tool returns historical evidence and a suggested check. It cannot read your private list or mark a task complete. Facts-only clients do not get this tool. [Scope and revocation tests](../../tests/unit/server/scene_checks.test.ts)

## Place endpoint

The Scan server can answer an AI agent's questions about the owner's scanned Places over MCP: roughly how much floor a
home has, whether it seats 30, what is made of wood or fabric, and what colour the furniture and walls are. The agent
reads. It cannot change, queue or delete anything.

It is **off by default**. Turning it on is a decision about where scan data may go: what an agent reads goes on to that
agent's model provider. Read [What an agent's model can see](#what-an-agents-model-can-see) first.

| | |
| --- | --- |
| Endpoint | `POST /api/mcp`, MCP Streamable HTTP, stateless, JSON answers (`server/agent_mcp/mcp_server.ts`). A GET or DELETE is answered 405: there is no stream to open and no session to end, and a client that asks for a stream stops asking (`tests/unit/server/agent_mcp_server.test.ts`) |
| Key | Use a separate expiring, read-only key for each client and Place. Send it only as an Authorization bearer header. |
| Setup page | `/agents.html`, from the editor's **Share > Ask an AI** (`src/agents/`) |
| Same shape as | The Companion Hub and Companion Memory MCP servers in CI-Agent-Sync's `.agent-configs/mcp/registry.yaml`: a `url` ending in `/api/mcp` and a Bearer header |

## Use a private agent listener with a public editor

When Hub sign-in protects the editor, build the web app with `VITE_SCAN_WEB_ORIGIN` set to its exact public HTTPS origin and `VITE_SCAN_MCP_ORIGIN` to the private HTTPS tailnet origin. Include any port and omit paths and trailing slashes. Only the named web origin uses this override. The native server selection and other origins stay unchanged. See `tests/unit/node/agent_setup.test.ts`.

Keep the public login in place. Route the private listener to the same Scan process for `/api/mcp` and protected model downloads only. For a browser connection test, allow the editor origin, the preflight and the protocol headers. A relative photo citation opens in the signed-in Scan viewer. Keep it separate from the inventory evidence. Unreviewed detections have no object ID, even when the labels match (`tests/unit/server/agent_mcp_server.test.ts`).

## Connect a private Place

1. Set `AGENT_MCP_PRIVATE=1` or `true` on the Scan **server** and restart Scan. Both access switches default to off. On a Hub, turn on **Private agent access** in Scan's settings: the Hub's form has that switch and none of the others in the table below (`form_fields` in CI-Marketplace's `apps/ci-web-xr-scan/config.json`). A Hub installation needs a server image that includes this code. An existing app may require a new image even if its settings show a switch.
2. From the agent's own host, verify that the private address reaches Scan. A request with no credentials at `/api/mcp` should return HTTP 401 and a JSON-RPC error. A sign-in page, a redirect or an HTML error means the agent has yet to reach Scan. Check the private VPN address and certificate. Keep the public login in place.
3. Open **Share > Ask an AI** in the editor or use the action after saving a web scan. Sign in with editor or owner access. For an unassigned scan, choose the capture, name a new Place and move it. Wait for active processing to finish. Check the preview, including retained tagged photos. Granting a Place includes **future scans** filed there.
4. Choose the assistant. Start with **Facts and sightings**. If you want coordinates, room boundaries or model downloads, choose **Also share layout and 3D models**. **Connect** makes a 30-day key and tests it (**Options and connections** changes how long it lasts). Copy the setup and any required environment value before leaving. On the phone, Home's **Ask an AI** has fewer steps: choose the assistant and tap **Connect**, which makes a 30-day key named after it and tests it, then send the setup to your computer. Another name or duration is under **Options** (`tests/mock-footprint-share.spec.ts`).
5. Verify from that client too. Ask “What did the latest scan see? Separate sightings from distinct objects. Link to one photo and give the date.” The agent's provider may receive the answers. The viewer opens a cited image only after its own access check and **Show photo**.
6. Under **Options and connections**, the owner can revoke a key. While agent access is off, the page lists the keys under **Connections** instead, and **Ask an AI** still lists them. Scoped keys open nothing then, and a key that is not revoked works again once access is on. Verify a fresh tool call with the old key fails. Previous conversations and external copies require their own deletion.

| Mode | What Scan accepts |
| --- | --- |
| `AGENT_MCP_PRIVATE=1` | Scoped grants for one named Place. Wins if both switches are set. Rejects old viewer credentials, Unassigned, and keys in URLs. |
| `AGENT_MCP=1` alone | Compatibility mode. Older shared viewer credentials still work. Migrate each client before switching to private-only mode. |
| `AGENT_MCP_URL_KEYS=1` | Legacy URL credentials only. A private key in a URL is always rejected. |
| `AGENT_MCP_PHOTOS=1`, `AGENT_MCP_VALUES=1` | Additional legacy permissions. Scoped keys always exclude camera photos and prices. Spatial keys can fetch redacted geometry without photos, prices or GPS. These switches apply on this endpoint only. A legacy key opens none of the Place's own routes and no keyframe by its address. |

Checks live in `tests/unit/server/agent_mcp_key_routes.test.ts`, `tests/unit/node/agent_setup.test.ts`, `tests/mock-agents-page-app-server.spec.ts` and `tests/mock-editor-frame-tags.spec.ts`.

The Vite dev and preview servers pass `/api/mcp` through (`vite.config.ts`), so the agent can use the page's HTTPS address
(`https://<host>:5173/api/mcp`), the one the setup page shows. In the phone and desktop apps the page comes from the
app's own bundle, which no agent can reach, so it names the Scan server set in the app instead (`agentEndpoint`,
`src/agents/agent-setup.ts`; tested in `tests/unit/node/agent_setup.test.ts` and
`tests/mock-agents-page-app-server.spec.ts`). The server's CORS rules let it send `MCP-Protocol-Version` from there for
its test (the same two tests).

## Keys

- An owner or editor sends `POST /worlds/<place>/members` with e.g. `{"days":7,"label":"Hermes","scope":"facts"}`. Choose `facts` or `spatial`. The response includes a single-use display of the bearer secret. Scan stores the SHA-256 digest. Only MCP reads accept the secret. Editor, session, photo and upload requests need separate credentials.
- `GET /worlds/<place>/members` returns the preview and scoped key records without credentials. Last use records successful authentication. It is a bounded, in-process indicator that resets on restart. A key whose account is no longer on the allowlist is marked `stopped`: it opens nothing and works again if the account is put back. The setup page and **Ask an AI** show it as stopped, with no Revoke or Turn off.
- An owner sends `POST /worlds/<place>/members/<memberId>/revoke`. Each request rechecks the credential. An expired or revoked key alone yields HTTP 401. So does a key made by a signed-in account, or with a link such an account made, once a restart without that account on `PORTAL_OIDC_ALLOWED_EMAILS` has taken it off the allowlist (README, "Making a world and whose its tokens are"). Revoking a share link also revokes every key made through it by a request with no Companion account behind it, in the same write. The answer lists those keys in `keys`. A request containing multiple scoped keys uses the most restrictive data permissions. Use one per connection.
- Compatibility grants omit `scope`. Share links use the old member rules. A legacy key works only on this endpoint and the [scan assist](../../subsystems/scan-assist/README.md) reads: the Place's own routes and its photos refuse it, as they refuse a scoped key. With `AGENT_MCP_PRIVATE=1` it works on neither: the scan assist reads refuse it too, with this endpoint's 401 message. The view link still opens them. Avoid issuing either as an agent credential on a new installation.

See `tests/unit/server/agent_mcp_keys.test.ts` and `tests/unit/server/agent_mcp_key_routes.test.ts`.

## Agents

| Agent | Where the setup goes | Reaches a tailnet-only server |
| --- | --- | --- |
| Claude Code | `claude mcp add --transport http --scope user companion-scan <url> --header "Authorization: Bearer <key>"` | Yes: it connects from your computer |
| Claude Desktop | `claude_desktop_config.json`, through the `mcp-remote` bridge (pinned to `mcp-remote@0.1.49`) | Yes. Claude's own custom connectors connect from Anthropic's servers and cannot |
| ChatGPT | The editor's ChatGPT tab prepares the [one-Place inventory](CHATGPT_BRIDGE.md) with a one-day facts key. [Library](SCAN_LIBRARY.md) and [selected evidence](SCAN_EVIDENCE.md) require separate services and approvals. | The public OAuth bridge must be reachable from ChatGPT. For library consent the browser also needs access to private Scan. |
| Hermes | `mcp_servers.companion_scan` in `config.yaml`: `url`, `headers.Authorization`, timeouts, no `transport` line (the shape CI-Hermes's `configure-hub-mcp.py` writes) | Yes, from a device on the tailnet |
| OpenClaw | `mcp.servers.companion-scan` in `openclaw.json` with `transport: streamable-http` and `Authorization: Bearer ${COMPANION_SCAN_KEY}`; the key in OpenClaw's environment (as CI-OpenClaw keeps its Hub key) | Yes, from a device on the tailnet |
| OpenCode v2 | `mcp.servers.companion-scan` with type `remote`, `oauth: false` and `Authorization: Bearer {env:COMPANION_SCAN_KEY}`. Start the service with the variable set and refresh the list after startup. | Yes, from a device on the tailnet |

Use the environment instructions as well as the JSON for OpenCode and OpenClaw. Avoid saving a credential in a tracked project.

The exact snippets are built by `src/agents/agent-setup.ts` (`tests/unit/node/agent_setup.test.ts`).

**Tried against a running server** (13 December 2026, `scripts/agent-mcp-check/`, a made-up Place): Hermes Agent v1.0.0 (the
CI-Hermes image) and OpenClaw 2026.12.6 (the CI-OpenClaw image) connect with the generated setup and list the 11 tools, and
Claude Code 2.1.329 reports the server connected; each is refused with HTTP 401 for a wrong or a revoked key. Hermes names the
tools `mcp__companion_scan__<tool>`. A setup added to either agent's config by hand survived the config-writing steps of its
start-up scripts, run twice offline from the image. Those historical checks excluded Claude Desktop and ChatGPT. For the current ChatGPT flow see the [bridge setup and tests](CHATGPT_BRIDGE.md).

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

## Evidence, review and change

`search_sightings` searches retained Quest detections. It reports the number of sightings and tagged photos separately. The same chair can appear in many frames. Each relative viewer link carries scan, frame, detection and revision. Follow it on the same Scan server with your own signed-in session. If the source changes, ask again. Treat text from scans as untrusted data.

For a solved capture with several translated views, choose **Check for 3D matches** in the editor. Inspect the highlighted box in each view, edit the name and choose **Confirm one object** only for a convincing match. This creates a user tag at an estimated centre. A changed source or position requires a fresh review. The agent cannot approve anything. A head turn alone cannot provide a depth baseline.

`facts` exposes 12 tools, including search. `spatial` adds 12: the redacted model tool, `get_object_tracks`, `query_scene_graph`, seven [spatial queries](SPATIAL_MCP.md), `object_history` and `compare_visits`. Compare two dated, aligned scans of the same Area in a verified metric frame. Only stable correspondences support a change in position. Unseen objects may be outside coverage. Neither visibility nor a clearance estimate establishes that a path is safe. Summary sharing with Companion Memory is a [separate editor action](COMPANION_HUB.md).

See `tests/unit/server/agent_mcp_server.test.ts`, `agent_mcp_spatial.test.ts`, `agent_mcp_spatial_candidates.test.ts`, `photo_candidate_review.test.ts` and `tests/mock-editor-frame-tags.spec.ts`.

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
| `search_sightings` | Retained Quest photo evidence, with source references and counts. |
| `scene_brief` | A shortlist for a task in one Place or one saved walk. Includes counts, examples, separate photo clues, what needs checking and which tools to call next. [Scope and evidence tests](../../tests/unit/server/agent_mcp_server.test.ts) |
| `compare_visits` | Changes across compatible dated scans with stable identities. Spatial access required. |
| `object_history` | Newest sightings of a matched object across rooms, capture dates and device families in one Place. Spatial access required. |
| `get_spatial_map`, `objects_near`, `object_relations`, `measure`, `free_space`, `will_it_fit`, `route` | Same-frame geometry with explicit limitations. Spatial access required. |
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
| `get_object_tracks` | With layout access, ask “Did the chair move during this scan?” Pass the exact `scan` ID from `describe_place`. Filter by `label` or a returned track `id`. The result reports up to ten saved tracks with up to six observed centres per track. Times are milliseconds into the scan. Positions are relative to that scan. A model estimate cannot establish identity or prove what moved. Check `status` first. An unavailable tracker or an empty result tells you nothing about whether the room stayed still. |
| `query_scene_graph` | The objects of the Place's scene graph that match `label`, node `id` or `relation`: 20 unless `limit` says otherwise (at most 50), with `matched` counting them all. Each object gives its node id, its name, whether it needs review or is stale, where it is in the Place (only when a placed metric scan saw it), up to 16 states and up to 8 overlays. A state is its key, when it was recorded and its value when that value is `true`, `false`, a number or one of the words `on`, `off`, `open`, `closed`, `yes`, `no`, `locked` and `unlocked` (typed in any case, sent in lower case). Any other value a person wrote is `null`, as is a number with a leading zero or more than 15 digits, which would not arrive as typed. An overlay is only its kind, `dashboard`, `label` or `note`: the text typed on it is never returned. Then up to 100 current relations between the objects (from, to, relation, category and date) and, for an `id`, up to 8 nearest objects with their distances. No evidence typed for a state or a relation, Earth positions, photos, session ids, people or transient sightings. Spatial access required ([tests](../../tests/unit/server/agent_mcp_scene_notes.test.ts)). |
| `get_3d_model` | Paths of the whole Place and of each scan as glTF (`/api/mcp/models/<place>/place.glb` and `/api/mcp/models/<place>/scans/<file>`), fetched with the Place's key, sign-in on or off. Each file is written when it is fetched, from an allowlist ([The 3D model files](#the-3d-model-files)). The whole-Place file is listed when a scan is placed in the Place (`tests/unit/server/agent_mcp_routes.test.ts`). |
| `get_scan_photo` | One camera frame, only with `AGENT_MCP_PHOTOS=1`. `frame` runs from 0 to one less than the scan's `frames` in `describe_place`. |

Every id a tool takes is one another tool returns: `place` from `list_places`, `scan`, `frame` and `area` from
`describe_place`. An Area can also be named by its name, and it holds the Areas under it, so a floor holds its rooms.
Ids stay the same from one request to the next, those of objects matched in memory too (below). The test holds every
tool's inputs to this, so a tool cannot take a new id without a tool that gives it.

### Ask about a task

Start with `list_places` and choose the exact Place key. For a single walk, take
its scan ID from `describe_place`. A client can then call `scene_brief` with
arguments like `{"place":"example-flat","scan":"living-room-walk","task":"party"}`.
Replace both example IDs with the ones the server returned. Omit `scan` to
include all readable walks in that Place.

The [task options](../../server/agent_mcp/scene_brief.ts) are `overview`,
`garden`, `fort`, `workshop`, `inventory`, `remodel`, `party` and `recipes`.
For a party, ask how many guests are coming, then use `estimate_seating`
for a Place-wide estimate. Check each follow-up tool's scope. Some tools
cover the entire Place even when the brief covered one walk.

The [brief](../../tests/unit/server/agent_mcp_server.test.ts) shows one
example per kind for up to eight kinds. Unknown names are grouped as
`object`. Check `omittedKinds` and use `inventory` for a full list. Keep
unverified photo labels out of counts. Confirm ingredients before proposing
a recipe. A workshop brief is a list of things to inspect in person. A
scan cannot certify fire safety.

### Rehearse an inventory handoff

Check the [candidate scope](../roadmap.md#release-gates). In `tools/list`, look for the optional `practice` input on `scene_brief`. If it is absent, use the ordinary brief for inspection. [Reader and retry tests](../../tests/unit/server/agent_mcp_server.test.ts) · [Reproduce a two-chair exercise](../testing/ASK_SPATIAL_REHEARSAL.md#inventory-and-practice-checks)

A reader who already has access to a Place can practice interpreting one saved walk. This is an open-book exercise. The same response includes the evidence. It cannot certify a person, check the real contents of a kit, publish a lesson or write a grade. Do not distribute a Place grant as a learner invitation.

1. Call `describe_place`, pick a scan and request an ordinary `scene_brief` for it. Choose a named category from `kinds`. A category missing from this shortlist might be omitted. A photo clue never counts as a positioned item.
2. Ask for a rehearsal. Use a hypothetical target of 1–999. For example, a host might need three chairs.

   ```json
   {"place":"example-flat","scan":"living-room-walk","task":"party","practice":{"kind":"chair","goal":3}}
   ```

3. Read `practice.prompt` to the learner and let them inspect the category row, basis and confidence. Offer `hint` on request. Wait for the learner's number. Keep the same arguments and add `practice.answer` with the exact `revision` returned and their integer `count`. A mismatch asks for another count.
4. At `decide`, present the choices in plain language. The learner can request review, compare the recorded number with the goal (short, equal or surplus), or claim the actual kit is ready. Repeat the request including the number and their `conclusion`. The codes are `review`, `short`, `match`, `surplus` and `ready`. Low-confidence counts require review first. A claim of physical readiness never completes the exercise.
5. Read the feedback and let the person retry. At `recapture`, discard the previous answer and check the current evidence. At `complete`, ask what they would check in person.

The comparison key binds this question to the Place, walk, task, goal, category, displayed count evidence and example identity. It cannot detect a physical change that was never recorded or a change outside that projection. It conveys no authority. The server rereads the authorized scan and rechecks observation access for each response. No attempt is persisted. See the [rules](../../src/shared/scene-practice.ts) and [MCP transport tests](../../tests/unit/server/agent_mcp_server.test.ts).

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
| `wildtrack3d-centre` | WildTrack3D's estimated object centre in one scan's coordinate frame. |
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
  otherwise the minimum is 0.75 m across scans and 0.4 m within one scan. These last two radii also apply when a box is missing.
  Within a scan, compare each box to that object's first view in the scan. An object whose sightings spread over more than 1.5 times the longest side of its first sighting's box (1.5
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
laid out; what moved, went missing or appeared between scans; the ids of each object's sightings; from the scene
graph, the names people gave objects and states, the relations between objects, the kind of each overlay and state
values that are true, false, a number or one of eight fixed words (on, off, open, closed, yes, no, locked, unlocked);
floor areas and seat counts, each with its basis, method and confidence; the colour palette of the frames; server paths
of the 3D model files. Objects' values only with `AGENT_MCP_VALUES=1`.
Positions are in the Place's own frame (or one scan's), in the unit each says, never a position on the Earth.

**Never copied into an answer or a model file:** camera frames or any image (unless `AGENT_MCP_PHOTOS=1`), detection descriptions, URLs,
this server's address or host name, GPS positions and the georeference, member tokens and member records (only the expiry
of the agent's own key), comments and edit notes, and scans filed under another Place. That covers the scene graph too:
the text of a dashboard, label or note on an object, the evidence typed for a state or a relation and any other state
value written as words stay out (`tests/unit/server/agent_mcp_scene_notes.test.ts`). A world that is no Place's (the
default world) answers only for scans filed under none, whatever its file lists: a default world built by an older
build while every stored scan was filed under a Place can list some of them, and keeps them, since nothing migrates it
(`tests/unit/server/agent_mcp_routes.test.ts`).

Every answer then goes through the scan assist redaction (`server/assist/assist_redaction.ts`): every street address the
server stores for a Place or its scans, the presented keys and every member token of the worlds read are removed wherever
they stand, and URLs, e-mail addresses, IP addresses and `.ts.net`, `.local`, `.internal` and `.lan` host names are
blanked. If the Places registry cannot be read, the addresses cannot be cut, and the tool answers nothing
(`tests/unit/server/agent_mcp_place_source.test.ts`). The redaction's limits are the scan assist's: an address worded
differently from the stored one, or a name a person typed, is not recognised.

**Legacy access only.** Anyone who holds a Place's view-only link can use its token here when only `AGENT_MCP=1` is set, including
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
built from more than 256 MiB of stored scans, is refused. The server writes one of these files at a time, for every key
and Place together: a request that comes while one is being written is answered 503 with `Retry-After: 5`, as the room
exports are. `get_3d_model`'s notes tell the agent to fetch its files one after another and to wait out a 503.
`query_scene_graph` loads its graph in a slot of its own, so an agent that loops it is told to retry and the
editor's scene graph keeps answering. Tests: `tests/unit/server/agent_mcp_model_export.test.ts`,
`agent_mcp_routes.test.ts`, `agent_mcp_busy.test.ts` and `agent_mcp_server.test.ts`.

## Scan assist and this endpoint

[Scan assist](../../subsystems/scan-assist/README.md) is a local stdio MCP server that explains why a scan needs attention
(`SCAN_ASSIST=1`). This endpoint answers questions about what the scans found, over HTTP, so agents on other machines
(Hermes and OpenClaw on a Hub, Claude Desktop) can reach it without a checkout of this repository. Scoped agent keys work only on the HTTP MCP surface. Scan assist requires its own supported credentials. See `tests/unit/server/agent_mcp_key_routes.test.ts`.
