# Ask Companion about a space

[Find a tag during a walk](../images/screens/current/README.md) · [Review a proposed layout with Oscar, June or Iris](../images/screens/editor/README.md) · [Check browser connections](../images/screens/browser/README.md)

Tap the green orb beside **More** during a walk. In the editor it is the first button of the left rail, **Ask**, and opens as a page of the left panel. On a phone the editor has it in the top bar. A suggestion fills an editable draft. **Send** starts a turn. **Stop** brings the question back. Expand **Scene evidence** to compare an answer with the observations behind it. Use **Find** to inspect matches in the current walk or to search the editor’s Place. [Walk and editor tests](../../tests/mock-scene-companion.spec.ts)

Check the name under **Ask Companion** before asking. Open a room to narrow the question. In the desktop editor, returning to the Place can leave a scan filter active. Choose **Show → Scans → All scans** after leaving the room and check for **Whole Place**. [Scan filters](../../tests/mock-editor-tools.spec.ts) · [Selection checks](../../tests/mock-scene-companion.spec.ts)

A useful first question is “What should I scan next?” Move to another part of the room and ask again. Each send takes a new snapshot. After saving, open that room in the editor and ask “Which objects still need review?” A saved answer can use positioned objects and measurements that a live walk lacks. The conversation starts fresh when the selected space changes. [Scope tests](../../tests/mock-scene-companion.spec.ts) and [evidence tests](../../tests/unit/node/scene_client.test.ts)

## Follow one item

During a walk, tap a tracked tag, choose **Ask about this** and ask “Which one did I select?” With two cameras you can pick the one at the edge while looking at the other. Use **Show camera tag 2** to find the selected tag. **Clear selection** returns to a room question. Numbers identify tags for this turn. Two tags can describe the same object. [Selection replay](../../tests/mock-selected-ask.spec.ts) · [Ask inputs](../../tests/unit/server/scene_agent_instance.test.ts)

Try “Rescan this one” and “Did you get it?” The guide looks for a fresh observation of the selected tag. A new view of the other camera cannot confirm it. Pick again after a tracking reset or a replaced tag. The temporary selection ends with the walk. [Guided rescan](../../tests/unit/node/walk_selection.test.ts) · [Randomized checks](../../tests/unit/node/walk_focus_stress.test.ts)

### Pick up a saved check

1. Sign in with editing access to the Place. Ask “Where is my lamp?” and open **Saved sightings**. Choose **Follow up** under the dated view you recognize. Select **Identify this item**, **Compare visits** or **Check a handoff**. Start from a saved sighting even if you chose a similar tag during capture.
2. On another signed-in editor, open the same Place. Choose **My follow-ups** or type “Resume my checks”. Include both walks in the selection. When two views qualify, choose **Compare two sightings** to inspect the recorded sources. Check a distinguishing detail before drawing a conclusion.
3. Choose **I checked it** to record your own review. **Reopen** undoes that mark. A changed comparison requires review again. **Remove** deletes that follow-up only. You can keep up to 12 per account and Place.

[Editor walkthrough](../../tests/mock-editor-checks.spec.ts) · [Accounts, stale evidence and limits](../../tests/unit/server/scene_checks.test.ts) · [View the object or photo](../../tests/mock-editor-ask-sightings.spec.ts)

