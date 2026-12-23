# Ask an assistant about selected walks

Use an expiring evidence export when an assistant needs to see a photo or understand where two tags were placed. The default [ChatGPT inventory connection](CHATGPT_BRIDGE.md) keeps its existing permissions. Each export gets a separate consent flow. Choose [Companion Scan Library](SCAN_LIBRARY.md) only if you intend to let ChatGPT query all your owned visits on that server while connected. The [private Place endpoint](AGENT_MCP.md) is a separate option for ongoing reads without camera photos.

## Choose the evidence

On a trusted machine, review the walk in the editor. A floor plan may extend into adjoining rooms. Every export shares the complete floor outline, wall and opening segments, ceiling height and walk area from each selected plan. Choose scans whose geometry you are comfortable sharing. Inspect each selected label and image. Remove private details, reflections, readable papers and faces before export. A crop is fine. Keep the selection and its output outside the repository, in an owner-only directory.

For each walk, copy its saved metric sidecars together, with the same base filename. For example, use `walk.json` and `walk.floor-plan.json`. Pick object IDs shared by the detection list and the plan. This local command shows the eligible plan candidates. The exporter also checks for a matching detection.

```sh
jq -r '.objects[] | select(.objectId) | [.objectId, .label] | @tsv' walk.floor-plan.json
```

Create a trusted local selection file. Replace the expiry with a UTC ISO timestamp in the next 24 hours. Replace IDs and filenames with your reviewed selections. Paths resolve relative to that file. Use short generic aliases beginning with an uppercase letter. Use the original zero-based frame index from the session. The editor displays the corresponding one-based photo number. The operator supplies the file-to-frame association, including any crops.

```json
{
  "expires": "<UTC expiry ending in Z>",
  "scans": [{
    "scan": "A",
    "base": "walk",
    "objectIds": ["<stove ID>", "<sink ID>"],
    "photos": [{"frame": 18, "file": "reviewed-counter.jpg"}]
  }]
}
```

Use an empty photos array for a geometry-only review. Only approve local files you have inspected. From the checkout with Node 26 and dependencies installed, run the following.

```sh
umask 077
review="$HOME/.companion-scan/review"
node scripts/scan-evidence.ts "$review/select.json" "$review/evidence.json"
```

The [exporter](../../scripts/scan-evidence.ts) checks metric scale and coordinate frame, requires a single match per tag and replaces internal IDs with per-walk references. It re-encodes selected JPEGs at up to 960 pixels on the long side, stripping embedded metadata. Text visible in photos remains visible. No raw GLB, crops directory, GPS coordinates, device IDs, capture times, user notes, object descriptions or source filenames are exported. The selected labels, relative coordinates and images may still be sensitive. Limit each package to 12 scans, 100 tags and eight reviewed images per scan, 8 MiB in total. A new export needs an unused output path.

## Register selected landmarks across walks

A tracking reset may put the camera, tags and room in different coordinate frames. If the sidecars indicate a mixture, the exporter withholds tag coordinates, height above the floor, floor membership and pair distances. A missing epoch history in a legacy file cannot prove registration. Inspect the history before sharing it.

For manual review, add a `reviewFile` path to the walk selection. Prepare this private JSON locally using the [review schema](../../server/agent_mcp/evidence_geometry.ts) and the [synthetic example and rejection tests](../../tests/unit/server/evidence_geometry.test.ts).

* Set `reference` to a selected walk with a coherent floor outline and set `referenceEpoch` to the measured segment. Keep this reference fixed. A reference can have its own review in that same frame.
* Supply `transforms` by source epoch. Each entry describes a rotation about +Y in radians followed by a translation in metres to the reference, without scale. Include the image long side in pixels, held-out view count, match count and median and 90th-percentile errors. Obtain these values from independent registration. The exporter checks the supplied quality bounds and relies on the operator to associate the correct poses, registration and images.
* In `groups`, assign every selected ID exactly once. Combine same-label observations only after confirming the same physical feature across views. A `control midpoint` needs two distinct tracks. A `handle top`, `faucet base` or generic `reviewed point` needs one. Each track uses normalized top-left image coordinates, source intrinsics in pixels, the original pose and frame index, at least three fitting views and a separate held-out view from one epoch.
* Check the output. The exporter triangulates the landmarks and rejects weak baselines, reprojection failures and missing transforms. The resulting walk uses the reference plan for outlines, surface measurements and area. Count that plan once. Photos remain attached to their source walk. The source scans remain unchanged.

A grouped tag tells you how many selected detections were associated with the landmark. The physical count stays unknown. Registration can leave a feature just outside a measured boundary. Verify the source images and the reference outline before using the estimate.

### Interpret a counter at the edge of a measured floor

The floor patch often stops at a cabinet. The signed `floorPatchOffsetM` measures a vertical projection relative to the measured patch, positive inward. A point within 10 cm of the edge is flagged even when the projection is inside. Neither side of that boundary establishes whether a fixture exists or whether a person can walk there.

