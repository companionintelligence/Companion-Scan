# Ask Companion spatial rehearsal

Run the [browser stories](ASK_SIMULATION.md) and [room replay](META_SIMULATOR_REPLAY.md) separately. The first exercises controls with simulated inputs. The second measures image and geometry errors against recorded Meta views. Neither can confirm in-headset alignment.

## Test a conversation

1. Start a walk and center one placed object. Ask “What am I looking at?” Move between two competing tags. With no clear choice, the answer should ask for a selection or report no match.
2. Select the object, mark it held, ask “What am I holding?” and release it. Losing tracking must clear the reference. The wearer declares what they hold. A tag alone never proves hand contact.
3. Dictate, review the words, send and stop a slow answer. Ask a follow-up. Only finished, in-scope turns should contribute to context. Check the text path when installed speech services are unavailable.
4. Withhold the ceiling, ask for a guide and then reveal the plane. Look for a new measured count. Revisit an uncertain tag with unknown depth. A second uncertain sighting should offer Skip. The guide should mark it resolved only with new, placed evidence.

See the [immersive browser rehearsal](../../tests/mock-webxr-conversation.spec.ts), [focus and history tests](../../tests/unit/node/xr_conversation.test.ts), [scanner contract](../../tests/unit/node/scene_client.test.ts) and [rescan state tests](../../tests/unit/node/rescan_guide.test.ts).

Check the distinction between a suggestion and a claim. In the [hand pose tests](../../tests/unit/node/xr_conversation.test.ts), hold a single tracked pinch close to a placed tag for 400 ms. Accept the suggestion before asking what you hold. Repeat with ambiguous tags, two hands, stale tracking or emulated joints. None should silently assert a grip. Center-of-view uses the camera direction. A headset browser rehearsal cannot establish eye tracking, object contact, native speech quality or physical alignment.

For a [flagged plan edge](../../tests/unit/server/quest_extent.test.ts), open the plan, locate the dashed edge, capture both ends and compare the new outline. Moving the view or asking again cannot verify an estimate. Track the [rescan guide](../../tests/unit/node/rescan_guide.test.ts) and record which additional measurement changed.

## Verify an answer and edit the saved scene

In the saved editor ask “Where is my desk?” Expand Scene evidence, select the matching desk and choose **Check photos**. A recorded photo must match an explicit frame reference in this scan. A detection counter is separate from a keyframe index. Without a retained match, the editor labels possible views as projections of the current tag position. An intervening wall may hide the object. Markers are projected even on a recorded photo. Check the [photo evidence tests](../../tests/unit/node/photo_viewer.test.ts).

The score belongs to the original detection. Rename the desk and check that the score is identified as predating the rename. Resize the desk, ask “measure this” and check that edited bounds cannot supply a verified capture dimension. An ambiguous label requires choosing one record.

Use “inspect desk”, “move this 20 cm up”, “resize this to 120%”, “merge this into shelf” or “delete this”. Check the review sheet before submitting. Try Cancel first. After saving, try “undo move”, “undo resize”, “undo merge” or “restore desk”. The restore shortcut targets the latest matching deletion in this session. The editor Undo stack remains available separately.

Moves use Place axes and require verified placement and metric scale. A merge hides the duplicate and records its surviving target within the same scan. It leaves geometry and the original observations intact. Resolve identities spanning several sightings in Things. The model has no write tool. Only explicit user commands enter the local review path.

See the [real editor with synthetic GLBs](../../tests/mock-companion-edit.spec.ts), [stale offer checks](../../tests/unit/node/companion_spatial.test.ts) and [MCP visit history](../operations/SPATIAL_MCP.md#trace-one-object-across-visits).

## Measure model behavior separately

Run the [opt-in benchmark](../../tests/support/bench-scene-pool.ts) on a Scan host with its existing Hub connection. It sends synthetic tag summaries and short conversations to the configured model. It does not need a scanner or any camera frames. Keep output local and keep credentials out of command arguments.

```sh
node tests/support/bench-scene-pool.ts --live-scene-benchmark --probes-only > probes.jsonl
node tests/support/bench-scene-pool.ts --live-scene-benchmark > model.jsonl
node tests/support/bench-scene-pool.ts --live-scene-benchmark --with-evidence > policy.jsonl
```

Compare the same question and turn across runs. Report the number of answered turns, request errors, median and p95, including the cold first turn. Separate model calls from evidence-only answers. Review the full replies, including unflagged text. Keyword matches alone can mistake a refusal for an unsupported claim. Record actual worker transitions separately from injected proxy failures. A successful single-worker run cannot establish live failover.

The scripted tests in [scene conversations](../../tests/unit/server/scene_agent_conversation.test.ts) exercise the Scan routes without a live model. Their pass rate measures the application contract, not the model’s accuracy.

The [changing evidence cases](../../tests/unit/server/scene_benchmark.test.ts) remove one box and add one book before the second turn. Expect one box and three book sightings. Compare the supplied tags on each turn when using older reports. In a guarded run, count `modelCalled` even if the delivered mode is evidence. Review `replaced` for discarded synthetic replies and score the displayed `answer` separately. The [overclaim checks](../../tests/unit/server/scene_agent_routes.test.ts) recognize specific wording and can miss paraphrases.

To [exercise recovery](../../tests/support/bench-scene-recovery.ts), use a separate process against an authorized pool with spare capacity. The runner discards the first successful reply locally and injects a 502. The optional overlap adds one synthetic request while Scan retries. Each run numbers responding workers locally. Record a worker transition only when the two response headers identify different workers. No worker is stopped. The [gateway tests](../../tests/unit/server/scene_agent_hub.test.ts) check access again before retrying and bound the retry to one per turn.

```sh
node tests/support/bench-scene-recovery.ts --live-recovery-benchmark
node tests/support/bench-scene-recovery.ts --live-recovery-benchmark --overlap
```

For [MCP history](../../tests/unit/server/agent_mcp_spatial.test.ts), choose an object ID from `list_objects` and call `object_history` with a short page size. Its timeline covers all matching authorized scans in the Place within the date filter. Check that paging preserves the totals, changing the scope invalidates the result and unknown device families remain separate. Use `compare_visits` for displacement between aligned scans.
