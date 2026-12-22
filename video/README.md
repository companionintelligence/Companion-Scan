# Companion Scan — product video

## Return to a saved space

The [Scan Library films](library/README.md) follow a studio move, a garden handoff, a café remodel and a separate 3D desk reconstruction. The review plan includes narration, frame timing, sample sources and an offline check for the final exports.

## Release campaign

Start with [three 15-second films](campaign/README.md) for **Ask Companion**, **Find a tag** and **MCP access**. Each has a landscape and a vertical composition with voice, music, captions, a sample-scene label and an end card. Build the local review player and six MP4s with the campaign pipeline. Rights review and device verification remain separate.

Run `node --test video/campaign/plan.test.mjs` from the Scan root to check copy, evidence and timing without any private inputs.

The earlier [Studio move and Telescope](promos/README.md) previews have separate source, timing and compilation checks. Keep the two export folders separate.

## Original product film

The original storyboard targets a **16:9 desktop cut** and a **9:16 mobile cut** of Companion Scan's product video, about
51 seconds, from this repo's own UI. Both are produced from [`storyboard.json`](storyboard.json).

**This storyboard's shots and voice are not recorded yet**: see [The film](#the-film).

The cuts are built **locally, on demand, and are not stored** — there is no GitHub Actions run,
no uploaded artifact, no committed `.mp4`, no release asset. An MP4 is a build output: make one
when you need it, then delete it. What *is* kept is the input — the screenshots under
[`assets/shots/`](assets/shots) and the voiceover under `assets/audio/` — so anyone can render a
cut without booting the stage, and a moved UI shows up as a reviewable image diff.

## Review the screens before recording

1. From the repository root run `npm run test:companion:sim` and open `test-results/companion-sim/review.html`. Use [the 22 rehearsals](../docs/product/SCANNER_REHEARSALS.md) to choose a short task and inspect the question, evidence and highlight states.
2. Compare each shot ID in [the storyboard](storyboard.json) with the files in `assets/shots/`. The existing assets cover an older cut. Check both aspect ratios and review the current [Account](../tests/mock-pair-entry.spec.ts), [camera guide](../tests/mock-rescan-guide.spec.ts) and [editor controls](../tests/mock-editor-panel-reach.spec.ts) before reshooting.
3. Use synthetic Places and labels for rehearsals. Keep sign-in codes, personal accounts and private scans out of shared footage. Label simulated scenes in the production notes. Confirm any device-specific claims with the [device checklist](../docs/testing/SCAN_CONTROLS.md).

## Build the original storyboard

Once the matching shots and audio have been recorded, run this from a CI-Engineering checkout in the same workspace.

```bash
node tools/make-videos.mjs companion-scan
```

It exports this directory from `origin/main`, renders both cuts from the committed shots, and
writes the MP4s to `~/Movies/CI-Product-Videos/companion-scan/` — outside every repo. Takes about
ninety seconds and needs nothing running. `--list` shows every product and its shot count.

The runner resolves `@companionintelligence/video-kit` straight from the CI-Common checkout on
disk, so it needs no npm registry and no token.

## Working on the cut itself

To iterate on a single step — or to re-shoot the screens, which the runner cannot do for this
product yet (it carries no stage recipe, so `--capture` falls back to rendering the committed
shots) — drive `ci-video` directly from this directory:

```bash
npm install
npx playwright install --with-deps chromium
npm run doctor        # verify node / ffmpeg / playwright / hyperframes / fonts

# with the stage running (see below):
npm run capture       # drive the real UI -> assets/shots/*.png (both viewports)
npm run build         # storyboard.json -> build/{landscape,portrait}/index.html
npm run check         # HyperFrames gate: lint, runtime, layout, motion, contrast
npm run render        # -> out/ci-web-xr-scan-landscape.mp4 and out/ci-web-xr-scan-portrait.mp4
```

`npm install` here pulls video-kit from the private package registry and needs a token for it;
the runner above avoids that entirely by reading the package off disk.

## The stage

**One command, from the repo root.** [`scripts/video-stage.mjs`](../scripts/video-stage.mjs)
generates the fixtures, starts the API server on isolated data dirs, creates a Place named
**Demo home** with a living room, a kitchen and an office, blocks until every optimize job is
`done`, and then runs Vite in the foreground. `Ctrl-C` tears both down.

```bash
node scripts/video-stage.mjs                       # Vite :5173, API :8000
# or, when other agents are staging apps at the same time:
VIDEO_PORT=5182 VIDEO_API_PORT=18182 node scripts/video-stage.mjs
```

Then, in this directory:

```bash
APP_URL=https://localhost:5182 npm run capture
```

Use the script rather than starting the servers by hand: the shots expect its Place and room names.

Health-check the stage at `https://localhost:$VIDEO_PORT/health` — Vite proxies it to the API, so
one green response means both servers are up. Knobs: `VIDEO_PORT`, `VIDEO_API_PORT`, `VIDEO_SCANS`
(default 3), `VIDEO_DATA_DIR`.

**Do not point the e2e suite at a stage you are about to shoot from.** `VITE_URL=https://localhost:$VIDEO_PORT
npx playwright test` POSTs real scans into the stage's data, two dozen of them, each rendering
"Error: Scan GLB has no scene graph". `capture.config.mjs` guards the write routes for the *capture*
browser only; it cannot guard another process. Restart the stage before re-shooting: it wipes
`VIDEO_DATA_DIR` on boot.

Three things about the Vite command are load-bearing:

- **`TAILSCALE_HOSTNAME=localhost`** — `vite.config.ts` pins `server.allowedHosts` to a
  Tailscale name (resolved from the Tailscale CLI, falling back to a hard-coded `*.ts.net`
  host). Without the override Vite rejects a `localhost` Host header and every shot captures a
  blocked-request page instead of the app.
