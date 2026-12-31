# From one video to an editable room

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
