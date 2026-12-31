# Check gaps in a room reconstruction

For a walk with sideways motion and overlapping textured views, try a second reconstruction with `--dense`. Keep both versions until you have inspected them. Follow the [video room setup](video-room.md) and use a private local folder for each output. The embedded texture can reveal details from the original video.

```sh
python scripts/video-room.py --stereo --max-frames 13 "$HOME/room.mp4" "$HOME/room-stereo"
python scripts/video-room.py --dense --max-frames 13 "$HOME/room.mp4" "$HOME/room-dense"
```

For an ordered folder of keyframes, add `--frames` and replace the movie path with the folder. Keep the input and frame limit identical. Choose a limit below the number of usable views to leave observations for evaluation. Process each visit separately.

## Compare the two reports

1. Check `withheld.registered` and the attempted count in each `review.json`. The [pipeline](../../scripts/video-room.py) locates these cameras before the dense pass and scores the exported GLB. If no unused views register, appearance is untested.
2. For each registered view, compare `coverage` and `mean_rgb_error`. Higher coverage means more pixels have triangles in front of them. Lower error means closer colors on covered pixels only. Inspect any tradeoff from multiple angles, especially at foreground edges.
3. Read `tracking.dense_points` for the additional tracks. Check `geometry.points_used` and `geometry.triangles` for what survived export. More samples can improve texture or replace poor triangles without increasing the triangle count.
4. Open both models in Scan. Orbit around doorways, furniture and reflections. Look for stretched faces, doubled edges and color bleeding. If an important surface is missing, capture a clearer sideways view. Keep edits on a separate copy.

## What the extra pass can establish

`--dense` includes optical flow and stereo. It spends more CPU time tracking patches through three cameras. The [tracker](../../scripts/video_room/dense.py) uses nearby points to start the search. New points must pass motion, appearance, triangulation and local depth checks. Weak or stationary views can contribute zero points. The [mesh builder](../../scripts/video_room/scene.py) checks additional viewpoints for gaps, limits triangle and texture budgets and uses depth checks before blending colors.

These are partial, unscaled appearance estimates. Missing detail stays unknown. A convincing texture cannot establish dimensions, an object's identity or movement across visits.

Run the [calibrated fixtures](../../scripts/video_room/test_dense.py) and [command tests](../../scripts/video_room/test_pipeline.py) with `python -m unittest discover -s scripts/video_room -t scripts`. They check pose preservation, depth on a known plane, weak input, unsupported gaps, texture occlusion and CLI behavior.