A comparison needs two dated measurements linked to the same item in separate aligned walks. An unknown measurement error leaves movement unverified. A personal review cannot establish the current location or prove that a handoff happened. To ask an external assistant, see [Resume a check](AGENT_MCP.md#resume-a-check). [Measurement tests](../../tests/unit/server/agent_mcp_server.test.ts)

## Continue a conversation

**During a walk**, leave the green orb panel open after an answer and take another view. Ask “What changed?” for a comparison on this device. A different angle or a correction can change a count. To ask the Scan server about the last view, follow [Compare live counts](#compare-live-counts). [Local comparison tests](../../tests/mock-rescan-guide.spec.ts)

**For saved walks**, start at the whole Place in the desktop editor. Choose **Show → Scans → The ones you tick** and leave exactly two scans with different capture times checked. Open **Ask Companion**, choose **Compare these scans** and press **Send**. Scan compares counts of positioned labels from earlier to later. A difference alone cannot establish whether an object moved. [Selecting two scans](../../tests/mock-scene-companion.spec.ts) · [Saved comparison tests](../../tests/unit/server/scene_agent_routes.test.ts)

The scanner refreshes its suggested tasks from the current tags when you reopen or clear the panel. A question can carry the last two exchanges in this space. The server can use your previous question to resolve “those” in “How many of those?” Counts come from the current snapshot. Unknown measurements, relative positions and item conditions need a separate check. [Follow-up tests](../../tests/unit/server/scene_agent_conversation.test.ts)

Use the [22 scanner rehearsals](../product/SCANNER_REHEARSALS.md) to try follow-ups and off-camera matches. The same suite includes [separate editor checks](../../tests/mock-scene-companion.spec.ts).

## Bring it into the scene

In the editor, **Show in the scene** stands a guide beside what you are looking at. It listens and speaks for this panel, in the same conversation. **Talk** explains the microphone before opening it. **Hide from the scene** keeps the conversation. [Scene figure tests](../../tests/mock-guide-editor.spec.ts)

## Ask from an external assistant

In the editor, opening a room changes what Ask Companion can use. A separate [MCP connection](AGENT_MCP.md#choose-a-connection) keeps its own scope even if you change rooms. For a question about two saved visits, [check which scans the assistant can read](SCAN_LIBRARY.md#try-a-real-question) before asking for a photo. [Scope tests](../../tests/unit/server/account_tools.test.ts)

## Compare live counts

The following examples use the scanner client and server with the [inventory and comparison changes](../roadmap.md#release-gates). Check the features on both ends when testing a build.

1. While tracking, send a connected question such as “What items are in this scan?” Wait for the answer. Keep Ask open and look at a second angle.
2. Send “What changed since the previous view?” The scanner can now include the previous sighting counts and review flags with the current summary. Scan compares categories on the server. **Unlisted** means the count is unknown. The flagged sightings are already included in the total.
3. Check the changed labels in **Things**. A second sighting can show the same object. To establish movement across saved visits, review [both walks](../product/SCAN_A_ROOM.md#compare-walks).

Only the **next question** can reuse that summary. After a local command, cancellation, failed request, closed panel, hidden page or gap in tracking, send a new connected question before comparing again. The client omits the comparison details from subsequent chat history. Ordinary follow-ups use current counts. [Scanner tests](../../tests/mock-rescan-guide.spec.ts) · [Request and history checks](../../tests/unit/node/scene_client.test.ts) · [Route tests](../../tests/unit/server/scene_agent_routes.test.ts)

## Plan a kit from sightings

Try “Each kit needs a binder, two pencils and one camera. How many complete kits can I make?” Follow with “What do I need for four kits?” Check the latest counts, flagged tags and shortages for **each** category. A kit estimate assumes distinct sightings. A partial list or missing ingredient needs another look. Check quantities and condition in person before handing anything over. The [inventory tests](../../tests/unit/server/scene_agent_inventory.test.ts) cover these English prompts, revised targets and ambiguous requests.

For a coaching prompt, ask “How can I teach a trainee to check the packing list?” Have the trainee demonstrate the check. To rehearse a count against a saved walk, use the separate [read-only MCP exercise](AGENT_MCP.md#rehearse-an-inventory-handoff). The [pilot plan](../product/SCENE_COACH.md) describes proposed instructor tools and the limits of simulator scores.

## Guide a walk

1. In the phone or browser scanner, send “What should I scan next?” to start guidance in the camera. Reopen Ask to read the response. **Guide rescan** and “Guide me” start the guide locally. It checks tracking, surfaces, uncertain detections and coverage. In an immersive WebXR session use **More → Guide**. Use **End guide** to return to the regular controls.
2. Try “Highlight chairs” or choose **Find a tag** and select a name. The camera automatically marks matching tags. If the tag is outside the view, follow the direction when available or open **List**. Unplaced objects may only appear in Things. A repeated label can represent multiple detections of one object.
3. When prompted, take a new view. The guide distinguishes a new sighting from a changed label and pauses if tracking is lost. Use **Next** to move on. If a surface is out of reach, **Skip** defers that prompt for this guide. The measured count stays unchanged. Restart the guide to revisit it. Use **Dismiss guide** to stop. [Surface and tracking tests](../../tests/unit/node/rescan_guide.test.ts)

On Quest, use the wrist panel’s **Ask** while scanning. **Inventory** and **Rescan** prepare a question. [**Count tag**](../../meta/README.md#find-a-tag-without-sending-a-question) counts current tags on the headset. On supported devices **Dictate** fills the draft with one spoken phrase. Review it and choose **Send**. Use **Find** to inspect an available box in Scene. **Stop & save** stays within reach. [Quest controls](../targets/meta-quest.md) and [WebXR tests](../../tests/mock-webxr-session-panel.spec.ts)

## Change a name in the editor

* Enter “Highlight desk” and choose the object to frame it in 3D. When names repeat, use the room and object choices to select the right match. A room filter includes a linked Thing only if its latest sighting is in scope. Return to the whole Place to find it elsewhere.
* Enter “Rename this to workbench” with the object selected, or “Rename desk to workbench”. Choose **Review rename**, check the target and linked observations, then choose **Save rename**. Cancel leaves the stored name unchanged.
* Use **Undo** after saving, or enter “Undo rename” and confirm the offered action. If someone edited the Place in the meantime, reload and review the item again.

The commands above run in the client. Their text stays out of Hub history. The editor sends a confirmed change to the Scan server under the existing editor grant. A model response or MCP client cannot invoke an edit through chat. [Editor tests](../../tests/mock-companion-edit.spec.ts) · [Walk tests](../../tests/mock-rescan-guide.spec.ts)

## What to try

| Goal | Question to start with | What to verify |
| --- | --- | --- |
| Garden | “Write four lines using the colors of my garden.” | Compare the imagery with the saved examples. A plant label cannot identify a species. |
| Pillow fort | “What could we build with these cushions and blankets?” | Confirm materials, supports and exits in person. |
| Workshop | “Which possible fire hazards should I inspect?” | Scan builds a checklist from observed categories. A person must check actual conditions. |
| Office | “How many monitors have I scanned?” | Open Find and check for duplicates or uncertain tags. |
| Remodel | “How much floor did we measure? What dimensions are missing?” | Open Plan and verify scale, coverage and openings. |
| Party | “What furniture might we move for eight guests? Can you find the vase?” | Verify object locations in the editor. Confirm clearances on site. |
| Kitchen | “Which ingredients can you see? Suggest a dinner if I confirm them.” | Check labels, quantities, allergies and freshness yourself. |

[Task contract](../../tests/unit/server/agent_mcp_server.test.ts) · [Direct answers and access](../../tests/unit/server/scene_agent_routes.test.ts) · [U.S. Fire Administration guidance on heat, electrical equipment and storage](https://www.usfa.fema.gov/prevention/home-fires/prevent-fires/basement-and-garage/)

## Connecting the assistant

| Path | Setup | Who interprets the data |
| --- | --- | --- |
| Green orb or direct API | [Connect the Scan server to the Hub pool](HUB_POOL.md). Sign in for a walk. Use an editor or owner grant for a saved Place. | Scan assembles the evidence. The connected pool handles open-ended questions. |
| External agent | Enable `AGENT_MCP=1`. Use **Share → Ask an AI**. Issue a separate expiring facts key for each Place and client. Start with [the private connection guide](AGENT_MCP.md#connect-a-private-place). | The external agent chooses its own model. Configure its inference separately if it should also use the Hub. |

A linked server uses its server-side pool address and credentials. A managed installation can use its Hub chat handout. To keep capture inference on the vision model while using a different installed chat model, set `SCAN_AGENT_MODEL` on the Scan server, for example `qwen3.5:4b` if available. Set `SCAN_SCENE_AGENT=0` to disable direct questions. MCP has a separate switch. The [Hub adapter tests](../../tests/unit/server/scene_agent_hub.test.ts) cover destination checks, credentials, limits, unsupported tools, cancellation and retries. The [HTTP tests](../../tests/unit/server/scene_agent_routes.test.ts) cover disabled and unconfigured servers.

By default the Hub keeps live scene context for open-ended questions. Some manual checks and drafts already use only your account of events. Set `SCAN_AGENT_EXTENDED_REPORTS=1` on the server to experiment with sending more personal reports and follow-ups without scene data or tools. The setting leaves local arithmetic and saved scans unchanged. [Hub routing tests](../../tests/unit/server/scene_agent_hub.test.ts) · [Reported quantities](../../tests/unit/server/scene_agent_quantities.test.ts)

On a browser with an installed on-device recognizer, tap the microphone to dictate a draft. Review it and press Send. **Read aloud** requires a local voice. Typing works when either capability is unavailable. Scan does not install speech packs or fall back to a cloud recognizer. The embedded view uses a lightweight SVG and CSS adaptation of [Companion Avatar’s Green Orb](https://github.com/companionintelligence/companion-avatar/blob/main/docs/avatar.md#drawn-avatars-the-green-orb). The pulse shows activity while composing, thinking and speaking. [Speech tests](../../tests/unit/node/scene_orb.test.ts) · [Dictation and cancellation tests](../../tests/mock-scene-companion.spec.ts) · [Browser local recognition requirement](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/processLocally)

## If Ask cannot answer

| Symptom | Check |
| --- | --- |
| No connected answer | Confirm the signed-in account and the server's [Hub connection](HUB_POOL.md). Check `SCAN_SCENE_AGENT`. For saved questions confirm editor access. A [working facts key](AGENT_MCP.md#keys) is separate. |
| A count says “From this scan’s labels” | No Hub answered. The editor counted the names on the scans shown. A scan can miss a thing or label one twice, so check the photos. [Label answers](../../tests/unit/node/companion_spatial.test.ts) |
| Earlier counts are missing | Keep Ask open, wait for tracking and a completed connected answer, then ask for the previous view. [Comparison cases](../../tests/mock-rescan-guide.spec.ts) |
| The wrong room is named | Check the active room and scan filters, then reload after a conflict. [Selection tests](../../tests/mock-scene-companion.spec.ts) |
| No voice options | Check on-device recognition and playback separately. Continue by typing. [Speech checks](../../tests/unit/node/scene_orb.test.ts) |

For a repeatable issue, record the client and server builds, question, active scope and result with [private details removed](../change-evidence.md). The [HTTP tests](../../tests/unit/server/scene_agent_routes.test.ts) distinguish missing configuration, rejected access and stale data.

## Direct API

Read `GET /api/scan/v1` for `links.askWalk` and `links.askSaved`. The server publishes the enabled routes and JSON request shapes at `GET /api/scan/v1/openapi.json`. Use an authenticated session or Authorization bearer header. Keep credentials out of URLs. Post JSON up to 32 KiB with a question of up to 1,000 characters. The optional `history` array accepts up to four messages total. The app includes at most two previous question and answer pairs from the same conversation. [Discovery and validation tests](../../tests/unit/server/scene_agent_routes.test.ts) · [History limits](../../tests/unit/node/scene_client.test.ts) · [Multi-turn rehearsal](../../tests/mock-companion-rehearsal.spec.ts)

**Current walk** uses `POST /capture/ask`. The client supplies up to 32 categories and flags how many detections need review. Unknown labels become `object`. Set `planes` to null when tracking is unavailable or the runtime has no mapping data. [Live projection tests](../../tests/unit/node/scene_client.test.ts)

```json
{
  "question": "What should I scan next?",
  "live": {
    "tracking": true,
    "photos": 12,
    "truncated": false,
    "planes": {"floors": 1, "walls": 3, "ceilings": 0},
    "observations": [{"kind": "chair", "count": 4, "uncertain": 1}]
  }
}
```

For an explicit tracked comparison the client can also send `previousLive`. It contains only `truncated` and up to 32 `observations` with `kind`, `count` and `uncertain`. Include a completed user and assistant pair at the end of `history`. The server rejects a second full live payload, invalid counts, missing tracking or a question outside the [recognized comparison phrases](../../src/shared/previous-live.ts). Both snapshots come from the requester. [Validation cases](../../tests/unit/server/scene_agent_routes.test.ts)

For “Do not use tags. How many chairs are here?”, the server asks for a manual count and returns no evidence or actions. The current summary still goes to the Scan server. Treat the instruction as a constraint on the answer. Use local inspection if you want to avoid sending a question. [Withholding tests](../../tests/unit/server/scene_agent_routes.test.ts) · [Data handling](PRIVACY.md)

**Saved Place** uses `POST /worlds/{slug}/ask`. Replace the slug and IDs with values from the opened Place. Supply `scanId` for one walk, `scanIds` for a selection of up to 64 distinct walks, or omit both to use that Place. A missing requested walk produces a conflict. The client never substitutes the whole Place for a failed selection. [Scope tests](../../tests/unit/server/scene_agent_routes.test.ts)

```json
{"question":"What measurements should I check before a remodel?", "task":"remodel", "scanIds":["first-walk","second-walk"]}
```

A reply includes `answer`, `source`, `mode`, `toolsUsed`, `evidence` and `actions`. Modes are `evidence` for a direct Scan answer, `context` for a model answer from the brief, and `tools` when the model requested more evidence. Server suggestions wait for a tap. An explicit Find or Guide request can return you to the camera automatically. If the server returns 409, reload the Place and ask again. [Route cases](../../tests/unit/server/scene_agent_routes.test.ts) and [client handling](../../tests/unit/node/scene_client.test.ts)

## What a live answer can establish

A sighting is a detection. The same item can appear several times. A review flag
marks a tentative label. A lack of flags does not establish identity. A detected
plane cannot tell you which photos contain it. Check the object in **Things**
and take another angle when its identity matters. See the
[live evidence tests](../../tests/unit/server/scene_benchmark.test.ts).

Ask can subtract measurements you supply. Try “The route is 5 m and my cable
is 490 cm. Is there a shortfall?” For net weight give both the empty and full
weight of the same container. Use explicit metric units. These answers describe
your readings. They do not certify the fit or infer a scale reading from the
camera. See the [measurement tests](../../tests/unit/server/scene_agent_quantities.test.ts)
and [conversation tests](../../tests/unit/server/scene_agent_conversation.test.ts).

For a review across categories, ask “How many desk and chair sightings are
flagged in total?” A follow-up breakdown uses the current tags. A partial list
can omit matches. [Review tests](../../tests/unit/server/scene_benchmark.test.ts)

For a calculation from your own observations, try “I counted ten apples and
gave away six. How many remain?” For some writing and manual-check prompts
the Hub receives just your recent messages, with no scan inventory or read tools.
Ask explicitly about the scan to use its labels. [Quantity tests](../../tests/unit/server/scene_agent_quantities.test.ts)
and [Hub request tests](../../tests/unit/server/scene_agent_hub.test.ts)

For a repeatable Android XR **Read aloud** and **Stop voice** exercise, see the
[emulator replay](../../scripts/voice-replay/README.md). Voice output and
on-device speech recognition are checked separately.

## External agents

Follow [client setup](AGENT_MCP.md#agents) for Hermes, OpenClaw, Claude and other MCP hosts. On the private listener use the Bearer header with `POST /api/mcp`. Discover tools with `tools/list`, call `list_places`, then use `describe_place` for a walk ID. The [tool tests](../../tests/unit/server/agent_mcp_server.test.ts) exercise all seven tasks plus `overview`. A typical MCP call after initialization looks like this.

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {"name":"scene_brief","arguments":{"place":"example-flat","scan":"kitchen-walk","task":"recipes"}}
}
```

Read the returned guidance before following `nextTools`. A photo sighting is an unconfirmed clue. Inventory counts cover positioned objects. Check the scope of each follow-up, since some tools address the entire Place. Reserve spatial access for a client that needs geometry. A facts key cannot submit chat turns, change the room or operate equipment. [MCP permissions](../../tests/unit/server/agent_mcp_server.test.ts) · [Place source tests](../../tests/unit/server/agent_mcp_place_source.test.ts)

## How the agent works

| Reference | What transfers to Scan | Boundary |
| --- | --- | --- |
| [XR Harness](https://github.com/X-Square-Robot/xr-harness#how-it-works) connects a planning layer, a step coordinator and a device runtime. | A goal selects evidence. The Hub can request a bounded set of reads. Scan checks the current selection and permissions before returning an answer. The next turn observes the updated scene. | The person chooses a view or takes another scan. Scan has no robot control loop or VLA backend. |
| [Home Assistant MCP](https://www.home-assistant.io/integrations/mcp_server/) exposes selected entities and sets of tools. | The owner grants a particular Place and chooses facts or spatial access. | Direct chat and external tool access have separate permissions. |
| [Companion Avatar](https://github.com/companionintelligence/companion-avatar/blob/main/docs/avatar.md#drawn-avatars-the-green-orb) signals conversational state with light. | The same visual language follows the user through capture and review. | Scan renders a toolbar overlay. Native headset world anchoring and continuous voice are separate work. |

The Hub receives a text projection, the question and bounded recent history. Keep secrets out of typed questions. The projection excludes scan IDs, arbitrary label text, precise coordinates, media and audio. Other capture, reconstruction and MCP routes retain their own policies. The server rechecks the selected evidence and grant before inference, fallback, tool reads and release. It does not replay questions from an offline queue. [Hub tests](../../tests/unit/server/scene_agent_hub.test.ts) · [Evidence freshness](../../tests/unit/server/agent_mcp_place_source.test.ts) · [Queue tests](../../tests/unit/node/sw_offline_queue.test.ts)

The six internal tools are `scene_inventory`, `scene_examples`, `scene_dimensions`, `capture_gaps`, `find_kind` and `offer_view`. They are limited to the current selection. Open-ended questions allow up to two tool calls in one round. The app builds navigation controls from known view names and observed categories. It never runs model text as a command. Recognized workshop checks and simple exact counts use deterministic replies to avoid invented safety distances or mixed categories. Wording in other answers can still be wrong. [Tool tests](../../tests/unit/node/scene_client.test.ts) · [Response checks](../../tests/unit/server/scene_agent_routes.test.ts)
