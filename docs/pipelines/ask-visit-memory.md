# Revisit a room with Ask Companion

Open a saved Place with editor access. Choose a room or use the Show controls to limit the scans that Ask can use. Leave the whole Place selected to search its saved rooms together. Ask requires a configured Companion Hub. The editor can compare visits without a model.

## Follow an answer back to a scan

| Try asking | What to check |
| --- | --- |
| “Where did I leave my drill?” | A last recorded sighting, its room and date. It may no longer be there. |
| “What was within 2 metres of it?” | Up to three nearest named, measured points in the same scan. This is straight-line distance. A wall may separate them. |
| “Show me the history of the lamp.” | The earliest and latest recorded visits and up to six sources. |
| “Has it moved?” | The separation of the two measured endpoints when the saved alignment allows a comparison. Position error or a matching mistake can also explain a difference. |
| “Where was the lamp on 2026-11-10?” | The latest sighting on that UTC date. Substitute a day with a saved scan. |

Ask can also read back what people wrote about their things in **More details → Description**.

| Try asking | What to check |
| --- | --- |
| “Where are the chairs?” or “What do they look like?” | The saved descriptions, one per labelled object. Text the vision model wrote is left out, because it can quote what it read in a photo. |
| “Which chair has the green scarf?” or “How many chairs are in the kitchen?” | The descriptions that contain those words. An object nobody described is not in the list. |
| “Where is the red chair?”, then “What does it look like?” | The same descriptions again. “It” and “they” keep the words of the question before. Where Ask can't tell which ones were meant, it doesn't list them all as an answer. |

Ask finds words. It does not work out what they are about: a chair “by the wooden cabinet” is listed for “wooden chairs”, so the answer shows each description and says to read it. A description kept from the vision model with a build from before 25 December 2026 carries no mark of it, so it reads as a person's.

These answers come from the server without a model, and the server takes them out of the recent chat before a later question goes to the Hub ([test](../../tests/unit/server/scene_agent_described.test.ts)).

Expand **Saved sightings** in an answer. Each card identifies an observation, capture time in UTC and confidence. A card can include the room, device family and distance when available. For a general Hub answer, these are examples of recorded labels mentioned in the answer. They do not verify advice or unobserved details.

* **Show in 3D** selects the exact recorded object in the editor.
* **Check photos** opens its recorded camera frame when the object contains an explicit frame reference and that frame is available. Otherwise the Photos panel lists possible views using saved camera geometry, or explains that there are none. A projected view does not prove the object appeared in the photo.
* **Check match** calls for manual review. Narrow the selection if several objects share a label. An unverified position cannot support a measured distance.

## Scrub the room in 3D

1. Choose a room, open **Scans → Compare visits** and select the later visit. You need at least two separately dated walks in that room. Autosaves in the same session count once.
2. Move **Browse visits in 3D** or use the arrow buttons. Releasing the slider checks the comparison and isolates the dated walk. The latest date available on the slider follows the later visit selection.
3. Use **Earlier** and **Later** on a comparison row to frame an object at either endpoint. A single sighting can mean the other camera missed it.
4. Choose **Show all visits** or close the section to restore the selected layers. Scrubbing is temporary. It leaves scan visibility choices, Ask scope and saved placements unchanged.

## Permission and evidence boundaries

The memory is the Place's saved objects and observations. Reopening the Place reconstructs the history without a stored conversation. Direct questions about recorded positions and visits use server facts. For other questions, the Hub can use the question, recent chat and an approved scene summary. Source cards, action targets and photo bytes stay out of model requests.

