# Connect ChatGPT to your saved scans

Choose **Companion Scan Library** when you want to ask about different visits or rooms on one Scan server. Sign in through that server's Companion account page. Check the email on the consent screen before choosing **Connect library**. The connection covers your existing and future uploads on that server while authorization lasts. If the email is wrong, cancel, switch accounts in Scan and start again. Shared rooms owned by others and files with uncertain ownership are excluded. See the [login tests](../../tests/unit/server/library_login.test.ts) and [source tests](../../tests/unit/server/account_source.test.ts).

The [Game Room inventory](CHATGPT_BRIDGE.md) and [selected evidence](SCAN_EVIDENCE.md) connections keep their own permissions. Connecting one does not change either of the others.

## Ask a question

- “List my scans from this week. Which ones have measured floor plans?” Start with `list_scans` and follow `nextOffset` until it is null. Use the returned alias to open a scan. Some uploads have no safe display name. Distinguish those by upload time and alias.
- “Which visits show a stove? Where did the scanner see it?” Use `list_scans` with the exact label `stove` to filter all owned visits. The fields `total` and `withFloorPlan` cover all matching pages. Use `inventory` for detected types and `object_locations` for observations. Use an exact label or tag ID, or follow the pages. Several tags can describe one appliance. Missing tags cannot prove that an object is absent.
- “Which part of the kitchen floor did we actually map?” Use `floor_plan` for outlines, coverage warnings and optional wall and opening fragments. A floor patch may end at a counter. Avoid treating its edge as a wall.
- “How far apart were those two detections?” Pass two distinct, unambiguous tags from one walk to `measure`. These are point estimates. They cannot establish a usable gap between objects. Mixed tracking frames suppress raw positions. Look for `reviewedTypes` in the scan list. When reviewed landmarks are available, only those landmarks use the indicated reference walk. See the [tool tests](../../tests/unit/server/account_tools.test.ts) and [review checks](../../server/agent_mcp/account_reviews.ts).

Photos are off by default. If the operator enables the option, the account holder must also opt in at connection time. Only then can ChatGPT request one indexed photo at a time. The bridge resizes it and strips embedded metadata. Visible details in the image remain visible. Disconnect to stop future reads. Content already returned can remain in conversation history. [Photo tests](../../tests/unit/server/account_source.test.ts)

## Run alongside the private Scan server

Install the project's locked dependencies with Node 26. Run the [library listener](../../scripts/scan-library.ts) as the Scan service user with read access to the same data. The example uses separate hostnames for the public OAuth issuer and the private Scan site. Replace both example hosts and the absolute path.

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

1. Keep Scan's normal sign-in, editor and data routes private. Use the same HTTPS site as the Companion sign-in callback. If sessions are stored outside `SCANS_DIR/sessions`, set `SESSIONS_DIR` explicitly.
2. Forward only the private path `/authenticate/scan-library/` to `127.0.0.1:18917`. Preserve Host, query strings, Origin and cookies. For a tailnet server, use a [Tailscale Serve path mount](https://tailscale.com/docs/reference/tailscale-cli/serve) alongside the existing private root.
3. Forward the dedicated public hostname to `127.0.0.1:18916`. Preserve Host, authorization and MCP headers and disable proxy caching. Exclude sensitive request headers, cookies, bodies and query strings from access logs. Never publish the consent port, Scan port, data directory or private review registry.
4. Connect the public `/mcp` URL with OAuth in ChatGPT. Keep access to the private network during sign-in. The [OAuth adapter](../../server/agent_mcp/chatgpt_bridge.ts) advertises only `scan.library` here. It accepts the pinned ChatGPT client and redirect and uses S256 PKCE. See the [MCP authorization specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization).
5. Confirm anonymous `/mcp` requests return 401 and the public `/scans` and consent paths return 404. Test an owned walk and a second account. Sign out of Scan and confirm the old grant cannot read again. [Browser regression](../../tests/mock-scan-library-consent.spec.ts) · [Revocation tests](../../tests/unit/server/library_login.test.ts)

Grants live only in memory. Access tokens last up to 15 minutes. Refresh rotates the token and the entire connection expires within 24 hours of consent. A bridge restart requires a new connection. A temporary identity service outage blocks data until a retry succeeds. The bridge rechecks the session and Scan's visible records during reads. See [login implementation](../../server/agent_mcp/library_login.ts).

Optionally set `SCAN_LIBRARY_REVIEWS` to an absolute path to a private, owner-only JSON file outside the scans directory. The [review parser](../../server/agent_mcp/account_reviews.ts) accepts one reviewed pair. Pin both original metadata and plan files by SHA-256. If a file changes, either scan becomes inaccessible, or a match becomes ambiguous, review coordinates are withheld. Recheck the geometry before issuing new pins. Never commit a real registry.

For landmarks explicitly matched by a reviewer, the optional `matches` array pairs a source tag ID from each walk, for example `[{"A":"tag-a","B":"tag-b"}]`. Each reviewed group can appear once. A shared label alone cannot establish a correspondence. In `object_locations`, read `reviewedLandmarks[].comparison.spatialDistanceM` for the 3D difference between the two estimates. The planar distance excludes height. These differences measure agreement across visits. A counter at the right height may still end before the estimated point. A positive `counterEdgeGapM` indicates a gap in the measured surface. See the [pairing regressions](../../tests/unit/server/account_reviews.test.ts).

Run the focused checks from the repository root.

```sh
node --test tests/unit/server/{account_source,account_tools,account_reviews,library_login,chatgpt_bridge}.test.ts
npx playwright test tests/mock-{scan-library,chatgpt}-consent.spec.ts --project=chromium-mock
```