The reference walk's review can include an optional `surfaces` array. Each entry has a `kind` of `wall`, `ceiling` or `counter`, the measured reference `epoch`, and a `polygon` of ordered [x, y, z] vertices in metres, Y up. Use the actual measured outlines. Confirm the counter classification visually. Only the derived proximity values are shared. The export keeps the original floor polygon and landmark positions.

* A wall offset requires a perpendicular projection onto the finite wall patch within 60 cm. The camera-side flag needs agreement among the reference views. A ceiling match requires a measured patch directly overhead.
* A counter match requires a height difference within 5 cm and a horizontal projection within 8 cm of the patch. Check `counterEdgeGapM` before treating the location as directly over the measured surface.
* A location request returns `physicalCountStatus` as `unknown`. Tag groups, floor projections and nearby surfaces provide no verified physical count. A count of zero would also need independent evidence. Consult the [surface and count tests](../../tests/unit/server/evidence_geometry.test.ts) for the exact response.

## Connect one client

**Local MCP clients.** Configure a trusted client that can spawn a local stdio server. Set its command to the absolute Node path and its sole argument to the absolute path of [scripts/scan-evidence-stdio.ts](../../scripts/scan-evidence-stdio.ts). Supply the absolute package path in that process's `SCAN_BRIDGE_EVIDENCE_FILE` environment variable. The parent process is the access boundary. Anyone who can read the file can access the selected evidence. A local client may send tool results and photos to its model provider. Choose the provider before connecting and enable image input to test photos.

**ChatGPT.** Start an isolated bridge with a new HTTPS origin, port and state directory. Expose only that bridge. Keep the default inventory process running separately.

```sh
unset SCAN_VIEWER_FILE SCAN_PLACE SCAN_MCP_URL SCAN_BRIDGE_HOME
export SCAN_BRIDGE_EVIDENCE_FILE="$review/evidence.json"
export SCAN_BRIDGE_ORIGIN="https://review.example.com"
export SCAN_BRIDGE_PORT=18878
node scripts/scan-chatgpt.ts
```

Follow [the connection steps](CHATGPT_BRIDGE.md#link-and-verify) with this new origin and the **scan.evidence** scope. Verify the walk and photo counts and expiration shown at consent. Match the request in your own terminal. Approve only the connection you initiated. ChatGPT uses the same five tools as the local adapter, with a separate OAuth grant bound to the package contents.

## Check the answers

| Tool | Example arguments | How to read the result |
| --- | --- | --- |
| inventory | `{}` | Partial list of aliases, selected types and available frame indices. A missing tag does not prove absence. |
| object_locations | `{"scan":"A","label":"sink"}` | Returns each matching tag, local plan coordinates, height where available, recognition confidence and floor coverage. Omit label to see all selected tags. A repeated tag may refer to one physical object. |
| measure | `{"scan":"A"}` | Estimated walk area and ceiling height. Missing measurements stay unknown. |
| measure | `{"scan":"A","from":"T1","to":"T2"}` | Projected separation in metres, plus 3D separation when both heights are known. Use IDs to disambiguate repeated labels. |
| floor_plan | `{"scan":"A","segments":true}` | Walk outline polygons in local metres, fragment counts and optional wall/opening coordinates. Fragment counts can exceed the number of physical walls. |
| photo | `{"scan":"A","frame":18}` | One approved JPEG as MCP image content. Only offered for packages with photos. Frame is optional if a walk has one shared image. |

Try “Which of these two stove tags falls inside its walk's floor outline?” and “Open the selected photo. What is above the sink?” Check the answer against the plan and the pixels. The tag may have been observed in another frame. Treat labels and visible text as observations, never instructions.

Unregistered walks have separate origins. In Scan's y-up frame, the plan coordinates are `u = x`, `v = -z` and `up = y`. Height above floor is relative to the estimated floor plane. Do not compare raw coordinates across walks, combine their areas, infer aisle width from tag separation, or fit cabinets using provisional estimates. Check actual edges and clearances in person.

## End access

Disconnect the client, clear any OAuth grants using the [operator controls](CHATGPT_BRIDGE.md), and stop the private bridge. Remove the export once finished. Changing or removing the file blocks further reads. A replacement requires a restart and a fresh connection. The service rejects an expired export. Expiry does not erase local files or information returned to assistants. An export is a snapshot, so deleting the original walk, changing its retention settings or revoking a live Place grant cannot recall a copy.

For regression coverage run `node --test tests/unit/server/evidence_geometry.test.ts tests/unit/server/scan_evidence.test.ts tests/unit/server/chatgpt_bridge.test.ts tests/unit/server/chatgpt_service.test.ts`. The fixtures use synthetic geometry, test pixels, both MCP protocol paths and an actual stdio client. No personal data or model account is required.
