# From a captured room to a guided tour

A customer with a saved room should be able to answer “Can my team see the three things I mean?” without sharing the whole capture archive. Start with a short, reviewable camera path. Use the same recorded room for the walkthrough and the stills. Keep the measurements in the evidence view.

This comparison uses the vendor’s [Captures Studio 2.0 announcement](https://www.captures.studio/blogs/captures-studio-2-0) and [MCP connection guide](https://www.captures.studio/mcp). The Captures column describes advertised workflows. We did not benchmark its reconstruction time, accuracy or pricing. The Companion column distinguishes existing source from this branch’s tour prototype. None of the prototype features are in build 35.

## Workflow comparison

| User task | Captures Studio | Companion Scan evidence and limits |
| --- | --- | --- |
| Start from files | Standard and 360° video, vendor camera formats and archives of photos | [Video](../../tests/api-video-ingest.spec.ts) and [photo](../../tests/api-photo-ingest.spec.ts) ingest feed sessions. No verified end-to-end INSV, OSV or HEIC archive equivalent. Avoid promising every camera codec. |
| Turn a walk into a scene | Hosted reconstruction with credit estimates | [Solve](../../tests/mock-splat-solve.spec.ts), [train](../../tests/mock-splat-train.spec.ts) and [review](../../tests/mock-splat-toolbox.spec.ts) are separate jobs. Local and pooled workers need capability checks. A time and compute estimate before a job starts is a gap. |
| Give an agent access | Account MCP for projects and uploads. A separate local bridge lets a desktop agent control an open editor. ChatGPT has the account connection only. | [Choose an access boundary](../operations/AGENT_MCP.md). A [spatial Place key](../../tests/unit/server/agent_mcp_server.test.ts) can draft a single-walk tour on this branch. A person previews a pasted plan. There is no background browser-control bridge. |
| Check a remodel | Explore the space and test object fit | [Spatial tools](../../tests/unit/server/agent_mcp_spatial.test.ts) include measurements, free space and fit. Check scale, source and uncertainty before trusting a dimension. A rendered orbit cannot validate a clearance. |
| Explain a point of interest | Hotspots and a guided camera path | [Tour prototype](../../tests/mock-explore-room-model.spec.ts) orbits a GLB and aims at existing anchors. Stops are selectable in the editor. Video labels are pixels. There is no clickable hotspot in an MP4. |
| Direct a shot | Live agent edits, lights and camera moves | [Editor tour](../../src/explore/tour.ts) supports pause, scrub, duration, stop order and stop undo. Warm and Cool tint the entire image. Neither simulates light transport, changes geometry or modifies the saved scan. [Conversational object edits](../../tests/mock-companion-edit.spec.ts) have their own confirmation flow. |
| Deliver the result | Render an image or video and approve publication | The prototype saves a 720p PNG and browser-supported MP4 or WebM locally. [Camera path tests](../../tests/unit/node/explore_tour.test.ts) and [browser coverage](../../tests/mock-explore-room-model.spec.ts) cover local preview. Direct splat playback, hosted rendering and interactive public tours still need work. |
| Return later | Continue editing a project | [Visit review](../../tests/mock-editor-visit-memory.spec.ts) and [guided rescanning](../../tests/mock-rescan-guide.spec.ts) use saved evidence. Tour edits currently last until the dialog closes. |

## Try it on this branch

1. In Explore, open **3D room** or **Point cloud**. Exit Walk and close Object motion. Use a cutaway if the roof obscures the room.
2. Choose **Tour**. Play the orbit first. Use **Add stop** for each point of interest. Select a stop to inspect its framing. Choose **Earlier**, **Remove** or **Undo** to change the sequence. When no object has a usable position, use the wide orbit.
3. For a saved walk, an assistant with that Place’s spatial grant can call **scene_brief**. First pick the Place and scan with **list_places** and **describe_place**. For example, ask “Draft a 21-second handoff for this walk, starting at the lamp and ending at the work table. Tell me which requested stops you can’t verify.”
4. Pass the exact observed categories and identifiers. The [MCP tests](../../tests/unit/server/agent_mcp_server.test.ts) cover inventory and plan-only walks. A mapped wall, door or window can be a stop even before recognition finishes. Openings need a height. Omit the categories for task order, followed by remaining room boundaries. Copy only the returned **tour** object into **Use a Companion plan** and choose **Preview plan**. Here is a fixture request for the MCP tool.

```json
{"place":"home","scan":"kitchen","task":"inventory","tour":{"kinds":["lamp","chair","table"],"seconds":21}}
```

The corresponding editor input is the following object.

```json
{"version":1,"place":"home","scan":"kitchen","kinds":["lamp","chair","table"],"seconds":21}
```

5. Check the chosen instances. Category matching uses the first positioned match. If multiple chairs are present, remove the proposed chair and select the intended one manually. A photo clue alone cannot supply a camera target.
6. Leave **Show labels** off for a clean frame, or inspect each name before sharing. **Save frame** captures the current preview. **Save video** needs a supported recorder and a visible tab. Closing the dialog cancels an unfinished recording. In the phone apps both buttons open the share sheet, which takes at most 32 MiB, so a tour of about a minute is recorded at a lower bit rate there. Inspect rooms, reflections and labels in the output before distributing it.

The [server tests](../../tests/unit/server/agent_mcp_place_source.test.ts) cover revocation and scope. The [editor resolver](../../src/explore/tour-plan.ts) checks the Place, walk, one to six distinct categories, local anchors and 8–60 second duration. A pasted plan conveys no access to a server. The editor takes no filenames, code, URLs, captions or coordinates from it. The user still controls the saved file after export.

## Use-case exercises

| Person and prompt | What to show | What would fail the exercise |
| --- | --- | --- |
| Hotel host, “Show the desk, window and bed.” | Open wide, inspect each item, save a clean still and a short clip | Camera outside the room with walls blocking the view, or private text visible in the image |
| Shop owner, “Walk the team through the new display.” | Shelf and counter stops with inventory evidence in a separate review | Counting a second angle as another item or inventing stock levels |
| Exhibit curator, “Explain what visitors see at the entrance.” | Select doorway and artwork, inspect the selected instance, export with optional labels | Misidentifying one of several works or exposing a visitor’s face |
| Contractor, “Will the new cabinet fit by that door?” | Inspect scale and source, compare against measured openings, request another view when needed | Treating a monocular estimate or an unobserved edge as a measured clearance |
| Event planner, “Show the layout at dusk.” | Compare a warm preview with the original at the same frame | Calling a tint an illumination study or certifying the exit route |
| Workshop lead, “Show the new hire where to look.” | Use an observed bench and storage area, then ask for a practice handoff | Treating a scan or a practice response as safety certification |

## Next acceptance gates

1. **Release.** Repeat on a signed browser shell with storage restrictions, large rooms, missing anchors, repeated objects and cancellation under load. Gate output on decodable, nonblank frames. Check that no tour or photo is sent to a remote service by exporting.
2. **Interactive tours.** Use durable object IDs and revision checks. Restore drafts with a room fingerprint. Add stop dwell time, text, visibility and safe keyboard navigation. Reject a moved or deleted anchor until the editor resolves it.
3. **Agent handoff.** Offer one proposal at a time to the active tab, with a short-lived grant, visible change list, preview and undo. Expire the proposal on account change, move to a different walk or revoked grant. Require separate approval for rendering jobs and any publication.
4. **Production media.** Run one path over measured geometry and a registered splat. Compare silhouettes, anchor drift, floor alignment, occlusion and export time on the same frames. Add real light controls only where material and scene data support them.
5. **Distribution.** Add explicit access scope, redaction review, expiry and revocation for hosted tours. Test that the viewer can retrieve only approved derivatives. Keep pose archives and private source images outside that share.
