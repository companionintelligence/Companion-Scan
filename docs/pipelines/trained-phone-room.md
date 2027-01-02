# Train and check a room from a phone walk

Use a phone to record the room and a private computer with a supported GPU to train it. Open the result in [Room proposal](https://scan.ci.computer/room-proposal). The [input tests](../../scripts/video_room/test_splat_input.py), [training tests](../../scripts/video_room/test_train_splat.py), [image checks](../../scripts/video_room/test_splat_score.py) and [browser tests](../../tests/mock-trained-room.spec.ts) cover separate stages. The automated training tests simulate the process boundary. A hardware check is described below.

## Capture one continuous room

1. Choose **More ways to scan → Whole home** on the phone. Use one lens and steady lighting. Move sideways in a slow arc, keeping a fixed corner or cabinet seam visible. Pause if someone crosses the view. Avoid collecting the same view while turning in place.
2. For a kitchen, walk along the counter in both directions. Overlap the views at the sink, stove and door frame. Include high and low angles and clear views of floor edges. Watch for dark or washed-out tiles in **Last photo**. Aim for 40–70 distinct photographs. Each part needs at least eight usable training views plus ten check views.
3. Finish with **ten different views of those same surfaces**. Take a short return pass at a slightly different height. End before leaving the room. The last ten images in the sequence are reserved before the solver runs. A tracking break, new room or new export part starts another sequence.
4. For manual transfer, choose **Export private room photos** on the map or in local history. Transfer the original ZIP privately to the training computer. The ZIP can contain personal photographs and poses in plaintext. Keep it outside synced folders and source repositories. See the [capture guide](whole-home-capture.md) for recovery and retention limits.

## Send one room directly

To skip moving ZIP files by hand, [pair your GPU computer](phone-gpu.md). For one uninterrupted local room, choose **Train on my GPU** in the map or History, check the track, number of private photos and computer address, then choose **Send and train**. After acceptance you can close the panel. Use **Open from my GPU** in [Room proposal](https://scan.ci.computer/room-proposal) with the same private code to reconnect on another device during the receiver session. For the manual workflow, use the ZIP from step 4. [Transfer and reconnect tests](../../tests/mock-phone-gpu.spec.ts) and [retry and scope tests](../../tests/unit/node/phone_gpu.test.ts)

## Train on the computer

From the repository root, install the [room dependencies](video-room.md) in a private Python 3.12 environment. A standalone video also needs ffmpeg and ffprobe. Use the native executable from [Brush 0.3.0](https://github.com/ArthurBrussee/brush/releases/tag/v0.3.0). Set `BRUSH_BIN` to its trusted local path if it is not on PATH. Check that `"$BRUSH_BIN" --version` reports `brush-cli 0.3.0`.

Run one of the following commands with an unused output directory. The ZIP command accepts the original export or its extracted directory. Do not repack a ZIP, concatenate visits or combine tracking epochs.

```sh
python -m scripts.video_room.train_splat "$HOME/walk.zip" "$HOME/room-review" --archive
python -m scripts.video_room.train_splat "$HOME/photos" "$HOME/photo-review" --frames
python -m scripts.video_room.train_splat "$HOME/room.mp4" "$HOME/video-review"
```

Ordered JPEGs and opaque PNGs are accepted in photo mode. Video checks use the last ten **decoded samples**. Phone exports and photo folders keep up to 96 training views by default so an extra pass across a window can contribute. Video keeps its 64-view default. See [the budget regression](../../scripts/video_room/test_train_splat.py). Use `--max-frames` to set a limit from 8 to 96. The worker checks the phone export against its manifest and independently recovers camera positions from the images. It keeps local runs, rooms, tracking epochs and parts separate. A ZIP can produce multiple result folders. [Archive and interruption tests](../../scripts/video_room/test_train_splat.py)

Brush receives a temporary dataset of corrected training images, camera transforms and a sparse seed. The worker supplies an opaque alpha channel for observed pixels and a 0.01 opacity matching weight. It requests 30,000 optimization steps, degree-three spherical harmonics and up to 300,000 Gaussians. It checks the view count, successful exit and final iteration export. Stopping the worker forcibly can leave private temporary files next to the output. Inspect them locally before cleanup. Use a new output path to rerun. [Worker](../../scripts/video_room/train_splat.py) and [dataset tests](../../scripts/video_room/test_splat_input.py)

## Capture bright windows

When glare persists, keep a window frame and a fixed indoor edge visible. If the path is clear, take short sideways steps in both directions, first including the upper frame and then including the sill and floor. Do this before the ten return photos. The [room pass tests](../../tests/unit/node/room_pass.test.ts) cover the cue, tracking and return split. Reflections and views through glass can still change with perspective.

### Separate distant scenery from the room

For a group of clear panes looking in the same direction, choose **Window scenery** in the trained room workflow. This optional procedure runs on the training computer. The automatic phone receiver still uses standard training. Use one continuous room part. Skip this option for mirrors, moving curtains, nearby objects outside or glass with furniture in front of it.

1. Generate the offline picker with the first command below. For ordered photos replace `walk.zip` with the folder and `--archive` with `--frames` in both commands. For a video use its path and omit `--archive`.
2. Open `windows.html` locally. Pick two training photos taken from different positions. For each pane, mark its four inside corners clockwise from the top left in both photos. Keep the frame out of the selection. Mark each opening separately, up to 16. Save `panes.json`.
3. Train with the second command using the same input, software and frame limit. Scan checks the hashes of the corrected training photos and camera data. If they change, regenerate the picker. Keep these files private and delete the HTML when finished. It contains photos.
4. Open the matching `room.ply` and `quality.json` together. The report contains a small color image of the view outside. Keep both files private.

```sh
python -m scripts.video_room.train_splat walk.zip windows.html --archive --pick-panes
python -m scripts.video_room.train_splat walk.zip room-out --archive --panes panes.json
```

The [trainer](../../scripts/video_room/distant.py) uses color agreement from at least three training observations and checks sideways camera movement. It marks matching glass pixels transparent for Brush with an opacity weight of 0.05. A separate layer supplies distant color by direction without depth or room measurements. It contributes no opacity to the coverage check.

The [cleanup](../../scripts/video_room/outliers.py) requires the original geometry check to pass. It can remove at most one in a thousand splats. Both the distance to the nearest seed and the largest standard deviation must exceed the trimmed seed cloud span. The center must be outside every training view or hidden behind smaller foreground splats in every observation. The latter requires at least two shifted camera positions, at least 95% foreground opacity at the center and at least a twofold depth difference. A single clear view protects the splat. Geometry is checked again after removal. The ten full return photos remain outside selection, training and cleanup. See the [picker](../../scripts/video_room/test_pane_picker.py), [pane](../../scripts/video_room/test_panes.py), [scenery](../../scripts/video_room/test_distant.py) and [cleanup tests](../../scripts/video_room/test_outliers.py).

## Check the camera angles for VR

After solving the cameras, the trainer estimates how much of a square 90° view the training photos cover. Check the terminal for edges that need another pass. For a kitchen, photograph the ceiling line above the cabinets, the floor along their bases and the corners on both sides. Overlap each pass with the one at counter height. Finish with the ten return views. [Camera angle tests](../../scripts/video_room/test_train_splat.py)

If the middle photo has weak edge coverage, the [trainer](../../scripts/video_room/train_splat.py) also checks the captured heading nearest the centre of the angular range. It switches only when that frame covers more directions and has fewer weak edges. The [opening view regression](../../scripts/video_room/test_train_splat.py) checks the report against the selected camera. The ten return images never participate in this choice.

The `wideView` entry in `quality.json` samples a 96 × 96 grid around the starting view. Each direction needs to fall inside at least two corrected training images. The trainer flags any outer third with fewer than 90% of its samples covered. This uses camera orientation and lens calibration alone. A photo can face a direction while an object blocks the view. The estimate cannot certify headset coverage, depth or appearance when you move. The ten-photo verdict and exit code remain separate. Even a passing model can show streaks outside the photographed area. [Trainer](../../scripts/video_room/train_splat.py) and [camera angle tests](../../scripts/video_room/test_train_splat.py)

## Inspect the result

The [trainer](../../scripts/video_room/train_splat.py) saves both opening camera angles. On a wide display the [flat preview](../../src/viewer/proposal/trained-stage.ts) zooms in just enough to keep its opening view inside the photo. Rotate the display to change the framing. Older reports with only a vertical angle keep their original framing. The headset supplies its own projection for each eye. Orbiting or moving can still reveal missing detail. [Framing tests](../../tests/unit/node/trained_room.test.ts)

Select **Open trained splats** in Room proposal. Choose **room.ply** and **quality.json** together from one result folder. The viewer checks that their bytes match and rejects inconsistent scores. A digest identifies a matching pair. It cannot prove who produced the report. Keep both files private. Room details may be visible in the model. [Viewer validation tests](../../tests/unit/node/trained_room.test.ts)

Drag to orbit, pinch or scroll to zoom, and use Reset view to return to a training camera. Where immersive VR is supported, inspect the preview there. Scale is estimated. Keep the original GLB for measured editing and alignment. A good appearance score cannot establish real distances, unseen geometry, clearances, object movement or a physical anchor. [Browser checks](../../tests/mock-trained-room.spec.ts)

| Exit | Meaning | Action |
| --- | --- | --- |
| 0 | Every completed segment passed its pilot checks | Inspect fine detail, straight edges and reflections yourself. |
| 3 | At least one trained segment needs review | Inspect the weakest image region and try another pass. |
| 1 | A job failed or its input was invalid | Check the archive, image overlap, free space and GPU. Earlier successful parts remain separate. |
| 2 | Invalid arguments | Run with `--help`. |

The [independent renderer](../../scripts/video_room/splat_score.py) reads the actual exported PLY. It compares rendered RGB on black (or over the paired scenery where supported) with the withheld photos at up to 512 pixels on the long edge. All ten views must register, be distinct and render within the resource limits. Each must reach at least 22 dB PSNR, 0.80 SSIM and 90% image coverage at accumulated opacity of 0.8 or greater. Mean absolute color error in every region of a 4 × 4 grid must stay within 25% of the channel range. Model geometry must pass a separate spread and seed comparison. Scores average only rendered checks. Missing observations still prevent a pass. [Analytic tests](../../scripts/video_room/test_splat_score.py)

A registration failure calls for better overlap and a clearer side angle. A coverage warning means too many rays remain transparent. Revisit the marked region from nearby positions. Reduce reflections and motion blur for weak color scores. A rendering budget failure leaves quality unknown. Try a smaller, coherent area. These pilot criteria apply to sampled views. Reserve a fresh walk for evaluation after tuning anything on the first one.

## Hardware check before relying on a result

Use a new private folder. Run the ZIP command with the local GPU and confirm the final PLY and report reopen together. Check a mismatched report is refused. Compare a fixed cabinet corner to a withheld photo, including how it looks on a phone in both orientations, on desktop and in VR. Exit, reopen and verify that the model disappears when closed. Test a second capture with a different path. Do not use a passing score as evidence of native headset tracking or visual quality in a different room.
