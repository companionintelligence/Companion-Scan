# Where did I put it?

**A two-week launch plan for Companion Scan 0.2.5.** Start with an object someone wants to find. Show how to check the result. Only then introduce the option to give an assistant access to a saved Place.

[14 post drafts](social.json) · [Video production and source files](../../video/campaign/README.md) · [Walkthrough](../product/SCAN_A_ROOM.md) · [Agent setup](../operations/AGENT_MCP.md) · [Store gates](README.md)

## The films

| Film | Who it helps | Opening question | What the viewer should try |
| --- | --- | --- | --- |
| A night for stargazing | Home users, classrooms and shared spaces | Where’s the telescope? | Open **Find a tag** and choose an object. A highlight shows where it was recorded. [Find tests](../../tests/mock-rescan-guide.spec.ts) |
| Moving the studio | Small teams and creators | What did I tag at my desk? | Ask, inspect two uncertain matches and select **Find monitor**. Check the real desk before counting. This is a scripted response. [Rehearsals](../../tests/mock-companion-rehearsal.spec.ts) |
| One room for one week | Technical founders and operations leads | Can my assistant see just the studio? | Choose a studio-only Place, leave storage out, set seven days and check the scope. Show setup for Claude, OpenClaw or Hermes. [Access checks](../../tests/unit/server/agent_mcp_keys.test.ts) |

Each film runs 15 seconds in portrait and landscape. Use portrait for vertical feeds, landscape for desktop posts and walkthrough pages. Pick a single opening still that shows the object or permission choice. Use the matching caption track and review how it sits against the on-screen words with sound off. Include the alt text from the draft. Keep “Sample scene” visible. Preserve the bottom company signature on the final frame.

## Launch sequence

| When | Work | Decision |
| --- | --- | --- |
| D−7 to D−3 | Product tests a fresh install and an in-place upgrade. Creative checks the on-screen actions, voice, captions and usage rights. Web checks the landing page in a signed-out browser and on a phone. | Hold any film without permission evidence for camera stills, UI, artwork and voice. Keep private rooms, credentials and invitation codes out. |
| D−2 to D−1 | Support rehearses questions about location, server choice, object accuracy and agent access. Verify the destination account in the composer. Open the regional listing, install and save a sample room. | D0 is the first staffed day after an approved release can actually be downloaded and the matching creative is cleared. Do not schedule against a review estimate. |
| D0 to D3 | Lead with the telescope on Instagram and the desk on YouTube. Follow with the team move on Facebook and the search on X and TikTok. Invite questions on Threads. | Check the first-hour comments. Replace any unclear link before cross-posting. |
| D4 to D9 | Publish the MCP example after a grant, denial outside the selected Place, expiry and revocation have been verified on the candidate. Mix in a second desk hook and a classroom search. | If access setup is delayed, hold that film and answer setup questions with the documented prerequisites. |
| D10 to D13 | Use the landscape desk cut on a verified company LinkedIn page. Run the telescope Short. Compare each network with its own recent posts and report results. | Keep only the winning hook for a new 30-second tutorial. Collect an example request with permission before filming another space. |

Times in the draft are Pacific test windows. Recheck timing and existing posts before scheduling. If only one store clears, name that exact platform in the follow-up link. Keep other downloads off the CTA until verified. The proposed posts use the [product landing page](https://ci.computer/scan). Verify bio and profile destinations separately. Keep Quest distribution on hold. Use the PICO practice-room flow only after runtime checks. Never use these composites as store screenshots.

## Measure and respond

- Review completion, saves per 1,000 views and tagged landing visits at 24 and 72 hours. Compare within a network, format and placement. A profile link is shared across posts. Treat its attribution as directional.
- For a second test on the same network, keep the audience, posting hour and cut fixed. Change the first question only. A proposed decision rule is at least 1,000 starts per variant and a 15% relative lift in completion with no drop in landing visits per 1,000 starts. With less evidence, report the counts and repeat.
- Use aggregate link and store reports. Report sample-to-save conversion only where a separate consented measurement exists. Never use optional error reporting as growth analytics.
- Pause the affected posts for an unavailable download, an account-isolation issue or failed saves. Link support to the affected platform and collect build number and a description. Never ask for a pairing code, room photos or an agent key in public.

### Reply examples

**Can I find something that moved?** “The tag points to the recorded position. Check the date, then scan the area again if the object moved.”

**Does this need a server?** “Choose a compatible Companion-hosted or self-hosted server. Check the address before you scan. Ask and 3D processing depend on the services available there.”

**Can the assistant see every room?** “A grant covers the selected Place, including future scans during its lifetime. Use separate Places for rooms you want to keep apart. Revoking access stops future requests. Previously shared copies may remain with the recipient.” [Access guide](../operations/AGENT_MCP.md)

**Do I have to share location?** “You can walk and save without it. If enabled, coordinates can be included in the saved room. See [location during a walk](location-behavior.md).”

## Prepare the calendar

From the repository root run `node scripts/release/campaign.mjs ../scan-campaign.csv`. The [offline exporter](../../scripts/release/campaign.mjs) checks proposed windows, edit names and formats against the production plan. It produces review rows with video and caption filenames, tracked links and draft copy. Use a new filename each time. The CSV has relative days and no publication dates. It cannot schedule a post. [Calendar tests](../../tests/unit/node/release_rehearsal.test.ts)
