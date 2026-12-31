# Connect ChatGPT to your saved scans

Use **Companion Scan Library** to search across visits you own on one Scan server. For example, find earlier walks tagged `monitor`, select the office before a move and check what was on the desk. The assistant can read the results. To change a label or a plan, open Scan.

## Connect your account

1. Ask the operator for the library connection. If you run Scan yourself, [set up the service](#run-alongside-the-private-scan-server) first. The editor's **ChatGPT** tab prepares the narrower [one-Place inventory](CHATGPT_BRIDGE.md).
2. Select **Companion Scan Library** in ChatGPT and choose **Connect**. Stay on the network that can reach your private Scan server during sign-in.
3. On **Let ChatGPT read your saved scans?**, verify the email. The grant includes names, dates, tags, positions, measurements and plans for **all current and future scans you own on that server** while connected. Shared rooms owned by others and records with uncertain ownership are excluded. If the account is wrong, choose **Cancel**, switch accounts in Scan and start again.
4. Choose which images to share. Leave both options unchecked for text and geometry only. **Also allow individual scan photos on request** lets the assistant retrieve one indexed photo per request. **Allow 3D camera views on request** lets it choose angles in registered Gaussian splats from scans you own. You can enable either option, both or neither when the operator offers them. Each choice applies throughout the grant, including to eligible scans added later. There is no separate prompt for each image.
5. Choose **Connect library**. Start a new chat with the library selected and ask for a fresh list. Compare the date and labels of a recent visit with the editor. Disconnect in ChatGPT to end access early. Previously returned answers and images can remain in chat history.

<p><img src="../images/screens/current/library-consent.png" width="760" alt="Scan Library permission page for a synthetic account with individual photos and 3D camera views both unchecked."></p>

The [consent fixture](../../tests/mock-scan-library-consent.spec.ts) uses a synthetic account. Here the server offers both image options. Each starts unchecked. Choosing 3D camera views leaves the individual photo choice unchanged. [Login tests](../../tests/unit/server/library_login.test.ts) · [Ownership and photo tests](../../tests/unit/server/account_source.test.ts)

**Before sharing images**, check faces, documents, screens and reflections. The bridge resizes photos and strips embedded metadata. Visible details stay in the image. A new camera angle may reveal details outside the first view. Review the whole scene before allowing 3D access. For handpicked images only, use a [reviewed export](SCAN_EVIDENCE.md). For Claude Code, Hermes, OpenClaw or OpenCode, see [private Place setup](AGENT_MCP.md#connect-a-private-place) and [how the five clients were tested](../testing/SCAN_LIBRARY.md).

## Try a real question

| Question | What to ask next |
| --- | --- |
| **Office move.** “How many screens go back on the middle desk?” | “Find the earlier walk tagged `monitor`. Which sightings might repeat? Tell me what I should count by hand.” |
| **Garden.** “What landmark could I give a gardener to find the bed to the right of the path?” | “Try `flower bed`. If a photo shows both, describe the viewpoint and one visible landmark. Tell me if a wider view is missing.” |
| **Café.** “Could we fit a bigger table here? What should I measure first?” | “Find the walk tagged `table`. Check the floor outline and list the dimensions I should verify with chairs pulled out.” |
| **Kitchen.** “Which two visits show the sink?” | “Compare those visits. Open only the frame I select from each. Which view shows a divider? Is there a reviewed faucet match? Leave uncertain counts and clearances open.” |

Start with the list of visits. Use the exact label returned by the inventory. A missing tag cannot prove absence. Several tags may refer to the same fixture. If orientation, scale or surface coverage is uncertain, ask for a better view and check the actual dimensions on site. [Tool tests](../../tests/unit/server/account_tools.test.ts)

## Read the tool results

The library offers five read tools. Photo consent adds one tool. Independent 3D consent adds two more. Each option must also be enabled on the server. [Grant tests](../../tests/unit/server/library_login.test.ts) · [Camera tests](../../tests/unit/server/splat_camera.test.ts). The [tool definitions](../../server/agent_mcp/account_tools.ts) and [source checks](../../tests/unit/server/account_source.test.ts) describe the response limits.

| Tool | How to use the result |
| --- | --- |
| `list_scans` | Supply an exact `label` such as `sink` or omit it for all visible visits. Follow `nextOffset` with the same filter. `total` and `withFloorPlan` cover all matching pages. Use the returned alias, especially when the display name is omitted. |
| `inventory` | Supply the alias as `scan`. Check `types` and `partial`. With photos allowed, follow `nextFrameOffset` as `frameOffset` for available indices. |
| `object_locations` | Use an exact label or tag ID and follow `nextOffset`. Inspect `trackingWarning`, `sourceTags` under reviewed landmarks and any matched `comparison`. Confidence applies to the detection. Physical count stays unknown. |
| `measure` | Ask about the walk area and ceiling height, or pass two distinct and unambiguous tag IDs in the **same** walk as `from` and `to`. The distance is between points. It does not measure object edges. |
| `floor_plan` | Inspect observed outlines and coverage warnings. Follow `nextOutlineOffset`. Set `segments` and follow `nextSegmentOffset` for wall and opening fragments. A patch can end at a cabinet. |
| `scene_cameras` | Ask for the available positions for an eligible scan. See [camera controls](#explore-a-trained-gaussian-splat). |
| `render_view` | Request a JPEG from a registered camera with a chosen turn, tilt and zoom. |
| `photo` | Supply the alias and one exact `frame` from that walk's inventory. Verify the client can display the returned JPEG. A label on a walk is no guarantee that this particular frame shows the object. |

## Explore a trained Gaussian splat

Try asking, “Find the living room with 3D views. Pick a camera and show me where to set up a board game. Now move to another camera and find a spot for a paper scoreboard. Tell me what you can see in each image.”

1. Find a visit with `hasSplatViews: true` in `list_scans` or `inventory`. Use its `scan` alias for both camera calls.
2. Call `scene_cameras` with just `scan`. Use the returned descriptions to choose a starting `frame`. A camera number belongs to this catalog. The photo indices in `inventory` serve a different purpose.
3. Call `render_view` with `scan`, `frame`, `yaw`, `pitch` and `fov`. All four numeric inputs are required integers. Start with zero yaw and pitch and a field of view of 72°. Change `frame` to move to another registered position. Each turn is relative to that camera's starting orientation.
4. Inspect the JPEG before making a claim. Compare the second view with the first. A camera description alone supplies no visual evidence. Check the `simulated` flag, which identifies simulator examples. The response also includes the chosen controls, image dimensions, Gaussian count and SHA-256 of the encoded JPEG. Gaps, occlusion and soft edges are possible. Check dimensions against measured geometry or on site.

| Control | Accepted range | Effect |
| --- | --- | --- |
| `frame` | A listed ID from 0 to 99,999 | Move to that camera position. |
| `yaw` | −30° to +30° | Negative turns left. Positive turns right around world up. |
| `pitch` | −20° to +20° | Negative looks down. Positive looks up. |
| `fov` | 45° to 80° horizontally | A smaller angle zooms in. |

The model stays on the Scan server. The assistant receives one rendered perspective per successful request. File paths and arbitrary 3D positions are excluded from the tool inputs. [Camera controls and projection tests](../../tests/unit/server/splat_camera.test.ts) · [Tool schemas](../../server/agent_mcp/account_tools.ts)

## When an answer looks wrong

- **No approval alert or a link has expired.** Library approval opens in your browser. Use the same browser profile for the entire connection and choose **Connect library** within five minutes. If you see an expired link, start a fresh connection in ChatGPT. Other pending tabs keep their own approvals. [Browser regression](../../tests/mock-scan-library-consent.spec.ts) · [Timeout and retry tests](../../tests/unit/server/library_login.test.ts)
- **Only generic labels.** Check the selected connection. The [inventory bridge](CHATGPT_BRIDGE.md) and [evidence export](SCAN_EVIDENCE.md) have their own permissions. Library access is a separate sign-in.
- **No photo tool.** Verify that the operator offers photos and that the account holder opted in. Reconnect to change the choice. An empty list of frames can also mean that a walk has no linked images.
- **No camera tools.** Check `SCAN_LIBRARY_SPLATS`, then reconnect and select 3D views. Photo approval alone does not enable camera tools. Refresh the client’s tool list and start a new chat.
- **No eligible cameras.** Check the visit's ownership, linked session and [model registration](#register-an-owned-splat). A saved walk or a photo collection alone does not provide a trained model.
- **View unavailable.** Retry once after any other render finishes. Pick a listed frame, use zero yaw and pitch and widen the field of view. If the issue persists, have the operator verify the registered files and digest. The catalog can be visible even when model validation fails on render. [Failure tests](../../tests/unit/server/splat_camera.test.ts)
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
export SCAN_LIBRARY_SPLATS=0
node scripts/scan-library.ts
```

Use three distinct ports. `SCAN_LIBRARY_LOCAL_SCAN_PORT` is the existing Scan server on loopback. The other two ports belong to the library service. Leave both image settings at `0` for metadata and plan access only. Set `SCAN_LIBRARY_PHOTOS=1` to offer individual images and `SCAN_LIBRARY_SPLATS=1` to offer camera views. Persist the desired settings in the listener’s environment and restart it. Each account holder still chooses at sign-in. [Listener configuration](../../scripts/scan-library.ts) · [Grant checks](../../tests/unit/server/library_login.test.ts)

1. Keep Scan's normal sign-in, editor and data routes private. Use the same HTTPS site as the Companion sign-in callback. If sessions are stored outside `SCANS_DIR/sessions`, set `SESSIONS_DIR` explicitly.
2. Forward only the private path `/authenticate/scan-library/` to `127.0.0.1:18917`. Preserve Host, query strings, Origin and cookies. For a tailnet server, use a [Tailscale Serve path mount](https://tailscale.com/docs/reference/tailscale-cli/serve) alongside the existing private root.
3. Forward the dedicated public hostname to `127.0.0.1:18916`. Preserve Host, authorization and MCP headers and disable proxy caching. Exclude sensitive request headers, cookies, bodies and query strings from access logs. Never publish the consent port, Scan port, data directory or private review registry.
4. Connect the public `/mcp` URL with OAuth in ChatGPT. Keep access to the private network during sign-in. The [OAuth adapter](../../server/agent_mcp/chatgpt_bridge.ts) advertises only `scan.library` here. It accepts the pinned ChatGPT client and redirect and uses S256 PKCE. See the [MCP authorization specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization).
5. Confirm anonymous `/mcp` requests return 401 and the public `/scans` and consent paths return 404. Test an owned walk and a second account. Sign out of Scan and confirm the old grant cannot read again. [Browser regression](../../tests/mock-scan-library-consent.spec.ts) · [Revocation tests](../../tests/unit/server/library_login.test.ts)

Grants live only in memory. Access tokens last up to 15 minutes. Refresh rotates the token and the entire connection expires within 24 hours of consent. A bridge restart requires a new connection. A temporary identity service outage blocks data until a retry succeeds. The bridge rechecks the session and Scan's visible records during reads. See [login implementation](../../server/agent_mcp/library_login.ts).

## Register an owned splat

Run the [registration CLI](../../scripts/register-splat-camera.ts) on the Scan host as the service user. Use the same `SCANS_DIR` and optional `SESSIONS_DIR` as the listener. The operator needs write access to the selected session. Choose an existing, visible GLB by **basename**. The adjacent scan metadata must identify the session. The session record must name the GLB in `glbFilename`. Both records must identify the same owner. A session can omit `registeredScanId`, but a supplied ID must match the GLB. A project specified on the session must match the scan. A follow-up session pointing at another GLB is ineligible. [Ownership and session tests](../../tests/unit/server/splat_camera.test.ts)

Review the model and its camera poses together before registration. A valid file format cannot establish that a PLY depicts the intended scan. Use a binary little-endian Gaussian PLY with one vertex element, float properties, 1 to 500,000 Gaussians and spherical harmonics of degree 0 through 3. The model size limit is 128 MiB. The [reader](../../server/splat/splat_ply_stats.ts) lists required properties. Use regular files without symbolic links or extra hard links.

Supply a JSON file containing 1 to 96 cameras. The input file and the final descriptor, including the registration fields, must each fit within 64 KiB. Give each camera a distinct integer frame ID, a short non-sensitive description of up to 90 characters, its position in the model’s editor coordinates and a unit quaternion ordered `[x, y, z, w]`. The editor uses +Y up and −Z forward. Use actual poses from the reconstruction. This example illustrates the schema only.

```json
{
  "cameras": [
    {"frame": 5, "description": "Facing the desk", "position": [0, 1.5, 2], "rotation": [0, 0, 0, 1]}
  ]
}
```

Choose `y-up` for a PLY in the editor's coordinate frame. Choose `splatkit-z180` when the PLY requires a 180° rotation about Z relative to the editor. Supply editor-space cameras in both cases. Avoid applying the rotation twice. [Frame convention](../../server/agent_mcp/splat_camera.ts) · [Projection implementation](../../server/agent_mcp/splat_raster.ts)

```sh
export SCANS_DIR=/srv/scan/scans
node scripts/register-splat-camera.ts study.glb /srv/scan/reviewed/study.ply /srv/scan/reviewed/study-cameras.json y-up
```

The CLI previews the first camera at 72° and writes `mcp-splat.ply` and `mcp-cameras.json` privately inside the linked session. Existing files are protected against overwrite. The descriptor pins the PLY by SHA-256 and binds the registration to the owner, GLB filename and session. A later ownership transfer invalidates that registration. Review the model again for the new owner. Registering a model does not change an account's permissions. An existing grant that includes 3D views can cover a newly registered model. [Registration CLI](../../scripts/register-splat-camera.ts) · [Read checks](../../tests/unit/server/splat_camera.test.ts)

The bridge admits one render at a time per process. Concurrent calls can fail immediately. A worker has a nine-second rendering timeout. The output is a 1280 × 720 JPEG smaller than 490,000 bytes. The renderer rejects views with too little coverage or excessive work. [Limits](../../server/agent_mcp/splat_raster.ts) · [Capacity tests](../../tests/unit/server/splat_camera.test.ts)

## Compare two reviewed landmarks

Cross-visit distances require a reviewed pair. Set `SCAN_LIBRARY_REVIEWS` only if you have prepared a private registry. Use an absolute path outside both the scans and sessions directories. The file must be a single-link regular file owned by the service user, with no group or other permissions. On Windows its access list may name only that user, `SYSTEM` and `Administrators` ([commands](HUB_POOL.md#faster-feedback-while-walking)). Keep it at or below 2 MiB. Reload the service when replacing it and reconnect clients. The [review parser](../../server/agent_mcp/account_reviews.ts) accepts one reviewed pair. Pin both original metadata and plan files by SHA-256. If a file changes, either scan becomes inaccessible, or a match becomes ambiguous, review coordinates are withheld. Recheck the geometry before issuing new pins. Never commit a real registry.

For landmarks explicitly matched by a reviewer, the optional `matches` array pairs a source tag ID from each walk, for example `[{"A":"tag-a","B":"tag-b"}]`. Each reviewed group can appear once. A shared label alone cannot establish a correspondence. In `object_locations`, read `reviewedLandmarks[].comparison.spatialDistanceM` for the 3D difference between the two estimates. The planar distance excludes height. These differences measure agreement across visits. A counter at the right height may still end before the estimated point. A positive `counterEdgeGapM` indicates a gap in the measured surface. See the [pairing regressions](../../tests/unit/server/account_reviews.test.ts).

For a kitchen example, use `list_scans` to find visits with `sink` in `reviewedTypes`. For each visit call `object_locations` with the same label. Check that the two comparisons name each other and share the same `reviewedFrame`. Open `floor_plan` using **that frame's scan alias** to interpret those landmarks. Do not apply the transformation to another object or to a whole floor. A positive `floorPatchOffsetM` means inside the mapped floor, whereas a positive `counterEdgeGapM` means outside the measured counter. [Frame and surface tests](../../tests/unit/server/account_reviews.test.ts)

## Verify the deployment

Use the [two-visit checklist](../testing/SCAN_LIBRARY.md) for real clients. For camera access, connect with only 3D views enabled. Check that `scene_cameras` and `render_view` are listed and `photo` is absent. Pick a registered scan and request two different angles. Inspect both JPEGs against the editor. Reconnect with only photos enabled and verify the two camera tools disappear. A second account must be unable to read the first account’s model using its alias. [Consent tests](../../tests/unit/server/library_login.test.ts) · [Camera tests](../../tests/unit/server/splat_camera.test.ts)

Run the focused checks from the repository root.

```sh
node --test tests/unit/server/{account_source,account_tools,account_reviews,library_login,splat_camera,chatgpt_bridge,chatgpt_service,evidence_geometry,scan_evidence}.test.ts
npx playwright test tests/mock-{scan-library,chatgpt}-consent.spec.ts --project=chromium-mock
```
