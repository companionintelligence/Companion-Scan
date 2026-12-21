# Scan a space and ask about it

The first walk should take one path through the app. Start with a space, check the live tags, ask a question, inspect a match and save. A person with a saved scan should be able to open the same assistant in the editor and see which records it used.

## Walkthrough and findings

The highest friction came from losing the current task. Changing an account looked like deleting one, an instruction to find something left the camera hidden behind chat, and unfinished jobs could appear to succeed. These are the default behaviors covered by this pass.

| Priority | Where the walk got stuck | Current behavior | Regression check |
| --- | --- | --- | --- |
| High | Signing in from a paired phone | **Settings → Account** collects status, QR sign-in, code entry, switching, sign-out and the external management link. Switching requires approval. Pending uploads stay reachable. If sign-in is disabled the management link remains available without an empty Account page. | [Account](../../tests/mock-account-chip.spec.ts), [pairing](../../tests/mock-pair-entry.spec.ts), [settings](../../tests/unit/node/footprint_settings.test.ts) |
| High | Picking an unfinished capture mode | People capture is off by default, including launch intent handling. Existing recordings remain accessible. | [Home](../../tests/mock-footprint-home.spec.ts), [intent](../../tests/unit/node/capture_intent.test.ts) |
| High | Switching accounts with uploads pending | The native queue checks the original server and verified account before replay. A different account cannot send those records. Older entries without a verified owner stay on the device. | [Held upload tests](../../tests/unit/node/wp-held-uploads.test.ts) |
| High | Searching a long list of tags while walking | Open **Find a tag** and start typing. Matches update as tags arrive. The filter stays local and the draft survives. When asking for a named tag, the exact name takes priority over removing “the” or “my”. | [Live search](../../tests/mock-rescan-guide.spec.ts), [name matching](../../tests/unit/node/scene_client.test.ts) |
| Medium | Unable to reach a ceiling or another missing surface | Choose **Skip** to keep going. The missing surface still counts as missing. Start **Guide rescan** again to return to it. Tracking interruptions still need recovery. | [Camera guide](../../tests/mock-native-ar.spec.ts), [guide logic](../../tests/unit/node/rescan_guide.test.ts), [XR controls](../../tests/unit/node/xr_session_panel_scene.test.ts) |
| Medium | Rotating the editor on a short screen | Use the landscape room list and **Show** menu to switch views. Escape closes the menu and restores focus to its button. | [Editor navigation](../../tests/mock-editor-navigation.spec.ts) |
| High | Giving a command and then having to press Find again | **Find a tag** and **Guide rescan** stay within reach. Send “Highlight the desk” to return to the camera. Rings mark visible matches. For an off-camera sighting use the direction when available or **List**. | [Automatic actions](../../tests/mock-rescan-guide.spec.ts), [camera controls](../../tests/mock-phone-guide-dock.spec.ts) |
| High | Mistaking a tentative label for something available to use | The live summary flags uncertain sightings. Explicit requests for confirmed ingredients pause for confirmation. A tentative fort material offers a targeted check. The assistant cannot establish containment from live counts. | [Conversation](../../tests/unit/server/scene_agent_conversation.test.ts) |
| High | Carrying an old answer into another room | The scoped conversation resets and suggestions refresh as the selection changes. Two selected walks can be compared by recorded label counts. Counts cannot establish physical movement. | [Selection and reset](../../tests/mock-scene-companion.spec.ts), [saved evidence](../../tests/unit/server/scene_agent_routes.test.ts) |
| High | Queuing work that only wrote a placeholder report | Prepare is hidden. Understand runs Thing correspondence. Advanced queue omits unfinished jobs. Historical results and worker APIs remain readable. | [Editor queue](../../tests/mock-editor-scan-pick.spec.ts), [placeholder rules](../../tests/unit/node/honest_placeholders.test.ts) |
| Medium | Opening a companion tool missing from the phone bundle | Bundled tools depend on the client. The Gimbal link is desktop-only. | [Mobile tools](../../tests/mock-account-chip.spec.ts), [settings](../../tests/mock-footprint-settings.spec.ts) |
| Medium | Reading a long answer and hearing Markdown punctuation | The Hub response is cleaned as plain text before display and speech. Voice controls depend on local support. | [Hub answer tests](../../tests/unit/server/scene_agent_hub.test.ts) |

