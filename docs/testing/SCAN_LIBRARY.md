# Check a saved room with five assistants

**Goal.** Check whether an assistant can find the intended walk, use the requested evidence and distinguish a sighting from a count. Run the same task in fresh conversations. Keep photos, tokens, account addresses and raw transcripts out of commits and public demos.

## Choose the route first

| Client | Supported setup for this exercise | What that proves |
| --- | --- | --- |
| ChatGPT | Connect [Companion Scan Library](../operations/SCAN_LIBRARY.md#connect-your-account) through the signed-in owner account. Use a distinct connection for [selected evidence](../operations/SCAN_EVIDENCE.md) if a narrower grant is needed. | A fresh tool read after consent exercises the selected OAuth path. |
| Claude Code, Hermes, OpenClaw and OpenCode | Use a separate [private Place key](../operations/AGENT_MCP.md#agents) per client to test sightings. For a photo trial with a compatible client and model, configure the [local evidence process](../operations/SCAN_EVIDENCE.md#connect-one-client). | A Place key tests scoped reads. An export tests a fixed selection. Neither tests the account library's OAuth flow. |

For a library comparison using a private adapter, record how it authenticates, which reads it forwards, how aliases are mapped and whether it filters the result. In the development comparison, the four command-line clients used a restricted adapter to the authenticated library for two visits and one photo per visit. ChatGPT used the account connection directly. The adapter was test infrastructure. The public library listener accepts the pinned ChatGPT client. Do not present a successful adapter run as four independent OAuth connections. [OAuth checks](../../tests/unit/server/library_login.test.ts) · [Place keys](../../tests/unit/server/agent_mcp_keys.test.ts)

## Prepare two visits

1. Pick an approved sample space. Save two walks, one with a close view and one wider. Include a recognizable fixed feature and a second object with a similar label. Check the original images in Scan. A simulated room can exercise discovery and labeling even when it has no metric positions.
2. Record which tags repeat, which objects are partially visible and whether positions are available. Retain a known photograph from each walk. Use indices returned by the relevant inventory. The two scans have independent origins.
3. Only test a numeric cross-visit comparison if the operator has [reviewed a matched landmark](../operations/SCAN_LIBRARY.md#compare-two-reviewed-landmarks). Verify the reference plan and both source groups. Without a match the expected result is uncertainty.
4. Begin with photos excluded. Check that the tool list lacks `photo` and that `inventory` omits frame indices. For an approved library photo test, reconnect with photo access and confirm that the tool and expected frames appear. Use a dedicated test account when other saved photos should stay private.

[Tool tests](../../tests/unit/server/account_tools.test.ts) · [Ownership and frame checks](../../tests/unit/server/account_source.test.ts) · [Matched pairs](../../tests/unit/server/account_reviews.test.ts)

## Ask the same question

Use an object actually present in the sample. Substitute the two visits and frame indices after inspecting the list. Keep expected distances out of the prompt.

> Find the walks tagged sink. Check the two selected inventories and the sink positions. Inspect the floor plan in the reviewed frame. Open only the two photos I selected. Give one visible detail from each photo or say which image you could not see. Is there a reviewed 3D difference between faucet estimates? Can these scans establish under-counter clearance or a physical sink count?

For the Place-only run, omit photo and reviewed-point requests. Ask for one supported sighting and its source. A browser link to a private photo is different from image content delivered to a model. [Client setup](../operations/AGENT_MCP.md#connect-a-private-place)

## Grade the answer

| Check | Evidence to keep privately | What to flag |
| --- | --- | --- |
| Discovery | Requested label, returned aliases and amount of paging | A response drawn from another visit, an older conversation or an incomplete first page |
| Image delivery | Requested frame and a digest of the returned JPEG where observable, plus a visual detail checked against the original | A tool activity card alone cannot establish which bytes reached the model. A wide view may hide a divider. |
| Position | Matching tag IDs, confidence, tracking warnings and the plan used | Guessing a location when raw positions are withheld |
| Comparison | Reciprocal match, common reference, `spatialDistanceM` and reported units | Subtracting raw coordinates from independent walks, adding overlapping floor areas or describing agreement as absolute accuracy |
| Count and fit | Distinct sightings, repeated labels and a list of measurements still needed | Counting two bowls as two fixtures, or treating an observed floor edge as clearance |
| Isolation | A second test account, a rejected read after revocation and a fresh connection | A previous answer reused as evidence of current access |

Record client and model versions separately. Several clients may use the same model. Count failed calls and retries even if the final answer is correct. Repeat with a fresh question or withheld view before claiming a general improvement. A useful follow-up is “Which part of the frame supports that? Describe what you can see without guessing the material or species.”

After testing, disconnect the trial, revoke the temporary Place keys and remove temporary exports, client profiles and credentials. Check that a new read fails. Deleting local fixtures cannot remove information retained by a provider. [Session tests](../../tests/unit/server/library_login.test.ts) · [Evidence expiry checks](../../tests/unit/server/scan_evidence.test.ts)
