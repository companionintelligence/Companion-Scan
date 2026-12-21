# Studio move and Telescope

[Edit lists](edits.json) for two private product previews, each composed separately for 1920 × 1080 and 1080 × 1920. The December 20 review renders used this copy and timing. This directory holds source only.

| Edit | Runtime at 30 fps | Story |
| --- | --- | --- |
| desk-check | 35 s · 1,050 frames | Start with the moving-day inventory. Ask about the desk, expand evidence and check the monitor. Show the headset and server, choose the studio for agent access, then remember the mic. |
| window-seat | 18.6 s · 558 frames | Open with a missing telescope. Show the room, tap **Find a tag**, pick the telescope and check the match at the window. |

The [original product film](../storyboard.json) remains a separate project. Its nine shot IDs require both desktop and mobile PNGs. All 18 were absent at handoff. The existing files in [shots](../assets/shots/) belong to an earlier edit. These previews do not complete that storyboard or its narration. Keep using the [original workflow](../README.md) for that film.

## Check or export the edits

Use Node 24 and set `CI_COMMON_ROOT` to the CI-Common checkout with `packages/video-kit/src/promo.ts`. Alternatively set `CI_WORKSPACE` to its parent. From the Scan repo root run

```sh
node video/promos/check.mjs
out=$(mktemp -d)
node video/promos/check.mjs --out "$out"
```

The [check](check.mjs) runs CI-Common’s `compilePromo` and `promoCaptions` and reports coverage for the separate storyboard. It uses virtual scene dimensions and needs no media. The export produces a plan and English WebVTT per edit, plus a combined `edits.json` for the private review renderer. This is a timeline check. It does not render pictures, run a model or check asset rights.

The `headline` is on-screen copy. The `text` is captioned speech, with an optional `read` for pronunciation. Each `cue` is the measured start and end in seconds for the original take. Remeasure after any change to speech or timing. The `score` names the Studio arrangement. Keep the raw app icon and the company signature at the bottom of the end card.

## Render with the private production package

1. Work in a copy of the December 20 Scan media package. Set `MEDIA` to that copy. The package contains the custom compositor, source capture scripts, audio stems and review player. It needs the earlier Scan campaign’s camera, masks, device geometry and Metal renderer. Set `SCAN_PREV` to that campaign’s revision folder. Set `SCAN_ROOT`, `CI_COMMON_ROOT` and `CI_BRAND_ROOT` to their respective checkouts.
2. Copy the **exported** adapter with `cp "$out/edits.json" "$MEDIA/src/edits.json"`. From the package run `bash src/build.sh full` on a Mac with FFmpeg, VideoToolbox, Chrome, the campaign Python environment and cached Kokoro models. The full build captures fixture screens, records new dialogue, builds the score, masters the audio, renders both layouts, and checks playback. The renderer reads voice, trim and speed defaults from its own `src/prepare.mjs`. Keep those settings in sync with any changes here.
3. For the unchanged edit, `bash src/build.sh cached` uses the retained captures and takes. Use `bash src/build.sh check` to decode existing movies, measure audio, rebuild posters and verify captions and chapter navigation. Review new frames, fresh timings and rights before any public use.

## Provenance and limits

- Scan `b994b45b` supplied the browser UI. The capture used synthetic rooms, an XR8 fixture, a scripted desk reply, and sample Place permissions. See the [conversation rehearsal](../../tests/mock-companion-rehearsal.spec.ts), [local tag picker](../../src/agents/live-tag-picker.ts) and [agent page test](../../tests/mock-agents-page-app-server.spec.ts). The [scoped client list](../../src/agents/agents-page.ts) excludes ChatGPT. The narration names Claude, OpenClaw and Hermes.
- The earlier Scan campaign supplied Poly Haven environments, a Blender office, detector masks, test-harness headset panels, original server and headset illustrations and react-3d-mockups phone and laptop geometry. The displays show staged actions. No physical scan, live model or MCP connection was tested for these films.
- CI-Common `9e4e3462` supplied the promo timeline, subtitles and loudness tools. CI-Brand-Studio `015c7d1f` supplied copy checks, offline Kokoro narration, the procedural scores, mastering and export checks. The media package records the remaining release rights review for footage, interface artwork and voice.
