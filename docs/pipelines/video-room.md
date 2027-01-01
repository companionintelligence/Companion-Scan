# From one video to an editable room

For a trained Gaussian model with independent image checks, follow [Train and check a room from a phone walk](trained-phone-room.md). The [training tests](../../scripts/video_room/test_train_splat.py) exercise its separate output and failure handling.

Use a computer with Python 3.12, FFmpeg and ffprobe. Processing runs on the CPU. Work in a private local folder outside the checkout and any shared drive. Substitute your own paths and choose a new output directory for each run.

```sh
python3.12 -m venv "$HOME/.venvs/scan-room"
. "$HOME/.venvs/scan-room/bin/activate"
python -m pip install --only-binary=:all: -r scripts/video_room/requirements.txt
python scripts/video-room.py "$HOME/room.mp4" "$HOME/room-review"
```

For ordered JPEG or PNG keyframes, use `python scripts/video-room.py --frames "$HOME/frames" "$HOME/second-review"`. Keep visits separate.

For a single command that also packages the editor, use the Node version in `.node-version` and install the checkout dependencies with `npm ci`. Then run the following in the Python environment.

```sh
python scripts/video-room.py --editor "$HOME/room.mp4" "$HOME/room-offline"
```

Open the new **room.html** in a desktop browser with WebGL. Keep it private. It includes the room texture and the editor. The [offline test](../../tests/mock-room-offline.spec.ts) checks loading, editing and exporting without a network. If packaging fails, the command leaves no result folder. You can retry without `--editor` to generate just the GLB and report.

You can also open **Place → Review a room proposal** in Scan and choose **Open room.glb**. Use **Camera** to return to the reference view, then orbit or use **Top view** to inspect holes. Select a movable piece and check its **Outline** before editing any offsets. Save an independent GLB with **Export copy**. See [room review](../product/ROOM_PROPOSALS.md) and the [editor tests](../../tests/mock-room-proposal.spec.ts).

## Process an exported phone walk locally

Extract **one** Scan phone archive into its own private directory. Select the directory containing `walk-1`, not a ZIP file or the directory containing the original phone library. Keep separate archives apart, even when the folder numbers match. Install the dependencies above, then run the worker from the repository root. Give it a new output directory with an existing parent outside the input tree.

```sh
python -m scripts.video_room.worker "$HOME/phone-export" "$HOME/private-room-results" --dense --photo-detail
```

To resume an interrupted job, repeat the same command and add `--resume`.

```sh
python -m scripts.video_room.worker "$HOME/phone-export" "$HOME/private-room-results" --dense --photo-detail --resume
```

The [phone export](../../src/capture/room-archive.ts) groups JPEGs by walk, room, tracking epoch and part. The [worker tests](../../scripts/video_room/test_worker.py) check the following behavior using generated captures.

- The worker checks the whole input against each room's `poses.json` before reconstruction. Keep only the original files, with no links, hidden files or extra photos. A malformed export stops the queue. Each accepted part runs independently. The worker validates the poses and lens metadata but reconstructs from the photos. Even a phone marked as metric produces an unscaled proposal here.
- Each completed part has its own folder, for example `walk-1-room-1-epoch-0-part-1`. Open its `room.glb` and read `review.json` before editing. An unsuccessful reconstruction leaves other results intact. A part with too few overlapping photographs may require another capture.
- Keep `queue.json` and every `receipt.json` private and unchanged. Resume verifies fingerprints of the original manifest, photos, options and local pipeline files. A verified result is skipped. A missing result runs again. A changed or incomplete result is blocked and left alone. For changed inputs or settings, choose a fresh output directory.
- Exit status 0 means all parts finished or verified. Status 1 indicates a failed or blocked part. Status 2 indicates invalid input, an incompatible resume or a setup error. Keep the input and output idle while the worker runs. A hard interruption may leave private `.scan-capture-*` or `.scan-result-*` staging directories beside the queue.

## Capture a useful walk

- Move sideways in a smooth arc. Keep foreground and distant surfaces visible together. Show each object from several overlapping angles. Keep one lens, focus and lighting consistent. Pause the walk if people enter.
- Use one continuous MP4, MOV or WebM shot up to 180 seconds and 4 GiB, or up to 480 numbered frames from one visit. The decoder rejects network streams, playlists and oversized frames. Use a short shot to start.
- Avoid spinning in place, zooming, fast pans and scene cuts. If a long input contains disconnected sections, `--best-segment` explicitly permits the longest run of overlapping keyframes. Review the omitted count and selected range in the report. Recover additional rooms separately.
- The default selects up to 32 training views after removing blur and near-repeats. Try `--max-frames 64` for longer walks. Increase actual overlap before increasing the limit. The allowed range is 8–96. At least six distinct, connected, usable views must survive.
- Try `--stereo` on a sideways walk for additional depth samples supported in three views. A forward walk may add none. [Dense mode](dense-room.md) includes stereo and searches for more supported patches. Use `--fast` to skip the second optical flow pass. Pick at most one of these three modes. Omit `--focal-px` unless the focal length at the resized working resolution is calibrated.

## Interpret the result

| Output | What to inspect |
|---|---|
| `room.glb` | Measured is always false. Textured triangles are grouped into fixed surfaces and movable candidates. A single object can split across several pieces. One piece can include several objects. Reflections, blank walls, occlusion and missing angles cause holes or distortions. |
| `review.json` | Read warnings first. Compare registered frames and the tracking residuals. A small residual only tells how well tracked points reproject. It cannot establish scale, accurate object boundaries or completeness. |
| `withheld` | Up to five unused observations. Check how many registered out of all attempts. Coverage is the fraction of pixels hit by exported triangles in each registered view. Mean absolute RGB error uses only covered pixels on a 0–255 scale. A view with few covered pixels can score a low error. An empty list means appearance is untested. |
| `inspect_first` | Candidate IDs contributing the most visible color disagreement across at least two checks. Inspect them from multiple angles. This is a review aid, never a change report. |

