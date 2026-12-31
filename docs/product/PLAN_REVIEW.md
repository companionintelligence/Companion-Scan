# Correct a plan and check a proposed move

## Correct the drawing

In the Scan editor, choose the scan and open **Floor plan → Check floor plan**. Use a single level, in metres, with a closed room and wall segments. The editor keeps the source file intact. Select **JSON** immediately to save the original plan for What if, or make corrections first.

- Drag a corner to move all room edges that share it. Drag a wall to shift the entire segment perpendicular to its length. The selected wall's **Start** end remains fixed when changing length. A positive shift moves left when looking from Start toward the far end.
- Tap a dimension for an exact length. **Selection** also lists small or overlapping features. Use **Pan**, the zoom buttons and **Fit plan** to reach a detail. Turn **Snap** off for finer placement.
- Choose **Door** or **Window** and tap the host wall. Drag the opening along the wall, type its distance from the start, change its width or switch the host wall. Use **Remove** to delete it from this copy.
- **3D** opens an orbit view of the same geometry. The cutaway uses illustrative heights where evidence is absent. Return to **2D** to drag features. Toggle **Original** to compare, and use **Undo** or **Redo** to step through corrections. Check sparse wall coverage against the scan before trusting a dimension.
- Save a revision or export the corrected copy. JSON uses scan-plan coordinates. SVG, DXF and IFC4 use the server's revision check. Openings with unknown heights are omitted from IFC4. A drawing does not certify building geometry.

## Start with a pair of visits

1. In Memory, select two visits from one room and open the visit workspace. Enable the guide conversation, then open Scan. Check the Memory origin and keep the Memory tab open.
2. Choose **Add floor plans**. Pick a Scan JSON file for record A and another for record B. Check the previews and dates. Scan sends outlines, walls and door segments. It converts the drawing's second axis to visit Z exactly once. File names, photos, windows, scan metadata and file-supplied frame identifiers stay out of this message.
3. Only confirm a shared frame after checking the origin, axis directions and scale against the selected aligned visit. Leave it unchecked for an independent floor plan. You can still draft a layout. An independent plan cannot link observations or project them into Compass.
4. **Save both to Memory** ends this review. Reopen the pair with What if permission. **Replace floor plans** requires room access to check existing placements. Only change the affected record. Resolve dependent layouts or plan anchors deliberately before replacing a plan. An unrelated saved mesh can remain.
5. In **What if**, select the furniture category, then **Start from a reviewed object** when the frame is confirmed. Choose the observation and **Use reviewed position**. Supply measured dimensions and orientation. The new footprint is an estimate until you check them. You can restore the linked position without changing the original visit.

## Check the door

Choose **Door swing** and inspect the endpoints A and B. Select hinge end, which side it opens toward when facing from A to B, and travel in degrees. Measure the clear height. For width use the plan or enter a measurement. Select sliding for a non-hinged panel. The track and pocket need a separate check.

**Confirm doorway** adds the review to this alternative. **Replay** or drag the slider to inspect the first possible contact. If there is a conflict, **Find another position** checks nearby candidates and **Try this position** applies the selected suggestion. Save the design after reviewing it. A measured opening, space to turn, a clear destination and an unobstructed route are separate questions. Account for door thickness, handles and uncertainty on site.

- **Material estimate** accepts verified dimensions and scale. It rounds up to full packs or whole strips, applies waste, and rejects a roll shorter than a drop.
- The Scan MCP tool `will_it_fit` accepts an optional `swing` for a measured mapped doorway. Its hypothetical item is in the map frame, with length along X and width along Z. An unknown result requires more evidence. This is a separate calculation from Memory's private draft.
- **Save design** records a version in Memory. Open the matching visit in the Memory workspace and explicitly enable the What if preview for Compass. Compare **Observed** and **Proposed**. A revised plan or layout invalidates the current private preview. Reopen it to see the latest version.

## Export the right file

| Purpose | Use |
|---|---|
| Edit illustrative furniture | [Furniture GLB](EDITABLE_DESIGN.md) with relative placements and no observation IDs |
| Preserve scanned IDs and point memberships | [Tagged GLB and optional Blender 5 worker](../pipelines/blender-exchange.md) |
| Test motion in another application | In the metric room package choose **Prepare a USD physics scene** and **Replay one inward door in USD**. Check the edge and offset against the shell, confirm the hinge, width, height, travel and body properties. |

The room package cuts the reviewed threshold and leaves the lintel in the collision shell. It records a pivot in metres, a requested angle and a kinematic stop over 120 ticks at 60 Hz. Only the simulation shell changes. The [stepped contact test](../../tests/unit/node/door_replay.test.ts) runs the full command independently with collision proxies for both hinges. It does not measure the actual door.

[Private guide and AR placement](../memory-guides.md) · [15-scene regression](../../scripts/recognition/check-layouts.md)
