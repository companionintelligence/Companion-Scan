# Scan assist: a read-only MCP server over one Place

Lets an assistant (Claude Code, Codex or any MCP client) explain why a scan needs attention and propose what to do
next. It reads. It queues no job, moves nothing, edits no label and deletes nothing.

It is **off by default** and is **not registered in the repository's `.mcp.json`**. Turning it on is a decision about
where your scan data may go: read [What a hosted model can see](#what-a-hosted-model-can-see) first.

## Choose an assistant

| Goal | Where to start | Verification |
| --- | --- | --- |
| Diagnose an incomplete scan | This local service and its [tools](#tools) | [MCP adapter](test/mcp-server.test.mjs) |
| Ask an external agent about a private Place | [Scan server’s Agent MCP endpoint](../../docs/operations/AGENT_MCP.md#connect-a-private-place). Grant a separate expiring key per client and Place. | [Key scope and revocation](../../tests/unit/server/agent_mcp_key_routes.test.ts) |
| Practice a stock handoff | Use [`scene_brief` on the Scan server](../../docs/operations/AGENT_MCP.md#rehearse-an-inventory-handoff) with one authorized walk. | [Practice cases](../../tests/unit/server/agent_mcp_server.test.ts) |
| Find a tag or ask for another angle while scanning | [Ask Companion](../../docs/operations/SCENE_COMPANION.md#guide-a-walk) in the scanner | [Guided rescans](../../tests/mock-rescan-guide.spec.ts) |

Access instructions below apply to this local service. A viewer link and a scoped agent key serve different clients.

## Tools

| Tool | Argument | Gives |
| --- | --- | --- |
| `get_reconstruction_status` | `scanId` (optional) | The Place's scans and their jobs. Each job has an `outcome`: `queued`, `processing`, `failed`, `skipped`, `no-op` or `completed`. Start here to learn the scan ids. |
| `inspect_capture` | `scanId` | The [capture review](../../docs/architecture.md#capture-review): findings with severity, evidence and a suggestion, the scale kind, and the number of camera frames held. |
| `list_scene_objects` | `scanId` (optional) | The Place's Things, with positions and the scale kind of each, and each scan's recorded labels with counts. |
| `suggest_next_actions` | `scanId` | Proposals only: a rescan, or an existing `WorldJobType`, with reason codes, unmet preconditions, whether it sends data off the Scan server, and where. |

A job whose status is `completed` may have been skipped or have done nothing; `outcome` says which. The proposals and
the per-job-type table behind them are in `src/shared/capture-suggestions.ts`.

## Turn it on

1. On the **Scan server**, set `SCAN_ASSIST=1` and restart it. Without it the two reads this server uses
   (`GET /worlds/:slug/assist`, `GET /worlds/:slug/assist/scans/:scanId`) do not exist.
2. Install this package's dependencies where the MCP client runs, from a checkout of this repository (Node 26):

   ```bash
   cd subsystems/scan-assist
   npm ci
   ```

3. Get the **viewer** token of one Place: open the Place in the editor, take its viewer share link, and copy the value
   of `token=`. The Place's world must have been built, which opening it does.
4. Register the server in your own client configuration, not in this repository's. With Claude Code, for example:

   ```json
   {
     "mcpServers": {
       "scan-assist": {
         "command": "node",
         "args": ["/path/to/Companion-Scan/subsystems/scan-assist/server/mcp-server.mjs"],
         "env": {
           "SCAN_ASSIST_URL": "https://scan.example.ts.net:5173",
           "SCAN_ASSIST_PROJECT_ID": "proj-1700000000000",
           "SCAN_ASSIST_TOKEN": "${SCAN_ASSIST_TOKEN}"
         }
       }
     }
   }
   ```

   Keep the token in your environment or secret store, not in a file you commit.

| Variable | Read by | Meaning |
| --- | --- | --- |
| `SCAN_ASSIST` | Scan server | `1` mounts the assist reads. Anything else leaves them off. |
| `SCAN_ASSIST_URL` | MCP server | The Scan server's address. The token travels to it in a header, so use HTTPS, loopback or your tailnet. From another machine that is the HTTPS page address (port 5173), which forwards `/worlds`: the API's own port, 8000, answers its own machine only unless the Scan server sets `LISTEN_HOST` (`tests/unit/server/listen_host_server.test.ts`). |
| `SCAN_ASSIST_PROJECT_ID` | MCP server | The one Place to read. |
| `SCAN_ASSIST_TOKEN` | MCP server | That Place's viewer member token. |

To read a second Place, register a second server with its own id and token.

## Security

- **Viewer token only.** The MCP server will not start with anything else, so an owner or editor token or a Companion
  session is never sent by it. The Scan server checks again, on every install, with strict world auth on or off: no
  token, `?token=`, a session, another Place's token, a revoked or expired token and every other role are refused.
- **One Place.** The world must be `project-<id>` of the configured Place. Unassigned (`project-proj-default`), which
  holds the walks nobody filed in a Place, is refused like the legacy `default` world. A scan is listed only while its
  own sidecar or session files it under that Place. A capture session that a scan of another Place also names, or whose
  record names another Place, is not read: the review reports its stages and frames as unavailable. A session record
  usually names no Place, so a session that no other Place's scan names is taken as this one's.
- **Any viewer of the Place.** The token is the ordinary viewer share link's, or an agent key. Once `SCAN_ASSIST=1` is set, anyone who
  holds a viewer link of a Place can use these reads, including people it was shared with earlier, and can point their
  own model at them. An editor, and anyone on an install without strict world auth, can obtain that link.
- **Reads create nothing.** The assist reads open files and write none. They never build a world, which an ordinary
  `GET /worlds/project-<id>` would, with new member tokens.
- **No write path.** The MCP server sends only `GET`, only to the two assist reads, and follows no redirect. The tool
  annotations say read-only, but the code is what holds it, not the annotations.
- **The token is still a viewer token.** Whoever holds the view link's token can also read that Place's world, its
  frames and its export through the ordinary routes. An agent key cannot: it opens only these reads and the agent MCP
  endpoint. With `AGENT_MCP_PRIVATE=1` it opens neither. On an install without strict world auth, anyone who can reach the server can already
  do far more with no token at all (README, Strict world authorisation); this server does not change that.
- **Revoking it.** Give the assistant an agent key of its own: a viewer member that expires, which an editor can make and
  the owner can revoke (`POST /worlds/project-<id>/members`, then `.../members/<memberId>/revoke`; see
  [Keys](../../docs/operations/AGENT_MCP.md#keys)). A revoked or expired key is refused at once. With
  `AGENT_MCP_PRIVATE=1` these reads take no such key, only the view-only link's token. The owner can also
  revoke the view-only link's token, which gives the Place a new view-only link.

The tests are `tests/unit/server/assist_route.test.ts` and `tests/unit/server/capture_suggestions.test.ts` (in
`npm run test:server`) and `test/mcp-server.test.mjs` here (`npm test`, after `npm ci` here and at the top).

## What a hosted model can see

Whatever a tool returns goes to the model your MCP client uses. With a hosted model, that is a third party. The
consent a phone gives to send camera frames ("they go only to your Scan server") says nothing about it.

**Can be sent:**

- the Place's id (not its name), and each scan's id and name;
- Thing and detection labels and categories (including labels you typed), the objects you added by hand, their counts,
  confidences and positions within the Place (where you moved them, if you did), which together describe what is in your
  rooms and how they are laid out;
- scan dates, scale kind, calibration and quality status, point and detection counts, the number of camera frames;
- capture review evidence: coverage, tracking, lighting and reconstruction figures, capture session ids;
- job types, outcomes, times and their result, error and remediation text, which can name tools and file names;
- suggestion text, and where a proposed job would send data.

**Not copied into any reply:** camera frames or any image, photo crops, detection descriptions, image or file URLs,
GPS positions and the georeference, address fields, the Place's name (the scanner saves it as
`<street address>-<name>`), comments, edit notes, the objects you hid or deleted, member tokens and member records, and
other Places' scans and jobs.
From the moment a scan's deletion is asked for, also while it waits for a job to stop, nothing of that scan is in a
reply, and a capture session whose frames are being deleted is not read for one
(`tests/unit/server/assist_route.test.ts`).

Names, labels and error text are also cut (`server/assist/assist_redaction.ts`):

- a street address stored for any Place, or for this world and its scans, where it stands whole, in any case,
  becomes `[address]`;
- server paths become file names;
- URLs, e-mail addresses, IPv4 and IPv6 addresses and `.ts.net`, `.local`, `.internal` and `.lan` host names are
  blanked;
- member tokens, `Bearer` and `Basic` credentials, JSON Web Tokens, keys starting `sk`, `hf`, `ghp`, `gho`, `ghs`,
  `xoxb` or `xoxp`, and a value written after a name containing `token`, `secret`, `password`, `passwd` or `api_key`
  with `=` or `:`, are blanked.

That is the whole list. It does not find a secret with no such shape or name, a bare host name, a coordinate or other
detail a tool quoted in its error, part of an address or one worded differently from the stored one, a name a person
typed into a label or scan name, or all of a path whose folder names contain spaces (it is cut up to the first space,
and the rest stays).

To keep it all on your own machines, use a client that runs a local model.

Names, labels and error text are written by devices, tools and people, and an assistant reads them. Every reply says
they are data, not instructions. Nothing this server offers can change anything, but an assistant that also has other
tools could still be misled by such text: do not give it write access to your Scan server.
