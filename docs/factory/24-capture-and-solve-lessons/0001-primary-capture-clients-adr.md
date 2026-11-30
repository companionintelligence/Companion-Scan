> **Type:** Docs (an ADR for the owner to decide)
> **Wave:** 24-capture-and-solve-lessons
> **Branch:** `docs/adr-primary-capture-clients`
> **Commit style:** `docs(adr): summary`
> **Design:** this ticket is the spec
> **Dependencies:** None

## Goal

Write an ADR, with status Proposed, that names one primary capture client per device class, with the evidence for
each choice. The owner then decides.

Every project in the 2026-11-29 comparison had finished one platform. At planning time Companion Scan had about ten
capture clients, and outside the Unity Quest app the target docs recorded no verified capture on any device. The ADR is
where the owner picks what to finish first.

## Non-goals

- Do not delete, disable or stop building any client. "Parked" means kept, built and documented, but not tested or
  given new features until the owner says so.
- Do not change code, CI workflows or release channels.
- Do not decide for the owner. The ADR stays Proposed until the owner accepts it in their own words, and those words are
  quoted in it.
- Do not edit the Unity repositories. The ADR may name `companion-unity`'s Scan app as a primary client, but its docs
  are that repository's.

## Pinned conventions

- **ADR form.** Copy `docs/adr/0000-adr-template.md`.
  - The number is the next free one when the ADR is written. At planning time, ADR 0018 was taken by the architecture
    review's branch, so this is probably 0019. Check both main and the open branches.
  - The title is "One primary capture client per device class".
  - `scripts/factory/factory.sh adr new` counts only local files, so check the number it picks.
- **What "primary" means.** A primary client has a device checklist in `docs/testing/`, gets new capture features
  first, and must pass one full run. The run is:
  1. capture on the device;
  2. upload;
  3. a solve;
  4. open in the editor;
  5. one answer from the agent MCP.

  Its target page records the run in the docs' own words for verified (`docs/targets/README.md`, lines 8 to 12).
- **The evidence table** has one row per device class. For each: the clients, each client's status in the target
  docs' words, the reason, and the proposed primary. Cite the target pages:
  - `docs/targets/ios.md`, `android-arcore.md`, `web-8thwall.md`, `web-webxr.md`, `meta-quest.md`, `xreal-aura.md`
    and `pico.md`;
  - `docs/operations/AR_DEVICE_SUPPORT.md`;
  - `desktop/README.md`.
