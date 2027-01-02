# Review a room draft with Companion Hub

Select one scan in the editor and open **Surface check**. Preview a connected
room draft. Each preview compares the same recorded points at the selected
tolerance. The editor samples the design again when geometry changes. The two percentages answer different questions.

* How many observed points are near the design? Furniture and other objects can lower this number.
* How much of the proposed surface is supported by nearby measurements? A low value can indicate missing observations.

Ask **Verify my draft** for the local report. To request a suggestion from your
server's model, sign in with edit access and type **Ask Hub to review my draft**.
A shared editing link alone cannot start this request. The model can suggest
comparing a changed surface, inspecting an offset, taking another view of a gap
or checking dimensions. **Show target** returns to the current local evidence.
Changing the selection, fit or account invalidates that suggestion.

## What leaves the editor

The [review client](../../src/agents/draft-review.ts) posts the selected model
ID when applicable and a small summary to the Scan server. The summary contains
both pairs of rounded percentages, tolerance in millimetres, number of changed
surfaces and the kind of discrepancy. The account header pins the signed-in
request. The server forwards the summary and the allowed choices to the configured
Hub. It does not include the account header in the model prompt. Geometry, photos,
room names, coordinates, conversation history and files stay out of the request.
The response is excluded from subsequent chat history.

The [route](../../server/scene_agent/draft_review.ts) caps the JSON body at
1,024 bytes, checks the account and allowed models, and offers no tools. It
accepts a single applicable choice. The editor checks it again and displays
fixed instructions beside the locally calculated evidence. If the model is
unavailable the measurements remain usable locally. The suggestion cannot
change geometry, export a file or certify a design.

## Reproduce

Run `node --test tests/unit/server/draft_review.test.ts` and the
[Surface check browser scenarios](../../tests/mock-editor-surface-fit.spec.ts).
Set `SCAN_FIT_ROOMS_DIR` to include recorded rooms. Browser tests stub inference.
For a live model check, compare the returned choice to the eligible options
in [the shared contract](../../src/shared/draft-review.ts) and inspect the
original evidence. A valid choice alone does not establish that it is optimal.