The editor sends an opaque source reference and its scan selection to `POST /worlds/:slug/ask-evidence`. The server rechecks editor access, selection and saved evidence before returning the exact scan and object IDs. An edited source, a changed selection or a lost permission can require reopening the Place and asking again. No endpoint accepts model-provided coordinates. Comparisons across visits require two measured, verified placements in the same area and active calibration frame. For external tools, see [object history and nearby sightings](../operations/SPATIAL_MCP.md#find-what-was-nearby).

## Reproduce with fixtures

Run the server checks from the repo root. The [Ask routes](../../tests/unit/server/scene_agent_routes.test.ts) and [saved Place source](../../tests/unit/server/agent_mcp_place_source.test.ts) tests use temporary Places with synthetic dated detections.

```sh
node --test --test-concurrency=1 tests/unit/server/scene_agent_routes.test.ts tests/unit/server/agent_mcp_place_source.test.ts
```

Run the [sighting cards](../../tests/mock-editor-ask-sightings.spec.ts), [three dated visits](../../tests/mock-editor-visit-memory.spec.ts) and [editor and live Ask](../../tests/mock-scene-companion.spec.ts) checks against local Vite. Browser fixtures supply GLBs, camera frames and API replies. They exercise rendering, interaction and refusal of stale selections independently from the server tests.

```sh
npx playwright test --project=chromium-mock --workers=1 tests/mock-editor-ask-sightings.spec.ts tests/mock-editor-visit-memory.spec.ts tests/mock-scene-companion.spec.ts
```

## Transfer two reviewed visits to Memory

1. In **Compare visits**, compare two dated walks in the same room with a verified shared calibration frame. As the owner choose **Review for Memory**. Select **Include available Earth coordinates** only when you want map positions included. A historical walk needs its own measured observations. Each source must record a capture time with a time zone that matches its saved visit. Export and file dates can help sort the library but cannot establish capture order. If a time is missing or differs, the [transfer check](../../tests/unit/server/visit_transfer.test.ts) stops both records before export.
2. Check the room, dates, matches and location count. Approve the pair. Use **Download private visit file** to keep an offline copy for retry, or **Open Memory** if the operator configured a trusted Memory website. Downloads contain personal spatial data in plain JSON. Keep them private and remove unneeded copies.
3. In the signed-in Memory website, open **Places → Room visits from Scan**. Review the source, then save both. Use the same Memory account in Avatar, Compass and Atlas. Withdrawal is separate from deleting the original in Scan or removing a downloaded copy.

Set `CI_MEMORY_WEB_ORIGIN` on the same-origin Scan server to the exact trusted HTTPS Memory origin without a trailing slash. Builds pinned with `VITE_MEMORY_WEB_ORIGIN` keep that destination (tests/unit/server/visit_transfer.test.ts, tests/mock-editor-visit-memory.spec.ts). Local loopback HTTP also works in development. With no setting, blocked popups or isolated browsing contexts, use the file. No server API key or Portal session is transferred. Memory must implement the version 1 spatial pair contract. Do not substitute a full scan upload for a failed handoff.

`tests/unit/server/visit_transfer.test.ts` verifies owner checks, revision reuse, two measured positions, private fields and refusal without a frame. `tests/mock-editor-visit-memory.spec.ts` checks explicit approval, access revalidation and the location default. The allowlist and 200-object limit per visit are in `server/scene_agent/visit_transfer.ts`. When registration tolerance is unknown, the transfer leaves the local error budget unknown. A visit ID names a capture. Its source revision changes with the reviewed metadata.

## Keep a private room history in Scan

Sign in to the Scan server with the account that captured both visits. Open **Scans → Compare visits** in the Place editor. Pick two dated walks filed in the same room and compare them. Inspect the matches in 3D. Choose **Review private link**, check the dates and room, then choose **Link these visits**. For three walks A, B and C, link A to B and B to C. Open **Private visit history** to see the connected visits. **Compare pair** reopens a specific comparison. To remove just that approval, choose **Unlink → Remove link**. The [editor exercise](../../tests/mock-editor-visit-memory.spec.ts) covers confirmation, reopening and removal.

The [owner-isolation test](../../tests/unit/server/home_history.test.ts) exercises three visits, repeat requests, concurrent writes, a second signed-in account, changed ownership, restricted scan selections and unlinking. The Scan server stores the two scan references and approval digests privately inside the Place. A sharing link alone cannot read or create this history. Linking has no effect on the separate [Memory transfer](../../tests/unit/server/visit_transfer.test.ts) or [full scan upload](../../tests/unit/server/room_replay_routes.test.ts). Copies already sent to Memory remain there.

The [history reader](../../server/home_history.ts) groups selected links by room, shared calibration frame and common visit. Two disconnected pairs remain separate even with identical room names. Each page covers at most twelve links from up to 256 selected scans. Visit counts and recurring matches describe that page. A recurring label counts only when a saved object identity matches. A sighting can be missing because of camera coverage. To check a position difference, inspect the directly linked pair and its registration uncertainty. Do not infer movement from a count.

The [review checks](../../tests/unit/server/room_replay.test.ts) require comparable, explicitly dated sources with measured matches and a current room frame. If the owner, files, filing or evidence change, compare again. An unavailable link can still be removed. A new capture does not automatically become part of an approved timeline.

## Remember one sighting

In the editor, open a room and choose **Scans → Remember one thing**. Choose a saved walk and **Review sightings**. Check the selected item in 3D when labels repeat. Confirm the sighting, then open Memory or download a private JSON file. The file is readable by anyone who has it. Memory asks for a separate review. [Editor exercise](../../tests/mock-editor-activity.spec.ts)

The server needs Scan sign-in and a walk from the signed-in recording account. The walk needs a saved room, a capture time matching its source, and unambiguous sightings. A Place link alone cannot transfer one. Configure the trusted Memory website as described under [transfer two reviewed visits](#transfer-two-reviewed-visits-to-memory), and configure Memory to trust this Scan origin. The receiving route is `/places#activities`. The app checks the exact origin and window again before transfer. [Account and revision tests](../../tests/unit/server/activity_transfer.test.ts) · [Handoff test](../../tests/mock-editor-activity.spec.ts)

The `companion.activity.v1` packet contains a single confirmed sighting, opaque IDs, names, date, revision and simulation status. Unknown origin remains unknown. **Include measured room position and accuracy** is optional, available only for verified placement. Photos, Earth coordinates, conversation, other objects and evidence links stay out of this transfer. The same approval cannot move to a changed scan. An already saved copy has its own lifecycle in Memory. [Projection and stale-source tests](../../tests/unit/server/activity_transfer.test.ts)
