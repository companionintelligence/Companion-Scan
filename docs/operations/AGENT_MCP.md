# Agent MCP: let an AI agent answer questions about your Places

The Scan server can answer an AI agent's questions about the owner's scanned Places over MCP: roughly how much floor a
home has, whether it seats 30, what is made of wood or fabric, and what colour the furniture and walls are. The agent
reads. It cannot change, queue or delete anything.

It is **off by default**. Turning it on is a decision about where scan data may go: what an agent reads goes on to that
agent's model provider. Read [What an agent's model can see](#what-an-agents-model-can-see) first.

| | |
| --- | --- |
| Endpoint | `POST /api/mcp`, MCP Streamable HTTP, stateless, JSON answers (`server/agent_mcp/mcp_server.ts`) |
| Key | A Place's **viewer** token (its view-only share link's `token=`), as `Authorization: Bearer <token>`. Several Places: their viewer tokens comma-separated in one header. |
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

The Vite dev and preview servers pass `/api/mcp` through (`vite.config.ts`), so the agent can use the page's HTTPS address
(`https://<host>:5173/api/mcp`), the one the setup page shows.

## Agents

| Agent | Where the setup goes | Reaches a tailnet-only server |
| --- | --- | --- |
| Claude Code | `claude mcp add --transport http --scope user companion-scan <url> --header "Authorization: Bearer <key>"` | Yes: it connects from your computer |
| Claude Desktop | `claude_desktop_config.json`, through the `mcp-remote` bridge (pinned to `mcp-remote@0.1.49`) | Yes. Claude's own custom connectors connect from Anthropic's servers and cannot |
| ChatGPT | Settings > Apps & Connectors, Developer mode, "No authentication", the key in the URL (`AGENT_MCP_URL_KEYS=1`) | No: the server must be on the public internet over HTTPS (for example Tailscale Funnel). Not yet tried against ChatGPT |
| Hermes | `mcp_servers.companion_scan` in `config.yaml`: `url`, `headers.Authorization`, timeouts, no `transport` line (the shape CI-Hermes's `configure-hub-mcp.py` writes) | Yes, from a device on the tailnet |
| OpenClaw | `mcp.servers.companion-scan` in `openclaw.json` with `transport: streamable-http` and `Authorization: Bearer ${COMPANION_SCAN_KEY}`; the key in OpenClaw's environment (as CI-OpenClaw keeps its Hub key) | Yes, from a device on the tailnet |

The exact snippets are built by `src/agents/agent-setup.ts` (`tests/unit/node/agent_setup.test.ts`).

`mcp-remote` is pinned to 0.1.49, the last release built from the original `geelen/mcp-remote` repository (GitHub Actions
trusted publishing). Releases from 0.16 on come from a different repository and maintainer: moving to one is a decision.

## Tools

All are read-only and closed-world (`tests/unit/server/agent_mcp_server.test.ts`).

| Tool | Answers |
| --- | --- |
| `list_places` | The Places the key opens, with scan counts and the last scan time. |
| `describe_place` | One Place at a glance: scans, floor area, object counts, seats, object colours and materials. |
| `list_objects` | Objects after repeat sightings merged, filterable by label, category, material and colour. |
| `estimate_floor_area` | m² and ft², with the method (floor plan, the runtime's floor planes, or the walk's footprint) and confidence. |
| `estimate_seating` | Seats by type (chair 1; sofa one per 0.6 m of its estimated length, else 3; bench, ottoman), and whether `guests` fit. |
| `room_colors` | Object colours by category, and the palette of the camera frames: upper part (mostly walls and ceiling), lower part (mostly floor and furniture). |
| `get_3d_model` | Paths of the whole-Place glTF export (when one was made) and each scan's GLB, fetched with the same key. |
| `get_scan_photo` | One camera frame, only with `AGENT_MCP_PHOTOS=1`. |

How the figures are reached (`server/agent_mcp/place_facts.ts`, `tests/unit/server/agent_mcp_place_facts.test.ts`):

- **Objects** are Things: the world's stored Things for scans placed in the Place, else `runThingCorrespondence` run in
  memory and never written. A scan not placed in the Place is matched on its own, so two such scans of one room count its
  objects twice, and the answer says so. A sighting placed by guess (`placement: 'fallback'`) is counted apart, and
  people and hands are left out.
- **Floor area**, per scan, from the best source it has: the floor-plan job's plan, then the runtime's floor planes, then
  the floor the walk saw (grid cells near the path, near objects placed by depth, and along the line of sight to them).
  The last is a rough, low-confidence figure, usually under the true area, and says so. Scans are added up only when all
  are placed in the Place and none is a footprint; otherwise the largest is given.
- **Colours** of objects are the vision model's; the frame palette is k-means over 16 sampled frames, each brightened
  first so a dim room does not read as brown and black.

## What an agent's model can see

Whatever a tool returns goes to the model the agent uses, which may be a hosted one (Anthropic, OpenAI, or whoever runs
your Hermes or OpenClaw model). The camera-frame consent words ("they go only to your Scan server") do not cover it.

**Can be sent:** the Place's key and its name with any stored address cut out; scan ids, names, dates and the device
model; object labels, the vision model's short names, colours, materials, estimated sizes and positions within a scan or
the Place, which together describe what is in your rooms and how they are laid out; floor areas and seat counts; the
colour palette of the frames; server paths of the 3D model files.

**Never copied into an answer:** camera frames or any image (unless `AGENT_MCP_PHOTOS=1`), detection descriptions, URLs,
this server's address or host name, GPS positions and the georeference, member tokens and member records, comments and
edit notes, and scans filed under another Place.

Every answer then goes through the scan assist redaction (`server/assist/assist_redaction.ts`): every street address the
server stores for a Place or its scans, the presented keys and every member token of the worlds read are removed wherever
they stand, and URLs, e-mail addresses, IP addresses and `.ts.net`, `.local`, `.internal` and `.lan` host names are
blanked. If the Places registry cannot be read, the addresses cannot be cut, and the tool answers nothing
(`tests/unit/server/agent_mcp_place_source.test.ts`). The redaction's limits are the scan assist's: an address worded
differently from the stored one, or a name a person typed, is not recognised.

**Who can use it.** Anyone who holds a Place's view-only link can use its token here once `AGENT_MCP=1` is set, including
people the link was shared with before. Editor, owner, commenter and scanner tokens and Companion sessions are refused, so
an agent's configuration never holds a key that can write. Member tokens do not expire, and no route revokes one today.

To keep everything on your own machines, use an agent that runs a local model.

## Scan assist and this endpoint

[Scan assist](../../subsystems/scan-assist/README.md) is a local stdio MCP server that explains why a scan needs attention
(`SCAN_ASSIST=1`). This endpoint answers questions about what the scans found, over HTTP, so agents on other machines
(Hermes and OpenClaw on a Hub, Claude Desktop, ChatGPT) can reach it without a checkout of this repository. Both keep
the same rules: off by default, a Place's viewer token only, read-only, and the same redaction.
