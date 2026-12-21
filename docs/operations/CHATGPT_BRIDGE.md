# Connect ChatGPT to a Scan inventory

Use this private, single-owner bridge to ask about the **kinds of objects** in one saved Place. For example, ask “What did Scan spot in the Game Room?” and then “Which of those could I sit on for game night?” An answer about seating is a suggestion. A label cannot establish an object's condition or whether it is available now.

The bridge serves one read-only tool, **inventory**, with no arguments. Each call requests a fresh inventory from the configured [Scan MCP server](AGENT_MCP.md). The reply contains a sorted list of distinct, approved generic labels and a partial flag. Custom names, unsupported labels and private text stay out of the result. If a label is filtered out or Scan has more inventory pages, partial is true. A missing label does not establish that an object is absent. The vocabulary lives in [chatgpt_bridge.ts](../../server/agent_mcp/chatgpt_bridge.ts). See [data-boundary tests](../../tests/unit/server/chatgpt_bridge.test.ts).

## Before connecting

1. Use a Place you are comfortable sharing with ChatGPT. In Scan, enable the read-only agent endpoint and open **Share → Ask an AI** or **/agents.html**. Select one Place and the **ChatGPT** tab. Create a one-day facts key for this connection. Use a fresh key even if you have connected another assistant before. [Web tests](../../tests/mock-agents-page-app-server.spec.ts) and [mobile tests](../../tests/mock-footprint-share.spec.ts) cover the setup.
2. Use a trusted machine that can reach Scan's **/api/mcp**. The bridge can reach a private Scan installation over Tailscale. Use HTTPS or same-machine loopback. On that machine, install the repository dependencies with the project version of Node 26.
3. Provide a dedicated HTTPS origin for the bridge. Forward requests for that origin to **127.0.0.1:18876** on the bridge host, preserve the original Host, and pass through the Authorization, Origin, Cookie and Set-Cookie headers. The host must serve the root discovery, consent, token, revocation and MCP routes. Disable caching, request-body logging and query-string logging on the proxy. Apply normal rate limits there. Keep the main Scan listener private. A temporary HTTPS address is appropriate only for a short test with synthetic data. Use a stable host for a lasting installation.
4. Copy the key into a private, owner-only file outside the repository on the bridge host. The file should hold exactly the key plus an optional newline. Use a file editor or secret manager. Keep credentials out of links, command history, screenshots, prompts and version control. On macOS or Linux set permissions before writing the key.

```sh
umask 077
mkdir -p "$HOME/.companion-scan"
touch "$HOME/.companion-scan/chatgpt.viewer"
chmod 600 "$HOME/.companion-scan/chatgpt.viewer"
```

## Start the bridge

Save the key in that file. Copy the **configuration** from Scan and replace the example origin with your dedicated HTTPS origin, with no path or trailing slash. Run the following from the repository root, using the endpoint and Place slug from your configuration.

```sh
export SCAN_MCP_URL="https://scan.example.com/api/mcp"
export SCAN_PLACE="project-game-room"
export SCAN_VIEWER_FILE="$HOME/.companion-scan/chatgpt.viewer"
export SCAN_BRIDGE_ORIGIN="https://bridge.example.com"
node scripts/scan-chatgpt.ts
```

The [command](../../scripts/scan-chatgpt.ts) checks the grant and Place before listening. Change SCAN_BRIDGE_PORT if another process uses 18876 and update the proxy to match. Leave the interactive terminal open for owner approval. On Windows, limit the file ACL to the bridge account.

## Link and verify

1. In [ChatGPT Plugins](https://chatgpt.com/plugins), choose **Add → Add custom MCP server**. Enter a descriptive name, the HTTPS bridge URL ending in **/mcp**, and **OAuth**. Check the [current custom-server instructions](https://developers.openai.com/api/docs/guides/custom-mcp-server) if the interface differs.
2. Confirm that the selected client registration uses the ChatGPT client metadata document and the **scan.inventory** scope. Review the access notice before creating your private plugin. The [OAuth integration](https://developers.openai.com/plugins/build/auth) uses the published ChatGPT client identity and redirect URI, an issuer check, and S256 PKCE.
3. Choose **Connect**. Compare the 12-character request identifier in the browser with the one shown in your bridge terminal. Only for a connection you initiated, type **approve** followed by a space and that identifier in the terminal. Continue in the same browser within three minutes. Cancel if anything differs.
4. Select **Try in chat**. Ask the two questions above. Check for an inventory read in the bridge terminal, then compare the reply against the Place in Scan. A successful connection alone does not prove tool use. A follow-up may reuse prior context.

The [Chromium consent regression](../../tests/mock-chatgpt-consent.spec.ts) checks the real browser form and its same-origin submission without sending an OAuth code to ChatGPT. The [server suite](../../tests/unit/server/chatgpt_bridge.test.ts) covers scopes, denial, timeouts, one-use codes, revocation and the restricted tool response.

## Stop access

- Type **clear** in the bridge terminal to clear all outstanding requests, codes and sessions. Stop the process to close the listener. Authorization is held in memory, so restarting requires reconnecting.
- Revoke the matching key in Scan to stop the upstream reads. To reconnect after expiry, issue a fresh key, replace the private file, restart and authorize again. Rotating OAuth tokens cannot extend the Scan grant.
- Disconnect the plugin in ChatGPT before retiring an endpoint. A dedicated installation should use one stable origin per owner and Place. This version has no multi-user identity mapping, shared service database or production failover.

## Troubleshooting

| Observation | Check |
| --- | --- |
| No metadata or HTTP 421 | Confirm the public origin, Host forwarding, and the root discovery routes. |
| HTTP 401 before sign-in | This is the discovery challenge. Confirm the client finds the OAuth settings. |
| Consent returns 403 | Check the browser cookie, same-origin POST, matching approval ID and expiry. A global no-referrer override can cause the browser to submit a null Origin. |
| Tool says inventory unavailable | Check grant expiry or revocation, server reachability, Place slug and the upstream MCP setting. |
| Partial result | Inspect the complete inventory in Scan. An unsupported label or additional page was omitted. |
