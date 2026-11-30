> **Type:** Docs
> **Wave:** 24-capture-and-solve-lessons
> **Branch:** `docs/match-code-2026-11`
> **Commit style:** `docs: summary`
> **Design:** this ticket is the spec
> **Dependencies:** None

## Goal

Correct the statements in the docs that the 2026-11-29 review found the code, or a later commit, had made false. Each
correction cites the code or the commit that made it true.

## Non-goals

- Do not change code. Where the code is wrong and the doc is right, write that down here as a finding, and leave both
  alone.
- Do not rewrite a wave README's history. A wave folder records what was planned. Where its words are now wrong, add a
  dated "As built" note; do not edit the original sentence.
- Do not edit another repository. `companion-unity`'s README still says that none of its work has run on a device,
  although the owner's Quest scans and the 2026-11-30 depth build show that it has. Tell the owner; do not change it
  from here.
- Do not mark anything verified without evidence. The docs' rule is in `docs/targets/README.md`, lines 8 to 12: someone
  ran it on the hardware and read the output back.

## Pinned conventions

- **One commit per statement**, so each correction can be reviewed or reverted on its own.
- **A correction states the fact and its source**, in the page's existing voice: a file and line, a commit, or a
  measured run, with its date.
- **What was found at planning time** (`f6d8bff`):

  | # | Where | It says | What is true, and where it is shown |
  |---|---|---|---|
  | 1 | `docs/targets/android-arcore.md`, lines 38 to 40 | "the iOS plugin sends none" (no planes) | Since `f6d8bff` (#331) the iOS plugin sends ARKit's planes, with ARKit's own labels (`mobile/ios/App/App/ScanARPlugin.swift`, lines 669 to 690) |
  | 2 | `docs/product/UI_MANUAL.md`, lines 526 to 527 | four tabs: Scans, World, Layers, Edit | Six tabs (`viewer.html`, lines 2794 to 2799). The manual also leaves out the Things catalogue, the room map and the agent setup page (`/agents.html`) |
  | 3 | `desktop/README.md`, lines 114 to 126 | the Mac solve has run only on synthetic captures ("Not tried: a real capture") | #331's commit message reports a real 74-frame iPhone walk (960 × 1280, every 8th view held out) solved on an M2 Max: Standard 18.7 dB, High 19.7 to 19.9 dB |
  | 4 | `docs/architecture.md`, line 308 | the ONNX model is "~1.5 GB via `download_models.py`" | `README.md`, line 106, says 2.2 GB. Find the download step that exists now and its real size, then make both pages say it |
  | 5 | `docs/pipelines/lingbot-map.md`, from line 141 ("Known blocker") | the worker does not match upstream's API | It predates the current loader (`scripts/lingbot_map_worker.py`, lines 186 to 409) |
  | 6 | `docs/targets/ios.md`, lines 29, 46 and 47 | the app, RealityKit and the splat solve: compiled, not run on a device | #331's notes describe iPhone walks on 2026-11-29. Find out whether they came from the app or Safari, and what was read back |
  | 7 | `docs/factory/15-ar-runtime-targets/README.md`, line 14 | the iOS geo view uses SceneKit | ADR 0017 moved it to RealityKit. Add an "As built" note; do not edit the line |

- **What to do with rows 3, 5 and 6.** The evidence has to be checked before the doc changes:
  - **Row 3:** read #331's commits for the 74-frame walk: which tool ran (the app, or `scan-splat-solve`), and what
    capture it read.
  - **Row 5:** check the loader against the blocker's claims, one by one.
  - **Row 6:** ask the owner, or #331's author, what ran on an iPhone. Only a run that someone read back counts as
    verified.

## Before implementation

- Each page and line in the table, and the code or commit that each row cites.
- `git show f6d8bff`, the #331 merge, for its message and its changes to `desktop/README.md`.
- `tests/unit/node/wp-docs-device-claims.test.ts` and `tests/unit/node/device_testing_*.test.ts`. They check claims in
  the device docs and the atlas, and a correction may need its test updated in the same commit.

## Open questions & answers

- Q: Row 6. Did the iPhone walks in #331 run in the iOS app or in Safari, and was the output read back? — OPEN. Ask
  before changing `ios.md`. Until it is answered, add a dated note that names the walks and says what is not yet
  known.
- Q: Should the UI manual describe the agent setup page? — A (proposed): yes, one short section linking
  `docs/operations/AGENT_MCP.md`, so the manual does not repeat it.

## Files impacted

- Changed:
  - `docs/targets/android-arcore.md`, `docs/targets/ios.md`;
  - `docs/product/UI_MANUAL.md`;
  - `desktop/README.md`;
  - `docs/architecture.md`, `README.md`;
  - `docs/pipelines/lingbot-map.md`;
  - `docs/factory/15-ar-runtime-targets/README.md` (an "As built" note);
  - any docs claim test that a correction changes.
- New: none.

## Schema required

None.

## Definition of Done

- [ ] Rows 1, 2, 4 and 7 are corrected, each in its own commit with its source.
- [ ] Rows 3, 5 and 6 are checked against the evidence, then corrected, or recorded here as still open with the reason.
- [ ] The owner has been told about `companion-unity`'s stale README.

## Tests

- [ ] The docs claim tests pass, and any assertion a correction made false is updated in the same commit.
- [ ] The links in every edited page still resolve.

```
npm run test:device-docs
npm run test:wave
npm run test:legal-notices
```

## Acceptance Criteria

- [ ] Given each row of the table, the page now says what the cited code or commit shows, or this ticket records why it
  still cannot.
- [ ] Given `docs/targets/ios.md`, nothing in it claims a device run that no one read back.

## Risks / potential issues

- **Risk:** a correction claims more than the evidence. — **Mitigation:** the verified rule, and an Open question for
  every row whose evidence is a commit message rather than a recorded run.
- **Risk:** more statements have drifted than these seven. — **Mitigation:** the review that found these read only the
  device and editor docs. List any others found while editing as new rows, but leave them for a later ticket.

## Subtasks

1. [ ] Rows 1, 2, 4 and 7.
2. [ ] Row 3: check #331's evidence, then correct.
3. [ ] Row 5: check the loader against the blocker, then correct.
4. [ ] Row 6: ask, then correct or note.
5. [ ] Run the docs claim tests, and tell the owner about `companion-unity`.