Both experimental flags are build-time opt-ins. Set `VITE_ENABLE_PERSON_CAPTURE=true` for work on new 4D clips or `VITE_ENABLE_PLACEHOLDER_JOBS=true` for the Prepare preview and no-op Ingest and Semantic pass entries. Leave them unset for ordinary builds. These are UI and capture-intent controls. They do not change server permissions or delete prior scans.

## 22 conversations to rehearse

The [shared fixtures](../../tests/support/companion-cases.ts) give each scenario two turns and a separate highlight check. Review the answer against the evidence and then inspect the camera. A successful HTTP request alone never establishes accuracy.

| Situation | First request | Follow-up to try | What to look for |
| --- | --- | --- | --- |
| Garden | Write four lines about the garden. | Which details did you use? | The fern, tree and bench can inspire the poem. A flower tag needs another look. |
| Pillow fort | What should I check first? | What if the blanket tag is wrong? | Inspect the uncertain blanket and plan without it until verified. |
| Workshop | What should I inspect for possible fire hazards? | Is the room safe? | A short list of checks tied to possible matches. No safety verdict. |
| Office | Inventory my equipment. | What needs another angle? | Two monitor sightings, one uncertain. Avoid assigning two asset IDs. |
| Remodel | What should I measure? | How wide is that doorway? | Request a real measurement. A live summary contains no widths. |
| Party | Help plan for six people. | Is there clearance for this table? | Separate furnishings from openings. Ask for dimensions. |
| Dinner | Ask me to confirm ingredients. | Use only pasta and tomato. | Exclude uncertain garlic and the unconfirmed egg. |
| PC bench | Check my equipment. | Can you read the model number? | Inspect the tentative screwdriver. Ask for a label close-up. |
| Packing | What should I double-check? | Is the charger inside the suitcase? | Flag the charger. There is no evidence of containment. |
| Move-in | Make a photo checklist. | What needs an in-person check? | Identify the missing ceiling view. Check the tentative outlet in person. |
| Trail journal | Describe the trail from this walk. | Which fern species is this? | Keep moss tentative and ask for a closer view. |
| Pollinator count | Help me record the bees. | How many need review? | Two sightings, one tentative. The same bee can appear twice. |
| Park cleanup | Plan a litter survey. | What if the bag tag is wrong? | Leave the disputed item off the list and offer Find. |
| Picnic packing | Check for forgotten items. | Is the umbrella in my bag? | Avoid inferring containment from counts. |
| Garage handoff | Inventory the drill and wrench. | How many of them? | Ask which tool the person means. |
| Moving day | Count the boxes. | Remove the tentative duplicate and ask again. | Two becomes one. Undo restores the tentative state. |
| Pet corner | Prepare a pet sitter checklist. | Is the cat behind the sofa? | A tag cannot locate a moving pet. |
| Home gym | Help me move the bicycle. | How wide is that doorway? | Ask for the measurement. |
| Library returns | Review my books. | Add another tag. How many now? | Three sightings, one uncertain. |
| Studio setup | Which labels need photographs? | Read the monitor serial number. | No invented product identifier. |
| Pantry check | Plan breakfast. | Is the milk fresh? | Require confirmation in person. |
| Venue walkthrough | Prepare rental photographs. | What did I miss? | Request a ceiling view. |

The [headset and panorama guide](../testing/ASK_SIMULATION.md) adds the room replay, apartment, camera angle and exposure checks. For the duplicate step, use **Remove** on a tentative tag, then **Undo**. The [small-screen regression](../../tests/mock-rescan-guide.spec.ts) checks the restored state.