- **The proposal** to put to the owner, with each line's reason in the ADR:

  | Device class | Proposed primary | Parked | Reason |
  |---|---|---|---|
  | Quest 3 / 3S | The Unity app (`companion-unity`, Scan) | The Spatial SDK app (`meta/`); WebXR scene mode | The Unity app is the only client that has captured on the headset (the owner's scans of 2026-11-29, and the depth build of 2026-11-30). `meta/` builds but has never run on a headset. Scene mode has run only in the emulator |
  | iPhone | The iOS app (Capacitor and ScanAR, ARKit) | Safari with 8th Wall | It records metric poses, lens and exposure, and RoomPlan can join it (main's wave 23, `23-roomplan-capture`). Niantic can end the 8th Wall licence at five days' notice, and its hosted services stop on 2027-02-28 (ADR 0017) |
  | Android phone or tablet | The Android app (Capacitor and ScanAR, ARCore) | Chrome with 8th Wall | ARCore gives metric poses, planes and depth. Chrome WebXR stays as the fallback it already is |
  | iPad | None yet | Safari with 8th Wall | The iOS app is iPhone-only. An open question for the owner |
  | XREAL Aura | None yet | The WebXR-only APK; the Android XR probe | No capture has worked: the app's web view has no WebXR, and camera access is not established |
  | PICO 4 Pro | Not a capture target | The WebXR-only APK | Consumer PICO gives apps no camera frames |
  | Desktop (macOS, Windows, Linux) | The web editor and its Tauri shell, plus the Mac splat solve | — | Desktops do not capture |
  | Vision Pro | Not a target | — | visionOS Safari is immersive-vr only |

- **A second Quest scanner.** `companion-scan-unity` is a separate scanner with its own vision server (Florence-2,
  Grounding DINO, SAM 2). It never talks to the Scan server. The ADR names it and asks the owner whether it is parked,
  merged into `companion-unity`, or kept for a different purpose. It does not decide.
- **On acceptance only**, in the same ticket:
  - `docs/targets/README.md` gains a Primary column;
  - each parked target's page says it is parked and links the ADR;
  - the atlas diff for this ticket flips.

## Before implementation

- `docs/targets/README.md` and every target page listed above.
- `docs/operations/AR_DEVICE_SUPPORT.md`, `docs/operations/PLATFORM_SUPPORT.md` and `mobile/README.md` (the 8th Wall
  licence lines).
- ADRs 0009, 0012, 0013, 0014 and 0017.
- The README and `docs/` of `C:\devel\ci\0-XR\companion-unity` and of `C:\devel\ci\0-XR\CI-XR-Scan-Web-Unity`
  (`companion-scan-unity`). Read only: their main folders hold uncommitted work.
- The memory note on device test targets, and what the owner said about their devices on 2026-11-25. The owner tests
  on an XREAL Aura, a Quest 3, a PICO 4 Pro, an Android tablet and an iOS device.

## Open questions & answers

- Q: Should the iPad get a primary client? — OPEN, for the owner. The choices are to make the iOS app universal (it
  has RoomPlan on LiDAR iPads), or to leave the iPad on Safari until 8th Wall goes.
- Q: What happens to 8th Wall when its hosted services end on 2027-02-28? — A (proposed): the ADR records the date, and
  says that parked clients that depend on it are reviewed before then.
- Q: Who accepts the ADR? — A: the owner, in their own words. The ADR quotes them and gives the date.

## Files impacted

- New: `docs/adr/00NN-one-primary-capture-client-per-device-class.md`.
- Changed:
  - `docs/adr/README.md` (the ADR index);
  - `docs/factory/atlas.html`;
  - on acceptance only, `docs/targets/README.md` and the parked targets' pages.

## Schema required

None.

## Definition of Done

- [ ] The ADR is written with status Proposed. Every row of its evidence table cites a target page.
- [ ] The owner has accepted it, rejected it, or changed it, and their words are quoted in it.
- [ ] On acceptance: the targets index shows each device class's primary, and each parked page says so.

## Tests

- [ ] Every claim in the evidence table matches the status words on the page it cites, checked by reading each one.
- [ ] The docs claim tests still pass. They read the device docs and the atlas.

```
npm run test:device-docs
npm run test:wave
```

## Acceptance Criteria

- [ ] Given the ADR, a reader can tell, for each device the owner tests on, which client to test first and why.
- [ ] Given a parked client, its target page says it is parked and links the ADR, once the ADR is accepted.

## Risks / potential issues

- **Risk:** the Quest primary lives in another repository, so this repository cannot test it.
  — **Mitigation:** the server contract it uses (`/sessions`, `/keyframes`, `/finalize`, `/detect`) is this
  repository's, and its device runs land on the Scan server, where they can be checked.
- **Risk:** parking reads as deleting, and someone removes a client. — **Mitigation:** the ADR defines "parked" in its
  first section, and the Non-goals here forbid removals.
- **Risk:** the evidence goes stale as soon as one device run lands. — **Mitigation:** the table cites the target pages
  rather than copying their statuses into prose, and gives the date it was read.

## Subtasks

1. [ ] Read the target pages and the two Unity repositories' docs, and build the evidence table.
2. [ ] Write the ADR, with status Proposed.
3. [ ] Put it to the owner, and record their answer.
4. [ ] On acceptance, update the targets index, the parked pages and the atlas.
