# Review a local room proposal

From the Scan editor, open **Place → Review a room proposal** or go to `/room-proposal.html` directly. This tool works with a local Companion video-room v1 file. It is separate from shared scan links, account libraries and measured evidence. The [reconstruction guide](../pipelines/video-room.md) covers installation and the `--editor` option for building an offline editor directly from a video.

With the local reconstruction tools installed, run one of these commands on your own computer in the Scan checkout. Replace the placeholders with your own paths. The page can copy a sample command, but never runs it.

```sh
python3 scripts/video-room.py VIDEO OUTPUTDIR
python3 scripts/video-room.py --frames DIRECTORY OUTPUTDIR
```

1. Choose **Open room.glb** and select the generated file. Keep it private. The model contains image textures from the room.
2. Orbit the scene and use **Fit room** or **Top view** to inspect gaps. **Camera** returns to the estimated source view when available. On a supported headset, **View in VR** previews the design in miniature.
3. Tap a movable piece or select it in the list. Enable **Outline** to see what belongs to it. Adjust the three offsets in model units. Fixed surfaces stay in place. **Reset piece** and **Reset all** restore the imported positions.
4. Select **Export copy** to download `room-design.glb`. Check the download before leaving. The editor keeps changes in this page only. Reopening a copy uses the saved positions as its starting point.

Scale and object boundaries are estimates. A chair may span several components, and unseen surfaces may be missing or stretched. Use the proposal to explore ideas and verify dimensions in the room before relying on them.

## Estimate offsets in metres

For a room with movable pieces, measure a long, clearly visible edge in the real room. Choose **Set length** and mark its two ends on unchanged surfaces in the model. Tap or click, or move the crosshair with the arrow keys and press Enter for each point. Hold Shift for smaller steps. Use **Undo point** to correct a mark, or **Cancel** to keep the prior estimate.

Enter the actual distance in metres and select **Apply**. The three signed offsets now show approximate metres. **Clear estimate** restores model units. The reference lasts only while this model is open. A single reference cannot correct warped geometry. The GLB retains its original units and unverified status. See the [reference checks](../../tests/unit/node/room_reference.test.ts) and [mobile and desktop export tests](../../tests/mock-room-proposal.spec.ts).

## Open one room offline

With Node.js 26.13 or newer and the Scan dependencies installed, run this in the checkout. Choose a new output filename.

```sh
node scripts/room-editor.mjs OUTPUTDIR/room.glb room.html
```

Open `room.html` directly in a desktop browser with WebGL enabled. The editor loads that room without a server or internet connection. **Keep the HTML private.** It contains the room imagery and is unencrypted. Never publish it. **Export copy** saves edits to a new GLB. Package that copy under a new HTML filename to reopen the edited design offline.

[Offline editor tests](../../tests/mock-room-offline.spec.ts)

[Example screens](../images/screens/editor/README.md#room-proposals) · [Editor tests](../../tests/mock-room-proposal.spec.ts) · [Model checks](../../tests/unit/node/room_proposal.test.ts) · [Offline routing](../../tests/unit/node/sw_offline_queue.test.ts)
