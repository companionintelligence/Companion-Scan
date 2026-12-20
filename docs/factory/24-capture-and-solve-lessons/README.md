# Wave 24: Lessons from other scanners, for capture and solve

> **Comparing reconstructions.** Use [the reconstruction review](../../testing/RECONSTRUCTION_REVIEW.md) to compare outputs from [repeatable virtual capture paths](../../../tests/unit/server/virtual_scan_paths.test.ts).

Planned on 2026-11-29 from two comparisons the owner asked for that day. Rebased onto main at `f5d7215` on 2026-11-30.

That rebase moved one topic out of this wave. Main's wave 23 ([`23-roomplan-capture`](../23-roomplan-capture/README.md),
#339) plans RoomPlan on the iPhone, a DXF for floor plans drawn from planes, and a tape-measure accuracy check. This
wave drafted RoomPlan tickets of its own and dropped them in favour of that wave.

**The projects compared:**
- [Scan3D](https://github.com/danchar12138/scan3d-windows) (MIT), read at `ba2def0`. It is a Windows pipeline that runs
  Spirula Studio and COLMAP behind a local web UI.
- The [Canvas Scan to SketchUp](https://sketchup.trimble.com/en/blog/article/canvas-s-scan-to-sketchup-save-hours-of-measuring-and-modeling-so-you-can-jump-straight-to-design)
  service.
- Apple RoomPlan, through [Laan Labs' post](https://labs.laan.com/blogs/semantic-geometry-apple-roomplan).
- Meta's [Spatial Scanner sample](https://github.com/meta-quest/Meta-Spatial-SDK-Samples/tree/main/Showcases/meta_spatial_scanner)
  (MIT), read at `822f4d1`.
- [Splatify-Anything](https://github.com/KuoFengYuan/splatify-anything), read at `d8b5984`. It has been PolyForm
  Noncommercial since 2026-09-30, and is Apache-2.0 up to `d5d8e31`.
- [ScanTo3D](https://github.com/ElizaBackrooms/ScanTo3D), read at `3acf2f6`. It has no licence.

**What we have that they don't:** only Companion Scan spans many devices, a solve server, an editor and an agent API.

**What they did better.** Each of them finished one platform, and the best of them measured what it did. At planning
time (`f6d8bff`, checked again at `f5d7215`):

- **Device runs.** Outside the Unity Quest app, our target docs recorded no verified capture on any device. The one
  exception was 8th Wall in Chrome on an XREAL Beam Pro, which worked intermittently.
- **Splat quality.** Splat runs recorded no quality score. Brush ran its evaluation, but the manifest stored only time,
  Gaussian count and file size.
- **Tool runs.** `runWithDeadline` (`server/run_with_deadline.ts`) killed a tool only when its deadline passed, and only
  the process it started, not that process's children. Nothing noticed a tool that had stopped printing.
- **Reruns.** Every job rerun repeated all its work, even when nothing had changed.
- **Drift.** Keyframes carried no anchors, so ARKit's and ARCore's later drift corrections were lost.
- **Frame quality.** Only the iOS app estimated motion blur (`motionBlurPx`), so only its frames passed through the
  existing blur gate. Web and Android keyframes had no check for blur or tracking at capture time.
- **Depth.** Depth from opt-in builds was stored (`kf-NNNNN.depth`, `server/keyframe_depth.ts`), but no trainer read it.
- **Coverage.** No answer showed, after a solve, where a scan was too thin, or where to stand to fix it.
- **Masks.** Hands and passers-by trained into splats, with no masks.
- **Measured lengths.** There was no way to enter a length a person had measured. Main's wave 23 (0007) plans the
  tape-measure check for RoomPlan and ARKit planes.

## Tickets

| # | Ticket | Area | Depends on | Status |
|---|---|---|---|---|
| 0001 | [One primary capture client per device class](0001-primary-capture-clients-adr.md) | ADR for the owner | None | planned |
| 0002 | [A quality score on every splat](0002-splat-quality-scores.md) | Server | None | planned |
| 0003 | [Benchmark the splat defaults on our own scans](0003-splat-default-benchmarks.md) | Server script, docs | 0002 | planned |
| 0004 | [A no-output watchdog and whole-tree kill for tool runs](0004-tool-run-watchdog.md) | Server | None | planned |
| 0005 | [Skip a job whose inputs, settings and tool are unchanged](0005-job-fingerprints.md) | Server | None | planned |
| 0006 | [Anchor every keyframe, and use the corrected poses](0006-keyframe-anchors.md) | iOS and Android apps, server | None to build; 0002 and 0003 before a default changes | planned |
| 0007 | [A capture-time gate for live keyframes](0007-capture-frame-gate.md) | Scanner | None to build; 0002 and 0003 before the hard skip is on | planned |
| 0008 | [Device depth in splat training](0008-depth-in-splat-training.md) | Server | 0002, 0003 | planned |
| 0009 | [Coverage after the solve, and where to rescan](0009-post-solve-coverage.md) | Server, editor | None | planned |
| 0010 | [Mask hands and passers-by in splat training](0010-training-masks.md) | Server | 0002, 0003; step 2 also the owner's yes to SAM 2.1 | planned |
| 0011 | [A measured length overrides the scan, and a plan accuracy check](0011-measured-dimensions.md) | Editor, server, docs | None | planned |
| 0012 | [Docs that disagree with the code](0012-docs-match-code.md) | Docs | None | planned |

## Order and parallel work

**Start with:** 0001 (the owner's decision), 0002 (which the measurement tickets need), and 0004 and 0012 (small and
independent).

**What depends on what:**
- **0003** measures with 0002's scores. It sets the "before" figures that 0006, 0007, 0008 and 0010 are judged against.
- **0008 and 0010** both change the splat dataset builder (`server/splat/splat_train_dataset.ts`) and the trainer
  drivers, so they land one at a time.
- **0004 and 0005** both edit the seven runner files (the trainer drivers, COLMAP, LingBot-Map, the floor plan and
  panoptic), so they land one at a time.
  - 0004 changes `server/run_with_deadline.ts` and `server/subprocess.ts`.
  - Only 0005 touches the job pump in `server/main.ts`. `world-hand-over` covers that file, so 0005 runs its check.
- **0005's `splat-train` fingerprint** must cover every training input. 0008 adds depth maps and 0010 adds masks, so
  whichever of them lands after 0005 adds its input to the fingerprint.
- **If Brush gives no scores** (0002's open question), 0003's Brush variants compare only time, Gaussian count and
  size, and are marked not measured.
- **0006 and 0007** both edit `ScanARRenderer.java`, the `/sessions/:id/finalize` route and `FinalizeSessionPayload`,
  so they land one at a time.
  - 0007 also edits `src/main.ts`.
  - 0006 also edits `ScanARPlugin.swift`, `src/ar/native-bridge.ts`, `src/ar/native.ts` and `src/ar/provider.ts`. Main's
    wave 23 iOS room plugin (23/0002) edits `ScanARPlugin.swift` too, so whichever lands second rebases.

**Ties to other waves.** Each ticket takes whatever has landed, and falls back as it says:
- **0009** draws its marks on the room map wherever wave 21's 0005 left the schematic map.
- **0011:**
  - shares `minAreaRect` with wave 21's 0003, and whichever lands first adds it to `src/shared/plan-geometry.ts`;
  - extends wave 21's `measure` tool, if it has landed;
  - runs main's wave 23 accuracy check (23/0007) on the runtimes that check does not cover.

**Shared files.** Each conflict in these is an append:
- `src/world/manifests.ts`: 0002, 0004, 0005, 0008, 0010;
- `docs/pipelines/splat-train.md`;
- `docs/factory/atlas.html`.

## Design pinned for the whole wave

- **Reuse first** ([ADR 0001](../../adr/0001-reuse-existing-domain-model.md)).
  - A new field extends what already exists:
    - `PipelineManifestBase` and `SplatTrainManifest` (`src/world/manifests.ts`);
    - `KeyframeRecord` (`server/splat/splat_train_dataset.ts`);
    - `FloorPlanFile` and `EditPatch` (`src/world/types.ts`).
  - A choice made for one run goes in the job's `payload`, not a new environment variable. A new setting is added only
    when no payload can carry it, and its ticket says why.
  - Every tool run goes through `runWithDeadline`. No ticket adds a second way to start a process.
  - A figure that reaches the agent MCP uses main's answer contract (`server/agent_mcp/answer_contract.ts`, #334).
- **Measure, then change a default.** This follows Scan3D's rule that every default is backed by numbers.
  - A ticket that may change quality (0006, 0007, 0008 and 0010) reports 0002's scores before and after, on 0003's
    corpus.
  - A default changes only when the after figures win. A change that loses is written up in
    `docs/benchmarks/splat-train.md` and stays off.
  - The corpus is the owner's own scans, kept local and git-ignored. Never commit scan data, frames or screenshots.
- **What the comparisons measured.** Each ticket cites only what applies to it.
  - From Scan3D's `docs/benchmarks.md`:
    - With 44 of its 63 photos blurred, Scan3D scored 25.01 dB, against 27.16 for the sharp set.
    - Dropping the 15 blurriest scored 20.01 dB. Deblurring and sharpening both did worse too.
    - Halving the photo density cost 1.1 dB, and a quarter of it cost 6.6 dB.
    - 2M Gaussians at 30k steps gave the same PSNR as 1M at 15k, with better SSIM (.817 against .792) and LPIPS (.183
      against .228).
    - The High preset took twice as long for the same score.
    - A RoMa dense seed cost 0.6 to 1.3 dB. A normal prior gained 0.19 dB. SAM 2.1 with Grounding DINO matched SAM 3.
  - From Splatify-Anything's guides:
    - an ARAnchor on each keyframe, read back at stop, corrected poses by a median of 38 mm;
    - a depth loss cut the share of pixels more than 5% wrong from 29% to 8%.

  These are other projects' numbers, on their scenes. Ours are measured again.
- **Licences.**
  - Scan3D is MIT: its code may be translated, keeping its notice in the module header and adding a row to
    `THIRD_PARTY.md`'s "Not in any manifest" table.
  - Splatify-Anything: ideas only, and never code after `d5d8e31`.
  - Meta's sample: ideas only. Its file headers contradict its MIT licence file.
  - ScanTo3D: nothing.
  - Spirula Studio is GPL-3.0: run it only as a separate program, as `server/splat/spirula_train.ts` does.
  - SAM 3, and DINOv3 with RoMa through it, carry restrictive terms: do not adopt them.
- **Downloads and GPU time need the owner's yes.**
  - Model weights, such as SAM 2.1 for 0010, are fetched only after the owner agrees. Name the file, its source, size
    and licence first.
  - Runs on beta-glass need the owner's go-ahead too. Its RTX 3070 (8 GB) is shared with Grounding DINO and Ollama.
- **Honest records.** A run that could not measure something records why in its manifest, instead of a number, as
  `splat_quality.ts` and the skip contract already do.

## Found but deferred

- **RoomPlan, the DXF for plans drawn from planes, and the tape-measure check** belong to main's wave 23
  (`23-roomplan-capture`).
- **A collision mesh beside the splat.** This needs the owner to choose between two sources:
  - COLMAP's dense mesh, which is CUDA-only and took about 29 minutes per scene in Scan3D's runs;
  - the meshes devices already give: Quest room meshes and ARKit meshes.
- **The Unity Quest app.** These belong to `companion-unity`, not this repository:
  - placing boxes from the new depth maps instead of a distance guessed from their size;
  - stamping `native-metric` (wave 21's decision 1);
  - keeping one frame in flight, as Meta's sample does.
- **Trainer techniques from Splatify-Anything for SplatKit:** a memory plan before training, banded backward passes,
  SIMD-group gradient sums, and the PPISP exposure model. They need a separate study, using only its Apache-2.0
  snapshot (`d5d8e31`).
- **Meta sample lessons for `meta/`.** These wait on 0001: the Spatial SDK app may not stay a primary client.
- **Export presets and a per-scan `report.json`**, as Scan3D writes them. Scan3D's LAN pairing token is not needed,
  because we serve over Tailscale with member tokens.

## Atlas

This wave's atlas pass adds:
- a wave card;
- planned diffs on:
  - "AR provider abstraction" (0001);
  - "Keyframe streaming" (0006, 0007);
  - "Floor plan from a LingBot-Map cloud" (0011);
  - "Gaussian-splat training" (0002, 0003, 0008, 0010);
  - `/worlds/:slug/jobs` (0004, 0005);
  - "Splat &amp; detection overlays" (0009).

Every diff is marked planned.

## Decisions for the owner

1. **Which client is primary on each device class (0001).** Until this is decided, every client is kept and none is
   retired.
2. **Downloading SAM 2.1 (0010).** It is Apache-2.0. Scan3D's copy was about 430 MB. The exact file depends on which
   SAM 2.1 variant is chosen, and 0010's ask names it.
3. **A newer Spirula release.** 0008 relies on `--load-depths` and 0010 on `--load-masks`. Scan3D used both on Spirula
   v2026.11.12, and the release our setup docs install is v2026.8.28. If ours lacks either flag, both tickets need the
   same upgrade. That is one decision: the owner's OK, and a sha256 checked against the release page.
4. **GPU time on beta-glass** for 0003's corpus runs.
5. **Whether a measured length a person types may override a scanned one (0011).** 0011 proposes yes, labelled as
   measured by a person.