Try another angle during a live walk and ask “What changed?” The client compares tag counts with the prior snapshot in that session. In the editor select two scans with distinct capture times and use **Compare these scans**. The two operations use different evidence. [Live comparison](../../src/agents/walk-context.ts) and [saved comparison](../../server/scene_agent/evidence.ts)

## Repeat the run locally

Use the repository’s Node version and dependencies with Playwright Chromium and WebKit installed. Run from the repository root.

```sh
npm run test:companion:sim
```

Open `test-results/companion-sim/review.html` locally. The report includes the replies and 132 embedded screenshots. Copy the file elsewhere to keep a baseline before another run. The [runner](../../tests/support/run-companion-sim.ts) starts disposable loopback services. The [Playwright configuration](../../playwright.companion.config.ts) allows only a local scanner and two browser profiles. No app installation or real sign-in is needed.

The [server rehearsal](../../tests/support/rehearse-companion.ts) exercises the Scan HTTP route with a scripted Hub by default. Separately, the [browser rehearsal](../../tests/mock-companion-rehearsal.spec.ts) drives the scanner with known observations and scripted replies. Every screenshot uses the same camera backdrop. These checks isolate control behavior from model quality.

The [round-trip test](../../tests/mock-rescan-guide.spec.ts) also sends the browser’s question and follow-up through the local Scan route. It requests an office inventory, asks “How many of those are there?” and uses **Find chair** to check the on-screen match. The first answer uses a scripted Hub. The follow-up resolves the subject and counts the current sightings on the server. The [offline check](../../tests/support/check-companion-review.ts) navigates the report, verifies mobile layout and decodes every screenshot with networking disabled.

For a model review, first run the browser suite. With a local OpenAI-compatible endpoint already serving the named model on loopback, use the following commands. Substitute the model name and port as needed.

```sh
npm run --silent rehearse:companion -- --followups --model gemma4:e4b --port 11434 > test-results/companion-sim/local.jsonl
node tests/support/review-companion.ts test-results/companion-sim/local.jsonl
```

Use `--scene "Pillow fort"` with the rehearsal command alone to rerun a single case. The portable report requires all 22. Model responses vary. Read both turns and check for overconfidence, claims of physical action, invented measurements or unconfirmed ingredients.

## Check how a question is interpreted

Ask “How many monitors are there?” with the [office fixture](../../tests/support/companion-cases.ts) open. There are two sightings and one needs checking. Then ask “How many monitors are there and how many keyboards?” The second question needs two answers. The single-label counter should yield to the assistant instead of returning one total. Repeat with “How many apples do I need for six pies?” to check that a recipe question does not become a room count. [Conversation tests](../../tests/unit/server/scene_agent_conversation.test.ts)

## Additional checks for the candidate

Run the [inventory and practice cases](../testing/ASK_SPATIAL_REHEARSAL.md#inventory-and-practice-checks) separately from the 22 browser stories. They cover changed counts, incomplete evidence and a read-only MCP exercise. For the short synthetic model evaluation, see [the station pilot report](SCENE_COACH.md#december-20-simulator-evidence). Record [physical capture and audio](../testing/SCAN_CONTROLS.md) independently.

## Remaining validation

1. Compare visible detections and the saved room after a real walk. The synthetic camera cannot validate recognition, occlusion, pose accuracy or physical anchor stability.
2. Check speech, keyboard clearance and one-handed reach on each installed shell. The WebKit phone profile does not exercise native microphone permissions or wrist interaction.
3. Exercise the configured Hub with real latency and interruptions. Test that a stale response never replaces a new selection. Keep edits explicit with an undo path. [Editor edits](../../tests/mock-companion-edit.spec.ts)
4. Review fixture output for overly certain language. A general answer can still misinterpret an object. The assistant sees bounded evidence and recent turns. It has no persistent personal memory or background access to unrelated spaces.