The first camera sets the coordinate frame. Scale, gravity and cross-visit alignment are unknown. Do not use these files to measure clearance, anchor real furniture or assert that an item moved. Geometry unseen in the source remains unknown.

The CLI stages frames and tracking data in a private temporary directory next to the destination. It removes that directory on handled exit and refuses to replace an existing destination. Hard interruptions can leave a `.scan-work-*` directory. Treat it and every exported model as private. The texture can reveal faces, text and belongings even though the command excludes audio, original filenames and camera metadata from its outputs. No account or upload is involved.

## Reproduce the checks

```sh
python -m unittest discover -s scripts/video_room -t scripts -v
```

The [pipeline tests](../../scripts/video_room/test_pipeline.py) run a generated video through decoding, reconstruction and GLB readback, check held-out projections and exercise invalid input and write protection. The [pose](../../scripts/video_room/test_solve.py), [flow](../../scripts/video_room/test_refine.py), [stereo](../../scripts/video_room/test_stereo.py) and [scene tests](../../scripts/video_room/test_scene.py) cover motion, triangulation, occlusion and surface boundaries. [Continuous integration](../../.github/workflows/video-room.yml) uses synthetic data only.

## Compare a second texture pass

Run a baseline and an optional photo pass with identical input, focal length settings and frame limit. Keep the two output folders separate.

```sh
python scripts/video-room.py --dense --max-frames 13 "$HOME/room.mp4" "$HOME/room-original"
python scripts/video-room.py --dense --photo-detail --max-frames 13 "$HOME/room.mp4" "$HOME/room-photos"
```

The [lighting and occlusion tests](../../scripts/video_room/test_photo_detail.py) check how overlapping patches set a bounded exposure correction. The [projection code](../../scripts/video_room/scene.py) prefers local detail, checks the image samples against the visible depth and tries up to six views. It blends agreeing colours in linear light. The texture retains the lighting and shadows of the capture. Moving a lamp in the editor cannot change those baked shadows.

Read `geometry.appearance` in the new review. The [end-to-end test](../../scripts/video_room/test_pipeline.py) checks that the proposal stays unscaled and independent views stay out of the texture pass.

- `inferred_triangles` counts gap proposals, including `additional_proposal_triangles` from checks at the two ends of the walk. These are estimates. Do not use them to infer clearance or changes between visits.
- `corroborated_texels` and `unconfirmed_texels` count samples inside the packed charts before edge padding. They do not measure the fraction of the room scanned.
- Compare coverage and RGB error **for every matching held-out view**. A lower average can hide worse colour in an individual view. More visible area can also increase the error score. Check doorways, reflections and furniture boundaries in both exports. Keep the original if it looks better or if too few independent views register.

Treat both models as private. The same [Build room option for measured depth](open3d.md#check-photo-detail-on-a-phone-depth-mesh) requires registered phone depth and cannot recover measurements from video alone.

## Check ten consecutive views

For a stricter test, record at least eight sharp training views and finish with ten distinct photos of the same surfaces from slightly different positions. Keep overlap with the end of the training walk. Run the following in a fresh private folder.

```sh
python scripts/video-room.py --frames --check-views --photo-detail "$HOME/frames" "$HOME/room-test"
```

The [holdout tests](../../scripts/video_room/test_holdout.py) verify that the last ten frames are set aside **before** training selection. For video, omit `--frames`. The ten images are consecutive samples from the decoder, which can skip original video frames. Use identical decoding and frame limits when comparing runs. The default sampling policy still applies when you omit `--check-views`.

The command requires at least 18 input images or decoded samples. It refuses near-repeats of training or earlier test views and cannot be combined with `--best-segment`. It never replaces a hard check with an easier one. These views test the end of one walk. They cannot validate a different room or establish physical accuracy. Reserve another untouched walk for final evaluation if you use these results to tune a model.

Read `withheld` in `review.json`. The [scoring tests](../../scripts/video_room/test_holdout.py) cover failed poses, incomplete coverage, unobserved parts and comparisons on matching pixels.

- Check `attempted`, `registered` and `scored` first. Each of the ten samples appears once in `views` or `failures`. Samples are numbered 1–10 in capture order. `pose_failures` counts missing registrations. A registered camera can still fail rendering or cover fewer than 150 valid pixels. Missing scores carry no evidence of quality.
- `worst_region` identifies the largest mean RGB error in a three-by-three image grid among tiles with at least 150 covered pixels. `least_covered_region` shows where the model leaves the largest fraction of an eligible tile empty. These locations refer to one camera view.
- `unobserved_surfaces` lists GLB parts never seen in the scored views. `weakly_observed_surfaces` lists visible parts with fewer than two views covering at least 80 pixels each. These lists include movable candidates. Check `unobserved_triangles` and `unobserved_by_part` for hidden portions of otherwise visible parts. Triangle counts describe mesh coverage, not physical area. Missing geometry has no triangles to count.
- With `--photo-detail`, the tool also builds a temporary baseline from the same training solve without the extra texture pass. `common` compares both renders with the same photo at the same estimated pose. Only pixels covered in both renders and inside the corrected image count. The aggregate error weights each pixel equally. A null score means no shared pixels. Check each view for regressions and compare `coverage` to `baseline_coverage`. The temporary baseline is discarded on exit.