- **`--strictPort`** — Vite silently walks to 5174 if 5173 is busy, which would leave capture
  pointed at a dead port.
- **HTTPS, not HTTP** — Vite serves TLS with a self-signed cert when no Tailscale cert is
  present. `baseURL` is `https://localhost:5173`; the kit already sets `ignoreHTTPSErrors`.

**The API is required.** The editor shots read the Place, and the scanner shots need `/infer` to
return detections. Deleting the server does **not** fail the build: video-kit substitutes a branded
"capture pending" slate for any shot whose PNG is missing, so the cut would quietly hollow out
instead.

**No models are needed, though.** `INFERENCE_MODE=mock` selects a colour-blob CV engine that only
needs jimp; `onnxruntime-node` is imported dynamically on the onnx path alone. The camera feed is
still this repo's own 8th Wall mock (`public/test-fixtures/xr8-mock.js`, loaded by `index.html`
when `?mock=xr8` is set), which flies a scripted camera through a synthetic room and emits SLAM
poses and feature points entirely client-side — and it paints the same CV palette the mock engine
recognises, so `/infer` returns the same objects every run.

`capture.config.mjs` answers the API **write** routes itself, so nothing a shot does reaches the
server. That is load-bearing for byte stability: an autosave upload would add a fourth scan carrying
a live server-side timestamp. `/upload-scan` gets a made-up success, which is what the "Scan saved to
your server" card in `saved-card` is replying to; the other write routes get a 503. Read routes go to
the real server.

`capture.config.mjs` also carries the full list of determinism hazards found in this app — read
its header before adding a shot.

## Editing the video

Everything editorial lives in [`storyboard.json`](storyboard.json) — scene order, durations,
captions, narration, and which screens appear. The **capture spec for each shot lives in the same
file**, so the script and the screenshots cannot drift apart.

Adding a beat is: add a scene, add its shot's `capture` block, `npm run capture -- --only <id>`,
then `npm run build && npm run render`.

## Media

Drop prepared media into `assets/media/` and point `media.music` at it. Per-scene voiceover is
picked up automatically from `assets/audio/<sceneId>.mp3`; regenerate it from the storyboard's
`narration` fields with `npm run narrate`.

## What is committed

`assets/shots/*.png` and `assets/audio/*.mp3` **are** committed — they are the record of what the
product looked like, and captures are byte-stable, so a diff in them means the UI genuinely
changed. They are the inputs, and they are the reason a render needs no stage.

`out/` is not committed, and no MP4 is stored anywhere else either. Re-shooting the screens after
a UI change is a deliberate act: run `npm run capture` against the stage, review the image diff,
and commit the shots like any other change.

## The film

It opens on a result, "This room is a file.", and then says how you make one.

| Scene | Shots | On screen |
|---|---|---|
| `room-is-a-file` | `editor-labels-off`, `editor-labels-on` | This room is a file. |
| `your-rooms` | `editor-semantic` | Companion Scan. Your rooms, on your server. |
| `walk-the-room` | `start-walk` | Walk the room with your phone. |
| `stop-and-save` | `saved-card` | Stop, and it saves to your server. |
| `rename-it` | `things-rename` | Wrong label? Rename it. |
| `room-by-room` | `rooms-living`, `rooms-office` | Room by room, into one Place. |
| `take-the-glb` | `export-glb` | Take it with you as a GLB. |
| `where-it-is-kept` | none (words) | Captured on your phone, kept on your server, installed from Companion Hub |
| `download-hub` | none (end card) | Download Companion Hub. UnCloud your life. |

Every picture uses fixtures. The storyboard’s `_honestyNote` lists the generated rooms, mock detector, XR8 simulator and scripted server reply. Avoid claims about size, distance or alignment. Verify each store listing before naming a phone or headset app as available.

**Not recorded yet.** The files under `assets/shots/` and `assets/audio/` belong to the film this one
replaces. Delete them in the commit that adds the new ones. A render before then shows the kit's
"capture pending" slate.

Before shooting:

- Check every storyboard selector against the current build and compare the first screen with [Home](../tests/mock-footprint-home.spec.ts).
- Inspect `start-walk` and `saved-card` at phone size. Verify [Finish and save](../tests/mock-footprint-finish.spec.ts) and keep estimates and pending processing visible.

Before publishing: record one run of this flow on a real phone. None is on file.

Framing rules the storyboard follows:

- The seeded rooms are not aligned, so a 3D shot shows one room at a time.
- Two shots in one scene share their motion and focus, so they stay in register while one dissolves
  into the other.
- `room-by-room` has no focus, and does not open the scan list on a phone, where the list would cover
  the room.

See [CI-Engineering `projects/product-video-pipeline/`](https://github.com/companionintelligence/CI-Engineering/tree/main/projects/product-video-pipeline)
for the full contract.

## Why Playwright is pinned exactly

`video/package.json` pins `playwright` to an exact version, not a range.

Captures are byte-stable — that is what makes committing the shots worthwhile, because a UI change
then lands as a reviewable image diff instead of noise. But that property only holds **within one
Chromium build**. A `^1.58.0` range resolved to 1.62.1 on one machine and rewrote every committed
shot in a repo by 0.07–0.47% of pixels: pure text antialiasing, no layout change, and completely
indistinguishable from a real UI change in review.

So the range is gone. Re-pin deliberately when you want the newer browser, and re-capture the whole
shot set in the same commit.

> **Divergence, on purpose.** This repo's own e2e suite pins `@playwright/test` to `1.59.0`,
> which excludes 1.62.1. The video project pins 1.62.1 because that is the build that produced the
> shots currently committed here — changing it would invalidate them. The kit treats `playwright`
> as a peer dependency precisely so the two can differ. If you align them, re-capture.
