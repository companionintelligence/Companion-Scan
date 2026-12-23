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
