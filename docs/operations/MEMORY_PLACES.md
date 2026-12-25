# Publish reviewed Places to Companion Memory

**Spatial authoring → Publish to Memory** is an explicit owner action. Connect Scan through the Hub's existing Memory integration. The adapter uses the configured `CI_SERVER_URL` API base including `/api`, and `CI_SERVER_TOKEN` with capture write capability. Memory needs the scanned Places migration and the matching API and web build. Companion Memory 2026.12.22, the version the store installs, has none of the routes below yet (`/api/spaces/publish`, `/api/spaces/mcp`, `/api/spaces/compass`). When Memory answers 404 for the publish route, Publish to Memory says the connected Memory can't take Places yet and to update it (`tests/unit/server/space_publish.test.ts`). With sign-in on, anyone else who presses it is told "Only the Place's owner can publish it to Memory." (`tests/unit/server/space_publish.test.ts`).

- Each request locks the Place, reads the current visible graph and compares the supplied graph version and revision. It records the private publication ID before contacting Memory so that a lost response can be retried. No data is queued on a network failure.
- Memory owns the published revision, queries, sharing and revocation. The Scan world keeps the original captures and local edits. A publish does not send a copy of a GLB, photos, credentials or operator notes. It includes the latest reviewed set, evidence IDs, available metric and Earth coordinates and retained Quest detections as separate unpositioned sightings.
- Open **Scanned Places** on the same Memory. In a signed-in shell, the link uses CI-Portal's existing addressed app directory for the selected appliance. A bare browser uses the Memory site and normal authenticated session.
- People grant access to another Memory user on that server. Agents use individual keys over Streamable HTTP at `/api/spaces/mcp`. Compass uses a dedicated spatial key at `/api/spaces/compass`. Legacy Scan viewer links and the optional Scan MCP endpoint have their own access controls. Turn off any older exposure you no longer intend to keep.
- Publishing updates what current recipients can see. For removal, revoke individual grants or delete the publication in Memory. A local edit or a deletion in Scan alone does not remove historical published copies.

The release command `npm run test:simulation` starts an isolated loopback receiver for the publication contract. It checks viewer rejection, stale-write rejection, repeat publication, object identity, coordinates and field exclusions on every simulated Place. The Memory repository's `scripts/scanned-places/check.sh` also runs the PostgreSQL and MCP tests. To exercise both repositories together, set `SCAN_SOURCE` to the absolute Scan checkout and `SCAN_FIXTURES` to the folder produced by `node scripts/test-simulation.mjs --server --out <folder>` before running the Memory script.

## Linked accounts and object selection

People on different appliances can use a signed Memory invitation. After the link is active, the publisher chooses **Linked Memory** and grants access to that account in Memory. The recipient chooses **View linked Memories**. Both servers must support signed Place requests and have Ask enabled. No capture or agent key is exchanged. An owner can compare the current review to an earlier revision and choose **Show in Compass** for a mapped object. The separate Compass connection checks access to the current revision.

## Constrained recognition workers

With Ollama, set `OLLAMA_DETECTION_PROFILE=compact` on the Scan service to reduce the longest input edge to at most 640 pixels and limit detection output to 256 tokens. The original camera files are unchanged. Small objects and dense scenes may lose detail. Check recall separately before adopting this profile for a deployment. Leave the variable unset for the standard profile.

After restart check for `detectionProfile` in `/health`, then run a recognition test in Settings with the real worker. Check the response and latency. Under concurrent load the compact engine returns 503 with a retry delay. Preserve the capture and retry after that delay. A ready health response alone cannot show whether the model has enough compute time.

When verifying video, require indexed keyframes after restart. Check the reconstruction job outcome, manifest and output geometry separately. A completed job with a skipped outcome has no usable solve. For LingBot verify the selected Python environment, package, checkpoint and device capacity. A COLMAP run can be checked independently against the saved session.
