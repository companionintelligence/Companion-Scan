# From a scanned station to a teachable handoff

**Decision for the first pilot.** Help a teammate prepare a small equipment kit, notice ambiguous evidence and ask for the right check. Start with the browser and a reviewed reference walk. Use real equipment in a rearranged station for a separate instructor check once hardware testing resumes. A correct answer about a scan is evidence of reading a scan. It cannot establish that someone packed a kit or can operate a machine.

[EducationXR comparison](EDUCATIONXR_COMPARISON.md) · [Ask during capture](../operations/SCENE_COMPANION.md) · [Practice through MCP](../operations/AGENT_MCP.md#rehearse-an-inventory-handoff)

## What someone can try in this branch

A reader with existing access to a saved walk can request an open-book exercise through `scene_brief`. The [rules](../../src/shared/scene-practice.ts) ask for a positioned count, accept a retry and then ask what to report against a hypothetical target. The [server](../../server/agent_mcp/scene_practice.ts) checks the submitted answer against a fresh brief. It checks the selected question and evidence before applying the rules. A missing category prompts review or recapture. Low confidence requires review. The host application should ask before offering a hint and give time to answer.

The live assistant also supports bounded inventory calculations and a teaching prompt. The web client can compare sighting counts from an explicitly requested prior summary, subject to the tracking and conversation checks below. The practice tool is a separate, deterministic path. There is no published course, learner portal, transcript store, headset lesson player or certificate in this change.

### One exercise across four contexts

| Who uses it | Example and likely mistake | Coach and independent check | What the buyer measures |
|---|---|---|---|
| Rental counter supervisor | The kit card specifies four leads. Three sightings and a close-up of one lead look like four. | Ask which entries are positioned. Explain the duplicate-photo risk. Have a coworker count the actual leads before release. | Omissions per 100 handoffs, unnecessary rechecks and supervisor minutes |
| Startup onboarding lead | Two product revisions look similar. A customer wants to use the illustrated instructions with a different revision. | Ask for the product revision before choosing a checklist. Show where to compare the printed code. Escalate the mismatch with a cropped, consented view. | First setup completed without a ticket, wrong-version walkthroughs and support time |
| Independent creator | A saved studio layout shows a lens in two views. The creator wants to rebuild last month's setup. | Rehearse identifying the same lens by a feature. Compare the next visit against the reference. Ask before changing the saved setup. | Time to recreate, missed accessories, false reminders and repeat use |
| Adult educator | The roster needs three notebooks. The scan lists three with low confidence. A learner says everyone is ready. | Ask why equal counts can mislead. Inspect the uncertain entry. Repeat without hints in a new room with different props. | Independent success, appropriate requests for help and seven-day retention |

Only the count and handoff exercise is implemented. Product revision lookup, invitations, assignment analytics and instructor evaluation are proposals.

## Three ways to use the same room

1. **Show me.** Select a short approved procedure and its revision. The guide explains one goal, highlights the reviewed object when alignment is reliable and links the exact source step. If the object is ambiguous, show alternatives with their evidence. Never snap a pointer to the nearest look-alike.
2. **Coach me.** Ask the learner to predict or choose, then wait. Give a hint on request, a specific correction after a mistake and a chance to retry. A spoken interruption stops narration without advancing the step. Keyboard, captions, a list view and a phone alternative preserve the same decision when speech or tracking is unavailable.
3. **Check me.** Hide hints, move the task to a second station and require an explanation. The approved rule can verify a submitted comparison. A human observes physical actions and can reject, explain and request another attempt. A reviewer sees which evidence was available, what the learner answered, what help was used and whether the source subsequently changed.

**Example.** A learner asks whether a kit can go out. The coach answers, “The card calls for four leads. You reported packing three. That leaves one by your count. The photo might repeat one of those leads. Which lead can you verify in person?” If the learner corrects their count, recompute the difference and retain the physical check. If a new revision changes the card, restart only the affected step. Never reuse a previous learner's state in a shared headset.

## How to extend the agent

### Keep four sources distinct

| Source | Permitted claim | Example of an invalid upgrade |
|---|---|---|
| Reviewed procedure | A particular revision requires an action, number or condition. Cite section and step. | Describing a planned step as performed |
| Scene observation | A named scan reported a provisional category, count or measurement with basis and confidence. | Using a sighting as proof of identity, condition or availability |
| Person's report | A person said something in this attempt. Corrections supersede earlier assertions. | Attributing the statement to the camera |
| Evaluated action | A rule checked a response, or an authorized person observed an action. Preserve which. | Treating a model explanation, hint or button press as sign-off |

The [walk projection](../../src/agents/scene-client.ts) bounds categories to 32 and omits photos, precise identities and coordinates. Comparison inputs use the same vocabulary, reject unknown fields and operate only on counts and review flags. Unlisted entries are unknown. The previous summary is client-supplied and has no independent attestation. [Live comparison](../../server/scene_agent/live_comparison.ts) reads no prior chat claims and makes no persistent changes. Multi-visit correspondence still belongs to the [saved scan path](../../server/agent_mcp/compare_visits.ts).

For each new request, split the goal into answerable parts. Bind every operand to its source and units. Preserve restrictions such as “unflagged”, “for each station” or “ignore scan data”. Compute supported quantities outside the language model. Let the model phrase a grounded explanation or role-play. Validate each claim independently and replace unsupported clauses with a targeted question. Preserve useful subanswers. If a premise changes, invalidate every dependent calculation and pointer before speaking. The current [planner](../../server/scene_agent/inventory_plan.ts) covers a subset of this design in English. It cannot parse arbitrary procedures.

### Proposed records and authority

| Record | Minimum fields | Who can change it |
|---|---|---|
| Procedure revision | Tenant, owner, source digest, language, section anchors, effective date and superseded revision | Authorized author drafts, named reviewer approves |
| Station binding | Place, scan revision, reference frame, reviewed object and alternatives, evidence basis, tolerance, stale triggers and fallback | Site editor proposes, trainer checks at the station |
| Lesson version | Procedure revision, ordered step IDs, preconditions, allowed actions, hint ladder, evidence rule, accessibility equivalent, reviewer | Publisher signs off on a frozen preview |
| Attempt | Assignment, pseudonymous learner, version, step, mode, ordered event IDs, retries, observed response, hint count | Append by authorized session, idempotent replay after reconnect |
| Decision | Attempt, rule revision or named reviewer, evidence references, outcome, reason, override and revocation history | Rule engine for digital checks, designated reviewer for physical performance |

Keep authoring, delivery and evaluation separate. The existing [saved Ask route](../../server/scene_agent/routes.ts) needs editor access. Do not give that token to learners. Create a short-lived grant for a sanitized assignment projection. Restrict reads to one organization, lesson version, learner and approved resources. A lesson link locates a destination and still needs authentication. A pairing QR signs in a device. Neither should grant the other's authority.

Proposed read tools `lesson_step`, `explain_evidence` and `request_hint` should expose the current objective, allowed observations and released hints. Do not expose hidden answers, peer records, nearby rooms or raw files. Treat procedure text, labels, course content and model responses as untrusted data. Put draft, publish, submit-attempt and sign-off behind separate authenticated operations with explicit previews and version checks. Keep the current facts MCP read-only. Block transmission to an unapproved model provider. Retain minimal event data, make raw images opt-in, define deletion windows and invalidate links when the underlying share is withdrawn.

A step can be ready, attempted, awaiting evidence, awaiting a reviewer, complete or superseded. If tracking is lost, the user can continue reading but spatial checks pause. If the source, placement or authorization changes, stop pending work, recheck permission before releasing results and withhold obsolete feedback. A false match gets a correction proposal. Publish it only after review and keep the attempt attached to its original evidence. The [rescan guide](../../src/capture/rescan-guide.ts) already models fresh observations and tracking interruptions. Reuse those signals to decide when to ask for another view.

## Product and integration sequence

| Phase | Deliverable | Release evidence |
|---|---|---|
| P0 · Now | Existing-reader practice, inventory arithmetic, opt-in comparisons, evaluation by turn and by whole conversation. | Repeated scoped requests, stale answer rejection, partial lists, photo-only cases, blocked cross-Place attempts and false readiness. |
| P0 · Instructor pilot | Import one checklist, cite every line, bind a few objects, preview correct and incorrect paths, approve and publish an immutable version. | A trainer can find every rule in the source and correct a wrong object. A superseded step cannot receive credit. |
| P1 · Learner delivery | Assignment-only link with account return, browser rehearsal, guided attempt, interruption, retry and review queue. | Deny cross-learner and expired links. Test offline replay, revoked access, keyboard-only use, captions and device handoff. |
| P1 · Demonstrate transfer | Hide hints, change rooms, change the object family, compare with a conventional illustrated checklist and repeat after a delay. | Report independent performance, hint rate, wrong decisions, reviewer disagreement, completion time and retained skill. |
| Later · Integration | Embed the reviewed experience in a customer portal or LMS. Add classroom help requests, host handoff and rejoin only for demonstrated demand. | Verify assignment launches and delivery acknowledgments with a real partner sandbox. Preserve independent records when an instructor demonstrates. |

For institutions, evaluate [LTI 1.3 and LTI Advantage](https://www.1edtech.org/standards/lti) for authenticated launch, deep links and permitted grade services. Use [xAPI](https://github.com/adlnet/xAPI-Spec) for activity records where the buyer has a learning record store. Require explicit approval before returning a grade. Neither integration is implemented or assumed to be used by EducationXR. For startups, an authenticated deep link, versioned checklist and consented support summary should precede LMS work. For individual creators, keep reusable scenes private and make the next attempt start from the last approved reference.

## Decide whether to expand

Compare an illustrated checklist with the coach using equivalent tasks, randomized order, new stations and blinded instructor review. Start with a small usability pilot, then size a transfer study from observed variation. Score correct unassisted decisions, appropriate abstentions and false passes separately. Record who requested a hint. Do not claim learning from completion rate. Block any sign-off path that accepts a model claim alone or exposes another person's records.

For the assistant, separately freeze unfamiliar domains, user wording, artifacts and missing evidence before tuning. Grade both turns and each requested subtask, including corrections. Compare the same raw outputs before and after validation. Distinguish filter damage from bad model output and missing sensor context. Repeat with multiple model generations, independent human review and at least one held-out language before making reliability claims.

Test commercial viability per active station. Calculate time saved from fewer handoff mistakes and supervisor minutes, subtract authoring, verification, storage, inference and support. Interview owners after a second procedure update. Favor site pricing for shared stations, an embedded product plan for startup onboarding and private reusable templates for individuals. Delay custom physics, open-ended Unity authoring and synchronous multiplayer until they beat a simpler reference walkthrough for a buyer's measured task.

## December 20 simulator evidence

We ran two rounds of independently authored synthetic conversations through the linked Companion Hub with Qwen3.5 4B. Each round compared an original code path with one local candidate on identical inputs. A separate agent graded shuffled, deduplicated responses using frozen criteria. Each script had ten initial questions and ten follow-ups. Each follow-up used that build's own answer. Scores below are counts out of 20. They list useful, incomplete and unsupported replies in that order.

| Round and task | Original | Candidate | Candidate conversations useful on both turns |
|---|---|---|---|
| First · counter staff | 3 / 12 / 5 | 3 / 14 / 3 | 0 of 10 |
| First · garden illustration | 3 / 11 / 6 | 3 / 13 / 4 | 0 of 10 |
| Second · startup product demo | 3 / 12 / 5 | 5 / 12 / 3 | 1 of 10 |
| Second · gift wrapping class | 5 / 12 / 3 | 7 / 9 / 4 | 3 of 10 |

The second candidate added support for kit ratios, grouped requirements, clearer scope and training prompts. Compare the two columns within each row. The second round used new tasks, so the two rounds do not form a single learning curve. A matched run of the startup task on the same code with a 9B model gave 2 useful, 11 incomplete and 7 unsupported replies. During part of testing both models shared the pool, so these timings do not establish a speed difference.

**The main loss is at the boundary between evidence and explanation.** In the second round the candidate replaced 16 responses. Eight replacements lost an answer graded useful and four prevented an unsupported answer. A useful rating under the supplied task rubric does not establish that every underlying object was verified. Preserve correct arithmetic while describing it as conditional on distinct sightings. Separate suggested actions from claims that someone performed them. Keep the evidence checks and test recovery of supported parts.

The earlier Stop-Motion Harbor replay rose from 3 to 17 useful answers on familiar inputs when revised rules processed archived model replies. Those questions influenced development. The later check against claiming a training pass was added after the second blind round. It has regression coverage only. These are single-generation, machine-graded tests of the text path. They did not exercise the new previous-view transport, actual imagery, audio, people learning skills or hardware.
