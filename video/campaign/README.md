# Companion Scan campaign

Three 15-second previews for editorial review. Each story comes in 1920 × 1080 and 1080 × 1920 at 30 fps. The on-screen words follow the narration, so the story also works with sound off. The end card points to [Companion Scan](https://ci.computer/scan). The app mark and bottom company signature come from the existing brand kit.

| Story | What to check | Filename stem |
| --- | --- | --- |
| Moving the studio | Ask about the desk. Verify that both labels show uncertainty, then find the monitor. | `desk-list` |
| A night for stargazing | Open **Find a tag**, select the telescope, then check its highlight by the window. | `window-seat` |
| One room for one week | Select the Design studio Place, leave Storage room out, and show seven-day read access. The example shows Claude, OpenClaw and Hermes via MCP. | `one-room` |

Append `-landscape.mp4` or `-portrait.mp4` to a stem. The older `window-seat` edit in [promos](../promos/README.md) is 18.6 seconds. **Use a new output directory** to keep it separate.

## Run the editorial checks

From the Scan root, use Node 26.13 or newer. No media, network, services or org packages are required for these two commands.

```sh
node video/campaign/plan.mjs
node --test video/campaign/plan.test.mjs
```

[The edit list](edits.json) specifies shot ID, plate, onscreen words, frames and optional pronunciation. The tests guard the evidence matched to each shot, the two-line layout, spoken overrides, scoped clients, early availability claims and the closing CTA. Artwork or layout changes require a fresh visual review.

## Produce all six previews locally

The inputs are private. Keep exports out of the repo. Set the four paths below to existing checkouts, the reviewed December 20 media package’s `inputs` directory, and a dedicated output folder. The previous Metal project, device geometry, personal scans and physical devices are unnecessary.

```sh
export CI_COMMON_ROOT=/path/to/CI-Common
export CI_BRAND_ROOT=/path/to/CI-Brand-Studio
export SCAN_PLATES=/path/to/media/inputs
export SCAN_FILMS=/path/to/new-output-folder
mkdir -p "$SCAN_FILMS"
npm install --prefix "$SCAN_FILMS" --no-save --ignore-scripts --no-audit --no-fund @napi-rs/canvas@0.1.80
node video/campaign/build.mjs preflight
node video/campaign/build.mjs all
```

The Scan checkout needs its usual Vite and Playwright dependencies and the Playwright Chromium binary. Install Chrome for final playback checks. Use FFmpeg with VideoToolbox or set `SCAN_CPU=1` for libx264. The production environment needs ffprobe, Python 3 with NumPy, and Brand Studio’s cached offline Kokoro voice environment with eSpeak and the Lily, Alice and Emma voices. Set `CI_VIDEO_KOKORO_HOME` if the environment is outside `~/.cache/ci-video-kit/kokoro`. Preflight checks executables, imports and the exact six [plate hashes](plates.json). Only the actual build verifies the models and encoders.

| Command after `node video/campaign/build.mjs` | Result |
| --- | --- |
| `capture` | Fresh access, client, question, evidence, tag menu and picker close-ups. Playwright runs an isolated profile against a loopback Vite server. The fixture intercepts API calls and rejects off-origin requests. |
| `audio` | CI-Common plans the timeline and captions. Brand Studio checks copy, synthesizes dialogue, composes a score and masters the mix. |
| `proof` | One five-shot contact sheet per story and format. Check crop edges and tap positions against the actual controls. |
| `render` | Rebuild all six movies with existing screenshots and audio, then run `check`. |
| `check` | Verify plans, audio hashes, captions, formats, loudness, complete decodes, posters and playback. Generate the gallery and review manifest. |
| `recheck` | Compare all seven rendered UI crops against a second capture. Run `SCAN_FILMS="$SCAN_RECHECK" node video/campaign/build.mjs capture` with `SCAN_RECHECK` set to a fresh subdirectory of the original `SCAN_FILMS`, then run `recheck` with the original `SCAN_FILMS`. Use the same Chromium and fonts for both. |
| `all` | Capture, record, compose, encode and check in order. This replaces generated files in the chosen output folder. |

Open `index.html` in the export folder. Use the title buttons and aspect toggles, click a line to jump to that shot, and inspect the proof sheets. SRT and WebVTT sidecars are provided for transcripts and accessibility. Review the platform preview with automatic captions disabled to avoid doubling the on-screen words. The review kit includes source-dependent files under `work/`. Keep those private.

## Publication checks

- The camera views are four retained mock-walk stills from the earlier staged Blender studio and Poly Haven Glasshouse environments. The control panels are newly captured from Scan. The in-app Ask answer is scripted. The search and selection actions run in a browser fixture. No live agent connected, private key was issued or physical scan was recorded.
- The selected Place includes current and future scans while the read grant remains valid. A single Place can contain multiple rooms. Keep this example to a studio-only Place, use the demonstrated access mode and avoid claiming the scoped setup supports ChatGPT.
- Inspect `qa/manifest.json` for per-file hashes, 450-frame counts, BT.709 video, AAC levels, UI capture revision and sources awaiting rights confirmation. `qa/playback.json` records headless Chrome playback at two viewport sizes. File decoding and displayed frames are separate checks.
- Check physical behavior and the release build against the walkthroughs before public use. Confirm sample and interface rights, brand artwork and synthetic voice permissions. Confirm the campaign link and each publishing account. The build writes review files locally and never posts, schedules or submits them.
