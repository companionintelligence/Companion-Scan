# Connect ChatGPT to your saved scans

Use **Companion Scan Library** to search across visits you own on one Scan server. For example, find earlier walks tagged `monitor`, select the office before a move and check what was on the desk. The assistant can read the results. To change a label or a plan, open Scan.

## Connect your account

1. Ask the operator for the library connection. If you run Scan yourself, [set up the service](#run-alongside-the-private-scan-server) first. The editor's **ChatGPT** tab prepares the narrower [one-Place inventory](CHATGPT_BRIDGE.md).
2. Select **Companion Scan Library** in ChatGPT and choose **Connect**. Stay on the network that can reach your private Scan server during sign-in.
3. On **Let ChatGPT read your saved scans?**, verify the email. The grant includes names, dates, tags, positions, measurements and plans for **all current and future scans you own on that server** while connected. Shared rooms owned by others and records with uncertain ownership are excluded. If the account is wrong, choose **Cancel**, switch accounts in Scan and start again.
4. Leave the photo box empty to start without pictures. If you enable it, the assistant can request individual indexed photos from any eligible walk during the grant. Each request returns one photo. There is no new permission screen for each request. Choose **Connect library**.
5. Start a new chat with the library selected and ask for a fresh list. Compare the date and labels of a recent visit with the editor. Disconnect in ChatGPT to end access early. Previously returned answers and images can remain in chat history.

<p><img src="../images/screens/current/library-consent.png" width="460" alt="Test account on the Scan Library permission page. Photos are unchecked, with Connect library and Cancel below."></p>

The [consent fixture](../../tests/mock-scan-library-consent.spec.ts) uses a synthetic account. This capture runs the same page with the optional photo setting available. [Login tests](../../tests/unit/server/library_login.test.ts) · [Ownership and photo tests](../../tests/unit/server/account_source.test.ts)

**Before sharing images**, check faces, documents, screens and reflections. The bridge resizes photos and strips embedded metadata. Visible details stay in the image. For handpicked images only, use a [reviewed export](SCAN_EVIDENCE.md). For Claude Code, Hermes, OpenClaw or OpenCode, see [private Place setup](AGENT_MCP.md#connect-a-private-place) and [how the five clients were tested](../testing/SCAN_LIBRARY.md).

## Try a real question

| Question | What to ask next |
| --- | --- |
| **Office move.** “How many screens go back on the middle desk?” | “Find the earlier walk tagged `monitor`. Which sightings might repeat? Tell me what I should count by hand.” |
| **Garden.** “What landmark could I give a gardener to find the bed to the right of the path?” | “Try `flower bed`. If a photo shows both, describe the viewpoint and one visible landmark. Tell me if a wider view is missing.” |
| **Café.** “Could we fit a bigger table here? What should I measure first?” | “Find the walk tagged `table`. Check the floor outline and list the dimensions I should verify with chairs pulled out.” |
| **Kitchen.** “Which two visits show the sink?” | “Compare those visits. Open only the frame I select from each. Which view shows a divider? Is there a reviewed faucet match? Leave uncertain counts and clearances open.” |

Start with the list of visits. Use the exact label returned by the inventory. A missing tag cannot prove absence. Several tags may refer to the same fixture. If orientation, scale or surface coverage is uncertain, ask for a better view and check the actual dimensions on site. [Tool tests](../../tests/unit/server/account_tools.test.ts)

## Read the tool results

The library offers five read tools plus a sixth when photos are enabled and approved. The [tool definitions](../../server/agent_mcp/account_tools.ts) and [source checks](../../tests/unit/server/account_source.test.ts) describe the response limits.

| Tool | How to use the result |
| --- | --- |
| `list_scans` | Supply an exact `label` such as `sink` or omit it for all visible visits. Follow `nextOffset` with the same filter. `total` and `withFloorPlan` cover all matching pages. Use the returned alias, especially when the display name is omitted. |
| `inventory` | Supply the alias as `scan`. Check `types` and `partial`. With photos allowed, follow `nextFrameOffset` as `frameOffset` for available indices. |
| `object_locations` | Use an exact label or tag ID and follow `nextOffset`. Inspect `trackingWarning`, `sourceTags` under reviewed landmarks and any matched `comparison`. Confidence applies to the detection. Physical count stays unknown. |
| `measure` | Ask about the walk area and ceiling height, or pass two distinct and unambiguous tag IDs in the **same** walk as `from` and `to`. The distance is between points. It does not measure object edges. |
| `floor_plan` | Inspect observed outlines and coverage warnings. Follow `nextOutlineOffset`. Set `segments` and follow `nextSegmentOffset` for wall and opening fragments. A patch can end at a cabinet. |
| `photo` | Supply the alias and one exact `frame` from that walk's inventory. Verify the client can display the returned JPEG. A label on a walk is no guarantee that this particular frame shows the object. |

## When an answer looks wrong

- **No approval alert or a link has expired.** Library approval opens in your browser. Use the same browser profile for the entire connection and choose **Connect library** within five minutes. If you see an expired link, start a fresh connection in ChatGPT. Other pending tabs keep their own approvals. [Browser regression](../../tests/mock-scan-library-consent.spec.ts) · [Timeout and retry tests](../../tests/unit/server/library_login.test.ts)
- **Only generic labels.** Check the selected connection. The [inventory bridge](CHATGPT_BRIDGE.md) and [evidence export](SCAN_EVIDENCE.md) have their own permissions. Library access is a separate sign-in.
- **No photo tool.** Verify that the operator offers photos and that the account holder opted in. Reconnect to change the choice. An empty list of frames can also mean that a walk has no linked images.
- **No positions or distances.** Check for a tracking warning. After a tracking change, raw tags may no longer share a measured frame. See [reviewed landmarks](#compare-two-reviewed-landmarks) before comparing visits.
- **A visit disappeared.** Remove the label filter, verify the server and account and refresh the list. A scan being deleted is excluded. A service restart requires a new connection. [Visibility tests](../../tests/unit/server/library_login.test.ts)

## Run alongside the private Scan server

**Before starting the bridge**, verify both prerequisites in the [login handler](../../server/agent_mcp/library_login.ts) and [session tests](../../tests/unit/server/library_login.test.ts).

- Use **distinct HTTPS hostnames** for the public OAuth issuer and the private Scan site. The bridge rejects two ports on the same hostname. Set each origin without a path or trailing slash.
- Confirm that Companion sign-in works in a browser on the private Scan site and sets a single `cs_session` cookie. With that session, Scan's `/authenticate/whoami` must return JSON with nonempty `sub` and `email` strings and `via` set to `session` or `portal-device`. The bridge checks this over loopback. Keep the cookie private.

Install the project's locked dependencies with Node 26. Run the [library listener](../../scripts/scan-library.ts) as the Scan service user with read access to the same data. Replace both example hosts and the absolute path.

```sh
export SCAN_LIBRARY_ORIGIN=https://library.example.org
export SCAN_ACCOUNT_ORIGIN=https://scan.example.net:18443
export SCAN_LIBRARY_PORT=18916
export SCAN_LIBRARY_CONSENT_PORT=18917
export SCAN_LIBRARY_LOCAL_SCAN_PORT=18231
export SCANS_DIR=/srv/scan/scans
export SCAN_LIBRARY_PHOTOS=0
node scripts/scan-library.ts
```

Use three distinct ports. `SCAN_LIBRARY_LOCAL_SCAN_PORT` is the existing Scan server on loopback. The other two ports belong to the library service. Leave `SCAN_LIBRARY_PHOTOS=0` for metadata and plan access only. To offer the optional checkbox, set `SCAN_LIBRARY_PHOTOS=1` and restart the listener. The user still decides at sign-in. [Listener configuration](../../scripts/scan-library.ts) · [Grant checks](../../tests/unit/server/library_login.test.ts)

1. Keep Scan's normal sign-in, editor and data routes private. Use the same HTTPS site as the Companion sign-in callback. If sessions are stored outside `SCANS_DIR/sessions`, set `SESSIONS_DIR` explicitly.
2. Forward only the private path `/authenticate/scan-library/` to `127.0.0.1:18917`. Preserve Host, query strings, Origin and cookies. For a tailnet server, use a [Tailscale Serve path mount](https://tailscale.com/docs/reference/tailscale-cli/serve) alongside the existing private root.
3. Forward the dedicated public hostname to `127.0.0.1:18916`. Preserve Host, authorization and MCP headers and disable proxy caching. Exclude sensitive request headers, cookies, bodies and query strings from access logs. Never publish the consent port, Scan port, data directory or private review registry.
4. Connect the public `/mcp` URL with OAuth in ChatGPT. Keep access to the private network during sign-in. The [OAuth adapter](../../server/agent_mcp/chatgpt_bridge.ts) advertises only `scan.library` here. It accepts the pinned ChatGPT client and redirect and uses S256 PKCE. See the [MCP authorization specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization).
5. Confirm anonymous `/mcp` requests return 401 and the public `/scans` and consent paths return 404. Test an owned walk and a second account. Sign out of Scan and confirm the old grant cannot read again. [Browser regression](../../tests/mock-scan-library-consent.spec.ts) · [Revocation tests](../../tests/unit/server/library_login.test.ts)

Grants live only in memory. Access tokens last up to 15 minutes. Refresh rotates the token and the entire connection expires within 24 hours of consent. A bridge restart requires a new connection. A temporary identity service outage blocks data until a retry succeeds. The bridge rechecks the session and Scan's visible records during reads. See [login implementation](../../server/agent_mcp/library_login.ts).

## Compare two reviewed landmarks

Cross-visit distances require a reviewed pair. Set `SCAN_LIBRARY_REVIEWS` only if you have prepared a private registry. Use an absolute path outside both the scans and sessions directories. The file must be a single-link regular file owned by the service user, with no group or other permissions. Keep it at or below 2 MiB. Reload the service when replacing it and reconnect clients. The [review parser](../../server/agent_mcp/account_reviews.ts) accepts one reviewed pair. Pin both original metadata and plan files by SHA-256. If a file changes, either scan becomes inaccessible, or a match becomes ambiguous, review coordinates are withheld. Recheck the geometry before issuing new pins. Never commit a real registry.

For landmarks explicitly matched by a reviewer, the optional `matches` array pairs a source tag ID from each walk, for example `[{"A":"tag-a","B":"tag-b"}]`. Each reviewed group can appear once. A shared label alone cannot establish a correspondence. In `object_locations`, read `reviewedLandmarks[].comparison.spatialDistanceM` for the 3D difference between the two estimates. The planar distance excludes height. These differences measure agreement across visits. A counter at the right height may still end before the estimated point. A positive `counterEdgeGapM` indicates a gap in the measured surface. See the [pairing regressions](../../tests/unit/server/account_reviews.test.ts).

For a kitchen example, use `list_scans` to find visits with `sink` in `reviewedTypes`. For each visit call `object_locations` with the same label. Check that the two comparisons name each other and share the same `reviewedFrame`. Open `floor_plan` using **that frame's scan alias** to interpret those landmarks. Do not apply the transformation to another object or to a whole floor. A positive `floorPatchOffsetM` means inside the mapped floor, whereas a positive `counterEdgeGapM` means outside the measured counter. [Frame and surface tests](../../tests/unit/server/account_reviews.test.ts)

## Verify the deployment

Use the [two-visit checklist](../testing/SCAN_LIBRARY.md) for real clients. Run the focused checks from the repository root.

```sh
node --test tests/unit/server/{account_source,account_tools,account_reviews,library_login,chatgpt_bridge,chatgpt_service,evidence_geometry,scan_evidence}.test.ts
npx playwright test tests/mock-{scan-library,chatgpt}-consent.spec.ts --project=chromium-mock
```
